// Respaldo verificable de proyectos (sin dependencias). Crea, verifica y prueba la restauración.
// Detecta: archivos faltantes, adicionales, con hash/tamaño incorrecto, manifiesto manipulado o inseguro.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { isCredentialFileName, isCredentialDirName } from '../guard/secret-rules.mjs';

export const MANIFEST = 'MANIFEST.json';
export const MANIFEST_HASH = 'MANIFEST.sha256';
export const OK_MARKER = 'RESPALDO_OK.json';
const TOP_LEVEL_ALLOWED = new Set(['proyecto', 'PRIVADO', 'informes', MANIFEST, MANIFEST_HASH, OK_MARKER]);
export const DEFAULT_EXCLUDED_DIRS = Object.freeze(['node_modules', 'dist', 'build', 'coverage', '.aistudio', '_respaldos', '_cuarentena_credenciales', '.vite']);

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const toPosix = (p) => p.split(path.sep).join('/');

export function hashFile(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

/** Valida una ruta relativa de manifiesto. Devuelve motivo de rechazo o null si es segura. */
export function unsafeRelPath(rel) {
  if (typeof rel !== 'string' || rel === '') return 'ruta vacía';
  if (rel.includes('\0')) return 'contiene NUL';
  if (rel.includes('\\')) return 'contiene "\\" (se exige "/")';
  if (rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return 'ruta absoluta';
  const segs = rel.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return 'segmento vacío, "." o ".."';
  if (rel.length > 1000) return 'demasiado larga';
  return null;
}

function walk(root, { excludeDirs, includeGit }) {
  const files = []; const skippedLinks = []; const excludedSecrets = []; const excludedDirsFound = [];
  const rec = (dir, base) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = base ? `${base}/${e.name}` : e.name; const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) { skippedLinks.push(rel); continue; }
      if (e.isDirectory()) {
        if (e.name === '.git' && !includeGit) { excludedDirsFound.push(rel + '/'); continue; }
        if (excludeDirs.includes(e.name)) { excludedDirsFound.push(rel + '/'); continue; }
        if (isCredentialDirName(e.name)) { excludedSecrets.push(rel + '/'); continue; }
        rec(full, rel);
      } else if (e.isFile()) {
        if (isCredentialFileName(e.name)) { excludedSecrets.push(rel); continue; }
        files.push({ rel, full });
      }
    }
  };
  rec(root, '');
  return { files, skippedLinks, excludedSecrets, excludedDirsFound };
}

function restrictPrivate(dir) {
  try { if (process.platform !== 'win32') fs.chmodSync(dir, 0o700); } catch { /* mejor esfuerzo */ }
}

/**
 * Crea un respaldo en <destRoot>/VSF_<sello>/ y lo verifica inmediatamente.
 * Por defecto NO copia credenciales. Con includeSecrets las guarda aparte en PRIVADO/ (sin comprimir).
 */
