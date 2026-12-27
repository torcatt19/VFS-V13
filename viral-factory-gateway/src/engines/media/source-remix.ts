/**
 * Motor nativo de Video Remix & Intelligent Production (Pro v2) para Viral Factory Gateway.
 * Reutiliza la infraestructura existente de VFS-V13:
 *  - FFmpeg/FFprobe del Gateway (`config.ffmpegBin`, `resolveFfprobeBin`, `LOCAL_UPLOAD_DIR`, `resolveSafeFile`).
 *  - `stateStore` para registrar fotogramas clave y fragmentos MP4 como recursos reales (`/v1/media/uploads/...`).
 *  - Manifiesto lateral `<assetId>.remix.json` (mismo patrón de procedencia que `tools/runner.ts`).
 *  - `AgentLlm` para análisis visual opcional de fotogramas y emparejamiento con guion.
 *  - `aiEngine.transcribe` (y respaldo `whisper_space` vía `toolRunner`) para transcripción real del vídeo fuente.
 *  - `activityBus` para emitir progreso en tiempo real hacia `ControlRoom`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveFfprobeBin } from '../../core/config.js';
import { assertSafeBinaryPath } from '../../core/security.js';
import type { PersistentStateStore } from '../../core/state-store.js';
import { activityBus } from '../agents/activity-bus.js';
import type { AgentLlm, AgentTrace } from '../agents/types.js';
import type { AiTranscribeResult, LabeledImageInput } from '../ai/router.js';
import {
  ensureTempDirs,
  LOCAL_UPLOAD_DIR,
  resolveSafeFile,
} from '../render/ffmpeg-local.js';

const execFileAsync = promisify(execFile);

export const MAX_REMIX_CLIP_SEC = 300;
export const MAX_REMIX_SCENES = 16;
export const MAX_BATCH_CLIPS = 10;

export type ReframePreset =
  | 'original'
  | '9:16_blur'
  | '9:16_crop'
  | '1:1_blur'
  | '1:1_crop'
  | '16:9_blur'
  | '16:9_crop';

export const REFRAME_PRESETS: ReframePreset[] = [
  'original',
  '9:16_blur',
  '9:16_crop',
  '1:1_blur',
  '1:1_crop',
  '16:9_blur',
  '16:9_crop',
];

export interface SourceProbeMetadata {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  hasAudio: boolean;
  audioChannels: number;
  sampleRate: number | null;
  bitrateKbps: number;
  fileSizeBytes: number;
  formatName: string;
}

export interface AudioInterval {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface AudioActivitySummary {
  hasAudio: boolean;
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
  silenceCount: number;
  totalSilenceSec: number;
  speechRatio: number;
  silences: AudioInterval[];
  speechSegments: AudioInterval[];
}

export interface RemixTranscript {
  provider: string;
  model: string;
  language: string;
  text: string;
  hook: string;
  segments: Array<{ start?: number; end?: number; text: string }>;
  transcribedAt: string;
}

export interface RemixSceneItem {
  id: string;
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  frameAssetId: string;
  frameUrl: string;
  visualDescription: string;
  mainAction: string;
  shotType: string;
  cameraMovement: string;
  environment: string;
  mood: string;
  narrativeUtility: string;
  analysisSource: 'ffmpeg_only' | 'ffmpeg_ai';
  highlightScore: number;
  highlightLabel: 'Gancho viral' | 'Alto impacto' | 'Útil' | 'Relleno';
  scoreReasons: string[];
  silenceRatio: number;
  isRecommendedHook: boolean;
}

export interface SourceAnalysisResult {
  sourceAssetId: string;
  sourceUrl: string;
  metadata: SourceProbeMetadata;
  scenes: RemixSceneItem[];
  analysisMode: 'ffmpeg_only' | 'ffmpeg_ai';
  notes: string;
  analyzedAt: string;
  audioSummary: AudioActivitySummary;
  highlights: string[];
  transcript?: RemixTranscript | null;
}

export interface ExtractedRemixClip {
  id: string;
  assetId: string;
  url: string;
  sourceAssetId: string;
  label: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  fileSizeBytes: number;
  reframe: ReframePreset;
  normalizedAudio: boolean;
  speed: number;
  snappedToSilence: boolean;
  provenanceNote: string;
  createdAt: string;
}

export interface ScriptMatchEntry {
  sceneIndex: number;
  sceneText: string;
  recommendedAction: 'reutilizar_fragmento' | 'generar_escena' | 'animar_recurso' | 'auto';
  matchedClipId: string | null;
  matchedClipUrl: string | null;
  matchedSceneId: string | null;
  recommendedRoute: 'video' | 'ai' | 'ai_image' | 'stock' | 'text' | 'auto';
  reason: string;
  gapDescription: string | null;
}

export interface ScriptMatchResult {
  source: 'ai' | 'rules';
  continuityNote: string;
  matches: ScriptMatchEntry[];
  sceneOverrides: Array<{
    kind: string;
    url?: string;
    prompt?: string;
    query?: string;
  } | null>;
}

export interface RemixSessionManifest {
  version: 2;
  sourceAssetId: string;
  licenseId: string;
  analysis: SourceAnalysisResult | null;
  clips: ExtractedRemixClip[];
  transcript: RemixTranscript | null;
  updatedAt: string;
}

export interface ClipExtractOptions {
  reframe?: ReframePreset;
  normalizeAudio?: boolean;
  speed?: number;
  snapToSilence?: boolean;
  includeAudio?: boolean;
}

function getBins(ffmpegBin?: string): { ffmpeg: string; ffprobe: string } {
  const ffmpeg = assertSafeBinaryPath(ffmpegBin || process.env.FFMPEG_BIN || 'ffmpeg');
  const ffprobe = resolveFfprobeBin(ffmpeg);
  return { ffmpeg, ffprobe };
}

function parseFrameRate(raw: unknown): number {
  const s = String(raw || '').trim();
  if (!s) return 0;
  const parts = s.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(2));
    }
  }
  const v = Number(s);
  return Number.isFinite(v) && v > 0 ? Number(v.toFixed(2)) : 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function manifestFilePath(sourceAssetId: string, uploadDir?: string): string {
  const baseDir = uploadDir || LOCAL_UPLOAD_DIR;
  return resolveSafeFile(baseDir, `${sourceAssetId}.remix.json`);
}

export function loadRemixManifest(
  sourceAssetId: string,
  licenseId: string,
  uploadDir?: string,
): RemixSessionManifest | null {
  try {
    const p = manifestFilePath(sourceAssetId, uploadDir);
    if (!fs.existsSync(p)) return null;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as RemixSessionManifest;
    if (!raw || raw.licenseId !== licenseId || raw.sourceAssetId !== sourceAssetId) {
      return null;
    }
    return {
      version: 2,
      sourceAssetId: raw.sourceAssetId,
      licenseId: raw.licenseId,
      analysis: raw.analysis || null,
      clips: Array.isArray(raw.clips) ? raw.clips : [],
      transcript: raw.transcript || null,
      updatedAt: raw.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveRemixManifest(
  manifest: RemixSessionManifest,
  uploadDir?: string,
): RemixSessionManifest {
  const baseDir = uploadDir || LOCAL_UPLOAD_DIR;
  fs.mkdirSync(baseDir, { recursive: true });
  const next: RemixSessionManifest = {
    ...manifest,
    version: 2,
    clips: manifest.clips.slice(0, 40),
    updatedAt: new Date().toISOString(),
  };
  const p = manifestFilePath(manifest.sourceAssetId, baseDir);
  fs.writeFileSync(p, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function listRemixManifests(
  licenseId: string,
  uploadDir?: string,
  limit = 30,
): Array<{
  sourceAssetId: string;
  sourceUrl: string;
  durationSec: number;
  sceneCount: number;
  clipCount: number;
  hasTranscript: boolean;
  topHighlightScore: number;
  updatedAt: string;
}> {
  const baseDir = uploadDir || LOCAL_UPLOAD_DIR;
  if (!fs.existsSync(baseDir)) return [];
  const entries = fs.readdirSync(baseDir).filter((name) => name.endsWith('.remix.json'));
  const items: Array<{
    sourceAssetId: string;
    sourceUrl: string;
    durationSec: number;
    sceneCount: number;
    clipCount: number;
    hasTranscript: boolean;
    topHighlightScore: number;
    updatedAt: string;
  }> = [];

  for (const name of entries) {
    try {
      const p = resolveSafeFile(baseDir, name);
      const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as RemixSessionManifest;
      if (!raw || raw.licenseId !== licenseId || !raw.sourceAssetId) continue;
      const scenes = raw.analysis?.scenes || [];
      const topScore = scenes.reduce((acc, s) => Math.max(acc, Number(s.highlightScore) || 0), 0);
      items.push({
        sourceAssetId: raw.sourceAssetId,
        sourceUrl: `/v1/media/uploads/${raw.sourceAssetId}`,
        durationSec: raw.analysis?.metadata?.durationSec || 0,
        sceneCount: scenes.length,
        clipCount: Array.isArray(raw.clips) ? raw.clips.length : 0,
        hasTranscript: Boolean(raw.transcript?.text),
        topHighlightScore: topScore,
        updatedAt: raw.updatedAt || '',
      });
    } catch {
      // Ignorar manifiestos corruptos
    }
  }

  return items
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, Math.max(1, Math.min(100, limit)));
}

export async function probeUploadedMedia(
  filePath: string,
  ffmpegBin?: string,
): Promise<SourceProbeMetadata> {
  const { ffprobe } = getBins(ffmpegBin);
  const stat = fs.statSync(filePath);
  const { stdout } = await execFileAsync(
    ffprobe,
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    {
      shell: false,
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );

  const parsed = JSON.parse(stdout || '{}') as {
    format?: Record<string, unknown>;
    streams?: Array<Record<string, unknown>>;
  };
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const format = parsed.format || {};

  const durationSec = Number(format.duration ?? videoStream?.duration ?? 0);
  const bitRate = Number(format.bit_rate ?? 0);

  return {
    durationSec: Number.isFinite(durationSec) && durationSec > 0 ? round2(durationSec) : 0,
    width: Number(videoStream?.width || 0),
    height: Number(videoStream?.height || 0),
    fps: parseFrameRate(videoStream?.r_frame_rate || videoStream?.avg_frame_rate),
    videoCodec: String(videoStream?.codec_name || 'unknown'),
    audioCodec: audioStream ? String(audioStream.codec_name || 'unknown') : null,
    hasAudio: Boolean(audioStream),
    audioChannels: audioStream ? Number(audioStream.channels || 0) : 0,
    sampleRate: audioStream ? Number(audioStream.sample_rate || 0) || null : null,
    bitrateKbps: Number.isFinite(bitRate) && bitRate > 0 ? Math.round(bitRate / 1000) : 0,
    fileSizeBytes: stat.size,
    formatName: String(format.format_name || 'unknown'),
  };
}

/**
 * Detecta silencios y nivel medio/máximo de volumen (dB) con FFmpeg en una sola pasada rápida.
 * Permite evitar cortes a mitad de palabra y puntuar energía de audio por escena.
 */
