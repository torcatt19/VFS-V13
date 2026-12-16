import { generateLocalSdImage, resolveLocalSdPaths } from '../engines/render/local-sd-image.js';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { FLUX_ID, HF_SPACE_MODELS, HfSpaceVideoAdapter } from '../engines/video-catalog/adapters/hf-space.js';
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
import {
  buildRemotionCompatibleComposition,
  type RenderGenerateRequest,
  type SceneTtsBatchRequest,
  type TtsRequest,
} from '../engines/render/router.js';
import { planLocalProduction, type LocalMood } from '../engines/render/local-production.js';
import { ensureTempDirs, LOCAL_UPLOAD_DIR, resolveSafeFile } from '../engines/render/ffmpeg-local.js';
import { CloudflareImageGenerator, CF_PROTOCOL_SOURCE } from '../engines/render/image-gen-cloudflare.js';
import { chooseLayout, parallaxVariantFor, renderParallaxClip } from '../engines/render/parallax.js';
import { AssetReuseLibrary } from '../engines/render/asset-reuse-library.js';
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
  function sanitizeNarrationText(raw: unknown): string {
    let s = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    s = s.replace(/\b(?:enfoque|escena\s*\d+|paso\s*\d+)\s*[:\-]?\s*/gi, ' ');
    s = s.replace(/\b(?:ai_video|ai_image|stickman|2\.5d|9:16|16:9|super[-_\s]?api|openverse|ffmpeg)\b/gi, ' ');
    s = s.replace(/\b\d+\s*(?:-|a)\s*\d+\s*s\b/gi, ' ');
    s = s.replace(/\s+([.,;:!?])/g, '$1');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }
  const chooseMusic = async (music: unknown, explicitUrl: unknown, mood: string | undefined): Promise<{ url?: string; credit?: string; source: 'none' | 'user' | 'library' | 'synthetic'; note: string }> => {
    if (music === 'none') return { source: 'none', note: 'Sin m?sica.' };
    const own = typeof explicitUrl === 'string' ? explicitUrl.trim() : '';
    if (own && own !== 'music://auto') return { url: own, source: 'user', note: 'M?sica elegida por ti.' };
    const r = await renderEngine.music.pick(mood).catch(() => ({ pick: null, note: 'Fallo inesperado del buscador de m?sica.' }));
    if (r.pick) return { url: r.pick.url, credit: r.pick.credit, source: 'library', note: r.note };
    try {
      const candidateDirs = [
        path.resolve(process.cwd(), 'assets', 'music'),
        path.resolve(process.cwd(), 'viral-factory-gateway', 'assets', 'music'),
      ];
      for (const localDir of candidateDirs) {
        if (fs.existsSync(localDir)) {
          const files = fs.readdirSync(localDir).filter((f) => /\.(mp3|wav|ogg|m4a)$/i.test(f));
          if (files.length > 0) {
            const idx = Math.floor(Math.random() * files.length);
            const chosen = path.resolve(localDir, files[idx]);
            return { url: chosen, credit: 'Pista local (' + files[idx] + ')', source: 'library', note: (r.note ? r.note + ' ? ' : '') + 'Respaldo local en ' + localDir };
          }
        }
      }
    } catch {
      // Continuar a m?sica sint?tica si falla lectura local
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
        return Boolean(m) && !hf?.coolingDown(m!.id) && (!aspect || (m!.aspects as string[]).includes(aspect));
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
    };

    const topic = String(body.topic || '').trim();
    if (topic.length < 3) {
      return reply.code(400).send({ ok: false, error: 'El campo "topic" es obligatorio para producción automática.' });
    }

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

    try {
      const targetDur = Math.max(30, Math.min(180, Number(body.targetDurationSec) || 55));
      const desiredScenes = Math.max(8, Math.min(15, Math.round(targetDur / 4.8)));
      const aspect = body.aspectRatio || '9:16';

      const conceptPrompt = [
        `Actúa como Director Creativo Senior para video viral (${aspect}).`,
        `Categoría: ${body.category || 'storytelling'}. Tema: ${topic}.`,
        body.aiInstruction ? `Dirección interna (NO imprimir): ${body.aiInstruction}` : '',
        body.styleAnchor ? `Estilo visual: ${body.styleAnchor}` : '',
        `Duración objetivo: ~${targetDur}s en EXACTAMENTE ${desiredScenes} micro-escenas dinámicas (4-6s c/u).`,
        `Cada "visualPrompt" debe ser 3-5 palabras B-roll concretas en INGLÉS.`,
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
        durationSec: Math.max(2.5, Math.min(12, Number(sc.durationSec) || 4.8)),
        motion: sc.motion || (idx % 3 === 0 ? 'zoom_in' : idx % 3 === 1 ? 'pan_right' : 'zoom_out'),
        transition: sc.transition || (idx % 2 === 0 ? 'fade' : 'whip'),
        sfxTag: sc.sfxTag || (idx === 0 ? 'boom' : idx % 3 === 0 ? 'pop' : 'whoosh'),
      }));

      // Step 2: Parallel M3 B-roll discovery (smart bilingual query + prefer video MP4, fallback to high-res photo; deduplicate)
      const mediaSearches = await Promise.allSettled(
        rawScenes.map(async (sc) => {
          const smartQ = buildSmartStockQuery(sc.visualPrompt).translated || sc.visualPrompt;
          const vidRes = await ctx.mediaEngine.search({
            query: smartQ,
            type: 'video',
            aspect,
            limit: 6,
          }).catch(() => ({ items: [] }));
          if (vidRes.items.length > 0) return vidRes.items;
          if (smartQ !== sc.visualPrompt) {
            const rawVidRes = await ctx.mediaEngine.search({
              query: sc.visualPrompt,
              type: 'video',
              aspect,
              limit: 6,
            }).catch(() => ({ items: [] }));
            if (rawVidRes.items.length > 0) return rawVidRes.items;
          }
          const imgRes = await ctx.mediaEngine.search({
            query: smartQ,
            type: 'photo',
            aspect,
            limit: 6,
          }).catch(() => ({ items: [] }));
          return imgRes.items;
        })
      );

      const usedMediaUrls = new Set<string>();
      const scenesWithMedia = rawScenes.map((sc, idx) => {
        const hitList = mediaSearches[idx]?.status === 'fulfilled' ? mediaSearches[idx].value : [];
        const picked = hitList.find((it) => !usedMediaUrls.has(it.downloadUrl)) || hitList[0];
        if (!picked) {
          throw new Error(`No se encontró B-roll ni fotografía en M3 para la escena ${idx + 1} ("${sc.visualPrompt}"). Configura PEXELS_API_KEYS, PIXABAY_API_KEYS, COVERR_API_KEYS o UNSPLASH_ACCESS_KEYS.`);
        }
        usedMediaUrls.add(picked.downloadUrl);
        return {
          ...sc,
          mediaUrl: picked.downloadUrl,
          mediaKind: picked.type === 'video' ? ('video' as const) : ('image' as const),
          mediaSource: `M3 · ${picked.source}`,
          kenBurns: true,
        };
      });

      const autoMusic = await chooseMusic((body as { music?: unknown }).music, body.musicAudioUrl, undefined);
      // Step 3: Per-scene TTS synthesis & exact millisecond timeline sync
      const ttsBatch = await renderEngine.synthesizeSceneBatch(
        {
          scenes: scenesWithMedia.map((s) => ({ id: s.id, narration: s.narration })),
          provider: body.voiceProvider || 'auto',
          voiceId: body.voiceId,
          rate: body.voiceRate,
          projectId: body.projectId,
        },
        rec.licenseId
      );

      const timingMap = new Map(ttsBatch.sceneTimings.map((t) => [t.id, t]));
      const syncedScenes = scenesWithMedia.map((sc) => ({
        ...sc,
        durationSec: timingMap.get(sc.id)?.durationSec || sc.durationSec,
      }));

      const exportPayload: ExportProjectPayload = {
        projectId: body.projectId,
        title: String(parsed.conceptTitle || topic),
        aspectRatio: aspect,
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

  app.post('/v1/render/produce-local/plan', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const body = (req.body || {}) as { script?: string; visualMood?: LocalMood | 'auto' };
    try {
      const plan = planLocalProduction(sanitizeNarrationText(body.script || ''), { mood: body.visualMood });
      return { ok: true, plan };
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
      musicAudioUrl?: string;
      musicVolume?: number;
      ctaText?: string;
      watermarkHandle?: string;
      /** Barra de progreso superior; activada por defecto, `false` la quita. */
      progressBar?: boolean;
      idempotencyKey?: string;
      /** Una entrada por escena: text | image | video (archivo subido) | stock (búsqueda) | ai (solo con motor conectado) | ai_image (imagen IA + 2.5D) | auto (escalera de métodos). */
      sceneMedia?: unknown;
      /** Presupuesto TOTAL en USD que la persona aprueba para vídeo IA de pago en este vídeo (0 o ausente = solo gratis). */
      videoBudgetUsd?: number;
      /** Rutas que permite la estrategia del Director (intento 2 sin IA, intento 3 solo tarjetas). Ausente = todas. */
      allowedRoutes?: Partial<Record<'aiVideo' | 'aiImage' | 'stock' | 'stickman', unknown>>;
    };
    const videoBudget = { left: config.videoEngines.allowPaid ? Math.max(0, Math.min(50, Number(body.videoBudgetUsd) || 0)) : 0 };

    const idempotencyKey = readIdempotencyKey(req, body.idempotencyKey);
    const existing = jobStore.findByIdempotencyKey(rec.licenseId, idempotencyKey);
    if (existing) {
      return reply.code(200).send({ ok: true, idempotent: true, job: existing, creditsRemaining: auth.snapshot(rec).creditsRemaining });
    }

    const aspect = body.aspectRatio === '16:9' ? '16:9' : body.aspectRatio && body.aspectRatio !== '9:16' ? null : '9:16';
    if (!aspect) {
      return reply.code(400).send({ ok: false, error: 'Formato no soportado para producción local: usa 9:16 o 16:9.' });
    }
    let plan;
    try {
      plan = planLocalProduction(sanitizeNarrationText(body.script || ''), { mood: body.visualMood });
    } catch (err) {
      return reply.code(400).send({ ok: false, error: err instanceof Error ? err.message : 'Guion inválido.' });
    }

    const mediaCheck = normalizeSceneMedia(body.sceneMedia, plan.scenes.length);
    if (mediaCheck.errors.length) {
      return reply.code(400).send({ ok: false, error: mediaCheck.errors.join(' ') });
    }
    const mediaSpecs: SceneMediaSpec[] = mediaCheck.specs;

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
      result: { engine: 'ffmpeg_local', mode: 'produce_local', aiUsed: false, plan },
    });

    const failParent = (message: string) => {
      const cur = jobStore.get(parent.id);
      if (!cur || cur.status === 'cancelled' || cur.status === 'failed') return;
      jobStore.update(parent.id, { status: 'failed', error: redactSecrets(message) });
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
                rate: body.voiceRate,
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
            note(`Voz sintetizada (${batch.provider}).`, 8);
          } catch (err) {
            note(`Voz no disponible, se continúa sin voz: ${redactSecrets(err instanceof Error ? err.message : String(err))}`, 8);
          }
        }

        // 2) Un medio por escena: tu imagen/clip, archivo público o stock, IA (solo si hay motor conectado) o,
        //    si no hay nada de eso (o falla), una tarjeta tipográfica con el motivo anotado. Nunca se sustituye en silencio.
        const saveRemoteAsset = async (item: UnifiedMediaItem): Promise<{ url: string; kind: 'image' | 'video' }> => {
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
          return { url: `/v1/media/uploads/${assetId}`, kind };
        };

        type Resolved = { kind: 'text' | 'image' | 'video'; url?: string; report: SceneSourceReport };
        let autoAiVideoUsed = 0;
        const tryStock = async (sc: (typeof scenes)[number], spec: SceneMediaSpec, requested: SceneSourceKind = 'stock'): Promise<Resolved | string> => {
          const n = sc.index + 1;
          const query = spec.query || (spec.kind === 'auto' ? spec.prompt : undefined) || sc.text;
          type StockItems = Awaited<ReturnType<typeof mediaEngine.search>>['items'];
          const downloadErrors: string[] = [];
          let videoQuery = query;
          let photoQuery = query;
          let videoItems: StockItems = [];
          let photoItems: StockItems = [];

          const attemptStock = async (items: StockItems, preferVideo: boolean, relevanceQuery: string): Promise<Resolved | undefined> => {
            const recentStock = loadRecentAssetUrls(250);
            const freshItems = items.filter((item) => !recentStock.has(item.downloadUrl) && !usedUrlsInRender.has(item.downloadUrl));
            let pool = freshItems.length >= 2 ? freshItems : items.slice();

            for (let skip = 0; skip < (spec.variant || 0) && pool.length > 1; skip++) {
              const best = pickStockItem(pool, aspect, preferVideo, relevanceQuery);
              if (!best) break;
              pool = pool.filter((item) => item.id !== best.id);
            }

            for (let attempt = 0; attempt < 3; attempt++) {
              const pick = pickStockItem(pool, aspect, preferVideo, relevanceQuery);
              if (!pick) break;
              pool = pool.filter((item) => item.id !== pick.id);

              try {
                const saved = await saveRemoteAsset(pick);
                if (saved?.url) recordRecentAssetUrl(saved.url, 250);
                if (pick?.downloadUrl) recordRecentAssetUrl(pick.downloadUrl, 250);
                const stockCredit = formatCredit(pick);
                const usedKind = saved.kind === 'video' ? 'stock_video' : 'stock_photo';
                if (autoAiVideoUsed < MAX_AI_SCENES && (videoBudget.left > 0 || renderEngine.listVideoModels().some((m) => m.available && m.mode === 'image_to_video'))) {
                  const stockPrompt = `${spec.prompt || relevanceQuery || sc.text}, enhanced and animated from ${usedKind} reference`;
                  const transformed = await tryAiVideo(sc, { ...spec, prompt: stockPrompt }, requested).catch(() => null);
                  if (transformed && typeof transformed !== 'string') {
                    autoAiVideoUsed++;
                    return {
                      ...transformed,
                      report: {
                        ...transformed.report,
                        used: usedKind,
                        credit: `${stockCredit} -> editado/animado con IA (${transformed.report.credit || 'motor de vídeo'})`,
                      },
                    };
                  }
                }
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
                downloadErrors.push(`${pick.source}: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
              }
            }
            return undefined;
          };

          try {
            try {
              let foundVideos = await mediaEngine.search({ query, type: 'video', aspect, limit: 24, smartTranslate: true });
                            if (foundVideos.items.filter((i) => i.type === 'video').length < 6 && sc.text && sc.text !== query) {
                              const altVideos = await mediaEngine.search({ query: sc.text, type: 'video', aspect, limit: 24, smartTranslate: true }).catch(() => null);
                              if (altVideos && Array.isArray(altVideos.items) && altVideos.items.length) {
                                const seenIds = new Set(foundVideos.items.map((x) => x.id));
                                for (const extra of altVideos.items) {
                                  if (!seenIds.has(extra.id)) { seenIds.add(extra.id); foundVideos.items.push(extra); }
                                }
                              }
                            }
              videoQuery = foundVideos.query || query;
              videoItems = foundVideos.items.filter((item) => item.type === 'video');
            } catch (err) {
              downloadErrors.push(`video search: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
            }

            const videoResult = await attemptStock(videoItems, true, videoQuery);
            if (videoResult) return videoResult;

            try {
              const foundPhotos = await mediaEngine.search({ query, type: 'photo', aspect, limit: 24, smartTranslate: true });
              photoQuery = foundPhotos.query || query;
              photoItems = foundPhotos.items.filter((item) => item.type === 'photo');
            } catch (err) {
              downloadErrors.push(`photo search: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
            }

            const photoResult = await attemptStock(photoItems, false, photoQuery);
            if (photoResult) return photoResult;

            return videoItems.length || photoItems.length
              ? `Stock download failed. Videos: ${videoItems.length}; photos: ${photoItems.length}. Errors: ${downloadErrors.join(" | ")}`.slice(0, 500)
              : `No stock results for "${query.slice(0, 40)}". Check media sources and connectivity.`;
          } catch (err) {
            return `Stock search unavailable: ${redactSecrets(err instanceof Error ? err.message : String(err))}`.slice(0, 200);
          }
        };
        const tryAiVideo = async (sc: (typeof scenes)[number], spec: SceneMediaSpec, requested: SceneSourceKind): Promise<Resolved | string> => {
          const n = sc.index + 1;
          const aiPrompt = `${spec.prompt || sc.text}${spec.variant ? `, alternative take ${spec.variant + 1}, different framing and composition` : ''}`;
          const depletedZeroGpuMotors = new Set<string>();
          const picks = [...freeVideoPicks(aiPrompt, 3, aspect), ...(videoBudget.left > 0 ? paidVideoPicks(aiPrompt) : [])]
            .sort((a, b) => motorWeightByName(`${b.engineId} ${b.name} ${b.route?.model || ''}`) - motorWeightByName(`${a.engineId} ${a.name} ${a.route?.model || ''}`));
          if (!picks.length) return config.videoEngines.allowPaid ? 'ningún motor de vídeo IA disponible (gratis o dentro del presupuesto)' : 'ningún motor de IA gratuito está conectado; los de pago están bloqueados (VF_ALLOW_PAID_VIDEO_ENGINES=0)';
          const aiCost = config.engines.render.creditCostGenerate;
          const failures: string[] = [];
          for (const pick of picks) {
            if (depletedZeroGpuMotors.has(pick.engineId)) continue;
            if (cancelled()) break;
            if (!auth.consumeCredits(rec, 'render', aiCost, { reason: 'render_produce_local_ai_scene' })) return 'créditos insuficientes para la escena con IA';
            const dur = Math.min(8, Math.max(3, Math.ceil(sc.durationSec)));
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
            try {
              const created = await renderEngine.createVideoGenerationJob(
                rec.licenseId,
                { provider: pick.route!.via, model: pick.route!.model, prompt: aiPrompt, aspectRatio: aspect, durationSec: dur, duration: dur, ...(costApproval ? { costApproval } : {}) },
                { idempotencyKey: `${keyBase}-ai-${sc.index}-${pick.engineId}`, creditCost: aiCost, strictProvider: true }
              );
              const done = await waitChild(created.job.id, 900_000, `Escena ${n} (IA · ${pick.name})`);
              if (!done.outputUrl) throw new Error('el motor no devolvió archivo');
              // Agente de calidad: los clips IA suelen salir a 16 fps; se suavizan si hay herramienta (RIFE o FFmpeg).
              const smooth = await ctx.toolRunner.smoothIfNeeded(done.outputUrl, rec.licenseId).catch(() => ({ url: done.outputUrl as string, note: undefined as string | undefined }));
              return { kind: 'video', url: smooth.url, report: { scene: n, requested, used: 'ai', credit: `Generado por IA · ${pick.name}${costApproval ? ` · de pago, tope ${costApproval.maxUsd.toFixed(2)} USD` : ' · gratis'}${smooth.note ? ` · ${smooth.note}` : ''}${failures.length ? ` (tras fallar: ${failures.length})` : ''}` } };
            } catch (err) {
              auth.refundCredits(rec, 'render', aiCost, { reason: 'render_produce_local_ai_scene_failed' });
              failures.push(`${pick.name}: ${redactSecrets(err instanceof Error ? err.message : String(err))}`.slice(0, 90));
            }
          }
          return `la IA no pudo generar la escena (${failures.join(' | ')})`;
        };
        // Imagen IA (Cloudflare, gratis con cupo) + movimiento 2.5D en tu CPU. NO es vídeo generativo: es una imagen animada.
        const seenImageHashes: string[] = [];
        const RECENT_ASSETS_FILE = path.join(process.cwd(), 'data', 'recent-used-assets.json');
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
            const basePrompt = `${(spec.prompt || sc.text).slice(0, 900)}${spec.variant ? `, alternative take ${spec.variant + 1}, different framing and composition` : ''}`;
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
            if (autoAiVideoUsed < MAX_AI_SCENES && (videoBudget.left > 0 || renderEngine.listVideoModels().some((m) => m.available && m.mode === 'image_to_video'))) {
              const chained = await tryAiVideo(sc, { ...spec, prompt: `${basePrompt}, animated from reference image` }, requested).catch(() => null);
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
                '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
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

        const resolveScene = async (sc: (typeof scenes)[number], spec: SceneMediaSpec): Promise<Resolved> => {
          const n = sc.index + 1;
          const text = (reason?: string): Resolved => ({ kind: 'text', report: { scene: n, requested: spec.kind, used: 'text', fallbackReason: reason } });
          if (spec.kind === 'text') return text();
          if (spec.kind === 'image' || spec.kind === 'video') {
            if (spec.generated) return { kind: 'video', url: spec.url, report: { scene: n, requested: 'video', used: 'ai', credit: 'Clip de vídeo generado por IA (importado de tu cuaderno de Kaggle · modelo abierto, según tu cuaderno)' } };
            return { kind: spec.kind, url: spec.url, report: { scene: n, requested: spec.kind, used: spec.kind } };
          }
          const asResolved = (r: Resolved | string): Resolved => (typeof r === 'string' ? text(r) : r);
          if (spec.kind === 'stock') return asResolved(await tryStock(sc, spec));
          if (spec.kind === 'ai') return asResolved(await tryAiVideo(sc, spec, 'ai'));
          if (spec.kind === 'ai_image') return asResolved(await tryAiImage(sc, spec, 'ai_image'));
          if (spec.kind === 'stickman') return asResolved(await tryStickman(sc, spec, 'stickman'));
          // auto: escalera de métodos (ver sceneLadder). Cada escalón que falla deja su motivo anotado.
          if (spec.prefer === 'text') return text('tarjeta tipográfica elegida por el Director Visual para este plano');
          const scenePromptContext = `${spec.prompt || spec.query || sc.text}`;
          if (!spec.variant) {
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
          if (autoAiVideoUsed >= MAX_AI_SCENES) caps.aiVideo = false;
          for (const step of sceneLadder(caps, spec.prefer)) {
            if (cancelled()) break;
            if (step === 'text') break;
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
        for (const sc of scenes) {
          if (cancelled()) return;
          const rawResolved = await resolveScene(sc, mediaSpecs[sc.index]);
          const r = finalizeSceneResult(rawResolved, `${mediaSpecs[sc.index].prompt || mediaSpecs[sc.index].query || sc.text}`, rawResolved.report.used);
          resolved[sc.index] = r;
          if (r.kind === 'text') pendingCards.push(sc.index);
          else progressNote(sc, r.report);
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
            const done = await waitChild(created.job.id, 180_000, `Escena ${sc.index + 1}`);
            if (!done.outputUrl) throw new Error(`Escena ${sc.index + 1}: el motor no devolvió archivo.`);
            resolved[sc.index] = { kind: 'video', url: done.outputUrl, report: resolved[sc.index].report };
            progressNote(sc, resolved[sc.index].report);
          }
        };
        await Promise.all([cardWorker(), cardWorker()]);
        if (cancelled()) return;
        const reports = resolved.map((r) => r.report);
        const clipUrls = resolved.map((r) => r.url as string);

        // 3) Exportación con subtítulos, transiciones y música (real si hay red; si no, sintética)
        const musicChoice = await chooseMusic(body.music, body.musicAudioUrl, body.visualMood && body.visualMood !== 'auto' ? body.visualMood : plan.scenes[0]?.mood);
        if (musicChoice.source !== 'none') note(`Música: ${musicChoice.note}${musicChoice.credit ? ` ${musicChoice.credit}` : ''}`);
        const handle = String(body.watermarkHandle || '').trim();
        const payload: ExportProjectPayload = {
          title: String(body.title || '').trim() || scenes[0].text.slice(0, 60),
          aspectRatio: aspect,
          subtitleStyle: body.subtitleStyle || 'hormozi',
          renderMode: 'ffmpeg_local',
          scriptSource: 'user_edited',
          ctaText: body.ctaText ? String(body.ctaText).slice(0, 80) : undefined,
          watermarkEnabled: Boolean(handle),
          watermarkHandle: handle || undefined,
          watermarkPosition: 'top_right',
          progressBar: body.progressBar !== false,
          voiceAudioUrl,
          voiceWords,
          musicAudioUrl: musicChoice.url,
          musicVolume: typeof body.musicVolume === 'number' ? body.musicVolume : 0.16,
          fps: 30,
          preset: 'veryfast',
          scenes: scenes.map((sc, i) => ({
            id: `sc-local-${i + 1}`,
            order: i + 1,
            narrativeGoal: 'Desarrollo',
            narration: sc.text,
            screenText: '',
            durationSec: sc.durationSec,
            mediaUrl: clipUrls[i],
            mediaKind: (resolved[i].report.used === 'image' || resolved[i].report.used === 'stock_photo' ? 'image' : 'video') as 'image' | 'video',
            ...(resolved[i].report.used === 'image' || resolved[i].report.used === 'stock_photo' ? { kenBurns: true, motion: motionFor(i) } : {}),
            // Sin voz, la tarjeta de texto ya muestra la frase: no se repite como subtítulo (P-34).
            ...(resolved[i].report.used === 'text' && !voiceAudioUrl ? { hideSubtitles: true } : {}),
            transition: i % 2 === 0 ? ('fade' as const) : ('whip' as const),
            sfxTag: i === 0 ? ('boom' as const) : i % 2 === 0 ? ('pop' as const) : ('none' as const),
          })),
        };
        if (cancelled()) return;
        const exp = await renderEngine.createStudioExportJob(rec.licenseId, payload, { idempotencyKey: `${keyBase}-export`, creditCost: 0 });
        const finished = await waitChild(exp.job.id, 360_000, 'Exportación', (p) => {
          jobStore.update(parent.id, { progress: 60 + Math.round(p * 0.38) });
        });
        const res = (finished.result || {}) as Record<string, unknown>;
        const downloadUrl = `/v1/render/jobs/${parent.id}/download`;
        note('Vídeo exportado.', 100);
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
            attributions: reports.filter((r) => r.credit).map((r) => ({ scene: r.scene, credit: r.credit })),
            music: { source: musicChoice.source, ...(musicChoice.credit ? { credit: musicChoice.credit } : {}) },
            fileName: res.fileName,
            sizeBytes: res.sizeBytes,
            totalDurationSec: res.totalDurationSec,
            downloadUrl,
            voice: voiceAudioUrl ? body.voiceProvider : 'none',
            plan,
            exportJobId: finished.id,
            // Línea de tiempo para «Exportar a editor (.otio)» en Modo director.
            timeline: {
              fps: 30,
              aspect,
              title: String(body.title || '').slice(0, 80),
              voiceAudioUrl,
              scenes: scenes.map((sc, i) => ({ order: i + 1, url: clipUrls[i], mediaKind: (resolved[i].report.used === 'image' || resolved[i].report.used === 'stock_photo' ? 'image' : 'video') as 'image' | 'video', durationSec: sc.durationSec, narration: sc.text, used: resolved[i].report.used })),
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
