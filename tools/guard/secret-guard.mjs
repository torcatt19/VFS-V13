// Guardián de credenciales para Web Studio (Vite). Por nombre (secret-rules.mjs) y, para archivos de public/, también por
// contenido: si llevan una clave incrustada (secret-content.mjs) responden 404. Nunca imprime una clave.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isPublishBlockedPath, hasPublishBlockedSegment, isSecretFileName } from './secret-rules.mjs';
import { fileHasSecret, publicFileFor } from './secret-content.mjs';

function decodeRepeated(input) {
  let current = input;
  for (let i = 0; i < 5; i += 1) {
    let next;
    try { next = decodeURIComponent(current); } catch { return current; }
    if (next === current) break;
    current = next;
  }
  return current;
}

/** true si la URL pedida al servidor apunta a algo que no debe servirse. */
export function isSecretRequestPath(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl === '') return false;
  const noQuery = rawUrl.split('#')[0].split('?')[0];
  const decoded = decodeRepeated(noQuery).replace(/\0/g, '');
  return isPublishBlockedPath(decoded);
}

/** Middleware tipo connect: responde 404 uniforme (sin revelar si el archivo existe). */
export function createSecretGuardMiddleware(options = {}) {
  const publicDir = options.publicDir;
  return (req, res, next) => {
    const pub = publicDir ? publicFileFor(publicDir, req.url) : null;
    if (isSecretRequestPath(req.url) || (pub && fileHasSecret(pub))) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not found');
      return;
    }
    next();
  };
}

const within = (root, target) => {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/**
 * Valida que `target` sea EXACTAMENTE el directorio dist/ del proyecto antes de cualquier borrado.
 * Lanza Error si no lo es. Devuelve la ruta real validada.
 */
export function assertSafePurgeTarget(projectRoot, target) {
  const rootResolved = path.resolve(projectRoot);
  const targetResolved = path.resolve(target);
  if (path.basename(targetResolved).toLowerCase() !== 'dist') throw new Error('Purga rechazada: el destino no se llama "dist".');
  if (path.dirname(targetResolved) !== rootResolved) throw new Error('Purga rechazada: dist/ debe estar directamente en la raíz del proyecto.');
  if (!fs.existsSync(path.join(rootResolved, 'package.json'))) throw new Error('Purga rechazada: la raíz indicada no parece un proyecto (sin package.json).');
  const home = os.homedir();
  if (rootResolved === path.parse(rootResolved).root || rootResolved === path.resolve(home)) throw new Error('Purga rechazada: raíz de proyecto no permitida.');
  const st = fs.lstatSync(targetResolved);
  if (st.isSymbolicLink()) throw new Error('Purga rechazada: dist/ es un enlace simbólico.');
  if (!st.isDirectory()) throw new Error('Purga rechazada: dist/ no es un directorio.');
  const realRoot = fs.realpathSync.native(rootResolved);
  const realTarget = fs.realpathSync.native(targetResolved);
  if (!within(realRoot, realTarget)) throw new Error('Purga rechazada: dist/ resuelve fuera del proyecto.');
  return realTarget;
}

/**
 * Inspecciona dist/ y elimina SOLO archivos con nombre de credencial. Nunca borra directorios,
 * nunca sigue enlaces simbólicos y nunca sale de dist/. Los directorios sensibles se reportan en
 * `blockedDirs` sin tocarlos (el llamador decide: el build debe fallar).
 * Conserva .env.example y plantillas. `dryRun: true` solo informa.
 * @returns {{removed:string[], blockedDirs:string[], skippedLinks:string[], wouldRemove:string[]}}
 */
export function purgeSecretFiles(distDir, { projectRoot, dryRun = false } = {}) {
  const out = { removed: [], blockedDirs: [], skippedLinks: [], wouldRemove: [] };
  if (!fs.existsSync(distDir)) return out;
  const realDist = projectRoot ? assertSafePurgeTarget(projectRoot, distDir) : fs.realpathSync.native(distDir);
  const walk = (dir, base) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = base ? `${base}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        if (isSecretFileName(entry.name)) { // solo el enlace, nunca el destino
          (dryRun ? out.wouldRemove : out.removed).push(rel);
          if (!dryRun) fs.unlinkSync(full);
        } else out.skippedLinks.push(rel);
      } else if (entry.isDirectory()) {
        if (hasPublishBlockedSegment(rel)) out.blockedDirs.push(rel + '/');
        else walk(full, rel);
      } else if (entry.isFile() && isSecretFileName(entry.name)) {
        if (!within(realDist, fs.realpathSync.native(full))) continue; // jamás tocar nada fuera de dist/
        (dryRun ? out.wouldRemove : out.removed).push(rel);
        if (!dryRun) fs.rmSync(full, { force: true });
      }
    }
  };
  walk(realDist, '');
  return out;
}

/** Lista (sin borrar) lo que seguiría siendo publicable-secreto en dist/. Vacío = limpio. */
export function findLeftovers(distDir) {
  if (!fs.existsSync(distDir)) return [];
  const found = [];
  const walk = (dir, base) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = base ? `${base}/${e.name}` : e.name;
      if (e.isDirectory()) { if (hasPublishBlockedSegment(rel)) found.push(rel + '/'); else walk(path.join(dir, e.name), rel); }
      else if (isSecretFileName(e.name)) found.push(rel);
    }
  };
  walk(distDir, '');
  return found;
}
