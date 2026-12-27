import type { StrictPersonaContract } from "./character-story.js";

export interface StyleInspirationInput {
  enabled?: boolean;
  tags?: string[];
  contract?: StrictPersonaContract | null;
}

const CURATED_HINTS: Record<string, string> = {
  editorial_light: "soft directional daylight, clean shadows, natural grain",
  archival_lens: "35mm documentary framing, steady pan, subtle film texture",
  field_contrast: "balanced exposure, crisp edges, grounded perspective",
};

export function buildSecondaryStyleSkillNote(input: StyleInspirationInput): string {
  if (!input.enabled || !input.tags?.length) return "";
  const blocked = (input.contract?.negativePrompt ?? "")
    .toLowerCase()
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  const safeNotes = input.tags
    .map((tag) => CURATED_HINTS[tag] ?? "")
    .filter(Boolean)
    .filter((note) => !blocked.some((bad) => note.toLowerCase().includes(bad)));

  if (!safeNotes.length) return "";
  return `[HABILIDAD SECUNDARIA · NO PRIORITARIA] Sugerencia visual opcional: ${safeNotes.join(" | ")}`;
}