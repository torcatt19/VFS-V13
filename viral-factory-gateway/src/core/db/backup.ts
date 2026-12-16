import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export interface BackupResult {
  file: string;
  bytes: number;
  sha256: string;
  /** Entradas del indice del volcado segun `pg_restore --list` (>0 = el archivo es legible). */
  tocEntries: number;
  createdAt: string;
}

export interface BackupOptions {
  connectionString: string;
  dir: string;
  /** Limita el volcado a un esquema (por defecto, toda la base). */
  schema?: string;
  /** Carpeta con pg_dump/pg_restore si no estan en el PATH (tambien: variable PG_BIN_DIR). */
  pgBinDir?: string;
}

function exe(name: string, binDir?: string): string {
  const dir = binDir || process.env.PG_BIN_DIR;
  const file = process.platform === 'win32' ? `${name}.exe` : name;
  return dir ? path.join(dir, file) : file;
}

/** Variables PG* a partir de la URL: la clave viaja por entorno, nunca por argumentos del proceso. */
export function pgEnvFromUrl(connectionString: string): NodeJS.ProcessEnv {
  const u = new URL(connectionString);
  const env: NodeJS.ProcessEnv = { ...process.env };
  env.PGHOST = u.hostname;
  if (u.port) env.PGPORT = u.port;
  env.PGUSER = decodeURIComponent(u.username);
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  env.PGDATABASE = decodeURIComponent(u.pathname.replace(/^\//, ''));
  return env;
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env, shell: false, windowsHide: true });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('error', (e) =>
      reject(new Error(`No se pudo ejecutar ${path.basename(cmd)}: ${(e as Error).message}. Instala las herramientas cliente de PostgreSQL o define PG_BIN_DIR.`))
    );
    p.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

export function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Cuenta las entradas del indice de un volcado. Lanza si el archivo no es un volcado valido. */
export async function listBackup(file: string, pgBinDir?: string): Promise<number> {
  const r = await run(exe('pg_restore', pgBinDir), ['--list', file], process.env);
  if (r.code !== 0) throw new Error(`El archivo de respaldo no es valido: ${r.stderr.split('\n')[0] || 'pg_restore --list fallo'}`);
  return r.stdout.split('\n').filter((l) => l.trim() && !l.startsWith(';')).length;
}

/** Crea un respaldo (pg_dump formato custom), registra su SHA-256 y lo VERIFICA antes de darlo por bueno. */
export async function createBackup(opts: BackupOptions): Promise<BackupResult> {
  fs.mkdirSync(opts.dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(opts.dir, `vfs-backup-${stamp}.dump`);
  const args = ['--format=custom', '--no-owner', '--no-privileges', `--file=${file}`];
  if (opts.schema) args.push(`--schema=${opts.schema}`);
  const r = await run(exe('pg_dump', opts.pgBinDir), args, pgEnvFromUrl(opts.connectionString));
  if (r.code !== 0) {
    fs.rmSync(file, { force: true });
    throw new Error(`pg_dump fallo: ${r.stderr.split('\n').find((l) => l.trim()) || 'error desconocido'}`);
  }
  const bytes = fs.statSync(file).size;
  if (bytes === 0) {
    fs.rmSync(file, { force: true });
    throw new Error('El respaldo esta vacio; se descarta.');
  }
  const tocEntries = await listBackup(file, opts.pgBinDir);
  if (tocEntries === 0) throw new Error('El respaldo no contiene objetos; no se considera valido.');
  const sha256 = sha256File(file);
  fs.writeFileSync(`${file}.sha256`, `${sha256}  ${path.basename(file)}\n`, 'utf8');
  return { file, bytes, sha256, tocEntries, createdAt: new Date().toISOString() };
}

/** Comprueba un respaldo existente contra su .sha256 y su indice. */
export async function verifyBackup(file: string, pgBinDir?: string): Promise<BackupResult> {
  const sumFile = `${file}.sha256`;
  const recorded = fs.existsSync(sumFile) ? fs.readFileSync(sumFile, 'utf8').trim().split(/\s+/)[0] : '';
  const sha256 = sha256File(file);
  if (!recorded) throw new Error('Falta el archivo .sha256 del respaldo.');
  if (recorded !== sha256) throw new Error('El SHA-256 del respaldo no coincide: el archivo fue alterado o esta corrupto.');
  const tocEntries = await listBackup(file, pgBinDir);
  return { file, bytes: fs.statSync(file).size, sha256, tocEntries, createdAt: fs.statSync(file).mtime.toISOString() };
}

/**
 * Restaura un respaldo en la base indicada (`--clean --if-exists`: REEMPLAZA los objetos del respaldo).
 * Requiere que el respaldo supere `verifyBackup`.
 */
export async function restoreBackup(opts: { connectionString: string; file: string; schema?: string; pgBinDir?: string }): Promise<void> {
  await verifyBackup(opts.file, opts.pgBinDir);
  const args = ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--exit-on-error'];
  if (opts.schema) args.push(`--schema=${opts.schema}`);
  args.push(`--dbname=${decodeURIComponent(new URL(opts.connectionString).pathname.replace(/^\//, ''))}`, opts.file);
  const r = await run(exe('pg_restore', opts.pgBinDir), args, pgEnvFromUrl(opts.connectionString));
  if (r.code !== 0) throw new Error(`pg_restore fallo: ${r.stderr.split('\n').find((l) => l.trim()) || 'error desconocido'}`);
}
