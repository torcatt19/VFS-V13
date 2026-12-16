import type {
  CopilotQuickActionId,
  StudioProject,
  StudioScene,
  ValidationIssue,
  ValidationResult,
} from './types.ts';

export const MAX_EXPORT_DURATION_SEC = 300;

const FORBIDDEN_FILLER_PATTERNS: RegExp[] = [
  /3\s+claves\s+reales/i,
  /nadie\s+te\s+muestra\s+esto\s+sobre/i,
  /lorem\s+ipsum/i,
  /plantilla\s+de\s+relleno/i,
  /texto\s+gen[eé]rico\s+de\s+ejemplo/i,
];

const SECRET_TOKEN_PATTERNS: RegExp[] = [
  /\bsk[_-][a-zA-Z0-9_-]{8,}/i,
  /\bgsk_[a-zA-Z0-9_-]{8,}/i,
  /\bhf_[a-zA-Z0-9_-]{8,}/i,
  /\bnvapi-[a-zA-Z0-9_-]{8,}/i,
  /\bAIza[0-9A-Za-z_-]{16,}/,
  /\bBearer\s+[A-Za-z0-9._-]{10,}/i,
  /\bvf_(?:live|dev|key)_[a-zA-Z0-9_-]{6,}/i,
  /^[a-f0-9]{24,}$/i,
];

const ES_TO_EN_VISUAL_DICT: Record<string, string> = {
  tokio: 'tokyo',
  noche: 'night',
  neon: 'neon',
  neón: 'neon',
  ciudad: 'city',
  calle: 'street',
  callejón: 'alley',
  callejon: 'alley',
  lluvia: 'rain',
  oscuro: 'dark',
  oscura: 'dark',
  escritorio: 'desk',
  estudio: 'studio',
  creador: 'creator',
  edición: 'editing',
  edicion: 'editing',
  video: 'video',
  cámara: 'camera',
  camara: 'camera',
  dinero: 'money',
  finanzas: 'finance',
  bóveda: 'vault',
  boveda: 'vault',
  oro: 'gold',
  banco: 'bank',
  misterio: 'mystery',
  terror: 'horror',
  bosque: 'forest',
  niebla: 'fog',
  anime: 'anime',
  cyberpunk: 'cyberpunk',
  gaming: 'gaming',
  computadora: 'computer',
  pantalla: 'screen',
  noticias: 'news',
  micrófono: 'microphone',
  microfono: 'microphone',
  persona: 'person',
  retrato: 'portrait',
  corriendo: 'running',
  auto: 'car',
  coche: 'car',
  espacio: 'space',
  fuego: 'fire',
  mar: 'ocean',
  montaña: 'mountain',
  montana: 'mountain',
  reloj: 'clock',
  tiempo: 'time',
  gráfico: 'chart',
  grafico: 'chart',
  oficina: 'office',
  luces: 'lights',
  sombras: 'shadows',
};

const STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'en', 'con', 'por', 'para',
  'que', 'como', 'muy', 'mas', 'más', 'pero', 'sobre', 'entre', 'hacia', 'desde', 'estilo', 'escena',
  'plano', 'toma', 'video', 'imagen', 'foto', 'the', 'and', 'with', 'for', 'from', 'into', 'shot',
]);

export function computeTotalDuration(scenes: Pick<StudioScene, 'durationSec'>[]): number {
  const sum = scenes.reduce((acc, s) => acc + (Number.isFinite(s.durationSec) ? Math.max(0, s.durationSec) : 0), 0);
  return Math.round(sum * 10) / 10;
}

export function formatTimecode(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function isSecretLikeToken(raw: string): boolean {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return false;
  return SECRET_TOKEN_PATTERNS.some((rx) => rx.test(trimmed));
}

export function sanitizeWatermarkHandle(raw: string): {
  valid: boolean;
  sanitized: string;
  error?: string;
} {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { valid: true, sanitized: '' };
  }
  if (isSecretLikeToken(trimmed)) {
    return {
      valid: false,
      sanitized: '',
      error: 'Bloqueado: la marca de agua no puede contener tokens ni API keys (usa un @usuario real).',
    };
  }
  const normalized = trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
  if (!/^@[a-zA-Z0-9._-]{2,30}$/.test(normalized)) {
    return {
      valid: false,
      sanitized: '',
      error: 'Usa un formato válido tipo @tuusuario (2 a 30 caracteres, sin espacios).',
    };
  }
  return { valid: true, sanitized: normalized };
}

