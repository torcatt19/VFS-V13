// Tono de la historia: decide si cabe un personaje animado encima. Reglas simples y en dos idiomas.
const DARK: RegExp[] = [
  /\b(terror|horror|miedo|aterra\w*|aterrori\w*|escalofri\w*|fear|terrif\w*)/, /\b(muert[eoa]s?|murio|murieron|fallec\w*|cadaver\w*|death|dead|died|corpse)\b/,
  /\b(asesin\w*|matar\w*|mato|sangre|murder\w*|killer|blood)\b/, /\b(desaparec\w*|secuestr\w*|vanish\w*|disappear\w*|kidnap\w*)/,
  /\b(fantasma\w*|demonio\w*|maldi[ct]\w*|embruj\w*|ghost\w*|demon\w*|curse\w*|haunted)/, /\b(grito\w*|susurr\w*|pesadilla\w*|scream\w*|whisper\w*|nightmare\w*)/,
  /\b(guerra|tragedia|masacre|victima\w*|funeral|luto|war|tragedy|massacre|victims?)\b/, /\b(no tiene cara|detras de ti|sin rostro|behind you|faceless)\b/,
];

/** true si aparecen al menos 3 ideas oscuras DISTINTAS: una palabra suelta («sin miedo») no cuenta. */
export function isSolemnStory(text: string): boolean {
  const t = String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return DARK.filter((re) => re.test(t)).length >= 3;
}
