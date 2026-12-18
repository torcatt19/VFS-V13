// Relevancia de un recurso de stock con la frase de su escena (acabado `social_pro`).
// Puntuación 0-100: coincidencia de palabras 60 %, orientación 25 %, resolución 15 %. Sin dependencias de red ni de IA.
import { buildSmartStockQuery, normalizeVisualTerm } from '../media/query-smart.js';

/** Por debajo de esto el recurso se descarta antes de montarlo. */
export const MIN_RELEVANCE = 35;

export interface RelevanceCandidate {
  title?: string;
  tags?: string[];
  alt?: string;
  /** URL principal (se usan las palabras de su ruta: `/video/aerial-view-of-clouds-123/`). */
  url?: string;
  /** URL adicionales (vista previa, descarga, proxy): también aportan palabras de su ruta. */
  urls?: string[];
  width?: number;
  height?: number;
  durationSec?: number;
}

export interface ScoreBreakdown {
  /** 0-100 total. */
  score: number;
  /** Fracción 0-1 de palabras clave halladas (0.5 neutro si el recurso no trae texto). */
  keyword: number;
  orientation: number;
  resolution: number;
  /** true si el recurso no trae ningún texto (título, alt, etiquetas o ruta legible). */
  neutral: boolean;
}

const STOPWORDS_ES = new Set(`
a al algo algun alguna algunas alguno algunos ante antes aqui asi aun aunque cada casi como con contra cual cuales cuando de del desde donde dos e el ella ellas ellos en entre era eran es esa esas ese eso esos esta estaba estan estar este esto estos fue fueron ha hace hacer han hasta hay la las le les lo los mas me mi mis mucho muy ni no nos nosotros nuestro o os otra otras otro otros para pero poco por porque que quien quienes se sea ser si sin sobre solo son su sus tambien tan tanto te tiene tienen todo todos tu tus un una uno unos y ya yo
the a an of in on at to for with from and or is are
`.split(/\s+/).filter(Boolean));

/** Palabras de una ruta o de un nombre de archivo que no describen la imagen. */
const URL_NOISE = new Set(['video', 'videos', 'file', 'files', 'photo', 'photos', 'image', 'images', 'download', 'downloads', 'pexels', 'pixabay', 'coverr', 'mp4', 'webm', 'jpeg', 'jpg', 'png', 'webp', 'large', 'small', 'medium', 'tiny', 'preview', 'thumb', 'thumbnail', 'static', 'free', 'stock', 'https', 'http', 'www', 'assets', 'media', 'upload', 'uploads']);

/**
 * Palabras de relleno genérico del stock (partículas, bokeh, superposiciones, fondos abstractos...). No ilustran la frase de la escena:
 * un recurso que las lleva en su texto queda bajo MIN_RELEVANCE salvo que la propia escena las pida.
 */
export const GENERIC_FILLER_WORDS: readonly string[] = ['particle', 'plexus', 'bokeh', 'overlay', 'background', 'flare', 'abstract', 'loop', 'texture', 'dust', 'glitter', 'sparkle', 'gradient'];
const FILLER_PHRASES: ReadonlyArray<{ re: RegExp; word: string }> = [
  { re: /\blight leaks?\b/, word: 'leak' },
  { re: /\bsmoke overlays?\b/, word: 'overlay' },
];

const tokenize = (raw: string): string[] => normalizeVisualTerm(raw).split(/[\s-]+/).filter(Boolean);
const stem = (w: string): string => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w);

