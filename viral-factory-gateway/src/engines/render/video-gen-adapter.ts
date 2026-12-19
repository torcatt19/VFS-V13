import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { KeyPoolManager } from '../../core/key-pool.js';
import {
  assertAllowedMediaProxyUrl,
  assertSafeBinaryPath,
  assertSafeResolvedUrl,
  isPrivateOrLoopbackHost,
  redactSecrets,
} from '../../core/security.js';
import type { MediaSearchEngine } from '../media/router.js';
import {
  LOCAL_UPLOAD_DIR,
  buildLocalFfmpegArgs,
  buildTypographicBackdrop,
  buildTypographicCardAss,
  ensureTempDirs,
  isFfmpegAvailable,
  resolveSafeFile,
} from './ffmpeg-local.js';
import { appendVisualStyleAnchor } from './router.js';
import { parseDrawingTag, renderBlenderScene } from './blender-scenes.js';
import { enhanceAsset } from './free-tools.js';

export type VideoProviderId =
  | 'json2video'
  | 'apiframe'
  | 'replicate'
  | 'huggingface'
  | 'ffmpeg_local'
  | 'remote_gpu'
  // Catalogo modular (src/engines/video-catalog): se registran solo si hay configuracion valida y el usuario los activo.
  | 'openrouter'
  | 'fal'
  | 'wavespeed'
  | 'comfyui'
  | 'openai_compat';
export type VideoGenMode = 'text_to_video' | 'image_to_video';
export type VideoAspectRatio = '9:16' | '16:9' | '1:1';
export type VideoCameraMotion =
  | 'zoom_in'
  | 'zoom_out'
  | 'pan_right'
  | 'pan_left'
  | 'dolly_forward'
  | 'orbit'
  | 'static';
export type VideoTransitionStyle = 'fade' | 'slide' | 'zoom' | 'wipe' | 'circle' | 'none';
export type VideoVisualMood = 'cinematic' | 'neon_cyber' | 'warm_film' | 'dark_moody' | 'clean_bright';
export type VideoTextStyle = 'hormozi' | 'minimalist' | 'gaming' | 'cinema' | 'none';
export type Json2VideoResolution =
  | 'sd'
  | 'hd'
  | 'full-hd'
  | 'squared'
  | 'instagram-story'
  | 'instagram-feed'
  | 'twitter-landscape'
  | 'twitter-portrait';

export interface VideoModelSpec {
  id: string;
  provider: VideoProviderId;
  label: string;
  mode: VideoGenMode;
  supportedDurationsSec: number[];
  supportedAspectRatios: VideoAspectRatio[];
  requiresImageUrl: boolean;
  notes: string;
}

export interface VideoGenerationInput {
  /** Aprobación explícita de gasto de ESTA petición (ver core/spend-guard.ts). Sin ella, ningún motor de pago se ejecuta. */
  costApproval?: { provider: string; maxUsd: number };
  provider?: string;
  model?: string;
  prompt: string;
  negativePrompt?: string;
  styleAnchor?: string;
  imageUrl?: string;
  src?: string;
  aspectRatio?: VideoAspectRatio;
  resolution?: string;
  durationSec?: number;
  duration?: number;
  quality?: 'low' | 'medium' | 'high';
  fps?: number;
  transition?: VideoTransitionStyle;
  cameraMotion?: VideoCameraMotion;
  visualMood?: VideoVisualMood;
  textStyle?: VideoTextStyle;
  showTextOverlay?: boolean;
  musicUrl?: string;
  musicVolume?: number;
  voiceoverText?: string;
  scenes?: Array<{
    duration?: number;
    elements?: Array<Record<string, unknown>>;
    [key: string]: unknown;
  }>;
}

export interface VideoJobSubmitResult {
  provider: VideoProviderId;
  model: string;
  externalJobId: string;
  status: 'queued' | 'processing' | 'completed';
  queuePosition?: number;
  statusUrl: string;
  responseUrl: string;
  cancelUrl?: string;
  videoUrl?: string;
  enrichedPrompt: string;
}

export interface VideoJobPollResult {
  status: 'queued' | 'processing' | 'completed' | 'failed';
  progress: number;
  queuePosition?: number;
  logs: string[];
  videoUrl?: string;
  contentType?: string;
  fileSize?: number;
  seed?: number;
  raw?: unknown;
  error?: string;
}

export interface VideoGenerationProviderAdapter {
  readonly providerId: string;
  listModels(): VideoModelSpec[];
  submit(input: VideoGenerationInput, webhookUrl?: string): Promise<VideoJobSubmitResult>;
  poll(meta: { statusUrl: string; responseUrl: string; model: string; externalJobId?: string }): Promise<VideoJobPollResult>;
  cancel(cancelUrl: string): Promise<boolean>;
  /** Opcional: adaptadores del catalogo que no usan el KeyPool indican aqui si tienen configuracion valida. */
  isConfigured?(): boolean;
  /** Opcional: true si el adaptador acepta ids de modelo arbitrarios (agregadores) y no solo los de listModels(). */
  readonly passthroughModels?: boolean;
}

export const JSON2VIDEO_API_ENDPOINT = 'https://api.json2video.com/v2/movies';
export const APIFRAME_API_ENDPOINT = 'https://api.apiframe.ai/v2/videos/generate';
export const APIFRAME_JOBS_ENDPOINT = 'https://api.apiframe.ai/v2/jobs';
export const REPLICATE_API_BASE = 'https://api.replicate.com/v1';
export const HUGGINGFACE_ROUTER_BASE = 'https://router.huggingface.co/hf-inference/models';

export const JSON2VIDEO_MODELS: VideoModelSpec[] = [
  {
    id: 'json2video/v2/text-to-video',
    provider: 'json2video',
    label: 'JSON2Video v2 · Escena Texto / Prompt',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 10, 15],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Renderizado asíncrono MP4 en JSON2Video v2 con control de transición, FPS, calidad y mood.',
  },
  {
    id: 'json2video/v2/image-to-video',
    provider: 'json2video',
    label: 'JSON2Video v2 · Imagen/Clip + Texto',
    mode: 'image_to_video',
    supportedDurationsSec: [5, 10, 15],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: true,
    notes: 'Combina una URL de imagen o video (imageUrl/src) con movimiento de cámara y texto en JSON2Video v2.',
  },
  {
    id: 'json2video/v2/full-hd',
    provider: 'json2video',
    label: 'JSON2Video v2 · Full HD Cinematográfico',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 10, 15, 20],
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
    requiresImageUrl: false,
    notes: 'Render MP4 Full HD (1080p) vía JSON2Video v2 Movie API.',
  },
];

export const APIFRAME_MODELS: VideoModelSpec[] = [
  {
    id: 'apiframe/kling-3.0',
    provider: 'apiframe',
    label: 'Apiframe · Kling 3.0 (Realismo IA)',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 10],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Generación de video IA realista vía Apiframe v2 (soporta texto o imagen guía).',
  },
  {
    id: 'apiframe/luma-ray-2',
    provider: 'apiframe',
    label: 'Apiframe · Luma Ray 2 (Cinemático)',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 9],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Movimiento fluido de cámara y física realista vía Apiframe v2.',
  },
  {
    id: 'apiframe/runway-gen4',
    provider: 'apiframe',
    label: 'Apiframe · Runway Gen-4 (Estudio IA)',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 10],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Alta coherencia estética para clips virales y B-roll vía Apiframe v2.',
  },
  {
    id: 'apiframe/veo-3',
    provider: 'apiframe',
    label: 'Apiframe · Veo 3 (Alta Fidelidad)',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 8],
    supportedAspectRatios: ['9:16', '16:9'],
    requiresImageUrl: false,
    notes: 'Síntesis audiovisual avanzada con iluminación cinematográfica vía Apiframe v2.',
  },
];