export function containsFillerText(text: string): boolean {
  const value = String(text || '').trim();
  if (!value) return false;
  return FORBIDDEN_FILLER_PATTERNS.some((rx) => rx.test(value));
}

export function buildSmartStockQuery(spanishOrMixedInput: string): string {
  const cleaned = String(spanishOrMixedInput || '')
    .toLowerCase()
    .replace(/[^a-z0-9áéíóúñü\s]/gi, ' ')
    .split(/\s+/)
    .filter(Boolean);

  const translated: string[] = [];
  for (const token of cleaned) {
    if (STOPWORDS.has(token)) continue;
    const mapped = ES_TO_EN_VISUAL_DICT[token] ?? token.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (mapped.length < 2) continue;
    if (!translated.includes(mapped)) {
      translated.push(mapped);
    }
    if (translated.length === 3) break;
  }

  return translated.length > 0 ? translated.join(' ') : 'cinematic creator studio';
}

export function appendVisualStyleAnchor(scenePrompt: string, styleAnchorPrompt: string): string {
  const base = String(scenePrompt || '').trim();
  const anchor = String(styleAnchorPrompt || '').trim();
  if (!anchor) return base;
  if (!base) return anchor;
  if (base.toLowerCase().includes(anchor.toLowerCase().slice(0, 24))) {
    return base;
  }
  return `${base}. Visual style anchor: ${anchor}`;
}

export function validateProjectForExport(project: StudioProject): ValidationResult {
  const issues: ValidationIssue[] = [];
  const totalDurationSec = computeTotalDuration(project.scenes);

  if (project.scriptSource === 'none') {
    issues.push({
      code: 'SCRIPT_NOT_GENERATED',
      field: 'scriptSource',
      message: 'Genera primero un guion real con el motor M2 o edita las escenas antes de exportar.',
    });
  }

  if (project.scenes.length === 0) {
    issues.push({
      code: 'NO_SCENES',
      field: 'scenes',
      message: 'Agrega al menos una escena con guion y recurso visual antes de renderizar.',
    });
  }

  if (totalDurationSec <= 0) {
    issues.push({
      code: 'DURATION_ZERO',
      field: 'duration',
      message: 'La duración total del proyecto debe ser mayor a 0 segundos.',
    });
  } else if (totalDurationSec > MAX_EXPORT_DURATION_SEC) {
    issues.push({
      code: 'DURATION_EXCEEDED',
      field: 'duration',
      message: `La exportación tiene un límite estricto de 5 minutos (300s). Tu proyecto dura ${formatTimecode(totalDurationSec)}.`,
    });
  }

  const normalizedAiInstruction = project.aiInstruction.trim().toLowerCase();

  project.scenes.forEach((scene, idx) => {
    const label = `Escena ${idx + 1}`;
    const narration = scene.narration.trim();
    if (narration.length < 4) {
      issues.push({
        code: 'SCENE_EMPTY_NARRATION',
        field: `scenes.${idx}.narration`,
        message: `${label} no tiene narración ni subtítulos reales.`,
      });
    } else if (containsFillerText(narration)) {
      issues.push({
        code: 'SCENE_FILLER_TEXT',
        field: `scenes.${idx}.narration`,
        message: `${label} contiene texto genérico de relleno prohibido.`,
      });
    }

    if (
      normalizedAiInstruction.length >= 16 &&
      narration.toLowerCase().includes(normalizedAiInstruction)
    ) {
      issues.push({
        code: 'PROMPT_LEAK_IN_SUBTITLE',
        field: `scenes.${idx}.narration`,
        message: `${label} contiene texto de la Instrucción para la IA. Separa las indicaciones internas de los subtítulos.`,
      });
    }

    const mediaUrl = scene.mediaUrl.trim();
    if (!mediaUrl || /purple-grid|placeholder-grid|data:image\/svg\+xml.*grid/i.test(mediaUrl)) {
      issues.push({
        code: 'SCENE_MISSING_MEDIA',
        field: `scenes.${idx}.mediaUrl`,
        message: `${label} no tiene un recurso visual real asignado (sin fondos de cuadrícula por defecto).`,
      });
    }
  });

  if (
    normalizedAiInstruction.length >= 16 &&
    project.ctaScreenText.trim().toLowerCase() === normalizedAiInstruction
  ) {
    issues.push({
      code: 'PROMPT_LEAK_IN_CTA',
      field: 'ctaScreenText',
      message: 'El CTA en pantalla coincide con la Instrucción para la IA. Usa un llamado a la acción real.',
    });
  }

  if (project.watermark.enabled) {
    const wm = sanitizeWatermarkHandle(project.watermark.handle);
    if (!wm.valid || !wm.sanitized) {
      issues.push({
        code: 'INVALID_WATERMARK',
        field: 'watermark.handle',
        message: wm.error || 'Ingresa un @usuario válido o desactiva la marca de agua.',
      });
    }
  }

  return {
    ok: issues.length === 0,
    totalDurationSec,
    maxDurationSec: MAX_EXPORT_DURATION_SEC,
    issues,
  };
}

