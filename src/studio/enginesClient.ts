// Cliente del catalogo modular de motores de video (/v1/engines del Gateway).
// Consultar el catalogo NO consume creditos. Solo `startComparison` crea trabajos de generacion.
import type { BriefScene, VideoBrief } from './videoBrief.ts';
import type { QuotaView } from './directorMode.ts';
import { gwFetch, normalizeGatewayBaseUrl, type GatewayConfig } from './gatewayClient.ts';
import type { InspectionReport } from './teamReport.ts';

export type EngineState = 'verified_generation' | 'connected_no_video' | 'configured' | 'ready_to_connect' | 'researched';
export type EngineGroup = 'conectados_y_probados' | 'preparados_para_conectar' | 'investigados';
export type EngineAvailability = 'free_model' | 'open_source' | 'api_free_quota' | 'commercial';

export interface EngineStatusInfo {
  id: string;
  name: string;
  state: EngineState;
  group: EngineGroup;
  adapter?: string;
  missing: string[];
  reason: string;
  paid: boolean;
}

export interface EngineCatalogItem {
  id: string;
  name: string;
  vendor: string;
  availability: EngineAvailability[];
  kinds: string[];
  specialties: string[];
  tier: 'S' | 'A' | 'B' | 'C' | 'D';
  maxDuration: string;
  resolution: string;
  license: string;
  commercialUse: 'yes' | 'conditional' | 'no' | 'unknown';
  freeAccess: string;
  cost: string;
  notes?: string;
  status: EngineStatusInfo;
}

