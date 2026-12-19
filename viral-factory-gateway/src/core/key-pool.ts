export interface KeySlotStatus {
  index: number;
  fingerprint: string;
  available: boolean;
  cooldownUntil: number;
  consecutiveFailures: number;
  lastErrorCategory?: ErrorCategory;
}

export interface ProviderPoolStatus {
  provider: string;
  totalKeys: number;
  availableKeys: number;
  circuitState: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  slots: KeySlotStatus[];
}

export type ErrorCategory = 'client_input' | 'auth_or_billing' | 'rate_limit' | 'upstream_server';

interface InternalSlot {
  key: string;
  fingerprint: string;
  cooldownUntil: number;
  consecutiveFailures: number;
  lastErrorCategory?: ErrorCategory;
}

interface CircuitRecord {
  state: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  failures: number;
  openedAt: number;
  cooldownMs: number;
}

export function classifyHttpError(httpStatus: number): ErrorCategory {
  if (httpStatus === 401 || httpStatus === 402 || httpStatus === 403) {
    return 'auth_or_billing';
  }
  if (httpStatus === 429) {
    return 'rate_limit';
  }
  if (httpStatus >= 400 && httpStatus < 500) {
    // 400 / 404 / 413 / 422 are caller/payload issues — do NOT poison a healthy API key!
    return 'client_input';
  }
  return 'upstream_server';
}

export class KeyPoolManager {
  private readonly pools = new Map<string, InternalSlot[]>();
  private readonly cursors = new Map<string, number>();
  private readonly circuits = new Map<string, CircuitRecord>();

  constructor(initialKeys: Record<string, string[]>) {
    for (const [provider, keys] of Object.entries(initialKeys)) {
      this.setProviderKeys(provider, keys);
    }
  }

  setProviderKeys(provider: string, keys: string[]): void {
    const clean = keys
      .map((k) => k.trim())
      .filter((k, idx, arr) => k.length > 0 && arr.indexOf(k) === idx);
    const slots: InternalSlot[] = clean.map((key) => ({
      key,
      fingerprint: key.length > 8 ? `${key.slice(0, 4)}...${key.slice(-4)}` : '****',
      cooldownUntil: 0,
      consecutiveFailures: 0,
    }));
    this.pools.set(provider, slots);
    this.cursors.set(provider, 0);
  }

  hasKeys(provider: string): boolean {
    return (this.pools.get(provider)?.length || 0) > 0;
  }

  private getCircuit(provider: string): CircuitRecord {
    let rec = this.circuits.get(provider);
    if (!rec) {
      rec = { state: 'CLOSED', failures: 0, openedAt: 0, cooldownMs: 45_000 };
      this.circuits.set(provider, rec);
    }
    if (rec.state === 'OPEN' && Date.now() - rec.openedAt >= rec.cooldownMs) {
      rec.state = 'HALF_OPEN';
    }
    return rec;
  }

  canAttempt(provider: string): boolean {
    if (!this.hasKeys(provider)) return false;
    return this.getCircuit(provider).state !== 'OPEN';
  }

  acquire(provider: string): { key: string; index: number } | null {
    const slots = this.pools.get(provider);
    if (!slots || slots.length === 0) return null;
    if (!this.canAttempt(provider)) return null;

    const now = Date.now();
    const start = this.cursors.get(provider) || 0;
    for (let offset = 0; offset < slots.length; offset++) {
      const idx = (start + offset) % slots.length;
      const slot = slots[idx];
      if (slot.cooldownUntil <= now) {
        this.cursors.set(provider, (idx + 1) % slots.length);
        return { key: slot.key, index: idx };
      }
    }
    return null;
  }

  /**
   * Clave para identificar la cuenta, aunque esté en descanso. Para servicios que también aceptan peticiones anónimas con mucho
   * menos cupo (Spaces de Hugging Face): callarse la clave no descansa nada, solo pierde el cupo de la cuenta.
   */
  identity(provider: string): string | undefined {
    return this.acquire(provider)?.key ?? this.pools.get(provider)?.[0]?.key;
  }

  recordSuccess(provider: string, index: number): void {
    const slots = this.pools.get(provider);
    if (slots?.[index]) {
      slots[index].cooldownUntil = 0;
      slots[index].consecutiveFailures = 0;
      slots[index].lastErrorCategory = undefined;
    }
    const circuit = this.getCircuit(provider);
    circuit.state = 'CLOSED';
    circuit.failures = 0;
    circuit.openedAt = 0;
  }

  recordFailure(provider: string, index: number, httpStatus = 500, retryAfterSec?: number): ErrorCategory {
    const category = classifyHttpError(httpStatus);
    if (category === 'client_input') {
      // Do NOT cool down key or trip circuit breaker on malformed user payload (400/422)
      return category;
    }

    const slots = this.pools.get(provider);
    const now = Date.now();
    if (slots?.[index]) {
      const slot = slots[index];
      slot.consecutiveFailures += 1;
      slot.lastErrorCategory = category;
      const retryMs =
        typeof retryAfterSec === 'number' && Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(10 * 60_000, Math.round(retryAfterSec * 1000))
          : 0;
      const cooldownMs =
        category === 'auth_or_billing'
          ? 5 * 60_000
          : category === 'rate_limit'
            ? retryMs || 65_000
            : Math.min(60_000, 10_000 * slot.consecutiveFailures);
      slot.cooldownUntil = now + cooldownMs;
    }

    const circuit = this.getCircuit(provider);
    const allCooling = (slots || []).every((s) => s.cooldownUntil > now);
    circuit.failures += 1;
    if (allCooling || circuit.state === 'HALF_OPEN' || circuit.failures >= 4) {
      circuit.state = 'OPEN';
      circuit.openedAt = now;
    }
    return category;
  }

  resetProvider(provider: string): void {
    const slots = this.pools.get(provider) || [];
    for (const s of slots) {
      s.cooldownUntil = 0;
      s.consecutiveFailures = 0;
      s.lastErrorCategory = undefined;
    }
    const circuit = this.getCircuit(provider);
    circuit.state = 'CLOSED';
    circuit.failures = 0;
    circuit.openedAt = 0;
  }

  getStatus(provider?: string): ProviderPoolStatus[] {
    const now = Date.now();
    const list = provider ? [provider] : Array.from(this.pools.keys());
    return list.map((p) => {
      const slots = this.pools.get(p) || [];
      const circuit = this.getCircuit(p);
      return {
        provider: p,
        totalKeys: slots.length,
        availableKeys: slots.filter((s) => s.cooldownUntil <= now).length,
        circuitState: circuit.state,
        slots: slots.map((s, idx) => ({
          index: idx,
          fingerprint: s.fingerprint,
          available: s.cooldownUntil <= now,
          cooldownUntil: s.cooldownUntil,
          consecutiveFailures: s.consecutiveFailures,
          lastErrorCategory: s.lastErrorCategory,
        })),
      };
    });
  }
}
