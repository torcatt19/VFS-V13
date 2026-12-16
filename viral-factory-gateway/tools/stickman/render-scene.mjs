#!/usr/bin/env node
// Trabajador de VFS para Stickman Video Director (estilo B1 «Minimal Line Art», MIT, github.com/kaomei/stickman-video-director).
// Lo lanza el Gateway (adaptador `stickman`) con un spec JSON de UNA escena y devuelve un MP4 SIN audio ni subtítulos:
// la voz, la música y los subtítulos los pone el montaje de VFS. Usa el motor de dibujo del propio repositorio
// (loadProject + painter: validación de capas, rejilla de papel, poses y props originales) y FFmpeg para codificar.
//   node render-scene.mjs --skill <carpeta skills/directing-stickman-videos> --spec escena.json --out clip.mp4
// Sin red, sin claves, sin coste. Imprime una línea JSON con el resultado.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const skill = path.resolve(arg('skill') || '');
const spec = JSON.parse(fs.readFileSync(arg('spec'), 'utf8'));
const out = path.resolve(arg('out') || 'stickman.mp4');
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const MAX_SEC = 30; // igual que STICKMAN_MAX_SEC en el adaptador
const TIMEOUT_RAW = Number(arg('timeout-ms')) || 0;
const TIMEOUT_MS = TIMEOUT_RAW > 0 ? Math.max(5000, TIMEOUT_RAW) : 0;

const PROPS = {
  idea: 'idea-bulb-crayon.png', time: 'calendar-crayon.png', camera: 'camera-handdrawn.png', video: 'clapper-crayon.png',
  note: 'idea-note-crayon.png', code: 'open-source-crayon.png', script: 'script-page-crayon.png', social: 'youtube-crayon.png',
};
const PROP_SIZE = { idea: [360, 440], time: [480, 440], camera: [600, 440], video: [480, 380], note: [440, 500], code: [360, 400], script: [370, 440], social: [600, 380] };

export function buildManifest(s) {
  const portrait = s.aspect === '9:16';
  const width = portrait ? 720 : 1280, height = portrait ? 1280 : 720;
  const dur = Math.max(2, Math.min(MAX_SEC, Number(s.durationSec) || 4));
  const pose = [0, 1, 2].includes(s.pose) ? s.pose : 0;
  const propKey = PROPS[s.prop] ? s.prop : 'idea';
  const [pw, ph] = PROP_SIZE[propKey];
  const title = String(s.title || '').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 28) || 'IDEA';
  // Plano de diseño: 1280 de ancho (vertical ≈ 2275 de alto). Se compone a mano para cada formato.
  const H = portrait ? Math.round(1280 * height / width) : 720;
  const L = portrait
    ? { title: { x: 110, y: 250, w: 1000, size: title.length > 14 ? 92 : 118 }, pose: { x: 320, y: 905, w: 640 }, prop: { x: 400, y: 470, w: 420 } }
    : { title: { x: 90, y: 120, w: 600, size: 62 }, pose: { x: 700, y: 60, w: 470 }, prop: { x: 170, y: 250, w: 220 } };
  const propH = Math.round(L.prop.w * ph / pw);
  const shot = {
    start: 0, end: dur + 0.4,
    layers: [
      { type: 'text', id: 'title', text: title, x: L.title.x, y: L.title.y, w: L.title.w, size: L.title.size, bold: true, keys: [{ t: 0, alpha: 0 }, { t: 0.35, alpha: 1 }] },
      { type: 'underline', id: 'title-line', x: L.title.x, y: L.title.y + L.title.size * 0.98, w: Math.min(L.title.w, title.length * L.title.size * 0.62), keys: [{ t: 0.2, progress: 0 }, { t: 0.8, progress: 1 }] },
      { type: 'pose', id: 'actor', pose, x: L.pose.x, y: L.pose.y, w: L.pose.w,
        motion: { role: 'actor', reason: 'El personaje entra y reacciona a la idea de la escena' },
        keys: (() => { const arr = [{ t: 0, x: L.pose.x + 60, alpha: 0 }, { t: 0.5, x: L.pose.x, alpha: 1 }]; let curT = 0.9; for (let k = 0; k < Math.ceil(dur / 1.2); k++) { const candidate = Number(Math.min(dur + 0.3, 0.9 + k * 1.2).toFixed(3)); if (candidate > curT + 0.05) { arr.push({ t: candidate, angle: k % 2 ? -0.035 : 0.035 }); curT = candidate; } } return arr; })() },
      { type: 'image', id: 'prop', path: `@b1/${PROPS[propKey]}`, x: L.prop.x, y: L.prop.y, w: L.prop.w, h: propH,
        motion: { role: 'prop', reason: 'El objeto que representa la idea aparece y flota' },
        keys: (() => { const arr = [{ t: 0.3, y: L.prop.y + 40, alpha: 0 }, { t: 0.9, y: L.prop.y, alpha: 1 }]; let curT = 0.9; for (let k = 0; k < Math.ceil(dur / 1.1); k++) { const candidate = Number(Math.min(dur + 0.3, 1.3 + k * 1.1).toFixed(3)); if (candidate > curT + 0.05) { arr.push({ t: candidate, y: L.prop.y + (k % 2 ? 0 : -14), angle: k % 2 ? 0.04 : -0.04 }); curT = candidate; } } return arr; })() },
      ...(portrait ? [] : [{ type: 'arrow', id: 'link', x: L.prop.x + L.prop.w + 30, y: L.prop.y + propH * 0.5, w: 230, keys: [{ t: 0.9, progress: 0 }, { t: 1.6, progress: 1 }] }]),
    ],
  };
  // Contrato vertical nativo del repositorio: cada capa importante dentro de una región segura por encima de los subtítulos.
  if (portrait) shot.portrait = {
    intent: 'Vertical nativo: título arriba, objeto de la idea en el centro y el personaje reaccionando abajo',
    regions: [
      { id: 'r-title', role: 'information', intent: 'Título corto de la escena con subrayado a mano', layer_ids: ['title', 'title-line'], region: { x: 100, y: 190, w: 1010, h: 250 } },
      { id: 'r-prop', role: 'prop', intent: 'Objeto que representa la idea y la flecha que lo une', layer_ids: ['prop'], region: { x: 300, y: 440, w: 820, h: 470 } },
      { id: 'r-actor', role: 'actor', intent: 'Personaje de palitos que entra y reacciona', layer_ids: ['actor'], region: { x: 200, y: 895, w: 900, h: 780 } },
    ],
  };
  return { version: 1, style: 'B1', width, height, fps: 30, voice: { path: 'silence.wav', lead: 0, tail: 0, contains_sfx: true }, captions: [{ start: 0.1, end: dur, text: title }], shots: [shot], _designHeight: H };
}

