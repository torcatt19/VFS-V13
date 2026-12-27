import { readCharacterSelection, toRequestCharacter } from './characterSelection.ts';
import type {
  ActiveStudioJob,
  AspectRatio,
  EngineStatusMap,
  MediaAsset,
  RadarAnalysis,
  RenderMode,
  StudioProject,
  StudioScene,
  VideoGenerationParams,
  VideoModelSpec,
  VoiceWordTiming,
} from './types.ts';
import { buildSmartStockQuery } from './validators.ts';
import { loadSharedCreatePrefs } from './sharedCreatePrefs.ts';

export interface GatewayConfig {
  baseUrl: string;
  token: string;
}

export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:8787';
// Sin token por defecto: el antiguo token fijo quedó expuesto y ya no es válido. El token es el de LICENSE_TOKENS del .env
// del Gateway y se guarda en cada pantalla (pestaña del Studio, Studio dentro de la extensión) o lo envía la extensión.
export const DEFAULT_DEV_TOKEN = '';
/** Tokens antiguos que ya no deben usarse aunque sigan guardados en el navegador. */
const RETIRED_TOKENS = new Set(['vf_dev_local_token', 'Ant.1998']);

/**
 * Limpia lo que la persona pega: quita «Bearer », espacios y comillas, y si pega la línea completa de LICENSE_TOKENS
 * («token:plan:créditos») se queda solo con el token (el Gateway nunca admite «:» dentro del token).
 */
export function normalizeLicenseToken(raw: unknown): string {
  let t = String(raw ?? '').trim().replace(/^bearer\s+/i, '').replace(/^["']|["']$/g, '').trim();
  if (/^LICENSE_TOKENS\s*=/i.test(t)) t = t.replace(/^LICENSE_TOKENS\s*=\s*/i, '');
  t = t.split(',')[0].split(':')[0].trim();
  return /\s/.test(t) ? '' : t;
}

export class GatewayHttpError extends Error {
  status: number;
  /** Cuerpo JSON de la respuesta de error (p. ej. `code`, `idea`), sin cabeceras ni credenciales. */
  body?: Record<string, unknown>;
  constructor(message: string, status: number, body?: Record<string, unknown>) {
    super(message);
    this.name = 'GatewayHttpError';
    this.status = status;
    this.body = body;
  }
}

export function normalizeGatewayBaseUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_GATEWAY_URL;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1';
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLocal)) {
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    }
  } catch {
    // fall through
  }
  return DEFAULT_GATEWAY_URL;
}

export function getLoopbackFallbackUrls(baseUrl: string): string[] {
  const primary = normalizeGatewayBaseUrl(baseUrl);
  const candidates = [primary];
  try {
    const parsed = new URL(primary);
    if (parsed.hostname === '127.0.0.1') {
      parsed.hostname = 'localhost';
      candidates.push(parsed.origin + parsed.pathname.replace(/\/+$/, ''));
    } else if (parsed.hostname === 'localhost') {
      parsed.hostname = '127.0.0.1';
      candidates.push(parsed.origin + parsed.pathname.replace(/\/+$/, ''));
    }
  } catch {
    // ignore
  }
  return candidates;
}

export function loadGatewayConfig(): GatewayConfig {
  try {
    const params =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const paramGateway = params?.get('gateway');
    const paramToken = params?.get('token');
    const storedUrl = window.localStorage.getItem('vf_gateway_url');
    const baseUrl = normalizeGatewayBaseUrl(paramGateway || storedUrl || DEFAULT_GATEWAY_URL);
    const storedToken = window.localStorage.getItem('vf_gateway_token');
    const cleanParamToken = normalizeLicenseToken(paramToken);
    const cleanStoredToken = normalizeLicenseToken(storedToken);
    let token = DEFAULT_DEV_TOKEN;
    if (cleanParamToken && !RETIRED_TOKENS.has(cleanParamToken)) {
      token = cleanParamToken;
    } else if (cleanStoredToken && !RETIRED_TOKENS.has(cleanStoredToken)) {
      token = cleanStoredToken;
    } else if (cleanStoredToken) {
      // Token antiguo guardado: se retira para que la pantalla pida el nuevo en lugar de dar 401 una y otra vez.
      try {
        window.localStorage.removeItem('vf_gateway_token');
      } catch {
        // ignore storage migration error
      }
    }
    return { baseUrl, token };
  } catch {
    return { baseUrl: DEFAULT_GATEWAY_URL, token: DEFAULT_DEV_TOKEN };
  }
}

export function saveGatewayConfig(cfg: GatewayConfig): void {
  try {
    window.localStorage.setItem('vf_gateway_url', normalizeGatewayBaseUrl(cfg.baseUrl));
    const token = normalizeLicenseToken(cfg.token);
    if (token) window.localStorage.setItem('vf_gateway_token', token);
    else window.localStorage.removeItem('vf_gateway_token');
  } catch {
    // ignore storage errors
  }
}

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function gwFetch<T>(
  cfg: GatewayConfig,
  path: string,
  init: RequestInit = {},
  timeoutMs = 15000
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const baseUrl = normalizeGatewayBaseUrl(cfg.baseUrl);
  try {
    const headers = new Headers(init.headers || {});
    const cleanToken = normalizeLicenseToken(cfg.token);
    if (cleanToken) {
      headers.set('Authorization', `Bearer ${cleanToken}`);
    }
    if (!(init.body instanceof FormData) && init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (data && (data.error || data.message)) || `HTTP ${res.status}`;
      throw new GatewayHttpError(String(msg), res.status, data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined);
    }
    return data as T;
  } finally {
    clearTimeout(timer);
  }
}

function extractEnabledProviderKeys(node: unknown): string[] {
  if (!node || typeof node !== 'object') return [];
  const obj = node as Record<string, unknown>;
  if (Array.isArray(obj.configuredProviders)) {
    return obj.configuredProviders.map(String).filter(Boolean);
  }
  if (Array.isArray(obj.providers)) {
    return obj.providers
      .map((p) => (typeof p === 'string' ? p : String((p as { name?: string }).name || '')))
      .filter(Boolean);
  }
  if (obj.providers && typeof obj.providers === 'object') {
    return Object.entries(obj.providers as Record<string, unknown>)
      .filter(([, enabled]) => Boolean(enabled))
      .map(([name]) => name);
  }
  return [];
}

/**
 * Health + Auth check aligned 100% with real Gateway GET /v1/health & GET /v1/account/usage.
 * Automatically tries 127.0.0.1 <-> localhost fallback and validates the Bearer license key.
 */