export async function detectAudioActivity(
  filePath: string,
  durationSec: number,
  hasAudio: boolean,
  ffmpegBin?: string,
  noiseDb = -32,
  minSilenceSec = 0.35,
): Promise<AudioActivitySummary> {
  if (!hasAudio || durationSec <= 0) {
    return {
      hasAudio: false,
      meanVolumeDb: null,
      maxVolumeDb: null,
      silenceCount: 0,
      totalSilenceSec: 0,
      speechRatio: 0,
      silences: [],
      speechSegments: [],
    };
  }
  const { ffmpeg } = getBins(ffmpegBin);
  const safeDb = Math.max(-55, Math.min(-15, Math.round(noiseDb)));
  const safeMin = Math.max(0.2, Math.min(2.5, minSilenceSec));

  try {
    const { stderr } = await execFileAsync(
      ffmpeg,
      [
        '-hide_banner',
        '-nostdin',
        '-i',
        filePath,
        '-vn',
        '-af',
        `silencedetect=noise=${safeDb}dB:d=${safeMin},volumedetect`,
        '-f',
        'null',
        '-',
      ],
      {
        shell: false,
        timeout: 45000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );

    const silences: AudioInterval[] = [];
    let pendingStart: number | null = null;
    for (const line of String(stderr || '').split(/\r?\n/)) {
      const startMatch = /silence_start:\s*([0-9.]+)/.exec(line);
      if (startMatch) {
        pendingStart = Math.max(0, Math.min(durationSec, Number(startMatch[1])));
        continue;
      }
      const endMatch = /silence_end:\s*([0-9.]+)/.exec(line);
      if (endMatch) {
        const endVal = Math.max(0, Math.min(durationSec, Number(endMatch[1])));
        const stVal = pendingStart ?? Math.max(0, endVal - safeMin);
        if (endVal > stVal + 0.05) {
          silences.push({
            startSec: round2(stVal),
            endSec: round2(endVal),
            durationSec: round2(endVal - stVal),
          });
        }
        pendingStart = null;
      }
    }
    if (pendingStart !== null && durationSec > pendingStart + 0.05) {
      silences.push({
        startSec: round2(pendingStart),
        endSec: round2(durationSec),
        durationSec: round2(durationSec - pendingStart),
      });
    }

    const meanMatch = /mean_volume:\s*(-?[0-9.]+)\s*dB/i.exec(stderr || '');
    const maxMatch = /max_volume:\s*(-?[0-9.]+)\s*dB/i.exec(stderr || '');
    const meanVolumeDb = meanMatch ? round2(Number(meanMatch[1])) : null;
    const maxVolumeDb = maxMatch ? round2(Number(maxMatch[1])) : null;

    const totalSilenceSec = round2(
      Math.min(durationSec, silences.reduce((sum, s) => sum + s.durationSec, 0)),
    );
    const speechSegments: AudioInterval[] = [];
    let cursor = 0;
    for (const sil of silences) {
      if (sil.startSec > cursor + 0.15) {
        speechSegments.push({
          startSec: round2(cursor),
          endSec: round2(sil.startSec),
          durationSec: round2(sil.startSec - cursor),
        });
      }
      cursor = Math.max(cursor, sil.endSec);
    }
    if (durationSec > cursor + 0.15) {
      speechSegments.push({
        startSec: round2(cursor),
        endSec: round2(durationSec),
        durationSec: round2(durationSec - cursor),
      });
    }

    const speechRatio = durationSec > 0 ? round2(Math.max(0, Math.min(1, 1 - totalSilenceSec / durationSec))) : 0;

    return {
      hasAudio: true,
      meanVolumeDb,
      maxVolumeDb,
      silenceCount: silences.length,
      totalSilenceSec,
      speechRatio,
      silences,
      speechSegments,
    };
  } catch {
    return {
      hasAudio: true,
      meanVolumeDb: null,
      maxVolumeDb: null,
      silenceCount: 0,
      totalSilenceSec: 0,
      speechRatio: 0.7,
      silences: [],
      speechSegments: [{ startSec: 0, endSec: round2(durationSec), durationSec: round2(durationSec) }],
    };
  }
}

/**
 * Ajusta suavemente los puntos de entrada/salida al silencio más cercano para no cortar frases a la mitad.
 */
export function snapRangeToSilence(
  startSec: number,
  endSec: number,
  silences: AudioInterval[],
  durationSec: number,
  maxSnapSec = 0.75,
): { startSec: number; endSec: number; snapped: boolean } {
  let outStart = Math.max(0, startSec);
  let outEnd = Math.min(durationSec > 0 ? durationSec : endSec, endSec);
  let snapped = false;

  if (silences.length > 0) {
    let bestStartDiff = maxSnapSec;
    let bestStart = outStart;
    let bestEndDiff = maxSnapSec;
    let bestEnd = outEnd;

    for (const s of silences) {
      const mid = (s.startSec + s.endSec) / 2;
      const dStart = Math.abs(mid - startSec);
      if (dStart < bestStartDiff && mid < outEnd - 0.5) {
        bestStartDiff = dStart;
        bestStart = mid;
      }
      const dEnd = Math.abs(mid - endSec);
      if (dEnd < bestEndDiff && mid > bestStart + 0.5) {
        bestEndDiff = dEnd;
        bestEnd = mid;
      }
    }

    if (bestStart !== outStart) {
      outStart = round2(Math.max(0, bestStart));
      snapped = true;
    }
    if (bestEnd !== outEnd) {
      outEnd = round2(Math.min(durationSec > 0 ? durationSec : bestEnd, bestEnd));
      snapped = true;
    }
  }

  if (outEnd <= outStart + 0.35) {
    return { startSec: round2(startSec), endSec: round2(endSec), snapped: false };
  }
  return { startSec: outStart, endSec: outEnd, snapped };
}

function calcSceneSilenceRatio(startSec: number, endSec: number, silences: AudioInterval[]): number {
  const dur = endSec - startSec;
  if (dur <= 0 || silences.length === 0) return 0;
  let overlap = 0;
  for (const s of silences) {
    const a = Math.max(startSec, s.startSec);
    const b = Math.min(endSec, s.endSec);
    if (b > a) overlap += b - a;
  }
  return round2(Math.max(0, Math.min(1, overlap / dur)));
}

function scoreSceneHighlight(params: {
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  totalDurationSec: number;
  silenceRatio: number;
  hasAudio: boolean;
  meanVolumeDb: number | null;
  cutCount: number;
}): {
  highlightScore: number;
  highlightLabel: RemixSceneItem['highlightLabel'];
  scoreReasons: string[];
} {
  let score = 48;
  const reasons: string[] = [];

  // 1. Ritmo ideal para formatos cortos (2.0 – 8.5 s)
  if (params.durationSec >= 2 && params.durationSec <= 8.5) {
    score += 18;
    reasons.push('Ritmo ideal para redes');
  } else if (params.durationSec >= 1.1 && params.durationSec < 2) {
    score += 10;
    reasons.push('Corte rápido dinámico');
  } else if (params.durationSec > 18) {
    score -= 10;
    reasons.push('Plano largo');
  }

  // 2. Actividad de audio / ausencia de silencio muerto
  if (params.hasAudio) {
    const activePct = Math.round((1 - params.silenceRatio) * 100);
    if (params.silenceRatio <= 0.15) {
      score += 18;
      reasons.push(`Audio activo (${activePct}%)`);
    } else if (params.silenceRatio <= 0.35) {
      score += 9;
      reasons.push(`Poca pausa (${activePct}% activo)`);
    } else if (params.silenceRatio >= 0.65) {
      score -= 16;
      reasons.push('Mucho silencio');
    }
    if (params.meanVolumeDb !== null && params.meanVolumeDb > -24) {
      score += 6;
      reasons.push('Energía sonora alta');
    }
  } else {
    reasons.push('Sin pista de audio');
  }

  // 3. Posición de gancho o cierre
  if (params.index === 1) {
    score += 8;
    reasons.push('Apertura / gancho inicial');
  } else if (params.totalDurationSec > 10 && params.startSec / params.totalDurationSec <= 0.25) {
    score += 5;
    reasons.push('Tramo inicial');
  }

  // 4. Dinamismo general de montaje
  if (params.cutCount >= 3) {
    score += 5;
    reasons.push('Edición con cambios de plano');
  }

  const finalScore = Math.max(15, Math.min(99, Math.round(score)));
  const highlightLabel: RemixSceneItem['highlightLabel'] =
    finalScore >= 82
      ? 'Gancho viral'
      : finalScore >= 66
        ? 'Alto impacto'
        : finalScore >= 48
          ? 'Útil'
          : 'Relleno';

  return { highlightScore: finalScore, highlightLabel, scoreReasons: reasons };
}

export async function detectSceneCuts(
  filePath: string,
  durationSec: number,
  ffmpegBin?: string,
  threshold = 0.28,
): Promise<number[]> {
  if (durationSec <= 0) return [0];
  const safeThreshold = Math.max(0.08, Math.min(0.85, threshold));
  const { ffmpeg } = getBins(ffmpegBin);

  try {
    const { stderr } = await execFileAsync(
      ffmpeg,
      [
        '-hide_banner',
        '-nostdin',
        '-i',
        filePath,
        '-filter:v',
        // En pequeño: los cortes se ven igual y un vídeo largo se analiza mucho antes.
        `scale=320:-2:flags=fast_bilinear,select='gt(scene,${safeThreshold})',showinfo`,
        '-an',
        '-fps_mode',
        'vfr',
        '-f',
        'null',
        '-',
      ],
      {
        shell: false,
        timeout: 90000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );

    const cuts: number[] = [0];
    const re = /pts_time:([0-9]+(?:\.[0-9]+)?)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(stderr || '')) !== null) {
      const t = Number(m[1]);
      if (Number.isFinite(t) && t > 0.6 && t < durationSec - 0.4) {
        if (t - cuts[cuts.length - 1] >= 0.8) {
          cuts.push(round2(t));
        }
      }
    }
    return cuts;
  } catch (err) {
    // FFmpeg 9 quitó «-vsync» y la orden fallaba en silencio: ningún vídeo tenía cortes. Ahora se ve el motivo.
    console.warn(`[remix] no se pudieron detectar los cortes: ${(err instanceof Error ? err.message : String(err)).slice(-200)}`);
    return [0];
  }
}

