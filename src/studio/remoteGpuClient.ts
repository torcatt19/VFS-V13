// GPU remota (cuaderno de Kaggle/Colab): estado y código de conexión. Nunca genera ni gasta cupo.
import { gwFetch, type GatewayConfig } from './gatewayClient.ts';

export interface RemoteGpuStatus {
  connected: boolean;
  registered?: boolean;
  source?: 'codigo' | 'env' | 'ninguna';
  host?: string;
  note?: string;
  health?: { ok: boolean; ms: number; gpu?: string; error?: string };
}

export const getRemoteGpu = (cfg: GatewayConfig) => gwFetch<RemoteGpuStatus & { ok: boolean }>(cfg, '/v1/engines/remote-gpu', { method: 'GET' }, 15000);
export const connectRemoteGpu = (cfg: GatewayConfig, code: string) =>
  gwFetch<RemoteGpuStatus & { ok: boolean }>(cfg, '/v1/engines/remote-gpu', { method: 'POST', body: JSON.stringify({ code }) }, 20000);
export const disconnectRemoteGpu = (cfg: GatewayConfig) => gwFetch<{ ok: boolean }>(cfg, '/v1/engines/remote-gpu', { method: 'DELETE' }, 10000);