export async function checkGatewayHealth(cfg: GatewayConfig): Promise<EngineStatusMap> {
  type HealthPayload = {
    ok: boolean;
    contractVersion?: string;
    persistenceEnabled?: boolean;
    poolsSummary?: Record<
      string,
      { totalKeys: number; availableKeys: number; circuitState: 'CLOSED' | 'OPEN' | 'HALF_OPEN' }
    >;
    engines?: {
      ingest?: { enabled?: boolean; status?: string };
      ai?: { enabled?: boolean; status?: string; configuredProviders?: string[] };
      media?: { enabled?: boolean; status?: string; providers?: Record<string, boolean> };
      render?: {
        enabled?: boolean;
        status?: string;
        providers?: Record<string, boolean>;
        capabilities?: {
          imageGeneration?: boolean;
          videoGeneration?: boolean;
          tts?: boolean;
          compositionCloud?: boolean;
          compositionLocalFfmpeg?: boolean;
        };
      };
    };
  };

  const candidates = getLoopbackFallbackUrls(cfg.baseUrl);
  let data: HealthPayload | null = null;
  let resolvedBaseUrl = candidates[0];
  let lastNetworkErr: unknown = null;

  for (const candidateUrl of candidates) {
    try {
      data = await gwFetch<HealthPayload>({ baseUrl: candidateUrl, token: '' }, '/v1/health', { method: 'GET' }, 3500);
      resolvedBaseUrl = candidateUrl;
      break;
    } catch (err) {
      lastNetworkErr = err;
    }
  }

  if (!data) {
    const isHttpsPage =
      typeof window !== 'undefined' &&
      window.location?.protocol === 'https:' &&
      /^http:\/\/(localhost|127\.0\.0\.1)/i.test(resolvedBaseUrl);

    const connectionError = isHttpsPage
      ? 'Estás en HTTPS y el navegador bloquea http://127.0.0.1:8787 (Mixed Content). Abre el Web Studio local (http://localhost:3000 o :5173) o usa la Extensión Chrome MV3.'
      : lastNetworkErr instanceof Error && lastNetworkErr.name === 'AbortError'
        ? 'Tiempo de espera agotado conectando al Gateway :8787.'
        : 'Gateway local :8787 sin respuesta. Verifica que "node dist/server.js" esté ejecutándose en viral-factory-gateway/.';

    return {
      online: false,
      checkedAt: new Date().toISOString(),
      resolvedBaseUrl,
      authOk: false,
      authError: null,
      connectionError,
      m1: { ok: false, label: 'Local :8787 desconectado' },
      m2: { ok: false, label: 'Conecta Gateway :8787', activeProviders: [] },
      m3: { ok: false, label: 'Pexels · Pixabay · Unsplash · Coverr', activeProviders: [] },
      m4: {
        ok: false,
        label: 'JSON2Video / FFmpeg Local',
        cloudReady: false,
        ffmpegReady: false,
        falVideoReady: false,
        ttsReady: false,
      },
    };
  }

  // Verify Bearer license key against GET /v1/account/usage
  let authOk = false;
  let authError: string | null = null;
  let plan: string | undefined;
  let creditsRemaining: number | undefined;

  const cleanToken = normalizeLicenseToken(cfg.token);
  if (!cleanToken) {
    authError =
      'Falta el token de licencia en esta pantalla. Abre «Gateway» (abajo en el panel izquierdo), pega el token de LICENSE_TOKENS (la parte antes de «:») y pulsa Conectar.';
  } else {
    try {
      const usage = await gwFetch<{
        ok: boolean;
        account?: { plan?: string; creditsRemaining?: number };
      }>({ baseUrl: resolvedBaseUrl, token: cleanToken }, '/v1/account/usage', { method: 'GET' }, 4000);
      authOk = Boolean(usage.ok);
      plan = usage.account?.plan;
      creditsRemaining =
        typeof usage.account?.creditsRemaining === 'number' ? usage.account.creditsRemaining : undefined;
    } catch (err) {
      authOk = false;
      if (err instanceof GatewayHttpError && err.status === 401) {
        authError =
          'Token rechazado (401): el token guardado en esta pantalla no coincide con LICENSE_TOKENS del Gateway. Pega el token nuevo en «Gateway» → «Token del Gateway» y pulsa Conectar (si cambiaste el .env, reinicia antes el Gateway).';
      } else {
        authError = err instanceof Error ? err.message : 'Error validando el Token Bearer.';
      }
    }
  }

  const aiProviders = extractEnabledProviderKeys(data.engines?.ai);
  const mediaProviders = extractEnabledProviderKeys(data.engines?.media);
  const renderProviders = extractEnabledProviderKeys(data.engines?.render);
  const caps = data.engines?.render?.capabilities;

  const cloudReady = Boolean(caps?.compositionCloud || renderProviders.includes('shotstack'));
  const ffmpegReady = Boolean(caps?.compositionLocalFfmpeg ?? data.engines?.render?.providers?.ffmpegLocal ?? true);
  const activeVideoProviders = [
    data.engines?.render?.providers?.json2video ? 'json2video' : '',
    data.engines?.render?.providers?.apiframe ? 'apiframe' : '',
    data.engines?.render?.providers?.replicate ? 'replicate' : '',
    data.engines?.render?.providers?.huggingface ? 'huggingface' : '',
    ffmpegReady ? 'ffmpeg_local' : '',
  ].filter(Boolean);
  const falVideoReady = Boolean(caps?.videoGeneration || activeVideoProviders.length > 0);
  const ttsReady = Boolean(
    caps?.tts ||
      data.engines?.render?.providers?.edgeTts ||
      data.engines?.render?.providers?.localWindowsTts ||
      data.engines?.render?.providers?.geminiTts ||
      data.engines?.render?.providers?.openaiTts ||
      data.engines?.render?.providers?.elevenlabs
  );

  const videoNameMap: Record<string, string> = {
    json2video: 'JSON2Video',
    apiframe: 'Apiframe',
    replicate: 'Replicate',
    huggingface: 'HuggingFace',
    ffmpeg_local: 'FFmpeg',
  };
  const videoLabel = activeVideoProviders.length
    ? activeVideoProviders.map((p) => videoNameMap[p] || p).join(' + ')
    : 'FFmpeg Local';

  return {
    online: Boolean(data.ok),
    checkedAt: new Date().toISOString(),
    contractVersion: data.contractVersion || '2.1.0',
    persistenceEnabled: Boolean(data.persistenceEnabled),
    resolvedBaseUrl,
    authOk,
    authError,
    connectionError: null,
    plan,
    creditsRemaining,
    poolsSummary: data.poolsSummary,
    m1: {
      ok: data.engines?.ingest?.status !== 'disabled',
      label: 'YouTube + yt-dlp',
    },
    m2: {
      ok: data.engines?.ai?.status !== 'disabled',
      label: aiProviders.length ? `${aiProviders.length} LLMs activos` : 'Multi-LLM',
      activeProviders: aiProviders,
    },
    m3: {
      ok: data.engines?.media?.status !== 'disabled',
      label: mediaProviders.length ? mediaProviders.join(' · ') : 'Pexels · Pixabay · Unsplash · Coverr',
      activeProviders: mediaProviders,
    },
    m4: {
      ok: data.engines?.render?.status !== 'disabled',
      label: falVideoReady
        ? cloudReady
          ? `${videoLabel} + Cloud + FFmpeg`
          : `${videoLabel} + FFmpeg Local`
        : 'FFmpeg Local',
      cloudReady,
      ffmpegReady,
      falVideoReady,
      ttsReady,
      activeVideoProviders,
    },
  };
}

