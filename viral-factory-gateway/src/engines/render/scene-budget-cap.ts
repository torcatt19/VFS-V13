export interface BudgetSceneLike {
  sceneIndex?: number;
  kind?: string;
  source?: string;
  pinAi?: boolean;
}

export interface SceneBudgetOptions {
  /** Si se omite o es null/undefined, no hay tope artificial de escenas IA. */
  maxAiScenes?: number | null;
  /** Carril de respaldo solo cuando se aplica un tope explícito y se excede. */
  fallbackKind?: "stock" | "ffmpeg_local" | "stickman";
}

export function applyUniversalSceneBudget<T extends BudgetSceneLike>(
  scenes: T[],
  options: SceneBudgetOptions = {}
): { scenes: T[]; aiCount: number; downgradedCount: number; capApplied: number | null } {
  const rawCap = options.maxAiScenes;
  const hasExplicitCap =
    typeof rawCap === "number" && Number.isFinite(rawCap) && rawCap >= 0;
  const limit = hasExplicitCap ? Math.floor(rawCap) : Number.POSITIVE_INFINITY;
  const fallbackKind = options.fallbackKind ?? "stock";

  let usedAi = 0;
  let downgradedCount = 0;

  const normalized = scenes.map((sc, idx) => {
    const sceneIndex = sc.sceneIndex ?? idx + 1;
    const isAi = sc.kind === "ai" || sc.source === "ai";
    if (!isAi) {
      return { ...sc, sceneIndex };
    }
    if (usedAi < limit) {
      usedAi += 1;
      return { ...sc, sceneIndex, kind: "ai" };
    }
    downgradedCount += 1;
    const nextKind = idx % 2 === 0 ? fallbackKind : "ffmpeg_local";
    return {
      ...sc,
      sceneIndex,
      kind: nextKind,
      source: nextKind,
    };
  });

  return {
    scenes: normalized,
    aiCount: usedAi,
    downgradedCount,
    capApplied: hasExplicitCap ? limit : null,
  };
}

/** Alias de compatibilidad: sin tope por defecto; pasa { maxAiScenes: N } si quieres limitar. */
export function enforceMaxAiScenes<T extends BudgetSceneLike>(
  scenes: T[],
  maxAi: number | null | undefined = null,
  fallbackKind: "stock" | "ffmpeg_local" | "stickman" = "stock"
) {
  return applyUniversalSceneBudget(scenes, { maxAiScenes: maxAi, fallbackKind });
}