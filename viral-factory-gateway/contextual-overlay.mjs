import fs from "node:fs";
import path from "node:path";

function stripBom(str) {
  return String(str || "").replace(/^\uFEFF/, "");
}

export function loadOverlayRules(gwDir) {
  const rulesFile = path.join(gwDir, "vfs-overlay-rules.json");
  if (!fs.existsSync(rulesFile)) {
    return {
      character: {
        minSegmentDurationSec: 2.5,
        minActiveDurationSec: 1.5,
        blockedSceneKeywords: [],
        walkableSceneKeywords: ["camina", "recorre", "avanza", "viaja", "pasea"],
        explanatoryCueKeywords: ["explica", "muestra", "clave", "paso", "tip", "error", "resultado"]
      },
      photoInsert: {
        minSegmentDurationSec: 2.5,
        durationSecRange: [2.0, 4.2],
        avoidOverlapWithCharacter: true,
        blockedOffTopicKeywords: [],
        topicKeywords: []
      }
    };
  }
  return JSON.parse(stripBom(fs.readFileSync(rulesFile, "utf8")));
}

export function loadCharacterCatalog(gwDir) {
  const charDir = path.join(gwDir, "assets", "characters");
  const manifestFile = path.join(charDir, "manifest.json");
  if (!fs.existsSync(manifestFile)) return { dir: charDir, characters: [] };
  const data = JSON.parse(stripBom(fs.readFileSync(manifestFile, "utf8")));
  const list = Array.isArray(data.characters) ? data.characters : [];
  const valid = list
    .filter((c) => c && c.enabled !== false && c.file)
    .map((c) => ({
      ...c,
      fullPath: path.isAbsolute(c.file) ? c.file : path.join(charDir, c.file)
    }))
    .filter((c) => fs.existsSync(c.fullPath));
  return { dir: charDir, characters: valid };
}

export function addCharacterToCatalog(gwDir, { name, fileName, base64Png, mode = "auto" }) {
  const charDir = path.join(gwDir, "assets", "characters");
  fs.mkdirSync(charDir, { recursive: true });
  const manifestFile = path.join(charDir, "manifest.json");

  const safeBase = String(fileName || name || `char_${Date.now()}`)
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/(\.png|\.webp|\.jpg|\.jpeg)$/i, "") + ".png";

  const outFile = path.join(charDir, safeBase);
  const cleanB64 = String(base64Png || "").replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
  fs.writeFileSync(outFile, Buffer.from(cleanB64, "base64"));

  let current = { characters: [] };
  if (fs.existsSync(manifestFile)) {
    current = JSON.parse(stripBom(fs.readFileSync(manifestFile, "utf8")));
    if (!Array.isArray(current.characters)) current.characters = [];
  }

  const entry = {
    id: `char_${Date.now()}`,
    name: name || safeBase.replace(/\.png$/i, ""),
    file: safeBase,
    mode: ["auto", "pause_side", "walk_across", "none"].includes(mode) ? mode : "auto",
    enabled: true
  };
  current.characters.push(entry);
  fs.writeFileSync(manifestFile, JSON.stringify(current, null, 2), "utf8");
  return { ...entry, fullPath: outFile };
}

function hasAnyKeyword(text, keywords = []) {
  const low = String(text || "").toLowerCase();
  return keywords.some((k) => low.includes(String(k).toLowerCase()));
}

