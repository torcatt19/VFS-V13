# Equipo de agentes IA de producción — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que el personaje aparezca de verdad en el vídeo, que el modo fácil iguale al Modo IA, y que un Director, un
Productor y un Inspector con IA mejoren cada vídeo, cayendo a las reglas actuales cuando no hay IA.

**Architecture:** todo vive en el Gateway (`viral-factory-gateway`, Fastify + TS → `dist/`) y el Studio (`src/`, React
19 + Vite).
- Los agentes son funciones puras en `src/engines/agents/` con el cliente de IA inyectado.
- Las rutas solo **añaden** campos.
- `produce-local` nunca llama a un agente: recibe `character`, `sceneStyle` y `audioMix` ya decididos.

**Tech Stack:** Node 26 portátil, TypeScript (NodeNext ESM), Fastify 5, `tsx --test`, FFmpeg 9.1 local, React 19, IA de
texto Cloudflare y `AiRouterEngine` (Groq / OpenRouter, visión).

**Spec:** `docs/superpowers/specs/2026-12-17-agentes-ia-produccion-design.md` (leer junto con este plan).

## Global Constraints

- **Node:** `NODE="/c/Users/LIDER2/Desktop/Nueva carpeta (3)/Nueva carpeta/node-v26.14.0-win-x64/node.exe"`. Gateway:
  `PATH="$(dirname "$NODE"):$PATH" npx tsx --test <archivo>`. Studio: `"$NODE" --test src/studio/<archivo>.test.ts`.
- **ESM:** solo `import`/`export` o `import()` dinámico. Nunca `require()`. Imports relativos con extensión `.js` en el
  Gateway.
- **No dañar lo construido:**
  - solo se añaden campos y rutas;
  - ninguna respuesta existente pierde campos;
  - las rutas 409 / 4xx actuales no cambian salvo lo que diga la tarea.
- **Copias de seguridad:** antes de editar un archivo que ya existía, se copia a
  `backups/<nombre>.antes-agentes-20261217`. En el Gateway la carpeta es `viral-factory-gateway/backups/`.
- **Compilado:** tras cada tarea del Gateway, `"$NODE" node_modules/typescript/bin/tsc -p tsconfig.json` (exit 0). `src`
  y `dist` quedan alineados.
- **Studio:** `"$NODE" node_modules/typescript/bin/tsc --noEmit` sin errores **nuevos** en `src/`. Los errores
  preexistentes están en `patch_approved_2026-12-16/*` y `generative-pack.test.ts`.
- **Commits:**
  - por ruta: `git add -- <rutas> && git commit -m "…" -- <rutas>`;
  - los archivos que ya tenían cambios sin commitear del dueño al empezar (`git status` del 2026-12-17: `render.ts`,
    `ffmpeg-local.ts`, `director.ts` de rutas, `app.ts`, `config.ts`, `security.ts`, `router.ts`, `EasyCreatePanel.tsx`,
    `enginesClient.ts`, `App.tsx`, `VideoAiTab.tsx` y los demás de esa lista) **no se commitean**: se dejan modificados
    y la tarea lo anota en su informe.
- **Variables nuevas (todas opcionales):**

  | Variable | Defecto |
  |---|---|
  | `VF_AGENTS` | `auto` (`off` = reglas actuales) |
  | `VF_AGENT_PROVIDERS` | `cloudflare,groq,openrouter` |
  | `VF_INSPECTOR_VISION` | `auto` |
  | `VF_INSPECTOR_MIN_SCORE` | `70` |
  | `VF_INSPECTOR_MAX_RETRIES` | `1` |
  | `VF_INSPECTOR_TRANSCRIBE` | `off` |

- **Presupuesto por vídeo:**
  - Director: 1 llamada (+1 de reparación);
  - Productor: 1 (+1);
  - Inspector: ≤ 8 llamadas de visión.
- **Respaldo sin IA:** sin IA, el comportamiento es exactamente el actual. El informe dice siempre si actuó «IA» o
  «reglas».
- **Personaje:**
  - va por debajo de los subtítulos (se dibuja antes del filtro `ass`);
  - su caja nunca entra en la banda de subtítulos;
  - si falla, el vídeo sale sin personaje y el informe lo dice.
- No se descargan vídeos de terceros. Los prompts prohíben copiar texto de las referencias del Radar.

## Review Focus

1. **Cupo de IA agotado a mitad de producción:** el Director responde y el Productor no. El vídeo debe salir con el plan
   del Director y la mezcla por reglas, y el informe dice «Productor: reglas (sin cupo)». Test en la Tarea 8.
2. **El LLM devuelve una ruta no permitida** (p. ej. `ai` sin motor de vídeo, o en el intento 3) **o un número de escenas
   distinto:** se filtra o recorta sin error. Test en la Tarea 6.
3. **El personaje elegido se borró del catálogo, o su PNG falta en disco:** se usa el primero válido con aviso, o se
   renderiza sin personaje. Nunca falla el render. Test en la Tarea 2.
4. **Escenas muy cortas (< 3,2 s) o vídeo de 1 escena:** el personaje no aparece (regla `minSegmentDurationSec`) y el
   Inspector no pide más fotogramas que escenas. Tests en las Tareas 1 y 10.
5. **Reintento dirigido pedido dos veces seguidas** (doble clic, o automático + manual): el segundo devuelve 409 «ya se
   corrigió» y no se cobra. Test en la Tarea 11.

---

## Fase 1 — Personaje real en el render

### Task 1: Capa de personaje en FFmpeg

**Files:**
- Create: `viral-factory-gateway/src/engines/render/character-layer.ts`
- Create: `viral-factory-gateway/src/engines/render/character-layer.test.ts`
- Modify: `viral-factory-gateway/src/engines/render/export-validator.ts`
- Modify: `viral-factory-gateway/src/engines/render/ffmpeg-local.ts` (`buildLocalFfmpegArgs`, `runLocalFfmpegRender`)
- Modify: `viral-factory-gateway/package.json` (añadir el test al script `test`)

**Interfaces:**
- Produces:
  - `export interface CharacterOverlaySpec { assetPath: string; mode: 'pause_side' | 'walk_across'; side: 'left' | 'right'; startSec: number; endSec: number; scalePx: number }`
  - `export function buildCharacterLayerFilters(p: { overlays: CharacterOverlaySpec[]; baseLabel: string; firstInputIndex: number; width: number; height: number; subtitleBand: { top: number; bottom: number } }): { filters: string[]; inputs: string[]; outLabel: string }`
  - `ExportProjectPayload.characterOverlays?: CharacterOverlaySpec[]`
  - `buildLocalFfmpegArgs` acepta `characterOverlays?: CharacterOverlaySpec[]`.

- [ ] **Step 1: Write the failing tests** en `character-layer.test.ts`:

```ts
test('sin overlays no añade nada', () => {
  const r = buildCharacterLayerFilters({ overlays: [], baseLabel: '[vxf]', firstInputIndex: 5, width: 1080, height: 1920, subtitleBand: { top: 1344, bottom: 1728 } });
  assert.deepEqual(r, { filters: [], inputs: [], outLabel: '[vxf]' });
});
test('un pause_side encadena loop+scale+overlay con enable entre inicio y fin', () => {
  const r = buildCharacterLayerFilters({ overlays: [{ assetPath: 'C:/a b/(x)/p.png', mode: 'pause_side', side: 'right', startSec: 1.2, endSec: 4.8, scalePx: 445 }], baseLabel: '[vxf]', firstInputIndex: 5, width: 1080, height: 1920, subtitleBand: { top: 1344, bottom: 1728 } });
  assert.deepEqual(r.inputs, ['C:/a b/(x)/p.png']);
  assert.match(r.filters.join(';'), /\[5:v\].*scale=-1:445/);
  assert.match(r.filters.join(';'), /enable='between\(t,1\.2,4\.8\)'/);
  assert.equal(r.outLabel, '[vchar0]');
});
test('la caja del personaje queda por encima de la banda de subtítulos', () => {
  const r = buildCharacterLayerFilters({ overlays: [{ assetPath: 'p.png', mode: 'walk_across', side: 'left', startSec: 0, endSec: 5, scalePx: 420 }], baseLabel: '[b]', firstInputIndex: 2, width: 1080, height: 1920, subtitleBand: { top: 1344, bottom: 1728 } });
  // y en reposo = top de la banda - alto - margen; nunca H-h-135 (cae dentro de la banda)
  assert.doesNotMatch(r.filters.join(';'), /H-h-135/);
  assert.match(r.filters.join(';'), /1344-h-/);
});
test('buildLocalFfmpegArgs dibuja el personaje antes de ass=', () => { /* args con characterOverlays y assFilePath: índice de 'overlay' del personaje < índice de "ass='" en -filter_complex */ });
```

