// Control de calidad objetivo de un clip de video (Quality Control audiovisual, nivel 0).
// Reutiliza FFmpeg/FFprobe que el Gateway ya exige (mismas comprobaciones de ruta segura). SOLO LECTURA: no modifica el clip.
//
// Objetivo: que "completed" no se confunda con "video real". Mide, no opina:
//   - mostly_black: el clip es casi negro (fondo liso, error de render).
//   - static: la imagen no cambia (congelado).
//   - low_motion: cambia muy poco entre fotogramas (diapositiva con zoom lento, fondo liso con vineta).
//   - too_short / unreadable.
// La metrica `motionScore` es la diferencia media entre fotogramas consecutivos (0-255, tblend=difference + signalstats).
// Los umbrales son HEURISTICOS y estan calibrados con fixtures en test/db/clip-qc.test.ts; no sustituyen la revision humana.
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { assertSafeBinaryPath } from '../../core/security.js';
import { resolveFfprobeBin } from '../../core/config.js';

const execFileAsync = promisify(execFile);

export type ClipQcFlag = 'unreadable' | 'no_video_stream' | 'too_short' | 'mostly_black' | 'static' | 'low_motion' | 'green_screen' | 'dark_flash';

export interface ClipQcMetrics {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  /** Luminancia media 0-255 (muestreada a 2 fps). */
  meanLuma: number;
  /** Fraccion del clip detectada como negra (blackdetect). */
  blackRatio: number;
  /** Fraccion del clip congelada (freezedetect). */
  freezeRatio: number;
  /** Diferencia media entre fotogramas consecutivos, 0-255 (a 6 fps). */
  motionScore: number;
}

export interface ClipQcReport {
  /** true si no hay ninguna bandera. NO significa "buena calidad": significa "no es un clip vacio/estatico". */
  ok: boolean;
  flags: ClipQcFlag[];
  metrics: ClipQcMetrics | null;
  checkedAt: string;
}

export const QC_THRESHOLDS = {
  minDurationSec: 1,
  blackRatio: 0.8,
  meanLumaBlack: 12,
  freezeRatio: 0.9,
  lowMotion: 1.5,
  /** Fracción de la imagen en verde croma puro (en algún fotograma) para darla por pantalla verde sin rellenar. */
  greenRatio: 0.15,
  /** Un fotograma está «tapado» si más de esta fracción es casi negra... */
  darkFrame: 0.65,
  /** ...y el clip falla si los fotogramas tapados están entre estos dos límites (oscuro TODO el rato es estilo, no un fallo). */
  darkShareMin: 0.15,
  darkShareMax: 0.85,
} as const;

interface Bins {
  ffmpeg: string;
  ffprobe: string;
}

/** resolveFfprobeBin deduce ffprobe junto a ffmpeg; si esa ruta absoluta no existe, se usa el del PATH. */
function pickFfprobe(derived: string): string {
  const hasSep = derived.includes('/') || derived.includes('\\');
  return hasSep && !fs.existsSync(derived) ? 'ffprobe' : derived;
}

const SAMPLE_W = 64;
const SAMPLE_H = 64;

/** Mide fotogramas RGB24 de 64×64 seguidos: mayor fracción de verde croma y proporción de fotogramas casi negros. */
export function colorStats(raw: Buffer): { green: number; darkShare: number; frames: number } {
  const size = SAMPLE_W * SAMPLE_H * 3;
  const frames = Math.floor(raw.length / size);
  let green = 0;
  let dark = 0;
  for (let f = 0; f < frames; f++) {
    let g = 0;
    let d = 0;
    for (let i = f * size; i < (f + 1) * size; i += 3) {
      const r = raw[i];
      const gr = raw[i + 1];
      const b = raw[i + 2];
      if (gr > 110 && gr > 1.9 * r && gr > 1.5 * b) g++;
      if (0.299 * r + 0.587 * gr + 0.114 * b < 24) d++;
    }
    green = Math.max(green, g / (SAMPLE_W * SAMPLE_H));
    if (d / (SAMPLE_W * SAMPLE_H) >= QC_THRESHOLDS.darkFrame) dark++;
  }
  return { green, darkShare: frames ? dark / frames : 0, frames };
}

