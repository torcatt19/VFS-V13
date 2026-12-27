import type { LabeledImageInput } from '../ai/router.js';

export type AgentId = 'director' | 'producer' | 'inspector' | 'guardian';
export type AgentState = 'idle' | 'thinking' | 'working' | 'handoff' | 'done' | 'rules' | 'error';
export type PipelineStage = 'script' | 'director' | 'producer' | 'render' | 'inspector' | 'fix';

export interface ActivityEvent {
  seq: number;
  at: string;
  licenseId: string;
  agent?: AgentId;
  state?: AgentState;
  stage?: PipelineStage;
  jobId?: string;
  to?: AgentId;
  text: string;
  provider?: string;
  model?: string;
  ms?: number;
  quotaLeft?: number;
  budget?: { used: number; max: number };
}

export interface AgentCallMeta { provider: string; model: string; ms: number; repaired: boolean }

export interface AgentTrace { agent: AgentId; jobId?: string; licenseId: string }

export interface AgentLlm {
  /** Fotogramas que caben en una llamada de visión (por defecto 2; más si el cliente los une en un mosaico). */
  visionBatch?: number;
  /** Espera antes del único reintento de visión cuando el cupo por minuto está agotado (0 o ausente = sin reintento). */
  visionRetryWaitMs?: number;
  json<T>(p: {
    system: string;
    user: string;
    validate: (raw: unknown) => T | null;
    images?: LabeledImageInput[];
    /** Limita y ordena los proveedores de esta llamada (por defecto, el orden general). */
    providers?: string[];
    timeoutMs?: number;
    /** Petición o respuesta larga: sube los topes de texto de los motores que recortan. */
    long?: boolean;
    trace?: AgentTrace;
  }): Promise<{ data: T; meta: AgentCallMeta } | null>;
  available(): boolean;
  vision(): boolean;
  /** ¿Está configurado ese proveedor para texto o para imágenes? */
  canUse?(provider: string, withImages: boolean): boolean;
  /** Cupo de IA de texto que queda hoy (undefined = sin generador de texto o sin datos). */
  quota?(): number | undefined;
}

/** Ajuste de estilo por escena decidido por los agentes (Director/Productor). */
export interface SceneStyle {
  transition?: 'cut' | 'whip' | 'zoom' | 'fade';
  motion?: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static';
  sfx?: 'boom' | 'whoosh' | 'pop' | 'riser' | 'none';
  characterBeat?: 'none' | 'enter' | 'pause_side' | 'walk_across';
}