/** M1 Ingest — aligned with real IngestedVideoResult & IngestedChannelResult contracts (unlimited duration). */
export async function ingestRadarUrl(cfg: GatewayConfig, url: string): Promise<RadarAnalysis> {
  const isChannel = /\/(@|channel\/|c\/|user\/)/i.test(url);
  const endpoint = isChannel ? '/v1/ingest/channel' : '/v1/ingest/video';
  const res = await gwFetch<{
    ok: boolean;
    data?: {
      // Video result fields
      url?: string;
      metadata?: {
        title?: string;
        author?: string;
        durationSec?: number;
      };
      transcript?: {
        fullText?: string;
      };
      peakClips?: Array<{ start?: number; end?: number; startSec?: number; endSec?: number; reason?: string }>;
      viralSkeleton?: {
        formatName?: string;
        hookType?: string;
        hookVerbalPattern?: string;
        hookVisualPattern?: string;
        estimatedCutPaceSec?: number;
        whyItWorks?: string;
        reusableFormula?: string;
        retentionBeats?: Array<{ phase: string; timeRange: string; purpose: string; editorDirection: string }>;
        suggestedIdeas?: string[];
      };
      // Channel result fields
      channelName?: string;
      topPatterns?: string[];
      videos?: Array<{ title?: string; durationSec?: number; views?: number; isOutlier?: boolean }>;
    };
  }>(
    cfg,
    endpoint,
    {
      method: 'POST',
      body: JSON.stringify({ url, extractSkeleton: true }),
    },
    45000
  );

  const payload = res.data || {};

  if (isChannel) {
    const top = payload.videos?.[0];
    return {
      url,
      kind: 'channel',
      title: payload.channelName || 'Canal analizado por M1',
      author: payload.channelName || '@canal',
      sourceDurationSec: Number(top?.durationSec) || 0,
      hookFormula: payload.topPatterns?.[0] || 'Patrón ganador detectado en videos outliers del canal',
      avgCutSec: 3.0,
      viralSkeleton: null,
      suggestedAngles:
        payload.topPatterns?.length
          ? payload.topPatterns.slice(0, 4)
          : (payload.videos || []).slice(0, 4).map((v) => v.title || 'Ángulo outlier del canal'),
      peakMoments: [],
    };
  }

  const sk = payload.viralSkeleton;
  return {
    url: payload.url || url,
    kind: 'video',
    title: payload.metadata?.title || 'Video analizado por M1',
    author: payload.metadata?.author || '@autor',
    sourceDurationSec: Number(payload.metadata?.durationSec) || 0,
    hookFormula: sk?.hookVerbalPattern || sk?.reusableFormula || 'Gancho directo sin saludo en el primer segundo',
    avgCutSec: Number(sk?.estimatedCutPaceSec) || 3.0,
    transcriptExcerpt: payload.transcript?.fullText ? payload.transcript.fullText.slice(0, 600) : undefined,
    viralSkeleton: sk
      ? {
          formatName: sk.formatName || 'Formato Viral',
          hookType: sk.hookType || 'curiosidad',
          hookVerbalPattern: sk.hookVerbalPattern || '',
          hookVisualPattern: sk.hookVisualPattern || '',
          estimatedCutPaceSec: Number(sk.estimatedCutPaceSec) || 3.0,
          whyItWorks: sk.whyItWorks || '',
          reusableFormula: sk.reusableFormula || '',
          retentionBeats: Array.isArray(sk.retentionBeats) ? sk.retentionBeats : [],
          suggestedIdeas: Array.isArray(sk.suggestedIdeas) ? sk.suggestedIdeas : [],
        }
      : null,
    suggestedAngles:
      Array.isArray(sk?.suggestedIdeas) && sk.suggestedIdeas.length > 0
        ? sk.suggestedIdeas
        : ['Reconstruir el gancho en 2.5s con evidencia visual real'],
    peakMoments: (payload.peakClips || []).map((c) => ({
      startSec: Number(c.start ?? c.startSec ?? 0),
      endSec: Number(c.end ?? c.endSec ?? 0),
      reason: c.reason || 'Momento de mayor retención',
    })),
  };
}

/**
 * End-to-End Creative Director Pipeline: M1 ViralSkeleton -> M2 Concept + Scene Plan + Smart M3 Queries + Video Prompts.
 */
export async function generateConceptAndScenesPipeline(
  cfg: GatewayConfig,
  project: StudioProject
): Promise<{
  provider: string;
  conceptTitle: string;
  ctaScreenText: string;
  scenes: StudioScene[];
}> {
  const res = await gwFetch<{
    ok: boolean;
    data?: {
      provider?: string;
      conceptTitle?: string;
      ctaScreenText?: string;
      scenes?: Array<{
        order: number;
        title: string;
        narrativeGoal?: string;
        narration: string;
        visualPrompt: string;
        smartStockQuery?: string;
        videoMotionPrompt?: string;
        durationSec: number;
        motion?: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static';
        transition?: 'cut' | 'whip' | 'zoom' | 'fade';
        sfxTag?: string;
      }>;
    };
  }>(
    cfg,
    '/v1/pipeline/concept',
    {
      method: 'POST',
      body: JSON.stringify({
        topic: project.title,
        category: project.category,
        aspectRatio: project.aspect,
        aiInstruction: project.aiInstruction,
        styleAnchor: project.customStyleAnchor || project.styleAnchorId,
        targetDurationSec: project.targetDurationSec || 55,
        tone: project.scriptTone,
        hookIntensity: project.hookIntensity,
        pacing: project.pacing,
        preferredProvider: project.preferredAiProvider || 'auto',
        viralSkeleton: project.radar?.viralSkeleton || null,
        referenceTitle: project.radar?.title,
        referenceTranscriptExcerpt: project.radar?.transcriptExcerpt,
      }),
    },
    65000
  );

  const data = res.data;
  if (!data?.scenes || data.scenes.length === 0) {
    throw new Error('El pipeline creativo no devolvió escenas válidas.');
  }

  const fallbackAssets = [
    '/src/assets/images/scene_tokyo_neon_hook_1796371540453.jpg',
    '/src/assets/images/scene_creator_desk_cinema_1796371539422.jpg',
    '/src/assets/images/scene_anime_dark_alley_1796371540897.jpg',
    '/src/assets/images/scene_finance_vault_minimal_1796371540701.jpg',
  ];

  const scenes: StudioScene[] = data.scenes.map((s, idx) => ({
    id: `sc-pipe-${Date.now()}-${idx}`,
    order: idx + 1,
    title: s.title || `Escena ${idx + 1}`,
    narrativeGoal: s.narrativeGoal || (idx === 0 ? 'Gancho inmediato' : 'Desarrollo narrativo'),
    narration: s.narration,
    visualPrompt: s.visualPrompt,
    smartStockQuery: s.smartStockQuery || buildSmartStockQuery(s.visualPrompt),
    videoMotionPrompt: s.videoMotionPrompt || s.visualPrompt,
    durationSec: Math.max(2, Math.min(20, Number(s.durationSec) || 4.8)),
    mediaKind: 'image',
    mediaUrl: project.scenes[idx]?.mediaUrl || fallbackAssets[idx % fallbackAssets.length],
    mediaSource: project.scenes[idx]?.mediaSource || 'Visual Studio',
    motion: s.motion || (idx % 3 === 0 ? 'zoom_in' : idx % 3 === 1 ? 'pan_right' : 'zoom_out'),
    transition: s.transition || (idx % 2 === 0 ? 'fade' : 'whip'),
    sfxTag: s.sfxTag || (idx === 0 ? 'boom' : idx % 3 === 0 ? 'pop' : 'whoosh'),
    overlay: null,
  }));

  return {
    provider: data.provider || 'M2 Multi-LLM',
    conceptTitle: data.conceptTitle || project.title,
    ctaScreenText: data.ctaScreenText || project.ctaScreenText,
    scenes,
  };
}

