import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createBackup, verifyBackup, restoreTest, unsafeRelPath, MANIFEST, MANIFEST_HASH, OK_MARKER } from './lib.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vf-backup.mjs');
const tmp = (p = 'vfb-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const w = (root, rel, c = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); return f; };
const rm = (...d) => d.forEach((x) => fs.rmSync(x, { recursive: true, force: true }));
const canLink = (() => { const b = tmp('l-'); try { fs.symlinkSync(b, path.join(b, 'x'), 'dir'); return true; } catch { return false; } finally { rm(b); } })();

function fixture() {
  const base = tmp(); const src = path.join(base, 'Mi Proyecto (3)'); fs.mkdirSync(src);
  w(src, 'package.json', '{"name":"x"}'); w(src, 'src/App.tsx', 'export const a = 1;\r\nlinea con acentos: extensión\r\n'); w(src, 'src/vacio.txt', '');
  w(src, 'carpeta con espacios/archivo (1).md', '# hola'); w(src, '.env.example', 'A=\n'); w(src, 'viral-factory-gateway/.env', 'GROQ_API_KEYS=FICTICIA_NO_REAL_123456\n');
  w(src, 'public/assets/aistudio/.env_abc', 'TOKEN=FICTICIO_987654321\n'); w(src, 'viral-factory-gateway/data/gateway-state.json', '{"jobs":[]}');
  w(src, 'node_modules/x/index.js', 'no'); w(src, 'dist/index.html', 'no'); w(src, '.git/HEAD', 'ref: x'); w(src, 'bin.dat', Buffer.from([0, 1, 2, 255, 254]));
  return { base, src, dest: path.join(base, '_respaldos') };
}
const mkBackup = (opts = {}) => { const f = fixture(); const b = createBackup({ source: f.src, destRoot: f.dest, ...opts }); return { ...f, ...b }; };
const rewriteManifest = (dir, fn) => { const mf = path.join(dir, MANIFEST); const m = JSON.parse(fs.readFileSync(mf, 'utf8')); fn(m); const bytes = Buffer.from(JSON.stringify(m, null, 2) + '\n'); fs.writeFileSync(mf, bytes); fs.writeFileSync(path.join(dir, MANIFEST_HASH), crypto.createHash('sha256').update(bytes).digest('hex') + '  MANIFEST.json\n'); };

test('crea y verifica; excluye credenciales/dependencias/git y conserva plantillas y datos', () => {
  const b = mkBackup();
  assert.equal(b.verification.ok, true); assert.ok(fs.existsSync(path.join(b.dir, OK_MARKER)));
  const paths = b.manifest.files.map((f) => f.path);
  for (const keep of ['package.json', 'src/App.tsx', 'src/vacio.txt', 'carpeta con espacios/archivo (1).md', '.env.example', 'viral-factory-gateway/data/gateway-state.json', 'bin.dat']) assert.ok(paths.includes(keep), 'falta ' + keep);
  for (const no of ['viral-factory-gateway/.env', 'public/assets/aistudio/.env_abc']) assert.equal(paths.includes(no), false, no);
  assert.equal(paths.some((p) => p.startsWith('node_modules/') || p.startsWith('dist/') || p.startsWith('.git/')), false);
  assert.deepEqual(b.manifest.excluded.secrets.sort(), ['public/assets/aistudio/.env_abc', 'viral-factory-gateway/.env']);
  const all = JSON.stringify(b.manifest) + fs.readdirSync(b.dir).join();
  assert.equal(all.includes('FICTICIA_NO_REAL'), false); assert.equal(fs.existsSync(path.join(b.dir, 'PRIVADO')), false);
  rm(b.base);
});

test('sin falsos positivos: archivos vacíos, binarios, CRLF y nombres con espacios verifican; verificar es idempotente y no modifica', () => {
  const b = mkBackup();
  const snap = () => JSON.stringify(fs.readdirSync(b.dir, { recursive: true }).sort());
  const before = snap();
  for (let i = 0; i < 3; i += 1) assert.equal(verifyBackup(b.dir, { source: b.src }).ok, true);
  assert.equal(snap(), before, 'verify no crea ni borra nada dentro del respaldo');
  const r = verifyBackup(b.dir, { source: b.src }); assert.deepEqual(r.drift, { changed: [], removed: [], added: [] });
  rm(b.base);
});

test('detecta archivo FALTANTE', () => {
  const b = mkBackup(); fs.rmSync(path.join(b.dir, 'proyecto', 'src', 'App.tsx'));
  const r = verifyBackup(b.dir); assert.equal(r.ok, false); assert.deepEqual(r.missing, ['src/App.tsx']); rm(b.base);
});

test('detecta archivos ADICIONALES (en proyecto/, en la raíz del respaldo y enlaces)', () => {
  const b = mkBackup(); w(path.join(b.dir, 'proyecto'), 'sobrante.txt', 'z'); w(b.dir, 'otro.txt', 'z'); fs.mkdirSync(path.join(b.dir, 'carpeta-rara'));
  const r = verifyBackup(b.dir); assert.equal(r.ok, false); assert.deepEqual(r.extra.sort(), ['carpeta-rara/', 'otro.txt', 'proyecto/sobrante.txt']);
  rm(b.base);
});

test('detecta HASH incorrecto (mismo tamaño) y TAMAÑO distinto', () => {
  const b = mkBackup(); const f1 = path.join(b.dir, 'proyecto', 'package.json'); const orig = fs.readFileSync(f1);
  fs.writeFileSync(f1, Buffer.from(orig).fill(0x41));
  let r = verifyBackup(b.dir); assert.equal(r.ok, false); assert.deepEqual(r.corrupt.map((c) => c.path), ['package.json']); assert.equal(r.sizeMismatch.length, 0);
  fs.writeFileSync(f1, orig); assert.equal(verifyBackup(b.dir).ok, true, 'al restaurar el contenido vuelve a ser válido');
  fs.appendFileSync(path.join(b.dir, 'proyecto', 'bin.dat'), 'extra');
  r = verifyBackup(b.dir); assert.equal(r.ok, false); assert.deepEqual(r.sizeMismatch.map((c) => c.path), ['bin.dat']); rm(b.base);
});

test('detecta manifiesto alterado, ausente, sin hash o ilegible', () => {
  const b = mkBackup(); const mf = path.join(b.dir, MANIFEST); const orig = fs.readFileSync(mf);
  fs.writeFileSync(mf, orig.toString().replace('"package.json"', '"package.jsoN"')); let r = verifyBackup(b.dir);
  assert.equal(r.ok, false); assert.match(r.manifestProblems.join(), /alterado|MANIFEST\.sha256/);
  fs.writeFileSync(mf, orig); fs.rmSync(path.join(b.dir, MANIFEST_HASH)); r = verifyBackup(b.dir); assert.equal(r.ok, false); assert.match(r.manifestProblems.join(), /Falta MANIFEST\.sha256/);
  fs.rmSync(mf); r = verifyBackup(b.dir); assert.equal(r.ok, false); assert.match(r.manifestProblems.join(), /Falta MANIFEST\.json/);
  fs.writeFileSync(mf, '{no json'); r = verifyBackup(b.dir); assert.equal(r.ok, false); rm(b.base);
});

test('rutas inseguras en un manifiesto re-firmado se rechazan sin leer fuera del respaldo', () => {
  const b = mkBackup(); const secreto = w(b.base, 'fuera/secreto.txt', 'FUERA');
  const hash = crypto.createHash('sha256').update('FUERA').digest('hex');
  rewriteManifest(b.dir, (m) => { for (const p of ['../../fuera/secreto.txt', '/etc/passwd', 'C:/Windows/win.ini', 'a\\b', 'a/../b', '']) m.files.push({ path: p, size: 5, sha256: hash }); m.files.push({ path: 'PACKAGE.json', size: 1, sha256: hash }); });
  const r = verifyBackup(b.dir); assert.equal(r.ok, false); assert.equal(r.manifestOk, false); assert.equal(r.unsafeEntries.length, 7);
  assert.ok(r.unsafeEntries.some((u) => /duplicada/.test(u.reason))); assert.equal(fs.readFileSync(secreto, 'utf8'), 'FUERA');
  const t = restoreTest(b.dir); assert.equal(t.ok, false); assert.equal(t.target, null); assert.equal(unsafeRelPath('a/b/c.txt'), null); rm(b.base);
});

test('restauración de prueba: copia, recomprueba hashes y limpia; no sobrescribe destinos con contenido', () => {
  const b = mkBackup(); const r = restoreTest(b.dir); assert.equal(r.ok, true); assert.equal(r.restored.files, b.manifest.files.length); assert.equal(fs.existsSync(r.target), false);
  const tgt = path.join(b.base, 'restaurado'); const r2 = restoreTest(b.dir, { target: tgt }); assert.equal(r2.ok, true);
  assert.equal(fs.readFileSync(path.join(tgt, 'src', 'App.tsx'), 'utf8'), 'export const a = 1;\r\nlinea con acentos: extensión\r\n'); assert.equal(fs.existsSync(path.join(tgt, '.env')), false);
  const r3 = restoreTest(b.dir, { target: tgt }); assert.equal(r3.ok, false); assert.match(r3.reason, /no está vacío/);
  fs.rmSync(path.join(b.dir, 'proyecto', 'src', 'vacio.txt')); const r4 = restoreTest(b.dir); assert.equal(r4.ok, false); assert.match(r4.reason, /no supera la verificación/); rm(b.base);
});

test('el destino no puede estar dentro del origen y una carpeta existente no se sobrescribe', () => {
  const f = fixture(); assert.throws(() => createBackup({ source: f.src, destRoot: path.join(f.src, 'respaldos') }), /dentro del origen/);
  assert.throws(() => createBackup({ source: f.src, destRoot: f.src }), /dentro del origen/);
  createBackup({ source: f.src, destRoot: f.dest, name: 'fijo' }); assert.throws(() => createBackup({ source: f.src, destRoot: f.dest, name: 'fijo' }), /ya existe/); rm(f.base);
});

test('--include-secrets guarda credenciales solo en PRIVADO/ con hash, y detecta adicionales allí', () => {
  const b = mkBackup({ includeSecrets: true }); assert.equal(b.verification.ok, true);
  assert.deepEqual(b.manifest.private.map((p) => p.path).sort(), ['public/assets/aistudio/.env_abc', 'viral-factory-gateway/.env']);
  assert.equal(fs.existsSync(path.join(b.dir, 'proyecto', 'viral-factory-gateway', '.env')), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(b.dir, 'PRIVADO')).mode & 0o077, 0);
  w(path.join(b.dir, 'PRIVADO'), 'intruso.txt'); assert.deepEqual(verifyBackup(b.dir).extra, ['PRIVADO/intruso.txt']); rm(b.base);
});

