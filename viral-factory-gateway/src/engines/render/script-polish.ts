/**
 * Compuerta del guion ANTES de la voz (Fase 7). Caso real: la voz leyó «Mostrar…», «Explicar…», «Narración en español…»,
 * «utilizar imágenes», «primeros planos», «datos sorprendentes». Aquí se limpia/reescribe a narración natural o se bloquea.
 *  - Guion limpio → pasa sin cambios y sin gastar IA (source 'clean').
 *  - Con restos de instrucciones → una llamada de IA reescribe (source 'ai'); sin IA o si falla, las reglas se quedan solo
 *    con las frases habladas (source 'rules'); si no queda nada usable → `blocked` (nunca se manda una instrucción a la voz).
 */
import type { AgentLlm, AgentTrace } from '../agents/types.js';
import { activityBus } from '../agents/activity-bus.js';
import { analyzePastedText, isDirective, splitSentences, wordsForDuration } from './text-intent.js';

/**
 * Restos de «lenguaje de producción» dentro de una frase que se iba a decir. Afinada para NO saltar con narración normal
 * («toma tu tiempo», «terreno plano», «una muestra de agua», «la transición energética»).
 */
export const META_RESIDUE = new RegExp(
  [
    // escena: solo en uso de producción («escena 3», «cambio de escena», «escena inicial/final», «la escena muestra…»)
    '\\bescenas?\\s+(?:\\d+|inicial|final|de\\s+(?:apertura|cierre|introducci[oó]n|transici[oó]n)|muestra|muestran|debe|deben)\\b',
    '\\bescenas?\\s+(?:uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|primera|segunda|tercera|cuarta|quinta)\\b',
    '^\\W*escenas?\\s*[:\\-–—]',
    '\\b(?:en|de)\\s+(?:esta|la\\s+siguiente|la\\s+primera|la\\s+[uú]ltima)\\s+escena\\b',
    '\\b(?:cambios?|cortes?)\\s+de\\s+escena\\b',
    '\\b(?:en|de)\\s+(?:la|cada)\\s+escena\\s+(?:se\\s+)?(?:muestra|mostrar|ver[aá]|aparece|con\\s+(?:un|una|plano))',
    // plano / toma
    '\\bprimer(?:os)?\\s+planos?\\b',
    '\\bplanos?\\s+(?:general(?:es)?|medios?|detalle|cenital(?:es)?|americanos?|cortos?|cerrados?|abiertos?|largos?|secuencia)\\b',
    '\\bplanos\\b',
    '\\b(?:un|el)\\s+plano\\b',
    '\\btomas\\s+(?:de|del|a[eé]reas?|cerradas?|abiertas?|largas?|cortas?|generales?)\\b',
    '\\btoma\\s+(?:a[eé]rea|cerrada|abierta|general|de\\s+(?:apoyo|recurso))\\b',
    // voz / narración
    '\\bvoz\\s+en\\s+off\\b', '\\bnarraci[oó]n\\b', '\\blocuci[oó]n\\b',
    // narrador/locutor: solo como orden o rol de producción (en una historia «el narrador sigue explicando» es texto normal)
    '^\\W*(?:(?:el|la)\\s+)?(?:narrador|locutor)(?:a)?\\b', '\\b(?:con|de|por)\\s+(?:un|el|la|una)\\s+(?:narrador|locutor)(?:a)?\\b', '\\b(?:narrador|locutor)(?:a)?\\s+(?:en\\s+off|en\\s+espa[ñn]ol|debe|dice|lee)\\b',
    // órdenes al inicio de la frase
    '^\\W*(?:mostrar|muestra|muestre|muestren|mostrando|explicar|explica|explique|explicando)\\b',
    '\\bmostrar\\s+(?:un|una|unos|unas|im[aá]genes|datos|planos|escenas|c[oó]mo|el\\s+(?:producto|logo))\\b',
    '\\b(?:utilizar|utiliza|usar|usa|incluir|incluye|a[ñn]adir|a[ñn]ade|agregar|agrega)\\s+(?:im[aá]genes|clips|v[ií]deos|fotos|tomas|planos|subt[ií]tulos|m[uú]sica)\\b',
    '\\bdatos\\s+sorprendentes\\b',
    // montaje
    '\\btransiciones\\b', '\\btransici[oó]n\\s+(?:suave|r[aá]pida|din[aá]mica|de\\s+(?:corte|escena|c[aá]mara))\\b', '\\bb-?roll\\b',
    '\\bsubt[ií]tulos?\\b', '\\ben\\s+espa[ñn]ol\\b',
    '\\bc[aá]mara\\s+(?:lenta|r[aá]pida|fija|en\\s+mano|a\\s+mano|cenital|subjetiva|muestra|enfoca|sigue)\\b',
    '\\bmovimientos?\\s+de\\s+c[aá]mara\\b', '\\bencuadres?\\b',
  ].join('|'),
  'i'
);

