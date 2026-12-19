// Escenas dibujadas con Blender como complemento de la ruta local: cuando una escena no tiene
// vídeo ni imagen, en vez de solo una tarjeta de texto se renderiza un concepto animado
// (crecimiento, red de ideas) o el stickman con un gesto acorde a la frase.
// Si Blender no está o falla, devuelve null y el flujo sigue exactamente como antes.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type ConceptKit = 'growth' | 'network';
export type StickAnim = 'idle' | 'talk' | 'explain' | 'point' | 'walk' | 'surprise' | 'celebrate' | 'think' | 'shrug';
export type BlenderScenePick = { kind: 'concept'; kit: ConceptKit } | { kind: 'stickman'; anim: StickAnim };

const GATEWAY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ASSETS_DIR = path.join(GATEWAY_ROOT, 'assets', 'blender');
const CACHE_DIR = path.join(GATEWAY_ROOT, 'data', 'blender-cache');
/** Duración máxima que se renderiza de verdad; el resto se completa repitiendo el clip (más rápido). */
const MAX_RENDER_SEC = 8;

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const RULES: Array<{ re: RegExp; pick: BlenderScenePick }> = [
  { re: /\b(crec\w*|aument\w*|sub(e|ir|io|ieron)|ventas?|ganancia\w*|ingreso\w*|dinero|porcentaje|%|duplic\w*|triplic\w*|record|exito financiero|invers\w*|rentab\w*|grow\w*|increas\w*|rising|chart|graph|revenue|profit|sales|money|stats|statistic\w*|percent\w*)/, pick: { kind: 'concept', kit: 'growth' } },
  { re: /\b(red(es)?|conect\w*|conexion\w*|tecnolog\w*|internet|sistema\w*|algoritmo\w*|datos|inteligencia artificial|\bia\b|neurona\w*|cerebro|comunidad|vinculo\w*|network\w*|connect\w*|technolog\w*|data|digital|algorithm\w*|nodes?|system\w*|circuit\w*)/, pick: { kind: 'concept', kit: 'network' } },
  { re: /\b(lo logr\w*|exito|gan(o|amos|aste)|celebr\w*|felicidad|victoria|por fin|success\w*|celebrat\w*|winning|achiev\w*)/, pick: { kind: 'stickman', anim: 'celebrate' } },
  { re: /(\?|\bpor que\b|\bpregunta\w*|\bimagina\w*|\bpiensa\w*|\bsabias\b|question|thinking|wonder\w*|curious)/, pick: { kind: 'stickman', anim: 'think' } },
  { re: /\b(increible|sorprend\w*|impactante|nadie sabe|secreto|wow|surpris\w*|shock\w*|amaz\w*)/, pick: { kind: 'stickman', anim: 'surprise' } },
  { re: /\b(mira|fijate|este|esta|aqui|observa)\b/, pick: { kind: 'stickman', anim: 'point' } },
  { re: /\b(camin\w*|viaj\w*|recorr\w*|avanz\w*|paso a paso)/, pick: { kind: 'stickman', anim: 'walk' } },
  { re: /\b(no se|quiza|depende|tal vez)\b/, pick: { kind: 'stickman', anim: 'shrug' } },
];

/** Etiqueta del Director: "[dibujo:growth] frase" → elección explícita. */
export function parseDrawingTag(text: string): { pick: BlenderScenePick | null; rest: string } {
  const m = /^\s*\[dibujo:([a-z_]{3,24})\]\s*/.exec(String(text || ''));
  if (!m) return { pick: null, rest: String(text || '') };
  const rest = String(text).slice(m[0].length);
  const tag = m[1];
  if (tag === 'growth' || tag === 'network') return { pick: { kind: 'concept', kit: tag }, rest };
  const anim = tag.startsWith('stickman_') ? tag.slice(9) : '';
  const ANIMS: StickAnim[] = ['idle', 'talk', 'explain', 'point', 'walk', 'surprise', 'celebrate', 'think', 'shrug'];
  return { pick: (ANIMS as string[]).includes(anim) ? { kind: 'stickman', anim: anim as StickAnim } : null, rest };
}

/** Elige la escena dibujada para una frase. Por defecto, el stickman explicando. */
export function pickBlenderScene(text: string): BlenderScenePick {
  const tagged = parseDrawingTag(text);
  if (tagged.pick) return tagged.pick;
  text = tagged.rest;
  const raw = String(text || '');

  // La elección explícita del Director tiene prioridad sobre las heurísticas.
  const explicit = /\[dibujo:(growth|network|stickman_explain|stickman_talk|stickman_point|stickman_think|stickman_surprise|stickman_celebrate|stickman_walk|stickman_shrug)\]/i.exec(raw);
  const drawing = explicit?.[1]?.toLowerCase();

  const drawingPicks: Record<string, BlenderScenePick> = {
    growth: { kind: 'concept', kit: 'growth' },
    network: { kind: 'concept', kit: 'network' },
    stickman_explain: { kind: 'stickman', anim: 'explain' },
    stickman_talk: { kind: 'stickman', anim: 'talk' },
    stickman_point: { kind: 'stickman', anim: 'point' },
    stickman_think: { kind: 'stickman', anim: 'think' },
    stickman_surprise: { kind: 'stickman', anim: 'surprise' },
    stickman_celebrate: { kind: 'stickman', anim: 'celebrate' },
    stickman_walk: { kind: 'stickman', anim: 'walk' },
    stickman_shrug: { kind: 'stickman', anim: 'shrug' },
  };

  if (drawing && drawingPicks[drawing]) {
    return drawingPicks[drawing];
  }

  // Sin orden explícita, conserva el comportamiento automático anterior.
  const t = norm(raw);
  for (const r of RULES) if (r.re.test(t)) return r.pick;
  return { kind: 'stickman', anim: 'explain' };
}

