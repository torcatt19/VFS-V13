/**
 * Agente Director: decide por escena la ruta visual, el movimiento, la transición y el gesto del personaje.
 * Función pura: el cliente de IA llega inyectado; si devuelve null el llamador usa las reglas actuales.
 */
import { STRATEGIES, type PurposeId } from '../render/director.js';
import type { LadderCapabilities, SceneMediaSpec } from '../render/scene-media.js';
import type { AgentCallMeta, AgentLlm, AgentTrace, SceneStyle } from './types.js';

export type DirectorRoute = 'ai' | 'ai_image' | 'stock' | 'text' | 'auto';
export type DirectorMotion = 'zoom_in' | 'zoom_out' | 'pan_right' | 'static';
export type DirectorTransition = 'cut' | 'whip' | 'zoom' | 'fade';
export type CharacterBeat = 'none' | 'enter' | 'pause_side' | 'walk_across';

export interface DirectorScenePlan {
  route: DirectorRoute;
  visualPrompt: string;
  stockQuery: string;
  motion: DirectorMotion;
  transition: DirectorTransition;
  characterBeat: CharacterBeat;
  why: string;
  /** Variante (0..5) fijada por un reintento dirigido; si falta, se conserva la actual. */
  variant?: number;
}
export interface DirectorPlanV2 {
  scenes: DirectorScenePlan[];
  style: string;
  hookTreatment: string;
  pacing: 'fast' | 'balanced' | 'slow';
  source: 'ai' | 'rules';
  meta?: AgentCallMeta;
}
export interface DirectorInput {
  sceneTexts: string[];
  purpose: PurposeId;
  platform: string;
  caps: LadderCapabilities;
  attempt: number;
  radarBlock: string;
  character: boolean;
  trace?: AgentTrace;
}

const ROUTES: DirectorRoute[] = ['ai', 'ai_image', 'stock', 'text', 'auto'];
const MOTIONS: DirectorMotion[] = ['zoom_in', 'zoom_out', 'pan_right', 'static'];
const TRANSITIONS: DirectorTransition[] = ['cut', 'whip', 'zoom', 'fade'];
const BEATS: CharacterBeat[] = ['none', 'enter', 'pause_side', 'walk_across'];
const PACINGS: DirectorPlanV2['pacing'][] = ['fast', 'balanced', 'slow'];

const pick = <T extends string>(v: unknown, list: readonly T[]): T | undefined => typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : undefined;
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const defaultTransition = (i: number): DirectorTransition => (i % 2 === 0 ? 'fade' : 'whip');

/** Rutas permitidas según capacidades y estrategia del intento. */
function allowedRoutes(caps: LadderCapabilities, attempt: number): Record<DirectorRoute, boolean> {
  const s = STRATEGIES[Math.min(Math.max(Math.floor(attempt) || 1, 1), STRATEGIES.length) - 1];
  return { ai: caps.aiVideo && s.useAi, ai_image: caps.aiImage && s.useAi, stock: caps.stock && s.useStock, text: true, auto: true };
}
const LADDER: DirectorRoute[] = ['ai', 'ai_image', 'stock', 'text'];
function resolveRoute(route: DirectorRoute, ok: Record<DirectorRoute, boolean>): DirectorRoute {
  if (route === 'auto') return 'auto';
  for (const r of LADDER.slice(LADDER.indexOf(route))) if (ok[r]) return r;
  return 'text';
}

function normalizeScene(raw: unknown, i: number, ok: Record<DirectorRoute, boolean>): DirectorScenePlan {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    route: resolveRoute(pick(o.route, ROUTES) ?? 'auto', ok),
    visualPrompt: str(o.visualPrompt, 400),
    stockQuery: str(o.stockQuery, 80),
    motion: pick(o.motion, MOTIONS) ?? 'zoom_in',
    transition: pick(o.transition, TRANSITIONS) ?? defaultTransition(i),
    characterBeat: pick(o.characterBeat, BEATS) ?? 'none',
    why: str(o.why, 200),
  };
}

