// Adaptador fal.ai (cola). Protocolo segun la documentacion oficial consultada el 2026-11-05:
//   POST https://queue.fal.run/{model-id}                 body = entradas del modelo
//        -> {request_id, status_url, response_url, cancel_url, queue_position}
//   GET  {status_url}   -> {status: IN_QUEUE|IN_PROGRESS|COMPLETED, queue_position?}
//   GET  {response_url} -> salida del modelo (forma dependiente del modelo)
//   PUT  {cancel_url}   -> 200 OK | 202 CANCELLATION_REQUESTED | 400 ALREADY_COMPLETED | 404
//   Cabecera: Authorization: Key <FAL_KEY>. Las URL devueltas se usan tal cual (no se construyen).
// ESTADO: probado solo contra un servidor simulado. fal.ai COBRA por segundo generado: solo se registra si el usuario
// lo activa (VF_VIDEO_ENGINES) y existe FAL_KEY. Los campos de entrada varian por modelo: este adaptador envia el
// conjunto generico {prompt, aspect_ratio, duration, negative_prompt, image_url}; un modelo con otro esquema necesita
// un perfil (FAL_INPUT_PROFILES) y hasta entonces su ruta en el catalogo figura como "esquema sin verificar".
import type {
  VideoGenerationInput,
  VideoGenerationProviderAdapter,
  VideoJobPollResult,
  VideoJobSubmitResult,
  VideoModelSpec,
} from '../../render/video-gen-adapter.js';
import { assertDownloadUrl, assertPublicDownloadUrl, clampProgress, downloadVideoToUploads, readLocalImageAsDataUrl, redactSecret } from '../net.js';

export const FAL_QUEUE_BASE = 'https://queue.fal.run';

export interface FalInputProfile {
  durationAs?: 'number' | 'string' | 'string_s' | 'omit';
  aspectRatioField?: string | null;
  imageField?: string;
  extra?: Record<string, unknown>;
}

function extractVideoUrl(out: unknown): string | undefined {
  const o = out as Record<string, unknown> | undefined;
  const cand = [
    (o?.video as { url?: string } | undefined)?.url,
    (Array.isArray(o?.videos) ? (o?.videos as Array<{ url?: string }>)[0]?.url : undefined),
    ((o?.output as Record<string, unknown> | undefined)?.video as { url?: string } | undefined)?.url,
    typeof o?.video_url === 'string' ? (o.video_url as string) : undefined,
  ];
  return cand.find((c) => typeof c === 'string' && c.length > 0);
}