/** M3 Smart Media Search — aligned with Gateway MediaSearchResponse (type=photo|video|gif|audio, downloadUrl). */
export async function searchMediaM3(
  cfg: GatewayConfig,
  query: string,
  type: 'image' | 'video' | 'gif' | 'audio',
  aspect: AspectRatio
): Promise<{ smartQuery: string; items: MediaAsset[] }> {
  const smartQuery = buildSmartStockQuery(query);
  const gatewayType = type === 'image' ? 'photo' : type;
  const res = await gwFetch<{
    ok: boolean;
    data?: {
      query?: string;
      items?: Array<{
        id?: string;
        type?: 'photo' | 'video' | 'gif' | 'audio';
        title?: string;
        downloadUrl?: string;
        previewUrl?: string;
        proxyUrl?: string;
        source?: string;
        duration?: number;
      }>;
    };
  }>(
    cfg,
    `/v1/media/search?q=${encodeURIComponent(smartQuery)}&type=${gatewayType}&aspect=${encodeURIComponent(aspect)}`,
    { method: 'GET' }
  );

  const rawItems = res.data?.items || [];
  const items: MediaAsset[] = rawItems
    .filter((i) => Boolean(i.downloadUrl || i.previewUrl))
    .map((i, idx) => ({
      id: i.id || `m3-${idx}-${Date.now()}`,
      kind: i.type === 'photo' ? 'image' : i.type || type,
      title: i.title || smartQuery,
      url: String(i.downloadUrl || i.previewUrl),
      previewUrl: String(i.previewUrl || i.downloadUrl),
      source: String(i.source || 'M3 Stock'),
      durationSec: i.duration,
    }));

  return { smartQuery: res.data?.query || smartQuery, items };
}

/** M3 Local Media Upload (Multipart upload to Gateway /v1/media/upload). */
export async function uploadLocalMediaM3(cfg: GatewayConfig, file: File): Promise<MediaAsset> {
  const form = new FormData();
  form.append('file', file);
  const res = await gwFetch<{
    ok: boolean;
    asset: {
      id: string;
      url: string;
      kind: 'image' | 'video' | 'gif' | 'audio';
      originalName: string;
    };
  }>(
    cfg,
    '/v1/media/upload',
    {
      method: 'POST',
      body: form,
    },
    30000
  );

  return {
    id: res.asset.id,
    kind: res.asset.kind,
    title: res.asset.originalName || file.name,
    url: res.asset.url, // Preserve /v1/media/uploads/... so FFmpeg local resolves it cleanly without SSRF
    previewUrl: res.asset.url.startsWith('http') ? res.asset.url : `${cfg.baseUrl}${res.asset.url}`,
    source: 'Archivo propio',
  };
}

export interface LiveProviderCheck {
  engine: 'M1' | 'M2' | 'M3' | 'M4';
  provider: string;
  kind?: 'api_key' | 'local_runtime';
  configured: boolean;
  ok: boolean;
  latencyMs: number;
  message: string;
  totalKeys?: number;
  availableKeys?: number;
}

export interface LiveProviderValidationResponse {
  checkedAt: string;
  summary: {
    totalConfigured: number;
    healthy: number;
    failed: number;
  };
  results: LiveProviderCheck[];
}

export interface GatewayProjectSummary {
  id: string;
  title: string;
  updatedAt: string;
  sceneCount: number;
  totalDurationSec: number;
}

/** Live API key validation against real provider endpoints (POST /v1/health/providers). */
export async function validateProvidersLive(
  cfg: GatewayConfig,
  opts?: { resetCooldowns?: boolean }
): Promise<LiveProviderValidationResponse> {
  const raw = await gwFetch<{
    ok: boolean;
    checkedAt: string;
    summary?: { total?: number; configured?: number; active?: number };
    providers?: Array<{
      id?: string;
      label?: string;
      engine: 'ingest' | 'ai' | 'media' | 'render' | 'M1' | 'M2' | 'M3' | 'M4';
      provider?: string;
      kind?: 'api_key' | 'local_runtime';
      configured: boolean;
      status: string;
      latencyMs: number;
      message?: string;
      messageEs?: string;
      totalKeys?: number;
      availableKeys?: number;
    }>;
  }>(
    cfg,
    '/v1/health/providers',
    { method: 'POST', body: JSON.stringify({ resetCooldowns: opts?.resetCooldowns ?? true }) },
    35000
  );

  const mapEngineCode = (eng: string): 'M1' | 'M2' | 'M3' | 'M4' => {
    if (eng === 'ingest' || eng === 'M1') return 'M1';
    if (eng === 'ai' || eng === 'M2') return 'M2';
    if (eng === 'media' || eng === 'M3') return 'M3';
    return 'M4';
  };

  const items: LiveProviderCheck[] = (raw.providers || []).map((p) => ({
    engine: mapEngineCode(p.engine),
    provider: p.label || p.provider || p.id || 'Proveedor',
    kind: p.kind,
    configured: Boolean(p.configured),
    ok: p.status === 'active',
    latencyMs: Number(p.latencyMs) || 0,
    message: p.messageEs || p.message || p.status,
    totalKeys: typeof p.totalKeys === 'number' ? p.totalKeys : undefined,
    availableKeys: typeof p.availableKeys === 'number' ? p.availableKeys : undefined,
  }));

  const configuredCount = raw.summary?.configured ?? items.filter((i) => i.configured).length;
  const healthyCount = raw.summary?.active ?? items.filter((i) => i.configured && i.ok).length;

  return {
    checkedAt: raw.checkedAt || new Date().toISOString(),
    summary: {
      totalConfigured: configuredCount,
      healthy: healthyCount,
      failed: Math.max(0, configuredCount - healthyCount),
    },
    results: items,
  };
}

/** Multi-project persistent library endpoints on Gateway (/v1/projects). */
export async function listProjectsGateway(
  cfg: GatewayConfig
): Promise<{ projects: GatewayProjectSummary[]; fullProjects: StudioProject[] }> {
  const res = await gwFetch<{
    ok: boolean;
    projects?: Array<GatewayProjectSummary & { payload?: StudioProject }>;
  }>(cfg, '/v1/projects', { method: 'GET' }, 10000);

  const raw = res.projects || [];
  return {
    projects: raw,
    fullProjects: raw
      .map((item) => item.payload)
      .filter((p): p is StudioProject => Boolean(p && p.id && Array.isArray(p.scenes))),
  };
}

export async function saveProjectGateway(
  cfg: GatewayConfig,
  project: StudioProject
): Promise<void> {
  const serializable: StudioProject = {
    ...project,
    audio: {
      ...project.audio,
      voicePreviewUrl:
        project.audio.voicePreviewUrl && project.audio.voicePreviewUrl.length < 180_000
          ? project.audio.voicePreviewUrl
          : undefined,
    },
  };
  await gwFetch(
    cfg,
    '/v1/projects',
    {
      method: 'POST',
      body: JSON.stringify({
        id: project.id,
        title: project.title,
        payload: serializable,
      }),
    },
    10000
  );
}

export async function deleteProjectGateway(
  cfg: GatewayConfig,
  projectId: string
): Promise<void> {
  await gwFetch(
    cfg,
    `/v1/projects/${encodeURIComponent(projectId)}`,
    { method: 'DELETE' },
    10000
  );
}

/** M4 Voiceover TTS — synthesizes real voice audio, returns playable URI + persistent audioUrl + word timings. */
export async function listVoicesM4(
  cfg: GatewayConfig
): Promise<Array<{ id: string; name: string; provider: string }>> {
  const res = await gwFetch<{
    ok: boolean;
    voices?: Array<{ id: string; name: string; provider: string }>;
  }>(cfg, '/v1/render/voices', { method: 'GET' }, 10000);
  return res.voices || [];
}