function buildSceneIntervals(
  cuts: number[],
  durationSec: number,
  maxScenes: number,
): Array<{ startSec: number; endSec: number }> {
  const safeMax = Math.max(1, Math.min(MAX_REMIX_SCENES, maxScenes));
  let starts = cuts.slice(0, safeMax);

  if (starts.length <= 1 && durationSec > 6) {
    const targetCount = Math.min(safeMax, Math.max(2, Math.round(durationSec / 5)));
    const step = durationSec / targetCount;
    starts = Array.from({ length: targetCount }, (_, i) => round2(i * step));
  }

  const intervals: Array<{ startSec: number; endSec: number }> = [];
  for (let i = 0; i < starts.length; i++) {
    const startSec = starts[i];
    const endSec = i < starts.length - 1 ? starts[i + 1] : durationSec;
    if (endSec - startSec >= 0.4) {
      intervals.push({ startSec: round2(startSec), endSec: round2(endSec) });
    }
  }

  if (intervals.length === 0 && durationSec > 0) {
    intervals.push({ startSec: 0, endSec: round2(durationSec) });
  }
  return intervals;
}

async function extractKeyframeJpeg(
  filePath: string,
  timestampSec: number,
  destPath: string,
  ffmpegBin?: string,
): Promise<boolean> {
  const { ffmpeg } = getBins(ffmpegBin);
  try {
    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-nostdin',
        '-ss',
        String(Math.max(0, round2(timestampSec))),
        '-i',
        filePath,
        '-frames:v',
        '1',
        '-vf',
        "scale='min(640,iw)':-2",
        '-q:v',
        '4',
        destPath,
      ],
      {
        shell: false,
        timeout: 20000,
      },
    );
    return fs.existsSync(destPath) && fs.statSync(destPath).size > 200;
  } catch {
    return false;
  }
}