export interface EngineSummary {
  groups?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface EngineRecommendation {
  engineId: string;
  name: string;
  score: number;
  state: EngineState;
  route?: { via: string; paid: boolean; model?: string };
  reasons: string[];
  warnings: string[];
}

export interface ComparisonRow {
  engineId: string;
  provider: string;
  model?: string;
  jobId?: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | string;
  progress?: number;
  outputUrl?: string;
  qc?: unknown;
  error?: string;
}

export interface ComparisonView {
  comparisonId: string;
  entries: ComparisonRow[];
  note?: string;
}

/** Estados en los que un motor admite enviar trabajos desde el Gateway (adaptador registrado y configurado). */
export function isEngineUsable(state: EngineState): boolean {
  return state === 'configured' || state === 'connected_no_video' || state === 'verified_generation';
}

export const STATE_LABEL: Record<EngineState, string> = {
  verified_generation: 'Probado con vídeo real',
  connected_no_video: 'Conectado (sin vídeo aún)',
  configured: 'Configurado, sin verificar',
  ready_to_connect: 'Preparado: falta configuración',
  researched: 'Investigado: sin adaptador',
};

export const GROUP_LABEL: Record<EngineGroup, string> = {
  conectados_y_probados: 'Conectados y probados',
  preparados_para_conectar: 'Preparados para conectar',
  investigados: 'Investigados',
};

/** Cupos gratuitos que quedan hoy. Solo lee: no gasta nada. */
export async function getQuotas(cfg: GatewayConfig): Promise<QuotaView[]> {
  return (await gwFetch<{ ok: boolean; quotas?: QuotaView[] }>(cfg, '/v1/render/quotas', { method: 'GET' }, 10000)).quotas ?? [];
}

/** Convierte una ruta relativa del Gateway en URL absoluta; deja pasar https. Nunca devuelve otros esquemas. */
export function resolveOutputUrl(cfg: GatewayConfig, url: string | undefined): string | undefined {
  if (!url) return undefined;
  if (/^https:\/\//i.test(url)) return url;
  if (url.startsWith('/v1/')) return `${normalizeGatewayBaseUrl(cfg.baseUrl)}${url}`;
  return undefined;
}

export async function listEngines(cfg: GatewayConfig, opts: { group?: EngineGroup; freeOnly?: boolean } = {}): Promise<EngineCatalogItem[]> {
  const qs = new URLSearchParams();
  if (opts.group) qs.set('group', opts.group);
  if (opts.freeOnly) qs.set('free', '1');
  const q = qs.toString();
  const res = await gwFetch<{ ok: boolean; engines?: EngineCatalogItem[] }>(cfg, `/v1/engines${q ? `?${q}` : ''}`, { method: 'GET' }, 15000);
  return res.engines || [];
}

export interface ProviderMatrixRow {
  id: string; label: string; docs: string; access: string; adapter: 'directo' | 'via_agregador' | 'solo_gpu_propia' | 'sin_adaptador';
  via: string[]; notes: string; spendClass: string; keyPresent: boolean; adapterImplemented: boolean;
  authVerified: boolean; connectionValidated: boolean; generationValidated: boolean; blockedByBudget: boolean;
}
/** Matriz de proveedores de vídeo (solo estados; el Gateway nunca envía claves). */
export async function getProviderMatrix(cfg: GatewayConfig): Promise<{ allowPaid: boolean; providers: ProviderMatrixRow[] }> {
  const res = await gwFetch<{ ok: boolean; budget: { allowPaid: boolean }; providers: ProviderMatrixRow[] }>(cfg, '/v1/engines/providers', { method: 'GET' }, 10000);
  return { allowPaid: Boolean(res.budget?.allowPaid), providers: res.providers || [] };
}

export async function getEngineSummary(cfg: GatewayConfig): Promise<EngineSummary> {
  const res = await gwFetch<{ ok: boolean; summary: EngineSummary }>(cfg, '/v1/engines/summary', { method: 'GET' }, 10000);
  return res.summary;
}

export async function recommendEngines(
  cfg: GatewayConfig,
  body: { kind: string; styles: string[]; budget?: 'free_only' | 'allow_paid'; onlyConnectable?: boolean; limit?: number }
): Promise<EngineRecommendation[]> {
  const res = await gwFetch<{ ok: boolean; recommendations?: EngineRecommendation[] }>(
    cfg,
    '/v1/engines/recommend',
    { method: 'POST', body: JSON.stringify(body) },
    10000
  );
  return res.recommendations || [];
}

/** Chequeo de disponibilidad: el Gateway nunca genera ni consume creditos en esta llamada. */
export async function checkEngine(
  cfg: GatewayConfig,
  engineId: string
): Promise<{ checks: Array<{ provider: string; supported: boolean; ok: boolean; detail: string }>; status: EngineStatusInfo }> {
  return gwFetch(cfg, `/v1/engines/${encodeURIComponent(engineId)}/check`, { method: 'POST', body: JSON.stringify({}) }, 20000);
}

/**
 * Misma escena en varios motores. CREA TRABAJOS DE GENERACION (descuenta creditos del Gateway por motor).
 * `idempotencyKey` debe ser el mismo en los reintentos de la misma intencion del usuario.
 */
export async function startComparison(
  cfg: GatewayConfig,
  body: { engineIds: string[]; prompt: string; aspectRatio?: string; durationSec?: number; negativePrompt?: string; imageUrl?: string },
  idempotencyKey: string
): Promise<{ comparisonId: string; entries: ComparisonRow[]; creditsRemaining?: number }> {
  return gwFetch(
    cfg,
    '/v1/engines/compare',
    { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body) },
    40000
  );
}

export async function getComparison(cfg: GatewayConfig, comparisonId: string): Promise<ComparisonView> {
  return gwFetch(cfg, `/v1/engines/compare/${encodeURIComponent(comparisonId)}`, { method: 'GET' }, 20000);
}

export function isTerminalStatus(s: string): boolean {
  return s === 'completed' || s === 'failed' || s === 'cancelled';
}

/**
 * Descarga un clip del Gateway enviando el token en la cabecera (un <video src> no puede) y devuelve una URL temporal
 * del navegador (blob:). El token NUNCA se pone en una URL. Quien la use debe llamar a URL.revokeObjectURL.
 * Solo se envia el token si la URL pertenece al propio Gateway; las URL https externas se piden sin credenciales.
 */
export async function fetchVideoObjectUrl(cfg: GatewayConfig, absoluteUrl: string, signal?: AbortSignal): Promise<string> {
  const base = new URL(normalizeGatewayBaseUrl(cfg.baseUrl));
  const target = new URL(absoluteUrl);
  const headers = new Headers();
  if (target.origin === base.origin && cfg.token.trim()) headers.set('Authorization', `Bearer ${cfg.token.trim()}`);
  const res = await fetch(target.toString(), { headers, signal, credentials: 'omit' });
  if (!res.ok) throw new Error(`No se pudo descargar el clip (HTTP ${res.status}).`);
  const blob = await res.blob();
  if (!/^video\//i.test(blob.type) && !/octet-stream/i.test(blob.type)) throw new Error('El archivo recibido no es un vídeo.');
  return URL.createObjectURL(blob);
}

/** Línea de tiempo OpenTimelineIO (.otio) de una producción local: para seguir editando en DaVinci Resolve u otro editor. */
export async function fetchTimelineObjectUrl(cfg: GatewayConfig, jobId: string, signal?: AbortSignal): Promise<string> {
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(jobId)) throw new Error('Identificador de producción no válido.');
  const base = normalizeGatewayBaseUrl(cfg.baseUrl);
  const headers = new Headers();
  if (cfg.token.trim()) headers.set('Authorization', `Bearer ${cfg.token.trim()}`);
  const res = await fetch(`${base}/v1/render/jobs/${encodeURIComponent(jobId)}/timeline.otio`, { headers, signal, credentials: 'omit' });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(j.error || `No se pudo exportar la línea de tiempo (HTTP ${res.status}).`);
  }
  return URL.createObjectURL(new Blob([await res.text()], { type: 'application/json' }));
}