export function applyCopilotQuickEdit(
  project: StudioProject,
  action: CopilotQuickActionId,
  availableStyleIds: string[] = ['cine_35mm', 'anime_90s', 'minimal_tech', 'analog_horror', 'editorial_doc']
): { project: StudioProject; summary: string } {
  if (action === 'shorten_intro') {
    const scenes = project.scenes.map((scene, idx) =>
      idx === 0
        ? {
            ...scene,
            durationSec: Math.max(2, Math.min(2.5, scene.durationSec - 1.5)),
            motion: 'zoom_in' as const,
          }
        : scene
    );
    return {
      project: { ...project, scenes, scriptSource: project.scriptSource === 'none' ? 'manual_edited' : project.scriptSource },
      summary: 'Intro recortada a golpe inmediato (máx. 2.5s) con zoom de entrada para retención.',
    };
  }

  if (action === 'faster_pace') {
    const scenes = project.scenes.map((scene, idx) => ({
      ...scene,
      durationSec: idx === 0 ? 2.2 : idx % 2 === 0 ? 2.8 : 2.5,
      motion: (idx % 2 === 0 ? 'zoom_in' : 'pan_right') as StudioScene['motion'],
    }));
    return {
      project: { ...project, scenes },
      summary: 'Ritmo ajustado a cortes dinámicos de 2.2s–2.8s estilo YouTuber en todas las escenas.',
    };
  }

  if (action === 'change_style') {
    const idx = Math.max(0, availableStyleIds.indexOf(project.styleAnchorId));
    const nextStyleId = availableStyleIds[(idx + 1) % availableStyleIds.length];
    return {
      project: { ...project, styleAnchorId: nextStyleId },
      summary: `Ancla de estilo visual actualizada a "${nextStyleId}" para mantener coherencia en todas las escenas.`,
    };
  }

  if (action === 'stronger_hook') {
    const scenes = project.scenes.map((scene, idx) => {
      if (idx !== 0) return scene;
      const cleanNarration = scene.narration.replace(/^[¡!¿?\s]+/, '');
      const boosted = cleanNarration.startsWith('Detén')
        ? cleanNarration
        : `Detén el scroll: ${cleanNarration.charAt(0).toLowerCase()}${cleanNarration.slice(1)}`;
      return {
        ...scene,
        narration: boosted,
        sfxTag: 'boom',
      };
    });
    return {
      project: { ...project, scenes, scriptSource: project.scriptSource === 'none' ? 'manual_edited' : project.scriptSource },
      summary: 'Gancho inicial reforzado con apertura de choque y acento SFX en el primer corte.',
    };
  }

  // add_sfx_cuts
  const sfxCycle = ['boom', 'whoosh', 'pop', 'riser'];
  const scenes = project.scenes.map((scene, idx) => ({
    ...scene,
    sfxTag: sfxCycle[idx % sfxCycle.length],
  }));
  return {
    project: {
      ...project,
      audio: { ...project.audio, autoSfxOnCuts: true },
      scenes,
    },
    summary: 'Efectos SFX automáticos (boom, whoosh, pop, riser) aplicados a cada transición de escena.',
  };
}
