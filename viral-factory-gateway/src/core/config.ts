import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

export type EngineId = 'ingest' | 'ai' | 'media' | 'render';

export type AiProviderId =
  | 'gemini'
  | 'groq'
  | 'cerebras'
  | 'sambanova'
  | 'nvidia'
  | 'huggingface'
  | 'openrouter'
  | 'mistral'
  | 'deepseek'
  | 'openai'
  | 'claude'
  | 'grok';

export interface EnginesFileConfig {
  engines: {
    ingest: {
      enabled: boolean;
      creditCostVideo: number;
      creditCostChannel: number;
      enableYtDlpFallback: boolean;
      enableWhisperFallback: boolean;
      maxChannelVideos: number;
    };
    ai: {
      enabled: boolean;
      creditCostComplete: number;
      creditCostTranscribe: number;
      rotationMode?: 'failover' | 'round_robin';
      priority: AiProviderId[];
    };
    media: {
      enabled: boolean;
      creditCostSearch: number;
      enablePublicArchives: boolean;
      defaultSources: string[];
    };
    render: {
      enabled: boolean;
      creditCostTts: number;
      creditCostGenerate: number;
      maxExportDurationSec: number;
      videoPriority: Array<'json2video' | 'apiframe' | 'replicate' | 'huggingface' | 'ffmpeg_local' | 'remote_gpu' | 'comfyui'>;
      ttsPriority: Array<'edge_tts' | 'local_windows' | 'gemini' | 'openai' | 'elevenlabs'>;
    };
  };
}

export interface LicenseConfigEntry {
  token: string;
  plan: string;
  monthlyCredits: number;
}

export interface GatewayConfig {
  nodeEnv: string;
  port: number;
  host: string;
  publicGatewayUrl: string;
  allowedExtensionIds: string[];
  allowedExtraOrigins: string[];
  licenses: LicenseConfigEntry[];
  adminApiKey: string;
  webhookSecret: string;
  rateLimitMaxPerMin: number;
  mediaCacheTtlMs: number;
  ingestCacheTtlMs: number;
  ytDlpBin: string;
  ffmpegBin: string;
  /** Endpoint de GPU remota (opcional). Vacio = el conector remote_gpu no se registra. */
  remoteGpuUrl: string;
  remoteGpuToken: string;
  /** Imagen IA gratuita de Cloudflare Workers AI (opcional). Sin cuenta+token = desactivada. NUNCA se imprime el token. */
  cloudflareAi: { accountId: string; apiToken: string; baseUrl: string; dailyImages: number; dailyTexts: number; imageModel: string; imageLongSide: number; textModel: string };
  /**
   * Catalogo modular de motores de video. TODO desactivado por defecto:
   *  - `enabled` (VF_VIDEO_ENGINES): lista de motores que el usuario activa expresamente.
   *  - `allowPaid` (VF_ALLOW_PAID_VIDEO_ENGINES=1): autorizacion explicita de gasto para motores de pago.
   */
  videoProviderKeys: Record<'kling' | 'runway' | 'luma' | 'google_veo' | 'minimax' | 'pika' | 'wan' | 'hunyuan' | 'pixverse' | 'vidu' | 'krea', boolean>;
  videoPolicy: { defaultProvider: string; defaultModel: string; maxDurationSec: number; allowProviderFallback: boolean; costCheckForced: true; costCheckRequestedOff: boolean };
  videoEngines: {
    enabled: string[];
    allowPaid: boolean;
    openrouterModel: string;
    falModel: string;
    wavespeedModel: string;
    comfyUiUrl: string;
    comfyUiToken: string;
    comfyUiWorkflowFile: string;
    /** Id del catalogo que implementa el workflow (p. ej. "wan-2.2"); permite marcar ESE modelo como configurado. */
    comfyUiWorkflowModel: string;
    compatUrl: string;
    compatModel: string;
    remoteGpuModel: string;
    evidenceFile: string;
  };
  ingestTimeoutMs: number;
  youtubeDataApiKey: string;
  defaultModels: Record<AiProviderId, string>;
  providerKeys: Record<string, string[]>;
  elevenLabsDefaultVoiceId: string;
  shotstackStage: string;
  cloudinary: {
    cloudName: string;
    apiKey: string;
    apiSecret: string;
  };
  enginesFilePath: string;
  engines: EnginesFileConfig['engines'];
}

export function splitCsvEnv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter((s, idx, arr) => s.length > 0 && arr.indexOf(s) === idx);
}

