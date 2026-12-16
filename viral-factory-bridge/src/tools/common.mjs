import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { err } from '../errors.mjs';
import { matchesAny } from '../glob.mjs';

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
export const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '_');

// Archivos cuya modificación cambia el comportamiento del proyecto: siempre piden aprobación.
const SENSITIVE = ['package.json', '**/package.json', 'package-lock.json', '**/package-lock.json', 'tsconfig*.json', '**/tsconfig*.json', 'vite.config.*', '.gitignore', '.gitattributes', '.env.example', '**/.env.example',
  '*.bat', '**/*.bat', '*.cmd', '**/*.cmd', '*.ps1', '**/*.ps1', '*.sh', '**/*.sh', '**/manifest.json', '**/engines.json', '.github/**', 'Dockerfile*', '**/Dockerfile*', 'bridge.config.json', '**/*.user.js'];
export const isSensitiveWrite = (rel) => matchesAny(SENSITIVE, rel);

export function requireWritable(ctx, rel) {
  if (!ctx.project.write) throw err.forbidden('El proyecto no tiene escritura autorizada por el propietario');
  if (!ctx.can('fs.write')) throw err.forbidden('Falta el permiso fs.write');
  if (!matchesAny(ctx.role.write, rel)) throw err.forbidden(`El rol ${ctx.role.id} no puede escribir en ${rel}`);
  if (matchesAny(ctx.role.deny, rel)) throw err.forbidden(`El rol ${ctx.role.id} tiene prohibido ${rel}`);
}

/** Copia el archivo existente a la carpeta privada del proyecto (fuera del proyecto) antes de tocarlo. */
export function backupExisting(ctx, abs, rel) {
  try { if (!fs.statSync(abs).isFile()) return null; } catch { return null; }
  const dest = path.join(ctx.services.projects.privateDir(ctx.project.id), 'backups', stamp(new Date(ctx.services.clock())), ...rel.split('/'));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(abs, dest, fs.constants.COPYFILE_EXCL);
  return path.relative(ctx.services.projects.privateDir(ctx.project.id), dest).split(path.sep).join('/');
}

export const isBinary = (buf) => buf.subarray(0, 8192).includes(0);

export function atomicWrite(abs, data) {
  const tmp = path.join(path.dirname(abs), `.vfb-tmp-${crypto.randomBytes(5).toString('hex')}`);
  try { fs.writeFileSync(tmp, data, { flag: 'wx' }); fs.renameSync(tmp, abs); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* nada */ } throw e; }
}
