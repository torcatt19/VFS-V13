// Lógica pura de la vía fácil «Crear mi vídeo» (sin React ni red), para poder probarla.
import { qcSummary } from './enginesView.ts';
import type { AgentNoteView, DirectorHealthItem, SingleJobView, SubtitleChoiceView, VoiceChoiceView } from './enginesClient.ts';

export const AGENT_LABELS: Record<AgentNoteView['agent'], { name: string; icon: string }> = {
  guionista: { name: 'Guionista', icon: '✍️' },
  director: { name: 'Director visual', icon: '🎬' },
  productor: { name: 'Productor', icon: '🎛️' },
  calidad: { name: 'Control de calidad', icon: '🔎' },
};

export type NextStep = { kind: 'wait' } | { kind: 'done'; flagged: boolean } | { kind: 'retry'; reason: string } | { kind: 'giveup'; reason: string };

/** QC marcado = el control automático encontró algo (clip negro, vacío o congelado). */
export function qcFlagged(qc: unknown): boolean {
  const flags = qc && typeof qc === 'object' ? (qc as { flags?: unknown }).flags : undefined;
  return Array.isArray(flags) && flags.length > 0;
}

/** Decide qué hacer con el estado de un trabajo: esperar, aceptar, reintentar con una ruta más segura o rendirse. */
export function nextStep(job: Pick<SingleJobView, 'status' | 'error' | 'qc'> | null, attempt: number, maxAttempts: number): NextStep {
  if (!job || (job.status !== 'completed' && job.status !== 'failed' && job.status !== 'cancelled')) return { kind: 'wait' };
  if (job.status === 'cancelled') return { kind: 'giveup', reason: 'Producción cancelada.' };
  if (job.status === 'failed') {
    return attempt < maxAttempts ? { kind: 'retry', reason: String(job.error || 'fallo sin detalle').slice(0, 160) } : { kind: 'giveup', reason: String(job.error || 'fallo sin detalle').slice(0, 200) };
  }
  if (qcFlagged(job.qc) && attempt < maxAttempts) return { kind: 'retry', reason: qcSummary(job.qc) };
  return { kind: 'done', flagged: qcFlagged(job.qc) };
}

export function canCreateEasy(text: string, purpose: string | null, online: boolean): { ok: boolean; reason: string } {
  if (!online) return { ok: false, reason: 'Enciende el Gateway para poder crear.' };
  const t = text.trim();
  if (t.length < 20) return { ok: false, reason: 'Escribe al menos una o dos frases de lo que quieres decir en el vídeo.' };
  if (/\[[^\]]{1,80}\]/.test(t)) return { ok: false, reason: 'Tu texto todavía tiene partes entre corchetes [así]. Reemplázalas por lo tuyo.' };
  if (t.length > 2400) return { ok: false, reason: 'El texto es muy largo (máximo 2400 caracteres, unos 3 minutos).' };
  if (!purpose) return { ok: false, reason: 'Elige para qué es el vídeo.' };
  return { ok: true, reason: '' };
}

/** Frase honesta sobre lo que se logró, sin prometer más de lo que hay. */
export function easyHeadline(sources: Array<{ used: string }> | undefined, attempt: number): string {
  const s = sources ?? [];
  const n = (u: string) => s.filter((x) => x.used === u).length;
  const parts: string[] = [];
  if (n('ai')) parts.push(`${n('ai')} clip${n('ai') === 1 ? '' : 's'} de vídeo generado por IA`);
  if (n('ai_image')) parts.push(`${n('ai_image')} imagen${n('ai_image') === 1 ? '' : 'es'} IA con movimiento`);
  const st = n('stock_video') + n('stock_photo');
  if (st) parts.push(`${st} ${st === 1 ? 'escena real' : 'escenas reales'} de archivo`);
  if (n('animation')) parts.push(`${n('animation')} ${n('animation') === 1 ? 'animación' : 'animaciones'} de palitos`);
  if (n('text')) parts.push(`${n('text')} tarjeta${n('text') === 1 ? '' : 's'} animada${n('text') === 1 ? '' : 's'} con texto`);
  const base = parts.length ? `Hecho con ${parts.join(', ')}.` : 'Vídeo listo.';
  return attempt > 1 ? `${base} Salió en el intento ${attempt} con una ruta más segura.` : base;
}

export const STATUS_LABEL: Record<DirectorHealthItem['status'], { text: string; dot: string }> = {
  ok: { text: 'Listo', dot: '🟢' },
  warn: { text: 'Limitado', dot: '🟡' },
  off: { text: 'Sin conectar', dot: '🔴' },
};

/** Une los textos de las escenas en un guion; cada escena termina en puntuación para que se vuelva a dividir igual. */
export function joinSceneTexts(texts: string[]): string {
  return texts.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean).map((t) => (/[.!?…]$/.test(t) ? t : `${t}.`)).join(' ');
}

/** «Otra toma»: sube 1 (máx. 5) la variante de la escena `i`; las demás no cambian. */
export function bumpVariant(variants: number[], i: number, length: number): number[] {
  const base = variants.length === length ? variants.slice() : Array.from({ length }, () => 0);
  base[i] = Math.min(5, (base[i] || 0) + 1);
  return base;
}

/** Las variantes solo valen si el número de escenas no cambió al editar el texto. */
export function variantsFor(variants: number[], sceneCount: number): number[] | undefined {
  return variants.length === sceneCount && variants.some((v) => v > 0) ? variants : undefined;
}

// ── Mi marca (guardada en este navegador; no hay logo ni colores: el montaje aún no los admite) ─────────────────
export interface BrandProfile { handle: string; cta: string; subtitleStyle: SubtitleChoiceView; voice: VoiceChoiceView }
export const EMPTY_BRAND: BrandProfile = { handle: '', cta: '', subtitleStyle: 'auto', voice: 'auto' };
export const BRAND_KEY = 'vf_brand';

export function parseBrand(raw: string | null | undefined): BrandProfile {
  if (!raw) return { ...EMPTY_BRAND };
  try {
    const o = JSON.parse(raw) as Partial<BrandProfile>;
    const subs: SubtitleChoiceView[] = ['auto', 'hormozi', 'minimalist', 'gaming', 'cinema'];
    const voices: VoiceChoiceView[] = ['auto', 'femenina', 'masculina'];
    return {
      handle: typeof o.handle === 'string' ? o.handle.replace(/\s/g, '').slice(0, 40) : '',
      cta: typeof o.cta === 'string' ? o.cta.slice(0, 80) : '',
      subtitleStyle: subs.includes(o.subtitleStyle as SubtitleChoiceView) ? (o.subtitleStyle as SubtitleChoiceView) : 'auto',
      voice: voices.includes(o.voice as VoiceChoiceView) ? (o.voice as VoiceChoiceView) : 'auto',
    };
  } catch {
    return { ...EMPTY_BRAND };
  }
}

export function brandToRequestFields(b: BrandProfile): { handle?: string; cta?: string; subtitleStyle: SubtitleChoiceView; voice: VoiceChoiceView } {
  return { ...(b.handle ? { handle: b.handle } : {}), ...(b.cta.trim() ? { cta: b.cta.trim() } : {}), subtitleStyle: b.subtitleStyle, voice: b.voice };
}
