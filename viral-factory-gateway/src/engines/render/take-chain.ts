// Continuidad REAL entre tomas: el último fotograma de una toma terminada es el primero de la siguiente, aunque la genere otro motor
// (LTX-2.3 -> Wan 2.2 -> Lightning...). Solo entre escenas seguidas que el Director marcó como la misma acción en el mismo lugar.
import { spawn } from 'node:child_process';
import type { KeyframeImage } from './ai-keyframe.js';

/** Último fotograma de un clip en PNG, o null si no se puede leer (la toma usa entonces su fotograma normal). */
export function lastFrame(ffmpegBin: string, clip: string, timeoutMs = 20_000): Promise<KeyframeImage | null> {
  return new Promise((resolve) => {
    // Desde 0,5 s antes del final, quedándose con el último fotograma que salga.
    const child = spawn(ffmpegBin, ['-hide_banner', '-nostdin', '-v', 'error', '-sseof', '-0.5', '-i', clip, '-an', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], { shell: false, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const out: Buffer[] = [];
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, timeoutMs);
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const all = Buffer.concat(out);
      const at = all.lastIndexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      resolve(code === 0 && at >= 0 && all.length - at > 60 ? { buffer: all.subarray(at), ext: 'png' } : null);
    });
  });
}

/** Recuerda las tomas de UN vídeo y dice con qué imagen debe empezar la que continúa a otra. */
export class TakeChain {
  private readonly clips = new Map<number, string>();
  constructor(private readonly grab: (clip: string) => Promise<KeyframeImage | null>) {}

  remember(scene: number, clipPath: string): void { this.clips.set(scene, clipPath); }

  /** null si la escena no continúa a la anterior, si la anterior no es una toma IA de este vídeo o si no se pudo leer. */
  async startFor(scene: number, continues: boolean | undefined): Promise<KeyframeImage | null> {
    const prev = continues ? this.clips.get(scene - 1) : undefined;
    return prev ? this.grab(prev).catch(() => null) : null;
  }
}
