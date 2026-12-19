// Vídeo IA gratis solo donde importa: pocas escenas, con tope de tiempo y sin insistir en motores que ya fallaron.
export const AI_SCENE_MS = 120_000;
export const AI_VIDEO_MS = 240_000;

/** Escenas con derecho a vídeo IA gratis entre las pedidas como `ai`: la primera, la última y la del medio. */
export function keyAiScenes(specs: Array<{ kind: string }>, max = 3): Set<number> {
  const asked = specs.flatMap((s, i) => (s.kind === 'ai' ? [i] : []));
  if (asked.length <= max) return new Set(asked);
  const picks = [asked[0], asked[asked.length - 1], asked[Math.floor((asked.length - 1) / 2)]];
  return new Set(picks.slice(0, max));
}

export interface AiSceneBudget {
  /** Motivo por el que esta escena no usa vídeo IA, o undefined si puede. */
  refuse(scene: number): string | undefined;
  /** Milisegundos que puede esperar ahora un motor para esta escena (0 = agotado). */
  waitMs(scene: number): number;
  /** Anota el tiempo gastado en un intento y, si falló, el motor que no se volverá a probar. */
  spend(scene: number, ms: number, failedEngine?: string): void;
  isDead(engine: string): boolean;
}

export function createAiSceneBudget(specs: Array<{ kind: string }>, limits = { sceneMs: AI_SCENE_MS, videoMs: AI_VIDEO_MS }): AiSceneBudget {
  const keys = keyAiScenes(specs);
  const perScene = new Map<number, number>();
  const dead = new Set<string>();
  let total = 0;
  const waitMs = (scene: number): number => Math.max(0, Math.min(limits.sceneMs - (perScene.get(scene) ?? 0), limits.videoMs - total));
  return {
    waitMs,
    refuse: (scene) => (!keys.has(scene) ? 'vídeo IA gratis reservado para las escenas clave' : waitMs(scene) <= 0 ? 'tiempo de vídeo IA agotado en este vídeo' : undefined),
    spend(scene, ms, failedEngine) {
      perScene.set(scene, (perScene.get(scene) ?? 0) + ms);
      total += ms;
      if (failedEngine) dead.add(failedEngine);
    },
    isDead: (engine) => dead.has(engine),
  };
}

interface ChildJob { status: string; creditsRefunded?: boolean }

/**
 * Cierra un intento IA fallido devolviendo los créditos UNA vez. El trabajo hijo ya se reembolsa solo al fallar o cancelarse;
 * si sigue en marcha (se agotó la espera) se cancela para no dejar el motor ocupado. Sin hijo (falló el envío), devuelve la ruta.
 */
export async function settleFailedAiJob<J extends ChildJob>(deps: { get: () => J | undefined; cancel: (job: J) => Promise<unknown>; refund: () => void }): Promise<void> {
  const child = deps.get();
  if (child && !['completed', 'failed', 'cancelled'].includes(child.status)) await deps.cancel(child).catch(() => undefined);
  if (!deps.get()?.creditsRefunded) deps.refund();
}
