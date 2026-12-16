// Política de ejecución: decide si una orden (ejecutable + argumentos) se permite, la reescribe de forma
// segura y clasifica si requiere aprobación. Nada se pasa por shell. Todo argumento con forma de ruta se valida.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { err } from './errors.mjs';
import { resolveInProject } from './pathguard.mjs';
import { matchesAny } from './glob.mjs';

const NODE_OPTIONS = [/^--test$/, /^--check$/, /^--no-warnings$/, /^--trace-warnings$/, /^--enable-source-maps$/, /^--max-old-space-size=\d{2,5}$/, /^--test-timeout=\d{1,7}$/, /^--test-concurrency=\d{1,3}$/, /^--test-name-pattern=[^\0]{1,200}$/];
const NPM_RUN = new Set(['run', 'run-script']);
const NPM_TEST = new Set(['test', 't', 'tst']);
const NPM_LIST = new Set(['ls', 'list', 'outdated']);
const NPM_INSTALL = new Set(['install', 'i', 'add', 'ci', 'update', 'up', 'uninstall', 'remove', 'rm', 'un']);
const NPM_BAD_FLAGS = /^(-g|--global|--location(=.*)?|--prefix(=.*)?|--registry(=.*)?|--userconfig(=.*)?|--globalconfig(=.*)?|--cache(=.*)?|--workspaces?(=.*)?|-w|--script-shell(=.*)?|--shell(=.*)?|--yes|-y|--call|-c)$/i;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]{1,}:(?!\\)/; // http:, file:, pipe:, concat:, tcp://  (no confunde "C:\" ni "scale=1:2")
const PATHLIKE = /[\\/]|\.(mp4|m4a|mov|mkv|webm|avi|mp3|wav|aac|flac|ogg|png|jpe?g|gif|webp|srt|ass|vtt|txt|json|ts|js|mjs|ps1|bat)$/i;
const FF_DENY_OPTS = new Set(['-filter_script', '-filter_complex_script', '-attach', '-dump_attachment', '-passlogfile', '-report', '-progress', '-vstats_file', '-sdp_file', '-protocol_whitelist', '-safe', '-headers', '-user_agent', '-cookies']);
const FF_DENY_FILTERS = /\b(a?movie|sendcmd|zmq|textfile|fontfile|subtitles|readfile)\s*=|%\{/i;

const NO_NUL = (a) => typeof a === 'string' && !a.includes('\0') && a.length <= 4096;

function readScripts(project) {
  const manifestPath = path.join(project.root, 'package.json');
  let raw;

  try {
    raw = fs.readFileSync(manifestPath);
  } catch (e) {
    if (e.code === 'ENOENT') throw err.notFound('package.json no encontrado');
    throw err.unavailable('No se pudo leer package.json');
  }

  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw err.invalidArgs('package.json no contiene JSON valido');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw err.invalidArgs('package.json no contiene un objeto valido');
  }

  const scripts = parsed.scripts ?? {};
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) {
    throw err.invalidArgs('La propiedad scripts de package.json no es valida');
  }

  const sha256 = crypto.createHash('sha256').update(raw).digest('hex');
  return { scripts, integrity: { path: manifestPath, sha256 } };
}

export function verifyExecPlan(plan) {
  if (!plan?.integrity) return;

  let raw;
  try {
    raw = fs.readFileSync(plan.integrity.path);
  } catch {
    throw err.conflict('package.json cambio o dejo de estar disponible; solicita una nueva aprobacion');
  }

  const currentHash = crypto.createHash('sha256').update(raw).digest('hex');
  if (currentHash !== plan.integrity.sha256) {
    throw err.conflict('package.json cambio despues de preparar la operacion; solicita una nueva aprobacion');
  }
}

/**
 * Devuelve { exe, kind, cls, args, cwdAbs, label, writes[] , approvalReason|null } o lanza BridgeError.
 * cls = clase de operación usada para autoaprobación por proyecto (p. ej. "npm:run:test", "node:test", "ffmpeg").
 */
