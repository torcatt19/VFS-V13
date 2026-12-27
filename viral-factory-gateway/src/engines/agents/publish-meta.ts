// Ideas del dueño (buildPublishSuggestion: título, descripción, hashtags y nota del Inspector), ampliadas con el texto
// para publicar en redes (writePost): gancho, pregunta para comentar, aviso de ficción y frase para compartir.
import type { AgentLlm, AgentTrace } from './types.js';

export interface PublishSuggestion {
  title: string;
  description: string;
  hashtags: string[];
  basedOnInspectionScore: number;
  passed: boolean;
}

export function buildPublishSuggestion(params: {
  topic?: string;
  conceptTitle?: string;
  ctaText?: string;
  scenes?: Array<{ text?: string }>;
  characterName?: string;
  score: number;
  passed: boolean;
}): PublishSuggestion {
  const baseTitle = (params.conceptTitle || params.topic || "Video corto").trim();
  const cleanTitle = baseTitle.slice(0, 90);
  const hookLine = (params.scenes?.[0]?.text || "").trim().slice(0, 140);
  const parts = [hookLine || cleanTitle];
  if (params.characterName) parts.push(`Con ${params.characterName}.`);
  if (params.ctaText) parts.push(params.ctaText.trim());
  const description = parts.filter(Boolean).join(" ").slice(0, 450);

  const rawTags = [
    "shorts",
    "viral",
    params.characterName ? params.characterName.toLowerCase().replace(/[^a-z0-9]+/g, "") : "",
  ].filter(Boolean);

  return {
    title: cleanTitle,
    description,
    hashtags: [...new Set(rawTags)].slice(0, 6).map((t) => `#${t}`),
    basedOnInspectionScore: params.score,
    passed: params.passed,
  };
}


export interface PostDraft {
  /** Primera línea: lo que se ve antes de «más». */
  hook: string;
  /** Pregunta abierta que invita a comentar. */
  question: string;
  /** Frase para que lo envíen a alguien concreto. */
  shareLine: string;
  hashtags: string[];
  /** El guion cuenta hechos inventados como si fueran reales: se avisa en el texto. */
  fiction: boolean;
  source: 'ia' | 'reglas';
}
export interface PostSuggestion extends PostDraft {
  /** Texto completo listo para pegar. */
  caption: string;
}

const STOP = new Set('a al algo algunos ante antes aquel aquella como con contra cual cuando de del desde donde dos el ella ellos en entre era eran es esa ese eso esta este esto fue fueron ha había han hasta hay la las le les lo los mas más me mi muy nada ni no nos o otra otro para pero poco por porque que qué se sea ser si sí sin sobre solo son su sus también te tiene todo todos tu tú un una uno unos y ya yo'.split(' '));
// Indicios de relato inventado. Uno solo no basta: «detectaron una señal desde una galaxia» es una noticia real.
const FICTION_HINTS = /\b(hace \d+ (?:años|siglos)|nadie (?:lo )?(?:not[oó]|sab[ií]a|supo)|desapareci[oó]|una extraña|una señal|estructura|criatura|fantasma|maldici|imagina(?: que)?|érase|cuenta la leyenda|aquella noche|una noche|de repente|el pueblo|apareci[oó]|susurr|sin rostro|nunca volvi[oó])/gi;
/** Palabras que no dicen de qué va el vídeo: no sirven como hashtag. */
const FILLER = new Set('alguien siempre muestra millones mientras durante tiempo todos todas nadie gente cosas parte forma manera mismo misma otros otras ahora luego entonces despues antes aunque solo cada donde porque incluso tambien hacia sobre entre segun quien cual algo nada mucho muchos poco pocos vida mundo cosa veces'.split(' '));
const QUESTION: Record<string, string> = {
  educar: '¿Lo sabías? Dime qué otro tema quieres que te explique 👇',
  venta: '¿Lo probarías? Te leo en comentarios 👇',
};
/** Verbos y formas verbales: no sirven como hashtag («#atreve», «#descubrir»). */
const VERBISH = /(?:ar|er|ir|ando|iendo|aron|ieron|aba|aban|ían|aste|iste|amos|emos|imos|ará|erá|irá|arán|erán|irán|ado|ido|mente)$/;
const COMMON_VERBS = new Set('atreve atrevete descubre descubrir mira mirar piensa imagina comenzo comienza empieza cambia puede pueden quiere quieren sabes saber tienes tiene hacer hace dice dicen'.split(' '));