test('deriva respecto al origen: informa cambios, borrados y nuevos sin invalidar el respaldo', () => {
  const b = mkBackup(); fs.writeFileSync(path.join(b.src, 'package.json'), '{"name":"y"}'); fs.rmSync(path.join(b.src, 'src', 'vacio.txt')); w(b.src, 'nuevo.txt');
  const r = verifyBackup(b.dir, { source: b.src }); assert.equal(r.ok, true); assert.deepEqual(r.drift, { changed: ['package.json'], removed: ['src/vacio.txt'], added: ['nuevo.txt'] }); rm(b.base);
});

test('enlaces simbólicos del origen se omiten y se registran, sin seguirlos', { skip: !canLink }, () => {
  const f = fixture(); const fuera = tmp(); w(fuera, 'dato.txt', 'FUERA'); fs.symlinkSync(fuera, path.join(f.src, 'enlace'), 'dir');
  const b = createBackup({ source: f.src, destRoot: f.dest }); assert.equal(b.verification.ok, true); assert.deepEqual(b.manifest.excluded.skippedLinks, ['enlace']);
  assert.equal(b.manifest.files.some((x) => x.path.startsWith('enlace')), false); rm(f.base, fuera);
});

test('CLI: códigos de salida y salida JSON', () => {
  const f = fixture(); const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: 'utf8' });
  const c = run('create', '--source', f.src, '--dest', f.dest, '--json'); assert.equal(c.status, 0, c.stderr); const j = JSON.parse(c.stdout); assert.equal(j.verification.ok, true);
  assert.equal(run('verify', j.dir).status, 0); assert.equal(run('restore-test', j.dir).status, 0);
  fs.rmSync(path.join(j.dir, 'proyecto', 'package.json')); const v = run('verify', j.dir, '--json'); assert.equal(v.status, 1); assert.deepEqual(JSON.parse(v.stdout).missing, ['package.json']);
  assert.equal(run('verify').status, 2); assert.equal(run('nada').status, 2); assert.equal(run('verify', path.join(f.base, 'no-existe')).status, 1); rm(f.base);
});
