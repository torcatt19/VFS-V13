import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { assertSafeBinaryPath } from '../../core/security.js';
import type { ExportProjectPayload, SubtitleStyleId } from './export-validator.js';
import { probeMediaWithMediabunny } from './mediabunny-probe.js';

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
export function buildViralAssSubtitles(params: {
  width: number;
  height: number;
  subtitleStyle: SubtitleStyleId;
  scenes: Array<{ durationSec: number; narration: string; caption?: string; hideSubtitles?: boolean }>;
  voiceWords?: Array<{ w: string; start: number; end: number }>;
  ctaText?: string;
}): string {
  const isHorizontal = params.width > params.height;
  const style = params.subtitleStyle || 'hormozi';

  // ASS colors use &HAABBGGRR
  const styleCfg = (() => {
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
    `Style: Main,${styleCfg.font},${styleCfg.fontSize},${styleCfg.primary},${styleCfg.accent},${styleCfg.outlineColor},${styleCfg.backColor},${styleCfg.bold},${styleCfg.italic},0,0,100,100,0,0,${styleCfg.borderStyle},${styleCfg.outline},${styleCfg.shadow},2,56,56,${styleCfg.marginV},1`,
    `Style: CTA,${styleCfg.font},${isHorizontal ? 38 : 44},&H00181008,&H00181008,&H00EED322,&H00EED322,-1,0,0,0,100,100,0,0,3,12,0,2,60,60,${isHorizontal ? 28 : 135},1`,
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
          .filter((w) => w.w.length > 0 && w.end > w.start)
      : [];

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

  // Group into short rhythmic chunks and emit per-word highlighted Dialogue frames
  for (let i = 0; i < words.length; i += styleCfg.chunkSize) {
    const chunk = words.slice(i, i + styleCfg.chunkSize);
    if (chunk.length === 0) continue;

    if (style === 'cinema' || style === 'minimalist') {
      const textLine = chunk.map((c) => (styleCfg.uppercase ? c.w.toUpperCase() : c.w)).join(' ');
      const start = chunk[0].start;
      const nextChunkStart = words[i + styleCfg.chunkSize]?.start;
      const rawEnd = chunk[chunk.length - 1].end + 0.12;
      const cappedEnd = nextChunkStart !== undefined && nextChunkStart > start ? Math.min(rawEnd, nextChunkStart - 0.02) : rawEnd;
      const end = Math.max(start + 0.35, cappedEnd);
      const fsFit = fitSubtitleFontSize(textLine, styleCfg.fontSize, params.width, styleCfg.bold !== 0);
      const fsTag = fsFit < styleCfg.fontSize ? `{\\fs${fsFit}}` : '';
      events.push(`Dialogue: 0,${formatAssTimestamp(start)},${formatAssTimestamp(end)},Main,,0,0,0,,${fsTag}${textLine}`);
    } else {
      for (let k = 0; k < chunk.length; k++) {
        const wStart = chunk[k].start;
        // El último palabra del grupo dura hasta +0,12 s, pero sin invadir el grupo siguiente (si no, salen dos líneas apiladas)
        const nextChunkStart = words[i + styleCfg.chunkSize]?.start;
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
              return `{\\c${styleCfg.accent}\\fscx108\\fscy108}${label}{\\c${styleCfg.primary}\\fscx100\\fscy100}`;
            }
            return label;
          })
          .join(' ');
        const plain = chunk.map((c) => (styleCfg.uppercase ? c.w.toUpperCase() : c.w)).join(' ');
        const fsFit2 = fitSubtitleFontSize(plain, styleCfg.fontSize, params.width, styleCfg.bold !== 0);
        const fsTag2 = fsFit2 < styleCfg.fontSize ? `{\\fs${fsFit2}}` : '';
        events.push(`Dialogue: 0,${formatAssTimestamp(wStart)},${formatAssTimestamp(wEnd)},Main,,0,0,0,,${fsTag2}${rendered}`);
      }
    }
  }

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

