// Adaptador OpenRouter Video API (agregador). Protocolo segun la documentacion oficial consultada el 2026-12-09:
//   GET  /api/v1/videos/models           -> catalogo con duraciones/resoluciones/relaciones/precios (sin coste)
//   POST /api/v1/videos                  -> 202 {id, polling_url, status}
//   GET  {polling_url}                   -> status pending|in_progress|completed|failed, unsigned_urls, usage.cost
//   GET  /api/v1/videos/{id}/content?index=0 -> bytes del video (Bearer)
// ESTADO: probado solo contra un servidor simulado. Generar video en OpenRouter COBRA por uso: el Gateway solo lo
// registra si el usuario lo activa expresamente (VF_VIDEO_ENGINES) y existe OPENROUTER_API_KEY.
// Imagen-a-video: no soportado aun (el formato exacto de frame_images no se verifico en la documentacion).
import type {
  VideoGenerationInput,
  VideoGenerationProviderAdapter,
  VideoJobPollResult,
  VideoJobSubmitResult,
  VideoModelSpec,
} from '../../render/video-gen-adapter.js';
import { clampProgress, downloadVideoToUploads, redactSecret, validateCloudBaseUrl } from '../net.js';

export const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

interface OrModel {
  id?: string;
  name?: string;
  supported_durations?: number[];
  supported_resolutions?: string[];
  supported_aspect_ratios?: string[];
  [k: string]: unknown;
}