export interface SingleJobView {
  id: string;
  status: string;
  progress?: number;
  outputUrl?: string;
  error?: string;
  qc?: unknown;
  logs?: string[];
  /** Resultado de produccion local: de donde salio cada escena y los creditos de autoria. */
  result?: ProduceLocalJobResult;
}

export interface SceneSourceReport {
  scene: number;
  requested: 'text' | 'image' | 'video' | 'stock' | 'ai' | 'ai_image' | 'stickman' | 'auto';
  used: 'text' | 'image' | 'video' | 'stock_video' | 'stock_photo' | 'ai' | 'ai_image' | 'animation';
  fallbackReason?: string;
  credit?: string;
  /** Modo automático: pasos probados en orden. */
  attempts?: Array<{ step: 'ai_video' | 'ai_image' | 'stock' | 'stickman' | 'text'; ok: boolean; reason?: string }>;
}

export interface ProduceLocalCapabilities {
  aiVideo: { available: boolean; engines: Array<{ id: string; name: string; via?: string }>; note?: string };
  aiImage: { available: boolean; provider: string | null; remainingToday: number; dailyLimit: number; note?: string };
  stock: { available: boolean; note?: string };
  /** Stickman Video Director instalado en el PC del Gateway (animación de palitos). */
  stickman?: { available: boolean; note?: string };
  ladder: Array<'ai_video' | 'ai_image' | 'stock' | 'text'>;
}

export async function getProduceLocalCapabilities(cfg: GatewayConfig): Promise<ProduceLocalCapabilities> {
  const res = await gwFetch<{ capabilities: ProduceLocalCapabilities }>(cfg, '/v1/render/produce-local/capabilities', {}, 15000);
  return res.capabilities;
}

export interface ProduceLocalJobResult {
  aiUsed?: boolean;
  aiImageUsed?: boolean;
  sceneSources?: SceneSourceReport[];
  attributions?: Array<{ scene: number; credit: string }>;
  /** Música de fondo usada: real (Openverse, con su crédito), sintética, la tuya o ninguna. */
  music?: { source: 'none' | 'user' | 'library' | 'synthetic'; credit?: string };
  /** Personaje dibujado bajo los subtítulos (o por qué no salió). */
  character?: { requestedId?: string; usedId?: string; usedName?: string; scenes?: number[]; note?: string };
}

