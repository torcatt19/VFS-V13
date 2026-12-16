// Validación estricta de rutas (semántica Windows, comprobable también en Linux).
// Capas: (1) texto, (2) contención léxica, (3) lista de protegidos, (4) realpath (symlinks/junctions).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { err } from './errors.mjs';
import { isSecretFileName, isCredentialDirName, hasPublishBlockedSegment, splitSegments } from './secret-rules.mjs';
import { matchesAny } from './glob.mjs';

const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\..*)?$/i;
const SHORT_NAME = /~\d/;
const MAX_LEN = 1024;
const MAX_SEGMENTS = 64;

/** Capa 1: valida solo el texto. Lanza BridgeError si la ruta es peligrosa o ambigua en Windows. */
export function checkPathString(input) {
  if (typeof input !== 'string' || input.length === 0) throw err.pathInvalid('La ruta debe ser un texto no vacío');
  if (input.length > MAX_LEN) throw err.pathInvalid('Ruta demasiado larga');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input)) throw err.pathInvalid('La ruta contiene caracteres de control');
  const norm = input.replace(/\\/g, '/');
  if (norm.startsWith('//')) throw err.pathInvalid('Rutas UNC o de dispositivo (\\\\servidor, \\\\?\\, \\\\.\\) no permitidas');
  let rest = norm;
  const drive = /^([A-Za-z]):(\/|$)/.exec(norm);
  if (drive) rest = norm.slice(2);
  else if (/^[A-Za-z]:/.test(norm)) throw err.pathInvalid('Ruta con unidad relativa (C:archivo) no permitida');
  if (rest.includes(':')) throw err.pathInvalid('Los dos puntos (flujos de datos alternativos) no están permitidos');
  if (/[*?"<>|]/.test(rest)) throw err.pathInvalid('La ruta contiene comodines o caracteres no válidos en Windows');
  const segs = rest.split('/').filter((s) => s !== '' && s !== '.');
  if (segs.length > MAX_SEGMENTS) throw err.pathInvalid('Ruta con demasiados niveles');
  for (const s of segs) {
    if (s === '..') throw err.pathInvalid('No se permite ".." en rutas');
    if (/[. ]$/.test(s)) throw err.pathInvalid('Segmentos que terminan en punto o espacio no están permitidos (Windows los altera)');
    if (/^\s/.test(s)) throw err.pathInvalid('Segmentos que empiezan con espacio no están permitidos');
    if (RESERVED.test(s)) throw err.pathInvalid('Nombre reservado de Windows (CON, NUL, COM1…)');
    if (SHORT_NAME.test(s)) throw err.pathInvalid('Nombres cortos 8.3 (PROGRA~1) no permitidos');
  }
  return { absoluteHint: !!drive || norm.startsWith('/'), segments: segs };
}

const libFor = (platform) => (platform === 'win32' ? path.win32 : platform === 'posix' ? path.posix : path);

/** ¿target está dentro de root (o es root)? Insensible a mayúsculas con path.win32. */
export function isInside(root, target, lib = path) {
  const rel = lib.relative(root, target);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith(`..${lib.sep}`)) return false;
  return !lib.isAbsolute(rel);
}

const WIN_SYSTEM = ['windows', 'program files', 'program files (x86)', 'programdata', 'system volume information', '$recycle.bin', 'recovery'];
const POSIX_SYSTEM = ['/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/var', '/boot', '/dev', '/proc', '/sys', '/root', '/run', '/snap'];

/**
 * Raíces que NUNCA se pueden autorizar como proyecto: raíz de unidad, carpetas del sistema,
 * la carpeta personal completa, AppData, Escritorio/Documentos/Descargas enteros, y carpetas de credenciales.
 * Devuelve el motivo (texto) o null si está permitida.
 */
