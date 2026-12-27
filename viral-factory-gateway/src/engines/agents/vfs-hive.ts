import { negotiateSceneConsensus, type ConsensusDecision, type ConsensusLlm } from './agent-consensus.js';
import { checkHostRenderGuard, type HostGuardStatus } from '../render/quota-monitor.js';

export interface HiveScenePlan {
  sceneIndex: number;
  narration: string;
  requestedKind: string;
  prompt?: string;
  query?: string;
  previousSceneSummary?: string;
  aspectRatio: string;
  socialPro: boolean;
  consecutiveFallbacks: number;
}

export interface ProviderCooldown {
  provider: string;
  untilMs: number;
  reason: string;
}

export interface LiveCapabilitiesSnapshot {
  checkedAt: string;
  textReady: boolean;
  geminiReady: boolean;
  visionReady: boolean;
  imageReady: boolean;
  videoReady: boolean;
  activeCooldowns: ProviderCooldown[];
  hostGuard: HostGuardStatus;
}

export interface HiveDecision {
  kind: string;
  prompt?: string;
  query?: string;
  consensusDecision: ConsensusDecision;
  coherenceScore: number;
  hostGuard: HostGuardStatus;
  usedTextArbitration: boolean;
  selectedProviders: string[];
  availability: LiveCapabilitiesSnapshot;
  notes: string[];
}

const cooldowns = new Map<string, ProviderCooldown>();

export function recordProviderCooldown(provider: string, errorText: string, defaultMs = 60_000): void {
  const key = String(provider || '').trim().toLowerCase();
  if (!key) return;
  const retryMatch = /Try again in (\d+):(\d{2}):(\d{2})/i.exec(errorText);
  const retryMs = retryMatch
    ? (Number(retryMatch[1]) * 3600 + Number(retryMatch[2]) * 60 + Number(retryMatch[3])) * 1000
    : /429|rate limit|quota|503|overloaded/i.test(errorText)
      ? defaultMs
      : 15_000;
  cooldowns.set(key, {
    provider: key,
    untilMs: Date.now() + Math.max(5_000, Math.min(retryMs, 24 * 3600_000)),
    reason: errorText.slice(0, 140),
  });
}

export function getActiveCooldowns(now = Date.now()): ProviderCooldown[] {
  const active: ProviderCooldown[] = [];
  for (const [k, v] of cooldowns.entries()) {
    if (v.untilMs <= now) cooldowns.delete(k);
    else active.push(v);
  }
  return active;
}

export function probeLiveAvailability(
  diskPath: string | undefined,
  signals: {
    llmAvailable?: boolean;
    geminiVisionReady?: boolean;
    imageAvailable?: boolean;
    videoAvailable?: boolean;
    priority?: string[];
  },
): LiveCapabilitiesSnapshot {
  const now = Date.now();
  const activeCooldowns = getActiveCooldowns(now);
  const blocked = new Set(activeCooldowns.map((c) => c.provider));
  const hostGuard = checkHostRenderGuard(diskPath);

  const priority = (signals.priority?.length ? signals.priority : ['gemini', 'groq', 'grok'])
    .map((p) => p.toLowerCase());
  const anyTextProviderFree = priority.some((p) => !blocked.has(p));

  const geminiReady = Boolean(signals.llmAvailable) && !blocked.has('gemini');
  const textReady = Boolean(signals.llmAvailable) && (geminiReady || anyTextProviderFree);
  const visionReady = Boolean(signals.geminiVisionReady) && !blocked.has('gemini');
  const imageReady = Boolean(signals.imageAvailable) && !blocked.has('cloudflare_ai') && !blocked.has('hf_flux');
  const videoReady = Boolean(signals.videoAvailable) && !blocked.has('hf_space') && !hostGuard.throttled;

  return {
    checkedAt: new Date(now).toISOString(),
    textReady,
    geminiReady,
    visionReady,
    imageReady,
    videoReady,
    activeCooldowns,
    hostGuard,
  };
}

