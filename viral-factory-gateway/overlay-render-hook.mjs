import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadOverlayRules,
  loadCharacterCatalog,
  planSceneOverlays,
  buildCharacterOverlayFilter,
  buildPhotoOverlayFilter
} from "./contextual-overlay.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveUploadedAssetPath(gatewayDir, rawRef) {
  const clean = String(rawRef || "").trim();
  if (!clean) return "";
  if (fs.existsSync(clean)) return clean;
  const uploadMatch = clean.match(/^\/v1\/media\/uploads\/([a-zA-Z0-9._-]+)$/);
  if (uploadMatch) {
    const candidate = path.join(process.env.TEMP || "/tmp", "viral-factory-uploads", uploadMatch[1]);
    if (fs.existsSync(candidate)) return candidate;
  }
  const charCandidate = path.join(gatewayDir, "assets", "characters", path.basename(clean));
  if (fs.existsSync(charCandidate)) return charCandidate;
  return "";
}

export function buildSceneOverlayPlan({
  segments = [],
  gatewayDir = __dirname,
  preferredCharacterId = "",
  preferredMode = "auto",
  videoCharacter = null
} = {}) {
  const rules = loadOverlayRules(gatewayDir);
  const catalog = loadCharacterCatalog(gatewayDir);

  let activeChar = null;
  if (videoCharacter && (videoCharacter.filePath || videoCharacter.url || videoCharacter.base64Png)) {
    const resolved = videoCharacter.filePath
      ? (fs.existsSync(videoCharacter.filePath) ? videoCharacter.filePath : "")
      : resolveUploadedAssetPath(gatewayDir, videoCharacter.url);
    if (resolved) {
      activeChar = {
        id: videoCharacter.id || "video_custom_char",
        name: videoCharacter.name || "Muñeco del video",
        file: path.basename(resolved),
        fullPath: resolved,
        mode: videoCharacter.mode || preferredMode || "auto",
        enabled: true
      };
    }
  }

  if (!activeChar) {
    activeChar =
      catalog.characters.find((c) => c.id === preferredCharacterId) ||
      catalog.characters[0] ||
      null;
  }

  const effectiveMode = preferredMode || videoCharacter?.mode || activeChar?.mode || "auto";

  const plannedSegments = (Array.isArray(segments) ? segments : []).map((seg, idx) => {
    const resolvedPhotoPath = resolveUploadedAssetPath(gatewayDir, seg.photoPath || seg.photoUrl);
    const enrichedSeg = {
      ...seg,
      photoPath: resolvedPhotoPath,
      hasPhotoAsset: Boolean(resolvedPhotoPath || seg.hasPhotoAsset)
    };

    const plan = planSceneOverlays(enrichedSeg, rules, effectiveMode);
    const charEnabled = Boolean(plan.character?.enabled && activeChar && effectiveMode !== "none");

    const charInputLabel = `[${idx + 1}:v]`;
    const photoInputLabel = `[photo_in_${idx}]`;

    const charFilter = charEnabled
      ? buildCharacterOverlayFilter(plan.character, charInputLabel, "[bg]", `[vchar_${idx}]`)
      : null;

    const currentBase = charFilter ? `[vchar_${idx}]` : "[bg]";
    const photoEnabled = Boolean(plan.photoInsert?.enabled && resolvedPhotoPath);
    const photoFilter = photoEnabled
      ? buildPhotoOverlayFilter(plan.photoInsert, photoInputLabel, currentBase, `[vphoto_${idx}]`)
      : null;

    const combinedFilter = [charFilter, photoFilter].filter(Boolean).join(";") || null;

    return {
      index: idx,
      segment: enrichedSeg,
      character: charEnabled
        ? { ...plan.character, assetPath: activeChar.fullPath, characterId: activeChar.id, characterName: activeChar.name }
        : { ...plan.character, enabled: false },
      photoInsert: photoEnabled
        ? { ...plan.photoInsert, assetPath: resolvedPhotoPath }
        : { ...plan.photoInsert, enabled: false },
      reason: charEnabled || photoEnabled ? plan.reason : (plan.reason === "contextual_match" ? "no_active_character_or_mode_none" : plan.reason),
      ffmpegFilter: combinedFilter,
      characterFilter: charFilter,
      photoFilter
    };
  });

  return {
    activeCharacter: activeChar,
    mode: effectiveMode,
    segments: plannedSegments
  };
}
