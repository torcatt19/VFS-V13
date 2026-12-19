/**
 * Producción local sin IA: convierte un guion de texto en un plan de escenas (tarjetas tipográficas).
 * Es puro y determinista (sin red, sin claves) para poder probarlo; el endpoint lo orquesta.
 */
export type LocalMood = 'neon_cyber' | 'cinematic' | 'warm_film' | 'dark_moody' | 'clean_bright';

export interface LocalScenePlan {
  index: number;
  text: string;
  durationSec: number;
  mood: LocalMood;
}

export interface LocalProductionPlan {
  scenes: LocalScenePlan[];
  totalDurationSec: number;
}

export const LOCAL_PRODUCTION_LIMITS = {
  minChars: 4,
  maxChars: 2400,
  maxScenes: 15,
  minSceneSec: 3,
  maxSceneSec: 9,
  /** Tamaño cómodo de una escena. Es una preferencia, no un tope: una historia larga agrupa ideas y lo supera. */
  maxSceneChars: 130,
  wordsPerSecond: 2.7,
} as const;

const MOOD_ROTATION: LocalMood[] = ['neon_cyber', 'cinematic', 'warm_film', 'dark_moody'];
const VALID_MOODS = new Set<string>(['neon_cyber', 'cinematic', 'warm_film', 'dark_moody', 'clean_bright']);

const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Parte un texto largo en trozos de hasta `max` caracteres, preferentemente en ; : , y si no por palabras. */
function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const slice = rest.slice(0, max + 1);
    let cut = Math.max(slice.lastIndexOf('; '), slice.lastIndexOf(': '), slice.lastIndexOf(', '));
    if (cut < max * 0.4) cut = slice.lastIndexOf(' ');
    if (cut <= 0) cut = max;
    out.push(norm(rest.slice(0, cut + 1)));
    rest = norm(rest.slice(cut + 1));
  }
  if (rest) out.push(rest);
  return out;
}

export function splitScriptIntoSentences(script: string): string[] {
  const out: string[] = [];
  for (const block of String(script || '').split(/\n+/)) {
    const clean = norm(block);
    if (!clean) continue;
    for (const s of clean.split(/(?<=[.!?…])\s+/)) {
      const t = norm(s);
      if (t) out.push(...splitLong(t, LOCAL_PRODUCTION_LIMITS.maxSceneChars));
    }
  }
  return out;
}

export function planLocalProduction(
  script: string,
  opts: { mood?: LocalMood | 'auto'; maxScenes?: number } = {}
): LocalProductionPlan {
  const L = LOCAL_PRODUCTION_LIMITS;
  const text = String(script || '').replace(/[\0-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ').trim();
  if (text.length < L.minChars) throw new Error('El guion es demasiado corto: escribe al menos una frase.');
  if (text.length > L.maxChars) throw new Error(`El guion es demasiado largo (${text.length} caracteres; máximo ${L.maxChars}).`);
  const maxScenes = Math.max(1, Math.min(L.maxScenes, opts.maxScenes ?? L.maxScenes));

  // 1) Frases; las muy cortas (< 3 palabras) se unen a la siguiente (o a la anterior si son la última)
  let parts = splitScriptIntoSentences(text);
  const merged: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    let cur = parts[i];
    while (wordCount(cur) < 3 && i + 1 < parts.length && cur.length + 1 + parts[i + 1].length <= L.maxSceneChars) {
      cur = `${cur} ${parts[++i]}`;
    }
    if (wordCount(cur) < 3 && merged.length && merged[merged.length - 1].length + 1 + cur.length <= L.maxSceneChars) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${cur}`;
    } else merged.push(cur);
  }
  parts = merged;

  // 2) Si hay demasiadas escenas, une el par contiguo más corto. La historia nunca se rechaza ni se recorta por esto:
  //    quien escribe no tiene que adaptarse al tamaño de una tarjeta.
  while (parts.length > maxScenes) {
    let best = -1;
    let bestLen = Infinity;
    for (let i = 0; i < parts.length - 1; i++) {
      const len = parts[i].length + 1 + parts[i + 1].length;
      if (len < bestLen) {
        best = i;
        bestLen = len;
      }
    }
    parts.splice(best, 2, `${parts[best]} ${parts[best + 1]}`);
  }
  if (!parts.length) throw new Error('No se encontró texto utilizable en el guion.');

  // 3) Duración por lectura y color por rotación
  const fixed = opts.mood && opts.mood !== 'auto' && VALID_MOODS.has(opts.mood) ? (opts.mood as LocalMood) : null;
  const scenes: LocalScenePlan[] = parts.map((t, i) => ({
    index: i,
    text: t,
    // Una escena que agrupa varias ideas dura lo que se tarda en decirlas (antes se cortaba a 9 s).
    durationSec: Math.round(Math.min(Math.max(L.maxSceneSec, wordCount(t) / L.wordsPerSecond), Math.max(L.minSceneSec, wordCount(t) / L.wordsPerSecond + 1.2)) * 100) / 100,
    mood: fixed || MOOD_ROTATION[i % MOOD_ROTATION.length],
  }));
  return { scenes, totalDurationSec: Math.round(scenes.reduce((a, s) => a + s.durationSec, 0) * 100) / 100 };
}