export const REPLICATE_MODELS: VideoModelSpec[] = [
  {
    id: 'replicate/wan-video/wan-2.1-t2v-480p',
    provider: 'replicate',
    label: 'Replicate · Wan 2.1 Text-to-Video',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 6],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Generación rápida de clips MP4 vía Replicate Predictions API.',
  },
  {
    id: 'replicate/minimax/video-01',
    provider: 'replicate',
    label: 'Replicate · Minimax Hailuo Video-01',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 6],
    supportedAspectRatios: ['16:9', '9:16'],
    requiresImageUrl: false,
    notes: 'Realismo cinematográfico e imagen-a-video vía Replicate.',
  },
  {
    id: 'replicate/luma/ray',
    provider: 'replicate',
    label: 'Replicate · Luma Ray',
    mode: 'text_to_video',
    supportedDurationsSec: [5],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Cámara fluida y físicas realistas vía Replicate.',
  },
  {
    id: 'replicate/black-forest-labs/flux-schnell',
    provider: 'replicate',
    label: 'Replicate · Flux Schnell (Keyframe HD)',
    mode: 'text_to_video',
    supportedDurationsSec: [4, 5, 6],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Genera keyframe de ultra alta resolución vía Replicate listo para animar con Ken Burns.',
  },
];

export const HUGGINGFACE_MODELS: VideoModelSpec[] = [
  {
    id: 'huggingface/black-forest-labs/FLUX.1-schnell',
    provider: 'huggingface',
    label: 'Hugging Face · FLUX.1 Schnell + Motion',
    mode: 'text_to_video',
    supportedDurationsSec: [4, 5, 8],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Genera keyframe con Hugging Face Inference Router y anima el clip en MP4 local.',
  },
  {
    id: 'huggingface/ali-vilab/text-to-video-ms-1.7b',
    provider: 'huggingface',
    label: 'Hugging Face · Text-to-Video 1.7B',
    mode: 'text_to_video',
    supportedDurationsSec: [4, 5],
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
    requiresImageUrl: false,
    notes: 'Síntesis directa de video corto en Hugging Face Inference Router.',
  },
];

export const FFMPEG_LOCAL_MODELS: VideoModelSpec[] = [
  {
    id: 'ffmpeg_local/stock-kenburns',
    provider: 'ffmpeg_local',
    label: 'FFmpeg 9.1 Local · B-Roll Stock + ZoomPan ($0)',
    mode: 'text_to_video',
    supportedDurationsSec: [4, 5, 8, 12],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Motor local gratuito: busca B-roll real (Pexels/Pixabay/Coverr/Unsplash), anima tu imagen con zoompan o, sin imagen ni stock, muestra una tarjeta tipográfica con el texto del prompt (no es vídeo de IA).',
  },
  {
    id: 'ffmpeg_local/cinematic-card',
    provider: 'ffmpeg_local',
    label: 'FFmpeg 9.1 Local · Escena Tipográfica Cinemática ($0)',
    mode: 'text_to_video',
    supportedDurationsSec: [4, 5, 8, 12],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Genera un clip MP4 H.264 30fps local con el texto del prompt animado (tarjeta tipográfica), sin API externa ni IA.',
  },
];

const ALLOWED_JSON2VIDEO_RESOLUTIONS = new Set<Json2VideoResolution>([
  'sd',
  'hd',
  'full-hd',
  'squared',
  'instagram-story',
  'instagram-feed',
  'twitter-landscape',
  'twitter-portrait',
]);

function parseRetryAfter(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (!raw) return undefined;
  const sec = Number(raw);
  return Number.isFinite(sec) && sec > 0 ? sec : undefined;
}

function assertAllowedJson2VideoUrl(rawUrl: string): string {
  const parsed = new URL(String(rawUrl || '').trim());
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'api.json2video.com') {
    throw new Error('URL de JSON2Video inválida o fuera de api.json2video.com.');
  }
  return parsed.toString();
}

function assertAllowedApiframeUrl(rawUrl: string): string {
  const parsed = new URL(String(rawUrl || '').trim());
  if (
    parsed.protocol !== 'https:' ||
    (parsed.hostname !== 'api.apiframe.ai' && parsed.hostname !== 'api.apiframe.pro')
  ) {
    throw new Error('URL de Apiframe inválida o fuera de api.apiframe.ai.');
  }
  return parsed.toString();
}

function assertAllowedReplicateUrl(rawUrl: string): string {
  const parsed = new URL(String(rawUrl || '').trim());
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'api.replicate.com') {
    throw new Error('URL de Replicate inválida o fuera de api.replicate.com.');
  }
  return parsed.toString();
}

function validatePublicMediaUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('La URL de imageUrl/src es inválida.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('La URL de imageUrl/src debe usar http:// o https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('La URL de imageUrl/src no puede incluir credenciales.');
  }
  if (net.isIP(parsed.hostname) !== 0 || isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('La URL de imageUrl/src apunta a una dirección local o privada no permitida.');
  }
  return parsed.toString();
}

export function resolveJson2VideoResolution(
  resolution?: string,
  aspectRatio?: VideoAspectRatio,
  modelId?: string
): Json2VideoResolution {
  const cleanRes = String(resolution || '').trim().toLowerCase();
  if (ALLOWED_JSON2VIDEO_RESOLUTIONS.has(cleanRes as Json2VideoResolution)) {
    return cleanRes as Json2VideoResolution;
  }
  if (cleanRes === '1080p' || cleanRes === '1920x1080' || cleanRes === '16:9') return 'full-hd';
  if (cleanRes === '720p' || cleanRes === '1280x720') return 'hd';
  if (cleanRes === '1080x1920' || cleanRes === '9:16' || cleanRes === 'vertical') return 'instagram-story';
  if (cleanRes === '1080x1080' || cleanRes === '1:1' || cleanRes === 'square') return 'squared';

  if (aspectRatio === '1:1') return 'squared';
  if (aspectRatio === '16:9') return 'full-hd';
  if (aspectRatio === '9:16') return 'instagram-story';
  if (modelId?.includes('full-hd')) return 'full-hd';
  return 'instagram-story';
}

function cleanPromptText(v: unknown): string {
  return String(v || '').replace(/\s+/g, ' ').trim();
}

const MOOD_BACKGROUNDS: Record<VideoVisualMood, string> = {
  cinematic: '#090b10',
  neon_cyber: '#0b051d',
  warm_film: '#160d07',
  dark_moody: '#050608',
  clean_bright: '#131924',
};

const MOOD_PROMPT_HINTS: Record<VideoVisualMood, string> = {
  cinematic: 'cinematic 35mm film grain, dramatic lighting, high dynamic range',
  neon_cyber: 'neon cyber lighting, vibrant magenta and cyan reflections, futuristic contrast',
  warm_film: 'warm golden hour kodak film tone, soft highlights, organic shadows',
  dark_moody: 'dark moody obsidian atmosphere, chiaroscuro rim lighting, deep contrast',
  clean_bright: 'crisp daylight editorial aesthetics, clean colors, commercial studio sharpness',
};

