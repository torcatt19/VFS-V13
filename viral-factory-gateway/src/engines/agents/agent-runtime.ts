import type { RouteDeps } from '../../routes/types.js';
import { CloudflareTextGenerator } from '../render/text-gen-cloudflare.js';
import { STRATEGIES, VOICE_IDS, type Brief, type DirectorInput } from '../render/director.js';
import { loadCharacterStory } from '../render/character-story.js';
import type { LadderCapabilities, SceneMediaSpec } from '../render/scene-media.js';
import { agentsEnabled, createAgentLlm } from './agent-llm.js';
import { createMosaic } from './media-probe.js';
import { isSolemnStory } from '../render/story-tone.js';
import { activityBus } from './activity-bus.js';
import { directorPlanToBody, runDirectorAgent, type DirectorPlanV2 } from './director-agent.js';
import type { AgentRemixContext } from '../media/source-remix.js';
import { runProducerAgent, type LockedMix, type ProductionMix } from './producer-agent.js';
import type { AgentLlm, AgentTrace, SceneStyle } from './types.js';

const cache = new WeakMap<object, AgentLlm>();
let override: AgentLlm | null = null;

/** Cliente de IA de los agentes (memoizado por contexto). Sin credenciales devuelve uno que responde null (= reglas). */
export function getAgentLlm(deps: RouteDeps, textGen?: CloudflareTextGenerator | null): AgentLlm {
  if (override) return override;
  let llm = cache.get(deps.ctx);
  if (!llm) {
    llm = createAgentLlm({ textGen: (textGen === undefined ? CloudflareTextGenerator.fromConfig(deps.ctx.config.cloudflareAi) : textGen) ?? undefined, router: deps.ctx.aiEngine, mosaic: createMosaic(deps.ctx.config.ffmpegBin) });
    cache.set(deps.ctx, llm);
  }
  return llm;
}

/** Solo para tests: sustituye el cliente (null = restaurar). */
export function setAgentLlmForTests(llm: AgentLlm | null): void {
  override = llm;
}

// ---------------------------------------------------------------------------------------------------------------------
// Orquestación de los agentes en el flujo del director (modo fácil). Solo AÑADE campos al body; sin IA no cambia nada.
// ---------------------------------------------------------------------------------------------------------------------

export type AgentsRun = { director: 'ai' | 'rules'; producer: 'ai' | 'rules' };
type Body = Record<string, unknown> & { sceneMedia: Brief['body']['sceneMedia']; character?: { id: string; mode: string } };

const MOODS = ['neon_cyber', 'cinematic', 'warm_film', 'dark_moody', 'clean_bright'];
const SUBTITLES = ['hormozi', 'minimalist', 'gaming', 'cinema'];
const DEFAULT_ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_DEFAULT_VOICE_ID || 'ZDVxIpoLEbnrGgDlyJil';
const VOICE_PROVIDERS = ['elevenlabs', 'auto', 'edge_tts', 'local_windows', 'gemini', 'openai'];

/** Clave de las rutas que permite este intento: si cambia, un plan guardado ya no sirve. */
export function routeKeyFor(rawCaps: LadderCapabilities, attempt: number): string {
  const s = STRATEGIES[Math.min(Math.max(Math.floor(attempt) || 1, 1), STRATEGIES.length) - 1];
  return [rawCaps.aiVideo && s.useAi, rawCaps.aiImage && s.useAi, rawCaps.stock && s.useStock].map((b) => (b ? 1 : 0)).join('') + (rawCaps.blender ? 'B' : '');
}

/** Lo que la persona fijó explícitamente (el Productor no puede cambiarlo). */
export function lockedFromInput(input: DirectorInput, body: { music?: unknown } | Record<string, unknown>): LockedMix {
  const locked: LockedMix = {};
  if (input.voice === 'femenina' || input.voice === 'masculina') locked.voiceId = VOICE_IDS[input.voice];
  const charStory = input.character?.id ? loadCharacterStory(input.character.id) : null;
  if (!locked.voiceId && charStory?.storyCatalog?.defaultVoiceId) locked.voiceId = charStory.storyCatalog.defaultVoiceId;
  if (input.subtitleStyle && input.subtitleStyle !== 'auto') locked.subtitleStyle = input.subtitleStyle;
  if (input.withMusic === false || body.music === 'none') locked.music = 'none';
  return locked;
}

