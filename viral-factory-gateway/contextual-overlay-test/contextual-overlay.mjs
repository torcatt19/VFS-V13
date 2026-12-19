import path from "node:path";

// Escenas abstractas, tecnicas o cierres donde NO debe entrar el personaje ni forzar adornos
const BLOCKED_SCENE_RE = /\b(dna|adn|helix|helice|molecule|molecula|abstract|fractal|grid|wireframe|particle|particula|shader|code|codigo|matrix|circuit|outro|cierre|despedida|credito)\b/i;

// Escenas con espacio/entorno real donde tiene sentido desplazarse ("pasar" por el lugar)
const WALKABLE_SCENE_RE = /\b(street|calle|park|parque|city|ciudad|walk|caminar|path|sendero|avenue|avenida|sidewalk|acera|office|oficina|studio|estudio)\b/i;

// Intencion narrativa que amerita apoyo visual puntual
const EXPLANATORY_CUE_RE = /\b(explic|ejemplo|historia|metafora|imagina|piensa|paso a paso|como funciona|por eso|en resumen|clave|resultado|story|example|metaphor|explain|imagine)\b/i;

// Palabras o conceptos concretos que justifican una foto/tarjeta breve de apoyo
const PHOTO_TOPIC_RE = /\b(guion|escena|edicion|musica|subtitulo|ia|inteligencia artificial|flujo|proceso|herramienta|ejemplo|dato|script|scene|edit|music|subtitle|ai|workflow|tool|example)\b/i;

// Temas/rellenos fuera de tono que deben descartarse
const OFF_TOPIC_RE = /\b(navidad|christmas|arbol navideno|chimenea|radio antigua|pareja de espaldas|random|relleno)\b/i;

/**
 * Evalua un segmento narrativo y decide con criterio conservador si usar personaje,
 * foto de apoyo, ambos (en momentos/posiciones no chocantes) o ninguno.
 */
export function planSceneOverlays(segment = {}) {
  const {
    startSec = 0,
    endSec = 6,
    narration = "",
    sceneHint = "",
    hasPhotoAsset = false
  } = segment;

  const s0 = Number(startSec);
  const e0 = Number(endSec);
  const duration = Math.max(0, e0 - s0);
  const combined = `${narration} ${sceneHint}`.trim();

  const isBlocked = BLOCKED_SCENE_RE.test(combined) || OFF_TOPIC_RE.test(combined);
  const isWalkable = WALKABLE_SCENE_RE.test(combined) && !isBlocked;
  const isExplanatory = EXPLANATORY_CUE_RE.test(combined) && !isBlocked;
  const hasRelevantPhotoContext = hasPhotoAsset && (PHOTO_TOPIC_RE.test(combined) || isExplanatory) && !isBlocked;

  let character = {
    enabled: false,
    mode: "none",
    side: "right",
    startSec: s0,
    endSec: e0,
    scalePx: 440
  };

  if (!isBlocked && duration >= 3.2 && (isWalkable || isExplanatory)) {
    const padEdge = Math.min(0.6, duration * 0.1);
    const cStart = Number((s0 + padEdge).toFixed(2));
    const cEnd = Number((e0 - padEdge).toFixed(2));

    if (cEnd - cStart >= 2.2) {
      const mode = isWalkable ? "walk_across" : "pause_side";
      character = {
        enabled: true,
        mode,
        side: mode === "walk_across" ? "left_to_right" : "right",
        startSec: cStart,
        endSec: cEnd,
        scalePx: mode === "walk_across" ? 420 : 445
      };
    }
  }

  let photoInsert = {
    enabled: false,
    position: "top_right",
    startSec: s0,
    endSec: e0,
    maxWidthPx: 430
  };

  if (hasRelevantPhotoContext && duration >= 2.6) {
    // Duracion breve (2.0s a 3.4s) para no saturar ni tapar el foco principal
    const pDur = Math.min(3.4, Math.max(2.0, Number((duration * 0.42).toFixed(2))));

    let pStart = Number((s0 + 0.45).toFixed(2));
    if (character.enabled) {
      // Evitar superposicion directa: colocar despues de que el personaje salga si hay margen,
      // o en la mitad inicial antes de que el personaje entre
      const afterCharStart = Number((character.endSec + 0.35).toFixed(2));
      if (afterCharStart + pDur <= e0 - 0.2) {
        pStart = afterCharStart;
      } else if (s0 + 0.35 + pDur <= character.startSec - 0.25) {
        pStart = Number((s0 + 0.35).toFixed(2));
      } else {
        // Si no caben separados sin chocar, priorizar el personaje y omitir foto
        pStart = -1;
      }
    }

    const pEnd = Number((pStart + pDur).toFixed(2));
    if (pStart >= s0 && pEnd <= e0 && pEnd - pStart >= 1.8) {
      photoInsert = {
        enabled: true,
        position: character.enabled && character.side === "right" ? "top_left" : "top_right",
        startSec: pStart,
        endSec: pEnd,
        maxWidthPx: 430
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

/**
 * Expresiones FFmpeg sin fondos solidos ni recuadros oscuros.
 * - walk_across: avance horizontal continuo con micro-paso sutil (sin rebotes exagerados).
 * - pause_side: entrada suave -> pausa casi quieta -> salida suave.
 */
export function buildCharacterOverlayExpressions(charCfg) {
  const s = charCfg.startSec;
  const e = charCfg.endSec;
  const span = Math.max(1.0, e - s);

  if (charCfg.mode === "walk_across") {
    const xExpr = `-w + (W + 2*w) * ((t - ${s}) / ${span})`;
    const yExpr = `H - h - 135 - 6*abs(sin((t - ${s})*5.2))`;
    return { xExpr, yExpr, enableExpr: `between(t,${s},${e})` };
  }

  const inDur = Number(Math.min(1.3, span * 0.2).toFixed(2));
  const outDur = Number(Math.min(1.3, span * 0.2).toFixed(2));
  const inEnd = Number((s + inDur).toFixed(2));
  const outStart = Number((e - outDur).toFixed(2));

  const restX = charCfg.side === "left" ? "45" : "W-w-45";
  const offX = charCfg.side === "left" ? "-w-40" : "W+40";

  const xExpr =
    `if(between(t,${s},${inEnd}), (${offX}) + ((${restX}) - (${offX})) * (1 - pow(1 - ((t-${s})/${inDur}), 2)), ` +
    `if(between(t,${inEnd},${outStart}), ${restX}, ` +
    `if(between(t,${outStart},${e}), (${restX}) + ((${offX}) - (${restX})) * pow((t-${outStart})/${outDur}, 2), W+300)))`;

  const yExpr =
    `if(between(t,${s},${inEnd}), H-h-135 + 12*sin(((t-${s})/${inDur})*3.1416), ` +
    `if(between(t,${inEnd},${outStart}), H-h-135 - 2*sin((t-${inEnd})*1.2), ` +
    `if(between(t,${outStart},${e}), H-h-135 + 7*sin(((t-${outStart})/${outDur})*3.1416), H+300)))`;

  return { xExpr, yExpr, enableExpr: `between(t,${s},${e})` };
}

export function buildPhotoOverlayExpressions(photoCfg) {
  const s = photoCfg.startSec;
  const e = photoCfg.endSec;
  const xExpr = photoCfg.position === "top_left" ? "42" : "W-w-42";
  const yExpr = `155 - 10*(1 - min(1, max(0, (t - ${s})/0.35)))`;
  return { xExpr, yExpr, enableExpr: `between(t,${s},${e})` };
}

export function resolveAssetPath(baseDir, fileName) {
  return path.join(baseDir, fileName);
}
