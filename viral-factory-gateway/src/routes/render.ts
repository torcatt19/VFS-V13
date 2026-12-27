import { planGatewayCharacterOverlays, planCharacterOverlays, decideCharacterFallback, type CharacterPlanReport } from '../engines/render/character-overlay-bridge.js';
import { fileURLToPath } from 'node:url';
import { generateLocalSdImage, resolveLocalSdPaths } from '../engines/render/local-sd-image.js';
import { execFile } from 'node:child_process';
import { blenderEnabled, findBlenderBin } from '../engines/render/blender-scenes.js';
import os from 'node:os';
import path from 'node:path';
import { FLUX_ID, HF_SPACE_MODELS, HfSpaceVideoAdapter, spaceEnabled } from '../engines/video-catalog/adapters/hf-space.js';
import { STICKMAN_MAX_SEC, STICKMAN_MODEL, type StickmanVideoAdapter } from '../engines/video-catalog/adapters/stickman.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AiProviderId } from '../core/config.js';
import { estimateActionCostUsd, type CostEstimateInput } from '../core/cost-estimator.js';
import type { GatewayJobKind } from '../core/job-store.js';
import { redactSecrets } from '../core/security.js';
import { buildSmartStockQuery } from '../engines/media/query-smart.js';
import type { ExportProjectPayload } from '../engines/render/export-validator.js';

/** Raíz del Gateway (viral-factory-gateway/), igual desde src/routes (tsx) y dist/routes (compilado). */
const GATEWAY_ROOT_DIR = fileURLToPath(new URL('../../', import.meta.url));
import {
  buildRemotionCompatibleComposition,
  type RenderGenerateRequest,
  type SceneTtsBatchRequest,
  type TtsRequest,
} from '../engines/render/router.js';
import { planLocalProduction, type LocalMood } from '../engines/render/local-production.js';
import { sanitizeNarrationText } from '../engines/render/narration-sanitize.js';
import { ensureTempDirs, LOCAL_UPLOAD_DIR, resolveSafeFile } from '../engines/render/ffmpeg-local.js';
import { CloudflareImageGenerator, CF_PROTOCOL_SOURCE } from '../engines/render/image-gen-cloudflare.js';
import { chooseLayout, parallaxVariantFor, renderParallaxClip } from '../engines/render/parallax.js';
import { AssetReuseLibrary, assetIndexDir } from '../engines/render/asset-reuse-library.js';
import { isQuotaOrZeroGpuError, motorWeightByName } from '../engines/render/motor-priority.js';
import { analyzeImage, QC_FLAG_TEXT, type ImageQc } from '../engines/render/image-qc.js';
import { estimateDepth } from '../engines/render/depth-estimator.js';
import { buildOtio, type ProductionTimeline } from '../engines/render/otio.js';
import {
  formatCredit,
  MAX_AI_SCENES,
  motionFor,
  normalizeSceneMedia,
  planLadder,
  sceneLadder,
  pickStockItem,
  detectMediaType,
  stylesForPrompt,
  type LadderCapabilities,
  type SceneSourceKind,
  type LadderStep,
  type SceneMediaSpec,
  type SceneSourceReport,
} from '../engines/render/scene-media.js';
import type { UnifiedMediaItem } from '../engines/media/router.js';
import { recommendEngines, type DirectorRequest } from '../engines/video-catalog/director.js';
import { EngineRegistry } from '../engines/video-catalog/registry.js';
import type { VideoGenerationInput } from '../engines/render/video-gen-adapter.js';
import type { RouteDeps } from './types.js';
import type { SceneStyle } from '../engines/agents/types.js';
import { applySceneStyle, sanitizeAudioMix } from '../engines/render/scene-style.js';
import { activityBus } from '../engines/agents/activity-bus.js';
import { getAgentLlm } from '../engines/agents/agent-runtime.js';
import { createToJpeg, pickByLooking, THUMB_LIMITS } from '../engines/render/visual-picker.js';
import { localMusicUrl, MUSIC_ASSET_DIRS } from '../engines/media/music-library.js';
import { hideClockFace } from '../engines/render/story-clock.js';
import { countedQuota, videoQuota, visionQuota } from '../engines/render/quota-monitor.js';
import { checkHostRenderGuard } from '../engines/render/quota-monitor.js';
import { probeLiveAvailability, recordProviderCooldown, runVfsHiveScene } from '../engines/agents/vfs-hive.js';
import { isSolemnStory } from '../engines/render/story-tone.js';
import { enhanceAsset } from '../engines/render/free-tools.js';
import { pickSceneClips } from '../engines/render/scene-clip-picker.js';
import { createDirectorTakes, directorTakes, weakestScene, type TakeResult } from '../engines/render/director-ai-takes.js';
import { KeyframeStudio, motionPrompt } from '../engines/render/ai-keyframe.js';
import { lastFrame, TakeChain } from '../engines/render/take-chain.js';
import { isMontageTimeout } from '../engines/render/ffmpeg-run.js';
import { AI_SCENE_MS, AI_VIDEO_MS, aiTakeOrder, createAiSceneBudget, settleFailedAiJob } from '../engines/render/ai-scene-budget.js';
import { exactVoiceWords } from '../engines/render/word-timing.js';
import { agentsEnabled } from '../engines/agents/agent-llm.js';
import type { AgentLlm } from '../engines/agents/types.js';
import { candidateFromMediaItem, MIN_RELEVANCE } from '../engines/render/media-relevance.js';
import { denylistMatch, characterBeatsFor, relevanceKeywordsFor, selectStock, summarizeRejections, type StockRejection } from '../engines/render/stock-selection.js';
import { getDefaultQcCache, runPreflightWithDeadline, type PreflightSceneInput } from '../engines/agents/preflight-qc.js';
import { assessClip as preflightAssessClip } from '../engines/render/clip-qc.js';
import { createMediaProbe, extractAudioBase64 } from '../engines/agents/media-probe.js';
import { polishScript, type PolishResult } from '../engines/render/script-polish.js';
import { polishScriptCached } from '../engines/render/script-polish-cache.js';
import { judgeText } from '../engines/render/video-brief.js';
import { parseCostApproval, spendClassOf, SpendBlockedError } from '../core/spend-guard.js';

