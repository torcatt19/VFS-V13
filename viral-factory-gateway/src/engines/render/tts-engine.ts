import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { resolveFfprobeBin, type GatewayConfig } from '../../core/config.js';
import type { KeyPoolManager } from '../../core/key-pool.js';
import type { PersistedMediaAsset, PersistentStateStore } from '../../core/state-store.js';
import { assertSafeBinaryPath, redactSecrets } from '../../core/security.js';
import { LOCAL_UPLOAD_DIR, ensureTempDirs, resolveSafeFile } from './ffmpeg-local.js';
import { probeMediaWithMediabunny } from './mediabunny-probe.js';

const execFileAsync = promisify(execFile);

export type TtsProviderId = 'edge_tts' | 'local_windows' | 'gemini' | 'openai' | 'elevenlabs';

export interface TtsRequest {
  text: string;
  provider?: TtsProviderId | 'auto';
  voiceId?: string;
  style?: string;
  model?: string;
  rate?: number;
  projectId?: string;
}

export interface TtsResponse {
  provider: TtsProviderId;
  mimeType: string;
  audioBase64: string;
  audioUrl?: string;
  durationSec?: number;
  durationMs?: number;
  words?: Array<{ w: string; start: number; end: number }>;
  /** El motor no dio tiempos por palabra: `words` es un reparto aproximado. */
  wordsEstimated?: boolean;
}

export interface SceneTtsInput {
  id: string;
  narration: string;
}

export interface SceneTtsTiming {
  id: string;
  spokenSec: number;
  spokenMs: number;
  durationSec: number;
  durationMs: number;
  startSec: number;
  endSec: number;
}

export interface SceneTtsBatchRequest {
  scenes: SceneTtsInput[];
  provider?: TtsProviderId | 'auto';
  voiceId?: string;
  style?: string;
  model?: string;
  rate?: number;
  padAfterSceneSec?: number;
  projectId?: string;
}

export interface SceneTtsBatchResponse {
  provider: TtsProviderId;
  mimeType: string;
  audioUrl: string;
  audioBase64?: string;
  totalDurationSec: number;
  totalDurationMs: number;
  sceneTimings: SceneTtsTiming[];
  words: Array<{ w: string; start: number; end: number }>;
  /** Alguna escena lleva tiempos por palabra aproximados. */
  wordsEstimated?: boolean;
}

const CURATED_VOICES = {
  edge_tts: [
    { id: 'es-MX-DaliaNeural', name: 'Dalia (Español México · Edge Neural $0)', provider: 'edge_tts' },
    { id: 'es-ES-AlvaroNeural', name: 'Álvaro (Español España · Edge Neural $0)', provider: 'edge_tts' },
    { id: 'es-AR-TomasNeural', name: 'Tomás (Español Argentina · Edge Neural $0)', provider: 'edge_tts' },
    { id: 'es-CO-GonzaloNeural', name: 'Gonzalo (Español Colombia · Edge Neural $0)', provider: 'edge_tts' },
    { id: 'en-US-AndrewNeural', name: 'Andrew (Inglés US · Edge Neural $0)', provider: 'edge_tts' },
    { id: 'en-US-AvaNeural', name: 'Ava (Inglés US · Edge Neural $0)', provider: 'edge_tts' },
  ],
  local_windows: [
    { id: 'Microsoft Helena Desktop', name: 'Helena (Español · Windows $0)', provider: 'local_windows' },
    { id: 'Microsoft Zira Desktop', name: 'Zira (Inglés · Windows $0)', provider: 'local_windows' },
    { id: 'local-windows-es', name: 'Auto Español · Helena ($0)', provider: 'local_windows' },
    { id: 'local-windows-en', name: 'Auto Inglés · Zira ($0)', provider: 'local_windows' },
  ],
  gemini: [
    { id: 'Puck', name: 'Puck (Enérgica)', provider: 'gemini' },
    { id: 'Kore', name: 'Kore (Firme)', provider: 'gemini' },
    { id: 'Charon', name: 'Charon (Grave)', provider: 'gemini' },
    { id: 'Aoede', name: 'Aoede (Suave)', provider: 'gemini' },
    { id: 'Zephyr', name: 'Zephyr (Brillante)', provider: 'gemini' },
  ],
  openai: [
    { id: 'nova', name: 'Nova (Natural)', provider: 'openai' },
    { id: 'alloy', name: 'Alloy (Neutral)', provider: 'openai' },
    { id: 'onyx', name: 'Onyx (Profunda)', provider: 'openai' },
    { id: 'shimmer', name: 'Shimmer (Expresiva)', provider: 'openai' },
  ],
};

class HttpTtsError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryAfterSec?: number
  ) {
    super(message);
  }
}