export function createBackup({ source, destRoot, name, includeSecrets = false, includeGit = false, excludeDirs = DEFAULT_EXCLUDED_DIRS, now = new Date() }) {
  const src = fs.realpathSync.native(path.resolve(source));
  if (!fs.statSync(src).isDirectory()) throw new Error('El origen no es un directorio.');
  const destBase = path.resolve(destRoot || path.join(path.dirname(src), '_respaldos'));
  const rel = path.relative(src, destBase);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw new Error('El destino no puede estar dentro del origen.');
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '_');
  const dir = path.join(destBase, name || `VSF_${stamp}`);
  if (fs.existsSync(dir)) throw new Error('La carpeta de respaldo ya existe; no se sobrescribe.');
  fs.mkdirSync(path.join(dir, 'proyecto'), { recursive: true });

  const { files, skippedLinks, excludedSecrets, excludedDirsFound } = walk(src, { excludeDirs, includeGit });
  const entries = []; let bytes = 0;
  for (const f of files) {
    const target = path.join(dir, 'proyecto', ...f.rel.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const before = hashFile(f.full);
    fs.copyFileSync(f.full, target, fs.constants.COPYFILE_EXCL);
    const after = hashFile(target);
    if (before !== after) throw new Error(`El archivo cambió o se copió mal durante el respaldo: ${f.rel}`);
    const size = fs.statSync(target).size; bytes += size;
    entries.push({ path: f.rel, size, sha256: after });
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : 1));

  const priv = [];
  if (includeSecrets) {
    const privDir = path.join(dir, 'PRIVADO'); fs.mkdirSync(privDir, { recursive: true }); restrictPrivate(privDir);
    for (const s of excludedSecrets.filter((x) => !x.endsWith('/'))) {
      const from = path.join(src, ...s.split('/')); const to = path.join(privDir, ...s.split('/'));
      fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      priv.push({ path: s, size: fs.statSync(to).size, sha256: hashFile(to) });
    }
  }
  const manifest = {
    version: 1, tool: 'vf-backup', createdAt: now.toISOString(), sourceName: path.basename(src),
    options: { includeSecrets, includeGit, excludeDirs },
    files: entries, private: priv,
    excluded: { dirs: excludedDirsFound.sort(), secrets: excludedSecrets.sort(), skippedLinks: skippedLinks.sort() },
    totals: { files: entries.length, bytes },
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(dir, MANIFEST), manifestBytes);
  fs.writeFileSync(path.join(dir, MANIFEST_HASH), `${sha256(manifestBytes)}  ${MANIFEST}\n`);
  const verification = verifyBackup(dir, { source: src });
  if (verification.ok) {
    fs.writeFileSync(path.join(dir, OK_MARKER), JSON.stringify({ verifiedAt: new Date().toISOString(), files: entries.length, bytes, manifestSha256: sha256(manifestBytes) }, null, 2) + '\n');
  }
  return { dir, manifest, verification };
}

function readManifest(dir) {
  const problems = [];
  const mf = path.join(dir, MANIFEST); const hf = path.join(dir, MANIFEST_HASH);
  if (!fs.existsSync(mf)) return { manifest: null, problems: ['Falta MANIFEST.json'] };
  const bytes = fs.readFileSync(mf);
  if (!fs.existsSync(hf)) problems.push('Falta MANIFEST.sha256 (no se puede comprobar que el manifiesto no fue alterado)');
  else {
    const expected = fs.readFileSync(hf, 'utf8').trim().split(/\s+/)[0];
    if (expected !== sha256(bytes)) problems.push('El manifiesto no coincide con MANIFEST.sha256 (alterado o corrupto)');
  }
  let manifest;
  try { manifest = JSON.parse(bytes.toString('utf8')); } catch { return { manifest: null, problems: [...problems, 'MANIFEST.json no es JSON válido'] }; }
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.files)) return { manifest: null, problems: [...problems, 'Estructura de manifiesto no reconocida'] };
  return { manifest, problems };
}

function scanTree(root) {
  const out = [];
  if (!fs.existsSync(root)) return out;
  const rec = (dir, base) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = base ? `${base}/${e.name}` : e.name; const full = path.join(dir, e.name);
      if (e.isDirectory()) rec(full, rel); else out.push({ rel, full, link: e.isSymbolicLink() });
    }
  };
  rec(root, '');
  return out;
}

/**
 * Verifica un respaldo. ok === true solo si: manifiesto íntegro y seguro, no faltan archivos,
 * ningún hash/tamaño difiere y no hay archivos adicionales. `source` solo añade información de deriva.
 */