export interface PolishOpts {
  purpose?: string;
  targetSec?: number;
  trace?: AgentTrace;
  /** 'off' = sin reescritura (solo se bloquea si quedan restos de instrucciones). */
  mode?: 'auto' | 'off';
  /** Acabado para redes: gancho, giro y cierre. */
  social?: boolean;
}
export interface PolishResult { narration: string; source: 'clean' | 'ai' | 'rules'; changed: boolean; removed: string[]; blocked?: string }

export function isMetaSentence(s: string): boolean {
  return isDirective(s) || META_RESIDUE.test(s);
}

const clip = (s: string, n = 120): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;
const uniq = (xs: string[]): string[] => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];

export function blockedMessage(removed: string[]): string {
  const shown = removed.slice(0, 4).map((r) => `«${clip(r, 80)}»`).join(', ');
  return `El guion todavía contiene instrucciones en lugar de texto para decir en voz alta${shown ? ` (${shown})` : ''}. Quita esas frases o escribe tú mismo la narración con frases completas que se puedan leer tal cual.`;
}

function say(trace: AgentTrace | undefined, state: 'working' | 'done' | 'rules' | 'error', text: string): void {
  if (!trace) return;
  try { activityBus.emit({ licenseId: trace.licenseId, agent: 'director', stage: 'script', state, jobId: trace.jobId, text }); } catch { /* el bus nunca rompe el guion */ }
}

/** `social`: estructura de vídeo viral, usando solo lo que la persona escribió. */
const systemFor = (social: boolean): string => [
  'Eres guionista de vídeos verticales para TikTok, Reels y Shorts. Escribes en español natural, hablado, listo para que lo lea una voz.',
  'Recibes un borrador que mezcla instrucciones de producción con ideas del tema. Devuelve SOLO el texto que se dirá en voz alta.',
  ...(social ? [
  'Estructura: (1) gancho en los primeros 2 segundos, una frase corta que frena el scroll; (2) desarrollo con una idea por frase; (3) un giro hacia la mitad que renueve el interés ("pero…", "lo curioso es…"), solo con lo que ya dice el borrador y, si no hay material para un giro, se omite; (4) cierre con una invitación a actuar (CTA) breve.',
  'Frases de 8 a 12 palabras, ritmo ágil. No inventes datos, cifras ni promesas que no estén en el borrador.',
  ] : ['Reglas: la primera frase es un gancho que frena el scroll; frases cortas de 8 a 14 palabras; ritmo ágil; cierra con una frase final o una invitación a actuar (CTA) breve.']),
  'PROHIBIDO en la narración: indicaciones de dirección o montaje ("escena", "plano", "primeros planos", "toma", "voz en off", "narración", "locución", "mostrar", "explicar", "subtítulos", "transición", "B-roll", "cámara", "encuadre", "en español", "utilizar imágenes", "datos sorprendentes").',
  (social ? 'No copies las instrucciones del borrador: quítalas. Escribe solo con las ideas que el borrador ya contiene.' : 'No copies las instrucciones del borrador: conviértelas en contenido real (hechos, imágenes habladas, ejemplos).') + ' No uses emojis ni hashtags ni numeración.',
  'Responde SOLO con JSON: {"narration":"…"}',
].join('\n');