- [ ] **Step 2: Run and see them fail.** Run:
  `cd viral-factory-gateway && PATH="$(dirname "$NODE"):$PATH" npx tsx --test src/engines/render/character-layer.test.ts`.
  Expected: FAIL, module not found.

- [ ] **Step 3: Implement `buildCharacterLayerFilters`.**
  - Port the x/y expressions from `contextual-overlay.mjs:buildCharacterOverlayFilter` (entry and exit with easing for
    `pause_side`; crossing for `walk_across`).
  - Replace the `y` anchor `H-h-135` with `${subtitleBand.top}-h-24`, so the character's box ends above the subtitle
    band.
  - Each input is used as `-loop 1 -i <png>`, with `format=rgba` and `enable='between(t,s,e)'`.
  - Subtitle band:
    - 9:16 → `{ top: round(H*0.70), bottom: round(H*0.90) }`;
    - 16:9 → `{ top: round(H*0.74), bottom: round(H*0.94) }`.
    - Export it as `subtitleBandFor(width, height)` and use it from `ffmpeg-local.ts`.

- [ ] **Step 4: Wire it into `buildLocalFfmpegArgs`.**
  - After the `xfade` chain and before `finalVideoFilters` (where `ass=` goes), apply `buildCharacterLayerFilters` on
    `lastVideoLabel`.
  - Add the PNG inputs at the end of the existing inputs, so audio and SFX indexes don't move.
  - `runLocalFfmpegRender` passes `project.characterOverlays`, keeping only those whose `fs.existsSync(assetPath)`.

- [ ] **Step 5: Run it and see the tests pass, along with `gateway.test.ts` and `subtitles-and-card.test.ts`.**
  Expected: the new ones PASS. `gateway.test.ts` keeps exactly the one ASS failure it already had, and no other.

- [ ] **Step 6: Build with `tsc` and commit** `character-layer.ts` and its test. `ffmpeg-local.ts`,
  `export-validator.ts` and `package.json` are not committed if they already had changes from the owner (Global
  Constraints).

### Task 2: `produce-local` accepts `character`

**Files:**
- Modify: `viral-factory-gateway/src/routes/render.ts` (produce-local body, the export step around line 1580,
  `result`)
- Modify: `viral-factory-gateway/src/engines/render/character-overlay-bridge.ts` (typed return)
- Test: `viral-factory-gateway/src/engines/render/character-plan.test.ts` (new)

**Interfaces:**
- Consumes: `CharacterOverlaySpec` and `ExportProjectPayload.characterOverlays` (Task 1);
  `resolveRenderCharacterOverlayPlan` (`render.ts:1762`).
- Produces:
  - body `character?: { id: string; mode: 'auto' | 'pause_side' | 'walk_across' | 'none' }`;
  - body `sceneStyle?: Array<{ characterBeat?: 'none' | 'enter' | 'pause_side' | 'walk_across' }>` (here only
    `characterBeat` is read; Task 7 reads the rest);
  - `export async function planCharacterOverlays(scenes: Array<{ text: string; durationSec: number }>, character: { id: string; mode: string } | undefined, beats: Array<string | undefined> | undefined, gatewayDir: string): Promise<{ overlays: CharacterOverlaySpec[]; report: { requestedId?: string; usedId?: string; usedName?: string; scenes: number; note?: string } }>`,
    in `character-overlay-bridge.ts`;
  - `result.character` (that report) on the job.

- [ ] **Step 1: Write the failing tests** (using a temp `gatewayDir` with its own `assets/characters/manifest.json`
  and a 4×4 PNG).
  - `planCharacterOverlays` with `mode: 'none'` → `overlays: []`.
  - 2 scenes of 5 s with `auto` → 2 overlays, with `startSec` cumulative (the second starts ≥ 5).
  - An `id` that doesn't exist → uses the first one. `report.note` contains `"ya no existe"`.
  - A manifest whose PNG is missing → `overlays: []` and `note` contains `"sin personaje"`.
  - A 2 s scene → no overlay.
  - `beats: ['none', 'walk_across']` → only scene 2, with `mode: 'walk_across'`.

- [ ] **Step 2: Run and see them fail.**

- [ ] **Step 3: Implement `planCharacterOverlays`.**
  - Build segments with cumulative `startSec`/`endSec`.
  - Call `planGatewayCharacterOverlays`.
  - Turn each `segment.character` that has `enabled` into a `CharacterOverlaySpec` (`side`: `left_to_right` → `left`).
  - Apply `beats`: `none` turns it off; `pause_side` or `walk_across` force the mode; `enter` means `pause_side`.

- [ ] **Step 4: Wire it into produce-local.**
  - Once the final `scenes` exist (after the voice, durations are real), and if `body.character` is set, call
    `planCharacterOverlays(scenes, body.character, body.sceneStyle?.map(s => s.characterBeat), gatewayDir)`.
  - `gatewayDir` = the same root `app.ts` uses to load `character-routes.mjs`.
  - Put `overlays` into `payload.characterOverlays`, save `report` in `result.character`, and `note()` a line in the
    log.
  - Any exception → `note('Personaje: se omitió (…)')` and keep going.

- [ ] **Step 5: Integration test** in `produce-local-media.test.ts`, following the pattern of the existing ffmpeg
  tests: skip if there's no ffmpeg.
  - Render with `character` and 1 scene of 5 s with a solid red PNG.
  - Extract the frame at t=2.5 s and check there are red pixels in the expected zone (right side, above the band).

- [ ] **Step 6: Run the tests, build with `tsc`, commit** the new files.

### Task 3: `CharacterPicker` in the Studio, and the character in both modes

**Files:**
- Create: `src/components/CharacterPicker.tsx`
- Create: `src/studio/characterSelection.ts`, `src/studio/characterSelection.test.ts`
- Modify: `src/studio/characterOverlayBridge.ts` (re-exports from `characterSelection.ts`; one single interface)
- Modify: `src/components/CreateVideoPanel.tsx`, `src/components/EasyCreatePanel.tsx`, `src/studio/enginesClient.ts`
- Modify: `viral-factory-gateway/src/engines/render/director.ts` (`DirectorInput.character`, `buildBrief` copies it
  into `body.character`)

**Interfaces:**
- Produces:
  - `export interface CharacterSelection { characterId: string; characterName: string; mode: 'auto' | 'pause_side' | 'walk_across' | 'none' }`
  - `export function readCharacterSelection(): CharacterSelection` and
    `export function writeCharacterSelection(p: Partial<CharacterSelection>): CharacterSelection`.
  - Same keys as today (`vfs_active_character_selection`, `vfs_selected_character_id_v1`,
    `vfs_character_overlay_mode`) and the same event `vfs:character-selection-changed`.
  - `export function toRequestCharacter(s: CharacterSelection): { id: string; mode: CharacterSelection['mode'] } | undefined`
    returns `undefined` if `mode === 'none'` or there's no `characterId`.
  - `<CharacterPicker cfg={GatewayConfig} compact?: boolean />`: thumbnails from `GET /api/characters`, upload a PNG
    (the existing upload route in `character-routes.mjs`), mode selector («Automático», «Quieto a un lado», «Cruza la
    pantalla», «Sin personaje»).
  - `DirectorInput.character?: { id: string; mode: … }`.