function buildValidator(count: number, caps: LadderCapabilities, attempt: number, character: boolean) {
  const ok = allowedRoutes(caps, attempt);
  return (raw: unknown): Omit<DirectorPlanV2, 'source' | 'meta'> | null => {
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Record<string, unknown>;
    if (!Array.isArray(o.scenes) || o.scenes.length === 0) return null;
    const scenes: DirectorScenePlan[] = [];
    for (let i = 0; i < count; i++) {
      scenes.push(i < o.scenes.length
        ? normalizeScene(o.scenes[i], i, ok)
        : { route: 'auto', visualPrompt: '', stockQuery: '', motion: 'zoom_in', transition: defaultTransition(i), characterBeat: 'none', why: '' });
    }
    // Un gesto del personaje como máximo cada 2 escenas; sin personaje, ninguno.
    scenes.forEach((s, i) => {
      if (!character || (i > 0 && scenes[i - 1].characterBeat !== 'none')) s.characterBeat = 'none';
    });
    return {
      scenes,
      style: str(o.style, 200),
      hookTreatment: str(o.hookTreatment, 200),
      pacing: pick(o.pacing, PACINGS) ?? 'balanced',
    };
  };
}

const SYSTEM = [
  'Eres el Director de un vídeo corto. Decides, escena por escena, el plano visual.',
  'Responde SOLO con JSON válido, sin texto extra, con este esquema exacto:',
  '{"scenes":[{"route":"ai|ai_image|stock|text|auto","visualPrompt":"descripción visual (máx 400)","stockQuery":"búsqueda de stock (máx 80)","motion":"zoom_in|zoom_out|pan_right|static","transition":"cut|whip|zoom|fade","characterBeat":"none|enter|pause_side|walk_across","why":"motivo breve"}],"style":"estilo general","hookTreatment":"cómo abrir el gancho","pacing":"fast|balanced|slow"}',
  'Reglas: devuelve exactamente una entrada por escena, en orden. Usa solo las rutas permitidas que se indican.',
  'No copies texto de las referencias del Radar: úsalas solo como inspiración de ritmo y tono.',
  'characterBeat distinto de "none" como máximo una vez cada 2 escenas.',
].join('\n');

export async function runDirectorAgent(llm: AgentLlm, input: DirectorInput): Promise<DirectorPlanV2 | null> {
  const count = input.sceneTexts.length;
  if (count === 0) return null;
  const ok = allowedRoutes(input.caps, input.attempt);
  const allowed = (['ai', 'ai_image', 'stock', 'text', 'auto'] as const).filter((r) => ok[r]);
  const user = [
    `Propósito: ${input.purpose}. Plataforma: ${input.platform}. Intento: ${input.attempt}.`,
    `Rutas permitidas: ${allowed.join(', ')}.`,
    `Personaje en pantalla: ${input.character ? 'sí' : 'no'}.`,
    input.radarBlock ? `Referencias del Radar (no copiar texto):\n${input.radarBlock}` : '',
    `Escenas (${count}):`,
    ...input.sceneTexts.map((t, i) => `${i + 1}. ${t}`),
  ].filter(Boolean).join('\n');
  const res = await llm.json({ system: SYSTEM, user, validate: buildValidator(count, input.caps, input.attempt, input.character), timeoutMs: 30000, trace: input.trace });
  if (!res) return null;
  return { ...res.data, source: 'ai', meta: res.meta };
}

const KEEP_KINDS = new Set(['stickman', 'image', 'video']);

/** Traduce el plan al cuerpo de la petición: sceneMedia (conserva subidas del usuario y variant) y sceneStyle. */
export function directorPlanToBody(plan: DirectorPlanV2, current: { sceneMedia: SceneMediaSpec[] }): { sceneMedia: SceneMediaSpec[]; sceneStyle: SceneStyle[] } {
  const sceneMedia = plan.scenes.map((s, i): SceneMediaSpec => {
    const cur = current.sceneMedia[i];
    if (cur && KEEP_KINDS.has(cur.kind)) return cur;
    const spec: SceneMediaSpec = { kind: s.route };
    if ((s.route === 'ai' || s.route === 'ai_image' || s.route === 'auto') && s.visualPrompt) spec.prompt = s.visualPrompt;
    if ((s.route === 'stock' || s.route === 'auto') && s.stockQuery) spec.query = s.stockQuery;
    const variant = s.variant ?? cur?.variant;
    if (variant) spec.variant = variant;
    return spec;
  });
  const sceneStyle = plan.scenes.map((s): SceneStyle => ({ transition: s.transition, motion: s.motion, characterBeat: s.characterBeat }));
  return { sceneMedia, sceneStyle };
}
