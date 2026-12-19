/**
 * Caché compartida de polishScript (render.ts y director.ts). Solo guarda ÉXITOS (source 'ai' o 'clean'): un respaldo por
 * reglas o un bloqueo nunca se guarda, así un fallo temporal de la IA no se queda pegado. Clave: licencia + sha256(texto + modo).
 */
import { createHash } from 'node:crypto';
import type { AgentLlm } from '../agents/types.js';
import { polishScript, type PolishOpts, type PolishResult } from './script-polish.js';

const MAX_ENTRIES = 200;

export class ScriptPolishCache {
  private map = new Map<string, PolishResult>();
  constructor(private max = MAX_ENTRIES) {}
  static key(licenseId: string, text: string, mode: string): string {
    return `${licenseId}:${createHash('sha256').update(`${text}\u0000${mode}`).digest('hex')}`;
  }
  get(key: string): PolishResult | undefined { return this.map.get(key); }
  set(key: string, res: PolishResult): void {
    if (res.blocked || (res.source !== 'ai' && res.source !== 'clean')) return;
    if (!this.map.has(key) && this.map.size >= this.max) this.map.delete(this.map.keys().next().value as string);
    this.map.set(key, res);
  }
  get size(): number { return this.map.size; }
  clear(): void { this.map.clear(); }
}

export const scriptPolishCache = new ScriptPolishCache();

/** polishScript con caché (solo cuando hay IA que pueda reescribir; con llm null no se consulta ni se guarda). */
export async function polishScriptCached(llm: AgentLlm | null, licenseId: string, raw: string, opts: PolishOpts = {}, cache: ScriptPolishCache = scriptPolishCache): Promise<PolishResult> {
  if (!llm) return polishScript(null, raw, opts);
  const key = ScriptPolishCache.key(licenseId, raw, `${opts.mode ?? 'auto'}${opts.social ? ':social' : ''}`);
  const hit = cache.get(key);
  if (hit) return hit;
  const res = await polishScript(llm, raw, opts);
  cache.set(key, res);
  return res;
}
