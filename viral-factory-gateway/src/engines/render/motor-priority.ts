import { OptimalProviderRouter } from "./provider-router.js";

export type UnifiedSceneRole = 'hook_impact' | 'explanatory_stickman' | 'context_support';

export interface MotorCandidate {
  id: string;
  label: string;
  tier: 'primary_ai_video' | 'strong_cloud_video' | 'local_stickman' | 'local_2_5d_ffmpeg' | 'stock_media';
  priority: number;
  requiresPaidBudget: boolean;
}

const DEFAULT_VIDEO_PRIORITY: MotorCandidate[] = [
  { id: 'wan_2_2', label: 'Wan Video 2.2', tier: 'primary_ai_video', priority: 100, requiresPaidBudget: false },
  { id: 'hunyuan_video', label: 'HunyuanVideo', tier: 'primary_ai_video', priority: 95, requiresPaidBudget: false },
  { id: 'ltx_video', label: 'LTX-Video / LTX-2.5', tier: 'strong_cloud_video', priority: 85, requiresPaidBudget: false },
  { id: 'cogvideox', label: 'CogVideoX', tier: 'strong_cloud_video', priority: 80, requiresPaidBudget: false },
  { id: 'fal_ai', label: 'fal.ai', tier: 'strong_cloud_video', priority: 75, requiresPaidBudget: true },
  { id: 'replicate', label: 'Replicate', tier: 'strong_cloud_video', priority: 70, requiresPaidBudget: true },
  { id: 'comfyui', label: 'ComfyUI (GPU local)', tier: 'strong_cloud_video', priority: 65, requiresPaidBudget: false },
  { id: 'remote_gpu', label: 'GPU remota propia', tier: 'strong_cloud_video', priority: 60, requiresPaidBudget: false },
  { id: 'stickman', label: 'Stickman Video Director (PC)', tier: 'local_stickman', priority: 55, requiresPaidBudget: false },
  { id: 'parallax_2_5d', label: 'Profundidad 2.5D / FFmpeg local', tier: 'local_2_5d_ffmpeg', priority: 50, requiresPaidBudget: false },
  { id: 'stock', label: 'Stock (Pixabay / Unsplash / Coverr / Web)', tier: 'stock_media', priority: 40, requiresPaidBudget: false },
];

export function rankVideoMotors(options: {
  budgetUsd?: number;
  blockedMotorIds?: Set<string>;
  preferredIds?: string[];
}): MotorCandidate[] {
  const budget = typeof options.budgetUsd === 'number' ? options.budgetUsd : 0;
  const blocked = options.blockedMotorIds ?? new Set<string>();
  const router = (options as { router?: OptimalProviderRouter }).router;
  const preferred = new Set((options.preferredIds ?? []).map((s) => s.toLowerCase()));

  return DEFAULT_VIDEO_PRIORITY
    .filter((m) => !blocked.has(m.id) && (!router || router.isAvailable(m.id)))
    .filter((m) => (budget <= 0 ? !m.requiresPaidBudget : true))
    .map((m) => ({
      ...m,
      priority: m.priority + (preferred.has(m.id.toLowerCase()) ? 25 : 0),
    }))
    .sort((a, b) => b.priority - a.priority);
}

export function motorWeightByName(nameOrId: string): number {
  const s = String(nameOrId || '').toLowerCase();
  // Primero LTX-2.3: hasta 10 s en una toma (Wan se queda en 5 s y habría que ralentizar o repetir el clip).
  if (s.includes('ltx-2.3')) return 105;
  // Comunitario y sin comprobar: justo detrás de Wan 2.2, y delante de LTX 0.9.8 (que en la prueba real ignoró al protagonista).
  if (s.includes('lightning')) return 90;
  if (s.includes('wan')) return 100;
  if (s.includes('hunyuan')) return 95;
  if (s.includes('ltx')) return 85;
  if (s.includes('cogvideo')) return 80;
  if (s.includes('kling') || s.includes('veo') || s.includes('runway') || s.includes('luma')) return 78;
  if (s.includes('fal')) return 75;
  if (s.includes('replicate')) return 70;
  if (s.includes('comfy')) return 65;
  if (s.includes('remote_gpu') || s.includes('gpu')) return 60;
  if (s.includes('stickman')) return 55;
  return 30;
}

export function isQuotaOrZeroGpuError(errMsg: string): boolean {
  const m = String(errMsg || '').toLowerCase();
  return /cuota|quota|zerogpu|gpu gratuita|agotad|rate limit|429|no detail|sin detalle|exceeded/.test(m);
}

export function classifyUnifiedSceneRole(sceneIndex: number, text: string, totalScenes: number): UnifiedSceneRole {
  const clean = String(text || '').toLowerCase();
  const isExplanatory = /\b(paso|pasos|por que|por qué|como|cómo|ejemplo|explic|dato|regla|error|clave|tip|consejo|resumen|formula|fórmula|proceso|ciclo)\b/.test(clean);
  if (sceneIndex === 0 || sceneIndex === totalScenes - 1) {
    return 'hook_impact';
  }
  if (isExplanatory || sceneIndex % 3 === 1) {
    return 'explanatory_stickman';
  }
  return 'context_support';
}