- [ ] **Step 1: Failing tests** in `characterSelection.test.ts`, with a fake `localStorage`:
  - read with nothing saved → `{ characterId: '', characterName: '', mode: 'auto' }`;
  - write, then read back the same;
  - the old format saved by `vfs-character-ui.js` (`{ id, name, mode }` in `vfs_active_character_selection`) is read
    correctly;
  - `toRequestCharacter` with `none` → `undefined`.

- [ ] **Step 2: Run and see them fail.** Then implement.

- [ ] **Step 3: `characterOverlayBridge.ts`** keeps its current exports (`getActiveCharacterSelection`,
  `setActiveCharacterSelection`), but delegating to `characterSelection.ts`. The duplicated interface goes away.

- [ ] **Step 4: Wire it in.**
  - `CreateVideoPanel` passes `character: toRequestCharacter(readCharacterSelection())` to `submitProduceLocal`.
  - `EasyCreatePanel` replaces its `characterOverlay` / `videoCharacter` block with `character: …`. Keep the
    `easyCharMode` state only if it is still used; if not, remove it.
  - Both render `<CharacterPicker compact />` under the mood options.
  - In the Gateway, add `DirectorInput.character`, validated in `/v1/director/produce`, and pass it to
    `brief.body.character`.
  - Add `director.test.ts`: `buildBrief` with `character` → `body.character` is equal; without it → no key.

- [ ] **Step 5: Verify.**
  - `tsc` in both projects.
  - Studio tests.
  - In the built-in browser at `localhost:3000`: the picker shows thumbnails in both modes (with the token saved).

- [ ] **Step 6: Commit** the new files.

## Phase 2 — Easy mode at the level of AI Mode

### Task 4: Shared preferences, a visible scene plan, and per-scene edits in easy mode

**Files:**
- Create: `src/studio/sharedCreatePrefs.ts`, `src/studio/sharedCreatePrefs.test.ts`
- Create: `src/components/ScenePlanEditor.tsx` (extracted from `CreateVideoPanel`: per-scene list with source and
  «otra toma», built on `buildSceneMedia` and `GenerativePanel`)
- Modify: `src/components/CreateVideoPanel.tsx` (uses `ScenePlanEditor` and `sharedCreatePrefs`; same behaviour)
- Modify: `src/components/EasyCreatePanel.tsx`
- Modify: `viral-factory-gateway/src/routes/director.ts` (`/v1/director/produce` accepts `sceneOverrides`)
- Modify: `viral-factory-gateway/src/engines/render/director.ts` (`buildBrief` applies `sceneOverrides`)

**Interfaces:**
- Produces:
  - `export interface SharedCreatePrefs { subStyle; mood; withMusic: boolean; withVoice: boolean; cta: string; handle: string; aspect: '9:16' | '16:9'; useAgents: boolean }`,
    stored in `vf_create_script_prefs`, with the same shape `CreateVideoPanel` saves today plus `useAgents`
    (default `true`).
  - `loadSharedCreatePrefs()` and `saveSharedCreatePrefs(p)`, which fires `vf:create-prefs-changed`.
  - `DirectorInput.sceneOverrides?: Array<SceneMediaSpec | null>`: `null` means «el Director decide»; a value replaces
    that scene's `sceneMedia`.
  - `loadSyncedAiModePrefs()` (current one, in `vfsAiPanelSync.ts`) is kept as an alias of `loadSharedCreatePrefs`.

- [ ] **Step 1: Failing tests.**
  - `sharedCreatePrefs.test.ts`: the defaults; reading the current format of `vf_create_script_prefs` without
    `useAgents` → `useAgents: true`; writing fires the event.
  - `director.test.ts`: `buildBrief` with `sceneOverrides: [null, { kind: 'stock', query: 'mar' }]` → only
    `body.sceneMedia[1]` is `{ kind: 'stock', query: 'mar' }`, and scene 0 is the same as without overrides.
  - An `sceneOverrides` of a different length from the scenes → it is ignored.

- [ ] **Step 2: Run and see them fail. Implement.**

- [ ] **Step 3: `EasyCreatePanel`.**
  - After writing the text, «Ver plan de escenas» calls `/v1/director/brief` and shows `ScenePlanEditor` inside a
    collapsed «Ajustar escenas».
  - Only the scenes the person touched go as `sceneOverrides` in the produce call.
  - The visible mood, subtitle, music, voice, CTA and @handle options are read from and saved to
    `sharedCreatePrefs`.

- [ ] **Step 4: `CreateVideoPanel`** uses `ScenePlanEditor` and `sharedCreatePrefs` with no visible change. Its
  current tests (`createVideoView.test.ts`) stay green.

- [ ] **Step 5: Verify.** `tsc` in both projects and the tests. In the browser: change the mood in AI Mode, switch to
  easy mode, and it shows the same one.

- [ ] **Step 6: Commit** the new files.

## Phase 3 — Agent core, AI Director and AI Producer

### Task 5: The agents' AI client

**Files:**
- Create: `viral-factory-gateway/src/engines/agents/types.ts`
- Create: `viral-factory-gateway/src/engines/agents/agent-llm.ts`
- Create: `viral-factory-gateway/src/engines/agents/agent-llm.test.ts`
- Create: `viral-factory-gateway/src/engines/agents/activity-bus.ts` and `activity-bus.test.ts`

**Interfaces:**
- Produces (activity bus, consumed by the Control Room in Task 13b):
  - `export type AgentId = 'director' | 'producer' | 'inspector' | 'guardian'`
  - `export type AgentState = 'idle' | 'thinking' | 'working' | 'handoff' | 'done' | 'rules' | 'error'`
  - `export type PipelineStage = 'script' | 'director' | 'producer' | 'render' | 'inspector' | 'fix'`
  - `export interface ActivityEvent { seq: number; at: string; licenseId: string; agent?: AgentId; state?: AgentState; stage?: PipelineStage; jobId?: string; to?: AgentId; text: string; provider?: string; model?: string; ms?: number; quotaLeft?: number; budget?: { used: number; max: number } }`
  - `export class ActivityBus { emit(e: Omit<ActivityEvent, 'seq' | 'at'>): ActivityEvent; since(licenseId: string, after: number): ActivityEvent[]; subscribe(licenseId: string, fn: (e: ActivityEvent) => void): () => void }`
    - Keeps a buffer of the last 200 events per license.
    - `seq` increases across the whole process.
    - `text` goes through `redactSecrets` and is cut to 240 characters.
  - `export const activityBus: ActivityBus`, a single instance.
  - `AgentLlm.json` takes an optional `trace?: { agent: AgentId; jobId?: string; licenseId: string }`. With it, the
    call emits `thinking` when it starts and, when it ends, either `done` (with provider/model/ms) or `rules`.