/** Envia UN trabajo de video al motor indicado (sin sustitucion silenciosa: el Gateway usa ese proveedor o falla). */
export async function submitSingleVideo(
  cfg: GatewayConfig,
  body: { provider: string; model: string; prompt: string; aspectRatio: string; durationSec: number; imageUrl?: string; sourceRemixAssetId?: string; useRemixClips?: boolean; remixOverrides?: Array<Record<string, unknown>> },
  idempotencyKey: string
): Promise<SingleJobView> {
  const res = await gwFetch<{ job: SingleJobView }>(
    cfg,
    '/v1/render/video',
    { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ ...body, duration: body.durationSec }) },
    40000
  );
  return res.job;
}

export async function getSingleJob(cfg: GatewayConfig, jobId: string): Promise<SingleJobView> {
  const res = await gwFetch<{ job: SingleJobView & { result?: { qc?: unknown } & ProduceLocalJobResult } }>(
    cfg,
    `/v1/render/jobs/${encodeURIComponent(jobId)}`,
    { method: 'GET' },
    15000
  );
  const j = res.job;
  return {
    id: j.id,
    status: j.status,
    progress: j.progress,
    outputUrl: j.outputUrl,
    error: j.error,
    logs: j.logs,
    qc: j.result?.qc,
    result: j.result ? { aiUsed: j.result.aiUsed, sceneSources: j.result.sceneSources, attributions: j.result.attributions, music: j.result.music, character: j.result.character } : undefined,
  };
}

export interface ProduceLocalBody {
  title?: string;
  script: string;
  aspectRatio: '9:16' | '16:9';
  subtitleStyle: 'hormozi' | 'minimalist' | 'gaming' | 'cinema';
  visualMood: 'auto' | 'neon_cyber' | 'cinematic' | 'warm_film' | 'dark_moody';
  voiceProvider: 'none' | 'auto' | 'edge_tts' | 'local_windows' | 'gemini' | 'openai' | 'elevenlabs';
  music: 'none' | 'auto';
  ctaText?: string;
  watermarkHandle?: string;
  /** Una entrada por escena (text | image | video con archivo ya subido | stock | ai). */
  sceneMedia?: Array<{ kind: 'text' | 'image' | 'video' | 'stock' | 'ai' | 'ai_image' | 'stickman' | 'auto'; url?: string; query?: string; queries?: string[]; cast?: Array<{ id: string; look: string }>; prompt?: string; generated?: boolean } | null>;
  /** Personaje (PNG del catálogo del Gateway) dibujado bajo los subtítulos. Sin clave = sin personaje. */
  character?: { id: string; mode: 'auto' | 'pause_side' | 'walk_across' | 'none' };
  /** Agentes IA (Modo IA): voz elegida, pista de música, ajustes por escena y mezcla de audio. Solo se envían con «Usar Director y Productor IA»; nunca tocan visualMood. */
  voiceId?: string;
  musicMood?: string;
  musicVolume?: number;
  voiceRate?: number;
  sceneStyle?: AgentSceneStyle[];
  audioMix?: { loudnessTarget: number; musicDuckDb: number };
  /** Elegir los clips mirándolos y revisar las escenas antes de montar, sin el acabado vertical (horizontal). */
  sceneReview?: boolean;
  /** «Acabado profesional para redes» (solo 9:16). Ausente = acabado de siempre. */
  finishPreset?: 'social_pro';
}

export interface PlanScene {
  index: number;
  text: string;
  durationSec: number;
}

/** Vista previa del plan de escenas (no cobra ni crea trabajos). */
export async function previewScenePlan(cfg: GatewayConfig, script: string, visualMood: string): Promise<{ scenes: PlanScene[]; totalDurationSec: number; pendingRewrite?: boolean }> {
  const res = await gwFetch<{ ok: boolean; plan: { scenes: PlanScene[]; totalDurationSec: number }; script?: { pendingRewrite?: boolean } }>(
    cfg,
    '/v1/render/produce-local/plan',
    { method: 'POST', body: JSON.stringify({ script, visualMood }) },
    10000
  );
  return { scenes: res.plan.scenes.map((x) => ({ index: x.index, text: x.text, durationSec: x.durationSec })), totalDurationSec: res.plan.totalDurationSec, ...(res.script?.pendingRewrite ? { pendingRewrite: true } : {}) };
}

