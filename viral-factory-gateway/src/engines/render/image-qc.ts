// Control de calidad de IMÁGENES antes de meterlas en el montaje (solo FFmpeg + Node, sin dependencias nuevas, CPU).
// Mide: nitidez (varianza del laplaciano a 720 px de ancho), brillo medio, tamaño real y una huella perceptual (dHash 64 bits)
// para detectar imágenes repetidas dentro del mismo vídeo.
// Calibración REAL (dic. 2026) con 9 imágenes FLUX generadas en el PC del usuario: las que se veían desenfocadas daban 2,6–8,4;
// una nítida (mano escribiendo) 131,8; una foto normal del usuario 711,9. Umbral «borrosa» = 12 (prudente, revisable).
import { spawn } from 'node:child_process';

export const SHARPNESS_MIN = 12;
export const DARK_MAX_Y = 28;
export const BRIGHT_MIN_Y = 232;
export const DUPLICATE_MAX_BITS = 5;
/** Si para cubrir el formato hay que ampliar más que esto, el montaje usa «encajar con fondo difuminado» en vez de recortar. */
export const MAX_COVER_UPSCALE = 1.5;

export type ImageQcFlag = 'borrosa' | 'muy_oscura' | 'quemada' | 'duplicada' | 'resolucion_baja';
export interface ImageQc {
  width: number;
  height: number;
  sharpness: number;
  brightness: number;
  dhash: string;
  coverUpscale: number;
  flags: ImageQcFlag[];
  /** false = no debería entrar en el montaje sin regenerar o buscar otra (resolucion_baja sola NO lo invalida: cambia el encuadre). */
  ok: boolean;
}

function run(bin: string, args: string[], timeoutMs = 60_000): Promise<{ out: Buffer; err: string; code: number }> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.stderr.on('data', (d) => { err = (err + String(d)).slice(-4000); });
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('el análisis de imagen tardó demasiado')); }, timeoutMs);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); resolve({ out: Buffer.concat(chunks), err, code: code ?? 1 }); });
  });
}

/** Varianza del laplaciano y brillo medio de una imagen en gris (bytes 0–255). Función pura. */
export function sharpnessAndBrightness(px: Uint8Array, w: number, h: number): { sharpness: number; brightness: number } {
  let s = 0, s2 = 0, n = 0, y0 = 0;
  for (let i = 0; i < px.length; i++) y0 += px[i];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l = 4 * px[i] - px[i - 1] - px[i + 1] - px[i - w] - px[i + w];
      s += l; s2 += l * l; n++;
    }
  }
  const m = n ? s / n : 0;
  return { sharpness: n ? s2 / n - m * m : 0, brightness: px.length ? y0 / px.length : 0 };
}

/** dHash a partir de 9×8 píxeles en gris: 64 bits en hexadecimal. Función pura. */
export function dhashFrom9x8(px: Uint8Array): string {
  let bits = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += px[y * 9 + x] > px[y * 9 + x + 1] ? '1' : '0';
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

export function hammingHex(a: string, b: string): number {
  if (a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) { let v = parseInt(a[i], 16) ^ parseInt(b[i], 16); while (v) { d += v & 1; v >>= 1; } }
  return d;
}

export function coverUpscaleFor(srcW: number, srcH: number, outW: number, outH: number): number {
  if (srcW <= 0 || srcH <= 0) return 99;
  return Math.max(outW / srcW, outH / srcH);
}

export function judge(m: { width: number; height: number; sharpness: number; brightness: number; dhash: string }, target: { width: number; height: number }, seen: string[] = []): ImageQc {
  const coverUpscale = coverUpscaleFor(m.width, m.height, target.width, target.height);
  const flags: ImageQcFlag[] = [];
  if (m.sharpness < SHARPNESS_MIN) flags.push('borrosa');
  if (m.brightness < DARK_MAX_Y) flags.push('muy_oscura');
  if (m.brightness > BRIGHT_MIN_Y) flags.push('quemada');
  if (seen.some((h) => hammingHex(h, m.dhash) <= DUPLICATE_MAX_BITS)) flags.push('duplicada');
  if (coverUpscale > MAX_COVER_UPSCALE) flags.push('resolucion_baja');
  const ok = !flags.some((f) => f !== 'resolucion_baja');
  return { ...m, sharpness: Math.round(m.sharpness * 10) / 10, brightness: Math.round(m.brightness), coverUpscale: Math.round(coverUpscale * 100) / 100, flags, ok };
}

/** Analiza un archivo de imagen con FFmpeg. `seen` = huellas de imágenes ya usadas en este vídeo. */
export async function analyzeImage(ffmpegBin: string, file: string, target: { width: number; height: number }, seen: string[] = []): Promise<ImageQc> {
  const W = 720;
  const probe = await run(ffmpegBin, ['-hide_banner', '-i', file]);
  const dim = /Stream[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})/.exec(probe.err);
  if (!dim) throw new Error('no se pudo leer la imagen');
  const width = Number(dim[1]);
  const height = Number(dim[2]);
  const g = await run(ffmpegBin, ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', `scale=${W}:-2:flags=area,format=gray`, '-f', 'rawvideo', '-']);
  if (g.code !== 0 || g.out.length < W * 4) throw new Error('no se pudo decodificar la imagen');
  const h = Math.floor(g.out.length / W);
  const sb = sharpnessAndBrightness(g.out, W, h);
  const d = await run(ffmpegBin, ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=9:8:flags=area,format=gray', '-f', 'rawvideo', '-']);
  if (d.out.length < 72) throw new Error('no se pudo calcular la huella de la imagen');
  return judge({ width, height, ...sb, dhash: dhashFrom9x8(d.out) }, target, seen);
}

export const QC_FLAG_TEXT: Record<ImageQcFlag, string> = {
  borrosa: 'imagen borrosa',
  muy_oscura: 'imagen demasiado oscura',
  quemada: 'imagen quemada (casi blanca)',
  duplicada: 'imagen casi igual a otra escena',
  resolucion_baja: 'resolución baja para el formato (se encaja con fondo difuminado en vez de recortar)',
};