function validator(minWords = 8): (raw: unknown) => { narration: string } | null {
  return (raw) => {
    const n = (raw as { narration?: unknown } | null)?.narration;
    if (typeof n !== 'string') return null;
    const text = n.replace(/\s+/g, ' ').trim();
    if (wordCount(text) < Math.max(8, minWords) || wordCount(text) > 1400) return null;
    const sentences = splitSentences(text);
    if (!sentences.length || sentences.some(isMetaSentence)) return null;
    return { narration: text };
  };
}

export async function polishScript(llm: AgentLlm | null, raw: string, opts: PolishOpts = {}): Promise<PolishResult> {
  const text = String(raw ?? '').replace(/\r/g, '').trim();
  const intent = analyzePastedText(text);
  // Frases que se dirían tal cual (sin lo que el análisis ya reconoció como órdenes).
  const spokenCandidates = intent.kind === 'instructions' ? [] : splitSentences(intent.narration);
  const residue = spokenCandidates.filter(isMetaSentence);
  const removedAll = uniq([...intent.instructions, ...residue]).slice(0, 12);

  if (intent.kind === 'script' && !residue.length) {
    return { narration: text, source: 'clean', changed: false, removed: [] };
  }
  if (opts.mode === 'off') {
    return { narration: '', source: 'rules', changed: false, removed: removedAll, blocked: blockedMessage(removedAll) };
  }

  const baseWords = wordCount(intent.narration);
  const targetSec = opts.targetSec ?? intent.targetDurationSec ?? (baseWords >= 30 ? Math.round(baseWords / 2.4) : 30);
  const targetWords = wordsForDuration(targetSec);
  // Lo que la persona ya escribió para decirse no se puede perder: se exige conservar al menos dos tercios.
  const spokenWords = wordCount(spokenCandidates.filter((s) => !isMetaSentence(s)).join(' '));
  const minWords = Math.floor(Math.min(spokenWords, targetWords) * 0.66);
  say(opts.trace, 'working', 'Revisando el guion antes de la voz');

  if (llm && llm.available()) {
    try {
      const user = [
        `Tema/propósito del vídeo: ${opts.purpose || 'viral'}.`,
        `Longitud objetivo: unas ${targetWords} palabras (≈ ${targetSec} s).`,
        ...(minWords >= 8 ? [`Conserva TODAS las ideas habladas del borrador, en el mismo orden (mínimo ${minWords} palabras).`] : []),
        'Borrador (contiene instrucciones; NO las leas ni las copies):',
        text.slice(0, 3000),
        'Devuelve {"narration":"…"} con el guion hablado definitivo.',
      ].join('\n');
      const res = await llm.json({ system: systemFor(opts.social === true), user, validate: validator(minWords), timeoutMs: 30000, trace: opts.trace });
      if (res) {
        say(opts.trace, 'done', 'Guion reescrito en narración natural');
        return { narration: res.data.narration, source: 'ai', changed: true, removed: removedAll };
      }
    } catch { /* cae a reglas */ }
  }

  // Reglas: solo se queda lo que se puede decir.
  const kept = spokenCandidates.filter((s) => !isMetaSentence(s));
  const keptText = kept.join(' ').replace(/\s+/g, ' ').trim();
  if (kept.length && (kept.length >= 2 || wordCount(keptText) >= 12)) {
    say(opts.trace, 'rules', 'Guion limpiado por reglas: quité las frases de instrucciones');
    return { narration: keptText, source: 'rules', changed: true, removed: removedAll };
  }
  say(opts.trace, 'error', 'Guion bloqueado: solo tiene instrucciones');
  return { narration: '', source: 'rules', changed: false, removed: removedAll, blocked: blockedMessage(removedAll) };
}