/** Reescribe un guion con instrucciones en narración natural (solo a petición; 0 créditos). 422 script_has_instructions si no se puede. */
export async function polishScript(cfg: GatewayConfig, req: { script: string; targetSec?: number; finishPreset?: 'social_pro'; /** Vídeo fuente de Video Remix cuyos clips/escenas el Director puede usar opcionalmente. */ sourceRemixAssetId?: string; /** false = ignorar clips guardados de Remix. */ useRemixClips?: boolean }): Promise<{ narration: string; source: 'clean' | 'ai' | 'rules'; changed: boolean; removed: string[] }> {
  const res = await gwFetch<{ ok: boolean; narration: string; source: 'clean' | 'ai' | 'rules'; changed: boolean; removed: string[] }>(
    cfg,
    '/v1/agents/polish-script',
    { method: 'POST', body: JSON.stringify(req) },
    40000
  );
  return { narration: res.narration, source: res.source, changed: res.changed, removed: res.removed ?? [] };
}

export interface ProduceLocalResult {
  job: SingleJobView;
  scenes: number;
  totalDurationSec: number;
}

/** Produccion local sin IA (guion -> escenas -> subtitulos -> exportacion FFmpeg). Consume 1 vez el coste de generacion del plan. */
export async function submitProduceLocal(cfg: GatewayConfig, body: ProduceLocalBody, idempotencyKey: string): Promise<ProduceLocalResult> {
  const res = await gwFetch<{ job: SingleJobView; plan?: { scenes?: unknown[]; totalDurationSec?: number } }>(
    cfg,
    '/v1/render/produce-local',
    { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body) },
    40000
  );
  return { job: res.job, scenes: res.plan?.scenes?.length ?? 0, totalDurationSec: res.plan?.totalDurationSec ?? 0 };
}


export interface GenerativeSceneView { index: number; file: string; text: string; visual: string; needsReview: boolean; durationSec: number; frames: number }
export interface GenerativePackResult { scenes: GenerativeSceneView[]; notebook: unknown; note?: string }
export interface GenerativeImportResult { clips: Array<{ scene: number; url: string; seconds: number; sizeBytes: number }>; missing: number[]; ignored: string[] }

/** Prompts visuales (en inglés) y cuaderno de Kaggle para las escenas del guion. No cobra. */
export async function getGenerativePack(cfg: GatewayConfig, body: { script: string; aspectRatio: string; visualMood: string; prompts?: Array<string | null> }): Promise<GenerativePackResult> {
  return gwFetch<GenerativePackResult & { ok: boolean }>(cfg, '/v1/render/generative/pack', { method: 'POST', body: JSON.stringify(body) }, 20000);
}

/** Envía el .zip de clips generados (clip_NN.mp4) al Gateway, que los acaba y devuelve sus URLs. */
export async function importGenerativeClips(cfg: GatewayConfig, body: { script: string; aspectRatio: string; visualMood: string; zipBase64: string }): Promise<GenerativeImportResult> {
  return gwFetch<GenerativeImportResult & { ok: boolean }>(cfg, '/v1/render/generative/import', { method: 'POST', body: JSON.stringify(body) }, 300000);
}

// ── Vía fácil: director de producción ─────────────────────────────────────────────────────────────────────────────
export interface DirectorPurpose { id: string; label: string; hint: string; defaultPlatform: 'vertical' | 'horizontal'; example: string; cta: string }
export interface DirectorPlatform { id: 'vertical' | 'horizontal'; label: string; aspect: '9:16' | '16:9'; hint: string }
export interface DirectorPresets { purposes: DirectorPurpose[]; platforms: DirectorPlatform[]; maxAttempts: number }
export interface AgentNoteView { agent: 'guionista' | 'director' | 'productor' | 'calidad'; text: string }
export interface DirectorBriefView { /** Duración estimada de cada escena (s), en el mismo orden que sceneTexts. */ sceneDurations?: number[]; sceneTexts?: string[]; scenes: number; totalDurationSec: number; aspectRatio: '9:16' | '16:9'; routes: string[]; agents: AgentNoteView[]; upgrades: string[] }
export interface DirectorRun extends DirectorBriefView {
  sceneTexts?: string[]; jobId: string; attempt: number; maxAttempts: number; strategy: string;
  /** Quién decidió: IA o reglas (Director y Productor). */ agentsRun?: { director: 'ai' | 'rules'; producer: 'ai' | 'rules' };
  /** Reintento dirigido (solo corrige lo que halló el Inspector). */ targeted?: boolean }
