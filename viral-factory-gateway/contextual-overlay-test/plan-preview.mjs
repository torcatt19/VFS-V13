import { planSceneOverlays, buildCharacterOverlayExpressions, buildPhotoOverlayExpressions } from "./contextual-overlay.mjs";

const segments = [
  { startSec: 0, endSec: 7, narration: "Inicio con animacion abstracta de adn y particulas", sceneHint: "dna helix abstract", hasPhotoAsset: true },
  { startSec: 12, endSec: 22, narration: "Aqui te explico como funciona el flujo de escenas y edicion con ia", sceneHint: "explanation workflow", hasPhotoAsset: true },
  { startSec: 26, endSec: 36, narration: "Imagina caminar por la calle contando una historia real", sceneHint: "city street walk scene", hasPhotoAsset: false },
  { startSec: 38, endSec: 42, narration: "Cierre rapido del video", sceneHint: "outro", hasPhotoAsset: true }
];

const results = segments.map((seg) => {
  const decision = planSceneOverlays(seg);
  return {
    segment: seg,
    decision,
    charExpr: decision.character.enabled ? buildCharacterOverlayExpressions(decision.character) : null,
    photoExpr: decision.photoInsert.enabled ? buildPhotoOverlayExpressions(decision.photoInsert) : null
  };
});

console.log(JSON.stringify(results, null, 2));
