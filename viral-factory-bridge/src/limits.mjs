// Límites de solicitudes (cubo de fichas por token) y de concurrencia.
import { err } from './errors.mjs';

export function createRateLimiter({ capacity = 60, refillPerSec = 1, clock = () => Date.now() } = {}) {
  const buckets = new Map();
  return {
    take(key, cost = 1) {
      const now = clock();
      let b = buckets.get(key);
      if (!b) { b = { tokens: capacity, at: now }; buckets.set(key, b); }
      b.tokens = Math.min(capacity, b.tokens + ((now - b.at) / 1000) * refillPerSec);
      b.at = now;
      if (b.tokens < cost) throw err.rateLimited(Math.max(1, Math.ceil((cost - b.tokens) / refillPerSec)));
      b.tokens -= cost;
      if (buckets.size > 5000) for (const [k, v] of buckets) if (now - v.at > 600000) buckets.delete(k);
    },
  };
}

export const DEFAULT_LIMITS = Object.freeze({
  maxBodyBytes: 1024 * 1024,
  maxReadBytes: 1024 * 1024,
  maxWriteBytes: 2 * 1024 * 1024,
  maxListEntries: 500,
  maxSearchResults: 200,
  maxSearchFiles: 5000,
  maxSearchBytes: 20 * 1024 * 1024,
  maxProcessOutputBytes: 256 * 1024,
  defaultTimeoutSec: 120,
  maxTimeoutSec: 900,
  maxConcurrentProcesses: 3,
  maxProcessesPerRole: 2,
  rateCapacity: 60,
  rateRefillPerSec: 1,
});