/** Aplica la mezcla del Productor SOLO donde la persona no fijó nada. */
export function applyProducerMix(body: Body, mix: ProductionMix, input: DirectorInput): Body {
  const out: Body = { ...body };
  const voiceOn = out.voiceProvider !== 'none';
  if (voiceOn && !(input.voice === 'femenina' || input.voice === 'masculina')) {
    if (mix.voiceId) {
      out.voiceId = mix.voiceId;
      if (mix.voiceProvider && VOICE_PROVIDERS.includes(mix.voiceProvider)) out.voiceProvider = mix.voiceProvider;
    }
  }
  if (voiceOn && mix.voiceRate !== undefined) out.voiceRate = mix.voiceRate;
  if (!input.subtitleStyle || input.subtitleStyle === 'auto') {
    if (mix.subtitleStyle && SUBTITLES.includes(mix.subtitleStyle)) out.subtitleStyle = mix.subtitleStyle;
  }
  const musicOn = out.music !== 'none';
  if (musicOn) {
    // La pista se elige con musicMood (campo propio): visualMood, que tiñe las imágenes, no se toca.
    if (mix.music && MOODS.includes(mix.music)) out.musicMood = mix.music;
    if (mix.musicVolume !== undefined) out.musicVolume = mix.musicVolume;
  }
  out.audioMix = { ...mix.audioMix };
  const n = out.sceneMedia.length;
  const style: SceneStyle[] = Array.isArray(out.sceneStyle) ? [...(out.sceneStyle as SceneStyle[])] : [];
  for (let i = 0; i < n; i++) style[i] = { ...(style[i] ?? {}), ...(mix.sfxByScene[i] ? { sfx: mix.sfxByScene[i] } : {}) };
  out.sceneStyle = style;
  // En una historia de tono serio se deja «auto»: produce-local lo omite, y una posición fija lo haría salir.
  if (mix.characterMode && out.character && input.character && input.character.mode === 'auto' && !isSolemnStory(input.text)) {
    out.character = { ...out.character, mode: mix.characterMode };
  }
  return out;
}

export interface AgentsOutcome {
  body: Brief['body'];
  plan: DirectorPlanV2 | null;
  routeKey: string;
  agentsRun: AgentsRun;
  notes: { director?: string; productor?: string };
  /** undefined = el Productor no se llamó; null = se llamó y cayó a reglas. */
  mix?: ProductionMix | null;
}

