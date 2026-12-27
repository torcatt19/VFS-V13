import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { VOICE_IDS, type PurposeId } from '../engines/render/director.js';
import { sanitizeNarrationText } from '../engines/render/narration-sanitize.js';
import { planLocalProduction, type LocalMood } from '../engines/render/local-production.js';
import type { LadderCapabilities, SceneMediaSpec } from '../engines/render/scene-media.js';
import { agentsEnabled } from '../engines/agents/agent-llm.js';
import { getAgentLlm } from '../engines/agents/agent-runtime.js';
import { activityBus } from '../engines/agents/activity-bus.js';
import { directorPlanToBody, runDirectorAgent, type DirectorPlanV2 } from '../engines/agents/director-agent.js';
import { PlanCache, hashText } from '../engines/agents/plan-cache.js';
import { rulesMix, runProducerAgent, type LockedMix, type ProductionMix } from '../engines/agents/producer-agent.js';
import type { ActivityEvent, SceneStyle } from '../engines/agents/types.js';
import { inspectVideo, type MediaProbe } from '../engines/agents/inspector-agent.js';
import { createMediaProbe, extractAudioBase64 } from '../engines/agents/media-probe.js';
import { assessClip as realAssessClip, type ClipQcReport } from '../engines/render/clip-qc.js';
import { LOCAL_UPLOAD_DIR, resolveSafeFile } from '../engines/render/ffmpeg-local.js';
import { collectSystemCheck, explainSystemCheck, gatewayRootDir, type SystemCheckItem } from '../engines/agents/system-inspector.js';
import { buildRemixContextForAgents } from '../engines/media/source-remix.js';
import { getRadarV9Hashtags, getRadarV9PromptBlock } from './radar.js';
import { writePost } from '../engines/agents/publish-meta.js';
import { polishScriptCached } from '../engines/render/script-polish-cache.js';
import type { RouteDeps } from './types.js';

const MOODS = ['neon_cyber', 'cinematic', 'warm_film', 'dark_moody', 'clean_bright'];

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const isOpen = (m: unknown): boolean => m === null || m === undefined || (typeof m === 'object' && (m as { kind?: unknown }).kind === 'auto');

/** Dependencias sustituibles del Inspector (los tests inyectan falsos). */
export interface InspectorRouteDeps {
  probe?: MediaProbe;
  assessClip?: (file: string, opts: { ffmpegBin?: string }) => Promise<ClipQcReport>;
  transcribe?: (videoPath: string) => Promise<string | undefined>;
  /** Solo tests: reloj y carpeta del Gateway para GET /v1/agents/system-check. */
  systemCheck?: { now?: () => number; gatewayDir?: string };
}

const SYSTEM_CHECK_TTL_MS = 60_000;