export async function synthesizeVoiceM4(
  cfg: GatewayConfig,
  params: {
    text: string;
    provider?: 'auto' | 'edge_tts' | 'local_windows' | 'gemini' | 'openai' | 'elevenlabs';
    voiceId?: string;
    style?: string;
    rate?: number;
    projectId?: string;
  }
): Promise<{
  provider: string;
  mimeType: string;
  previewUrl: string;
  audioUrl?: string;
  durationSec?: number;
  words?: VoiceWordTiming[];
}> {
  const res = await gwFetch<{
    ok: boolean;
    data: {
      provider: string;
      mimeType: string;
      audioBase64: string;
      audioUrl?: string;
      durationSec?: number;
      words?: VoiceWordTiming[];
    };
  }>(
    cfg,
    '/v1/render/tts',
    {
      method: 'POST',
      body: JSON.stringify(params),
    },
    95000
  );

  const d = res.data;
  const previewUrl = `data:${d.mimeType || 'audio/mpeg'};base64,${d.audioBase64}`;
  return {
    provider: d.provider,
    mimeType: d.mimeType,
    previewUrl,
    audioUrl: d.audioUrl,
    durationSec: d.durationSec,
    words: d.words,
  };
}

export async function synthesizeScenesVoiceM4(
  cfg: GatewayConfig,
  params: {
    scenes: Array<{ id: string; narration: string }>;
    provider?: 'auto' | 'edge_tts' | 'local_windows' | 'gemini' | 'openai' | 'elevenlabs';
    voiceId?: string;
    style?: string;
    rate?: number;
    projectId?: string;
  }
): Promise<{
  provider: string;
  mimeType: string;
  previewUrl?: string;
  audioUrl: string;
  totalDurationSec: number;
  sceneTimings: Array<{ id: string; spokenSec: number; durationSec: number; startSec: number; endSec: number }>;
  words: VoiceWordTiming[];
}> {
  const res = await gwFetch<{
    ok: boolean;
    data: {
      provider: string;
      mimeType: string;
      audioBase64?: string;
      audioUrl: string;
      totalDurationSec: number;
      sceneTimings: Array<{ id: string; spokenSec: number; durationSec: number; startSec: number; endSec: number }>;
      words: VoiceWordTiming[];
    };
  }>(
    cfg,
    '/v1/render/tts/scenes',
    {
      method: 'POST',
      body: JSON.stringify(params),
    },
    180000
  );

  const d = res.data;
  const previewUrl = d.audioBase64
    ? `data:${d.mimeType || 'audio/wav'};base64,${d.audioBase64}`
    : `${normalizeGatewayBaseUrl(cfg.baseUrl)}${d.audioUrl}`;
  return {
    provider: d.provider,
    mimeType: d.mimeType,
    previewUrl,
    audioUrl: d.audioUrl,
    totalDurationSec: d.totalDurationSec,
    sceneTimings: d.sceneTimings,
    words: d.words,
  };
}

/** M4 Real AI Video Generation (JSON2Video v2 + Apiframe v2 with multi-key failover). */
export async function listVideoModelsM4(cfg: GatewayConfig): Promise<VideoModelSpec[]> {
  const res = await gwFetch<{ ok: boolean; models?: VideoModelSpec[] }>(
    cfg,
    '/v1/render/video/models',
    { method: 'GET' },
    10000
  );
  return res.models || [];
}

export async function submitAiVideoJobM4(
  cfg: GatewayConfig,
  params: VideoGenerationParams & {
    styleAnchor?: string;
    aspectRatio: AspectRatio;
    sceneId?: string;
    projectId?: string;
  }
): Promise<ActiveStudioJob> {
  const resolvedProvider =
    params.provider && params.provider !== 'auto'
      ? params.provider
      : params.model.startsWith('apiframe/')
        ? 'apiframe'
        : params.model.startsWith('replicate/')
          ? 'replicate'
          : params.model.startsWith('huggingface/')
            ? 'huggingface'
            : params.model.startsWith('ffmpeg_local/')
              ? 'ffmpeg_local'
              : params.model.startsWith('json2video/')
                ? 'json2video'
                : params.model.includes('/')
                  ? params.model.split('/')[0] // motores registrados por el Gateway (fal/, kling/, runway/…)
                  : 'auto';

  const res = await gwFetch<{
    ok: boolean;
    job: {
      id: string;
      kind?: ActiveStudioJob['kind'];
      provider: string;
      model?: string;
      status: ActiveStudioJob['status'];
      progress: number;
      queuePosition?: number;
      logs?: string[];
      outputUrl?: string;
      error?: string;
      updatedAt: string;
    };
  }>(
    cfg,
    '/v1/render/video',
    {
      method: 'POST',
      headers: { 'Idempotency-Key': makeIdempotencyKey('vid') },
      body: JSON.stringify({
        ...(params.costApproval ? { costApproval: params.costApproval } : {}),
        provider: resolvedProvider,
        model: params.model,
        prompt: params.prompt,
        negativePrompt: params.negativePrompt,
        styleAnchor: params.styleAnchor,
        imageUrl: params.imageUrl,
        aspectRatio: params.aspectRatio,
        durationSec: params.durationSec,
        duration: params.durationSec,
        quality: params.quality,
        fps: params.fps,
        transition: params.transition,
        cameraMotion: params.cameraMotion,
        visualMood: params.visualMood,
        textStyle: params.textStyle,
        showTextOverlay: params.showTextOverlay,
        projectId: params.projectId,
      }),
    },
    40000
  );

  const j = res.job;
  return {
    id: j.id,
    kind: j.kind || 'video_generation',
    provider: j.provider,
    model: j.model || params.model,
    sceneId: params.sceneId,
    label: `Clip IA · ${(j.model || params.model).split('/').slice(-2).join('/')}`,
    status: j.status,
    progress: j.progress,
    queuePosition: j.queuePosition,
    logs: j.logs,
    outputUrl: j.outputUrl,
    error: j.error,
    updatedAt: j.updatedAt,
  };
}

/** M3 Smart Auto-Visual Discovery ($0 — Pixabay / Coverr B-Roll Video first, Unsplash / Pixabay Photo fallback). */
export async function findAutoVisualAssetM3(
  cfg: GatewayConfig,
  visualPrompt: string,
  aspect: AspectRatio
): Promise<{ smartQuery: string; asset: MediaAsset | null }> {
  const vidSearch = await searchMediaM3(cfg, visualPrompt, 'video', aspect).catch(() => ({
    smartQuery: visualPrompt,
    items: [] as MediaAsset[],
  }));
  if (vidSearch.items.length > 0) {
    return { smartQuery: vidSearch.smartQuery, asset: vidSearch.items[0] };
  }
  const imgSearch = await searchMediaM3(cfg, visualPrompt, 'image', aspect);
  return {
    smartQuery: imgSearch.smartQuery || vidSearch.smartQuery,
    asset: imgSearch.items[0] || null,
  };
}

export async function listRenderJobsM4(cfg: GatewayConfig): Promise<ActiveStudioJob[]> {
  const res = await gwFetch<{
    ok: boolean;
    jobs?: Array<{
      id: string;
      kind?: ActiveStudioJob['kind'];
      provider: string;
      model?: string;
      status: ActiveStudioJob['status'];
      progress: number;
      queuePosition?: number;
      logs?: string[];
      outputUrl?: string;
      error?: string;
      updatedAt: string;
    }>;
  }>(cfg, '/v1/render/jobs?limit=20', { method: 'GET' }, 10000);

  return (res.jobs || []).map((j) => ({
    id: j.id,
    kind: j.kind || 'composition_export',
    provider: j.provider,
    model: j.model,
    label:
      j.kind === 'video_generation'
        ? `Clip IA · ${(j.model || j.provider).split('/').pop()}`
        : j.kind === 'image_generation'
          ? 'Imagen IA · Studio'
          : `Export MP4 · ${j.provider}`,
    status: j.status,
    progress: j.progress,
    queuePosition: j.queuePosition,
    logs: j.logs,
    outputUrl: j.outputUrl,
    error: j.error,
    updatedAt: j.updatedAt,
  }));
}

