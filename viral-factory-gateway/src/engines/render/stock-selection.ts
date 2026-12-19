// Selección de stock para la producción local: lista negra de seguridad, relevancia con razones de rechazo, respaldo de «relevancia baja»
// y detección de escenas dibujadas. Lógica pura (sin red). La ruta (`routes/render.ts`) la usa en `tryStock`.
import { buildSmartStockQuery, normalizeVisualTerm } from '../media/query-smart.js';
import { MIN_RELEVANCE, scoreCandidateDetailed, sceneKeywords, unaskedFillerWords, urlSlugWords, type RelevanceCandidate } from './media-relevance.js';

export { MIN_RELEVANCE };

/** Si TODOS los candidatos quedan bajo MIN_RELEVANCE se usa el mejor con al menos esta puntuación (nota «relevancia baja»). */
export const MIN_FALLBACK_RELEVANCE = 20;

/**
 * Lista negra (seguridad, no acabado): títulos/fuentes de conspiración, desinformación o contenido explícito. Se compara sin acentos ni
 * mayúsculas, en español e inglés, y rechaza el recurso sea cual sea su puntuación y su fuente (internet_archive incluida).
 */
const DENYLIST: ReadonlyArray<RegExp> = [
  /\bplandemi/, /\bconspira/, /\bfalsa pandemia/, /\bfake news\b/, /\bbulos?\b/, /\bhoax/, /\billuminati/,
  /\bnuevo orden mundial/, /\bnew world order/, /\bflat earth/, /\btierra plana/, /\bchemtrail/, /\banti[\s-]?vacun/, /\banti[\s-]?vax/,
  /\bqanon/, /\bpropaganda/, /\bnsfw\b/, /\bexplicit/, /\bporn/, /\bxxx\b/, /\berotic/, /\bnude\b/, /\bnaked\b/, /\bdesnud/, /\bsexy\b/, /\bsexual/,
];

/** Devuelve el patrón de la lista negra que coincide con el texto (o undefined). */
export function denylistMatch(text: string | undefined): string | undefined {
  const t = normalizeVisualTerm(String(text || ''));
  if (!t) return undefined;
  for (const re of DENYLIST) {
    const m = re.exec(t);
    if (m) return m[0];
  }
  return undefined;
}

/** Material para montar encima (croma, canal alfa): tal cual en un vídeo se ve como un error. */
const CHROMA = /\b(green|blue) ?screens?\b|\bchroma ?key|\bcroma\b|\bpantallas? (verde|azul)|\balpha channel\b|\bgreenscreen/;
export function chromaMatch(text: string | undefined): string | undefined {
  return CHROMA.exec(normalizeVisualTerm(String(text || '')).replace(/[-_]+/g, ' '))?.[0];
}

export type StockRejectionReason = 'denylist' | 'croma' | 'relevancia' | 'relleno' | 'descarga';
export interface StockRejection {
  id: string;
  title?: string;
  source?: string;
  reason: StockRejectionReason;
  score?: number;
  detail?: string;
}

interface StockItemLike { id: string; type?: string; title?: string; source?: string; downloadUrl?: string }

export interface StockSelection<T> {
  /** Candidatos en el orden en que se probarán (social_pro: de mayor a menor puntuación; sin preset: orden original). */
  ranked: Array<{ item: T; score: number; low?: boolean }>;
  rejections: StockRejection[];
  /** true si todos quedaron bajo MIN_RELEVANCE y `ranked` es el respaldo de «relevancia baja». */
  lowRelevance: boolean;
}

const textOf = (i: StockItemLike, c: RelevanceCandidate): string => [i.title, i.source, ...urlSlugWords(c.url), ...(c.urls ?? []).flatMap((u) => urlSlugWords(u))].filter(Boolean).join(' ');

/**
 * Filtra y ordena los resultados de stock. La lista negra aplica SIEMPRE. Con `socialPro` además se puntúa la relevancia: sobre MIN_RELEVANCE
 * pasan; si ninguno llega, se usa el mejor con >= MIN_FALLBACK_RELEVANCE que no sea relleno (lowRelevance). Cada descarte deja su motivo.
 */
