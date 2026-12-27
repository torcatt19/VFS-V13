// Dirección viva de la GPU remota (Kaggle/Colab). Los túneles gratuitos cambian de dirección cada vez que se arranca el
// cuaderno, y el cuaderno no puede llamar al PC: la persona pega aquí el «código de conexión» que el cuaderno muestra.
// El código es `vfsgpu1.<base64url de {"url","token"}>`: una sola línea, fácil de copiar, sin abrir el .env.
// Se guarda en data/remote-gpu-address.json y manda sobre REMOTE_GPU_URL mientras sea reciente.
import fs from 'node:fs';
import path from 'node:path';
import { validateRemoteGpuUrl } from './remote-gpu-adapter.js';

export interface RemoteGpuAddress { url: string; token?: string; savedAt: number; label?: string }
export interface RemoteGpuHealth { ok: boolean; ms: number; gpu?: string; models?: string[]; maxSec?: number; error?: string }

/** Un túnel de Kaggle dura como mucho una sesión (12 h): pasado ese tiempo la dirección ya no sirve. */
export const ADDRESS_TTL_MS = 12 * 3600_000;
const PREFIX = 'vfsgpu1.';

export function addressFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.VF_REMOTE_GPU_ADDRESS_FILE?.trim() || path.join(process.cwd(), 'data', 'remote-gpu-address.json');
}

/** Lee un código de conexión o una dirección https pegada tal cual. Lanza con un mensaje claro si no vale. */
export function parseConnectionCode(raw: string): { url: string; token?: string; label?: string } {
  const text = String(raw || '').trim();
  if (text.startsWith(PREFIX)) {
    let o: { url?: unknown; token?: unknown; label?: unknown };
    try { o = JSON.parse(Buffer.from(text.slice(PREFIX.length), 'base64url').toString('utf8')); } catch { throw new Error('El código de conexión está incompleto: cópialo entero desde el cuaderno.'); }
    const url = validateRemoteGpuUrl(String(o.url || '')).origin;
    const token = typeof o.token === 'string' && /^[A-Za-z0-9._~-]{16,200}$/.test(o.token) ? o.token : undefined;
    return { url, ...(token ? { token } : {}), ...(typeof o.label === 'string' ? { label: o.label.slice(0, 60) } : {}) };
  }
  if (/^https?:\/\//i.test(text)) return { url: validateRemoteGpuUrl(text).origin };
  throw new Error('Pega el código de conexión que muestra el cuaderno de Kaggle (empieza por «vfsgpu1.»).');
}

export function readAddress(file = addressFile(), now = Date.now()): RemoteGpuAddress | null {
  try {
    const a = JSON.parse(fs.readFileSync(file, 'utf8')) as RemoteGpuAddress;
    if (!a || typeof a.url !== 'string' || !Number.isFinite(a.savedAt)) return null;
    return now - a.savedAt > ADDRESS_TTL_MS ? null : a;
  } catch { return null; }
}

export function saveAddress(a: Omit<RemoteGpuAddress, 'savedAt'>, file = addressFile(), now = Date.now()): RemoteGpuAddress {
  const next: RemoteGpuAddress = { ...a, savedAt: now };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next), 'utf8');
  fs.renameSync(tmp, file);
  return next;
}

export function clearAddress(file = addressFile()): void { fs.rmSync(file, { force: true }); }

/** Pregunta al servidor si está vivo (GET /health). No genera nada ni gasta cupo. */
export async function checkHealth(url: string, token?: string, timeoutMs = 6000): Promise<RemoteGpuHealth> {
  const t0 = Date.now();
  try {
    const res = await fetch(new URL('/health', url), { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(timeoutMs) });
    const ms = Date.now() - t0;
    if (!res.ok) return { ok: false, ms, error: res.status === 401 ? 'el cuaderno rechazó la clave del código' : `respondió HTTP ${res.status}` };
    const d = (await res.json().catch(() => ({}))) as { gpu?: unknown; models?: unknown; maxSec?: unknown };
    return { ok: true, ms, ...(typeof d.gpu === 'string' ? { gpu: d.gpu.slice(0, 80) } : {}), ...(Array.isArray(d.models) ? { models: d.models.map(String).slice(0, 6) } : {}), ...(Number(d.maxSec) > 0 ? { maxSec: Number(d.maxSec) } : {}) };
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, error: err instanceof Error && /abort|timeout/i.test(err.message) ? 'no responde (¿cuaderno apagado?)' : 'no se puede conectar' };
  }
}
