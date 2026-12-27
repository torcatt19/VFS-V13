// Imagen generada por IA con la capa gratuita de Cloudflare Workers AI (FLUX.1 schnell, pesos Apache 2.0).
// Es un generador de IMAGEN, no de vídeo: el movimiento lo pone después `parallax.ts` en tu CPU.
//
// Protocolo (conocimiento general; la documentación NO se pudo leer en esta sesión → protocolSource "general_knowledge_unverified"):
//   POST {base}/client/v4/accounts/{ACCOUNT_ID}/ai/run/@cf/black-forest-labs/flux-1-schnell
//        Authorization: Bearer {API_TOKEN}      body {prompt, steps}
//        → JSON {result:{image:"<base64 JPEG>"}, success:true}   (se admite también una respuesta binaria image/*)
// Cupo: la investigación (dic. 2026) da 10.000 neuronas/día gratis y ≈57 imágenes de 4 pasos/día. El contador de abajo es
// LOCAL (por día UTC, se reinicia si reinicias el Gateway) y es una protección, no la fuente de verdad: manda Cloudflare (HTTP 429).
// ESTADO: probado solo contra un servidor SIMULADO. Nunca se ha llamado a la API real desde VFS.
import { validateRemoteGpuUrl } from './remote-gpu-adapter.js';

export const CF_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';
/** FLUX.2 klein 4B: admite ancho/alto hasta 1920 (sirve para 9:16 sin recortar un cuadrado). Pide multipart/form-data (changelog de Cloudflare, 2026-01-15). */
export const CF_IMAGE_MODEL_KLEIN = '@cf/black-forest-labs/flux-2-klein-4b';
export type CloudflareImageModelChoice = 'flux-2-klein-4b' | 'flux-1-schnell';
export function normalizeImageModel(v: unknown): CloudflareImageModelChoice { return String(v || '').toLowerCase().includes('schnell') ? 'flux-1-schnell' : 'flux-2-klein-4b'; }
export interface GenerateOptions { width?: number; height?: number; seed?: number; /** Imágenes de referencia (máx. 4, solo klein): mantiene personajes entre escenas. Comprobado con la API real el 19-dic-2026. */ references?: Buffer[] }
/** Múltiplos de 16 entre 256 y 1920 (límites documentados de klein). */
export function clampDim(n: number): number { return Math.max(256, Math.min(1920, Math.round(n / 16) * 16)); }
export const CF_PROTOCOL_SOURCE = 'general_knowledge_unverified' as const;

export class DailyQuota {
  private day = '';
  private used = 0;
  constructor(private readonly limit: number, private readonly now: () => Date = () => new Date()) {}
  private roll(): void {
    const d = this.now().toISOString().slice(0, 10);
    if (d !== this.day) { this.day = d; this.used = 0; }
  }
  remaining(): number { this.roll(); return Math.max(0, this.limit - this.used); }
  take(): boolean { this.roll(); if (this.used >= this.limit) return false; this.used++; return true; }
  refund(): void { this.roll(); this.used = Math.max(0, this.used - 1); }
}

export interface CloudflareImageConfig {
  accountId: string;
  apiToken: string;
  baseUrl?: string;
  dailyLimit?: number;
  steps?: number;
  model?: CloudflareImageModelChoice;
}

export interface GeneratedImage { buffer: Buffer; mime: 'image/jpeg' | 'image/png' | 'image/webp'; ext: 'jpg' | 'png' | 'webp'; model?: CloudflareImageModelChoice; width?: number; height?: number }

export class CloudflareImageError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

export class CloudflareImageGenerator {
  private readonly base: URL;
  readonly quota: DailyQuota;
  constructor(private readonly cfg: CloudflareImageConfig, quota?: DailyQuota) {
    this.base = validateRemoteGpuUrl(cfg.baseUrl || 'https://api.cloudflare.com');
    this.quota = quota || new DailyQuota(Math.max(1, Math.min(500, cfg.dailyLimit ?? 50)));
  }

  /** Crea el generador solo si hay cuenta y token con formato válido; si no, devuelve undefined (función desactivada). */
  static fromConfig(c: { accountId: string; apiToken: string; baseUrl: string; dailyImages: number; imageModel?: string }): CloudflareImageGenerator | undefined {
    if (!c.accountId || !c.apiToken || !/^[A-Za-z0-9_-]{8,64}$/.test(c.accountId)) return undefined;
    return new CloudflareImageGenerator({ accountId: c.accountId, apiToken: c.apiToken, baseUrl: c.baseUrl || undefined, dailyLimit: c.dailyImages, model: normalizeImageModel(c.imageModel) });
  }

  get model(): CloudflareImageModelChoice { return this.cfg.model ?? 'flux-2-klein-4b'; }

  /** Tras un 429 no se insiste durante un rato: cada escena perdía un intento y el vídeo se alargaba sin ganar nada. */
  private blockedUntil = 0;
  private strikes = 0;
  remaining(): number { return Date.now() < this.blockedUntil ? 0 : this.quota.remaining(); }

  private url(modelId: string): string {
    const basePath = this.base.pathname.replace(/\/+$/, '');
    return `${this.base.origin}${basePath}/client/v4/accounts/${encodeURIComponent(this.cfg.accountId)}/ai/run/${modelId}`;
  }

