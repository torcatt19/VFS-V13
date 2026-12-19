import { planSceneOverlays, buildCharacterOverlayExpressions } from "./contextual-overlay.mjs";

const cases = [
  { name: "ADN / Abstracto", seg: { startSec: 0, endSec: 7, narration: "Animacion de adn y particulas", sceneHint: "dna helix abstract", hasPhotoAsset: false } },
  { name: "Explicacion clara", seg: { startSec: 12, endSec: 21, narration: "Aqui te explico como funciona el flujo paso a paso", sceneHint: "studio explanation", hasPhotoAsset: false } },
  { name: "Recorrido / Calle", seg: { startSec: 25, endSec: 34, narration: "Imagina caminar por la calle contando una historia", sceneHint: "street walk scene", hasPhotoAsset: false } },
  { name: "Cierre corto", seg: { startSec: 36, endSec: 38.5, narration: "Cierre rapido", sceneHint: "outro", hasPhotoAsset: false } }
];

for (const c of cases) {
  const plan = planSceneOverlays(c.seg);
  const expr = plan.character.enabled ? buildCharacterOverlayExpressions(plan.character) : null;
  console.log(JSON.stringify({
    caso: c.name,
    reason: plan.reason,
    character: plan.character,
    hasExpr: Boolean(expr)
  }));
}
