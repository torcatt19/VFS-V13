import type { AiProviderId, GatewayConfig } from '../../core/config.js';
import type { KeyPoolManager } from '../../core/key-pool.js';
import { assertAllowedMediaProxyUrl, redactSecrets } from '../../core/security.js';

export interface LabeledImageInput {
  label: string;
  base64: string;
  mimeType?: string;
}

export interface AiCompleteRequest {
  prompt: string;
  systemPrompt?: string;
  images?: LabeledImageInput[];
  responseFormat?: 'json' | 'text';
  temperature?: number;
  maxTokens?: number;
  preferredProvider?: AiProviderId;
  /** Solo el proveedor preferido: si falla, error (quien llama ya decide el siguiente). */
  strictProvider?: boolean;
  model?: string;
  tier?: 'free' | 'balanced' | 'pro';
}

export interface AiCompleteResponse {
  provider: AiProviderId;
  model: string;
  text: string;
  parsedJson?: unknown;
  usage: {
    inputTokens: number;
    outputTokens: number;
    estimatedUsd: number;
  };
  latencyMs: number;
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface AiTranscribeResult {
  provider: string;
  model: string;
  language: string;
  text: string;
  hook: string;
  segments: TranscriptSegment[];
  /** Solo con wordTimestamps. */
  words?: Array<{ w: string; start: number; end: number }>;
}

interface ProviderMeta {
  endpoint: string;
  kind: 'gemini' | 'openai_compat' | 'claude';
  maxImages: number;
  paid: boolean;
  priceInPer1M: number;
  priceOutPer1M: number;
  supportsJsonObject: boolean;
}

const PROVIDER_META: Record<AiProviderId, ProviderMeta> = {
  gemini: {
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
    kind: 'gemini',
    maxImages: 6,
    paid: false,
    priceInPer1M: 0,
    priceOutPer1M: 0,
    supportsJsonObject: true,
  },
  groq: {
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    kind: 'openai_compat',
    maxImages: 2,
    paid: false,
    priceInPer1M: 0,
    priceOutPer1M: 0,
    supportsJsonObject: false,
  },
  cerebras: {
    endpoint: 'https://api.cerebras.ai/v1/chat/completions',
    kind: 'openai_compat',
    maxImages: 0,
    paid: false,
    priceInPer1M: 0,
    priceOutPer1M: 0,
    supportsJsonObject: true,
  },
  sambanova: {
    endpoint: 'https://api.sambanova.ai/v1/chat/completions',
    kind: 'openai_compat',
    maxImages: 0,
    paid: false,
    priceInPer1M: 0,
    priceOutPer1M: 0,
    supportsJsonObject: true,
  },
  nvidia: {
    endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
    kind: 'openai_compat',
    maxImages: 0,
    paid: false,
    priceInPer1M: 0,
    priceOutPer1M: 0,
    supportsJsonObject: false,
  },
  huggingface: {
    endpoint: 'https://router.huggingface.co/v1/chat/completions',
    kind: 'openai_compat',
    maxImages: 0,
    paid: false,
    priceInPer1M: 0,
    priceOutPer1M: 0,
    supportsJsonObject: false,
  },
  openrouter: {
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    kind: 'openai_compat',
    maxImages: 4,
    paid: false,
    priceInPer1M: 0,
    priceOutPer1M: 0,
    supportsJsonObject: false,
  },
  mistral: {
    endpoint: 'https://api.mistral.ai/v1/chat/completions',
    kind: 'openai_compat',
    maxImages: 4,
    paid: false,
    priceInPer1M: 0.15,
    priceOutPer1M: 0.15,
    supportsJsonObject: true,
  },
  deepseek: {
    endpoint: 'https://api.deepseek.com/v1/chat/completions',
    kind: 'openai_compat',
    maxImages: 0,
    paid: true,
    priceInPer1M: 0.27,
    priceOutPer1M: 1.1,
    supportsJsonObject: true,
  },
  openai: {
    endpoint: 'https://api.openai.com/v1/chat/completions',
    kind: 'openai_compat',
    maxImages: 6,
    paid: true,
    priceInPer1M: 0.15,
    priceOutPer1M: 0.6,
    supportsJsonObject: true,
  },
  claude: {
    endpoint: 'https://api.anthropic.com/v1/messages',
    kind: 'claude',
    maxImages: 6,
    paid: true,
    priceInPer1M: 3.0,
    priceOutPer1M: 15.0,
    supportsJsonObject: false,
  },
  grok: {
    endpoint: 'https://api.x.ai/v1/chat/completions',
    kind: 'openai_compat',
    maxImages: 6,
    paid: true,
    priceInPer1M: 2.0,
    priceOutPer1M: 10.0,
    supportsJsonObject: false,
  },
};

export function extractJsonFromModelOutput(rawText: string): unknown {
  const cleaned = String(rawText || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const startObj = cleaned.indexOf('{');
    const endObj = cleaned.lastIndexOf('}');
    if (startObj !== -1 && endObj > startObj) {
      const slice = cleaned.slice(startObj, endObj + 1);
      try {
        return JSON.parse(slice);
      } catch {
        return JSON.parse(slice.replace(/,\s*([}\]])/g, '$1'));
      }
    }
    const startArr = cleaned.indexOf('[');
    const endArr = cleaned.lastIndexOf(']');
    if (startArr !== -1 && endArr > startArr) {
      return JSON.parse(cleaned.slice(startArr, endArr + 1).replace(/,\s*([}\]])/g, '$1'));
    }
    throw new Error('La respuesta del modelo no contiene un JSON válido.');
  }
}

