// Catalogo modular de generadores de VIDEO (no de montaje, subtitulos ni postproduccion).
// Cada entrada describe un generador investigado; el ADAPTADOR (si existe) es otra cosa y vive en ./adapters.
// Regla de honestidad del catalogo: un dato que no se pudo comprobar en la fuente se lista en `unverified`
// y NUNCA se rellena de memoria. La calidad (`tier`) es una estimacion editorial, no una medicion de VFS.

/** Como puede obtenerse el motor (un mismo modelo puede tener varias vias). */
export type Availability = 'free_model' | 'open_source' | 'api_free_quota' | 'commercial';

export type GenKind = 't2v' | 'i2v' | 'v2v' | 'r2v' | 'talking' | 'multishot';

export type Specialty =
  | 'cinematic'
  | 'realistic'
  | 'anime_cartoon'
  | 'animation_2d_3d'
  | 'fantasy_scifi'
  | 'horror'
  | 'documentary_historical'
  | 'advertising_product'
  | 'complex_motion'
  | 'humans_faces'
  | 'animals_nature'
  | 'vehicles'
  | 'environments'
  | 'long_multiscene'
  | 'characters_creatures'
  | 'talking_avatar'
  | 'experimental';

/** Estimacion editorial. S = referencia del mercado segun fuentes; D = obsoleto / solo investigacion. */
export type QualityTier = 'S' | 'A' | 'B' | 'C' | 'D';

export type Maturity = 'production' | 'stable' | 'experimental' | 'legacy' | 'discontinued' | 'unknown';

/** Via por la que VFS podria hablar con el motor. */
export type RouteVia =
  | 'self_host'
  | 'comfyui'
  | 'remote_gpu'
  | 'openrouter'
  | 'fal'
  | 'replicate'
  | 'wavespeed'
  | 'openai_compat'
  | 'official_api'
  | 'hf_inference'
  | 'apiframe'
  // Spaces oficiales de Hugging Face en ZeroGPU (gratis con cuota diaria; adapters/hf-space.ts)
  | 'hf_space'
  // Stickman Video Director en tu PC (adapters/stickman.ts)
  | 'stickman'
  // Adaptadores directos (adapters/direct.ts)
  | 'kling'
  | 'runway'
  | 'luma'
  | 'google_veo'
  | 'minimax'
  | 'pixverse'
  | 'vidu'
  | 'krea';

export interface EngineRoute {
  via: RouteVia;
  /** Id del modelo en esa via. Solo es "verificado" si aparece literalmente en la fuente consultada. */
  modelId?: string;
  modelIdVerified: boolean;
  /** Si la via cobra por uso (el Gateway nunca la activa por defecto). */
  paid: boolean;
  note?: string;
}

export interface CatalogEntry {
  id: string;
  name: string;
  vendor: string;
  repo?: string;
  /** true solo si el repo aparece literalmente en una fuente consultada; false = conocimiento general, a revisar. */
  repoVerified: boolean;
  availability: Availability[];
  kinds: GenKind[];
  specialties: Specialty[];
  tier: QualityTier;
  maturity: Maturity;
  maxDuration: string;
  resolution: string;
  nativeAudio: boolean;
  /** Memoria de GPU necesaria para AUTOALOJARLO (texto de la fuente; "n/a" si solo es servicio). */
  vram: string;
  license: string;
  commercialUse: 'yes' | 'conditional' | 'no' | 'unknown';
  freeAccess: string;
  cost: string;
  routes: EngineRoute[];
  /** Notas relevantes (restricciones regionales, conflictos entre fuentes, advertencias). */
  notes?: string;
  /** Campos que no pudieron verificarse en las fuentes. */
  unverified: string[];
  sources: string[];
}

/**
 * Estado operativo de un motor en ESTE Gateway (calculado, nunca escrito a mano):
 *  - verified_generation : existe evidencia registrada de un video real generado y verificado (nunca automatico).
 *  - connected_no_video  : la comunicacion con el endpoint real se verifico (sin consumir creditos) pero aun no hay video.
 *  - ready_to_connect    : adaptador implementado, falta configuracion (se indica exactamente cual).
 *  - configured          : configuracion presente y valida, comunicacion aun sin verificar.
 *  - researched          : investigado; no hay adaptador (o requiere desarrollo/validacion).
 */
export type EngineState =
  | 'verified_generation'
  | 'connected_no_video'
  | 'configured'
  | 'ready_to_connect'
  | 'researched';

/** Grupos del informe final solicitado por el usuario. */
export type ReportGroup = 'conectados_y_probados' | 'preparados_para_conectar' | 'investigados';

export interface AdapterDescriptor {
  /** Id del proveedor registrado en RenderEngine (providerId). */
  providerId: string;
  label: string;
  /** Variables de entorno necesarias (nombres; jamas valores). */
  requiredEnv: string[];
  /** Variables opcionales. */
  optionalEnv: string[];
  paid: boolean;
  /** Descripcion del chequeo sin coste (ninguno consume creditos). */
  freeProbe: string;
  /** Protocolo contrastado con documentacion oficial o solo con conocimiento general. */
  protocolSource: 'official_docs_fetched' | 'general_knowledge_unverified';
}

export interface EngineStatus {
  id: string;
  name: string;
  state: EngineState;
  group: ReportGroup;
  adapter?: string;
  /** Variables/condiciones que faltan para conectarlo. Vacio si no falta nada. */
  missing: string[];
  reason: string;
  paid: boolean;
}

export interface EngineEvidence {
  engineId: string;
  /** Ruta del video real generado y verificado (ffprobe + QC) y quien lo verifico. */
  videoFile: string;
  sha256: string;
  verifiedAt: string;
  verifiedBy: 'ffprobe+clip-qc';
  /** Una persona vio el video y confirma que corresponde a la descripcion. Sin esto el motor NO es "probado". */
  humanReviewed: boolean;
  prompt?: string;
  note?: string;
}