- Produces:
  - `export interface AgentCallMeta { provider: string; model: string; ms: number; repaired: boolean }`
  - `export interface AgentLlm { json<T>(p: { system: string; user: string; validate: (raw: unknown) => T | null; images?: LabeledImageInput[]; timeoutMs?: number }): Promise<{ data: T; meta: AgentCallMeta } | null>; available(): boolean; vision(): boolean }`
  - `export function createAgentLlm(deps: { textGen?: TextGen; router?: AiRouterEngine; env?: NodeJS.ProcessEnv }): AgentLlm`
  - `export function agentsEnabled(env = process.env): boolean`: `VF_AGENTS !== 'off'`.
  - `timeoutMs` defaults to 15000, so the Director and the Producer together stay within the spec's ~20 s at startup.
  - `export function extractJson(text: string): unknown`: takes the first `{…}` or `[…]` block, including inside
    ```` ```json ```` fences.

- [ ] **Step 1: Failing tests** with fake providers:
  - valid JSON on the first try → `meta.repaired === false`;
  - invalid JSON, then valid → `repaired: true`;
  - invalid twice → `null`;
  - the first provider throws (quota) → the second one is used;
  - `VF_AGENTS=off` → `available() === false` and `json` returns `null` without calling anyone;
  - `timeoutMs` exceeded → move to the next provider;
  - `extractJson` with fences and leading text.
  - `ActivityBus`:
    - 205 events → `since(lic, 0)` returns 200;
    - another license sees nothing;
    - a text with `sk-abc123…` comes out redacted;
    - `subscribe` gets the event, and the returned unsubscribe function stops delivery.
  - `json` with `trace` → emits `thinking` and then `done`. With everything `null` → `thinking` and then `rules`.

- [ ] **Step 2: Run and see them fail. Implement.**
  - The provider order comes from `VF_AGENT_PROVIDERS`.
  - `cloudflare` uses `textGen.generate(system, user, { model: textGen.planningModel, temperature: 0.4 })`.
  - The rest go through `router.complete({ preferredProvider, systemPrompt, prompt, responseFormat: 'json', images })`.
  - With `images`, only providers with vision are tried (`vision()` = the router has Groq or OpenRouter configured).

- [ ] **Step 3: Run the tests, build with `tsc`, commit.**

### Task 6: Director agent and Producer agent (pure functions)

**Files:**
- Create: `viral-factory-gateway/src/engines/agents/director-agent.ts` and `director-agent.test.ts`
- Create: `viral-factory-gateway/src/engines/agents/producer-agent.ts` and `producer-agent.test.ts`

**Interfaces:**
- Consumes: `AgentLlm` (Task 5); `LadderCapabilities`, `STRATEGIES` and `PurposeId` (`engines/render/director.ts`);
  `SceneMediaSpec`.
- Produces:
  - `export interface DirectorScenePlan { route: 'ai' | 'ai_image' | 'stock' | 'text' | 'auto'; visualPrompt: string; stockQuery: string; motion: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static'; transition: 'cut' | 'whip' | 'zoom' | 'fade'; characterBeat: 'none' | 'enter' | 'pause_side' | 'walk_across'; why: string }`
  - `export interface DirectorPlanV2 { scenes: DirectorScenePlan[]; style: string; hookTreatment: string; pacing: 'fast' | 'balanced' | 'slow'; source: 'ai' | 'rules'; meta?: AgentCallMeta }`
  - `export async function runDirectorAgent(llm: AgentLlm, input: { sceneTexts: string[]; purpose: PurposeId; platform: string; caps: LadderCapabilities; attempt: number; radarBlock: string; character: boolean }): Promise<DirectorPlanV2 | null>`
  - `export function directorPlanToBody(plan: DirectorPlanV2, current: { sceneMedia: SceneMediaSpec[] }): { sceneMedia: SceneMediaSpec[]; sceneStyle: SceneStyle[] }`
  - `export interface SceneStyle { transition?: 'cut' | 'whip' | 'zoom' | 'fade'; motion?: 'zoom_in' | 'zoom_out' | 'pan_right' | 'static'; sfx?: 'boom' | 'whoosh' | 'pop' | 'riser' | 'none'; characterBeat?: DirectorScenePlan['characterBeat'] }`
    (in `types.ts`).
  - `export interface ProductionMix { voiceProvider?: string; voiceId?: string; voiceRate?: number; subtitleStyle?: string; music?: string; musicVolume?: number; sfxByScene: SceneStyle['sfx'][]; audioMix: { loudnessTarget: number; musicDuckDb: number }; characterMode?: 'auto' | 'pause_side' | 'walk_across' | 'none'; source: 'ai' | 'rules'; meta?: AgentCallMeta }`
  - `export async function runProducerAgent(llm: AgentLlm, input: { sceneTexts: string[]; purpose: PurposeId; platform: string; userLocked: Partial<Pick<ProductionMix, 'voiceProvider' | 'voiceId' | 'subtitleStyle' | 'music'>>; voices: string[]; musicMoods: string[]; character: boolean }): Promise<ProductionMix | null>`
  - `export function rulesMix(sceneCount: number): ProductionMix`: today's values (−16 LUFS, `musicVolume` 0.16, SFX
    `boom` on scene 0, `pop` on even scenes, `none` on odd ones).

**Algorithm rules** (the validators enforce them, and they are tested):
- **Scene count:** the plan always has exactly `sceneTexts.length` scenes. If extra come back, cut them. If some are
  missing, fill them with `route: 'auto'`, `transition` alternating `fade`/`whip` as today, and `characterBeat: 'none'`.
- **Allowed routes:**
  - `ai` only if `caps.aiVideo && STRATEGIES[attempt-1].useAi`;
  - `ai_image` only if `caps.aiImage && useAi`;
  - `stock` only if `caps.stock && useStock`.
  - Otherwise, fall back down the ladder `ai` → `ai_image` → `stock` → `text`.
- **Value ranges:** `musicVolume` within [0.05, 0.35]; `loudnessTarget` within [−20, −12]; `musicDuckDb` within
  [−18, 0].
- **Text:** `visualPrompt` ≤ 400 characters, `stockQuery` ≤ 80.
- **Locked fields:** whatever comes in `userLocked` is copied unchanged and never changes.
- **What the prompts must say:** answer only in JSON with the schema; don't copy text from the references; one
  `characterBeat` other than `none` at most every 2 scenes.

- [ ] **Step 1: Failing tests** with a fake `AgentLlm`:
  - a valid plan → `source: 'ai'`;
  - 3 scenes come back for 4 texts → 4, with the last one `auto`;
  - `route: 'ai'` with `caps.aiVideo=false` → `ai_image` or the next allowed;
  - attempt 3 → no `ai`/`ai_image`/`stock`;
  - `llm.json` returns `null` → `runDirectorAgent` returns `null`;
  - `directorPlanToBody` keeps the `variant` of `current.sceneMedia`;
  - the Producer with `userLocked.voiceId='x'` → `voiceId === 'x'` even if the LLM says something else;
  - `musicVolume: 2` → 0.35;
  - `rulesMix(3).sfxByScene` → `['boom', 'none', 'pop']`.

- [ ] **Step 2: Run and see them fail. Implement. Run and see them pass. Build with `tsc`. Commit.**

### Task 7: `produce-local` applies `sceneStyle` and `audioMix`

**Files:**
- Modify: `viral-factory-gateway/src/routes/render.ts` (body and the construction of `payload.scenes`)
- Modify: `viral-factory-gateway/src/engines/render/export-validator.ts` (`ExportProjectPayload.audioMix?`)
- Modify: `viral-factory-gateway/src/engines/render/ffmpeg-local.ts` (`loudnorm=I=` and the music ducking read from
  `audioMix`)
- Test: `viral-factory-gateway/src/engines/render/scene-style.test.ts` (new)

**Interfaces:**
- Consumes: `SceneStyle` (Task 6).
- Produces:
  - body `sceneStyle?: SceneStyle[]`, `audioMix?: { loudnessTarget?: number; musicDuckDb?: number }`;
  - `export function applySceneStyle(i: number, base: { transition; motion?; sfxTag }, style?: SceneStyle): { transition; motion?; sfxTag; applied: string[] }`,
    in `scene-style.ts` (new);
  - `result.agentStyleApplied: string[]` (what was applied and what was ignored).

