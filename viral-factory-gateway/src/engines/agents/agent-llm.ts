import type { CloudflareTextGenerator } from '../render/text-gen-cloudflare.js';
import type { AiCompleteRequest, AiCompleteResponse, LabeledImageInput } from '../ai/router.js';
import { activityBus } from './activity-bus.js';
import type { AgentCallMeta, AgentLlm, AgentTrace } from './types.js';

export type { AgentCallMeta, AgentLlm } from './types.js';

export type TextGen = Pick<CloudflareTextGenerator, 'generate' | 'remaining' | 'planningModel'>;
export interface AgentRouter {
  complete(req: AiCompleteRequest): Promise<AiCompleteResponse>;
  getHealth(): { configuredProviders: readonly string[] };
}

const DEFAULT_TIMEOUT_MS = 15000;
// Groq primero: su modelo planifica mucho mejor las escenas que el de Cloudflare, que queda de respaldo.
const DEFAULT_PROVIDERS = 'groq,cloudflare,openrouter';

export function agentsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VF_AGENTS !== 'off';
}

/** Extrae el primer bloque {...} o [...] (también dentro de fences ```json). */
export function extractJson(text: string): unknown {
  const src = String(text ?? '');
  const fence = src.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = fence ? [fence[1], src] : [src];
  for (const c of candidates) {
    const start = c.search(/[{[]/);
    if (start < 0) continue;
    const open = c[start];
    const close = open === '{' ? '}' : ']';
    for (let end = c.lastIndexOf(close); end > start; end = c.lastIndexOf(close, end - 1)) {
      try { return JSON.parse(c.slice(start, end + 1)); } catch { /* probar un cierre anterior */ }
    }
  }
  throw new Error('No se encontró JSON en la respuesta');
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout ${ms}ms`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

export function createAgentLlm(deps: { textGen?: TextGen; router?: AgentRouter; env?: NodeJS.ProcessEnv; now?: () => number; mosaic?: (images: LabeledImageInput[]) => Promise<LabeledImageInput> }): AgentLlm {
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  const order = (env.VF_AGENT_PROVIDERS || DEFAULT_PROVIDERS).split(',').map((s) => s.trim()).filter(Boolean);

  const routerProviders = (): readonly string[] => {
    try { return deps.router?.getHealth().configuredProviders ?? []; } catch { return []; }
  };
  const vision = (): boolean => {
    if (!agentsEnabled(env) || !deps.router) return false;
    const p = routerProviders();
    return p.includes('groq') || p.includes('openrouter');
  };
  const usable = (provider: string, withImages: boolean): boolean => {
    if (provider === 'cloudflare') return !!deps.textGen && !withImages;
    if (!deps.router) return false;
    if (!routerProviders().includes(provider)) return false;
    return !withImages || provider === 'groq' || provider === 'openrouter';
  };
  const available = (): boolean => agentsEnabled(env) && order.some((p) => usable(p, false));

  async function callOnce(
    provider: string, system: string, user: string, images: LabeledImageInput[] | undefined, timeoutMs: number,
  ): Promise<{ text: string; model: string }> {
    if (provider === 'cloudflare') {
      const tg = deps.textGen!;
      const model = tg.planningModel;
      const text = await withTimeout(tg.generate(system, user, { model, temperature: 0.4, timeoutMs, maxTokens: 1700, systemMax: 3000, userMax: 2500 }), timeoutMs);
      return { text, model };
    }
    const res = await withTimeout(deps.router!.complete({
      preferredProvider: provider as AiCompleteRequest['preferredProvider'],
      // Los planes gratuitos reservan maxTokens del cupo por minuto: se pide lo justo.
      systemPrompt: system, prompt: user, responseFormat: 'json', maxTokens: images?.length ? 1200 : 3000,
      ...(images?.length ? { images } : {}),
    }), timeoutMs);
    return { text: res.text, model: res.model };
  }

  return {
    available,
    vision,
    ...(deps.mosaic ? { visionBatch: 4, visionRetryWaitMs: 45_000 } : {}),
    quota: () => { try { return deps.textGen?.remaining(); } catch { return undefined; } },
    async json<T>(p: {
      system: string; user: string; validate: (raw: unknown) => T | null;
      images?: LabeledImageInput[]; timeoutMs?: number;
      trace?: AgentTrace;
    }): Promise<{ data: T; meta: AgentCallMeta } | null> {
      const tr = p.trace;
      const quota = (): number | undefined => { try { return deps.textGen?.remaining(); } catch { return undefined; } };
      if (tr) activityBus.emit({ licenseId: tr.licenseId, agent: tr.agent, jobId: tr.jobId, state: 'thinking', text: 'Pensando…', quotaLeft: quota() });
      const finishRules = (text: string) => {
        if (tr) activityBus.emit({ licenseId: tr.licenseId, agent: tr.agent, jobId: tr.jobId, state: 'rules', text, quotaLeft: quota() });
        return null;
      };
      if (!agentsEnabled(env)) return finishRules('IA desactivada: reglas');

      const timeoutMs = p.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const deadline = now() + timeoutMs + 5000;
      const withImages = !!p.images?.length;
      let images = p.images;
      let userText = p.user;
      if (deps.mosaic && images && images.length > 1) {
        // Los proveedores gratuitos cobran un cupo fijo por imagen: varios fotogramas en una sola imagen gastan como uno.
        const panels = images;
        try {
          images = [await deps.mosaic(panels)];
          userText += `\n\nLos ${panels.length} fotogramas van unidos en UNA sola imagen, en paneles de izquierda a derecha y de arriba abajo: ${panels.map((im, i) => `panel ${i + 1} = ${im.label}`).join('; ')}. Cada panel cuenta como una imagen (framesSeen = número de paneles que ves). Júzgalos por separado.`;
        } catch { images = panels; userText = p.user; }
      }
      for (const provider of order) {
        if (!usable(provider, withImages)) continue;
        const left = () => deadline - now();
        if (left() <= 0) break;
        const started = now();
        let r: { text: string; model: string };
        try {
          r = await callOnce(provider, p.system, userText, images, Math.min(timeoutMs, left()));
        } catch {
          continue; // primera llamada: cupo, red o timeout -> siguiente proveedor
        }
        let repaired = false;
        let data: T | null = null;
        try { data = p.validate(extractJson(r.text)); } catch { data = null; }
        if (data === null) {
          repaired = true;
          // La reparación fallida es terminal: nunca se pasa a otro proveedor.
          if (left() <= 0) return finishRules('Sin tiempo para reparar: reglas');
          const fix = `${userText}\n\nTu respuesta anterior no fue JSON válido o no cumplía el esquema. Responde SOLO con el JSON corregido, sin texto adicional.`;
          try {
            r = await callOnce(provider, p.system, fix, images, Math.min(timeoutMs, left()));
            data = p.validate(extractJson(r.text));
          } catch { data = null; }
          if (data === null) return finishRules('Respuesta de IA inválida: reglas');
        }
        const meta: AgentCallMeta = { provider, model: r.model, ms: now() - started, repaired };
        if (tr) activityBus.emit({ licenseId: tr.licenseId, agent: tr.agent, jobId: tr.jobId, state: 'done', text: 'Listo', provider, model: r.model, ms: meta.ms, quotaLeft: quota() });
        return { data, meta };
      }
      return finishRules('Sin IA disponible: reglas');
    },
  };
}
