export interface ProviderHealth {
  id: string;
  failures: number;
  cooldownUntil: number;
  lastError?: string;
}

import fs from "node:fs";
import path from "node:path";

export class OptimalProviderRouter {
  private persistPath?: string;
  constructor(persistPath?: string) {
    this.persistPath = persistPath;
    this.loadFromFile();
  }
  private loadFromFile(): void {
    if (!this.persistPath || !fs.existsSync(this.persistPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.persistPath, "utf8")) as Record<string, ProviderHealth>;
      for (const [k, v] of Object.entries(raw)) this.state.set(k, v);
    } catch {}
  }
  private saveToFile(): void {
    if (!this.persistPath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      fs.writeFileSync(this.persistPath, JSON.stringify(Object.fromEntries(this.state), null, 2), "utf8");
    } catch {}
  }
  private state = new Map<string, ProviderHealth>();

  isAvailable(id: string, now = Date.now()): boolean {
    const h = this.state.get(id);
    return !h || h.cooldownUntil <= now;
  }

  recordSuccess(id: string): void {
    this.state.set(id, { id, failures: 0, cooldownUntil: 0 });
    this.saveToFile();
  }

  recordFailure(id: string, reason: string, retryAfterMs?: number, now = Date.now()): void {
    const prev = this.state.get(id);
    const failures = (prev?.failures ?? 0) + 1;
    const isAuthOrDeprecated = /401|403|invalid.?key|deprecated|closed/i.test(reason);
    const isRateLimit = /429|rate|quota|limit|resource_exhausted/i.test(reason);
    const defaultWait = isAuthOrDeprecated
      ? 30 * 60_000
      : isRateLimit
        ? Math.min(10 * 60_000, 60_000 * failures)
        : Math.min(5 * 60_000, 30_000 * failures);

    this.state.set(id, {
      id,
      failures,
      cooldownUntil: now + (retryAfterMs ?? defaultWait),
      lastError: reason.slice(0, 160),
    });
    this.saveToFile();
  }

  rankAvailable<T extends { id: string }>(orderedCandidates: T[], now = Date.now()): T[] {
    const healthy = orderedCandidates.filter((c) => this.isAvailable(c.id, now));
    if (healthy.length > 0) return healthy;
    return [...orderedCandidates].sort((a, b) => {
      const ta = this.state.get(a.id)?.cooldownUntil ?? 0;
      const tb = this.state.get(b.id)?.cooldownUntil ?? 0;
      return ta - tb;
    });
  }
}