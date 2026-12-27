// VFS_RENDER_POLISH_V2: regla selectiva, PIP contextual y audio limpio respetando duracion total
export type PipCornerPosition = "top-right" | "bottom-right" | "top-left" | "bottom-left";

export interface ContextualPipOverlay {
  imagePath: string;
  startSec: number;
  durationSec: number;
  position?: PipCornerPosition;
  scaleRatio?: number;
}

export interface ScenePipCandidate {
  sceneIndex: number;
  startSec: number;
  durationSec: number;
  imagePath?: string;
  enabled?: boolean;
  position?: PipCornerPosition;
}

export function shouldApplyContextualPip(params: {
  enabled?: boolean;
  hasImage?: boolean;
  sceneIndex?: number;
  everyNScenes?: number;
}): boolean {
  if (params.enabled === false || !params.hasImage) return false;
  if (params.enabled === true) return true;
  const everyN = Math.max(2, params.everyNScenes ?? 2);
  const idx = Math.max(0, params.sceneIndex ?? 0);
  return idx % everyN === 1;
}

export function evaluateScenePipForRender(input: {
  enabled?: boolean;
  imagePath?: string;
  sceneIndex?: number;
  startSec?: number;
  durationSec?: number;
  position?: PipCornerPosition;
}): { active: boolean; startSec: number; durationSec: number; position: PipCornerPosition } {
  const hasImage = Boolean(input.imagePath && input.imagePath.trim().length > 0);
  const active = shouldApplyContextualPip({
    enabled: input.enabled,
    hasImage,
    sceneIndex: input.sceneIndex,
    everyNScenes: 2
  });
  return {
    active,
    startSec: Math.max(0, input.startSec ?? 1.5),
    durationSec: Math.max(1.2, Math.min(5.0, input.durationSec ?? 3.0)),
    position: input.position ?? "top-right"
  };
}

export function buildContextualPipFilter(
  baseLabel: string,
  pipIndex: number,
  pip: ContextualPipOverlay,
  outLabel: string
): { filter: string; nextInputIndex: number } {
  const ratio = Math.min(0.45, Math.max(0.18, pip.scaleRatio ?? 0.27));
  const dur = Math.max(1.2, pip.durationSec);
  const start = Math.max(0, pip.startSec);
  const end = start + dur;
  const margin = 28;
  const posMap: Record<PipCornerPosition, string> = {
    "top-right": `W-w-${margin}:${margin}`,
    "bottom-right": `W-w-${margin}:H-h-${margin}`,
    "top-left": `${margin}:${margin}`,
    "bottom-left": `${margin}:H-h-${margin}`
  };
  const xy = posMap[pip.position ?? "top-right"];
  const inTag = `[${pipIndex}:v]`;
  const scaledTag = `[pip_s_${pipIndex}]`;
  const fadeOutStart = Math.max(0, dur - 0.25).toFixed(2);
  const filter =
    `${inTag}scale=iw*${ratio}:-1:flags=lanczos,format=rgba,fade=t=in:st=0:d=0.25:alpha=1,fade=t=out:st=${fadeOutStart}:d=0.25:alpha=1${scaledTag};` +
    `${baseLabel}${scaledTag}overlay=${xy}:enable='between(t,${start.toFixed(2)},${end.toFixed(2)})'${outLabel}`;
  return { filter, nextInputIndex: pipIndex + 1 };
}

export function buildSelectivePipGraph(
  baseVideoTag: string,
  candidates: ScenePipCandidate[],
  startInputIndex: number
): { filterComplex: string; extraInputs: string[]; finalVideoTag: string; nextInputIndex: number } {
  const positions: PipCornerPosition[] = ["top-right", "bottom-left", "bottom-right", "top-left"];
  let currentTag = baseVideoTag;
  let nextIdx = startInputIndex;
  let appliedCount = 0;
  const parts: string[] = [];
  const extraInputs: string[] = [];
  for (const c of candidates) {
    const chosenPos = c.position ?? positions[appliedCount % positions.length];
    const evalRes = evaluateScenePipForRender({
      enabled: c.enabled,
      imagePath: c.imagePath,
      sceneIndex: c.sceneIndex,
      startSec: c.startSec,
      durationSec: c.durationSec,
      position: chosenPos
    });
    if (!evalRes.active || !c.imagePath) continue;
    const outTag = `[v_pip_${appliedCount}]`;
    const built = buildContextualPipFilter(
      currentTag,
      nextIdx,
      {
        imagePath: c.imagePath,
        startSec: evalRes.startSec,
        durationSec: evalRes.durationSec,
        position: evalRes.position,
        scaleRatio: 0.27
      },
      outTag
    );
    parts.push(built.filter);
    extraInputs.push(c.imagePath);
    currentTag = outTag;
    nextIdx = built.nextInputIndex;
    appliedCount += 1;
  }
  return {
    filterComplex: parts.join(";"),
    extraInputs,
    finalVideoTag: currentTag,
    nextInputIndex: nextIdx
  };
}

export function buildCleanAudioFilter(audioInputTag = "[0:a]"): string {
  return `${audioInputTag}loudnorm=I=-16:TP=-1.5:LRA=11[aout]`;
}

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { assertSafeBinaryPath } from '../../core/security.js';
import type { ExportProjectPayload, SubtitleStyleId } from './export-validator.js';
import { spokenTimes } from './story-clock.js';
import { buildCharacterLayerFilters, subtitleBandFor, type CharacterOverlaySpec } from './character-layer.js';
import { probeMediaWithMediabunny } from './mediabunny-probe.js';
import { colorGradeFilter } from './free-tools.js';
import { cutWhooshes, keywordBeats } from './social-beats.js';
import { montageLimitMs, oneMontageAtATime, retryStalled, runMontage } from './ffmpeg-run.js';

const execFileAsync = promisify(execFile);

export type SfxTagId = 'boom' | 'whoosh' | 'pop' | 'riser';

export interface SfxTimelineEvent {
  filePath: string;
  startMs: number;
  volume?: number;
}

export const LOCAL_RENDER_DIR = path.join(os.tmpdir(), 'viral-factory-renders');
export const LOCAL_UPLOAD_DIR = path.join(os.tmpdir(), 'viral-factory-uploads');

export function ensureTempDirs(): void {
  fs.mkdirSync(LOCAL_RENDER_DIR, { recursive: true });
  fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
}

export function resolveSafeFile(baseDir: string, filename: string): string {
  const cleanName = path.basename(filename);
  if (!/^[a-zA-Z0-9._-]+$/.test(cleanName)) {
    throw new Error('Nombre de archivo inválido.');
  }
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, cleanName);
  if (!resolved.startsWith(resolvedBase + path.sep)) {
    throw new Error('Ruta fuera del directorio permitido.');
  }
  return resolved;
}

function assertPathWithinAllowedRoots(filePath: string, allowedRoots: string[]): string {
  const resolved = path.resolve(filePath);
  const ok = allowedRoots.some((root) => {
    const r = path.resolve(root);
    return resolved === r || resolved.startsWith(r + path.sep);
  });
  if (!ok) {
    throw new Error('Ruta de archivo bloqueada fuera de los directorios de trabajo permitidos.');
  }
  return resolved;
}

function runFfmpegProcess(ffmpegBin: string, args: string[], timeoutMs = 360_000, cwd?: string): Promise<void> {
  const safeBin = assertSafeBinaryPath(ffmpegBin);
  return new Promise((resolve, reject) => {
    const child = spawn(safeBin, args, {
      cwd,
      shell: false,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderrTail = '';
    const MAX_TAIL = 24_576;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore kill errors
      }
      reject(new Error(`FFmpeg excedió el tiempo límite (${Math.round(timeoutMs / 1000)}s).`));
    }, timeoutMs);

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail += chunk.toString('utf8');
      if (stderrTail.length > MAX_TAIL) {
        stderrTail = stderrTail.slice(-MAX_TAIL);
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        const msg = stderrTail.trim().split('\n').slice(-5).join(' | ') || `FFmpeg exited with code ${code}`;
        reject(new Error(msg));
      }
    });
  });
}

