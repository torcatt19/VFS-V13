import { loadOverlayRules, planSceneOverlays } from "../contextual-overlay.mjs";
const rules = loadOverlayRules(process.cwd());
const cases = [
  { startSec: 0, endSec: 7, narration: "Animacion de adn y particulas", sceneHint: "dna helix abstract", hasPhotoAsset: true },
  { startSec: 12, endSec: 22, narration: "Te explico como funciona el flujo de escenas con ia", sceneHint: "explanation workflow", hasPhotoAsset: true },
  { startSec: 26, endSec: 36, narration: "Imagina caminar por la calle contando una historia", sceneHint: "city street walk", hasPhotoAsset: false },
  { startSec: 38, endSec: 41, narration: "Cierre rapido", sceneHint: "outro", hasPhotoAsset: true }
];
for (const c of cases) console.log(JSON.stringify({ hint: c.sceneHint, ...planSceneOverlays(c, rules) }));