export async function analyzeUploadedVideoScenes(params: {
  sourceAssetId: string;
  licenseId: string;
  filePath: string;
  stateStore: PersistentStateStore;
  ffmpegBin?: string;
  threshold?: number;
  maxScenes?: number;
  useAi?: boolean;
  llm?: AgentLlm | null;
  objective?: string;
  uploadDir?: string;
}): Promise<SourceAnalysisResult> {
  ensureTempDirs();
  const baseDir = params.uploadDir || LOCAL_UPLOAD_DIR;
  fs.mkdirSync(baseDir, { recursive: true });

  activityBus.emit({
    licenseId: params.licenseId,
    agent: 'inspector',
    stage: 'inspector',
    state: 'working',
    text: `Analizando escenas, silencios y ganchos de ${params.sourceAssetId} con FFmpeg…`,
  });

  const metadata = await probeUploadedMedia(params.filePath, params.ffmpegBin);
  if (metadata.durationSec <= 0) {
    throw new Error('El archivo no contiene una pista de vídeo con duración válida.');
  }

  const [cuts, audioSummary] = await Promise.all([
    detectSceneCuts(
      params.filePath,
      metadata.durationSec,
      params.ffmpegBin,
      params.threshold ?? 0.28,
    ),
    detectAudioActivity(
      params.filePath,
      metadata.durationSec,
      metadata.hasAudio,
      params.ffmpegBin,
    ),
  ]);

  const intervals = buildSceneIntervals(cuts, metadata.durationSec, params.maxScenes ?? 10);

  const runHash = crypto.randomBytes(6).toString('hex');
  const scenes: RemixSceneItem[] = [];
  const framesForAi: LabeledImageInput[] = [];
  const now = new Date().toISOString();

  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i];
    const mid = round2(iv.startSec + (iv.endSec - iv.startSec) * 0.35);
    const frameAssetId = `rmx_${runHash}_s${String(i + 1).padStart(2, '0')}.jpg`;
    const framePath = resolveSafeFile(baseDir, frameAssetId);
    const ok = await extractKeyframeJpeg(params.filePath, mid, framePath, params.ffmpegBin);
    if (!ok) continue;

    const frameUrl = `/v1/media/uploads/${frameAssetId}`;
    params.stateStore.saveAsset({
      id: frameAssetId,
      licenseId: params.licenseId,
      kind: 'image',
      provider: 'source_remix_frame',
      prompt: `Fotograma escena ${i + 1} (${iv.startSec}s–${iv.endSec}s) de ${params.sourceAssetId}`,
      url: frameUrl,
      localPath: framePath,
      createdAt: now,
    });

    const dur = round2(iv.endSec - iv.startSec);
    const silenceRatio = calcSceneSilenceRatio(iv.startSec, iv.endSec, audioSummary.silences);
    const scoring = scoreSceneHighlight({
      index: i + 1,
      startSec: iv.startSec,
      endSec: iv.endSec,
      durationSec: dur,
      totalDurationSec: metadata.durationSec,
      silenceRatio,
      hasAudio: metadata.hasAudio,
      meanVolumeDb: audioSummary.meanVolumeDb,
      cutCount: cuts.length,
    });

    scenes.push({
      id: `sc_${i + 1}`,
      index: i + 1,
      startSec: iv.startSec,
      endSec: iv.endSec,
      durationSec: dur,
      frameAssetId,
      frameUrl,
      visualDescription: `Plano ${i + 1} (${iv.startSec.toFixed(1)}s – ${iv.endSec.toFixed(1)}s) extraído con FFmpeg.`,
      mainAction: 'Por describir con IA',
      shotType: i === 0 ? 'Plano inicial' : 'Plano medio',
      cameraMovement: 'Estático / por confirmar',
      environment: 'Material real del usuario',
      mood: scoring.highlightScore >= 75 ? 'Dinámico' : 'Neutro',
      narrativeUtility:
        i === 0 ? 'Posible gancho visual' : 'Material de apoyo o desarrollo',
      analysisSource: 'ffmpeg_only',
      highlightScore: scoring.highlightScore,
      highlightLabel: scoring.highlightLabel,
      scoreReasons: scoring.scoreReasons,
      silenceRatio,
      isRecommendedHook: false,
    });

    if (framesForAi.length < 8) {
      const buf = fs.readFileSync(framePath);
      framesForAi.push({
        label: `Escena ${i + 1} (${iv.startSec.toFixed(1)}s-${iv.endSec.toFixed(1)}s)`,
        mimeType: 'image/jpeg',
        base64: buf.toString('base64'),
      });
    }
  }

  if (scenes.length === 0) {
    throw new Error('FFmpeg no pudo extraer ningún fotograma del vídeo fuente.');
  }

  // Marcar la escena mejor puntuada como gancho recomendado
  const ranked = [...scenes].sort((a, b) => b.highlightScore - a.highlightScore);
  const highlights = ranked.slice(0, 4).map((s) => s.id);
  if (ranked[0]) {
    ranked[0].isRecommendedHook = true;
  }

  let analysisMode: 'ffmpeg_only' | 'ffmpeg_ai' = 'ffmpeg_only';
  let notes =
    cuts.length <= 1
      ? 'FFmpeg no detectó cortes bruscos; segmentado automáticamente con puntuación de audio y ritmo.'
      : `FFmpeg detectó ${scenes.length} escenas, ${audioSummary.silenceCount} silencios y puntuó los mejores ganchos.`;

  const wantsAi = params.useAi !== false;
  if (wantsAi && params.llm && params.llm.available() && params.llm.vision() && framesForAi.length > 0) {
    try {
      const trace: AgentTrace = { agent: 'inspector', licenseId: params.licenseId };
      const res = await params.llm.json<
        Array<{
          sceneIndex: number;
          visualDescription: string;
          mainAction: string;
          shotType: string;
          cameraMovement: string;
          environment: string;
          mood: string;
          narrativeUtility: string;
        }>
      >({
        system:
          'Eres el Inspector visual de Viral Factory Studio. Analiza únicamente lo observable en los fotogramas reales recibidos y responde en JSON válido (array) en español conciso. No inventes texto ni diálogos.',
        user: JSON.stringify({
          objective: params.objective || 'Reutilizar planos reales en una nueva producción audiovisual coherente.',
          scenes: scenes.slice(0, framesForAi.length).map((s) => ({
            sceneIndex: s.index,
            startSec: s.startSec,
            endSec: s.endSec,
            highlightScore: s.highlightScore,
          })),
          schema: '[{sceneIndex, visualDescription, mainAction, shotType, cameraMovement, environment, mood, narrativeUtility}]',
        }),
        images: framesForAi,
        trace,
        validate: (raw) => {
          const arr = Array.isArray(raw)
            ? raw
            : raw && typeof raw === 'object' && Array.isArray((raw as { scenes?: unknown }).scenes)
              ? (raw as { scenes: unknown[] }).scenes
              : null;
          if (!arr) return null;
          const clean = arr
            .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
            .map((x, idx) => ({
              sceneIndex: Number(x.sceneIndex) || idx + 1,
              visualDescription: String(x.visualDescription || '').trim().slice(0, 320),
              mainAction: String(x.mainAction || 'Plano visual').trim().slice(0, 120),
              shotType: String(x.shotType || 'Plano general').trim().slice(0, 60),
              cameraMovement: String(x.cameraMovement || 'Estático').trim().slice(0, 60),
              environment: String(x.environment || 'General').trim().slice(0, 80),
              mood: String(x.mood || 'Neutro').trim().slice(0, 60),
              narrativeUtility: String(x.narrativeUtility || '').trim().slice(0, 180),
            }))
            .filter((x) => x.visualDescription.length > 0);
          return clean.length > 0 ? clean : null;
        },
      });

      if (res?.data) {
        for (const info of res.data) {
          const target = scenes.find((s) => s.index === info.sceneIndex);
          if (!target) continue;
          target.visualDescription = info.visualDescription;
          target.mainAction = info.mainAction;
          target.shotType = info.shotType;
          target.cameraMovement = info.cameraMovement;
          target.environment = info.environment;
          target.mood = info.mood;
          target.narrativeUtility = info.narrativeUtility || target.narrativeUtility;
          target.analysisSource = 'ffmpeg_ai';
        }
        analysisMode = 'ffmpeg_ai';
        notes = `Escenas extraídas con FFmpeg (${audioSummary.silenceCount} silencios) y descritas con visión IA (${res.meta.provider}).`;
      }
    } catch {
      notes += ' Visión IA no respondió; se conservaron las escenas reales y puntuaciones de FFmpeg.';
    }
  } else if (wantsAi) {
    notes += ' Ningún proveedor de visión IA activo; el análisis se completó con FFmpeg y audio.';
  }

  const prevManifest = loadRemixManifest(params.sourceAssetId, params.licenseId, baseDir);
  const result: SourceAnalysisResult = {
    sourceAssetId: params.sourceAssetId,
    sourceUrl: `/v1/media/uploads/${params.sourceAssetId}`,
    metadata,
    scenes,
    analysisMode,
    notes,
    analyzedAt: now,
    audioSummary,
    highlights,
    transcript: prevManifest?.transcript || null,
  };

  saveRemixManifest(
    {
      version: 2,
      sourceAssetId: params.sourceAssetId,
      licenseId: params.licenseId,
      analysis: result,
      clips: prevManifest?.clips || [],
      transcript: prevManifest?.transcript || null,
      updatedAt: now,
    },
    baseDir,
  );

  activityBus.emit({
    licenseId: params.licenseId,
    agent: 'inspector',
    stage: 'inspector',
    state: 'done',
    text: `${scenes.length} escenas analizadas (${analysisMode === 'ffmpeg_ai' ? 'FFmpeg + IA' : 'FFmpeg + audio'}). Mejor gancho: ${ranked[0]?.highlightScore ?? 0}/100.`,
  });

  return result;
}

