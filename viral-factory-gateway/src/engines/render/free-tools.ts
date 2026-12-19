// Herramientas gratuitas locales que mejoran cada recurso antes de montarlo.
// - Real-ESRGAN (ncnn-vulkan): agranda fotos/imágenes pequeñas (2×) para que no se vean borrosas a 1080×1920.
// - RIFE (ncnn-vulkan): duplica los fotogramas de clips con pocos fps (<24) para un movimiento fluido.
// - PySceneDetect: en vídeos largos de stock elige el plano más largo (sin cortes a mitad) en vez del inicio.
// Todo es opcional: si una herramienta no está o falla, el archivo se devuelve sin tocar (comportamiento de hoy).
// Se desactiva con VF_FREE_TOOLS=off (y bajo el corredor de pruebas de Node salvo VF_FREE_TOOLS=on).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GATEWAY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TOOLS_DIR = path.join(GATEWAY_ROOT, '..', 'tools');

export interface FreeToolPaths { realesrgan: string | null; rife: string | null; rifeModel: string | null; scenedetect: string | null }

export function findFreeTools(env: NodeJS.ProcessEnv = process.env): FreeToolPaths {
  const pick = (envKey: string, rel: string): string | null => {
    const e = String(env[envKey] || '').trim().replace(/^"(.*)"$/, '$1');
    if (e && fs.existsSync(e)) return e;
    const p = path.join(TOOLS_DIR, rel);
    return fs.existsSync(p) ? p : null;
  };
  const win = process.platform === 'win32';
  return {
    realesrgan: pick('VF_REALESRGAN_BIN', win ? 'realesrgan/realesrgan-ncnn-vulkan.exe' : 'realesrgan/realesrgan-ncnn-vulkan'),
    rife: pick('VF_RIFE_BIN', win ? 'rife/rife-ncnn-vulkan.exe' : 'rife/rife-ncnn-vulkan'),
    rifeModel: pick('VF_RIFE_MODEL', 'rife/rife-v4.6'),
    scenedetect: pick('VF_SCENEDETECT_BIN', win ? 'pyenv/Scripts/scenedetect.exe' : 'pyenv/bin/scenedetect'),
  };
}

export function freeToolsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = String(env.VF_FREE_TOOLS || 'auto').toLowerCase();
  if (v === 'off') return false;
  if (env.NODE_TEST_CONTEXT && v !== 'on') return false;
  return true;
}

function run(bin: string, args: string[], timeoutMs: number, cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], cwd, windowsHide: true });
    let out = '';
    let err = '';
    child.stdout?.on('data', (c: Buffer) => { out = (out + c.toString('utf8')).slice(-200_000); });
    child.stderr?.on('data', (c: Buffer) => { err = (err + c.toString('utf8')).slice(-4000); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('tiempo agotado')); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve(out + err) : reject(new Error(`código ${code}: ${err.slice(-300)}`)); });
  });
}

export function ffprobeBinFor(ffmpegBin: string): string {
  const clean = String(ffmpegBin || 'ffmpeg').trim().replace(/^"(.*)"$/, '$1');
  if (!clean || clean === 'ffmpeg') return 'ffprobe';
  return clean.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace(/ffmpeg/i, 'ffprobe'));
}

export interface MediaInfo { width: number; height: number; fps: number; durationSec: number }