- [ ] **Step 1: Failing tests.**
  - Without `style`, the same values as today (`fade`/`whip` alternating; `boom`/`pop`/`none`).
  - With `{ transition: 'zoom', sfx: 'whoosh' }` → those.
  - `motion` only applies if the scene is an image (the current `kenBurns` rule).
  - `buildLocalFfmpegArgs` with `audioMix.loudnessTarget: -14` → `loudnorm=I=-14`. Without it → `-16`, as today.

- [ ] **Step 2: Run and see them fail. Implement.** In `payload.scenes` (`render.ts`, around line 1600) the fixed
  values are replaced by `applySceneStyle(i, { … current values … }, body.sceneStyle?.[i])`.

- [ ] **Step 3: Run the tests (and `gateway.test.ts` with no new failures), build with `tsc`.** Nothing to commit here
  except the new files (`render.ts` and `ffmpeg-local.ts` already had changes from the owner).

### Task 8: Agents in the director flow (easy mode)

**Files:**
- Create: `viral-factory-gateway/src/engines/agents/plan-cache.ts` and `plan-cache.test.ts`
- Modify: `viral-factory-gateway/src/routes/director.ts` (`/brief`, `/produce`, `launch`)
- Modify: `viral-factory-gateway/src/app.ts` (pass `createAgentLlm(...)` in the route deps)
- Test: `viral-factory-gateway/src/routes/director-agents.test.ts` (new, with Fastify `inject` and a fake LLM)

**Interfaces:**
- Consumes: Tasks 5–7.
- Produces:
  - `export class PlanCache { put(licenseId: string, textHash: string, plan: DirectorPlanV2): string; get(licenseId: string, planId: string, textHash: string): DirectorPlanV2 | null }`.
    It lives in memory with a TTL of 2 h. `planId` = 12 random hex characters.
  - `export function hashText(t: string): string` (sha256, first 16 characters).
  - `/v1/director/brief` adds `plan?: DirectorPlanV2` and `planId?: string` to its current response.
  - `/v1/director/produce` accepts `planId?`.
  - The `agents` notes in `/produce` and `/retry` keep the shape `AgentNote[]`. Their `text` now describes what the AI
    did, or says «(reglas)».
  - The new field `agentsRun: { director: 'ai' | 'rules'; producer: 'ai' | 'rules' }` is added.

- [ ] **Step 1: Failing tests** in `director-agents.test.ts`:
  - `VF_AGENTS=off` → the `brief.body` sent to produce-local is identical (`deepEqual`) to the one produced today with
    the same input and a fixed storyboard;
  - `/brief` with the fake LLM → it returns `planId`;
  - `/produce` with that `planId` and the same text → the LLM is NOT called again for the Director (call counter);
  - `/produce` with `planId` but different text → it is called again;
  - the Director responds and the Producer gets `null` → `agentsRun: { director: 'ai', producer: 'rules' }` and the job
    is created;
  - `sceneOverrides` on scene 1 → that scene keeps the override even though the Director proposed something else.

- [ ] **Step 2: Run and see them fail. Implement.**
  - In `launch()`:
    1. `brief = buildBrief(...)`, as today.
    2. If `agentsEnabled()`, get the plan from the cache or from `runDirectorAgent`, which receives
       `radarBlock = useRadarFormulas ? getRadarV9PromptBlock(licenseId) : ''`.
    3. If there is a plan, `brief.body = { ...brief.body, ...directorPlanToBody(plan, brief.body) }`, then re-apply
       `sceneOverrides`.
    4. Run `runProducerAgent`. Its result fills only the body fields the user did not set, plus `audioMix`, and
       `sceneStyle[i].sfx` from `sfxByScene`.
    5. Any agent that returns `null` leaves things as they were.
  - Save the plan in the `run` so retries reuse it (no new call unless the attempt changes the allowed routes).
  - `planStoryboard` keeps being used when the Director agent returns `null`.

- [ ] **Step 3: Run the tests, the existing director tests (`director*.test.ts`), and `tsc`. Commit** the new files.

### Task 9: `/v1/agents/plan` and agents in AI Mode

**Files:**
- Create: `viral-factory-gateway/src/routes/agents.ts` and `agents.test.ts`
- Modify: `viral-factory-gateway/src/app.ts` (`registerAgentRoutes(app, deps)`)
- Modify: `src/studio/enginesClient.ts` (`agentsPlan(cfg, req)`), `src/components/CreateVideoPanel.tsx`,
  `src/components/ScenePlanEditor.tsx`

**Interfaces:**
- Produces:
  - `POST /v1/agents/plan` (license, 0 credits):
    - body `{ script: string; visualMood?: string; aspectRatio?: string; sceneMedia?: Array<SceneMediaSpec | null>; locked?: { voiceProvider?, voiceId?, subtitleStyle?, music? }; character?: boolean; useRadarFormulas?: boolean }`;
    - response `{ ok: true; planId: string; sceneMedia: SceneMediaSpec[]; sceneStyle: SceneStyle[]; mix: ProductionMix; agentsRun: { director: 'ai' | 'rules'; producer: 'ai' | 'rules' }; suggested: boolean[] }`.
    - `suggested[i]` is `true` if scene `i` was filled in by the Director (it came as `null` or `auto`).
  - `export async function agentsPlan(cfg: GatewayConfig, req: AgentsPlanRequest): Promise<AgentsPlanResponse>`.

- [ ] **Step 1: Failing tests** (route with `inject` and a fake LLM):
  - scene 0 sent as `{ kind: 'stock', query: 'x' }` → it comes back unchanged and `suggested[0] === false`;
  - scene 1 as `null` → `suggested[1] === true`;
  - with no license → 401;
  - `VF_AGENTS=off` → `agentsRun` is all `rules` and `sceneStyle` is equal to the current values.

- [ ] **Step 2: Implement the route.** The scene texts come from `planLocalProduction(script)`, the same as
  `/v1/render/produce-local/plan`.

- [ ] **Step 3: AI Mode.**
  - When it loads the scene plan, if `prefs.useAgents`, call `agentsPlan`.
  - `ScenePlanEditor` shows «sugerido por el Director IA» on the `suggested` scenes and fills them in only if the
    person has not touched them.
  - When it produces, it sends `sceneStyle`, `audioMix` and the mix fields not locked by the person.
  - Add a «Usar Director y Productor IA» checkbox, saved in `sharedCreatePrefs.useAgents`.
  - Test in `createVideoView.test.ts`: with `useAgents: false`, the body built for `submitProduceLocal` is equal to
    today's (extract the body builder as a pure function if it is not one already).

- [ ] **Step 4: `tsc` in both projects, tests. In the browser: AI Mode shows the suggestions. Commit** the new files.

## Phase 4 — Video Inspector and targeted retry

### Task 10: The video Inspector

**Files:**
- Create: `viral-factory-gateway/src/engines/agents/inspector-agent.ts` and `inspector-agent.test.ts`
- Create: `viral-factory-gateway/src/engines/agents/media-probe.ts` (keyframes and loudness with ffmpeg)
- Modify: `viral-factory-gateway/src/routes/agents.ts` (`POST /v1/agents/inspect/:jobId`)

**Interfaces:**
- Consumes: `AgentLlm`; `assessClip` (`clip-qc.ts`); the job's `result.timeline` (scenes with `durationSec` and
  `narration`) and `result.plan`.
