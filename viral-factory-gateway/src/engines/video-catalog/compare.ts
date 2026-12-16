// Registro en memoria de comparaciones "la misma escena en varios motores". Los trabajos viven en JobStore (con
// su propia persistencia); aqui solo se guarda la relacion escena -> trabajos. Se pierde al reiniciar el Gateway
// (los trabajos siguen en /v1/render/jobs); documentado como limite.
import crypto from 'node:crypto';

export interface ComparisonEntry {
  engineId: string;
  provider: string;
  model?: string;
  jobId?: string;
  error?: string;
}

export interface Comparison {
  id: string;
  licenseId: string;
  createdAt: string;
  scene: { prompt: string; aspectRatio?: string; durationSec: number };
  entries: ComparisonEntry[];
}

export class ComparisonStore {
  private readonly items = new Map<string, Comparison>();
  constructor(private readonly max = 200) {}

  create(licenseId: string, scene: Comparison['scene'], entries: ComparisonEntry[]): Comparison {
    const c: Comparison = { id: `cmp_${crypto.randomBytes(8).toString('hex')}`, licenseId, createdAt: new Date().toISOString(), scene, entries };
    this.items.set(c.id, c);
    while (this.items.size > this.max) this.items.delete(this.items.keys().next().value as string);
    return c;
  }

  get(id: string): Comparison | undefined {
    return this.items.get(id);
  }
}
