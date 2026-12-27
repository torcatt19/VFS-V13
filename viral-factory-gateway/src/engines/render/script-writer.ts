/**
 * Guion a partir de una idea. Lógica pura: arma el pedido para el modelo de texto, limpia y audita lo que devuelve y,
 * si no hay IA de texto (o falla), usa una PLANTILLA genérica etiquetada como tal. El usuario siempre ve y puede editar el texto antes de producir.
 */
import type { PurposeId } from './director.js';
import { wordsForDuration } from './text-intent.js';

export const IDEA_LIMITS = { min: 8, max: 300 } as const;

const GUIDE: Record<PurposeId, { goal: string; rules: string; sentences: string; cta: string }> = {
  viral: {
    goal: 'un vídeo corto y viral para redes (TikTok/Reels/Shorts)',
    rules: 'Empieza en la primera frase con un gancho visual o pregunta directa que despierte curiosidad inmediata. Desarrolla 3 o 4 situaciones concretas y fáciles de imaginar en cámara. Cierra con un giro o remate memorable, y que la última frase deje una pregunta o una duda que den ganas de comentar o de enviárselo a alguien (sin «sígueme» ni «dale like»).',
    sentences: '5 a 7',
    cta: '¿Tú qué harías? Sígueme para más',
  },
  venta: {
    goal: 'un anuncio breve y persuasivo',
    rules: 'Muestra un problema real y reconocible en la primera frase, presenta la solución con un beneficio concreto y termina con una llamada a la acción clara.',
    sentences: '5 a 7',
    cta: 'Escríbenos hoy',
  },
  educar: {
    goal: 'una explicación clara, práctica y ordenada',
    rules: 'Define el tema en la primera frase, explica los pasos o claves en orden sencillo usando ejemplos concretos y cierra con una idea práctica para recordar.',
    sentences: '6 a 8',
    cta: 'Guarda este vídeo',
  },
  historia: {
    goal: 'una microhistoria narrativa entretenida y visual',
    rules: 'Cuenta una historia con inicio inmediato en medio de la acción, un protagonista con un objetivo claro, obstáculos físicos concretos (qué ve, qué hace, qué peligro enfrenta), un giro y un desenlace cerrado, con un último detalle inquietante o una pregunta que den ganas de comentar (sin «sígueme» ni «dale like»). PROHIBIDO usar tono motivacional de autoayuda o clichés vacíos como "no me rindo", "cada minuto es una batalla" o "la hora de la verdad".',
    sentences: '6 a 8',
    cta: '¿Sobrevivirías 24 horas así?',
  },
};

export function validateIdea(idea: unknown): { ok: true; idea: string } | { ok: false; error: string } {
  const t = String(idea ?? '').replace(/\s+/g, ' ').trim();
  if (t.length < IDEA_LIMITS.min) return { ok: false, error: 'Cuéntame un poco más de tu idea (al menos una frase corta).' };
  if (t.length > IDEA_LIMITS.max) return { ok: false, error: `La idea es muy larga (máximo ${IDEA_LIMITS.max} caracteres). Si ya tienes el texto completo, pégalo en «Tengo el texto».` };
  return { ok: true, idea: t };
}

/** Con `durationSec` (pedida por la persona) el largo del guion se ajusta a esa duración (≈ 2,4 palabras por segundo). */
export function buildScriptPrompt(idea: string, purpose: PurposeId, durationSec?: number): { system: string; user: string } {
  const g = GUIDE[purpose];
  const words = durationSec ? wordsForDuration(durationSec) : 0;
  const sentences = words ? `${Math.max(4, Math.round(words / 13))} a ${Math.max(5, Math.round(words / 10))}` : g.sentences;
  return {
    system: [
      'Eres guionista experto en vídeos cortos en español neutro.',
      `Escribe SOLO el texto hablado de ${g.goal}.`,
      g.rules,
      `Usa ${sentences} frases cortas y directas (máximo 16 palabras cada una), en un solo párrafo${words ? `, unas ${words} palabras en total para durar unos ${durationSec} segundos` : ''}.`,
      'Cada frase debe hacer avanzar la idea con una acción o imagen concreta. Nunca repitas frases ni dejes preguntas sueltas sin sentido.',
      'No uses emojis, hashtags, viñetas, comillas, títulos, corchetes ni indicaciones de escena. Solo las frases que se dirán en voz alta.',
      'No inventes cifras, nombres propios ni promesas que la persona no mencionó.',
    ].join(' '),
    user: `Idea del vídeo: ${idea}`,
  };
}