class HttpProviderError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const PROVIDER_FALLBACK_MODELS: Record<AiProviderId, string[]> = {
  gemini: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest'],
  groq: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
  cerebras: ['llama-3.3-70b', 'llama3.1-8b'],
  sambanova: ['Meta-Llama-3.3-70B-Instruct', 'Meta-Llama-3.1-8B-Instruct', 'DeepSeek-V3-0324'],
  nvidia: ['meta/llama-3.1-70b-instruct', 'qwen/qwen2.5-72b-instruct', 'meta/llama-3.1-8b-instruct'],
  huggingface: ['Qwen/Qwen2.5-72B-Instruct', 'meta-llama/Llama-3.1-8B-Instruct', 'Qwen/Qwen2.5-Coder-32B-Instruct'],
  openrouter: ['openrouter/free', 'google/gemma-3-27b-it:free', 'mistralai/mistral-small-3.1-24b-instruct:free', 'meta-llama/llama-3.2-3b-instruct:free'],
  mistral: ['pixtral-12b-2409', 'mistral-small-latest'],
  deepseek: ['deepseek-chat'],
  openai: ['gpt-4o-mini', 'gpt-4.1-mini'],
  claude: ['claude-sonnet-4-5', 'claude-3-5-haiku-latest'],
  grok: ['grok-2-vision-latest', 'grok-2-latest'],
};

/** Modelos gratuitos que ven imágenes, comprobados el 2026-12-18 (Groq retiró llama-4-scout). */
const VISION_MODELS: Partial<Record<AiProviderId, string[]>> = {
  gemini: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest'],
  groq: ['qwen/qwen3.8-27b'],
  openrouter: ['google/gemma-4-31b-it:free', 'google/gemma-4-26b-a4b-it:free', 'nvidia/nemotron-3.5-super-vl:free'],
};

/** Una clave pegada por error en *_DEFAULT_MODEL no es un modelo: no se envía ni se registra. */
const looksLikeApiKey = (value: string): boolean =>
  /^(sk-|csk-|gsk_|grok_|xai-|nvapi-|hf_|AIza)[\w-]{20,}$/.test(value) || (/^[A-Za-z0-9_-]{32,}$/.test(value) && /\d/.test(value) && !/^(gpt|claude|gemini|llama|meta|mistral|qwen|deepseek|grok-)/i.test(value));

const RETIRED_MODEL_SLUGS = new Set([
  // Retirados por Google y Groq (comprobado el 2026-12-18).
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'meta-llama/llama-3.3-70b-instruct:free',
  'qwen/qwen-2.5-72b-instruct:free',
]);

export class AiRouterEngine {
  private providerCursor = 0;

  constructor(
    private readonly config: GatewayConfig,
    private readonly keyPool: KeyPoolManager
  ) {}

  getHealth(): {
    enabled: boolean;
    status: 'online' | 'degraded' | 'disabled';
    rotationMode: 'failover' | 'round_robin';
    configuredProviders: AiProviderId[];
  } {
    const rotationMode = this.config.engines.ai.rotationMode || 'round_robin';
    if (!this.config.engines.ai.enabled) {
      return { enabled: false, status: 'disabled', rotationMode, configuredProviders: [] };
    }
    const configured = this.config.engines.ai.priority.filter((p) => this.keyPool.hasKeys(p));
    const available = configured.filter((p) => this.keyPool.canAttempt(p));
    return {
      enabled: true,
      status: available.length > 0 ? 'online' : 'degraded',
      rotationMode,
      configuredProviders: configured,
    };
  }