export function splitEnvKeys(...values: Array<string | undefined>): string[] {
  const merged = values.flatMap((v) => splitCsvEnv(v));
  return merged.filter((s, idx, arr) => arr.indexOf(s) === idx);
}

export function parseLicenseTokens(raw: string | undefined): LicenseConfigEntry[] {
  const items = splitCsvEnv(raw);
  const out: LicenseConfigEntry[] = [];
  for (const entry of items) {
    const [token, plan = 'pro', creditsStr = '5000'] = entry.split(':').map((p) => p.trim());
    if (!token) continue;
    const monthlyCredits = Math.max(0, Number.parseInt(creditsStr, 10) || 5000);
    out.push({ token, plan, monthlyCredits });
  }
  return out;
}

const DEFAULT_ENGINES_CONFIG: EnginesFileConfig = {
  engines: {
    ingest: {
      enabled: true,
      creditCostVideo: 3,
      creditCostChannel: 5,
      enableYtDlpFallback: true,
      enableWhisperFallback: true,
      maxChannelVideos: 15,
    },
    ai: {
      enabled: true,
      creditCostComplete: 1,
      creditCostTranscribe: 2,
      rotationMode: 'round_robin',
      priority: [
        'groq',
        'sambanova',
        'nvidia',
        'huggingface',
        'openrouter',
        'gemini',
        'cerebras',
        'mistral',
        'deepseek',
        'openai',
        'claude',
        'grok',
      ],
    },
    media: {
      enabled: true,
      creditCostSearch: 0,
      enablePublicArchives: true,
      defaultSources: [
        'pexels',
        'pixabay',
        'coverr',
        'unsplash',
        'freesound',
        'giphy',
        'nasa',
        'wikimedia',
        'archive',
      ],
    },
    render: {
      enabled: true,
      creditCostTts: 2,
      creditCostGenerate: 5,
      maxExportDurationSec: 300,
      videoPriority: ['json2video', 'apiframe', 'replicate', 'huggingface', 'ffmpeg_local'],
      ttsPriority: ['elevenlabs', 'edge_tts', 'local_windows', 'gemini', 'openai'],
    },
  },
};

export function resolveFfprobeBin(ffmpegBin: string): string {
  const clean = String(ffmpegBin || 'ffmpeg').trim().replace(/^"(.*)"$/, '$1');
  if (!clean || clean === 'ffmpeg') return 'ffprobe';
  if (/ffmpeg\.exe$/i.test(clean)) {
    return clean.replace(/ffmpeg\.exe$/i, 'ffprobe.exe');
  }
  if (/ffmpeg$/i.test(clean)) {
    return clean.replace(/ffmpeg$/i, 'ffprobe');
  }
  return 'ffprobe';
}

function resolveEnginesFilePath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.resolve(here, '../../config/engines.json');
  if (fs.existsSync(candidate)) return candidate;
  return path.resolve(process.cwd(), 'config/engines.json');
}

function readEnginesFile(filePath: string): EnginesFileConfig['engines'] {
  try {
    if (!fs.existsSync(filePath)) return structuredClone(DEFAULT_ENGINES_CONFIG.engines);
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<EnginesFileConfig>;
    const rawSources = parsed.engines?.media?.defaultSources || DEFAULT_ENGINES_CONFIG.engines.media.defaultSources;
    const cleanSources = rawSources.map((s) => s.trim().toLowerCase()).filter(Boolean);
    return {
      ingest: { ...DEFAULT_ENGINES_CONFIG.engines.ingest, ...(parsed.engines?.ingest || {}) },
      ai: (() => {
        // VF_AI_PRIORITY_APPLIED
        const base = { ...DEFAULT_ENGINES_CONFIG.engines.ai, ...(parsed.engines?.ai || {}) };
        const rawEnv = String(process.env.VF_AI_PRIORITY || '').trim();
        if (!rawEnv) return base;
        const parsedList = rawEnv.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) as AiProviderId[];
        const merged = Array.from(new Set<AiProviderId>(parsedList.includes('gemini' as AiProviderId) ? parsedList : (['gemini' as AiProviderId, ...parsedList])));
        return { ...base, priority: merged.length ? merged : base.priority };
      })(),
      media: {
        ...DEFAULT_ENGINES_CONFIG.engines.media,
        ...(parsed.engines?.media || {}),
        defaultSources: cleanSources.length ? cleanSources : DEFAULT_ENGINES_CONFIG.engines.media.defaultSources,
      },
      render: {
        ...DEFAULT_ENGINES_CONFIG.engines.render,
        ...(parsed.engines?.render || {}),
        videoPriority:
          parsed.engines?.render?.videoPriority?.length
            ? parsed.engines.render.videoPriority
            : DEFAULT_ENGINES_CONFIG.engines.render.videoPriority,
        ttsPriority:
          parsed.engines?.render?.ttsPriority?.length
            ? parsed.engines.render.ttsPriority
            : DEFAULT_ENGINES_CONFIG.engines.render.ttsPriority,
        // Hard ceiling of 300 seconds (5 minutes) for exports
        maxExportDurationSec: Math.min(300, Math.max(5, Number(parsed.engines?.render?.maxExportDurationSec) || 300)),
      },
    };
  } catch {
    return structuredClone(DEFAULT_ENGINES_CONFIG.engines);
  }
}