- Produces:
  - `export interface InspectionIssue { scene: number; kind: 'unreadable_text' | 'off_topic' | 'character_blocks' | 'artifact' | 'black' | 'static' | 'loudness' | 'duration'; severity: 'low' | 'medium' | 'high'; fix: 'change_route' | 'new_prompt' | 'bump_variant' | 'move_character' | 'none'; detail: string }`
  - `export interface InspectionReport { score: number; passed: boolean; issues: InspectionIssue[]; evidence: { framesChecked: number; lufs?: number; durationSec?: number }; usedAi: boolean; meta?: AgentCallMeta[] }`
  - `export function pickKeyframeTimes(scenes: Array<{ durationSec: number }>, max = 8): Array<{ scene: number; t: number }>`:
    the middle of each scene. With more than `max` scenes: the first, the last, and the rest spread evenly.
  - `export function technicalScore(m: { clipFlags: string[][]; lufs?: number; durationSec?: number; expectedSec: number }): { score: number; issues: InspectionIssue[] }`:
    starts at 100; −25 per `mostly_black`/`unreadable` scene; −10 per `static`/`low_motion`; −10 if `lufs` is outside
    [−19, −13]; −10 if the duration differs from the expected one by more than 15 %. Never below 0.
  - `export async function inspectVideo(llm: AgentLlm, input: { videoPath: string; scenes: Array<{ text: string; durationSec: number; prompt?: string }>; character: boolean; env?: NodeJS.ProcessEnv }, probe: MediaProbe): Promise<InspectionReport>`
  - `export interface MediaProbe { frameJpeg(videoPath: string, t: number, width: number): Promise<Buffer>; loudness(videoPath: string): Promise<number | undefined>; duration(videoPath: string): Promise<number | undefined> }`
    with its real implementation in `media-probe.ts` (`-ss t -frames:v 1 -vf scale=512:-2`, `ebur128=peak=true`).
  - Final score with vision = `round(0.5 * technical + 0.5 * mean of the per-frame scores (0–100))`. `passed` =
    `score >= VF_INSPECTOR_MIN_SCORE`.
  - Only with `VF_INSPECTOR_TRANSCRIBE=on`: transcribe the final audio (the same engine as `/v1/ai/transcribe`). If
    fewer than 70 % of the script's words appear, add the issue `kind: 'duration'`, `fix: 'none'` and `detail` «la voz
    no dice el guion completo». Test: with it off, the transcriber is never called.
  - Route: license required; only the license's own jobs that are `completed`; otherwise 404/409. It saves into
    `job.result.inspection` and returns `{ ok: true; inspection }`.

- [ ] **Step 1: Failing tests** with a fake `MediaProbe` and LLM:
  - `pickKeyframeTimes` with 1 scene → 1; with 12 → 8, including 0 and 11;
  - `technicalScore` with no flags and good values → 100; with one `mostly_black` → 75;
  - with no vision (`VF_INSPECTOR_VISION=off`) → `usedAi: false` and the score is the technical one;
  - a vision issue with severity `high` → appears in `issues` with its `fix`;
  - route: another license's job → 404; a job that is not finished → 409.

- [ ] **Step 2: Run and see them fail. Implement. Run and see them pass. Build with `tsc`. Commit.**

### Task 11: Targeted retry

**Files:**
- Modify: `viral-factory-gateway/src/routes/director.ts` (`/v1/director/retry`)
- Create: `viral-factory-gateway/src/engines/agents/targeted-fix.ts` and `targeted-fix.test.ts`

**Interfaces:**
- Consumes: `InspectionReport` (Task 10), `DirectorPlanV2`.
- Produces:
  - `export function applyInspectionFixes(plan: DirectorPlanV2, issues: InspectionIssue[], caps: LadderCapabilities): DirectorPlanV2`:
    - `change_route` moves the scene one step down the ladder;
    - `new_prompt` marks the scene to be rewritten (an empty `visualPrompt` makes the Director call fill it in);
    - `bump_variant` → `+1` to the variant;
    - `move_character` → `characterBeat: 'none'` on that scene.
  - The `/retry` response adds `targeted: boolean`.
  - The run counts `targetedRetries`.

- [ ] **Step 1: Failing tests.**
  - `applyInspectionFixes`:
    - `change_route` on a scene `ai_image` → `stock` (if `caps.stock`);
    - `move_character` → `none`;
    - an issue on a non-existent scene → ignored.
  - Route:
    - a completed job with no QC flags but with a saved `inspection.passed=false` → 202 and `targeted: true`, with the
      same `attempt` / strategy;
    - an inspection sent in the body → ignored (with no saved inspection the response is the current 409 «Ese vídeo
      no necesita reintento»);
    - a second targeted retry beyond `VF_INSPECTOR_MAX_RETRIES` → 409 with a «ya se corrigió» message and no credits
      charged;
    - a failed job → the current behaviour (strategy step).

- [ ] **Step 2: Run and see them fail. Implement. Run and see them pass. Build with `tsc`. Commit** the new files.

### Task 12: The «Informe del equipo» in the Studio

**Files:**
- Create: `src/components/TeamReport.tsx`; `src/studio/teamReport.ts` and `teamReport.test.ts`
- Modify: `src/components/EasyCreatePanel.tsx`, `src/components/CreateVideoPanel.tsx`,
  `src/studio/enginesClient.ts` (`inspectJob(cfg, jobId)`)

**Interfaces:**
- Produces:
  - `export function teamReportLines(input: { agents?: AgentNote[]; agentsRun?: {…}; inspection?: InspectionReport; character?: { note?: string } }): Array<{ who: 'Director' | 'Productor' | 'Inspector' | 'Personaje'; source: 'IA' | 'reglas'; text: string }>`
  - `export function shouldAutoFix(inspection: InspectionReport | undefined, autoFix: boolean, targetedDone: number, max: number): boolean`
  - `<TeamReport job={…} onFix={() => void} autoFix={boolean} />`

- [ ] **Step 1: Failing tests** in `teamReport.test.ts`:
  - a line per agent with `source` correct;
  - an inspection that passes → an Inspector line «Nota N/100 · aprobado»;
  - `shouldAutoFix`:
    - with `passed: true` → `false`;
    - failed with `autoFix: true` and 0 retries → `true`;
    - with 1 retry and `max` 1 → `false`.

- [ ] **Step 2: Run and see them fail. Implement.**
  - When the job finishes, the Studio calls `inspectJob`.
  - `TeamReport` shows the lines and the issues.
  - The «Corregir con el Inspector» button calls `directorRetry` in easy mode. In AI Mode it re-submits
    `produce-local` with `applyInspectionFixes` already applied through `/v1/agents/plan`. If that turns out to be too
    much work, AI Mode only shows the report and the button opens easy mode; record which way it went in the task
    report.
  - The «Corregir automáticamente» checkbox (on by default) uses `shouldAutoFix`.

- [ ] **Step 3: `tsc`, tests. In the browser: a real production in easy mode shows the report and the score. Commit**
  the new files.

## Phase 5 — System Inspector

### Task 13: `/v1/agents/system-check` and the «Estado del equipo» panel

**Files:**
- Create: `viral-factory-gateway/src/engines/agents/system-inspector.ts` and `system-inspector.test.ts`
- Modify: `viral-factory-gateway/src/routes/agents.ts`
- Create: `src/components/TeamStatusPanel.tsx`
- Modify: `src/components/TopBar.tsx` (button next to the Gateway indicator)

**Interfaces:**
- Produces:
  - `export interface SystemCheckItem { id: 'ffmpeg' | 'ffprobe' | 'voices' | 'stock' | 'ai_text' | 'ai_vision' | 'ai_image' | 'ai_video' | 'characters' | 'radar' | 'quota'; status: 'ok' | 'warn' | 'fail'; detail: string; fix?: string }`
  - `export async function collectSystemCheck(deps: { inject: (url: string) => Promise<unknown>; llm: AgentLlm; gatewayDir: string; ffmpegBin: string }): Promise<SystemCheckItem[]>`:
    - reuses `/v1/director/health`, `/v1/render/produce-local/capabilities` and `loadCharacterCatalog`;
    - catalog duplicates (the same `file` under several `id`s) → `warn`, with the list.
  - `export async function explainSystemCheck(llm: AgentLlm, items: SystemCheckItem[]): Promise<{ summary: string; source: 'ai' | 'rules' }>`.
    The rules version: «X de Y funcionan» plus each `fix`.
  - `GET /v1/agents/system-check` (license, 0 credits) → `{ ok: true; items; summary; source }`.