function parseRetryAfter(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function escapeXmlForSsml(input: string): string {
  return String(input || '')
    .replace(/[\0-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseEdgeWordBoundaryMetadata(
  chunks: Buffer[]
): Array<{ w: string; start: number; end: number }> {
  const words: Array<{ w: string; start: number; end: number }> = [];
  for (const chunk of chunks) {
    const raw = chunk.toString('utf8').trim();
    if (!raw) continue;
    // Edge TTS may emit one or concatenated JSON frames
    const candidates = raw
      .split(/(?<=\})\s*(?=\{)/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of candidates) {
      try {
        const parsed = JSON.parse(part) as {
          Metadata?: Array<{
            Type?: string;
            Data?: {
              Offset?: number;
              Duration?: number;
              text?: { Text?: string };
            };
          }>;
        };
        for (const item of parsed.Metadata || []) {
          if (item.Type !== 'WordBoundary' || !item.Data?.text?.Text) continue;
          const wordText = String(item.Data.text.Text).trim();
          if (!wordText) continue;
          const offsetSec = Number(item.Data.Offset || 0) / 10_000_000;
          const durSec = Math.max(0.06, Number(item.Data.Duration || 0) / 10_000_000);
          words.push({
            w: wordText,
            start: Number(offsetSec.toFixed(3)),
            end: Number((offsetSec + durSec).toFixed(3)),
          });
        }
      } catch {
        // ignore partial non-JSON frame
      }
    }
  }
  return words;
}

export function wrapPcm16ToWavIfNeeded(
  buf: Buffer,
  mimeType: string
): { buffer: Buffer; mimeType: string } {
  const isRiff = buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF';
  if (isRiff) {
    return { buffer: buf, mimeType: 'audio/wav' };
  }
  if (!/pcm|l16/i.test(mimeType)) {
    return { buffer: buf, mimeType };
  }

  const rateMatch = mimeType.match(/rate=(\d+)/i);
  const sampleRate = Math.max(8000, Math.min(96000, Number(rateMatch?.[1]) || 24000));
  const channels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + buf.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(buf.length, 40);

  return { buffer: Buffer.concat([header, buf]), mimeType: 'audio/wav' };
}

interface ParsedWavFormat {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  byteRate: number;
  pcmData: Buffer;
}

function parsePcmWav(wavBuf: Buffer): ParsedWavFormat | null {
  if (wavBuf.length < 44 || wavBuf.subarray(0, 4).toString('ascii') !== 'RIFF') {
    return null;
  }
  if (wavBuf.subarray(8, 12).toString('ascii') !== 'WAVE') {
    return null;
  }
  const channels = wavBuf.readUInt16LE(22);
  const sampleRate = wavBuf.readUInt32LE(24);
  const byteRate = wavBuf.readUInt32LE(28);
  const bitsPerSample = wavBuf.readUInt16LE(34);
  if (!byteRate || !sampleRate || !channels) return null;

  let offset = 12;
  let dataStart = 44;
  let dataSize = wavBuf.length - 44;
  while (offset + 8 <= wavBuf.length) {
    const chunkId = wavBuf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = wavBuf.readUInt32LE(offset + 4);
    if (chunkId === 'data') {
      dataStart = offset + 8;
      dataSize = Math.min(chunkSize, Math.max(0, wavBuf.length - dataStart));
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return {
    sampleRate,
    channels,
    bitsPerSample,
    byteRate,
    pcmData: wavBuf.subarray(dataStart, dataStart + dataSize),
  };
}

export function computeWavDurationSec(wavBuf: Buffer): number | undefined {
  const parsed = parsePcmWav(wavBuf);
  if (!parsed) return undefined;
  return Number(Math.max(0.15, parsed.pcmData.length / parsed.byteRate).toFixed(3));
}

export async function probeAudioDurationSec(
  target: string | Buffer,
  ffmpegBin: string
): Promise<number | undefined> {
  // Primary: pure TypeScript exact duration probe via Mediabunny
  const mb = await probeMediaWithMediabunny(target);
  if (mb.durationSec && mb.durationSec > 0) {
    return mb.durationSec;
  }

  // Secondary fallback: WAV header or sibling ffprobe
  if (Buffer.isBuffer(target)) {
    return computeWavDurationSec(target);
  }

  try {
    if (fs.existsSync(target)) {
      const head = fs.readFileSync(target);
      const wavDur = computeWavDurationSec(head);
      if (wavDur !== undefined) return wavDur;
    }
    const probeBin = assertSafeBinaryPath(resolveFfprobeBin(ffmpegBin));
    const { stdout } = await execFileAsync(
      probeBin,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', target],
      { shell: false, timeout: 6000 }
    );
    const val = Number.parseFloat(String(stdout || '').trim());
    return Number.isFinite(val) && val > 0 ? Number(val.toFixed(3)) : undefined;
  } catch {
    return undefined;
  }
}

export function buildSilentWavBuffer(durationSec: number, sampleRate = 22050, channels = 1, bitsPerSample = 16): Buffer {
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const numSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataSize = numSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

export function concatUniformPcmWavs(segments: Array<{ wav: Buffer; padAfterSec: number }>): Buffer | null {
  const parsedList = segments.map((s) => ({ parsed: parsePcmWav(s.wav), padAfterSec: s.padAfterSec }));
  if (parsedList.length === 0 || parsedList.some((x) => !x.parsed)) return null;

  const first = parsedList[0].parsed!;
  const uniform = parsedList.every(
    (x) =>
      x.parsed!.sampleRate === first.sampleRate &&
      x.parsed!.channels === first.channels &&
      x.parsed!.bitsPerSample === first.bitsPerSample
  );
  if (!uniform) return null;

  const blockAlign = first.channels * (first.bitsPerSample / 8);
  const chunks: Buffer[] = [];
  let totalDataSize = 0;

  for (const item of parsedList) {
    const pcm = item.parsed!.pcmData;
    chunks.push(pcm);
    totalDataSize += pcm.length;

    const padSamples = Math.max(0, Math.round(item.padAfterSec * first.sampleRate));
    if (padSamples > 0) {
      const sil = Buffer.alloc(padSamples * blockAlign);
      chunks.push(sil);
      totalDataSize += sil.length;
    }
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + totalDataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(first.channels, 22);
  header.writeUInt32LE(first.sampleRate, 24);
  header.writeUInt32LE(first.byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(first.bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(totalDataSize, 40);

  return Buffer.concat([header, ...chunks]);
}

export interface ElevenAlignment { characters?: string[]; character_start_times_seconds?: number[]; character_end_times_seconds?: number[] }
/** Palabras con su tiempo real a partir de las letras que devuelve ElevenLabs. Vacío si la respuesta no cuadra. */
export function wordsFromAlignment(a: ElevenAlignment | null | undefined): Array<{ w: string; start: number; end: number }> {
  const chars = a?.characters ?? [], from = a?.character_start_times_seconds ?? [], to = a?.character_end_times_seconds ?? [];
  if (!chars.length || chars.length !== from.length || chars.length !== to.length) return [];
  const out: Array<{ w: string; start: number; end: number }> = [];
  let cur: { w: string; start: number; end: number } | null = null;
  chars.forEach((c, i) => {
    if (/\s/.test(c)) { cur = null; return; }
    if (!cur) out.push(cur = { w: '', start: Number(from[i].toFixed(3)), end: 0 });
    cur.w += c;
    cur.end = Number(to[i].toFixed(3));
  });
  return out.filter((x) => /[\p{L}\p{N}]/u.test(x.w));
}

export function estimateWordTimings(
  text: string,
  durationSec: number,
  offsetSec = 0
): Array<{ w: string; start: number; end: number }> {
  const tokens = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || durationSec <= 0) return [];
  const weights = tokens.map((w) => Math.max(1, w.replace(/[^a-zA-Z0-9áéíóúñü]/gi, '').length) + 1.5);
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  let cursor = 0;
  return tokens.map((w, i) => {
    const slice = (weights[i] / totalWeight) * durationSec;
    const start = Number((offsetSec + cursor).toFixed(3));
    cursor += slice;
    const end = Number((offsetSec + Math.min(durationSec, cursor)).toFixed(3));
    return { w, start, end: Number(Math.max(start + 0.05, end).toFixed(3)) };
  });
}

function detectPreferredLanguage(text: string, voiceId?: string): 'es' | 'en' {
  const hint = String(voiceId || '').toLowerCase();
  if (hint.includes('zira') || hint.endsWith('-en') || hint.startsWith('en-') || hint.includes('english')) return 'en';
  if (hint.includes('helena') || hint.endsWith('-es') || hint.startsWith('es-') || hint.includes('spanish')) return 'es';
  const hasSpanishSignals = /[áéíóúñü¿¡]|\b(que|para|como|pero|con|los|las|una|este|esta|porque|cuando|sobre|del|por|sin|uno|dos|todo|nada|bajo|entre)\b/i.test(text);
  if (hasSpanishSignals) return 'es';
  const hasEnglishSignals = /\b(the|and|with|this|that|your|from|have|will|what|when|how|are|you)\b/i.test(text);
  return hasEnglishSignals ? 'en' : 'es';
}

function resolveEdgeVoiceName(text: string, voiceId?: string): string {
  const clean = String(voiceId || '').trim();
  if (/^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+Neural$/.test(clean)) {
    return clean;
  }
  const lang = detectPreferredLanguage(text, voiceId);
  return lang === 'en' ? 'en-US-AndrewNeural' : 'es-MX-DaliaNeural';
}

function formatEdgeProsodyRate(rate?: number): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '+5%';
  // Accept multiplier (e.g. 1.1 -> +10%) or delta integer (-3..4 from Windows rate slider)
  if (rate >= 0.5 && rate <= 2.0) {
    const pct = Math.round((rate - 1) * 100);
    return `${pct >= 0 ? '+' : ''}${Math.max(-35, Math.min(45, pct))}%`;
  }
  const pct = Math.round(rate * 6);
  return `${pct >= 0 ? '+' : ''}${Math.max(-35, Math.min(45, pct))}%`;
}

export function mapRateToWindowsSapi(rate?: number): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return 0;
  if (rate >= 0.5 && rate <= 2.0) {
    return Math.max(-4, Math.min(5, Math.round((rate - 1) * 5)));
  }
  return Math.max(-5, Math.min(5, Math.round(rate)));
}

export class TtsEngine {
  constructor(
    private readonly config: GatewayConfig,
    private readonly keyPool: KeyPoolManager,
    private readonly stateStore?: PersistentStateStore
  ) {}

  async listVoices(): Promise<Array<{ id: string; name: string; provider: string }>> {
    const localVoices = process.platform === 'win32' ? CURATED_VOICES.local_windows : [];
    const voices: Array<{ id: string; name: string; provider: string }> = [
      ...CURATED_VOICES.edge_tts,
      ...localVoices,
      ...CURATED_VOICES.gemini,
      ...CURATED_VOICES.openai,
    ];

    const poolStatus = this.keyPool.getStatus('elevenlabs');
    const hasElevenKey = Boolean((Array.isArray(poolStatus) && poolStatus.length > 0) || process.env.ELEVENLABS_API_KEY || process.env.ELEVENLABS_API_KEYS);
    const defaultVoiceId = ((this.config as { elevenLabsDefaultVoiceId?: string }).elevenLabsDefaultVoiceId || process.env.ELEVENLABS_DEFAULT_VOICE_ID || '').trim();

    if (hasElevenKey) {
      let addedFromApi = false;
      const acquired = this.keyPool.acquire('elevenlabs');
      if (acquired?.key) {
        try {
          const resp = await fetch('https://api.elevenlabs.io/v1/voices', {
            headers: { 'xi-api-key': acquired.key },
            signal: AbortSignal.timeout(6_000), // sin esto, la lista de voces del Studio esperaba sin fin si ElevenLabs no contestaba
          });
          if (resp.ok) {
            const data = (await resp.json()) as { voices?: Array<{ voice_id?: string; name?: string }> };
            for (const v of data.voices || []) {
              if (v.voice_id) {
                voices.push({
                  id: v.voice_id,
                  name: `${v.name || v.voice_id} (ElevenLabs)`,
                  provider: 'elevenlabs',
                });
                addedFromApi = true;
              }
            }
            this.keyPool.recordSuccess('elevenlabs', acquired.index);
          }
        } catch {
          // Respaldo silencioso al voice_id configurado
        }
      }
      if (!addedFromApi && defaultVoiceId) {
        voices.push({
          id: defaultVoiceId,
          name: 'Voz clonada / por defecto (ElevenLabs)',
          provider: 'elevenlabs',
        });
      }
    }

    return voices;
  }

  private saveAudioFile(
    rawBuf: Buffer,
    mimeType: string,
    licenseId?: string,
    provider = 'tts'
  ): { url: string; filePath: string } | undefined {
    try {
      ensureTempDirs();
      const isRiffWav = rawBuf.length >= 4 && rawBuf.subarray(0, 4).toString('ascii') === 'RIFF';
      const ext = isRiffWav || mimeType.includes('wav') || mimeType.includes('L16') ? 'wav' : 'mp3';
      const fileName = `tts_${crypto.randomBytes(6).toString('hex')}.${ext}`;
      const dest = resolveSafeFile(LOCAL_UPLOAD_DIR, fileName);
      fs.writeFileSync(dest, rawBuf);
      const url = `/v1/media/uploads/${fileName}`;
      if (licenseId && this.stateStore) {
        const asset: PersistedMediaAsset = {
          id: `ast_${crypto.randomBytes(6).toString('hex')}`,
          licenseId,
          kind: 'audio',
          provider,
          url,
          localPath: dest,
          createdAt: new Date().toISOString(),
        };
        this.stateStore.saveAsset(asset);
      }
      return { url, filePath: dest };
    } catch {
      return undefined;
    }
  }

  private async synthesizeEdgeTts(
    text: string,
    voiceId?: string,
    licenseId?: string,
    rate?: number
  ): Promise<TtsResponse> {
    const safeXmlText = escapeXmlForSsml(text);
    if (!safeXmlText) {
      throw new Error('Texto vacío para Edge TTS.');
    }
    const primaryVoice = resolveEdgeVoiceName(text, voiceId);
    const fallbackVoice = primaryVoice.startsWith('en-')
      ? primaryVoice === 'en-US-AvaNeural'
        ? 'en-US-EmmaNeural'
        : 'en-US-AndrewNeural'
      : primaryVoice === 'es-MX-DaliaNeural'
        ? 'es-CO-SalomeNeural'
        : primaryVoice === 'es-ES-AlvaroNeural' || primaryVoice === 'es-AR-TomasNeural'
          ? 'es-CO-GonzaloNeural'
          : 'es-MX-DaliaNeural';
    const voiceCandidates = [primaryVoice, ...(fallbackVoice !== primaryVoice ? [fallbackVoice] : [])];
    let lastEdgeErr: unknown;
    for (const candidateVoice of voiceCandidates) {
      try {
        return await this.runEdgeTtsOnce(safeXmlText, text, candidateVoice, licenseId, rate);
      } catch (err) {
        lastEdgeErr = err;
      }
    }
    throw lastEdgeErr instanceof Error ? lastEdgeErr : new Error(String(lastEdgeErr || 'Edge TTS falló.'));
  }

  private async runEdgeTtsOnce(
    safeXmlText: string,
    rawText: string,
    voice: string,
    licenseId?: string,
    rate?: number
  ): Promise<TtsResponse> {
    const tts = new MsEdgeTTS({
      connectionTimeoutMs: 12_000,
      synthesisTimeoutMs: 28_000,
    });

    try {
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3, {
        wordBoundaryEnabled: true,
        sentenceBoundaryEnabled: false,
      });

      const { audioStream, metadataStream } = tts.toStream(safeXmlText, {
        rate: formatEdgeProsodyRate(rate),
      });

      const audioChunks: Buffer[] = [];
      const metaChunks: Buffer[] = [];

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error('Edge TTS excedió el tiempo de espera.'));
        }, 30_000);

        const finishOk = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };

        const fail = (err: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        };

        audioStream.on('data', (chunk: Buffer) => {
          audioChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        audioStream.on('error', fail);
        audioStream.on('end', finishOk);

        if (metadataStream) {
          metadataStream.on('data', (chunk: Buffer) => {
            metaChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          });
          metadataStream.on('error', () => {
            // Word boundaries are optional; do not abort audio if metadata fails
          });
        }
      });

      const mp3Buf = Buffer.concat(audioChunks);
      if (mp3Buf.byteLength < 128) {
        throw new Error('Edge TTS devolvió audio MP3 vacío.');
      }

      const mb = await probeMediaWithMediabunny(mp3Buf);
      let words = parseEdgeWordBoundaryMetadata(metaChunks);
      const lastWordEnd = words.length > 0 ? words[words.length - 1].end : undefined;
      const durationSec =
        mb.durationSec ??
        lastWordEnd ??
        (await probeAudioDurationSec(mp3Buf, this.config.ffmpegBin)) ??
        Number(Math.max(1.0, rawText.length / 15).toFixed(3));
      const durationMs = mb.durationMs ?? Math.round(durationSec * 1000);

      const wordsEstimated = words.length === 0;
      if (wordsEstimated) words = estimateWordTimings(rawText, durationSec);

      const saved = this.saveAudioFile(mp3Buf, 'audio/mpeg', licenseId, 'edge_tts');
      return {
        provider: 'edge_tts',
        mimeType: 'audio/mpeg',
        audioBase64: mp3Buf.toString('base64'),
        audioUrl: saved?.url,
        durationSec,
        durationMs,
        words,
        ...(wordsEstimated ? { wordsEstimated } : {}),
      };
    } finally {
      try {
        tts.close();
      } catch {
        // ignore socket close error
      }
    }
  }

  private async synthesizeWindowsLocal(
    text: string,
    voiceId?: string,
    licenseId?: string,
    rate = 1
  ): Promise<TtsResponse> {
    if (process.platform !== 'win32') {
      throw new Error('Voz local gratuita requiere Windows (System.Speech).');
    }

    const id = crypto.randomBytes(6).toString('hex');
    const tmpDir = os.tmpdir();
    const txtFile = path.join(tmpDir, `vf_tts_${id}.txt`);
    const psFile = path.join(tmpDir, `vf_tts_${id}.ps1`);
    const wavFile = path.join(tmpDir, `vf_tts_${id}.wav`);
    const lang = detectPreferredLanguage(text, voiceId);
    const preferredVoiceName =
      voiceId && /helena|zira|sabina|pablo|raul|david|mark|microsoft/i.test(voiceId)
        ? String(voiceId).replace(/[^a-zA-Z0-9 _.-]/g, '').slice(0, 50)
        : lang === 'en'
          ? 'Microsoft Zira Desktop'
          : 'Microsoft Helena Desktop';
    const clampedRate = mapRateToWindowsSapi(rate);

    const psScript = [
      'param([string]$TextPath, [string]$OutPath, [string]$VoiceHint, [string]$LangCode, [int]$Rate)',
      "$ErrorActionPreference = 'Stop'",
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Speech',
      '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      'try {',
      '  $text = [System.IO.File]::ReadAllText($TextPath, [System.Text.Encoding]::UTF8)',
      '  $installed = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled })',
      '  if ($installed.Count -eq 0) { throw "No hay voces SAPI habilitadas en Windows." }',
      '  $picked = $null',
      '  if ($VoiceHint) {',
      '    $picked = $installed | Where-Object { $_.VoiceInfo.Name -like "*$VoiceHint*" } | Select-Object -First 1',
      '  }',
      '  if (-not $picked -and $LangCode -eq "en") {',
      '    $picked = $installed | Where-Object { $_.VoiceInfo.Name -like "*Zira*" -or $_.VoiceInfo.Culture.Name -like "en*" } | Select-Object -First 1',
      '  }',
      '  if (-not $picked) {',
      '    $picked = $installed | Where-Object { $_.VoiceInfo.Name -like "*Helena*" -or $_.VoiceInfo.Culture.Name -like "es*" } | Select-Object -First 1',
      '  }',
      '  if (-not $picked) { $picked = $installed[0] }',
      '  if ($picked) { $synth.SelectVoice($picked.VoiceInfo.Name) }',
      '  $synth.Rate = $Rate',
      '  $synth.SetOutputToWaveFile($OutPath)',
      '  $synth.Speak($text)',
      '} finally {',
      '  $synth.Dispose()',
      '}',
    ].join('\r\n');

    try {
      fs.writeFileSync(txtFile, text, 'utf-8');
      fs.writeFileSync(psFile, psScript, 'utf-8');
      try {
        await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            psFile,
            txtFile,
            wavFile,
            preferredVoiceName,
            lang,
            String(clampedRate),
          ],
          { shell: false, timeout: 60_000 }
        );
      } catch (psErr) {
        const stderr = (psErr as { stderr?: string })?.stderr?.trim();
        throw new Error(
          stderr
            ? `Windows SAPI TTS error: ${stderr.slice(0, 220)}`
            : `Windows SAPI TTS error: ${psErr instanceof Error ? psErr.message : String(psErr)}`
        );
      }
      if (!fs.existsSync(wavFile)) {
        throw new Error('Windows SAPI no generó el archivo WAV.');
      }
      const wavBuf = fs.readFileSync(wavFile);
      if (wavBuf.length < 64) {
        throw new Error('Windows SAPI devolvió audio vacío.');
      }
      const mb = await probeMediaWithMediabunny(wavBuf);
      const durationSec =
        mb.durationSec ??
        computeWavDurationSec(wavBuf) ??
        Number(Math.max(1.2, text.length / 15).toFixed(2));
      const words = estimateWordTimings(text, durationSec);
      const audioBase64 = wavBuf.toString('base64');
      const saved = this.saveAudioFile(wavBuf, 'audio/wav', licenseId, 'local_windows');
      return {
        provider: 'local_windows',
        mimeType: 'audio/wav',
        audioBase64,
        audioUrl: saved?.url,
        durationSec,
        durationMs: Math.round(durationSec * 1000),
        words, wordsEstimated: true,
      };
    } finally {
      for (const f of [txtFile, psFile, wavFile]) {
        try {
          if (fs.existsSync(f)) fs.unlinkSync(f);
        } catch {
          // ignore cleanup
        }
      }
    }
  }

  async synthesize(req: TtsRequest, licenseId?: string): Promise<TtsResponse> {
    if (!this.config.engines.render.enabled) {
      throw new Error('Motor 4 (Generación y Renderizado) está desactivado.');
    }
    const text = String(req.text || '').trim();
    if (!text) throw new Error('El texto para TTS no puede estar vacío.');

    const requested = req.provider && req.provider !== 'auto' ? [req.provider] : [];
    const basePriority: TtsProviderId[] = [
      ...requested,
      ...this.config.engines.render.ttsPriority.filter((p) => !requested.includes(p)),
    ];
    if (process.platform === 'win32' && !basePriority.includes('local_windows') && (!req.provider || req.provider === 'auto')) {
      basePriority.push('local_windows');
    }

    let lastErr =
      'No se pudo sintetizar voz en Edge TTS, Windows SAPI ni proveedores nube (Gemini / OpenAI).';

    for (const provider of basePriority) {
      if (provider === 'edge_tts') {
        try {
          return await this.synthesizeEdgeTts(text, req.voiceId, licenseId, req.rate);
        } catch (err) {
          lastErr = redactSecrets(err instanceof Error ? err.message : String(err));
        }
      }

      if (provider === 'local_windows') {
        if (process.platform !== 'win32') {
          lastErr = 'local_windows solo está disponible en Windows.';
          continue;
        }
        try {
          return await this.synthesizeWindowsLocal(text, req.voiceId, licenseId, req.rate);
        } catch (err) {
          lastErr = redactSecrets(err instanceof Error ? err.message : String(err));
        }
      }

      if (provider === 'gemini') {
        const maxAttempts = Math.min(6, Math.max(1, this.keyPool.getStatus('gemini')[0]?.totalKeys || 1));
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const acquired = this.keyPool.acquire('gemini');
          if (!acquired) break;
          try {
            const model = req.model || 'gemini-2.5-flash-preview-tts';
            const voiceName = req.voiceId || 'Puck';
            const res = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-goog-api-key': acquired.key,
                },
                body: JSON.stringify({
                  contents: [{ parts: [{ text: `${req.style || 'Habla con energía y naturalidad'}:\n${text}` }] }],
                  generationConfig: {
                    responseModalities: ['AUDIO'],
                    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
                  },
                }),
                signal: AbortSignal.timeout(90_000),
              }
            );
            const raw = await res.text();
            if (!res.ok) {
              throw new HttpTtsError(`Gemini TTS HTTP ${res.status}: ${raw.slice(0, 180)}`, res.status, parseRetryAfter(res));
            }
            const payload = JSON.parse(raw) as {
              candidates?: Array<{
                content?: {
                  parts?: Array<{
                    inlineData?: { data?: string; mimeType?: string };
                    inline_data?: { data?: string; mime_type?: string };
                  }>;
                };
              }>;
            };
            const part = (payload.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData || p.inline_data);
            const inline = part?.inlineData || part?.inline_data;
            if (!inline?.data) throw new HttpTtsError('Gemini TTS no devolvió audio.', 502);
            this.keyPool.recordSuccess('gemini', acquired.index);
            const rawMime =
              (inline as { mimeType?: string }).mimeType ||
              (inline as { mime_type?: string }).mime_type ||
              'audio/L16;rate=24000';
            const normalized = wrapPcm16ToWavIfNeeded(Buffer.from(inline.data, 'base64'), rawMime);
            const mb = await probeMediaWithMediabunny(normalized.buffer);
            const durationSec = mb.durationSec ?? computeWavDurationSec(normalized.buffer);
            const words = durationSec ? estimateWordTimings(text, durationSec) : undefined;
            const audioBase64 = normalized.buffer.toString('base64');
            const saved = this.saveAudioFile(normalized.buffer, normalized.mimeType, licenseId, 'gemini');
            return {
              provider: 'gemini',
              mimeType: normalized.mimeType,
              audioBase64,
              audioUrl: saved?.url,
              durationSec,
              durationMs: durationSec ? Math.round(durationSec * 1000) : undefined,
              words, wordsEstimated: true,
            };
          } catch (err) {
            const status = err instanceof HttpTtsError ? err.status : 500;
            const retry = err instanceof HttpTtsError ? err.retryAfterSec : undefined;
            lastErr = redactSecrets(err instanceof Error ? err.message : String(err));
            this.keyPool.recordFailure('gemini', acquired.index, status, retry);
          }
        }
      }

      if (provider === 'openai') {
        const maxAttempts = Math.min(6, Math.max(1, this.keyPool.getStatus('openai')[0]?.totalKeys || 1));
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const acquired = this.keyPool.acquire('openai');
          if (!acquired) break;
          try {
            const res = await fetch('https://api.openai.com/v1/audio/speech', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${acquired.key}`,
              },
              body: JSON.stringify({
                model: req.model || 'gpt-4o-mini-tts',
                voice: req.voiceId || 'nova',
                input: text,
              }),
              signal: AbortSignal.timeout(90_000),
            });
            if (!res.ok) {
              throw new HttpTtsError(`OpenAI TTS HTTP ${res.status}`, res.status, parseRetryAfter(res));
            }
            const buf = Buffer.from(await res.arrayBuffer());
            const audioBase64 = buf.toString('base64');
            this.keyPool.recordSuccess('openai', acquired.index);
            const saved = this.saveAudioFile(buf, 'audio/mpeg', licenseId, 'openai');
            const mb = await probeMediaWithMediabunny(buf);
            const probedDur =
              mb.durationSec ??
              (saved?.filePath ? await probeAudioDurationSec(saved.filePath, this.config.ffmpegBin) : undefined);
            const estDur = probedDur ?? Number(Math.max(1.2, buf.length / 16_000).toFixed(3));
            const words = estimateWordTimings(text, estDur);
            return {
              provider: 'openai',
              mimeType: 'audio/mpeg',
              audioBase64,
              audioUrl: saved?.url,
              durationSec: estDur,
              durationMs: Math.round(estDur * 1000),
              words, wordsEstimated: true,
            };
          } catch (err) {
            const status = err instanceof HttpTtsError ? err.status : 500;
            const retry = err instanceof HttpTtsError ? err.retryAfterSec : undefined;
            lastErr = redactSecrets(err instanceof Error ? err.message : String(err));
            this.keyPool.recordFailure('openai', acquired.index, status, retry);
          }
        }
      }
      if (provider === 'elevenlabs') {
        const poolStatus = this.keyPool.getStatus('elevenlabs');
        const maxAttempts = Math.min(6, Math.max(1, poolStatus[0]?.totalKeys || 1));
        const rawVoice = String(req.voiceId || '').trim();
        const looksLikeEdgeOrSapi =
          /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+Neural$/.test(rawVoice) ||
          /^Microsoft\b/i.test(rawVoice) ||
          /^(femenina|masculina|auto|puck|nova)$/i.test(rawVoice);
        const voiceId =
          (!looksLikeEdgeOrSapi && rawVoice) ||
          (this.config as { elevenLabsDefaultVoiceId?: string }).elevenLabsDefaultVoiceId || process.env.ELEVENLABS_DEFAULT_VOICE_ID ||
          'ZDVxIpoLEbnrGgDlyJil';
        const modelId = req.model || 'eleven_multilingual_v2';

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const acquired = this.keyPool.acquire('elevenlabs');
          if (!acquired) break;
          try {
            const res = await fetch(
              `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Accept: 'application/json',
                  'xi-api-key': acquired.key,
                },
                body: JSON.stringify({
                  text,
                  model_id: modelId,
                  ...(typeof req.rate === 'number' && Math.abs(req.rate - 1) > 0.01 ? { voice_settings: { speed: Math.max(0.7, Math.min(1.2, req.rate)) } } : {}),
                }),
                signal: AbortSignal.timeout(90_000),
              },
            );
            if (!res.ok) {
              throw new HttpTtsError(`ElevenLabs TTS HTTP ${res.status}`, res.status, parseRetryAfter(res));
            }
            const spoken = (await res.json()) as { audio_base64?: string; alignment?: ElevenAlignment | null };
            const buf = Buffer.from(String(spoken.audio_base64 || ''), 'base64');
            if (buf.length < 500) throw new Error('ElevenLabs no devolvió audio');
            const audioBase64 = buf.toString('base64');
            this.keyPool.recordSuccess('elevenlabs', acquired.index);
            const saved = this.saveAudioFile(buf, 'audio/mpeg', licenseId, 'elevenlabs');
            const mb = await probeMediaWithMediabunny(buf);
            const probedDur =
              mb.durationSec ??
              (saved?.filePath ? await probeAudioDurationSec(saved.filePath, this.config.ffmpegBin) : undefined);
            const estDur = probedDur ?? Number(Math.max(1.2, buf.length / 16_000).toFixed(3));
            // Tiempos reales por letra: los subtítulos van con la voz, no a ojo.
            const exact = wordsFromAlignment(spoken.alignment);
            const words = exact.length ? exact : estimateWordTimings(text, estDur);
            return {
              provider: 'elevenlabs',
              mimeType: 'audio/mpeg',
              audioBase64,
              audioUrl: saved?.url,
              durationSec: estDur,
              durationMs: Math.round(estDur * 1000),
              words,
              ...(exact.length ? {} : { wordsEstimated: true }),
            };
          } catch (err) {
            const status = err instanceof HttpTtsError ? err.status : 500;
            const retry = err instanceof HttpTtsError ? err.retryAfterSec : undefined;
            lastErr = redactSecrets(err instanceof Error ? err.message : String(err));
            this.keyPool.recordFailure('elevenlabs', acquired.index, status, retry);
          }
        }
      }
    }

    throw new Error(lastErr);
  }

  /**
   * Per-scene TTS synthesis with exact millisecond duration probing via `mediabunny`
   * and master audio assembly (WAV or Edge MP3 + silence padding) for zero audio/video drift.
   */
  async synthesizeSceneBatch(req: SceneTtsBatchRequest, licenseId?: string): Promise<SceneTtsBatchResponse> {
    if (!this.config.engines.render.enabled) {
      throw new Error('Motor 4 (Generación y Renderizado) está desactivado.');
    }
    const scenes = Array.isArray(req.scenes) ? req.scenes.filter((s) => String(s?.narration || '').trim().length > 0) : [];
    if (scenes.length === 0) {
      throw new Error('Proporciona al menos una escena con narración para síntesis sincronizada.');
    }

    const padAfter = Math.max(0.15, Math.min(0.8, Number(req.padAfterSceneSec) || 0.25));
    let wordsEstimated = false;
    const segments: Array<{
      id: string;
      text: string;
      provider: TtsProviderId;
      buf: Buffer;
      mimeType: string;
      spokenSec: number;
      spokenMs: number;
      sceneDurSec: number;
      sceneDurMs: number;
      words: Array<{ w: string; start: number; end: number }>;
    }> = [];

    let lockedProvider: TtsProviderId | undefined;
    for (const sc of scenes) {
      const targetProvider = !req.provider || req.provider === 'auto' ? lockedProvider || 'auto' : req.provider;
      let tts: TtsResponse;
      try {
        tts = await this.synthesize(
          {
            text: sc.narration,
            provider: targetProvider,
            voiceId: req.voiceId,
            style: req.style,
            model: req.model,
            rate: req.rate,
            projectId: req.projectId,
          },
          licenseId
        );
      } catch (err) {
        if (lockedProvider && (!req.provider || req.provider === 'auto')) {
          tts = await this.synthesize(
            {
              text: sc.narration,
              provider: 'auto',
              voiceId: req.voiceId,
              style: req.style,
              model: req.model,
              rate: req.rate,
              projectId: req.projectId,
            },
            licenseId
          );
        } else {
          throw err;
        }
      }
      if (!lockedProvider) {
        lockedProvider = tts.provider;
      }
      const rawBuf = Buffer.from(tts.audioBase64, 'base64');
      let spokenSec = tts.durationSec;
      if (!spokenSec) {
        const mb = await probeMediaWithMediabunny(rawBuf);
        spokenSec = mb.durationSec;
      }
      if (!spokenSec && tts.audioUrl) {
        const fileName = path.basename(tts.audioUrl);
        try {
          const full = resolveSafeFile(LOCAL_UPLOAD_DIR, fileName);
          spokenSec = await probeAudioDurationSec(full, this.config.ffmpegBin);
        } catch {
          // ignore
        }
      }
      const safeSpoken = Math.max(0.8, Number((spokenSec ?? Math.max(1.5, sc.narration.length / 14)).toFixed(3)));
      const spokenMs = Math.round(safeSpoken * 1000);
      const sceneDurSec = Number(Math.max(2.0, safeSpoken + padAfter).toFixed(2));
      const sceneDurMs = Math.round(sceneDurSec * 1000);
      const words = tts.words && tts.words.length > 0 ? tts.words : estimateWordTimings(sc.narration, safeSpoken);
      // Edge y ElevenLabs devuelven tiempos reales por palabra; el resto los reparte según el largo del texto.
      if (!['edge_tts', 'elevenlabs'].includes(tts.provider) || tts.wordsEstimated || !tts.words?.length) wordsEstimated = true;
      segments.push({
        id: sc.id,
        text: sc.narration,
        provider: tts.provider,
        buf: rawBuf,
        mimeType: tts.mimeType,
        spokenSec: safeSpoken,
        spokenMs,
        sceneDurSec,
        sceneDurMs,
        words,
      });
    }

    const rebuildTimings = (useSpokenOnly: boolean) => {
      let cursor = 0;
      const timings: SceneTtsTiming[] = [];
      const wordsOut: Array<{ w: string; start: number; end: number }> = [];
      for (const seg of segments) {
        const dur = useSpokenOnly ? seg.spokenSec : seg.sceneDurSec;
        const durMs = useSpokenOnly ? seg.spokenMs : seg.sceneDurMs;
        const startSec = Number(cursor.toFixed(3));
        const endSec = Number((cursor + dur).toFixed(3));
        timings.push({
          id: seg.id,
          spokenSec: seg.spokenSec,
          spokenMs: seg.spokenMs,
          durationSec: dur,
          durationMs: durMs,
          startSec,
          endSec,
        });
        for (const w of seg.words) {
          wordsOut.push({
            w: w.w,
            start: Number((cursor + w.start).toFixed(3)),
            end: Number((cursor + w.end).toFixed(3)),
          });
        }
        cursor += dur;
      }
      return { cursor, timings, wordsOut };
    };

    let { cursor: cursorSec, timings: sceneTimings, wordsOut: globalWords } = rebuildTimings(false);

    // Fast path: pure Node concatenation when all segments are uniform PCM WAV
    const wavPairList = segments.map((seg) => ({
      wav: seg.buf,
      padAfterSec: Math.max(0.05, seg.sceneDurSec - seg.spokenSec),
    }));
    let mergedBuf = concatUniformPcmWavs(wavPairList);
    let mergedMime = 'audio/wav';

    // Mixed or MP3 path (e.g. Edge TTS MP3 segments): normalize & align with FFmpeg, or zero-drift raw MP3 concat fallback
    if (!mergedBuf) {
      ensureTempDirs();
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_tts_merge_'));
      try {
        const partPaths: string[] = [];
        for (let i = 0; i < segments.length; i++) {
          const seg = segments[i];
          const isRiff = seg.buf.length >= 4 && seg.buf.subarray(0, 4).toString('ascii') === 'RIFF';
          const ext = isRiff || seg.mimeType.includes('wav') ? 'wav' : 'mp3';
          const clipPath = path.join(tmpDir, `part_${i}.${ext}`);
          fs.writeFileSync(clipPath, seg.buf);
          partPaths.push(clipPath);
          const padDur = Math.max(0.05, seg.sceneDurSec - seg.spokenSec);
          const padPath = path.join(tmpDir, `pad_${i}.wav`);
          fs.writeFileSync(padPath, buildSilentWavBuffer(padDur, 44100, 2, 16));
          partPaths.push(padPath);
        }
        const mergedPath = path.join(tmpDir, 'merged.wav');
        try {
          const safeBin = assertSafeBinaryPath(this.config.ffmpegBin);
          const ffArgs = ['-hide_banner', '-loglevel', 'error', '-y'];
          partPaths.forEach((p) => ffArgs.push('-i', p));
          const normLabels = partPaths
            .map((_, idx) => `[${idx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a${idx}]`)
            .join(';');
          const concatRefs = partPaths.map((_, idx) => `[a${idx}]`).join('');
          ffArgs.push(
            '-filter_complex',
            `${normLabels};${concatRefs}concat=n=${partPaths.length}:v=0:a=1[aout]`,
            '-map',
            '[aout]',
            mergedPath
          );
          await execFileAsync(safeBin, ffArgs, { shell: false, timeout: 60_000 });
          mergedBuf = fs.readFileSync(mergedPath);
          mergedMime = 'audio/wav';
        } catch (err) {
          // Pure JS MP3 fallback only if every segment is already MP3; recalculate timings without pad to prevent A/V drift
          if (segments.every((s) => !s.mimeType.includes('wav'))) {
            mergedBuf = Buffer.concat(segments.map((s) => s.buf));
            mergedMime = 'audio/mpeg';
            const recomputed = rebuildTimings(true);
            cursorSec = recomputed.cursor;
            sceneTimings = recomputed.timings;
            globalWords = recomputed.wordsOut;
          } else {
            throw err;
          }
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    const savedMerged = this.saveAudioFile(mergedBuf, mergedMime, licenseId, segments[0].provider);
    if (!savedMerged) {
      throw new Error('No se pudo guardar el archivo de audio maestro sincronizado.');
    }

    const totalDurationSec = Number(cursorSec.toFixed(2));
    return {
      provider: segments[0].provider,
      mimeType: mergedMime,
      audioUrl: savedMerged.url,
      audioBase64: mergedBuf.byteLength <= 12 * 1024 * 1024 ? mergedBuf.toString('base64') : undefined,
      totalDurationSec,
      totalDurationMs: Math.round(totalDurationSec * 1000),
      sceneTimings,
      words: globalWords,
      ...(wordsEstimated ? { wordsEstimated } : {}),
    };
  }
}

