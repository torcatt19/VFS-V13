// Logica pura del panel de motores (sin React ni red) para poder probarla con node --test.
import type { ComparisonRow, EngineCatalogItem, EngineGroup, EngineState } from './enginesClient.ts';

export const MIN_COMPARE = 2;
export const MAX_COMPARE = 4;

const USABLE: EngineState[] = ['configured', 'connected_no_video', 'verified_generation'];

export function usable(e: Pick<EngineCatalogItem, 'status'>): boolean {
  return USABLE.includes(e.status.state);
}

export function groupCounts(engines: EngineCatalogItem[]): Record<EngineGroup, number> {
  const out: Record<EngineGroup, number> = { conectados_y_probados: 0, preparados_para_conectar: 0, investigados: 0 };
  for (const e of engines) out[e.status.group] += 1;
  return out;
}

export function isFreeRoute(e: Pick<EngineCatalogItem, 'availability'>): boolean {
  return e.availability.some((a) => a !== 'commercial');
}

/** Por que un motor no puede entrar en una comparacion (undefined = puede). */
export function whyNotComparable(e: EngineCatalogItem): string | undefined {
  if (usable(e)) return undefined;
  if (e.status.state === 'ready_to_connect') {
    return e.status.missing.length ? `Falta: ${e.status.missing.join('; ')}` : 'Falta registrar el adaptador en el Gateway.';
  }
  return 'Solo investigado: todavía no hay adaptador conectable.';
}

export function toggleSelection(selected: string[], id: string): string[] {
  if (selected.includes(id)) return selected.filter((x) => x !== id);
  if (selected.length >= MAX_COMPARE) return selected;
  return [...selected, id];
}

export interface CompareGate {
  ok: boolean;
  reason?: string;
  paidEngines: string[];
}

/** Valida la seleccion antes de enviar. Los motores de pago se listan para mostrar un aviso explicito. */
export function compareGate(selected: string[], engines: EngineCatalogItem[], prompt: string): CompareGate {
  const byId = new Map(engines.map((e) => [e.id, e]));
  const chosen = selected.map((id) => byId.get(id)).filter((e): e is EngineCatalogItem => Boolean(e));
  const paidEngines = chosen.filter((e) => e.status.paid).map((e) => e.name);
  if (prompt.trim().length < 4) return { ok: false, reason: 'Escribe un prompt de al menos 4 caracteres.', paidEngines };
  if (chosen.length < MIN_COMPARE) return { ok: false, reason: `Elige al menos ${MIN_COMPARE} motores.`, paidEngines };
  if (chosen.length > MAX_COMPARE) return { ok: false, reason: `Máximo ${MAX_COMPARE} motores.`, paidEngines };
  const blocked = chosen.find((e) => !usable(e));
  if (blocked) return { ok: false, reason: `${blocked.name}: ${whyNotComparable(blocked)}`, paidEngines };
  return { ok: true, paidEngines };
}

export function allTerminal(rows: Pick<ComparisonRow, 'status'>[]): boolean {
  return rows.length > 0 && rows.every((r) => r.status === 'completed' || r.status === 'failed' || r.status === 'cancelled');
}

/**
 * El QC del Gateway puede llegar unos segundos DESPUES de que el clip figure como completado.
 * Se sigue consultando hasta que todos los clips completados tengan QC (o se agoten los reintentos extra).
 */
export function pollingSettled(rows: Pick<ComparisonRow, 'status' | 'qc'>[], extraPollsAfterTerminal: number, maxExtra = 4): boolean {
  if (!allTerminal(rows)) return false;
  const qcPending = rows.some((r) => r.status === 'completed' && (r.qc === undefined || r.qc === null));
  return !qcPending || extraPollsAfterTerminal >= maxExtra;
}

const FLAG_LABEL: Record<string, string> = {
  unreadable: 'ilegible',
  no_video_stream: 'sin pista de vídeo',
  too_short: 'demasiado corto',
  mostly_black: 'casi todo negro',
  static: 'congelado',
  low_motion: 'casi sin movimiento',
};

/** Texto honesto sobre el QC del Gateway ({ ok, flags[] }): detecta clips vacíos, no juzga la calidad visual. */
export function qcSummary(qc: unknown): string {
  if (!qc || typeof qc !== 'object') return 'QC no disponible';
  const flags = (qc as { flags?: unknown }).flags;
  if (!Array.isArray(flags)) return 'QC no disponible';
  if (flags.length === 0) return 'QC automático: sin alertas (no prueba que el vídeo sea bueno)';
  return `QC automático: ${flags.map((f) => FLAG_LABEL[String(f)] || String(f)).join(', ')}`;
}
