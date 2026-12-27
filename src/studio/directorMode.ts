// Modo director: lógica pura de «Crear vídeo con el equipo», de los archivos del Gateway y del medidor de cupos.
import type { DirectorRequest } from './enginesClient.ts';
import type { StudioProject } from './types.ts';
import { MAX_BRIEF_CHARS, parseStoredBrief, type VideoBrief } from './videoBrief.ts';

export type BriefKind = 'idea' | 'script' | 'brief';
export interface DirectorBriefDraft { kind: BriefKind; text: string; /** Instrucciones ya entendidas (solo con «brief»). */ brief?: VideoBrief }
export const BRIEF_KEY = 'vf_director_mode_brief';

export function parseBriefDraft(raw: string | null | undefined): DirectorBriefDraft {
  try {
    const o = JSON.parse(raw || 'null') as Partial<DirectorBriefDraft> | null;
    if (o && typeof o.text === 'string' && o.kind === 'brief') {
      const brief = parseStoredBrief(o.brief);
      return { kind: 'brief', text: o.text.slice(0, MAX_BRIEF_CHARS), ...(brief ? { brief } : {}) };
    }
    if (o && typeof o.text === 'string') return { kind: o.kind === 'script' ? 'script' : 'idea', text: o.text.slice(0, 12_000) };
  } catch { /* borrador ilegible */ }
  return { kind: 'idea', text: '' };
}

export function purposeForCategory(category: string): 'historia' | 'educar' | 'viral' {
  return /storytelling|terror/.test(category) ? 'historia' : /tutorial/.test(category) ? 'educar' : 'viral';
}

const TONES: Record<string, string> = { cinematico: 'cinematográfico', documental: 'documental directo', suspenso: 'de suspenso y misterio', energico: 'enérgico', ejecutivo: 'ejecutivo, con datos' };
/** La idea con el tono elegido, para el guionista. */
export function ideaWithTone(idea: string, project: Pick<StudioProject, 'scriptTone' | 'hookIntensity'>): string {
  const tone = TONES[project.scriptTone || ''];
  const extra = [tone ? `Tono ${tone}` : '', project.hookIntensity === 'extreme' ? 'Gancho muy fuerte en la primera frase' : ''].filter(Boolean).join('. ');
  return extra ? `${idea.trim()}\n(${extra}.)` : idea.trim();
}

/** Textos de relleno que trae el proyecto de ejemplo: no deben salir impresos en el vídeo de la persona. */
export function ownText(value: string | undefined, samples: string[]): string | undefined {
  const v = (value || '').trim();
  return v && !samples.some((s) => s.trim() === v) ? v : undefined;
}

export interface TeamChoices { useAgents: boolean; socialFinish: boolean; character?: DirectorRequest['character'] }
export type TeamRequest = DirectorRequest & { studio: Record<string, unknown> };
/** Lo mismo que pide el Modo fácil, con los ajustes del proyecto del Modo director. */
export function teamRequest(project: StudioProject, script: string, choices: TeamChoices, samples: { ctas: string[]; handles: string[] }): TeamRequest {
  const cta = ownText(project.ctaScreenText, samples.ctas);
  const handle = project.watermark?.enabled ? ownText(project.watermark.handle, samples.handles) : undefined;
  const music = project.audio?.musicTrackUrl;
  return {
    text: script.trim(),
    purpose: purposeForCategory(project.category),
    platform: project.aspect === '16:9' ? 'horizontal' : 'vertical',
    ...(cta ? { cta } : {}),
    ...(handle ? { handle } : {}),
    subtitleStyle: project.subtitleStyle,
    useAgents: choices.useAgents,
    ...(choices.socialFinish && project.aspect === '9:16' ? { finishPreset: 'social_pro' as const } : {}),
    ...(choices.character ? { character: choices.character } : {}),
    studio: {
      voiceProvider: project.audio?.voiceProvider, voiceId: project.audio?.voiceId,
      // «dark-pulse» es la pista sintética de fábrica: sin otra elección, el Productor busca música real.
      ...(music && music !== 'music://dark-pulse' && /^(https?:\/\/|\/v1\/media\/uploads\/|music:\/\/)/.test(music) ? { musicAudioUrl: music } : {}),
      musicVolume: project.audio?.musicVolume, watermarkPosition: project.watermark?.position,
      direction: [project.customStyleAnchor, project.aiInstruction].filter(Boolean).join('. ').slice(0, 500),
    },
  };
}

/** Ruta de un archivo que vive en el Gateway (necesita la licencia en la cabecera), o null si el navegador puede abrirlo directamente. */
export function gatewayPath(url: string | undefined, baseUrl: string): string | null {
  const u = String(url || '').trim();
  const base = baseUrl.replace(/\/+$/, '');
  const p = u.startsWith('/v1/') ? u : base && u.startsWith(`${base}/v1/`) ? u.slice(base.length) : '';
  return /^\/v1\/(?:media\/uploads\/[A-Za-z0-9._-]+|render\/jobs\/[A-Za-z0-9_-]+\/download)$/.test(p) ? p : null;
}

export interface QuotaView { id: string; label: string; level: 'ok' | 'low' | 'out' | 'unknown'; left?: number; limit?: number; unit?: string; resetAt?: string; approx?: boolean; note: string }
export function quotaShort(q: QuotaView): string {
  if (q.left === undefined) return q.level === 'ok' ? 'sí' : q.level === 'out' ? 'no' : '–';
  return `${q.approx ? '~' : ''}${q.left}`;
}
export function quotaReset(iso: string | undefined, now = Date.now()): string {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t) || t <= now) return '';
  const min = Math.ceil((t - now) / 60_000);
  const at = new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  return `Se renueva a las ${at} (en ${min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`})`;
}