export const DEFAULT_LOCAL_LICENSE_TOKEN = 'vf_dev_local_token';

function resolveDefaultFfmpegBin(rawEnvBin: string | undefined): string {
  const explicit = String(rawEnvBin || '').trim().replace(/^"(.*)"$/, '$1');
  const hasPathSep = explicit.includes('/') || explicit.includes('\\');
  if (explicit && explicit.toLowerCase() !== 'ffmpeg' && explicit.toLowerCase() !== 'ffmpeg.exe') {
    if (!hasPathSep || fs.existsSync(explicit)) {
      return explicit;
    }
  }

  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    candidates.push(
      path.join(process.cwd(), '..', 'ffmpeg-9.1-essentials_build', 'bin', 'ffmpeg.exe'),
      path.join(process.cwd(), '..', '..', 'ffmpeg-9.1-essentials_build', 'bin', 'ffmpeg.exe'),
      ...(process.env.USERPROFILE
        ? [
            path.join(process.env.USERPROFILE, 'Desktop', 'Nueva carpeta (3)', 'ffmpeg-9.1-essentials_build', 'bin', 'ffmpeg.exe'),
            path.join(process.env.USERPROFILE, 'OneDrive', 'Desktop', 'Nueva carpeta (3)', 'ffmpeg-9.1-essentials_build', 'bin', 'ffmpeg.exe'),
          ]
        : []),
      ...(process.env.OneDrive
        ? [
            path.join(process.env.OneDrive, 'Desktop', 'Nueva carpeta (3)', 'ffmpeg-9.1-essentials_build', 'bin', 'ffmpeg.exe'),
          ]
        : []),
      'C:\\ffmpeg\\bin\\ffmpeg.exe'
    );
  }

  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    const cleanDir = dir.trim().replace(/^"(.*)"$/, '$1');
    if (cleanDir) candidates.push(path.join(cleanDir, exeName));
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return hasPathSep ? 'ffmpeg' : explicit || 'ffmpeg';
}