export function verifyBackup(dir, { source } = {}) {
  const report = { ok: false, dir, manifestOk: false, manifestProblems: [], counts: { expected: 0, verified: 0 }, missing: [], corrupt: [], sizeMismatch: [], extra: [], unsafeEntries: [], drift: null };
  const { manifest, problems } = readManifest(dir);
  report.manifestProblems.push(...problems);
  if (!manifest) return report;
  const seen = new Set(); const seenFold = new Set(); const valid = [];
  for (const sec of ['files', 'private']) {
    for (const f of manifest[sec] || []) {
      const why = unsafeRelPath(f && f.path);
      const key = `${sec}:${f && f.path}`;
      if (why) { report.unsafeEntries.push({ path: String(f && f.path), reason: why }); continue; }
      if (!/^[0-9a-f]{64}$/.test(f.sha256 || '') || !Number.isInteger(f.size) || f.size < 0) { report.unsafeEntries.push({ path: f.path, reason: 'hash o tamaño inválido' }); continue; }
      if (seen.has(key) || seenFold.has(key.toLowerCase())) { report.unsafeEntries.push({ path: f.path, reason: 'entrada duplicada (o solo difiere en mayúsculas)' }); continue; }
      seen.add(key); seenFold.add(key.toLowerCase()); valid.push({ ...f, section: sec });
    }
  }
  report.manifestOk = report.manifestProblems.length === 0 && report.unsafeEntries.length === 0;
  report.counts.expected = valid.length;
  const roots = { files: path.join(dir, 'proyecto'), private: path.join(dir, 'PRIVADO') };
  for (const f of valid) {
    const full = path.join(roots[f.section], ...f.path.split('/'));
    let st; try { st = fs.lstatSync(full); } catch { report.missing.push(f.path); continue; }
    if (st.isSymbolicLink() || !st.isFile()) { report.corrupt.push({ path: f.path, expected: f.sha256, actual: 'no es un archivo regular' }); continue; }
    if (st.size !== f.size) { report.sizeMismatch.push({ path: f.path, expected: f.size, actual: st.size }); continue; }
    const actual = hashFile(full);
    if (actual !== f.sha256) report.corrupt.push({ path: f.path, expected: f.sha256, actual }); else report.counts.verified += 1;
  }
  const known = { files: new Set(valid.filter((f) => f.section === 'files').map((f) => f.path)), private: new Set(valid.filter((f) => f.section === 'private').map((f) => f.path)) };
  for (const sec of ['files', 'private']) for (const t of scanTree(roots[sec])) if (t.link || !known[sec].has(t.rel)) report.extra.push(`${sec === 'files' ? 'proyecto' : 'PRIVADO'}/${t.rel}`);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (!TOP_LEVEL_ALLOWED.has(e.name)) report.extra.push(e.name + (e.isDirectory() ? '/' : ''));
  if (source && fs.existsSync(source)) {
    const cur = walk(path.resolve(source), { excludeDirs: manifest.options?.excludeDirs || DEFAULT_EXCLUDED_DIRS, includeGit: !!manifest.options?.includeGit });
    const curMap = new Map(cur.files.map((f) => [f.rel, f.full])); const bk = new Map(valid.filter((f) => f.section === 'files').map((f) => [f.path, f]));
    report.drift = { changed: [], removed: [], added: [] };
    for (const [p, f] of bk) { const full = curMap.get(p); if (!full) report.drift.removed.push(p); else if (fs.statSync(full).size !== f.size || hashFile(full) !== f.sha256) report.drift.changed.push(p); }
    for (const p of curMap.keys()) if (!bk.has(p)) report.drift.added.push(p);
  }
  report.ok = report.manifestOk && !report.missing.length && !report.corrupt.length && !report.sizeMismatch.length && !report.extra.length && report.counts.verified === report.counts.expected;
  return report;
}

/** Restaura en un directorio vacío/nuevo y comprueba que el resultado coincide con el manifiesto. */
export function restoreTest(dir, { target, keep = false } = {}) {
  const result = { ok: false, target: null, kept: keep || !!target, backup: null, restored: null };
  result.backup = verifyBackup(dir);
  if (!result.backup.ok) { result.reason = 'El respaldo no supera la verificación; no se restaura.'; return result; }
  const { manifest } = readManifest(dir);
  const dest = target ? path.resolve(target) : fs.mkdtempSync(path.join(os.tmpdir(), 'vfs-restore-'));
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) { result.reason = 'El destino de restauración no está vacío; no se sobrescribe nada.'; return result; }
  fs.mkdirSync(dest, { recursive: true }); result.target = dest;
  for (const f of manifest.files) {
    const to = path.join(dest, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(dir, 'proyecto', ...f.path.split('/')), to, fs.constants.COPYFILE_EXCL);
  }
  const bad = []; const expected = new Map(manifest.files.map((f) => [f.path, f]));
  for (const [p, f] of expected) { const full = path.join(dest, ...p.split('/')); if (!fs.existsSync(full)) bad.push({ path: p, problem: 'falta' }); else if (hashFile(full) !== f.sha256) bad.push({ path: p, problem: 'hash distinto' }); }
  const extra = scanTree(dest).filter((t) => !expected.has(t.rel)).map((t) => t.rel);
  result.restored = { files: expected.size, problems: bad, extra };
  result.ok = bad.length === 0 && extra.length === 0;
  if (!keep && !target) fs.rmSync(dest, { recursive: true, force: true });
  return result;
}
