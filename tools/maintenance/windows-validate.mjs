#!/usr/bin/env node
// Validacion del entorno de Viral Factory Studio en TU PC. SOLO LECTURA: no instala, no escribe, no detiene procesos.
// Uso:  node tools/maintenance/windows-validate.mjs [--root <proyecto>] [--json] [--run-tests]
//   --run-tests  ademas ejecuta las pruebas puras de Node (herramientas y Bridge). Es lo unico que crea procesos de prueba.
// Nunca imprime valores de .env: solo indica si ciertas variables estan definidas (si/no).
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkProject } from './check-project.mjs';
import { detect } from './verify-ffmpeg.mjs';

const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const ENV_NAMES = ['DATABASE_URL', 'LICENSE_TOKENS', 'FFMPEG_BIN', 'ADMIN_API_KEY'];

/** Devuelve, para cada nombre, si el .env lo define con valor no vacio. NUNCA devuelve el valor. */
export function envDefined(envFile, names = ENV_NAMES) {
  const out = {};
  let text = '';
  try { text = fs.readFileSync(envFile, 'utf8'); } catch { return { archivo: false, variables: Object.fromEntries(names.map((n) => [n, false])) }; }
  for (const n of names) {
    const m = new RegExp(`^[ \\t]*${n}[ \\t]*=[ \\t]*(.*?)[ \\t]*\\r?$`, 'm').exec(text);
    out[n] = !!(m && m[1].replace(/^["']|["']$/g, '').length > 0 && !m[0].trimStart().startsWith('#'));
  }
  return { archivo: true, variables: out };
}

export function probePort(port, host = '127.0.0.1', timeoutMs = 800) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeoutMs, () => done('libre'));
    s.once('connect', () => done('en_uso'));
    s.once('error', () => done('libre'));
  });
}

/** Detecta la(s) GPU de forma pasiva (solo lectura). nvidia-smi si existe; si no, el nombre que informa el sistema. */
export function detectGpu(platform = process.platform) {
  const run = (cmd, args) => { try { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 8000, windowsHide: true }); return r.status === 0 ? String(r.stdout || '') : ''; } catch { return ''; } };
  const smi = run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  if (smi.trim()) return smi.trim().split(/\r?\n/).map((l) => { const [name, mb] = l.split(',').map((x) => x.trim()); return { nombre: name, vramMB: Number(mb) || null, fuente: 'nvidia-smi' }; });
  if (platform === 'win32') {
    const ps = run('powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name']);
    const names = ps.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (names.length) return names.map((n) => ({ nombre: n, vramMB: null, fuente: 'Windows (sin VRAM fiable: usa nvidia-smi si es NVIDIA)' }));
  }
  return [];
}

