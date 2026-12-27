// Vía fácil: el usuario da texto + para qué es + dónde lo publica; el director decide todo lo demás y reintenta con rutas
// más seguras si algo falla. Reutiliza POST /v1/render/produce-local (mismo trabajo, mismo estado, mismos créditos y reembolsos).
import { spawnSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { redactSecrets } from '../core/security.js';
import { buildBrief, parseStudioChoices, studioBody, MAX_ATTEMPTS, PLATFORMS, PURPOSES, routeNames, STRATEGIES, type DirectorInput } from '../engines/render/director.js';
import { isMontageTimeout } from '../engines/render/ffmpeg-run.js';
import { normalizeSceneMedia } from '../engines/render/scene-media.js';
import type { LadderCapabilities, SceneMediaSpec } from '../engines/render/scene-media.js';
import { blenderEnabled, findBlenderBin } from '../engines/render/blender-scenes.js';
import { CloudflareTextGenerator } from '../engines/render/text-gen-cloudflare.js';
import { planStoryboard, type Storyboard } from '../engines/render/storyboard.js';
import { buildStrictPersonaContract, formatCharacterStoryBlock, loadCharacterStory, summarizeCharacterStory } from '../engines/render/character-story.js';
import { auditScript, buildScriptPrompt, buildScriptRepairPrompt, cleanScript, templateScript, validateIdea } from '../engines/render/script-writer.js';
import { purposeById } from '../engines/render/director.js';
import { analyzePastedText, extractDurationSec, wordsForDuration } from '../engines/render/text-intent.js';
import type { RouteDeps } from './types.js';
import { getRadarV9PromptBlock } from './radar.js';
import { agentsEnabled } from '../engines/agents/agent-llm.js';
import { getAgentLlm, routeKeyFor, runAgents } from '../engines/agents/agent-runtime.js';
import { directorPlanToBody, runDirectorAgent, type DirectorPlanV2 } from '../engines/agents/director-agent.js';
import type { ProductionMix } from '../engines/agents/producer-agent.js';
import { hashText, PlanCache } from '../engines/agents/plan-cache.js';
import { applyInspectionFixes, derivePlanFromMedia, effectiveCaps } from '../engines/agents/targeted-fix.js';
import type { InspectionIssue } from '../engines/agents/inspector-agent.js';
import { activityBus } from '../engines/agents/activity-bus.js';
import { briefToScenes, completeVisuals, interpretBrief, parseBriefScenes, validateBriefText } from '../engines/render/video-brief.js';
import { polishScriptCached } from '../engines/render/script-polish-cache.js';
import { buildRemixContextForAgents } from '../engines/media/source-remix.js';

interface Run { licenseId: string; input: DirectorInput; attempt: number; storyboard?: Storyboard; plan?: DirectorPlanV2 | null; planRouteKey?: string; mix?: ProductionMix | null; useRadarFormulas?: boolean; targetedRetries?: number; /** Ya se repitió una vez por un fallo del montaje. */ montageRetried?: boolean }

// sceneOverrides: null = «el Director decide»; un objeto válido sustituye el sceneMedia de esa escena. Lo inválido pasa a null.
const OVERRIDE_KINDS = ['text', 'image', 'video', 'stock', 'ai', 'ai_image', 'stickman', 'blender', 'auto'] as const;
export function parseSceneOverrides(raw: unknown): Pick<DirectorInput, 'sceneOverrides'> {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 15) return {};
  const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const items = raw.map((r): SceneMediaSpec | null => {
    if (!r || typeof r !== 'object') return null;
    const o = r as Record<string, unknown>;
    const kind = OVERRIDE_KINDS.find((k) => k === o.kind);
    if (!kind) return null;
    if (kind === 'blender') {
      const normalized = normalizeSceneMedia([o], 1);
      return normalized.errors.length === 0 && normalized.specs[0]?.kind === 'blender'
        ? normalized.specs[0]
        : null;
    }
    const url = str(o.url, 300);
    if ((kind === 'image' || kind === 'video') && !(url && /^\/v1\/media\/uploads\/[A-Za-z0-9._-]+$/.test(url))) return null;
    const query = str(o.query, 120);
    const prompt = str(o.prompt, 600);
    const variant = Math.max(0, Math.min(5, Math.floor(Number(o.variant)) || 0));
    return { kind, ...(kind === 'image' || kind === 'video' ? { url, ...(kind === 'video' && o.generated === true ? { generated: true } : {}) } : {}), ...(query ? { query } : {}), ...(prompt ? { prompt } : {}), ...(variant > 0 ? { variant } : {}) };
  });
  return items.some((x) => x !== null) ? { sceneOverrides: items } : {};
}