export function planSceneOverlays(segment = {}, rules, preferredMode = "auto") {
  const s0 = Number(segment.startSec || 0);
  const e0 = Number(segment.endSec || 6);
  const duration = Math.max(0, e0 - s0);
  const combined = `${segment.narration || ""} ${segment.sceneHint || ""}`.trim();

  const charRules = rules?.character || {};
  const photoRules = rules?.photoInsert || {};

  const isBlocked =
    hasAnyKeyword(combined, charRules.blockedSceneKeywords || []) ||
    hasAnyKeyword(combined, photoRules.blockedOffTopicKeywords || []);

  const isWalkable = !isBlocked && hasAnyKeyword(combined, charRules.walkableSceneKeywords || []);
  const isExplanatory = !isBlocked && hasAnyKeyword(combined, charRules.explanatoryCueKeywords || []);
  const explicitPhoto = Boolean(segment.photoPath || segment.photoUrl || segment.hasPhotoAsset);
  const hasPhotoTopic =
    explicitPhoto &&
    !isBlocked &&
    (isExplanatory || hasAnyKeyword(combined, photoRules.topicKeywords || []) || Boolean(segment.photoPath || segment.photoUrl));

  let character = { enabled: false, mode: "none", side: "right", startSec: s0, endSec: e0, scalePx: 440 };

  const minSegDur = Number(charRules.minSegmentDurationSec ?? 2.0);
  const minActDur = Number(charRules.minActiveDurationSec ?? 1.2);

  if (preferredMode !== "none" && !isBlocked && duration >= minSegDur) {
    const padEdge = Math.min(0.45, duration * 0.08);
    const cStart = Number((s0 + padEdge).toFixed(2));
    const cEnd = Number((e0 - padEdge).toFixed(2));
    if (cEnd - cStart >= minActDur) {
      let mode = preferredMode === "auto" ? (isWalkable ? "walk_across" : "pause_side") : preferredMode;
      character = {
        enabled: true,
        mode,
        side: segment.characterSide === "left" ? "left" : (mode === "walk_across" ? "left_to_right" : "right"),
        startSec: cStart,
        endSec: cEnd,
        scalePx: mode === "walk_across" ? 420 : 445
      };
    }
  }

  let photoInsert = {
    enabled: false,
    position: segment.photoPosition || "top_right",
    startSec: s0,
    endSec: e0,
    maxWidthPx: 430,
    photoPath: segment.photoPath || "",
    photoUrl: segment.photoUrl || ""
  };

  const minPhotoSeg = Number(photoRules.minSegmentDurationSec ?? 2.0);
  const [minD = 2.0, maxD = 4.2] = Array.isArray(photoRules.durationSecRange) ? photoRules.durationSecRange : [2.0, 4.2];
  const avoidOverlap = photoRules.avoidOverlapWithCharacter !== false;

  if (hasPhotoTopic && duration >= minPhotoSeg) {
    const pDur = Math.min(maxD, Math.max(minD, Number((duration * 0.45).toFixed(2))));
    let pStart = Number((s0 + 0.35).toFixed(2));

    if (character.enabled && avoidOverlap) {
      const afterChar = Number((character.endSec + 0.25).toFixed(2));
      if (afterChar + pDur <= e0 - 0.15) pStart = afterChar;
      else if (s0 + 0.25 + pDur <= character.startSec - 0.2) pStart = Number((s0 + 0.25).toFixed(2));
      else pStart = -1;
    }

    const pEnd = Number((pStart + pDur).toFixed(2));
    if (pStart >= s0 && pEnd <= e0 && pEnd - pStart >= 1.4) {
      const chosenPos =
        segment.photoPosition ||
        (character.enabled && character.side === "right" ? "top_left" : "top_right");

      photoInsert = {
        enabled: true,
        position: chosenPos,
        startSec: pStart,
        endSec: pEnd,
        maxWidthPx: 430,
        photoPath: segment.photoPath || "",
        photoUrl: segment.photoUrl || ""
      };
    }
  }

  return {
    character,
    photoInsert,
    reason: isBlocked
      ? "blocked_abstract_or_off_topic"
      : (!character.enabled && !photoInsert.enabled ? "scene_already_clear_or_short" : "contextual_match")
  };
}

