/**
 * Relojes. Ningún generador dibuja una hora concreta (casi siempre salen las 10:10), así que la esfera no se enseña: se ve el péndulo o el
 * gesto, y la hora exacta la escribe el montaje cuando la voz la dice.
 */
const CLOCK = /\b(?:clock|wristwatch|pocket ?watch|alarm ?clock|stopwatch|watch (?:face|dial))/i;
const TIME_CLAUSE = /,?\s*\b(?:(?:is|are)\s+)?(?:showing|shows|reading|reads|stopped|frozen|marking|marks|set|displaying|displays|pointing|striking|strikes|hands?)\s+(?:(?:exactly|at|to|on|the time)\s+)*(?:\d{1,2}(?::\d{2})?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\s*(?:o'?clock|[ap]\.?m\.?|in the morning|at night))?/gi;

export function hideClockFace(prompt: string): string {
  if (!CLOCK.test(prompt)) return prompt;
  let first = true;
  const swap = (kind: 'wall' | 'wrist') => () => {
    if (!first) return kind === 'wall' ? 'pendulum' : 'wrist';
    first = false;
    return kind === 'wall' ? 'brass clock pendulum swinging in extreme close-up with the dial out of frame' : 'hand covering a watch on the wrist with the dial hidden';
  };
  return prompt
    .replace(TIME_CLAUSE, '')
    .replace(/\bclock ?towers?\b/gi, 'old bell tower')
    .replace(/\b(?:(?:grandfather|antique|old|vintage|wall|wooden|digital|alarm|broken|ornate|round|mantel)\s+)*clocks?(?:\s*'s)?(?:\s+(?:face|dial|hands))?\b/gi, swap('wall'))
    .replace(/\b(?:(?:old|antique|gold|silver)\s+)*(?:wrist|pocket)\s?watch(?:es)?(?:\s+(?:face|dial|hands))?\b|\b(?:stopwatch|watch (?:face|dial))\b/gi, swap('wrist'))
    .replace(/\b(?:a|an)\s+(brass clock|old bell|hand covering)/gi, (_, w: string) => `${/^old/i.test(w) ? 'an' : 'a'} ${w}`)
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Momentos en que la voz dice una hora exacta («las 2:59», «a las 3:00»). «9:16» o «1:1» sueltos no son horas. */
export function spokenTimes(words: Array<{ w: string; start: number; end: number }>): Array<{ label: string; start: number; end: number }> {
  const out: Array<{ label: string; start: number; end: number }> = [];
  words.forEach((x, i) => {
    // Edge entrega «las 3:00» como una sola palabra; otras voces, en dos.
    const said = /^[«"(]*\d/.test(x.w) ? `${words[i - 1]?.w ?? ''} ${x.w}` : x.w;
    const m = /(?:^|[\s«"(])(?:las|la|at)\s+[«"(]*((?:[01]?\d|2[0-3]):[0-5]\d)(?!\d)/i.exec(said);
    if (!m) return;
    const last = out[out.length - 1];
    const start = last ? Math.max(x.start, last.end + 0.05) : x.start;
    out.push({ label: m[1], start, end: Math.max(x.end, start) + 1.3 });
  });
  return out;
}