/**
 * Construye filtros profesionales de reencuadre (blur backdrop 9:16/1:1/16:9 o recorte centrado) y velocidad.
 */
export function buildReframeVideoFilter(params: {
  reframe: ReframePreset;
  speed: number;
}): { filterComplex: string | null; videoFilter: string } {
  const speedExpr = params.speed !== 1 ? `setpts=${(1 / params.speed).toFixed(4)}*PTS` : '';
  const appendSpeed = (base: string) => (speedExpr ? `${base},${speedExpr}` : base);

  switch (params.reframe) {
    case '9:16_blur':
      return {
        filterComplex:
          `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=32,eq=brightness=-0.08:saturation=1.15[bg];` +
          `[0:v]scale=1080:-2:force_original_aspect_ratio=decrease[fg];` +
          `[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1${speedExpr ? `,${speedExpr}` : ''}[vout]`,
        videoFilter: '',
      };
    case '9:16_crop':
      return {
        filterComplex: null,
        videoFilter: appendSpeed('scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1'),
      };
    case '1:1_blur':
      return {
        filterComplex:
          `[0:v]scale=1080:1080:force_original_aspect_ratio=increase,crop=1080:1080,gblur=sigma=28,eq=brightness=-0.08:saturation=1.12[bg];` +
          `[0:v]scale=1080:1080:force_original_aspect_ratio=decrease[fg];` +
          `[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1${speedExpr ? `,${speedExpr}` : ''}[vout]`,
        videoFilter: '',
      };
    case '1:1_crop':
      return {
        filterComplex: null,
        videoFilter: appendSpeed('scale=1080:1080:force_original_aspect_ratio=increase,crop=1080:1080,setsar=1'),
      };
    case '16:9_blur':
      return {
        filterComplex:
          `[0:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,gblur=sigma=28,eq=brightness=-0.08:saturation=1.12[bg];` +
          `[0:v]scale=1920:1080:force_original_aspect_ratio=decrease[fg];` +
          `[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1${speedExpr ? `,${speedExpr}` : ''}[vout]`,
        videoFilter: '',
      };
    case '16:9_crop':
      return {
        filterComplex: null,
        videoFilter: appendSpeed('scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1'),
      };
    case 'original':
    default:
      return {
        filterComplex: null,
        videoFilter: appendSpeed('scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1'),
      };
  }
}

function buildAudioFilter(normalizeAudio: boolean, speed: number): string {
  const chain: string[] = [];
  if (speed !== 1) {
    chain.push(`atempo=${speed.toFixed(2)}`);
  }
  if (normalizeAudio) {
    chain.push('loudnorm=I=-14:TP=-1.5:LRA=11');
  }
  return chain.join(',');
}

