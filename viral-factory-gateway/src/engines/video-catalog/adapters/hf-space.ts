// Vídeo IA GRATIS con Spaces oficiales de Hugging Face en ZeroGPU (v14.3). Protocolo Gradio de llamada en dos pasos:
//   POST {host}/gradio_api/call/{endpoint} {data:[…]} → {event_id}
//   GET  {host}/gradio_api/call/{endpoint}/{event_id} → texto SSE: «event: complete\ndata: [ {video:{url}} | {url}, … ]»
//   Imagen de entrada: POST {host}/gradio_api/upload (multipart «files») → ["/tmp/gradio/…"] y se pasa {path, meta}.
// API comprobada el 11-dic-2026 en /gradio_api/info y /config de cada Space, y con generaciones REALES desde el navegador
// del usuario: LTX-Video distilled (texto→vídeo, 448×768, 1,9 s) y FLUX.1-schnell → Wan 2.2 (imagen→vídeo, 480×832, 3 s).
// Coste: 0 USD. ZeroGPU da una cuota diaria de GPU gratuita por cuenta (con HUGGINGFACE_API_KEYS) o por IP (anónimo);
// al agotarse, el Space responde «error» y el Director pasa a la siguiente ruta. No hay cobro posible por esta vía.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type {
  VideoGenerationInput,
  VideoGenerationProviderAdapter,
  VideoJobPollResult,
  VideoJobSubmitResult,
  VideoModelSpec,
} from '../../render/video-gen-adapter.js';
import { LOCAL_UPLOAD_DIR, resolveSafeFile } from '../../render/ffmpeg-local.js';
import { trimBars } from '../../render/ai-keyframe.js';
import { redactSecret } from '../net.js';

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
type Aspect = '9:16' | '16:9' | '1:1';

export interface SpaceModel {
  id: string; // hf_space/<nombre>
  engineId: string; // entrada del catálogo
  label: string;
  host: string;
  endpoint: string;
  /** Prefijo de la API Gradio ('/gradio_api' en Gradio ≥5, '' en Gradio 4). */
  prefix: string;
  /** t2v: solo texto; i2v: necesita imagen (si no la hay, se genera un fotograma clave gratis con FLUX). */
  input: 't2v' | 'i2v' | 't2v_or_i2v';
  aspects: Aspect[];
  maxSec: number;
  minSec: number;
  verified: boolean;
  /** Space de un particular: su autor podría leer lo que se le envía, así que no recibe la clave de la cuenta (salvo VF_HF_COMMUNITY_AUTH=1). */
  community?: boolean;
  notes: string;
  build(o: { prompt: string; negative: string; aspect: Aspect; sec: number; image?: { path: string } }): unknown[];
  /** Endpoint alternativo cuando hay imagen (LTX usa /image_to_video). */
  imageEndpoint?: string;
}

const NEG = 'worst quality, inconsistent motion, blurry, jittery, distorted, watermark, text, subtitles';
/** LTX-2.x: múltiplos de 64, más resolución que LTX 0.9.8 (sigue siendo moderada para no agotar la cuota diaria). */
const ltx2Size = (a: Aspect) => (a === '9:16' ? { w: 576, h: 1024 } : a === '16:9' ? { w: 1024, h: 576 } : { w: 768, h: 768 });
const ltxSize = (a: Aspect) => (a === '9:16' ? { w: 480, h: 832 } : a === '16:9' ? { w: 832, h: 480 } : { w: 640, h: 640 });
const fileData = (path: string) => ({ path, meta: { _type: 'gradio.FileData' } });