  hasAnyProvider(): boolean {
    return this.config.engines.ai.priority.some((p) => this.keyPool.canAttempt(p));
  }

  listProviders(): Array<{
    provider: AiProviderId;
    model: string;
    configured: boolean;
    available: boolean;
    paid: boolean;
    supportsVision: boolean;
  }> {
    return this.config.engines.ai.priority.map((provider) => {
      const meta = PROVIDER_META[provider];
      return {
        provider,
        model: looksLikeApiKey(String(this.config.defaultModels[provider] ?? '').trim()) ? '' : this.config.defaultModels[provider],
        configured: this.keyPool.hasKeys(provider),
        available: this.keyPool.canAttempt(provider),
        paid: meta.paid,
        supportsVision: meta.maxImages > 0,
      };
    });
  }

  private buildProviderOrder(req: AiCompleteRequest): AiProviderId[] {
    const base = [...this.config.engines.ai.priority];
    let ordered = base.filter((p) => this.keyPool.hasKeys(p));

    if (req.tier === 'free') {
      ordered = ordered.filter((p) => !PROVIDER_META[p].paid);
    } else if (req.tier === 'pro') {
      ordered.sort((a, b) => Number(PROVIDER_META[b].paid) - Number(PROVIDER_META[a].paid));
    }

    if (req.preferredProvider && PROVIDER_META[req.preferredProvider] && this.keyPool.hasKeys(req.preferredProvider)) {
      if (req.strictProvider) return [req.preferredProvider];
      return [req.preferredProvider, ...ordered.filter((p) => p !== req.preferredProvider)];
    }

    // Round-robin rotation across healthy free/default providers so M2 spreads traffic and never stalls on one API
    const rotationMode = this.config.engines.ai.rotationMode || 'round_robin';
    if (rotationMode === 'round_robin' && ordered.length > 1 && req.tier !== 'pro') {
      const healthy = ordered.filter((p) => this.keyPool.canAttempt(p));
      const cooling = ordered.filter((p) => !this.keyPool.canAttempt(p));
      if (healthy.length > 1) {
        const start = this.providerCursor % healthy.length;
        this.providerCursor = (this.providerCursor + 1) % healthy.length;
        return [...healthy.slice(start), ...healthy.slice(0, start), ...cooling];
      }
      return [...healthy, ...cooling];
    }

    return ordered;
  }

  private getModelCandidates(provider: AiProviderId, req: AiCompleteRequest, hasImages: boolean): string[] {
    const requested = req.preferredProvider === provider && req.model ? req.model.trim() : '';
    const configuredRaw = this.config.defaultModels[provider];
    const configured = configuredRaw && !looksLikeApiKey(configuredRaw.trim()) ? configuredRaw : '';
    const fallbacks = PROVIDER_FALLBACK_MODELS[provider] || [];
    // Con imágenes, solo modelos que las ven: los de texto devolverían siempre un error.
    const visionModels = hasImages ? VISION_MODELS[provider] : undefined;

    const rawList = (visionModels ? [requested, ...visionModels] : [requested, configured, ...fallbacks]).filter(Boolean);
    const filtered = rawList.filter((m, idx, arr) => {
      if (RETIRED_MODEL_SLUGS.has(m)) return false;
      return arr.indexOf(m) === idx;
    });
    if (provider === 'openrouter' && req.tier === 'pro' && !filtered.includes('meta-llama/llama-3.3-70b-instruct')) {
      filtered.push('meta-llama/llama-3.3-70b-instruct');
    }
    return filtered.length > 0 ? filtered : ['openrouter/free'];
  }

