// Énfasis del acabado para redes: qué palabra se destaca en cada escena y dónde suenan los cortes.
export interface Beat { sceneIndex: number; wordIndex: number; atSec: number; word: string }

const EMPTY = new Set(('a al algo ante aqui asi aun aunque cada como con contra cual cuando de del desde donde durante el ella ellas ellos en entre era es esa ese eso esta estan este esto estos fue ha han hasta hay la las le les lo los mas me mi mientras mucho muy nada ni no nos nuestro o otra otro para pero poco por porque primero que quien se sea segun ser si sin sobre solo son su sus tambien tan tanto te tiene todo tras tu tus un una uno unos y ya yo '
  + 'cuerpo forma manera cosa cosas hacer hazlo puede pueden tienes').split(' '));
const norm = (w: string): string => w.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9%]/g, '');
const NUMBERS = /^(\d+%?|cero|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veinte|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|ciento|mil|millon|millones|doble|triple|mitad)$/;

/** Como máximo una por escena: las cifras primero y, si no, la palabra con contenido más larga. Nunca en los primeros 0,4 s ni en los últimos 0,6 s. */
export function keywordBeats(words: Array<{ w: string; start: number; end: number }>, scenes: Array<{ durationSec: number }>): Beat[] {
  const beats: Beat[] = [];
  let from = 0;
  scenes.forEach((sc, sceneIndex) => {
    const to = from + Math.max(0.8, Math.min(60, Number(sc.durationSec) || 3)); // igual que los subtítulos
    let best: (Beat & { weight: number }) | undefined;
    words.forEach((x, wordIndex) => {
      if (x.start < from + 0.4 || x.start > to - 0.6) return;
      const n = norm(x.w);
      const weight = NUMBERS.test(n) ? 100 : n.length >= 4 && !EMPTY.has(n) ? n.length : 0;
      if (weight > (best?.weight ?? 0)) best = { sceneIndex, wordIndex, atSec: x.start, word: x.w, weight };
    });
    if (best) beats.push({ sceneIndex: best.sceneIndex, wordIndex: best.wordIndex, atSec: best.atSec, word: best.word });
    from = to;
  });
  return beats;
}

/** Cortes entre escenas que llevan un barrido suave: los que no tienen ya un efecto a menos de 0,35 s. Máximo 20 efectos en total. */
export function cutWhooshes(scenes: Array<{ durationSec: number }>, existingMs: number[]): number[] {
  const used = [...existingMs];
  const out: number[] = [];
  let at = 0;
  for (const sc of scenes.slice(0, -1)) {
    at += Math.max(0, Number(sc.durationSec) || 0);
    const ms = Math.max(0, Math.round(at * 1000 - 120)); // empieza justo antes del corte
    if (existingMs.length + out.length >= 20) break;
    if (used.some((u) => Math.abs(u - ms) < 350)) continue;
    used.push(ms);
    out.push(ms);
  }
  return out;
}