export async function pollRenderJob(
  cfg: GatewayConfig,
  jobId: string
): Promise<{
  status: ActiveStudioJob['status'];
  progress: number;
  queuePosition?: number;
  logs?: string[];
  downloadUrl?: string;
  error?: string;
}> {
  const res = await gwFetch<{
    ok: boolean;
    job: {
      status: ActiveStudioJob['status'];
      progress?: number;
      queuePosition?: number;
      logs?: string[];
      outputUrl?: string;
      error?: string;
      result?: {
        downloadUrl?: string;
        videoUrl?: string;
        url?: string;
        images?: Array<{ url?: string }>;
      };
    };
  }>(cfg, `/v1/render/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' }, 15000);

  const j = res.job;
  return {
    status: j.status,
    progress: Number(j.progress) || 0,
    queuePosition: j.queuePosition,
    logs: j.logs,
    downloadUrl:
      j.outputUrl ||
      j.result?.downloadUrl ||
      j.result?.videoUrl ||
      j.result?.url ||
      j.result?.images?.[0]?.url,
    error: j.error,
  };
}

export async function cancelRenderJobM4(cfg: GatewayConfig, jobId: string): Promise<void> {
  await gwFetch(cfg, `/v1/render/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }, 12000);
}

/** M4 Dual Composition Export (Shotstack Cloud OR Free Local FFmpeg) — strict 300s cap + voice/music/SFX forwarding. */
/** Recurso que el Gateway acepta tal cual: URL https, un archivo ya subido (/v1/media/uploads/...) o musica incluida (music://...). */
export function isGatewayReadyMediaUrl(url: string | undefined | null): boolean {
  const u = String(url || '').trim();
  return !u || /^https:\/\//i.test(u) || u.startsWith('/v1/media/uploads/') || u.startsWith('music://');
}

