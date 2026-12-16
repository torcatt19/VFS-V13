import fs from 'node:fs';
import { ALL_FORMATS, BufferSource, FilePathSource, Input } from 'mediabunny';

export interface MediaProbeResult {
  kind: 'video' | 'audio' | 'image' | 'unknown';
  durationSec?: number;
  durationMs?: number;
  width?: number;
  height?: number;
  aspectRatio?: '9:16' | '16:9' | '1:1';
  hasVideo: boolean;
  hasAudio: boolean;
  codec?: string;
  probedBy: 'mediabunny' | 'image_header' | 'wav_header' | 'none';
}

export function classifyAspectRatio(width?: number, height?: number): '9:16' | '16:9' | '1:1' | undefined {
  if (!width || !height || width <= 0 || height <= 0) return undefined;
  const ratio = width / height;
  if (ratio > 1.15) return '16:9';
  if (ratio < 0.85) return '9:16';
  return '1:1';
}

export function probeImageDimensions(buf: Buffer): { width: number; height: number } | null {
  if (!buf || buf.length < 12) return null;

  // PNG (signature 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at 16..24)
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
  }

  // GIF (GIF87a / GIF89a)
  if (buf.length >= 10 && buf.subarray(0, 3).toString('ascii') === 'GIF') {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    if (width > 0 && height > 0) return { width, height };
  }

  // WebP (RIFF....WEBP)
  if (
    buf.length >= 30 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const chunk = buf.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8X' && buf.length >= 30) {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      if (width > 0 && height > 0) return { width, height };
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const b0 = buf[21];
      const b1 = buf[22];
      const b2 = buf[23];
      const b3 = buf[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      if (width > 0 && height > 0) return { width, height };
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    }
  }

  // JPEG (FF D8 ... SOF0..SOF3)
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        i += 2;
        continue;
      }
      if (i + 3 >= buf.length) break;
      const segLen = buf.readUInt16BE(i + 2);
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (i + 8 < buf.length) {
          const height = buf.readUInt16BE(i + 5);
          const width = buf.readUInt16BE(i + 7);
          if (width > 0 && height > 0) return { width, height };
        }
        break;
      }
      if (segLen < 2) break;
      i += 2 + segLen;
    }
  }

  return null;
}

function probeWavHeaderDurationSec(buf: Buffer): number | undefined {
  if (buf.length < 44 || buf.subarray(0, 4).toString('ascii') !== 'RIFF') return undefined;
  if (buf.subarray(8, 12).toString('ascii') !== 'WAVE') return undefined;
  const byteRate = buf.readUInt32LE(28);
  if (!byteRate) return undefined;
  let offset = 12;
  let dataSize = buf.length - 44;
  while (offset + 8 <= buf.length) {
    const id = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'data') {
      dataSize = Math.min(size, Math.max(0, buf.length - (offset + 8)));
      break;
    }
    offset += 8 + size + (size % 2);
  }
  return Number(Math.max(0.05, dataSize / byteRate).toFixed(3));
}

/**
 * Probes audio/video/image files or buffers cleanly in TypeScript using `mediabunny`
 * (duration in ms, width/height, codecs) with binary image/WAV header fallbacks.
 */
export async function probeMediaWithMediabunny(target: string | Buffer): Promise<MediaProbeResult> {
  if (typeof target === 'string') {
    if (!target || !fs.existsSync(target)) {
      return { kind: 'unknown', hasVideo: false, hasAudio: false, probedBy: 'none' };
    }
    // Fast image header detection for still images / animated GIFs
    if (/\.(png|jpe?g|webp|gif)$/i.test(target)) {
      const head = fs.readFileSync(target);
      const dims = probeImageDimensions(head);
      if (dims) {
        return {
          kind: 'image',
          width: dims.width,
          height: dims.height,
          aspectRatio: classifyAspectRatio(dims.width, dims.height),
          hasVideo: true,
          hasAudio: false,
          probedBy: 'image_header',
        };
      }
    }
  } else {
    const dims = probeImageDimensions(target);
    if (dims) {
      return {
        kind: 'image',
        width: dims.width,
        height: dims.height,
        aspectRatio: classifyAspectRatio(dims.width, dims.height),
        hasVideo: true,
        hasAudio: false,
        probedBy: 'image_header',
      };
    }
  }

  let input: Input | null = null;
  try {
    const source =
      typeof target === 'string'
        ? new FilePathSource(target)
        : new BufferSource(new Uint8Array(target.buffer, target.byteOffset, target.byteLength));
    input = new Input({ formats: ALL_FORMATS, source });

    const [durationRaw, vTrack, aTrack] = await Promise.all([
      input.computeDuration().catch(() => null),
      input.getPrimaryVideoTrack().catch(() => null),
      input.getPrimaryAudioTrack().catch(() => null),
    ]);

    const durationSec =
      typeof durationRaw === 'number' && Number.isFinite(durationRaw) && durationRaw > 0
        ? Number(durationRaw.toFixed(3))
        : undefined;
    const durationMs = durationSec !== undefined ? Math.round(durationSec * 1000) : undefined;

    let width: number | undefined;
    let height: number | undefined;
    let codec: string | undefined;

    if (vTrack) {
      width = (await vTrack.getDisplayWidth().catch(() => 0)) || vTrack.codedWidth || undefined;
      height = (await vTrack.getDisplayHeight().catch(() => 0)) || vTrack.codedHeight || undefined;
      codec = (await vTrack.getCodec().catch(() => null)) || undefined;
    } else if (aTrack) {
      codec = (await aTrack.getCodec().catch(() => null)) || undefined;
    }

    return {
      kind: vTrack ? 'video' : aTrack ? 'audio' : 'unknown',
      durationSec,
      durationMs,
      width,
      height,
      aspectRatio: classifyAspectRatio(width, height),
      hasVideo: Boolean(vTrack),
      hasAudio: Boolean(aTrack),
      codec,
      probedBy: 'mediabunny',
    };
  } catch {
    // Fallback to WAV RIFF header parsing if Buffer/file is WAV
    try {
      const buf = typeof target === 'string' ? fs.readFileSync(target) : target;
      const wavDur = probeWavHeaderDurationSec(buf);
      if (wavDur !== undefined) {
        return {
          kind: 'audio',
          durationSec: wavDur,
          durationMs: Math.round(wavDur * 1000),
          hasVideo: false,
          hasAudio: true,
          codec: 'pcm',
          probedBy: 'wav_header',
        };
      }
    } catch {
      // ignore
    }
    return { kind: 'unknown', hasVideo: false, hasAudio: false, probedBy: 'none' };
  } finally {
    try {
      input?.dispose();
    } catch {
      // ignore dispose errors
    }
  }
}
