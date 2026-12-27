// Motor de generacion visual INTERCAMBIABLE: "GPU remota" (endpoint propio del usuario, p. ej. un servidor en un
// portatil con GPU, un cuaderno gratuito de Colab/Kaggle con tunel, o un servicio de pago que el usuario autorice).
// Implementa la MISMA interfaz que json2video/apiframe/replicate/huggingface/ffmpeg_local: el resto del producto
// (creditos, idempotencia, trabajos, QC, exportacion) no cambia. Si REMOTE_GPU_URL no esta definida, este adaptador
// NO se registra y el comportamiento del Gateway es identico al anterior.
//
// Este adaptador NO es un modelo: es el CONECTOR. Que haya video generado de verdad depende del servidor remoto.
// Estado: probado SOLO contra un servidor SIMULADO (test/db/remote-gpu.test.ts). No se declara funcional hasta ver
// un video real generado desde una descripcion por un servidor real.
//
// Protocolo minimo (HTTP/JSON, ver MOTOR_VIDEO_INTERCAMBIABLE.md en la raiz del proyecto):
//   POST   {base}/v1/videos        {prompt, negativePrompt, styleAnchor, aspectRatio, durationSec, fps, imageBase64?}
//                                  -> {id, status?, queuePosition?}
//   GET    {base}/v1/videos/{id}   -> {status: queued|processing|completed|failed, progress?, videoUrl?, error?}
//   DELETE {base}/v1/videos/{id}
// `videoUrl` debe ser del MISMO origen que {base}; el Gateway lo descarga a su carpeta de subidas (para QC y export).
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { LOCAL_UPLOAD_DIR, resolveSafeFile } from './ffmpeg-local.js';
import { readAddress } from './remote-gpu-address.js';
import type {
  VideoGenerationInput,
  VideoGenerationProviderAdapter,
  VideoJobPollResult,
  VideoJobSubmitResult,
  VideoModelSpec,
} from './video-gen-adapter.js';

export const REMOTE_GPU_MODEL_ID = 'remote_gpu/default';
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** https siempre; http solo para loopback o redes privadas (servidor propio en la LAN). */
export function validateRemoteGpuUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('REMOTE_GPU_URL no es una URL valida.');
  }
  if (u.username || u.password) throw new Error('REMOTE_GPU_URL no debe incluir usuario ni clave; usa REMOTE_GPU_TOKEN.');
  const host = u.hostname;
  const privateHttp =
    host === 'localhost' ||
    /^127\./.test(host) ||
    host === '[::1]' ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && privateHttp) return u;
  throw new Error('REMOTE_GPU_URL debe ser https (http solo para localhost o red privada).');
}

