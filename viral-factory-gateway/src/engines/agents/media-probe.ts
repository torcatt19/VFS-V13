// Sondeo de medios para el Inspector: fotogramas, sonoridad y duración con FFmpeg/FFprobe. SOLO LECTURA del vídeo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { assertSafeBinaryPath } from '../../core/security.js';
import { resolveFfprobeBin } from '../../core/config.js';
import type { MediaProbe } from './inspector-agent.js';

const execFileAsync = promisify(execFile);
const TIMEOUT_MS = 60_000;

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
    async frameJpeg(videoPath, t, width) {
      const b = bins(ffmpegBin);
      return withTempDir(async (dir) => {
        const out = path.join(dir, 'f.jpg');
        await execFileAsync(b.ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-ss', String(Math.max(0, t)), '-i', videoPath, '-frames:v', '1', '-vf', `scale=${Math.max(64, Math.floor(width))}:-2`, '-q:v', '4', out], { shell: false, timeout: TIMEOUT_MS });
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