- [ ] **Step 1: Failing tests:**
  - a catalog with 2 `id`s pointing at the same file → `characters.status === 'warn'`;
  - no ffmpeg → `ffmpeg.status === 'fail'` with a `fix`;
  - `explainSystemCheck` with no AI → `source: 'rules'` and the summary includes «de».

- [ ] **Step 2: Implement it. Panel:** traffic lights plus the summary, refreshed when opened.

- [ ] **Step 3: `tsc` in both projects, tests, browser check. Commit** the new files.

### Task 13b: The «Sala de control de agentes» (live monitor)

**Files:**
- Modify: `viral-factory-gateway/src/routes/agents.ts` (activity routes)
- Modify: `viral-factory-gateway/src/routes/director.ts`, `src/routes/render.ts` (produce-local) and `agents.ts`
  (stage events)
- Create: `viral-factory-gateway/src/routes/agents-activity.test.ts`
- Create: `src/studio/agentActivity.ts` and `agentActivity.test.ts` (pure state reducer)
- Create: `src/hooks/useAgentActivity.ts`, `src/components/agents/ControlRoom.tsx`,
  `src/components/agents/AgentStation.tsx`, `src/components/agents/controlRoom.css`
- Modify: `src/App.tsx` (mounts `<ControlRoom />` once, floating)

**Interfaces:**
- Consumes: `activityBus`, `ActivityEvent` (Task 5).
- Produces:
  - `GET /v1/agents/activity?after=N` (license) → `{ ok: true; events: ActivityEvent[]; nextAfter: number }`, with no
    `licenseId` in each event.
  - `GET /v1/agents/activity/stream` (license; the token can also come as `?token=` because `EventSource` can't send
    headers):
    - `text/event-stream`;
    - one `event: activity` per event;
    - `: ping` every 15 s;
    - closes and unsubscribes when the client leaves.
  - Stage events:
    - `director.ts` emits `stage: 'script'`, then `'director'`, then `'producer'`, with
      `handoff` + `to: 'producer'` when passing the plan along;
    - `produce-local` emits `stage: 'render'` at the start and at the end;
    - `/inspect` emits `stage: 'inspector'`;
    - a targeted retry emits `stage: 'fix'`;
    - the Guardian emits `agent: 'guardian'` on every `system-check`.
  - `export interface ControlRoomState { agents: Record<AgentId, { state: AgentState; last?: string; provider?: string; ms?: number; history: ActivityEvent[] }>; stages: Record<PipelineStage, { status: 'pending' | 'active' | 'done' | 'skipped'; ms?: number }>; log: ActivityEvent[]; quotaLeft?: number; budget?: { used: number; max: number }; jobId?: string; lastSeq: number; handoffs: Array<{ from: AgentId; to: AgentId; at: number }> }`
  - `export function reduceActivity(s: ControlRoomState, e: ActivityEvent, now: number): ControlRoomState` and
    `export const initialControlRoom: ControlRoomState`.
  - `useAgentActivity(cfg)`:
    - SSE through `EventSource`;
    - if it fails twice, polling every 3 s with `after`;
    - only while the tab is visible.

**Look** (exact copy fixed by the spec):
- Title «Sala de control». Live badge «● en vivo», or «○ sin conexión».
- Station names: «Director», «Productor», «Inspector», «Guardián».
- State labels:

  | State | Label |
  |---|---|
  | `idle` | en reposo |
  | `thinking` | pensando… |
  | `working` | trabajando |
  | `handoff` | pasando el trabajo |
  | `done` | listo |
  | `rules` | reglas |
  | `error` | error |

- Stages: «Guion ▸ Director ▸ Productor ▸ Render ▸ Inspector ▸ Ajuste».

**Style:**
- Dark glass: `backdrop-filter: blur(14px)`, a translucent background over the Studio colours (`src/ui/styles.ts`).
- Animated orb per state:
  - `idle` breathes over 4 s;
  - `thinking` pulses over 1.2 s;
  - `working` shows a progress ring;
  - `rules` turns amber;
  - `error` turns red.
- Each handoff moves a light along the line between stations (CSS animation of 900 ms).
- With `prefers-reduced-motion: reduce`, there are no animations, only colours.
- Collapsed: a 320 px chip in the bottom-right corner. Expanded: a full-screen overlay. The «⤢» button toggles between
  them, and the choice is saved in `vf_control_room_ui`.
- Clicking a station opens its last 10 decisions.
- Before writing the component, use the `frontend-design:frontend-design` skill.

- [ ] **Step 1: Failing tests.**
  - `agentActivity.test.ts`:
    - `thinking` from the Director → `agents.director.state === 'thinking'`;
    - `handoff` with `to: 'producer'` → adds to `handoffs`, and the Producer goes to `working`;
    - `stage: 'render'` → `stages.render.status === 'active'`, and the earlier stages become `done`;
    - a new `jobId` → resets `stages`;
    - `log` keeps at most 50 events;
    - a repeated or older `seq` → ignored.
  - `agents-activity.test.ts`:
    - no license → 401;
    - `?after` filters;
    - another license's events don't show up;
    - the stream sends a `text/event-stream` header and at least one emitted event. Use a real socket with
      `app.listen({ port: 0 })`, because `inject` doesn't read open streams.

- [ ] **Step 2: Run and see them fail. Implement the routes, the stage events, the reducer, the hook and the
  components.**

- [ ] **Step 3: `tsc` in both projects and the tests.**
  - In the built-in browser, with the token: start an easy-mode production.
  - Check that the stations change state, that the handoff light moves, and that the log fills in.
  - Take a screenshot of the expanded view as evidence.
  - Check with reduced motion emulated.

- [ ] **Step 4: Commit** the new files.

## Phase 6 — Polish and real checks

### Task 14: Close-out

**Files:**
- Modify: `ARCHITECTURE.md`, `MODULOS_Y_CLAVES.md` (agents section and the `.env` variables)
- Modify: `viral-factory-gateway/.env.example` if it exists (the new variables, commented out)

- [ ] **Step 1: Pending ASS test.**
  - Investigate the `gateway.test.ts` failure («Windows FFmpeg (3) … ASS subtitles», regex
    `/Dialogue: 1,.*Guarda este video/`) using `superpowers:systematic-debugging`.
  - If it is a change in behaviour from the owner's uncommitted edits, **do not touch it**: report it.
  - If it is a regression from this plan, fix it.

- [ ] **Step 2: Full test suite.**
  - Gateway: `PATH="$(dirname "$NODE"):$PATH" npm test`. Expected: everything passes except the ASS test, if Step 1
    left it as the owner's.
  - Studio: all the `src/studio/*.test.ts` files.

- [ ] **Step 3: Real end-to-end runs.**
  - Restart the Gateway (`node dist/server.js`, with the FFmpeg variables of the `.bat`).
  - Produce with the license token from `.env` (never printed):
    1. Easy mode with agents and a character.
    2. The same text with `VF_AGENTS=off`.
    3. AI Mode with agents and a character.
  - Save the reports and the keyframes in `viral-factory-gateway/data/agentes-e2e-20261217/`.
  - Check that the character shows up in the videos that have one, that the inspection exists, and that video 2 has
    `agentsRun` all `rules`.

- [ ] **Step 4: Docs.** Update `ARCHITECTURE.md` and `MODULOS_Y_CLAVES.md`: the team of agents, the routes, the
  variables, and what happens without AI.

- [ ] **Step 5: Commit** the docs and anything new not yet committed. Write a final report listing which files were
  left modified but not committed because they already had the owner's changes.

---

## Phase 7 — Professional finish for social (owner request, 2026-12-18)

