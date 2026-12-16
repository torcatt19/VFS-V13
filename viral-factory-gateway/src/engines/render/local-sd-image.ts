import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface LocalSdGenerateOptions {
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  cfgScale?: number;
  timeoutMs?: number;
}

export interface LocalSdGeneratedImage {
  buffer: Buffer;
  mime: 'image/png';
  ext: 'png';
  model: string;
  width: number;
  height: number;
}

export function resolveLocalSdPaths(cwd = process.cwd()): { exePath: string; modelPath: string } | null {
  const exePath = path.join(cwd, 'local-ai', 'bin', 'sd.exe');
  const modelPath = path.join(cwd, 'local-ai', 'models', 'sd_turbo.safetensors');
  const vcompLocal = path.join(cwd, 'local-ai', 'bin', 'vcomp140.dll');
  const vcompSys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'vcomp140.dll');
  if (fs.existsSync(exePath) && fs.existsSync(modelPath) && (fs.existsSync(vcompLocal) || fs.existsSync(vcompSys))) {
    return { exePath, modelPath };
  }
  return null;
}

function align64(n: number, minVal: number, maxVal: number): number {
  const clamped = Math.max(minVal, Math.min(maxVal, Math.round(n)));
  return Math.max(minVal, Math.round(clamped / 64) * 64);
}

export async function generateLocalSdImage(
  prompt: string,
  opts: LocalSdGenerateOptions = {},
  cwd = process.cwd()
): Promise<LocalSdGeneratedImage> {
  const paths = resolveLocalSdPaths(cwd);
  if (!paths) {
    throw new Error('Motor local sd.exe o modelo sd_turbo.safetensors no encontrado en local-ai/');
  }

  const isPortrait = (opts.height || 896) >= (opts.width || 512);
  const width = align64(opts.width ?? (isPortrait ? 512 : 896), 256, 768);
  const height = align64(opts.height ?? (isPortrait ? 896 : 512), 256, 896);
  const steps = Math.max(1, Math.min(12, opts.steps ?? 4));
  const cfgScale = opts.cfgScale ?? 1.0;
  const seed = typeof opts.seed === 'number' && Number.isFinite(opts.seed) ? Math.floor(opts.seed) : crypto.randomInt(1, 2147483647);
  const threads = Math.max(1, Math.min(16, os.cpus().length || 4));
  const timeoutMs = opts.timeoutMs ?? 240000;

  const tmpDir = path.join(cwd, 'local-ai', 'tmp', 'out');
  fs.mkdirSync(tmpDir, { recursive: true });
  const outFile = path.join(tmpDir, 'sd_' + crypto.randomBytes(8).toString('hex') + '.png');
  const cleanPrompt = String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 700) || 'cinematic scene, detailed lighting, sharp focus';

  const args = [
    '-m', paths.modelPath,
    '-p', cleanPrompt,
    '-W', String(width),
    '-H', String(height),
    '--steps', String(steps),
    '--cfg-scale', String(cfgScale),
    '-s', String(seed),
    '-t', String(threads),
    '-o', outFile,
  ];

  try {
    await execFileAsync(paths.exePath, args, {
      cwd: path.dirname(paths.exePath),
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    });

    if (!fs.existsSync(outFile)) {
      throw new Error('sd.exe finalizo sin generar el archivo PNG de salida');
    }
    const buffer = fs.readFileSync(outFile);
    if (!buffer.length) {
      throw new Error('sd.exe genero un archivo PNG vacio');
    }
    return { buffer, mime: 'image/png', ext: 'png', model: 'sd-turbo-cpu', width, height };
  } finally {
    try { if (fs.existsSync(outFile)) fs.unlinkSync(outFile); } catch {}
  }
}