const warnedModels = new Set<string>();
/** Nombre de modelo del .env. Si alguien pegó ahí una clave, se usa el modelo normal: la IA fallaba siempre y la clave viajaba como nombre de modelo. */
export function modelName(env: Record<string, string | undefined>, name: string, fallback: string): string {
  const v = String(env[name] || '').trim();
  if (!v) return fallback;
  if (!/^(?:sk-|hf_|gsk_|AIza|xai-|nvapi-|r8_|AQ\.)/i.test(v) && v.length <= 100 && !/\s/.test(v)) return v;
  if (!warnedModels.has(name)) {
    warnedModels.add(name);
    console.warn(`[config] ${name} contiene lo que parece una clave, no un modelo: uso ${fallback}. Mueve esa clave a su variable *_API_KEYS.`);
  }
  return fallback;
}

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const enginesFilePath = resolveEnginesFilePath();
  const engines = readEnginesFile(enginesFilePath);
  const nodeEnv = env.NODE_ENV || 'development';
  const parsedLicenses = parseLicenseTokens(env.LICENSE_TOKENS);
  const licenses =
    parsedLicenses.length > 0 || nodeEnv === 'test'
      ? parsedLicenses
      : [{ token: DEFAULT_LOCAL_LICENSE_TOKEN, plan: 'pro', monthlyCredits: 5000 }];

  return {
    nodeEnv,
    port: Number.parseInt(env.PORT || '8787', 10) || 8787,
    host: env.HOST || '0.0.0.0',
    publicGatewayUrl: (env.PUBLIC_GATEWAY_URL || '').replace(/\/+$/, ''),
    allowedExtensionIds: splitCsvEnv(env.ALLOWED_EXTENSION_IDS),
    allowedExtraOrigins: splitCsvEnv(env.ALLOWED_EXTRA_ORIGINS),
    licenses,
    adminApiKey: (env.ADMIN_API_KEY || '').trim(),
    webhookSecret: (env.WEBHOOK_SECRET || '').trim(),
    rateLimitMaxPerMin: Math.max(10, Number.parseInt(env.RATE_LIMIT_MAX_PER_MIN || '120', 10) || 120),
    mediaCacheTtlMs: Math.max(30, Number.parseInt(env.MEDIA_CACHE_TTL_SEC || '900', 10) || 900) * 1000,
    ingestCacheTtlMs: Math.max(60, Number.parseInt(env.INGEST_CACHE_TTL_SEC || '1800', 10) || 1800) * 1000,
    ytDlpBin: (env.YTDLP_BIN || 'yt-dlp').trim(),
    ffmpegBin: resolveDefaultFfmpegBin(env.FFMPEG_BIN),
    remoteGpuUrl: (env.REMOTE_GPU_URL || '').trim(),
    remoteGpuToken: (env.REMOTE_GPU_TOKEN || '').trim(),
    cloudflareAi: {
      accountId: (env.CLOUDFLARE_ACCOUNT_ID || '').trim(),
      apiToken: (env.CLOUDFLARE_API_TOKEN || '').trim(),
      baseUrl: (env.CLOUDFLARE_AI_BASE || '').trim(),
      dailyImages: Math.max(1, Math.min(500, Number.parseInt(env.CLOUDFLARE_AI_DAILY_IMAGES || '50', 10) || 50)),
      dailyTexts: Math.max(1, Math.min(500, Number.parseInt(env.CLOUDFLARE_AI_DAILY_TEXTS || '30', 10) || 30)),
      imageModel: (env.CLOUDFLARE_IMAGE_MODEL || 'flux-2-klein-4b').trim(),
      imageLongSide: Math.max(768, Math.min(1920, Number.parseInt(env.CLOUDFLARE_IMAGE_LONG_SIDE || '1536', 10) || 1536)),
      textModel: (env.CLOUDFLARE_TEXT_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast').trim(),
    },
    // Presencia (sí/no) de las claves de proveedores DIRECTOS de vídeo, con los nombres que usa el .env del usuario.
    // Nunca se guarda ni se expone el valor: solo si existe. Presencia ≠ conexión comprobada.
    videoProviderKeys: {
      kling: Boolean((env.KLING_API_KEYS || '').trim() || ((env.KLING_ACCESS_KEYS || '').trim() && (env.KLING_SECRET_KEYS || '').trim())),
      runway: Boolean((env.RUNWAY_API_KEYS || '').trim()),
      luma: Boolean((env.LUMA_API_KEYS || '').trim()),
      google_veo: Boolean((env.GOOGLE_VEO_API_KEYS || '').trim() || (env.GOOGLE_AI_STUDIO_API_KEYS || '').trim()),
      minimax: Boolean((env.MINIMAX_API_KEYS || '').trim() || (env.HAILUO_API_KEYS || '').trim()),
      pika: Boolean((env.PIKA_API_KEYS || '').trim()),
      wan: Boolean((env.WAN_API_KEYS || '').trim()),
      hunyuan: Boolean((env.HUNYUAN_API_KEYS || '').trim()),
      pixverse: Boolean((env.PIXVERSE_API_KEYS || '').trim()),
      vidu: Boolean((env.VIDU_API_KEYS || '').trim()),
      krea: Boolean((env.KREA_API_KEYS || '').trim()),
    },
    // Política de vídeo del .env del usuario. El control de gasto NO se puede desactivar desde aquí:
    // VFS_VIDEO_REQUIRE_COST_CHECK=false se ignora y VFS_VIDEO_ALLOW_PROVIDER_FALLBACK=true solo permite respaldos GRATIS
    // o ya aprobados (core/spend-guard.ts).
    videoPolicy: {
      defaultProvider: (env.VFS_VIDEO_DEFAULT_PROVIDER || '').trim().toLowerCase(),
      defaultModel: (env.VFS_VIDEO_DEFAULT_MODEL || '').trim(),
      maxDurationSec: Math.max(2, Math.min(60, Number.parseInt(env.VFS_VIDEO_MAX_DURATION_SECONDS || '10', 10) || 10)),
      allowProviderFallback: String(env.VFS_VIDEO_ALLOW_PROVIDER_FALLBACK || 'true').trim().toLowerCase() !== 'false',
      costCheckForced: true,
      costCheckRequestedOff: String(env.VFS_VIDEO_REQUIRE_COST_CHECK || '').trim().toLowerCase() === 'false',
    },
    videoEngines: {
      enabled: String(env.VF_VIDEO_ENGINES || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
      allowPaid: String(env.VF_ALLOW_PAID_VIDEO_ENGINES || '').trim() === '1',
      openrouterModel: (env.OPENROUTER_VIDEO_MODEL || '').trim(),
      falModel: (env.FAL_VIDEO_MODEL || '').trim(),
      wavespeedModel: (env.WAVESPEED_VIDEO_MODEL || '').trim(),
      comfyUiUrl: (env.COMFYUI_URL || '').trim(),
      comfyUiToken: (env.COMFYUI_TOKEN || '').trim(),
      comfyUiWorkflowFile: (env.COMFYUI_WORKFLOW_FILE || '').trim(),
      comfyUiWorkflowModel: (env.COMFYUI_WORKFLOW_MODEL || '').trim(),
      compatUrl: (env.OPENAI_COMPAT_VIDEO_URL || '').trim(),
      compatModel: (env.OPENAI_COMPAT_VIDEO_MODEL || '').trim(),
      remoteGpuModel: (env.REMOTE_GPU_MODEL || '').trim(),
      evidenceFile: (env.VF_VIDEO_EVIDENCE_FILE || '').trim(),
    },
    ingestTimeoutMs: Math.max(5000, Number.parseInt(env.INGEST_TIMEOUT_MS || '45000', 10) || 45000),
    youtubeDataApiKey: (env.YOUTUBE_DATA_API_KEY || env.YOUTUBE_DATA_API_KEYS || '').trim(),
    defaultModels: {
      gemini: modelName(env, 'GEMINI_DEFAULT_MODEL', 'gemini-2.5-flash'),
      groq: modelName(env, 'GROQ_DEFAULT_MODEL', 'llama-3.3-70b-versatile'),
      cerebras: env.CEREBRAS_DEFAULT_MODEL || 'llama-3.3-70b',
      sambanova: env.SAMBANOVA_DEFAULT_MODEL || 'Meta-Llama-3.3-70B-Instruct',
      nvidia: env.NVIDIA_DEFAULT_MODEL || 'meta/llama-3.1-70b-instruct',
      huggingface: env.HUGGINGFACE_DEFAULT_MODEL || 'Qwen/Qwen2.5-72B-Instruct',
      openrouter: modelName(env, 'OPENROUTER_DEFAULT_MODEL', 'openrouter/free'),
      mistral: modelName(env, 'MISTRAL_DEFAULT_MODEL', 'pixtral-12b-2409'),
      deepseek: modelName(env, 'DEEPSEEK_DEFAULT_MODEL', 'deepseek-chat'),
      openai: modelName(env, 'OPENAI_DEFAULT_MODEL', 'gpt-4o-mini'),
      claude: modelName(env, 'ANTHROPIC_DEFAULT_MODEL', 'claude-sonnet-4-5'),
      grok: modelName(env, 'XAI_DEFAULT_MODEL', 'grok-2-vision-latest'),
    },
    providerKeys: {
      gemini: splitEnvKeys(env.GEMINI_API_KEYS, env.GEMINI_API_KEY, env.GOOGLE_API_KEY),
      groq: splitEnvKeys(env.GROQ_API_KEYS, env.GROQ_API_KEY),
      cerebras: splitEnvKeys(env.CEREBRAS_API_KEYS, env.CEREBRAS_API_KEY),
      sambanova: splitEnvKeys(env.SAMBANOVA_API_KEYS, env.SAMBANOVA_API_KEY),
      nvidia: splitEnvKeys(env.NVIDIA_API_KEYS, env.NVIDIA_API_KEY, env.NVIDIA_NIM_API_KEY),
      huggingface: splitEnvKeys(env.HUGGINGFACE_API_KEYS, env.HUGGINGFACE_API_KEY, env.HF_TOKEN),
      openrouter: splitEnvKeys(env.OPENROUTER_API_KEYS, env.OPENROUTER_API_KEY),
      mistral: splitEnvKeys(env.MISTRAL_API_KEYS, env.MISTRAL_API_KEY),
      deepseek: splitEnvKeys(env.DEEPSEEK_API_KEYS, env.DEEPSEEK_API_KEY),
      openai: splitEnvKeys(env.OPENAI_API_KEYS, env.OPENAI_API_KEY),
      claude: splitEnvKeys(env.ANTHROPIC_API_KEYS, env.ANTHROPIC_API_KEY),
      grok: splitEnvKeys(env.XAI_API_KEYS, env.XAI_API_KEY),
      pexels: splitEnvKeys(env.PEXELS_API_KEYS, env.PEXELS_API_KEY),
      pixabay: splitEnvKeys(env.PIXABAY_API_KEYS, env.PIXABAY_API_KEY),
      unsplash: splitEnvKeys(env.UNSPLASH_ACCESS_KEYS, env.UNSPLASH_ACCESS_KEY),
      coverr: splitEnvKeys(env.COVERR_API_KEYS, env.COVERR_API_KEY),
      freesound: splitEnvKeys(env.FREESOUND_API_KEYS, env.FREESOUND_API_KEY),
      giphy: splitEnvKeys(env.GIPHY_API_KEY, env.GIPHY_API_KEYS),
      elevenlabs: splitEnvKeys(env.ELEVENLABS_API_KEYS, env.ELEVENLABS_API_KEY),
      json2video: splitEnvKeys(env.JSON2VIDEO_API_KEYS, env.JSON2VIDEO_API_KEY),
      apiframe: splitEnvKeys(env.APIFRAME_API_KEYS, env.APIFRAME_API_KEY, env.APIFRAME_VIDEO_API_KEYS),
      replicate: splitEnvKeys(
        env.REPLICATE_API_KEYS,
        env.REPLICATE_API_KEY,
        env.REPLICATE_API_TOKENS,
        env.REPLICATE_API_TOKEN,
        env.REPLICATE_VIDEO_API_KEYS
      ),
      shotstack: splitEnvKeys(env.SHOTSTACK_API_KEYS, env.SHOTSTACK_API_KEY),
      fal: splitEnvKeys(env.FAL_API_KEYS, env.FAL_KEY, env.FAL_API_KEY, env.FAL_VIDEO_API_KEYS),
      wavespeed: splitEnvKeys(env.WAVESPEED_API_KEYS, env.WAVESPEED_API_KEY, env.WAVESPEED_VIDEO_API_KEYS),
      openai_compat: splitEnvKeys(env.OPENAI_COMPAT_VIDEO_API_KEYS, env.OPENAI_COMPAT_VIDEO_API_KEY),
      // Adaptadores directos de vídeo (video-catalog/adapters/direct.ts). Mismos nombres que el .env del usuario.
      kling: splitEnvKeys(env.KLING_API_KEYS),
      runway: splitEnvKeys(env.RUNWAY_API_KEYS),
      luma: splitEnvKeys(env.LUMA_API_KEYS),
      google_veo: splitEnvKeys(env.GOOGLE_VEO_API_KEYS, env.GOOGLE_AI_STUDIO_API_KEYS),
      minimax: splitEnvKeys(env.MINIMAX_API_KEYS, env.HAILUO_API_KEYS),
      pixverse: splitEnvKeys(env.PIXVERSE_API_KEYS),
      vidu: splitEnvKeys(env.VIDU_API_KEYS),
      krea: splitEnvKeys(env.KREA_API_KEYS),
    },
    elevenLabsDefaultVoiceId: (env.ELEVENLABS_DEFAULT_VOICE_ID || 'ZDVxIpoLEbnrGgDlyJil').trim(),
    shotstackStage: (env.SHOTSTACK_STAGE || 'v1').trim(),
    cloudinary: {
      cloudName: (env.CLOUDINARY_CLOUD_NAME || '').trim(),
      apiKey: (env.CLOUDINARY_API_KEY || '').trim(),
      apiSecret: (env.CLOUDINARY_API_SECRET || '').trim(),
    },
    enginesFilePath,
    engines,
  };
}

export function persistEnginesConfig(config: GatewayConfig): void {
  const payload: EnginesFileConfig = { engines: config.engines };
  fs.mkdirSync(path.dirname(config.enginesFilePath), { recursive: true });
  fs.writeFileSync(config.enginesFilePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
}