export async function probeMedia(file: string, ffmpegBin: string): Promise<MediaInfo | null> {
  try {
    const out = await run(ffprobeBinFor(ffmpegBin), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,avg_frame_rate:format=duration', '-of', 'json', file], 20_000);
    const j = JSON.parse(out.slice(out.indexOf('{'))) as { streams?: Array<{ width?: number; height?: number; avg_frame_rate?: string }>; format?: { duration?: string } };
    const s = j.streams?.[0] || {};
    const [n, d] = String(s.avg_frame_rate || '0/1').split('/').map(Number);
    return { width: Number(s.width) || 0, height: Number(s.height) || 0, fps: d ? n / d : 0, durationSec: Number(j.format?.duration) || 0 };
  } catch {
    return null;
  }
}

/** ¿Hay que agrandar? Sí si el lado corto queda por debajo de 2/3 de lo que ocupará en el vídeo. */
export function needsUpscale(w: number, h: number, aspect: '9:16' | '16:9'): boolean {
  if (!w || !h) return false;
  const [W, H] = aspect === '16:9' ? [1920, 1080] : [1080, 1920];
  const cover = Math.max(W / w, H / h); // factor para llenar la pantalla
  return cover > 1.5 && w * h <= 2_500_000;
}

/** ¿Merece la pena interpolar? Clips cortos con menos de 24 fps. */
export function needsInterpolation(fps: number, durationSec: number): boolean {
  return fps > 0 && fps < 23.5 && durationSec > 0 && durationSec <= 12;
}

/** Elige el inicio del plano más largo que cubra `wantSec`; null si no hay nada mejor que el principio. */
export function pickSegmentStart(scenes: Array<[number, number]>, wantSec: number): number | null {
  const fit = scenes.filter(([s, e]) => e - s >= wantSec * 0.9);
  const pool = fit.length ? fit : scenes;
  if (!pool.length) return null;
  const best = pool.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
  return best[0] > 0.2 ? best[0] : null;
}

export function parseSceneCsv(csv: string): Array<[number, number]> {
  // PySceneDetect list-scenes: fila de cabecera con "Start Time (seconds)" y "End Time (seconds)".
  const lines = csv.split(/\r?\n/).filter(Boolean);
  const hi = lines.findIndex((l) => /Start Time \(seconds\)/i.test(l));
  if (hi < 0) return [];
  const head = lines[hi].split(',');
  const si = head.findIndex((h) => /Start Time \(seconds\)/i.test(h));
  const ei = head.findIndex((h) => /End Time \(seconds\)/i.test(h));
  return lines.slice(hi + 1).map((l) => l.split(',')).map((c) => [Number(c[si]), Number(c[ei])] as [number, number]).filter(([s, e]) => Number.isFinite(s) && e > s);
}

export interface EnhanceResult { file: string; applied: string[] }

/**
 * Mejora un recurso descargado (foto o vídeo) antes de montarlo. Devuelve el archivo a usar
 * (el original si no hizo falta nada o algo falló) y la lista de mejoras aplicadas.
 */
export async function enhanceAsset(o: { file: string; kind: 'image' | 'video'; aspect: '9:16' | '16:9'; sceneSec: number; ffmpegBin: string; workDir?: string; env?: NodeJS.ProcessEnv; /** Plazo total en ms: al vencer se corta la herramienta en curso y vale lo conseguido hasta ahí. */ maxMs?: number }): Promise<EnhanceResult> {
  const env = o.env || process.env;
  const end = Date.now() + (o.maxMs ?? Infinity);
  const step = (bin: string, args: string[], timeoutMs: number, cwd?: string): Promise<string> => {
    const left = Math.min(timeoutMs, end - Date.now());
    return left > 0 ? run(bin, args, left, cwd) : Promise.reject(new Error('sin tiempo'));
  };
  const applied: string[] = [];
  if (!freeToolsEnabled(env) || !fs.existsSync(o.file)) return { file: o.file, applied };
  const tools = findFreeTools(env);
  const work = o.workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'vf_ft_'));
  let current = o.file;
  try {
    if (o.kind === 'image') {
      const info = await probeMedia(current, o.ffmpegBin);
      if (tools.realesrgan && info && needsUpscale(info.width, info.height, o.aspect)) {
        const out = path.join(work, 'up.png');
        try {
          await step(tools.realesrgan, ['-i', current, '-o', out, '-n', 'realesr-animevideov3', '-s', '2'], 120_000, path.dirname(tools.realesrgan));
          if (fs.existsSync(out) && fs.statSync(out).size > 1000) { current = out; applied.push('nitidez ×2 (Real-ESRGAN)'); }
        } catch { /* se queda la original */ }
      }
      return { file: current, applied };
    }
    // Vídeo
    let info = await probeMedia(current, o.ffmpegBin);
    if (!info) return { file: current, applied };
    // 1) Mejor plano en vídeos largos (PySceneDetect)
    if (tools.scenedetect && info.durationSec > o.sceneSec * 1.8 && info.durationSec <= 180) {
      try {
        const csvDir = path.join(work, 'sd');
        fs.mkdirSync(csvDir, { recursive: true });
        await step(tools.scenedetect, ['-i', current, '-o', csvDir, '-q', 'detect-adaptive', 'list-scenes', '-q'], 90_000);
        const csv = fs.readdirSync(csvDir).find((f) => f.endsWith('.csv'));
        const start = csv ? pickSegmentStart(parseSceneCsv(fs.readFileSync(path.join(csvDir, csv), 'utf8')), o.sceneSec) : null;
        if (start !== null) {
          const out = path.join(work, 'seg.mp4');
          await step(o.ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', start.toFixed(2), '-i', current, '-t', (o.sceneSec + 1).toFixed(2), '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', out], 120_000);
          if (fs.existsSync(out)) { current = out; applied.push(`mejor plano desde ${start.toFixed(1)} s (PySceneDetect)`); info = (await probeMedia(current, o.ffmpegBin)) || info; }
        }
      } catch { /* sin recorte */ }
    }
    // 2) Fluidez en clips con pocos fps (RIFE)
    if (tools.rife && tools.rifeModel && needsInterpolation(info.fps, Math.min(info.durationSec, o.sceneSec + 1))) {
      try {
        const inDir = path.join(work, 'rin');
        const outDir = path.join(work, 'rout');
        fs.mkdirSync(inDir, { recursive: true });
        fs.mkdirSync(outDir, { recursive: true });
        // a resolución moderada para no eternizar; el montaje escala después
        await step(o.ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-y', '-i', current, '-t', (o.sceneSec + 1).toFixed(2), '-vf', "scale='min(720,iw)':-2", path.join(inDir, '%06d.png')], 120_000);
        await step(tools.rife, ['-i', inDir, '-o', outDir, '-m', tools.rifeModel], 240_000, path.dirname(tools.rife));
        const out = path.join(work, 'smooth.mp4');
        const fps2 = Math.round(info.fps * 2);
        await step(o.ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(fps2), '-i', path.join(outDir, '%08d.png'), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', out], 120_000);
        if (fs.existsSync(out)) { current = out; applied.push(`fluidez ${Math.round(info.fps)}→${fps2} fps (RIFE)`); }
      } catch { /* sin interpolar */ }
    }
    return { file: current, applied };
  } catch {
    return { file: o.file, applied: [] };
  }
}

/**
 * Tratamiento de color común para redes (sin descargas: filtros de FFmpeg). Curva en S suave,
 * saturación ligeramente más alta y un toque cálido; unifica stock, IA y escenas de Blender.
 * Pensado para encadenarse en la composición final antes de los subtítulos.
 */
export const SOCIAL_COLOR_GRADE = "eq=contrast=1.06:saturation=1.12:gamma=0.98,curves=preset=medium_contrast,colorbalance=rs=0.02:bs=-0.02:rh=0.015:bh=-0.015";

/** Filtro de color si VF_COLOR_GRADE no está en "off" (por defecto activo solo con el acabado social). */
export function colorGradeFilter(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.VF_COLOR_GRADE || 'auto').toLowerCase() === 'off' ? '' : SOCIAL_COLOR_GRADE;
}