const CAMERA_PROMPT_HINTS: Record<VideoCameraMotion, string> = {
  zoom_in: 'smooth cinematic slow zoom in',
  zoom_out: 'gradual wide reveal zoom out',
  pan_right: 'steady camera pan right tracking shot',
  pan_left: 'steady camera pan left tracking shot',
  dolly_forward: 'immersive forward dolly camera movement',
  orbit: 'subtle parallax orbit camera motion',
  static: 'locked tripod composition',
};

function mapCameraMotionToZoom(motion?: VideoCameraMotion): number {
  switch (motion) {
    case 'zoom_in':
      return 5;
    case 'dolly_forward':
      return 6;
    case 'zoom_out':
      return -4;
    case 'pan_right':
    case 'pan_left':
      return 2;
    case 'orbit':
      return 4;
    case 'static':
      return 0;
    default:
      return 3;
  }
}

function buildTextElementStyle(textStyle: VideoTextStyle | undefined): {
  style: string;
  settings: Record<string, string>;
} {
  switch (textStyle) {
    case 'hormozi':
      return {
        style: '003',
        settings: {
          'font-size': '48px',
          color: '#facc15',
          'text-align': 'center',
          shadow: '3px 3px 10px #000000',
        },
      };
    case 'gaming':
      return {
        style: '004',
        settings: {
          'font-size': '46px',
          color: '#22d3ee',
          'text-align': 'center',
          shadow: '2px 2px 12px #0f172a',
        },
      };
    case 'cinema':
      return {
        style: '002',
        settings: {
          'font-size': '40px',
          color: '#f8fafc',
          'text-align': 'center',
          shadow: '2px 2px 8px #000000',
        },
      };
    default:
      return {
        style: '003',
        settings: {
          'font-size': '44px',
          color: '#ffffff',
          'text-align': 'center',
          shadow: '2px 2px 8px #000000',
        },
      };
  }
}

export function buildJson2VideoMoviePayload(
  spec: VideoModelSpec,
  input: VideoGenerationInput,
  enrichedPrompt: string
): Record<string, unknown> {
  const resolution = resolveJson2VideoResolution(input.resolution, input.aspectRatio, spec.id);
  const rawDuration = Number(input.duration ?? input.durationSec);
  const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.max(2, Math.min(30, rawDuration)) : 5;
  const validQuality =
    input.quality === 'low' || input.quality === 'medium' || input.quality === 'high' ? input.quality : undefined;
  const validFps =
    typeof input.fps === 'number' && [24, 25, 30, 60].includes(Math.round(input.fps))
      ? Math.round(input.fps)
      : undefined;

  if (Array.isArray(input.scenes) && input.scenes.length > 0) {
    return {
      resolution,
      ...(validQuality ? { quality: validQuality } : {}),
      ...(validFps ? { fps: validFps } : {}),
      scenes: input.scenes,
    };
  }

  const mediaSrc = String(input.imageUrl || input.src || '').trim();
  const elements: Array<Record<string, unknown>> = [];

  if (mediaSrc) {
    const safeSrc = validatePublicMediaUrl(mediaSrc);
    const isVideo = /\.(mp4|mov|webm|m4v)(\?|$)/i.test(safeSrc);
    const zoom = mapCameraMotionToZoom(input.cameraMotion);
    elements.push({
      type: isVideo ? 'video' : 'image',
      src: safeSrc,
      resize: 'cover',
      duration,
      ...(isVideo || zoom === 0 ? {} : { zoom }),
    });
  }

  const hideText = Boolean(mediaSrc) && (input.showTextOverlay === false || input.textStyle === 'none');
  if (!hideText) {
    const textCfg = buildTextElementStyle(input.textStyle);
    elements.push({
      type: 'text',
      text: enrichedPrompt,
      style: textCfg.style,
      duration,
      settings: textCfg.settings,
    });
  }

  if (input.voiceoverText && String(input.voiceoverText).trim()) {
    elements.push({
      type: 'voice',
      text: String(input.voiceoverText).trim().slice(0, 1200),
    });
  }

  const moodBg = (input.visualMood && MOOD_BACKGROUNDS[input.visualMood]) || '#090b10';
  const sceneObj: Record<string, unknown> = {
    duration,
    'background-color': moodBg,
    elements,
  };
  if (input.transition && input.transition !== 'none') {
    sceneObj.transition = {
      style: input.transition,
      duration: 0.6,
    };
  }

  const globalElements: Array<Record<string, unknown>> = [];
  if (input.musicUrl && String(input.musicUrl).trim()) {
    const safeMusic = validatePublicMediaUrl(String(input.musicUrl).trim());
    const vol =
      typeof input.musicVolume === 'number' && Number.isFinite(input.musicVolume)
        ? Math.max(0.05, Math.min(1, input.musicVolume))
        : 0.35;
    globalElements.push({
      type: 'audio',
      src: safeMusic,
      duration,
      volume: vol,
    });
  }

  return {
    resolution,
    ...(validQuality ? { quality: validQuality } : {}),
    ...(validFps ? { fps: validFps } : {}),
    ...(globalElements.length > 0 ? { elements: globalElements } : {}),
    scenes: [sceneObj],
  };
}