export async function runAgents(a: {
  llm: AgentLlm; licenseId: string; input: DirectorInput; brief: Brief; rawCaps: LadderCapabilities; attempt: number;
  radarBlock: string; cachedPlan?: DirectorPlanV2 | null;
  /** Clips reales opcionales de Video Remix disponibles para el Director. */
  remixContext?: AgentRemixContext | null;
  /** Mezcla ya decidida en un intento anterior (null = ya cayó a reglas): no se vuelve a llamar al Productor. */
  cachedMix?: ProductionMix | null;
  /** Reintento dirigido sin plan guardado: no se vuelve a llamar al Director. */
  skipDirector?: boolean;
}): Promise<AgentsOutcome> {
  const { llm, licenseId, input, brief, rawCaps, attempt } = a;
  const routeKey = routeKeyFor(rawCaps, attempt);
  const agentsRun: AgentsRun = { director: 'rules', producer: 'rules' };
  const notes: AgentsOutcome['notes'] = {};
  if (!agentsEnabled() || !llm.available()) return { body: brief.body, plan: null, routeKey, agentsRun, notes };

  const n = brief.sceneTexts.length;
  const trace = (agent: AgentTrace['agent']): AgentTrace => ({ agent, licenseId });
  const say = (e: Parameters<typeof activityBus.emit>[0]) => { try { activityBus.emit(e); } catch { /* el bus nunca rompe la producción */ } };
  let body = brief.body as Body;

  say({ licenseId, stage: 'script', text: `Producción iniciada: ${n} escenas` });

  // Director
  let plan: DirectorPlanV2 | null = a.cachedPlan && a.cachedPlan.scenes.length === n ? a.cachedPlan : null;
  // Intento 3 (sin IA ni archivo): solo tarjetas; no vale la pena gastar una llamada del Director.
  const textOnly = routeKey === '000' || a.skipDirector === true;
  if (!plan && !textOnly) {
    say({ licenseId, agent: 'director', stage: 'director', state: 'working', text: 'Planificando cada escena' });
    try {
      plan = await runDirectorAgent(llm, { sceneTexts: brief.sceneTexts, purpose: input.purpose, platform: String(input.platform ?? ''), caps: rawCaps, attempt, radarBlock: a.radarBlock, direction: input.studio?.direction, character: !!input.character, trace: trace('director'), remixBlock: a.remixContext?.promptBlock, remixClips: a.remixContext?.clips });
    } catch { plan = null; }
    if (plan && plan.scenes.length !== n) plan = null;
  }
  if (plan) {
    agentsRun.director = 'ai';
    const planned = directorPlanToBody(plan, { sceneMedia: body.sceneMedia as SceneMediaSpec[] }, brief.sceneTexts);
    const overrides = Array.isArray(input.sceneOverrides) && input.sceneOverrides.length === n ? input.sceneOverrides : undefined;
    const sceneMedia = planned.sceneMedia.map((m, i) => (overrides?.[i] ? { ...overrides[i] } : m)) as Body['sceneMedia'];
    body = { ...body, sceneMedia, sceneStyle: planned.sceneStyle };
    const remixAvail = a.remixContext?.clips.length ?? 0;
    const remixUsed = plan.scenes.filter((sc) => Boolean(sc.remixClipUrl)).length;
    const remixSuffix = remixAvail > 0 ? (remixUsed > 0 ? ` Remix: reutilizó ${remixUsed} de ${remixAvail} clips reales.` : ` Remix: evaluó ${remixAvail} clips y eligió otras rutas.`) : '';
    notes.director = `Plan por IA${plan.meta ? ` (${plan.meta.provider})` : ''}: ${plan.style ? `estilo «${plan.style.slice(0, 80)}», ` : ''}ritmo ${plan.pacing}, ${n} escenas planificadas.${remixSuffix}`;
    say({ licenseId, agent: 'director', stage: 'director', state: 'handoff', to: 'producer', text: `Plan listo (${plan.pacing})${remixAvail > 0 ? ` · Remix ${remixUsed}/${remixAvail}` : ''}; paso al Productor` });
  } else {
    say({ licenseId, agent: 'director', stage: 'director', state: 'rules', text: 'Director: reglas' });
  }

  // Productor
  say({ licenseId, agent: 'producer', stage: 'producer', state: 'working', text: 'Eligiendo voz, música y mezcla' });
  let mix: ProductionMix | null = null;
  const reuseMix = a.cachedMix !== undefined;
  if (reuseMix) mix = a.cachedMix ?? null;
  else try {
    mix = await runProducerAgent(llm, { sceneTexts: brief.sceneTexts, purpose: input.purpose, platform: String(input.platform ?? ''), userLocked: lockedFromInput(input, body), voices: Object.values(VOICE_IDS), musicMoods: MOODS, character: !!input.character, trace: trace('producer') });
  } catch { mix = null; }
  if (mix && mix.source === 'ai') {
    agentsRun.producer = 'ai';
    body = applyProducerMix(body, mix, input);
    notes.productor = `Mezcla por IA${mix.meta ? ` (${mix.meta.provider})` : ''}: subtítulos ${String((body as Body).subtitleStyle)}, música ${mix.music ?? 'automática'}, volumen de música ${mix.musicVolume ?? 0.16}, sonoridad ${mix.audioMix.loudnessTarget} LUFS, efectos por escena.`;
  } else {
    notes.productor = 'Productor: reglas (sin respuesta de IA).';
    say({ licenseId, agent: 'producer', stage: 'producer', state: 'rules', text: 'Productor: reglas (sin respuesta de IA)' });
  }
  say({ licenseId, stage: 'producer', state: 'done', text: `agentsRun: director=${agentsRun.director}, producer=${agentsRun.producer}` });
  return { body: body as Brief['body'], plan, routeKey, agentsRun, notes, mix };
}