export async function isFfmpegAvailable(ffmpegBin: string): Promise<boolean> {
  try {
    const safeBin = assertSafeBinaryPath(ffmpegBin);
    await execFileAsync(safeBin, ['-version'], { shell: false, timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Generates clean 16-bit PCM 44.1kHz stereo WAV audio buffers for per-scene SFX cues
 * (`boom`, `whoosh`, `pop`, `riser`) so FFmpeg can mix them deterministically with adelay + amix.
 */
export function synthesizeSfxWav(tag: SfxTagId, destPath: string): string {
  const sampleRate = 44100;
  const channels = 2;
  const durationSec = tag === 'riser' ? 0.65 : tag === 'boom' ? 0.55 : tag === 'whoosh' ? 0.42 : 0.22;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * channels * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  let phase = 0;
  let noiseState = 1234567;
  const nextNoise = () => {
    noiseState = (noiseState * 1664525 + 1013904223) >>> 0;
    return (noiseState / 0xffffffff) * 2 - 1;
  };
  let lp = 0;

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const norm = i / numSamples;
    let sample = 0;

    if (tag === 'boom') {
      const freq = 115 * Math.exp(-t * 5.2) + 34;
      phase += (2 * Math.PI * freq) / sampleRate;
      const env = Math.min(1, t / 0.008) * Math.exp(-t * 6.5);
      sample = (Math.sin(phase) * 0.85 + Math.tanh(Math.sin(phase * 0.5) * 1.4) * 0.25) * env;
    } else if (tag === 'whoosh') {
      const env = Math.sin(Math.PI * norm) * Math.pow(1 - norm, 0.35);
      const cutoff = 0.04 + 0.22 * Math.sin(Math.PI * norm);
      lp += cutoff * (nextNoise() - lp);
      sample = lp * 1.6 * env;
    } else if (tag === 'riser') {
      const freq = 180 + 780 * norm * norm;
      phase += (2 * Math.PI * freq) / sampleRate;
      const env = Math.pow(norm, 1.3) * (1 - Math.max(0, (norm - 0.9) / 0.1));
      sample = (Math.sin(phase) * 0.55 + Math.sin(phase * 2) * 0.2) * env;
    } else {
      const freq = 520 * Math.exp(-t * 18) + 190;
      phase += (2 * Math.PI * freq) / sampleRate;
      const env = Math.min(1, t / 0.004) * Math.exp(-t * 22);
      sample = Math.sin(phase) * env * 0.9;
    }

    const pcm = Math.max(-32767, Math.min(32767, Math.round(sample * 24000)));
    const offset = 44 + i * 4;
    buf.writeInt16LE(pcm, offset);
    buf.writeInt16LE(pcm, offset + 2);
  }

  fs.writeFileSync(destPath, buf);
  return destPath;
}

/**
 * Generates a warm 16-second stereo loopable lo-fi ambient synth bed WAV when
 * `music://dark-pulse` (or any internal `music://` preset) is selected in Studio.
 */
export function synthesizeAmbientMusicWav(presetUrl: string, destPath: string): string {
  const sampleRate = 44100;
  const channels = 2;
  const durationSec = 16;
  const numSamples = sampleRate * durationSec;
  const dataSize = numSamples * channels * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  // 4-bar minor atmospheric progression (4s each, seamless 16s loop)
  const chords = presetUrl.includes('upbeat')
    ? [
        [261.63, 329.63, 392.0, 493.88],
        [220.0, 261.63, 329.63, 392.0],
        [174.61, 220.0, 261.63, 349.23],
        [196.0, 246.94, 293.66, 392.0],
      ]
    : [
        [110.0, 220.0, 261.63, 329.63, 493.88], // Am9
        [87.31, 174.61, 220.0, 261.63, 329.63], // Fmaj7
        [73.42, 146.83, 174.61, 220.0, 261.63], // Dm7
        [82.41, 164.81, 196.0, 246.94, 293.66], // Em7
      ];

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const barIdx = Math.min(3, Math.floor(t / 4));
    const barLocal = (t % 4) / 4;
    const chord = chords[barIdx];
    const barEnv = Math.sin(Math.PI * Math.min(1, Math.max(0.05, barLocal))) * 0.6 + 0.4;
    // Soft quarter-note pulse (120 BPM)
    const beatPulse = 0.72 + 0.28 * Math.sin(2 * Math.PI * 2 * t);

    let left = 0;
    let right = 0;
    for (let n = 0; n < chord.length; n++) {
      const f = chord[n];
      const detune = (n % 2 === 0 ? 1 : -1) * 0.0025;
      const wL = Math.sin(2 * Math.PI * f * (1 + detune) * t);
      const wR = Math.sin(2 * Math.PI * f * (1 - detune) * t);
      const weight = n === 0 ? 0.34 : 0.16;
      left += wL * weight;
      right += wR * weight;
    }

    const seamFade =
      t < 0.15 ? t / 0.15 : t > durationSec - 0.15 ? (durationSec - t) / 0.15 : 1;
    const scale = 18000 * barEnv * beatPulse * seamFade;
    const pcmL = Math.max(-32767, Math.min(32767, Math.round(left * scale)));
    const pcmR = Math.max(-32767, Math.min(32767, Math.round(right * scale)));
    const off = 44 + i * 4;
    buf.writeInt16LE(pcmL, off);
    buf.writeInt16LE(pcmR, off + 2);
  }

  fs.writeFileSync(destPath, buf);
  return destPath;
}

export function escapeDrawtext(text: string): string {
  return String(text || '')
    .replace(/[\0-\x1F\x7F]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/[;[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

export function escapeAssFilterPath(filePath: string): string {
  return String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

function formatAssTimestamp(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const cs = Math.min(99, Math.round((safe - Math.floor(safe)) * 100));
  return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function cleanAssText(text: string): string {
  return String(text || '')
    .replace(/[\r\n\0{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Builds an Advanced SubStation Alpha (.ass) dynamic viral subtitle file with
 * word-by-word highlight animation (Hormozi yellow pop, Gaming cyan, Cinema lower-third, Minimalist).
 */
/**
 * Índices de las palabras que cierran frase o escena. Los tiempos de la voz llegan sin puntuación, así que se emparejan con el
 * texto narrado (tolerando pequeñas diferencias, p. ej. «2» leído como «dos»).
 */
function sentenceEnds(words: string[], narrations: string[]): Set<number> {
  const norm = (w: string) => w.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  const ends = new Set<number>();
  words.forEach((w, i) => { if (/[.!?…]["»”')]*$/.test(w)) ends.add(i); });
  const tokens = narrations.flatMap((text) => {
    const list = text.split(/\s+/).filter((t) => norm(t));
    return list.map((t, i) => ({ t: norm(t), end: i === list.length - 1 || /[.!?…]["»”')]*$/.test(t) }));
  });
  let k = 0;
  for (let i = 0; i < words.length && k < tokens.length; i++) {
    const w = norm(words[i]);
    let hit = -1;
    for (let a = 0; a <= 3 && k + a < tokens.length; a++) if (tokens[k + a].t === w) { hit = k + a; break; }
    if (hit < 0) continue;
    // Un final de frase saltado (palabra leída de otra forma) se aplica a la palabra anterior.
    if (hit > k && tokens.slice(k, hit).some((x) => x.end) && i > 0) ends.add(i - 1);
    if (tokens[hit].end) ends.add(i);
    k = hit + 1;
  }
  return ends;
}

/** Verde de la palabra clave (ASS usa &HBBGGRR). */
const KEYWORD_COLOR = '&H0055E07A';

export function buildViralAssSubtitles(params: {
  width: number;
  height: number;
  subtitleStyle: SubtitleStyleId;
  scenes: Array<{ durationSec: number; narration: string; caption?: string; hideSubtitles?: boolean }>;
  voiceWords?: Array<{ w: string; start: number; end: number }>;
  ctaText?: string;
  /** 'social_pro': resaltado palabra a palabra (hormozi), ≤ 3 palabras por línea, en la zona segura de las redes. Ausente = como siempre. */
  finishPreset?: FinishPreset;
}): string {
  const isHorizontal = params.width > params.height;
  const social = params.finishPreset === 'social_pro';
  const style = social ? 'hormozi' : params.subtitleStyle || 'hormozi';
  // Zona segura: línea base al 70 % del alto (MarginV = 30 %, nunca en el 18 % inferior) y margen derecho ≥ 12 % del ancho (simétrico para seguir centrado).
  const marginSide = social ? Math.max(56, Math.ceil(params.width * 0.12)) : 56;

  // ASS colors use &HAABBGGRR
  const baseCfg = (() => {
    if (social) {
      return {
        font: 'Arial',
        fontSize: isHorizontal ? 64 : 80,
        primary: '&H00FFFFFF',
        accent: '&H0015CCFA', // #FACC15 bright yellow
        outlineColor: '&H00000000',
        backColor: '&H90000000',
        bold: -1,
        italic: 0,
        borderStyle: 1,
        outline: 6,
        shadow: 3,
        marginV: Math.round(params.height * 0.3),
        uppercase: true,
        chunkSize: 3,
      };
    }
    switch (style) {
      case 'hormozi':
        return {
          font: 'Arial',
          fontSize: isHorizontal ? 62 : 76,
          primary: '&H00FFFFFF',
          accent: '&H0015CCFA', // #FACC15 bright yellow
          outlineColor: '&H00000000',
          backColor: '&H90000000',
          bold: -1,
          italic: 0,
          borderStyle: 1,
          outline: 5,
          shadow: 3,
          marginV: isHorizontal ? 96 : 290,
          uppercase: true,
          chunkSize: 3,
        };
      case 'gaming':
        return {
          font: 'Arial',
          fontSize: isHorizontal ? 58 : 70,
          primary: '&H00FFFFFF',
          accent: '&H00EED322', // #22D3EE electric cyan
          outlineColor: '&H002A170F',
          backColor: '&H90000000',
          bold: -1,
          italic: -1,
          borderStyle: 1,
          outline: 5,
          shadow: 2,
          marginV: isHorizontal ? 92 : 280,
          uppercase: true,
          chunkSize: 4,
        };
      case 'cinema':
        return {
          font: 'Arial',
          fontSize: isHorizontal ? 44 : 52,
          primary: '&H00F8FAFC',
          accent: '&H00EED322',
          outlineColor: '&H00000000',
          backColor: '&H99000000',
          bold: 0,
          italic: 0,
          borderStyle: 3,
          outline: 10,
          shadow: 0,
          marginV: isHorizontal ? 72 : 240,
          uppercase: false,
          chunkSize: 7,
        };
      case 'minimalist':
      default:
        return {
          font: 'Arial',
          fontSize: isHorizontal ? 48 : 58,
          primary: '&H00FFFFFF',
          accent: '&H0015CCFA',
          outlineColor: '&H00111827',
          backColor: '&H80000000',
          bold: -1,
          italic: 0,
          borderStyle: 1,
          outline: 3,
          shadow: 2,
          marginV: isHorizontal ? 80 : 260,
          uppercase: false,
          chunkSize: 5,
        };
    }
  })();

  // En vertical (Reels, Shorts, TikTok) se lee en el móvil de un vistazo: como mucho 3 palabras, letra grande y sin caja.
  // Cada estilo conserva su fuente y su color; el horizontal queda como siempre.
  const styleCfg = !isHorizontal && !social
    ? { ...baseCfg, fontSize: Math.max(84, baseCfg.fontSize), bold: -1, chunkSize: Math.min(3, baseCfg.chunkSize), borderStyle: 1, outline: Math.max(5, baseCfg.outline), shadow: Math.max(2, baseCfg.shadow) }
    : baseCfg;

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${params.width}`,
    `PlayResY: ${params.height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Main,${styleCfg.font},${styleCfg.fontSize},${styleCfg.primary},${styleCfg.accent},${styleCfg.outlineColor},${styleCfg.backColor},${styleCfg.bold},${styleCfg.italic},0,0,100,100,0,0,${styleCfg.borderStyle},${styleCfg.outline},${styleCfg.shadow},2,${marginSide},${marginSide},${styleCfg.marginV},1`,
    `Style: CTA,${styleCfg.font},${isHorizontal ? 38 : 44},&H00181008,&H00181008,&H00EED322,&H00EED322,-1,0,0,0,100,100,0,0,3,12,0,2,${social ? marginSide : 60},${social ? marginSide : 60},${social ? Math.round(params.height * 0.2) : isHorizontal ? 28 : 135},1`,
    // La hora que dice la voz, exacta y arriba: un reloj generado casi nunca marca la correcta.
    `Style: Hora,Arial,${isHorizontal ? 150 : 170},&H003C3CFF,&H003C3CFF,&H00000000,&H90000000,-1,0,0,0,100,100,6,0,1,5,4,8,60,60,${Math.round(params.height * 0.1)},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events: string[] = [];

  // Derive timed words from voiceWords when present, or synthesize proportional word timings across scenes
  let words: Array<{ w: string; start: number; end: number }> =
    Array.isArray(params.voiceWords) && params.voiceWords.length > 0
      ? params.voiceWords
          .map((item) => ({
            w: cleanAssText(item.w),
            start: Math.max(0, Number(item.start) || 0),
            end: Math.max(0.06, Number(item.end) || 0),
          }))
          // Algunas voces marcan palabras cortas con duración cero: con el acabado para redes no se pierden.
          .filter((w) => w.w.length > 0 && (social || w.end > w.start))
      : [];

  if (social) {
    // Dos palabras casi simultáneas se pintarían a la vez, una línea encima de otra: cada una empieza al menos 0,08 s después.
    words.forEach((w, i) => {
      if (i) w.start = Math.max(w.start, Number((words[i - 1].start + 0.08).toFixed(3)));
      w.end = Math.max(w.end, w.start + 0.06);
    });
  }

  let totalDur = 0;
  if (words.length === 0) {
    let cursor = 0;
    for (const sc of params.scenes) {
      const dur = Math.max(0.8, Math.min(60, Number(sc.durationSec) || 3));
      const tokens = sc.hideSubtitles
        ? []
        : cleanAssText(sc.narration || sc.caption || '')
            .split(/\s+/)
            .filter(Boolean);
      if (tokens.length > 0) {
        const spokenWindow = Math.max(0.5, dur - 0.12);
        const weights = tokens.map((w) => Math.max(1, w.replace(/[^a-zA-Z0-9áéíóúñü]/gi, '').length) + 1.5);
        const sumW = weights.reduce((a, b) => a + b, 0);
        let local = 0;
        tokens.forEach((tok, idx) => {
          const slice = (weights[idx] / sumW) * spokenWindow;
          const s = cursor + local;
          local += slice;
          const e = cursor + Math.min(spokenWindow, local);
          words.push({ w: tok, start: s, end: Math.max(s + 0.08, e) });
        });
      }
      cursor += dur;
    }
    totalDur = cursor;
  } else {
    totalDur = params.scenes.reduce((acc, s) => acc + Math.max(0.8, Math.min(60, Number(s.durationSec) || 3)), 0);
  }

  // Ancho de referencia para ajustar la letra: con márgenes de zona segura, el ancho útil es ancho − 2·margen.
  const fitWidth = social ? params.width - (marginSide * 2 - 140) : params.width;
  // Grupos de palabras: tamaño fijo; con social_pro ≤ 3 palabras Y pocas letras por línea para que la letra grande no se encoja.
  const chunkRanges: Array<[number, number]> = [];
  // En cualquier formato, una línea nunca une el final de una frase con el principio de la siguiente.
  const ends = sentenceEnds(words.map((x) => x.w), params.scenes.map((sc) => cleanAssText(sc.narration || sc.caption || '')));
  if (social) {
    const maxChars = isHorizontal ? 24 : 14;
    let from = 0;
    while (from < words.length) {
      let to = from + 1;
      let chars = words[from].w.length;
      while (to < words.length && !ends.has(to - 1) && to - from < styleCfg.chunkSize && chars + 1 + words[to].w.length <= maxChars) {
        chars += 1 + words[to].w.length;
        to += 1;
      }
      chunkRanges.push([from, to]);
      from = to;
    }
  } else {
    // Cine y minimalista: menos palabras por línea en lugar de encoger la letra hasta que no se lee en el móvil.
    const fits = style === 'cinema' || style === 'minimalist' ? Math.floor((fitWidth - 140) / ((styleCfg.bold !== 0 ? 0.66 : 0.58) * styleCfg.fontSize * 1.08)) : Number.POSITIVE_INFINITY;
    for (let from = 0; from < words.length; ) {
      let to = from + 1;
      let chars = words[from].w.length;
      while (to < words.length && !ends.has(to - 1) && to - from < styleCfg.chunkSize && chars + 1 + words[to].w.length <= fits) {
        chars += 1 + words[to].w.length;
        to += 1;
      }
      chunkRanges.push([from, to]);
      from = to;
    }
  }

  // La palabra clave de cada escena sale en verde y más grande cuando se dice.
  const keywords = new Set(social ? keywordBeats(words, params.scenes).map((b) => b.wordIndex) : []);

  // Group into short rhythmic chunks and emit per-word highlighted Dialogue frames
  for (const [i, chunkEnd] of chunkRanges) {
    const chunk = words.slice(i, chunkEnd);
    if (chunk.length === 0) continue;

    if (style === 'cinema' || style === 'minimalist') {
      const textLine = chunk.map((c) => (styleCfg.uppercase ? c.w.toUpperCase() : c.w)).join(' ');
      const start = chunk[0].start;
      const nextChunkStart = words[chunkEnd]?.start;
      const rawEnd = chunk[chunk.length - 1].end + 0.12;
      const cappedEnd = nextChunkStart !== undefined && nextChunkStart > start ? Math.min(rawEnd, nextChunkStart - 0.02) : rawEnd;
      const end = Math.max(start + 0.35, cappedEnd);
      const fsFit = fitSubtitleFontSize(textLine, styleCfg.fontSize, fitWidth, styleCfg.bold !== 0);
      const fsTag = fsFit < styleCfg.fontSize ? `{\\fs${fsFit}}` : '';
      events.push(`Dialogue: 0,${formatAssTimestamp(start)},${formatAssTimestamp(end)},Main,,0,0,0,,${fsTag}${textLine}`);
    } else {
      for (let k = 0; k < chunk.length; k++) {
        const wStart = chunk[k].start;
        // El último palabra del grupo dura hasta +0,12 s, pero sin invadir el grupo siguiente (si no, salen dos líneas apiladas)
        const nextChunkStart = words[chunkEnd]?.start;
        const nextWordStart =
          k + 1 < chunk.length
            ? chunk[k + 1].start
            : nextChunkStart !== undefined && nextChunkStart > chunk[k].start
              ? Math.min(chunk[k].end + 0.12, nextChunkStart)
              : chunk[k].end + 0.12;
        const wEnd = Math.max(wStart + 0.08, nextWordStart);
        const rendered = chunk
          .map((item, idx) => {
            const label = styleCfg.uppercase ? item.w.toUpperCase() : item.w;
            if (idx === k) {
              const key = keywords.has(i + k);
              return `{\\c${key ? KEYWORD_COLOR : styleCfg.accent}\\fscx${key ? 114 : 108}\\fscy${key ? 114 : 108}}${label}{\\c${styleCfg.primary}\\fscx100\\fscy100}`;
            }
            return label;
          })
          .join(' ');
        const plain = chunk.map((c) => (styleCfg.uppercase ? c.w.toUpperCase() : c.w)).join(' ');
        const fsFit2 = fitSubtitleFontSize(plain, styleCfg.fontSize, fitWidth, styleCfg.bold !== 0);
        const fsTag2 = fsFit2 < styleCfg.fontSize ? `{\\fs${fsFit2}}` : '';
        events.push(`Dialogue: 0,${formatAssTimestamp(wStart)},${formatAssTimestamp(wEnd)},Main,,0,0,0,,${fsTag2}${rendered}`);
      }
    }
  }

  for (const t of spokenTimes(words)) events.push(`Dialogue: 2,${formatAssTimestamp(t.start)},${formatAssTimestamp(t.end)},Hora,,0,0,0,,{\\fad(90,220)}${t.label}`);

  const cleanCta = cleanAssText(params.ctaText || '');
  const isGenericCta = /^(guarda|guárdalo|comparte|sígueme)\s+este\s+v[ií]deo$/i.test(cleanCta);
  if (cleanCta && !isGenericCta && totalDur > 2.5) {
    const ctaStart = Math.max(0, totalDur - Math.min(2.6, totalDur * 0.2));
    events.push(
      `Dialogue: 1,${formatAssTimestamp(ctaStart)},${formatAssTimestamp(totalDur)},CTA,,0,0,0,,${cleanCta}`
    );
  }

  return `${[...header, ...events].join('\n')}\n`;
}

export type TypographicMood = 'cinematic' | 'neon_cyber' | 'warm_film' | 'dark_moody' | 'clean_bright';

const TYPOGRAPHIC_ACCENT_ASS: Record<TypographicMood, string> = {
  // ASS usa &HBBGGRR
  cinematic: '&H0015CCFA',
  neon_cyber: '&H00EED322',
  warm_film: '&H004BA5F5',
  dark_moody: '&H00C0C0C0',
  clean_bright: '&H00F6A33B',
};

const KINETIC_STOPWORDS = new Set([
  'porque', 'entonces', 'cuando', 'donde', 'siempre', 'ninguna', 'ninguno', 'tambien', 'también', 'aunque', 'mientras',
  'primero', 'segundo', 'sobre', 'desde', 'hasta', 'dentro', 'cuanto', 'tienes', 'tiene', 'puedes', 'puede', 'hacer',
  'estas', 'estos', 'quien', 'cuales', 'sería', 'cada',
]);

/** Elige hasta 2 palabras clave (cifras o las más largas que no sean de relleno). Devuelve sus posiciones. */
export function pickKeywordIndexes(words: string[]): Set<number> {
  const scored = words
    .map((w, i) => {
      const bare = w.replace(/[^\p{L}\p{N}]/gu, '');
      const isNum = /\d/.test(bare);
      const ok = isNum || (bare.length >= 6 && !KINETIC_STOPWORDS.has(bare.toLowerCase()));
      return { i, score: isNum ? 100 + bare.length : ok ? bare.length : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const max = words.length <= 3 ? 1 : 2;
  return new Set(scored.slice(0, max).map((x) => x.i));
}

/** Texto ASS con aparición palabra a palabra (máx. ~1,6 s en total) y palabras clave resaltadas. */
export function buildKineticText(text: string, accent: string, durationSec: number): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return text;
  const keys = pickKeywordIndexes(words);
  const budgetMs = Math.min(1600, Math.max(400, durationSec * 1000 * 0.3));
  const step = Math.min(140, budgetMs / words.length);
  const grow = 260;
  return words
    .map((w, i) => {
      const t0 = Math.round(i * step);
      const reveal = `\\alpha&HFF&\\fscy70\\t(${t0},${t0 + grow},\\alpha&H00&\\fscy100)`;
      const emph = keys.has(i) ? `\\1c${accent}\\fscx108` : `\\1c&H00FFFFFF&\\fscx100`;
      return `{${reveal}${emph}}${w}${i < words.length - 1 ? ' ' : ''}`;
    })
    .join('');
}

/**
 * Tarjeta tipográfica real (sin IA, sin imagen): el texto del prompt aparece con fundido y escala suave
 * sobre una línea de acento animada. Se dibuja con libass (el mismo que ya usan los subtítulos).
 * Antes el fallback de ffmpeg_local sin imagen producía un fondo oscuro vacío (P-26).
 */
export function buildTypographicCardAss(params: {
  text: string;
  width: number;
  height: number;
  durationSec: number;
  mood?: TypographicMood;
}): string {
  const w = Math.max(320, Math.round(params.width));
  const h = Math.max(320, Math.round(params.height));
  const dur = Math.max(1, params.durationSec);
  const horizontal = w > h;
  const text = cleanAssText(String(params.text || '').replace(/\\/g, ' ')).slice(0, 140) || 'Viral Factory Studio';
  const baseSize = horizontal ? 84 : 96;
  const size = text.length > 90 ? Math.round(baseSize * 0.62) : text.length > 55 ? Math.round(baseSize * 0.78) : baseSize;
  const accent = TYPOGRAPHIC_ACCENT_ASS[params.mood || 'cinematic'] || TYPOGRAPHIC_ACCENT_ASS.cinematic;
  const margin = Math.round(w * 0.09);
  const cx = Math.round(w / 2);
  const lineY = Math.round(h * (horizontal ? 0.34 : 0.36));
  const lineW = Math.round(w * 0.22);
  const end = formatAssTimestamp(dur);
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${w}`,
    `PlayResY: ${h}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Card,Arial,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H90000000,-1,0,0,0,100,100,0,0,1,4,3,5,${margin},${margin},0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const fadeOutMs = 450;
  const events = [
    // línea de acento que crece desde el centro
    `Dialogue: 0,0:00:00.20,${end},Card,,0,0,0,,{\\an5\\pos(${cx},${lineY})\\1c${accent}\\bord0\\shad0\\fscx0\\t(0,900,\\fscx100)\\fad(0,${fadeOutMs})\\p1}m ${-lineW / 2} 0 l ${lineW / 2} 0 l ${lineW / 2} 8 l ${-lineW / 2} 8{\\p0}`,
    // texto principal: entrada palabra a palabra y palabras clave en el color de acento
    `Dialogue: 1,0:00:00.35,${end},Card,,0,0,0,,{\\an5\\pos(${cx},${Math.round(h * 0.5)})\\fad(200,${fadeOutMs})}${buildKineticText(text, accent, dur)}`,
  ];
  return `${[...header, ...events].join('\n')}\n`;
}

const TYPOGRAPHIC_BACKDROP_RGB: Record<TypographicMood, { base: [number, number, number]; a: [number, number, number]; b: [number, number, number] }> = {
  cinematic: { base: [9, 11, 18], a: [250, 204, 21], b: [59, 130, 246] },
  neon_cyber: { base: [8, 6, 24], a: [34, 211, 238], b: [167, 139, 250] },
  warm_film: { base: [20, 12, 8], a: [245, 165, 75], b: [220, 90, 60] },
  dark_moody: { base: [6, 7, 10], a: [150, 160, 180], b: [70, 80, 110] },
  clean_bright: { base: [19, 25, 36], a: [59, 163, 246], b: [120, 200, 255] },
};

/**
 * Fondo animado (dos brillos suaves que se desplazan) para la tarjeta tipográfica. Se calcula a baja
 * resolución con geq y se escala: portable (sin depender de filtros recientes) y rápido.
 * Devuelve el origen lavfi y la cadena -vf hasta el escalado (el llamador añade ass/format).
 */
export function buildTypographicBackdrop(params: {
  width: number;
  height: number;
  durationSec: number;
  mood?: TypographicMood;
}): { source: string; filter: string } {
  const lw = Math.max(64, Math.round(params.width / 8));
  const lh = Math.max(64, Math.round(params.height / 8));
  const pal = TYPOGRAPHIC_BACKDROP_RGB[params.mood || 'cinematic'] || TYPOGRAPHIC_BACKDROP_RGB.cinematic;
  const g1 = 'exp(-((X/W-(0.30+0.15*sin(T*1.7)))*(X/W-(0.30+0.15*sin(T*1.7)))+(Y/H-(0.28+0.12*cos(T*1.3)))*(Y/H-(0.28+0.12*cos(T*1.3))))/0.07)';
  const g2 = 'exp(-((X/W-(0.72+0.12*sin(T*1.2+1)))*(X/W-(0.72+0.12*sin(T*1.2+1)))+(Y/H-(0.70+0.10*cos(T*1.5)))*(Y/H-(0.70+0.10*cos(T*1.5))))/0.09)';
  const ch = (i: number) => `${pal.base[i]}+${(pal.a[i] * 0.55).toFixed(1)}*${g1}+${(pal.b[i] * 0.5).toFixed(1)}*${g2}`;
  return {
    source: `nullsrc=s=${lw}x${lh}:d=${params.durationSec}:r=30`,
    filter: `format=gbrp,geq=r='${ch(0)}':g='${ch(1)}':b='${ch(2)}',scale=${Math.round(params.width)}:${Math.round(params.height)}:flags=bicubic`,
  };
}

/** Ajusta el tamaño de letra para que una línea de subtítulos quepa en pantalla (WrapStyle 2 no parte líneas). */
function fitSubtitleFontSize(text: string, baseSize: number, playResX: number, bold: boolean): number {
  const usable = Math.max(200, playResX - 140);
  const perChar = (bold ? 0.66 : 0.58) * baseSize * 1.08; // Arial mayúsculas con énfasis de 108 %
  const est = text.length * perChar;
  if (est <= usable) return baseSize;
  return Math.max(28, Math.floor((baseSize * usable) / est));
}

/**
 * ¿Hay que ajustar la imagen entera sobre un fondo difuminado en vez de recortarla para llenar el cuadro?
 * Sí cuando la relación de aspecto de origen difiere mucho de la del vídeo (p. ej. foto vertical en 16:9).
 * Si se desconoce el tamaño de origen, se mantiene el comportamiento anterior (llenar y recortar).
 */
export function needsBlurFit(srcWidth: number | undefined, srcHeight: number | undefined, width: number, height: number): boolean {
  if (!srcWidth || !srcHeight || srcWidth < 2 || srcHeight < 2) return false;
  const ratio = srcWidth / srcHeight / (width / height);
  return ratio > 1.3 || ratio < 1 / 1.3;
}

export type FinishPreset = 'social_pro';
export type Framing = 'native' | 'cover' | 'cover_pan' | 'blur';

/** Factor con que el recorte cover amplía la fuente (1 si se desconocen las medidas). */
export function coverUpscale(srcW: number | undefined, srcH: number | undefined, W: number, H: number): number {
  if (!srcW || !srcH || srcW < 2 || srcH < 2) return 1;
  return Math.max(W / srcW, H / srcH);
}

/**
 * Cómo encajar una fuente en el cuadro. Sin preset: exactamente el comportamiento de siempre
 * ('blur' si needsBlurFit, si no 'native'). Con `social_pro`: llenar el cuadro (cover) y difuminar solo como último recurso
 * (ampliación > 3,0× o fuente extrema, proporción > 2,6). Salida apaisada con fuente vertical o cuadrada: se mantiene el
 * comportamiento de siempre (un recorte cover dejaría solo ~31 % del alto de la fuente).
 */
export function chooseFraming(
  srcW: number | undefined,
  srcH: number | undefined,
  W: number,
  H: number,
  kind: 'image' | 'video',
  isGif: boolean,
  preset?: FinishPreset
): Framing {
  if (preset !== 'social_pro') return needsBlurFit(srcW, srcH, W, H) ? 'blur' : 'native';
  if (!srcW || !srcH || srcW < 2 || srcH < 2) return 'cover';
  const srcRatio = srcW / srcH;
  if (W > H && srcRatio <= 1) return needsBlurFit(srcW, srcH, W, H) ? 'blur' : 'native';
  const rel = srcRatio / (W / H);
  if (rel <= 1.3 && rel >= 1 / 1.3) return 'native';
  if (srcRatio > 2.6 || srcRatio < 1 / 2.6) return 'blur';
  if (Math.max(W / srcW, H / srcH) > 3.0) return 'blur';
  if (kind === 'video' && !isGif && srcRatio > 1 && H > W) return 'cover_pan';
  return 'cover';
}

function buildMotionFilter(
  kind: 'image' | 'video',
  isGif: boolean,
  motion: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static' | undefined,
  kenBurns: boolean,
  frames: number,
  clipDur: number,
  width: number,
  height: number,
  fps: number,
  opts?: { subtleZoom?: boolean; panDir?: 1 | -1; sharpen?: boolean; punch?: boolean }
): string {
  const trimTail = `,trim=duration=${clipDur.toFixed(3)},setpts=PTS-STARTPTS`;
  const even = (n: number) => Math.round(n / 2) * 2;
  if (opts?.panDir && kind === 'video' && !isGif) {
    // Deriva lenta de la ventana de recorte: ≤ 30 % del ancho sobrante, de 35 % a 65 % (o al revés), siempre dentro de límites.
    const d = clipDur.toFixed(3);
    const sharp = opts.sharpen ? ',unsharp=5:5:0.6:5:5:0.0' : '';
    const xExpr = opts.panDir > 0 ? `(in_w-out_w)*(0.35+0.3*t/${d})` : `(in_w-out_w)*(0.65-0.3*t/${d})`;
    const zw = opts.punch ? even(width * PUNCH_ZOOM) : width;
    const zh = opts.punch ? even(height * PUNCH_ZOOM) : height;
    return `,scale=${zw}:${zh}:force_original_aspect_ratio=increase,crop=${width}:${height}:x='${xExpr}':y=0${sharp},setsar=1,fps=${fps}${trimTail}`;
  }
  const sharpTail = opts?.sharpen ? ',unsharp=5:5:0.6:5:5:0.0' : '';
  if (kind === 'video' || isGif) {
    // Segundo plano de una escena partida (social_pro): mismo medio con un acercamiento claro al centro.
    const punch = opts?.punch
      ? `,scale=${even(width * PUNCH_ZOOM)}:${even(height * PUNCH_ZOOM)}:force_original_aspect_ratio=increase,crop=${width}:${height}`
      : '';
    return `,scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}${sharpTail}${punch},setsar=1,fps=${fps}${trimTail}`;
  }

  // Supersample static images to 1.25x before zoompan (>1.16x max zoom) for crisp pans with ~30% faster encoding
  const superW = Math.round(width * 1.25);
  const superH = Math.round(height * 1.25);
  const pz = opts?.punch ? PUNCH_ZOOM : 1;
  const baseSuper = `,scale=${even(superW * pz)}:${even(superH * pz)}:force_original_aspect_ratio=increase,crop=${superW}:${superH}${sharpTail},setsar=1`;

  const effective = motion || (kenBurns ? 'zoom_in' : 'zoom_in');
  const denom = Math.max(1, frames - 1);
  // Con social_pro el Ken Burns de los fijos es más sutil (1.00 → 1.06); sin preset, los valores de siempre.
  const sub = opts?.subtleZoom === true;
  if (effective === 'static') {
    return `${baseSuper},zoompan=z='1+${sub ? '0.06' : '0.18'}*on/${denom}':x='(iw-iw/zoom)*(0.5+0.15*sin(2*PI*on/${denom}))':y='(ih-ih/zoom)*0.5':d=${frames}:s=${width}x${height}:fps=${fps}${trimTail}`;
  }
  if (effective === 'zoom_out') {
    return `${baseSuper},zoompan=z='${sub ? '1.06-0.06' : '1.24-0.24'}*on/${denom}':x='(iw-iw/zoom)*0.5':y='(ih-ih/zoom)*(0.45+0.1*on/${denom})':d=${frames}:s=${width}x${height}:fps=${fps}${trimTail}`;
  }
  if (effective === 'pan_right') {
    return `${baseSuper},zoompan=z='${sub ? '1.06' : '1.18'}':x='(iw-iw/zoom)*on/${denom}':y='(ih-ih/zoom)*(0.35+0.25*sin(PI*on/${denom}))':d=${frames}:s=${width}x${height}:fps=${fps}${trimTail}`;
  }
  return `${baseSuper},zoompan=z='1+${sub ? '0.06' : '0.24'}*on/${denom}':x='(iw-iw/zoom)*0.5':y='(ih-ih/zoom)*(0.55-0.12*on/${denom})':d=${frames}:s=${width}x${height}:fps=${fps}${trimTail}`;
}

const XFADE_CYCLE = ['fade', 'wipeleft', 'smoothleft', 'slideup', 'dissolve'] as const;

function resolveXfadeTransition(requested: string | undefined, idx: number): string {
  switch (requested) {
    case 'fade':
    case 'wipeleft':
    case 'smoothleft':
    case 'slideup':
    case 'dissolve':
      return requested;
    case 'whip':
      return 'smoothleft';
    case 'zoom':
      return 'dissolve';
    case 'cut':
      return 'wipeleft';
    default:
      return XFADE_CYCLE[idx % XFADE_CYCLE.length];
  }
}

/** Con `social_pro`: cortes rápidos y limpios. cut → fundido muy corto, whip → barrido, zoom → zoom, fade → fundido ≤ 0,2 s. */
const SOCIAL_XFADE_CYCLE = ['fadefast', 'smoothleft', 'zoomin'] as const;
export const SOCIAL_XFADE_SEC = 0.18;
function resolveSocialXfadeTransition(requested: string | undefined, idx: number): string {
  switch (requested) {
    case 'cut':
      return 'fadefast';
    case 'whip':
      return 'smoothleft';
    case 'zoom':
      return 'zoomin';
    case 'fade':
      return 'fade';
    default:
      return SOCIAL_XFADE_CYCLE[idx % SOCIAL_XFADE_CYCLE.length];
  }
}

/** Ningún plano de `social_pro` dura más que esto; los del arranque (escena 1), menos. */
export const SOCIAL_MAX_SHOT_SEC = 2.8;
export const SOCIAL_HOOK_SHOT_SEC = 2.2;
/** Acercamiento de los planos alternos: con menos no se percibe el corte. */
const PUNCH_ZOOM = 1.22;

/**
 * Ritmo de `social_pro`: toda escena de más de 2,8 s (2,2 s la primera) se parte en ceil(dur/máximo) planos del mismo medio, alternando plano general y acercamiento, con corte en seco.
 * Solo cambia lo visual: la duración total, la voz y los subtítulos no se mueven.
 */
export function planSocialShots<T extends { durationSec: number; continuous?: boolean; transition?: 'cut' | 'whip' | 'zoom' | 'fade' }>(
  items: T[]
): Array<T & { shotB?: boolean; punch?: boolean; seekSec?: number }> {
  const out: Array<T & { shotB?: boolean; punch?: boolean; seekSec?: number }> = [];
  for (const [i, item] of items.entries()) {
    const max = i === 0 ? SOCIAL_HOOK_SHOT_SEC : SOCIAL_MAX_SHOT_SEC;
    const dur = Math.max(0.8, Math.min(60, Number(item.durationSec) || 2.5));
    if (dur <= max || item.continuous) {
      out.push(item);
      continue;
    }
    const n = Math.ceil(dur / max - 1e-9);
    const each = Number((dur / n).toFixed(3));
    let at = 0;
    for (let k = 0; k < n; k++) {
      const d = k === n - 1 ? Number((dur - at).toFixed(3)) : each;
      out.push(k === 0 ? { ...item, durationSec: d } : { ...item, durationSec: d, transition: 'cut', shotB: true, punch: k % 2 === 1, seekSec: Number(at.toFixed(3)) });
      at += d;
    }
  }
  return out;
}

function altMotion(m: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static' | undefined): 'zoom_in' | 'zoom_out' {
  return m === 'zoom_in' || m === undefined ? 'zoom_out' : 'zoom_in';
}

function watermarkCoords(pos: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right' | undefined): string {
  switch (pos) {
    case 'top_left':
      return 'x=36:y=36';
    case 'bottom_left':
      return 'x=36:y=h-th-44';
    case 'bottom_right':
      return 'x=w-tw-36:y=h-th-44';
    case 'top_right':
    default:
      return 'x=w-tw-36:y=36';
  }
}

export function buildLocalFfmpegArgs(params: {
  inputFiles: Array<{
    filePath: string;
    kind: 'image' | 'video';
    isGif?: boolean;
    durationSec: number;
    kenBurns: boolean;
    motion?: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static';
    transition?: 'cut' | 'whip' | 'zoom' | 'fade';
    caption: string;
    srcWidth?: number;
    srcHeight?: number;
    /** Duración real del vídeo de entrada (sondeada). Si es algo más corto que la escena, se ralentiza en vez de repetirse. */
    srcDurationSec?: number;
    /** Toma continua: no se parte en planos. */
    continuous?: boolean;
  }>;
  audioVoicePath?: string;
  audioMusicPath?: string;
  sfxEvents?: SfxTimelineEvent[];
  musicVolume: number;
  aspectRatio: '9:16' | '16:9';
  subtitleStyle: SubtitleStyleId;
  assFilePath?: string;
  watermarkHandle: string;
  watermarkPosition?: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';
  /** Barra fina de progreso arriba (retención); se dibuja con un overlay, sin filtros recientes. */
  progressBar?: boolean;
  fps?: 30 | 60;
  preset?: 'medium' | 'veryfast';
  /** Personaje(s) PNG con transparencia; se dibujan antes de los subtítulos (ass). */
  characterOverlays?: CharacterOverlaySpec[];
  /** Mezcla decidida por el Productor: objetivo de sonoridad de la voz y bajada extra de la música (dB, ≤ 0). */
  audioMix?: { loudnessTarget?: number; musicDuckDb?: number };
  /** 'social_pro': encuadre vertical a pantalla completa (cover / cover_pan), difuminado solo como último recurso. Ausente = como siempre. */
  finishPreset?: FinishPreset;
  /** Llenar el cuadro con el clip (cover) sin el resto del acabado para redes. */
  fillFrame?: boolean;
  outputPath: string;
}): string[] {
  const width = params.aspectRatio === '16:9' ? 1920 : 1080;
  const height = params.aspectRatio === '16:9' ? 1080 : 1920;
  const fps = params.fps === 60 ? 60 : 30;
  const preset = params.preset || 'medium';
  const wmXY = watermarkCoords(params.watermarkPosition);

  const args: string[] = ['-hide_banner', '-nostats', '-loglevel', 'error', '-y'];
  const filters: string[] = [];

  const social = params.finishPreset === 'social_pro';
  // social_pro: las escenas largas se parten en 2 planos (solo visual); sin preset, la lista de siempre.
  const items: Array<(typeof params.inputFiles)[number] & { shotB?: boolean; punch?: boolean; seekSec?: number }> = social ? planSocialShots(params.inputFiles) : params.inputFiles;
  const sceneCount = items.length;
  const minSceneDur = Math.min(...items.map((f) => Math.max(0.8, Number(f.durationSec) || 2.5)));
  const xfadeDur = sceneCount > 1 ? (social ? SOCIAL_XFADE_SEC : Math.min(0.4, Math.max(0.2, minSceneDur * 0.25))) : 0;

  let totalVideoDur = 0;

  items.forEach((item, idx) => {
    const dur = Math.max(0.8, Math.min(60, Number(item.durationSec) || 2.5));
    totalVideoDur += dur;

    // Extend every non-final clip by xfadeDur so xfade overlap preserves exact 1:1 sync with audio & subtitles
    const clipDur = idx < sceneCount - 1 ? dur + xfadeDur : dur;
    const clipFrames = Math.max(24, Math.round(clipDur * fps));
    const isGif = Boolean(item.isGif || /\.gif(\?|$)/i.test(item.filePath));

    if (item.kind === 'image') {
      if (isGif) {
        args.push('-ignore_loop', '0', '-t', clipDur.toFixed(3), '-i', item.filePath);
      } else {
        args.push('-i', item.filePath);
      }
    }
    // Clip algo más corto que la escena (típico de vídeo IA: 2–5 s): cámara lenta suave hasta ×2,2 en vez de un bucle
    // con salto visible. Más corto aún: bucle, como antes.
    const src = item.kind === 'video' && !isGif ? Number(item.srcDurationSec) || 0 : 0;
    const stretch = src >= 0.5 && src < clipDur * 0.97 && clipDur / src <= 2.2 ? clipDur / src + 0.02 : 0;
    if (item.kind !== 'image') {
      if (stretch) args.push('-i', item.filePath);
      else {
        // Segundo plano de una escena partida: continúa por donde acabó el primero si el clip da para ello.
        const seek = item.shotB && Number(item.seekSec) > 0 && Number(item.srcDurationSec) >= Number(item.seekSec) + clipDur + 0.05 ? Number(item.seekSec) : 0;
        args.push('-stream_loop', '-1', '-t', clipDur.toFixed(3), ...(seek ? ['-ss', seek.toFixed(3)] : []), '-i', item.filePath);
      }
    }

    // En vertical se llena siempre la pantalla (con recorrido de cámara en los clips horizontales): las bandas borrosas restan.
    const fill = params.finishPreset === 'social_pro' || params.fillFrame === true || height > width;
    const framing = chooseFraming(item.srcWidth, item.srcHeight, width, height, item.kind, isGif, fill ? 'social_pro' : undefined);
    const motionFilter = (stretch ? `setpts=${stretch.toFixed(4)}*PTS,` : '') + buildMotionFilter(
      item.kind,
      isGif,
      item.punch ? altMotion(item.motion) : item.motion,
      item.kenBurns,
      clipFrames,
      clipDur,
      width,
      height,
      fps,
      fill
        ? { ...(social ? { subtleZoom: true } : {}), ...(framing !== 'blur' && coverUpscale(item.srcWidth, item.srcHeight, width, height) > 1.8 ? { sharpen: true } : {}), ...(framing === 'cover_pan' ? { panDir: (idx % 2 === 0 ? 1 : -1) as 1 | -1 } : {}), ...(item.punch ? { punch: true } : {}) }
        : undefined
    ).replace(/^,+/, '');

    // Otra orientación que el vídeo: la imagen entera sobre una copia difuminada de sí misma (sin recortes feos).
    let sceneInput = `[${idx}:v]`;
    if (framing === 'blur') {
      const isStill = item.kind === 'image' && !isGif;
      const cw = isStill ? Math.round(width * 1.25) : width;
      const ch = isStill ? Math.round(height * 1.25) : height;
      filters.push(`${sceneInput}split=2[bs${idx}][fs${idx}]`);
      filters.push(`[bs${idx}]scale=${cw}:${ch}:force_original_aspect_ratio=increase,crop=${cw}:${ch},boxblur=40:6,eq=brightness=-0.08[bb${idx}]`);
      filters.push(`[fs${idx}]scale=${cw}:${ch}:force_original_aspect_ratio=decrease[ff${idx}]`);
      filters.push(`[bb${idx}][ff${idx}]overlay=(W-w)/2:(H-h)/2[cp${idx}]`);
      sceneInput = `[cp${idx}]`;
    }
    const sceneFilterParts = [motionFilter];
    if (!params.assFilePath && item.caption) {
      sceneFilterParts.push(
        `drawtext=text='${escapeDrawtext(item.caption)}':fontcolor=0xFACC15:fontsize=52:borderw=4:bordercolor=0x000000:x=(w-text_w)/2:y=h*0.78`
      );
    }
    sceneFilterParts.push('format=yuv420p');

    filters.push(`${sceneInput}${sceneFilterParts.join(',')}[v${idx}]`);
  });

  // Chain smooth xfade transitions when multiple scenes exist
  let lastVideoLabel = '[v0]';
  if (sceneCount > 1) {
    let cumDur = 0;
    for (let i = 0; i < sceneCount - 1; i++) {
      const dur = Math.max(0.8, Math.min(60, Number(items[i].durationSec) || 2.5));
      cumDur += dur;
      const offset = Math.max(0.1, cumDur);
      const trans = social ? resolveSocialXfadeTransition(items[i + 1].transition, i) : resolveXfadeTransition(items[i + 1].transition, i);
      const nextLabel = i === sceneCount - 2 ? '[vxf]' : `[xf${i}]`;
      filters.push(
        `${lastVideoLabel}[v${i + 1}]xfade=transition=${trans}:duration=${xfadeDur.toFixed(3)}:offset=${offset.toFixed(3)}${nextLabel}`
      );
      lastVideoLabel = nextLabel;
    }
  }

  // Un color común para clips, fotos y dibujos; antes del personaje y los subtítulos, que conservan el suyo.
  const grade = social ? colorGradeFilter() : '';
  if (grade) {
    filters.push(`${lastVideoLabel}${grade},format=yuv420p[graded]`);
    lastVideoLabel = '[graded]';
  }

  // Personaje: sus PNG van al final de las entradas (los índices de audio/SFX no se mueven) y se dibuja antes de ass=.
  const characterOverlays = Array.isArray(params.characterOverlays) ? params.characterOverlays : [];
  const audioInputCount =
    (params.audioVoicePath ? 1 : 0) +
    (params.audioMusicPath ? 1 : 0) +
    (Array.isArray(params.sfxEvents) ? Math.min(20, params.sfxEvents.length) : 0);
  const characterLayer = buildCharacterLayerFilters({
    overlays: characterOverlays,
    baseLabel: lastVideoLabel,
    firstInputIndex: sceneCount + audioInputCount,
    width,
    height,
    subtitleBand: subtitleBandFor(width, height, params.finishPreset),
    grounded: social,
  });
  filters.push(...characterLayer.filters);
  lastVideoLabel = characterLayer.outLabel;

  const finalVideoFilters: string[] = [];
  if (params.assFilePath) {
    finalVideoFilters.push(`ass='${escapeAssFilterPath(params.assFilePath)}'`);
  }
  if (params.watermarkHandle) {
    finalVideoFilters.push(
      `drawtext=text='${escapeDrawtext(params.watermarkHandle)}':fontcolor=white@0.78:fontsize=26:borderw=2:bordercolor=black@0.55:${wmXY}`
    );
  }
  finalVideoFilters.push('format=yuv420p');
  const clampedTotalDur = Math.min(300, Math.max(1, Number(totalVideoDur.toFixed(2))));
  if (params.progressBar) {
    filters.push(`${lastVideoLabel}${finalVideoFilters.join(',')}[vpre]`);
    filters.push(`color=c=0x22D3EE:s=${width}x${height >= 1500 ? 8 : 6}:r=${fps}:d=${(clampedTotalDur + 1).toFixed(2)}[pbar]`);
    filters.push(`[vpre][pbar]overlay=x='-w+w*t/${clampedTotalDur.toFixed(2)}':y=0:eof_action=pass,format=yuv420p[vout]`);
  } else {
    filters.push(`${lastVideoLabel}${finalVideoFilters.join(',')}[vout]`);
  }
  let nextInputIdx = items.length;
  const audioLabels: string[] = [];
  const hasVoice = Boolean(params.audioVoicePath);
  const hasMusic = Boolean(params.audioMusicPath);

  const audioFmt = 'aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo';
  // social_pro: voz a −14 LUFS / TP −1 y música 6 dB más baja por defecto (la mezcla de la petición manda).
  const voiceLufs = typeof params.audioMix?.loudnessTarget === 'number' && Number.isFinite(params.audioMix.loudnessTarget) ? params.audioMix.loudnessTarget : social ? -14 : -16;
  const voiceTp = social ? '-1' : '-1.5';
  const duckDb = typeof params.audioMix?.musicDuckDb === 'number' && Number.isFinite(params.audioMix.musicDuckDb) ? (social ? Math.min(-6, params.audioMix.musicDuckDb) : Math.min(0, params.audioMix.musicDuckDb)) : social ? -6 : 0;
  // P-36: `loudnorm` sobre silencio digital puro devuelve NaN/Inf y el codificador AAC aborta. Se mezcla un ruido
  // de −94 dBFS (inaudible) antes de normalizar, de modo que una pista muda ya no rompe la exportación.
  const guarded = (idx: number, out: string): string =>
    `[${idx}:a]${audioFmt}[g${out}a];anoisesrc=r=44100:a=0.00002:c=white[g${out}n];[g${out}a][g${out}n]amix=inputs=2:duration=first:normalize=0`;
  if (params.audioVoicePath) {
    args.push('-i', params.audioVoicePath);
    const vIdx = nextInputIdx++;
    if (hasMusic) {
      filters.push(
        `${guarded(vIdx, 'v')},highpass=f=80,acompressor=threshold=-18dB:ratio=3:attack=10:release=120,loudnorm=I=${voiceLufs}:TP=${voiceTp}:LRA=11,${audioFmt},apad,asplit=2[va][va_sc]`
      );
    } else {
      filters.push(
        `${guarded(vIdx, 'v')},highpass=f=80,acompressor=threshold=-18dB:ratio=3:attack=10:release=120,loudnorm=I=${voiceLufs}:TP=${voiceTp}:LRA=11,${audioFmt},apad[va]`
      );
    }
    audioLabels.push('[va]');
  }

  if (params.audioMusicPath) {
    args.push('-stream_loop', '-1', '-i', params.audioMusicPath);
    const mIdx = nextInputIdx++;
    if (hasVoice) {
      // La música se normaliza ANTES (antes quedaba ~26 dB bajo la voz: inaudible). Cama a ≈ −26 LUFS
      // (voz a −16), ajustable con musicVolume (0,16 = valor por defecto), y se baja más mientras habla la voz.
      // En vertical la música sube 2 dB: se nota en las pausas y la compresión lateral la sigue bajando bajo la voz.
      const bedLufs = Math.max(-40, Math.min(-18, (height > width ? -24 : -26) + 20 * Math.log10(Math.max(0.04, Math.min(0.5, params.musicVolume)) / 0.16) + duckDb));
      filters.push(
        `${guarded(mIdx, 'm')},loudnorm=I=${bedLufs.toFixed(1)}:TP=-3:LRA=7,${audioFmt}[ma_raw];[ma_raw][va_sc]sidechaincompress=threshold=0.025:ratio=4:attack=35:release=300,${audioFmt}[ma]`
      );
    } else {
      // Sin voz la música ES el audio: se normaliza a un nivel de reproducción real (antes salía a ≈ −32 LUFS,
      // casi inaudible en el móvil). musicVolume 0,16 (defecto) → ≈ −20 LUFS; 0,4 → ≈ −12 LUFS.
      const vol = Math.max(0.08, Math.min(0.4, params.musicVolume));
      const musicLufs = Math.max(-30, Math.min(-11, -12 + 20 * Math.log10(vol / 0.4) + duckDb));
      filters.push(`${guarded(mIdx, 'm')},loudnorm=I=${musicLufs.toFixed(1)}:TP=-1.5:LRA=7,${audioFmt}[ma]`);
    }
    audioLabels.push('[ma]');
  }

  const sfxList = Array.isArray(params.sfxEvents) ? params.sfxEvents.slice(0, 20) : [];
  sfxList.forEach((ev, sIdx) => {
    const delayMs = Math.max(0, Math.round(ev.startMs));
    const sfxVol = Math.max(0.15, Math.min(0.85, typeof ev.volume === 'number' ? ev.volume : 0.42));
    args.push('-i', ev.filePath);
    const inputIdx = nextInputIdx++;
    filters.push(
      `[${inputIdx}:a]${audioFmt},volume=${sfxVol.toFixed(2)},adelay=${delayMs}|${delayMs},apad[sfx${sIdx}]`
    );
    audioLabels.push(`[sfx${sIdx}]`);
  });

  // social_pro: fundido de entrada de 0,3 s y de salida de 0,6 s sobre la mezcla final.
  // social_pro: el programa tiene sonoridad fija de plataforma (−14 LUFS, TP −1) sea cual sea audioMix (que solo da forma a la voz).
  // Va tras atrim: la voz lleva apad (infinita) y loudnorm no puede medir una señal sin fin.
  // Todo vídeo vertical es para redes: sonoridad de plataforma aunque no lleve el acabado.
  const programNorm = social || height > width ? `,loudnorm=I=-14:TP=-1:LRA=11,${audioFmt},alimiter=limit=0.89` : '';
  const audioFades = social ? `,afade=t=in:st=0:d=0.3,afade=t=out:st=${Math.max(0, clampedTotalDur - 0.6).toFixed(2)}:d=0.6` : '';
  let audioMap: string | null = null;
  if (audioLabels.length === 1) {
    filters.push(`${audioLabels[0]}atrim=0:${clampedTotalDur.toFixed(2)}${programNorm}${audioFades}[aout]`);
    audioMap = '[aout]';
  } else if (audioLabels.length > 1) {
    filters.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=2:normalize=0,alimiter=limit=0.95,atrim=0:${clampedTotalDur.toFixed(2)}${programNorm}${audioFades}[aout]`
    );
    audioMap = '[aout]';
  }

  for (const png of characterLayer.inputs) args.push('-loop', '1', '-i', png);

  args.push('-filter_complex', filters.join(';'));
  args.push('-map', '[vout]');
  if (audioMap) {
    args.push('-map', audioMap, '-c:a', 'aac', '-b:a', '192k');
  }
  args.push(
    '-c:v',
    'libx264',
    '-preset',
    preset,
    // Más bitrate en las zonas oscuras (aq-mode 3) y CRF 18: Instagram y TikTok vuelven a comprimir, y lo que llega flojo sale con bandas.
    '-crf',
    '18',
    '-maxrate',
    '10M',
    '-bufsize',
    '20M',
    '-x264-params',
    'aq-mode=3',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-t',
    clampedTotalDur.toFixed(2),
    params.outputPath
  );

  return args;
}

/** Objetivo de sonoridad del programa en redes (LUFS). */
const SOCIAL_LUFS = -14;

/** Ganancia que falta para llegar al objetivo; undefined si la medida no sirve o ya está a menos de 0,5 dB. */
export function loudnessCorrection(ebur128Log: string, target = SOCIAL_LUFS): number | undefined {
  const summary = ebur128Log.slice(Math.max(0, ebur128Log.lastIndexOf('Summary:')));
  const m = summary.match(/I:\s*(-?\d+(?:\.\d+)?) LUFS/);
  const lufs = m ? Number(m[1]) : NaN;
  if (!Number.isFinite(lufs) || lufs < -50) return undefined; // silencio
  const gain = target - lufs;
  return Math.abs(gain) < 0.5 ? undefined : Math.max(-12, Math.min(12, gain));
}

/** loudnorm en una pasada se desvía 1-2 dB en vídeos cortos: se mide el resultado y se corrige solo el audio (el vídeo se copia). */
async function correctProgramLoudness(ffmpegBin: string, file: string, workDir: string): Promise<void> {
  const bin = assertSafeBinaryPath(ffmpegBin);
  const { stderr } = await execFileAsync(bin, ['-hide_banner', '-nostdin', '-nostats', '-i', file, '-vn', '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'], { shell: false, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  const gain = loudnessCorrection(String(stderr));
  if (gain === undefined) return;
  const fixed = resolveSafeFile(workDir, 'loudness-fixed.mp4');
  await runFfmpegProcess(bin, ['-y', '-nostdin', '-i', file, '-map', '0', '-c', 'copy', '-af', `volume=${gain.toFixed(2)}dB,alimiter=limit=0.89:level=disabled`, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', fixed], 120_000, workDir);
  // El vídeo se copia tal cual, así que el tamaño debe ser parecido; si no, algo falló y se deja el original.
  if (fs.statSync(fixed).size < fs.statSync(file).size * 0.5) return;
  // Copia aparte y cambio de nombre: un disco lleno a media copia nunca estropea el MP4 ya terminado.
  const swap = `${file}.tmp`;
  try {
    fs.copyFileSync(fixed, swap);
    fs.renameSync(swap, file);
  } finally {
    fs.rmSync(swap, { force: true });
  }
}

export async function runLocalFfmpegRender(params: {
  ffmpegBin: string;
  jobId: string;
  project: ExportProjectPayload;
  watermarkHandle: string;
  resolveMediaToFile: (url: string, workDir: string, prefix: string) => Promise<string>;
  onProgress: (pct: number) => void;
}): Promise<{
  outputFile: string;
  fileName: string;
  sizeBytes: number;
  sfxMixedCount: number;
  /** La pista elegida no se pudo abrir y suena la sintética: antes el vídeo salía mudo sin avisar. */
  musicFallback?: boolean;
  probedAudioMs?: number;
}> {
  ensureTempDirs();
  const workDir = fs.mkdtempSync(path.join(LOCAL_RENDER_DIR, `work_${params.jobId}_`));
  const fileName = `${params.jobId}.mp4`;
  const outputFile = resolveSafeFile(LOCAL_RENDER_DIR, fileName);
  const allowedRoots = [workDir, LOCAL_UPLOAD_DIR, LOCAL_RENDER_DIR];

  try {
    params.onProgress(16);
    const inputFiles: Array<{
      filePath: string;
      kind: 'image' | 'video';
      isGif?: boolean;
      durationSec: number;
      kenBurns: boolean;
      motion?: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static';
      transition?: 'cut' | 'whip' | 'zoom' | 'fade';
      caption: string;
      srcWidth?: number;
      srcHeight?: number;
      srcDurationSec?: number;
      continuous?: boolean;
    }> = [];
    const sfxEvents: SfxTimelineEvent[] = [];
    let timelineCursorSec = 0;

    for (let i = 0; i < params.project.scenes.length; i++) {
      const s = params.project.scenes[i];
      const localPath = assertPathWithinAllowedRoots(
        await params.resolveMediaToFile(s.mediaUrl, workDir, `scene_${i}`),
        allowedRoots
      );
      const isGif = /\.gif(\?|$)/i.test(localPath) || /\.gif(\?|$)/i.test(s.mediaUrl);
      const probed = await probeMediaWithMediabunny(localPath);
      const effectiveKind: 'image' | 'video' = isGif
        ? 'image'
        : probed.kind === 'video'
          ? 'video'
          : probed.kind === 'image'
            ? 'image'
            : s.mediaKind;

      inputFiles.push({
        filePath: localPath,
        kind: effectiveKind,
        isGif,
        durationSec: s.durationSec,
        kenBurns: s.kenBurns !== false,
        ...(s.continuous === true && effectiveKind === 'video' ? { continuous: true } : {}),
        motion: s.motion,
        transition: s.transition,
        caption: (s.screenText || s.narration || '').slice(0, 90),
        srcWidth: probed.width,
        srcHeight: probed.height,
        ...(effectiveKind === 'video' && !isGif && probed.durationSec ? { srcDurationSec: probed.durationSec } : {}),
      });

      const startMs = Math.round(timelineCursorSec * 1000);
      if (s.sfxUrl) {
        const sfxPath = await params.resolveMediaToFile(s.sfxUrl, workDir, `sfx_${i}`).catch(() => undefined);
        if (sfxPath) {
          sfxEvents.push({
            filePath: assertPathWithinAllowedRoots(sfxPath, allowedRoots),
            startMs,
            volume: 0.45,
          });
        }
      } else if (s.sfxTag && s.sfxTag !== 'none') {
        const validTag: SfxTagId =
          s.sfxTag === 'boom' || s.sfxTag === 'whoosh' || s.sfxTag === 'pop' || s.sfxTag === 'riser'
            ? s.sfxTag
            : 'whoosh';
        const wavPath = resolveSafeFile(workDir, `sfx_${i}_${validTag}.wav`);
        synthesizeSfxWav(validTag, wavPath);
        sfxEvents.push({ filePath: wavPath, startMs, volume: 0.36 });
      }

      timelineCursorSec += Math.max(0.8, Math.min(60, Number(s.durationSec) || 2.5));
      params.onProgress(16 + Math.round(((i + 1) / params.project.scenes.length) * 34));
    }
    if (params.project.finishPreset === 'social_pro') {
      // Barrido suave en los cortes que el Productor dejó sin efecto.
      const durations = params.project.scenes.map((x) => ({ durationSec: Math.max(0.8, Math.min(60, Number(x.durationSec) || 2.5)) }));
      const cuts = cutWhooshes(durations, sfxEvents.map((x) => x.startMs));
      if (cuts.length) {
        const wavPath = resolveSafeFile(workDir, 'sfx_cut.wav');
        synthesizeSfxWav('whoosh', wavPath);
        for (const startMs of cuts) sfxEvents.push({ filePath: wavPath, startMs, volume: 0.22 });
      }
    }

    let audioVoicePath: string | undefined;
    let audioMusicPath: string | undefined;
    let probedAudioMs: number | undefined;

    if (params.project.voiceAudioUrl) {
      const p = await params.resolveMediaToFile(params.project.voiceAudioUrl, workDir, 'voice').catch(() => undefined);
      if (p) {
        audioVoicePath = assertPathWithinAllowedRoots(p, allowedRoots);
        const audioProbe = await probeMediaWithMediabunny(audioVoicePath);
        probedAudioMs = audioProbe.durationMs;
        if (audioProbe.durationSec && audioProbe.durationSec > timelineCursorSec + 0.35 && inputFiles.length > 0) {
          const extra = Math.min(20, audioProbe.durationSec - timelineCursorSec + 0.15);
          inputFiles[inputFiles.length - 1].durationSec = Number(
            (inputFiles[inputFiles.length - 1].durationSec + extra).toFixed(2)
          );
        }
      }
    }
    let musicFallback = false;
    if (params.project.musicAudioUrl) {
      if (params.project.musicAudioUrl.startsWith('music://')) {
        const musicWav = resolveSafeFile(workDir, 'music_ambient.wav');
        synthesizeAmbientMusicWav(params.project.musicAudioUrl, musicWav);
        audioMusicPath = musicWav;
      } else {
        const p = await params.resolveMediaToFile(params.project.musicAudioUrl, workDir, 'music').catch(() => undefined);
        if (p) audioMusicPath = assertPathWithinAllowedRoots(p, allowedRoots);
        else {
          const musicWav = resolveSafeFile(workDir, 'music_ambient.wav');
          synthesizeAmbientMusicWav('music://dark-pulse', musicWav);
          audioMusicPath = musicWav;
          musicFallback = true;
        }
      }
    }

    const width = params.project.aspectRatio === '16:9' ? 1920 : 1080;
    const height = params.project.aspectRatio === '16:9' ? 1080 : 1920;
    const assText = buildViralAssSubtitles({
      width,
      height,
      subtitleStyle: params.project.subtitleStyle || 'hormozi',
      scenes: inputFiles.map((inp, idx) => ({
        durationSec: inp.durationSec,
        narration: params.project.scenes[idx]?.narration || '',
        caption: params.project.scenes[idx]?.screenText,
        hideSubtitles: params.project.scenes[idx]?.hideSubtitles,
      })),
      voiceWords: params.project.voiceWords,
      ctaText: params.project.ctaText,
      ...(params.project.finishPreset === 'social_pro' ? { finishPreset: 'social_pro' as const } : {}),
    });
    const assFilePath = resolveSafeFile(workDir, 'subtitles.ass');
    fs.writeFileSync(assFilePath, assText, 'utf-8');

    // Pass relative basename to libass filter with cwd=workDir so Windows drive colons/spaces never break ass='...'
    const args = buildLocalFfmpegArgs({
      inputFiles,
      audioVoicePath,
      audioMusicPath,
      sfxEvents,
      musicVolume: typeof params.project.musicVolume === 'number' ? params.project.musicVolume : 0.16,
      aspectRatio: params.project.aspectRatio || '9:16',
      subtitleStyle: params.project.subtitleStyle || 'hormozi',
      assFilePath: 'subtitles.ass',
      watermarkHandle: params.watermarkHandle,
      watermarkPosition: params.project.watermarkPosition,
      progressBar: params.project.progressBar === true,
      audioMix: params.project.audioMix,
      ...(params.project.finishPreset === 'social_pro' ? { finishPreset: 'social_pro' as const } : {}),
      ...(params.project.fillFrame === true ? { fillFrame: true } : {}),
      characterOverlays: (params.project.characterOverlays || []).filter((o) => {
        try {
          return Boolean(o && o.assetPath) && fs.existsSync(o.assetPath);
        } catch {
          return false;
        }
      }),
      fps: params.project.fps,
      preset: params.project.preset,
      outputPath: outputFile,
    });

    params.onProgress(60);
    const videoSec = inputFiles.reduce((acc, x) => acc + Math.max(0.8, Number(x.durationSec) || 2.5), 0);
    await oneMontageAtATime(() => retryStalled(() => runMontage({
      bin: assertSafeBinaryPath(params.ffmpegBin), args, cwd: workDir, videoSec, limitMs: montageLimitMs(videoSec),
      onProgress: (r) => params.onProgress(60 + Math.round(r * 33)),
    })));

    if (params.project.finishPreset === 'social_pro' || params.project.aspectRatio === '9:16') {
      // Nunca tumba el render: si falla, queda el MP4 ya exportado.
      await correctProgramLoudness(params.ffmpegBin, outputFile, workDir).catch(() => undefined);
    }

    params.onProgress(95);
    const stat = fs.statSync(outputFile);
    return { outputFile, fileName, sizeBytes: stat.size, sfxMixedCount: sfxEvents.length, probedAudioMs, ...(musicFallback ? { musicFallback } : {}) };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}





