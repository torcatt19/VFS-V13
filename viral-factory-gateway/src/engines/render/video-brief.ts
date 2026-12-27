/**
 * Vídeo descrito con INSTRUCCIONES («que salga esto, que diga aquello, tono así, termina con…»).
 * Hasta ahora las órdenes se quitaban para no leerlas en voz alta y se perdía lo que la persona quería ver. Aquí se separa
 * lo que se DICE de lo que se VE y de los ajustes, y cada imagen pedida viaja con su frase hasta el montaje.
 *  - Con IA de texto: entiende instrucciones libres.
 *  - Sin IA: entiende el formato con etiquetas («Escena 1 / Voz: … / Se ve: …»).
 */
import type { AgentLlm, AgentTrace } from '../agents/types.js';
import type { PurposeId } from './director.js';
import { maxAiScenes } from './ai-scene-budget.js';
import { planLocalProduction } from './local-production.js';
import type { SceneMediaSpec } from './scene-media.js';
import { sanitizeNarrationText } from './narration-sanitize.js';
import { isMetaSentence } from './script-polish.js';
import { extractDurationSec, splitSentences, wordsForDuration } from './text-intent.js';

export const BRIEF_LIMITS = { min: 15, max: 6000, scenes: 15, say: 600, show: 400 } as const;

export type BriefSource = 'auto' | 'real' | 'ia' | 'imagen_ia' | 'texto';
export interface BriefScene {
  /** Lo que dice la voz, tal cual. */
  say: string;
  /** Lo que la persona pidió ver (en su idioma). Vacío = lo decide el Director. */
  show: string;
  /** Búsquedas en inglés para material real. */
  queries?: string[];
  /** Descripción en inglés del plano, para la IA de imagen o vídeo. */
  prompt?: string;
  source: BriefSource;
}
export interface VideoBrief {
  title: string;
  purpose: PurposeId;
  platform?: 'vertical' | 'horizontal';
  durationSec?: number;
  voice?: 'femenina' | 'masculina';
  subtitleStyle?: 'hormozi' | 'minimalist' | 'gaming' | 'cinema';
  visualMood?: 'neon_cyber' | 'cinematic' | 'warm_film' | 'dark_moody';
  withMusic?: boolean;
  withVoice?: boolean;
  cta?: string;
  /** Tono y estilo visual: lo lee el Director, nunca se narra. */
  direction?: string;
  scenes: BriefScene[];
  /** Lo que pidió y VFS no puede hacer, dicho claro. */
  notes: string[];
  source: 'ia' | 'reglas';
}