export function planExec({ exe, args, cwd = '.' }, { project, role, can }) {
  if (!Array.isArray(args) || !args.every(NO_NUL)) throw err.invalidArgs('args debe ser una lista de textos válidos');
  if (!role.proc.executables.includes(exe)) throw err.forbidden(`El rol ${role.id} no puede ejecutar ${exe}`);
  const cwdR = resolveInProject(project, cwd, { mode: 'read' });
  try { if (!fs.statSync(cwdR.abs).isDirectory()) throw new Error(); } catch { throw err.invalidArgs('cwd debe ser una carpeta existente del proyecto'); }
  const base = { exe, cwdAbs: cwdR.abs, writes: [] };

  if (exe === 'node') return { ...base, ...planNode(args, { project, role }) };
  if (exe === 'npm') return { ...base, ...planNpm(args, { project, role, can }) };
  if (exe === 'npx') {
    if (!can('install')) throw err.forbidden('npx descarga y ejecuta código: requiere el permiso install');
    if (!args.length || args[0].startsWith('-')) throw err.invalidArgs('npx: el primer argumento debe ser el paquete');
    if (args.some((a) => NPM_BAD_FLAGS.test(a))) throw err.forbidden('npx: opción no permitida');
    return { ...base, kind: 'install', cls: 'npx', args: ['--no-install', ...args], label: `npx ${args[0]}`, approvalReason: 'npx descarga y ejecuta código de terceros' };
  }
  if (exe === 'ffmpeg' || exe === 'ffprobe') return { ...base, ...planFfmpeg(exe, args, { project, role, can }) };
  if (exe === 'powershell') {
    if (!can('proc.powershell')) throw err.forbidden('Falta el permiso proc.powershell');
    if (args[0] !== '-File' || !args[1]) throw err.forbidden('PowerShell: solo se permite -File <script.ps1> [argumentos]');
    if (!/\.ps1$/i.test(args[1])) throw err.forbidden('PowerShell: el script debe ser .ps1');
    const s = resolveInProject(project, args[1], { mode: 'read' });
    if (!fs.existsSync(s.abs)) throw err.notFound('Script no encontrado');
    if (args.slice(2).some((a) => /^-(command|c|encodedcommand|ec|executionpolicy|ep|file|f)$/i.test(a))) throw err.forbidden('PowerShell: argumento no permitido');
    return { ...base, kind: 'powershell', cls: 'powershell:file', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', s.abs, ...args.slice(2)], label: `powershell ${s.rel}`, approvalReason: 'Ejecuta un script PowerShell del proyecto' };
  }
  throw err.forbidden(`Ejecutable no permitido: ${exe}`);
}

function planNode(args, { project, role }) {
  let i = 0; const opts = [];
  for (; i < args.length && args[i].startsWith('-'); i += 1) {
    if (!NODE_OPTIONS.some((re) => re.test(args[i]))) throw err.forbidden(`node: opción no permitida (${args[i].split('=')[0]})`);
    opts.push(args[i]);
  }
  const isTest = opts.includes('--test');
  if (role.proc.nodeOnlyTest && !isTest) throw err.forbidden(`El rol ${role.id} solo puede ejecutar node --test`);
  const rest = args.slice(i);
  if (!rest.length && !isTest) throw err.invalidArgs('node: indica un script del proyecto');
  const out = [];
  for (const a of rest) {
    if (a.startsWith('-') && isTest) { out.push(a); continue; }
    if (PATHLIKE.test(a) || out.length === 0) {
      const r = resolveInProject(project, a, { mode: 'read' });
      if (!isTest && out.length === 0 && !fs.existsSync(r.abs)) throw err.notFound('Script no encontrado');
      out.push(r.abs);
    } else out.push(a);
  }
  return { kind: 'run', cls: isTest ? 'node:test' : 'node:script', args: [...opts, ...out], label: `node ${isTest ? '--test' : (out[0] ? path.basename(out[0]) : '')}`, approvalReason: isTest ? 'Ejecuta las pruebas del proyecto (código del proyecto)' : 'Ejecuta un script Node del proyecto' };
}

function planNpm(args, { project, role, can }) {
  const sub = args[0];
  if (!sub) throw err.invalidArgs('npm: indica un subcomando');
  if (args.some((a) => NPM_BAD_FLAGS.test(a))) throw err.forbidden('npm: opcion no permitida');

  if (NPM_RUN.has(sub) || NPM_TEST.has(sub)) {
    const manifest = readScripts(project);
    const scripts = manifest.scripts;
    const name = NPM_TEST.has(sub) ? 'test' : args[1];

    if (!name || name.startsWith('-')) throw err.invalidArgs('npm run: falta el nombre del script');
    if (!Object.prototype.hasOwnProperty.call(scripts, name)) throw err.notFound(`El script "${name}" no existe en package.json`);
    if (typeof scripts[name] !== 'string') throw err.invalidArgs(`El script "${name}" no contiene un comando valido`);
    if (!role.proc.npmScripts.length || !matchesAny(role.proc.npmScripts, name)) throw err.forbidden(`El rol ${role.id} no puede ejecutar el script "${name}"`);

    const extra = NPM_TEST.has(sub) ? args.slice(1) : args.slice(2);
    return {
      kind: 'run',
      cls: `npm:run:${name}`,
      args: ['--ignore-scripts', 'run', name, ...(extra.length ? ['--', ...extra.filter((a) => a !== '--')] : [])],
      label: `npm run ${name}`,
      approvalReason: `Ejecuta el script "${name}" de package.json (codigo del proyecto)`,
      integrity: manifest.integrity,
    };
  }

  if (NPM_LIST.has(sub)) {
    return { kind: 'run', cls: 'npm:read', args: [sub, ...args.slice(1)], label: `npm ${sub}`, approvalReason: null };
  }

  if (NPM_INSTALL.has(sub)) {
    if (!can('install')) throw err.forbidden('Instalar dependencias requiere el permiso install');
    return {
      kind: 'install',
      cls: 'npm:install',
      args: [sub, '--ignore-scripts', ...args.slice(1).filter((a) => a !== '--ignore-scripts')],
      label: `npm ${sub}`,
      approvalReason: 'Instalar o cambiar dependencias modifica node_modules/package.json y descarga codigo externo',
    };
  }

  throw err.forbidden(`npm ${sub}: subcomando no permitido`);
}

const FRACTION = /^\d+(\.\d+)?\/\d+(\.\d+)?$/; // 16/9, 30000/1001: valores, no rutas
const EXT_END = /\.(mp4|m4a|mov|mkv|webm|avi|mp3|wav|aac|flac|ogg|png|jpe?g|gif|webp|srt|ass|vtt|txt|json|ts|js|mjs|ps1|bat)$/i;

function planFfmpeg(exe, args, { project, role, can }) {
  const final = []; const writes = [];
  let expectIn = false;
  const readPath = (a) => resolveInProject(project, a, { mode: 'read' }).abs;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith('-')) {
      if (FF_DENY_OPTS.has(a.split(':')[0].toLowerCase()) || a.startsWith('-/')) // ignora especificadores de flujo (-filter_script:v)
         throw err.forbidden(`${exe}: opción no permitida (${a})`);
      if (a === '-f' && /^concat$/i.test(args[i + 1] || '')) throw err.forbidden(`${exe}: el demuxer concat no está permitido (usa el filtro concat)`);
      expectIn = a === '-i';
      final.push(a); continue;
    }
    if (SCHEME.test(a)) throw err.forbidden(`${exe}: protocolos/URL no permitidos (${a.split(':')[0]}:)`);
    if (FF_DENY_FILTERS.test(a)) throw err.forbidden(`${exe}: filtro no permitido (podría leer archivos arbitrarios)`);
    const lavfi = expectIn && args[i - 2] === 'lavfi' && args[i - 3] === '-f'; // -f lavfi -i testsrc=... (fuente sintética)
    if (expectIn && !lavfi) { final.push(readPath(a)); expectIn = false; continue; }
    expectIn = false;
    if (lavfi) { final.push(a); continue; }
    if (a.includes('=')) {
      // valor de filtro/metadato: no puede esconder rutas ni un nombre de archivo con "=" (sería una salida sin validar)
      if (EXT_END.test(a) || /(^|[=:,;])\s*([A-Za-z]:[\\/]|\/)/.test(a) || /(^|[\\/=])\.\.([\\/]|$)/.test(a)) throw err.forbidden(`${exe}: valor con ruta ambigua o fuera del proyecto`);
      final.push(a); continue;
    }
    const pathLike = !FRACTION.test(a) && PATHLIKE.test(a);
    if (!pathLike) { final.push(a); continue; }
    if (exe === 'ffprobe') { final.push(readPath(a)); continue; }
    // ffmpeg: toda ruta que no sigue a -i es una SALIDA
    if (!can('fs.write')) throw err.forbidden(`El rol ${role.id} no puede escribir archivos`);
    if (!project.write) throw err.forbidden('El proyecto no tiene escritura autorizada');
    const r = resolveInProject(project, a, { mode: 'write' });
    if (!matchesAny(role.write, r.rel)) throw err.forbidden(`El rol ${role.id} no puede escribir ${r.rel}`);
    writes.push(r); final.push(r.abs);
  }
  const pre = exe === 'ffmpeg' ? ['-hide_banner', '-nostdin'] : ['-hide_banner'];
  return { kind: 'run', cls: exe, args: [...pre, ...final], label: exe, writes, approvalReason: null };
}