async function healthOf(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/v1/health`, { signal: AbortSignal.timeout(2500) });
    const j = await r.json();
    return { http: r.status, ok: j.ok === true, version: j.version ?? null, persistenceMode: j.persistenceMode ?? null, servicio: j.service ?? null };
  } catch (e) { return { error: 'sin respuesta' }; }
}

export async function validate({ root, runTests = false, platform = process.platform } = {}) {
  const checks = []; const add = (id, ok, detalle = '', nivel = 'error') => checks.push({ id, ok, nivel: ok ? 'ok' : nivel, detalle });
  const gw = path.join(root, 'viral-factory-gateway');
  const major = Number(process.versions.node.split('.')[0]);
  add('sistema', platform === 'win32', `plataforma=${platform}`, 'aviso');
  add('node_version', major >= 22, `Node ${process.versions.node} (el Bridge exige >= 22)`);
  const pr = checkProject(root);
  for (const c of pr.checks) add('proyecto:' + c.id, c.ok, c.detail);
  const ff = await detect({ root });
  add('ffmpeg', !!ff.ffmpeg, ff.ffmpeg ? `${ff.ffmpeg.path} (v${ff.ffmpeg.version})` : 'no encontrado');
  add('ffprobe', !!(ff.ffprobe && ff.ffprobe.works), ff.ffprobe && ff.ffprobe.works ? `v${ff.ffprobe.version}` : 'no encontrado');
  add('deps_studio', exists(path.join(root, 'node_modules', 'vite')), 'node_modules\\vite del Web Studio');
  add('deps_gateway', exists(path.join(gw, 'node_modules', 'tsx')), 'node_modules\\tsx del Gateway');
  add('deps_gateway_pg', exists(path.join(gw, 'node_modules', 'pg')), 'paquete `pg` (obligatorio desde la Fase 4b, tambien en modo JSON; si falta: npm install en viral-factory-gateway)');
  const env = envDefined(path.join(gw, '.env'));
  add('gateway_env', env.archivo, env.archivo ? 'viral-factory-gateway\\.env existe (valores no leidos)' : 'no existe viral-factory-gateway\\.env', 'aviso');
  const ports = {};
  for (const [name, p] of [['gateway', 8787], ['studio', 3000], ['bridge', 8788]]) ports[name] = await probePort(p);
  const health = ports.gateway === 'en_uso' ? await healthOf(8787) : null;
  const tests = [];
  if (runTests) {
    const run = (label, files) => {
      const r = spawnSync(process.execPath, ['--test', ...files], { cwd: root, encoding: 'utf8', timeout: 240000, windowsHide: true });
      const num = (k) => Number((new RegExp(`^# ${k} (\\d+)`, 'm').exec(r.stdout) || [])[1] ?? NaN);
      tests.push({ suite: label, tests: num('tests'), pasan: num('pass'), fallan: num('fail'), omitidas: num('skipped'), salida: r.status });
    };
    run('herramientas', ['tools/guard/guard.test.mjs', 'tools/backup/backup.test.mjs', 'tools/maintenance/maintenance.test.mjs']);
    const bridgeDir = path.join(root, 'viral-factory-bridge', 'test');
    if (exists(bridgeDir)) run('bridge', fs.readdirSync(bridgeDir).filter((f) => f.endsWith('.test.mjs')).map((f) => path.join('viral-factory-bridge', 'test', f)));
  }
  const gpu = detectGpu(platform);
  add('gpu', gpu.length > 0, gpu.length ? gpu.map((g) => `${g.nombre}${g.vramMB ? ` (${g.vramMB} MB)` : ''}`).join('; ') : 'no detectada (necesaria para generar video con modelos abiertos locales)', 'aviso');
  const bloqueantes = checks.filter((c) => !c.ok && c.nivel === 'error').map((c) => c.id);
  return { ok: bloqueantes.length === 0 && tests.every((t) => t.fallan === 0), bloqueantes, gpu, checks, env: env.variables, puertos: ports, gatewayHealth: health, pruebas: tests };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--root');
  const root = i >= 0 ? path.resolve(process.argv[i + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const r = await validate({ root, runTests: process.argv.includes('--run-tests') });
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else {
    for (const c of r.checks) console.log(`[${c.ok ? 'OK' : c.nivel === 'aviso' ? 'AVISO' : 'FALLA'}] ${c.id}: ${c.detalle}`);
    console.log('Variables definidas en .env (si/no):', Object.entries(r.env).map(([k, v]) => `${k}=${v ? 'si' : 'no'}`).join(' '));
    console.log('Puertos:', Object.entries(r.puertos).map(([k, v]) => `${k}=${v}`).join(' '), r.gatewayHealth ? `| Gateway: ${JSON.stringify(r.gatewayHealth)}` : '');
    for (const t of r.pruebas) console.log(`Pruebas ${t.suite}: ${t.pasan}/${t.tests} OK, ${t.fallan} fallan, ${t.omitidas} omitidas`);
    console.log(r.ok ? 'RESULTADO: entorno listo (no se instalo ni cambio nada)' : `RESULTADO: faltan cosas: ${r.bloqueantes.join(', ') || 'pruebas fallidas'} (no se instalo ni cambio nada)`);
  }
  process.exit(r.ok ? 0 : 1);
}