export function registerRenderRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense, readIdempotencyKey } = deps;
  const { config, auth, jobStore, renderEngine, mediaEngine, stateStore, keyPool } = ctx;
  let engineRegistry: EngineRegistry | undefined;
  const getRegistry = (): EngineRegistry => (engineRegistry ??= new EngineRegistry({ config, keyPool, render: renderEngine }));

  /**
   * Música de fondo (v14.2): «none» la quita; una URL explícita se respeta; si no, se busca una pista REAL por tono
   * (Openverse, CC0/CC BY, sin clave) y, si no hay red o nada válido, la sintética de siempre. Nunca detiene el vídeo.
   */
  const chooseMusic = async (music: unknown, explicitUrl: unknown, mood: string | undefined): Promise<{ url?: string; credit?: string; source: 'none' | 'user' | 'library' | 'synthetic'; note: string }> => {
    if (music === 'none') return { source: 'none', note: 'Sin música.' };
    const own = typeof explicitUrl === 'string' ? explicitUrl.trim() : '';
    if (own && own !== 'music://auto') return { url: own, source: 'user', note: 'Música elegida por ti.' };
    const r = await renderEngine.music.pick(mood).catch(() => ({ pick: null, note: 'Fallo inesperado del buscador de música.' }));
    if (r.pick) return { url: r.pick.url, credit: r.pick.credit, source: 'library', note: r.note };
    try {
      for (const localDir of MUSIC_ASSET_DIRS) {
        if (fs.existsSync(localDir)) {
          const files = fs.readdirSync(localDir).filter((f) => /\.(mp3|wav|ogg|m4a)$/i.test(f));
          if (files.length > 0) {
            const idx = Math.floor(Math.random() * files.length);
            return { url: localMusicUrl(files[idx]), credit: 'Pista local (' + files[idx] + ')', source: 'library', note: (r.note ? r.note + ' · ' : '') + 'Respaldo local en ' + localDir };
          }
        }
      }
    } catch {
      // Continuar a música sintética si falla lectura local
    }
    return { url: 'music://dark-pulse', source: 'synthetic', note: r.note };
  };
  // Imagen IA gratuita (Cloudflare). Una sola instancia por Gateway para que el cupo diario local se comparta entre trabajos.
  let cfImages: CloudflareImageGenerator | null | undefined;
  const getCfImages = (): CloudflareImageGenerator | null => (cfImages === undefined ? (cfImages = CloudflareImageGenerator.fromConfig(config.cloudflareAi) ?? null) : cfImages);
  // Motores de vídeo IA GRATIS utilizables ahora para este plano: descarta los que no admiten el formato y los Spaces
  // cuya cuota de GPU gratuita se agotó hace poco (vuelven solos pasados unos minutos).
  const freeVideoPicks = (prompt: string, limit = 3, aspect?: string) => {
    const hf = renderEngine.getVideoAdapter('hf_space') as HfSpaceVideoAdapter | undefined;
    return recommendEngines(getRegistry(), config, { kind: 't2v', styles: stylesForPrompt(prompt), budget: 'free_only', onlyConnectable: true, limit: limit + 4 } as DirectorRequest)
      .filter((r) => r.route && r.route.model && !r.route.paid)
      .filter((r) => {
        if (r.route!.via === 'stickman') return false; // la animación de palitos es su propia modalidad, no «vídeo IA»
        if (r.route!.via !== 'hf_space') return true;
        const m = HF_SPACE_MODELS.find((x) => x.id === r.route!.model);
        return Boolean(m) && spaceEnabled(m!) && !hf?.coolingDown(m!.id) && (!aspect || (m!.aspects as string[]).includes(aspect));
      })
      // Un Space cuya generación real aún no se comprobó va DETRÁS de los comprobados: se usa como respaldo, no como primera opción.
      .map((r, i) => ({ r, i, unverified: r.route!.via === 'hf_space' && HF_SPACE_MODELS.find((x) => x.id === r.route!.model)?.verified === false ? 1 : 0 }))
      .sort((a, b) => a.unverified - b.unverified || a.i - b.i)
      .map((x) => x.r)
      .slice(0, limit);
  };
  // Motores de vídeo de PAGO para el Director: solo si el dueño activó VF_ALLOW_PAID_VIDEO_ENGINES=1 Y la petición trae
  // un presupuesto (videoBudgetUsd). Cada escena pasa además por el control de gasto con su propio tope.
  const paidVideoPicks = (prompt: string, limit = 3) =>
    config.videoEngines.allowPaid
      ? recommendEngines(getRegistry(), config, { kind: 't2v', styles: stylesForPrompt(prompt), budget: 'allow_paid', onlyConnectable: true, limit: limit + 3 } as DirectorRequest)
          .filter((r) => r.route && r.route.model && r.route.paid)
          .slice(0, limit)
      : [];
  const ladderCaps = (paidBudgetUsd = 0): LadderCapabilities => ({
    aiVideo: freeVideoPicks('escena cinematica').length > 0 || (paidBudgetUsd > 0 && paidVideoPicks('escena cinematica').length > 0),
    // Imagen IA: Cloudflare (cupo diario) o, si falta o se agotó, FLUX.1-schnell en un Space gratuito de Hugging Face.
    aiImage: (getCfImages()?.remaining() ?? 0) > 0 || Boolean((renderEngine.getVideoAdapter('hf_space') as HfSpaceVideoAdapter | undefined) && !(renderEngine.getVideoAdapter('hf_space') as HfSpaceVideoAdapter).coolingDown(FLUX_ID)),
    stock: true,
    stickman: renderEngine.isVideoProviderReady('stickman'),
    blender: blenderEnabled() && Boolean(findBlenderBin()),
  });

  app.post('/v1/render/estimate', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const body = (req.body || {}) as Partial<CostEstimateInput>;
    if (!body.action) {
      return reply.code(400).send({ ok: false, error: 'Campo "action" obligatorio para estimar costo USD.' });
    }
    const estimate = estimateActionCostUsd({
      action: body.action,
      provider: body.provider,
      model: body.model,
      durationSec: body.durationSec,
      textLength: body.textLength,
      renderMode: body.renderMode,
    });
    return { ok: true, estimate };
  });

  app.get('/v1/render/voices', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const voices = await renderEngine.listVoices();
    return { ok: true, voices };
  });

  app.get('/v1/render/video/models', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    // Cada modelo dice si es gratis, de pago o de pago BLOQUEADO (presupuesto 0 USD) y su coste estimado (techo) para su
    // duración más corta: el Studio y la extensión lo muestran ANTES de ejecutar. Nunca se llama al proveedor aquí.
    const models = renderEngine.listVideoModels().map((m) => {
      const cls = spendClassOf(m.provider);
      const est = estimateActionCostUsd({ action: 'video_generation', provider: m.provider, model: m.id, durationSec: m.supportedDurationsSec[0] || 5 }).estimatedCostUsd;
      const spend = cls === 'free' ? 'gratis' : cls === 'free_quota' ? 'cupo_gratis' : config.videoEngines.allowPaid ? 'pago' : 'pago_bloqueado';
      return { ...m, spend, estimatedCostUsd: cls === 'free' || cls === 'free_quota' ? 0 : est };
    });
    return {
      ok: true,
      models,
      budget: { allowPaid: config.videoEngines.allowPaid },
      note: 'Motores registrados en el Gateway (intermediarios, directos y locales). Los de pago se ejecutan solo con VF_ALLOW_PAID_VIDEO_ENGINES=1 y aprobación con tope por petición.',
    };
  });

  app.get('/v1/render/assets', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { kind } = (req.query || {}) as { kind?: 'video' | 'image' | 'audio' };
    return { ok: true, assets: renderEngine.listAssets(rec.licenseId, kind) };
  });

  app.post('/v1/render/tts', async (req, reply) => {
    const cost = config.engines.render.creditCostTts;
    const body = (req.body || {}) as Partial<TtsRequest>;
    const estimate = estimateActionCostUsd({
      action: 'tts',
      provider: body.provider,
      textLength: typeof body.text === 'string' ? body.text.length : 0,
    });

    const rec = requireLicense(req, reply, 'render', cost, 'render_tts', {
      projectId: body.projectId,
      estimatedCostUsd: estimate.estimatedCostUsd,
    });
    if (!rec) return;

    if (!body.text || typeof body.text !== 'string') {
      auth.refundCredits(rec, 'render', cost, {
        reason: 'render_tts_invalid_input',
        projectId: body.projectId,
        estimatedCostUsd: estimate.estimatedCostUsd,
      });
      return reply.code(400).send({ ok: false, error: 'Campo "text" obligatorio.' });
    }

    try {
      const data = await renderEngine.synthesizeSpeech(
        {
          text: body.text,
          provider: body.provider,
          voiceId: body.voiceId,
          style: body.style,
          model: body.model,
          rate: body.rate,
        },
        rec.licenseId
      );
      return {
        ok: true,
        data,
        estimatedCostUsd: estimate.estimatedCostUsd,
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      };
    } catch (err) {
      auth.refundCredits(rec, 'render', cost, {
        reason: 'render_tts_failed',
        projectId: body.projectId,
        estimatedCostUsd: estimate.estimatedCostUsd,
      });
      return reply.code(502).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error sintetizando voz.'),
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }
  });

  app.post('/v1/render/tts/scenes', async (req, reply) => {
    const cost = config.engines.render.creditCostTts;
    const body = (req.body || {}) as Partial<SceneTtsBatchRequest>;
    const scenes = Array.isArray(body.scenes) ? body.scenes : [];
    const totalChars = scenes.reduce((sum, s) => sum + String(s?.narration || '').length, 0);
    const estimate = estimateActionCostUsd({
      action: 'tts',
      provider: body.provider,
      textLength: totalChars,
    });

    const rec = requireLicense(req, reply, 'render', cost, 'render_tts_scenes', {
      projectId: body.projectId,
      estimatedCostUsd: estimate.estimatedCostUsd,
    });
    if (!rec) return;

    if (scenes.length === 0) {
      auth.refundCredits(rec, 'render', cost, {
        reason: 'render_tts_scenes_invalid_input',
        projectId: body.projectId,
      });
      return reply.code(400).send({ ok: false, error: 'Campo "scenes" obligatorio con narración.' });
    }

    try {
      const data = await renderEngine.synthesizeSceneBatch(
        {
          scenes,
          provider: body.provider,
          voiceId: body.voiceId,
          style: body.style,
          model: body.model,
          rate: body.rate,
          padAfterSceneSec: body.padAfterSceneSec,
          projectId: body.projectId,
        },
        rec.licenseId
      );
      return {
        ok: true,
        data,
        estimatedCostUsd: estimate.estimatedCostUsd,
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      };
    } catch (err) {
      auth.refundCredits(rec, 'render', cost, {
        reason: 'render_tts_scenes_failed',
        projectId: body.projectId,
      });
      return reply.code(502).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error sintetizando voz por escena.'),
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }
  });

  app.post('/v1/render/video', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    if (!config.engines.render.enabled) {
      return reply.code(503).send({ ok: false, error: 'El motor "render" está temporalmente desactivado.' });
    }

    const body = (req.body || {}) as Partial<VideoGenerationInput> & {
      idempotencyKey?: string;
      projectId?: string;
    };
    const idempotencyKey = readIdempotencyKey(req, body.idempotencyKey);
    const existing = jobStore.findByIdempotencyKey(rec.licenseId, idempotencyKey);
    if (existing) {
      return reply.code(200).send({
        ok: true,
        idempotent: true,
        job: existing,
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }

    const hasScenes = Array.isArray(body.scenes) && body.scenes.length > 0;
    if (!body.prompt && !hasScenes) {
      return reply.code(400).send({ ok: false, error: 'El campo "prompt" (o "scenes") es obligatorio para generar video.' });
    }

    const durationSec = Number(body.duration ?? body.durationSec) || 5;
    const rawProvider = String(body.provider || '').trim().toLowerCase();
    const modelLower = String(body.model || '').toLowerCase();
    const CATALOG_PROVIDERS = ['openrouter', 'fal', 'wavespeed', 'comfyui', 'openai_compat', 'hf_space', 'stickman'];
    const catalogPrefix = CATALOG_PROVIDERS.find((p) => modelLower.startsWith(`${p}/`));
    const resolvedProvider =
      rawProvider && (rawProvider !== 'fal' || renderEngine.getVideoAdapter('fal'))
        ? rawProvider
        : catalogPrefix
          ? catalogPrefix
          : modelLower.startsWith('apiframe/')
          ? 'apiframe'
          : modelLower.startsWith('replicate/')
            ? 'replicate'
            : modelLower.startsWith('huggingface/')
              ? 'huggingface'
              : modelLower.startsWith('remote_gpu/')
                ? 'remote_gpu'
                : modelLower.startsWith('ffmpeg_local/')
                ? 'ffmpeg_local'
                : modelLower.startsWith('json2video/')
                  ? 'json2video'
                  : 'auto';

    const resolvedModel =
      body.model ||
      (CATALOG_PROVIDERS.includes(resolvedProvider)
        ? `${resolvedProvider}/${resolvedProvider === 'comfyui' ? 'workflow' : 'default'}`
        : resolvedProvider === 'apiframe'
        ? 'apiframe/kling-3.0'
        : resolvedProvider === 'replicate'
          ? 'replicate/wan-video/wan-2.1-t2v-480p'
          : resolvedProvider === 'huggingface'
            ? 'huggingface/black-forest-labs/FLUX.1-schnell'
            : resolvedProvider === 'remote_gpu'
              ? 'remote_gpu/default'
              : resolvedProvider === 'ffmpeg_local'
              ? 'ffmpeg_local/stock-kenburns'
              : body.imageUrl || body.src
                ? 'json2video/v2/image-to-video'
                : 'json2video/v2/text-to-video');

    const estimate = estimateActionCostUsd({
      action: 'video_generation',
      provider: resolvedProvider === 'auto' ? 'json2video' : resolvedProvider,
      model: resolvedModel,
      durationSec,
    });

    const cost = config.engines.render.creditCostGenerate * 2;
    if (
      !auth.consumeCredits(rec, 'render', cost, {
        reason: 'render_video_ai',
        projectId: body.projectId,
        estimatedCostUsd: estimate.estimatedCostUsd,
      })
    ) {
      return reply.code(402).send({
        ok: false,
        error: 'Créditos insuficientes para generación de clip de video.',
        usage: auth.snapshot(rec),
      });
    }

    try {
      const { job, idempotentHit } = await renderEngine.createVideoGenerationJob(
        rec.licenseId,
        {
          costApproval: parseCostApproval((body as { costApproval?: unknown }).costApproval),
          provider: resolvedProvider,
          model: body.model || (resolvedProvider === 'auto' || CATALOG_PROVIDERS.includes(resolvedProvider) ? undefined : resolvedModel),
          prompt: body.prompt || '',
          negativePrompt: body.negativePrompt,
          styleAnchor: body.styleAnchor,
          imageUrl: body.imageUrl,
          src: body.src,
          aspectRatio: body.aspectRatio,
          resolution: body.resolution,
          durationSec,
          duration: body.duration,
          quality: body.quality,
          fps: body.fps,
          transition: body.transition,
          cameraMotion: body.cameraMotion,
          visualMood: body.visualMood,
          textStyle: body.textStyle,
          showTextOverlay: body.showTextOverlay,
          musicUrl: body.musicUrl,
          musicVolume: body.musicVolume,
          voiceoverText: body.voiceoverText,
          scenes: body.scenes,
        },
        { idempotencyKey, creditCost: cost, strictProvider: resolvedProvider !== 'auto' }
      );
      return reply.code(idempotentHit ? 200 : 202).send({
        ok: true,
        idempotent: idempotentHit,
        estimatedCostUsd: estimate.estimatedCostUsd,
        job,
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    } catch (err) {
      auth.refundCredits(rec, 'render', cost, {
        reason: 'render_video_submit_failed',
        projectId: body.projectId,
        estimatedCostUsd: estimate.estimatedCostUsd,
      });
      if (err instanceof SpendBlockedError) {
        // 402: el control de gasto del backend bloqueó todos los candidatos. No se llamó a ningún proveedor.
        return reply.code(402).send({
          ok: false,
          code: err.code,
          error: err.message,
          decisions: err.decisions,
          estimatedCostUsd: estimate.estimatedCostUsd,
          creditsRemaining: auth.snapshot(rec).creditsRemaining,
        });
      }
      const msg = redactSecrets(err instanceof Error ? err.message : 'Error creando trabajo de video IA.');
      const code = /requiere una URL|no verificado|al menos 4|allowlist|inválida|no permitida/i.test(msg) ? 400 : 502;
      return reply.code(code).send({
        ok: false,
        error: msg,
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }
  });

  app.post('/v1/render/generate', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    if (!config.engines.render.enabled) {
      return reply.code(503).send({ ok: false, error: 'El motor "render" está temporalmente desactivado.' });
    }

    const body = (req.body || {}) as Partial<RenderGenerateRequest> & {
      idempotencyKey?: string;
      projectId?: string;
    };
    const idempotencyKey = readIdempotencyKey(req, body.idempotencyKey);
    const existing = jobStore.findByIdempotencyKey(rec.licenseId, idempotencyKey);
    if (existing) {
      return reply.code(200).send({
        ok: true,
        idempotent: true,
        job: existing,
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }

    if (!body.provider || !body.payload) {
      return reply.code(400).send({ ok: false, error: 'Campos "provider" y "payload" son obligatorios.' });
    }

    const estimate = estimateActionCostUsd({
      action: body.provider === 'shotstack' ? 'composition_export' : 'image_generation',
      provider: body.provider,
      model: body.model,
    });

    const cost = config.engines.render.creditCostGenerate;
    if (
      !auth.consumeCredits(rec, 'render', cost, {
        reason: 'render_generate',
        projectId: body.projectId,
        estimatedCostUsd: estimate.estimatedCostUsd,
      })
    ) {
      return reply.code(402).send({
        ok: false,
        error: 'Créditos insuficientes en tu licencia para esta operación.',
        usage: auth.snapshot(rec),
      });
    }

    try {
      const { job, idempotentHit } = await renderEngine.createGenerateJob(
        rec.licenseId,
        {
          provider: body.provider,
          model: body.model,
          styleAnchor: body.styleAnchor,
          payload: body.payload,
        },
        { idempotencyKey, creditCost: cost }
      );
      return reply.code(idempotentHit ? 200 : 202).send({
        ok: true,
        idempotent: idempotentHit,
        estimatedCostUsd: estimate.estimatedCostUsd,
        job,
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    } catch (err) {
      auth.refundCredits(rec, 'render', cost, {
        reason: 'render_generate_failed',
        projectId: body.projectId,
        estimatedCostUsd: estimate.estimatedCostUsd,
      });
      return reply.code(502).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error creando job de renderizado.'),
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }
  });

  app.post('/v1/render/export', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    if (!config.engines.render.enabled) {
      return reply.code(503).send({ ok: false, error: 'El motor "render" está temporalmente desactivado.' });
    }

    const body = (req.body || {}) as ExportProjectPayload & { idempotencyKey?: string };
    const idempotencyKey = readIdempotencyKey(req, body.idempotencyKey);
    const existing = jobStore.findByIdempotencyKey(rec.licenseId, idempotencyKey);
    if (existing) {
      return reply.code(200).send({
        ok: true,
        idempotent: true,
        job: existing,
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }

    const totalDur = Array.isArray(body.scenes)
      ? body.scenes.reduce((s, sc) => s + (Number(sc?.durationSec) || 0), 0)
      : 0;
    const estimate = estimateActionCostUsd({
      action: 'composition_export',
      renderMode: body.renderMode || 'auto',
      durationSec: totalDur,
    });

    const cost = config.engines.render.creditCostGenerate;
    if (
      !auth.consumeCredits(rec, 'render', cost, {
        reason: 'render_export',
        projectId: body.projectId,
        estimatedCostUsd: estimate.estimatedCostUsd,
      })
    ) {
      return reply.code(402).send({
        ok: false,
        error: 'Créditos insuficientes para exportar el video.',
        usage: auth.snapshot(rec),
      });
    }

    try {
      const { job, idempotentHit } = await renderEngine.createStudioExportJob(rec.licenseId, body, {
        idempotencyKey,
        creditCost: cost,
      });
      return reply.code(idempotentHit ? 200 : 202).send({
        ok: true,
        idempotent: idempotentHit,
        estimatedCostUsd: estimate.estimatedCostUsd,
        job,
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    } catch (err) {
      auth.refundCredits(rec, 'render', cost, {
        reason: 'render_export_failed',
        projectId: body.projectId,
        estimatedCostUsd: estimate.estimatedCostUsd,
      });
      return reply.code(400).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error al iniciar exportación.'),
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }
  });

  /**
   * One-shot Long-Form Automated Production (45-90s+, 8-15 micro-scenes):
   * M2 Script/Scenes -> M3 B-Roll Video/Photo Discovery -> Per-Scene Synced TTS -> FFmpeg 9.1 xfade + ASS Render.
   */
  /** Títulos prohibidos (bulos, contenido sensible): nunca entran, con o sin acabado para redes. */
  const allowedStock = (item: UnifiedMediaItem): boolean => !denylistMatch(`${item.title ?? ''} ${item.source ?? ''} ${item.downloadUrl ?? ''}`);

  /** Categoría del Studio -> propósito (o tono de música, en terror). */
  const purposeOfCategory = (category: unknown): 'historia' | 'educar' | 'viral' | 'dark_moody' => {
    const c = String(category || '');
    return /terror/.test(c) ? 'dark_moody' : /storytelling/.test(c) ? 'historia' : /tutorial/.test(c) ? 'educar' : 'viral';
  };
  /** Producciones del Modo director que hizo el equipo de agentes: petición -> trabajo (repetir la petición no produce dos veces). */
  const agentProductions = new Map<string, string>();
  app.post('/v1/render/produce-auto', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    if (!config.engines.render.enabled) {
      return reply.code(503).send({ ok: false, error: 'El motor "render" está temporalmente desactivado.' });
    }

    const body = (req.body || {}) as {
      projectId?: string;
      topic?: string;
      category?: string;
      aspectRatio?: '9:16' | '16:9';
      targetDurationSec?: number;
      subtitleStyle?: 'hormozi' | 'minimalist' | 'gaming' | 'cinema';
      voiceProvider?: 'auto' | 'edge_tts' | 'local_windows' | 'gemini' | 'openai' | 'elevenlabs';
      voiceId?: string;
      voiceRate?: number;
      preferredAiProvider?: AiProviderId | 'auto';
      musicAudioUrl?: string;
      musicVolume?: number;
      watermarkEnabled?: boolean;
      watermarkHandle?: string;
      watermarkPosition?: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';
      aiInstruction?: string;
      styleAnchor?: string;
      renderMode?: 'auto' | 'cloud' | 'ffmpeg_local';
      fps?: 30 | 60;
      preset?: 'medium' | 'veryfast';
      idempotencyKey?: string;
      finishPreset?: 'social_pro';
      /** Con los agentes: escribe el guion y lo produce el mismo equipo que el Modo fácil (POST /v1/director/produce). */
      useAgents?: boolean;
      character?: unknown;
      videoBudgetUsd?: number;
    };
    // «Acabado profesional para redes»: solo en vertical.
    const social = body.finishPreset === 'social_pro' && (body.aspectRatio ?? '9:16') === '9:16';

    const topic = String(body.topic || '').trim();
    if (topic.length < 3) {
      return reply.code(400).send({ ok: false, error: 'El campo "topic" es obligatorio para producción automática.' });
    }

    const idempotencyKey = readIdempotencyKey(req, body.idempotencyKey);
    const handedKey = `${rec.licenseId}:${idempotencyKey}`;
    const existing = jobStore.findByIdempotencyKey(rec.licenseId, idempotencyKey) ?? jobStore.get(agentProductions.get(handedKey) ?? '');
    if (existing) {
      return reply.code(200).send({
        ok: true,
        idempotent: true,
        job: existing,
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }

    const cost = config.engines.ai.creditCostComplete + config.engines.render.creditCostTts + config.engines.render.creditCostGenerate;
    if (
      !auth.consumeCredits(rec, 'render', cost, {
        reason: 'render_produce_auto',
        projectId: body.projectId,
      })
    ) {
      return reply.code(402).send({
        ok: false,
        error: 'Créditos insuficientes para producción automática completa.',
        usage: auth.snapshot(rec),
      });
    }

    let stopTakes = false; // si la producción falla, no se empieza otra toma
    try {
      // El Studio espera 330 s esta respuesta: las tomas IA caben en los primeros 170.
      const takesDeadline = Date.now() + 170_000;
      const targetDur = Math.max(30, Math.min(180, Number(body.targetDurationSec) || 55));
      const desiredScenes = Math.max(8, Math.min(15, Math.round(targetDur / 4.8)));
      const aspect = body.aspectRatio || '9:16';

      const conceptPrompt = [
        `Actúa como Director Creativo Senior para video viral (${aspect}).`,
        `Categoría: ${body.category || 'storytelling'}. Tema: ${topic}.`,
        body.aiInstruction ? `Dirección interna (NO imprimir): ${body.aiInstruction}` : '',
        body.styleAnchor ? `Estilo visual: ${body.styleAnchor}` : '',
        `Duración objetivo: ~${targetDur}s en EXACTAMENTE ${desiredScenes} micro-escenas dinámicas (4-6s c/u).`,
        'IDIOMA: conceptTitle, title, narrativeGoal, narration y ctaScreenText van en el MISMO idioma que el Tema (español si hay duda). Solo las búsquedas visuales van en inglés.',
        `Cada "visualPrompt" debe ser 3-5 palabras B-roll concretas en INGLÉS.`,
        social ? 'Añade a cada escena "visualQueries": 2 búsquedas más en INGLÉS, distintas de visualPrompt, de 3 a 5 palabras: lo que se VE (sujeto + acción + lugar) para contar esa frase. Nunca conceptos abstractos.' : '',
        social ? 'Añade a cada escena "videoPrompt" EN INGLÉS, de 20 a 35 palabras: UNA sola acción física visible (quién hace qué y dónde), un movimiento de cámara sencillo y la luz. Sin texto, letras ni logotipos.' : '',
        social ? 'Guion: gancho en la primera frase (menos de 2 segundos), frases de 8 a 12 palabras, un giro hacia la mitad y una última frase que deje una pregunta o una duda que den ganas de comentar o compartir. No inventes cifras ni estudios.' : '',
        'Responde SOLO JSON válido:',
        '{"conceptTitle":"...","ctaScreenText":"...","scenes":[{"title":"...","narrativeGoal":"...","narration":"...","visualPrompt":"english b-roll keywords","durationSec":4.8,"motion":"zoom_in|zoom_out|pan_right","transition":"fade|whip|zoom","sfxTag":"boom|whoosh|pop|riser"}]}',
      ]
        .filter(Boolean)
        .join('\n');

      const aiRes = await ctx.aiEngine.complete({
        prompt: conceptPrompt,
        preferredProvider:
          body.preferredAiProvider && body.preferredAiProvider !== 'auto'
            ? body.preferredAiProvider
            : undefined,
        responseFormat: 'json',
        temperature: 0.72,
        maxTokens: 4096,
      });

      const parsed = (aiRes.parsedJson || {}) as {
        conceptTitle?: string;
        ctaScreenText?: string;
        scenes?: Array<{
          title?: string;
          narrativeGoal?: string;
          narration?: string;
          visualPrompt?: string;
          visualQueries?: unknown;
          videoPrompt?: unknown;
          durationSec?: number;
          motion?: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static';
          transition?: 'cut' | 'whip' | 'zoom' | 'fade';
          sfxTag?: 'boom' | 'whoosh' | 'pop' | 'riser';
        }>;
      };

      if (!Array.isArray(parsed.scenes) || parsed.scenes.length === 0) {
        throw new Error('M2 no devolvió micro-escenas válidas.');
      }

      const rawScenes = parsed.scenes.slice(0, 18).map((sc, idx) => ({
        id: `sc-auto-${idx + 1}`,
        order: idx + 1,
        title: String(sc.title || `Escena ${idx + 1}`).trim(),
        narrativeGoal: String(sc.narrativeGoal || 'Desarrollo').trim(),
        narration: String(sc.narration || '').trim(),
        visualPrompt: String(sc.visualPrompt || topic).trim(),
        visualQueries: (Array.isArray(sc.visualQueries) ? sc.visualQueries : []).filter((q): q is string => typeof q === 'string').map((q) => q.trim().slice(0, 120)).filter(Boolean).slice(0, 2),
        durationSec: Math.max(2.5, Math.min(12, Number(sc.durationSec) || 4.8)),
        motion: sc.motion || (idx % 3 === 0 ? 'zoom_in' : idx % 3 === 1 ? 'pan_right' : 'zoom_out'),
        transition: sc.transition || (idx % 2 === 0 ? 'fade' : 'whip'),
        sfxTag: sc.sfxTag || (idx === 0 ? 'boom' : idx % 3 === 0 ? 'pop' : 'whoosh'),
      }));

      // Con agentes, el guion pasa al mismo equipo que el Modo fácil: Director, Productor, personajes fijos, mezcla de
      // herramientas, continuidad e Inspector. Si no puede aceptarlo, sigue la producción de siempre.
      if (body.useAgents === true && agentsEnabled() && body.renderMode !== 'cloud') {
        const text = rawScenes.map((s) => s.narration).filter(Boolean).map((n) => (/[.!?…]$/.test(n) ? n : `${n}.`)).join('\n');
        const res = await app.inject({
          method: 'POST',
          url: '/v1/director/produce',
          headers: { authorization: req.headers.authorization || '', 'content-type': 'application/json' },
          payload: {
            text,
            purpose: purposeOfCategory(body.category) === 'dark_moody' ? 'historia' : purposeOfCategory(body.category),
            platform: aspect === '16:9' ? 'horizontal' : 'vertical',
            cta: String(parsed.ctaScreenText || ''),
            ...(body.watermarkEnabled && body.watermarkHandle ? { handle: body.watermarkHandle } : {}),
            subtitleStyle: body.subtitleStyle,
            ...(social ? { finishPreset: 'social_pro' } : {}),
            ...(body.character ? { character: body.character } : {}),
            ...(body.videoBudgetUsd ? { videoBudgetUsd: body.videoBudgetUsd } : {}),
            studio: {
              voiceProvider: body.voiceProvider, voiceId: body.voiceId, voiceRate: body.voiceRate,
              // «dark-pulse» es la pista sintética que viene puesta: sin otra elección, el Productor busca música real.
              ...(body.musicAudioUrl && body.musicAudioUrl !== 'music://dark-pulse' ? { musicAudioUrl: body.musicAudioUrl } : {}),
              musicVolume: body.musicVolume, watermarkPosition: body.watermarkPosition,
              direction: [body.styleAnchor, body.aiInstruction].filter(Boolean).join('. '),
            },
          },
        });
        const run = res.json() as { jobId?: string; attempt?: number; sceneTexts?: string[]; agentsRun?: unknown; agents?: unknown; error?: string };
        const job = res.statusCode < 400 && run.jobId ? jobStore.get(run.jobId) : undefined;
        if (job) {
          if (idempotencyKey) {
            agentProductions.set(handedKey, job.id);
            if (agentProductions.size > 300) agentProductions.delete(agentProductions.keys().next().value as string);
          }
          // La voz y el montaje los cobra la producción del equipo: aquí solo queda el guion.
          auth.refundCredits(rec, 'render', cost - config.engines.ai.creditCostComplete, { reason: 'render_produce_auto_agents', projectId: body.projectId });
          return reply.code(202).send({
            ok: true,
            byAgents: { attempt: run.attempt ?? 1, agentsRun: run.agentsRun, agents: run.agents },
            concept: { provider: aiRes.provider, model: aiRes.model, conceptTitle: String(parsed.conceptTitle || topic), ctaScreenText: String(parsed.ctaScreenText || '') },
            scenes: run.sceneTexts ?? [],
            job,
            creditsRemaining: auth.snapshot(rec).creditsRemaining,
          });
        }
        req.log.warn(`Modo director: el equipo no aceptó el guion (${redactSecrets(String(run.error || res.statusCode))}); sigue la producción de siempre.`);
      }

      // Step 2: Parallel M3 B-roll discovery (smart bilingual query + prefer video MP4, fallback to high-res photo; deduplicate)
      const directorLlm = social && agentsEnabled() ? getAgentLlm(deps) : null;
      const canSee = !!directorLlm && (directorLlm.canUse ? directorLlm.canUse('gemini', true) : directorLlm.vision());
      const toJpeg = createToJpeg(config.ffmpegBin);
      const videoPrompts = parsed.scenes.map((sc) => (typeof sc.videoPrompt === 'string' ? sc.videoPrompt.trim().slice(0, 600) : ''));
      const takesKey = idempotencyKey || crypto.randomBytes(6).toString('hex');
      const takeCost = config.engines.render.creditCostGenerate;
      const take = createDirectorTakes({
        engines: (p) => (stopTakes ? [] : freeVideoPicks(p, 4, aspect)
          .sort((a, b) => motorWeightByName(`${b.engineId} ${b.name} ${b.route?.model || ''}`) - motorWeightByName(`${a.engineId} ${a.name} ${a.route?.model || ''}`))
          .map((p2) => ({ id: p2.engineId, via: p2.route!.via, model: String(p2.route!.model) }))),
        keyframe: async (p) => {
          const cf = getCfImages();
          const img = cf ? await new KeyframeStudio(cf, config.ffmpegBin).make(p, [], aspect === '9:16' ? { width: 576, height: 1024 } : { width: 1024, height: 576 }) : null;
          if (!img) return undefined;
          ensureTempDirs();
          const id = `up_${crypto.randomBytes(8).toString('hex')}.${img.ext}`;
          const pth = resolveSafeFile(LOCAL_UPLOAD_DIR, id);
          fs.writeFileSync(pth, img.buffer);
          stateStore.saveAsset({ id, licenseId: rec.licenseId, kind: 'image', provider: 'cloudflare_flux', url: `/v1/media/uploads/${id}`, localPath: pth, createdAt: new Date().toISOString() });
          return `/v1/media/uploads/${id}`;
        },
        charge: () => !stopTakes && auth.consumeCredits(rec, 'render', takeCost, { reason: 'render_produce_auto_ai_scene', projectId: body.projectId }),
        start: async (engine, p) => {
          const animates = engine.via === 'hf_space' && HF_SPACE_MODELS.find((m) => m.id === engine.model)?.input !== 't2v';
          const created = await renderEngine.createVideoGenerationJob(
            rec.licenseId,
            { provider: engine.via, model: engine.model, prompt: motionPrompt(p.prompt, false), ...(animates && p.imageUrl ? { imageUrl: p.imageUrl } : {}), aspectRatio: aspect, durationSec: p.durationSec, duration: p.durationSec } as Parameters<typeof renderEngine.createVideoGenerationJob>[1],
            { idempotencyKey: `${takesKey}-dir-ai-${p.scene}-${engine.id}`, creditCost: takeCost, strictProvider: true }
          );
          return created.job.id;
        },
        wait: async (jobId, ms) => {
          for (const t0 = Date.now(); ;) {
            const cur = jobStore.get(jobId);
            if (!cur) throw new Error('el trabajo desapareció');
            const j = await renderEngine.refreshJob(cur);
            if (j.status === 'completed' && j.outputUrl) return j.outputUrl;
            if (['completed', 'failed', 'cancelled'].includes(j.status)) throw new Error(j.error || j.status);
            if (stopTakes || Date.now() - t0 > ms) throw new Error('tiempo de espera agotado');
            await new Promise((r) => setTimeout(r, 1000));
          }
        },
        settle: (jobId) => settleFailedAiJob({
          get: () => (jobId ? jobStore.get(jobId) : undefined),
          cancel: (job) => renderEngine.cancelJob(job),
          refund: () => auth.refundCredits(rec, 'render', takeCost, { reason: 'render_produce_auto_ai_scene_failed', projectId: body.projectId }),
        }),
      }, takesDeadline);
      const maxTakes = social ? directorTakes() : 0;
      // El arranque se genera mientras se eligen los demás clips.
      const firstTake: Promise<TakeResult | undefined> = maxTakes >= 1 ? take(0, videoPrompts[0] ?? '', rawScenes[0].durationSec + 1) : Promise.resolve(undefined);
      // Con el acabado para redes, cada clip se elige mirando sus miniaturas.
      const clips = social
        ? await pickSceneClips(
            {
              search: async (query, type) => (await ctx.mediaEngine.search({ query, type, aspect, limit: 24, smartTranslate: true })).items,
              look: canSee ? (narration, candidates) => pickByLooking({ llm: directorLlm!, fetchImage: async (u) => (await ctx.mediaEngine.fetchProxiedAsset(u, THUMB_LIMITS)).buffer, toJpeg }, narration, candidates) : null,
              aspect,
              social,
            },
            rawScenes.map((sc) => ({ narration: sc.narration, queries: [sc.visualPrompt, ...sc.visualQueries] }))
          )
        : [];
      const mediaSearches = await Promise.allSettled(
        rawScenes.map(async (sc, sceneIdx) => {
          const looked = clips[sceneIdx]?.item;
          if (looked) return [looked];
          const smartQ = buildSmartStockQuery(sc.visualPrompt).translated || sc.visualPrompt;
          const vidRes = await ctx.mediaEngine.search({
            query: smartQ,
            type: 'video',
            aspect,
            limit: 6,
          }).catch(() => ({ items: [] }));
          if (vidRes.items.some(allowedStock)) return vidRes.items.filter(allowedStock);
          if (smartQ !== sc.visualPrompt) {
            const rawVidRes = await ctx.mediaEngine.search({
              query: sc.visualPrompt,
              type: 'video',
              aspect,
              limit: 6,
            }).catch(() => ({ items: [] }));
            if (rawVidRes.items.some(allowedStock)) return rawVidRes.items.filter(allowedStock);
          }
          const imgRes = await ctx.mediaEngine.search({
            query: smartQ,
            type: 'photo',
            aspect,
            limit: 6,
          }).catch(() => ({ items: [] }));
          if (imgRes.items.some(allowedStock)) return imgRes.items.filter(allowedStock);
          // Última opción: el tema general. Una escena sin clip propio no debe tumbar el vídeo entero.
          const topicRes = await ctx.mediaEngine.search({ query: topic, type: 'video', aspect, limit: 12, smartTranslate: true }).catch(() => ({ items: [] }));
          return topicRes.items.filter(allowedStock);
        })
      );

      const usedMediaUrls = new Set<string>();
      const scenesWithMedia = rawScenes.map((sc, idx) => {
        const hitList = mediaSearches[idx]?.status === 'fulfilled' ? mediaSearches[idx].value : [];
        const picked = hitList.find((it) => !usedMediaUrls.has(it.downloadUrl)) || hitList[0];
        if (!picked) {
          throw new Error(`No se encontró ningún clip ni foto utilizable para la escena ${idx + 1} ("${sc.visualPrompt}"). Prueba con otro tema o revisa las claves: PEXELS_API_KEYS, PIXABAY_API_KEYS, COVERR_API_KEYS o UNSPLASH_ACCESS_KEYS.`);
        }
        usedMediaUrls.add(picked.downloadUrl);
        return {
          ...sc,
          mediaUrl: picked.downloadUrl,
          mediaKind: picked.type === 'video' ? ('video' as const) : ('image' as const),
          mediaSource: `M3 · ${picked.source}`,
          ...(clips[idx]?.visualPick ? { visualPick: clips[idx].visualPick } : {}),
          kenBurns: true,
        };
      });

      // Segunda toma: la escena que peor quedó con archivo. Sigue en marcha mientras se sintetiza la voz.
      const weak = maxTakes >= 2 ? weakestScene(clips) : undefined;
      const secondTake: Promise<TakeResult | undefined> = firstTake.then((first) => (weak !== undefined && first ? take(weak, videoPrompts[weak] ?? '', rawScenes[weak].durationSec + 1) : undefined));

      const autoMusic = await chooseMusic((body as { music?: unknown }).music, body.musicAudioUrl, purposeOfCategory(body.category));
      // Step 3: Per-scene TTS synthesis & exact millisecond timeline sync
      const ttsBatch = await renderEngine.synthesizeSceneBatch(
        {
          scenes: scenesWithMedia.map((s) => ({ id: s.id, narration: s.narration })),
          provider: body.voiceProvider || 'auto',
          voiceId: body.voiceId,
          rate: social && (body.voiceRate === undefined || body.voiceRate === 1) ? 1.08 : body.voiceRate,
          projectId: body.projectId,
        },
        rec.licenseId
      );

      const timingMap = new Map(ttsBatch.sceneTimings.map((t) => [t.id, t]));
      const taken = new Map<number, TakeResult | undefined>([[0, await firstTake]]);
      if (weak !== undefined) taken.set(weak, await secondTake);
      const syncedScenes = scenesWithMedia.map((sc, idx) => {
        const ai = taken.get(idx);
        return {
          ...sc,
          ...(ai ? { mediaUrl: ai.url, mediaKind: 'video' as const, mediaSource: `Vídeo IA · ${ai.engine}`, continuous: true, visualPick: undefined } : {}),
          durationSec: timingMap.get(sc.id)?.durationSec || sc.durationSec,
        };
      });

      const exportPayload: ExportProjectPayload = {
        projectId: body.projectId,
        title: String(parsed.conceptTitle || topic),
        aspectRatio: aspect,
        ...(social ? { finishPreset: 'social_pro' as const } : {}),
        subtitleStyle: body.subtitleStyle || 'hormozi',
        renderMode: body.renderMode || 'ffmpeg_local',
        scriptSource: 'm2_ai',
        aiPrompt: body.aiInstruction,
        ctaText: String(parsed.ctaScreenText || 'Guarda este video para tu próximo proyecto.'),
        watermarkEnabled: Boolean(body.watermarkEnabled),
        watermarkHandle: body.watermarkHandle,
        watermarkPosition: body.watermarkPosition || 'top_right',
        styleAnchor: body.styleAnchor,
        voiceAudioUrl: ttsBatch.audioUrl,
        voiceWords: ttsBatch.words,
        musicAudioUrl: autoMusic.url,
        musicVolume: typeof body.musicVolume === 'number' ? body.musicVolume : 0.16,
        fps: body.fps || 30,
        preset: body.preset === 'veryfast' ? 'veryfast' : 'medium',
        scenes: syncedScenes,
      };

      // Step 4: Launch FFmpeg local / Cloud render job with ASS subtitles, xfade & sidechain music
      const exportResult = await renderEngine.createStudioExportJob(rec.licenseId, exportPayload, {
        idempotencyKey,
        creditCost: cost,
      });

      return reply.code(202).send({
        ok: true,
        concept: {
          provider: aiRes.provider,
          model: aiRes.model,
          conceptTitle: String(parsed.conceptTitle || topic),
          ctaScreenText: String(parsed.ctaScreenText || ''),
        },
        voice: {
          provider: ttsBatch.provider,
          audioUrl: ttsBatch.audioUrl,
          totalDurationSec: ttsBatch.totalDurationSec,
          wordsCount: ttsBatch.words.length,
        },
        scenes: syncedScenes,
        remotionComposition: buildRemotionCompatibleComposition(exportPayload, ttsBatch.totalDurationSec),
        job: exportResult.job,
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    } catch (err) {
      stopTakes = true;
      auth.refundCredits(rec, 'render', cost, {
        reason: 'render_produce_auto_failed',
        projectId: body.projectId,
      });
      return reply.code(502).send({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : 'Error en producción automática.'),
        creditsRemaining: auth.snapshot(rec).creditsRemaining,
      });
    }
  });

  /**
   * Producción local sin IA ni claves: guion de texto -> escenas (tarjetas tipográficas con el motor ffmpeg_local)
   * -> subtítulos, música sintética y exportación FFmpeg. Un solo pedido; devuelve un trabajo que se consulta
   * con GET /v1/render/jobs/:id y se descarga con /download.
   */
  /** Vista previa del plan (sin cobrar, sin crear trabajos): cómo se divide el guion en escenas. */
  app.get('/v1/render/quotas', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const llm = agentsEnabled() ? getAgentLlm(deps) : undefined;
    return {
      ok: true,
      quotas: [
        videoQuota(jobStore.listByLicense(rec.licenseId, { engine: 'render', kind: 'video_generation', limit: 1000 })),
        countedQuota('image', 'Imágenes IA', 'imágenes', getCfImages()?.remaining(), config.cloudflareAi.dailyImages),
        countedQuota('text', 'Textos IA', 'textos', llm?.quota?.(), config.cloudflareAi.dailyTexts),
        visionQuota(llm ? (llm.canUse ? llm.canUse('gemini', true) : llm.vision()) : undefined),
        (() => {
          const g = checkHostRenderGuard(LOCAL_UPLOAD_DIR);
          return {
            id: 'host' as const,
            label: 'Salud del equipo',
            level: g.throttled ? ('low' as const) : ('ok' as const),
            approx: true,
            note: g.throttled ? 'Freno activo: ' + g.reasons.join(', ') : 'CPU, RAM y disco en rango para renderizar.',
          };
        })(),
      ],
    };
  });

  app.get('/v1/render/produce-local/capabilities', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const cf = getCfImages();
    const caps = ladderCaps();
    return {
      ok: true,
      capabilities: {
        aiVideo: { available: caps.aiVideo, engines: freeVideoPicks('escena cinematica', 5).map((p) => ({ id: p.engineId, name: p.name, via: p.route?.via })), note: caps.aiVideo ? undefined : 'Ningún motor de vídeo IA gratuito conectado (GPU remota o ComfyUI).' },
        aiImage: { available: caps.aiImage, provider: cf && cf.remaining() > 0 ? `cloudflare_${cf.model.replace(/-/g, '_')}` : caps.aiImage ? 'hf_space_flux_schnell' : null, remainingToday: cf ? cf.remaining() : 0, dailyLimit: cf ? config.cloudflareAi.dailyImages : 0, protocolSource: cf ? CF_PROTOCOL_SOURCE : undefined, note: cf ? 'Cloudflare: cupo local por día UTC (se reinicia al reiniciar el Gateway); manda el límite real de Cloudflare. Respaldo: FLUX.1-schnell gratis en Hugging Face.' : caps.aiImage ? 'Sin Cloudflare: se usa FLUX.1-schnell gratis en un Space de Hugging Face (cuota diaria de GPU).' : 'Sin CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN y sin el Space gratuito de FLUX.' },
        stickman: (() => { const a = renderEngine.getVideoAdapter('stickman') as StickmanVideoAdapter | undefined; const st = a?.status(); return { available: Boolean(caps.stickman), engine: 'Stickman Video Director · B1', license: 'MIT', note: caps.stickman ? 'Instalado: animación de palitos local y gratis.' : `No disponible: ${st?.reason || 'adaptador no registrado'}.` }; })(),
        stock: { available: caps.stock, keyedSources: { pexels: keyPool.hasKeys('pexels'), pixabay: keyPool.hasKeys('pixabay') }, note: 'Las fuentes sin clave (NASA, Wikimedia…) necesitan Internet.' },
        ladder: planLadder(caps),
      },
    };
  });

  /**
   * Compuerta del guion antes de la voz: restos de instrucciones («Mostrar…», «Narración en español…») se reescriben (IA) o se
   * quitan (reglas); si no queda nada que decir, el llamador responde 422 y NO cobra. Un guion limpio pasa sin cambios.
   */
  const gateScript = async (licenseId: string, rawScript: unknown, polishMode: unknown, aiRewrite: boolean, purpose?: unknown, social = false): Promise<{ script: string; info: { source: PolishResult['source']; changed: boolean; removed: string[]; pendingRewrite?: true } } | { blocked: { ok: false; code: 'script_has_instructions'; error: string; removed: string[] } }> => {
    const sanitized = sanitizeNarrationText(rawScript || '');
    if (!sanitized) return { script: sanitized, info: { source: 'clean', changed: false, removed: [] } };
    // La IA solo reescribe cuando se pide (producir sin sceneMedia); la vista previa y producir con sceneMedia usan reglas (baratas y deterministas: los índices de escena coinciden).
    let llm = null;
    if (aiRewrite && polishMode !== 'off' && agentsEnabled()) { try { llm = getAgentLlm(deps); } catch { llm = null; } }
    const res = await polishScriptCached(llm, licenseId, sanitized, { mode: polishMode === 'off' ? 'off' : 'auto', purpose: typeof purpose === 'string' ? purpose : undefined, social, trace: { agent: 'director', licenseId } });
    if (res.blocked) return { blocked: { ok: false, code: 'script_has_instructions', error: res.blocked, removed: res.removed } };
    return { script: res.narration, info: { source: res.source, changed: res.changed, removed: res.removed, ...(!aiRewrite && polishMode !== 'off' && res.source !== 'clean' ? { pendingRewrite: true as const } : {}) } };
  };

  app.post('/v1/render/produce-local/plan', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const body = (req.body || {}) as { script?: string; visualMood?: LocalMood | 'auto'; scriptPolish?: 'auto' | 'off' };
    const gated = await gateScript(rec.licenseId, body.script, body.scriptPolish, false);
    if ('blocked' in gated) return reply.code(422).send(gated.blocked);
    try {
      const plan = planLocalProduction(gated.script, { mood: body.visualMood });
      return { ok: true, plan, script: gated.info };
    } catch (err) {
      return reply.code(400).send({ ok: false, error: err instanceof Error ? err.message : 'Guion inválido.' });
    }
  });

  app.post('/v1/render/produce-local', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    if (!config.engines.render.enabled) {
      return reply.code(503).send({ ok: false, error: 'El motor "render" está temporalmente desactivado.' });
    }
    const body = (req.body || {}) as {
      title?: string;
      script?: string;
      aspectRatio?: string;
      subtitleStyle?: 'hormozi' | 'minimalist' | 'gaming' | 'cinema';
      visualMood?: LocalMood | 'auto';
      voiceProvider?: 'none' | 'auto' | 'edge_tts' | 'local_windows' | 'gemini' | 'openai' | 'elevenlabs';
      voiceId?: string;
      voiceRate?: number;
      music?: 'none' | 'auto';
      /** Estado de ánimo SOLO para elegir la pista de música (no tiñe las imágenes). */
      musicMood?: LocalMood;
      musicAudioUrl?: string;
      musicVolume?: number;
      ctaText?: string;
      watermarkHandle?: string;
      watermarkPosition?: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';
      /** Barra de progreso superior; activada por defecto, `false` la quita. */
      progressBar?: boolean;
      idempotencyKey?: string;
      /** Una entrada por escena: text | image | video (archivo subido) | stock (búsqueda) | ai (solo con motor conectado) | ai_image (imagen IA + 2.5D) | auto (escalera de métodos). */
      sceneMedia?: unknown;
      /** Presupuesto TOTAL en USD que la persona aprueba para vídeo IA de pago en este vídeo (0 o ausente = solo gratis). */
      videoBudgetUsd?: number;
      /** Rutas que permite la estrategia del Director (intento 2 sin IA, intento 3 solo tarjetas). Ausente = todas. */
      allowedRoutes?: Partial<Record<'aiVideo' | 'aiImage' | 'stock' | 'stickman', unknown>>;
      /** Personaje PNG del catálogo; va por debajo de los subtítulos. Ausente = sin personaje. */
      character?: { id: string; mode: 'auto' | 'pause_side' | 'walk_across' | 'none' };
      /** Solo se lee `characterBeat` (una entrada por escena). */
      sceneStyle?: SceneStyle[];
      /** Mezcla decidida por el Productor; se valida aquí (sonoridad −20…−12, bajada de música −18…0). */
      audioMix?: { loudnessTarget?: number; musicDuckDb?: number };
      /** 'off' = no reescribir el guion con IA (aun así se bloquea si quedan instrucciones). */
      scriptPolish?: 'auto' | 'off';
      /** 'social_pro' = acabado para redes: stock por relevancia y preflight de calidad antes de exportar. Ausente = comportamiento de siempre. */
      finishPreset?: 'social_pro';
      /** Selección con visión y revisión previa al montaje, sin el acabado vertical (lo pide el Director en horizontal). */
      sceneReview?: boolean;
    };
    const videoBudget = { left: config.videoEngines.allowPaid ? Math.max(0, Math.min(50, Number(body.videoBudgetUsd) || 0)) : 0 };
    const socialFinish = body.finishPreset === 'social_pro';
    // Elegir los clips mirándolos y revisar las escenas antes de montar no depende del formato: en horizontal lo pide el Director.
    const socialPro = socialFinish || body.sceneReview === true;

    const idempotencyKey = readIdempotencyKey(req, body.idempotencyKey);
    const existing = jobStore.findByIdempotencyKey(rec.licenseId, idempotencyKey);
    if (existing) {
      return reply.code(200).send({ ok: true, idempotent: true, job: existing, creditsRemaining: auth.snapshot(rec).creditsRemaining });
    }

    const aspect = body.aspectRatio === '16:9' ? '16:9' : body.aspectRatio && body.aspectRatio !== '9:16' ? null : '9:16';
    if (!aspect) {
      return reply.code(400).send({ ok: false, error: 'Formato no soportado para producción local: usa 9:16 o 16:9.' });
    }
    // Compuerta del guion ANTES de cobrar y de la voz: si quedan instrucciones, 422 sin cargo.
    // Con instrucciones ya separadas (lo que se dice / lo que se ve) no se vuelve a limpiar: quitar una frase descuadraría las imágenes.
    const gated = (body as { scriptReviewed?: unknown }).scriptReviewed === true
      ? { script: sanitizeNarrationText(body.script || ''), info: { source: 'clean' as const, changed: false, removed: [] as string[] } }
      : await gateScript(rec.licenseId, body.script, body.scriptPolish, body.sceneMedia === undefined || body.sceneMedia === null, undefined, body.finishPreset === 'social_pro');
    if ('blocked' in gated) return reply.code(422).send(gated.blocked);
    const scriptInfo = gated.info;
    let plan;
    try {
      plan = planLocalProduction(gated.script, { mood: body.visualMood });
    } catch (err) {
      return reply.code(400).send({ ok: false, error: err instanceof Error ? err.message : 'Guion inválido.' });
    }

    const mediaCheck = normalizeSceneMedia(body.sceneMedia, plan.scenes.length);
    if (mediaCheck.errors.length) {
      return reply.code(400).send({ ok: false, error: mediaCheck.errors.join(' ') });
    }
    const mediaSpecs: SceneMediaSpec[] = mediaCheck.specs;

    // Con el disco casi lleno el vídeo fallaba a mitad, después de gastar la IA: se avisa antes de empezar y sin cobrar.
    const freeGb = checkHostRenderGuard(LOCAL_UPLOAD_DIR).freeDiskGb;
    if (freeGb !== undefined && freeGb < 1.5) {
      return reply.code(507).send({ ok: false, code: 'disk_full', error: `Queda muy poco espacio en el disco (${freeGb.toFixed(1)} GB). Libera al menos 2 GB y vuelve a intentarlo; no se ha gastado nada.` });
    }
    const cost = config.engines.render.creditCostGenerate;
    if (!auth.consumeCredits(rec, 'render', cost, { reason: 'render_produce_local' })) {
      return reply.code(402).send({ ok: false, error: 'Créditos insuficientes para producción local.', usage: auth.snapshot(rec) });
    }

    const parent = jobStore.create({
      engine: 'render',
      kind: 'composition_export',
      provider: 'ffmpeg_local',
      model: 'ffmpeg_local/produce-local',
      licenseId: rec.licenseId,
      idempotencyKey,
      creditCost: cost,
    });
    const logs: string[] = [`Guion dividido en ${plan.scenes.length} escenas (~${plan.totalDurationSec}s). Las escenas con IA o stock solo se usan si hay motor o claves; si no, tarjeta de texto con el motivo anotado.`];
    const note = (msg: string, progress?: number) => {
      logs.push(msg);
      jobStore.update(parent.id, { logs: [...logs], ...(progress !== undefined ? { progress } : {}) });
    };
    jobStore.update(parent.id, {
      status: 'processing',
      progress: 3,
      logs: [...logs],
      result: { engine: 'ffmpeg_local', mode: 'produce_local', aiUsed: false, plan, script: scriptInfo },
    });
    const sayRender = (state: 'working' | 'done' | 'error', text: string) => { try { activityBus.emit({ licenseId: rec.licenseId, stage: 'render', state, jobId: parent.id, text }); } catch { /* el bus nunca rompe el render */ } };
    sayRender('working', `Render iniciado: ${plan.scenes.length} escenas`);

    const failParent = (message: string) => {
      const cur = jobStore.get(parent.id);
      if (!cur || cur.status === 'cancelled' || cur.status === 'failed') return;
      jobStore.update(parent.id, { status: 'failed', error: redactSecrets(message) });
      sayRender('error', 'Render: no se pudo terminar el vídeo');
      if (!cur.creditsRefunded) {
        auth.refundCredits(rec, 'render', cost, { reason: 'render_produce_local_failed' });
        jobStore.update(parent.id, { creditsRefunded: true });
      }
    };
    const cancelled = () => jobStore.get(parent.id)?.status === 'cancelled';
    const waitChild = async (id: string, timeoutMs: number, label: string, onTick?: (p: number) => void) => {
      const t0 = Date.now();
      for (;;) {
        if (cancelled()) throw new Error('Cancelado por el usuario.');
        const cur = jobStore.get(id);
        if (!cur) throw new Error(`${label}: el trabajo desapareció.`);
        // refreshJob consulta al adaptador de vídeo (los clips locales se completan al consultarlos)
        const j = await renderEngine.refreshJob(cur);
        if (j.status === 'completed') return j;
        if (j.status === 'failed' || j.status === 'cancelled') throw new Error(`${label}: ${j.error || j.status}`);
        if (Date.now() - t0 > timeoutMs) throw new Error(`${label}: tiempo de espera agotado.`);
        onTick?.(j.progress || 0);
        await new Promise((r) => setTimeout(r, 400));
      }
    };

    void (async () => {
      try {
        const keyBase = idempotencyKey || parent.id;
        // 1) Voz opcional (si falla, se continúa sin voz y queda anotado)
        let voiceAudioUrl: string | undefined;
        let voiceWords: Array<{ w: string; start: number; end: number }> | undefined;
        const scenes = plan.scenes.map((s) => ({ ...s }));
        if (body.voiceProvider && body.voiceProvider !== 'none') {
          try {
            const batch = await renderEngine.synthesizeSceneBatch(
              {
                scenes: scenes.map((s) => ({ id: `sc-local-${s.index + 1}`, narration: s.text })),
                provider: body.voiceProvider,
                voiceId: body.voiceId,
                // Para redes, un punto más ágil. 1 es «normal» (el valor por defecto del Productor), no una petición.
                rate: body.finishPreset === 'social_pro' && (body.voiceRate === undefined || body.voiceRate === 1) ? 1.08 : body.voiceRate,
              },
              rec.licenseId
            );
            const timing = new Map(batch.sceneTimings.map((t) => [t.id, t.durationSec]));
            scenes.forEach((s) => {
              const d = timing.get(`sc-local-${s.index + 1}`);
              if (d && d > 0) s.durationSec = Math.max(1, d);
            });
            voiceAudioUrl = batch.audioUrl;
            voiceWords = batch.words;
            if (body.finishPreset === 'social_pro' && batch.wordsEstimated) {
              // En MP3 ligero caben también los vídeos largos.
              const audioBase64 = await extractAudioBase64(resolveSafeFile(LOCAL_UPLOAD_DIR, path.basename(batch.audioUrl)), config.ffmpegBin);
              const exact = audioBase64 && await exactVoiceWords((p) => ctx.aiEngine.transcribe(p), { audioBase64, mimeType: 'audio/mpeg', script: scenes.map((s) => s.text).join(' ') });
              if (exact) { voiceWords = exact; note('Subtítulos sincronizados escuchando la voz.'); }
            }
            note(`Voz sintetizada (${batch.provider}).`, 8);
          } catch (err) {
            note(`Voz no disponible, se continúa sin voz: ${redactSecrets(err instanceof Error ? err.message : String(err))}`, 8);
          }
        }

        // 2) Un medio por escena: tu imagen/clip, archivo público o stock, IA (solo si hay motor conectado) o,
        //    si no hay nada de eso (o falla), una tarjeta tipográfica con el motivo anotado. Nunca se sustituye en silencio.
        // social_pro: nitidez y fluidez con herramientas locales gratuitas, con tope por recurso y por vídeo. Si falta tiempo, vale el original.
        let enhanceLeftMs = 240_000;
        const saveRemoteAsset = async (item: UnifiedMediaItem, sceneSec: number): Promise<{ url: string; kind: 'image' | 'video'; enhanced?: string[] }> => {
          const { buffer, contentType } = await mediaEngine.fetchProxiedAsset(item.downloadUrl);
          const declaredType = contentType.split(';')[0].trim().toLowerCase();
          const signatureType = detectMediaType(buffer);
          if (!signatureType) throw new Error(`firma de archivo no reconocida (Content-Type: ${declaredType || 'desconocido'})`);
          const ct = signatureType;
          const extMap: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' };
          const ext = extMap[ct];
          if (!ext) throw new Error(`tipo no utilizable (${ct || 'desconocido'})`);
          if (buffer.byteLength > 150 * 1024 * 1024) throw new Error('el archivo supera 150 MB');
          ensureTempDirs();
          const assetId = `up_${crypto.randomBytes(8).toString('hex')}.${ext}`;
          const dest = resolveSafeFile(LOCAL_UPLOAD_DIR, assetId);
          fs.writeFileSync(dest, buffer);
          const kind = ext === 'mp4' || ext === 'webm' ? 'video' : 'image';
          stateStore.saveAsset({ id: assetId, licenseId: rec.licenseId, kind, provider: 'stock_download', url: `/v1/media/uploads/${assetId}`, localPath: dest, createdAt: new Date().toISOString() });
          if (body.finishPreset === 'social_pro' && enhanceLeftMs > 0 && !cancelled()) {
            const t0 = Date.now();
            const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_enh_'));
            try {
              const r = await enhanceAsset({ file: dest, kind, aspect, sceneSec, ffmpegBin: config.ffmpegBin, workDir: work, maxMs: Math.min(90_000, enhanceLeftMs) });
              if (r.applied.length && r.file !== dest) {
                const betterId = `up_${crypto.randomBytes(8).toString('hex')}${path.extname(r.file)}`;
                const better = resolveSafeFile(LOCAL_UPLOAD_DIR, betterId);
                try { fs.copyFileSync(r.file, better); } catch (err) { fs.rmSync(better, { force: true }); throw err; }
                stateStore.saveAsset({ id: betterId, licenseId: rec.licenseId, kind, provider: 'stock_download', url: `/v1/media/uploads/${betterId}`, localPath: better, createdAt: new Date().toISOString() });
                return { url: `/v1/media/uploads/${betterId}`, kind, enhanced: r.applied };
              }
            } catch { /* vale el original */ } finally {
              enhanceLeftMs -= Date.now() - t0;
              try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* temporal */ }
            }
          }
          return { url: `/v1/media/uploads/${assetId}`, kind };
        };

        type Resolved = { kind: 'text' | 'image' | 'video'; url?: string; report: SceneSourceReport & { enhanced?: string[]; rejections?: StockRejection[] } };
        let autoAiVideoUsed = 0;
        const planHasAi = mediaSpecs.some((m) => m.kind === 'ai');
        // social_pro: estado por escena del ranking de stock y del re-resolve de la preflight (sin el preset no se toca).
        const stockPicks = new Map<number, string[]>();
        const stockRelevance = new Map<number, { score: number; title?: string }>();
        const rejectedStock = new Map<number, Set<string>>();
        let retryFreeOnly = false;
        // social_pro: elegir el clip MIRANDO las miniaturas (Gemini gratis). Sin Gemini o sin cupo, todo sigue como siempre.
        const visionLlm: AgentLlm | null = (() => { if (!socialPro || !agentsEnabled()) return null; try { return getAgentLlm(deps); } catch { return null; } })();
        const visionOn = (): boolean => !!visionLlm && (visionLlm.canUse ? visionLlm.canUse('gemini', true) : visionLlm.vision());
        const thumbToJpeg = createToJpeg(config.ffmpegBin);
        let visionCalls = 0; // por vídeo (máx. 32)
        let visionNulls = 0; // respuestas null seguidas (con 2 no se vuelve a llamar en este vídeo)
        let thumbFails = 0; // veces seguidas sin ninguna miniatura utilizable (con 3 se deja de mirar)
        let lookMs = 0; // tiempo total mirando miniaturas en este vídeo
        const storyText = scenes.map((s) => s.text).join(' ');
        // Búsquedas ya hechas cuyo mejor archivo no encajaba: se usan solo si la IA tampoco puede con la escena.
        const stockFound = new Map<number, Resolved | string>();
        const LOOK_BUDGET_MS = 180_000;
        const tryStock = async (sc: (typeof scenes)[number], spec: SceneMediaSpec, requested: SceneSourceKind = 'stock', /** Solo vídeos que la visión apruebe con esta nota; si no hay, se devuelve el motivo sin descargar nada. */ approvedMin?: number): Promise<Resolved | string> => {
          const n = sc.index + 1;
          const query = spec.query || (spec.kind === 'auto' ? spec.prompt : undefined) || sc.text;
          type StockItems = Awaited<ReturnType<typeof mediaEngine.search>>['items'];
          const downloadErrors: string[] = [];
          let videoQuery = query;
          let photoQuery = query;
          let videoItems: StockItems = [];
          let photoItems: StockItems = [];
          let lowRelevance = 0;
          const rejections: StockRejection[] = [];
          let usedLowRelevance = false;
          // Elegir mirando: estado de ESTA escena (máx. 4 llamadas: 3 búsquedas de vídeo y 1 de fotos; cada búsqueda, solo si la visión rechazó la anterior).
          const queries = socialPro && spec.queries?.length ? [query, ...spec.queries.filter((q) => q.toLowerCase() !== query.toLowerCase())].slice(0, 3) : [query];
          let sceneVisionCalls = 0;
          let lookOutcome: 'picked' | 'none' | 'cant' | undefined;
          let visionRejected = false;
          let forceLow = false;
          let visualPickInfo: { id: string; score: number; reason: string; query: string } | undefined;
          let lastPickId: string | undefined;
          let enhancedInfo: string[] | undefined;
          const seenIds = new Set<string>(); // lo que la visión ya rechazó para esta escena

          const attemptStock = async (items: StockItems, preferVideo: boolean, relevanceQuery: string, look?: { query: string }): Promise<Resolved | undefined> => {
            const recentStock = loadRecentAssetUrls(250);
            const freshItems = items.filter((item) => !recentStock.has(item.downloadUrl) && !usedUrlsInRender.has(item.downloadUrl));
            let pool = freshItems.length >= 2 ? freshItems : items.slice();
            const rankedScore = new Map<string, number>();
            // Lista negra (siempre) + relevancia con palabras en inglés (social_pro): cada descarte deja su motivo en `rejections`.
            // La 2.ª y la 3.ª búsqueda se puntúan con sus propias palabras, no con las de la primera.
            const kw = relevanceKeywordsFor({ text: spec.show || sc.text, directorQuery: look && look.query !== queries[0] ? look.query : spec.query || spec.prompt, engineQuery: relevanceQuery });
            const sel = selectStock(pool, candidateFromMediaItem, kw, aspect, { socialPro, rejectedUrls: rejectedStock.get(sc.index) });
            if (look || !visionRejected) {
              rejections.push(...sel.rejections);
              lowRelevance += sel.rejections.filter((r) => r.reason === 'relevancia' || r.reason === 'relleno').length;
            }
            const lowIds = new Set(sel.ranked.filter((r) => r.low).map((r) => r.item.id));
            sel.ranked.forEach((r) => rankedScore.set(r.item.id, r.score));
            pool = sel.ranked.map((r) => r.item);
            // Sin preset: pickStockItem puede devolver undefined si ningún título coincide con la consulta; entonces vale el mejor por orientación (como siempre).
            const pickOne = (p: StockItems) => (socialPro ? p[0] : (pickStockItem(p, aspect, preferVideo, relevanceQuery) ?? pickStockItem(p, aspect, preferVideo)));

            for (let skip = 0; skip < (spec.variant || 0) && pool.length > 1; skip++) {
              const best = pickOne(pool);
              if (!best) break;
              pool = pool.filter((item) => item.id !== best.id);
            }

            if (look && visionLlm && visionOn()) {
              const before = pool.length;
              pool = pool.filter((p) => !seenIds.has(p.id));
              if (!pool.length && (before || (items.length && sceneVisionCalls))) { lookOutcome = 'none'; return undefined; }
              const cands = pool.slice(0, 4).map((p) => ({ id: p.id, previewUrl: p.previewUrl || '', title: p.title || '' }));
              if (!cands.length || sceneVisionCalls >= 4 || visionCalls >= 32 || visionNulls >= 2 || thumbFails >= 3 || lookMs >= LOOK_BUDGET_MS || cancelled()) {
                lookOutcome = 'cant';
              } else {
                sceneVisionCalls++;
                visionCalls++;
                // Unas miniaturas rotas no son falta de cupo: solo cuentan las veces que se preguntó de verdad.
                let asked = false;
                const lookStart = Date.now();
                const eye: AgentLlm = { ...visionLlm, json: (p) => { asked = true; return visionLlm.json(p); } };
                const vp = await pickByLooking({ llm: eye, fetchImage: async (u) => (await mediaEngine.fetchProxiedAsset(u, THUMB_LIMITS)).buffer, toJpeg: thumbToJpeg }, judgeText(sc.text, spec.show), cands, storyText);
                lookMs += Date.now() - lookStart;
                thumbFails = asked ? 0 : thumbFails + 1;
                if (!vp) {
                  if (asked) visionNulls++; else { sceneVisionCalls--; visionCalls--; }
                  lookOutcome = 'cant';
                } else {
                  visionNulls = 0;
                  if (vp.id === null || vp.score < (approvedMin ?? 0)) {
                    lookOutcome = 'none';
                    visionRejected = true;
                    for (const id of vp.checked) seenIds.add(id);
                    return undefined;
                  }
                  lookOutcome = 'picked';
                  const chosen = pool.find((p) => p.id === vp.id);
                  if (chosen) {
                    pool = [chosen, ...pool.filter((p) => p.id !== chosen.id)];
                    visualPickInfo = { id: chosen.id, score: vp.score, reason: vp.reason, query: look.query };
                  }
                }
              }
            }

            if (approvedMin && lookOutcome !== 'picked') return undefined;

            for (let attempt = 0; attempt < (approvedMin ? 1 : 3); attempt++) {
              const pick = pickOne(pool);
              if (!pick) break;
              pool = pool.filter((item) => item.id !== pick.id);
              lastPickId = pick.id;
              usedLowRelevance = lowIds.has(pick.id) || forceLow;
              if (socialPro) {
                stockPicks.set(sc.index, [...(stockPicks.get(sc.index) ?? []), pick.downloadUrl]);
                stockRelevance.set(sc.index, { score: rankedScore.get(pick.id) ?? 0, ...(pick.title ? { title: pick.title } : {}) });
              }

              try {
                const saved = await saveRemoteAsset(pick, sc.durationSec);
                enhancedInfo = saved.enhanced;
                if (saved?.url) recordRecentAssetUrl(saved.url, 250);
                if (pick?.downloadUrl) recordRecentAssetUrl(pick.downloadUrl, 250);
                const stockCredit = formatCredit(pick);
                const usedKind = saved.kind === 'video' ? 'stock_video' : 'stock_photo';
                // El archivo se queda real: la IA solo hace las escenas que el plan le pide (antes gastaba aquí el cupo de las demás).
                try {
                  const srcLocal = resolveSafeFile(LOCAL_UPLOAD_DIR, path.basename(saved.url));
                  const dims = aspect === '9:16' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
                  const xfId = `up_${crypto.randomBytes(8).toString('hex')}.mp4`;
                  const xfPath = resolveSafeFile(LOCAL_UPLOAD_DIR, xfId);
                  await renderParallaxClip(config.ffmpegBin, {
                    inputPath: srcLocal,
                    outputPath: xfPath,
                    ...dims,
                    durationSec: Math.min(15, Math.max(3, Math.ceil(sc.durationSec) + 1)),
                    variant: spec.camera ?? parallaxVariantFor(sc.index),
                    layout: 'cover',
                  });
                  stateStore.saveAsset({ id: xfId, licenseId: rec.licenseId, kind: 'video', provider: 'stock_ai_local_xf', url: `/v1/media/uploads/${xfId}`, localPath: xfPath, createdAt: new Date().toISOString() });
                  return {
                    kind: 'video',
                    url: `/v1/media/uploads/${xfId}`,
                    report: {
                      scene: n,
                      requested,
                      used: usedKind,
                      credit: `${stockCredit} -> transformado local (IA video sin cuota ZeroGPU)`,
                    },
                  };
                } catch (xfErr) {
                  downloadErrors.push("xf: " + redactSecrets(xfErr instanceof Error ? xfErr.message : String(xfErr)));
                  if (saved && saved.kind === "video" && saved.url) {
                    return { kind: "video", url: saved.url, report: { scene: n, requested, used: "stock_video", credit: stockCredit } };
                  }
                }
              } catch (err) {
                const dlMsg = redactSecrets(err instanceof Error ? err.message : String(err));
                downloadErrors.push(`${pick.source}: ${dlMsg}`);
                rejections.push({ id: pick.id, ...(pick.title ? { title: pick.title } : {}), source: pick.source, reason: 'descarga', detail: dlMsg.slice(0, 80) });
              }
            }
            return undefined;
          };

          // Escena resuelta: añade los rechazos al informe y marca «relevancia baja» si se usó el respaldo.
          const decorate = (r: Resolved | undefined): Resolved | undefined => {
            if (!r) return r;
            if (rejections.length) r.report.rejections = rejections.slice(0, 20);
            if (enhancedInfo?.length) r.report.enhanced = enhancedInfo;
            if (usedLowRelevance && (r.report.used === 'stock_video' || r.report.used === 'stock_photo')) r.report.credit = `${r.report.credit || ''} · relevancia baja`.trim();
            if (visualPickInfo && lastPickId === visualPickInfo.id && (r.report.used === 'stock_video' || r.report.used === 'stock_photo')) r.report.visualPick = { score: visualPickInfo.score, reason: visualPickInfo.reason, query: visualPickInfo.query };
            return r;
          };
          const rejectionText = () => summarizeRejections(rejections).join(' | ');
          try {
            const searchVideos = async (q: string): Promise<{ items: StockItems; query: string } | null> => {
              try {
                const foundVideos = await mediaEngine.search({ query: q, type: 'video', aspect, limit: 24, smartTranslate: true });
                if (foundVideos.items.filter((i) => i.type === 'video').length < 6 && sc.text && (spec.show || sc.text) !== q) {
                  const altVideos = await mediaEngine.search({ query: spec.show?.slice(0, 120) || sc.text, type: 'video', aspect, limit: 24, smartTranslate: true }).catch(() => null);
                  if (altVideos && Array.isArray(altVideos.items) && altVideos.items.length) {
                    const seenIds = new Set(foundVideos.items.map((x) => x.id));
                    for (const extra of altVideos.items) {
                      if (!seenIds.has(extra.id)) { seenIds.add(extra.id); foundVideos.items.push(extra); }
                    }
                  }
                }
                return { items: foundVideos.items.filter((item) => item.type === 'video'), query: foundVideos.query || q };
              } catch (err) {
                downloadErrors.push(`video search: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
                return null;
              }
            };
            const searchPhotos = async (q: string): Promise<{ items: StockItems; query: string } | null> => {
              try {
                const foundPhotos = await mediaEngine.search({ query: q, type: 'photo', aspect, limit: 24, smartTranslate: true });
                return { items: foundPhotos.items.filter((item) => item.type === 'photo'), query: foundPhotos.query || q };
              } catch (err) {
                downloadErrors.push(`photo search: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
                return null;
              }
            };
            // Una pasada por tipo: la 1.ª consulta (ya hecha) y, SOLO si la visión rechazó todo, la 2.ª y la 3.ª.
            const runType = async (type: 'video' | 'photo', first: StockItems, firstQuery: string): Promise<Resolved | undefined> => {
              const isVideo = type === 'video';
              lookOutcome = undefined;
              visionRejected = false;
              let r = decorate(await attemptStock(first, isVideo, firstQuery, { query: queries[0] }));
              for (let qi = 1; !r && lookOutcome === 'none' && qi < queries.length && !cancelled(); qi++) {
                const found = await (isVideo ? searchVideos(queries[qi]) : searchPhotos(queries[qi]));
                if (!found) break;
                r = decorate(await attemptStock(found.items, isVideo, found.query, { query: queries[qi] }));
              }
              return r;
            };
            // Nada convenció a la visión (ni vídeos ni fotos): el orden de hoy, marcado como «relevancia baja».
            const leastBad = async (type: 'video' | 'photo', items: StockItems, q: string): Promise<Resolved | undefined> => {
              visionRejected = true;
              forceLow = true;
              try { return decorate(await attemptStock(items, type === 'video', q)); } finally { forceLow = false; }
            };

            const v0 = await searchVideos(query);
            if (v0) { videoQuery = v0.query; videoItems = v0.items; }
            const videoResult = await runType('video', videoItems, videoQuery);
            if (videoResult) return videoResult;
            if (approvedMin) return 'ningún vídeo de archivo contaba la frase';
            const videosRejected = visionRejected;

            const p0 = await searchPhotos(query);
            if (p0) { photoQuery = p0.query; photoItems = p0.items; }
            const photoResult = await runType('photo', photoItems, photoQuery);
            if (photoResult) return photoResult;
            const photosRejected = visionRejected;
            const last = (videosRejected ? await leastBad('video', videoItems, videoQuery) : undefined) ?? (photosRejected ? await leastBad('photo', photoItems, photoQuery) : undefined);
            if (last) return last;

            if (socialPro && lowRelevance > 0 && !downloadErrors.length) return `Stock descartado por poca relevancia: ${lowRelevance} resultado(s) por debajo de ${MIN_RELEVANCE}/100 para «${query.slice(0, 40)}». Rechazados: ${rejectionText()}`.slice(0, 700);
            return videoItems.length || photoItems.length
              ? `Stock download failed. Videos: ${videoItems.length}; photos: ${photoItems.length}. Errors: ${downloadErrors.join(" | ") || 'ninguno'}. Rechazados: ${rejectionText() || 'ninguno (sin candidatos utilizables)'}`.slice(0, 700)
              : `No stock results for "${query.slice(0, 40)}". Check media sources and connectivity.`;
          } catch (err) {
            return `Stock search unavailable: ${redactSecrets(err instanceof Error ? err.message : String(err))}`.slice(0, 200);
          }
        };
        // social_pro sin presupuesto de pago: los motores gratuitos fallan o tardan mucho, así que solo se prueban en las escenas clave y con tope.
        // Sin el acabado, cualquier escena puede intentarlo como siempre, pero el vídeo entero no espera más de 15 minutos.
        const aiBudget = videoBudget.left > 0 ? undefined : socialPro ? createAiSceneBudget(mediaSpecs) : createAiSceneBudget(mediaSpecs, { sceneMs: AI_VIDEO_MS, videoMs: AI_VIDEO_MS, anyScene: true });
        // Fotogramas iniciales de las tomas IA: con Cloudflare (gratis) no gastan cupo de GPU y mantienen a los personajes entre escenas.
        const cfForKeyframes = getCfImages();
        const keyframes = cfForKeyframes ? new KeyframeStudio(cfForKeyframes, config.ffmpegBin) : undefined;
        // Continuidad entre motores: la toma que sigue a otra arranca en su último fotograma, la haya hecho el motor que sea.
        const takeChain = new TakeChain((clip) => lastFrame(config.ffmpegBin, clip));
        const makeKeyframe = async (scene: number, spec: SceneMediaSpec, prompt: string): Promise<string | undefined> => {
          try {
            const linked = await takeChain.startFor(scene, spec.continues && !spec.variant);
            if (linked) note(`Escena ${scene + 1}: continúa desde el último fotograma de la escena ${scene}.`);
            const img = linked ?? await keyframes?.make(prompt, spec.cast ?? [], aspect === '9:16' ? { width: 576, height: 1024 } : { width: 1024, height: 576 });
            if (!img) return undefined;
            ensureTempDirs();
            const id = `up_${crypto.randomBytes(8).toString('hex')}.${img.ext}`;
            const pth = resolveSafeFile(LOCAL_UPLOAD_DIR, id);
            fs.writeFileSync(pth, img.buffer);
            stateStore.saveAsset({ id, licenseId: rec.licenseId, kind: 'image', provider: 'cloudflare_flux', url: `/v1/media/uploads/${id}`, localPath: pth, createdAt: new Date().toISOString() });
            return `/v1/media/uploads/${id}`;
          } catch (err) {
            note(`Fotograma inicial con referencias no disponible (${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 120)}): el motor crea el suyo.`);
            return undefined;
          }
        };
        const tryAiVideo = async (sc: (typeof scenes)[number], spec: SceneMediaSpec, requested: SceneSourceKind, fromImage?: string): Promise<Resolved | string> => {
          const n = sc.index + 1;
          const refused = aiBudget?.refuse(sc.index);
          if (refused) return refused;
          const aiPrompt = `${hideClockFace(spec.prompt || sc.text)}${spec.variant ? `, alternative take ${spec.variant + 1}, different framing and composition` : ''}`;
          const depletedZeroGpuMotors = new Set<string>();
          const picks = [...freeVideoPicks(aiPrompt, 4, aspect), ...(videoBudget.left > 0 ? paidVideoPicks(aiPrompt) : [])]
            .sort((a, b) => motorWeightByName(`${b.engineId} ${b.name} ${b.route?.model || ''}`) - motorWeightByName(`${a.engineId} ${a.name} ${a.route?.model || ''}`));
          if (!picks.length) return config.videoEngines.allowPaid ? 'ningún motor de vídeo IA disponible (gratis o dentro del presupuesto)' : 'ningún motor de IA gratuito está conectado; los de pago están bloqueados (VF_ALLOW_PAID_VIDEO_ENGINES=0)';
          const aiCost = config.engines.render.creditCostGenerate;
          const failures: string[] = [];
          let keyframe = fromImage;
          for (const pick of picks) {
            if (depletedZeroGpuMotors.has(pick.engineId) || aiBudget?.isDead(pick.engineId)) continue;
            if (cancelled() || aiBudget?.refuse(sc.index)) break;
            const aiStart = Date.now();
            if (!auth.consumeCredits(rec, 'render', aiCost, { reason: 'render_produce_local_ai_scene' })) return 'créditos insuficientes para la escena con IA';
            // Los gratuitos llegan a 10 s (cada motor aplica su propio máximo); los de pago se quedan en 8 para no encarecer.
            const dur = Math.min(pick.route!.paid ? 8 : 10, Math.max(3, Math.ceil(sc.durationSec)));
            let costApproval: { provider: string; maxUsd: number } | undefined;
            if (pick.route!.paid) {
              const est = estimateActionCostUsd({ action: 'video_generation', provider: pick.route!.via, model: pick.route!.model, durationSec: dur }).estimatedCostUsd;
              if (!(est > 0) || est > videoBudget.left) {
                auth.refundCredits(rec, 'render', aiCost, { reason: 'render_produce_local_ai_scene_budget' });
                failures.push(`${pick.name}: ~${est.toFixed(2)} USD supera el presupuesto restante (${videoBudget.left.toFixed(2)} USD)`);
                continue;
              }
              costApproval = { provider: pick.route!.via, maxUsd: est };
              videoBudget.left = Number((videoBudget.left - est).toFixed(2)); // se descuenta al enviar: nunca se pasa del total aprobado
            }
            let childId: string | undefined;
            try {
              // Los Spaces que animan una imagen reciben el fotograma ya hecho (uno por escena, lo comparten los motores de respaldo).
              const animates = pick.route!.via === 'hf_space' && HF_SPACE_MODELS.find((m) => m.id === pick.route!.model)?.input !== 't2v';
              if (animates && !keyframe) keyframe = await makeKeyframe(sc.index, spec, aiPrompt);
              const created = await renderEngine.createVideoGenerationJob(
                rec.licenseId,
                { provider: pick.route!.via, model: pick.route!.model, prompt: motionPrompt(aiPrompt, Boolean(spec.cast?.length)), ...(animates && keyframe ? { imageUrl: keyframe } : {}), aspectRatio: aspect, durationSec: dur, duration: dur, ...(costApproval ? { costApproval } : {}) },
                { idempotencyKey: `${keyBase}-ai-${sc.index}-${pick.engineId}`, creditCost: aiCost, strictProvider: true }
              );
              childId = created.job.id;
              const done = await waitChild(created.job.id, aiBudget ? Math.max(0, aiBudget.waitMs(sc.index) - (Date.now() - aiStart)) : 900_000, `Escena ${n} (IA · ${pick.name})`);
              if (!done.outputUrl) throw new Error('el motor no devolvió archivo');
              aiBudget?.spend(sc.index, Date.now() - aiStart);
              // Agente de calidad: los clips IA suelen salir a 16 fps; se suavizan si hay herramienta (RIFE o FFmpeg).
              const smooth = await ctx.toolRunner.smoothIfNeeded(done.outputUrl, rec.licenseId).catch(() => ({ url: done.outputUrl as string, note: undefined as string | undefined }));
              try { takeChain.remember(sc.index, resolveSafeFile(LOCAL_UPLOAD_DIR, path.basename(smooth.url))); } catch { /* sin archivo local no hay continuidad */ }
              return { kind: 'video', url: smooth.url, report: { scene: n, requested, used: 'ai', credit: `Generado por IA · ${pick.name}${costApproval ? ` · de pago, tope ${costApproval.maxUsd.toFixed(2)} USD` : ' · gratis'}${smooth.note ? ` · ${smooth.note}` : ''}${failures.length ? ` (tras fallar: ${failures.length})` : ''}` } };
            } catch (err) {
              aiBudget?.spend(sc.index, Date.now() - aiStart, pick.engineId);
              await settleFailedAiJob({
                get: () => (childId ? jobStore.get(childId) : undefined),
                cancel: (job) => renderEngine.cancelJob(job),
                refund: () => auth.refundCredits(rec, 'render', aiCost, { reason: 'render_produce_local_ai_scene_failed' }),
              });
              failures.push(`${pick.name}: ${redactSecrets(err instanceof Error ? err.message : String(err))}`.slice(0, 90));
            }
          }
          return `la IA no pudo generar la escena (${failures.join(' | ') || 'los motores gratuitos ya fallaron en este vídeo'})`;
        };
        // Imagen IA (Cloudflare, gratis con cupo) + movimiento 2.5D en tu CPU. NO es vídeo generativo: es una imagen animada.
        const seenImageHashes: string[] = [];
        const RECENT_ASSETS_FILE = path.join(assetIndexDir(), 'recent-used-assets.json');
function loadRecentAssetUrls(maxItems = 180): Set<string> {
  try {
    if (!fs.existsSync(RECENT_ASSETS_FILE)) return new Set<string>();
    const raw = JSON.parse(fs.readFileSync(RECENT_ASSETS_FILE, 'utf8'));
    if (!Array.isArray(raw)) return new Set<string>();
    return new Set<string>(raw.slice(-maxItems).filter((u: unknown): u is string => typeof u === 'string' && u.length > 0));
  } catch {
    return new Set<string>();
  }
}
function recordRecentAssetUrl(url: string, maxItems = 180): void {
  try {
    if (!url || typeof url !== 'string') return;
    fs.mkdirSync(path.dirname(RECENT_ASSETS_FILE), { recursive: true });
    let list: string[] = [];
    if (fs.existsSync(RECENT_ASSETS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(RECENT_ASSETS_FILE, 'utf8'));
      if (Array.isArray(raw)) list = raw.filter((u: unknown): u is string => typeof u === 'string' && u.length > 0);
    }
    list = list.filter((u) => u !== url);
    list.push(url);
    fs.writeFileSync(RECENT_ASSETS_FILE, JSON.stringify(list.slice(-maxItems), null, 2), 'utf8');
  } catch {}
}

const reuseLibrary = new AssetReuseLibrary();
        const usedUrlsInRender = new Set<string>();
        try {
          const existingAssets = (stateStore as unknown as { getAssets?: () => Array<{ id: string; url: string; localPath?: string; kind: 'image' | 'video' | 'audio'; provider?: string }> }).getAssets?.() ?? [];
          for (const ast of existingAssets) {
            if ((ast.kind === 'image' || ast.kind === 'video') && ast.localPath && ast.url) {
              reuseLibrary.record({
                id: ast.id,
                url: ast.url,
                localPath: ast.localPath,
                kind: ast.kind,
                provider: ast.provider || 'project_asset',
                prompt: ast.id,
                aspect,
              });
            }
          }
        } catch {
          // Continuar si stateStore no expone getAssets
        }
        const tryAiImage = async (sc: (typeof scenes)[number], spec: SceneMediaSpec, requested: SceneSourceKind): Promise<Resolved | string> => {
          const n = sc.index + 1;
          const cf = getCfImages();
          const hfs = renderEngine.getVideoAdapter('hf_space') as HfSpaceVideoAdapter | undefined;
          const useCf = Boolean(cf && cf.remaining() > 0);
          const localSdReady = Boolean(resolveLocalSdPaths());
          if (!useCf && (!hfs || hfs.coolingDown(FLUX_ID)) && !localSdReady) return cf ? 'cupo diario de imágenes IA agotado (Cloudflare) y FLUX gratuito de Hugging Face no disponible' : 'imagen IA no disponible: sin Cloudflare (CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN) y FLUX gratuito de Hugging Face en espera';
          // Mismo contrato para los dos generadores: { buffer, ext, model, width, height }.
          const gen = {
            remaining: () => (useCf ? cf!.remaining() : hfs && !hfs.coolingDown(FLUX_ID) ? 1 : localSdReady ? 1 : 0),
            generate: async (prompt: string, size: { width: number; height: number; seed?: number }) => {
              if (useCf) return cf!.generate(prompt, size);
              if (hfs && !hfs.coolingDown(FLUX_ID)) {
                              try {
                                const k = await hfs.keyframe(prompt, aspect, size);
                                return { buffer: k.buf, ext: k.ext, model: 'flux-1-schnell-hf-space', width: k.width, height: k.height };
                              } catch (hfErr) {
                                if (!localSdReady) throw hfErr;
                              }
                            }
                            const cpuSize = aspect === '9:16' ? { width: 512, height: 896 } : { width: 896, height: 512 };
                            return generateLocalSdImage(prompt, { width: cpuSize.width, height: cpuSize.height, seed: size.seed, steps: 4, cfgScale: 1.0 });
            },
          };
          try {
            const basePrompt = `${hideClockFace(spec.prompt || sc.text).slice(0, 900)}${spec.variant ? `, alternative take ${spec.variant + 1}, different framing and composition` : ''}`;
            // Tamaño pedido a la IA: lado largo configurable (por defecto 1536) con la proporción del vídeo; así no se recorta un cuadrado.
            const long = config.cloudflareAi.imageLongSide;
            const short = Math.round((long * 9) / 16 / 16) * 16;
            const size = aspect === '9:16' ? { width: short, height: long } : { width: long, height: short };
            let img: { buffer: Buffer; ext: string; model?: string; width?: number; height?: number };
            try {
              img = await gen.generate(basePrompt, size);
            } catch (e) {
              // HTTP 400 = Cloudflare rechazó ese prompt (p. ej. filtro de seguridad): se reintenta una vez con un prompt más simple.
              if ((e as { status?: number }).status !== 400) throw e;
              img = await gen.generate(`${basePrompt.split('. ')[0].slice(0, 300)}. Clean composition, sharp focus, no text`, size);
            }
            ensureTempDirs();
            const dims = aspect === '9:16' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
            const saveImg = (im: { buffer: Buffer; ext: string }): string => {
              const id = `up_${crypto.randomBytes(8).toString('hex')}.${im.ext}`;
              const pth = resolveSafeFile(LOCAL_UPLOAD_DIR, id);
              fs.writeFileSync(pth, im.buffer);
              stateStore.saveAsset({ id, licenseId: rec.licenseId, kind: 'image', provider: useCf ? 'cloudflare_flux' : 'hf_space_flux', url: `/v1/media/uploads/${id}`, localPath: pth, createdAt: new Date().toISOString() });
              return pth;
            };
            let imgPath = saveImg(img);
            // Control de calidad antes del montaje: borrosa / oscura / quemada / repetida → se regenera UNA vez (si queda cupo).
            let qc: ImageQc | null = await analyzeImage(config.ffmpegBin, imgPath, dims, seenImageHashes).catch(() => null);
            let regenerated = false;
            if (qc && !qc.ok && gen.remaining() > 0) {
              const img2 = await gen.generate(`${basePrompt}. Tack-sharp focus, crisp detail, everything in focus, no motion blur, well exposed, different composition`, { ...size, seed: crypto.randomInt(1, 2 ** 31 - 1) }).catch(() => null);
              if (img2) {
                const p2 = saveImg(img2);
                const qc2 = await analyzeImage(config.ffmpegBin, p2, dims, seenImageHashes).catch(() => null);
                regenerated = true;
                if (qc2 && (qc2.ok || qc2.sharpness > qc.sharpness)) { img = img2; imgPath = p2; qc = qc2; }
              }
            }
            if (qc) seenImageHashes.push(qc.dhash);
            // Agente de calidad: imagen pequeña para el vídeo (p. ej. 576×1024) → Real-ESRGAN si está instalado.
            let upNote = '';
            if (qc?.width && qc.width < dims.width * 0.8) {
              const up = await ctx.toolRunner.upscaleIfNeeded(`/v1/media/uploads/${path.basename(imgPath)}`, qc.width, dims.width, rec.licenseId).catch(() => null);
              if (up?.note) {
                imgPath = resolveSafeFile(LOCAL_UPLOAD_DIR, path.basename(up.url));
                upNote = ` · ${up.note}`;
                qc = (await analyzeImage(config.ffmpegBin, imgPath, dims, []).catch(() => null)) ?? qc;
              }
            }
            const layout = chooseLayout({ ...dims, srcWidth: qc?.width, srcHeight: qc?.height });
            // Profundidad real (Depth Anything V2 Small en CPU) si está instalada y el encuadre es «llenar»; si no, pseudo-profundidad.
            const depthPath = layout === 'cover' ? await estimateDepth(config.ffmpegBin, imgPath, resolveSafeFile(LOCAL_UPLOAD_DIR, `depth_${crypto.randomBytes(8).toString('hex')}.png`)) : null;
            const imgAssetUrl = `/v1/media/uploads/${path.basename(imgPath)}`;
            const warn = qc ? qc.flags.filter((f) => f !== 'resolucion_baja') : [];
            const qcReport = qc ? { sharpness: qc.sharpness, flags: qc.flags, regenerated, layout, depth: depthPath ? 'depth_anything_v2_small' as const : 'pseudo' as const } : undefined;
            const imgBaseCredit = `Imagen generada por IA (${img.model === 'flux-1-schnell-hf-space' ? `FLUX.1 schnell${img.width ? ` ${img.width}×${img.height}` : ''} vía Space gratuito de Hugging Face` : `${img.model === 'flux-1-schnell' ? 'FLUX.1 schnell' : 'FLUX.2 klein 4B'}${img.width ? ` ${img.width}×${img.height}` : ''} vía Cloudflare Workers AI`})${upNote}`;
            let chainedVideoNote = '';
            // Con tomas de IA ya repartidas en el plan, la imagen se queda en imagen con movimiento: no les quita cupo.
            if (!planHasAi && autoAiVideoUsed < MAX_AI_SCENES && !retryFreeOnly && (videoBudget.left > 0 || renderEngine.listVideoModels().some((m) => m.available && m.mode === 'image_to_video'))) {
              const chained = await tryAiVideo(sc, { ...spec, prompt: `${basePrompt}, animated from reference image` }, requested, imgAssetUrl).catch(() => null);
              if (chained && typeof chained !== 'string') {
                autoAiVideoUsed++;
                return {
                  ...chained,
                  report: {
                    ...chained.report,
                    used: 'ai_image',
                    credit: `${imgBaseCredit} -> encadenado a vídeo IA (${chained.report.credit || 'motor de vídeo'})`,
                    ...(qcReport ? { qc: qcReport } : {}),
                  },
                };
              }
              chainedVideoNote = ' · encadenado vídeo IA no disponible, respaldo 2.5D';
            }
            const vidId = `up_${crypto.randomBytes(8).toString('hex')}.mp4`;
            const vidPath = resolveSafeFile(LOCAL_UPLOAD_DIR, vidId);
            await renderParallaxClip(config.ffmpegBin, { inputPath: imgPath, outputPath: vidPath, ...dims, ...(depthPath ? { depthPath } : {}), durationSec: Math.min(15, Math.max(3, Math.ceil(sc.durationSec) + 1)), variant: spec.camera ?? parallaxVariantFor(sc.index), srcWidth: qc?.width, srcHeight: qc?.height, layout, brightness: qc?.brightness });
            stateStore.saveAsset({ id: vidId, licenseId: rec.licenseId, kind: 'video', provider: 'parallax_2_5d', url: `/v1/media/uploads/${vidId}`, localPath: vidPath, createdAt: new Date().toISOString() });
            return { kind: 'video', url: `/v1/media/uploads/${vidId}`, report: { scene: n, requested, used: 'ai_image', credit: `${imgBaseCredit} · movimiento 2.5D de VFS${depthPath ? ' con profundidad real (Depth Anything V2 Small)' : ''}${regenerated ? ' · regenerada por calidad' : ''}${chainedVideoNote}${warn.length ? ` · AVISO: ${warn.map((f) => QC_FLAG_TEXT[f]).join(', ')}` : ''}`, ...(qcReport ? { qc: qcReport } : {}) } };
          } catch (err) {
            return `imagen IA no disponible: ${redactSecrets(err instanceof Error ? err.message : String(err))}`.slice(0, 200);
          }
        };

        // Animación de palitos (Stickman Video Director, en tu PC). Pasa por el mismo motor de trabajos que el vídeo IA:
        // el clip queda guardado como recurso del proyecto (proveedor, modelo, texto) y entra al montaje como cualquier escena.
        const tryStickman = async (sc: (typeof scenes)[number], spec: SceneMediaSpec, requested: SceneSourceKind): Promise<Resolved | string> => {
          const n = sc.index + 1;
          if (!renderEngine.isVideoProviderReady('stickman')) return 'Stickman no está instalado (ejecuta «Instalar Stickman.bat»)';
          try {
            const created = await renderEngine.createVideoGenerationJob(
              rec.licenseId,
              { provider: 'stickman', model: STICKMAN_MODEL, prompt: spec.prompt || sc.text, voiceoverText: sc.text, aspectRatio: aspect, durationSec: sc.durationSec, duration: sc.durationSec },
              { idempotencyKey: `${keyBase}-stk-${sc.index}`, creditCost: 0, strictProvider: true }
            );
            // Espera acorde al tiempo límite del adaptador (≥ 3 min; 12 s por segundo de escena), con margen para la validación.
            const done = await waitChild(created.job.id, Math.max(240_000, Math.min(STICKMAN_MAX_SEC, sc.durationSec) * 12_000 + 60_000), `Escena ${n} (animación de palitos)`);
            if (!done.outputUrl) throw new Error('el motor no devolvió archivo');
            return { kind: 'video', url: done.outputUrl, report: { scene: n, requested, used: 'animation', credit: 'Animación de palitos · Stickman Video Director (estilo B1, MIT) · en tu PC, gratis' } };
          } catch (err) {
            return `animación de palitos no disponible: ${redactSecrets(err instanceof Error ? err.message : String(err))}`.slice(0, 200);
          }
        };

        
        const ensureMotionVideoFromImage = async (
          imgFilePath: string,
          sceneDurationSec: number,
          scObj: (typeof scenes)[number],
          specObj: SceneMediaSpec,
          creditLabel: string,
          requestedKind: SceneSourceKind,
          usedKind: SceneSourceReport['used']
        ): Promise<Resolved> => {
          const dims = aspect === '9:16' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
          const vidId = `up_${crypto.randomBytes(8).toString('hex')}.mp4`;
          const vidPath = resolveSafeFile(LOCAL_UPLOAD_DIR, vidId);
          const rawVidPath = resolveSafeFile(LOCAL_UPLOAD_DIR, `raw_${vidId}`);
          await renderParallaxClip(config.ffmpegBin, {
            inputPath: imgFilePath,
            outputPath: rawVidPath,
            ...dims,
            durationSec: Math.min(15, Math.max(3, Math.ceil(sceneDurationSec) + 1)),
            variant: specObj.camera ?? parallaxVariantFor(scObj.index),
            layout: 'cover',
          });
          await new Promise<void>((resolve, reject) => {
            execFile(
              config.ffmpegBin,
              [
                '-v', 'error', '-y', '-i', rawVidPath,
                '-vf', 'unsharp=5:5:0.8:5:5:0.0,eq=brightness=0.03:contrast=1.12:saturation=1.15',
                '-c:v', 'libx264', '-preset', socialPro ? 'medium' : 'veryfast', '-crf', socialPro ? '18' : '20', '-pix_fmt', 'yuv420p',
                '-an', '-movflags', '+faststart', vidPath,
              ],
              { timeout: 60_000, windowsHide: true },
              (err: Error | null) => (err ? reject(err) : resolve())
            );
          }).catch(() => {
            fs.copyFileSync(rawVidPath, vidPath);
          });
          try { fs.rmSync(rawVidPath, { force: true }); } catch {}
          stateStore.saveAsset({
            id: vidId,
            licenseId: rec.licenseId,
            kind: 'video',
            provider: 'video_motion_pipeline',
            url: `/v1/media/uploads/${vidId}`,
            localPath: vidPath,
            createdAt: new Date().toISOString(),
          });
          return {
            kind: 'video',
            url: `/v1/media/uploads/${vidId}`,
            report: {
              scene: scObj.index + 1,
              requested: requestedKind,
              used: usedKind,
              credit: creditLabel,
            },
          };
        };

        const finalizeSceneResult = (res: Resolved, promptContext: string, providerTag: string): Resolved => {
          if (socialPro && (res.report.used === 'stock_video' || res.report.used === 'stock_photo')) {
            const rel = stockRelevance.get(res.report.scene - 1);
            if (rel) res.report.relevance = rel;
          }
          if (res.url) {
            usedUrlsInRender.add(res.url);
            try {
              const localFile = resolveSafeFile(LOCAL_UPLOAD_DIR, path.basename(res.url));
              if (res.kind === 'image' || res.kind === 'video') {
                reuseLibrary.record({
                  id: path.basename(res.url),
                  url: res.url,
                  localPath: localFile,
                  kind: res.kind,
                  provider: providerTag,
                  prompt: promptContext,
                  aspect,
                });
              }
            } catch {
              // Ignorar si no es ruta local de uploads
            }
          }
          return res;
        };

        const renderDirectorBlenderScene = async (
          sc: (typeof scenes)[number],
          spec: SceneMediaSpec
        ): Promise<Resolved> => {
          const n = sc.index + 1;
          const blenderBin = blenderEnabled() ? findBlenderBin() : null;
          if (!blenderBin) {
            throw new Error(`Escena ${n}: Blender no está habilitado o no se encontró blender.exe.`);
          }
          if (!spec.blenderScene) {
            throw new Error(`Escena ${n}: el Director no proporcionó instrucciones 3D.`);
          }

          ensureTempDirs();
          const workDir = fs.mkdtempSync(path.join(LOCAL_UPLOAD_DIR, 'vf_blender_'));
          const specPath = path.join(workDir, 'scene.json');
          const framesDir = path.join(workDir, 'frames');
          fs.mkdirSync(framesDir, { recursive: true });

          const duration = Math.max(1, Math.min(8, Number(sc.durationSec) || 4));
          const fps = 24;
          const width = aspect === '9:16' ? 540 : 960;
          const height = aspect === '9:16' ? 960 : 540;
          const outputId = `up_${crypto.randomBytes(8).toString('hex')}.mp4`;
          const outputPath = resolveSafeFile(LOCAL_UPLOAD_DIR, outputId);
          const blenderScript = path.join(GATEWAY_ROOT_DIR, 'assets', 'blender', 'render_director_scene.py');

          try {
            if (!fs.existsSync(blenderScript)) {
              throw new Error('No se encuentra assets/blender/render_director_scene.py.');
            }

            fs.writeFileSync(specPath, JSON.stringify(spec.blenderScene), 'utf8');

            await new Promise<void>((resolve, reject) => {
              execFile(
                blenderBin,
                [
                  '--background',
                  '--python', blenderScript,
                  '--',
                  '--spec', specPath,
                  '--out', framesDir,
                  '--duration', String(duration),
                  '--fps', String(fps),
                  '--width', String(width),
                  '--height', String(height)
                ],
                { timeout: 300000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
                (err, stdout, stderr) => {
                  if (err) {
                    reject(new Error(
                      `Blender falló: ${String(stderr || stdout || err.message).slice(-1800)}`
                    ));
                  } else {
                    resolve();
                  }
                }
              );
            });

            const firstFrame = path.join(framesDir, 'frame_0001.png');
            if (!fs.existsSync(firstFrame)) {
              throw new Error('Blender terminó, pero no generó frame_0001.png.');
            }

            await new Promise<void>((resolve, reject) => {
              execFile(
                config.ffmpegBin,
                [
                  '-hide_banner', '-loglevel', 'error', '-y',
                  '-framerate', String(fps),
                  '-i', path.join(framesDir, 'frame_%04d.png'),
                  '-t', String(duration),
                  '-an',
                  '-c:v', 'libx264',
                  '-preset', 'veryfast',
                  '-crf', '22',
                  '-pix_fmt', 'yuv420p',
                  '-movflags', '+faststart',
                  outputPath
                ],
                { timeout: 180000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
                (err, stdout, stderr) => {
                  if (err) {
                    reject(new Error(
                      `FFmpeg no pudo crear el MP4: ${String(stderr || stdout || err.message).slice(-1200)}`
                    ));
                  } else {
                    resolve();
                  }
                }
              );
            });

            if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size < 1024) {
              throw new Error('El MP4 de Blender no existe o está vacío.');
            }

            stateStore.saveAsset({
              id: outputId,
              licenseId: rec.licenseId,
              kind: 'video',
              provider: 'blender_director',
              url: `/v1/media/uploads/${outputId}`,
              localPath: outputPath,
              createdAt: new Date().toISOString()
            });

            return {
              kind: 'video',
              url: `/v1/media/uploads/${outputId}`,
              report: {
                scene: n,
                requested: 'blender',
                used: 'animation',
                credit: 'Escena 3D renderizada localmente por Blender.'
              }
            };
          } catch (error) {
            try { fs.rmSync(outputPath, { force: true }); } catch {}
            throw error;
          } finally {
            try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
          }
        };
        // El Hive opina UNA vez por escena: al caer a otra ruta se le volvía a preguntar, y si decía «archivo» otra vez podía no acabar nunca.
        const hiveDone = new Set<number>();
        const resolveScene = async (sc: (typeof scenes)[number], spec: SceneMediaSpec, skipSteps: ReadonlySet<string> = new Set()): Promise<Resolved> => {
          const hostGuard = checkHostRenderGuard(LOCAL_UPLOAD_DIR);
          if (hostGuard.throttled && spec.kind === 'ai') {
            note('Escena ' + (sc.index + 1) + ': freno de equipo activo (' + hostGuard.reasons.join(', ') + ').');
          }
          if ((process.env.VF_HIVE_MIND === '1' || process.env.VF_AGENT_CONSENSUS === '1') && agentsEnabled() && !cancelled() && !hiveDone.has(sc.index) && !skipSteps.size && (spec.kind === 'ai' || spec.kind === 'auto')) {
            hiveDone.add(sc.index);
            const cLlm = getAgentLlm(deps);
            if (cLlm?.available?.()) {
              const prevText = sc.index > 0 ? String(scenes[sc.index - 1]?.text || '').slice(0, 140) : '';
              const capsNow = ladderCaps();
              const liveAvail = probeLiveAvailability(LOCAL_UPLOAD_DIR, {
                llmAvailable: Boolean(cLlm.available?.()),
                geminiVisionReady: Boolean(cLlm.canUse ? cLlm.canUse('gemini', true) : cLlm.vision?.()),
                imageAvailable: Boolean(capsNow.aiImage),
                videoAvailable: Boolean(capsNow.aiVideo),
                priority: config.engines?.ai?.priority,
              });
              const hive = await runVfsHiveScene({
                sceneIndex: sc.index,
                narration: String(sc.text || ''),
                requestedKind: spec.kind,
                prompt: spec.prompt,
                query: spec.query,
                previousSceneSummary: prevText || undefined,
                aspectRatio: aspect,
                socialPro,
                consecutiveFallbacks: 0,
              }, {
                diskPath: LOCAL_UPLOAD_DIR,
                availability: liveAvail,
                priority: config.engines?.ai?.priority,
                allowTextArbitration: true,
                llm: {
                  async json<T>(prompt: string): Promise<T | null> {
                    const out = await cLlm.json<T>({
                      system: 'Núcleo unificado VFS (Director + Inspector + Guardián). Responde solo JSON válido.',
                      user: prompt,
                      // Aquí no hay imágenes: se empieza por las IA de texto y Gemini queda para mirar los clips, que es lo que solo él hace bien.
                      providers: ['groq', 'openrouter', 'gemini'],
                      validate: (raw) => (raw && typeof raw === 'object' ? (raw as T) : null),
                      timeoutMs: 20_000,
                      trace: { agent: 'director', licenseId: rec.licenseId, jobId: parent.id },
                    });
                    return out?.data ?? null;
                  },
                },
              }).catch(() => null);
              if (hive) {
                if (hive.prompt) spec = { ...spec, prompt: hive.prompt };
                if (hive.query) spec = { ...spec, query: hive.query };
                if (hive.kind !== spec.kind) spec = { ...spec, kind: hive.kind as SceneMediaSpec['kind'] };
                if (hive.notes.length) note('Escena ' + (sc.index + 1) + ' [VFS Hive]: ' + hive.notes.join(' | '));
              }
            }
          }
          const n = sc.index + 1;
          const text = (reason?: string): Resolved => ({ kind: 'text', report: { scene: n, requested: spec.kind, used: 'text', fallbackReason: reason } });
          if (spec.kind === 'text') return text();
          if (spec.kind === 'image' || spec.kind === 'video') {
            if (spec.generated) return { kind: 'video', url: spec.url, report: { scene: n, requested: 'video', used: 'ai', credit: 'Clip de vídeo generado por IA (importado de tu cuaderno de Kaggle · modelo abierto, según tu cuaderno)' } };
            return { kind: spec.kind, url: spec.url, report: { scene: n, requested: spec.kind, used: spec.kind } };
          }
          if (spec.kind === 'blender') {
            try {
              return await renderDirectorBlenderScene(sc, spec);
            } catch (err) {
              // Una escena 3D fallida no tumba el vídeo: sigue por la cadena automática (stock, IA, dibujo).
              const reason = redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 200);
              const alt = await resolveScene(sc, { kind: 'auto', ...(spec.prompt ? { prompt: spec.prompt } : {}), ...(spec.variant ? { variant: spec.variant } : {}) });
              return { ...alt, report: { ...alt.report, requested: 'blender', fallbackReason: [`escena 3D: ${reason}`, alt.report.fallbackReason].filter(Boolean).join(' · ') } };
            }
          }
          const asResolved = async (r: Resolved | string, failedStep: 'stock' | 'ai_video' | 'ai_image'): Promise<Resolved> => {
            if (typeof r !== 'string') return r;
            // Sin el acabado profesional, una ruta fija que falla acaba en tarjeta (como siempre). Con él, sigue por las demás rutas.
            // Salvo las tomas IA que reparte el Director (traen búsqueda): si se acaba el cupo siguen por archivo, no por tarjeta.
            if (cancelled() || (!socialPro && !(failedStep !== 'stock' && spec.query))) return text(r);
            if (socialPro && (failedStep === 'ai_video' || failedStep === 'ai_image') && !skipSteps.has('ai_retry')) {
              const nextVariant = (spec.variant || 0) + 1;
              const retrySpec: SceneMediaSpec = { ...spec, variant: nextVariant };
              const retried = failedStep === 'ai_video' ? await tryAiVideo(sc, retrySpec, 'ai') : await tryAiImage(sc, retrySpec, 'ai_image');
              if (typeof retried !== 'string') return { ...retried, report: { ...retried.report, requested: spec.kind, fallbackReason: [r, 'reintento IA variante ' + nextVariant].filter(Boolean).join(' · ') } };
            }
            const alt = await resolveScene(sc, { kind: 'auto', prefer: failedStep === 'stock' ? 'ai_image' : 'stock', ...(spec.prompt ? { prompt: spec.prompt } : {}), ...(spec.query ? { query: spec.query } : {}), ...(spec.queries ? { queries: spec.queries } : {}), ...(spec.cast ? { cast: spec.cast } : {}), ...(spec.variant ? { variant: spec.variant } : {}) }, new Set([failedStep, 'ai_retry']));
            return { ...alt, report: { ...alt.report, requested: spec.kind, fallbackReason: [r, alt.report.fallbackReason].filter(Boolean).join(' · ') } };
          };
          if (spec.kind === 'stock') {
            const found = stockFound.get(sc.index) ?? await tryStock(sc, spec);
            stockFound.delete(sc.index);
            // Sin nada que encaje de verdad, el motor principal hace la toma; si tampoco puede, vale lo mejor que hubiera.
            const weak = typeof found === 'string' || /relevancia baja/.test(String(found.report.credit || ''));
            if (socialPro && weak && spec.prompt && aiBudget?.rescue(sc.index)) {
              const shot = await tryAiVideo(sc, spec, 'stock');
              if (typeof shot !== 'string') return { ...shot, report: { ...shot.report, fallbackReason: 'ningún vídeo de archivo encajaba con la frase: toma generada por IA' } };
            }
            return asResolved(found, 'stock');
          }
          if (spec.kind === 'ai') return asResolved(await tryAiVideo(sc, spec, 'ai'), 'ai_video');
          if (spec.kind === 'ai_image') return asResolved(await tryAiImage(sc, spec, 'ai_image'), 'ai_image');
          if (spec.kind === 'stickman') { const st = await tryStickman(sc, spec, 'stickman'); return typeof st === 'string' ? text(st) : st; }
          // auto: escalera de métodos (ver sceneLadder). Cada escalón que falla deja su motivo anotado.
          if (spec.prefer === 'text') return text('tarjeta tipográfica elegida por el Director Visual para este plano');
          const scenePromptContext = `${spec.prompt || spec.query || sc.text}`;
          // Con el acabado profesional no se reutilizan clips de otros vídeos: coinciden palabras sueltas, no la idea de la frase.
          if (!spec.variant && !socialPro) {
            const recentUrls = loadRecentAssetUrls(250);
            const combinedExcludes = new Set<string>([...usedUrlsInRender, ...recentUrls]);
            const cachedHit = reuseLibrary.findMatch({
              prompt: scenePromptContext,
              aspect,
              excludeUrls: combinedExcludes,
              minScore: 0.72,
            });
            if (cachedHit) {
              usedUrlsInRender.add(cachedHit.entry.url);
              return {
                kind: cachedHit.entry.kind,
                url: cachedHit.entry.url,
                report: {
                  scene: n,
                  requested: spec.kind,
                  used: cachedHit.entry.kind === 'video' ? 'ai_image' : 'image',
                  credit: `Reutilizado por contexto (${cachedHit.matchedKeywords.slice(0, 3).join(', ')}) · ahorro de créditos/cuota`,
                },
              };
            }
          }
          const attempts: NonNullable<SceneSourceReport['attempts']> = [];
          const caps = ladderCaps(videoBudget.left);
          // Solo se restringe (nunca se amplía): una ruta que la estrategia prohíbe no entra en la escalera.
          const allow = body.allowedRoutes && typeof body.allowedRoutes === 'object' ? body.allowedRoutes : {};
          for (const k of ['aiVideo', 'aiImage', 'stock', 'stickman'] as const) if (allow[k] === false) caps[k] = false;
          if (autoAiVideoUsed >= MAX_AI_SCENES || retryFreeOnly) caps.aiVideo = false;
          for (const step of sceneLadder(caps, spec.prefer)) {
            if (cancelled()) break;
            if (step === 'text') break;
            if (skipSteps.has(step)) continue;
            const r = step === 'ai_video' ? await tryAiVideo(sc, spec, 'auto') : step === 'ai_image' ? await tryAiImage(sc, spec, 'auto') : step === 'stickman' ? await tryStickman(sc, spec, 'auto') : await tryStock(sc, spec, 'auto');
            if (typeof r === 'string') { attempts.push({ step, ok: false, reason: r }); continue; }
            if (step === 'ai_video') autoAiVideoUsed++;
            attempts.push({ step, ok: true });
            r.report.attempts = attempts;
            return r;
          }
          const why = attempts.length ? attempts.map((a) => `${a.step}: ${a.reason}`).join(' | ') : 'no hay ningún método externo disponible';
          const t = text(`modo automático sin resultado externo (${why})`.slice(0, 220));
          t.report.attempts = attempts;
          return t;
        };

        const resolved: Resolved[] = new Array(scenes.length);
        const pendingCards: number[] = [];
        let doneScenes = 0;
        const progressNote = (sc: (typeof scenes)[number], rp: SceneSourceReport) => {
          doneScenes++;
          note(
            `Escena ${sc.index + 1}/${scenes.length}: ${rp.used}${rp.fallbackReason ? ` (se pidió ${rp.requested}; ${rp.fallbackReason})` : ''}.`,
            10 + Math.round((doneScenes / scenes.length) * 50)
          );
        };
        // Primero lo que viene de fuera (tus archivos, stock, IA), de una en una; las tarjetas de texto, después.
        // Las que piden vídeo IA van delante: si el cupo de GPU se acaba, que no sea por el trabajo de otra escena.
        const wantsAi = (sc: (typeof scenes)[number]) => Number(mediaSpecs[sc.index].kind === 'ai');
        const settle = (sc: (typeof scenes)[number], raw: Resolved): void => {
          const spec = mediaSpecs[sc.index];
          const r = finalizeSceneResult(raw, `${spec.prompt || spec.query || sc.text}`, raw.report.used);
          resolved[sc.index] = r;
          if (r.kind === 'text') pendingCards.push(sc.index);
          else progressNote(sc, r.report);
        };
        const routes = body.allowedRoutes && typeof body.allowedRoutes === 'object' ? body.allowedRoutes : {};
        // Con revisión de escenas y vídeo IA gratis: primero el material real que de verdad cuenta la frase, y la IA donde no lo hay.
        if (socialPro && aiBudget && routes.aiVideo !== false && freeVideoPicks('escena', 1, aspect).length) {
          const gaps: number[] = [];
          // Personajes de la historia, otra época, tomas encadenadas o pedidas a mano (sin búsqueda): eso no está en ningún archivo.
          const onlyAi = (i: number) => { const s = mediaSpecs[i]; return s.kind === 'ai' && Boolean(!s.query || s.cast?.length || s.unreal || s.continues || mediaSpecs[i + 1]?.continues || routes.stock === false); };
          const open = (s: SceneMediaSpec) => s.kind === 'auto' && Boolean(s.query && s.prompt) && (!s.prefer || s.prefer === 'stock' || s.prefer === 'ai_video');
          for (const sc of [...scenes].sort((a, b) => wantsAi(a) - wantsAi(b))) {
            if (cancelled()) return;
            const spec = mediaSpecs[sc.index];
            if (onlyAi(sc.index)) { gaps.push(sc.index); continue; }
            if (spec.kind === 'stock' && spec.prompt) {
              const found = await tryStock(sc, spec);
              if (typeof found !== 'string' && !/relevancia baja/.test(String(found.report.credit || ''))) { settle(sc, found); continue; }
              stockFound.set(sc.index, found);
              gaps.push(sc.index);
            } else if (spec.kind === 'ai' || open(spec)) {
              // Donde el plan quería IA, el archivo tiene que convencer más para quitarle el sitio.
              const real = routes.stock === false ? '' : await tryStock(sc, spec, spec.kind, spec.kind === 'ai' ? 75 : 60);
              if (typeof real === 'string') { gaps.push(sc.index); continue; }
              settle(sc, spec.kind === 'ai' ? { ...real, report: { ...real.report, fallbackReason: 'un vídeo real ya contaba la frase; la IA se guarda para lo que no existe' } } : real);
            } else settle(sc, await resolveScene(sc, spec));
          }
          const order = aiTakeOrder(gaps, (i) => mediaSpecs[i].continues === true);
          aiBudget.assign(order);
          if (order.length) note(`Reparto: ${scenes.length - order.length} escena(s) con material ya resuelto; la IA va a las que no lo tienen, en este orden: ${order.map((i) => i + 1).join(', ')}.`);
          for (const i of order) {
            if (cancelled()) return;
            const spec = mediaSpecs[i];
            settle(scenes[i], await resolveScene(scenes[i], spec.kind === 'auto' ? { ...spec, prefer: 'ai_video' } : spec));
          }
        } else {
          for (const sc of [...scenes].sort((a, b) => wantsAi(b) - wantsAi(a))) {
            if (cancelled()) return;
            settle(sc, await resolveScene(sc, mediaSpecs[sc.index]));
          }
        }
        // Tarjetas de texto: hasta 2 a la vez (FFmpeg ya usa varios hilos; más de 2 no acelera en equipos modestos).
        let nextCard = 0;
        const cardWorker = async (): Promise<void> => {
          for (;;) {
            if (cancelled()) return;
            const k = nextCard++;
            if (k >= pendingCards.length) return;
            const sc = scenes[pendingCards[k]];
            const clipDur = Math.min(15, Math.max(3, Math.ceil(sc.durationSec) + 1));
            const created = await renderEngine.createVideoGenerationJob(
              rec.licenseId,
              { provider: 'ffmpeg_local', model: 'ffmpeg_local/cinematic-card', prompt: mediaSpecs[sc.index]?.prompt || sc.text, aspectRatio: aspect, durationSec: clipDur, duration: clipDur, visualMood: sc.mood },
              { idempotencyKey: `${keyBase}-clip-${sc.index}`, creditCost: 0 }
            );
            const done = await waitChild(created.job.id, 360_000, `Escena ${sc.index + 1}`);
            if (!done.outputUrl) throw new Error(`Escena ${sc.index + 1}: el motor no devolvió archivo.`);
            // La tarjeta puede salir dibujada con Blender: se anota para no ponerle encima el personaje del usuario.
            const drawnCard = (done.logs || []).some((l) => /dibujada con Blender/i.test(String(l)));
            resolved[sc.index] = { kind: 'video', url: done.outputUrl, report: { ...resolved[sc.index].report, ...(drawnCard ? { credit: 'Escena dibujada con Blender' } : {}) } };
            progressNote(sc, resolved[sc.index].report);
          }
        };
        await Promise.all([cardWorker(), cardWorker()]);
        if (cancelled()) return;

        // 2b) social_pro: preflight de calidad ANTES de exportar (técnica + visión + un re-resolve selectivo por escena). Nunca bloquea el render.
        let preflightOut: { scenes: Array<{ scene: number; ok: boolean; reasons: string[]; score: number; visionChecked?: boolean; flags?: string[]; freeSide?: 'left' | 'right' | 'none' }>; retried: number[]; usedAi: boolean } | undefined;
        if (socialPro) {
          // Plazo vencido = preflight cerrada: ya no emite eventos ni toca `resolved`, `usedUrlsInRender` ni `retryFreeOnly`.
          const pfAbort = { aborted: false };
          // Con vídeo IA disponible cabe alguna toma de rescate (hasta 2 min cada una) dentro del plazo.
          const pfMs = Number(process.env.VF_PREFLIGHT_DEADLINE_MS) > 0 ? Number(process.env.VF_PREFLIGHT_DEADLINE_MS) : aiBudget && freeVideoPicks('escena', 1, aspect).length ? 420_000 : 180_000;
          const pfDeadlineAt = Date.now() + pfMs;
          const sayInspector = (state: 'working' | 'done' | 'rules' | 'error', text: string, force = false) => { if (pfAbort.aborted && !force) return; try { activityBus.emit({ licenseId: rec.licenseId, agent: 'inspector', stage: 'inspector', state, jobId: parent.id, text }); } catch { /* el bus nunca rompe el render */ } };
          try {
            const localFileOf = (url?: string): string | null => {
              const m = typeof url === 'string' ? url.match(/^\/v1\/media\/uploads\/([^/?#]+)$/) : null;
              if (!m) return null;
              try { const f = resolveSafeFile(LOCAL_UPLOAD_DIR, path.basename(decodeURIComponent(m[1]))); return fs.existsSync(f) ? f : null; } catch { return null; }
            };
            const toPreflightInput = (i: number): PreflightSceneInput => {
              const r = resolved[i];
              const used = r.report.used;
              const img = used === 'image' || used === 'stock_photo';
              const spec = mediaSpecs[i];
              const stockUrls = stockPicks.get(i);
              return {
                index: i, text: judgeText(scenes[i].text, spec.show), durationSec: scenes[i].durationSec,
                kind: used === 'text' ? 'text' : img ? 'image' : 'video',
                url: r.url, file: localFileOf(r.url), isImage: img,
                ...((used === 'stock_video' || used === 'stock_photo') && stockUrls?.length ? { cacheUrl: stockUrls[stockUrls.length - 1] } : {}),
                relevance: stockRelevance.get(i)?.score,
                retryable: used !== 'text' && (spec.kind === 'stock' || spec.kind === 'auto' || spec.kind === 'ai_image' || spec.kind === 'stickman' || spec.kind === 'blender' || used === 'stock_video' || used === 'stock_photo' || (spec.kind === 'ai' && videoBudget.left > 0)),
              };
            };
            // Un único intento por escena que falla: siguiente candidato del stock -> variante +1 (en `auto` ya recorre la escalera). Solo rutas sin coste salvo que la petición ya permitiera las de pago.
            const reResolve = async (i: number): Promise<PreflightSceneInput | null> => {
              const sc = scenes[i];
              const spec = mediaSpecs[i];
              const prev = resolved[i];
              if (pfAbort.aborted) return null;
              retryFreeOnly = videoBudget.left <= 0;
              const accept = (r: Resolved | string | null | undefined): PreflightSceneInput | null => {
                if (pfAbort.aborted || !r || typeof r === 'string' || r.kind === 'text' || !r.url) return null;
                resolved[i] = finalizeSceneResult(r, `${spec.prompt || spec.query || sc.text}`, r.report.used);
                return toPreflightInput(i);
              };
              try {
                if ((prev.report.used === 'stock_video' || prev.report.used === 'stock_photo') && (spec.kind === 'stock' || spec.kind === 'auto' || spec.kind === 'ai' || spec.kind === 'ai_image' || spec.kind === 'blender')) {
                  const rej = rejectedStock.get(i) ?? new Set<string>();
                  for (const u of stockPicks.get(i) ?? []) rej.add(u);
                  rejectedStock.set(i, rej);
                  // El Inspector rechazó el archivo: primero una toma del motor principal, y después otro archivo.
                  // Solo si cabe entera en el plazo: una toma que llega tarde se tira y habría gastado el cupo de GPU.
                  if (process.env.VF_PREFLIGHT_AI_RESCUE === '1' && spec.prompt && pfDeadlineAt - Date.now() > AI_SCENE_MS + 10_000 && aiBudget?.rescue(i)) {
                    const shot = accept(await tryAiVideo(sc, spec, spec.kind).catch(() => null));
                    if (shot) return shot;
                  }
                  const a = accept(await tryStock(sc, spec, spec.kind === 'auto' ? 'auto' : 'stock').catch(() => null));
                  if (a) return a;
                }
                if (spec.kind === 'stock' || spec.kind === 'auto' || spec.kind === 'ai_image' || spec.kind === 'stickman' || (spec.kind === 'ai' && videoBudget.left > 0)) {
                  const a = accept(await resolveScene(sc, { ...spec, variant: (spec.variant || 0) + 1 }).catch(() => null));
                  if (a) return a;
                }
                // Una maqueta 3D que no cuenta la frase se cambia por material real, no por otra maqueta.
                if (spec.kind === 'blender') note(`Escena ${i + 1}: la escena 3D no contaba la frase; busco material real.`);
                if (spec.kind === 'blender') return accept(await resolveScene(sc, { kind: 'auto', prefer: 'stock', ...(spec.prompt ? { prompt: spec.prompt } : {}), ...(spec.query ? { query: spec.query } : {}), ...(spec.queries ? { queries: spec.queries } : {}) }).catch(() => null));
                return null;
              } finally {
                if (!pfAbort.aborted) retryFreeOnly = false;
              }
            };
            const pfLlm: AgentLlm = agentsEnabled() ? getAgentLlm(deps) : { available: () => false, vision: () => false, async json() { return null; } };
            const outcome = await runPreflightWithDeadline(
              scenes.map((_, i) => toPreflightInput(i)),
              {
                llm: pfLlm,
                assessClip: preflightAssessClip,
                probe: createMediaProbe(config.ffmpegBin),
                cache: getDefaultQcCache(),
                ffmpegBin: config.ffmpegBin,
                trace: { agent: 'inspector', licenseId: rec.licenseId, jobId: parent.id },
                say: sayInspector,
                abort: pfAbort,
                vertical: aspect === '9:16',
                ...(pfLlm.canUse?.('gemini', true) ? { maxVisionCalls: 10 } : {}),
                reResolve: (i) => reResolve(i),
              },
              pfMs,
            );
        const pfScenes = 'result' in outcome && Array.isArray(outcome.result?.scenes) ? outcome.result.scenes : [];
        const failedPreflight = pfScenes.filter((s) => s && s.ok === false);
        if (process.env.VF_STRICT_QC_GATE === '1' && (failedPreflight.length > 0 || 'timedOut' in outcome)) {
          const msg = 'timedOut' in outcome
            ? 'QC bloqueó la exportación: preflight agotó el plazo antes de aprobar todas las escenas.'
            : `QC bloqueó la exportación: ${failedPreflight.length} escena(s) sin aprobar.`;
          note(msg);
          if (cost > 0) auth.refundCredits(rec, 'render', cost, { reason: 'render_qc_gate_blocked', jobId: parent.id });
          jobStore.update(parent.id, { status: 'failed', error: msg });
          return;
        }
            if ('timedOut' in outcome) {
              sayInspector('error', 'Preflight: plazo agotado, se exporta sin ella', true); // el plazo ya levantó la bandera de aborto: este aviso es de render.ts, no de la preflight
              note('Preflight: plazo agotado, se continúa sin preflight.');
            } else {
            const pf = outcome.result;
            preflightOut = { scenes: pf.scenes, retried: pf.retried, usedAi: pf.usedAi };
            for (const n of pf.notes) note(`Preflight: ${n}`);
            const bad = pf.scenes.filter((x) => !x.ok);
            note(`Preflight (${pf.usedAi ? 'IA' : 'reglas'}): ${pf.scenes.length - bad.length}/${pf.scenes.length} escenas bien${pf.retried.length ? `; re-resueltas: ${pf.retried.map((x) => x + 1).join(', ')}` : ''}${bad.length ? `; con avisos: ${bad.map((x) => `${x.scene + 1} (${x.reasons.join(', ')})`).join('; ')}` : ''}.`);
            }
          } catch (err) {
            sayInspector('error', 'Preflight: no se pudo revisar, se continúa');
            note(`Preflight: se omitió (${redactSecrets(err instanceof Error ? err.message : String(err))})`);
          }
          if (cancelled()) return;
          sayRender('working', 'Exportando…');
        }
        // Instantánea para el export: una preflight tardía no puede cambiar lo que ya se montó.
        const finalResolved: Resolved[] = resolved.map((r) => ({ ...r, report: { ...r.report } }));
        const reports = finalResolved.map((r) => r.report);
        const clipUrls = finalResolved.map((r) => r.url as string);

        // 3) Exportación con subtítulos, transiciones y música (real si hay red; si no, sintética)
        const musicChoice = await chooseMusic(body.music, body.musicAudioUrl, body.musicMood ?? (body.visualMood && body.visualMood !== 'auto' ? body.visualMood : plan.scenes[0]?.mood));
        if (musicChoice.source !== 'none') note(`Música: ${musicChoice.note}${musicChoice.credit ? ` ${musicChoice.credit}` : ''}`);
        const handle = String(body.watermarkHandle || '').trim();
        let characterOverlays: NonNullable<ExportProjectPayload['characterOverlays']> = [];
        let characterReport: CharacterPlanReport | undefined;
        // En una historia de miedo o tragedia, un dibujo animado rompe el tono. Elegir una posición fija sí lo pone.
        const solemn = body.character?.mode === 'auto' && isSolemnStory(scenes.map((s) => s.text).join(' '));
                const charCfg = (body.character && typeof body.character === 'object') ? (body.character as Record<string, unknown>) : null;
                const charAnimWanted = Boolean(charCfg && (charCfg.animateInScenes === true || charCfg.mode === 'generative'));
                const charRefUrl = typeof charCfg?.referenceImageUrl === 'string' ? charCfg.referenceImageUrl.trim() : (typeof charCfg?.imageUrl === 'string' ? charCfg.imageUrl.trim() : '');
        if (solemn) {
          note('Personaje: omitido porque la historia es de tono serio. Si lo quieres, elige una posición fija en lugar de «automático».');
          characterReport = { requestedId: body.character!.id, scenes: scenes.length, note: 'omitido: historia de tono serio' };
        } else if (body.character && typeof body.character === 'object') {
          try {
            const dimsC = aspect === '9:16' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
            const planned = await planCharacterOverlays(
              scenes.map((sc) => ({ text: sc.text, durationSec: sc.durationSec })),
              { id: String(body.character.id || ''), mode: String(body.character.mode || 'auto') },
              (() => {
                // Sobre una escena dibujada (Blender / stickman / tarjeta [dibujo:x]) no se pone el personaje del usuario: saldrían dos personajes.
                const cb = characterBeatsFor(scenes.map((_, i) => mediaSpecs[i]), scenes.map((_, i) => finalResolved[i]?.report), Array.isArray(body.sceneStyle) ? body.sceneStyle.map((s) => s?.characterBeat) : undefined);
                if (cb.drawn.length) note(`Personaje: omitido en escena(s) dibujada(s) ${cb.drawn.map((d) => d + 1).join(', ')}.`);
                return cb.beats;
              })(),
              GATEWAY_ROOT_DIR,
              dimsC,
              scenes.map((_, i) => preflightOut?.scenes.find((x) => x.scene === i)?.freeSide),
            );
            characterOverlays = planned.overlays;
            characterReport = planned.report;
                        if (charAnimWanted) {
                          (characterReport as unknown as Record<string, unknown>).generativeAnimation = { requested: true, hasReferenceImage: Boolean(charRefUrl), fallback: 'overlay_plus_prompt' };
                        }
            if (characterOverlays.length) note(`Personaje: ${planned.report.usedName || planned.report.usedId} en ${characterOverlays.length} escena(s).${planned.report.note ? ` ${planned.report.note}` : ''}`);
            else if (body.character.mode !== 'none') note(planned.report.note || 'Personaje: ninguna escena lo admite (muy cortas o sin hueco).');
          } catch (err) {
            const why = redactSecrets(err instanceof Error ? err.message : 'error');
            note(`Personaje: se omitió (${why})`);
            characterReport = { requestedId: body.character.id, scenes: scenes.length, note: `se omitió (${why})` };
            characterOverlays = [];
          }
        }
        const audioMix = sanitizeAudioMix(body.audioMix);
        const styleApplied: string[] = [];
        const payload: ExportProjectPayload = {
          title: String(body.title || '').trim() || scenes[0].text.slice(0, 60),
          aspectRatio: aspect,
          subtitleStyle: body.subtitleStyle || 'hormozi',
          renderMode: 'ffmpeg_local',
          scriptSource: 'user_edited',
          ctaText: body.ctaText ? String(body.ctaText).slice(0, 80) : undefined,
          watermarkEnabled: Boolean(handle),
          watermarkHandle: handle || undefined,
          watermarkPosition: (['top_left', 'bottom_left', 'bottom_right'] as const).find((p) => p === body.watermarkPosition) ?? 'top_right',
          progressBar: body.progressBar !== false,
          voiceAudioUrl,
          voiceWords,
          musicAudioUrl: musicChoice.url,
          musicVolume: typeof body.musicVolume === 'number' ? body.musicVolume : 0.16,
          fps: 30,
          preset: 'veryfast',
          ...(characterOverlays.length ? { characterOverlays } : {}),
          ...(audioMix && Object.keys(audioMix).length ? { audioMix } : {}),
          ...(socialFinish ? { finishPreset: 'social_pro' as const } : socialPro && aspect === '9:16' ? { fillFrame: true } : {}),
          scenes: scenes.map((sc, i) => {
            const isImg = finalResolved[i].report.used === 'image' || finalResolved[i].report.used === 'stock_photo';
            const st = applySceneStyle(
              i,
              {
                transition: i % 2 === 0 ? 'fade' : 'whip',
                ...(isImg ? { motion: motionFor(i) } : {}),
                sfxTag: i === 0 ? 'boom' : i % 2 === 0 ? 'pop' : 'none',
              },
              Array.isArray(body.sceneStyle) ? body.sceneStyle[i] : undefined,
            );
            styleApplied.push(...st.applied);
            return {
            id: `sc-local-${i + 1}`,
            order: i + 1,
            narrativeGoal: 'Desarrollo',
            narration: sc.text,
            screenText: '',
            durationSec: sc.durationSec,
            mediaUrl: clipUrls[i],
            mediaKind: (finalResolved[i].report.used === 'image' || finalResolved[i].report.used === 'stock_photo' ? 'image' : 'video') as 'image' | 'video',
            ...(isImg ? { kenBurns: true, motion: st.motion } : {}),
            ...(finalResolved[i].report.used === 'ai' ? { continuous: true } : {}),
            // Sin voz, la tarjeta de texto ya muestra la frase: no se repite como subtítulo (P-34).
            ...(finalResolved[i].report.used === 'text' && !voiceAudioUrl ? { hideSubtitles: true } : {}),
            transition: st.transition,
            sfxTag: st.sfxTag,
            };
          }),
        };
        if (cancelled()) return;
        const runExport = async (pl: ExportProjectPayload, suffix: string) => {
          const exp = await renderEngine.createStudioExportJob(rec.licenseId, pl, { idempotencyKey: `${keyBase}-${suffix}`, creditCost: 0 });
          // El montaje se vigila solo (límite por duración y corte si se para); aquí se cubre también su turno en la cola.
          return waitChild(exp.job.id, 3_900_000, 'Exportación', (p) => {
            jobStore.update(parent.id, { progress: 60 + Math.round(p * 0.38) });
          });
        };
        let finished: Awaited<ReturnType<typeof runExport>>;
        try {
          finished = await runExport(payload, 'export');
        } catch (exportErr) {
          const fb = decideCharacterFallback(characterOverlays.length, true);
          if (!fb.retryWithoutCharacter || cancelled() || isMontageTimeout(exportErr instanceof Error ? exportErr.message : '')) throw exportErr;
          note(fb.note);
          characterReport = { ...(characterReport || { scenes: scenes.length }), note: fb.note };
          const { characterOverlays: _omit, ...payloadNoChar } = payload;
          finished = await runExport(payloadNoChar as ExportProjectPayload, 'export-nochar');
        }
        const res = (finished.result || {}) as Record<string, unknown>;
        const downloadUrl = `/v1/render/jobs/${parent.id}/download`;
        if (res.musicFallback) note('Música: la pista elegida no se pudo abrir; se usó la sintética.');
        note('Vídeo exportado.', 100);
        sayRender('done', 'Render terminado: vídeo exportado');
        jobStore.update(parent.id, {
          status: 'completed',
          progress: 100,
          outputUrl: downloadUrl,
          result: {
            engine: 'ffmpeg_local',
            renderTarget: 'ffmpeg_local',
            mode: 'produce_local',
            aiUsed: reports.some((r) => r.used === 'ai'),
            aiImageUsed: reports.some((r) => r.used === 'ai_image'),
            sceneSources: reports,
            ...(preflightOut ? { preflight: preflightOut } : {}),
            ...(characterReport ? { character: characterReport } : {}),
            agentStyleApplied: styleApplied,
            attributions: reports.filter((r) => r.credit).map((r) => ({ scene: r.scene, credit: r.credit })),
            music: res.musicFallback ? { source: 'synthetic' } : { source: musicChoice.source, ...(musicChoice.credit ? { credit: musicChoice.credit } : {}) },
            fileName: res.fileName,
            sizeBytes: res.sizeBytes,
            totalDurationSec: res.totalDurationSec,
            downloadUrl,
            voice: voiceAudioUrl ? body.voiceProvider : 'none',
            plan,
            script: scriptInfo,
            exportJobId: finished.id,
            // Línea de tiempo para «Exportar a editor (.otio)» en Modo director.
            timeline: {
              fps: 30,
              aspect,
              title: String(body.title || '').slice(0, 80),
              voiceAudioUrl,
              scenes: scenes.map((sc, i) => ({ order: i + 1, url: clipUrls[i], mediaKind: (finalResolved[i].report.used === 'image' || finalResolved[i].report.used === 'stock_photo' ? 'image' : 'video') as 'image' | 'video', durationSec: sc.durationSec, narration: sc.text, ...(mediaSpecs[i].show ? { show: mediaSpecs[i].show } : {}), used: finalResolved[i].report.used })),
            },
          },
        });
      } catch (err) {
        failParent(err instanceof Error ? err.message : 'Error en producción local.');
      }
    })();

    return reply.code(202).send({
      ok: true,
      idempotent: false,
      estimatedCostUsd: 0,
      aiUsed: false,
      aiRequested: mediaSpecs.some((m) => m.kind === 'ai' || m.kind === 'ai_image' || m.kind === 'auto'),
      plan,
      script: scriptInfo,
      job: jobStore.get(parent.id),
      creditsRemaining: auth.snapshot(rec).creditsRemaining,
    });
  });

  app.get('/v1/render/jobs', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { kind, limit } = (req.query || {}) as { kind?: GatewayJobKind; limit?: string };
    const jobs = jobStore.listByLicense(rec.licenseId, {
      engine: 'render',
      kind,
      limit: limit ? Number.parseInt(limit, 10) : 40,
    });
    return { ok: true, jobs };
  });

  app.get('/v1/render/jobs/:jobId', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { jobId } = req.params as { jobId: string };
    const job = jobStore.get(jobId);
    if (!job || job.engine !== 'render' || job.licenseId !== rec.licenseId) {
      return reply.code(404).send({ ok: false, error: 'Job de renderizado no encontrado.' });
    }
    const updated = await renderEngine.refreshJob(job);
    return { ok: true, job: updated };
  });

  app.post('/v1/render/jobs/:jobId/cancel', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { jobId } = req.params as { jobId: string };
    const job = jobStore.get(jobId);
    if (!job || job.engine !== 'render' || job.licenseId !== rec.licenseId) {
      return reply.code(404).send({ ok: false, error: 'Job de renderizado no encontrado.' });
    }
    const cancelled = await renderEngine.cancelJob(job);
    return { ok: true, job: cancelled, creditsRemaining: auth.snapshot(rec).creditsRemaining };
  });

  app.get('/v1/render/jobs/:jobId/download', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { jobId } = req.params as { jobId: string };
    const job = jobStore.get(jobId);
    if (!job || job.engine !== 'render' || job.licenseId !== rec.licenseId) {
      return reply.code(404).send({ ok: false, error: 'Job de renderizado no encontrado.' });
    }
    const localFile = renderEngine.getLocalRenderedFile(job);
    if (!localFile) {
      return reply.code(404).send({ ok: false, error: 'Archivo renderizado aún no disponible.' });
    }
    reply.header('Content-Type', 'video/mp4');
    reply.header('Content-Disposition', `attachment; filename="viral-factory-${job.id}.mp4"`);
    return reply.send(fs.createReadStream(localFile));
  });

  /** Línea de tiempo OpenTimelineIO de una producción local (para abrirla en DaVinci Resolve u otro editor). */
  app.get('/v1/render/jobs/:jobId/timeline.otio', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { jobId } = req.params as { jobId: string };
    const job = jobStore.get(jobId);
    if (!job || job.engine !== 'render' || job.licenseId !== rec.licenseId) return reply.code(404).send({ ok: false, error: 'Job de renderizado no encontrado.' });
    const t = (job.result as { timeline?: ProductionTimeline } | undefined)?.timeline;
    if (!t || !Array.isArray(t.scenes)) return reply.code(404).send({ ok: false, error: 'Esta producción no tiene línea de tiempo (solo las creadas con la versión 11.2 o posterior).' });
    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="viral-factory-${job.id}.otio"`);
    return JSON.stringify(buildOtio(t, LOCAL_UPLOAD_DIR), null, 2);
  });

  app.post('/v1/render/webhooks/:provider', async (req, reply) => {
    const { provider } = req.params as { provider: string };
    const sigHeader = req.headers['x-vf-signature'];
    const signature = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
    const rawFromParser = (req as FastifyRequest & { rawBodyString?: string }).rawBodyString;
    const rawBody =
      typeof rawFromParser === 'string'
        ? rawFromParser
        : typeof req.body === 'string'
          ? req.body
          : JSON.stringify(req.body || {});
    try {
      const out = renderEngine.handleWebhook(provider, rawBody, signature);
      return out;
    } catch (err) {
      return reply.code(401).send({
        ok: false,
        error: err instanceof Error ? err.message : 'Webhook rechazado.',
      });
    }
  });
}

// --- VFS Contextual Character Overlay Hook ---
export async function resolveRenderCharacterOverlayPlan(
  segments: Array<{ startSec?: number; endSec?: number; narration?: string; sceneHint?: string; hasPhotoAsset?: boolean }>,
  opts?: { preferredCharacterId?: string; preferredMode?: 'auto' | 'pause_side' | 'walk_across' | 'none'; gatewayDir?: string }
) {
  return planGatewayCharacterOverlays({
    segments,
    gatewayDir: opts?.gatewayDir || process.cwd(),
    preferredCharacterId: opts?.preferredCharacterId || '',
    preferredMode: opts?.preferredMode || 'auto'
  });
}