export class RemoteGpuVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'remote_gpu';
  private readonly envBase: URL;
  private readonly done = new Map<string, VideoJobPollResult>();

  constructor(baseUrl: string, private readonly envToken?: string, private readonly address = () => readAddress()) {
    this.envBase = validateRemoteGpuUrl(baseUrl);
  }

  /** El código de conexión pegado en VFS (reciente) manda sobre REMOTE_GPU_URL: los túneles cambian en cada sesión. */
  private get base(): URL {
    const a = this.address();
    try { return a ? validateRemoteGpuUrl(a.url) : this.envBase; } catch { return this.envBase; }
  }

  private get token(): string | undefined {
    const a = this.address();
    return a ? a.token : this.envToken;
  }

  listModels(): VideoModelSpec[] {
    return [
      {
        id: REMOTE_GPU_MODEL_ID,
        provider: 'remote_gpu',
        label: 'GPU remota (endpoint configurado por el usuario)',
        mode: 'text_to_video',
        supportedDurationsSec: [3, 4, 5, 6, 8, 10],
        supportedAspectRatios: ['9:16', '16:9', '1:1'],
        requiresImageUrl: false,
        notes: 'Genera video con el modelo que sirva tu endpoint. Requiere REMOTE_GPU_URL. Sin coste por llamada desde el Gateway.',
      },
    ];
  }

  private url(p: string): string {
    return new URL(p, this.base.origin + this.base.pathname.replace(/\/+$/, '') + '/').toString().replace(/\/$/, '');
  }

  private headers(json = false): Record<string, string> {
    return {
      ...(json ? { 'content-type': 'application/json' } : {}),
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
    };
  }

  private sameOrigin(candidate: string): URL {
    const u = new URL(candidate, this.base);
    if (u.origin !== this.base.origin) throw new Error('El endpoint remoto devolvio una URL de otro origen; se rechaza.');
    return u;
  }

  private readLocalImage(imageUrl?: string): string | undefined {
    const m = /^\/v1\/media\/uploads\/([a-zA-Z0-9._-]+)$/.exec(imageUrl || '');
    if (!m) return undefined;
    const f = resolveSafeFile(LOCAL_UPLOAD_DIR, m[1]);
    if (!fs.existsSync(f) || fs.statSync(f).size > MAX_IMAGE_BYTES) return undefined;
    return fs.readFileSync(f).toString('base64');
  }

  async submit(input: VideoGenerationInput): Promise<VideoJobSubmitResult> {
    const durationSec = Number(input.durationSec ?? input.duration) || 5;
    const enriched = [input.prompt, input.styleAnchor].filter(Boolean).join(' | ');
    const res = await fetch(this.url('v1/videos'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({
        prompt: input.prompt,
        negativePrompt: input.negativePrompt,
        styleAnchor: input.styleAnchor,
        aspectRatio: input.aspectRatio || '9:16',
        durationSec,
        fps: input.fps || 24,
        imageBase64: this.readLocalImage(input.imageUrl),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`GPU remota: el servidor respondio HTTP ${res.status} al enviar el trabajo.`);
    const data = (await res.json()) as { id?: string; status?: string; queuePosition?: number };
    const id = String(data.id || '').trim();
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(id)) throw new Error('GPU remota: el servidor no devolvio un id de trabajo valido.');
    const statusUrl = this.url(`v1/videos/${id}`);
    return {
      provider: 'remote_gpu',
      model: input.model || REMOTE_GPU_MODEL_ID,
      externalJobId: id,
      status: data.status === 'processing' ? 'processing' : 'queued',
      queuePosition: data.queuePosition,
      statusUrl,
      responseUrl: statusUrl,
      cancelUrl: statusUrl,
      enrichedPrompt: enriched,
    };
  }

  async poll(meta: { statusUrl: string; externalJobId?: string }): Promise<VideoJobPollResult> {
    const cached = meta.externalJobId ? this.done.get(meta.externalJobId) : undefined;
    if (cached) return cached;
    const status = this.sameOrigin(meta.statusUrl);
    const res = await fetch(status, { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`GPU remota: HTTP ${res.status} al consultar el estado.`);
    const d = (await res.json()) as { status?: string; progress?: number; queuePosition?: number; videoUrl?: string; error?: string; seed?: number };
    if (d.status === 'failed') return { status: 'failed', progress: 0, logs: [], error: d.error || 'Fallo en la GPU remota.' };
    if (d.status !== 'completed') {
      return {
        status: d.status === 'processing' ? 'processing' : 'queued',
        progress: Math.max(0, Math.min(95, Number(d.progress) || 0)),
        queuePosition: d.queuePosition,
        logs: [],
      };
    }
    if (!d.videoUrl) return { status: 'failed', progress: 0, logs: [], error: 'La GPU remota marco el trabajo como completado sin videoUrl.' };
    const src = this.sameOrigin(d.videoUrl);
    const name = `rgpu_${String(meta.externalJobId || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '_')}.mp4`;
    const dest = resolveSafeFile(LOCAL_UPLOAD_DIR, name);
    fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
    const vr = await fetch(src, { headers: this.headers(), signal: AbortSignal.timeout(120_000) });
    if (!vr.ok || !vr.body) throw new Error(`GPU remota: HTTP ${vr.status} al descargar el video.`);
    const ct = vr.headers.get('content-type') || '';
    if (!/^video\//i.test(ct) && !/octet-stream/i.test(ct)) throw new Error(`GPU remota: tipo de contenido inesperado (${ct || 'vacio'}).`);
    let bytes = 0;
    const out = fs.createWriteStream(dest);
    try {
      const counted = Readable.fromWeb(vr.body as never).on('data', (c: Buffer) => {
        bytes += c.length;
        if (bytes > MAX_DOWNLOAD_BYTES) counted.destroy(new Error('GPU remota: el video supera el limite de descarga.'));
      });
      await pipeline(counted, out);
    } catch (err) {
      fs.rmSync(dest, { force: true });
      throw err;
    }
    const result: VideoJobPollResult = {
      status: 'completed',
      progress: 100,
      logs: ['Video recibido de la GPU remota'],
      videoUrl: `/v1/media/uploads/${name}`,
      contentType: 'video/mp4',
      fileSize: bytes,
      seed: d.seed,
    };
    if (meta.externalJobId) this.done.set(meta.externalJobId, result);
    return result;
  }

  async cancel(cancelUrl: string): Promise<boolean> {
    try {
      const res = await fetch(this.sameOrigin(cancelUrl), { method: 'DELETE', headers: this.headers(), signal: AbortSignal.timeout(15_000) });
      return res.ok;
    } catch {
      return false;
    }
  }
}