const clean = (s: unknown, max: number) => String(s ?? '').replace(/\s+/g, ' ').replace(/[#@]/g, '').trim().slice(0, max);
const tag = (t: string) => `#${t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ]/g, '')}`;

/** Respaldo sin IA: frases del propio guion y palabras largas como hashtags. */
export function rulesPost(script: string, purpose = 'viral'): PostDraft {
  const sentences = script.split(/(?<=[.!?…])\s+/).map((s) => s.trim()).filter(Boolean);
  // Con la tilde todavía puesta se reconocen los pasados («escuchó», «llamé»); después se quita para el hashtag.
  const words = (script.toLowerCase().match(/[a-zñáéíóúü]{4,}/g) ?? []).filter((w) => !/[óé]$/.test(w)).map((w) => w.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  const freq = new Map<string, number>();
  for (const w of words) if (!STOP.has(w) && !FILLER.has(w) && !VERBISH.test(w) && !COMMON_VERBS.has(w)) freq.set(w, (freq.get(w) ?? 0) + 1);
  const hints = new Set((script.match(FICTION_HINTS) ?? []).map((h) => h.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')));
  const topics = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([w]) => tag(w));
  return {
    hook: clean(sentences[0] ?? script, 140),
    question: QUESTION[purpose] ?? '¿Tú qué crees que pasó? Te leo en comentarios 👇',
    shareLine: 'Envíaselo a quien tenga que verlo.',
    hashtags: [...new Set([...topics, purpose === 'historia' ? '#historias' : purpose === 'educar' ? '#aprendeconreels' : '#curiosidades', '#reels'])].slice(0, 6),
    fiction: purpose === 'historia' || (purpose !== 'educar' && hints.size >= 2),
    source: 'reglas',
  };
}

export function formatCaption(d: PostDraft): string {
  return [d.hook, '', d.question, d.fiction ? '\n📖 Relato de ficción creado con IA.' : '', d.shareLine, '', d.hashtags.join(' ')]
    .filter((l, i, a) => !(l === '' && a[i - 1] === ''))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const validate = (raw: unknown): Omit<PostDraft, 'source'> | null => {
  const o = (raw ?? {}) as Record<string, unknown>;
  const hook = clean(o.hook, 150), question = clean(o.question, 150), shareLine = clean(o.shareLine, 120);
  const hashtags = (Array.isArray(o.hashtags) ? o.hashtags : []).map((h) => tag(String(h))).filter((h) => h.length > 2);
  if (hook.length < 8 || question.length < 8 || hashtags.length < 3 || typeof o.fiction !== 'boolean') return null;
  return { hook, question, shareLine: shareLine || 'Envíaselo a quien tenga que verlo.', hashtags: [...new Set(hashtags)].slice(0, 8), fiction: o.fiction };
};

export async function writePost(llm: AgentLlm, p: { script: string; purpose?: string; trace?: AgentTrace; radarHashtags?: string[] }): Promise<PostSuggestion> {
  let draft: PostDraft = rulesPost(p.script, p.purpose);
  if (llm.available()) {
    const res = await llm.json({
      system: 'Eres el community manager de una cuenta de Reels, TikTok y Shorts en español. Escribes el texto que acompaña a un vídeo para que la gente comente, guarde y lo envíe. '
        + 'Responde SOLO JSON: {"hook":"…","question":"…","shareLine":"…","hashtags":["…"],"fiction":true|false}. '
        + 'hook: la primera línea (máximo 110 caracteres), intriga que obliga a ver el vídeo, sin repetir la primera frase tal cual. '
        + 'question: una pregunta abierta y concreta sobre el tema que provoque opiniones (no «¿te gustó?»). '
        + 'shareLine: una frase para que lo envíen a alguien concreto («Mándaselo a quien…»). '
        + 'hashtags: de 5 a 8, del tema concreto, en español, sin #shorts ni #viral. '
        + 'fiction: true si el vídeo cuenta sucesos inventados o una leyenda como si hubieran pasado; false si son hechos reales o consejos. '
        + 'No inventes datos que no estén en el guion. Sin comillas tipográficas raras.',
      user: `Guion del vídeo:\n«${p.script.slice(0, 2400)}»${p.radarHashtags?.length ? `\nHashtags de vídeos que rinden en este nicho (úsalos solo si encajan con el tema): ${p.radarHashtags.join(' ')}` : ''}`,
      validate,
      timeoutMs: 25_000,
      trace: p.trace,
    }).catch(() => null);
    if (res) draft = { ...res.data, source: 'ia' };
  }
  return { ...draft, caption: formatCaption(draft) };
}
