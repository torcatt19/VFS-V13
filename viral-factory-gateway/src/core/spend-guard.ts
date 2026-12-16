// =============================================================================
// GUARDIÁN DE GASTO (backend). Presupuesto por defecto: 0 USD.
// Ningún proveedor que cobre por uso puede ejecutarse —ni pedido directamente, ni como «auto», ni como respaldo
// (fallback)— salvo que se cumplan LAS DOS llaves:
//   1) Interruptor global del dueño en .env: VF_ALLOW_PAID_VIDEO_ENGINES=1 (variable ya existente del proyecto).
//   2) Aprobación explícita EN ESA PETICIÓN: costApproval {provider, maxUsd} para ese proveedor y un tope ≥ al coste
//      estimado. La interfaz la envía solo después de que la persona confirma el coste mostrado.
// Si el coste no se puede estimar, se bloquea. El respaldo nunca salta a un proveedor de pago no aprobado.
// Este módulo no llama a ningún proveedor: solo decide.
// =============================================================================

/** Proveedores que cobran por uso (dinero o créditos de pago). Lo desconocido se trata como de pago. */
export const PAID_PROVIDERS = new Set([
  'json2video', 'apiframe', 'replicate', 'fal', 'wavespeed', 'openrouter', 'shotstack',
  'kling', 'runway', 'luma', 'veo', 'google_veo', 'minimax', 'hailuo', 'pika', 'pixverse', 'vidu', 'krea',
  'elevenlabs', 'openai', 'gemini_tts',
]);
/** Sin coste por llamada para el Gateway (locales o servidores propios del usuario). */
export const FREE_PROVIDERS = new Set(['ffmpeg_local', 'remote_gpu', 'comfyui', 'edge_tts', 'local_windows', 'stickman']);
/** Gratis con cupo del proveedor (cuenta gratuita del usuario): no cobra dinero, pero consume su cupo. */
export const FREE_QUOTA_PROVIDERS = new Set(['huggingface', 'hf_space', 'cloudflare', 'openai_compat']);

export type SpendClass = 'free' | 'free_quota' | 'paid' | 'unknown';

export function spendClassOf(provider: string): SpendClass {
  const p = String(provider || '').toLowerCase();
  if (FREE_PROVIDERS.has(p)) return 'free';
  if (FREE_QUOTA_PROVIDERS.has(p)) return 'free_quota';
  if (PAID_PROVIDERS.has(p)) return 'paid';
  return 'unknown';
}

export interface CostApproval {
  provider: string;
  maxUsd: number;
}

export function parseCostApproval(raw: unknown): CostApproval | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const provider = String(o.provider || '').trim().toLowerCase();
  const maxUsd = Number(o.maxUsd);
  if (!/^[a-z0-9_]{2,32}$/.test(provider) || !Number.isFinite(maxUsd) || maxUsd <= 0 || maxUsd > 100) return undefined;
  return { provider, maxUsd };
}

export interface SpendDecision {
  allowed: boolean;
  provider: string;
  spendClass: SpendClass;
  estimatedUsd: number | null;
  /** Motivo en español, sin secretos: se guarda en el registro del trabajo y se muestra a la persona. */
  reason: string;
}

/**
 * ¿Puede ejecutarse este proveedor? `estimatedUsd` null = coste desconocido (se bloquea si no es gratis).
 * `allowPaidGlobal` = VF_ALLOW_PAID_VIDEO_ENGINES=1.
 */
export function decideSpend(provider: string, estimatedUsd: number | null, allowPaidGlobal: boolean, approval?: CostApproval): SpendDecision {
  const p = String(provider || '').toLowerCase();
  const cls = spendClassOf(p);
  const base = { provider: p, spendClass: cls, estimatedUsd };
  if (cls === 'free') return { ...base, allowed: true, reason: `${p}: sin coste por uso.` };
  if (cls === 'free_quota') return { ...base, allowed: true, reason: `${p}: gratis con el cupo de tu cuenta (no cobra dinero).` };
  if (!allowPaidGlobal) {
    return { ...base, allowed: false, reason: `${p}: motor de pago bloqueado (presupuesto 0 USD; falta VF_ALLOW_PAID_VIDEO_ENGINES=1 en el .env del Gateway).` };
  }
  if (estimatedUsd === null || !Number.isFinite(estimatedUsd)) {
    return { ...base, allowed: false, reason: `${p}: bloqueado porque no se puede estimar el coste.` };
  }
  if (!approval || approval.provider !== p) {
    return { ...base, allowed: false, reason: `${p}: motor de pago sin aprobación explícita para esta petición (coste estimado ~${estimatedUsd.toFixed(2)} USD).` };
  }
  if (approval.maxUsd + 1e-9 < estimatedUsd) {
    return { ...base, allowed: false, reason: `${p}: el coste estimado (~${estimatedUsd.toFixed(2)} USD) supera el tope aprobado (${approval.maxUsd.toFixed(2)} USD).` };
  }
  return { ...base, allowed: true, reason: `${p}: de pago, aprobado por la persona (tope ${approval.maxUsd.toFixed(2)} USD, estimado ~${estimatedUsd.toFixed(2)} USD).` };
}

export class SpendBlockedError extends Error {
  readonly code = 'PAID_BLOCKED';
  constructor(readonly decisions: SpendDecision[]) {
    super(`Bloqueado por el control de gasto: ${decisions.map((d) => d.reason).join(' ')}`.slice(0, 900));
    this.name = 'SpendBlockedError';
  }
}