function silentWav(file, sec) {
  const rate = 16000, n = Math.round(sec * rate), buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  fs.writeFileSync(file, buf);
}

async function main() {
  if (!fs.existsSync(path.join(skill, 'scripts', 'autopilot-core.mjs'))) throw new Error(`No encuentro Stickman Video Director en ${skill}`);
  const { loadProject } = await import(pathToFileURL(path.join(skill, 'scripts', 'autopilot-core.mjs')).href);
  const { painter } = await import(pathToFileURL(path.join(skill, 'scripts', 'autopilot-render.mjs')).href);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vfs-stickman-'));
  try {
    const m = buildManifest(spec);
    const dur = m.shots[0].end;
    delete m._designHeight;
    silentWav(path.join(work, 'silence.wav'), dur);
    fs.writeFileSync(path.join(work, 'project.json'), JSON.stringify(m, null, 1));
    const p = loadProject(path.join(work, 'project.json'));
    const frame = await painter(p);
    const omitIds = p.captions.map((_, i) => `caption-${i}`); // los subtítulos los pone VFS
    const frames = Math.round(dur * p.fps);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const ff = spawn(FFMPEG, ['-v', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${p.width}x${p.height}`, '-framerate', String(p.fps), '-i', 'pipe:0', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    let err = ''; ff.stderr.on('data', (b) => { err = (err + b).slice(-1500); });
    let aborted = '';
    ff.stdin.on('error', (e) => { aborted = aborted || `FFmpeg cerró la entrada (${e.code || e.message}): ${err.slice(-300)}`; });
    const done = new Promise((res, rej) => { ff.on('error', rej); ff.on('close', (c) => (c === 0 && !aborted ? res() : rej(new Error(aborted || `FFmpeg: ${err}`)))); });
    done.catch(() => undefined); // se espera más abajo; evita un rechazo sin manejar si FFmpeg muere antes
    // Tiempo límite propio: corta también a FFmpeg (en Windows matar al padre no mata a los hijos).
    const watchdog = TIMEOUT_MS ? setTimeout(() => { aborted = `el dibujo superó ${Math.round(TIMEOUT_MS / 1000)} s`; ff.kill(); }, TIMEOUT_MS) : null;
    for (let i = 0; i < frames; i++) {
      if (aborted) break;
      const t = i / p.fps;
      await frame.prepare?.([t]);
      if (!ff.stdin.write(frame(t, { omitIds }).data())) await new Promise((r) => { ff.stdin.once('drain', r); ff.once('close', r); });
    }
    ff.stdin.end();
    try { await done; } finally { if (watchdog) clearTimeout(watchdog); }
    if (aborted) throw new Error(aborted);
    process.stdout.write(JSON.stringify({ ok: true, out, width: p.width, height: p.height, durationSec: dur, frames, style: 'B1', pose: spec.pose, prop: spec.prop }) + '\n');
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* carpeta temporal: se ignora */ }
  }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { process.stdout.write(JSON.stringify({ ok: false, error: String(e?.message || e).slice(0, 400) }) + '\n'); process.exit(1); });