function buildMotionFilter(
  kind: 'image' | 'video',
  isGif: boolean,
  motion: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static' | undefined,
  kenBurns: boolean,
  frames: number,
  clipDur: number,
  width: number,
  height: number,
  fps: number
): string {
  const trimTail = `,trim=duration=${clipDur.toFixed(3)},setpts=PTS-STARTPTS`;
  if (kind === 'video' || isGif) {
    return `,scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1,fps=${fps}${trimTail}`;
  }

  // Supersample static images to 1.25x before zoompan (>1.16x max zoom) for crisp pans with ~30% faster encoding
  const superW = Math.round(width * 1.25);
  const superH = Math.round(height * 1.25);
  const baseSuper = `,scale=${superW}:${superH}:force_original_aspect_ratio=increase,crop=${superW}:${superH},setsar=1`;

  const effective = motion || (kenBurns ? 'zoom_in' : 'zoom_in');
  const denom = Math.max(1, frames - 1);
  if (effective === 'static') {
    return `${baseSuper},zoompan=z='1+0.18*on/${denom}':x='(iw-iw/zoom)*(0.5+0.15*sin(2*PI*on/${denom}))':y='(ih-ih/zoom)*0.5':d=${frames}:s=${width}x${height}:fps=${fps}${trimTail}`;
  }
  if (effective === 'zoom_out') {
    return `${baseSuper},zoompan=z='1.24-0.24*on/${denom}':x='(iw-iw/zoom)*0.5':y='(ih-ih/zoom)*(0.45+0.1*on/${denom})':d=${frames}:s=${width}x${height}:fps=${fps}${trimTail}`;
  }
  if (effective === 'pan_right') {
    return `${baseSuper},zoompan=z='1.18':x='(iw-iw/zoom)*on/${denom}':y='(ih-ih/zoom)*(0.35+0.25*sin(PI*on/${denom}))':d=${frames}:s=${width}x${height}:fps=${fps}${trimTail}`;
  }
  return `${baseSuper},zoompan=z='1+0.24*on/${denom}':x='(iw-iw/zoom)*0.5':y='(ih-ih/zoom)*(0.55-0.12*on/${denom})':d=${frames}:s=${width}x${height}:fps=${fps}${trimTail}`;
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
  outputPath: string;
}): string[] {
  const width = params.aspectRatio === '16:9' ? 1920 : 1080;
  const height = params.aspectRatio === '16:9' ? 1080 : 1920;
  const fps = params.fps === 60 ? 60 : 30;
  const preset = params.preset || 'medium';
  const wmXY = watermarkCoords(params.watermarkPosition);

  const args: string[] = ['-hide_banner', '-nostats', '-loglevel', 'error', '-y'];
  const filters: string[] = [];

  const sceneCount = params.inputFiles.length;
  const minSceneDur = Math.min(...params.inputFiles.map((f) => Math.max(0.8, Number(f.durationSec) || 2.5)));
  const xfadeDur = sceneCount > 1 ? Math.min(0.4, Math.max(0.2, minSceneDur * 0.25)) : 0;

  let totalVideoDur = 0;

  params.inputFiles.forEach((item, idx) => {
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
      else args.push('-stream_loop', '-1', '-t', clipDur.toFixed(3), '-i', item.filePath);
    }

    const motionFilter = (stretch ? `setpts=${stretch.toFixed(4)}*PTS,` : '') + buildMotionFilter(
      item.kind,
      isGif,
      item.motion,
      item.kenBurns,
      clipFrames,
      clipDur,
      width,
      height,
      fps
    ).replace(/^,+/, '');

    // Otra orientación que el vídeo: la imagen entera sobre una copia difuminada de sí misma (sin recortes feos).
    let sceneInput = `[${idx}:v]`;
    if (needsBlurFit(item.srcWidth, item.srcHeight, width, height)) {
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
      const dur = Math.max(0.8, Math.min(60, Number(params.inputFiles[i].durationSec) || 2.5));
      cumDur += dur;
      const offset = Math.max(0.1, cumDur);
      const trans = resolveXfadeTransition(params.inputFiles[i + 1].transition, i);
      const nextLabel = i === sceneCount - 2 ? '[vxf]' : `[xf${i}]`;
      filters.push(
        `${lastVideoLabel}[v${i + 1}]xfade=transition=${trans}:duration=${xfadeDur.toFixed(3)}:offset=${offset.toFixed(3)}${nextLabel}`
      );
      lastVideoLabel = nextLabel;
    }
  }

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
  let nextInputIdx = params.inputFiles.length;
  const audioLabels: string[] = [];
  const hasVoice = Boolean(params.audioVoicePath);
  const hasMusic = Boolean(params.audioMusicPath);

  const audioFmt = 'aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo';
  // P-36: `loudnorm` sobre silencio digital puro devuelve NaN/Inf y el codificador AAC aborta. Se mezcla un ruido
  // de −94 dBFS (inaudible) antes de normalizar, de modo que una pista muda ya no rompe la exportación.
  const guarded = (idx: number, out: string): string =>
    `[${idx}:a]${audioFmt}[g${out}a];anoisesrc=r=44100:a=0.00002:c=white[g${out}n];[g${out}a][g${out}n]amix=inputs=2:duration=first:normalize=0`;
  if (params.audioVoicePath) {
    args.push('-i', params.audioVoicePath);
    const vIdx = nextInputIdx++;
    if (hasMusic) {
      filters.push(
        `${guarded(vIdx, 'v')},highpass=f=80,acompressor=threshold=-18dB:ratio=3:attack=10:release=120,loudnorm=I=-16:TP=-1.5:LRA=11,${audioFmt},apad,asplit=2[va][va_sc]`
      );
    } else {
      filters.push(
        `${guarded(vIdx, 'v')},highpass=f=80,acompressor=threshold=-18dB:ratio=3:attack=10:release=120,loudnorm=I=-16:TP=-1.5:LRA=11,${audioFmt},apad[va]`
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
      const bedLufs = Math.max(-40, Math.min(-18, -26 + 20 * Math.log10(Math.max(0.04, Math.min(0.5, params.musicVolume)) / 0.16)));
      filters.push(
        `${guarded(mIdx, 'm')},loudnorm=I=${bedLufs.toFixed(1)}:TP=-3:LRA=7,${audioFmt}[ma_raw];[ma_raw][va_sc]sidechaincompress=threshold=0.025:ratio=4:attack=35:release=300,${audioFmt}[ma]`
      );
    } else {
      // Sin voz la música ES el audio: se normaliza a un nivel de reproducción real (antes salía a ≈ −32 LUFS,
      // casi inaudible en el móvil). musicVolume 0,16 (defecto) → ≈ −20 LUFS; 0,4 → ≈ −12 LUFS.
      const vol = Math.max(0.08, Math.min(0.4, params.musicVolume));
      const musicLufs = Math.max(-30, Math.min(-11, -12 + 20 * Math.log10(vol / 0.4)));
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

  let audioMap: string | null = null;
  if (audioLabels.length === 1) {
    filters.push(`${audioLabels[0]}atrim=0:${clampedTotalDur.toFixed(2)}[aout]`);
    audioMap = '[aout]';
  } else if (audioLabels.length > 1) {
    filters.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=2:normalize=0,alimiter=limit=0.95,atrim=0:${clampedTotalDur.toFixed(2)}[aout]`
    );
    audioMap = '[aout]';
  }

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
    '-crf',
    '20',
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
    if (params.project.musicAudioUrl) {
      if (params.project.musicAudioUrl.startsWith('music://')) {
        const musicWav = resolveSafeFile(workDir, 'music_ambient.wav');
        synthesizeAmbientMusicWav(params.project.musicAudioUrl, musicWav);
        audioMusicPath = musicWav;
      } else {
        const p = await params.resolveMediaToFile(params.project.musicAudioUrl, workDir, 'music').catch(() => undefined);
        if (p) audioMusicPath = assertPathWithinAllowedRoots(p, allowedRoots);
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
      fps: params.project.fps,
      preset: params.project.preset,
      outputPath: outputFile,
    });

    params.onProgress(60);
    await runFfmpegProcess(params.ffmpegBin, args, 360_000, workDir);

    params.onProgress(95);
    const stat = fs.statSync(outputFile);
    return { outputFile, fileName, sizeBytes: stat.size, sfxMixedCount: sfxEvents.length, probedAudioMs };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}
