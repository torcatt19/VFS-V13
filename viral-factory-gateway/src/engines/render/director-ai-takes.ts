// Tomas de vídeo IA del Modo director (produce-auto): el arranque y la escena peor resuelta con archivo.
// Se hacen mientras se buscan los demás clips. Si algo falla o no hay tiempo, la escena conserva su clip de archivo.
export interface TakeEngine { id: string; via: string; model: string }
export interface TakeResult { url: string; engine: string }

export interface TakeDeps {
  engines: (prompt: string) => TakeEngine[];
  /** Fotograma inicial ya subido al Gateway, o undefined si lo crea el propio motor. */
  keyframe: (prompt: string) => Promise<string | undefined>;
  charge: () => boolean;
  start: (engine: TakeEngine, p: { scene: number; prompt: string; imageUrl?: string; durationSec: number }) => Promise<string>;
  /** Espera el trabajo y devuelve la URL del clip; lanza si falla o se agota el tiempo. */
  wait: (jobId: string, ms: number) => Promise<string>;
  /** Cierra un intento fallido: cancela lo que siga en marcha y devuelve los créditos una sola vez. */
  settle: (jobId: string | undefined) => Promise<void>;
}

/** Menos de esto no da para una toma: empezarla solo gastaría cupo de GPU. */
export const MIN_TAKE_MS = 60_000;
const ENGINE_MS = 120_000;

/** Tomas por vídeo (0 = ninguna). */
export function directorTakes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number.parseInt(String(env.VF_DIRECTOR_AI_TAKES ?? ''), 10);
  return Number.isFinite(n) ? Math.max(0, Math.min(2, n)) : 2;
}

export function createDirectorTakes(deps: TakeDeps, deadlineAt: number): (scene: number, prompt: string, durationSec: number) => Promise<TakeResult | undefined> {
  const dead = new Set<string>();
  const left = () => deadlineAt - Date.now();
  const attempt = async (scene: number, prompt: string, durationSec: number): Promise<TakeResult | undefined> => {
    if (!prompt || left() < MIN_TAKE_MS) return undefined;
    const usable = () => deps.engines(prompt).filter((e) => !dead.has(e.id));
    if (!usable().length) return undefined;
    const imageUrl = await deps.keyframe(prompt).catch(() => undefined);
    for (const engine of usable()) {
      if (left() < MIN_TAKE_MS || !deps.charge()) return undefined;
      let jobId: string | undefined;
      try {
        jobId = await deps.start(engine, { scene, prompt, imageUrl, durationSec: Math.max(3, Math.min(10, Math.ceil(durationSec))) });
        return { url: await deps.wait(jobId, Math.max(0, Math.min(ENGINE_MS, left()))), engine: engine.id };
      } catch {
        dead.add(engine.id);
        await deps.settle(jobId).catch(() => undefined);
      }
    }
    return undefined;
  };
  // Nunca lanza: una toma es un extra, el vídeo sale igual sin ella.
  return (scene, prompt, durationSec) => attempt(scene, prompt, durationSec).catch(() => undefined);
}

/** Escena a la que más le conviene una toma IA tras el arranque: la que se quedó sin clip elegido o con la nota más baja. */
export function weakestScene(clips: Array<{ low?: boolean; visualPick?: { score: number } }>): number | undefined {
  let best: number | undefined;
  let worst = Infinity;
  clips.forEach((c, i) => {
    const score = c.low ? -1 : c.visualPick?.score ?? 0;
    if (i > 0 && score < worst) { worst = score; best = i; }
  });
  return best;
}