export function blenderEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = String(env.VF_BLENDER || "auto").toLowerCase();
  if (v === "off") return false;
  // Bajo el corredor de pruebas de Node, solo si se pide expresamente (las pruebas existentes esperan la tarjeta).
  if (env.NODE_TEST_CONTEXT && v !== "on") return false;
  return true;
}

/** Busca blender.exe: VF_BLENDER_BIN o tools/blender-portable/<versión>/blender.exe junto al proyecto. */
export function findBlenderBin(env: NodeJS.ProcessEnv = process.env): string | null {
  const fromEnv = String(env.VF_BLENDER_BIN || '').trim().replace(/^"(.*)"$/, '$1');
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const portable = path.join(GATEWAY_ROOT, '..', 'tools', 'blender-portable');
  try {
    for (const d of fs.readdirSync(portable)) {
      const exe = path.join(portable, d, process.platform === 'win32' ? 'blender.exe' : 'blender');
      if (fs.existsSync(exe)) return exe;
    }
  } catch {
    /* sin carpeta portable */
  }
  return null;
}

function run(bin: string, args: string[], timeoutMs: number, cwd?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { shell: false, stdio: ['ignore', 'ignore', 'pipe'], cwd, windowsHide: true });
    let tail = '';
    child.stderr?.on('data', (c: Buffer) => { tail = (tail + c.toString('utf8')).slice(-2000); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('tiempo agotado')); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`código ${code}: ${tail.slice(-300)}`)); });
  });
}

export interface BlenderRenderOptions {
  text: string;
  durationSec: number;
  aspect: '9:16' | '16:9';
  ffmpegBin: string;
  outPath: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/**
 * Renderiza la escena dibujada para `text` y la deja en `outPath` (MP4 H.264, 1080 de ancho o alto).
 * Devuelve la elección usada o null si Blender no está disponible o falla (el llamador sigue con su respaldo).
 */
export async function renderBlenderScene(o: BlenderRenderOptions): Promise<BlenderScenePick | null> {
  const env = o.env || process.env;
  if (!blenderEnabled(env)) return null;
  const bin = findBlenderBin(env);
  if (!bin) return null;
  const pick = pickBlenderScene(o.text);
  const script = pick.kind === 'concept' ? 'render_concept.py' : 'render_stickman.py';
  const scriptPath = path.join(ASSETS_DIR, script);
  const blend = path.join(ASSETS_DIR, 'stickman.blend');
  if (!fs.existsSync(scriptPath) || (pick.kind === 'stickman' && !fs.existsSync(blend))) return null;

  const renderSec = Math.min(pick.kind === 'concept' ? 4 : MAX_RENDER_SEC, Math.max(1.5, o.durationSec));
  const [w, h] = o.aspect === '16:9' ? [960, 540] : [540, 960]; // se renderiza a media resolución y se amplía (4 veces más rápido)
  const seed = parseInt(crypto.createHash('sha1').update(o.text).digest('hex').slice(0, 6), 16) % 1000;
  const cacheKey = crypto.createHash('sha1').update(JSON.stringify({ pick, renderSec, w, h, seed: pick.kind === 'concept' ? seed : seed % 5, v: 2 })).digest('hex').slice(0, 20);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cached = path.join(CACHE_DIR, `${cacheKey}.mp4`);

  const timeoutMs = o.timeoutMs ?? 80_000;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_blender_'));
  try {
    if (!fs.existsSync(cached)) {
      const frames = path.join(work, 'frames');
      const common = ['--duration', renderSec.toFixed(2), '--out', frames, '--fps', '30', '--width', String(w), '--height', String(h)];
      const args = pick.kind === 'concept'
        ? ['-b', '--factory-startup', '--python', scriptPath, '--', '--kit', pick.kit, '--seed', String(seed), ...common]
        : ['-b', blend, '--python', scriptPath, '--', '--anim', pick.anim, '--theme', String(seed % 5), ...common];
      // Blender se bloquea alguna vez al arrancar el render (visto con la GT 710): un segundo intento basta.
      try { await run(bin, args, timeoutMs, ASSETS_DIR); } catch {
        fs.rmSync(frames, { recursive: true, force: true });
        await run(bin, args, timeoutMs, ASSETS_DIR);
      }
      const tmpOut = path.join(work, 'clip.mp4');
      await run(o.ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', '30', '-i', path.join(frames, 'frame_%04d.png'),
        '-vf', `scale=${w * 2}:${h * 2}:flags=lanczos,format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', tmpOut], 120_000);
      fs.copyFileSync(tmpOut, cached);
    }
    // Ajusta a la duración pedida: el muñeco repite el gesto; un concepto (gráfica, red) se queda en su estado final, no vuelve a empezar.
    const hold = pick.kind === 'concept';
    await run(o.ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-y', ...(hold ? [] : ['-stream_loop', '-1']), '-i', cached, ...(hold ? ['-vf', `tpad=stop_mode=clone:stop_duration=${Math.max(1, o.durationSec).toFixed(2)}`] : []), '-t', Math.max(1, o.durationSec).toFixed(2),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-an', o.outPath], 120_000);
    return pick;
  } catch {
    return null;
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* temporal */ }
  }
}
