#!/usr/bin/env node
// Detecta y verifica ffmpeg/ffprobe sin instalar ni modificar nada.
// Uso: node tools/maintenance/verify-ffmpeg.mjs [--json] [--root <proyecto>]
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const exe = (name, platform) => (platform === 'win32' ? `${name}.exe` : name);

export function run(file, args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err && typeof err.code === 'number' ? err.code : err ? -1 : 0, timedOut: !!(err && err.killed), stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/** Lee SOLO la línea FFMPEG_BIN de un .env (nunca otras variables). */
export function readFfmpegBinFromEnvFile(envFile) {
  try {
    const m = /^\s*FFMPEG_BIN\s*=\s*(.*?)\s*$/m.exec(fs.readFileSync(envFile, 'utf8'));
    return m ? m[1].replace(/^"(.*)"$/, '$1') : null;
  } catch { return null; }
}

export function buildCandidates({ root, env = process.env, platform = process.platform } = {}) {
  const list = []; const add = (p, source) => { if (p && !list.some((c) => c.path === p)) list.push({ path: p, source }); };
  add(env.FFMPEG_BIN, 'variable de entorno FFMPEG_BIN');
  if (root) add(readFfmpegBinFromEnvFile(path.join(root, 'viral-factory-gateway', '.env')), 'FFMPEG_BIN de viral-factory-gateway/.env');
  const name = exe('ffmpeg', platform);
  if (root) {
    const parent = path.dirname(root);
    for (const d of [path.join(parent, 'ffmpeg-9.1-essentials_build', 'bin'), path.join(parent, 'ffmpeg', 'bin'), path.join(root, 'ffmpeg-9.1-essentials_build', 'bin')]) add(path.join(d, name), 'carpeta conocida junto al proyecto');
  }
  if (platform === 'win32') {
    if (env.USERPROFILE) for (const base of [env.USERPROFILE, path.join(env.USERPROFILE, 'OneDrive')]) add(path.join(base, 'Desktop', 'Nueva carpeta (3)', 'ffmpeg-9.1-essentials_build', 'bin', name), 'Escritorio del usuario');
    add('C:\\ffmpeg\\bin\\ffmpeg.exe', 'ruta clásica C:\\ffmpeg');
  }
  for (const dir of String(env.PATH || '').split(path.delimiter)) { const d = dir.trim().replace(/^"(.*)"$/, '$1'); if (d) add(path.join(d, name), 'PATH'); }
  return list;
}

const firstLine = (s) => s.split(/\r?\n/)[0].trim();

export async function probe(file, kind) {
  if (!fs.existsSync(file)) return { found: false, works: false, path: file, reason: 'no existe' };
  const r = await run(file, ['-version']);
  if (r.timedOut) return { found: true, works: false, path: file, reason: 'tiempo de espera agotado' };
  if (!r.ok) return { found: true, works: false, path: file, reason: `terminó con código ${r.code}` };
  const line = firstLine(r.stdout);
  const m = new RegExp(`^${kind} version (\\S+)`, 'i').exec(line);
  if (!m) return { found: true, works: false, path: file, reason: 'la salida no parece de ' + kind };
  return { found: true, works: true, path: file, version: m[1], banner: line };
}

export async function detect({ root, env = process.env, platform = process.platform, extraCandidates = [] } = {}) {
  const candidates = [...extraCandidates.map((p) => ({ path: p, source: 'explícito' })), ...buildCandidates({ root, env, platform })];
  const tried = []; let ffmpeg = null;
  for (const c of candidates) { const p = await probe(c.path, 'ffmpeg'); tried.push({ ...c, found: p.found, works: !!p.works, reason: p.reason }); if (p.works) { ffmpeg = { ...p, source: c.source }; break; } }
  let ffprobe = null;
  if (ffmpeg) {
    const sibling = path.join(path.dirname(ffmpeg.path), exe('ffprobe', platform));
    let p = await probe(sibling, 'ffprobe');
    if (!p.works) for (const dir of String(env.PATH || '').split(path.delimiter)) { if (!dir.trim()) continue; const q = await probe(path.join(dir.trim(), exe('ffprobe', platform)), 'ffprobe'); if (q.works) { p = q; break; } }
    ffprobe = p.works ? p : { ...p, reason: p.reason || 'no encontrado' };
  }
  const capabilities = { encoders: {}, hwaccels: [] };
  if (ffmpeg) {
    const enc = await run(ffmpeg.path, ['-hide_banner', '-encoders']);
    for (const n of ['libx264', 'libx265', 'libsvtav1', 'aac', 'libmp3lame', 'h264_nvenc', 'h264_qsv', 'h264_amf']) capabilities.encoders[n] = new RegExp(`\\s${n}\\s`).test(enc.stdout);
    const hw = await run(ffmpeg.path, ['-hide_banner', '-hwaccels']);
    capabilities.hwaccels = hw.stdout.split(/\r?\n/).slice(1).map((s) => s.trim()).filter(Boolean);
  }
  return { ok: !!(ffmpeg && ffprobe && ffprobe.works), ffmpeg, ffprobe, capabilities, candidatesTried: tried.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootArg = process.argv.indexOf('--root');
  const root = rootArg >= 0 ? path.resolve(process.argv[rootArg + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const r = await detect({ root });
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`FFmpeg : ${r.ffmpeg ? `${r.ffmpeg.path}\n         versión ${r.ffmpeg.version} (origen: ${r.ffmpeg.source})` : 'NO ENCONTRADO'}`);
    console.log(`FFprobe: ${r.ffprobe && r.ffprobe.works ? `${r.ffprobe.path}\n         versión ${r.ffprobe.version}` : 'NO ENCONTRADO'}`);
    if (r.ffmpeg) { console.log('Codificadores:', Object.entries(r.capabilities.encoders).map(([k, v]) => `${k}=${v ? 'sí' : 'no'}`).join(' ')); console.log('Aceleración :', r.capabilities.hwaccels.join(', ') || 'ninguna'); }
    console.log(r.ok ? 'RESULTADO: correcto' : 'RESULTADO: incompleto (no se instaló ni cambió nada)');
  }
  process.exit(r.ok ? 0 : 1);
}