/** POST /v1/agents/plan: el Director sugiere las escenas libres y el Productor la mezcla. 0 créditos; solo gasta cupo de IA. */
export function registerAgentRoutes(app: FastifyInstance, deps: RouteDeps, inspectorDeps: InspectorRouteDeps = {}): void {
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
      sceneTexts = planLocalProduction(sanitizeNarrationText(b.script), { mood: visualMood }).scenes.map((s) => s.text);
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
        const srcRemix = typeof b.sourceRemixAssetId === 'string' && /^[A-Za-z0-9._-]{3,120}$/.test(b.sourceRemixAssetId.trim()) ? b.sourceRemixAssetId.trim() : undefined;
        const useRemix = typeof b.useRemixClips === 'boolean' ? b.useRemixClips : undefined;
        const remixCtx = buildRemixContextForAgents({ licenseId, sourceRemixAssetId: srcRemix, useRemixClips: useRemix });
        plan = await runDirectorAgent(llm, { sceneTexts, purpose, platform, caps, attempt: 1, radarBlock, character, ...(str(b.direction, 500) ? { direction: str(b.direction, 500) } : {}), trace: { agent: 'director', licenseId }, remixBlock: remixCtx?.promptBlock, remixClips: remixCtx?.clips });
      } catch { plan = null; }
      if (plan && plan.scenes.length !== n) plan = null;
      if (plan) {
        out.agentsRun.director = 'ai';
        const planned = directorPlanToBody(plan, { sceneMedia: out.sceneMedia }, sceneTexts);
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

  /** POST /v1/agents/polish-script: reescribe un guion con instrucciones en narración natural (IA, caché compartida). 0 créditos; bloqueado = 422 script_has_instructions. Solo se llama a petición (botón «Reescribir con IA»). */
  app.post('/v1/agents/polish-script', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const b = (req.body || {}) as { script?: unknown; targetSec?: unknown };
    const script = sanitizeNarrationText(typeof b.script === 'string' ? b.script : '');
    if (!script) return reply.code(400).send({ ok: false, error: 'El campo "script" es obligatorio.' });
    const t = Number(b.targetSec);
    const targetSec = Number.isFinite(t) && t >= 5 && t <= 600 ? Math.round(t) : undefined;
    let llm = null;
    if (agentsEnabled()) { try { llm = getAgentLlm(deps); } catch { llm = null; } }
    const res = await polishScriptCached(llm, rec.licenseId, script, { targetSec, social: (b as { finishPreset?: unknown }).finishPreset === 'social_pro', trace: { agent: 'director', licenseId: rec.licenseId } });
    if (res.blocked) return reply.code(422).send({ ok: false, code: 'script_has_instructions', error: res.blocked, removed: res.removed });
    return { ok: true, narration: res.narration, source: res.source, changed: res.changed, removed: res.removed };
  });

  /** POST /v1/agents/publish/:jobId: texto para publicar el vídeo (gancho, pregunta, aviso de ficción, hashtags). 0 créditos; se guarda en result.publish. */
  app.post('/v1/agents/publish/:jobId', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { jobId } = req.params as { jobId: string };
    const job = deps.ctx.jobStore.get(jobId);
    if (!job || job.engine !== 'render' || job.licenseId !== rec.licenseId) return reply.code(404).send({ ok: false, error: 'Vídeo no encontrado.' });
    if (job.status !== 'completed') return reply.code(409).send({ ok: false, error: 'El vídeo aún no está terminado.' });
    const result = (job.result && typeof job.result === 'object' ? job.result : {}) as Record<string, unknown>;
    if (result.publish && typeof result.publish === 'object' && String((req.query as { force?: string } | undefined)?.force ?? '') !== '1') return { ok: true, publish: result.publish, cached: true };
    const scenes = (result.timeline as { scenes?: Array<{ narration?: string }> } | undefined)?.scenes ?? [];
    const script = scenes.map((s) => String(s.narration ?? '').trim()).filter(Boolean).join(' ');
    if (!script) return reply.code(409).send({ ok: false, error: 'Este vídeo no tiene guion para escribir su publicación.' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { purpose?: unknown };
    const publish = await writePost(getAgentLlm(deps), { script, radarHashtags: getRadarV9Hashtags(rec.licenseId), purpose: typeof body.purpose === 'string' ? body.purpose : undefined, trace: { agent: 'producer', licenseId: rec.licenseId, jobId } });
    const fresh = deps.ctx.jobStore.get(jobId);
    deps.ctx.jobStore.update(jobId, { result: { ...((fresh?.result as Record<string, unknown>) ?? result), publish } });
    return { ok: true, publish };
  });

  /** POST /v1/agents/inspect/:jobId: el Inspector revisa el vídeo ya producido. 0 créditos; guarda result.inspection y la devuelve guardada salvo ?force=1. */
  app.post('/v1/agents/inspect/:jobId', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { jobId } = req.params as { jobId: string };
    const job = deps.ctx.jobStore.get(jobId);
    if (!job || job.engine !== 'render' || job.licenseId !== rec.licenseId) {
      return reply.code(404).send({ ok: false, error: 'Job de renderizado no encontrado.' });
    }
    if (job.status !== 'completed') return reply.code(409).send({ ok: false, error: 'El vídeo aún no está terminado.' });
    const result = (job.result && typeof job.result === 'object' ? job.result : {}) as Record<string, unknown>;
    // Ya inspeccionado: se devuelve lo guardado (0 llamadas de visión) salvo ?force=1.
    const force = String((req.query as { force?: string } | undefined)?.force ?? '') === '1';
    if (!force && result.inspection && typeof result.inspection === 'object') return { ok: true, inspection: result.inspection, cached: true };
    const tlScenes = (result.timeline as { scenes?: Array<{ durationSec?: number; narration?: string; show?: string; url?: string; mediaKind?: string }> } | undefined)?.scenes;
    if (!Array.isArray(tlScenes) || !tlScenes.length) return reply.code(409).send({ ok: false, error: 'Esta producción no tiene línea de tiempo para inspeccionar.' });
    const videoPath = deps.ctx.renderEngine.getLocalRenderedFile(job);
    if (!videoPath) return reply.code(409).send({ ok: false, error: 'El archivo del vídeo ya no está en disco.' });

    const licenseId = rec.licenseId;
    const ffmpegBin = deps.ctx.config.ffmpegBin;
    const say = (e: Parameters<typeof activityBus.emit>[0]) => { try { activityBus.emit(e); } catch { /* el bus nunca rompe la ruta */ } };
    say({ licenseId, agent: 'inspector', stage: 'inspector', state: 'working', jobId, text: 'Revisando el vídeo terminado' });

    const startedAt = Date.now();
    const measured = new Map<number, string[]>();
    for (const x of ((result.preflight as { scenes?: Array<{ scene?: unknown; flags?: unknown }> } | undefined)?.scenes ?? [])) {
      if (Number.isInteger(x?.scene) && Array.isArray(x.flags)) measured.set(x.scene as number, x.flags.map(String));
    }
    // Un dibujo sobre fondo verde liso es intencionado, no un croma sin rellenar.
    const drawn = new Set(((result.sceneSources as Array<{ scene?: unknown; used?: unknown }> | undefined) ?? []).filter((x) => x?.used === 'text' || x?.used === 'animation').map((x) => Number(x.scene) - 1));
    const qc = inspectorDeps.assessClip ?? realAssessClip;
    const clipFlags: string[][] = tlScenes.map(() => []);
    const notes: string[] = [];
    const jobs = tlScenes.map((sc, i) => async () => {
      // La preflight ya midió este mismo clip: repetirlo solo gastaría el tiempo que espera el Studio.
      const known = measured.get(i);
      if (known) { clipFlags[i] = known; return; }
      const m = typeof sc.url === 'string' ? sc.url.match(/^\/v1\/media\/uploads\/([^/?#]+)$/) : null;
      let file: string | null = null;
      if (m && sc.mediaKind !== 'image') {
        try { const p = resolveSafeFile(LOCAL_UPLOAD_DIR, path.basename(decodeURIComponent(m[1]))); if (fs.existsSync(p)) file = p; } catch { file = null; }
      }
      if (!file) { notes.push(`escena ${i + 1}: clip de origen no disponible en disco, sin revisar sus banderas`); return; }
      // Medir no puede comerse el plazo del Studio: a los 30 s se deja lo que falte sin medir.
      const left = 30_000 - (Date.now() - startedAt);
      if (left < 1000) { notes.push(`escena ${i + 1}: sin tiempo para medir el clip`); return; }
      try {
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('plazo')), left); });
        try { clipFlags[i] = (await Promise.race([qc(file, { ffmpegBin }), late])).flags; } finally { clearTimeout(timer); }
      } catch { notes.push(`escena ${i + 1}: no se pudo medir el clip`); }
    });
    for (let i = 0; i < jobs.length; i += 4) await Promise.all(jobs.slice(i, i + 4).map((j) => j()));
    for (const i of drawn) if (clipFlags[i]) clipFlags[i] = clipFlags[i].filter((f) => f !== 'green_screen');
    notes.sort();

    // Evidencia de la preflight (antes de exportar): las escenas que ya aprobó la visión no se reenvían.
    const pf = (result.preflight && typeof result.preflight === 'object' ? (result.preflight as { scenes?: unknown }).scenes : undefined);
    const priorVision = Array.isArray(pf)
      ? (pf as Array<{ scene?: unknown; ok?: unknown; score?: unknown; visionChecked?: unknown }>)
        .filter((x) => x && x.ok === true && x.visionChecked === true && Number.isInteger(x.scene) && Number.isFinite(Number(x.score)))
        .map((x) => ({ scene: x.scene as number, score: Number(x.score) }))
      : undefined;

    let report;
    try {
      const transcribe = inspectorDeps.transcribe ?? (async (vp: string) => {
        const audioBase64 = await extractAudioBase64(vp, ffmpegBin);
        if (!audioBase64) return undefined;
        const t = await deps.ctx.aiEngine.transcribe({ audioBase64, mimeType: 'audio/mpeg' });
        return t.text;
      });
      report = await inspectVideo(getAgentLlm(deps), {
        videoPath,
        scenes: tlScenes.map((s) => ({ text: String(s.narration ?? ''), durationSec: Number(s.durationSec) || 0, ...(s.show ? { prompt: s.show } : {}) })),
        character: !!result.character,
        clipFlags, notes, transcribe,
        // El Studio espera 90 s en total: lo gastado midiendo clips también cuenta.
        budgetMs: 80_000 - (Date.now() - startedAt),
        priorVision,
        trace: { agent: 'inspector', licenseId, jobId },
      }, inspectorDeps.probe ?? createMediaProbe(ffmpegBin));
    } catch (err) {
      say({ licenseId, agent: 'inspector', stage: 'inspector', state: 'error', jobId, text: 'Inspector: no se pudo revisar el vídeo' });
      return reply.code(500).send({ ok: false, error: err instanceof Error ? err.message : 'No se pudo inspeccionar el vídeo.' });
    }
    // Relee el job: otros escritores (reintento dirigido) pueden haber cambiado result durante la inspección.
    const fresh = deps.ctx.jobStore.get(jobId);
    const freshResult = (fresh?.result && typeof fresh.result === 'object' ? fresh.result : result) as Record<string, unknown>;
    deps.ctx.jobStore.update(jobId, { result: { ...freshResult, inspection: report } });
    say({ licenseId, agent: 'inspector', stage: 'inspector', state: report.usedAi ? 'done' : 'rules', jobId, text: `Inspector (${report.usedAi ? 'IA' : 'reglas'}): ${report.score}/100, ${report.passed ? 'aprobado' : 'con problemas'}` });
    return { ok: true, inspection: report };
  });

  /** GET /v1/agents/system-check: «Estado del equipo». 0 créditos; respuesta en caché 60 s por licencia (?refresh=1 la salta). */
  const checkCache = new Map<string, { at: number; body: { ok: true; items: SystemCheckItem[]; summary: string; source: 'ai' | 'rules'; checkedAt: string } }>();
  app.get('/v1/agents/system-check', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const licenseId = rec.licenseId;
    const now = inspectorDeps.systemCheck?.now ?? Date.now;
    const refresh = String((req.query as { refresh?: unknown } | undefined)?.refresh ?? '') === '1';
    const say = (e: Parameters<typeof activityBus.emit>[0]) => { try { activityBus.emit(e); } catch { /* el bus nunca rompe la ruta */ } };
    const hit = checkCache.get(licenseId);
    if (!refresh && hit && now() - hit.at < SYSTEM_CHECK_TTL_MS) {
      // También desde la caché: la Sala de control ve al Guardián en cada revisión.
      const bad = hit.body.items.filter((i) => i.status !== 'ok').length;
      say({ licenseId, agent: 'guardian', state: hit.body.source === 'ai' ? 'done' : 'rules', text: `Guardián (${hit.body.source === 'ai' ? 'IA' : 'reglas'}, revisión reciente): ${hit.body.items.length - bad} de ${hit.body.items.length} funcionan` });
      return hit.body;
    }

    say({ licenseId, agent: 'guardian', state: 'working', text: 'Revisando el estado del equipo' });
    try {
      const llm = getAgentLlm(deps);
      const auth = req.headers.authorization || '';
      const items = await collectSystemCheck({
        inject: async (url) => {
          const res = await app.inject({ method: 'GET', url, headers: { authorization: auth } });
          return res.statusCode === 200 ? res.json() : null;
        },
        llm,
        gatewayDir: inspectorDeps.systemCheck?.gatewayDir ?? gatewayRootDir(),
        ffmpegBin: deps.ctx.config.ffmpegBin,
        radarHasReferences: () => getRadarV9PromptBlock(licenseId).trim().length > 0,
      });
      const { summary, source } = await explainSystemCheck(llm, items, licenseId);
      const body = { ok: true as const, items, summary, source, checkedAt: new Date(now()).toISOString() };
      checkCache.set(licenseId, { at: now(), body });
      const bad = items.filter((i) => i.status !== 'ok').length;
      say({ licenseId, agent: 'guardian', state: source === 'ai' ? 'done' : 'rules', text: `Guardián (${source === 'ai' ? 'IA' : 'reglas'}): ${items.length - bad} de ${items.length} funcionan` });
      return body;
    } catch (err) {
      say({ licenseId, agent: 'guardian', state: 'error', text: 'Guardián: no se pudo revisar el equipo' });
      return reply.code(500).send({ ok: false, error: err instanceof Error ? err.message : 'No se pudo revisar el equipo.' });
    }
  });

  /** GET /v1/agents/activity?after=N: actividad reciente de los agentes de esta licencia (sin licenseId). 0 créditos. */
  app.get('/v1/agents/activity', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const raw = Number((req.query as { after?: unknown } | undefined)?.after);
    const after = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
    const events = activityBus.since(rec.licenseId, after).map(publicEvent);
    return { ok: true, events, nextAfter: events.length ? events[events.length - 1].seq : after };
  });

  /**
   * GET /v1/agents/activity/stream: la misma actividad en vivo (text/event-stream). Solo con «Authorization: Bearer»;
   * la licencia nunca viaja en la URL. Un «: ping» cada 15 s; al irse el cliente se quita la suscripción.
   */
  const openStreams = new Set<() => void>();
  // Los streams abiertos se cierran antes de apagar el servidor: no bloquean app.close() ni los tests.
  app.addHook('preClose', async () => { for (const end of [...openStreams]) end(); });
  app.get('/v1/agents/activity/stream', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const licenseId = rec.licenseId;
    const raw = reply.raw;
    // Las cabeceras ya puestas por los hooks (CORS) se copian: con hijack Fastify ya no las escribe.
    const inherited: Record<string, string | number | string[]> = {};
    for (const [k, v] of Object.entries(reply.getHeaders())) if (v !== undefined) inherited[k] = v as string | number | string[];
    reply.hijack();
    raw.writeHead(200, {
      ...inherited,
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    raw.write(': conectado\n\n');
    const send = (e: ActivityEvent) => {
      try { raw.write(`event: activity\nid: ${e.seq}\ndata: ${JSON.stringify(publicEvent(e))}\n\n`); } catch { /* el cliente se fue */ }
    };
    const lastId = Number(req.headers['last-event-id']);
    if (Number.isFinite(lastId) && lastId > 0) for (const e of activityBus.since(licenseId, lastId)) send(e);
    const unsubscribe = activityBus.subscribe(licenseId, send);
    const ping = setInterval(() => { try { raw.write(': ping\n\n'); } catch { /* el cliente se fue */ } }, 15_000);
    ping.unref?.();
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      openStreams.delete(cleanup);
      clearInterval(ping);
      unsubscribe();
      try { raw.end(); } catch { /* ya cerrado */ }
    };
    openStreams.add(cleanup);
    req.raw.on('close', cleanup);
    raw.on('close', cleanup);
    raw.on('error', cleanup);
  });
}

/** Evento sin licenseId (cada licencia solo ve lo suyo; el id no hace falta en el cliente). */
function publicEvent(e: ActivityEvent): Omit<ActivityEvent, 'licenseId'> {
  const { licenseId: _drop, ...rest } = e;
  return rest;
}
