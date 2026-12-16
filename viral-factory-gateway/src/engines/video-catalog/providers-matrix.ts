// Matriz de integración de proveedores de vídeo (Fase multiproveedor, 11-dic-2026).
// Estados SEPARADOS a propósito: investigado ≠ adaptador ≠ clave presente ≠ autenticación ≠ conexión ≠ generación real.
// Con presupuesto 0 USD no se hizo ninguna llamada de autenticación ni de generación: esos niveles quedan en `false`.
// Fuentes: documentación oficial de cada proveedor consultada en la web el 11-dic-2026 (enlaces en `docs`).
import type { GatewayConfig } from '../../core/config.js';
import { spendClassOf } from '../../core/spend-guard.js';

export type AdapterState = 'directo' | 'via_agregador' | 'solo_gpu_propia' | 'sin_adaptador';
export interface ProviderInfo {
  id: string;
  label: string;
  docs: string;
  /** Qué ofrece el proveedor para integrarse (según su documentación). */
  access: string;
  /** Cómo puede usarlo VFS hoy. */
  adapter: AdapterState;
  /** Agregadores ya integrados en VFS que ofrecen este modelo (sin verificar modelo a modelo). */
  via: string[];
  keyEnv: string[];
  notes: string;
}

export const PROVIDERS: ProviderInfo[] = [
  { id: 'kling', label: 'Kling AI', docs: 'https://kling.ai/document-api/guides/get-started/quick-start.md', access: 'API pública propia (AccessKey + SecretKey → token JWT)', adapter: 'via_agregador', via: ['apiframe', 'fal'], keyEnv: ['KLING_API_KEYS', 'KLING_ACCESS_KEYS', 'KLING_SECRET_KEYS'], notes: 'De pago. Apiframe ya tiene kling-3.0 en VFS. Adaptador directo pendiente: requiere firmar JWT con las dos claves.' },
  { id: 'runway', label: 'Runway', docs: 'https://docs.dev.runwayml.com/', access: 'API pública con créditos prepagados (https://docs.dev.runwayml.com/guides/pricing/)', adapter: 'via_agregador', via: ['apiframe'], keyEnv: ['RUNWAY_API_KEYS'], notes: 'De pago por créditos.' },
  { id: 'luma', label: 'Luma AI / Dream Machine', docs: 'https://docs.lumalabs.ai/docs/video-generation.md', access: 'API pública (Ray 2)', adapter: 'via_agregador', via: ['apiframe', 'fal'], keyEnv: ['LUMA_API_KEYS'], notes: 'De pago.' },
  { id: 'google_veo', label: 'Google Veo', docs: 'https://developers.googleblog.com/en/veo-3-now-available-gemini-api/', access: 'Gemini API (Veo 3 / 3 Fast) y Vertex AI', adapter: 'via_agregador', via: ['apiframe', 'fal'], keyEnv: ['GOOGLE_VEO_API_KEYS', 'GOOGLE_AI_STUDIO_API_KEYS', 'GOOGLE_VERTEX_AI_PROJECT_ID'], notes: 'De pago por segundo de vídeo.' },
  { id: 'minimax', label: 'MiniMax / Hailuo', docs: 'https://platform.minimax.io/docs/guides/pricing-video', access: 'API pública (platform.minimax.io)', adapter: 'via_agregador', via: ['replicate', 'fal'], keyEnv: ['MINIMAX_API_KEYS', 'HAILUO_API_KEYS'], notes: 'De pago. Replicate minimax/video-01 ya figura en VFS.' },
  { id: 'pika', label: 'Pika', docs: 'https://blog.fal.ai/pika-api-is-now-powered-by-fal', access: 'Sin API directa: la API oficial de Pika se sirve a través de fal', adapter: 'via_agregador', via: ['fal'], keyEnv: ['PIKA_API_KEYS'], notes: 'Una clave PIKA_API_KEYS propia no sirve para la API: se usa la clave de fal.' },
  { id: 'wan', label: 'Wan Video (2.2)', docs: 'https://github.com/Wan-Video/Wan2.2', access: 'Pesos abiertos Apache-2.0; también alojado en agregadores', adapter: 'solo_gpu_propia', via: ['comfyui', 'remote_gpu', 'replicate', 'fal'], keyEnv: ['WAN_API_KEYS', 'WAN_PROVIDER', 'WAN_ENDPOINT', 'WAN_MODEL'], notes: 'TI2V-5B necesita ≥24 GB de VRAM; A14B ≥80 GB (README oficial). No corre en una GT 710: solo GPU externa vía ComfyUI.' },
  { id: 'hunyuan', label: 'HunyuanVideo', docs: 'https://github.com/Tencent-Hunyuan/HunyuanVideo', access: 'Pesos abiertos con licencia propia de Tencent (revisar LICENSE: restricciones de territorio/uso)', adapter: 'solo_gpu_propia', via: ['comfyui', 'remote_gpu', 'fal'], keyEnv: ['HUNYUAN_API_KEYS', 'HUNYUAN_PROVIDER', 'HUNYUAN_ENDPOINT', 'HUNYUAN_MODEL'], notes: '544×960 necesita ≥45 GB de VRAM y 720p ≥60 GB (README oficial). Solo GPU externa vía ComfyUI.' },
  { id: 'pixverse', label: 'PixVerse', docs: 'https://docs.platform.pixverse.ai/', access: 'API pública (PixVerse Platform)', adapter: 'sin_adaptador', via: [], keyEnv: ['PIXVERSE_API_KEYS'], notes: 'De pago. Adaptador directo pendiente.' },
  { id: 'vidu', label: 'Vidu', docs: 'https://platform.vidu.com/docs/introduction', access: 'API pública (platform.vidu.com)', adapter: 'sin_adaptador', via: [], keyEnv: ['VIDU_API_KEYS'], notes: 'De pago. Adaptador directo pendiente.' },
  { id: 'krea', label: 'Krea', docs: 'https://docs.krea.ai/developers/api-keys-and-billing', access: 'API pública con facturación por uso (agrega varios modelos de vídeo)', adapter: 'sin_adaptador', via: [], keyEnv: ['KREA_API_KEYS'], notes: 'De pago. Adaptador directo pendiente.' },
  { id: 'fal', label: 'fal.ai (agregador)', docs: 'https://fal.ai/models/fal-ai/pika/v2.2/text-to-video/api', access: 'API pública; cola asíncrona', adapter: 'directo', via: [], keyEnv: ['FAL_API_KEYS', 'FAL_KEY', 'FAL_VIDEO_API_KEYS'], notes: 'Adaptador ya existente en VFS (catálogo). De pago: bloqueado por el control de gasto.' },
  { id: 'replicate', label: 'Replicate (agregador)', docs: 'https://replicate.com/docs', access: 'API pública de predicciones', adapter: 'directo', via: [], keyEnv: ['REPLICATE_API_KEYS', 'REPLICATE_VIDEO_API_KEYS'], notes: 'Adaptador ya existente. De pago: bloqueado por el control de gasto.' },
  { id: 'wavespeed', label: 'WaveSpeed AI (agregador)', docs: 'https://wavespeed.ai/blog/ai-api-pricing/kling-ai-api-pricing/', access: 'API pública', adapter: 'directo', via: [], keyEnv: ['WAVESPEED_API_KEYS', 'WAVESPEED_VIDEO_API_KEYS'], notes: 'Adaptador ya existente (catálogo). De pago.' },
  { id: 'apiframe', label: 'Apiframe (agregador)', docs: 'https://apiframe.ai/guides/luma-api-guide', access: 'API pública (Kling, Luma, Runway, Veo…)', adapter: 'directo', via: [], keyEnv: ['APIFRAME_API_KEYS', 'APIFRAME_VIDEO_API_KEYS'], notes: 'Adaptador ya existente. De pago.' },
  { id: 'comfyui', label: 'ComfyUI (servidor propio)', docs: 'https://github.com/comfyanonymous/ComfyUI', access: 'API HTTP local (/prompt, /history, /view); GPL-3.0', adapter: 'directo', via: [], keyEnv: ['COMFYUI_URL', 'COMFYUI_WORKFLOW_FILE', 'COMFYUI_WORKFLOW_MODEL', 'COMFYUI_TOKEN'], notes: 'Vía gratuita para Wan 2.2 / HunyuanVideo en una GPU tuya o alquilada. Probado solo contra un servidor simulado.' },
];

export interface ProviderStatus extends ProviderInfo {
  spendClass: string;
  investigated: true;
  adapterImplemented: boolean;
  configPrepared: boolean;
  keyPresent: boolean;
  authVerified: false;
  connectionValidated: false;
  generationValidated: false;
  blockedByBudget: boolean;
}

export function buildProviderMatrix(config: GatewayConfig, keyPresentFor: (id: string) => boolean): ProviderStatus[] {
  return PROVIDERS.map((p) => {
    const direct = (config.videoProviderKeys as Record<string, boolean>)[p.id];
    const keyPresent = typeof direct === 'boolean' ? direct : keyPresentFor(p.id);
    const cls = spendClassOf(p.id === 'google_veo' ? 'veo' : p.id);
    return {
      ...p,
      spendClass: cls,
      investigated: true,
      adapterImplemented: p.adapter === 'directo',
      configPrepared: p.adapter !== 'sin_adaptador',
      keyPresent,
      authVerified: false,
      connectionValidated: false,
      generationValidated: false,
      blockedByBudget: (cls === 'paid' || cls === 'unknown') && !config.videoEngines.allowPaid,
    };
  });
}
