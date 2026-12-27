import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { GatewayConfig } from '../../core/config.js';
import type { KeyPoolManager } from '../../core/key-pool.js';
import type { GatewayJob, JobStore } from '../../core/job-store.js';
import type { PersistedMediaAsset, PersistentStateStore } from '../../core/state-store.js';
import {
  assertAllowedMediaProxyUrl,
  assertSafeResolvedUrl,
  redactSecrets,
  verifyHmacSha256,
} from '../../core/security.js';
import type { MediaSearchEngine } from '../media/router.js';
import {
  MAX_EXPORT_DURATION_SEC,
  validateExportProject,
  type ExportProjectPayload,
  type RenderModeId,
} from './export-validator.js';
import {
  isFfmpegAvailable,
  LOCAL_RENDER_DIR,
  LOCAL_UPLOAD_DIR,
  resolveSafeFile,
  runLocalFfmpegRender,
} from './ffmpeg-local.js';
import { buildShotstackExportPayload } from './shotstack-builder.js';
import { decideSpend, SpendBlockedError, spendClassOf, type SpendDecision } from '../../core/spend-guard.js';
import { estimateActionCostUsd } from '../../core/cost-estimator.js';
import { assessClip, describeQc } from './clip-qc.js';
import { RemoteGpuVideoAdapter } from './remote-gpu-adapter.js';
import { registerCatalogVideoAdapters } from '../video-catalog/registry.js';
import { MusicLibrary, MUSIC_SCHEME } from '../media/music-library.js';
import {
  TtsEngine,
  type SceneTtsBatchRequest,
  type SceneTtsBatchResponse,
  type TtsRequest,
  type TtsResponse,
} from './tts-engine.js';
import {
  APIFRAME_JOBS_ENDPOINT,
  ApiframeVideoAdapter,
  FfmpegLocalVideoAdapter,
  HuggingFaceVideoAdapter,
  JSON2VIDEO_API_ENDPOINT,
  Json2VideoAdapter,
  REPLICATE_API_BASE,
  ReplicateVideoAdapter,
  type VideoGenerationInput,
  type VideoGenerationProviderAdapter,
  type VideoModelSpec,
} from './video-gen-adapter.js';

export type { SceneTtsBatchRequest, SceneTtsBatchResponse, TtsRequest, TtsResponse };

export interface RenderGenerateRequest {
  provider: 'json2video' | 'shotstack' | 'cloudinary' | 'fal' | 'replicate';
  model?: string;
  styleAnchor?: string;
  payload: Record<string, unknown>;
}

export interface RemotionCompatibleClip {
  id: string;
  order: number;
  fromFrame: number;
  durationInFrames: number;
  startSec: number;
  durationSec: number;
  src: string;
  mediaKind: 'video' | 'image';
  kenBurns: boolean;
  motion: string;
  transition: string;
  sfxTag: string;
  narration: string;
  screenText?: string;
}

export interface RemotionCompatibleComposition {
  schema: 'remotion-compatible/v1';
  compositionId: string;
  title: string;
  fps: 30 | 60;
  width: number;
  height: number;
  durationInFrames: number;
  totalDurationSec: number;
  subtitleStyle: string;
  audio: {
    voiceAudioUrl?: string;
    musicAudioUrl?: string;
    musicVolume: number;
    voiceWordsCount: number;
  };
  clips: RemotionCompatibleClip[];
}