/** «Con instrucciones»: separa lo que se dice, lo que se ve y los ajustes. No crea nada ni cobra créditos. */
export async function interpretBrief(cfg: GatewayConfig, text: string, purpose?: string): Promise<VideoBrief> {
  const res = await gwFetch<{ ok: boolean; brief: VideoBrief }>(cfg, '/v1/director/interpret', { method: 'POST', body: JSON.stringify({ text, ...(purpose ? { purpose } : {}) }) }, 75000);
  return res.brief;
}
export type VoiceChoiceView = 'auto' | 'femenina' | 'masculina';
export type SubtitleChoiceView = 'auto' | 'hormozi' | 'minimalist' | 'gaming' | 'cinema';
export interface DirectorRequest { /** Planificar con las fórmulas ✓ del Radar. */ useRadarFormulas?: boolean; /** Personaje elegido (ver CharacterPicker). */ character?: { id: string; mode: 'auto' | 'pause_side' | 'walk_across' | 'none' }; /** «stickman»: todo el vídeo como animación de palitos (si está instalado). */ visualStyle?: 'auto' | 'stickman'; text: string; purpose: string; platform: 'vertical' | 'horizontal'; handle?: string; cta?: string; voice?: VoiceChoiceView; subtitleStyle?: SubtitleChoiceView; variants?: number[]; /** USD totales para vídeo IA de pago (solo si el Gateway lo permite). */ videoBudgetUsd?: number; /** Ajustes por escena: null = «el Director decide»; un valor sustituye la fuente de esa escena. */ sceneOverrides?: Array<{ kind: string; url?: string; query?: string; prompt?: string; generated?: boolean; variant?: number } | null>; /** Agentes IA activados (preferencia compartida). */ useAgents?: boolean; /** «Acabado profesional para redes» (solo vertical). Ausente = acabado de siempre. */ finishPreset?: 'social_pro'; /** «Con instrucciones»: qué se dice y qué se ve en cada escena. */ briefScenes?: BriefScene[] }
export interface DirectorHealthItem { id: string; label: string; status: 'ok' | 'warn' | 'off'; detail: string; howTo?: string }
export interface DirectorHealth { items: DirectorHealthItem[]; routes: string[]; summary: string }
export interface DirectorScript { text: string; source: 'ia' | 'plantilla'; note: string; durationSec?: number }

export async function getDirectorPresets(cfg: GatewayConfig): Promise<DirectorPresets> {
  return gwFetch<DirectorPresets & { ok: boolean }>(cfg, '/v1/director/presets', { method: 'GET' }, 10000);
}
export async function directorBrief(cfg: GatewayConfig, req: DirectorRequest): Promise<DirectorBriefView> {
  return gwFetch<DirectorBriefView & { ok: boolean }>(cfg, '/v1/director/brief', { method: 'POST', body: JSON.stringify(req) }, 15000);
}
export async function directorProduce(cfg: GatewayConfig, req: DirectorRequest): Promise<DirectorRun> {
  return gwFetch<DirectorRun & { ok: boolean }>(cfg, '/v1/director/produce', { method: 'POST', body: JSON.stringify(req) }, req.briefScenes ? 70000 : 40000);
}
/** Reintento con ruta más segura. Reenvía lo pedido y el intento para que funcione aunque el Gateway se haya reiniciado. */
export async function directorRetry(cfg: GatewayConfig, jobId: string, input?: DirectorRequest, attempt?: number): Promise<DirectorRun> {
  return gwFetch<DirectorRun & { ok: boolean }>(cfg, '/v1/director/retry', { method: 'POST', body: JSON.stringify({ jobId, input, attempt }) }, 40000);
}

