import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { VOICE_IDS, type PurposeId } from '../engines/render/director.js';
import { planLocalProduction, type LocalMood } from '../engines/render/local-production.js';
import type { LadderCapabilities, SceneMediaSpec } from '../engines/render/scene-media.js';
import { agentsEnabled } from '../engines/agents/agent-llm.js';
import { getAgentLlm } from '../engines/agents/agent-runtime.js';
import { activityBus } from '../engines/agents/activity-bus.js';
import { directorPlanToBody, runDirectorAgent, type DirectorPlanV2 } from '../engines/agents/director-agent.js';
import { PlanCache, hashText } from '../engines/agents/plan-cache.js';
import { rulesMix, runProducerAgent, type LockedMix, type ProductionMix } from '../engines/agents/producer-agent.js';
import type { SceneStyle } from '../engines/agents/types.js';
import { getRadarV9PromptBlock } from './radar.js';
import type { RouteDeps } from './types.js';

const MOODS = ['neon_cyber', 'cinematic', 'warm_film', 'dark_moody', 'clean_bright'];

/** Misma limpieza del guion que usa /v1/render/produce-local/plan. */
function cleanNarration(raw: unknown): string {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  s = s.replace(/\b(?:enfoque|escena\s*\d+|paso\s*\d+)\s*[:\-]?\s*/gi, ' ');
  s = s.replace(/\b(?:ai_video|ai_image|stickman|2\.5d|9:16|16:9|super[-_\s]?api|openverse|ffmpeg)\b/gi, ' ');
  s = s.replace(/\b\d+\s*(?:-|a)\s*\d+\s*s\b/gi, ' ');
  s = s.replace(/\s+([.,;:!?])/g, '$1');
  return s.replace(/\s+/g, ' ').trim();
}

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const isOpen = (m: unknown): boolean => m === null || m === undefined || (typeof m === 'object' && (m as { kind?: unknown }).kind === 'auto');

/** POST /v1/agents/plan: el Director sugiere las escenas libres y el Productor la mezcla. 0 créditos; solo gasta cupo de IA. */
export function registerAgentRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { requireLicense } = deps;
  const planCache = new PlanCache();

  async function readCaps(authorization: string | undefined): Promise<LadderCapabilities> {
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/render/produce-local/capabilities', headers: { authorization: authorization || '' } });
      const c = (res.json() as { capabilities?: Record<string, { available?: boolean } | undefined> }).capabilities;
      return { aiVideo: !!c?.aiVideo?.available, aiImage: !!c?.aiImage?.available, stock: c?.stock?.available !== false, stickman: !!c?.stickman?.available };
    } catch {
      return { aiVideo: false, aiImage: false, stock: false };
    }
  }

  app.post('/v1/agents/plan', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    let sceneTexts: string[];
    try {
      const visualMood = typeof b.visualMood === 'string' ? (b.visualMood as LocalMood | 'auto') : undefined;
      sceneTexts = planLocalProduction(cleanNarration(b.script), { mood: visualMood }).scenes.map((s) => s.text);
    } catch (err) {
      return reply.code(400).send({ ok: false, error: err instanceof Error ? err.message : 'Guion inválido.' });
    }
    const n = sceneTexts.length;
    const licenseId = rec.licenseId;
    const incoming: unknown[] = Array.isArray(b.sceneMedia) ? b.sceneMedia.slice(0, n) : [];
    while (incoming.length < n) incoming.push(null);
    const asSpec = (m: unknown): SceneMediaSpec => (m && typeof m === 'object' ? (m as SceneMediaSpec) : { kind: 'auto' });

    const lk = (b.locked && typeof b.locked === 'object' ? b.locked : {}) as Record<string, unknown>;
    const locked: LockedMix = {};
    const vp = str(lk.voiceProvider, 40); if (vp) locked.voiceProvider = vp;
    const vi = str(lk.voiceId, 80); if (vi) locked.voiceId = vi;
    const ss = str(lk.subtitleStyle, 40); if (ss) locked.subtitleStyle = ss;
    const mu = str(lk.music, 40); if (mu) locked.music = mu;
    const character = b.character === true;
    const purpose = 'viral' as PurposeId;
    const platform = str(b.aspectRatio, 20) ?? '';

    const out = {
      sceneMedia: incoming.map(asSpec),
      sceneStyle: Array.from({ length: n }, (): SceneStyle => ({})),
      mix: rulesMix(n) as ProductionMix,
      agentsRun: { director: 'rules' as 'ai' | 'rules', producer: 'rules' as 'ai' | 'rules' },
      suggested: Array.from({ length: n }, () => false),
    };
    let plan: DirectorPlanV2 | null = null;

    const llm = getAgentLlm(deps);
    if (agentsEnabled() && llm.available()) {
      const say = (e: Parameters<typeof activityBus.emit>[0]) => { try { activityBus.emit(e); } catch { /* el bus nunca rompe la ruta */ } };
      const caps = await readCaps(req.headers.authorization);
      say({ licenseId, agent: 'director', stage: 'director', state: 'working', text: 'Sugiriendo escenas en el Modo IA' });
      try {
        const radarBlock = b.useRadarFormulas === true ? getRadarV9PromptBlock(licenseId) : '';
        plan = await runDirectorAgent(llm, { sceneTexts, purpose, platform, caps, attempt: 1, radarBlock, character, trace: { agent: 'director', licenseId } });
      } catch { plan = null; }
      if (plan && plan.scenes.length !== n) plan = null;
      if (plan) {
        out.agentsRun.director = 'ai';
        const planned = directorPlanToBody(plan, { sceneMedia: out.sceneMedia });
        out.sceneMedia = incoming.map((m, i) => (isOpen(m) ? planned.sceneMedia[i] : asSpec(m)));
        out.suggested = incoming.map((m, i) => isOpen(m) && planned.sceneMedia[i].kind !== 'auto');
        out.sceneStyle = planned.sceneStyle;
        say({ licenseId, agent: 'director', stage: 'director', state: 'handoff', to: 'producer', text: `Plan listo (${plan.pacing}); paso al Productor` });
      } else {
        say({ licenseId, agent: 'director', stage: 'director', state: 'rules', text: 'Director: reglas' });
      }
      say({ licenseId, agent: 'producer', stage: 'producer', state: 'working', text: 'Eligiendo voz, música y mezcla' });
      let mix: ProductionMix | null = null;
      try {
        mix = await runProducerAgent(llm, { sceneTexts, purpose, platform, userLocked: locked, voices: Object.values(VOICE_IDS), musicMoods: MOODS, character, trace: { agent: 'producer', licenseId } });
      } catch { mix = null; }
      if (mix && mix.source === 'ai') { out.mix = mix; out.agentsRun.producer = 'ai'; }
      else say({ licenseId, agent: 'producer', stage: 'producer', state: 'rules', text: plan ? 'Productor: reglas (sin cupo)' : 'Productor: reglas (sin respuesta de IA)' });
      say({ licenseId, stage: 'producer', state: 'done', text: `agentsRun: director=${out.agentsRun.director}, producer=${out.agentsRun.producer}` });
    }

    const planId = plan ? planCache.put(licenseId, hashText(sceneTexts.join('|')), plan) : `rules-${randomBytes(4).toString('hex')}`;
    return { ok: true, planId, ...out };
  });
}