function parseRetryAfterHeader(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function appendVisualStyleAnchor(prompt: string, styleAnchor?: string): string {
  const cleanPrompt = String(prompt || '').trim();
  const cleanAnchor = String(styleAnchor || '').trim();
  if (!cleanAnchor) return cleanPrompt;
  if (cleanPrompt.toLowerCase().includes(cleanAnchor.toLowerCase())) return cleanPrompt;
  return `${cleanPrompt}, visual style anchor: ${cleanAnchor}, consistent lighting and color grading, no text, no watermark`;
}

export function resolveDualRenderTarget(
  requestedMode: RenderModeId | undefined,
  hasShotstack: boolean,
  hasCloudinary: boolean
): 'shotstack' | 'ffmpeg_local' {
  const mode = requestedMode || 'auto';
  if (mode === 'ffmpeg_local') return 'ffmpeg_local';
  if (mode === 'cloud') {
    if (hasShotstack) return 'shotstack';
    // Sin llaves de nube: se exporta gratis en local en vez de fallar (la nube es de pago y opcional).
    return 'ffmpeg_local';
  }
  return hasShotstack ? 'shotstack' : 'ffmpeg_local';
}

export function buildRemotionCompatibleComposition(
  project: ExportProjectPayload,
  totalDurationSec?: number
): RemotionCompatibleComposition {
  const fps: 30 | 60 = project.fps === 60 ? 60 : 30;
  const isHorizontal = project.aspectRatio === '16:9';
  const width = isHorizontal ? 1920 : 1080;
  const height = isHorizontal ? 1080 : 1920;

  let cursorSec = 0;
  const clips: RemotionCompatibleClip[] = (project.scenes || []).map((sc, idx) => {
    const dur = Math.max(0.8, Math.min(60, Number(sc.durationSec) || 4.8));
    const fromFrame = Math.round(cursorSec * fps);
    const durationInFrames = Math.max(1, Math.round(dur * fps));
    const clip: RemotionCompatibleClip = {
      id: sc.id || `sc-${idx + 1}`,
      order: sc.order || idx + 1,
      fromFrame,
      durationInFrames,
      startSec: Number(cursorSec.toFixed(3)),
      durationSec: Number(dur.toFixed(3)),
      src: sc.mediaUrl,
      mediaKind: sc.mediaKind,
      kenBurns: sc.kenBurns !== false,
      motion: sc.motion || (idx % 3 === 0 ? 'zoom_in' : idx % 3 === 1 ? 'pan_right' : 'zoom_out'),
      transition: sc.transition || (idx % 2 === 0 ? 'fade' : 'whip'),
      sfxTag: sc.sfxTag || 'none',
      narration: sc.narration,
      screenText: sc.screenText,
    };
    cursorSec += dur;
    return clip;
  });

  const resolvedDur = Number((totalDurationSec ?? cursorSec).toFixed(3));
  return {
    schema: 'remotion-compatible/v1',
    compositionId: project.aspectRatio === '16:9' ? 'ViralLandscape16x9' : 'ViralVertical9x16',
    title: project.title || 'Viral Studio Composition',
    fps,
    width,
    height,
    durationInFrames: Math.max(1, Math.round(resolvedDur * fps)),
    totalDurationSec: resolvedDur,
    subtitleStyle: project.subtitleStyle || 'hormozi',
    audio: {
      voiceAudioUrl: project.voiceAudioUrl,
      musicAudioUrl: project.musicAudioUrl,
      musicVolume: typeof project.musicVolume === 'number' ? project.musicVolume : 0.16,
      voiceWordsCount: Array.isArray(project.voiceWords) ? project.voiceWords.length : 0,
    },
    clips,
  };
}

/**
 * Copia permanente de cada vídeo terminado: viral-factory-gateway/data/videos (junto al estado del Gateway). El render
 * se hace en la carpeta temporal del sistema, que Windows y los limpiadores pueden vaciar. No borra nada; si no puede
 * copiar (disco lleno, permisos), el vídeo sigue disponible en la carpeta temporal y se indica con `archived: false`.
 */
export const VIDEO_ARCHIVE_DIR = path.resolve(process.env.VF_VIDEO_ARCHIVE_DIR || path.join(process.cwd(), 'data', 'videos'));
export function archiveRenderedVideo(sourceFile: string, fileName: string): boolean {
  try {
    fs.mkdirSync(VIDEO_ARCHIVE_DIR, { recursive: true });
    const dest = resolveSafeFile(VIDEO_ARCHIVE_DIR, fileName);
    if (!fs.existsSync(dest)) fs.copyFileSync(sourceFile, dest);
    return true;
  } catch {
    return false;
  }
}

/** Tamaño máximo de un clip, foto o audio remoto que entra en una exportación. */
const MAX_REMOTE_BYTES = 150 * 1024 * 1024;

export class RenderEngine {
  private ffmpegChecked: boolean | null = null;
  private readonly videoAdapters = new Map<string, VideoGenerationProviderAdapter>();
  private readonly ttsEngine: TtsEngine;
  /** Música real de fondo (Openverse, sin clave, CC0/CC BY). */
  readonly music: MusicLibrary;

  constructor(
    private readonly config: GatewayConfig,
    private readonly keyPool: KeyPoolManager,
    private readonly jobStore: JobStore,
    private readonly stateStore?: PersistentStateStore,
    private readonly onJobFailedRefund?: (job: GatewayJob, reason: string) => void,
    private readonly mediaEngine?: MediaSearchEngine
  ) {
    this.ttsEngine = new TtsEngine(config, keyPool, stateStore);
    this.music = new MusicLibrary({ enabled: config.engines.media.enablePublicArchives });
    this.registerVideoAdapter(new Json2VideoAdapter(keyPool));
    this.registerVideoAdapter(new ApiframeVideoAdapter(keyPool));
    this.registerVideoAdapter(new ReplicateVideoAdapter(keyPool));
    this.registerVideoAdapter(new HuggingFaceVideoAdapter(keyPool, config.ffmpegBin));
    this.registerVideoAdapter(new FfmpegLocalVideoAdapter(config.ffmpegBin, mediaEngine));
    // Motor intercambiable opt-in: solo existe si el usuario configura REMOTE_GPU_URL.
    if (config.remoteGpuUrl) {
      this.registerVideoAdapter(new RemoteGpuVideoAdapter(config.remoteGpuUrl, config.remoteGpuToken || undefined));
    }
    // Catalogo modular de motores: cada adaptador se registra SOLO con configuracion valida y activacion expresa
    // (VF_VIDEO_ENGINES; los de pago ademas exigen VF_ALLOW_PAID_VIDEO_ENGINES=1). Por defecto no se registra ninguno.
    registerCatalogVideoAdapters(this, config, keyPool);
    void isFfmpegAvailable(this.config.ffmpegBin).then((ok) => {
      this.ffmpegChecked = ok;
    });
  }

  registerVideoAdapter(adapter: VideoGenerationProviderAdapter): void {
    this.videoAdapters.set(adapter.providerId, adapter);
  }

  getVideoAdapter(providerId: string): VideoGenerationProviderAdapter | undefined {
    return this.videoAdapters.get(providerId);
  }

  registeredVideoProviders(): string[] {
    return [...this.videoAdapters.keys()];
  }

  /** Un adaptador esta "listo" si tiene configuracion valida (sin consumir nada). */
  isVideoProviderReady(pid: string): boolean {
    const a = this.videoAdapters.get(pid);
    if (!a) return false;
    if (pid === 'ffmpeg_local') return this.ffmpegChecked !== false;
    if (pid === 'remote_gpu') return true;
    if (typeof a.isConfigured === 'function') return a.isConfigured();
    return this.keyPool.hasKeys(pid);
  }

  listVideoModels(): Array<VideoModelSpec & { available: boolean }> {
    const out: Array<VideoModelSpec & { available: boolean }> = [];
    for (const adapter of this.videoAdapters.values()) {
      const available =
        adapter.providerId === 'ffmpeg_local'
          ? this.ffmpegChecked !== false
          : typeof adapter.isConfigured === 'function'
            ? adapter.isConfigured()
            : this.keyPool.hasKeys(adapter.providerId);
      for (const spec of adapter.listModels()) {
        out.push({ ...spec, available });
      }
    }
    return out;
  }

  listAssets(licenseId: string, kind?: PersistedMediaAsset['kind']): PersistedMediaAsset[] {
    if (!this.stateStore) return [];
    return this.stateStore.listAssets(licenseId, kind);
  }

  /**
   * QC objetivo del clip generado (solo lectura, no bloquea ni cambia el estado del trabajo).
   * Solo analiza clips locales servidos en /v1/media/uploads/<nombre>; los remotos no se descargan.
   * Anade `result.qc` y una linea de log. Si falla el analisis, el trabajo queda como estaba.
   */
  private attachClipQc(jobId: string, videoUrl: string | undefined): void {
    const m = /^\/v1\/media\/uploads\/([a-zA-Z0-9._-]+)$/.exec(videoUrl || '');
    if (!m) return;
    let file: string;
    try {
      file = resolveSafeFile(LOCAL_UPLOAD_DIR, m[1]);
    } catch {
      return;
    }
    if (!fs.existsSync(file)) return;
    void assessClip(file, { ffmpegBin: this.config.ffmpegBin })
      .then((qc) => {
        const cur = this.jobStore.get(jobId);
        if (!cur) return;
        this.jobStore.update(jobId, {
          result: { ...(cur.result || {}), qc },
          logs: [...(cur.logs || []), describeQc(qc)],
        });
      })
      .catch(() => undefined);
  }

  private persistGeneratedAsset(asset: Omit<PersistedMediaAsset, 'id' | 'createdAt'>): PersistedMediaAsset | null {
    if (!this.stateStore) return null;
    return this.stateStore.saveAsset({
      ...asset,
      id: `ast_${crypto.randomBytes(6).toString('hex')}`,
      createdAt: new Date().toISOString(),
    });
  }

  private markJobFailedWithRefund(job: GatewayJob, errorMsg: string, reason: string): GatewayJob {
    const updated = this.jobStore.update(job.id, {
      status: 'failed',
      error: redactSecrets(errorMsg),
    })!;
    if (!updated.creditsRefunded && updated.creditCost && updated.creditCost > 0 && this.onJobFailedRefund) {
      this.onJobFailedRefund(updated, reason);
      this.jobStore.update(updated.id, { creditsRefunded: true });
    }
    return this.jobStore.get(updated.id)!;
  }

  getHealth(): {
    enabled: boolean;
    status: 'online' | 'degraded' | 'disabled';
    maxExportDurationSec: number;
    providers: Record<string, boolean>;
    capabilities: {
      imageGeneration: boolean;
      videoGeneration: boolean;
      tts: boolean;
      compositionCloud: boolean;
      compositionLocalFfmpeg: boolean;
      mediabunnyProbe: boolean;
      remotionSchema: boolean;
    };
  } {
    if (!this.config.engines.render.enabled) {
      return {
        enabled: false,
        status: 'disabled',
        maxExportDurationSec: this.config.engines.render.maxExportDurationSec,
        providers: {},
        capabilities: {
          imageGeneration: false,
          videoGeneration: false,
          tts: false,
          compositionCloud: false,
          compositionLocalFfmpeg: false,
          mediabunnyProbe: true,
          remotionSchema: true,
        },
      };
    }
    const providers = {
      edgeTts: true,
      localWindowsTts: process.platform === 'win32',
      geminiTts: this.keyPool.hasKeys('gemini'),
      openaiTts: this.keyPool.hasKeys('openai'),
      json2video: this.keyPool.hasKeys('json2video'),
      apiframe: this.keyPool.hasKeys('apiframe'),
      replicate: this.keyPool.hasKeys('replicate'),
      huggingface: this.keyPool.hasKeys('huggingface'),
      shotstack: this.keyPool.hasKeys('shotstack'),
      cloudinary: Boolean(
        this.config.cloudinary.cloudName &&
          this.config.cloudinary.apiKey &&
          this.config.cloudinary.apiSecret
      ),
      ffmpegLocal: this.ffmpegChecked !== false,
    };
    const anyReady = Object.values(providers).some(Boolean);
    return {
      enabled: true,
      status: anyReady ? 'online' : 'degraded',
      maxExportDurationSec: Math.min(MAX_EXPORT_DURATION_SEC, this.config.engines.render.maxExportDurationSec),
      providers,
      capabilities: {
        imageGeneration: providers.replicate || providers.huggingface,
        videoGeneration:
          providers.json2video ||
          providers.apiframe ||
          providers.replicate ||
          providers.huggingface ||
          providers.ffmpegLocal,
        tts: providers.edgeTts || providers.localWindowsTts || providers.geminiTts || providers.openaiTts,
        compositionCloud: providers.shotstack,
        compositionLocalFfmpeg: providers.ffmpegLocal,
        mediabunnyProbe: true,
        remotionSchema: true,
      },
    };
  }

  listVoices(): Promise<Array<{ id: string; name: string; provider: string }>> {
    return this.ttsEngine.listVoices();
  }

  synthesizeSpeech(req: TtsRequest, licenseId?: string): Promise<TtsResponse> {
    return this.ttsEngine.synthesize(req, licenseId);
  }

  synthesizeSceneBatch(req: SceneTtsBatchRequest, licenseId?: string): Promise<SceneTtsBatchResponse> {
    return this.ttsEngine.synthesizeSceneBatch(req, licenseId);
  }

  async createVideoGenerationJob(
    licenseId: string,
    input: VideoGenerationInput,
    opts?: { idempotencyKey?: string; creditCost?: number; strictProvider?: boolean }
  ): Promise<{ job: GatewayJob; idempotentHit: boolean }> {
    if (!this.config.engines.render.enabled) {
      throw new Error('Motor 4 (Generación de Video) está desactivado.');
    }

    const existing = this.jobStore.findByIdempotencyKey(licenseId, opts?.idempotencyKey);
    if (existing) {
      return { job: existing, idempotentHit: true };
    }

    const rawProvider = String(input.provider || 'auto').trim().toLowerCase();
    const requestedProvider = rawProvider === 'fal' && !this.videoAdapters.has('fal') ? 'auto' : rawProvider;
    if (requestedProvider !== 'auto' && !this.videoAdapters.has(requestedProvider)) {
      throw new Error(`Proveedor de generación de video no registrado: ${requestedProvider}`);
    }

    const basePriority = (
      this.config.engines.render.videoPriority || [
        'json2video',
        'apiframe',
        'replicate',
        'huggingface',
        'ffmpeg_local',
      ]
    ).filter((p) => this.videoAdapters.has(p));
    // Si el usuario configuro una GPU remota propia, "auto" la prefiere: no tiene coste por llamada para el Gateway.
    if (this.videoAdapters.has('remote_gpu') && !basePriority.includes('remote_gpu')) basePriority.unshift('remote_gpu');

    const modelStr = String(input.model || '').trim().toLowerCase();
    let ordered: string[];
    if (requestedProvider !== 'auto') {
      ordered = [requestedProvider, ...basePriority.filter((p) => p !== requestedProvider)];
    } else if (modelStr.startsWith('apiframe/')) {
      ordered = ['apiframe', ...basePriority.filter((p) => p !== 'apiframe')];
    } else if (modelStr.startsWith('replicate/')) {
      ordered = ['replicate', ...basePriority.filter((p) => p !== 'replicate')];
    } else if (modelStr.startsWith('huggingface/')) {
      ordered = ['huggingface', ...basePriority.filter((p) => p !== 'huggingface')];
    } else if (modelStr.startsWith('remote_gpu/')) {
      ordered = ['remote_gpu', ...basePriority.filter((p) => p !== 'remote_gpu')];
    } else if (modelStr.startsWith('ffmpeg_local/')) {
      ordered = ['ffmpeg_local', ...basePriority.filter((p) => p !== 'ffmpeg_local')];
    } else if (modelStr.startsWith('json2video/')) {
      ordered = ['json2video', ...basePriority.filter((p) => p !== 'json2video')];
    } else if (modelStr.includes('/') && this.videoAdapters.has(modelStr.split('/')[0])) {
      // Motores del catalogo modular (openrouter/, fal/, wavespeed/, comfyui/, openai_compat/): el prefijo elige el adaptador.
      const pfx = modelStr.split('/')[0];
      ordered = [pfx, ...basePriority.filter((p) => p !== pfx)];
    } else {
      ordered = basePriority.length
        ? basePriority
        : ['json2video', 'apiframe', 'replicate', 'huggingface', 'ffmpeg_local'];
    }

    const isCandidateReady = (pid: string): boolean => this.isVideoProviderReady(pid);

    // Modo estricto (comparacion entre motores): NUNCA se sustituye el motor pedido por otro.
    if (opts?.strictProvider) {
      const only = requestedProvider !== 'auto' ? requestedProvider : modelStr.split('/')[0];
      const strictAdapter = this.videoAdapters.get(only);
      if (!strictAdapter) throw new Error(`Motor no registrado: ${only || '(sin proveedor)'}.`);
      if (!isCandidateReady(only)) throw new Error(`El motor ${only} esta registrado pero no tiene configuracion valida.`);
      if (input.model && !strictAdapter.passthroughModels) {
        const known = strictAdapter.listModels();
        if (known.length > 0 && !known.some((m) => m.id.toLowerCase() === String(input.model).toLowerCase())) {
          throw new Error(`El modelo ${input.model} no esta registrado en el motor ${only}.`);
        }
      }
      ordered = [only];
    }

    const configuredCandidates = ordered.filter(isCandidateReady);
    const readyOrRegistered =
      configuredCandidates.length > 0 ? configuredCandidates : ordered.filter((pid) => this.videoAdapters.has(pid));
    // GUARDIÁN DE GASTO: cada candidato (también los de respaldo) pasa por el control de presupuesto. Un motor de pago
    // solo entra con VF_ALLOW_PAID_VIDEO_ENGINES=1 Y la aprobación explícita de ESTA petición para ESE motor.
    const KNOWN_PRICE = new Set(['json2video', 'apiframe', 'replicate', 'fal', 'wavespeed', 'openrouter', 'kling', 'runway', 'luma', 'google_veo', 'minimax', 'pixverse', 'vidu', 'krea']);
    const spendDecisions: SpendDecision[] = readyOrRegistered.map((pid) => {
      const cls = spendClassOf(pid);
      const est = cls === 'paid' || cls === 'unknown'
        ? (KNOWN_PRICE.has(pid) ? estimateActionCostUsd({ action: 'video_generation', provider: pid, model: String(input.model || '').toLowerCase().startsWith(`${pid}/`) ? input.model : undefined, durationSec: Number(input.duration ?? input.durationSec) || 5 }).estimatedCostUsd : null)
        : 0;
      return decideSpend(pid, est, this.config.videoEngines.allowPaid, input.costApproval);
    });
    // Si la persona eligió un motor concreto (por proveedor o por prefijo de modelo) y el control de gasto lo bloquea,
    // se DETIENE y se explica: nunca se sustituye en silencio por otro motor.
    const explicitPid = requestedProvider !== 'auto' ? requestedProvider : (modelStr.includes('/') && this.videoAdapters.has(modelStr.split('/')[0]) ? modelStr.split('/')[0] : '');
    const explicitDecision = explicitPid ? spendDecisions[readyOrRegistered.indexOf(explicitPid)] : undefined;
    if (explicitDecision && !explicitDecision.allowed) throw new SpendBlockedError([explicitDecision]);
    const candidates = readyOrRegistered.filter((_, i) => spendDecisions[i].allowed);
    if (candidates.length === 0) throw new SpendBlockedError(spendDecisions.filter((d) => !d.allowed));

    // VFS_VIDEO_ALLOW_PROVIDER_FALLBACK=false → solo el primer candidato permitido (sin respaldo). En ningún caso salta el
    // control de gasto: los candidatos ya vienen filtrados por spend-guard.
    if (!this.config.videoPolicy.allowProviderFallback) candidates.splice(1);
    let submitted: Awaited<ReturnType<VideoGenerationProviderAdapter['submit']>> | null = null;
    let lastError =
      'No hay proveedores de generación de video disponibles (JSON2VIDEO_API_KEYS, APIFRAME_API_KEYS, REPLICATE_API_KEYS, HUGGINGFACE_API_KEYS o FFmpeg local).';

    for (const pid of candidates) {
      const adapter = this.videoAdapters.get(pid);
      if (!adapter) continue;
      const webhookUrl =
        this.config.publicGatewayUrl && !/localhost|127\.0\.0\.1/.test(this.config.publicGatewayUrl)
          ? `${this.config.publicGatewayUrl}/v1/render/webhooks/${pid}`
          : undefined;
      const candidateInput: VideoGenerationInput = {
        ...input,
        provider: pid,
        model:
          input.model && String(input.model).toLowerCase().startsWith(`${pid}/`)
            ? input.model
            : pid === candidates[0]
              ? input.model
              : undefined,
      };
      try {
        submitted = await adapter.submit(candidateInput, webhookUrl);
        break;
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err));
        lastError = msg;
        if (/requiere una URL|al menos 4|inválida|no permitida|no puede incluir/i.test(msg)) {
          throw new Error(msg);
        }
      }
    }

    if (!submitted) {
      throw new Error(lastError);
    }

    const job = this.jobStore.create({
      engine: 'render',
      kind: 'video_generation',
      provider: submitted.provider,
      model: submitted.model,
      licenseId,
      externalJobId: submitted.externalJobId,
      idempotencyKey: opts?.idempotencyKey,
      creditCost: opts?.creditCost,
    });

    const resolvedDurationSec = Number(input.duration ?? input.durationSec) || 5;
    const isAlreadyDone = submitted.status === 'completed' && Boolean(submitted.videoUrl);
    const spendLog = spendDecisions.filter((d) => !d.allowed || d.provider === submitted!.provider).map((d) => `GEO/gasto: ${d.reason}`);
    this.jobStore.update(job.id, {
      status: submitted.status,
      progress: isAlreadyDone ? 100 : submitted.status === 'processing' ? 25 : 10,
      queuePosition: submitted.queuePosition,
      outputUrl: isAlreadyDone ? submitted.videoUrl : undefined,
      logs: spendLog,
      result: {
        kind: 'video_generation',
        provider: submitted.provider,
        model: submitted.model,
        project: submitted.externalJobId,
        prompt: submitted.enrichedPrompt,
        aspectRatio: input.aspectRatio || '9:16',
        resolution: input.resolution,
        durationSec: resolvedDurationSec,
        quality: input.quality,
        fps: input.fps,
        transition: input.transition,
        cameraMotion: input.cameraMotion,
        visualMood: input.visualMood,
        statusUrl: submitted.statusUrl,
        responseUrl: submitted.responseUrl,
        cancelUrl: submitted.cancelUrl,
        ...(isAlreadyDone ? { videoUrl: submitted.videoUrl, url: submitted.videoUrl } : {}),
      },
    });

    if (isAlreadyDone && submitted.videoUrl) {
      this.attachClipQc(job.id, submitted.videoUrl);
      this.persistGeneratedAsset({
        licenseId,
        kind: /\.(png|jpe?g|webp)$/i.test(submitted.videoUrl) ? 'image' : 'video',
        provider: submitted.provider,
        model: submitted.model,
        prompt: submitted.enrichedPrompt,
        url: submitted.videoUrl,
        durationSec: resolvedDurationSec,
        aspectRatio: input.aspectRatio || '9:16',
        jobId: job.id,
      });
    }

    return { job: this.jobStore.get(job.id)!, idempotentHit: false };
  }

  async createGenerateJob(
    licenseId: string,
    req: RenderGenerateRequest,
    opts?: { idempotencyKey?: string; creditCost?: number }
  ): Promise<{ job: GatewayJob; idempotentHit: boolean }> {
    if (!this.config.engines.render.enabled) {
      throw new Error('Motor 4 (Generación y Renderizado) está desactivado.');
    }

    const existing = this.jobStore.findByIdempotencyKey(licenseId, opts?.idempotencyKey);
    if (existing) {
      return { job: existing, idempotentHit: true };
    }

    if (req.provider === 'fal') {
      throw new Error(
        'fal.ai fue desactivado como proveedor en el Gateway. Utiliza POST /v1/render/video (JSON2Video / Apiframe / Replicate / FFmpeg local) para generar video.'
      );
    }

    if (req.provider === 'replicate') {
      const prompt = String(req.payload.prompt || '').trim();
      return this.createVideoGenerationJob(
        licenseId,
        {
          provider: 'replicate',
          model: req.model || 'replicate/black-forest-labs/flux-schnell',
          prompt,
          styleAnchor: req.styleAnchor,
          aspectRatio: (req.payload.aspectRatio as VideoGenerationInput['aspectRatio']) || '9:16',
          imageUrl: typeof req.payload.imageUrl === 'string' ? req.payload.imageUrl : undefined,
        },
        opts
      );
    }

    if (req.provider === 'shotstack') {
      const acquired = this.keyPool.acquire('shotstack');
      if (!acquired) throw new Error('SHOTSTACK_API_KEYS no está configurada en el servidor.');
      const stage = this.config.shotstackStage || 'v1';
      const payloadWithCallback = {
        ...req.payload,
        ...(this.config.publicGatewayUrl && !/localhost|127\.0\.0\.1/.test(this.config.publicGatewayUrl)
          ? { callback: `${this.config.publicGatewayUrl}/v1/render/webhooks/shotstack` }
          : {}),
      };
      const res = await fetch(`https://api.shotstack.io/${encodeURIComponent(stage)}/render`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': acquired.key,
        },
        body: JSON.stringify(payloadWithCallback),
        signal: AbortSignal.timeout(30_000),
      });
      const raw = await res.text();
      if (!res.ok) {
        this.keyPool.recordFailure('shotstack', acquired.index, res.status, parseRetryAfterHeader(res));
        throw new Error(`Shotstack HTTP ${res.status}: ${raw.slice(0, 200)}`);
      }
      this.keyPool.recordSuccess('shotstack', acquired.index);
      const data = JSON.parse(raw) as { response?: { id?: string } };
      const job = this.jobStore.create({
        engine: 'render',
        kind: 'composition_export',
        provider: 'shotstack',
        licenseId,
        externalJobId: data.response?.id,
        idempotencyKey: opts?.idempotencyKey,
        creditCost: opts?.creditCost,
      });
      this.jobStore.update(job.id, { status: 'processing', progress: 15 });
      return { job: this.jobStore.get(job.id)!, idempotentHit: false };
    }

    if (req.provider === 'cloudinary') {
      const { cloudName, apiKey, apiSecret } = this.config.cloudinary;
      if (!cloudName || !apiKey || !apiSecret) {
        throw new Error('Credenciales de Cloudinary no configuradas en el servidor.');
      }
      const file = String(req.payload.file || '').trim();
      if (!file) throw new Error('Cloudinary requiere payload.file (URL o data URI).');
      const timestamp = Math.floor(Date.now() / 1000);
      const folder = String(req.payload.folder || 'viral-factory').replace(/[^a-zA-Z0-9/_-]/g, '');
      const toSign = `folder=${folder}&timestamp=${timestamp}${apiSecret}`;
      const signature = crypto.createHash('sha1').update(toSign).digest('hex');

      const form = new FormData();
      form.append('file', file);
      form.append('api_key', apiKey);
      form.append('timestamp', String(timestamp));
      form.append('folder', folder);
      form.append('signature', signature);

      const resourceType = req.payload.resourceType === 'video' ? 'video' : 'image';
      const res = await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/upload`,
        { method: 'POST', body: form, signal: AbortSignal.timeout(45_000) }
      );
      const raw = await res.text();
      if (!res.ok) throw new Error(`Cloudinary HTTP ${res.status}: ${raw.slice(0, 200)}`);
      const data = JSON.parse(raw) as { public_id?: string; secure_url?: string };
      const job = this.jobStore.create({
        engine: 'render',
        kind: 'composition_export',
        provider: 'cloudinary',
        licenseId,
        externalJobId: data.public_id,
        idempotencyKey: opts?.idempotencyKey,
        creditCost: opts?.creditCost,
      });
      this.jobStore.update(job.id, {
        status: 'completed',
        progress: 100,
        outputUrl: data.secure_url,
        result: { publicId: data.public_id, url: data.secure_url },
      });
      if (data.secure_url) {
        this.persistGeneratedAsset({
          licenseId,
          kind: resourceType,
          provider: 'cloudinary',
          url: data.secure_url,
          jobId: job.id,
        });
      }
      return { job: this.jobStore.get(job.id)!, idempotentHit: false };
    }

    throw new Error(`Proveedor de render no soportado: ${String(req.provider)}`);
  }

  private async resolveMediaUrlToWorkFile(url: string, workDir: string, prefix: string): Promise<string> {
    const clean = String(url || '').trim();
    const uploadMatch = clean.match(/^\/v1\/media\/uploads\/([a-zA-Z0-9._-]+)$/);
    if (uploadMatch) {
      const existing = resolveSafeFile(LOCAL_UPLOAD_DIR, uploadMatch[1]);
      if (!fs.existsSync(existing)) throw new Error(`Archivo local no encontrado: ${uploadMatch[1]}`);
      return existing;
    }

    if (clean.startsWith(MUSIC_SCHEME)) {
      const src = this.music.resolveLocal(clean);
      const dest = resolveSafeFile(workDir, `${prefix}${path.extname(src).toLowerCase()}`);
      fs.copyFileSync(src, dest);
      return dest;
    }

    const dataMatch = clean.match(/^data:(image|video|audio)\/(png|jpeg|jpg|webp|mp4|webm|mpeg|wav);base64,([A-Za-z0-9+/=]+)$/);
    if (dataMatch) {
      const ext = dataMatch[2] === 'jpeg' ? 'jpg' : dataMatch[2] === 'mpeg' ? 'mp3' : dataMatch[2];
      const dest = resolveSafeFile(workDir, `${prefix}.${ext}`);
      const buf = Buffer.from(dataMatch[3], 'base64');
      if (buf.byteLength > 25 * 1024 * 1024) throw new Error('Recurso incrustado excede 25 MB.');
      fs.writeFileSync(dest, buf);
      return dest;
    }

    const safeRemote = await assertSafeResolvedUrl(assertAllowedMediaProxyUrl(clean));
    const res = await fetch(safeRemote.toString(), { redirect: 'error', signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`No se pudo descargar medio remoto (HTTP ${res.status}).`);
    // Mismo tope que el resto del Gateway: un clip de archivo en 1080p pasa a menudo de 40 MB y tumbaba la exportación entera.
    if (Number(res.headers.get('content-length')) > MAX_REMOTE_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error('Recurso remoto excede 150 MB.');
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const ext = ct.includes('mp4')
      ? 'mp4'
      : ct.includes('webm')
        ? 'webm'
        : ct.includes('gif') || /\.gif(\?|$)/i.test(safeRemote.pathname)
          ? 'gif'
          : ct.includes('png')
            ? 'png'
            : ct.includes('webp')
              ? 'webp'
              : ct.includes('mpeg')
                ? 'mp3'
                : ct.includes('wav')
                  ? 'wav'
                  : 'jpg';
    const dest = resolveSafeFile(workDir, `${prefix}.${ext}`);
    // Directo a disco, sin cargarlo en memoria.
    let bytes = 0;
    try {
      if (res.body) {
        await pipeline(Readable.fromWeb(res.body as never), async function* (chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) {
            bytes += chunk.byteLength;
            if (bytes > MAX_REMOTE_BYTES) throw new Error('Recurso remoto excede 150 MB.');
            yield chunk;
          }
        }, fs.createWriteStream(dest));
      }
      if (!bytes) throw new Error('El medio remoto llegó vacío.');
    } catch (err) {
      fs.rmSync(dest, { force: true });
      throw err;
    }
    return dest;
  }

  async createStudioExportJob(
    licenseId: string,
    project: ExportProjectPayload,
    opts?: { idempotencyKey?: string; creditCost?: number }
  ): Promise<{ job: GatewayJob; idempotentHit: boolean }> {
    if (!this.config.engines.render.enabled) {
      throw new Error('Motor 4 (Renderizado) está desactivado.');
    }

    const existing = this.jobStore.findByIdempotencyKey(licenseId, opts?.idempotencyKey);
    if (existing) {
      return { job: existing, idempotentHit: true };
    }

    const maxDur = Math.min(MAX_EXPORT_DURATION_SEC, this.config.engines.render.maxExportDurationSec);
    const check = validateExportProject(project, maxDur);
    if (!check.valid) {
      throw new Error(check.errors.join(' '));
    }

    const remotionComposition = buildRemotionCompatibleComposition(project, check.totalDurationSec);

    const hasShotstack = this.keyPool.hasKeys('shotstack');
    const hasCloudinary = Boolean(
      this.config.cloudinary.cloudName && this.config.cloudinary.apiKey && this.config.cloudinary.apiSecret
    );
    // Shotstack cobra por render: solo se usa con la autorización global de gasto; si no, exportación local gratis.
    const target = resolveDualRenderTarget(project.renderMode, hasShotstack && this.config.videoEngines.allowPaid, hasCloudinary);

    if (target === 'shotstack') {
      return this.createGenerateJob(
        licenseId,
        {
          provider: 'shotstack',
          payload: buildShotstackExportPayload(project, check.totalDurationSec),
        },
        opts
      );
    }

    const ffmpegOk = await isFfmpegAvailable(this.config.ffmpegBin);
    this.ffmpegChecked = ffmpegOk;
    if (!ffmpegOk) {
      throw new Error(
        `FFmpeg local no encontrado en "${this.config.ffmpegBin}". Instala FFmpeg o configura FFMPEG_BIN en tu .env (o activa SHOTSTACK_API_KEYS para render en la nube).`
      );
    }

    const job = this.jobStore.create({
      engine: 'render',
      kind: 'composition_export',
      provider: 'ffmpeg_local',
      licenseId,
      idempotencyKey: opts?.idempotencyKey,
      creditCost: opts?.creditCost,
    });
    this.jobStore.update(job.id, {
      status: 'processing',
      progress: 10,
      result: {
        engine: 'ffmpeg_local',
        renderTarget: 'ffmpeg_local',
        totalDurationSec: check.totalDurationSec,
        aspectRatio: project.aspectRatio,
        watermark: check.sanitizedWatermark,
        remotionComposition,
      },
    });

    void runLocalFfmpegRender({
      ffmpegBin: this.config.ffmpegBin,
      jobId: job.id,
      project,
      watermarkHandle: check.sanitizedWatermark,
      resolveMediaToFile: (url, workDir, prefix) => this.resolveMediaUrlToWorkFile(url, workDir, prefix),
      onProgress: (pct) => {
        this.jobStore.update(job.id, { progress: pct });
      },
    })
      .then((rendered) => {
        const downloadUrl = `/v1/render/jobs/${job.id}/download`;
        const archived = archiveRenderedVideo(rendered.outputFile, rendered.fileName);
        this.jobStore.update(job.id, {
          status: 'completed',
          progress: 100,
          outputUrl: downloadUrl,
          result: {
            engine: 'ffmpeg_local',
            renderTarget: 'ffmpeg_local',
            fileName: rendered.fileName,
            sizeBytes: rendered.sizeBytes,
            sfxMixedCount: rendered.sfxMixedCount,
            ...(rendered.musicFallback ? { musicFallback: true } : {}),
            probedAudioMs: rendered.probedAudioMs,
            totalDurationSec: check.totalDurationSec,
            downloadUrl,
            remotionComposition,
            archived,
          },
        });
        this.persistGeneratedAsset({
          licenseId,
          kind: 'video',
          provider: 'ffmpeg_local',
          url: downloadUrl,
          localPath: rendered.outputFile,
          durationSec: check.totalDurationSec,
          aspectRatio: project.aspectRatio,
          jobId: job.id,
        });
      })
      .catch((err) => {
        this.markJobFailedWithRefund(
          job,
          err instanceof Error ? err.message : 'Error en render local FFmpeg.',
          'ffmpeg_local_render_failed'
        );
      });

    return { job: this.jobStore.get(job.id)!, idempotentHit: false };
  }

  getLocalRenderedFile(job: GatewayJob): string | null {
    if (job.provider !== 'ffmpeg_local' || job.status !== 'completed') return null;
    const res = job.result as { fileName?: string } | undefined;
    if (!res?.fileName) return null;
    const filePath = resolveSafeFile(LOCAL_RENDER_DIR, res.fileName);
    if (fs.existsSync(filePath)) return filePath;
    // La carpeta temporal de Windows puede vaciarse: se sirve la copia guardada en data/videos.
    const kept = resolveSafeFile(VIDEO_ARCHIVE_DIR, res.fileName);
    return fs.existsSync(kept) ? kept : null;
  }

  async cancelJob(job: GatewayJob): Promise<GatewayJob> {
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return job;
    }
    const meta = (job.result || {}) as { cancelUrl?: string };
    if (meta.cancelUrl && this.videoAdapters.has(job.provider)) {
      const adapter = this.videoAdapters.get(job.provider);
      if (adapter) {
        await adapter.cancel(meta.cancelUrl).catch(() => false);
      }
    }
    const updated = this.jobStore.update(job.id, {
      status: 'cancelled',
      error: 'Cancelado por el usuario.',
    })!;
    if (!updated.creditsRefunded && updated.creditCost && updated.creditCost > 0 && this.onJobFailedRefund) {
      this.onJobFailedRefund(updated, 'job_cancelled_by_user');
      this.jobStore.update(updated.id, { creditsRefunded: true });
    }
    return this.jobStore.get(updated.id)!;
  }

  async refreshJob(job: GatewayJob): Promise<GatewayJob> {
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') return job;

    if (job.provider === 'shotstack' && job.externalJobId) {
      const acquired = this.keyPool.acquire('shotstack');
      if (!acquired) return job;
      const stage = this.config.shotstackStage || 'v1';
      const res = await fetch(
        `https://api.shotstack.io/${encodeURIComponent(stage)}/render/${encodeURIComponent(job.externalJobId)}`,
        { headers: { 'x-api-key': acquired.key }, signal: AbortSignal.timeout(15_000) }
      );
      if (res.ok) {
        this.keyPool.recordSuccess('shotstack', acquired.index);
        const data = (await res.json()) as { response?: { status?: string; url?: string; error?: string } };
        const st = data.response?.status;
        if (st === 'done') {
          const out = this.jobStore.update(job.id, {
            status: 'completed',
            progress: 100,
            outputUrl: data.response?.url,
            result: { url: data.response?.url, downloadUrl: data.response?.url, renderTarget: 'cloud' },
          })!;
          if (data.response?.url) {
            this.persistGeneratedAsset({
              licenseId: job.licenseId,
              kind: 'video',
              provider: 'shotstack',
              url: data.response.url,
              jobId: job.id,
            });
          }
          return out;
        }
        if (st === 'failed') {
          return this.markJobFailedWithRefund(
            job,
            data.response?.error || 'Render falló en Shotstack.',
            'shotstack_render_failed'
          );
        }
      } else {
        this.keyPool.recordFailure('shotstack', acquired.index, res.status, parseRetryAfterHeader(res));
      }
      return job;
    }

    // Cualquier motor de vídeo registrado se consulta aquí (antes era una lista fija y los adaptadores directos de v14.1
    // —Kling, Runway, Luma, Veo, MiniMax, PixVerse, Vidu, Krea— y hf_space nunca se consultaban: el trabajo no terminaba).
    if (this.videoAdapters.has(job.provider) && job.kind === 'video_generation') {
      const meta = (job.result || {}) as {
        statusUrl?: string;
        responseUrl?: string;
        model?: string;
        prompt?: string;
        aspectRatio?: string;
        durationSec?: number;
      };
      const adapter = this.videoAdapters.get(job.provider);
      if (!adapter) return job;

      const statusUrl =
        meta.statusUrl ||
        (job.externalJobId
          ? job.provider === 'apiframe'
            ? `${APIFRAME_JOBS_ENDPOINT}/${encodeURIComponent(job.externalJobId)}`
            : job.provider === 'replicate'
              ? `${REPLICATE_API_BASE}/predictions/${encodeURIComponent(job.externalJobId)}`
              : `${JSON2VIDEO_API_ENDPOINT}?project=${encodeURIComponent(job.externalJobId)}`
          : '');
      if (!statusUrl && !job.externalJobId) return job;

      try {
        const polled = await adapter.poll({
          statusUrl,
          responseUrl: meta.responseUrl || statusUrl,
          model: meta.model || job.model || '',
          externalJobId: job.externalJobId,
        });
        if (polled.status === 'failed') {
          return this.markJobFailedWithRefund(
            job,
            polled.error || `Error generando video en ${job.provider}.`,
            `${job.provider}_video_failed`
          );
        }
        if (polled.status === 'completed' && polled.videoUrl) {
          const updated = this.jobStore.update(job.id, {
            status: 'completed',
            progress: 100,
            logs: polled.logs,
            outputUrl: polled.videoUrl,
            result: {
              ...meta,
              videoUrl: polled.videoUrl,
              url: polled.videoUrl,
              contentType: polled.contentType,
              fileSize: polled.fileSize,
            },
          })!;
          this.attachClipQc(job.id, polled.videoUrl);
          this.persistGeneratedAsset({
            licenseId: job.licenseId,
            kind: 'video',
            provider: job.provider,
            model: meta.model || job.model,
            prompt: meta.prompt,
            url: polled.videoUrl,
            durationSec: meta.durationSec,
            aspectRatio: meta.aspectRatio,
            jobId: job.id,
          });
          return updated;
        }
        return this.jobStore.update(job.id, {
          status: polled.status,
          progress: polled.progress,
          queuePosition: polled.queuePosition,
          logs: polled.logs,
        })!;
      } catch {
        return job;
      }
    }

    return job;
  }

  handleWebhook(provider: string, rawBody: string, signatureHeader: string | undefined): { ok: boolean; jobId?: string } {
    if (!this.config.webhookSecret) {
      throw new Error('WEBHOOK_SECRET no configurado en el servidor.');
    }
    if (!verifyHmacSha256(rawBody, signatureHeader || '', this.config.webhookSecret)) {
      throw new Error('Firma de webhook inválida.');
    }

    const body = JSON.parse(rawBody) as Record<string, unknown>;
    const movie = (body.movie && typeof body.movie === 'object' ? body.movie : undefined) as
      | { project?: string; status?: string; url?: string; message?: string }
      | undefined;
    const extId = String(body.project || movie?.project || body.request_id || body.id || '');
    const job = extId ? this.jobStore.findByExternalId(provider, extId) : undefined;
    if (!job) return { ok: true };

    const status = String(movie?.status || body.status || '').toLowerCase();
    if (status === 'done' || status === 'completed' || status === 'succeeded' || status === 'ok' || status === 'success') {
      const payload = (body.payload || body.output || movie || body) as {
        video?: { url?: string };
        images?: Array<{ url?: string }>;
        url?: string;
      };
      const outUrl =
        movie?.url ||
        (typeof body.output === 'string' ? body.output : Array.isArray(body.output) ? String(body.output[0] || '') : undefined) ||
        payload.video?.url ||
        payload.images?.[0]?.url ||
        payload.url ||
        (typeof body.url === 'string' ? body.url : undefined);
      this.jobStore.update(job.id, {
        status: 'completed',
        progress: 100,
        outputUrl: outUrl,
        result: body.payload || body.output || movie || { url: outUrl },
      });
      if (outUrl) {
        this.persistGeneratedAsset({
          licenseId: job.licenseId,
          kind: job.kind === 'image_generation' ? 'image' : 'video',
          provider: job.provider,
          model: job.model,
          url: outUrl,
          jobId: job.id,
        });
      }
    } else if (status === 'failed' || status === 'error' || status === 'canceled') {
      this.markJobFailedWithRefund(
        job,
        String(body.error || 'Error reportado por webhook.'),
        `${provider}_webhook_failed`
      );
    }

    return { ok: true, jobId: job.id };
  }
}
