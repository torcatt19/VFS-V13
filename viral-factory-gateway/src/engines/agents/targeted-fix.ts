/**
 * Reintento dirigido: aplica las correcciones del Inspector a un plan del Director SIN llamar a ninguna IA.
 * Función pura: devuelve un plan nuevo y no muta el original.
 */
import { STRATEGIES } from '../render/director.js';
import type { LadderCapabilities, SceneMediaSpec } from '../render/scene-media.js';
import type { DirectorPlanV2, DirectorRoute, DirectorScenePlan } from './director-agent.js';
import type { InspectionIssue } from './inspector-agent.js';

const LADDER: DirectorRoute[] = ['ai', 'ai_image', 'stock', 'text'];
export const VARIATION_HINT = ', otra composición, encuadre distinto';
const MAX_VARIANT = 5;
const MAX_PROMPT = 400;

/** Capacidades efectivas de un intento: lo que el equipo tiene Y la estrategia de ese intento permite. */
export function effectiveCaps(raw: LadderCapabilities, attempt: number): LadderCapabilities {
  const s = STRATEGIES[Math.min(Math.max(Math.floor(attempt) || 1, 1), STRATEGIES.length) - 1];
  return { ...raw, aiVideo: raw.aiVideo && s.useAi, aiImage: raw.aiImage && s.useAi, stock: raw.stock && s.useStock };
}

function stepDown(route: DirectorRoute, caps: LadderCapabilities): DirectorRoute {
  const ok: Record<DirectorRoute, boolean> = { ai: caps.aiVideo, ai_image: caps.aiImage, stock: caps.stock, text: true, auto: true, blender: false };
  const from = route === 'blender' ? -1 : route === 'auto' ? 0 : LADDER.indexOf(route);
  for (const r of LADDER.slice(from + 1)) if (ok[r]) return r;
  return 'text';
}

export function applyInspectionFixes(plan: DirectorPlanV2, issues: InspectionIssue[], caps: LadderCapabilities, currentVariants: number[] = []): DirectorPlanV2 {
  const scenes: DirectorScenePlan[] = plan.scenes.map((s) => ({ ...s }));
  const bump = (i: number) => { scenes[i].variant = Math.min(MAX_VARIANT, (scenes[i].variant ?? currentVariants[i] ?? 0) + 1); };
  for (const it of issues) {
    const i = Number(it?.scene);
    if (!Number.isInteger(i) || i < 0 || i >= scenes.length) continue;
    const s = scenes[i];
    switch (it.fix) {
      case 'change_route':
        s.route = stepDown(s.route, caps);
        if (s.route === 'stock' && !s.stockQuery && s.visualPrompt) s.stockQuery = s.visualPrompt.slice(0, 80);
        break;
      case 'bump_variant': bump(i); break;
      case 'move_character': s.characterBeat = 'none'; break;
      case 'new_prompt':
        if (s.visualPrompt && !s.visualPrompt.includes(VARIATION_HINT)) s.visualPrompt = s.visualPrompt.slice(0, MAX_PROMPT - VARIATION_HINT.length) + VARIATION_HINT;
        bump(i);
        break;
      default: break;
    }
  }
  return { ...plan, scenes };
}

/** Plan mínimo a partir de lo que ya se mandó a producir (cuando el Director cayó a reglas y no hay plan guardado). */
export function derivePlanFromMedia(sceneMedia: Array<SceneMediaSpec | null | undefined>): DirectorPlanV2 {
  const routes: string[] = ['ai', 'ai_image', 'stock', 'blender', 'text'];
  const scenes = sceneMedia.map((m, i): DirectorScenePlan => ({
    route: m && routes.includes(m.kind) ? (m.kind as DirectorRoute) : 'auto',
    visualPrompt: m?.prompt ?? '',
    stockQuery: m?.query ?? '',
    stockQueries: m?.queries ?? (m?.query ? [m.query] : []),
    motion: 'zoom_in',
    transition: i % 2 === 0 ? 'fade' : 'whip',
    characterBeat: 'none',
    why: '',
    ...(m?.kind === 'blender' && m.blenderScene ? { blenderScene: m.blenderScene } : {}),
  }));
  return { scenes, style: '', hookTreatment: '', pacing: 'balanced', source: 'rules' };
}

