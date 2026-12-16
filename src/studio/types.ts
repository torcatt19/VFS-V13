export type AspectRatio = '9:16' | '16:9';

export type EditorMode = 'simple' | 'pro';

export type StudioStep = 1 | 2 | 3 | 4 | 5;

export type CategoryId =
  | 'storytelling'
  | 'tops_datos'
  | 'anime_gaming'
  | 'terror_misterio'
  | 'negocios_finanzas'
  | 'noticias'
  | 'tutoriales'
  | 'humor_reacciones';

export type SubtitleStyleId = 'hormozi' | 'minimalist' | 'gaming' | 'cinema';

export type MotionPreset = 'zoom_in' | 'zoom_out' | 'pan_right' | 'static';

export type MediaTabId = 'video_ai' | 'ai_fal' | 'stock_m3' | 'gifs_giphy' | 'audio_sfx' | 'upload_local';

export type RenderMode = 'auto' | 'cloud' | 'ffmpeg_local';

export type ScriptSource = 'm2' | 'manual_edited' | 'none';

export type VideoGenerationProvider =
  | 'auto'
  | 'json2video'
  | 'apiframe'
  | 'replicate'
  | 'huggingface'
  | 'ffmpeg_local'
  // Motores registrados dinámicamente por el Gateway (agregadores del catálogo y adaptadores directos).
  | (string & {});
export type VideoCameraMotion =
  | 'zoom_in'
  | 'zoom_out'
  | 'pan_right'
  | 'pan_left'
  | 'dolly_forward'
  | 'orbit'
  | 'static';
export type VideoTransitionStyle = 'fade' | 'slide' | 'zoom' | 'wipe' | 'circle' | 'none';
export type VideoVisualMood = 'cinematic' | 'neon_cyber' | 'warm_film' | 'dark_moody' | 'clean_bright';
export type VideoQualityPreset = 'low' | 'medium' | 'high';

export interface VideoGenerationParams {
  /** Aprobación de gasto que la persona confirmó en la ventana de coste (el Gateway la exige para motores de pago). */
  costApproval?: { provider: string; maxUsd: number };
  provider?: VideoGenerationProvider;
  model: string;
  prompt: string;
  negativePrompt?: string;
  durationSec: number;
  imageUrl?: string;
  quality?: VideoQualityPreset;
  fps?: number;
  transition?: VideoTransitionStyle;
  cameraMotion?: VideoCameraMotion;
  visualMood?: VideoVisualMood;
  textStyle?: SubtitleStyleId | 'none';
  showTextOverlay?: boolean;
}

export interface SceneOverlay {
  id: string;
  label: string;
  url: string;
  position: 'top_right' | 'top_left' | 'bottom_right' | 'center';
  startOffsetSec: number;
  durationSec: number;
}

export interface StudioScene {
  id: string;
  order: number;
  title: string;
  /** Narrative role of this scene inside the video arc (hook, conflict, proof, CTA). */
  narrativeGoal?: string;
  /** Spoken voiceover & on-screen subtitle text (NEVER internal AI instructions). */
  narration: string;
  /** Visual description used for M3 Smart Stock search or scene visual matching. */
  visualPrompt: string;
  /** Smart English visual keywords for M3 stock discovery. */
  smartStockQuery?: string;
  /** Camera / subject movement prompt for original AI video clip generation (JSON2Video v2). */
  videoMotionPrompt?: string;
  durationSec: number;
  mediaKind: 'image' | 'video';
  mediaUrl: string;
  mediaSource: string;
  motion: MotionPreset;
  transition?: 'cut' | 'whip' | 'zoom' | 'fade';
  sfxTag?: string;
  overlay?: SceneOverlay | null;
}

export interface WatermarkConfig {
  enabled: boolean;
  handle: string;
  position: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';
  opacity: number;
}

export interface VoiceWordTiming {
  w: string;
  start: number;
  end: number;
}

export interface AudioConfig {
  voiceId: string;
  voiceLabel: string;
  voiceProvider?: string;
  /** Gateway-persisted audio path (/v1/media/uploads/tts_*.mp3) forwarded to FFmpeg/Shotstack export. */
  voiceAudioUrl?: string;
  /** Browser-playable audio URI (data:audio/... or blob:) synced with live preview player. */
  voicePreviewUrl?: string;
  voiceDurationSec?: number;
  voiceWords?: VoiceWordTiming[];
  musicTrackTitle: string;
  musicTrackUrl: string;
  voiceVolume: number;
  musicVolume: number;
  autoSfxOnCuts: boolean;
}

