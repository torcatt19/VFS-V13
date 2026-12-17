import { createHash, randomBytes } from 'node:crypto';
import type { DirectorPlanV2 } from './director-agent.js';

const TTL_MS = 2 * 60 * 60 * 1000;
const MAX_ENTRIES = 200;

export function hashText(t: string): string {
  return createHash('sha256').update(String(t ?? '')).digest('hex').slice(0, 16);
}

interface Entry { licenseId: string; textHash: string; plan: DirectorPlanV2; expires: number }

/** Planes del Director en memoria (TTL 2 h): /brief los guarda y /produce los reutiliza sin gastar otra llamada de IA. */
export class PlanCache {
  private items = new Map<string, Entry>();
  constructor(private readonly now: () => number = Date.now) {}

  put(licenseId: string, textHash: string, plan: DirectorPlanV2): string {
    const t = this.now();
    for (const [k, e] of this.items) if (e.expires <= t) this.items.delete(k);
    while (this.items.size >= MAX_ENTRIES) this.items.delete(this.items.keys().next().value as string);
    const planId = randomBytes(6).toString('hex');
    this.items.set(planId, { licenseId, textHash, plan, expires: t + TTL_MS });
    return planId;
  }

  get(licenseId: string, planId: string, textHash: string): DirectorPlanV2 | null {
    const e = this.items.get(planId);
    if (!e) return null;
    if (e.expires <= this.now()) { this.items.delete(planId); return null; }
    return e.licenseId === licenseId && e.textHash === textHash ? e.plan : null;
  }
}