/** Palabras legibles de la ruta de una URL (sin dominio, sin números, sin ruido). */
export function urlSlugWords(url: string | undefined): string[] {
  if (!url || typeof url !== 'string') return [];
  let pathname = url;
  try { pathname = new URL(url).pathname; } catch { pathname = url.split(/[?#]/)[0]; }
  let decoded = pathname;
  try { decoded = decodeURIComponent(pathname); } catch { /* se usa tal cual */ }
  return decoded
    .toLowerCase()
    .split(/[\/\-_.+\s]+/)
    .map((w) => w.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, ''))
    .filter((w) => w.length >= 4 && !URL_NOISE.has(w));
}

/**
 * Palabras clave de la escena: sin palabras vacías del español. Las palabras que `query-smart` sabe traducir pasan a su forma
 * en inglés (los títulos del stock están en inglés). Con `extraQuery` (la consulta ya traducida que se envió al buscador)
 * esas palabras van primero y solo se añaden las del texto que `query-smart` reconoce; sin ella, todas las del texto.
 */
export function sceneKeywords(text: string, extraQuery?: string, max = 8): string[] {
  const out: string[] = [];
  const add = (w: string) => { if (w.length >= 3 && !STOPWORDS_ES.has(w) && !out.includes(w)) out.push(w); };
  const extra = tokenize(extraQuery || '');
  for (const w of extra) add(w);
  for (const w of tokenize(text || '')) {
    if (STOPWORDS_ES.has(w)) continue;
    const mapped = buildSmartStockQuery(w);
    const translated = mapped.valid ? mapped.tokens : [];
    const known = translated.length > 0 && translated.join(' ') !== w;
    if (known) translated.forEach(add);
    else if (!extra.length) add(w);
  }
  return out.slice(0, max);
}

function candidateTokens(c: RelevanceCandidate): Set<string> {
  const toks: string[] = [];
  if (c.title) toks.push(...tokenize(c.title));
  if (c.alt) toks.push(...tokenize(c.alt));
  for (const t of c.tags ?? []) toks.push(...tokenize(String(t)));
  for (const u of [c.url, ...(c.urls ?? [])]) toks.push(...urlSlugWords(u));
  return new Set(toks.filter((t) => t.length >= 2).map(stem));
}

/** Palabras de relleno genérico de un recurso que la escena NO pidió (vacío = no es relleno para esta escena). */
export function unaskedFillerWords(c: RelevanceCandidate, kw: string[]): string[] {
  const tokens = candidateTokens(c);
  if (!tokens.size) return [];
  const asked = new Set(kw.map(stem));
  return fillerHits(c, tokens).filter((f) => !asked.has(f));
}

/** Palabras de relleno genérico presentes en el texto del recurso (singular). */
function fillerHits(c: RelevanceCandidate, tokens: Set<string>): string[] {
  const hits = GENERIC_FILLER_WORDS.map(stem).filter((f) => tokens.has(f));
  const text = [c.title, c.alt, ...(c.tags ?? []), ...[c.url, ...(c.urls ?? [])].flatMap((u) => urlSlugWords(u))].filter(Boolean).join(' ').toLowerCase();
  for (const p of FILLER_PHRASES) if (p.re.test(text) && !hits.includes(p.word)) hits.push(p.word);
  return hits;
}

function keywordFraction(tokens: Set<string>, kw: string[]): number {
  if (!kw.length) return 0;
  let hit = 0;
  for (const raw of kw) {
    const k = stem(raw);
    if (tokens.has(k)) hit += 1;
    else if (k.length >= 4 && [...tokens].some((t) => t.length >= 4 && (t.startsWith(k) || k.startsWith(t)))) hit += 0.6;
  }
  return Math.min(1, hit / kw.length);
}

function orientationFit(width: number | undefined, height: number | undefined, aspect: '9:16' | '16:9'): number {
  if (!(Number(width) > 0) || !(Number(height) > 0)) return 0.4;
  const ratio = Number(width) / Number(height);
  if (aspect === '9:16') return ratio < 0.85 ? 1 : ratio < 1.2 ? 0.4 : 0;
  return ratio > 1.3 ? 1 : ratio > 0.9 ? 0.4 : 0;
}

function resolutionFit(width: number | undefined, height: number | undefined): number {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (!w || !h) return 0.5;
  return Math.min(1, Math.max(w, h) / 1920);
}

/**
 * Puntúa un recurso 0-100. Un recurso SIN texto (ni título, ni alt, ni etiquetas, ni ruta legible) recibe el 50 % neutro del
 * componente de palabras: la última palabra la tiene la visión de la preflight. Un recurso CON texto y sin ninguna palabra en común
 * con la escena nunca supera MIN_RELEVANCE - 1 aunque sea vertical y en alta resolución (una portada bonita no lo hace pertinente).
 */
export function scoreCandidateDetailed(c: RelevanceCandidate, kw: string[], aspect: '9:16' | '16:9'): ScoreBreakdown {
  const tokens = candidateTokens(c);
  const neutral = tokens.size === 0 || kw.length === 0;
  const keyword = neutral ? 0.5 : keywordFraction(tokens, kw);
  const orientation = orientationFit(c.width, c.height, aspect);
  const resolution = resolutionFit(c.width, c.height);
  let score = Math.round(keyword * 60 + orientation * 25 + resolution * 15);
  if (!neutral && keyword === 0) score = Math.min(score, MIN_RELEVANCE - 1);
  // Relleno genérico (partículas, bokeh, overlay...): nunca pertinente, salvo que la escena lo pida con esas mismas palabras.
  if (!neutral) {
    const asked = new Set(kw.map(stem));
    if (fillerHits(c, tokens).some((f) => !asked.has(f))) score = Math.min(score, MIN_RELEVANCE - 1);
  }
  return { score: Math.max(0, Math.min(100, score)), keyword, orientation, resolution, neutral };
}

export function scoreCandidate(c: RelevanceCandidate, kw: string[], aspect: '9:16' | '16:9'): number {
  return scoreCandidateDetailed(c, kw, aspect).score;
}

export interface RankedCandidate<T> { item: T; score: number; neutral: boolean }

/** Ordena de mayor a menor puntuación (empate: el orden original). `min` descarta lo que no llega (por defecto MIN_RELEVANCE). */
export function rankCandidates<T>(items: T[], toCandidate: (item: T) => RelevanceCandidate, kw: string[], aspect: '9:16' | '16:9', opts: { min?: number } = {}): Array<RankedCandidate<T>> {
  const min = opts.min ?? MIN_RELEVANCE;
  return items
    .map((item, idx) => {
      const d = scoreCandidateDetailed(toCandidate(item), kw, aspect);
      return { item, score: d.score, neutral: d.neutral, idx };
    })
    .filter((r) => r.score >= min)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map(({ item, score, neutral }) => ({ item, score, neutral }));
}

/** Adaptador de un resultado del buscador de stock (UnifiedMediaItem no trae etiquetas). */
export function candidateFromMediaItem(i: { title?: string; width?: number; height?: number; duration?: number; previewUrl?: string; downloadUrl?: string; proxyUrl?: string }): RelevanceCandidate {
  return { title: i.title, urls: [i.previewUrl, i.downloadUrl, i.proxyUrl].filter((u): u is string => typeof u === 'string' && !!u), width: i.width, height: i.height, durationSec: i.duration };
}
