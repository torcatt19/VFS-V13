/**
 * ¿Lo pegado en «Tengo el texto» es lo que se va a DECIR o son INSTRUCCIONES para hacer el vídeo? (v14.2)
 * Caso real: se pegó «Haz un vídeo de 30 segundos sobre…» y la voz leyó la orden en voz alta. Lógica pura y probada:
 *  - Si hay una sección marcada («Guion:», «Texto:», «Narración:», «Voz en off:»), solo eso se narra.
 *  - Si no, se quitan las frases que son órdenes al programa (haz, crea, genera, el vídeo debe, usa música…).
 *  - Si casi todo eran órdenes, no se narra nada: se devuelve la idea para escribir el guion a partir de ella.
 * También extrae la duración pedida («de 30 segundos», «que dure 1 minuto», «45s»).
 */

export type TextIntentKind = 'script' | 'mixed' | 'instructions';

export interface TextIntent {
  kind: TextIntentKind;
  /** Lo que sí se debe decir en voz alta (vacío si todo eran instrucciones). */
  narration: string;
  /** Frases detectadas como instrucciones (para mostrarlas al usuario). */
  instructions: string[];
  /** Duración pedida en segundos, si se dijo. */
  targetDurationSec?: number;
  /** Tema/idea deducido de las instrucciones, para escribir el guion. */
  idea?: string;
}

const NARRATION_HEADER = /^\s*(?:gui[oó]n|texto(?:\s+(?:a\s+)?(?:leer|narrar|hablado))?|narraci[oó]n|locuci[oó]n|voz\s+en\s+off|lo\s+que\s+se\s+dice|script|voiceover|narration)\s*[:：]\s*/i;
const INSTRUCTION_HEADER = /^\s*(?:instrucciones|indicaciones|prompt|requisitos|especificaciones|brief|notas?\s+de\s+producci[oó]n|instructions|requirements)\s*[:：]\s*/i;

// Órdenes al programa. FUERTES: siempre son instrucciones. DÉBILES (haz, usa, pon…): un guion de consejos también las usa
// («Haz esto cada mañana»), así que solo cuentan si la frase habla de la producción (vídeo, escena, música, voz, segundos…).
const STRONG_START = new RegExp(
  '^(?:' +
    [
      'hazme', 'cr[eé]ame', 'gen[eé]rame', 'prod[uú]ceme', 'ed[ií]tame', 'm[oó]ntame',
      'quiero\\s+(?:un|una)\\s+(?:v[ií]deo|video|reel|short|clip|anuncio|guion|gui[oó]n)', 'necesito\\s+(?:un|una)\\s+(?:v[ií]deo|video|reel|short|clip|anuncio|guion|gui[oó]n)',
      'me\\s+gustar[ií]a\\s+(?:un|una)\\s+(?:v[ií]deo|video|reel|short|clip)', '(?:podr[ií]as|puedes)\\s+(?:hacer|crear|generar|producir|editar)',
      'el\\s+v[ií]deo\\s+(?:debe|tiene\\s+que|tendr[aá]|deber[ií]a|ser[aá]|va\\s+a)', 'que\\s+(?:el\\s+v[ií]deo\\s+)?dure',
      '(?:duraci[oó]n|formato|estilo|tono|tema|idea|objetivo|m[uú]sica|voz|subt[ií]tulos|p[uú]blico(?:\\s+objetivo)?|cta|hashtags?|plataforma|resoluci[oó]n)\\s*[:：]',
      '(?:make|create|generate|produce|edit)\\s+(?:me\\s+)?(?:a|an)\\s+(?:video|reel|short|clip)', 'the\\s+video\\s+(?:should|must|will|needs)',
    ].join('|') +
    ')',
  'i'
);
const WEAK_START = /^(?:haz(?:lo|la)?|cr[eé]a(?:lo|la)?|genera(?:lo|la)?|produce|realiza|elabora|dise[ñn]a|edita|monta|usa|utiliza|agrega|a[ñn]ade|pon(?:le)?|incluye|evita|no\s+(?:uses|pongas|incluyas|leas|digas)|mant[eé]n|aseg[uú]rate|make|create|generate|use|add|include|avoid)\b/i;
// Menciones de la producción del propio vídeo.
const META_HINT = /\b(?:v[ií]deos?|video|reels?|shorts?|tiktok|instagram|youtube|clips?|escenas?|subt[ií]tulos|voz(?:\s+en\s+off)?|narrador|locutor|m[uú]sica|transiciones|efectos|gui[oó]n|formato|vertical|horizontal|9:16|16:9|duraci[oó]n|miniatura|plantilla|b-?roll|tomas?)\b/i;

export function extractDurationSec(text: string): number | undefined {
  const t = String(text || '').toLowerCase();
  const m = t.match(/(\d{1,3}(?:[.,]\d)?)\s*(segundos?|segs?|s\b|minutos?|mins?|m\b|seconds?|minutes?)/);
  if (!m) return undefined;
  const n = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const sec = /^m/.test(m[2]) ? n * 60 : n;
  return sec >= 5 && sec <= 600 ? Math.round(sec) : undefined;
}

