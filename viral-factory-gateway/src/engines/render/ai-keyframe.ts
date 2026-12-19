// Fotograma inicial de las tomas de vídeo IA. El motor (LTX-2.3, Wan...) anima esta imagen, así que de ella dependen el encuadre
// y la identidad de los personajes. Los que se repiten salen de una FICHA visual única por vídeo (FLUX.2 klein con referencias).
import { spawn } from 'node:child_process';

export interface CastMember { id: string; look: string }
export interface KeyframeImage { buffer: Buffer; ext: string }
export interface KeyframeGenerator {
  remaining(): number;
  generate(prompt: string, opts: { width: number; height: number; references?: Buffer[] }): Promise<KeyframeImage>;
}

/** Referencias que admite klein por imagen. */
export const MAX_CAST_REFS = 3;

/** Lista limpia de personajes (datos que llegan de fuera). */
export function sanitizeCast(raw: unknown): CastMember[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CastMember[] = [];
  for (const c of raw) {
    const o = (c && typeof c === 'object' ? c : {}) as { id?: unknown; look?: unknown };
    const id = typeof o.id === 'string' ? o.id.trim().toLowerCase().slice(0, 40) : '';
    const look = typeof o.look === 'string' ? o.look.trim().slice(0, 220) : '';
    if (id && look.length >= 10 && !out.some((x) => x.id === id)) out.push({ id, look });
    if (out.length >= MAX_CAST_REFS) break;
  }
  return out.length ? out : undefined;
}

export const castPrefix = (cast: CastMember[]): string => `${cast.map((c) => c.look).join('; ')}. `;

const sheetPrompt = (look: string): string => `Character reference photo: ${look}. Full body, standing, front view, the whole figure visible from head to feet, plain light grey studio background, even soft light, photorealistic`;
const FRAME = 'One single continuous cinematic photograph that fills the entire frame edge to edge, each person appears only once, no collage, no split screen, no panels';

/** Prompt del fotograma: con personajes fijos dice qué imagen es quién y describe solo la acción. */
export function keyframePrompt(prompt: string, cast: CastMember[] = []): string {
  if (!cast.length) return `${prompt}. ${FRAME}`;
  const prefix = castPrefix(cast);
  const action = prompt.startsWith(prefix) ? prompt.slice(prefix.length) : prompt;
  const who = cast.map((c, i) => `Image ${i + 1} is this character: ${c.look}.`).join(' ');
  return `${who} Keep ${cast.length > 1 ? 'these exact characters' : 'this exact character'}, identical in face, body, materials, clothes and colours. New scene: ${action}. ${FRAME}`;
}

/** Filas y columnas casi negras pegadas al borde (cine «letterbox»). `gray`: imagen w×h de 8 bits. */
export function findBars(gray: Uint8Array, w: number, h: number): { top: number; bottom: number; left: number; right: number } {
  const dark = (idx: (k: number) => number, n: number): boolean => {
    let sum = 0;
    let max = 0;
    for (let k = 0; k < n; k++) { const v = gray[idx(k)]; sum += v; if (v > max) max = v; }
    return sum / n < 8 && max < 28;
  };
  const row = (y: number) => dark((x) => y * w + x, w);
  const col = (x: number) => dark((y) => y * w + x, h);
  const run = (test: (i: number) => boolean, n: number, fromEnd: boolean): number => { let k = 0; while (k < n && test(fromEnd ? n - 1 - k : k)) k++; return k; };
  // Por pares: una franja de cine está en los dos lados. Solo un borde oscuro es la propia escena (un techo, la noche).
  const pair = (a: number, b: number, n: number): [number, number] => (a / n >= 0.012 && b / n >= 0.012 && (a + b) / n <= 0.5 ? [a, b] : [0, 0]);
  const [top, bottom] = pair(run(row, h, false), run(row, h, true), h);
  const [left, right] = pair(run(col, w, false), run(col, w, true), w);
  return { top, bottom, left, right };
}

function ff(bin: string, args: string[], input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['-hide_banner', '-v', 'error', ...args], { shell: false, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const out: Buffer[] = [];
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('tiempo agotado')); }, 20_000);
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(Buffer.concat(out)); else reject(new Error(`ffmpeg ${code}`)); });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

/** Quita las franjas negras de una imagen y la deja al tamaño pedido. Sin franjas, o si algo falla, la devuelve tal cual. */
export async function trimBars(ffmpegBin: string, img: KeyframeImage, width: number, height: number): Promise<KeyframeImage & { trimmed?: boolean }> {
  try {
    const W = 144;
    const H = Math.round((W * height) / width / 2) * 2;
    const gray = await ff(ffmpegBin, ['-i', 'pipe:0', '-frames:v', '1', '-vf', `scale=${W}:${H}`, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], img.buffer);
    if (gray.length < W * H) return img;
    const b = findBars(gray, W, H);
    if (!b.top && !b.left) return img;
    // Un punto más por lado: el borde de la franja suele quedar difuminado.
    const pad = (n: number) => (n ? n + 1 : 0);
    const [t, bo, l, r] = [pad(b.top) / H, pad(b.bottom) / H, pad(b.left) / W, pad(b.right) / W];
    const vf = `crop=iw*${(1 - l - r).toFixed(4)}:ih*${(1 - t - bo).toFixed(4)}:iw*${l.toFixed(4)}:ih*${t.toFixed(4)},scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height}`;
    const buffer = await ff(ffmpegBin, ['-i', 'pipe:0', '-frames:v', '1', '-vf', vf, '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], img.buffer);
    return buffer.length > 1000 ? { buffer, ext: 'png', trimmed: true } : img;
  } catch {
    return img;
  }
}

/** Fotogramas de UN vídeo: guarda las fichas para que cada personaje sea el mismo en todas sus escenas. */
export class KeyframeStudio {
  private readonly sheets = new Map<string, Promise<Buffer>>();
  constructor(private readonly gen: KeyframeGenerator, private readonly ffmpegBin: string) {}

  private sheet(c: CastMember): Promise<Buffer> {
    let p = this.sheets.get(c.id);
    if (!p) {
      p = this.gen.generate(sheetPrompt(c.look), { width: 512, height: 512 }).then((i) => i.buffer);
      p.catch(() => this.sheets.delete(c.id)); // un fallo pasajero no condena al personaje en las demás escenas
      this.sheets.set(c.id, p);
    }
    return p;
  }

  /** null = no hay generador disponible: el motor de vídeo usa su propio fotograma de respaldo. */
  async make(prompt: string, cast: CastMember[], size: { width: number; height: number }): Promise<(KeyframeImage & { usedCast: string[] }) | null> {
    const who = cast.slice(0, MAX_CAST_REFS);
    const missing = who.filter((c) => !this.sheets.has(c.id)).length;
    if (this.gen.remaining() < missing + 1) return null;
    const references = await Promise.all(who.map((c) => this.sheet(c)));
    const img = await this.gen.generate(keyframePrompt(prompt, who), { ...size, ...(references.length ? { references } : {}) });
    return { ...(await trimBars(this.ffmpegBin, img, size.width, size.height)), usedCast: who.map((c) => c.id) };
  }
}

/** Instrucciones de movimiento para animar el fotograma: sin ellas los personajes flotan o cambian de forma. */
export function motionPrompt(prompt: string, hasCast: boolean): string {
  return `${prompt}. One continuous shot, physically plausible natural motion with real weight and contact with the ground${hasCast ? ', the characters keep exactly the same appearance as in the first frame and stay in view' : ''}`;
}
