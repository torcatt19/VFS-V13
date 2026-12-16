// Adaptador generico "video asincrono estilo OpenAI-compatible", segun la forma descrita en el articulo de NovAI
// (dev.to, consultado el 2026-12-09), unica fuente encontrada de una API de video con modelo a coste cero:
//   POST {base}/v1/video/generations {model, prompt}  -> {id}
//   GET  {base}/v1/video/generations/{id}             -> {status: ... "succeeded"|"failed", content:{video_url}}
//   Cabecera: Authorization: Bearer <clave>
// Es una pasarela de TERCEROS (el autor declara conflicto de interes; enruta a la plataforma domestica china de Zhipu;
// no se publican cuotas numericas ni terminos comerciales). Por eso: no se activa sola, exige OPENAI_COMPAT_VIDEO_URL +
// OPENAI_COMPAT_VIDEO_API_KEY + OPENAI_COMPAT_VIDEO_MODEL, y se recomienda NO enviarle contenido confidencial.
// ESTADO: probado solo contra un servidor simulado; el servicio real NO se ha contactado.
import type {
  VideoGenerationInput,
  VideoGenerationProviderAdapter,
  VideoJobPollResult,
  VideoJobSubmitResult,
  VideoModelSpec,
} from '../../render/video-gen-adapter.js';
import { assertPublicDownloadUrl, downloadVideoToUploads, redactSecret, validateCloudBaseUrl } from '../net.js';

export class OpenAiCompatVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'openai_compat';
  private readonly base: URL;
  private readonly done = new Map<string, VideoJobPollResult>();

  constructor(
    baseUrl: string,
    private readonly getKey: () => string | undefined,
    private readonly model: string,
    /** Solo pruebas locales: permite http://127.0.0.1. */
    allowLoopbackForTests = false
  ) {
    const u = new URL(baseUrl);
    this.base = allowLoopbackForTests && u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) ? u : validateCloudBaseUrl(baseUrl, 'OPENAI_COMPAT_VIDEO_URL');
  }

  isConfigured(): boolean {
    return Boolean(this.getKey() && this.model);
  }

  listModels(): VideoModelSpec[] {
    return [
      {
        id: `openai_compat/${this.model}`,
        provider: 'openai_compat',
        label: `Pasarela compatible · ${this.model}`,
        mode: 'text_to_video',
        supportedDurationsSec: [5],
        supportedAspectRatios: ['9:16', '16:9', '1:1'],
        requiresImageUrl: false,
        notes: 'Pasarela de terceros. Cuotas y terminos sin verificar: no enviar contenido confidencial.',
      },
    ];
  }

  private url(p: string): string {
    return `${this.base.origin}${this.base.pathname.replace(/\/+$/, '')}/${p.replace(/^\/+/, '')}`;
  }

  private headers(json = false): Record<string, string> {
    const k = this.getKey();
    return { ...(json ? { 'content-type': 'application/json' } : {}), ...(k ? { authorization: `Bearer ${k}` } : {}) };
  }

  private scrub(m: string): string {
    return redactSecret(m, [this.getKey()]);
  }

  async submit(input: VideoGenerationInput): Promise<VideoJobSubmitResult> {
    if (!this.getKey()) throw new Error('Pasarela compatible: falta OPENAI_COMPAT_VIDEO_API_KEY.');
    const prompt = String(input.prompt || '').trim();
    if (prompt.length < 4) throw new Error('El prompt debe tener al menos 4 caracteres.');
    const enriched = [prompt, input.styleAnchor].filter(Boolean).join(' | ');
    const res = await fetch(this.url('v1/video/generations'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ model: this.model, prompt: enriched }),
      signal: AbortSignal.timeout(30_000),
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(this.scrub(`Pasarela compatible HTTP ${res.status}: ${raw.slice(0, 200)}`));
    const d = JSON.parse(raw) as { id?: string };
    const id = String(d.id || '').trim();
    if (!/^[a-zA-Z0-9._:-]{1,160}$/.test(id)) throw new Error('Pasarela compatible: respuesta sin id valido.');
    const statusUrl = this.url(`v1/video/generations/${encodeURIComponent(id)}`);
    return { provider: 'openai_compat', model: `openai_compat/${this.model}`, externalJobId: id, status: 'queued', statusUrl, responseUrl: statusUrl, enrichedPrompt: enriched };
  }

  async poll(meta: { statusUrl: string; externalJobId?: string }): Promise<VideoJobPollResult> {
    const cached = meta.externalJobId ? this.done.get(meta.externalJobId) : undefined;
    if (cached) return cached;
    const u = new URL(meta.statusUrl);
    if (u.origin !== this.base.origin) throw new Error('Pasarela compatible: statusUrl de otro origen; se rechaza.');
    const res = await fetch(u, { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`Pasarela compatible: HTTP ${res.status} al consultar el estado.`);
    const d = (await res.json()) as { status?: string; error?: unknown; content?: { video_url?: string } };
    if (d.status === 'failed') return { status: 'failed', progress: 0, logs: [], error: this.scrub(typeof d.error === 'string' ? d.error : 'La pasarela marco el trabajo como fallido.') };
    if (d.status !== 'succeeded') return { status: d.status === 'running' || d.status === 'processing' ? 'processing' : 'queued', progress: 30, logs: [] };
    if (!d.content?.video_url) return { status: 'failed', progress: 0, logs: [], error: 'La pasarela marco "succeeded" sin video_url.' };
    const src = new URL(d.content.video_url, this.base);
    const safe = src.origin === this.base.origin ? src : assertPublicDownloadUrl(src.toString());
    const id = String(meta.externalJobId || Date.now());
    const { localUrl, bytes } = await downloadVideoToUploads(safe, `compat_${id}.mp4`, { headers: this.headers(), authOrigin: this.base.origin });
    const result: VideoJobPollResult = { status: 'completed', progress: 100, logs: ['Video recibido de la pasarela'], videoUrl: localUrl, contentType: 'video/mp4', fileSize: bytes };
    if (meta.externalJobId) this.done.set(meta.externalJobId, result);
    return result;
  }

  async cancel(): Promise<boolean> {
    return false; // Sin cancelacion documentada.
  }
}
