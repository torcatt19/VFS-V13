import fs from "node:fs";
import path from "node:path";

export interface CharacterStoryBeat {
  role: string;
  goal: string;
}

export interface CharacterStoryArc {
  id: string;
  title: string;
  beats: CharacterStoryBeat[];
}

export interface CharacterStoryCatalog {
  defaultVoiceId?: string;
  narrationTone?: string;
  continuityRules?: string[];
  arcs?: CharacterStoryArc[];
}

export interface LoadedCharacterStory {
  id: string;
  name?: string;
  identityPrompt?: string;
  negativePrompt?: string;
  storyCatalog?: CharacterStoryCatalog;
}

const cache = new Map<string, { expiresAt: number; value: LoadedCharacterStory | null }>();

export function loadCharacterStory(characterId: string, projectRoot?: string): LoadedCharacterStory | null {
  const safeId = path.basename(String(characterId || "")).replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeId) return null;

  const now = Date.now();
  const hit = cache.get(safeId);
  if (hit && hit.expiresAt > now) return hit.value;

  const baseRoot = projectRoot || process.env.VF_STUDIO_ROOT || path.resolve(process.cwd(), "..");
  const candidate = path.join(baseRoot, "public", "assets", "characters", `${safeId}.json`);
  if (!fs.existsSync(candidate)) {
    cache.set(safeId, { expiresAt: now + 15000, value: null });
    return null;
  }

  try {
    const raw = fs.readFileSync(candidate, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw) as LoadedCharacterStory;
    const value: LoadedCharacterStory = {
      id: parsed.id || safeId,
      name: parsed.name,
      identityPrompt: parsed.identityPrompt,
      negativePrompt: parsed.negativePrompt,
      storyCatalog: parsed.storyCatalog,
    };
    cache.set(safeId, { expiresAt: now + 30000, value });
    return value;
  } catch {
    cache.set(safeId, { expiresAt: now + 15000, value: null });
    return null;
  }
}

export function formatCharacterStoryBlock(story: LoadedCharacterStory | null): string {
  if (!story?.storyCatalog) return "";
  const cat = story.storyCatalog;
  const rules = (cat.continuityRules ?? []).map((r) => `- ${r}`).join("\n");
  const arc = cat.arcs?.[0];
  const beats = arc ? arc.beats.map((b) => `${b.role}: ${b.goal}`).join(" | ") : "";
  return [
    `[PERSONAJE NARRATIVO: ${story.name || story.id}]`,
    cat.narrationTone ? `Tono: ${cat.narrationTone}` : "",
    beats ? `Arco (${arc?.title || arc?.id}): ${beats}` : "",
    rules ? `Reglas de continuidad:\n${rules}` : "",
  ].filter(Boolean).join("\n");
}
export function summarizeCharacterStory(story: LoadedCharacterStory | null) {
  if (!story) return null;
  return {
    id: story.id,
    name: story.name ?? story.id,
    defaultVoiceId: story.storyCatalog?.defaultVoiceId ?? null,
    narrationTone: story.storyCatalog?.narrationTone ?? null,
    arcId: story.storyCatalog?.arcs?.[0]?.id ?? null,
    continuityRulesCount: story.storyCatalog?.continuityRules?.length ?? 0,
  };
}

export interface StrictPersonaContract {
  characterId: string;
  name: string;
  voiceId: string | null;
  promptDirective: string;
  identityPrompt: string;
  negativePrompt: string;
  videoTypePreset: string | null;
  stickmanRole: string | null;
}

export function buildStrictPersonaContract(story: LoadedCharacterStory | null): StrictPersonaContract | null {
  if (!story) return null;
  const cat = story.storyCatalog ?? {};
  const arc = cat.arcs?.[0];
  const beats = (arc?.beats ?? []).map((b, i) => `${i + 1}. [${b.role}] ${b.goal}`).join("; ");
  const rules = (cat.continuityRules ?? []).map((r) => `- ${r}`).join("\n");
  const extra = cat as Record<string, unknown>;
  const directive = [
    "MODO ESTRICTO DE PERSONAJE ÚNICO (PROHIBIDO SALIRSE DEL UNIVERSO DEL PERSONAJE):",
    `Personaje: ${story.name || story.id} (${story.id})`,
    cat.narrationTone ? `Voz/Tono obligatorio: ${cat.narrationTone}` : "",
    beats ? `Estructura obligatoria del arco (${arc?.title || arc?.id || "base"}): ${beats}` : "",
    rules ? `Reglas inviolables de continuidad:\n${rules}` : "",
    "No introduzcas marcas, nichos, chistes ni referencias ajenas al perfil de este personaje."
  ].filter(Boolean).join("\n");

  return {
    characterId: story.id,
    name: story.name || story.id,
    voiceId: cat.defaultVoiceId ?? null,
    promptDirective: directive,
    identityPrompt: story.identityPrompt ?? "",
    negativePrompt: story.negativePrompt ?? "",
    videoTypePreset: typeof extra.videoTypePreset === "string" ? extra.videoTypePreset : null,
    stickmanRole: typeof extra.stickmanRole === "string" ? extra.stickmanRole : null,
  };
}
