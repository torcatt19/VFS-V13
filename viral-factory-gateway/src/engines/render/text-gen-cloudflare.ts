// Texto con IA gratuita (Cloudflare Workers AI, Llama) para escribir un guion corto a partir de una idea.
// Protocolo de memoria, NO verificado con la documentación en esta sesión (igual que la imagen): POST
//   {base}/client/v4/accounts/{ACCOUNT_ID}/ai/run/@cf/meta/llama-3.1-8b-instruct  body {messages, max_tokens}
//   → {success:true, result:{response:"..."}}.   ESTADO: probado solo contra un servidor SIMULADO; nunca llamado de verdad.
// El token no se imprime en ningún error. El cupo diario es LOCAL (protección); manda Cloudflare (HTTP 429).
import { DailyQuota } from './image-gen-cloudflare.js';
import { validateRemoteGpuUrl } from './remote-gpu-adapter.js';

export const CF_TEXT_MODEL = '@cf/meta/llama-3.1-8b-instruct';
export const CF_TEXT_MODEL_LARGE = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export interface TextOptions { maxTokens?: number; model?: string; temperature?: number; timeoutMs?: number; systemMax?: number; userMax?: number }

export class CloudflareTextError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

export class CloudflareTextGenerator {
  private readonly base: URL;
  readonly quota: DailyQuota;
  constructor(private readonly cfg: { accountId: string; apiToken: string; baseUrl?: string; dailyLimit?: number; model?: string }) {
    this.base = validateRemoteGpuUrl(cfg.baseUrl || 'https://api.cloudflare.com');
    this.quota = new DailyQuota(Math.max(1, Math.min(500, cfg.dailyLimit ?? 30)));
  }

  static fromConfig(c: { accountId: string; apiToken: string; baseUrl: string; dailyTexts: number; textModel?: string }): CloudflareTextGenerator | undefined {
    if (!c.accountId || !c.apiToken || !/^[A-Za-z0-9_-]{8,64}$/.test(c.accountId)) return undefined;
    return new CloudflareTextGenerator({ accountId: c.accountId, apiToken: c.apiToken, baseUrl: c.baseUrl || undefined, dailyLimit: c.dailyTexts, model: /^@cf\/[A-Za-z0-9._\/-]{3,80}$/.test(c.textModel || '') ? c.textModel : undefined });
  }

  remaining(): number { return this.quota.remaining(); }

  /** Modelo para planificar (storyboard). Si no se configura, el 70B. */
  get planningModel(): string { return this.cfg.model || CF_TEXT_MODEL_LARGE; }

  async generate(system: string, user: string, opts: TextOptions = {}): Promise<string> {
    if (!this.quota.take()) throw new CloudflareTextError('cupo diario local de guiones con IA agotado');
    try {
      const basePath = this.base.pathname.replace(/\/+$/, '');
      const res = await fetch(`${this.base.origin}${basePath}/client/v4/accounts/${encodeURIComponent(this.cfg.accountId)}/ai/run/${opts.model || CF_TEXT_MODEL}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.cfg.apiToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'system', content: system.slice(0, opts.systemMax ?? 2000) }, { role: 'user', content: user.slice(0, opts.userMax ?? 1000) }], max_tokens: opts.maxTokens ?? 420, ...(typeof opts.temperature === 'number' ? { temperature: opts.temperature } : {}) }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 45_000),
      });
      if (!res.ok) {
        const hint = res.status === 429 ? 'límite de Cloudflare alcanzado (429)'
          : res.status === 401 || res.status === 403 ? 'token o permisos de Cloudflare no válidos'
          : `Cloudflare respondió HTTP ${res.status}`;
        throw new CloudflareTextError(hint, res.status);
      }
      const j = (await res.json()) as { success?: boolean; result?: { response?: unknown; choices?: Array<{ message?: { content?: unknown } }> } };
      let out: unknown = j?.result?.response;
      // La API puede devolver el JSON ya parseado (objeto) o el formato chat.completion (choices[0].message.content).
      if (out && typeof out === 'object') out = JSON.stringify(out);
      if (typeof out !== 'string' || !out.trim()) out = j?.result?.choices?.[0]?.message?.content;
      if (out && typeof out === 'object') out = JSON.stringify(out);
      if (j?.success === false || typeof out !== 'string' || out.trim().length < 20) throw new CloudflareTextError('respuesta sin texto');
      return out;
    } catch (err) {
      this.quota.refund();
      if (err instanceof CloudflareTextError) throw err;
      throw new CloudflareTextError(`no se pudo contactar con Cloudflare (${(err as Error).name === 'TimeoutError' ? 'tiempo agotado' : 'error de red'})`);
    }
  }
}
