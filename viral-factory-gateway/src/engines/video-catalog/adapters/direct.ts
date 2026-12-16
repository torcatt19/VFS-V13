// Adaptadores DIRECTOS de vídeo (sin agregador): Kling, Runway, Luma, Google Veo, MiniMax, PixVerse, Vidu y Krea.
// Todos siguen el mismo protocolo asíncrono: crear tarea → id → consultar estado → URL del vídeo → descarga al Gateway.
// Cada especificación cita la documentación oficial consultada el 11-dic-2026; lo que la documentación NO confirmaba
// se marca como «sin verificar» en `verified`. Ninguno se ha ejecutado contra la API real (presupuesto 0 USD): están
// probados contra un servidor simulado que reproduce el contrato documentado. Todos son de pago: el control de gasto
// (core/spend-guard.ts) los bloquea mientras VF_ALLOW_PAID_VIDEO_ENGINES=0 o falte la aprobación de la petición.
import type {
  VideoAspectRatio,
  VideoGenerationInput,
  VideoGenerationProviderAdapter,
  VideoJobPollResult,
  VideoJobSubmitResult,
  VideoModelSpec,
} from '../../render/video-gen-adapter.js';
import { assertDownloadUrl, assertPublicDownloadUrl, downloadVideoToUploads, readLocalImageAsDataUrl, redactSecret } from '../net.js';

type State = 'queued' | 'processing' | 'completed' | 'failed';
interface Req { url: string; method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: unknown }
export interface DirectSpec {
  id: string;
  label: string;
  /** Raíz por defecto de la API (https). Las pruebas la sustituyen por un servidor simulado local. */
  base: string;
  docs: string;
  /** Qué partes del contrato confirmó la documentación y cuáles no. */
  verified: string;
  models: Array<{ id: string; mode: 'text_to_video' | 'image_to_video'; durations: number[]; ratios: VideoAspectRatio[]; note?: string }>;
  auth: (key: string) => Record<string, string>;
  create: (base: string, model: string, input: VideoGenerationInput & { promptText: string; image?: string }) => Req;
  taskId: (json: any) => string | undefined;
  status: (base: string, id: string) => Req;
  parse: (json: any) => { state: State; url?: string; error?: string };
  /** Veo: la URL del vídeo exige la clave y redirige a un almacenamiento público. */
  downloadWithKey?: boolean;
}

const RATIO_RUNWAY: Record<string, string> = { '16:9': '1280:720', '9:16': '720:1280', '1:1': '960:960' };
const ok = (s: unknown, list: string[]) => list.includes(String(s || '').toLowerCase());
const dur = (i: VideoGenerationInput, allowed: number[]) => {
  const want = Number(i.durationSec ?? i.duration) || allowed[0];
  return allowed.reduce((best, d) => (Math.abs(d - want) < Math.abs(best - want) ? d : best), allowed[0]);
};