export const HF_SPACE_MODELS: SpaceModel[] = [
  {
    id: 'hf_space/ltx-video-distilled', engineId: 'ltx-video', label: 'LTX-Video 0.9.8 distilled (Space oficial de Lightricks, GPU gratis)',
    host: 'https://lightricks-ltx-video-distilled.hf.space', endpoint: 'text_to_video', imageEndpoint: 'image_to_video', prefix: '/gradio_api',
    input: 't2v_or_i2v', aspects: ['9:16', '16:9', '1:1'], minSec: 1, maxSec: 8, verified: true,
    notes: 'Texto→vídeo e imagen→vídeo. Rápido (≈7 s por clip). Generación real comprobada el 11-dic-2026.',
    build: ({ prompt, negative, aspect, sec, image }) => {
      const { w, h } = ltxSize(aspect);
      return [prompt, negative, image ? fileData(image.path) : null, null, h, w, image ? 'image-to-video' : 'text-to-video', sec, 9, 42, true, 1, true];
    },
  },
  {
    id: 'hf_space/wan2.2-i2v', engineId: 'wan-2.2', label: 'Wan 2.2 I2V A14B (Space ZeroGPU, GPU gratis)',
    host: 'https://zerogpu-aoti-wan2-2-fp8da-aoti-faster.hf.space', endpoint: 'generate_video', prefix: '/gradio_api',
    input: 'i2v', aspects: ['9:16', '16:9', '1:1'], minSec: 1, maxSec: 5, verified: true,
    notes: 'La mejor calidad gratuita. Anima una imagen (si no hay, se crea con FLUX.1-schnell gratis). ≈36 s por clip de 3 s. Generación real comprobada el 11-dic-2026.',
    build: ({ prompt, negative, sec, image }) => [image ? fileData(image.path) : null, prompt, 6, negative, sec, 1, 1, 42, true],
  },
  {
    id: 'hf_space/cogvideox-5b', engineId: 'cogvideox', label: 'CogVideoX-5B (Space oficial de Zhipu, GPU gratis)',
    host: 'https://zai-org-cogvideox-5b-space.hf.space', endpoint: 'generate', prefix: '/gradio_api',
    input: 't2v', aspects: ['16:9'], minSec: 6, maxSec: 6, verified: false,
    notes: 'Solo horizontal 720×480, ≈6 s. API leída de /gradio_api/info; la generación real NO se pudo comprobar (cuota anónima agotada).',
    build: ({ prompt }) => [prompt, null, null, 0.8, -1, false, false],
  },
  {
    id: 'hf_space/animatediff-lightning', engineId: 'animatediff', label: 'AnimateDiff-Lightning (Space oficial de ByteDance, GPU gratis)',
    host: 'https://bytedance-animatediff-lightning.hf.space', endpoint: 'generate_image', prefix: '',
    input: 't2v', aspects: ['1:1'], minSec: 1, maxSec: 2, verified: false,
    notes: 'Animación estilo dibujo (ToonYou), clips muy cortos y cuadrados. API leída de /info; generación real NO comprobada.',
    build: ({ prompt }) => [prompt, 'ToonYou', '', '4'],
  },
  // v14.7: familias recientes (Spaces oficiales o del equipo de Hugging Face). API leída de /gradio_api/info el 12-dic-2026;
  // la generación real queda pendiente hasta probarla con la cuota de tu cuenta (la anónima estaba agotada ese día).
  {
    id: 'hf_space/ltx-2.5', engineId: 'ltx-2.5', label: 'LTX-2.5 (Space oficial de Lightricks, GPU gratis)',
    host: 'https://lightricks-ltx-2-5.hf.space', endpoint: 'run', prefix: '/gradio_api',
    input: 't2v', aspects: ['9:16', '16:9', '1:1'], minSec: 2, maxSec: 5, verified: false, // el Space rechaza más de 5 s («Value 6 is greater than maximum value 5.0»)
    notes: 'Texto→vídeo de la familia LTX-2 (2026), con mejora automática del prompt. Licencia comunitaria LTX-2 (gratis por debajo de 10 M USD de ingresos).',
    build: ({ prompt, aspect, sec }) => {
      const { w, h } = ltx2Size(aspect);
      return [prompt, null, h, w, sec, 42, 'conv', false, true, true];
    },
  },
  {
    id: 'hf_space/ltx-2.3', engineId: 'ltx-2.3', label: 'LTX-2.3 imagen→vídeo (Space oficial de Lightricks, GPU gratis)',
    host: 'https://lightricks-ltx-2-3.hf.space', endpoint: 'generate_video', prefix: '/gradio_api',
    input: 'i2v', aspects: ['9:16', '16:9', '1:1'], minSec: 2, maxSec: 10, verified: true,
    notes: 'Hasta 10 s en UNA toma, con sonido ambiente propio. Parte de un fotograma clave (FLUX gratis si no hay imagen). Generación real comprobada el 19-dic-2026: 8 s, 576×1024, 24 fps, 65 s de espera. Licencia comunitaria LTX-2.',
    build: ({ prompt, aspect, sec, image }) => {
      const { w, h } = ltx2Size(aspect);
      return [image ? fileData(image.path) : null, prompt, sec, false, 42, true, h, w];
    },
  },
  {
    id: 'hf_space/hunyuan-1.5', engineId: 'hunyuanvideo-1.5', label: 'HunyuanVideo 1.5 imagen→vídeo (Space ZeroGPU, GPU gratis)',
    host: 'https://multimodalart-hunyuan-video-1-5.hf.space', endpoint: 'generate', prefix: '/gradio_api',
    input: 'i2v', aspects: ['9:16', '16:9', '1:1'], minSec: 2, maxSec: 5, verified: false,
    notes: 'Tencent HunyuanVideo 1.5 (6 pasos). Licencia Tencent: no se puede usar en la UE, Reino Unido ni Corea del Sur.',
    build: ({ prompt, sec, image }) => [image ? fileData(image.path) : null, prompt, Math.min(121, Math.round(sec * 24) + 1), 6, 5, -1, 1, true],
  },
  {
    id: 'hf_space/wan2.2-lightning-i2v', engineId: 'wan-2.2-lightning', label: 'Wan 2.2 Lightning I2V 4/8 pasos (Space COMUNITARIO, GPU gratis)',
    host: 'https://saravutw-wan2-2-i2v-lightning-4-8step-custom.hf.space', endpoint: 'generate_video', prefix: '/gradio_api',
    input: 'i2v', aspects: ['9:16', '16:9', '1:1'], minSec: 1, maxSec: 5, verified: false, community: true,
    notes: 'Espacio de un particular, no de Wan ni de Hugging Face: elige al azar un modelo Wan 2.2 de una organización de pruebas, así que el resultado y la licencia de los pesos no están garantizados. Usa GPU grande (gasta el doble de cupo). API leída el 19-dic-2026; generación real SIN comprobar.',
    // frame_multiplier va como NÚMERO: sus opciones son 16/32/64/128 enteros y Gradio rechaza el texto '32'.
    build: ({ prompt, negative, sec, image }) => [image ? fileData(image.path) : null, null, prompt, 4, negative, sec, 1, 1, 42, true, 5, 'FlowMatchEulerDiscrete', 3, 32, false, true],
  },
];