/** Recurso local que SI se puede subir: ruta del propio Studio (/src/assets/..., /assets/...), blob: o data:. */
function isUploadableLocalUrl(url: string): boolean {
  return (url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/v1/')) || url.startsWith('blob:') || url.startsWith('data:');
}

export interface HostMediaDeps {
  /** Descarga el recurso local (ruta del Studio, blob: o data:). */
  fetchBlob: (url: string) => Promise<Blob>;
  /** Sube el archivo al Gateway y devuelve la URL que este acepta (/v1/media/uploads/...). */
  upload: (file: File) => Promise<string>;
}

/**
 * P-17: el Gateway solo acepta https o /v1/media/uploads/..., pero el proyecto de ejemplo (y cualquier recurso local)
 * usa rutas del Studio (/src/assets/images/...). Antes de exportar se SUBEN esos recursos y se devuelve una copia
 * del proyecto con las URL que el Gateway entiende. No muta el proyecto original (la vista previa sigue igual).
 * Reutiliza el endpoint de subida existente; el mismo archivo se sube una sola vez por llamada.
 */
export async function hostLocalMediaForExport(project: StudioProject, deps: HostMediaDeps): Promise<StudioProject> {
  const uploaded = new Map<string, string>();
  const host = async (url: string | undefined): Promise<string | undefined> => {
    const u = String(url || '').trim();
    if (!u || !isUploadableLocalUrl(u)) return url;
    const cached = uploaded.get(u);
    if (cached) return cached;
    const blob = await deps.fetchBlob(u);
    const name = decodeURIComponent(u.split('?')[0].split('/').pop() || 'recurso').replace(/[^a-zA-Z0-9._-]/g, '_') || 'recurso';
    const hosted = await deps.upload(new File([blob], name, { type: blob.type || 'application/octet-stream' }));
    uploaded.set(u, hosted);
    return hosted;
  };
  const scenes: StudioProject['scenes'] = [];
  for (const sc of project.scenes) scenes.push({ ...sc, mediaUrl: (await host(sc.mediaUrl)) ?? sc.mediaUrl });
  return {
    ...project,
    scenes,
    audio: {
      ...project.audio,
      voiceAudioUrl: await host(project.audio.voiceAudioUrl),
      musicTrackUrl: (await host(project.audio.musicTrackUrl)) ?? project.audio.musicTrackUrl,
    },
  };
}

/** «Acabado profesional para redes» del Modo director: la misma casilla que el Modo fácil y el Modo IA, solo en vertical. */
export function directorFinish(project: Pick<StudioProject, 'aspect'>): { finishPreset?: 'social_pro' } {
  return project.aspect === '9:16' && loadSharedCreatePrefs().socialFinish ? { finishPreset: 'social_pro' } : {};
}

/** Agentes en el Modo director: la misma casilla y el mismo personaje que el Modo fácil. El montaje en la nube sigue su camino. */
export function directorTeam(project: Pick<StudioProject, 'renderMode'>): { useAgents?: true; character?: ReturnType<typeof toRequestCharacter> } {
  if (!loadSharedCreatePrefs().useAgents || project.renderMode === 'cloud') return {};
  const character = toRequestCharacter(readCharacterSelection());
  return { useAgents: true, ...(character ? { character } : {}) };
}

/** Escenas de un vídeo terminado por el equipo, listas para seguir editando en el Modo director. */
export async function fetchProducedScenes(cfg: GatewayConfig, jobId: string): Promise<{ scenes: StudioScene[]; voiceAudioUrl?: string; totalDurationSec: number }> {
  const res = await gwFetch<{ job: { result?: { timeline?: { voiceAudioUrl?: string; scenes?: Array<{ order: number; url: string; mediaKind: 'image' | 'video'; durationSec: number; narration: string; used?: string }> } } } }>(
    cfg, `/v1/render/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' }, 15000);
  const tl = res.job.result?.timeline;
  const used: Record<string, string> = { ai: 'Vídeo IA', ai_image: 'Imagen IA', stock_video: 'Vídeo de archivo', stock_photo: 'Foto de archivo', blender: 'Escena 3D', stickman: 'Dibujo animado', text: 'Tarjeta animada' };
  const scenes = (tl?.scenes ?? []).map((s, i): StudioScene => ({
    id: `sc-auto-${i + 1}`, order: i + 1, title: `Escena ${i + 1}`, narration: s.narration, visualPrompt: s.narration,
    durationSec: s.durationSec, mediaKind: s.mediaKind, mediaUrl: s.url, mediaSource: used[s.used ?? ''] ?? 'Equipo de agentes',
    motion: s.mediaKind === 'image' ? 'zoom_in' : 'static', transition: i % 2 === 0 ? 'fade' : 'whip', sfxTag: i === 0 ? 'boom' : 'whoosh', overlay: null,
  }));
  return { scenes, voiceAudioUrl: tl?.voiceAudioUrl, totalDurationSec: scenes.reduce((a, s) => a + s.durationSec, 0) };
}

export async function startStudioExportJob(
  cfg: GatewayConfig,
  originalProject: StudioProject,
  renderMode: RenderMode
): Promise<{ jobId: string; target: 'cloud' | 'ffmpeg_local'; status: string; downloadUrl?: string }> {
  // P-17: subir antes los recursos locales (rutas del Studio, blob:, data:) para que el Gateway pueda leerlos.
  const project = await hostLocalMediaForExport(originalProject, {
    fetchBlob: async (url) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`No se pudo leer el recurso local "${url}" (HTTP ${r.status}).`);
      return r.blob();
    },
    upload: async (file) => (await uploadLocalMediaM3(cfg, file)).url,
  });
  const res = await gwFetch<{
    ok: boolean;
    job: {
      id: string;
      provider?: string;
      status: string;
      outputUrl?: string;
      result?: { downloadUrl?: string; renderTarget?: 'cloud' | 'ffmpeg_local' };
    };
  }>(
    cfg,
    '/v1/render/export',
    {
      method: 'POST',
      headers: { 'Idempotency-Key': makeIdempotencyKey('exp') },
      body: JSON.stringify({
        projectId: project.id,
        title: project.title,
        aspectRatio: project.aspect,
        ...directorFinish(project),
        subtitleStyle: project.subtitleStyle,
        renderMode,
        scriptSource:
          project.scriptSource === 'm2'
            ? 'm2_ai'
            : project.scriptSource === 'manual_edited'
              ? 'user_edited'
              : 'empty',
        aiPrompt: project.aiInstruction,
        ctaText: project.ctaScreenText,
        watermarkEnabled: project.watermark.enabled,
        watermarkHandle: project.watermark.handle,
        watermarkPosition: project.watermark.position,
        styleAnchor: project.customStyleAnchor || project.styleAnchorId,
        voiceAudioUrl: project.audio.voiceAudioUrl,
        voiceWords: project.audio.voiceWords,
        musicAudioUrl: project.audio.musicTrackUrl || undefined,
        musicVolume: project.audio.musicVolume,
        fps: 30,
        scenes: project.scenes.map((s, idx) => ({
          id: s.id,
          order: idx + 1,
          narrativeGoal: s.narrativeGoal,
          narration: s.narration,
          durationSec: s.durationSec,
          mediaUrl: s.mediaUrl,
          mediaKind: s.mediaKind,
          kenBurns: s.motion !== 'static',
          motion: s.motion,
          sfxTag: project.audio.autoSfxOnCuts ? s.sfxTag : undefined,
          transition: s.transition || (idx % 2 === 0 ? 'fade' : 'whip'),
        })),
      }),
    },
    60000
  );

  const job = res.job;
  const target: 'cloud' | 'ffmpeg_local' =
    job.result?.renderTarget ||
    (job.provider === 'shotstack' || job.provider === 'cloudinary' ? 'cloud' : 'ffmpeg_local');

  return {
    jobId: job.id,
    target,
    status: job.status,
    downloadUrl: job.outputUrl || job.result?.downloadUrl,
  };
}

/** One-shot long-form automated production: M2 Script -> M3 B-Roll -> TTS Batch -> FFmpeg xfade + ASS render. */
export async function produceAutoM4(
  cfg: GatewayConfig,
  project: StudioProject
): Promise<{
  conceptTitle: string;
  ctaScreenText: string;
  aiProvider: string;
  voiceProvider: string;
  voiceAudioUrl: string;
  voiceTotalDurationSec: number;
  scenes: StudioScene[];
  jobId: string;
  status: string;
  downloadUrl?: string;
  /** Presente si lo produce el equipo de agentes: las escenas llegan al terminar (fetchProducedScenes). */
  byAgents?: { attempt: number };
}> {
  const res = await gwFetch<{
    ok: boolean;
    byAgents?: { attempt: number };
    concept: { provider: string; model: string; conceptTitle: string; ctaScreenText: string };
    voice: { provider: string; audioUrl: string; totalDurationSec: number; wordsCount: number };
    scenes: Array<{
      id: string;
      order: number;
      title: string;
      narrativeGoal?: string;
      narration: string;
      visualPrompt: string;
      durationSec: number;
      motion?: StudioScene['motion'];
      transition?: StudioScene['transition'];
      sfxTag?: string;
      mediaUrl: string;
      mediaKind: 'video' | 'image';
      mediaSource: string;
    }>;
    job: { id: string; status: string; outputUrl?: string; result?: { downloadUrl?: string } };
  }>(
    cfg,
    '/v1/render/produce-auto',
    {
      method: 'POST',
      headers: { 'Idempotency-Key': makeIdempotencyKey('auto') },
      body: JSON.stringify({
        projectId: project.id,
        topic: project.title,
        category: project.category,
        aspectRatio: project.aspect,
        ...directorFinish(project),
        ...directorTeam(project),
        targetDurationSec: project.targetDurationSec || 55,
        subtitleStyle: project.subtitleStyle,
        voiceProvider: project.audio.voiceProvider || 'auto',
        voiceId: project.audio.voiceId,
        preferredAiProvider: project.preferredAiProvider || 'auto',
        musicAudioUrl: project.audio.musicTrackUrl || 'music://dark-pulse',
        musicVolume: project.audio.musicVolume,
        watermarkEnabled: project.watermark.enabled,
        watermarkHandle: project.watermark.handle,
        watermarkPosition: project.watermark.position,
        aiInstruction: project.aiInstruction,
        styleAnchor: project.customStyleAnchor || project.styleAnchorId,
        renderMode: project.renderMode === 'cloud' ? 'cloud' : 'ffmpeg_local',
        fps: 30,
        preset: 'medium',
      }),
    },
    330_000
  );

  if (res.byAgents) {
    return {
      conceptTitle: res.concept.conceptTitle, ctaScreenText: res.concept.ctaScreenText, aiProvider: res.concept.provider,
      voiceProvider: '', voiceAudioUrl: '', voiceTotalDurationSec: 0, scenes: [],
      jobId: res.job.id, status: res.job.status, byAgents: res.byAgents,
    };
  }

  const mappedScenes: StudioScene[] = res.scenes.map((s, idx) => ({
    id: s.id || `sc-auto-${idx + 1}`,
    order: s.order || idx + 1,
    title: s.title,
    narrativeGoal: s.narrativeGoal,
    narration: s.narration,
    visualPrompt: s.visualPrompt,
    smartStockQuery: buildSmartStockQuery(s.visualPrompt),
    videoMotionPrompt: s.visualPrompt,
    durationSec: s.durationSec,
    mediaKind: s.mediaKind,
    mediaUrl: s.mediaUrl,
    mediaSource: s.mediaSource,
    motion: s.motion || 'zoom_in',
    transition: s.transition || 'fade',
    sfxTag: s.sfxTag || 'whoosh',
    overlay: null,
  }));

  return {
    conceptTitle: res.concept.conceptTitle,
    ctaScreenText: res.concept.ctaScreenText,
    aiProvider: res.concept.provider,
    voiceProvider: res.voice.provider,
    voiceAudioUrl: res.voice.audioUrl,
    voiceTotalDurationSec: res.voice.totalDurationSec,
    scenes: mappedScenes,
    jobId: res.job.id,
    status: res.job.status,
    downloadUrl: res.job.outputUrl || res.job.result?.downloadUrl,
  };
}


/* /* -------------------------------------------------------------------------- */
/* Video Remix Pro v2: escenas, audio, ganchos, reencuadre, lotes y memoria   */
/* -------------------------------------------------------------------------- */

export type ReframePreset =
  | 'original'
  | '9:16_blur'
  | '9:16_crop'
  | '1:1_blur'
  | '1:1_crop'
  | '16:9_blur'
  | '16:9_crop';

export interface SourceProbeMetadata {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  hasAudio: boolean;
  audioChannels: number;
  sampleRate: number | null;
  bitrateKbps: number;
  fileSizeBytes: number;
  formatName: string;
}

export interface AudioInterval {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface AudioActivitySummary {
  hasAudio: boolean;
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
  silenceCount: number;
  totalSilenceSec: number;
  speechRatio: number;
  silences: AudioInterval[];
  speechSegments: AudioInterval[];
}

export interface RemixTranscript {
  provider: string;
  model: string;
  language: string;
  text: string;
  hook: string;
  segments: Array<{ start?: number; end?: number; text: string }>;
  transcribedAt: string;
}

export interface RemixSceneItem {
  id: string;
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  frameAssetId: string;
  frameUrl: string;
  visualDescription: string;
  mainAction: string;
  shotType: string;
  cameraMovement: string;
  environment: string;
  mood: string;
  narrativeUtility: string;
  analysisSource: 'ffmpeg_only' | 'ffmpeg_ai';
  highlightScore: number;
  highlightLabel: 'Gancho viral' | 'Alto impacto' | 'Útil' | 'Relleno';
  scoreReasons: string[];
  silenceRatio: number;
  isRecommendedHook: boolean;
}

export interface SourceAnalysisResult {
  sourceAssetId: string;
  sourceUrl: string;
  metadata: SourceProbeMetadata;
  scenes: RemixSceneItem[];
  analysisMode: 'ffmpeg_only' | 'ffmpeg_ai';
  notes: string;
  analyzedAt: string;
  audioSummary: AudioActivitySummary;
  highlights: string[];
  transcript?: RemixTranscript | null;
}

export interface ExtractedRemixClip {
  id: string;
  assetId: string;
  url: string;
  sourceAssetId: string;
  label: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  fileSizeBytes: number;
  reframe: ReframePreset;
  normalizedAudio: boolean;
  speed: number;
  snappedToSilence: boolean;
  provenanceNote: string;
  createdAt: string;
}

export interface RemixSessionSummary {
  sourceAssetId: string;
  sourceUrl: string;
  durationSec: number;
  sceneCount: number;
  clipCount: number;
  hasTranscript: boolean;
  topHighlightScore: number;
  updatedAt: string;
}

export interface RemixSessionManifest {
  version: 2;
  sourceAssetId: string;
  licenseId: string;
  analysis: SourceAnalysisResult | null;
  clips: ExtractedRemixClip[];
  transcript: RemixTranscript | null;
  updatedAt: string;
}

export interface ClipExtractOptions {
  reframe?: ReframePreset;
  normalizeAudio?: boolean;
  speed?: number;
  snapToSilence?: boolean;
  includeAudio?: boolean;
}

export interface ScriptMatchEntry {
  sceneIndex: number;
  sceneText: string;
  recommendedAction: 'reutilizar_fragmento' | 'generar_escena' | 'animar_recurso' | 'auto';
  matchedClipId: string | null;
  matchedClipUrl: string | null;
  matchedSceneId: string | null;
  recommendedRoute: 'video' | 'ai' | 'ai_image' | 'stock' | 'text' | 'auto';
  reason: string;
  gapDescription: string | null;
}

export interface ScriptMatchResult {
  source: 'ai' | 'rules';
  continuityNote: string;
  matches: ScriptMatchEntry[];
  sceneOverrides: Array<{ kind: string; url?: string; prompt?: string; query?: string } | null>;
}

/**
 * Descarga un recurso autenticado del Gateway (imagen, fotograma o vídeo) enviando el token en cabecera.
 * Nunca incrusta el token en la URL. Quien llame debe revocar la URL con URL.revokeObjectURL.
 */
export async function fetchMediaObjectUrl(
  cfg: GatewayConfig,
  urlOrPath: string,
  signal?: AbortSignal,
): Promise<string> {
  const base = normalizeGatewayBaseUrl(cfg.baseUrl);
  const fullUrl = /^https?:\/\//i.test(urlOrPath)
    ? urlOrPath
    : `${base}${urlOrPath.startsWith('/') ? '' : '/'}${urlOrPath}`;
  const baseOrigin = new URL(base).origin;
  const targetOrigin = new URL(fullUrl).origin;
  const headers = new Headers();
  if (targetOrigin === baseOrigin && cfg.token.trim()) {
    headers.set('Authorization', `Bearer ${cfg.token.trim()}`);
  }
  const res = await fetch(fullUrl, { headers, signal, credentials: 'omit' });
  if (!res.ok) {
    throw new Error(`No se pudo cargar el recurso (HTTP ${res.status}).`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export async function listRemixSessions(cfg: GatewayConfig): Promise<RemixSessionSummary[]> {
  const res = await gwFetch<{ ok: boolean; sessions: RemixSessionSummary[] }>(
    cfg,
    '/v1/media/uploads/remixes',
    { method: 'GET' },
    15000,
  );
  return Array.isArray(res.sessions) ? res.sessions : [];
}

export async function loadRemixSession(
  cfg: GatewayConfig,
  assetId: string,
): Promise<RemixSessionManifest> {
  const res = await gwFetch<{ ok: boolean; session: RemixSessionManifest }>(
    cfg,
    `/v1/media/uploads/${encodeURIComponent(assetId)}/remix`,
    { method: 'GET' },
    20000,
  );
  return res.session;
}

export async function analyzeVideoScenes(
  cfg: GatewayConfig,
  assetId: string,
  opts: { threshold?: number; maxScenes?: number; useAi?: boolean; objective?: string } = {},
): Promise<SourceAnalysisResult> {
  const res = await gwFetch<{ ok: boolean; analysis: SourceAnalysisResult }>(
    cfg,
    `/v1/media/uploads/${encodeURIComponent(assetId)}/analyze-scenes`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    },
    120000,
  );
  return res.analysis;
}

export async function transcribeRemixSource(
  cfg: GatewayConfig,
  assetId: string,
): Promise<RemixTranscript> {
  const res = await gwFetch<{ ok: boolean; transcript: RemixTranscript }>(
    cfg,
    `/v1/media/uploads/${encodeURIComponent(assetId)}/transcribe`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    120000,
  );
  return res.transcript;
}

export async function extractRemixClip(
  cfg: GatewayConfig,
  assetId: string,
  opts: { startSec: number; endSec: number; label?: string } & ClipExtractOptions,
): Promise<ExtractedRemixClip> {
  const res = await gwFetch<{ ok: boolean; clip: ExtractedRemixClip }>(
    cfg,
    `/v1/media/uploads/${encodeURIComponent(assetId)}/extract-clip`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    },
    120000,
  );
  return res.clip;
}

export async function extractRemixBatch(
  cfg: GatewayConfig,
  assetId: string,
  opts: {
    ranges: Array<{ startSec: number; endSec: number; label?: string }>;
  } & ClipExtractOptions,
): Promise<ExtractedRemixClip[]> {
  const res = await gwFetch<{ ok: boolean; clips: ExtractedRemixClip[] }>(
    cfg,
    `/v1/media/uploads/${encodeURIComponent(assetId)}/extract-batch`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    },
    180000,
  );
  return Array.isArray(res.clips) ? res.clips : [];
}

export async function autoHighlightRemix(
  cfg: GatewayConfig,
  assetId: string,
  opts: { count?: number } & ClipExtractOptions = {},
): Promise<{
  analysis: SourceAnalysisResult;
  clips: ExtractedRemixClip[];
  sceneOverrides: Array<{ kind: 'video'; url: string }>;
}> {
  return gwFetch(
    cfg,
    `/v1/media/uploads/${encodeURIComponent(assetId)}/auto-highlight`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    },
    180000,
  );
}

export async function matchScriptToRemix(
  cfg: GatewayConfig,
  assetId: string,
  opts: {
    sceneTexts: string[];
    scenes: RemixSceneItem[];
    clips: ExtractedRemixClip[];
    objective?: string;
  },
): Promise<ScriptMatchResult> {
  return gwFetch<{ ok: boolean } & ScriptMatchResult>(
    cfg,
    `/v1/media/uploads/${encodeURIComponent(assetId)}/match-script`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    },
    90000,
  );
}