export class FalQueueVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'fal';
  readonly passthroughModels = true;
  private readonly done = new Map<string, VideoJobPollResult>();

  constructor(
    private readonly getKey: () => string | undefined,
    private readonly queueBase: string = FAL_QUEUE_BASE,
    private readonly defaultModel?: string,
    private readonly profiles: Record<string, FalInputProfile> = {},
    private readonly allowLoopbackForTests = false
  ) {
    const u = new URL(queueBase);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname))) {
      throw new Error('fal: la URL base debe ser https.');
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
        id: `fal/${id}`,
        provider: 'fal',
        label: `fal.ai · ${id}`,
        mode: 'text_to_video',
        supportedDurationsSec: [5],
        supportedAspectRatios: ['9:16', '16:9', '1:1'],
        requiresImageUrl: false,
        notes: 'De pago por segundo. Modelo configurado en FAL_VIDEO_MODEL; el esquema de entrada puede requerir un perfil.',
      },
    ];
  }

  private scrub(m: string): string {
    return redactSecret(m, [this.getKey()]);
  }

  private auth(json = false): Record<string, string> {
    const k = this.getKey();
    return { ...(json ? { 'content-type': 'application/json' } : {}), ...(k ? { authorization: `Key ${k}` } : {}) };
  }

  private sameQueue(raw: string): URL {
    const u = new URL(raw);
    if (u.origin !== new URL(this.queueBase).origin) throw new Error('fal devolvio una URL de otro origen; se rechaza.');
    return u;
  }

  async submit(input: VideoGenerationInput, webhookUrl?: string): Promise<VideoJobSubmitResult> {
    if (!this.getKey()) throw new Error('fal: falta FAL_KEY.');
    const model = String(input.model || this.defaultModel || '').replace(/^fal\//i, '').replace(/^\/+|\/+$/g, '');
    if (!/^[a-zA-Z0-9._-]+(\/[a-zA-Z0-9._-]+){1,4}$/.test(model)) {
      throw new Error('fal: indica un modelo valido (p. ej. owner/app/ruta) o define FAL_VIDEO_MODEL.');
    }
    const prompt = String(input.prompt || '').trim();
    if (prompt.length < 4) throw new Error('fal: el prompt debe tener al menos 4 caracteres.');
    const profile = this.profiles[model] || {};
    const duration = Number(input.durationSec ?? input.duration) || 5;
    const body: Record<string, unknown> = { prompt: [prompt, input.styleAnchor].filter(Boolean).join(' | ') };
    const arField = profile.aspectRatioField === undefined ? 'aspect_ratio' : profile.aspectRatioField;
    if (arField) body[arField] = input.aspectRatio || '9:16';
    if (profile.durationAs !== 'omit') {
      body.duration = profile.durationAs === 'string' ? String(duration) : profile.durationAs === 'string_s' ? `${duration}s` : duration;
    }
    if (input.negativePrompt) body.negative_prompt = input.negativePrompt;
    const rawImg = String(input.imageUrl || input.src || '').trim();
    if (rawImg) {
      const local = readLocalImageAsDataUrl(rawImg);
      body[profile.imageField || 'image_url'] = local || assertPublicDownloadUrl(rawImg).toString();
    }
    Object.assign(body, profile.extra || {});
    const url = new URL(`${this.queueBase.replace(/\/+$/, '')}/${model}`);
    if (webhookUrl) url.searchParams.set('fal_webhook', webhookUrl);
    const res = await fetch(url, { method: 'POST', headers: this.auth(true), body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    const raw = await res.text();
    if (!res.ok) throw new Error(this.scrub(`fal HTTP ${res.status}: ${raw.slice(0, 200)}`));
    const d = JSON.parse(raw) as { request_id?: string; status_url?: string; response_url?: string; cancel_url?: string; queue_position?: number };
    const id = String(d.request_id || '').trim();
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(id) || !d.status_url || !d.response_url) {
      throw new Error('fal: respuesta de cola incompleta (faltan request_id/status_url/response_url).');
    }
    return {
      provider: 'fal',
      model: `fal/${model}`,
      externalJobId: id,
      status: 'queued',
      queuePosition: d.queue_position,
      statusUrl: this.sameQueue(d.status_url).toString(),
      responseUrl: this.sameQueue(d.response_url).toString(),
      cancelUrl: d.cancel_url ? this.sameQueue(d.cancel_url).toString() : undefined,
      enrichedPrompt: String(body.prompt),
    };
  }

  async poll(meta: { statusUrl: string; responseUrl: string; externalJobId?: string }): Promise<VideoJobPollResult> {
    const cached = meta.externalJobId ? this.done.get(meta.externalJobId) : undefined;
    if (cached) return cached;
    const sres = await fetch(this.sameQueue(meta.statusUrl), { headers: this.auth(), signal: AbortSignal.timeout(20_000) });
    if (!sres.ok) throw new Error(`fal: HTTP ${sres.status} al consultar el estado.`);
    const s = (await sres.json()) as { status?: string; queue_position?: number };
    if (s.status === 'IN_QUEUE') return { status: 'queued', progress: 10, queuePosition: s.queue_position, logs: [] };
    if (s.status === 'IN_PROGRESS') return { status: 'processing', progress: 50, logs: [] };
    if (s.status !== 'COMPLETED') return { status: 'processing', progress: 30, logs: [] };
    const rres = await fetch(this.sameQueue(meta.responseUrl), { headers: this.auth(), signal: AbortSignal.timeout(30_000) });
    const rawOut = await rres.text();
    if (!rres.ok) return { status: 'failed', progress: 0, logs: [], error: this.scrub(`fal: el trabajo termino con error (HTTP ${rres.status}): ${rawOut.slice(0, 200)}`) };
    const found = extractVideoUrl(JSON.parse(rawOut));
    if (!found) return { status: 'failed', progress: 0, logs: [], error: 'fal: la salida no contiene una URL de video reconocible (esquema del modelo sin verificar).' };
    const src = assertDownloadUrl(found, this.allowLoopbackForTests);
    const id = String(meta.externalJobId || Date.now());
    // La credencial NO se envia a la CDN (otro origen): authOrigin no coincide a proposito.
    const { localUrl, bytes } = await downloadVideoToUploads(src, `fal_${id}.mp4`);
    const result: VideoJobPollResult = { status: 'completed', progress: 100, logs: ['Video recibido de fal.ai'], videoUrl: localUrl, contentType: 'video/mp4', fileSize: bytes };
    if (meta.externalJobId) this.done.set(meta.externalJobId, result);
    return result;
  }

  async cancel(cancelUrl: string): Promise<boolean> {
    try {
      const res = await fetch(this.sameQueue(cancelUrl), { method: 'PUT', headers: this.auth(), signal: AbortSignal.timeout(15_000) });
      return res.status === 200 || res.status === 202;
    } catch {
      return false;
    }
  }

  static clamp = clampProgress;
}