export async function extractSourceClip(params: {
  sourceAssetId: string;
  licenseId: string;
  sourcePath: string;
  startSec: number;
  endSec: number;
  label?: string;
  includeAudio?: boolean;
  reframe?: ReframePreset;
  normalizeAudio?: boolean;
  speed?: number;
  snapToSilence?: boolean;
  silences?: AudioInterval[];
  stateStore: PersistentStateStore;
  ffmpegBin?: string;
  maxDurationSec?: number;
  uploadDir?: string;
}): Promise<ExtractedRemixClip> {
  ensureTempDirs();
  const baseDir = params.uploadDir || LOCAL_UPLOAD_DIR;
  const maxDur = Math.min(MAX_REMIX_CLIP_SEC, params.maxDurationSec ?? MAX_REMIX_CLIP_SEC);

  const sourceMeta = await probeUploadedMedia(params.sourcePath, params.ffmpegBin);
  const rawStart = Math.max(0, Number(params.startSec) || 0);
  const rawEndClamped = Math.min(sourceMeta.durationSec || params.endSec, Number(params.endSec) || 0);

  if (rawEndClamped <= rawStart + 0.25) {
    throw new Error('El rango de recorte no es válido: el final debe superar al inicio en al menos 0.25 s.');
  }

  let safeStart = rawStart;
  let safeEnd = rawEndClamped;
  let snappedToSilence = false;

  if (params.snapToSilence && sourceMeta.hasAudio) {
    const manifest = loadRemixManifest(params.sourceAssetId, params.licenseId, baseDir);
    const silences = params.silences ?? manifest?.analysis?.audioSummary?.silences ?? [];
    if (silences.length > 0) {
      const snapped = snapRangeToSilence(rawStart, rawEndClamped, silences, sourceMeta.durationSec);
      safeStart = snapped.startSec;
      safeEnd = snapped.endSec;
      snappedToSilence = snapped.snapped;
    }
  }

  const clipDur = round2(safeEnd - safeStart);
  if (clipDur > maxDur) {
    throw new Error(`El fragmento (${clipDur}s) supera el máximo permitido por VFS (${maxDur}s).`);
  }

  const reframe: ReframePreset = REFRAME_PRESETS.includes(params.reframe as ReframePreset)
    ? (params.reframe as ReframePreset)
    : 'original';
  const speedRaw = Number(params.speed ?? 1);
  const speed = Number.isFinite(speedRaw) ? Math.max(0.75, Math.min(1.5, round2(speedRaw))) : 1;
  const normalizeAudio = Boolean(params.normalizeAudio);

  const clipAssetId = `rmx_${crypto.randomBytes(8).toString('hex')}.mp4`;
  const destPath = resolveSafeFile(baseDir, clipAssetId);
  const includeAudio = params.includeAudio !== false && sourceMeta.hasAudio;
  const { ffmpeg } = getBins(params.ffmpegBin);

  const { filterComplex, videoFilter } = buildReframeVideoFilter({ reframe, speed });
  const audioFilter = includeAudio ? buildAudioFilter(normalizeAudio, speed) : '';

  const args: string[] = [
    '-y',
    '-hide_banner',
    '-nostdin',
    '-ss',
    String(round2(safeStart)),
    '-i',
    params.sourcePath,
    '-t',
    String(clipDur),
  ];

  if (filterComplex) {
    args.push('-filter_complex', filterComplex, '-map', '[vout]');
  } else {
    args.push('-vf', videoFilter, '-map', '0:v:0');
  }

  if (includeAudio) {
    args.push('-map', '0:a:0?');
    if (audioFilter) {
      args.push('-af', audioFilter);
    }
    args.push('-c:a', 'aac', '-b:a', '160k', '-ar', '44100');
  } else {
    args.push('-an');
  }

  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '22',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    destPath,
  );

  await execFileAsync(ffmpeg, args, {
    shell: false,
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
  });

  if (!fs.existsSync(destPath) || fs.statSync(destPath).size < 1000) {
    throw new Error('FFmpeg no pudo generar el fragmento MP4.');
  }

  const outMeta = await probeUploadedMedia(destPath, params.ffmpegBin);
  const url = `/v1/media/uploads/${clipAssetId}`;
  const cleanLabel = String(params.label || `Fragmento ${safeStart.toFixed(1)}s–${safeEnd.toFixed(1)}s`)
    .trim()
    .slice(0, 120);
  const createdAt = new Date().toISOString();
  const extraNotes = [
    reframe !== 'original' ? `reencuadre ${reframe}` : '',
    normalizeAudio && includeAudio ? 'loudnorm -14 LUFS' : '',
    speed !== 1 ? `velocidad ${speed}×` : '',
    snappedToSilence ? 'corte ajustado a silencio' : '',
  ]
    .filter(Boolean)
    .join(', ');
  const provenanceNote = `Recortado con FFmpeg desde ${params.sourceAssetId} (${safeStart.toFixed(2)}s–${safeEnd.toFixed(2)}s)${extraNotes ? ` · ${extraNotes}` : ''}.`;

  params.stateStore.saveAsset({
    id: clipAssetId,
    licenseId: params.licenseId,
    kind: 'video',
    provider: 'source_remix',
    prompt: cleanLabel,
    url,
    localPath: destPath,
    durationSec: outMeta.durationSec,
    createdAt,
  });

  const clip: ExtractedRemixClip = {
    id: clipAssetId,
    assetId: clipAssetId,
    url,
    sourceAssetId: params.sourceAssetId,
    label: cleanLabel,
    startSec: safeStart,
    endSec: safeEnd,
    durationSec: outMeta.durationSec,
    width: outMeta.width,
    height: outMeta.height,
    hasAudio: outMeta.hasAudio,
    fileSizeBytes: outMeta.fileSizeBytes,
    reframe,
    normalizedAudio: normalizeAudio && includeAudio,
    speed,
    snappedToSilence,
    provenanceNote,
    createdAt,
  };

  // Persistir clip en el manifiesto del vídeo fuente
  const manifest = loadRemixManifest(params.sourceAssetId, params.licenseId, baseDir);
  saveRemixManifest(
    {
      version: 2,
      sourceAssetId: params.sourceAssetId,
      licenseId: params.licenseId,
      analysis: manifest?.analysis || null,
      clips: [clip, ...(manifest?.clips || []).filter((c) => c.id !== clip.id)],
      transcript: manifest?.transcript || null,
      updatedAt: createdAt,
    },
    baseDir,
  );

  activityBus.emit({
    licenseId: params.licenseId,
    agent: 'producer',
    stage: 'producer',
    state: 'done',
    text: `Fragmento real extraído: ${cleanLabel} (${outMeta.durationSec}s${reframe !== 'original' ? `, ${reframe}` : ''}).`,
  });

  return clip;
}

export async function extractBatchClips(params: {
  sourceAssetId: string;
  licenseId: string;
  sourcePath: string;
  ranges: Array<{ startSec: number; endSec: number; label?: string }>;
  options?: ClipExtractOptions;
  stateStore: PersistentStateStore;
  ffmpegBin?: string;
  uploadDir?: string;
}): Promise<ExtractedRemixClip[]> {
  const cleanRanges = params.ranges.slice(0, MAX_BATCH_CLIPS);
  if (cleanRanges.length === 0) {
    throw new Error('Envía al menos un rango para la extracción por lotes.');
  }
  const results: ExtractedRemixClip[] = [];
  for (let i = 0; i < cleanRanges.length; i++) {
    const r = cleanRanges[i];
    const clip = await extractSourceClip({
      sourceAssetId: params.sourceAssetId,
      licenseId: params.licenseId,
      sourcePath: params.sourcePath,
      startSec: r.startSec,
      endSec: r.endSec,
      label: r.label || `Lote #${i + 1}`,
      includeAudio: params.options?.includeAudio,
      reframe: params.options?.reframe,
      normalizeAudio: params.options?.normalizeAudio,
      speed: params.options?.speed,
      snapToSilence: params.options?.snapToSilence,
      stateStore: params.stateStore,
      ffmpegBin: params.ffmpegBin,
      uploadDir: params.uploadDir,
    });
    results.push(clip);
  }
  return results;
}

/**
 * Transcribe el audio real del vídeo fuente reutilizando los motores nativos de VFS-V13:
 * 1) `aiEngine.transcribe` (con `wordTimestamps: true`)
 * 2) Respaldo opcional `whisper_space` a través de `toolRunner`
 */
