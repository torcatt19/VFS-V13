import type { SceneStyle } from '../agents/types.js';

export type StyleTransition = 'cut' | 'whip' | 'zoom' | 'fade';
export type StyleMotion = 'zoom_in' | 'zoom_out' | 'pan_right' | 'static';
export type StyleSfx = 'boom' | 'whoosh' | 'pop' | 'riser' | 'none';

const TRANSITIONS: readonly string[] = ['cut', 'whip', 'zoom', 'fade'];
const MOTIONS: readonly string[] = ['zoom_in', 'zoom_out', 'pan_right', 'static'];
const SFXS: readonly string[] = ['boom', 'whoosh', 'pop', 'riser', 'none'];

/** Aplica el estilo decidido por el Productor/Director sobre los valores fijos de siempre. Sin estilo = valores base. */
export function applySceneStyle(
  i: number,
  base: { transition: StyleTransition; motion?: StyleMotion; sfxTag: StyleSfx },
  style?: SceneStyle,
): { transition: StyleTransition; motion?: StyleMotion; sfxTag: StyleSfx; applied: string[] } {
  const out = { transition: base.transition, motion: base.motion, sfxTag: base.sfxTag };
  const applied: string[] = [];
  const n = i + 1;
  if (style && typeof style === 'object') {
    if (style.transition !== undefined) {
      if (TRANSITIONS.includes(style.transition)) {
        out.transition = style.transition;
        applied.push(`escena ${n}: transición ${style.transition}`);
      } else applied.push(`escena ${n}: transición ignorada (valor no válido)`);
    }
    if (style.sfx !== undefined) {
      if (SFXS.includes(style.sfx)) {
        out.sfxTag = style.sfx;
        applied.push(`escena ${n}: sonido ${style.sfx}`);
      } else applied.push(`escena ${n}: sonido ignorado (valor no válido)`);
    }
    if (style.motion !== undefined) {
      if (!MOTIONS.includes(style.motion)) applied.push(`escena ${n}: motion ignorado (valor no válido)`);
      else if (base.motion === undefined) applied.push(`escena ${n}: motion ignorado (la escena no es una imagen)`);
      else {
        out.motion = style.motion;
        applied.push(`escena ${n}: motion ${style.motion}`);
      }
    }
  }
  return { transition: out.transition, ...(out.motion !== undefined ? { motion: out.motion } : {}), sfxTag: out.sfxTag, applied };
}

export interface AudioMix {
  loudnessTarget?: number;
  musicDuckDb?: number;
}

/** Valida la mezcla recibida: loudnessTarget en [−20, −12], musicDuckDb en [−18, 0]; lo que no es número se ignora. */
export function sanitizeAudioMix(raw: unknown): AudioMix | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: AudioMix = {};
  if (typeof r.loudnessTarget === 'number' && Number.isFinite(r.loudnessTarget)) {
    out.loudnessTarget = Math.max(-20, Math.min(-12, r.loudnessTarget));
  }
  if (typeof r.musicDuckDb === 'number' && Number.isFinite(r.musicDuckDb)) {
    out.musicDuckDb = Math.max(-18, Math.min(0, r.musicDuckDb));
  }
  return out;
}
