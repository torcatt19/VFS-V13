// «Con instrucciones»: la persona explica el vídeo (qué se dice, qué se ve, tono, final) y revisa cómo lo entendió VFS antes de crearlo.
import type { DirectorRequest } from './enginesClient.ts';

export type BriefSource = 'auto' | 'real' | 'ia' | 'imagen_ia' | 'texto';
export interface BriefScene { say: string; show: string; queries?: string[]; prompt?: string; source: BriefSource }
export interface VideoBrief {
  title: string;
  purpose: 'viral' | 'venta' | 'educar' | 'historia';
  platform?: 'vertical' | 'horizontal';
  durationSec?: number;
  voice?: 'femenina' | 'masculina';
  subtitleStyle?: 'hormozi' | 'minimalist' | 'gaming' | 'cinema';
  visualMood?: 'neon_cyber' | 'cinematic' | 'warm_film' | 'dark_moody';
  withMusic?: boolean;
  withVoice?: boolean;
  cta?: string;
  direction?: string;
  scenes: BriefScene[];
  notes: string[];
  source: 'ia' | 'reglas';
}
export const MAX_BRIEF_CHARS = 6000;
export const SOURCE_LABELS: Record<BriefSource, string> = { auto: 'La mejor que encuentre', real: 'Vídeo real', ia: 'Vídeo con IA', imagen_ia: 'Imagen con IA', texto: 'Solo texto' };

/** Lo guardado en el navegador puede ser de otra versión: si no encaja, se vuelve a entender. */
export function parseStoredBrief(raw: unknown): VideoBrief | null {
  const b = raw as VideoBrief | null;
  if (!b || typeof b !== 'object' || !Array.isArray(b.scenes) || !b.scenes.length) return null;
  if (!b.scenes.every((s) => s && typeof s.say === 'string' && typeof s.show === 'string' && s.source in SOURCE_LABELS)) return null;
  return { ...b, notes: Array.isArray(b.notes) ? b.notes.filter((n) => typeof n === 'string') : [] };
}

/** Cambia una escena. Si se cambia lo que se ve, su traducción anterior ya no vale: la Gateway hace otra. */
export function editScene(brief: VideoBrief, i: number, patch: Partial<Pick<BriefScene, 'say' | 'show' | 'source'>>): VideoBrief {
  return pruneNotes({
    ...brief,
    scenes: brief.scenes.map((s, k) => {
      if (k !== i) return s;
      const next = { ...s, ...patch };
      if (patch.show !== undefined && patch.show !== s.show) { delete next.queries; delete next.prompt; }
      return next;
    }),
  });
}
export const removeScene = (brief: VideoBrief, i: number): VideoBrief => pruneNotes({ ...brief, scenes: brief.scenes.filter((_, k) => k !== i) });
/** El aviso de promesas inventadas se va cuando la persona ya las quitó. */
function pruneNotes(b: VideoBrief): VideoBrief {
  const all = b.scenes.map((s) => s.say).join(' ').toLowerCase();
  return { ...b, notes: b.notes.filter((n) => !n.startsWith('Sin imagen propia') && (!n.startsWith('Esto no estaba') || (n.match(/«[^»]+»/g) ?? []).some((q) => all.includes(q.slice(1, -1).toLowerCase())))) };
}
/** Una o dos palabras no dan para una toma: esa escena comparte la imagen de al lado. */
export function tooShort(brief: VideoBrief, i: number): boolean {
  const n = brief.scenes[i].say.split(/\s+/).filter(Boolean).length;
  return brief.scenes.length > 1 && n > 0 && n < 3;
}
export const addScene = (brief: VideoBrief): VideoBrief => ({ ...brief, scenes: [...brief.scenes, { say: '', show: '', source: 'auto' }] });

const said = (brief: VideoBrief): string[] => brief.scenes.map((s) => s.say.trim()).filter(Boolean);
export const briefSeconds = (brief: VideoBrief): number => Math.round(said(brief).join(' ').split(/\s+/).filter(Boolean).length / 2.4);
export function briefReady(brief: VideoBrief | null): boolean {
  return Boolean(brief && said(brief).join(' ').length >= 20);
}

/** Lo que pidió la persona manda sobre los ajustes guardados; lo que no mencionó, no se toca. */
export function applyBrief<T extends DirectorRequest>(req: T, brief: VideoBrief): T {
  const studio = { ...((req as { studio?: Record<string, unknown> }).studio ?? {}) };
  if (brief.voice) { delete studio.voiceId; delete studio.voiceProvider; }
  if (brief.direction) studio.direction = [brief.direction, studio.direction].filter(Boolean).join('. ').slice(0, 500);
  return {
    ...req,
    text: said(brief).join(' '),
    briefScenes: brief.scenes.filter((s) => s.say.trim()),
    sceneOverrides: undefined,
    variants: undefined,
    ...(brief.voice ? { voice: brief.voice } : {}),
    ...(brief.subtitleStyle ? { subtitleStyle: brief.subtitleStyle } : {}),
    ...(brief.visualMood ? { visualMood: brief.visualMood } : {}),
    ...(brief.withMusic !== undefined ? { withMusic: brief.withMusic } : {}),
    ...(brief.withVoice !== undefined ? { withVoice: brief.withVoice } : {}),
    ...(brief.cta ? { cta: brief.cta } : {}),
    ...(Object.keys(studio).length ? { studio } : {}),
  } as T;
}

/** Resumen corto de los ajustes que entendió, para que la persona vea de un vistazo si acertó. */
export function briefSummary(b: VideoBrief): string[] {
  return [
    `${b.scenes.length} ${b.scenes.length === 1 ? 'escena' : 'escenas'} · unos ${briefSeconds(b)} s`,
    b.platform ? (b.platform === 'vertical' ? 'Vertical' : 'Horizontal') : '',
    b.voice ? `Voz ${b.voice}` : '',
    b.withVoice === false ? 'Sin voz' : '',
    b.withMusic === false ? 'Sin música' : '',
    b.cta ? `Texto final: «${b.cta}»` : '',
    b.direction ? `Tono: ${b.direction.replace(/^tono[:\s]+/i, '')}` : '',
  ].filter(Boolean);
}
