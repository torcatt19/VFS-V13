// =============================================================================
// Motor 4 — Strict Pre-Export Validator (Viral Factory Studio)
// Enforces:
// 1) Strict 300s (5-minute) maximum export duration (while M1 ingest has no cap)
// 2) Real M2-generated script required (blocks filler templates)
// 3) Strict separation between AI Prompt/Instructions and Screen CTA/Subtitles
// 4) Strict @usuario watermark sanitization (never accepts API keys or tokens)
// 5) Every scene has a valid visual asset (no purple procedural grid fallback)
// =============================================================================

export const MAX_EXPORT_DURATION_SEC = 300;

export type SubtitleStyleId = 'hormozi' | 'minimalist' | 'gaming' | 'cinema';
export type RenderModeId = 'auto' | 'cloud' | 'ffmpeg_local';
export type AspectRatioId = '9:16' | '16:9';

export interface ExportSceneInput {
  id: string;
  order: number;
  narrativeGoal?: string;
  narration: string;
  screenText?: string;
  durationSec: number;
  mediaUrl: string;
  mediaKind: 'image' | 'video';
  kenBurns?: boolean;
  /** Toma continua (vídeo hecho con IA): el montaje para redes no la trocea ni le añade acercamientos. */
  continuous?: boolean;
  motion?: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static';
  transition?: 'cut' | 'whip' | 'zoom' | 'fade';
  sfxUrl?: string;
  sfxTag?: 'boom' | 'whoosh' | 'pop' | 'riser' | 'none';
  overlayGifUrl?: string;
  /** Sin voz sincronizada: no genera subtítulos para esta escena (p. ej. la tarjeta ya lleva el texto). */
  hideSubtitles?: boolean;
}

import type { CharacterOverlaySpec } from './character-layer.js';

export interface ExportProjectPayload {
  projectId?: string;
  title: string;
  aspectRatio: AspectRatioId;
  subtitleStyle: SubtitleStyleId;
  renderMode?: RenderModeId;
  scriptSource: 'm2_ai' | 'user_edited' | 'template' | 'empty';
  aiPrompt?: string;
  ctaText?: string;
  watermarkEnabled?: boolean;
  watermarkHandle?: string;
  watermarkPosition?: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';
  /** Barra de progreso fina arriba (opcional, apagada por defecto en /v1/render/export). */
  progressBar?: boolean;
  styleAnchor?: string;
  voiceAudioUrl?: string;
  voiceWords?: Array<{ w: string; start: number; end: number }>;
  musicAudioUrl?: string;
  musicVolume?: number; // 0.05 to 0.35 (clean low background under voice)
  fps?: 30 | 60;
  preset?: 'medium' | 'veryfast';
  /** Personaje(s) ya decididos por el Gateway (rutas de PNG absolutas). */
  characterOverlays?: CharacterOverlaySpec[];
  /** Mezcla decidida por el Productor (ya validada en la ruta). */
  audioMix?: { loudnessTarget?: number; musicDuckDb?: number };
  /** 'social_pro' = encuadre vertical nativo (cover) en el render local. Ausente = como siempre. */
  finishPreset?: 'social_pro';
  /** Vertical sin el acabado para redes: los clips horizontales llenan la pantalla en lugar de quedar pequeños entre franjas borrosas. */
  fillFrame?: boolean;
  scenes: ExportSceneInput[];
}

export interface WatermarkValidationResult {
  valid: boolean;
  sanitized: string;
  error?: string;
}

export interface ExportValidationResult {
  valid: boolean;
  totalDurationSec: number;
  sanitizedWatermark: string;
  errors: string[];
}

const SECRET_TOKEN_PATTERNS: RegExp[] = [
  /^sk[-_]/i,
  /^gsk_/i,
  /^AIza[0-9A-Za-z_-]{10,}/,
  /^hf_[0-9A-Za-z]{8,}/i,
  /^nvapi-/i,
  /^fal_/i,
  /^afk_/i,
  /^vf_(live|dev|test|pro)_/i,
  /^xai-/i,
  /^Bearer\s+/i,
  /^[A-Fa-f0-9]{24,}$/,
  /^[A-Za-z0-9+/=_-]{28,}$/,
];

const BANNED_FILLER_PATTERNS: RegExp[] = [
  /3\s+claves\s+reales/i,
  /nadie\s+te\s+muestra\s+esto/i,
  /lo\s+que\s+casi\s+nadie\s+nota/i,
  /demo\s+instant[aá]neo/i,
  /motor\s+procedural\s+2\.5d/i,
  /lorem\s+ipsum/i,
];

const PROMPT_LEAK_PATTERNS: RegExp[] = [
  /responde\s+solo\s+json/i,
  /eres\s+un\s+(arquitecto|analista|estratega|experto)/i,
  /instrucci[oó]n\s+para\s+la\s+ia/i,
  /system\s*prompt\s*:/i,
];

