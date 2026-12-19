// Sondeo de medios para el Inspector: fotogramas, sonoridad y duración con FFmpeg/FFprobe. SOLO LECTURA del vídeo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { assertSafeBinaryPath } from '../../core/security.js';
import { resolveFfprobeBin } from '../../core/config.js';
import type { LabeledImageInput } from '../ai/router.js';
import type { MediaProbe } from './inspector-agent.js';

const execFileAsync = promisify(execFile);
const TIMEOUT_MS = 60_000;
// Lo que se verá en 9:16: el recorte central. Los clips muy panorámicos o muy pequeños salen enteros sobre fondo difuminado
// (ver chooseFraming), así que esos se miran enteros.
const VERTICAL_CROP = "crop='if(gt(iw/ih,2.6)+lt(ih,640),iw,min(iw,ih*9/16))':ih,";

function bins(ffmpegBin?: string): { ffmpeg: string; ffprobe: string } {
  const ffmpeg = assertSafeBinaryPath(ffmpegBin || 'ffmpeg');
  const derived = assertSafeBinaryPath(resolveFfprobeBin(ffmpegBin || 'ffmpeg'));
  const hasSep = derived.includes('/') || derived.includes('\\');
  return { ffmpeg, ffprobe: hasSep && !fs.existsSync(derived) ? 'ffprobe' : derived };
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-inspect-'));
  try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

export function createMediaProbe(ffmpegBin?: string): MediaProbe {
  return {
    async frameJpeg(videoPath, t, width, vertical) {
      const b = bins(ffmpegBin);
      return withTempDir(async (dir) => {
        const out = path.join(dir, 'f.jpg');
        await execFileAsync(b.ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-ss', String(Math.max(0, t)), '-i', videoPath, '-frames:v', '1', '-vf', `${vertical ? VERTICAL_CROP : ''}scale=${Math.max(64, Math.floor(width))}:-2`, '-q:v', '4', out], { shell: false, timeout: TIMEOUT_MS });
        return fs.readFileSync(out);
      });
    },
    async loudness(videoPath) {
      try {
        const b = bins(ffmpegBin);
        let text = '';
        try {
          const r = await execFileAsync(b.ffmpeg, ['-hide_banner', '-nostdin', '-nostats', '-i', videoPath, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { shell: false, timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
          text = r.stderr;
        } catch (err) { text = (err as { stderr?: string }).stderr || ''; }
        const summary = text.slice(text.lastIndexOf('Summary:'));
        const m = summary.match(/I:\s+(-?\d+(?:\.\d+)?)\s+LUFS/);
        if (!m) return undefined;
        const v = Number(m[1]);
        return Number.isFinite(v) ? v : undefined;
      } catch { return undefined; }
    },
    async duration(videoPath) {
      try {
        const b = bins(ffmpegBin);
        const { stdout } = await execFileAsync(b.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', videoPath], { shell: false, timeout: TIMEOUT_MS });
        const v = Number(String(stdout).trim());
        return Number.isFinite(v) && v > 0 ? v : undefined;
      } catch { return undefined; }
    },
  };
}

/** Ancho y alto de un JPEG (marcador SOF); undefined si no se reconoce. */
export function jpegSize(b: Buffer): { width: number; height: number } | undefined {
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const marker = b[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return undefined;
}

/** Une 2-4 fotogramas en una imagen: en fila si son verticales, en cuadrícula de 2 columnas si son horizontales. */
export function createMosaic(ffmpegBin?: string): (images: LabeledImageInput[]) => Promise<LabeledImageInput> {
  return (images) => withTempDir(async (dir) => {
    const bufs = images.map((im) => Buffer.from(im.base64, 'base64'));
    const first = jpegSize(bufs[0]);
    const landscape = !!first && first.width > first.height;
    const [w, h] = landscape ? [640, 360] : [384, 682];
    const cols = landscape ? Math.min(2, images.length) : images.length;
    const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
    bufs.forEach((b, i) => { const f = path.join(dir, `p${i}.jpg`); fs.writeFileSync(f, b); args.push('-i', f); });
    const cells = images.map((_, i) => `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1[c${i}]`);
    const layout = images.map((_, i) => `${(i % cols) * w}_${Math.floor(i / cols) * h}`).join('|');
    const out = path.join(dir, 'mosaic.jpg');
    args.push('-filter_complex', `${cells.join(';')};${images.map((_, i) => `[c${i}]`).join('')}xstack=inputs=${images.length}:layout=${layout}:fill=black[o]`, '-map', '[o]', '-frames:v', '1', '-q:v', '4', out);
    await execFileAsync(bins(ffmpegBin).ffmpeg, args, { shell: false, timeout: TIMEOUT_MS });
    return { label: 'mosaico', base64: fs.readFileSync(out).toString('base64'), mimeType: 'image/jpeg' };
  });
}

/** Audio del vídeo final en MP3 mono 16 kHz (base64) para transcribirlo; undefined si no se puede o pesa > 24 MB. */
export async function extractAudioBase64(videoPath: string, ffmpegBin?: string): Promise<string | undefined> {
  try {
    const b = bins(ffmpegBin);
    return await withTempDir(async (dir) => {
      const out = path.join(dir, 'a.mp3');
      await execFileAsync(b.ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', out], { shell: false, timeout: 120_000 });
      const buf = fs.readFileSync(out);
      return buf.length > 0 && buf.length <= 24 * 1024 * 1024 ? buf.toString('base64') : undefined;
    });
  } catch { return undefined; }
}