const normKey = (s: string): string =>
  s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

/** Limpia la respuesta del modelo. Devuelve null si no queda un guion usable (≥ 3 frases). */
export function cleanScript(raw: string, maxChars = 900): string | null {
  let t = String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*(guion|guión|texto|script)\s*[:：-]\s*/i, '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/[#*_>`~]/g, ' ')
    .replace(/^\s*[-•\d]+[.)]?\s+/gm, '')
    .replace(/["“”«»]/g, '')
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  t = t.replace(/^(claro|por supuesto|aquí tienes|aqui tienes|vale)[^.:!?]*[:]\s*/i, '');

  const sentences = t.match(/[¡¿]?[^.!?]+[.!?]+|[^.!?]+$/g)
    ?.map((s) => s.trim())
    .filter((s) => s.length > 2) ?? [];

  if (sentences.length < 3) return null;
  let out = '';
  for (const s of sentences) {
    if ((out + ' ' + s).trim().length > maxChars) break;
    out = (out + ' ' + s).trim();
  }
  return out.split(/[.!?]/).filter((x) => x.trim()).length >= 3 ? out : null;
}

const CLICHE_RE = /\b(la hora de la verdad|no me rindo|cada minuto es una batalla|con valor y determinacion)\b/i;
const ORPHAN_Q_RE = /^¿\s*(como|que|por que|quien|donde)\s*\?$/i;

/** Audita un guion ya limpio para detectar defectos narrativos evidentes antes de aceptarlo. */
export function auditScript(script: string, purpose: PurposeId): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  const sentences = script.match(/[¡¿]?[^.!?]+[.!?]+|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  if (sentences.length < 4) issues.push('demasiado corto (menos de 4 frases)');

  const seen = new Set<string>();
  let hasDup = false;
  for (const s of sentences) {
    const key = normKey(s);
    if (key && seen.has(key)) { hasDup = true; break; }
    if (key) seen.add(key);
  }
  if (hasDup) issues.push('contiene frases repetidas');

  if (sentences.some((s) => ORPHAN_Q_RE.test(s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')))) {
    issues.push('contiene una pregunta suelta sin contexto');
  }
  if ((purpose === 'historia' || purpose === 'viral') && CLICHE_RE.test(script.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) {
    issues.push('usa clichés motivacionales genéricos en lugar de acciones concretas');
  }
  if (!/[.!?]$/.test(script.trim())) issues.push('termina con una frase incompleta');
  return { ok: issues.length === 0, issues };
}

/** Arma un segundo pedido corto para corregir defectos detectados por `auditScript`. */
export function buildScriptRepairPrompt(idea: string, purpose: PurposeId, draft: string, issues: string[], durationSec?: number): { system: string; user: string } {
  const base = buildScriptPrompt(idea, purpose, durationSec);
  return {
    system: base.system,
    user: [
      `Idea original: ${idea}`,
      `Borrador con problemas (${issues.join('; ')}): ${draft}`,
      'Reescribe el guion completo corrigiendo esos problemas. Mantén solo el texto hablado en un párrafo.',
    ].join('\n'),
  };
}

/** Borrador genérico (sin IA). Se etiqueta como plantilla: sirve para no quedarse bloqueado, no como guion final. */
export function templateScript(idea: string, purpose: PurposeId): string {
  const i = idea.replace(/[.!?¡¿]+$/g, '').trim();
  const cap = i.charAt(0).toUpperCase() + i.slice(1);
  switch (purpose) {
    case 'venta': return `${cap}. Si te pasa esto, no eres la única persona. Hay una forma sencilla de resolverlo sin complicarte. Pruébala hoy y compara el resultado. Escríbenos y te ayudamos a empezar.`;
    case 'educar': return `${cap}. Vamos a verlo paso a paso. Primero, entiende la idea principal. Después, mira cómo se aplica en un caso real. Por último, practícalo tú mismo. Guarda este vídeo para repasarlo.`;
    case 'historia': return `${cap}. Todo empieza de golpe y nada sale según lo previsto. Cada objeto cotidiano se convierte en un obstáculo gigante. Justo cuando parece no haber salida, aparece una oportunidad inesperada. ¿Tú qué harías en esa situación?`;
    default: return `${cap}. Casi nadie se detiene a imaginar lo que pasaría realmente. El primer problema llega en cuestión de segundos. Y lo que ocurre al final cambia todo por completo. Sígueme para más historias así.`;
  }
}