/** Ajustes de la preferencia compartida: solo valores estrictos; lo demás no viaja. */
export function parseSharedPrefFields(b: Record<string, unknown>): Pick<DirectorInput, 'visualMood' | 'withMusic' | 'withVoice' | 'finishPreset'> {
  return {
    ...(['neon_cyber', 'cinematic', 'warm_film', 'dark_moody', 'auto'].includes(String(b.visualMood)) ? { visualMood: b.visualMood as DirectorInput['visualMood'] } : {}),
    ...(typeof b.withMusic === 'boolean' ? { withMusic: b.withMusic } : {}),
    ...(typeof b.withVoice === 'boolean' ? { withVoice: b.withVoice } : {}),
    ...(b.finishPreset === 'social_pro' ? { finishPreset: 'social_pro' as const } : {}),
  };
}

export function registerDirectorRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense } = deps;
  const { jobStore, config } = ctx;
  let textGen: CloudflareTextGenerator | null | undefined;
  const getTextGen = (): CloudflareTextGenerator | null => (textGen === undefined ? (textGen = CloudflareTextGenerator.fromConfig(config.cloudflareAi) ?? null) : textGen);
  const runs = new Map<string, Run>();
  const planCache = new PlanCache();
  const remember = (jobId: string, run: Run) => {
    runs.set(jobId, run);
    if (runs.size > 300) runs.delete(runs.keys().next().value as string);
  };

  // character: solo se acepta { id, mode } válido; «none» o un id vacío significan sin personaje (no se manda la clave).
  const parseCharacter = (raw: unknown): Pick<DirectorInput, 'character'> => {
    const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const id = typeof c.id === 'string' ? c.id.trim().slice(0, 120) : '';
    if (!id || c.mode === 'none') return {};
    const mode = c.mode === 'pause_side' || c.mode === 'walk_across' ? c.mode : 'auto';
    return { character: { id, mode } };
  };

  const parseInput = (raw: unknown): DirectorInput => {
    const b = (raw || {}) as Record<string, unknown>;
    const briefScenes = parseBriefScenes(b.briefScenes);
    return {
      text: String(b.text || ''),
      purpose: String(b.purpose || '') as DirectorInput['purpose'],
      platform: b.platform ? (String(b.platform) as DirectorInput['platform']) : undefined,
      cta: typeof b.cta === 'string' ? b.cta : undefined,
      handle: typeof b.handle === 'string' ? b.handle : undefined,
      voice: b.voice === 'femenina' || b.voice === 'masculina' ? b.voice : 'auto',
      subtitleStyle: ['hormozi', 'minimalist', 'gaming', 'cinema'].includes(String(b.subtitleStyle)) ? (b.subtitleStyle as DirectorInput['subtitleStyle']) : 'auto',
      variants: Array.isArray(b.variants) ? b.variants.slice(0, 15).map((n) => Math.max(0, Math.min(5, Math.floor(Number(n)) || 0))) : undefined,
      videoBudgetUsd: Number(b.videoBudgetUsd) > 0 ? Math.min(50, Number(b.videoBudgetUsd)) : undefined,
      visualStyle: b.visualStyle === 'stickman' ? 'stickman' : 'auto',
      ...parseCharacter(b.character),
      ...parseSceneOverrides(b.sceneOverrides),
      ...(briefScenes.length ? { briefScenes } : {}),
      ...(typeof b.sourceRemixAssetId === 'string' && /^[A-Za-z0-9._-]{3,120}$/.test(b.sourceRemixAssetId.trim()) ? { sourceRemixAssetId: b.sourceRemixAssetId.trim() } : {}),
      ...(typeof b.useRemixClips === 'boolean' ? { useRemixClips: b.useRemixClips } : {}),
      ...parseSharedPrefFields(b),
      ...(parseStudioChoices(b.studio) ? { studio: parseStudioChoices(b.studio) } : {}),
    };
  };

  async function readCaps(authorization: string | undefined): Promise<LadderCapabilities> {
    const blender = blenderEnabled() && Boolean(findBlenderBin());
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/render/produce-local/capabilities', headers: { authorization: authorization || '' } });
      const j = res.json() as { capabilities?: { aiVideo?: { available?: boolean }; aiImage?: { available?: boolean }; stock?: { available?: boolean }; stickman?: { available?: boolean } } };
      const c = j.capabilities;
      return { aiVideo: !!c?.aiVideo?.available, aiImage: !!c?.aiImage?.available, stock: c?.stock?.available !== false, stickman: !!c?.stickman?.available, blender };
    } catch {
      return { aiVideo: false, aiImage: false, stock: false, blender };
    }
  }

  app.get('/v1/director/presets', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    return { ok: true, purposes: PURPOSES.map(({ id, label, hint, defaultPlatform, example, cta }) => ({ id, label, hint, defaultPlatform, example, cta })), platforms: PLATFORMS, maxAttempts: MAX_ATTEMPTS };
  });

  app.post('/v1/director/brief', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    try {
      const screened = await screenText(parseInput(req.body), rec.licenseId);
      if ('error' in screened) return reply.code(422).send({ ok: false, ...screened.error });
      const caps = await readCaps(req.headers.authorization);
      const brief = buildBrief(screened.input, caps, 1);
      // Agentes: el Director propone un plan (se guarda 2 h para que /produce no gaste otra llamada). Sin IA, la respuesta es la de siempre.
      let planFields: { plan?: DirectorPlanV2; planId?: string } = {};
      const llm = getAgentLlm(deps, getTextGen());
      if (agentsEnabled() && llm.available()) {
        try {
          const useRadar = (req.body as { useRadarFormulas?: unknown } | undefined)?.useRadarFormulas === true;
          const remixCtx = buildRemixContextForAgents({ licenseId: rec.licenseId, sourceRemixAssetId: screened.input.sourceRemixAssetId, useRemixClips: screened.input.useRemixClips });
          const plan = await runDirectorAgent(llm, { sceneTexts: brief.sceneTexts, purpose: screened.input.purpose, platform: String(screened.input.platform ?? ''), caps, attempt: 1, radarBlock: (() => {
        const st = screened.input.character?.id ? loadCharacterStory(screened.input.character.id) : null;
        const lock = buildStrictPersonaContract(st);
        if (lock) return lock.promptDirective;
        return [useRadar ? getRadarV9PromptBlock(rec.licenseId) : '', formatCharacterStoryBlock(st)].filter(Boolean).join('\n\n');
      })(), character: !!screened.input.character, trace: { agent: 'director', licenseId: rec.licenseId }, remixBlock: remixCtx?.promptBlock, remixClips: remixCtx?.clips });
          if (plan && plan.scenes.length === brief.sceneTexts.length) planFields = { plan, planId: planCache.put(rec.licenseId, hashText(screened.input.text), plan) };
        } catch { /* sin plan: reglas */ }
      }
      const activeStory = screened.input.character?.id ? loadCharacterStory(screened.input.character.id) : null;
      return { ok: true, characterStory: summarizeCharacterStory(activeStory), ...planFields, sceneTexts: brief.sceneTexts, sceneDurations: brief.plan.scenes.map((s) => s.durationSec), scenes: brief.plan.scenes.length, totalDurationSec: brief.plan.totalDurationSec, aspectRatio: brief.aspectRatio, routes: brief.routes, agents: brief.agents, upgrades: brief.upgrades };
    } catch (err) {
      return reply.code(400).send({ ok: false, error: err instanceof Error ? err.message : 'Texto inválido.' });
    }
  });

  /**
   * v14.2: lo pegado en «Tengo el texto» puede ser una ORDEN («Hazme un vídeo de 30 s sobre…»), no lo que se dice.
   * Instrucciones puras → 422 con la idea para escribir el guion (no se narra nada). Mezcla → se quitan las órdenes.
   */
  async function screenText(input: DirectorInput, licenseId: string): Promise<{ input: DirectorInput; removed: string[] } | { error: { code: 'LOOKS_LIKE_INSTRUCTIONS'; error: string; idea?: string; targetDurationSec?: number; instructions: string[] } }> {
    if (input.briefScenes?.length) {
      const briefScenes = await completeVisuals(getAgentLlm(deps, getTextGen()), input.briefScenes, { agent: 'director', licenseId });
      const { lost: _lost, ...plan } = briefToScenes(briefScenes);
      return { input: { ...input, briefScenes, ...plan }, removed: [] };
    }
    const intent = analyzePastedText(input.text);
    if (intent.kind === 'instructions') {
      return { error: { code: 'LOOKS_LIKE_INSTRUCTIONS', error: 'Lo que pegaste parecen instrucciones para hacer el vídeo, no el texto que se va a decir. No lo leeré en voz alta: usa «Solo tengo una idea» y escribo el guion por ti.', ...(intent.idea ? { idea: intent.idea } : {}), ...(intent.targetDurationSec ? { targetDurationSec: intent.targetDurationSec } : {}), instructions: intent.instructions.slice(0, 8) } };
    }
    if (intent.kind === 'mixed') {
      // Mezcla + IA disponible: la narración se pule (una llamada, guardada por texto para que los reintentos no cambien el guion).
      const llm = getAgentLlm(deps, getTextGen());
      if (agentsEnabled() && llm.available()) {
        const res = await polishScriptCached(llm, licenseId, input.text, { purpose: String(input.purpose), targetSec: intent.targetDurationSec, social: input.finishPreset === 'social_pro', trace: { agent: 'director', licenseId } });
        const pol = res.blocked || !res.narration ? { narration: intent.narration, removed: intent.instructions } : { narration: res.narration, removed: [...new Set([...intent.instructions, ...res.removed])] };
        return { input: { ...input, text: pol.narration }, removed: pol.removed };
      }
      return { input: { ...input, text: intent.narration }, removed: intent.instructions };
    }
    return { input, removed: [] };
  }

  /** Guarda el conteo de reintentos dirigidos en job.result (relee el trabajo justo antes, como hace agents.ts con la inspección). */
  function setJobTargetedRetries(jobId: string, count: number): void {
    const fresh = jobStore.get(jobId);
    if (!fresh) return;
    const r = (fresh.result && typeof fresh.result === 'object' ? fresh.result : {}) as Record<string, unknown>;
    jobStore.update(jobId, { result: { ...r, targetedRetries: count } });
  }

  async function launch(req: Parameters<typeof requireLicense>[0], reply: Parameters<typeof requireLicense>[1], licenseId: string, input: DirectorInput, attempt: number, previousError?: string, previous?: Run, planId?: string, useRadarFormulas = false, targeted?: InspectionIssue[], targetedCount?: number) {
    const screened = await screenText(input, licenseId);
    if ('error' in screened) return reply.code(422).send({ ok: false, ...screened.error, attempt });
    input = screened.input;
    // Las imágenes las fijó la persona: al corregir una escena no se cambia lo pedido, se busca otra toma de lo mismo.
    if (targeted && input.briefScenes && input.sceneOverrides) {
      const bad = new Set(targeted.map((it) => it.scene));
      input = { ...input, sceneOverrides: input.sceneOverrides.map((m, i) => (m && bad.has(i) && m.kind !== 'text' ? { ...m, variant: Math.min(5, (m.variant ?? 0) + 2) } : m)) };
    }
    let brief: ReturnType<typeof buildBrief>;
    let caps: LadderCapabilities;
    try {
      caps = await readCaps(req.headers.authorization);
      const first = buildBrief(input, caps, attempt); // solo para conocer las frases de cada escena
      // El plan visual se calcula una vez por vídeo y se reutiliza en los reintentos (no gasta cupo de IA de texto otra vez).
      const storyboard = previous?.storyboard && previous.storyboard.shots.length >= first.sceneTexts.length
        ? previous.storyboard
        : await planStoryboard(getTextGen(), first.sceneTexts, String(input.purpose));
      brief = buildBrief(input, caps, attempt, storyboard);
    } catch (err) {
      return reply.code(400).send({ ok: false, error: err instanceof Error ? err.message : 'Texto inválido.' });
    }
    // Agentes (Director + Productor): solo añaden campos al body; si no hay IA o fallan, el body queda exactamente como lo dejó buildBrief.
    let outcome: Awaited<ReturnType<typeof runAgents>> | undefined;
    // Reintento dirigido: el plan guardado (si sirve) se corrige con lo que halló el Inspector y se inyecta como plan de la ejecución.
    const effCaps = effectiveCaps(caps, attempt);
    const baseVariants = (brief.body.sceneMedia as Array<{ variant?: number } | null>).map((m) => m?.variant ?? 0);
    let fixedPlan: DirectorPlanV2 | null = null;
    if (targeted) try {
      activityBus.emit({ licenseId, agent: 'inspector', stage: 'fix', state: 'working', text: `Reintento dirigido: corrijo ${targeted.length} ${targeted.length === 1 ? 'problema' : 'problemas'}` });
      activityBus.emit({ licenseId, agent: 'inspector', state: 'handoff', to: 'director', text: 'Paso las correcciones al Director' });
    } catch { /* el bus nunca rompe la ruta */ }
    try {
      const rawKey = routeKeyFor(caps, attempt);
      let cachedPlan = (attempt === 1 && planId ? planCache.get(licenseId, planId, hashText(input.text)) : null)
        ?? (previous?.plan && previous.planRouteKey === rawKey ? previous.plan : null);
      if (targeted && previous?.plan && previous.planRouteKey === rawKey && previous.plan.scenes.length === brief.sceneTexts.length) {
        fixedPlan = applyInspectionFixes(previous.plan, targeted, effCaps, baseVariants);
        cachedPlan = fixedPlan;
      }
      outcome = await runAgents({ llm: getAgentLlm(deps, getTextGen()), licenseId, input, brief, rawCaps: caps, attempt, radarBlock: useRadarFormulas ? getRadarV9PromptBlock(licenseId) : '', cachedPlan, remixContext: buildRemixContextForAgents({ licenseId, sourceRemixAssetId: input.sourceRemixAssetId, useRemixClips: input.useRemixClips }), cachedMix: targeted ? (previous?.mix ?? null) : previous?.mix, skipDirector: !!targeted && !fixedPlan });
      brief = { ...brief, body: outcome.body };
    } catch { outcome = undefined; }
    // Sin plan aplicado (el Director cayó a reglas o no hay IA): se corrige un plan derivado del sceneMedia que se envía.
    if (targeted && !outcome?.plan) {
      const media = brief.body.sceneMedia as Array<SceneMediaSpec | null>;
      const base = derivePlanFromMedia(media);
      const fixed = applyInspectionFixes(base, targeted, effCaps, baseVariants);
      const patched = fixed.scenes.map((sc, i) => (JSON.stringify(sc) === JSON.stringify(base.scenes[i]) ? media[i] : directorPlanToBody(fixed, { sceneMedia: media as SceneMediaSpec[] }).sceneMedia[i]));
      const curStyle = (brief.body as unknown as { sceneStyle?: unknown }).sceneStyle;
      const style = Array.isArray(curStyle) ? [...(curStyle as Array<Record<string, unknown>>)] : undefined;
      if (style) for (const it of targeted) if (it.fix === 'move_character' && style[it.scene]) style[it.scene] = { ...style[it.scene], characterBeat: 'none' };
      brief = { ...brief, body: { ...brief.body, sceneMedia: patched as typeof brief.body.sceneMedia, ...(style ? { sceneStyle: style } : {}) } as typeof brief.body };
    }
    const res = await app.inject({
      method: 'POST',
      url: '/v1/render/produce-local',
      headers: { authorization: req.headers.authorization || '', 'content-type': 'application/json' },
      payload: { ...brief.body, ...studioBody(input.studio, brief.body), ...(input.briefScenes ? { scriptReviewed: true } : {}), ...(!(brief.body as { finishPreset?: unknown }).finishPreset && (brief.aspectRatio === '16:9' || agentsEnabled()) ? { sceneReview: true } : {}), ...(input.videoBudgetUsd && attempt === 1 ? { videoBudgetUsd: input.videoBudgetUsd } : {}), idempotencyKey: `dir_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}_a${attempt}` },
    });
    const out = res.json() as { ok?: boolean; job?: { id: string }; error?: string };
    if (res.statusCode >= 400 || !out.job?.id) {
      return reply.code(res.statusCode >= 400 ? res.statusCode : 502).send({ ok: false, error: out.error || 'No se pudo iniciar la producción.', attempt });
    }
    remember(out.job.id, { licenseId, input, attempt, storyboard: brief.storyboard, plan: outcome?.plan ?? null, planRouteKey: outcome?.routeKey, mix: outcome?.mix, useRadarFormulas, montageRetried: previous?.montageRetried, targetedRetries: targeted ? Math.max(1, targetedCount ?? 0, previous?.targetedRetries ?? 0) : (previous?.targetedRetries ?? 0) });
    // El conteo viaja también en el trabajo nuevo: sobrevive a reinicios y a la expulsión de `runs`.
    if (targeted) setJobTargetedRetries(out.job.id, Math.max(1, targetedCount ?? 0, previous?.targetedRetries ?? 0));
    const targetedNote = targeted ? [{ agent: 'calidad' as const, text: `Reintento dirigido: corrijo solo lo que halló el Inspector (${targeted.length} ${targeted.length === 1 ? 'problema' : 'problemas'}) y conservo el resto del vídeo, la mezcla y la estrategia del intento ${attempt}.` }] : [];
    const cleaned = screened.removed.length ? [{ agent: 'guionista' as const, text: `Quité ${screened.removed.length} ${screened.removed.length === 1 ? 'frase que era una instrucción' : 'frases que eran instrucciones'} para el programa; no se leerán: «${screened.removed.join(' ').slice(0, 160)}».` }] : [];
    // El agente de calidad anuncia qué herramientas del registro usará (solo las disponibles en este PC).
    const smoothTool = ctx.toolRunner.pick('interpolate_video'), upTool = ctx.toolRunner.pick('upscale_image');
    const toolNote = smoothTool || upTool ? [{ agent: 'calidad' as const, text: `Herramientas listas: ${[smoothTool ? `suavizado de clips IA (${smoothTool.name})` : '', upTool ? `ampliación de imágenes IA (${upTool.name})` : ''].filter(Boolean).join(' y ')}. Solo las uso si el clip va a menos de 24 fps o la imagen es pequeña.` }] : [];
    const briefAgents = brief.agents.map((n) => (n.agent === 'director' && outcome?.notes.director ? { ...n, text: `${outcome.notes.director} Si la ruta elegida para una escena falla, paso a la siguiente (${brief.routes.join(' → ')}) sin detener el vídeo.` } : n.agent === 'productor' && outcome?.notes.productor ? { ...n, text: outcome.agentsRun.producer === 'ai' ? `Formato ${brief.aspectRatio === '9:16' ? 'vertical 9:16' : 'horizontal 16:9'}, barra de progreso y llamada a la acción. ${outcome.notes.productor}` : `${n.text} ${outcome.notes.productor}` } : n));
    const agents = [...cleaned, ...targetedNote, ...toolNote, ...(previousError ? [{ agent: 'productor' as const, text: `El intento ${attempt - 1} no salió bien (${previousError.slice(0, 140)}). Cambio a: ${brief.strategy.label}.` }, ...briefAgents] : briefAgents)];
    const agentsRun = outcome?.agentsRun ?? { director: 'rules' as const, producer: 'rules' as const };
    return { ok: true, jobId: out.job.id, attempt, maxAttempts: MAX_ATTEMPTS, storyboard: { source: brief.storyboard.source, model: brief.storyboard.model, style: brief.storyboard.style, subject: brief.storyboard.subject, note: brief.storyboard.note, shots: brief.storyboard.shots.map((x) => x.prompt) }, strategy: brief.strategy.label, sceneTexts: brief.sceneTexts, scenes: brief.plan.scenes.length, totalDurationSec: brief.plan.totalDurationSec, routes: brief.routes, agents, agentsRun, upgrades: brief.upgrades, targeted: !!targeted };
  }

  app.post('/v1/director/produce', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const b = (req.body || {}) as { planId?: unknown; useRadarFormulas?: unknown };
    return launch(req, reply, rec.licenseId, parseInput(req.body), 1, undefined, undefined, typeof b.planId === 'string' ? b.planId.slice(0, 40) : undefined, b.useRadarFormulas === true);
  });

  /**
   * Reintento con una ruta más segura: solo si el trabajo falló o si el control de calidad lo marcó como defectuoso.
   * No depende de la memoria del Gateway: el Studio reenvía lo que pidió (`input`) y el intento (`attempt`); si el Gateway sí
   * recuerda la producción, manda su registro. Así el encadenado sobrevive a un reinicio del Gateway a mitad de producción.
   */
  app.post('/v1/director/retry', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const body = (req.body || {}) as { jobId?: unknown; input?: unknown; attempt?: unknown; useRadarFormulas?: unknown };
    const jobId = String(body.jobId || '');
    const job = jobStore.get(jobId);
    if (!job) return reply.code(404).send({ ok: false, error: 'No encuentro esa producción (¿se borró el historial del Gateway?). Vuelve a crearla.' });
    if (job.licenseId !== rec.licenseId) return reply.code(404).send({ ok: false, error: 'No encuentro esa producción.' });
    const known = runs.get(jobId);
    if (known && known.licenseId !== rec.licenseId) return reply.code(404).send({ ok: false, error: 'No encuentro esa producción.' });
    const clientAttempt = Number.isFinite(Number(body.attempt)) ? Math.floor(Number(body.attempt)) : 0;
    const attempt = known?.attempt ?? clientAttempt;
    const input = known?.input ?? (body.input ? parseInput(body.input) : undefined);
    if (!input || attempt < 1) return reply.code(409).send({ ok: false, error: 'Faltan los datos para reintentar: vuelve a crear el vídeo.' });
    const qcFlags = ((job as { qc?: { flags?: unknown[] } }).qc?.flags ?? (job.result as { qc?: { flags?: unknown[] } } | undefined)?.qc?.flags ?? []) as unknown[];
    const defective = job.status === 'completed' && qcFlags.length > 0;
    // Reintento dirigido: solo con una inspección GUARDADA por el Gateway (la del body no cuenta) que no pasó y trae arreglos aplicables.
    const saved = (job.result as { inspection?: { passed?: unknown; issues?: unknown } } | undefined)?.inspection;
    const issues = saved && saved.passed === false && Array.isArray(saved.issues)
      ? (saved.issues as InspectionIssue[]).filter((it) => it && Number.isInteger(it.scene) && it.scene >= 0 && ['change_route', 'new_prompt', 'bump_variant', 'move_character'].includes(String(it.fix)))
      : [];
    const targeted = job.status === 'completed' && !defective && issues.length > 0;
    if (job.status !== 'failed' && !defective && !targeted) return reply.code(409).send({ ok: false, error: 'Ese vídeo no necesita reintento.' });
    const radar = (body as { useRadarFormulas?: unknown }).useRadarFormulas === true || known?.useRadarFormulas === true;
    if (targeted) {
      const maxT = Math.max(0, Math.floor(Number(process.env.VF_INSPECTOR_MAX_RETRIES ?? 1)) || (process.env.VF_INSPECTOR_MAX_RETRIES === '0' ? 0 : 1));
      const used = Math.max(known?.targetedRetries ?? 0, Number((job.result as { targetedRetries?: unknown } | undefined)?.targetedRetries) || 0);
      if (used >= maxT) return reply.code(409).send({ ok: false, error: 'Ese vídeo ya se corrigió una vez con el reintento dirigido; no lo repito para no gastar créditos. Si no te convence, créalo de nuevo.' });
      // Se reserva antes de lanzar (un doble clic no cuela dos) y se persiste en el trabajo.
      if (known) known.targetedRetries = used + 1;
      setJobTargetedRetries(jobId, used + 1);
      let ok = false;
      try {
        const res = await launch(req, reply, rec.licenseId, input, attempt, undefined, known, undefined, radar, issues, used + 1);
        ok = reply.statusCode < 400;
        return res;
      } finally {
        if (!ok) {
          if (known) known.targetedRetries = used;
          setJobTargetedRetries(jobId, used);
        }
      }
    }
    // Si solo falló el montaje, las escenas estaban bien: se repite con la misma calidad, una vez por vídeo.
    if (job.status === 'failed' && known && !known.montageRetried && isMontageTimeout(String(job.error || ''))) {
      known.montageRetried = true;
      let ok = false;
      try {
        const res = await launch(req, reply, rec.licenseId, input, attempt, undefined, known, undefined, radar);
        ok = reply.statusCode < 400;
        return res;
      } finally { if (!ok) known.montageRetried = false; }
    }
    if (attempt >= STRATEGIES.length) return reply.code(409).send({ ok: false, exhausted: true, error: 'Ya se agotaron las rutas de respaldo.' });
    const why = job.status === 'failed' ? redactSecrets(String(job.error || 'fallo sin detalle')) : 'el control de calidad detectó un clip vacío, negro o congelado';
    return launch(req, reply, rec.licenseId, input, attempt + 1, why, known, undefined, (body as { useRadarFormulas?: unknown }).useRadarFormulas === true || known?.useRadarFormulas === true);
  });

  /** «Qué puede hacer tu equipo hoy»: semáforos en lenguaje llano y qué hacer para activar lo que falta. No cobra ni llama a proveedores. */
  app.get('/v1/director/health', async (req, reply) => {
    if (!requireLicense(req, reply)) return;
    const caps = await readCaps(req.headers.authorization);
    let keyed = { pexels: false, pixabay: false };
    try {
      const res = await app.inject({ method: 'GET', url: '/v1/render/produce-local/capabilities', headers: { authorization: req.headers.authorization || '' } });
      const k = (res.json() as { capabilities?: { stock?: { keyedSources?: { pexels?: boolean; pixabay?: boolean } } } }).capabilities?.stock?.keyedSources;
      keyed = { pexels: !!k?.pexels, pixabay: !!k?.pixabay };
    } catch { /* se queda en false */ }
    const ff = spawnSync(config.ffmpegBin, ['-version'], { timeout: 5000 });
    const ffOk = ff.status === 0;
    type Item = { id: string; label: string; status: 'ok' | 'warn' | 'off'; detail: string; howTo?: string };
    const items: Item[] = [
      ffOk
        ? { id: 'montaje', label: 'Montaje de vídeo (FFmpeg)', status: 'ok', detail: 'Listo: armar escenas, subtítulos y música.' }
        : { id: 'montaje', label: 'Montaje de vídeo (FFmpeg)', status: 'off', detail: 'No encuentro FFmpeg: sin él no se puede crear ningún vídeo.', howTo: 'Revisa FFMPEG_BIN en el .env del Gateway (ruta a ffmpeg.exe).' },
      caps.stock
        ? { id: 'archivo', label: 'Vídeos reales de archivo', status: keyed.pexels || keyed.pixabay ? 'ok' : 'warn', detail: keyed.pexels || keyed.pixabay ? 'Con claves gratuitas de Pexels/Pixabay.' : 'Sin claves: solo fuentes abiertas (necesitan Internet) y con menos variedad.', howTo: keyed.pexels || keyed.pixabay ? undefined : 'Crea claves gratuitas en Pexels y Pixabay y ponlas en el .env (PEXELS_API_KEY, PIXABAY_API_KEY).' }
        : { id: 'archivo', label: 'Vídeos reales de archivo', status: 'off', detail: 'No disponible ahora.', howTo: 'Revisa tu conexión a Internet.' },
      caps.aiImage
        ? { id: 'imagen_ia', label: 'Imágenes IA con movimiento', status: 'ok', detail: 'Cloudflare (cupo diario) o FLUX gratis de Hugging Face.' }
        : { id: 'imagen_ia', label: 'Imágenes IA con movimiento', status: 'off', detail: 'No conectado (o cupo del día agotado).', howTo: 'Crea una cuenta gratuita de Cloudflare y pon CLOUDFLARE_ACCOUNT_ID y CLOUDFLARE_API_TOKEN en el .env del Gateway.' },
      caps.aiVideo
        ? { id: 'video_ia', label: 'Vídeo generado por IA', status: 'ok', detail: 'GPU gratuita de Hugging Face (LTX-Video, Wan 2.2) u otro motor conectado. La cuota de GPU gratis es diaria: si se agota, uso imagen IA o archivo.' }
        : { id: 'video_ia', label: 'Vídeo generado por IA', status: 'off', detail: 'Ningún motor de vídeo IA disponible ahora.', howTo: 'Revisa la conexión a Internet (los Spaces gratuitos de Hugging Face la necesitan) o usa Kaggle desde «Modo avanzado».' },
      caps.stickman
        ? { id: 'stickman', label: 'Animación de palitos (Stickman Video Director)', status: 'ok', detail: 'Instalado en tu PC: explicaciones con un personaje de palitos, gratis y sin Internet.' }
        : { id: 'stickman', label: 'Animación de palitos (Stickman Video Director)', status: 'warn', detail: 'No instalado todavía.', howTo: 'Ejecuta «Instalar Stickman.bat» en la carpeta del proyecto y reinicia el Gateway.' },
      getTextGen()
        ? { id: 'guion_ia', label: 'Guion con IA a partir de una idea', status: 'ok', detail: 'Usa la IA de texto de Cloudflare (mismas credenciales).' }
        : { id: 'guion_ia', label: 'Guion con IA a partir de una idea', status: 'warn', detail: 'Sin IA de texto: «Solo tengo una idea» da un borrador de plantilla.', howTo: 'Las mismas credenciales de Cloudflare activan también esto.' },
      process.platform === 'win32'
        ? { id: 'voz', label: 'Voz', status: 'ok', detail: 'Voz neuronal de Edge (con Internet) y voz de Windows como respaldo.' }
        : { id: 'voz', label: 'Voz', status: 'warn', detail: 'Voz neuronal de Edge si hay Internet; en este sistema no hay voz local de respaldo.' },
    ];
    const routes = routeNames(caps);
    const best = routes[0];
    return {
      ok: true,
      items,
      routes,
      summary: ffOk ? (routes.length > 1 ? `Hoy tu equipo puede usar: ${routes.join(', ')}. Lo mejor disponible: ${best}.` : 'Hoy tu equipo solo puede hacer vídeos con tarjetas animadas de texto. Mira abajo cómo mejorarlo gratis.') : 'Falta el montaje de vídeo (FFmpeg): todavía no se puede crear nada.',
    };
  });

  /** «Tengo instrucciones»: separa lo que se dice, lo que se ve y los ajustes. No crea el vídeo ni cobra créditos: la persona lo revisa antes. */
  app.post('/v1/director/interpret', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const b = (req.body || {}) as { text?: unknown; purpose?: unknown; durationSec?: unknown };
    const v = validateBriefText(b.text);
    if (!v.ok) return reply.code(400).send({ ok: false, error: v.error });
    const sec = Number(b.durationSec);
    const brief = await interpretBrief(getAgentLlm(deps, getTextGen()), v.text, { purpose: purposeById(b.purpose)?.id, ...(sec >= 5 && sec <= 600 ? { durationSec: Math.round(sec) } : {}), trace: { agent: 'director', licenseId: rec.licenseId } });
    if (!brief) return reply.code(503).send({ ok: false, code: 'brief_unreadable', error: 'Ahora mismo la IA de texto no pudo entender tus instrucciones. Prueba otra vez o escríbelas así, línea a línea: «Escena 1», «Voz: lo que se dice», «Se ve: lo que aparece».' });
    return { ok: true, brief };
  });

  /** «Solo tengo una idea»: guion con IA de texto gratuita (Cloudflare) o, si no hay/falla, una plantilla genérica etiquetada. No cobra créditos. */
  app.post('/v1/director/script', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const b = (req.body || {}) as { idea?: unknown; purpose?: unknown; durationSec?: unknown; useRadarFormulas?: unknown };
    // Radar v9: si el Studio lo pide, el guion sigue la estructura de las fórmulas virales marcadas con ✓.
    const radarBlock = b.useRadarFormulas === true ? getRadarV9PromptBlock(rec.licenseId) : '';
    const v = validateIdea(b.idea);
    if (!v.ok) return reply.code(400).send({ ok: false, error: v.error });
    const purpose = purposeById(b.purpose);
    if (!purpose) return reply.code(400).send({ ok: false, error: 'Elige para qué es el vídeo.' });
    const askedSec = Number(b.durationSec) >= 5 && Number(b.durationSec) <= 600 ? Math.round(Number(b.durationSec)) : extractDurationSec(v.idea);
    const gen = getTextGen();
    let reason = gen ? '' : 'La IA de texto no está conectada (faltan CLOUDFLARE_ACCOUNT_ID y CLOUDFLARE_API_TOKEN en el .env del Gateway).';
    if (gen) {
      try {
        const { system, user: baseUser } = buildScriptPrompt(v.idea, purpose.id, askedSec);
        const user = radarBlock ? baseUser + '\n\n' + radarBlock : baseUser;
        const maxChars = askedSec ? Math.max(900, wordsForDuration(askedSec) * 7) : 900;
        let text = cleanScript(await gen.generate(system, user, { model: gen.planningModel, temperature: 0.7 }), Math.min(2400, maxChars));
        if (text) {
          let audit = auditScript(text, purpose.id);
          if (!audit.ok && gen.remaining() > 0) {
            const repair = buildScriptRepairPrompt(v.idea, purpose.id, text, audit.issues, askedSec);
            const fixed = cleanScript(await gen.generate(repair.system, repair.user, { model: gen.planningModel, temperature: 0.5 }), Math.min(2400, maxChars));
            if (fixed) {
              const fixedAudit = auditScript(fixed, purpose.id);
              if (fixedAudit.ok) {
                text = fixed;
                audit = fixedAudit;
              } else {
                audit = fixedAudit;
              }
            }
          }
          if (!audit.ok) {
            reason = `El guion generado no superó el control de calidad (${audit.issues.join('; ')}).`;
            text = null;
          }
        }
        if (text) return { ok: true, source: 'ia', text, ...(askedSec ? { durationSec: askedSec } : {}), note: `Escrito por una IA de texto gratuita a partir de tu idea${askedSec ? `, ajustado a unos ${askedSec} s` : ''}. Léelo y edítalo antes de crear el vídeo.`, remainingToday: gen.remaining() };
        if (!reason) reason = 'La IA devolvió algo que no se pudo usar como guion.';
      } catch (err) {
        reason = redactSecrets(err instanceof Error ? err.message : 'fallo de la IA de texto');
      }
    }
    return { ok: true, source: 'plantilla', text: templateScript(v.idea, purpose.id), note: `Borrador genérico de plantilla (${reason}). Edítalo con tus propias palabras: no es un guion final.` };
  });
}