export async function transcribeSourceVideo(params: {
  sourceAssetId: string;
  licenseId: string;
  filePath: string;
  ffmpegBin?: string;
  uploadDir?: string;
  aiTranscribe?: (input: {
    audioBase64: string;
    mimeType: string;
    wordTimestamps?: boolean;
  }) => Promise<AiTranscribeResult>;
  whisperFallback?: (mediaUrl: string, licenseId: string) => Promise<{ text: string }>;
}): Promise<RemixTranscript> {
  const baseDir = params.uploadDir || LOCAL_UPLOAD_DIR;
  const meta = await probeUploadedMedia(params.filePath, params.ffmpegBin);
  if (!meta.hasAudio) {
    throw new Error('Este vídeo no tiene pista de audio para transcribir.');
  }

  activityBus.emit({
    licenseId: params.licenseId,
    agent: 'inspector',
    stage: 'inspector',
    state: 'working',
    text: `Extrayendo audio para transcribir ${params.sourceAssetId}…`,
  });

  const { ffmpeg } = getBins(params.ffmpegBin);
  const tmpMp3 = resolveSafeFile(baseDir, `tmp_tr_${crypto.randomBytes(6).toString('hex')}.mp3`);

  try {
    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-nostdin',
        '-i',
        params.filePath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '48k',
        '-t',
        '300',
        tmpMp3,
      ],
      { shell: false, timeout: 45000 },
    );

    if (!fs.existsSync(tmpMp3) || fs.statSync(tmpMp3).size < 200) {
      throw new Error('FFmpeg no pudo extraer el audio para transcribir.');
    }

    let transcript: RemixTranscript | null = null;
    const errors: string[] = [];

    if (params.aiTranscribe) {
      try {
        const audioBase64 = fs.readFileSync(tmpMp3).toString('base64');
        const res = await params.aiTranscribe({
          audioBase64,
          mimeType: 'audio/mpeg',
          wordTimestamps: true,
        });
        if (res && res.text && res.text.trim()) {
          transcript = {
            provider: res.provider || 'ai_engine',
            model: res.model || 'default',
            language: res.language || 'es',
            text: res.text.trim(),
            hook: res.hook || res.text.trim().split(/[.!?]/)[0] || '',
            segments: Array.isArray(res.segments)
              ? res.segments.map((s) => ({
                  start: typeof (s as { start?: number }).start === 'number' ? (s as { start?: number }).start : undefined,
                  end: typeof (s as { end?: number }).end === 'number' ? (s as { end?: number }).end : undefined,
                  text: String((s as { text?: string }).text || '').trim(),
                }))
              : [],
            transcribedAt: new Date().toISOString(),
          };
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'aiEngine.transcribe falló');
      }
    }

    if (!transcript && params.whisperFallback) {
      try {
        const res = await params.whisperFallback(`/v1/media/uploads/${params.sourceAssetId}`, params.licenseId);
        if (res && res.text && res.text.trim()) {
          const text = res.text.trim();
          transcript = {
            provider: 'whisper_space',
            model: 'openai/whisper',
            language: 'auto',
            text,
            hook: text.split(/[.!?]/)[0] || text.slice(0, 100),
            segments: [],
            transcribedAt: new Date().toISOString(),
          };
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : 'whisper_space falló');
      }
    }

    if (!transcript) {
      throw new Error(
        `No hay proveedor de transcripción activo o disponible (${errors.join(' · ') || 'configura un motor de voz/STT en el Gateway'}).`,
      );
    }

    const manifest = loadRemixManifest(params.sourceAssetId, params.licenseId, baseDir);
    const updatedAnalysis = manifest?.analysis ? { ...manifest.analysis, transcript } : null;
    saveRemixManifest(
      {
        version: 2,
        sourceAssetId: params.sourceAssetId,
        licenseId: params.licenseId,
        analysis: updatedAnalysis,
        clips: manifest?.clips || [],
        transcript,
        updatedAt: transcript.transcribedAt,
      },
      baseDir,
    );

    activityBus.emit({
      licenseId: params.licenseId,
      agent: 'inspector',
      stage: 'inspector',
      state: 'done',
      text: `Transcripción lista con ${transcript.provider} (${transcript.text.length} caracteres).`,
    });

    return transcript;
  } finally {
    try {
      if (fs.existsSync(tmpMp3)) fs.rmSync(tmpMp3, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

function rulesMatchScript(
  sceneTexts: string[],
  scenes: RemixSceneItem[],
  clips: ExtractedRemixClip[],
): ScriptMatchResult {
  const usedClipIds = new Set<string>();
  const matches: ScriptMatchEntry[] = sceneTexts.map((sceneText, idx) => {
    const tokens = sceneText
      .toLowerCase()
      .split(/[^a-záéíóúüñ0-9]+/i)
      .filter((w) => w.length >= 4);

    let bestClip: ExtractedRemixClip | null = null;
    let bestScore = 0;

    for (const clip of clips) {
      if (usedClipIds.has(clip.id)) continue;
      const hay = `${clip.label} ${clip.provenanceNote}`.toLowerCase();
      let score = 0;
      for (const t of tokens) {
        if (hay.includes(t)) score += 2;
      }
      if (score > bestScore) {
        bestScore = score;
        bestClip = clip;
      }
    }

    if (!bestClip && idx < clips.length && !usedClipIds.has(clips[idx].id)) {
      bestClip = clips[idx];
    }

    if (bestClip) {
      usedClipIds.add(bestClip.id);
      return {
        sceneIndex: idx,
        sceneText,
        recommendedAction: 'reutilizar_fragmento',
        matchedClipId: bestClip.id,
        matchedClipUrl: bestClip.url,
        matchedSceneId: null,
        recommendedRoute: 'video',
        reason: bestScore > 0 ? 'Coincidencia de palabras clave con fragmento extraído.' : 'Asignado en orden secuencial de fragmentos disponibles.',
        gapDescription: null,
      };
    }

    const refScene = scenes[idx];
    return {
      sceneIndex: idx,
      sceneText,
      recommendedAction: refScene ? 'animar_recurso' : 'generar_escena',
      matchedClipId: null,
      matchedClipUrl: null,
      matchedSceneId: refScene ? refScene.id : null,
      recommendedRoute: 'auto',
      reason: 'Sin fragmento MP4 extraído para esta frase; el Director puede resolverla con IA o stock.',
      gapDescription: `Crear plano visual para: "${sceneText.slice(0, 120)}"`,
    };
  });

  return {
    source: 'rules',
    continuityNote: 'Vinculación por reglas locales (compatibilidad completa con sceneOverrides del Director).',
    matches,
    sceneOverrides: matches.map((m) =>
      m.matchedClipUrl ? { kind: 'video', url: m.matchedClipUrl } : null,
    ),
  };
}

export async function matchScriptToSourceScenes(params: {
  licenseId: string;
  sceneTexts: string[];
  scenes: RemixSceneItem[];
  clips: ExtractedRemixClip[];
  objective?: string;
  llm?: AgentLlm | null;
}): Promise<ScriptMatchResult> {
  const cleanTexts = params.sceneTexts.map((s) => s.trim()).filter(Boolean).slice(0, 15);
  if (cleanTexts.length === 0) {
    return {
      source: 'rules',
      continuityNote: 'No se proporcionaron frases de guion para vincular.',
      matches: [],
      sceneOverrides: [],
    };
  }

  if (!params.llm || !params.llm.available()) {
    return rulesMatchScript(cleanTexts, params.scenes, params.clips);
  }

  try {
    const validClipIds = new Set(params.clips.map((c) => c.id));
    const validSceneIds = new Set(params.scenes.map((s) => s.id));
    const trace: AgentTrace = { agent: 'director', licenseId: params.licenseId };

    const res = await params.llm.json<{
      continuityNote: string;
      matches: Array<{
        sceneIndex: number;
        recommendedAction: ScriptMatchEntry['recommendedAction'];
        matchedClipId?: string | null;
        matchedSceneId?: string | null;
        recommendedRoute: ScriptMatchEntry['recommendedRoute'];
        reason: string;
        gapDescription?: string | null;
      }>;
    }>({
      system:
        'Eres el Director de Viral Factory Studio. Decide qué fragmentos reales recortados reutilizar en cada escena del guion y qué escenas faltan por generar con IA o stock. Usa SOLO los IDs de clips/escenas existentes. Responde JSON válido.',
      user: JSON.stringify({
        objective: params.objective || 'Producción audiovisual coherente combinando material real y generado.',
        scriptScenes: cleanTexts.map((text, index) => ({ index, text })),
        extractedClips: params.clips.map((c) => ({
          id: c.id,
          label: c.label,
          durationSec: c.durationSec,
          range: `${c.startSec}s-${c.endSec}s`,
        })),
        analyzedScenes: params.scenes.map((s) => ({
          id: s.id,
          range: `${s.startSec}s-${s.endSec}s`,
          visualDescription: s.visualDescription,
          narrativeUtility: s.narrativeUtility,
          highlightScore: s.highlightScore,
        })),
        schema:
          '{continuityNote, matches:[{sceneIndex, recommendedAction:"reutilizar_fragmento"|"generar_escena"|"animar_recurso"|"auto", matchedClipId:string|null, matchedSceneId:string|null, recommendedRoute:"video"|"ai"|"ai_image"|"stock"|"text"|"auto", reason, gapDescription:string|null}]}',
      }),
      trace,
      validate: (raw) => {
        if (!raw || typeof raw !== 'object') return null;
        const o = raw as Record<string, unknown>;
        if (!Array.isArray(o.matches)) return null;
        const items = o.matches
          .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
          .map((x) => {
            const idx = Math.floor(Number(x.sceneIndex));
            const rawClipId = typeof x.matchedClipId === 'string' ? x.matchedClipId : null;
            const rawSceneId = typeof x.matchedSceneId === 'string' ? x.matchedSceneId : null;
            const action = (
              ['reutilizar_fragmento', 'generar_escena', 'animar_recurso', 'auto'].includes(
                String(x.recommendedAction),
              )
                ? String(x.recommendedAction)
                : 'auto'
            ) as ScriptMatchEntry['recommendedAction'];
            const route = (
              ['video', 'ai', 'ai_image', 'stock', 'text', 'auto'].includes(String(x.recommendedRoute))
                ? String(x.recommendedRoute)
                : 'auto'
            ) as ScriptMatchEntry['recommendedRoute'];
            return {
              sceneIndex: Number.isFinite(idx) ? idx : 0,
              recommendedAction: action,
              matchedClipId: rawClipId && validClipIds.has(rawClipId) ? rawClipId : null,
              matchedSceneId: rawSceneId && validSceneIds.has(rawSceneId) ? rawSceneId : null,
              recommendedRoute: route,
              reason: String(x.reason || '').trim().slice(0, 220),
              gapDescription:
                typeof x.gapDescription === 'string' && x.gapDescription.trim()
                  ? x.gapDescription.trim().slice(0, 200)
                  : null,
            };
          });
        return {
          continuityNote: String(o.continuityNote || 'Plan de continuidad generado por Director IA.').slice(0, 300),
          matches: items,
        };
      },
    });

    if (!res?.data) {
      return rulesMatchScript(cleanTexts, params.scenes, params.clips);
    }

    const byIndex = new Map(res.data.matches.map((m) => [m.sceneIndex, m]));
    const matches: ScriptMatchEntry[] = cleanTexts.map((sceneText, idx) => {
      const m = byIndex.get(idx);
      const clip = m?.matchedClipId ? params.clips.find((c) => c.id === m.matchedClipId) : undefined;
      return {
        sceneIndex: idx,
        sceneText,
        recommendedAction: m?.recommendedAction || (clip ? 'reutilizar_fragmento' : 'auto'),
        matchedClipId: clip?.id || null,
        matchedClipUrl: clip?.url || null,
        matchedSceneId: m?.matchedSceneId || null,
        recommendedRoute: clip ? 'video' : m?.recommendedRoute || 'auto',
        reason: m?.reason || 'Evaluado por Director IA.',
        gapDescription: clip ? null : m?.gapDescription || null,
      };
    });

    return {
      source: 'ai',
      continuityNote: res.data.continuityNote,
      matches,
      sceneOverrides: matches.map((m) =>
        m.matchedClipUrl ? { kind: 'video', url: m.matchedClipUrl } : null,
      ),
    };
  } catch {
    return rulesMatchScript(cleanTexts, params.scenes, params.clips);
  }
}


export interface RemixClipRef {
  id: string;
  url: string;
  label: string;
  durationSec: number;
  sourceAssetId: string;
}

export interface AgentRemixContext {
  sourceAssetIds: string[];
  clips: RemixClipRef[];
  promptBlock: string;
  transcriptSnippet: string | null;
}

/**
 * Construye contexto opcional de Video Remix para que los agentes (Director / Productor)
 * sepan qué clips reales, escenas y transcripción existen y decidan libremente si reutilizarlos o no.
 * Si no hay clips (o useRemixClips === false), devuelve null y VFS se comporta exactamente igual que antes.
 */
export function buildRemixContextForAgents(params: {
  licenseId: string;
  sourceRemixAssetId?: string;
  useRemixClips?: boolean;
  uploadDir?: string;
  maxClips?: number;
}): AgentRemixContext | null {
  if (params.useRemixClips === false) return null;
  const maxClips = Math.max(1, Math.min(12, params.maxClips ?? 8));
  const baseDir = params.uploadDir || LOCAL_UPLOAD_DIR;

  const targetIds: string[] = [];
  if (params.sourceRemixAssetId && /^[A-Za-z0-9._-]{3,120}$/.test(params.sourceRemixAssetId)) {
    targetIds.push(params.sourceRemixAssetId);
  } else {
    for (const item of listRemixManifests(params.licenseId, baseDir, 3)) {
      if (item.clipCount > 0) targetIds.push(item.sourceAssetId);
    }
  }
  if (targetIds.length === 0) return null;

  const clips: RemixClipRef[] = [];
  const sourceAssetIds: string[] = [];
  let transcriptSnippet: string | null = null;
  const sceneLines: string[] = [];

  for (const assetId of targetIds) {
    const manifest = loadRemixManifest(assetId, params.licenseId, baseDir);
    if (!manifest) continue;
    const validClips = manifest.clips.filter((c) => c && /^\/v1\/media\/uploads\/[A-Za-z0-9._-]+$/.test(c.url));
    if (validClips.length === 0) continue;
    sourceAssetIds.push(assetId);
    for (const c of validClips) {
      if (clips.length >= maxClips) break;
      clips.push({
        id: c.id,
        url: c.url,
        label: c.label,
        durationSec: c.durationSec,
        sourceAssetId: assetId,
      });
    }
    if (!transcriptSnippet && manifest.transcript?.text) {
      transcriptSnippet = manifest.transcript.text.trim().slice(0, 420);
    }
    if (manifest.analysis?.scenes?.length && sceneLines.length < 6) {
      const top = [...manifest.analysis.scenes]
        .sort((a, b) => b.highlightScore - a.highlightScore)
        .slice(0, 3);
      for (const sc of top) {
        sceneLines.push(`- ${sc.id} (${sc.startSec}s–${sc.endSec}s, ★${sc.highlightScore}/100): ${sc.visualDescription.slice(0, 120)}`);
      }
    }
    if (clips.length >= maxClips) break;
  }

  if (clips.length === 0) return null;

  const promptBlock = [
    'CLIPS REALES DE VIDEO REMIX DISPONIBLES (USO 100 % OPCIONAL):',
    'Evalúa libremente cada escena. Si un clip real encaja con la frase y aporta autenticidad, pon su id en "remixClipId".',
    'Si NO encaja, NO lo uses: deja "remixClipId": null y elige "ai", "ai_image", "stock", "blender" o "text" normalmente.',
    ...clips.map((c) => `- id="${c.id}" | ${c.durationSec}s | ${c.label}`),
    ...(sceneLines.length ? ['Escenas destacadas del vídeo origen:', ...sceneLines] : []),
    ...(transcriptSnippet ? [`Extracto de transcripción del vídeo origen: "${transcriptSnippet}"`] : []),
  ].join('\n');

  return { sourceAssetIds, clips, promptBlock, transcriptSnippet };
}