export interface PostSuggestionView { caption: string; hook: string; question: string; shareLine: string; hashtags: string[]; fiction: boolean; source: 'ia' | 'reglas' }
/** Texto para publicar el vídeo terminado (0 créditos; se guarda en el trabajo y se devuelve guardado). */
export async function postForJob(cfg: GatewayConfig, jobId: string): Promise<PostSuggestionView> {
  const res = await gwFetch<{ ok: boolean; publish: PostSuggestionView }>(cfg, `/v1/agents/publish/${encodeURIComponent(jobId)}`, { method: 'POST', body: JSON.stringify({}) }, 40000);
  return res.publish;
}

/** Inspector de vídeo (0 créditos): nota técnica y, si hay IA con visión, fotogramas. 404/409 si el trabajo no es suyo o aún no terminó. */
export async function inspectJob(cfg: GatewayConfig, jobId: string): Promise<InspectionReport> {
  const res = await gwFetch<{ ok: boolean; inspection: InspectionReport }>(cfg, `/v1/agents/inspect/${encodeURIComponent(jobId)}`, { method: 'POST', body: JSON.stringify({}) }, 90000);
  return res.inspection;
}

export async function getDirectorHealth(cfg: GatewayConfig): Promise<DirectorHealth> {
  return gwFetch<DirectorHealth & { ok: boolean }>(cfg, '/v1/director/health', { method: 'GET' }, 15000);
}
/** Guion a partir de una idea (IA de texto gratuita si está conectada; si no, una plantilla etiquetada). */
export async function directorScript(cfg: GatewayConfig, idea: string, purpose: string, durationSec?: number, opts?: { useRadarFormulas?: boolean }): Promise<DirectorScript> {
  // useRadarFormulas: el Gateway añade las fórmulas virales ✓ del Radar v9 de esta licencia al prompt del guion.
  return gwFetch<DirectorScript & { ok: boolean }>(cfg, '/v1/director/script', { method: 'POST', body: JSON.stringify({ idea, purpose, ...(durationSec ? { durationSec } : {}), ...(opts?.useRadarFormulas ? { useRadarFormulas: true } : {}) }) }, 60000);
}
/** El Gateway respondió que lo pegado son instrucciones (no texto para leer). Devuelve la idea y la duración detectadas. */
export function instructionsHint(e: unknown): { idea: string; durationSec?: number; message: string } | null {
  const b = (e as { body?: Record<string, unknown> } | null)?.body;
  if (!b || b.code !== 'LOOKS_LIKE_INSTRUCTIONS') return null;
  const sec = Number(b.targetDurationSec);
  return { idea: String(b.idea || '').slice(0, 300), ...(sec > 0 ? { durationSec: sec } : {}), message: String(b.error || 'Eso parecen instrucciones, no el texto a decir.') };
}

// ---------------------------------------------------------------------------
// Inventario único (/v1/inventory): lo mismo que muestran la extensión y el userscript.
// ---------------------------------------------------------------------------
export type InventoryState = 'activo' | 'disponible' | 'configurado' | 'bloqueado_gasto' | 'falta_configurar' | 'apagado' | 'no_instalado' | 'sin_adaptador';
export interface InventoryItem {
  id: string;
  name: string;
  where: 'pc' | 'api' | 'web';
  modules: string[];
  spend: 'gratis' | 'cupo_gratis' | 'pago';
  state: InventoryState;
  keys?: number;
  env?: string[];
  unguardedSpend?: boolean;
  detail: string;
}
export interface InventoryResponse {
  generatedAt: string;
  groups: Array<{ id: string; title: string; items: InventoryItem[] }>;
  totals: Record<InventoryState, number>;
  budget: { allowPaid: boolean; fallback: boolean };
  labels: { state: Record<InventoryState, string>; spend: Record<string, string>; where: Record<string, string>; note: string };
}

export async function getInventory(cfg: GatewayConfig): Promise<InventoryResponse> {
  return gwFetch<InventoryResponse & { ok: boolean }>(cfg, '/v1/inventory', { method: 'GET' }, 10000);
}