export const DIRECT_SPECS: DirectSpec[] = [
  {
    id: 'kling',
    label: 'Kling AI',
    base: 'https://api-singapore.klingai.com',
    docs: 'https://kling.ai/document-api/api/video/2-6/text-to-video/create-text-to-video.md',
    verified: 'Crear (2.6, texto→vídeo) y consultar (/tasks?task_ids=) verificados en la documentación. Imagen→vídeo pendiente: la página no daba el campo de imagen.',
    models: [{ id: 'kling-2.6', mode: 'text_to_video', durations: [5, 10], ratios: ['16:9', '9:16', '1:1'] }],
    auth: (k) => ({ authorization: `Bearer ${k}` }),
    create: (base, model, i) => ({
      url: `${base}/text-to-video/${encodeURIComponent(model)}`,
      body: { prompt: i.promptText.slice(0, 2500), settings: { resolution: '720p', aspect_ratio: ok(i.aspectRatio, ['16:9', '9:16', '1:1']) ? i.aspectRatio : '16:9', duration: dur(i, [5, 10]), audio: 'off' } },
    }),
    taskId: (j) => j?.data?.id,
    status: (base, id) => ({ url: `${base}/tasks?task_ids=${encodeURIComponent(id)}` }),
    parse: (j) => {
      const t = Array.isArray(j?.data) ? j.data[0] : j?.data;
      const s = String(t?.status || '');
      if (s === 'succeeded') return { state: 'completed', url: (t?.outputs || []).find((o: any) => o?.type === 'video')?.url };
      if (s === 'failed') return { state: 'failed', error: t?.error || t?.message || 'Kling: la tarea falló.' };
      return { state: s === 'processing' ? 'processing' : 'queued' };
    },
  },
  {
    id: 'runway',
    label: 'Runway',
    base: 'https://api.dev.runwayml.com',
    docs: 'https://docs.dev.runwayml.com/ai-context.md',
    verified: 'Base, cabeceras (Bearer + X-Runway-Version 2024-11-06), /v1/text_to_video y /v1/tasks/{id} verificados. El campo promptImage de imagen→vídeo es el de la API pública, sin verificar en esa página.',
    models: [
      { id: 'gen4.5', mode: 'text_to_video', durations: [5, 10], ratios: ['16:9', '9:16'] },
      { id: 'gen4_turbo', mode: 'image_to_video', durations: [5, 10], ratios: ['16:9', '9:16', '1:1'], note: 'Necesita imagen de referencia.' },
    ],
    auth: (k) => ({ authorization: `Bearer ${k}`, 'x-runway-version': '2024-11-06' }),
    create: (base, model, i) => ({
      url: `${base}/v1/${i.image ? 'image_to_video' : 'text_to_video'}`,
      body: { model, promptText: i.promptText.slice(0, 1000), ratio: RATIO_RUNWAY[String(i.aspectRatio)] || '1280:720', duration: dur(i, [5, 10]), ...(i.image ? { promptImage: i.image } : {}) },
    }),
    taskId: (j) => j?.id,
    status: (base, id) => ({ url: `${base}/v1/tasks/${encodeURIComponent(id)}` }),
    parse: (j) => {
      const s = String(j?.status || '');
      if (s === 'SUCCEEDED') return { state: 'completed', url: Array.isArray(j?.output) ? j.output[0] : undefined };
      if (s === 'FAILED' || s === 'CANCELLED') return { state: 'failed', error: j?.failure || `Runway: ${s}` };
      return { state: s === 'RUNNING' ? 'processing' : 'queued' };
    },
  },
  {
    id: 'luma',
    label: 'Luma AI (Ray 2)',
    base: 'https://api.lumalabs.ai/dream-machine/v1',
    docs: 'https://docs.lumalabs.ai/docs/video-generation.md',
    verified: 'POST /generations, GET /generations/{id}, state y assets.video verificados. Luma avisa de que su API más reciente está en docs.agents.lumalabs.ai.',
    models: [
      { id: 'ray-2', mode: 'text_to_video', durations: [5], ratios: ['16:9', '9:16', '1:1'] },
      { id: 'ray-flash-2', mode: 'text_to_video', durations: [5], ratios: ['16:9', '9:16', '1:1'] },
    ],
    auth: (k) => ({ authorization: `Bearer ${k}` }),
    create: (base, model, i) => ({
      url: `${base}/generations`,
      body: { prompt: i.promptText, model, resolution: '720p', duration: '5s', aspect_ratio: i.aspectRatio || '16:9', ...(i.image && /^https:/.test(i.image) ? { keyframes: { frame0: { type: 'image', url: i.image } } } : {}) },
    }),
    taskId: (j) => j?.id,
    status: (base, id) => ({ url: `${base}/generations/${encodeURIComponent(id)}` }),
    parse: (j) => {
      const s = String(j?.state || '');
      if (s === 'completed') return { state: 'completed', url: j?.assets?.video };
      if (s === 'failed') return { state: 'failed', error: j?.failure_reason || 'Luma: la generación falló.' };
      return { state: s === 'dreaming' ? 'processing' : 'queued' };
    },
  },
  {
    id: 'google_veo',
    label: 'Google Veo (Gemini API)',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    docs: 'https://ai.google.dev/gemini-api/docs/veo',
    verified: 'predictLongRunning, sondeo de la operación y generatedSamples[0].video.uri verificados. AVISO de la documentación: los modelos veo-3.1-*-preview se cerraron el 22-oct-2026; hay que indicar un modelo vigente.',
    models: [{ id: 'veo-3.1-fast-generate-preview', mode: 'text_to_video', durations: [4, 6, 8], ratios: ['16:9', '9:16'], note: 'Modelo preview cerrado según Google: cambia el id por uno vigente.' }],
    auth: (k) => ({ 'x-goog-api-key': k }),
    create: (base, model, i) => ({
      url: `${base}/models/${encodeURIComponent(model)}:predictLongRunning`,
      body: { instances: [{ prompt: i.promptText, ...(i.image?.startsWith('data:') ? { image: { inlineData: { mimeType: i.image.slice(5, i.image.indexOf(';')), data: i.image.slice(i.image.indexOf(',') + 1) } } } : {}) }], parameters: { aspectRatio: i.aspectRatio === '9:16' ? '9:16' : '16:9', durationSeconds: String(dur(i, [4, 6, 8])) } },
    }),
    taskId: (j) => j?.name,
    status: (base, id) => ({ url: `${base}/${id.split('/').map(encodeURIComponent).join('/')}` }),
    parse: (j) => {
      if (j?.error) return { state: 'failed', error: j.error.message || 'Veo: error en la operación.' };
      if (!j?.done) return { state: 'processing' };
      const uri = j?.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
      return uri ? { state: 'completed', url: uri } : { state: 'failed', error: 'Veo: operación terminada sin vídeo (posible filtro de seguridad).' };
    },
    downloadWithKey: true,
  },
  {
    id: 'minimax',
    label: 'MiniMax / Hailuo (H3)',
    base: 'https://api.minimax.io',
    docs: 'https://platform.minimax.io/docs/api-reference/video-generation-v2-create.md',
    verified: 'POST /v2/video_generation (content con texto e imagen), GET /v2/query/video_generation/{task_id} y task.content.url verificados.',
    models: [
      { id: 'MiniMax-H3-Lite', mode: 'text_to_video', durations: [4, 6, 8, 10], ratios: ['16:9', '9:16', '1:1'], note: '≈0,04 USD/s a 768P según su tarifa.' },
      { id: 'MiniMax-H3', mode: 'text_to_video', durations: [4, 6, 8, 10], ratios: ['16:9', '9:16', '1:1'] },
    ],
    auth: (k) => ({ authorization: `Bearer ${k}` }),
    create: (base, model, i) => ({
      url: `${base}/v2/video_generation`,
      body: { model, duration: Math.min(15, Math.max(4, dur(i, [4, 6, 8, 10]))), resolution: '768P', content: [{ type: 'text', text: i.promptText }, ...(i.image ? [{ type: 'image_url', image_url: { url: i.image }, role: 'first_frame' }] : [])] },
    }),
    taskId: (j) => j?.task_id,
    status: (base, id) => ({ url: `${base}/v2/query/video_generation/${encodeURIComponent(id)}` }),
    parse: (j) => {
      const s = String(j?.task?.status || '');
      if (s === 'succeeded') return { state: 'completed', url: j?.task?.content?.url };
      if (s === 'failed' || s === 'cancelled') return { state: 'failed', error: j?.task?.error?.message || `MiniMax: ${s}` };
      return { state: s === 'running' ? 'processing' : 'queued' };
    },
  },
  {
    id: 'pixverse',
    label: 'PixVerse',
    base: 'https://app-api.pixverse.ai',
    docs: 'https://docs.platform.pixverse.ai/text-to-video-13016634e0',
    verified: 'POST /openapi/v2/video/text/generate (API-KEY + Ai-trace-id), GET /openapi/v2/video/result/{id}, estados 1/5/7/8 y Resp.url verificados. Valores permitidos de calidad/duración no visibles en la página.',
    models: [{ id: 'v6-max', mode: 'text_to_video', durations: [5, 8], ratios: ['16:9', '9:16', '1:1'] }],
    auth: (k) => ({ 'api-key': k, 'ai-trace-id': globalThis.crypto.randomUUID() }),
    create: (base, model, i) => ({
      url: `${base}/openapi/v2/video/text/generate`,
      body: { model, prompt: i.promptText, duration: dur(i, [5, 8]), quality: '540p', aspect_ratio: i.aspectRatio || '16:9' },
    }),
    taskId: (j) => (j?.ErrCode === 0 && j?.Resp?.video_id != null ? String(j.Resp.video_id) : undefined),
    status: (base, id) => ({ url: `${base}/openapi/v2/video/result/${encodeURIComponent(id)}` }),
    parse: (j) => {
      if (j?.ErrCode && j.ErrCode !== 0) return { state: 'failed', error: `PixVerse: ${j.ErrMsg || j.ErrCode}` };
      const s = Number(j?.Resp?.status);
      if (s === 1) return { state: 'completed', url: j?.Resp?.url };
      if (s === 7) return { state: 'failed', error: 'PixVerse: la moderación de contenido rechazó la petición.' };
      if (s === 8) return { state: 'failed', error: 'PixVerse: la generación falló.' };
      return { state: 'processing' };
    },
  },
  {
    id: 'vidu',
    label: 'Vidu (Q3)',
    base: 'https://api.vidu.com',
    docs: 'https://platform.vidu.com/docs/api-reference/video-models/vidu-q3/text-to-video',
    verified: 'POST /ent/v2/text2video (Authorization: Token), GET /ent/v2/tasks/{id}/creations, estados y creations[].url verificados.',
    models: [
      { id: 'viduq3-turbo', mode: 'text_to_video', durations: [5, 8], ratios: ['16:9', '9:16', '1:1'] },
      { id: 'viduq3-pro', mode: 'text_to_video', durations: [5, 8], ratios: ['16:9', '9:16', '1:1'] },
    ],
    auth: (k) => ({ authorization: `Token ${k}` }),
    create: (base, model, i) => ({
      url: `${base}/ent/v2/text2video`,
      body: { model, prompt: i.promptText, duration: dur(i, [5, 8]), aspect_ratio: i.aspectRatio || '16:9', resolution: '720p', audio: false },
    }),
    taskId: (j) => j?.task_id,
    status: (base, id) => ({ url: `${base}/ent/v2/tasks/${encodeURIComponent(id)}/creations` }),
    parse: (j) => {
      const s = String(j?.state || '');
      if (s === 'success') return { state: 'completed', url: j?.creations?.[0]?.url };
      if (s === 'failed') return { state: 'failed', error: j?.err_code ? `Vidu: ${j.err_code}` : 'Vidu: la tarea falló.' };
      return { state: s === 'processing' ? 'processing' : 'queued' };
    },
  },
  {
    id: 'krea',
    label: 'Krea',
    base: 'https://api.krea.ai',
    docs: 'https://www.krea.ai/docs/developers/job-lifecycle.md',
    verified: 'Base, Bearer, job_id y GET /jobs/{id} con result.urls verificados. La ruta exacta de cada modelo de vídeo (/generate/video/…) y sus campos NO estaban en la documentación consultada: indica el modelo como «proveedor/modelo» de su referencia.',
    models: [],
    auth: (k) => ({ authorization: `Bearer ${k}` }),
    create: (base, model, i) => ({ url: `${base}/generate/video/${model.split('/').map(encodeURIComponent).join('/')}`, body: { prompt: i.promptText, ...(i.image && /^https:/.test(i.image) ? { imageUrl: i.image } : {}) } }),
    taskId: (j) => j?.job_id,
    status: (base, id) => ({ url: `${base}/jobs/${encodeURIComponent(id)}` }),
    parse: (j) => {
      const s = String(j?.status || '');
      if (s === 'completed') return { state: 'completed', url: j?.result?.urls?.[0] };
      if (s === 'failed' || s === 'cancelled') return { state: 'failed', error: `Krea: ${s}` };
      return { state: ['processing', 'sampling', 'intermediate-complete'].includes(s) ? 'processing' : 'queued' };
    },
  },
];

