// Tiempos por palabra para los subtítulos cuando la voz no los trae: se toman de la transcripción y se casan con el guion.
export interface TimedWord { w: string; start: number; end: number }

const MIN_MATCH = 0.8;
const norm = (w: string): string => w.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

/**
 * Casa las palabras oídas con el guion: conserva la ortografía del guion y toma los tiempos oídos. null si casa menos del 80 %.
 * Las palabras sin pareja (p. ej. «2» oído como «dos») se reparten el hueco entre sus vecinas.
 */
export function alignWords(script: string, heard: TimedWord[]): TimedWord[] | null {
  const words = script.split(/\s+/).filter((w) => norm(w));
  const ear = heard.filter((h) => norm(h.w) && Number.isFinite(h.start) && Number.isFinite(h.end) && h.end > h.start);
  const n = words.length;
  const m = ear.length;
  if (!n || !m || n * m > 4_000_000) return null;

  // Subsecuencia común más larga entre guion y transcripción.
  const a = words.map(norm);
  const b = ear.map((h) => norm(h.w));
  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  if (lcs[0][0] / n < MIN_MATCH) return null;

  const out: Array<TimedWord | null> = words.map(() => null);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) { out[i] = { w: words[i], start: ear[j].start, end: ear[j].end }; i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++;
    else j++;
  }

  for (let i = 0; i < n; i++) {
    if (out[i]) continue;
    let last = i;
    while (last + 1 < n && !out[last + 1]) last++;
    const count = last - i + 1;
    const next = out[last + 1]?.start;
    let from = i ? out[i - 1]!.end : Math.max(0, (next ?? 0) - 0.3 * count);
    // Sin hueco entre las vecinas: se roba un poco a la anterior para que los tiempos no retrocedan.
    if (next !== undefined && next - from < 0.05 * count) {
      from = Math.max(i ? out[i - 1]!.start : 0, next - 0.05 * count);
      if (i) out[i - 1]!.end = Math.max(out[i - 1]!.start + 0.01, Math.min(out[i - 1]!.end, from));
    }
    const step = Math.max(0.01, ((next ?? from + 0.3 * count) - from) / count);
    for (let k = 0; k < count; k++) out[i + k] = { w: words[i + k], start: from + k * step, end: from + (k + 1) * step };
    i = last;
  }
  return out as TimedWord[];
}

type Transcribe = (p: { audioBase64: string; mimeType: string; wordTimestamps: true }) => Promise<{ words?: TimedWord[] }>;

/** Tiempos reales de cada palabra escuchando la voz. null si no hay transcripción a tiempo o no casa con el guion. */
export async function exactVoiceWords(transcribe: Transcribe, p: { audioBase64: string; mimeType: string; script: string; timeoutMs?: number }): Promise<TimedWord[] | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const heard = await Promise.race([
      transcribe({ audioBase64: p.audioBase64, mimeType: p.mimeType, wordTimestamps: true }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), p.timeoutMs ?? 20_000); }),
    ]);
    return heard?.words?.length ? alignWords(p.script, heard.words) : null;
  } catch { return null; } finally { clearTimeout(timer); }
}