export function selectStock<T extends StockItemLike>(
  items: T[],
  toCandidate: (item: T) => RelevanceCandidate,
  kw: string[],
  aspect: '9:16' | '16:9',
  opts: { socialPro: boolean; rejectedUrls?: Set<string> },
): StockSelection<T> {
  const rejections: StockRejection[] = [];
  const rej = (i: T, reason: StockRejectionReason, extra: Partial<StockRejection> = {}) => rejections.push({ id: i.id, ...(i.title ? { title: i.title } : {}), ...(i.source ? { source: i.source } : {}), reason, ...extra });
  const scored: Array<{ item: T; score: number; filler: boolean; idx: number }> = [];
  items.forEach((item, idx) => {
    if ((item.type !== 'video' && item.type !== 'photo') || !/^https:\/\//i.test(item.downloadUrl || '')) return;
    if (opts.rejectedUrls?.has(item.downloadUrl as string)) return;
    const c = toCandidate(item);
    const hit = denylistMatch(textOf(item, c));
    if (hit) { rej(item, 'denylist', { detail: hit }); return; }
    const chroma = chromaMatch(textOf(item, c));
    if (chroma) { rej(item, 'croma', { detail: chroma }); return; }
    const d = scoreCandidateDetailed(c, kw, aspect);
    scored.push({ item, score: d.score, filler: unaskedFillerWords(c, kw).length > 0, idx });
  });
  if (!opts.socialPro) return { ranked: scored.map((s) => ({ item: s.item, score: s.score })), rejections, lowRelevance: false };

  const good = scored.filter((s) => s.score >= MIN_RELEVANCE);
  for (const s of scored) if (s.score < MIN_RELEVANCE) rej(s.item, s.filler ? 'relleno' : 'relevancia', { score: s.score });
  const byScore = (a: { score: number; idx: number }, b: { score: number; idx: number }) => b.score - a.score || a.idx - b.idx;
  if (good.length) return { ranked: good.sort(byScore).map((s) => ({ item: s.item, score: s.score })), rejections, lowRelevance: false };
  const fallback = scored.filter((s) => !s.filler && s.score >= MIN_FALLBACK_RELEVANCE).sort(byScore);
  return { ranked: fallback.map((s) => ({ item: s.item, score: s.score, low: true })), rejections, lowRelevance: fallback.length > 0 };
}

/** Los 5 primeros motivos de descarte, legibles («título» · motivo · puntuación). Primero lista negra y descargas, después lo demás. */
export function summarizeRejections(rejections: StockRejection[], max = 5): string[] {
  const prio = (r: StockRejection) => (r.reason === 'denylist' || r.reason === 'descarga' ? 0 : 1);
  return rejections.map((r, i) => ({ r, i })).sort((a, b) => prio(a.r) - prio(b.r) || a.i - b.i).map((x) => x.r).slice(0, max).map((r) => `«${String(r.title || r.id).slice(0, 50)}» ${r.reason}${typeof r.score === 'number' ? ` ${r.score}/100` : ''}${r.reason === 'denylist' && r.detail ? ` (${r.detail})` : ''}${r.source ? ` [${r.source}]` : ''}`);
}

/** Consulta del Director (stockQuery / visualPrompt) sin etiquetas `[dibujo:x]` ni corchetes. */
function cleanDirectorQuery(q: string | undefined): string {
  return String(q || '').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Palabras para puntuar la relevancia, en inglés. Con consulta del Director (stockQuery/visualPrompt) mandan sus palabras (y su traducción
 * si query-smart la conoce); sin ella, el texto de la escena pasado ES→EN con query-smart (lo no traducible se conserva: los títulos en
 * español también cuentan). `engineQuery` (lo que se envió al buscador, truncado a 3 palabras) solo vale si no queda nada más.
 */
export function relevanceKeywordsFor(a: { text: string; directorQuery?: string; engineQuery?: string }, max = 8): string[] {
  const dq = normalizeVisualTerm(cleanDirectorQuery(a.directorQuery));
  const out: string[] = [];
  const add = (w: string) => { if (w.length >= 3 && !out.includes(w)) out.push(w); };
  if (dq) {
    for (const w of dq.split(/[\s-]+/).filter(Boolean)) {
      const mapped = buildSmartStockQuery(w);
      if (!mapped.valid || !sceneKeywords(w).length) continue; // palabra vacía o ambigua
      add(w);
      if (mapped.valid && mapped.translated && mapped.translated !== w) mapped.tokens.forEach(add);
    }
    if (out.length) return out.slice(0, max);
  }
  const fromText = sceneKeywords(a.text, undefined, max);
  if (fromText.length) return fromText;
  return sceneKeywords(a.text, a.engineQuery, max);
}

/** ¿La escena es un dibujo (Blender / stickman / tarjeta `[dibujo:x]`)? Encima no se pone el personaje del usuario. */
export function isDrawnScene(spec: { kind?: string; prompt?: string } | undefined, report: { used?: string; credit?: string } | undefined): boolean {
  if (spec?.kind === 'blender' || spec?.kind === 'stickman') return true;
  if (report?.used === 'animation') return true;
  if (/\[dibujo:[a-z_]{3,24}\]/.test(String(spec?.prompt || ''))) return true;
  return /\bblender\b/i.test(String(report?.credit || ''));
}

/**
 * Beats del personaje por escena: las dibujadas (Blender / stickman / tarjeta [dibujo:x]) llevan 'none' (saldrían dos personajes);
 * el resto conserva el beat del estilo. `undefined` si no hay nada que decir (comportamiento anterior).
 */
export function characterBeatsFor(
  specs: Array<{ kind?: string; prompt?: string } | undefined>,
  reports: Array<{ used?: string; credit?: string } | undefined>,
  styleBeats: Array<string | undefined> | undefined,
): { beats: Array<string | undefined> | undefined; drawn: number[] } {
  const drawn: number[] = [];
  specs.forEach((sp, i) => { if (isDrawnScene(sp, reports[i])) drawn.push(i); });
  if (!drawn.length) return { beats: styleBeats, drawn };
  return { beats: specs.map((_, i) => (drawn.includes(i) ? 'none' : styleBeats?.[i])), drawn };
}