/** Id interno del generador de fotogramas (para la espera tras agotar cuota). */
export const FLUX_ID = 'hf_space/flux-schnell';
export const FLUX_SPACE = { host: 'https://black-forest-labs-flux-1-schnell.hf.space', endpoint: 'infer', prefix: '/gradio_api' };
const ALLOWED_HOSTS = new Set([...HF_SPACE_MODELS.map((m) => new URL(m.host).hostname), new URL(FLUX_SPACE.host).hostname]);

/** Los Spaces de particulares están apagados: sin la clave no dan cupo. Se encienden con VF_HF_COMMUNITY_AUTH=1, que se la envía. */
export function spaceEnabled(m: Pick<SpaceModel, 'community'>, env: NodeJS.ProcessEnv = process.env): boolean {
  return !m.community || env.VF_HF_COMMUNITY_AUTH === '1';
}
const COMMUNITY_HOSTS = new Set(HF_SPACE_MODELS.filter((m) => m.community).map((m) => new URL(m.host).hostname));

/** Extrae la URL del primer archivo de la respuesta Gradio ({video:{url}} o {url}). */
export function firstFileUrl(data: unknown): string | undefined {
  const arr = Array.isArray(data) ? data : [data];
  for (const it of arr) {
    if (!it || typeof it !== 'object') continue;
    const o = it as { url?: unknown; video?: { url?: unknown } };
    if (typeof o.video?.url === 'string') return o.video.url;
    if (typeof o.url === 'string') return o.url;
  }
  return undefined;
}

/** Lee el texto SSE de Gradio y devuelve el final: complete (datos) o error (mensaje). */
export function parseGradioSse(text: string): { ok: true; data: unknown } | { ok: false; message: string } | null {
  const events = [...String(text).matchAll(/event:\s*(\w+)\s*\ndata:\s*(.*)/g)];
  for (const [, ev, raw] of events.reverse()) {
    if (ev === 'complete') {
      try { return { ok: true, data: JSON.parse(raw) }; } catch { return { ok: false, message: 'Respuesta del Space ilegible.' }; }
    }
    if (ev === 'error') {
      let msg = '';
      try { const p = JSON.parse(raw) as unknown; msg = typeof p === 'string' ? p : (p as { message?: string } | null)?.message || ''; } catch { msg = raw; }
      return { ok: false, message: msg && msg !== 'null' ? msg.slice(0, 220) : 'el Space devolvió un error sin detalle (lo habitual: cuota diaria de GPU gratuita agotada o Space ocupado)' };
    }
  }
  return null;
}