export function buildCharacterOverlayFilter(charCfg, inputLabel = "[1:v]", baseLabel = "[bg]", outLabel = "[vchar]") {
  if (!charCfg || !charCfg.enabled) return null;
  const s = Number(charCfg.startSec || 0);
  const e = Number(charCfg.endSec || 4);
  const span = Math.max(1.0, e - s);
  const scale = Number(charCfg.scalePx || 440);

  let xExpr;
  let yExpr;

  if (charCfg.mode === "walk_across") {
    xExpr = `-w + (W + 2*w) * ((t - ${s}) / ${span})`;
    yExpr = `H - h - 135 - 6*abs(sin((t - ${s})*5.2))`;
  } else {
    const inDur = Number(Math.min(1.1, span * 0.2).toFixed(2));
    const outDur = Number(Math.min(1.1, span * 0.2).toFixed(2));
    const inEnd = Number((s + inDur).toFixed(2));
    const outStart = Number((e - outDur).toFixed(2));
    const restX = charCfg.side === "left" ? "45" : "W-w-45";
    const offX = charCfg.side === "left" ? "-w-40" : "W+40";

    xExpr =
      `if(between(t,${s},${inEnd}), (${offX}) + ((${restX}) - (${offX})) * (1 - pow(1 - ((t-${s})/${inDur}), 2)), ` +
      `if(between(t,${inEnd},${outStart}), ${restX}, ` +
      `if(between(t,${outStart},${e}), (${restX}) + ((${offX}) - (${restX})) * pow((t-${outStart})/${outDur}, 2), W+300)))`;

    yExpr =
      `if(between(t,${s},${inEnd}), H-h-135 + 12*sin(((t-${s})/${inDur})*3.1416), ` +
      `if(between(t,${inEnd},${outStart}), H-h-135 - 2*sin((t-${inEnd})*1.2), ` +
      `if(between(t,${outStart},${e}), H-h-135 + 7*sin(((t-${outStart})/${outDur})*3.1416), H+300)))`;
  }

  return `${inputLabel}scale=${scale}:-1:flags=lanczos,format=rgba[char_rgba];${baseLabel}[char_rgba]overlay=x='${xExpr}':y='${yExpr}':enable='between(t,${s},${e})'${outLabel}`;
}

export function buildPhotoOverlayFilter(photoCfg, inputLabel = "[2:v]", baseLabel = "[vchar]", outLabel = "[vphoto]") {
  if (!photoCfg || !photoCfg.enabled) return null;
  const s = Number(photoCfg.startSec || 0);
  const e = Number(photoCfg.endSec || 3);
  const span = Math.max(0.8, e - s);
  const maxW = Number(photoCfg.maxWidthPx || 430);
  const inDur = Number(Math.min(0.45, span * 0.22).toFixed(2));
  const outDur = Number(Math.min(0.45, span * 0.22).toFixed(2));
  const inEnd = Number((s + inDur).toFixed(2));
  const outStart = Number((e - outDur).toFixed(2));

  const isLeft = String(photoCfg.position || "top_right").includes("left");
  const isBottom = String(photoCfg.position || "top_right").includes("bottom");

  const targetX = isLeft ? "42" : "W-w-42";
  const hiddenX = isLeft ? "-w-30" : "W+30";
  const baseY = isBottom ? "H-h-220" : "96";

  const xExpr =
    `if(between(t,${s},${inEnd}), (${hiddenX}) + ((${targetX}) - (${hiddenX})) * (1 - pow(1 - ((t-${s})/${inDur}), 2)), ` +
    `if(between(t,${inEnd},${outStart}), ${targetX}, ` +
    `if(between(t,${outStart},${e}), (${targetX}) + ((${hiddenX}) - (${targetX})) * pow((t-${outStart})/${outDur}, 2), W+400)))`;

  const yExpr = `${baseY} + 6*sin((t-${s})*2.6)`;

  return `${inputLabel}scale='min(${maxW},iw)':-1:flags=lanczos,format=rgba[photo_rgba];${baseLabel}[photo_rgba]overlay=x='${xExpr}':y='${yExpr}':enable='between(t,${s},${e})'${outLabel}`;
}