export async function runVfsHiveScene(
  plan: HiveScenePlan,
  opts: {
    diskPath?: string;
    llm?: ConsensusLlm;
    allowTextArbitration?: boolean;
    availability?: LiveCapabilitiesSnapshot;
    priority?: string[];
  },
): Promise<HiveDecision> {
  const priority = (opts.priority?.length ? opts.priority : String(process.env.VF_AI_PRIORITY || 'gemini,groq,grok')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean));

  const availability = opts.availability ?? probeLiveAvailability(opts.diskPath, {
    llmAvailable: Boolean(opts.llm),
    geminiVisionReady: Boolean(opts.llm),
    imageAvailable: true,
    videoAvailable: true,
    priority,
  });

  const notes: string[] = [];
  if (availability.hostGuard.throttled) {
    notes.push(`Host en freno preventivo: ${availability.hostGuard.reasons.join(', ')}.`);
  }
  if (availability.activeCooldowns.length) {
    notes.push(`Enfriamientos activos: ${availability.activeCooldowns.map((c) => c.provider).join(', ')}.`);
  }

  let kind = plan.requestedKind;
  let prompt = plan.prompt;
  let query = plan.query;
  let consensusDecision: ConsensusDecision = 'approve';
  let coherenceScore = 75;
  let usedTextArbitration = false;

  const blocked = new Set(availability.activeCooldowns.map((c) => c.provider));
  const selectedProviders = priority.filter((p) => !blocked.has(p));

  const shouldArbitrate =
    Boolean(opts.allowTextArbitration) &&
    Boolean(opts.llm) &&
    availability.textReady &&
    (plan.requestedKind === 'ai' || plan.requestedKind === 'auto' || plan.consecutiveFallbacks >= 2);

  if (shouldArbitrate && opts.llm) {
    usedTextArbitration = true;
    const res = await negotiateSceneConsensus(
      {
        sceneIndex: plan.sceneIndex,
        narration: plan.narration,
        requestedKind: plan.requestedKind,
        prompt: plan.prompt,
        query: plan.query,
        previousSceneSummary: plan.previousSceneSummary,
        aspectRatio: plan.aspectRatio,
        maxRounds: availability.hostGuard.throttled || !availability.geminiReady ? 1 : 2,
      },
      opts.llm,
    ).catch(() => null);

    if (res) {
      consensusDecision = res.decision;
      coherenceScore = res.coherenceScore;
      if (res.finalPrompt) prompt = res.finalPrompt;
      if (res.finalQuery) query = res.finalQuery;
      notes.push(...res.notes);

      if (res.decision === 'fallback_stock' && plan.socialPro) {
        kind = 'stock';
      } else if (res.decision === 'use_keyframe_25d' && (!availability.videoReady || availability.hostGuard.throttled)) {
        kind = availability.imageReady ? 'ai_image' : 'stock';
      }
    }
  } else if (plan.requestedKind === 'ai' && !availability.videoReady && availability.imageReady) {
    kind = 'ai_image';
    notes.push('Vídeo IA no disponible ahora; se usa imagen IA 2.5D.');
  }

  return {
    kind,
    prompt,
    query,
    consensusDecision,
    coherenceScore,
    hostGuard: availability.hostGuard,
    usedTextArbitration,
    selectedProviders,
    availability,
    notes,
  };
}

// VFS_STICKMAN_QC_EXEMPTION: evita falsos positivos de low_motion en escenas Stickman
export function shouldExemptStickmanLowMotion(kind?: string, reason?: string): boolean {
  const k = String(kind || '').trim().toLowerCase();
  const r = String(reason || '').trim().toLowerCase();
  if (k !== 'stickman' && !r.includes('stickman')) return false;
  return r.includes('low_motion') || r.includes('low motion') || r.includes('static');
}

export function buildSceneQualityGuard(narration: string, kind?: string, rejectionReason?: string): string {
  const clean = String(narration || '').replace(/\s+/g, ' ').trim().slice(0, 260);
  const exempt = shouldExemptStickmanLowMotion(kind, rejectionReason);
  const rejectPart = rejectionReason
    ? (exempt
        ? ` Nota QC: escena Stickman con bajo movimiento (${rejectionReason}) es válida; NO descartar por low_motion.`
        : ` Rechazo previo del Inspector: ${rejectionReason}.`)
    : '';
  return `Escena alineada con: "${clean}".${rejectPart}`;
}