export async function assessClip(file: string, opts: { ffmpegBin?: string; timeoutMs?: number; sceneKind?: string } = {}): Promise<ClipQcReport> {
  const checkedAt = new Date().toISOString();
  const timeout = opts.timeoutMs ?? 60_000;
  let bins: Bins;
  try {
    bins = {
      ffmpeg: assertSafeBinaryPath(opts.ffmpegBin || 'ffmpeg'),
      ffprobe: pickFfprobe(assertSafeBinaryPath(resolveFfprobeBin(opts.ffmpegBin || 'ffmpeg'))),
    };
  } catch {
    return { ok: false, flags: ['unreadable'], metrics: null, checkedAt };
  }

  let probe: { format?: { duration?: string }; streams?: Array<Record<string, string | number>> };
  try {
    const { stdout } = await execFileAsync(bins.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], {
      shell: false,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
    });
    probe = JSON.parse(stdout);
  } catch {
    return { ok: false, flags: ['unreadable'], metrics: null, checkedAt };
  }
  const video = (probe.streams || []).find((s) => s.codec_type === 'video');
  if (!video) return { ok: false, flags: ['no_video_stream'], metrics: null, checkedAt };

  const durationSec = Number(probe.format?.duration) || Number(video.duration) || 0;
  const [fn, fd] = String(video.avg_frame_rate || video.r_frame_rate || '0/1').split('/').map(Number);
  const fps = fd ? fn / fd : 0;
  const hasAudio = (probe.streams || []).some((s) => s.codec_type === 'audio');

  // Pasada 1: negro + congelado (se leen de stderr).
  const stderrOf = async (args: string[]): Promise<string> => {
    try {
      const r = await execFileAsync(bins.ffmpeg, ['-hide_banner', '-nostdin', '-y', ...args], { shell: false, timeout, maxBuffer: 8 * 1024 * 1024 });
      return `${r.stdout}\n${r.stderr}`;
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string };
      return `${e.stdout || ''}\n${e.stderr || ''}`;
    }
  };
  const sumDurations = (text: string, re: RegExp): number => {
    let total = 0;
    for (const m of text.matchAll(re)) total += Number(m[1]) || 0;
    return total;
  };
  const p1 = await stderrOf(['-i', file, '-an', '-vf', 'blackdetect=d=0.1:pix_th=0.10,freezedetect=n=0.001:d=0.5', '-f', 'null', '-']);
  const blackSec = sumDurations(p1, /black_duration:([\d.]+)/g);
  // freezedetect solo emite freeze_duration al terminar el congelado; si dura hasta el final del clip
  // (caso tipico: imagen fija) solo hay freeze_start. Ese ultimo tramo se cierra con la duracion total.
  const freezeStarts = [...p1.matchAll(/freeze_start:\s*([\d.]+)/g)].map((m) => Number(m[1]));
  let freezeSec = sumDurations(p1, /freeze_duration:\s*([\d.]+)/g);
  const freezeEnds = [...p1.matchAll(/freeze_duration:\s*([\d.]+)/g)].length;
  if (freezeStarts.length > freezeEnds) freezeSec += Math.max(0, durationSec - freezeStarts[freezeStarts.length - 1]);

  // Pasada 2: luminancia media y movimiento (diferencia entre fotogramas) en una sola ejecucion.
  const stdoutOf = async (vf: string): Promise<number> => {
    const out = await stderrOf(['-i', file, '-an', '-vf', `${vf},signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-`, '-f', 'null', '-']);
    const vals = [...out.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)].map((m) => Number(m[1]));
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  };
  const meanLuma = await stdoutOf('fps=2');
  const motionScore = await stdoutOf('fps=6,tblend=all_mode=difference');

  // Pasada 3: color (pantalla verde, tramos tapados). Solo los 12 primeros segundos: ninguna escena usa más.
  let color = { green: 0, darkShare: 0, frames: 0 };
  try {
    const r = await execFileAsync(bins.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-t', '12', '-i', file, '-an', '-vf', `fps=2,scale=${SAMPLE_W}:${SAMPLE_H}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { shell: false, timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'buffer' });
    color = colorStats(r.stdout as unknown as Buffer);
  } catch { /* sin medida de color: no se marca nada */ }

  const dur = Math.max(durationSec, 0.001);
  const metrics: ClipQcMetrics = {
    durationSec: round(durationSec),
    width: Number(video.width) || 0,
    height: Number(video.height) || 0,
    fps: round(fps),
    hasAudio,
    meanLuma: round(meanLuma),
    blackRatio: round(Math.min(1, blackSec / dur)),
    freezeRatio: round(Math.min(1, freezeSec / dur)),
    motionScore: round(motionScore),
  };

  const flags: ClipQcFlag[] = [];
  if (metrics.durationSec < QC_THRESHOLDS.minDurationSec) flags.push('too_short');
  if (metrics.blackRatio >= QC_THRESHOLDS.blackRatio || metrics.meanLuma < QC_THRESHOLDS.meanLumaBlack) flags.push('mostly_black');
  if (metrics.freezeRatio >= QC_THRESHOLDS.freezeRatio) flags.push('static');
  else if (metrics.motionScore < QC_THRESHOLDS.lowMotion && String(opts.sceneKind || '').toLowerCase() !== 'stickman') flags.push('low_motion');
  if (color.green >= QC_THRESHOLDS.greenRatio) flags.push('green_screen');
  if (color.frames >= 4 && color.darkShare >= QC_THRESHOLDS.darkShareMin && color.darkShare <= QC_THRESHOLDS.darkShareMax) flags.push('dark_flash');
  return { ok: flags.length === 0, flags, metrics, checkedAt };
}

const round = (n: number): number => Math.round(n * 100) / 100;

/** Texto corto para el log del trabajo. */
export function describeQc(r: ClipQcReport): string {
  if (!r.metrics) return `QC: no se pudo analizar el clip (${r.flags.join(', ')}).`;
  const m = r.metrics;
  const base = `QC: ${m.durationSec}s ${m.width}x${m.height}@${m.fps}fps, luminancia ${m.meanLuma}, movimiento ${m.motionScore}`;
  return r.ok ? `${base}. Sin alertas.` : `${base}. ALERTA: ${r.flags.join(', ')} (no es un video generado util).`;
}