export function splitSentences(text: string): string[] {
  return String(text || '')
    .split(/\n+/)
    .flatMap((line) => line.match(/[^.!?¡¿]+[.!?]*|[¡¿][^.!?]*[.!?]*/g) ?? [line])
    .map((s) => s.trim())
    .filter((s) => s.replace(/[\s\-•*·.]/g, '').length > 1);
}

function stripLead(s: string): string {
  return s.replace(/^[\s\-•*·\d.)]+/, '').replace(/^(?:por\s+favor|porfa|please|ahora|bueno|ok|oye)[,\s]+/i, '').trim();
}

export function isDirective(sentence: string): boolean {
  const s = stripLead(sentence);
  if (INSTRUCTION_HEADER.test(s) || STRONG_START.test(s)) return true;
  if (WEAK_START.test(s) && META_HINT.test(s)) return true;
  // «Un vídeo de 30 segundos sobre X para TikTok.» (sin verbo, pero claramente un pedido de producción)
  if (/^(?:un|una)\s+(?:v[ií]deo|video|reel|short|clip)\b/i.test(s) && (META_HINT.test(s.slice(8)) || /\b(?:sobre|acerca|para)\b/i.test(s))) return true;
  return false;
}

/** Deduce la idea a partir de las instrucciones: lo que sigue a «sobre / acerca de / de cómo / about». */
export function ideaFromInstructions(lines: string[]): string | undefined {
  const all = lines.map(stripLead).join(' ');
  const m = all.match(/\b(?:sobre|acerca\s+de|que\s+hable\s+de|hablando\s+de|del\s+tema|tema\s*[:：]|about)\s+(.{6,220}?)(?:[.!?]|,\s*(?:con|usa|que|para|en\s+formato)\b|$)/i);
  const raw = (m?.[1] || '').trim();
  if (raw) return raw.replace(/\s+/g, ' ').slice(0, 280);
  const first = lines.map(stripLead).find((l) => l.length >= 8);
  return first ? first.slice(0, 280) : undefined;
}

export function analyzePastedText(input: string): TextIntent {
  const text = String(input || '').replace(/\r/g, '').trim();
  const targetDurationSec = extractDurationSec(text);
  if (!text) return { kind: 'script', narration: '', instructions: [] };

  // 1) Sección marcada: «Guion: …» → solo eso se narra (hasta otra cabecera de instrucciones).
  const lines = text.split('\n');
  const headerIdx = lines.findIndex((l) => NARRATION_HEADER.test(l));
  if (headerIdx >= 0) {
    const body: string[] = [];
    const first = lines[headerIdx].replace(NARRATION_HEADER, '').trim();
    if (first) body.push(first);
    for (const l of lines.slice(headerIdx + 1)) {
      if (INSTRUCTION_HEADER.test(l)) break;
      body.push(l);
    }
    const narration = body.join(' ').replace(/\s+/g, ' ').trim();
    const instructions = splitSentences([...lines.slice(0, headerIdx), ...lines.slice(headerIdx + 1 + body.length)].join('\n'));
    if (narration.length >= 8) {
      return { kind: instructions.length ? 'mixed' : 'script', narration, instructions, ...(targetDurationSec ? { targetDurationSec } : {}) };
    }
  }

  // 2) Frase a frase.
  const sentences = splitSentences(text);
  const directive: string[] = [];
  const spoken: string[] = [];
  let inInstructionBlock = false;
  for (const s of sentences) {
    if (INSTRUCTION_HEADER.test(stripLead(s))) inInstructionBlock = true;
    if (inInstructionBlock || isDirective(s)) directive.push(s);
    else spoken.push(s);
  }
  if (!directive.length) return { kind: 'script', narration: text, instructions: [], ...(targetDurationSec ? { targetDurationSec } : {}) };

  const spokenText = spoken.join(' ').replace(/\s+/g, ' ').trim();
  const spokenWords = spokenText.split(/\s+/).filter(Boolean).length;
  const directiveWords = directive.join(' ').split(/\s+/).filter(Boolean).length;
  // Lo que queda parece narración real si tiene al menos 2 frases o 12 palabras y no habla del propio vídeo.
  const usable = (spoken.length >= 2 || spokenWords >= 12) && !(spoken.length === 1 && META_HINT.test(spokenText));
  if (!usable || directiveWords > spokenWords * 2.5) {
    const idea = ideaFromInstructions(directive.length ? directive : sentences);
    return { kind: 'instructions', narration: '', instructions: directive, ...(targetDurationSec ? { targetDurationSec } : {}), ...(idea ? { idea } : {}) };
  }
  return { kind: 'mixed', narration: spokenText, instructions: directive, ...(targetDurationSec ? { targetDurationSec } : {}) };
}

/** Palabras habladas aproximadas para una duración (≈ 2,4 palabras/s en español a ritmo de redes). */
export function wordsForDuration(sec: number): number {
  return Math.max(15, Math.min(1400, Math.round(sec * 2.4)));
}