export class Json2VideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'json2video';

  constructor(private readonly keyPool: KeyPoolManager) {}

  listModels(): VideoModelSpec[] {
    return [...JSON2VIDEO_MODELS];
  }

  findModel(modelId?: string, hasMediaSrc = false): VideoModelSpec {
    const clean = String(modelId || '').trim().replace(/^\/+/, '');
    if (!clean) {
      return hasMediaSrc ? JSON2VIDEO_MODELS[1] : JSON2VIDEO_MODELS[0];
    }
    const exact = JSON2VIDEO_MODELS.find((m) => m.id === clean);
    if (exact) return exact;
    if (/image[-_]?to[-_]?video/i.test(clean)) {
      return JSON2VIDEO_MODELS[1];
    }
    if (/full[-_]?hd|1080/i.test(clean)) {
      return JSON2VIDEO_MODELS[2];
    }
    return hasMediaSrc ? JSON2VIDEO_MODELS[1] : JSON2VIDEO_MODELS[0];
  }

  async submit(input: VideoGenerationInput, _webhookUrl?: string): Promise<VideoJobSubmitResult> {
    const mediaSrc = String(input.imageUrl || input.src || '').trim();
    const spec = this.findModel(input.model, Boolean(mediaSrc));

    const cleanPrompt = String(input.prompt || '').trim();
    if (cleanPrompt.length < 4 && !(Array.isArray(input.scenes) && input.scenes.length > 0)) {
      throw new Error('El prompt de generación de video debe tener al menos 4 caracteres.');
    }

    if (spec.requiresImageUrl && !mediaSrc) {
      throw new Error(`El modelo "${spec.label}" requiere una URL de imagen o video (imageUrl o src).`);
    }
    if (mediaSrc) {
      validatePublicMediaUrl(mediaSrc);
    }

    const enrichedPrompt = appendVisualStyleAnchor(cleanPrompt || 'Video scene', input.styleAnchor);
    const body = buildJson2VideoMoviePayload(spec, input, enrichedPrompt);

    const totalKeys = this.keyPool.getStatus('json2video')[0]?.totalKeys || 0;
    const maxAttempts = Math.min(6, Math.max(1, totalKeys));
    let lastError = 'JSON2VIDEO_API_KEYS no está configurada en el servidor (.env).';

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('json2video');
      if (!acquired) break;

      try {
        const res = await fetch(JSON2VIDEO_API_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': acquired.key,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(35_000),
        });
        const raw = await res.text();
        if (!res.ok) {
          const retryAfter = parseRetryAfter(res);
          const category = this.keyPool.recordFailure('json2video', acquired.index, res.status, retryAfter);
          lastError = redactSecrets(`JSON2Video HTTP ${res.status}: ${raw.slice(0, 220)}`);
          if (category === 'client_input') {
            throw new Error(lastError);
          }
          continue;
        }

        const data = JSON.parse(raw) as {
          success?: boolean;
          project?: string;
          id?: string;
          message?: string;
        };

        const projectId = String(data.project || data.id || '').trim();
        if (data.success === false || !projectId) {
          throw new Error(
            redactSecrets(data.message || 'JSON2Video v2 devolvió una respuesta incompleta sin project ID.')
          );
        }

        this.keyPool.recordSuccess('json2video', acquired.index);
        const statusUrl = assertAllowedJson2VideoUrl(
          `${JSON2VIDEO_API_ENDPOINT}?project=${encodeURIComponent(projectId)}`
        );

        return {
          provider: 'json2video',
          model: spec.id,
          externalJobId: projectId,
          status: 'queued',
          statusUrl,
          responseUrl: statusUrl,
          enrichedPrompt,
        };
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err));
        lastError = msg;
        if (/HTTP 400|HTTP 422|requiere una URL|imageUrl\/src|incompleta/i.test(msg)) {
          throw new Error(msg);
        }
        this.keyPool.recordFailure('json2video', acquired.index, 503);
      }
    }

    throw new Error(lastError);
  }

  async poll(meta: {
    statusUrl: string;
    responseUrl: string;
    model: string;
    externalJobId?: string;
  }): Promise<VideoJobPollResult> {
    const acquired = this.keyPool.acquire('json2video');
    if (!acquired) {
      throw new Error('No hay llaves JSON2VIDEO_API_KEYS disponibles para consultar el estado del trabajo.');
    }

    const fallbackUrl = meta.externalJobId
      ? `${JSON2VIDEO_API_ENDPOINT}?project=${encodeURIComponent(meta.externalJobId)}`
      : meta.statusUrl;
    const safeStatusUrl = assertAllowedJson2VideoUrl(meta.statusUrl || fallbackUrl);

    const statusRes = await fetch(safeStatusUrl, {
      method: 'GET',
      headers: {
        'x-api-key': acquired.key,
      },
      signal: AbortSignal.timeout(15_000),
    });

    if (!statusRes.ok) {
      this.keyPool.recordFailure('json2video', acquired.index, statusRes.status, parseRetryAfter(statusRes));
      throw new Error(`JSON2Video status HTTP ${statusRes.status}`);
    }

    const payload = (await statusRes.json()) as {
      success?: boolean;
      message?: string;
      movie?: {
        status?: string;
        message?: string;
        url?: string;
        size?: number;
      };
    };

    const movie = payload.movie || {};
    const st = String(movie.status || '').trim().toLowerCase();
    const logs = [movie.message || payload.message || (st ? `Estado JSON2Video: ${st}` : '')]
      .map((s) => String(s || '').trim())
      .filter(Boolean);

    if (st === 'done' || st === 'completed' || st === 'success') {
      this.keyPool.recordSuccess('json2video', acquired.index);
      const videoUrl = movie.url ? String(movie.url).trim() : '';
      if (!videoUrl) {
        return {
          status: 'failed',
          progress: 0,
          logs,
          error: 'JSON2Video completó el trabajo pero no devolvió movie.url en la respuesta.',
          raw: payload,
        };
      }
      return {
        status: 'completed',
        progress: 100,
        logs,
        videoUrl,
        contentType: 'video/mp4',
        fileSize: typeof movie.size === 'number' ? movie.size : undefined,
        raw: payload,
      };
    }

    if (st === 'error' || st === 'failed') {
      this.keyPool.recordSuccess('json2video', acquired.index);
      return {
        status: 'failed',
        progress: 0,
        logs,
        error: redactSecrets(movie.message || payload.message || 'JSON2Video reportó un error al renderizar el video.'),
        raw: payload,
      };
    }

    if (st === 'rendering' || st === 'preparing' || st === 'processing' || st === 'running') {
      this.keyPool.recordSuccess('json2video', acquired.index);
      return {
        status: 'processing',
        progress: st === 'rendering' ? 65 : 40,
        logs,
      };
    }

    this.keyPool.recordSuccess('json2video', acquired.index);
    return {
      status: 'queued',
      progress: 15,
      logs,
    };
  }

  async cancel(_cancelUrl: string): Promise<boolean> {
    return false;
  }
}