export interface ViralSkeletonSummary {
  formatName: string;
  hookType: string;
  hookVerbalPattern: string;
  hookVisualPattern: string;
  estimatedCutPaceSec: number;
  whyItWorks: string;
  reusableFormula: string;
  retentionBeats: Array<{
    phase: string;
    timeRange: string;
    purpose: string;
    editorDirection: string;
  }>;
  suggestedIdeas: string[];
}

export interface RadarAnalysis {
  url: string;
  kind: 'video' | 'channel';
  title: string;
  author: string;
  /** Unlimited duration — M1 never truncates source videos. */
  sourceDurationSec: number;
  hookFormula: string;
  avgCutSec: number;
  transcriptExcerpt?: string;
  viralSkeleton?: ViralSkeletonSummary | null;
  suggestedAngles: string[];
  peakMoments: Array<{ startSec: number; endSec: number; reason: string }>;
}

export interface VideoModelSpec {
  id: string;
  provider: string;
  label: string;
  mode: 'text_to_video' | 'image_to_video';
  supportedDurationsSec: number[];
  supportedAspectRatios: Array<'9:16' | '16:9' | '1:1'>;
  requiresImageUrl: boolean;
  notes: string;
  available?: boolean;
  /** Clase de gasto según el Gateway: gratis, cupo gratis, de pago o de pago bloqueado (presupuesto 0 USD). */
  spend?: 'gratis' | 'cupo_gratis' | 'pago' | 'pago_bloqueado';
  /** Techo estimado en USD para su duración más corta (0 si es gratis). */
  estimatedCostUsd?: number;
}

export interface ActiveStudioJob {
  id: string;
  kind: 'image_generation' | 'video_generation' | 'composition_export' | 'ingest';
  provider: string;
  model?: string;
  sceneId?: string;
  label: string;
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  queuePosition?: number;
  logs?: string[];
  outputUrl?: string;
  error?: string;
  updatedAt: string;
}

export interface StudioProject {
  id: string;
  title: string;
  category: CategoryId;
  aspect: AspectRatio;
  /** Fixed visual style anchor injected into every AI image/video generation for scene coherence. */
  styleAnchorId: string;
  customStyleAnchor: string;
  /** Internal prompt/instructions for M2 AI ONLY — never printed on screen. */
  aiInstruction: string;
  /** Creative pipeline variables for M2 generation */
  targetDurationSec?: number;
  scriptTone?: string;
  hookIntensity?: 'soft' | 'medium' | 'extreme';
  pacing?: 'slow' | 'balanced' | 'fast';
  preferredAiProvider?: string;
  /** Final on-screen CTA text — completely separated from aiInstruction. */
  ctaScreenText: string;
  scriptSource: ScriptSource;
  subtitleStyle: SubtitleStyleId;
  watermark: WatermarkConfig;
  audio: AudioConfig;
  renderMode: RenderMode;
  radar: RadarAnalysis | null;
  scenes: StudioScene[];
}

export interface MediaAsset {
  id: string;
  kind: 'image' | 'video' | 'gif' | 'audio';
  title: string;
  url: string;
  previewUrl: string;
  source: string;
  durationSec?: number;
}

export interface EngineStatusMap {
  online: boolean;
  checkedAt: string | null;
  contractVersion?: string;
  persistenceEnabled?: boolean;
  resolvedBaseUrl?: string;
  authOk?: boolean;
  authError?: string | null;
  connectionError?: string | null;
  plan?: string;
  creditsRemaining?: number;
  poolsSummary?: Record<
    string,
    { totalKeys: number; availableKeys: number; circuitState: 'CLOSED' | 'OPEN' | 'HALF_OPEN' }
  >;
  m1: { ok: boolean; label: string };
  m2: { ok: boolean; label: string; activeProviders: string[] };
  m3: { ok: boolean; label: string; activeProviders: string[] };
  m4: {
    ok: boolean;
    label: string;
    cloudReady: boolean;
    ffmpegReady: boolean;
    falVideoReady: boolean;
    ttsReady: boolean;
    activeVideoProviders?: string[];
  };
}

export interface ValidationIssue {
  code: string;
  field: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  totalDurationSec: number;
  maxDurationSec: number;
  issues: ValidationIssue[];
}

export interface CopilotMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  appliedSummary?: string;
}

export type CopilotQuickActionId =
  | 'shorten_intro'
  | 'faster_pace'
  | 'change_style'
  | 'stronger_hook'
  | 'add_sfx_cuts';