  private async callProviderOnce(
    provider: AiProviderId,
    apiKey: string,
    model: string,
    req: AiCompleteRequest,
    images: LabeledImageInput[],
    disableJsonObjectMode = false
  ): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
    const meta = PROVIDER_META[provider];
    const fallbackIn = Math.ceil(req.prompt.length / 4) + images.length * 258;
    const temperature = req.temperature ?? 0.75;
    const maxTokens = req.maxTokens ?? 4096;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 22_000);

    try {
      if (meta.kind === 'gemini') {
        const parts: Array<Record<string, unknown>> = [];
        if (req.systemPrompt) parts.push({ text: req.systemPrompt });
        parts.push({ text: req.prompt });
        for (const img of images) {
          parts.push({ text: img.label });
          parts.push({
            inline_data: {
              mime_type: img.mimeType || 'image/jpeg',
              data: img.base64,
            },
          });
        }
        const url = `${meta.endpoint}/${encodeURIComponent(model)}:generateContent`;
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              temperature,
              maxOutputTokens: maxTokens,
              ...(req.responseFormat === 'json' ? { responseMimeType: 'application/json' } : {}),
            },
          }),
          signal: controller.signal,
        });
        const raw = await res.text();
        if (!res.ok) throw new HttpProviderError(`Gemini HTTP ${res.status}: ${raw.slice(0, 200)}`, res.status);
        const payload = JSON.parse(raw) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        };
        const text = (payload.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
        if (!text) throw new HttpProviderError('Gemini devolvió respuesta vacía.', 502);
        return {
          text,
          inputTokens: payload.usageMetadata?.promptTokenCount || fallbackIn,
          outputTokens: payload.usageMetadata?.candidatesTokenCount || Math.ceil(text.length / 4),
        };
      }

      if (meta.kind === 'claude') {
        const content: Array<Record<string, unknown>> = [{ type: 'text', text: req.prompt }];
        for (const img of images) {
          content.push({ type: 'text', text: img.label });
          content.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: img.mimeType || 'image/jpeg',
              data: img.base64,
            },
          });
        }
        const res = await fetch(meta.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: maxTokens,
            temperature,
            ...(req.systemPrompt ? { system: req.systemPrompt } : {}),
            messages: [{ role: 'user', content }],
          }),
          signal: controller.signal,
        });
        const raw = await res.text();
        if (!res.ok) throw new HttpProviderError(`Claude HTTP ${res.status}: ${raw.slice(0, 200)}`, res.status);
        const payload = JSON.parse(raw) as {
          content?: Array<{ type?: string; text?: string }>;
          usage?: { input_tokens?: number; output_tokens?: number };
        };
        const text = (payload.content || [])
          .filter((c) => c.type === 'text')
          .map((c) => c.text || '')
          .join('')
          .trim();
        if (!text) throw new HttpProviderError('Claude devolvió respuesta vacía.', 502);
        return {
          text,
          inputTokens: payload.usage?.input_tokens || fallbackIn,
          outputTokens: payload.usage?.output_tokens || Math.ceil(text.length / 4),
        };
      }

      // OpenAI-compatible providers
      const messages: Array<Record<string, unknown>> = [];
      if (req.systemPrompt) messages.push({ role: 'system', content: req.systemPrompt });
      if (images.length > 0) {
        messages.push({
          role: 'user',
          content: [
            { type: 'text', text: req.prompt },
            ...images.flatMap((img) => [
              { type: 'text', text: img.label },
              {
                type: 'image_url',
                image_url: { url: `data:${img.mimeType || 'image/jpeg'};base64,${img.base64}` },
              },
            ]),
          ],
        });
      } else {
        messages.push({ role: 'user', content: req.prompt });
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      };
      if (provider === 'openrouter') {
        headers['HTTP-Referer'] = this.config.publicGatewayUrl || 'https://viralfactory.local';
        headers['X-Title'] = 'Viral Factory Gateway';
      }

      const body: Record<string, unknown> = {
        model,
        temperature,
        max_tokens: maxTokens,
        messages,
      };
      if (req.responseFormat === 'json' && meta.supportsJsonObject && !disableJsonObjectMode) {
        body.response_format = { type: 'json_object' };
      }
      // Modelos que razonan: con esfuerzo bajo el cupo se va en la respuesta y no en el razonamiento.
      if (provider === 'groq' && /gpt-oss/.test(model)) body.reasoning_effort = 'low';

      const res = await fetch(meta.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const raw = await res.text();
      if (!res.ok) {
        throw new HttpProviderError(`${provider.toUpperCase()} HTTP ${res.status}: ${raw.slice(0, 200)}`, res.status);
      }
      const payload = JSON.parse(raw) as {
        choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const rawContent = payload.choices?.[0]?.message?.content;
      const text = Array.isArray(rawContent)
        ? rawContent.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('').trim()
        : String(rawContent || '').trim();
      if (!text) throw new HttpProviderError(`${provider.toUpperCase()} devolvió respuesta vacía.`, 502);
      return {
        text,
        inputTokens: payload.usage?.prompt_tokens || fallbackIn,
        outputTokens: payload.usage?.completion_tokens || Math.ceil(text.length / 4),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async complete(req: AiCompleteRequest): Promise<AiCompleteResponse> {
    if (!this.config.engines.ai.enabled) {
      throw new Error('Motor 2 (Cerebro IA) está desactivado en la configuración del servidor.');
    }

    const order = this.buildProviderOrder(req);
    if (order.length === 0) {
      throw new Error('No hay proveedores de IA configurados en el servidor (.env).');
    }

    let lastError = 'Ningún proveedor de IA respondió.';
    const providerErrors: string[] = [];

    for (const provider of order) {
      const meta = PROVIDER_META[provider];
      const maxKeyAttempts = Math.min(10, Math.max(1, this.keyPool.getStatus(provider)[0]?.totalKeys || 1));
      let providerErrMsg = '';

      for (let attempt = 0; attempt < maxKeyAttempts; attempt++) {
        const acquired = this.keyPool.acquire(provider);
        if (!acquired) break;

        let activeImages = (req.images || []).slice(0, meta.maxImages);
        const modelCandidates = this.getModelCandidates(provider, req, activeImages.length > 0);
        let authFailedOnKey = false;

        for (const model of modelCandidates) {
          const started = Date.now();
          try {
            let result: { text: string; inputTokens: number; outputTokens: number };
            try {
              result = await this.callProviderOnce(provider, acquired.key, model, req, activeImages, false);
            } catch (err) {
              const status = err instanceof HttpProviderError ? err.status : 500;
              if ((status === 400 || status === 413) && activeImages.length > 0) {
                // Quien pide juzgar una imagen no quiere una respuesta inventada sin verla.
                if (req.strictProvider) throw err;
                activeImages = [];
                result = await this.callProviderOnce(provider, acquired.key, model, req, activeImages, false);
              } else if ((status === 400 || status === 422) && meta.supportsJsonObject) {
                result = await this.callProviderOnce(provider, acquired.key, model, req, activeImages, true);
              } else {
                throw err;
              }
            }

            const parsedJson = req.responseFormat === 'json' ? extractJsonFromModelOutput(result.text) : undefined;
            this.keyPool.recordSuccess(provider, acquired.index);

            const estimatedUsd =
              (result.inputTokens / 1_000_000) * meta.priceInPer1M +
              (result.outputTokens / 1_000_000) * meta.priceOutPer1M;

            return {
              provider,
              model,
              text: result.text,
              parsedJson,
              usage: {
                inputTokens: result.inputTokens,
                outputTokens: result.outputTokens,
                estimatedUsd: Number(estimatedUsd.toFixed(6)),
              },
              latencyMs: Date.now() - started,
            };
          } catch (err) {
            const status = err instanceof HttpProviderError ? err.status : 500;
            providerErrMsg = redactSecrets(err instanceof Error ? err.message : String(err));
            lastError = providerErrMsg;

            // Only try next model on the same key when failure is model-specific or invalid JSON output
            const isModelOrFormatError =
              status === 404 ||
              status === 400 ||
              status === 422 ||
              status === 502 ||
              status === 503 ||
              (err instanceof Error && /JSON válido/i.test(err.message));

            if (status === 401 || status === 402 || status === 403 || status === 429) {
              this.keyPool.recordFailure(provider, acquired.index, status);
              authFailedOnKey = true;
              break;
            }
            if (!isModelOrFormatError) {
              this.keyPool.recordFailure(provider, acquired.index, status);
              authFailedOnKey = true;
              break;
            }
          }
        }

        if (!authFailedOnKey) {
          // All model candidates failed for this provider on non-auth errors; move to next provider
          this.keyPool.recordFailure(provider, acquired.index, 502);
          break;
        }
      }

      if (providerErrMsg) {
        providerErrors.push(`${provider}: ${providerErrMsg.slice(0, 140)}`);
      } else {
        providerErrors.push(`${provider}: cooldown/sin llaves disponibles`);
      }
    }

    const summary = providerErrors.length > 0 ? ` [${providerErrors.join(' | ')}]` : '';
    throw new Error(`Todos los proveedores de IA fallaron. Último error: ${lastError}${summary}`);
  }

  async transcribe(input: {
    audioBase64?: string;
    mediaUrl?: string;
    mimeType?: string;
    language?: string;
    wordTimestamps?: boolean;
  }): Promise<AiTranscribeResult> {
    if (!this.config.engines.ai.enabled) {
      throw new Error('Motor 2 (Cerebro IA) está desactivado.');
    }

    let bytes: Buffer;
    let mime = input.mimeType || 'audio/mp4';

    if (input.audioBase64) {
      bytes = Buffer.from(input.audioBase64, 'base64');
    } else if (input.mediaUrl) {
      const safeUrl = assertAllowedMediaProxyUrl(input.mediaUrl);
      const mediaRes = await fetch(safeUrl.toString(), { redirect: 'error' });
      if (!mediaRes.ok) throw new Error(`No se pudo descargar audio remoto (HTTP ${mediaRes.status}).`);
      const arr = await mediaRes.arrayBuffer();
      if (arr.byteLength > 24 * 1024 * 1024) {
        throw new Error('El archivo excede el límite de 24 MB para Whisper.');
      }
      bytes = Buffer.from(arr);
      mime = mediaRes.headers.get('content-type') || mime;
    } else {
      throw new Error('Proporciona audioBase64 o mediaUrl para transcribir.');
    }

    const candidates: Array<{ provider: 'groq' | 'openai'; endpoint: string; models: string[] }> = [
      {
        provider: 'groq',
        endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
        models: ['whisper-large-v3-turbo', 'whisper-large-v3'],
      },
      {
        provider: 'openai',
        endpoint: 'https://api.openai.com/v1/audio/transcriptions',
        models: ['whisper-1'],
      },
    ];

    let lastErr = 'No hay llaves de Groq ni OpenAI configuradas para transcripción Whisper.';

    for (const candidate of candidates) {
      const acquired = this.keyPool.acquire(candidate.provider);
      if (!acquired) continue;

      for (const model of candidate.models) {
        try {
          const form = new FormData();
          const ext = mime.includes('mpeg') ? 'mp3' : mime.includes('wav') ? 'wav' : 'mp4';
          form.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), `audio.${ext}`);
          form.append('model', model);
          form.append('response_format', 'verbose_json');
          form.append('temperature', '0');
          if (input.language) form.append('language', input.language);
          if (input.wordTimestamps) for (const g of ['word', 'segment']) form.append('timestamp_granularities[]', g);

          const res = await fetch(candidate.endpoint, {
            method: 'POST',
            headers: { Authorization: `Bearer ${acquired.key}` },
            body: form,
          });
          const raw = await res.text();
          if (!res.ok) throw new HttpProviderError(`${candidate.provider} Whisper HTTP ${res.status}: ${raw.slice(0, 180)}`, res.status);

          const data = JSON.parse(raw) as {
            text?: string;
            language?: string;
            segments?: Array<{ start?: number; end?: number; text?: string }>;
            words?: Array<{ word?: string; start?: number; end?: number }>;
          };
          const segments: TranscriptSegment[] = (data.segments || [])
            .map((s) => ({
              start: Number((Number(s.start) || 0).toFixed(2)),
              end: Number((Number(s.end) || 0).toFixed(2)),
              text: String(s.text || '').trim(),
            }))
            .filter((s) => s.text.length > 0);

          const hook = segments
            .filter((s) => s.start < 3.5)
            .map((s) => s.text)
            .join(' ')
            .trim()
            .slice(0, 260);

          this.keyPool.recordSuccess(candidate.provider, acquired.index);
          return {
            provider: candidate.provider,
            model,
            language: data.language || input.language || '',
            text: String(data.text || '').trim(),
            hook,
            segments,
            ...(input.wordTimestamps ? { words: (data.words || []).map((x) => ({ w: String(x.word || ''), start: Number(x.start), end: Number(x.end) })) } : {}),
          };
        } catch (err) {
          const status = err instanceof HttpProviderError ? err.status : 500;
          lastErr = redactSecrets(err instanceof Error ? err.message : String(err));
          // Los tiempos por palabra son opcionales: su fallo no debe enfriar la clave que usan los agentes.
          if (input.wordTimestamps) throw new Error(lastErr);
          this.keyPool.recordFailure(candidate.provider, acquired.index, status);
        }
      }
    }

    throw new Error(lastErr);
  }
}