export class ApiframeVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'apiframe';

  constructor(private readonly keyPool: KeyPoolManager) {}

  listModels(): VideoModelSpec[] {
    return [...APIFRAME_MODELS];
  }

  findModel(modelId?: string): VideoModelSpec {
    const clean = String(modelId || '').trim().replace(/^\/+/, '');
    if (!clean) return APIFRAME_MODELS[0];
    const exact = APIFRAME_MODELS.find((m) => m.id === clean);
    if (exact) return exact;
    if (/luma|ray/i.test(clean)) return APIFRAME_MODELS[1];
    if (/runway|gen-?4/i.test(clean)) return APIFRAME_MODELS[2];
    if (/veo/i.test(clean)) return APIFRAME_MODELS[3];
    return APIFRAME_MODELS[0];
  }

  async submit(input: VideoGenerationInput, webhookUrl?: string): Promise<VideoJobSubmitResult> {
    const spec = this.findModel(input.model);
    const cleanPrompt = String(input.prompt || '').trim();
    if (cleanPrompt.length < 4) {
      throw new Error('El prompt de generación de video debe tener al menos 4 caracteres.');
    }

    const mediaSrc = String(input.imageUrl || input.src || '').trim();
    const safeImageUrl = mediaSrc ? validatePublicMediaUrl(mediaSrc) : undefined;

    const moodHint = input.visualMood ? MOOD_PROMPT_HINTS[input.visualMood] : '';
    const cameraHint = input.cameraMotion ? CAMERA_PROMPT_HINTS[input.cameraMotion] : '';
    const promptWithCues = [cleanPrompt, cameraHint, moodHint].filter(Boolean).join(', ');
    const enrichedPrompt = appendVisualStyleAnchor(promptWithCues, input.styleAnchor);

    const upstreamModel = spec.id.replace(/^apiframe\//, '');
    const rawDuration = Number(input.duration ?? input.durationSec);
    const duration =
      Number.isFinite(rawDuration) && rawDuration >= 8
        ? Math.min(10, Math.round(rawDuration))
        : 5;

    const body: Record<string, unknown> = {
      model: upstreamModel,
      prompt: enrichedPrompt,
      aspect_ratio: input.aspectRatio || '9:16',
      duration,
      ...(safeImageUrl ? { image_url: safeImageUrl } : {}),
      ...(input.negativePrompt && String(input.negativePrompt).trim()
        ? { negative_prompt: String(input.negativePrompt).trim() }
        : {}),
      ...(webhookUrl ? { webhookUrl } : {}),
    };

    const totalKeys = this.keyPool.getStatus('apiframe')[0]?.totalKeys || 0;
    const maxAttempts = Math.min(6, Math.max(1, totalKeys));
    let lastError = 'APIFRAME_API_KEYS no está configurada en el servidor (.env).';

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('apiframe');
      if (!acquired) break;

      try {
        const res = await fetch(APIFRAME_API_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': acquired.key,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(35_000),
        });
        const raw = await res.text();
        if (!res.ok) {
          const retryAfter = parseRetryAfter(res);
          const category = this.keyPool.recordFailure('apiframe', acquired.index, res.status, retryAfter);
          lastError = redactSecrets(`Apiframe HTTP ${res.status}: ${raw.slice(0, 220)}`);
          if (category === 'client_input') {
            throw new Error(lastError);
          }
          continue;
        }

        const data = JSON.parse(raw) as {
          jobId?: string;
          job_id?: string;
          id?: string;
          status?: string;
          message?: string;
          statusUrl?: string;
        };
        const jobId = String(data.jobId || data.job_id || data.id || '').trim();
        if (!jobId) {
          throw new Error(redactSecrets(data.message || 'Apiframe devolvió respuesta sin jobId.'));
        }

        this.keyPool.recordSuccess('apiframe', acquired.index);
        const statusUrl = assertAllowedApiframeUrl(
          data.statusUrl || `${APIFRAME_JOBS_ENDPOINT}/${encodeURIComponent(jobId)}`
        );

        return {
          provider: 'apiframe',
          model: spec.id,
          externalJobId: jobId,
          status: String(data.status || '').toUpperCase() === 'PROCESSING' ? 'processing' : 'queued',
          statusUrl,
          responseUrl: statusUrl,
          enrichedPrompt,
        };
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err));
        lastError = msg;
        if (/HTTP 400|HTTP 422|imageUrl\/src|sin jobId/i.test(msg)) {
          throw new Error(msg);
        }
        this.keyPool.recordFailure('apiframe', acquired.index, 503);
      }
    }

    throw new Error(lastError);
  }

  async poll(meta: {
    statusUrl: string;
    responseUrl: string;
    model: string;
    externalJobId?: string;
  }): Promise<VideoJobPollResult> {
    const totalKeys = this.keyPool.getStatus('apiframe')[0]?.totalKeys || 0;
    const maxAttempts = Math.min(4, Math.max(1, totalKeys));
    const fallbackUrl = meta.externalJobId
      ? `${APIFRAME_JOBS_ENDPOINT}/${encodeURIComponent(meta.externalJobId)}`
      : meta.statusUrl;
    const safeStatusUrl = assertAllowedApiframeUrl(meta.statusUrl || fallbackUrl);
    let lastError = 'No hay llaves APIFRAME_API_KEYS disponibles para consultar el estado.';

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('apiframe');
      if (!acquired) break;

      const statusRes = await fetch(safeStatusUrl, {
        method: 'GET',
        headers: {
          'X-API-Key': acquired.key,
        },
        signal: AbortSignal.timeout(15_000),
      });

      if (!statusRes.ok) {
        this.keyPool.recordFailure('apiframe', acquired.index, statusRes.status, parseRetryAfter(statusRes));
        lastError = `Apiframe status HTTP ${statusRes.status}`;
        continue;
      }

      const payload = (await statusRes.json()) as {
        jobId?: string;
        status?: string;
        progress?: number;
        error?: string;
        message?: string;
        video_url?: string;
        url?: string;
        result?: {
          video_url?: string;
          url?: string;
          video?: { url?: string };
        };
      };

      this.keyPool.recordSuccess('apiframe', acquired.index);
      const st = String(payload.status || '').trim().toUpperCase();
      const logs = [payload.message || (st ? `Estado Apiframe: ${st}` : '')]
        .map((s) => String(s || '').trim())
        .filter(Boolean);

      if (st === 'COMPLETED' || st === 'SUCCEEDED' || st === 'DONE') {
        const videoUrl = String(
          payload.result?.video_url ||
            payload.result?.video?.url ||
            payload.result?.url ||
            payload.video_url ||
            payload.url ||
            ''
        ).trim();
        if (!videoUrl) {
          return {
            status: 'failed',
            progress: 0,
            logs,
            error: 'Apiframe completó el trabajo pero no devolvió video_url.',
            raw: payload,
          };
        }
        return {
          status: 'completed',
          progress: 100,
          logs,
          videoUrl,
          contentType: 'video/mp4',
          raw: payload,
        };
      }

      if (st === 'FAILED' || st === 'ERROR' || st === 'CANCELLED') {
        return {
          status: 'failed',
          progress: 0,
          logs,
          error: redactSecrets(payload.error || payload.message || 'Apiframe reportó un error al generar el video.'),
          raw: payload,
        };
      }

      if (st === 'PROCESSING' || st === 'RUNNING' || st === 'RENDERING') {
        return {
          status: 'processing',
          progress: typeof payload.progress === 'number' ? Math.max(15, Math.min(95, payload.progress)) : 50,
          logs,
        };
      }

      return {
        status: 'queued',
        progress: typeof payload.progress === 'number' ? Math.max(5, Math.min(35, payload.progress)) : 15,
        logs,
      };
    }

    throw new Error(lastError);
  }

  async cancel(_cancelUrl: string): Promise<boolean> {
    return false;
  }
}