The owner's request, verbatim summary: the MP4 must leave VFS with a professional finish ready for TikTok, Reels and Shorts, without rebuilding the project or breaking what already works (`127.0.0.1:8787`, local FFmpeg, the `remote_gpu` / `comfyui` connectors and the current fallback chain).

Problems seen in the last render (`video_1.mp4`, 50.6 s):
- the inspector only runs after the MP4 is generated;
- the voice reads literal instructions from the prompt;
- scenes unrelated to the narration;
- 16:9 clips with blurred bars;
- slow pacing.

Root causes found in the code:
- `produce-local` (AI Mode) narrates `sanitizeNarrationText(body.script)` with no instruction detection. `analyzePastedText` only runs in the director route.
- `needsBlurFit` (ffmpeg-local.ts ~786) blurs EVERY off-ratio source (ratio > 1.3). In 9:16, every 16:9 stock clip therefore becomes a blurred letterbox.
- Stock candidates are taken in provider order, with no relevance score against the scene.
- QC and vision only run after export.

Global for this phase:
- Every new behaviour sits behind `finishPreset: 'social_pro'`, an additive produce-local body field. Without it, the output is identical to today.
- The Studio sends `finishPreset: 'social_pro'` for 9:16 in easy mode and AI Mode. It is controlled by a shared pref `socialFinish`, default on, with the checkbox «Acabado profesional para redes».
- The script gate (Task 15) applies always. That is the owner's explicit requirement: block the render if meta text remains.

### Task 15: Script gate before TTS
- Create `viral-factory-gateway/src/engines/render/script-polish.ts` and its test.
- `export async function polishScript(llm: AgentLlm | null, raw: string, opts: { purpose?: string; targetSec?: number; trace?: AgentTrace }): Promise<{ narration: string; source: 'clean' | 'ai' | 'rules'; changed: boolean; removed: string[]; blocked?: string }>`
- Behaviour:
  1. Run `analyzePastedText`.
  2. If the kind is `script` and no sentence is meta, return it unchanged with `source: 'clean'`.
  3. Otherwise make one LLM call returning JSON `{ narration }`, in natural Spanish. The prompt asks for:
     - a hook in the first sentence;
     - short sentences of 8–14 words;
     - a closing line or CTA;
     - about `wordsForDuration(targetSec)` words;
     - no stage directions;
     - no "escena", "plano", "voz en off", "narración", "mostrar" and the like;
     - no copying of instructions.
  4. Validate the result: no sentence may satisfy `isDirective`, and none may match the exported `META_RESIDUE` regex.
  5. If the AI is unavailable or fails, the rules fallback keeps only the spoken sentences.
  6. If the result is still empty or meta, return `blocked` with a Spanish message explaining what to change.
- In `produce-local` (render.ts, before `planLocalProduction` in both the preview plan and produce routes):
  - polish the script;
  - if `blocked`, answer 422 `{ ok:false, code:'script_has_instructions', error, removed }` with no charge;
  - otherwise narrate the polished text;
  - `result.script = { source, changed, removed }`.
- The director route: when the input is `mixed` and an LLM is available, polish the narration through the same function.
- Activity bus: stage `script`.
- Tests:
  - the owner's sample: «Mostrar un amanecer… Explicar por qué… Narración en español…» comes out with no directives;
  - the blocked case;
  - a clean script passes through unchanged;
  - the produce-local 422.

### Task 16: Relevance-ranked media and pre-render QC (preflight)
- Create `viral-factory-gateway/src/engines/render/media-relevance.ts` and its test:
  - `sceneKeywords(text, extraQuery?)`: Spanish stopwords removed; reuse `query-smart.ts` where it fits.
  - `scoreCandidate(c: { title?; tags?; alt?; url; width?; height?; durationSec? }, kw, aspect)`:
    - 0–100: keyword overlap 60 %, orientation match 25 % (portrait for 9:16), resolution 15 %.
    - `MIN_RELEVANCE = 35`.
  - `rankCandidates(...)`.
- In the produce-local stock path, under `social_pro`:
  - rank the candidates and drop those under the minimum;
  - try the next candidate, then fall down the existing route ladder;
  - record the scores in the scene report.
- Create `viral-factory-gateway/src/engines/agents/preflight-qc.ts` and its test:
  - After the media are resolved and BEFORE export, for each scene: run `assessClip` on local clips (black, static, unreadable), plus an optional vision relevance check of 1 mid frame against the narration.
  - Vision runs in batches of 2, at most 4 calls, using the same `framesSeen` validation as the inspector.
  - Results are cached in `data/qc-cache.json`, keyed by `sha256(mediaUrl + sceneText)`, with a TTL of 7 days.
  - Failing scenes get ONE selective re-resolve: next candidate, then variant +1, then the next route.
  - The outcome goes in `result.preflight = { scenes: [{ scene, ok, reasons, score }], retried: number[], usedAi }`.
  - Activity events go out with `agent: 'inspector', stage: 'inspector'` before stage `render`.
- The post-render inspector (agents.ts inspect route) reuses the preflight evidence: frames already checked are not re-sent to vision.

### Task 17: Native vertical framing (no blurred letterbox)
In ffmpeg-local.ts:
- Add `chooseFraming(srcW, srcH, W, H, kind, preset)`, returning `'native' | 'cover' | 'cover_pan' | 'blur'`.
- Under `social_pro`:
  - cover-scale and centre-crop to fill;
  - for landscape VIDEO in 9:16 use `cover_pan`, a slow horizontal drift of the crop window across ≤ 30 % of the spare width over the clip;
  - stills keep the Ken Burns zoom, but subtler (1.00→1.06);
  - `blur` is used only when the cover crop would upscale the source more than 2.2× (low-res) or the source is extreme (ratio > 2.6).
- Without the preset, keep `needsBlurFit` exactly as it is.
- Media search ranking (Task 16) already prefers portrait.
- Tests: args for each framing; preset off → byte-identical args.

### Task 18: Modern montage and finish
Under `social_pro`:
- Pacing: split scenes longer than 4.2 s into 2 shots (second shot: alternate crop offset or zoom on the same media, or the next ranked candidate if one exists). Average shot length ≤ 3.5 s.
- Transitions: xfade 0.15–0.2 s, choosing cut, whip or zoom; no fades longer than 0.25 s.
- Subtitles:
  - dynamic word-by-word highlight using the existing hormozi style;
  - placed in the social safe zone: centre band around 60–72 % of the height, clear of the bottom 18 % and the right 12 %;
  - ≤ 3 words per line, large bold font with an outline.
- `subtitleBandFor` takes the preset so the character layer stays clear of the new band.
- Audio: target −14 LUFS (TP −1); music bed ducking is stronger (`musicDuckDb` −6 by default); short fades at the start and end; SFX on cuts as today.
- Studio:
  - the `socialFinish` pref and checkbox in easy mode and AI Mode;
  - send `finishPreset: 'social_pro'` for 9:16;
  - the director brief body sets it from `DirectorInput.finishPreset`.
- Tests:
  - args with the preset: shot split, xfade duration, ASS `MarginV`/alignment, loudnorm `I=-14`;
  - preset off → identical.

### Task 19: Verification
- Real runs on the Gateway with ffmpeg and the owner's token from `.env` (never printed), free routes only:
  1. easy mode with the owner-style directive prompt, `social_pro`;
  2. AI Mode with the same text;
  3. the same text with the preset off, for comparison.
- Measure and report for each:
  - narration text: no meta;
  - framing counts: cover vs blur;
  - average shot length;
  - integrated LUFS;
  - preflight rejections and retries;
  - the inspector score.
- Save the evidence in `viral-factory-gateway/data/acabado-pro-20261218/`, including 3 keyframes per video.
- Full test suites and both tsc runs.
- Update `ARCHITECTURE.md` with the finish pipeline.