interface Pending { promise: Promise<VideoJobPollResult>; result?: VideoJobPollResult }

export class HfSpaceVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'hf_space';
  private readonly jobs = new Map<string, Pending>();
  /** Tras un error de cuota, no se insiste con ese Space durante un rato (evita colas de fallos). */
  private readonly cooldown = new Map<string, number>();

  constructor(
    private readonly getToken: () => string | undefined,
    private readonly fetchImpl: FetchLike = (u, i) => fetch(u, i),
    private readonly opts: { skipDownload?: boolean; timeoutMs?: number; /** Para quitar franjas negras del fotograma de respaldo. */ ffmpegBin?: string } = {}
  ) {}

  isConfigured(): boolean {
    return true; // sin clave también funciona (cuota anónima por IP); con HUGGINGFACE_API_KEYS usa la cuota de tu cuenta
  }

  listModels(): VideoModelSpec[] {
    return HF_SPACE_MODELS.map((m) => ({
      id: m.id, provider: 'hf_space' as never, label: m.label, mode: (m.input === 'i2v' ? 'image_to_video' : 'text_to_video') as never,
      supportedDurationsSec: Array.from(new Set([m.minSec, Math.min(3, m.maxSec), m.maxSec])), supportedAspectRatios: m.aspects as never,
      requiresImageUrl: false, notes: m.notes,
    }));
  }

  findModel(id?: string): SpaceModel {
    const clean = String(id || '').toLowerCase();
    return HF_SPACE_MODELS.find((m) => m.id === clean || clean.endsWith(m.id.split('/')[1])) || HF_SPACE_MODELS[0];
  }

  coolingDown(modelId: string): boolean {
    return (this.cooldown.get(modelId) || 0) > Date.now();
  }

  private headers(json: boolean, url: string): Record<string, string> {
    const withheld = COMMUNITY_HOSTS.has(new URL(url).hostname) && !spaceEnabled({ community: true });
    const t = withheld ? undefined : this.getToken();
    return { ...(json ? { 'content-type': 'application/json' } : {}), ...(t ? { authorization: `Bearer ${t}` } : {}) };
  }

  private scrub(m: string): string {
    return redactSecret(m, [this.getToken()]);
  }

  private assertHost(url: string): URL {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname)) throw new Error(`Host no permitido para hf_space: ${u.hostname}`);
    return u;
  }

  /** fn_index de cada endpoint (de /config); null = el Space no lo publica y se usa /call. */
  private readonly fnIndex = new Map<string, number | null>();

  private async fnIndexOf(host: string, prefix: string, endpoint: string): Promise<number | null> {
    const key = `${host}#${endpoint}`;
    const known = this.fnIndex.get(key);
    if (known !== undefined) return known;
    let idx: number | null = null;
    try {
      if (prefix) {
        const url = `${host}/config`;
        this.assertHost(url);
        const r = await this.fetchImpl(url, { headers: this.headers(false, url), signal: AbortSignal.timeout(20_000) });
        if (r.ok) {
          const c = (await r.json()) as { dependencies?: Array<{ id?: number; api_name?: string }> };
          const id = c.dependencies?.find((d) => d.api_name === endpoint)?.id;
          if (typeof id === 'number') idx = id;
        }
      }
    } catch { return null; /* pasajero: no se recuerda */ }
    this.fnIndex.set(key, idx);
    return idx;
  }

  /**
   * Cola de Gradio (la que usa la propia web del Space). A diferencia de /call, devuelve el MOTIVO del fallo
   * (duración no admitida, cupo agotado y cuánto falta...) en vez de «error: null».
   */
  private async queueCall(host: string, prefix: string, fn: number, data: unknown[]): Promise<unknown> {
    const base = `${host}${prefix}/queue`;
    this.assertHost(base);
    const session = crypto.randomBytes(6).toString('hex');
    const res = await this.fetchImpl(`${base}/join`, { method: 'POST', headers: this.headers(true, base), body: JSON.stringify({ data, fn_index: fn, session_hash: session, event_data: null, trigger_id: null }), signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(this.scrub(`Space HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`));
    const sse = await this.fetchImpl(`${base}/data?session_hash=${session}`, { headers: this.headers(false, base), signal: AbortSignal.timeout(this.opts.timeoutMs ?? 600_000) });
    if (!sse.ok || !sse.body) throw new Error(`Space HTTP ${sse.status} al esperar el resultado.`);
    // Se lee mensaje a mensaje: el Space puede dejar la conexión abierta después de terminar.
    const reader = sse.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split(/\r?\n\r?\n/);
        buf = parts.pop() ?? '';
        for (const part of parts) {
          let m: { msg?: string; success?: boolean; message?: string; output?: { data?: unknown; error?: unknown } };
          try { m = JSON.parse(part.replace(/^data:\s*/, '')); } catch { continue; }
          if (m.msg === 'unexpected_error') throw new Error(this.scrub(String(m.message || 'error inesperado del Space').slice(0, 220)));
          if (m.msg !== 'process_completed') continue;
          if (m.success === false || m.output?.error) throw new Error(this.scrub(String(m.output?.error || 'el Space falló sin dar un motivo').slice(0, 220)));
          return m.output?.data;
        }
      }
    } finally { reader.cancel().catch(() => undefined); }
    throw new Error('El Space cerró la conexión sin resultado.');
  }

  /** Llamada Gradio completa. Devuelve los datos o lanza el mensaje de error. */
  private async gradioCall(host: string, prefix: string, endpoint: string, data: unknown[]): Promise<unknown> {
    const fn = await this.fnIndexOf(host, prefix, endpoint);
    if (fn !== null) return this.queueCall(host, prefix, fn, data);
    const base = `${host}${prefix}/call/${endpoint}`;
    this.assertHost(base);
    const res = await this.fetchImpl(base, { method: 'POST', headers: this.headers(true, base), body: JSON.stringify({ data }), signal: AbortSignal.timeout(30_000) });
    const raw = await res.text();
    if (!res.ok) throw new Error(this.scrub(`Space HTTP ${res.status}: ${raw.slice(0, 160)}`));
    const id = String((JSON.parse(raw) as { event_id?: string }).event_id || '');
    if (!/^[a-zA-Z0-9_-]{4,80}$/.test(id)) throw new Error('El Space no devolvió event_id.');
    const sse = await this.fetchImpl(`${base}/${id}`, { headers: this.headers(false, base), signal: AbortSignal.timeout(this.opts.timeoutMs ?? 600_000) });
    const out = parseGradioSse(await sse.text());
    if (!out) throw new Error('El Space cerró la conexión sin resultado.');
    if (!out.ok) throw new Error(this.scrub(out.message));
    return out.data;
  }

  private async uploadImage(host: string, prefix: string, buf: Buffer, ext: string): Promise<{ path: string }> {
    const fd = new FormData();
    fd.append('files', new Blob([new Uint8Array(buf)], { type: `image/${ext === 'jpg' ? 'jpeg' : ext}` }), `frame.${ext}`);
    const url = `${host}${prefix}/upload`;
    this.assertHost(url);
    const res = await this.fetchImpl(url, { method: 'POST', headers: this.headers(false, url), body: fd, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`No se pudo subir la imagen al Space (HTTP ${res.status}).`);
    const paths = (await res.json()) as string[];
    if (!Array.isArray(paths) || typeof paths[0] !== 'string') throw new Error('Respuesta de subida inválida.');
    return { path: paths[0] };
  }

  /** Descarga desde el Space (sigue como máximo 2 redirecciones, solo a dominios de Hugging Face, por HTTPS). */
  private async fetchBytes(url: string, maxBytes = 15 * 1024 * 1024, minBytes = 512): Promise<{ buf: Buffer; contentType: string }> {
    let u = this.assertHost(url);
    for (let hop = 0; hop < 3; hop++) {
      const sameSpace = ALLOWED_HOSTS.has(u.hostname);
      const res = await this.fetchImpl(u.toString(), { headers: sameSpace ? this.headers(false, u.toString()) : {}, redirect: 'manual', signal: AbortSignal.timeout(120_000) });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        const next = new URL(res.headers.get('location') as string, u);
        if (next.protocol !== 'https:' || !/(^|\.)(hf\.space|huggingface\.co|hf\.co)$/i.test(next.hostname)) throw new Error(`Redirección a un host no permitido: ${next.hostname}`);
        u = next;
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} al leer el archivo del Space.`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength > maxBytes || buf.byteLength < minBytes) throw new Error('Archivo del Space de tamaño no válido.');
      return { buf, contentType: (res.headers.get('content-type') || '').toLowerCase() };
    }
    throw new Error('Demasiadas redirecciones.');
  }

  /** Fotograma clave gratis con FLUX.1-schnell (Space oficial de Black Forest Labs). */
  async keyframe(prompt: string, aspect: Aspect, size?: { width: number; height: number }): Promise<{ buf: Buffer; ext: string; width: number; height: number }> {
    if (this.coolingDown(FLUX_ID)) throw new Error('FLUX.1-schnell: cuota gratuita de GPU agotada hace poco.');
    const r32 = (n: number) => Math.max(256, Math.min(1536, Math.round(n / 32) * 32));
    const [w, h] = size ? [r32(size.width), r32(size.height)] : aspect === '9:16' ? [576, 1024] : aspect === '16:9' ? [1024, 576] : [768, 768];
    let data: unknown;
    try {
      data = await this.gradioCall(FLUX_SPACE.host, FLUX_SPACE.prefix, FLUX_SPACE.endpoint, [`${prompt}, cinematic, high detail, no text`, 0, true, w, h, 4]);
    } catch (err) {
      if (/cuota|quota|exceeded|sin detalle|GPU/i.test(err instanceof Error ? err.message : '')) this.cooldown.set(FLUX_ID, Date.now() + 20 * 60_000);
      throw err;
    }
    const url = firstFileUrl(data);
    if (!url) throw new Error('FLUX no devolvió imagen.');
    const raw = { buffer: (await this.fetchBytes(url)).buf, ext: /\.png(\?|$)/i.test(url) ? 'png' : /\.jpe?g(\?|$)/i.test(url) ? 'jpg' : 'webp' };
    const clean = this.opts.ffmpegBin ? await trimBars(this.opts.ffmpegBin, raw, w, h) : raw;
    return { width: w, height: h, buf: clean.buffer, ext: clean.ext };
  }

  private localImage(imageUrl?: string): { buf: Buffer; ext: string } | undefined {
    const m = String(imageUrl || '').match(/^\/v1\/media\/uploads\/([a-zA-Z0-9._-]+\.(png|jpe?g|webp))$/i);
    if (!m) return undefined;
    const p = resolveSafeFile(LOCAL_UPLOAD_DIR, m[1]);
    return fs.existsSync(p) ? { buf: fs.readFileSync(p), ext: m[2].toLowerCase().replace('jpeg', 'jpg') } : undefined;
  }

  async submit(input: VideoGenerationInput): Promise<VideoJobSubmitResult> {
    const model = this.findModel(input.model);
    const prompt = [String(input.prompt || '').trim(), input.styleAnchor].filter(Boolean).join(', ').slice(0, 1500);
    if (prompt.length < 4) throw new Error('El prompt debe tener al menos 4 caracteres.');
    const aspect = (['9:16', '16:9', '1:1'].includes(String(input.aspectRatio)) ? input.aspectRatio : '9:16') as Aspect;
    if (!model.aspects.includes(aspect)) throw new Error(`${model.label} no admite el formato ${aspect}.`);
    if (this.coolingDown(model.id)) throw new Error(`${model.label}: cuota gratuita de GPU agotada hace poco; se reintentará más tarde.`);
    const sec = Math.max(model.minSec, Math.min(model.maxSec, Number(input.duration ?? input.durationSec) || 3));
    const jobId = `hfs_${crypto.randomBytes(6).toString('hex')}`;
    const logs: string[] = [];
    const run = async (): Promise<VideoJobPollResult> => {
      try {
        let image: { path: string } | undefined;
        const wantsImage = model.input === 'i2v' || (model.input === 't2v_or_i2v' && Boolean(input.imageUrl));
        if (wantsImage) {
          let img = this.localImage(input.imageUrl);
          if (!img && input.imageUrl) {
            throw new Error('No se pudo localizar la imagen indicada; se cancela para evitar sustituirla por FLUX.');
          }
          if (!img) {
            logs.push('Creando el fotograma clave con FLUX.1-schnell (gratis)…');
            img = await this.keyframe(prompt, aspect);
          }
          image = await this.uploadImage(model.host, model.prefix, img.buf, img.ext);
          logs.push('Imagen enviada; animando…');
        }
        const endpoint = image && model.imageEndpoint ? model.imageEndpoint : model.endpoint;
        const data = await this.gradioCall(model.host, model.prefix, endpoint, model.build({ prompt, negative: input.negativePrompt || NEG, aspect, sec, image }));
        const url = firstFileUrl(data);
        if (!url) throw new Error('El Space terminó sin devolver vídeo.');
        if (this.opts.skipDownload) return { status: 'completed', progress: 100, logs: [...logs, 'Vídeo listo'], videoUrl: url, contentType: 'video/mp4' };
        const { buf, contentType } = await this.fetchBytes(url, 300 * 1024 * 1024, 4096);
        if (contentType && !/^video\/|octet-stream/.test(contentType)) throw new Error(`El Space devolvió ${contentType}, no un vídeo.`);
        if (buf.subarray(4, 8).toString('latin1') !== 'ftyp') throw new Error('El archivo devuelto no es un MP4 válido.');
        fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
        fs.writeFileSync(resolveSafeFile(LOCAL_UPLOAD_DIR, `${jobId}.mp4`), buf);
        return { status: 'completed', progress: 100, logs: [...logs, `Vídeo recibido de ${model.label}`], videoUrl: `/v1/media/uploads/${jobId}.mp4`, contentType: 'video/mp4', fileSize: buf.byteLength };
      } catch (err) {
        const msg = this.scrub(err instanceof Error ? err.message : String(err));
        if (/cuota|quota|exceeded|sin detalle|ZeroGPU|GPU/i.test(msg)) this.cooldown.set(model.id, Date.now() + 20 * 60_000);
        return { status: 'failed', progress: 0, logs, error: `${model.label}: ${msg}` };
      }
    };
    const pending: Pending = { promise: run() };
    pending.promise.then((r) => { pending.result = r; });
    this.jobs.set(jobId, pending);
    if (this.jobs.size > 200) this.jobs.delete(this.jobs.keys().next().value as string);
    const statusUrl = `hfspace://${jobId}`;
    return { provider: 'hf_space' as never, model: model.id, externalJobId: jobId, status: 'processing', statusUrl, responseUrl: statusUrl, enrichedPrompt: prompt };
  }

  async poll(meta: { externalJobId?: string; statusUrl?: string }): Promise<VideoJobPollResult> {
    const id = meta.externalJobId || String(meta.statusUrl || '').replace('hfspace://', '');
    const p = this.jobs.get(id);
    if (!p) return { status: 'failed', progress: 0, logs: [], error: 'Trabajo de hf_space desconocido (¿se reinició el Gateway mientras generaba?).' };
    if (p.result) return p.result;
    return { status: 'processing', progress: 40, logs: ['Generando en GPU gratuita de Hugging Face…'] };
  }

  /** Espera el resultado (solo pruebas). */
  async wait(jobId: string): Promise<VideoJobPollResult | undefined> {
    return this.jobs.get(jobId)?.promise;
  }

  /** Sonda sin coste: lee la API de cada Space (no genera nada ni gasta cuota de GPU). */
  async probe(): Promise<{ ok: boolean; detail: string }> {
    const res = await Promise.all(HF_SPACE_MODELS.map(async (m) => {
      try {
        const r = await this.fetchImpl(`${m.host}${m.prefix}/info`, { signal: AbortSignal.timeout(15_000) });
        const j = r.ok ? ((await r.json()) as { named_endpoints?: Record<string, unknown> }) : {};
        return j.named_endpoints && `/${m.endpoint}` in j.named_endpoints ? `${m.label.split(' (')[0]}: responde` : `${m.label.split(' (')[0]}: no responde (HTTP ${r.status})`;
      } catch {
        return `${m.label.split(' (')[0]}: sin conexión`;
      }
    }));
    const ok = res.filter((x) => x.endsWith('responde')).length;
    return { ok: ok > 0, detail: `${ok}/${HF_SPACE_MODELS.length} Spaces responden. ${res.join(' · ')}` };
  }

  async cancel(): Promise<boolean> {
    return false;
  }
}