export class ReplicateVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'replicate';

  constructor(private readonly keyPool: KeyPoolManager) {}

  private readonly extraModels: VideoModelSpec[] = [];

  /** Modelos adicionales del catalogo (ids verificados en la coleccion de Replicate). No cambia el comportamiento por defecto. */
  addModels(specs: VideoModelSpec[]): void {
    for (const s of specs) if (!this.extraModels.some((m) => m.id === s.id) && !REPLICATE_MODELS.some((m) => m.id === s.id)) this.extraModels.push(s);
  }

  listModels(): VideoModelSpec[] {
    return [...REPLICATE_MODELS, ...this.extraModels];
  }

  findModel(modelId?: string): VideoModelSpec {
    const clean = String(modelId || '').trim().replace(/^\/+/, '');
    if (!clean) return REPLICATE_MODELS[0];
    const exact = REPLICATE_MODELS.find((m) => m.id === clean) || this.extraModels.find((m) => m.id.toLowerCase() === clean.toLowerCase());
    if (exact) return exact;
    if (/minimax|hailuo/i.test(clean)) return REPLICATE_MODELS[1];
    if (/luma|ray/i.test(clean)) return REPLICATE_MODELS[2];
    if (/flux/i.test(clean)) return REPLICATE_MODELS[3];
    return REPLICATE_MODELS[0];
  }

  async submit(input: VideoGenerationInput, webhookUrl?: string): Promise<VideoJobSubmitResult> {
    const spec = this.findModel(input.model);
    const cleanPrompt = String(input.prompt || '').trim();
    if (cleanPrompt.length < 4) {
      throw new Error('El prompt de generación en Replicate debe tener al menos 4 caracteres.');
    }

    const mediaSrc = String(input.imageUrl || input.src || '').trim();
    const safeImageUrl = mediaSrc ? validatePublicMediaUrl(mediaSrc) : undefined;
    const moodHint = input.visualMood ? MOOD_PROMPT_HINTS[input.visualMood] : '';
    const cameraHint = input.cameraMotion ? CAMERA_PROMPT_HINTS[input.cameraMotion] : '';
    const enrichedPrompt = appendVisualStyleAnchor(
      [cleanPrompt, cameraHint, moodHint].filter(Boolean).join(', '),
      input.styleAnchor
    );

    const modelPath = spec.id.replace(/^replicate\//, '');
    const modelInput: Record<string, unknown> = {
      prompt: enrichedPrompt,
      aspect_ratio: input.aspectRatio || '9:16',
    };
    if (safeImageUrl) {
      modelInput.image = safeImageUrl;
      modelInput.first_frame_image = safeImageUrl;
    }
    if (input.negativePrompt && String(input.negativePrompt).trim()) {
      modelInput.negative_prompt = String(input.negativePrompt).trim();
    }

    const body: Record<string, unknown> = {
      input: modelInput,
      ...(webhookUrl ? { webhook: webhookUrl, webhook_events_filter: ['completed'] } : {}),
    };

    const totalKeys = this.keyPool.getStatus('replicate')[0]?.totalKeys || 0;
    const maxAttempts = Math.min(6, Math.max(1, totalKeys));
    let lastError = 'REPLICATE_API_KEYS no está configurada en el servidor (.env).';

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('replicate');
      if (!acquired) break;

      try {
        const res = await fetch(`${REPLICATE_API_BASE}/models/${modelPath}/predictions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${acquired.key}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(35_000),
        });
        const raw = await res.text();
        if (!res.ok) {
          const category = this.keyPool.recordFailure('replicate', acquired.index, res.status, parseRetryAfter(res));
          lastError = redactSecrets(`Replicate HTTP ${res.status}: ${raw.slice(0, 220)}`);
          if (category === 'client_input') {
            throw new Error(lastError);
          }
          continue;
        }

        const data = JSON.parse(raw) as {
          id?: string;
          status?: string;
          urls?: { get?: string; cancel?: string };
        };
        const predId = String(data.id || '').trim();
        if (!predId) {
          throw new Error('Replicate devolvió respuesta sin ID de predicción.');
        }

        this.keyPool.recordSuccess('replicate', acquired.index);
        const statusUrl = assertAllowedReplicateUrl(
          data.urls?.get || `${REPLICATE_API_BASE}/predictions/${encodeURIComponent(predId)}`
        );
        const cancelUrl = data.urls?.cancel ? assertAllowedReplicateUrl(data.urls.cancel) : undefined;

        return {
          provider: 'replicate',
          model: spec.id,
          externalJobId: predId,
          status: data.status === 'processing' ? 'processing' : 'queued',
          statusUrl,
          responseUrl: statusUrl,
          cancelUrl,
          enrichedPrompt,
        };
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err));
        lastError = msg;
        if (/HTTP 400|HTTP 422|imageUrl\/src|sin ID/i.test(msg)) {
          throw new Error(msg);
        }
        this.keyPool.recordFailure('replicate', acquired.index, 503);
      }
    }

    throw new Error(lastError);
  }

  async poll(meta: {
    statusUrl: string;
    responseUrl: string;
    model: string;
    externalJobId?: string;
  }): Promise<VideoJobPollResult> {
    const totalKeys = this.keyPool.getStatus('replicate')[0]?.totalKeys || 0;
    const maxAttempts = Math.min(4, Math.max(1, totalKeys));
    const fallbackUrl = meta.externalJobId
      ? `${REPLICATE_API_BASE}/predictions/${encodeURIComponent(meta.externalJobId)}`
      : meta.statusUrl;
    const safeUrl = assertAllowedReplicateUrl(meta.statusUrl || fallbackUrl);
    let lastError = 'No hay llaves REPLICATE_API_KEYS disponibles para consultar predicción.';

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('replicate');
      if (!acquired) break;

      const res = await fetch(safeUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${acquired.key}` },
        signal: AbortSignal.timeout(15_000),
      });

      if (!res.ok) {
        this.keyPool.recordFailure('replicate', acquired.index, res.status, parseRetryAfter(res));
        lastError = `Replicate status HTTP ${res.status}`;
        continue;
      }

      const payload = (await res.json()) as {
        id?: string;
        status?: string;
        error?: string;
        logs?: string;
        output?: string | string[] | { url?: string };
      };
      this.keyPool.recordSuccess('replicate', acquired.index);

      const st = String(payload.status || '').trim().toLowerCase();
      const logs = payload.logs ? String(payload.logs).split('\n').slice(-4).filter(Boolean) : [];

      if (st === 'succeeded') {
        const outUrl =
          typeof payload.output === 'string'
            ? payload.output
            : Array.isArray(payload.output)
              ? String(payload.output[0] || '')
              : String(payload.output?.url || '');
        if (!outUrl) {
          return {
            status: 'failed',
            progress: 0,
            logs,
            error: 'Replicate completó la predicción pero no devolvió URL de salida.',
            raw: payload,
          };
        }
        return {
          status: 'completed',
          progress: 100,
          logs,
          videoUrl: outUrl,
          contentType: /\.(png|jpe?g|webp)(\?|$)/i.test(outUrl) ? 'image/webp' : 'video/mp4',
          raw: payload,
        };
      }

      if (st === 'failed' || st === 'canceled') {
        return {
          status: 'failed',
          progress: 0,
          logs,
          error: redactSecrets(payload.error || `Replicate terminó con estado ${st}.`),
          raw: payload,
        };
      }

      return {
        status: st === 'processing' ? 'processing' : 'queued',
        progress: st === 'processing' ? 55 : 15,
        logs,
      };
    }

    throw new Error(lastError);
  }

  async cancel(cancelUrl: string): Promise<boolean> {
    const acquired = this.keyPool.acquire('replicate');
    if (!acquired || !cancelUrl) return false;
    try {
      const safe = assertAllowedReplicateUrl(cancelUrl);
      const res = await fetch(safe, {
        method: 'POST',
        headers: { Authorization: `Bearer ${acquired.key}` },
        signal: AbortSignal.timeout(8000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}

export class HuggingFaceVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'huggingface';
  private readonly completedResults = new Map<string, VideoJobPollResult>();

  constructor(private readonly keyPool: KeyPoolManager, private readonly ffmpegBin: string) {}

  listModels(): VideoModelSpec[] {
    return [...HUGGINGFACE_MODELS];
  }

  findModel(modelId?: string): VideoModelSpec {
    const clean = String(modelId || '').trim().replace(/^\/+/, '');
    if (clean.includes('text-to-video')) return HUGGINGFACE_MODELS[1];
    return HUGGINGFACE_MODELS[0];
  }

  async submit(input: VideoGenerationInput): Promise<VideoJobSubmitResult> {
    const spec = this.findModel(input.model);
    const cleanPrompt = String(input.prompt || '').trim();
    if (cleanPrompt.length < 4) {
      throw new Error('El prompt para Hugging Face debe tener al menos 4 caracteres.');
    }

    const enrichedPrompt = appendVisualStyleAnchor(cleanPrompt, input.styleAnchor);
    const hfSlug = spec.id.replace(/^huggingface\//, '');
    const totalKeys = this.keyPool.getStatus('huggingface')[0]?.totalKeys || 0;
    const maxAttempts = Math.min(4, Math.max(1, totalKeys));
    let lastError = 'HUGGINGFACE_API_KEYS no está configurada en el servidor (.env).';

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const acquired = this.keyPool.acquire('huggingface');
      if (!acquired) break;

      try {
        const res = await fetch(`${HUGGINGFACE_ROUTER_BASE}/${hfSlug}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${acquired.key}`,
          },
          body: JSON.stringify({ inputs: enrichedPrompt }),
          signal: AbortSignal.timeout(60_000),
        });
        if (!res.ok) {
          const rawErr = await res.text();
          const category = this.keyPool.recordFailure('huggingface', acquired.index, res.status, parseRetryAfter(res));
          lastError = redactSecrets(`Hugging Face HTTP ${res.status}: ${rawErr.slice(0, 220)}`);
          if (category === 'client_input') throw new Error(lastError);
          continue;
        }

        const ct = (res.headers.get('content-type') || '').toLowerCase();
        const rawBuf = Buffer.from(await res.arrayBuffer());
        if (rawBuf.byteLength < 512) {
          throw new Error('Hugging Face devolvió archivo binario inválido.');
        }

        this.keyPool.recordSuccess('huggingface', acquired.index);
        ensureTempDirs();
        const ext = ct.includes('mp4') ? 'mp4' : ct.includes('png') ? 'png' : 'jpg';
        const jobId = `hf_${crypto.randomBytes(6).toString('hex')}`;
        let finalName = `${jobId}.${ext}`;
        let finalPath = resolveSafeFile(LOCAL_UPLOAD_DIR, finalName);
        fs.writeFileSync(finalPath, rawBuf);

        // If model returned keyframe image and FFmpeg is available, animate into an MP4 with zoompan
        if (ext !== 'mp4' && (await isFfmpegAvailable(this.ffmpegBin))) {
          const dur = Math.max(3, Math.min(12, Number(input.duration ?? input.durationSec) || 5));
          const mp4Name = `${jobId}.mp4`;
          const mp4Path = resolveSafeFile(LOCAL_UPLOAD_DIR, mp4Name);
          const args = buildLocalFfmpegArgs({
            inputFiles: [
              {
                filePath: finalPath,
                kind: 'image',
                durationSec: dur,
                kenBurns: true,
                motion:
                  input.cameraMotion === 'zoom_out'
                    ? 'zoom_out'
                    : input.cameraMotion === 'pan_right'
                      ? 'pan_right'
                      : 'zoom_in',
                caption: '',
              },
            ],
            musicVolume: 0,
            aspectRatio: input.aspectRatio === '16:9' ? '16:9' : '9:16',
            subtitleStyle: 'minimalist',
            watermarkHandle: '',
            fps: 30,
            preset: 'veryfast',
            outputPath: mp4Path,
          });
          await new Promise<void>((resolve, reject) => {
            const safeBin = assertSafeBinaryPath(this.ffmpegBin);
            const child = spawn(safeBin, args, { shell: false, stdio: ['ignore', 'ignore', 'pipe'] });
            let errTail = '';
            child.stderr?.on('data', (c: Buffer) => {
              errTail += c.toString('utf8');
            });
            child.on('error', reject);
            child.on('close', (code) =>
              code === 0 ? resolve() : reject(new Error(errTail.slice(-300) || `FFmpeg exit ${code}`))
            );
          });
          finalName = mp4Name;
          finalPath = mp4Path;
        }

        const assetUrl = `/v1/media/uploads/${finalName}`;
        this.completedResults.set(jobId, {
          status: 'completed',
          progress: 100,
          logs: [`Recurso generado vía ${spec.id}`],
          videoUrl: assetUrl,
          contentType: finalName.endsWith('.mp4') ? 'video/mp4' : `image/${ext}`,
          fileSize: fs.statSync(finalPath).size,
        });

        return {
          provider: 'huggingface',
          model: spec.id,
          externalJobId: jobId,
          status: 'completed',
          statusUrl: assetUrl,
          responseUrl: assetUrl,
          videoUrl: assetUrl,
          enrichedPrompt,
        };
      } catch (err) {
        lastError = redactSecrets(err instanceof Error ? err.message : String(err));
        this.keyPool.recordFailure('huggingface', acquired.index, 503);
      }
    }

    throw new Error(lastError);
  }

  async poll(meta: { externalJobId?: string }): Promise<VideoJobPollResult> {
    const hit = meta.externalJobId ? this.completedResults.get(meta.externalJobId) : undefined;
    if (hit) return hit;
    return {
      status: 'failed',
      progress: 0,
      logs: [],
      error: 'Resultado temporal de Hugging Face ya no está en memoria.',
    };
  }

  async cancel(): Promise<boolean> {
    return false;
  }
}

export class FfmpegLocalVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'ffmpeg_local';
  private readonly jobs = new Map<string, Promise<VideoJobPollResult>>();

  constructor(
    private readonly ffmpegBin: string,
    private readonly mediaEngine?: MediaSearchEngine
  ) {}

  listModels(): VideoModelSpec[] {
    return [...FFMPEG_LOCAL_MODELS];
  }

  private async renderClipInternal(input: VideoGenerationInput, enrichedPrompt: string): Promise<VideoJobPollResult> {
    const ffmpegOk = await isFfmpegAvailable(this.ffmpegBin);
    if (!ffmpegOk) {
      return {
        status: 'failed',
        progress: 0,
        logs: [],
        error: `FFmpeg local no encontrado en "${this.ffmpegBin}".`,
      };
    }

    ensureTempDirs();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_local_clip_'));
    const clipId = `ffclip_${crypto.randomBytes(6).toString('hex')}`;
    const outName = `${clipId}.mp4`;
    const outPath = resolveSafeFile(LOCAL_UPLOAD_DIR, outName);

    try {
      const aspect = input.aspectRatio === '16:9' ? '16:9' : '9:16';
      const dur = Math.max(3, Math.min(15, Number(input.duration ?? input.durationSec) || 5));
      const directSrc = String(input.imageUrl || input.src || '').trim();
      let sourcePath: string | null = null;
      let sourceKind: 'video' | 'image' = 'image';

      // 1) Try direct source URL or local upload
      if (directSrc) {
        const upMatch = directSrc.match(/^\/v1\/media\/uploads\/([a-zA-Z0-9._-]+)$/);
        if (upMatch) {
          const p = resolveSafeFile(LOCAL_UPLOAD_DIR, upMatch[1]);
          if (fs.existsSync(p)) {
            sourcePath = p;
            sourceKind = /\.(mp4|webm|mov)$/i.test(p) ? 'video' : 'image';
          }
        } else {
          try {
            const safe = await assertSafeResolvedUrl(assertAllowedMediaProxyUrl(directSrc));
            const res = await fetch(safe.toString(), { redirect: 'error', signal: AbortSignal.timeout(25_000) });
            if (res.ok) {
              const ct = (res.headers.get('content-type') || '').toLowerCase();
              const isVid = ct.includes('video') || /\.(mp4|webm)$/i.test(safe.pathname);
              sourceKind = isVid ? 'video' : 'image';
              sourcePath = path.join(tmpDir, isVid ? 'src.mp4' : 'src.jpg');
              fs.writeFileSync(sourcePath, Buffer.from(await res.arrayBuffer()));
            }
          } catch {
            // Fall through to M3 stock lookup
          }
        }
      }

      // 2) Fallback: search M3 (Pexels -> Pixabay -> Coverr -> Unsplash).
      //    NO para `cinematic-card`: ese modelo promete una tarjeta tipográfica sin red ni stock (P-38: antes también buscaba stock en silencio).
      if (!sourcePath && this.mediaEngine && input.model !== 'ffmpeg_local/cinematic-card') {
        const searchRes = await this.mediaEngine
          .search({
            query: input.prompt || 'dark neon studio',
            type: 'all',
            aspect,
            limit: 4,
          })
          .catch(() => null);
        const picked = searchRes?.items?.[0];
        if (picked?.downloadUrl) {
          try {
            const safe = await assertSafeResolvedUrl(assertAllowedMediaProxyUrl(picked.downloadUrl));
            const res = await fetch(safe.toString(), { redirect: 'error', signal: AbortSignal.timeout(25_000) });
            if (res.ok) {
              sourceKind = picked.type === 'video' ? 'video' : 'image';
              sourcePath = path.join(tmpDir, sourceKind === 'video' ? 'stock.mp4' : 'stock.jpg');
              fs.writeFileSync(sourcePath, Buffer.from(await res.arrayBuffer()));
            }
          } catch {
            sourcePath = null;
          }
        }
      }

      // 2a) Mejora local gratuita del recurso (nitidez de fotos pequeñas, mejor plano, fluidez). Si falla, se usa tal cual.
      let enhanced: string[] = [];
      if (sourcePath) {
        const ftDir = path.join(tmpDir, 'ft');
        fs.mkdirSync(ftDir, { recursive: true });
        const r = await enhanceAsset({ file: sourcePath, kind: sourceKind, aspect, sceneSec: dur, ffmpegBin: this.ffmpegBin, workDir: ftDir }).catch(() => null);
        if (r && r.file !== sourcePath && fs.existsSync(r.file)) {
          sourcePath = r.file;
          enhanced = r.applied;
        }
      }

      // 2b) Sin imagen ni stock: escena dibujada con Blender (concepto animado o stickman) si está instalado.
      //     Si Blender no está o falla, se sigue con la tarjeta tipográfica de siempre.
      let blenderScene: string | null = null;
      if (!sourcePath) {
        const drawn = path.join(tmpDir, 'blender.mp4');
        const pick = await renderBlenderScene({ text: String(input.prompt || ""), durationSec: dur, aspect, ffmpegBin: this.ffmpegBin, outPath: drawn }).catch(() => null);
        if (pick && fs.existsSync(drawn)) {
          sourcePath = drawn;
          sourceKind = 'video';
          blenderScene = pick.kind === 'concept' ? `concepto:${pick.kit}` : `stickman:${pick.anim}`;
        }
      }

      const safeBin = assertSafeBinaryPath(this.ffmpegBin);
      let ffArgs: string[];
      let usedTypographicCard = false;

      if (sourcePath) {
        ffArgs = buildLocalFfmpegArgs({
          inputFiles: [
            {
              filePath: sourcePath,
              kind: sourceKind,
              durationSec: dur,
              kenBurns: true,
              motion:
                input.cameraMotion === 'zoom_out'
                  ? 'zoom_out'
                  : input.cameraMotion === 'pan_right'
                    ? 'pan_right'
                    : 'zoom_in',
              caption: input.showTextOverlay ? enrichedPrompt.slice(0, 72) : '',
            },
          ],
          musicVolume: 0,
          aspectRatio: aspect,
          subtitleStyle: 'minimalist',
          watermarkHandle: '',
          fps: input.fps === 60 ? 60 : 30,
          preset: 'veryfast',
          outputPath: outPath,
        });
      } else {
        // 3) Sin imagen ni stock: tarjeta tipográfica real con el texto del prompt (libass), no un fondo vacío (P-26)
        const w = aspect === '16:9' ? 1920 : 1080;
        const h = aspect === '16:9' ? 1080 : 1920;
        const backdrop = buildTypographicBackdrop({ width: w, height: h, durationSec: dur, mood: input.visualMood });
        fs.writeFileSync(
          path.join(tmpDir, 'card.ass'),
          buildTypographicCardAss({
            text: cleanPromptText(parseDrawingTag(String(input.prompt || "")).rest),
            width: w,
            height: h,
            durationSec: dur,
            mood: input.visualMood,
          }),
          'utf-8'
        );
        usedTypographicCard = true;
        ffArgs = [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          backdrop.source,
          '-vf',
          // ruta relativa + cwd=tmpDir: evita problemas con "C:\\" y espacios en Windows
          `${backdrop.filter},vignette=PI/6,ass=card.ass,format=yuv420p`,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '21',
          '-movflags',
          '+faststart',
          '-t',
          String(dur),
          outPath,
        ];
      }

      await new Promise<void>((resolve, reject) => {
        const child = spawn(safeBin, ffArgs, { shell: false, stdio: ['ignore', 'ignore', 'pipe'], cwd: tmpDir });
        let errTail = '';
        child.stderr?.on('data', (c: Buffer) => {
          errTail += c.toString('utf8');
        });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(errTail.slice(-300) || `FFmpeg local clip exit ${code}`));
        });
      });

      const stat = fs.statSync(outPath);
      const url = `/v1/media/uploads/${outName}`;
      return {
        status: 'completed',
        progress: 100,
        logs: [
          usedTypographicCard
            ? 'Tarjeta tipográfica H.264 generada con FFmpeg (sin imagen ni stock; no es vídeo de IA)'
            : blenderScene
              ? `Escena dibujada con Blender (${blenderScene}), sin imagen ni stock; no es vídeo de IA`
              : `Clip local H.264 generado (${sourceKind === 'video' ? 'B-roll video' : 'Ken Burns FFmpeg 9.1'})`,
          ...(enhanced.length ? [`Mejoras locales: ${enhanced.join(', ')}`] : []),
        ],
        videoUrl: url,
        contentType: 'video/mp4',
        fileSize: stat.size,
      };
    } catch (err) {
      return {
        status: 'failed',
        progress: 0,
        logs: [],
        error: redactSecrets(err instanceof Error ? err.message : String(err)),
      };
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  async submit(input: VideoGenerationInput): Promise<VideoJobSubmitResult> {
    const cleanPrompt = String(input.prompt || '').trim();
    if (cleanPrompt.length < 4 && !input.imageUrl && !input.src) {
      throw new Error('Proporciona un prompt o una URL de imagen/video para el clip local FFmpeg.');
    }
    const enrichedPrompt = appendVisualStyleAnchor(cleanPrompt || 'Cinematic scene', input.styleAnchor);
    const clipJobId = `fflocal_${crypto.randomBytes(6).toString('hex')}`;
    const promise = this.renderClipInternal(input, enrichedPrompt);
    this.jobs.set(clipJobId, promise);

    return {
      provider: 'ffmpeg_local',
      model: input.model || FFMPEG_LOCAL_MODELS[0].id,
      externalJobId: clipJobId,
      status: 'processing',
      statusUrl: `/v1/media/uploads/${clipJobId}.mp4`,
      responseUrl: `/v1/media/uploads/${clipJobId}.mp4`,
      enrichedPrompt,
    };
  }

  async poll(meta: { externalJobId?: string }): Promise<VideoJobPollResult> {
    const task = meta.externalJobId ? this.jobs.get(meta.externalJobId) : undefined;
    if (!task) {
      return {
        status: 'failed',
        progress: 0,
        logs: [],
        error: 'Trabajo temporal de FFmpeg local expirado.',
      };
    }
    return task;
  }

  async cancel(): Promise<boolean> {
    return false;
  }
}