export class OpenRouterVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'openrouter';
  readonly passthroughModels = true;
  private readonly base: URL;
  private discovered: OrModel[] = [];
  private readonly done = new Map<string, VideoJobPollResult>();

  constructor(
    private readonly getKey: () => string | undefined,
    baseUrl: string = OPENROUTER_BASE,
    private readonly defaultModel?: string,
    /** Solo pruebas: admite http://127.0.0.1 como base. */
    allowLoopbackForTests = false
  ) {
    const lb = new URL(baseUrl);
    this.base =
      allowLoopbackForTests && lb.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(lb.hostname)
        ? lb
        : validateCloudBaseUrl(baseUrl, 'OPENROUTER base URL');
  }

  isConfigured(): boolean {
    return Boolean(this.getKey());
  }

  private url(p: string): string {
    return `${this.base.origin}${this.base.pathname.replace(/\/+$/, '')}/${p.replace(/^\/+/, '')}`;
  }

  private headers(json = false): Record<string, string> {
    const k = this.getKey();
    return { ...(json ? { 'content-type': 'application/json' } : {}), ...(k ? { authorization: `Bearer ${k}` } : {}) };
  }

  private scrub(msg: string): string {
    return redactSecret(msg, [this.getKey()]);
  }

  /** Consulta el catalogo real del proveedor. No consume creditos. */
  async discoverModels(): Promise<OrModel[]> {
    const res = await fetch(this.url('videos/models'), { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`OpenRouter: HTTP ${res.status} al listar modelos de video.`);
    const data = (await res.json()) as { data?: OrModel[] } | OrModel[];
    const list = Array.isArray(data) ? data : data.data || [];
    this.discovered = list.filter((m) => typeof m.id === 'string');
    return this.discovered;
  }

  listModels(): VideoModelSpec[] {
    return this.discovered.map((m) => ({
      id: `openrouter/${m.id}`,
      provider: 'openrouter' as const,
      label: `OpenRouter · ${m.name || m.id}`,
      mode: 'text_to_video' as const,
      supportedDurationsSec: Array.isArray(m.supported_durations) ? m.supported_durations.map(Number).filter(Boolean) : [5],
      supportedAspectRatios: (m.supported_aspect_ratios || ['16:9', '9:16']).filter((a): a is '9:16' | '16:9' | '1:1' =>
        ['9:16', '16:9', '1:1'].includes(a)
      ),
      requiresImageUrl: false,
      notes: 'De pago por uso. Modelo descubierto en vivo via GET /videos/models.',
    }));
  }

  async submit(input: VideoGenerationInput): Promise<VideoJobSubmitResult> {
    if (!this.getKey()) throw new Error('OpenRouter: falta OPENROUTER_API_KEY.');
    if (input.imageUrl || input.src) {
      throw new Error('OpenRouter: imagen-a-video aun no esta soportado por este adaptador (formato frame_images sin verificar).');
    }
    const model = String(input.model || this.defaultModel || '')
      .replace(/^openrouter\//i, '')
      .trim();
    if (!model) throw new Error('OpenRouter: indica un modelo (ver GET /v1/engines/openrouter/models) o define OPENROUTER_VIDEO_MODEL.');
    const prompt = String(input.prompt || '').trim();
    if (prompt.length < 4) throw new Error('OpenRouter: el prompt debe tener al menos 4 caracteres.');
    const enriched = [prompt, input.styleAnchor].filter(Boolean).join(' | ');
    const duration = Number(input.durationSec ?? input.duration) || 5;
    const res = await fetch(this.url('videos'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({
        model,
        prompt: enriched,
        duration,
        aspect_ratio: input.aspectRatio || '9:16',
        ...(input.resolution ? { resolution: input.resolution } : {}),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(this.scrub(`OpenRouter HTTP ${res.status}: ${raw.slice(0, 200)}`));
    const data = JSON.parse(raw) as { id?: string; polling_url?: string; status?: string };
    const id = String(data.id || '').trim();
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(id)) throw new Error('OpenRouter: respuesta sin id de trabajo valido.');
    const polling = data.polling_url ? new URL(data.polling_url, this.base) : new URL(this.url(`videos/${id}`));
    if (polling.origin !== this.base.origin) throw new Error('OpenRouter devolvio un polling_url de otro origen; se rechaza.');
    return {
      provider: 'openrouter',
      model: `openrouter/${model}`,
      externalJobId: id,
      status: data.status === 'in_progress' ? 'processing' : 'queued',
      statusUrl: polling.toString(),
      responseUrl: polling.toString(),
      cancelUrl: undefined,
      enrichedPrompt: enriched,
    };
  }

  async poll(meta: { statusUrl: string; externalJobId?: string }): Promise<VideoJobPollResult> {
    const cached = meta.externalJobId ? this.done.get(meta.externalJobId) : undefined;
    if (cached) return cached;
    const u = new URL(meta.statusUrl);
    if (u.origin !== this.base.origin) throw new Error('OpenRouter: statusUrl de otro origen; se rechaza.');
    const res = await fetch(u, { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`OpenRouter: HTTP ${res.status} al consultar el estado.`);
    const d = (await res.json()) as { status?: string; error?: string; usage?: { cost?: number } };
    if (d.status === 'failed') return { status: 'failed', progress: 0, logs: [], error: this.scrub(d.error || 'El proveedor marco el trabajo como fallido.') };
    if (d.status !== 'completed') {
      return { status: d.status === 'in_progress' ? 'processing' : 'queued', progress: d.status === 'in_progress' ? 40 : 10, logs: [] };
    }
    const id = String(meta.externalJobId || '');
    const { localUrl, bytes } = await downloadVideoToUploads(
      new URL(this.url(`videos/${encodeURIComponent(id)}/content?index=0`)),
      `openrouter_${id}.mp4`,
      { headers: this.headers(), authOrigin: this.base.origin }
    );
    const result: VideoJobPollResult = {
      status: 'completed',
      progress: 100,
      logs: [`Video recibido de OpenRouter${typeof d.usage?.cost === 'number' ? ` (coste informado: ${d.usage.cost})` : ''}`],
      videoUrl: localUrl,
      contentType: 'video/mp4',
      fileSize: bytes,
    };
    if (id) this.done.set(id, result);
    return result;
  }

  async cancel(): Promise<boolean> {
    return false; // La documentacion consultada no describe un endpoint de cancelacion.
  }

  /** Mensaje de progreso generico para el cliente. */
  static clamp = clampProgress;
}
