// Ejecuta un montaje largo de FFmpeg: espera lo que haga falta mientras avanza y corta pronto si se queda parado.
import { spawn } from 'node:child_process';

/** Sin avanzar este tiempo, el montaje está colgado. */
export const STALL_MS = 120_000;

/** Límite total de un montaje según lo que dura el vídeo: entre 10 y 30 minutos. */
export function montageLimitMs(videoSec: number): number {
  const sec = Number.isFinite(videoSec) ? Math.max(0, videoSec) : 0;
  return Math.min(1_800_000, Math.max(600_000, 240_000 + sec * 20_000));
}

/** Fallos por tiempo: repetir el mismo montaje solo duplicaría la espera. */
export const isMontageTimeout = (message: string): boolean => /excedió el tiempo límite|dejó de avanzar|tiempo de espera agotado/i.test(message);

export function runMontage(p: { bin: string; args: string[]; cwd?: string; limitMs: number; stallMs?: number; videoSec?: number; onProgress?: (ratio: number) => void }): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(p.bin, ['-nostats', '-progress', 'pipe:1', ...p.args], { cwd: p.cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const stallMs = p.stallMs ?? STALL_MS;
    let tail = '';
    let pending = '';
    let frame = '';
    let settled = false;
    let stall: NodeJS.Timeout;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(limit);
      clearTimeout(stall);
      if (err) { child.kill('SIGKILL'); reject(err); } else resolve();
    };
    const limit = setTimeout(() => finish(new Error(`FFmpeg excedió el tiempo límite (${Math.round(p.limitMs / 1000)}s).`)), p.limitMs);
    const alive = () => { clearTimeout(stall); stall = setTimeout(() => finish(new Error(`FFmpeg dejó de avanzar (${Math.round(stallMs / 1000)}s sin progreso).`)), stallMs); };
    alive();
    child.stdout.on('data', (c: Buffer) => {
      const lines = (pending + c.toString('utf8')).split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const [key, value = ''] = line.split('=');
        // FFmpeg informa aunque esté parado: solo cuenta como avance si cambian los fotogramas.
        if (key === 'frame' && value.trim() !== frame) { frame = value.trim(); alive(); }
        if (key === 'out_time_us' && p.videoSec && Number(value) > 0) p.onProgress?.(Math.min(1, Number(value) / 1e6 / p.videoSec));
      }
    });
    child.stderr.on('data', (c: Buffer) => { tail = (tail + c.toString('utf8')).slice(-24_576); });
    child.on('error', (err) => finish(err));
    child.on('close', (code) => finish(code === 0 ? undefined : new Error(tail.trim().split('\n').slice(-5).join(' | ') || `FFmpeg exited with code ${code}`)));
  });
}

/**
 * Un montaje que se queda parado se repite una vez con los mismos clips: rendirse obligaría a rehacer el vídeo entero con una
 * ruta peor. Los demás errores (y el límite total) no se repiten: saldrían igual.
 */
export async function retryStalled(work: () => Promise<void>): Promise<void> {
  try { await work(); }
  catch (err) {
    if (!/dejó de avanzar/.test(err instanceof Error ? err.message : '')) throw err;
    await work();
  }
}

let queue: Promise<unknown> = Promise.resolve();
/** De uno en uno: dos montajes a la vez se frenan entre sí. */
export function oneMontageAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
}