export function forbiddenGrantReason(absPath, { platform = process.platform === 'win32' ? 'win32' : 'posix', home = os.homedir() } = {}) {
  const lib = libFor(platform);
  if (!lib.isAbsolute(absPath)) return 'La raíz del proyecto debe ser una ruta absoluta';
  const p = lib.resolve(absPath);
  const parsed = lib.parse(p);
  if (parsed.root === p || parsed.root === `${p}${lib.sep}`) return 'No se puede autorizar la raíz de una unidad';
  const segs = splitSegments(p.replace(/^[A-Za-z]:/, ''));
  const lower = segs.map((s) => s.toLowerCase());
  if (platform === 'win32') {
    if (WIN_SYSTEM.includes(lower[0])) return 'No se puede autorizar una carpeta del sistema de Windows';
  } else {
    for (const sys of POSIX_SYSTEM) if (isInside(sys, p, lib)) return 'No se puede autorizar una carpeta del sistema';
  }
  if (segs.some((s) => isCredentialDirName(s))) return 'No se puede autorizar una carpeta de credenciales';
  if (lower.includes('appdata')) return 'No se puede autorizar AppData';
  if (home) {
    const h = lib.resolve(home);
    if (isInside(p, h, lib)) return 'No se puede autorizar la carpeta personal completa (ni un ancestro de ella)';
    if (isInside(h, p, lib)) {
      const rel = lib.relative(h, p).split(lib.sep);
      if (rel.length === 1 && ['desktop', 'documents', 'downloads', 'onedrive', 'escritorio', 'documentos', 'descargas'].includes(rel[0].toLowerCase())) return 'Carpeta demasiado amplia: autoriza una subcarpeta concreta del proyecto';
    }
  }
  return null;
}

/** Capa 3: protegidos por nombre, aplicado a cada segmento de la ruta relativa. */
export function protectedReason(relSegments, { mode = 'read', extraDeny = [], allowGit = false } = {}) {
  const rel = relSegments.join('/');
  for (let i = 0; i < relSegments.length; i += 1) {
    const s = relSegments[i];
    if (isSecretFileName(s)) return 'archivo de credenciales o estado privado';
    if (isCredentialDirName(s)) return 'directorio de credenciales';
    if (!allowGit && s.toLowerCase() === '.git') return 'metadatos de Git (usa las herramientas git.*)';
  }
  if (hasPublishBlockedSegment(rel)) return 'directorio privado del proyecto';
  if (mode === 'write' && relSegments.some((s) => s.toLowerCase() === 'node_modules')) return 'node_modules es de solo lectura';
  if (matchesAny(extraDeny, rel)) return 'bloqueada por la configuración del proyecto';
  return null;
}

function realpathOfNearest(abs) {
  // realpath del ancestro existente más cercano + el resto sin resolver (para rutas que aún no existen)
  const rest = [];
  let cur = abs;
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest.reverse()); } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw err.pathInvalid('No se puede resolver la ruta');
      const parent = path.dirname(cur);
      if (parent === cur) throw err.pathInvalid('No se puede resolver la ruta');
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * Resuelve una ruta pedida por un agente dentro de un proyecto autorizado.
 * project = { root (absoluta), deny?: string[] }.  mode: 'read' | 'write'.
 * Devuelve { abs, rel, segments } o lanza BridgeError.
 */
export function resolveInProject(project, input, { mode = 'read', allowGit = false } = {}) {
  const { segments, absoluteHint } = checkPathString(input);
  const root = project.root;
  let candidate;
  if (absoluteHint) {
    if (/^[A-Za-z]:/.test(input) && process.platform !== 'win32') throw err.pathOutside();
    candidate = path.resolve(input.replace(/\\/g, path.sep));
  } else {
    candidate = path.join(root, ...segments);
  }
  if (!isInside(root, candidate)) throw err.pathOutside();
  const relSegs = path.relative(root, candidate).split(path.sep).filter(Boolean);
  const why = protectedReason(relSegs, { mode, extraDeny: project.deny, allowGit });
  if (why) throw err.pathDenied(`Ruta protegida (${why})`);
  // Capa 4: symlinks/junctions. El destino real debe seguir dentro de la raíz real y no ser un protegido.
  const realRoot = fs.realpathSync.native(root);
  const realCand = realpathOfNearest(candidate);
  if (!isInside(realRoot, realCand)) throw err.pathOutside('La ruta resuelve (enlace simbólico/junction) fuera del proyecto');
  const realRel = path.relative(realRoot, realCand).split(path.sep).filter(Boolean);
  const why2 = protectedReason(realRel, { mode, extraDeny: project.deny, allowGit });
  if (why2) throw err.pathDenied(`Ruta protegida (${why2})`);
  return { abs: realCand, rel: realRel.join('/'), segments: realRel };
}