const SOURCES: BriefSource[] = ['auto', 'real', 'ia', 'imagen_ia', 'texto'];
const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\0-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim() : '');
const words = (s: string): number => s.split(/\s+/).filter(Boolean).length;
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => list.find((x) => x === v);
/** Cada frase hablada termina en signo: así una escena no se pega con la siguiente. */
const closed = (s: string): string => (!s || /[.!?…]["»”']?$/.test(s) ? s : `${s.replace(/[,;:\-–—]+$/, '')}.`);

/** Valida escenas que llegan de la IA o del navegador. Sin frase hablada no hay escena: su imagen pasa a la anterior si no tenía. */
export function parseBriefScenes(raw: unknown): BriefScene[] {
  if (!Array.isArray(raw)) return [];
  const out: BriefScene[] = [];
  for (const r of raw.slice(0, BRIEF_LIMITS.scenes)) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const say = closed(sanitizeNarrationText(clean(o.say, BRIEF_LIMITS.say)).replace(/^["«“]+|["»”]+$/g, '').trim());
    const show = clean(o.show, BRIEF_LIMITS.show);
    if (words(say) === 0) {
      const prev = out[out.length - 1];
      if (prev && show && !prev.show) prev.show = show;
      continue;
    }
    const queries = Array.isArray(o.queries) ? o.queries.map((q) => clean(q, 80)).filter((q) => q.length > 2).slice(0, 3) : [];
    const prompt = clean(o.prompt, 600);
    out.push({ say, show, ...(show && queries.length ? { queries } : {}), ...(show && prompt ? { prompt } : {}), source: oneOf(o.source, SOURCES) ?? 'auto' });
  }
  return out;
}

export function validateBriefText(raw: unknown): { ok: true; text: string } | { ok: false; error: string } {
  const text = String(raw ?? '').replace(/\r/g, '').trim();
  if (text.length < BRIEF_LIMITS.min) return { ok: false, error: 'Cuéntame un poco más: qué debe decir el vídeo y qué quieres que se vea.' };
  if (text.length > BRIEF_LIMITS.max) return { ok: false, error: `Las instrucciones son muy largas (máximo ${BRIEF_LIMITS.max} caracteres).` };
  return { ok: true, text };
}

const SYSTEM = [
  'Eres director y guionista de vídeos cortos en español. La persona te da INSTRUCCIONES para un vídeo: qué debe decir, qué debe verse, tono, duración, formato, final…',
  'Convierte esas instrucciones en un plan. Separa siempre lo que se DICE (say) de lo que se VE (show). Lo que es una orden, una descripción de imagen, música o cámara NUNCA va en "say".',
  'Reglas:',
  '- Respeta el orden, los datos y todo lo que la persona pide. Si escribió una frase exacta para decir (entre comillas o tras «di», «dice», «voz», «texto»), cópiala literal en "say".',
  '- Si solo describe de qué hablar, escribe tú la frase: natural, hablada, corta (8 a 16 palabras), sin inventar cifras, nombres ni promesas.',
  '- Cada escena necesita "say". Si pide una imagen sin frase, escribe una frase breve que la acompañe.',
  '- Si habla de un producto o negocio, no afirmes nada comprobable que la persona no haya dicho: composición («100% natural», «sin aditivos»), precios, plazos, garantías, premios ni opiniones de clientes. Para alargar, describe sensaciones, el momento de usarlo o el proceso que sí contó.',
  '- Todo lo dice UNA sola voz en off: sin rayas de diálogo ni acotaciones («—susurra—»). Lo que dice un personaje se cuenta («Dice que la luz se encendió sola»).',
  '- En "show" no pidas letras, rótulos ni sonidos: los subtítulos ya escriben lo que se dice. Si la escena es solo texto, usa "source":"texto".',
  '- "show": lo que se ve, concreto y fiel a lo pedido, en español. Si no dijo nada de esa parte, propón una imagen coherente con las demás.',
  '- "queries": 2 o 3 búsquedas en inglés (2 a 5 palabras) para encontrar ese plano en un banco de vídeos, de la más literal a la más general.',
  '- "prompt": la misma imagen en inglés para una IA de vídeo: sujeto, acción, lugar, luz y plano. Mantén iguales los personajes y lugares que se repiten.',
  '- Si pide un estilo para todo el vídeo (dibujos, ilustraciones, imágenes reales, vídeo con IA), pon el MISMO "source" en todas las escenas y repite ese estilo en cada "prompt".',
  '- "purpose": "historia" si cuenta un relato o misterio, "educar" si explica o enseña, "venta" si vende algo, "viral" en lo demás.',
  '- "music" es false solo si no quiere NADA de música. «Sin música alegre» es un matiz de tono: va en "direction".',
  '- "source": "real" si pide imágenes reales o de archivo, "ia" si pide vídeo hecho con IA o algo que no puede existir, "imagen_ia" si pide dibujos, ilustraciones o imágenes de IA, "texto" si pide solo texto en pantalla, "auto" en lo demás.',
  '- Los campos que la persona no mencionó van en null. No los supongas.',
  '- "notes": solo lo pedido que no se puede hacer con voz en off, clips, imágenes de IA, subtítulos y música (por ejemplo, que un personaje hable moviendo la boca). Vacío si todo se puede.',
  'Responde SOLO con JSON: {"title":"…","purpose":"viral|venta|educar|historia","format":"vertical|horizontal"|null,"durationSec":número|null,"voice":"femenina|masculina"|null,"narrator":true|false|null,"music":true|false|null,"subtitleStyle":"hormozi|minimalist|gaming|cinema"|null,"mood":"neon_cyber|cinematic|warm_film|dark_moody"|null,"cta":"texto final en pantalla"|null,"direction":"tono y estilo visual en una o dos frases","scenes":[{"say":"…","show":"…","queries":["…"],"prompt":"…","source":"auto"}],"notes":[]}',
].join('\n');

const flat = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** La IA tiende a rellenar ajustes que nadie pidió: solo cuentan si la persona habló de ellos. */
const ASKED = {
  platform: /vertical|horizontal|tik ?tok|reels?\b|shorts?\b|instagram|youtube|9:16|16:9|m[oó]vil|televis/i,
  voice: /voz|mujer|hombre|femenin|masculin|narrador|locutor|chic[oa]\b/i,
  subtitles: /subt[ií]tul/i,
  noMusic: /sin\s+(?:nada\s+de\s+)?m[uú]sica(?:\s+de\s+fondo)?\s*(?:[.,;:)\n]|$|\s(?:y|ni|o)\s)|sin\s+(?:voz|sonido|audio)\s+(?:y|ni)\s+(?:sin\s+)?m[uú]sica/i,
  noVoice: /sin\s+(?:voz|narra|locuci|audio|sonido)|sin\s+m[uú]sica\s+ni\s+voz|solo\s+(?:con\s+)?(?:m[uú]sica|texto\s+en\s+pantalla\s+todo)/i,
  real: /\breal(?:es)?\b|archivo|stock|grabad|documental/i,
  text: /texto\b|letras|r[oó]tul|t[ií]tul|cartel/i,
  ai: /\bIA\b|\bAI\b|inteligencia\s+artificial|generad|animad|dibuj|ilustra|surreal|fantas/i,
  lips: /mov\w*\s+(?:la\s+boca|los\s+labios)|labios\s+sincroniz|sincroni\w*\s+(?:de\s+)?(?:los\s+)?labi|lip\s?sync|(?:avatar|personaje|persona)\s+(?:que\s+)?(?:me\s+|nos\s+)?habl\w+\s+a\s+c[aá]mara/i,
};

