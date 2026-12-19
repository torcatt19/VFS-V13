// Vídeo IA gratis solo donde importa: pocas escenas, con tope de tiempo y sin insistir en motores que ya fallaron.
export const AI_SCENE_MS = 180_000;
export const AI_VIDEO_MS = 900_000;
/** Escenas por vídeo con toma de IA. Si el cupo se acaba antes, el motor se marca como agotado y las demás siguen con archivo o imagen. */
export const DEFAULT_AI_SCENES = 8;
export function maxAiScenes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Math.floor(Number(env.VF_AI_VIDEO_SCENES));
  return env.VF_AI_VIDEO_SCENES && Number.isFinite(n) ? Math.max(0, Math.min(12, n)) : DEFAULT_AI_SCENES;
}

/** Escenas con derecho a vídeo IA gratis entre las pedidas como `ai`: la primera, la última y el resto repartidas por igual. */
export function keyAiScenes(specs: Array<{ kind: string }>, max = maxAiScenes()): Set<number> {
  const asked = specs.flatMap((s, i) => (s.kind === 'ai' ? [i] : []));
  if (asked.length <= max) return new Set(asked);
  if (max <= 1) return new Set(asked.slice(0, max));
  return new Set(Array.from({ length: max }, (_, k) => asked[Math.floor((k * (asked.length - 1)) / (max - 1))]));
}

export interface AiSceneBudget {
  /** Da derecho a vídeo IA a una escena cuyo apoyo (archivo) no encajó, si no se ha llegado al tope de tomas. */
  rescue(scene: number): boolean;
  /** Motivo por el que esta escena no usa vídeo IA, o undefined si puede. */
  refuse(scene: number): string | undefined;
  /** Milisegundos que puede esperar ahora un motor para esta escena (0 = agotado). */
  waitMs(scene: number): number;
  /** Anota el tiempo gastado en un intento y, si falló, el motor que no se volverá a probar. */
  spend(scene: number, ms: number, failedEngine?: string): void;
  isDead(engine: string): boolean;
}

/** `anyScene`: sin el acabado para redes cualquier escena puede intentarlo, como siempre, pero con un tope total de espera. */
export function createAiSceneBudget(specs: Array<{ kind: string }>, limits: { sceneMs: number; videoMs: number; anyScene?: boolean } = { sceneMs: AI_SCENE_MS, videoMs: AI_VIDEO_MS }): AiSceneBudget {
  const keys = limits.anyScene ? new Set(specs.map((_, i) => i)) : keyAiScenes(specs);
  const perScene = new Map<number, number>();
  const dead = new Set<string>();
  let total = 0;
  const waitMs = (scene: number): number => Math.max(0, Math.min(limits.sceneMs - (perScene.get(scene) ?? 0), limits.videoMs - total));
  return {
    waitMs,
    rescue(scene) {
      if (!keys.has(scene) && keys.size < maxAiScenes()) keys.add(scene);
      return keys.has(scene) && waitMs(scene) > 0;
    },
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
