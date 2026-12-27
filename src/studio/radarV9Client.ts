// Radar y ADN Viral (v9) — cliente del Web Studio.
// El estado lo escribe la extensión (feed en vivo) en el Gateway :8787; aquí se lee, se marcan/desmarcan
// referencias (✓) y se convierte en instrucciones para "2. Cerebro" (concepto/guion) y "3. Fábrica 0" (producción).
import { gwFetch, type GatewayConfig } from './gatewayClient.ts';

export interface RadarV9StoryboardBeat {
  scene?: number;
  timeRange?: string;
  shot?: string;
  action?: string;
  purpose?: string;
}

export interface RadarV9Dna {
  hookType?: string;
  structure?: string;
  cutPaceSec?: number;
  whyItWorks?: string;
  storyboard?: RadarV9StoryboardBeat[];
  transcript?: string;
  extractedAt?: number;
}

export interface RadarV9Clip {
  id: string;
  platform: string;
  author: string;
  url: string;
  caption: string;
  durationSec: number;
  currentTimeSec: number;
  views?: number;
  /** Radar 10: datos reales y rendimiento frente a lo normal de su cuenta. */
  likes?: number;
  comments?: number;
  hashtags?: string[];
  audio?: string;
  outlierRatio?: number;
  outlierBasis?: string;
  dataSource?: 'red' | 'pantalla';
  useAsReference: boolean;
  refUpdatedAt: number;
  createdAt: number;
  dna: RadarV9Dna | null;
}

export interface RadarV9Counters {
  [platform: string]: { seen: number; intercepted: number };
}

export interface RadarV9Scan {
  mode?: string;
  platform?: string;
  counters?: RadarV9Counters;
  seenCount?: number;
  interceptedTotal?: number;
  topOutliers?: Array<{ id: string; author: string; platform: string; views: number; outlierScore: number; url?: string; ratio?: number; basis?: string }>;
  trendingAudios?: Array<{ label: string; count: number }>;
  hashtags?: Array<{ tag: string; count: number }>;
  updatedAt?: number;
}

export interface RadarV9State {
  version: 9;
  scan: RadarV9Scan | null;
  library: RadarV9Clip[];
  formulaReferences: { references: RadarV9Clip[]; formulaSummary: unknown[]; updatedAt: number };
  lastDeepClip: RadarV9Clip | null;
  updatedAt: number;
  lastSource: string;
}

export interface RadarV9Response {
  ok: boolean;
  state: RadarV9State;
  promptBlock: string;
}

export const RADAR_V9_LOCAL_CACHE_KEY = 'vf_radar_v9_studio_cache';
export const RADAR_V9_USE_FORMULAS_KEY = 'vf_radar_v9_use_formulas';

export async function fetchRadarV9State(cfg: GatewayConfig): Promise<RadarV9Response> {
  return gwFetch<RadarV9Response>(cfg, '/v1/radar/v9/state', { method: 'GET' }, 8000);
}

export async function setRadarV9Reference(cfg: GatewayConfig, clipId: string, useAsReference: boolean): Promise<RadarV9Response> {
  return gwFetch<RadarV9Response>(
    cfg,
    `/v1/radar/v9/library/${encodeURIComponent(clipId)}`,
    { method: 'PATCH', body: JSON.stringify({ useAsReference }) },
    8000
  );
}

export async function clearRadarV9(cfg: GatewayConfig): Promise<RadarV9Response> {
  return gwFetch<RadarV9Response>(cfg, '/v1/radar/v9/clear', { method: 'POST', body: '{}' }, 8000);
}

const BLOCK_START = '[[RADAR_V9_FORMULAS]]';
const BLOCK_END = '[[/RADAR_V9_FORMULAS]]';

/** Quita un bloque de fórmulas anterior (para no duplicarlo al regenerar). */
export function stripFormulaBlock(instruction: string | undefined): string {
  const text = String(instruction || '');
  const start = text.indexOf(BLOCK_START);
  if (start === -1) return text;
  const end = text.indexOf(BLOCK_END, start);
  const tail = end === -1 ? '' : text.slice(end + BLOCK_END.length);
  return (text.slice(0, start) + tail).trim();
}

/** Añade (o sustituye) las fórmulas activas del Radar al final de la instrucción de IA. */
export function withFormulaBlock(instruction: string | undefined, promptBlock: string): string {
  const base = stripFormulaBlock(instruction);
  if (!promptBlock.trim()) return base;
  return `${base}${base ? '\n\n' : ''}${BLOCK_START}\n${promptBlock.trim()}\n${BLOCK_END}`;
}

/** Para flujos sin hook (modo fácil): ¿hay fórmulas ✓ y el usuario quiere usarlas? */
export function radarFormulasEnabled(): boolean {
  try {
    if (window.localStorage.getItem(RADAR_V9_USE_FORMULAS_KEY) === '0') return false;
    const cache = JSON.parse(window.localStorage.getItem(RADAR_V9_LOCAL_CACHE_KEY) || 'null') as { state?: RadarV9State } | null;
    return activeReferences(cache?.state || null).length > 0;
  } catch {
    return false;
  }
}

/** Esqueleto viral equivalente al de M1 a partir de una referencia del Radar (cuando el proyecto no tiene uno propio). */
export function skeletonFromReference(ref: RadarV9Clip) {
  const d = ref.dna || {};
  const pace = Number(d.cutPaceSec) || 2.5;
  return {
    formatName: `Fórmula Radar v9 · ${ref.author || ref.platform}`,
    hookType: d.hookType || 'curiosidad',
    hookVerbalPattern: '',
    hookVisualPattern: d.storyboard?.[0]?.shot || '',
    estimatedCutPaceSec: pace,
    whyItWorks: d.whyItWorks || '',
    reusableFormula: d.structure || '',
    retentionBeats: (d.storyboard || []).map((b, i) => ({
      phase: i === 0 ? 'Gancho' : `Tramo ${i + 1}`,
      timeRange: b.timeRange || '',
      purpose: b.purpose || '',
      editorDirection: [b.shot, b.action].filter(Boolean).join(' — '),
    })),
    suggestedIdeas: [],
  };
}

export function activeReferences(state: RadarV9State | null): RadarV9Clip[] {
  return (state?.library || []).filter((c) => c.useAsReference && c.dna);
}

/** Paso medio de corte de las referencias activas (para ajustar el ritmo del proyecto). */
export function averageCutPace(state: RadarV9State | null): number | null {
  const refs = activeReferences(state);
  const paces = refs.map((r) => Number(r.dna?.cutPaceSec)).filter((n) => Number.isFinite(n) && n > 0);
  if (!paces.length) return null;
  return Math.round((paces.reduce((a, b) => a + b, 0) / paces.length) * 10) / 10;
}