const CLAIM = /\d[\d.,]*\s*%?|\bsin\s+(?:aditivos|conservantes|qu[ií]micos|az[uú]car|gluten)\b|\b(?:garantizad|certificad|premiad|ecol[oó]gic|org[aá]nic)\w*|\benv[ií]o\s+gratis\b|\b(?:totalmente|completamente|100\s*%)\s+natural\w*/gi;
/** Cifras y promesas que la IA añadió por su cuenta: se avisan para que la persona las quite si no son verdad. */
function inventedClaims(scenes: BriefScene[], original: string): string[] {
  const known = flat(original);
  return [...new Set(scenes.flatMap((s) => s.say.match(CLAIM) ?? []).map((c) => c.trim().replace(/[.,]+$/, '')))].filter((c) => !known.includes(flat(c)));
}

/** «Texto en pantalla: «…», fondo de…»: las letras ya las ponen los subtítulos; de ahí solo sirve el fondo. */
function withoutLettering(s: BriefScene): BriefScene {
  if (s.source === 'texto' || !/^(?:texto|r[oó]tulo|letras)\b/i.test(s.show)) return s;
  const show = (s.show.match(/\b(?:fondo|sobre|mientras\s+se\s+(?:muestra|ve)n?)\s+(?:de\s+|con\s+)?(.{8,})$/i)?.[1] ?? '').trim();
  return { say: s.say, show, source: s.source };
}

