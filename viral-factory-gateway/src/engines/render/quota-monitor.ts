import os from 'node:os';
import fs from 'node:fs';

/**
 * Cupos estimados del día para el medidor del Studio.
 * Hugging Face no expone el cupo exacto de ZeroGPU en API; el freno duro del render
 * debe apoyarse en errores reales del proveedor y recursos locales (CPU/RAM/disco).
 */
export type QuotaLevel = 'ok' | 'low' | 'out' | 'unknown';
export interface QuotaItem {
  id: 'video' | 'image' | 'text' | 'vision' | 'host';
  label: string;
  level: QuotaLevel;
  left?: number;
  limit?: number;
  unit?: string;
  resetAt?: string;
  approx?: boolean;
  note: string;
}
export interface QuotaJob {
  provider?: string;
  status: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export const TAKE_GPU_SEC = Math.max(15, Number(process.env.VF_TAKE_GPU_SEC) || 68);
const PRO_SEC = Math.max(60, (Number(process.env.VF_HF_ZEROGPU_MINUTES) || 40) * 60);
const FREE_SEC = 5 * 60;
const DAY_MS = 24 * 3600_000;

export interface HostGuardStatus {
  throttled: boolean;
  reasons: string[];
  freeMemRatio: number;
  load1PerCpu: number;
  freeDiskGb?: number;
}

export function checkHostRenderGuard(diskPath?: string): HostGuardStatus {
  const reasons: string[] = [];
  const totalMem = Math.max(1, os.totalmem());
  const freeMemRatio = os.freemem() / totalMem;
  const cpus = Math.max(1, os.cpus().length);
  const load1PerCpu = os.loadavg()[0] / cpus;

  const minFreeMemRatio = Number(process.env.VF_GUARD_MIN_FREE_MEM_RATIO) || 0.08;
  const maxLoadPerCpu = Number(process.env.VF_GUARD_MAX_LOAD_PER_CPU) || 2.5;
  const minFreeDiskGb = Number(process.env.VF_GUARD_MIN_FREE_DISK_GB) || 3;

  if (freeMemRatio < minFreeMemRatio) {
    reasons.push(`RAM libre baja (${Math.round(freeMemRatio * 100)}%)`);
  }
  if (load1PerCpu > maxLoadPerCpu) {
    reasons.push(`CPU saturada (load ${load1PerCpu.toFixed(2)}/núcleo)`);
  }

  let freeDiskGb: number | undefined;
  if (diskPath && typeof fs.statfsSync === 'function') {
    try {
      const st = fs.statfsSync(diskPath);
      freeDiskGb = (st.bavail * st.bsize) / (1024 ** 3);
      if (freeDiskGb < minFreeDiskGb) {
        reasons.push(`disco libre bajo (${freeDiskGb.toFixed(2)} GB)`);
      }
    } catch {
      // Ignorar si el sistema de archivos no soporta statfsSync
    }
  }

  return {
    throttled: reasons.length > 0,
    reasons,
    freeMemRatio,
    load1PerCpu,
    freeDiskGb,
  };
}

export function parseQuotaNotice(error: string | undefined): { leftSec: number; retryMs: number; pro: boolean } | null {
  const m = /(-?\d+)s requested vs\. (-?\d+)s left\)\.?\s*Try again in (\d+):(\d{2}):(\d{2})/i.exec(String(error || ''));
  if (!m || /Authenticate with a Hugging Face token/i.test(String(error))) return null;
  const retryMs = (Number(m[3]) * 3600 + Number(m[4]) * 60 + Number(m[5])) * 1000;
  return retryMs > 0 ? { leftSec: Math.max(0, Number(m[2])), retryMs, pro: /Pro ZeroGPU|Add credits/i.test(String(error)) } : null;
}

export function videoQuota(all: QuotaJob[], now = Date.now()): QuotaItem {
  const base = { id: 'video' as const, label: 'Vídeo IA', unit: 'tomas' };
  const estimateOnly = /^(1|true|yes)$/i.test(String(process.env.VF_VIDEO_QUOTA_ESTIMATE_ONLY ?? '1').trim());
  const jobs = all.filter((j) => j.provider === 'hf_space').sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  let notice: { leftSec: number; resetAt: number; at: number; pro: boolean } | undefined;
  for (const j of jobs) {
    const n = parseQuotaNotice(j.error);
    if (n) notice = { leftSec: n.leftSec, resetAt: Date.parse(j.updatedAt) + n.retryMs, at: Date.parse(j.updatedAt), pro: n.pro };
  }
  if (!notice) {
    return { ...base, level: 'unknown', note: 'Sin rechazo de GPU aún; el freno real depende de CPU, disco y respuesta del proveedor.' };
  }
  const limitSec = notice.pro ? PRO_SEC : FREE_SEC;
  const limit = Math.max(1, Math.floor(limitSec / TAKE_GPU_SEC));
  const doneSince = (t: number) => jobs.filter((j) => j.status === 'completed' && Date.parse(j.createdAt) >= t);
  if (now < notice.resetAt) {
    const left = Math.max(0, Math.floor((notice.leftSec - doneSince(notice.at).length * TAKE_GPU_SEC) / TAKE_GPU_SEC));
    const level: QuotaLevel = left > 0 ? 'low' : estimateOnly ? 'low' : 'out';
    return {
      ...base,
      level,
      left,
      limit,
      approx: true,
      resetAt: new Date(notice.resetAt).toISOString(),
      note: left > 0
        ? 'Aviso previo de ZeroGPU; reintentos controlados por proveedor y CPU.'
        : 'Barra estimada en 0; se sigue intentando IA salvo 429/rechazo activo o saturación de CPU/disco.',
    };
  }
  let start = notice.resetAt;
  let used = doneSince(start);
  while (used.length && now - Date.parse(used[0].createdAt) >= DAY_MS) {
    start = Date.parse(used[0].createdAt) + DAY_MS;
    used = doneSince(start);
  }
  const left = Math.max(0, limit - used.length);
  const level: QuotaLevel = left <= 4 ? 'low' : 'ok';
  return {
    ...base,
    level,
    left,
    limit,
    approx: true,
    ...(used.length ? { resetAt: new Date(Date.parse(used[0].createdAt) + DAY_MS).toISOString() } : {}),
    note: 'Estimado local (no bloquea IA por sí solo; frena por CPU, disco o error del proveedor).',
  };
}

export function countedQuota(id: 'image' | 'text', label: string, unit: string, left: number | undefined, limit: number, now = Date.now()): QuotaItem {
  if (left === undefined || !(limit > 0)) return { id, label, level: 'unknown', unit, note: 'Sin contador local activo.' };
  const reset = new Date(now);
  reset.setUTCHours(24, 0, 0, 0);
  return {
    id,
    label,
    unit,
    left,
    limit,
    approx: true,
    level: left <= limit * 0.15 ? 'low' : 'ok',
    resetAt: reset.toISOString(),
    note: 'Estimación local desde el inicio del Gateway.',
  };
}

export function visionQuota(usable: boolean | undefined): QuotaItem {
  return usable === undefined
    ? { id: 'vision', label: 'Visión', level: 'unknown', note: 'Agentes apagados.' }
    : {
        id: 'vision',
        label: 'Visión',
        level: usable ? 'ok' : 'low',
        note: usable ? 'Gemini disponible para auditar escenas y reintentos.' : 'Sin confirmación de Gemini; respaldo activo.',
      };
}