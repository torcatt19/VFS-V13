#!/usr/bin/env node
// Importa al Gateway los clips generados en Kaggle (clip_01.mp4, clip_02.mp4… = escena 1, 2…) y produce el vídeo final:
// escenas con clip generativo → tu clip; escenas sin clip → modo «auto» (imagen IA + 2.5D, stock o texto, según lo que tengas).
//   set VF_TOKEN=<tu token>     (variable de entorno; nunca se imprime)
//   node import_clips.mjs --script guion.txt --clips carpeta_o_vfs_clips.zip [--aspect 9:16] [--gateway http://127.0.0.1:8787] [--out video_final.mp4]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };

export function clipNumber(name) {
  const m = /^clip_(\d{1,3})\.mp4$/i.exec(name);
  return m ? Number(m[1]) : null;
}

/** Una entrada de sceneMedia por escena: clip subido si existe; si no, «auto». */
export function buildSceneMedia(sceneCount, uploaded /* Map<number,url> */) {
  return Array.from({ length: sceneCount }, (_, i) => (uploaded.has(i + 1) ? { kind: 'video', url: uploaded.get(i + 1) } : { kind: 'auto' }));
}

function extractZip(zipPath) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vfs_clips_'));
  for (const [cmd, args] of [['tar', ['-xf', zipPath, '-C', dir]], ['unzip', ['-o', '-q', zipPath, '-d', dir]]]) {
    const r = spawnSync(cmd, args, { stdio: 'ignore' });
    if (r.status === 0) return dir;
  }
  throw new Error('No pude descomprimir el .zip (prueba a extraerlo tú y pasa la carpeta con --clips).');
}

function findClips(dir) {
  const found = new Map();
  const walk = (d, depth) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (e.isFile()) { const n = clipNumber(e.name); if (n && !found.has(n)) found.set(n, p); }
    }
  };
  walk(dir, 0);
  return found;
}

async function main() {
  const token = process.env.VF_TOKEN;
  if (!token) throw new Error('Falta la variable de entorno VF_TOKEN (tu token del Gateway).');
  const gw = arg('gateway', 'http://127.0.0.1:8787').replace(/\/+$/, '');
  const aspect = arg('aspect', '9:16') === '16:9' ? '16:9' : '9:16';
  const scriptFile = arg('script'); const clipsArg = arg('clips');
  if (!scriptFile || !clipsArg) throw new Error('Uso: --script guion.txt --clips carpeta_o_zip');
  const script = fs.readFileSync(scriptFile, 'utf8');
  const H = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const api = async (p, init) => {
    const r = await fetch(gw + p, { ...init, headers: { ...H, ...(init?.headers || {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${p} → HTTP ${r.status}: ${String(j.error || '').slice(0, 200)}`);
    return j;
  };
  const plan = (await api('/v1/render/produce-local/plan', { method: 'POST', body: JSON.stringify({ script, visualMood: 'cinematic' }) })).plan;
  const dir = clipsArg.toLowerCase().endsWith('.zip') ? extractZip(clipsArg) : clipsArg;
  const clips = findClips(dir);
  if (!clips.size) throw new Error('No encontré archivos clip_NN.mp4 en esa ruta.');
  const uploaded = new Map();
  for (const [n, file] of [...clips.entries()].sort((a, b) => a[0] - b[0])) {
    if (n > plan.scenes.length) { console.log(`clip_${n} sobra (el guion tiene ${plan.scenes.length} escenas); se ignora.`); continue; }
    const buf = fs.readFileSync(file);
    if (buf.length > 20 * 1024 * 1024) { console.log(`clip_${n} pesa más de 20 MB; se omite (la escena irá en modo auto).`); continue; }
    const up = await api('/v1/media/upload', { method: 'POST', body: JSON.stringify({ base64: buf.toString('base64'), mimeType: 'video/mp4', filename: path.basename(file) }) });
    uploaded.set(n, up.asset.url);
    console.log(`Subido clip_${String(n).padStart(2, '0')}.mp4`);
  }
  const sceneMedia = buildSceneMedia(plan.scenes.length, uploaded);
  const body = { script, aspectRatio: aspect, visualMood: 'cinematic', music: 'auto', sceneMedia, idempotencyKey: `kaggle-import-${Date.now()}` };
  const started = await api('/v1/render/produce-local', { method: 'POST', body: JSON.stringify(body) });
  let job = started.job;
  for (let i = 0; i < 900 && !['completed', 'failed', 'cancelled'].includes(job.status); i++) {
    await new Promise((r) => setTimeout(r, 2000));
    job = (await api(`/v1/render/jobs/${job.id}`)).job;
  }
  if (job.status !== 'completed') throw new Error(`La producción terminó en «${job.status}»: ${String(job.error || '').slice(0, 200)}`);
  for (const s of job.result?.sceneSources || []) console.log(`Escena ${s.scene}: pediste ${s.requested}, se usó ${s.used}${s.fallbackReason ? ` (${s.fallbackReason})` : ''}`);
  const dl = await fetch(gw + job.outputUrl, { headers: { authorization: `Bearer ${token}` } });
  const out = arg('out', 'video_final.mp4');
  fs.writeFileSync(out, Buffer.from(await dl.arrayBuffer()));
  console.log(`Vídeo guardado en ${out}`);
}

if (process.argv[1]?.endsWith('import_clips.mjs')) main().catch((e) => { console.error('Error:', e.message); process.exit(1); });