/** Convierte la respuesta de la IA en un plan válido. Una orden colada en lo hablado invalida el plan, salvo que la persona la escribiera entre comillas. */
export function parseBrief(raw: unknown, original: string): VideoBrief | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const scenes = parseBriefScenes(o.scenes).map((s): BriefScene => ((s.source === 'real' && !ASKED.real.test(original)) || ((s.source === 'ia' || s.source === 'imagen_ia') && !ASKED.ai.test(original)) || (s.source === 'texto' && !ASKED.text.test(original)) ? { ...s, source: 'auto' } : s)).map(withoutLettering);
  if (!scenes.length || words(scenes.map((s) => s.say).join(' ')) < 5) return null;
  const quoted = flat((original.match(/["«“][^"»”]{3,600}["»”]/g) ?? []).join(' '));
  if (scenes.some((s) => splitSentences(s.say).some((x) => isMetaSentence(x) && !quoted.includes(flat(x))))) return null;
  const sec = Number(o.durationSec);
  const durationSec = Number.isFinite(sec) && sec >= 5 && sec <= 600 ? Math.round(sec) : undefined;
  const rawCta = clean(o.cta, 80);
  const spoken = flat(scenes.map((s) => s.say).join(' '));
  // Si el cierre ya se dice (o ya es una tarjeta de texto), no se repite encima.
  const cta = rawCta && !spoken.includes(flat(rawCta)) ? rawCta : '';
  const missing = (original.match(/["«“][^"»”]{8,200}["»”]/g) ?? []).filter((q) => !`${spoken} ${flat(cta)}`.includes(flat(q)));
  const inventions = inventedClaims(scenes, original);
  const direction = clean(o.direction, 500);
  const platform = !ASKED.platform.test(original) ? undefined : oneOf(o.format, ['vertical', 'horizontal'] as const);
  const voice = !ASKED.voice.test(original) ? undefined : oneOf(o.voice, ['femenina', 'masculina'] as const);
  const subtitleStyle = !ASKED.subtitles.test(original) ? undefined : oneOf(o.subtitleStyle, ['hormozi', 'minimalist', 'gaming', 'cinema'] as const);
  const visualMood = oneOf(o.mood, ['neon_cyber', 'cinematic', 'warm_film', 'dark_moody'] as const);
  return {
    title: clean(o.title, 80) || scenes[0].say.slice(0, 60),
    purpose: oneOf(o.purpose, ['viral', 'venta', 'educar', 'historia'] as const) ?? 'viral',
    ...(platform ? { platform } : {}),
    ...(durationSec ? { durationSec } : {}),
    ...(voice ? { voice } : {}),
    ...(subtitleStyle ? { subtitleStyle } : {}),
    ...(visualMood ? { visualMood } : {}),
    ...(ASKED.noMusic.test(original) ? { withMusic: false } : {}),
    ...(ASKED.noVoice.test(original) ? { withVoice: false } : {}),
    ...(cta ? { cta } : {}),
    ...(direction ? { direction } : {}),
    scenes,
    notes: [
      ...sharedNote(scenes),
      ...(ASKED.lips.test(original) ? ['Un personaje que hable moviendo la boca todavía no se puede hacer: la voz irá en off sobre las imágenes.'] : (Array.isArray(o.notes) ? o.notes.map((n) => clean(n, 200)).filter(Boolean).slice(0, 4) : [])),
      ...(inventions.length ? [`Esto no estaba en tus instrucciones: ${inventions.slice(0, 4).map((c) => `«${c}»`).join(', ')}. Quítalo si no es verdad.`] : []),
      ...missing.slice(0, 2).map((q) => `Tu frase ${q} no quedó tal cual: revísala en las escenas.`),
    ],
    source: 'ia',
  };
}

const SAY_LABEL = /^(?:voz(?:\s+en\s+off)?|dice|di|decir|narraci[oó]n|narrador|locuci[oó]n|texto|gui[oó]n)\s*[:：]\s*/i;
const SHOW_LABEL = /^(?:se\s+ve|imagen(?:es)?|visual(?:es)?|v[ií]deo|mostrar|muestra|plano|toma|en\s+pantalla)\s*[:：]\s*/i;
const SCENE_LABEL = /^(?:escena|parte|toma|bloque)\s*\d+\s*[:.\-–—)]?\s*/i;
const TONE_LABEL = /^(?:tono|estilo|ambiente|est[eé]tica)\s*[:：]\s*/i;

/** Sin IA: formato con etiquetas, línea a línea. Devuelve null si no hay al menos una «Voz: …». */
export function parseLabeledBrief(text: string, purpose: PurposeId = 'viral'): VideoBrief | null {
  const scenes: BriefScene[] = [];
  const tone: string[] = [];
  let show = '';
  for (const raw of text.split('\n')) {
    let line = raw.replace(/^[\s\-•*]+/, '').replace(/\*+/g, '').trim();
    if (!line) continue;
    if (SCENE_LABEL.test(line)) { show = ''; line = line.replace(SCENE_LABEL, '').trim(); if (!line) continue; }
    if (TONE_LABEL.test(line)) { tone.push(line); continue; }
    if (SAY_LABEL.test(line)) { scenes.push({ say: line.replace(SAY_LABEL, ''), show, source: 'auto' }); show = ''; continue; }
    if (SHOW_LABEL.test(line)) {
      const v = line.replace(SHOW_LABEL, '').trim();
      const last = scenes[scenes.length - 1];
      // «Se ve» puede ir antes o después de su «Voz».
      if (last && !last.show) last.show = v; else show = v;
    }
  }
  const ok = parseBriefScenes(scenes);
  if (!ok.length) return null;
  const durationSec = extractDurationSec(text);
  return { title: ok[0].say.slice(0, 60), purpose, ...(durationSec ? { durationSec } : {}), ...(tone.length ? { direction: tone.join('. ').slice(0, 500) } : {}), scenes: ok, notes: [], source: 'reglas' };
}

const secondsOf = (b: VideoBrief): number => Math.round(words(b.scenes.map((s) => s.say).join(' ')) / 2.4);

/** Entiende las instrucciones. null = sin IA disponible y sin etiquetas que leer. */
export async function interpretBrief(llm: AgentLlm | null, text: string, opts: { purpose?: PurposeId; durationSec?: number; trace?: AgentTrace } = {}): Promise<VideoBrief | null> {
  if (llm?.available()) {
    const asked = extractDurationSec(text) ?? opts.durationSec;
    // Una respuesta inválida corta la petición: se pregunta una segunda vez a otros motores antes de rendirse.
    for (const providers of [undefined, ['gemini', 'openrouter']]) try {
      const res = await llm.json({
        system: SYSTEM,
        user: [
          asked ? `Duración: unos ${asked} segundos, es decir, unas ${wordsForDuration(asked)} palabras habladas en total. Las frases literales de la persona mandan sobre la duración.` : 'Sin duración pedida: entre 5 y 9 escenas, salvo que las instrucciones marquen otra cosa.',
          `Máximo ${BRIEF_LIMITS.scenes} escenas.`,
          'Instrucciones de la persona:',
          text.slice(0, BRIEF_LIMITS.max),
        ].join('\n'),
        validate: (raw) => parseBrief(raw, text),
        ...(providers ? { providers } : {}),
        long: true,
        timeoutMs: providers ? 25_000 : 30_000,
        trace: opts.trace,
      });
      if (res) {
        let brief = res.data;
        if (asked) brief.durationSec = asked;
        const off = (b: VideoBrief): number => Math.abs(secondsOf(b) - (asked ?? secondsOf(b)));
        // Los modelos se quedan cortos casi siempre: una segunda vuelta para ajustar lo que se dice a la duración pedida.
        if (asked && off(brief) > asked * 0.25) {
          const again = await llm.json({
            system: SYSTEM,
            user: `Este plan dura unos ${secondsOf(brief)} segundos y la persona pidió ${asked}: lo hablado debe sumar unas ${wordsForDuration(asked)} palabras (ahora ${words(brief.scenes.map((s) => s.say).join(' '))}). ${secondsOf(brief) < asked ? 'Desarrolla lo que ya cuenta con más frases o escenas, sin relleno ni datos inventados' : 'Resume lo que se dice'}, y conserva literales las frases que la persona escribió entre comillas. Devuelve el plan completo.\nPlan: ${JSON.stringify({ ...brief, notes: [] })}\nInstrucciones de la persona:\n${text.slice(0, 2500)}`,
            validate: (raw) => parseBrief(raw, text),
            long: true,
            timeoutMs: 20_000,
            trace: opts.trace,
          }).catch(() => null);
          if (again && off(again.data) < off(brief)) brief = { ...again.data, durationSec: asked };
        }
        const real = secondsOf(brief);
        if (brief.durationSec && Math.abs(real - brief.durationSec) > brief.durationSec * 0.35) brief.notes.push(`Pediste ${brief.durationSec} s y el texto dura unos ${real} s. Alarga o recorta lo que se dice para ajustarlo.`);
        return brief;
      }
    } catch { /* cae a las etiquetas */ }
  }
  return parseLabeledBrief(text, opts.purpose);
}

/** Traduce a búsquedas y descripción en inglés lo que la persona escribió o cambió a mano. Sin IA se usa su propio texto. */
export async function completeVisuals(llm: AgentLlm | null, scenes: BriefScene[], trace?: AgentTrace): Promise<BriefScene[]> {
  const todo = scenes.map((s, i) => ({ s, i })).filter(({ s }) => s.show && !s.queries?.length && s.source !== 'texto');
  if (!todo.length || !llm?.available()) return scenes;
  try {
    const res = await llm.json({
      system: 'Traduces descripciones de planos de vídeo al inglés. Para cada una devuelve 2 o 3 búsquedas (2 a 5 palabras, de la más literal a la más general) y un prompt visual en inglés, fiel a lo descrito. Responde SOLO con JSON: {"items":[{"queries":["…"],"prompt":"…"}]}',
      user: todo.map(({ s }, k) => `${k + 1}. ${s.show}`).join('\n'),
      validate: (raw) => {
        const items = (raw as { items?: unknown } | null)?.items;
        return Array.isArray(items) && items.length === todo.length ? items as Array<Record<string, unknown>> : null;
      },
      timeoutMs: 25_000,
      trace,
    });
    if (!res) return scenes;
    const out = scenes.slice();
    todo.forEach(({ s, i }, k) => { out[i] = parseBriefScenes([{ ...s, ...res.data[k] , say: s.say, show: s.show, source: s.source }])[0] ?? s; });
    return out;
  } catch { return scenes; }
}

/** Una frase de una o dos palabras no da para una toma: se avisa de qué imágenes no saldrán. */
function sharedNote(scenes: BriefScene[]): string[] {
  try {
    const { lost } = briefToScenes(scenes);
    return lost.length ? [`Sin imagen propia: escena${lost.length > 1 ? 's' : ''} ${lost.map((i) => i + 1).join(', ')}. No hay tiempo para una toma en cada una: alarga su frase o quita alguna escena.`] : [];
  } catch { return []; }
}

/**
 * Une el plan con las escenas que hará el montaje. Este parte el texto por frases, así que una escena de la persona puede
 * ocupar varias: todas llevan su imagen, cada una con otra toma.
 */
export function briefToScenes(scenes: BriefScene[]): { text: string; sceneOverrides: Array<SceneMediaSpec | null>; /** Escenas que pidieron imagen y quedaron sin toma propia. */ lost: number[] } {
  const placed = new Set<number>();
  const text = scenes.map((s) => closed(s.say)).join(' ');
  const ends: number[] = [];
  scenes.reduce((n, s) => { const e = n + words(s.say); ends.push(e); return e; }, 0);
  let at = 0, videos = 0, images = 0;
  const used = new Map<number, number>();
  const sceneOverrides = planLocalProduction(text).scenes.map((p): SceneMediaSpec | null => {
    const n = words(p.text);
    const mid = at + n / 2;
    at += n;
    const found = ends.findIndex((e) => mid <= e);
    const k = found < 0 ? scenes.length - 1 : found;
    placed.add(k);
    const s = scenes[k];
    if (s.source === 'texto') return { kind: 'text' };
    if (!s.show) return null;
    const take = used.get(k) ?? 0;
    used.set(k, take + 1);
    const queries = s.queries?.length ? s.queries : [s.show.slice(0, 120)];
    const visual = { prompt: s.prompt || s.show, show: s.show, ...(take > 0 ? { variant: Math.min(5, take) } : {}) };
    const real = { query: queries[0], ...(queries.length > 1 ? { queries } : {}) };
    if (s.source === 'ia' && ++videos <= maxAiScenes()) return { kind: 'ai', ...visual };
    if (s.source === 'imagen_ia' && ++images <= 8) return { kind: 'ai_image', ...visual };
    if (s.source === 'real') return { kind: 'stock', ...visual, ...real };
    return { kind: 'auto', ...visual, ...real };
  });
  return { text, sceneOverrides, lost: scenes.flatMap((s, i) => (s.show && s.source !== 'texto' && !placed.has(i) ? [i] : [])) };
}

/** Con qué se juzga si una imagen sirve: la frase y, si la persona pidió algo concreto, eso manda. */
export function judgeText(text: string, show?: string): string {
  return show ? `${text} [La persona pidió que se vea: ${show.slice(0, 200)}. Eso manda sobre la frase.]` : text;
}
