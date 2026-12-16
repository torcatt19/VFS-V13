// Adaptador WaveSpeedAI. Protocolo segun la pagina de modelo oficial consultada el 2026-12-10
// (wavespeed-ai/wan-2.2/image-to-video):
//   POST https://api.wavespeed.ai/api/v3/{model-id}  {prompt, image?, resolution?, negative_prompt?, duration?, seed?}
//        Authorization: Bearer <WAVESPEED_API_KEY>  -> {data:{id,...}}
//   GET  https://api.wavespeed.ai/api/v3/predictions/{id}/result -> {data:{status, outputs:[url,...]}}
//   Estados: created | processing | completed | failed (el script oficial trata ademas cancelled/timeout/deleted como fin).
// No se documento un endpoint de cancelacion: cancel() devuelve false.
// ESTADO: probado solo contra un servidor simulado. De pago (la documentacion menciona un posible credito de prueba
// de 1 USD sujeto a elegibilidad): se registra solo si el usuario lo activa (VF_VIDEO_ENGINES) y existe WAVESPEED_API_KEY.
import type {
  VideoGenerationInput,
  VideoGenerationProviderAdapter,
  VideoJobPollResult,
  VideoJobSubmitResult,
  VideoModelSpec,
} from '../../render/video-gen-adapter.js';
import { assertDownloadUrl, assertPublicDownloadUrl, downloadVideoToUploads, readLocalImageAsDataUrl, redactSecret } from '../net.js';

export const WAVESPEED_BASE = 'https://api.wavespeed.ai/api/v3';

export class WaveSpeedVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'wavespeed';
  readonly passthroughModels = true;
  private readonly done = new Map<string, VideoJobPollResult>();

  constructor(
    private readonly getKey: () => string | undefined,
    private readonly base: string = WAVESPEED_BASE,
    private readonly defaultModel?: string,
    private readonly allowLoopbackForTests = false
  ) {
    const u = new URL(base);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname))) {
      throw new Error('WaveSpeed: la URL base debe ser https.');
    }
  }

  isConfigured(): boolean {
    return Boolean(this.getKey());
  }

  listModels(): VideoModelSpec[] {
    const id = this.defaultModel;
    if (!id) return [];
    return [
      {
        id: `wavespeed/${id}`,
        provider: 'wavespeed',
        label: `WaveSpeed · ${id}`,
        mode: /image-to-video|i2v/i.test(id) ? 'image_to_video' : 'text_to_video',
        supportedDurationsSec: [5, 8],
        supportedAspectRatios: ['9:16', '16:9', '1:1'],
        requiresImageUrl: /image-to-video|i2v/i.test(id),
        notes: 'De pago por uso. Modelo configurado en WAVESPEED_VIDEO_MODEL.',
      },
    ];
  }

  private scrub(m: string): string {
    return redactSecret(m, [this.getKey()]);
  }

  private headers(json = false): Record<string, string> {
    const k = this.getKey();
    return { ...(json ? { 'content-type': 'application/json' } : {}), ...(k ? { authorization: `Bearer ${k}` } : {}) };
  }

  async submit(input: VideoGenerationInput): Promise<VideoJobSubmitResult> {
    if (!this.getKey()) throw new Error('WaveSpeed: falta WAVESPEED_API_KEY.');
    const model = String(input.model || this.defaultModel || '').replace(/^wavespeed\//i, '').replace(/^\/+|\/+$/g, '');
    if (!/^[a-zA-Z0-9._-]+(\/[a-zA-Z0-9._-]+){1,4}$/.test(model)) {
      throw new Error('WaveSpeed: indica un modelo valido (p. ej. owner/modelo/ruta) o define WAVESPEED_VIDEO_MODEL.');
    }
    const prompt = String(input.prompt || '').trim();
    if (prompt.length < 4) throw new Error('WaveSpeed: el prompt debe tener al menos 4 caracteres.');
    const body: Record<string, unknown> = {
      prompt: [prompt, input.styleAnchor].filter(Boolean).join(' | '),
      duration: Number(input.durationSec ?? input.duration) || 5,
      seed: -1,
    };
    if (input.resolution) body.resolution = input.resolution;
    if (input.negativePrompt) body.negative_prompt = input.negativePrompt;
    const rawImg = String(input.imageUrl || input.src || '').trim();
    if (rawImg) body.image = readLocalImageAsDataUrl(rawImg) || assertPublicDownloadUrl(rawImg).toString();
    const res = await fetch(`${this.base.replace(/\/+$/, '')}/${model}`, {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(this.scrub(`WaveSpeed HTTP ${res.status}: ${raw.slice(0, 200)}`));
    const d = JSON.parse(raw) as { data?: { id?: string } };
    const id = String(d.data?.id || '').trim();
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(id)) throw new Error('WaveSpeed: respuesta sin id de prediccion valido.');
    const statusUrl = `${this.base.replace(/\/+$/, '')}/predictions/${encodeURIComponent(id)}/result`;
    return {
      provider: 'wavespeed',
      model: `wavespeed/${model}`,
      externalJobId: id,
      status: 'queued',
      statusUrl,
      responseUrl: statusUrl,
      enrichedPrompt: String(body.prompt),
    };
  }

  async poll(meta: { statusUrl: string; externalJobId?: string }): Promise<VideoJobPollResult> {
    const cached = meta.externalJobId ? this.done.get(meta.externalJobId) : undefined;
    if (cached) return cached;
    const u = new URL(meta.statusUrl);
    if (u.origin !== new URL(this.base).origin) throw new Error('WaveSpeed: statusUrl de otro origen; se rechaza.');
    const res = await fetch(u, { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`WaveSpeed: HTTP ${res.status} al consultar el resultado.`);
    const d = ((await res.json()) as { data?: { status?: string; outputs?: unknown[]; error?: string } }).data || {};
    if (d.status && ['failed', 'cancelled', 'timeout', 'deleted'].includes(d.status)) {
      return { status: 'failed', progress: 0, logs: [], error: this.scrub(d.error || `WaveSpeed termino con estado ${d.status}.`) };
    }
    if (d.status !== 'completed') return { status: d.status === 'processing' ? 'processing' : 'queued', progress: d.status === 'processing' ? 45 : 10, logs: [] };
    const first = (d.outputs || []).find((o): o is string => typeof o === 'string');
    if (!first) return { status: 'failed', progress: 0, logs: [], error: 'WaveSpeed: trabajo completado sin salidas (outputs vacio).' };
    const id = String(meta.externalJobId || Date.now());
    const { localUrl, bytes } = await downloadVideoToUploads(assertDownloadUrl(first, this.allowLoopbackForTests), `wavespeed_${id}.mp4`);
    const result: VideoJobPollResult = { status: 'completed', progress: 100, logs: ['Video recibido de WaveSpeed'], videoUrl: localUrl, contentType: 'video/mp4', fileSize: bytes };
    if (meta.externalJobId) this.done.set(meta.externalJobId, result);
    return result;
  }

  async cancel(): Promise<boolean> {
    return false; // Sin endpoint de cancelacion documentado.
  }
}