  /**
   * Genera una imagen. Descuenta del cupo local y lo devuelve si falla. Nunca incluye el token en los errores.
   * Con klein pide el tamaño exacto; si klein falla por algo que no sea cupo/credenciales, reintenta UNA vez con FLUX.1 schnell
   * (que no admite tamaño: sale ~1024 px) y lo deja anotado en `model`.
   */
  async generate(prompt: string, opts: GenerateOptions = {}): Promise<GeneratedImage> {
    const text = String(prompt || '').trim().slice(0, 1500);
    if (text.length < 4) throw new CloudflareImageError('el prompt de la imagen es demasiado corto');
    if (Date.now() < this.blockedUntil) throw new CloudflareImageError('límite de Cloudflare alcanzado hace poco; se reintentará más tarde', 429);
    if (!this.quota.take()) throw new CloudflareImageError(`cupo diario local agotado (${this.cfg.dailyLimit ?? 50} imágenes por día UTC)`);
    try {
      if (this.model === 'flux-2-klein-4b') {
        try {
          return await this.request('flux-2-klein-4b', text, opts);
        } catch (e) {
          const st = e instanceof CloudflareImageError ? e.status : undefined;
          if (opts.references?.length) throw e; // schnell no ve las referencias: saldría otro personaje
          if (st === 401 || st === 402 || st === 403 || st === 429) throw e;
          return await this.request('flux-1-schnell', text, opts);
        }
      }
      return await this.request('flux-1-schnell', text, opts);
    } catch (err) {
      this.quota.refund();
      if (err instanceof CloudflareImageError && err.status === 429) this.blockedUntil = Date.now() + Math.min(6 * 3600_000, 10 * 60_000 * 2 ** this.strikes++);
      if (err instanceof CloudflareImageError) throw err;
      throw new CloudflareImageError(`no se pudo contactar con Cloudflare (${(err as Error).name === 'TimeoutError' ? 'tiempo agotado' : 'error de red'})`);
    }
  }

  private async request(model: CloudflareImageModelChoice, text: string, opts: GenerateOptions): Promise<GeneratedImage> {
    const klein = model === 'flux-2-klein-4b';
    const width = clampDim(opts.width ?? 1024);
    const height = clampDim(opts.height ?? 1024);
    let init: RequestInit;
    if (klein) {
      const form = new FormData();
      form.append('prompt', text);
      form.append('width', String(width));
      form.append('height', String(height));
      if (typeof opts.seed === 'number' && Number.isFinite(opts.seed)) form.append('seed', String(Math.floor(opts.seed) >>> 0));
      (opts.references ?? []).slice(0, 4).forEach((ref, i) => form.append(`input_image_${i}`, new Blob([new Uint8Array(ref)], { type: ref[0] === 0xff ? 'image/jpeg' : 'image/png' }), `ref${i}.${ref[0] === 0xff ? 'jpg' : 'png'}`));
      init = { method: 'POST', headers: { authorization: `Bearer ${this.cfg.apiToken}` }, body: form };
    } else {
      init = { method: 'POST', headers: { authorization: `Bearer ${this.cfg.apiToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: text, steps: Math.max(1, Math.min(8, this.cfg.steps ?? 4)) }) };
    }
    const res = await fetch(this.url(klein ? CF_IMAGE_MODEL_KLEIN : CF_IMAGE_MODEL), { ...init, signal: AbortSignal.timeout(120_000) });
    if (!res.ok) {
      const hint = res.status === 429 ? 'límite de Cloudflare alcanzado (429)'
        : res.status === 401 || res.status === 403 ? 'token o permisos de Cloudflare no válidos (revisa CLOUDFLARE_API_TOKEN)'
        : res.status === 402 ? 'Cloudflare pide pasar a un plan de pago (402)'
        : `Cloudflare respondió HTTP ${res.status} (${model})`;
      throw new CloudflareImageError(hint, res.status);
    }
    const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    let buffer: Buffer;
    if (ct.startsWith('image/')) {
      buffer = Buffer.from(await res.arrayBuffer());
    } else {
      const j = (await res.json()) as { success?: boolean; result?: { image?: string } };
      const b64 = j?.result?.image;
      if (j?.success === false || typeof b64 !== 'string' || b64.length < 100) throw new CloudflareImageError('respuesta sin imagen');
      buffer = Buffer.from(b64, 'base64');
    }
    if (buffer.length < 1000 || buffer.length > 20 * 1024 * 1024) throw new CloudflareImageError('imagen de tamaño no válido');
    const png = buffer[0] === 0x89 && buffer[1] === 0x50;
    const jpg = buffer[0] === 0xff && buffer[1] === 0xd8;
    const webp = buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP';
    if (!png && !jpg && !webp) throw new CloudflareImageError('el archivo recibido no es una imagen');
    const base = png ? { buffer, mime: 'image/png' as const, ext: 'png' as const } : webp ? { buffer, mime: 'image/webp' as const, ext: 'webp' as const } : { buffer, mime: 'image/jpeg' as const, ext: 'jpg' as const };
    this.strikes = 0;
    return { ...base, model, ...(klein ? { width, height } : {}) };
  }
}