export function sanitizeWatermarkHandle(
  rawHandle: string | undefined,
  enabled: boolean | undefined
): WatermarkValidationResult {
  if (!enabled) {
    return { valid: true, sanitized: '' };
  }
  const trimmed = String(rawHandle || '').trim();
  if (!trimmed) {
    return { valid: true, sanitized: '' };
  }
  const withoutAt = trimmed.replace(/^@+/, '');
  for (const rx of SECRET_TOKEN_PATTERNS) {
    if (rx.test(trimmed) || rx.test(withoutAt)) {
      return {
        valid: false,
        sanitized: '',
        error:
          'Marca de agua bloqueada: detectado formato de API key o token. Ingresa un @usuario real (ej. @tu_canal) o desactiva la marca de agua.',
      };
    }
  }
  if (!/^[a-zA-Z0-9._-]{2,30}$/.test(withoutAt)) {
    return {
      valid: false,
      sanitized: '',
      error:
        'Marca de agua inválida. Usa solo letras, números, puntos o guiones bajos (2–30 caracteres, ej. @tu_usuario).',
    };
  }
  return { valid: true, sanitized: `@${withoutAt}` };
}

export function isBannedFillerText(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return BANNED_FILLER_PATTERNS.some((rx) => rx.test(clean));
}

export function hasPromptLeak(text: string, aiPrompt?: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  if (PROMPT_LEAK_PATTERNS.some((rx) => rx.test(clean))) return true;
  const normalizedPrompt = String(aiPrompt || '').trim().toLowerCase();
  if (normalizedPrompt.length >= 24 && clean.toLowerCase().includes(normalizedPrompt)) {
    return true;
  }
  return false;
}

export function validateExportProject(
  payload: Partial<ExportProjectPayload>,
  maxDurationSec = MAX_EXPORT_DURATION_SEC
): ExportValidationResult {
  const errors: string[] = [];
  const cap = Math.min(MAX_EXPORT_DURATION_SEC, Math.max(5, Number(maxDurationSec) || MAX_EXPORT_DURATION_SEC));

  if (!payload || typeof payload !== 'object') {
    return { valid: false, totalDurationSec: 0, sanitizedWatermark: '', errors: ['Proyecto vacío.'] };
  }

  if (payload.scriptSource === 'template' || payload.scriptSource === 'empty') {
    errors.push('Genera un guion real con Motor 2 (IA) antes de exportar. No se permiten plantillas de relleno.');
  }

  const scenes = Array.isArray(payload.scenes) ? payload.scenes : [];
  if (scenes.length === 0) {
    errors.push('Añade al menos una escena con guion y recurso visual antes de exportar.');
  }

  const wmCheck = sanitizeWatermarkHandle(payload.watermarkHandle, payload.watermarkEnabled);
  if (!wmCheck.valid && wmCheck.error) {
    errors.push(wmCheck.error);
  }

  let totalDurationSec = 0;
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    const num = i + 1;
    const dur = Number(s?.durationSec) || 0;
    if (dur <= 0 || dur > 60) {
      errors.push(`Escena ${num}: duración inválida (${dur}s). Debe estar entre 0.5s y 60s.`);
    }
    totalDurationSec += Math.max(0, dur);

    const narration = String(s?.narration || '').trim();
    const screenText = String(s?.screenText || '').trim();
    if (!narration) {
      errors.push(`Escena ${num}: falta el texto de locución/guion real.`);
    }
    if (isBannedFillerText(narration) || isBannedFillerText(screenText)) {
      errors.push(`Escena ${num}: contiene texto de plantilla genérica prohibido. Regenera con Motor 2 (IA).`);
    }
    if (hasPromptLeak(narration, payload.aiPrompt) || hasPromptLeak(screenText, payload.aiPrompt)) {
      errors.push(`Escena ${num}: se detectó una instrucción interna de IA en el texto en pantalla/subtítulos.`);
    }

    const mediaUrl = String(s?.mediaUrl || '').trim();
    if (!mediaUrl || /demo_scene_|procedural_grid/i.test(mediaUrl)) {
      errors.push(`Escena ${num}: falta una imagen o clip real (Video IA, Stock M3 o archivo propio).`);
    }
  }

  if (totalDurationSec > cap) {
    errors.push(
      `La duración total (${Math.round(totalDurationSec)}s) supera el máximo permitido de exportación (${cap}s / 5 minutos). Recorta escenas antes de exportar.`
    );
  }

  return {
    valid: errors.length === 0,
    totalDurationSec: Number(totalDurationSec.toFixed(2)),
    sanitizedWatermark: wmCheck.sanitized,
    errors,
  };
}