// ── Catálogo de personajes (PNG que el Gateway dibuja en el vídeo) ────────────────────────────────────────────────
export interface CharacterCatalogItem { id: string; name: string; mode?: 'auto' | 'pause_side' | 'walk_across' | 'none' }
export async function listCharacters(cfg: GatewayConfig): Promise<CharacterCatalogItem[]> {
  const res = await gwFetch<{ ok: boolean; characters?: Array<{ id?: unknown; name?: unknown; mode?: unknown }> }>(cfg, '/api/characters', { method: 'GET' }, 10000);
  return (res.characters ?? [])
    .filter((c) => typeof c.id === 'string' && c.id)
    .map((c) => ({ id: String(c.id), name: String(c.name || c.id), mode: c.mode as CharacterCatalogItem['mode'] }));
}
export async function uploadCharacter(cfg: GatewayConfig, body: { name: string; fileName: string; dataUrl: string; mode?: string }): Promise<CharacterCatalogItem> {
  const res = await gwFetch<{ ok: boolean; character: { id: string; name?: string; mode?: CharacterCatalogItem['mode'] } }>(cfg, '/api/characters', { method: 'POST', body: JSON.stringify(body) }, 30000);
  return { id: res.character.id, name: res.character.name || body.name, mode: res.character.mode };
}
/** URL de la miniatura de un personaje (el Gateway sirve solo PNG del catálogo). */
export function characterImageUrl(cfg: GatewayConfig, id: string): string {
  return `${normalizeGatewayBaseUrl(cfg.baseUrl)}/api/characters/${encodeURIComponent(id)}/image`;
}

// ── Agentes IA en el Modo IA: sugerencias del Director y mezcla del Productor (0 créditos; solo cupo de IA) ─────────────
export interface AgentSceneStyle { transition?: 'cut' | 'whip' | 'zoom' | 'fade'; motion?: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static'; sfx?: 'boom' | 'whoosh' | 'pop' | 'riser' | 'none'; characterBeat?: 'none' | 'enter' | 'pause_side' | 'walk_across' }
export interface AgentsMix {
  voiceProvider?: string; voiceId?: string; voiceRate?: number; subtitleStyle?: string; music?: string; musicVolume?: number;
  sfxByScene: Array<AgentSceneStyle['sfx']>; audioMix: { loudnessTarget: number; musicDuckDb: number }; source: 'ai' | 'rules';
}
export type AgentsSceneMedia = NonNullable<ProduceLocalBody['sceneMedia']>[number];
export interface AgentsPlanRequest {
  script: string; visualMood?: string; aspectRatio?: string; sceneMedia?: AgentsSceneMedia[];
  locked?: { voiceProvider?: string; voiceId?: string; subtitleStyle?: string; music?: string };
  character?: boolean; useRadarFormulas?: boolean;
  /** Idea visual de la persona: la lee el Director, nunca se narra. */ direction?: string;
}
export interface AgentsPlanResponse {
  ok: true; planId: string; sceneMedia: NonNullable<AgentsSceneMedia>[]; sceneStyle: AgentSceneStyle[]; mix: AgentsMix;
  agentsRun: { director: 'ai' | 'rules'; producer: 'ai' | 'rules' }; suggested: boolean[];
}

/** Pide al Director y al Productor IA que sugieran escenas y mezcla. Si falla, el Modo IA sigue como siempre. */
export async function agentsPlan(cfg: GatewayConfig, req: AgentsPlanRequest): Promise<AgentsPlanResponse> {
  return gwFetch<AgentsPlanResponse>(cfg, '/v1/agents/plan', { method: 'POST', body: JSON.stringify(req) }, 30000);
}


export interface SystemCheckItemView { id: string; status: 'ok' | 'warn' | 'fail'; detail: string; fix?: string }
export interface SystemCheckView { items: SystemCheckItemView[]; summary: string; source: 'ai' | 'rules'; checkedAt?: string }

/** «Estado del equipo» (0 créditos). `refresh` salta la caché de 60 s del Gateway. */
export async function getSystemCheck(cfg: GatewayConfig, refresh = false): Promise<SystemCheckView> {
  return gwFetch<SystemCheckView & { ok: boolean }>(cfg, `/v1/agents/system-check${refresh ? '?refresh=1' : ''}`, { method: 'GET' }, 45000);
}