export class DirectVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId: string;
  readonly passthroughModels = true;
  private readonly done = new Map<string, VideoJobPollResult>();
  private readonly base: string;

  constructor(
    readonly spec: DirectSpec,
    private readonly getKey: () => string | undefined,
    base?: string,
    private readonly allowLoopbackForTests = false
  ) {
    this.providerId = spec.id;
    this.base = (base || spec.base).replace(/\/+$/, '');
    const u = new URL(this.base);
    if (u.protocol !== 'https:' && !(allowLoopbackForTests && u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname))) {
      throw new Error(`${spec.label}: la URL base debe ser https.`);
    }
  }

  isConfigured(): boolean {
    return Boolean(this.getKey());
  }

  listModels(): VideoModelSpec[] {
    return this.spec.models.map((m) => ({
      id: `${this.spec.id}/${m.id}`,
      provider: this.spec.id as VideoModelSpec['provider'],
      label: `${this.spec.label} · ${m.id}`,
      mode: m.mode,
      supportedDurationsSec: m.durations,
      supportedAspectRatios: m.ratios,
      requiresImageUrl: m.mode === 'image_to_video',
      notes: `De pago (adaptador directo). ${m.note ? `${m.note} ` : ''}${this.spec.verified}`,
    }));
  }

  private scrub(m: string): string {
    return redactSecret(m, [this.getKey()]);
  }

  private async call(req: Req): Promise<any> {
    const key = this.getKey();
    if (!key) throw new Error(`${this.spec.label}: falta la clave en el .env.`);
    const u = new URL(req.url);
    if (u.origin !== new URL(this.base).origin) throw new Error(`${this.spec.label}: URL de otro origen; se rechaza.`);
    const res = await fetch(u, {
      method: req.method || (req.body !== undefined ? 'POST' : 'GET'),
      headers: { ...this.spec.auth(key), ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(req.headers || {}) },
      body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(this.scrub(`${this.spec.label} HTTP ${res.status}: ${raw.slice(0, 240)}`));
    try {
      return raw ? JSON.parse(raw) : {};
    } catch {
      throw new Error(`${this.spec.label}: respuesta no JSON.`);
    }
  }

  async submit(input: VideoGenerationInput): Promise<VideoJobSubmitResult> {
    const model = String(input.model || '').replace(new RegExp(`^${this.spec.id}/`, 'i'), '') || this.spec.models[0]?.id || '';
    if (!/^[a-zA-Z0-9._-]+(\/[a-zA-Z0-9._-]+){0,3}$/.test(model)) throw new Error(`${this.spec.label}: indica un modelo válido.`);
    const promptText = [String(input.prompt || '').trim(), input.styleAnchor].filter(Boolean).join(' | ');
    if (promptText.length < 4) throw new Error(`${this.spec.label}: el prompt debe tener al menos 4 caracteres.`);
    const rawImg = String(input.imageUrl || input.src || '').trim();
    const image = rawImg ? readLocalImageAsDataUrl(rawImg) || assertPublicDownloadUrl(rawImg).toString() : undefined;
    const j = await this.call(this.spec.create(this.base, model, { ...input, promptText, image }));
    const id = String(this.spec.taskId(j) || '').trim();
    if (!id || id.length > 256 || /[\s<>"]/.test(id)) throw new Error(this.scrub(`${this.spec.label}: respuesta sin id de tarea válido.`));
    const statusUrl = this.spec.status(this.base, id).url;
    return { provider: this.spec.id as VideoJobSubmitResult['provider'], model: `${this.spec.id}/${model}`, externalJobId: id, status: 'queued', statusUrl, responseUrl: statusUrl, enrichedPrompt: promptText };
  }

  async poll(meta: { statusUrl: string; externalJobId?: string }): Promise<VideoJobPollResult> {
    const cached = meta.externalJobId ? this.done.get(meta.externalJobId) : undefined;
    if (cached) return cached;
    const p = this.spec.parse(await this.call({ url: meta.statusUrl }));
    if (p.state === 'failed') return { status: 'failed', progress: 0, logs: [], error: this.scrub(String(p.error || 'falló')) };
    if (p.state !== 'completed') return { status: p.state, progress: p.state === 'processing' ? 45 : 10, logs: [] };
    if (!p.url) return { status: 'failed', progress: 0, logs: [], error: `${this.spec.label}: terminó sin URL de vídeo.` };
    const name = `${this.spec.id}_${String(meta.externalJobId || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '_').slice(-60)}.mp4`;
    let src = assertDownloadUrl(p.url, this.allowLoopbackForTests);
    if (this.spec.downloadWithKey) {
      // Veo: la URI exige la clave y responde con una redirección a un almacenamiento público.
      const r = await fetch(src, { headers: this.spec.auth(this.getKey() || ''), redirect: 'manual', signal: AbortSignal.timeout(30_000) });
      const loc = r.headers.get('location');
      if (r.status >= 300 && r.status < 400 && loc) src = assertDownloadUrl(new URL(loc, src).toString(), this.allowLoopbackForTests);
      else if (r.ok) {
        const { localUrl, bytes } = await downloadVideoToUploads(src, name, { headers: this.spec.auth(this.getKey() || ''), authOrigin: src.origin });
        return this.finish(meta, localUrl, bytes);
      } else throw new Error(`${this.spec.label}: HTTP ${r.status} al descargar el vídeo.`);
    }
    const { localUrl, bytes } = await downloadVideoToUploads(src, name);
    return this.finish(meta, localUrl, bytes);
  }

  private finish(meta: { externalJobId?: string }, localUrl: string, bytes: number): VideoJobPollResult {
    const result: VideoJobPollResult = { status: 'completed', progress: 100, logs: [`Vídeo recibido de ${this.spec.label}`], videoUrl: localUrl, contentType: 'video/mp4', fileSize: bytes };
    if (meta.externalJobId) this.done.set(meta.externalJobId, result);
    return result;
  }

  async cancel(): Promise<boolean> {
    return false; // Ninguna de las páginas consultadas documentaba la cancelación de forma uniforme.
  }
}
