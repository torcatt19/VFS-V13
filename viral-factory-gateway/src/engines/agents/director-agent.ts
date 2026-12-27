/**
 * Agente Director: decide por escena la ruta visual, el movimiento, la transición y el gesto del personaje.
 * Función pura: el cliente de IA llega inyectado; si devuelve null el llamador usa las reglas actuales.
 */
import { STRATEGIES, type PurposeId } from '../render/director.js';
import { castPrefix, MAX_CAST_REFS, type CastMember } from '../render/ai-keyframe.js';
import { maxAiScenes } from '../render/ai-scene-budget.js';
import type { BlenderSceneSpec, LadderCapabilities, SceneMediaSpec } from '../render/scene-media.js';
import type { AgentCallMeta, AgentLlm, AgentTrace, SceneStyle } from './types.js';

export type DirectorRoute = 'ai' | 'ai_image' | 'stock' | 'blender' | 'text' | 'auto';
export type DirectorMotion = 'zoom_in' | 'zoom_out' | 'pan_right' | 'static';
export type DirectorTransition = 'cut' | 'whip' | 'zoom' | 'fade';
export type CharacterBeat = 'none' | 'enter' | 'pause_side' | 'walk_across';
/** Escena dibujada con Blender (solo con ruta "text"): concepto animado o gesto del stickman. */
export const DRAWINGS = ["growth", "network", "stickman_explain", "stickman_talk", "stickman_point", "stickman_think", "stickman_surprise", "stickman_celebrate", "stickman_walk", "stickman_shrug"] as const;
export type Drawing = (typeof DRAWINGS)[number];

export interface DirectorScenePlan {
  route: DirectorRoute;
  visualPrompt: string;
  stockQuery: string;
  /** 1-3 búsquedas de stock en inglés (literal, otra forma de mostrar la acción, detalle); la primera es stockQuery. Vacía si no hay ninguna. */
  stockQueries: string[];
  motion: DirectorMotion;
  transition: DirectorTransition;
  characterBeat: CharacterBeat;
  /** Otra época o mundo imaginado: no hay archivo real que lo cuente. */
  unreal?: boolean;
  why: string;
  /** Dibujo elegido a propósito por el Director (solo con route "text"). */
  drawing?: Drawing;
  /** Variante (0..5) fijada por un reintento dirigido; si falta, se conserva la actual. */
  variant?: number;
  /** Escena 3D estructurada que el Director entrega al motor Blender. */
  blenderScene?: BlenderSceneSpec;
  /** Personajes recurrentes que se ven en la escena, con su aspecto fijo (de ellos sale la ficha visual). */
  cast?: CastMember[];
  /** Continúa sin salto la toma IA anterior (mismo lugar y misma acción). */
  continues?: boolean;
  /** Clip real de Video Remix elegido opcionalmente por el Director (solo URLs autorizadas). */
  remixClipId?: string;
  remixClipUrl?: string;
}
export interface DirectorPlanV2 {
  scenes: DirectorScenePlan[];
  style: string;
  hookTreatment: string;
  pacing: 'fast' | 'balanced' | 'slow';
  source: 'ai' | 'rules';
  meta?: AgentCallMeta;
}
export interface DirectorInput {
  visualBrief?: string;
  audioMode?: 'voice_and_sfx' | 'sfx_only' | 'muted';
  sceneTexts: string[];
  purpose: PurposeId;
  platform: string;
  caps: LadderCapabilities;
  attempt: number;
  radarBlock: string;
  /** Estilo visual que pidió la persona en el Modo director. */
  direction?: string;
  character: boolean;
  trace?: AgentTrace;
  /** Contexto opcional de clips reales de Video Remix disponibles para que el Director decida si usarlos o no. */
  remixBlock?: string;
  remixClips?: Array<{ id: string; url: string; label: string; durationSec: number }>;
}

const ROUTES: DirectorRoute[] = ['ai', 'ai_image', 'stock', 'blender', 'text', 'auto'];
const MOTIONS: DirectorMotion[] = ['zoom_in', 'zoom_out', 'pan_right', 'static'];
const TRANSITIONS: DirectorTransition[] = ['cut', 'whip', 'zoom', 'fade'];
const BEATS: CharacterBeat[] = ['none', 'enter', 'pause_side', 'walk_across'];
const PACINGS: DirectorPlanV2['pacing'][] = ['fast', 'balanced', 'slow'];

const pick = <T extends string>(v: unknown, list: readonly T[]): T | undefined => typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : undefined;
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const defaultTransition = (i: number): DirectorTransition => (i % 2 === 0 ? 'fade' : 'whip');

const BLENDER_ENVIRONMENTS = ['city', 'interior', 'lab', 'landscape', 'studio', 'product_stage', 'road'] as const;
const BLENDER_CAMERAS = ['wide', 'push_in', 'orbit', 'tracking', 'aerial', 'static'] as const;
const BLENDER_LIGHTING = ['daylight', 'golden_hour', 'night', 'neon', 'studio', 'soft'] as const;
const BLENDER_ANIMATIONS = ['none', 'turntable', 'drive_by', 'flythrough', 'assembly', 'idle'] as const;
const BLENDER_STYLES = ['cinematic', 'realistic', 'stylized', 'sci_fi', 'advertising'] as const;
const BLENDER_OBJECTS = ['building', 'vehicle', 'product', 'table', 'machine', 'person', 'tree', 'rock', 'light', 'sign'] as const;

function normalizeBlenderScene(raw: unknown): BlenderSceneSpec | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;

  if (!pick(o.environment, BLENDER_ENVIRONMENTS) ||
      !pick(o.camera, BLENDER_CAMERAS) ||
      !pick(o.lighting, BLENDER_LIGHTING) ||
      !pick(o.animation, BLENDER_ANIMATIONS) ||
      !pick(o.style, BLENDER_STYLES) ||
      !Array.isArray(o.objects) || o.objects.length > 12) return undefined;

  const objects: BlenderSceneSpec['objects'] = [];
  for (const item of o.objects) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined;
    const obj = item as Record<string, unknown>;
    const type = pick(obj.type, BLENDER_OBJECTS);
    if (!type) return undefined;
    if (obj.description !== undefined && typeof obj.description !== 'string') return undefined;

    const description = typeof obj.description === 'string'
      ? obj.description.trim().slice(0, 60)
      : '';

    objects.push(description ? { type, description } : { type });
  }

  return {
    environment: pick(o.environment, BLENDER_ENVIRONMENTS)!,
    camera: pick(o.camera, BLENDER_CAMERAS)!,
    lighting: pick(o.lighting, BLENDER_LIGHTING)!,
    animation: pick(o.animation, BLENDER_ANIMATIONS)!,
    style: pick(o.style, BLENDER_STYLES)!,
    objects,
  };
}

/** Rutas permitidas según capacidades y estrategia del intento. */
function allowedRoutes(caps: LadderCapabilities, attempt: number): Record<DirectorRoute, boolean> {
  const s = STRATEGIES[Math.min(Math.max(Math.floor(attempt) || 1, 1), STRATEGIES.length) - 1];
  return { ai: caps.aiVideo && s.useAi, ai_image: caps.aiImage && s.useAi, stock: caps.stock && s.useStock, blender: caps.blender === true, text: true, auto: true };
}
const LADDER: DirectorRoute[] = ['ai', 'ai_image', 'stock', 'text'];
function resolveRoute(route: DirectorRoute, ok: Record<DirectorRoute, boolean>): DirectorRoute {
  if (route === 'blender') return ok.blender ? 'blender' : 'auto';
  if (route === 'auto') return 'auto';
  for (const r of LADDER.slice(LADDER.indexOf(route))) if (ok[r]) return r;
  return 'text';
}

function drawingFor(o: Record<string, unknown>): Drawing | undefined {
  return pick(o.drawing, DRAWINGS);
}

/** stockQuery + stockQueries: máx. 3, sin vacías ni repetidas; la primera es stockQuery. Sin ninguna, []. */
function normalizeStockQueries(single: unknown, many: unknown): string[] {
  const out: string[] = [];
  for (const q of [single, ...(Array.isArray(many) ? many : [])]) {
    const t = str(q, 80);
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
    if (out.length === 3) break;
  }
  return out;
}

function normalizeScene(raw: unknown, i: number, ok: Record<DirectorRoute, boolean>, remixById: Map<string, string>): DirectorScenePlan {
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const requested = pick(o.route, ROUTES) ?? 'auto';
  const blenderScene = requested === 'blender' ? normalizeBlenderScene(o.blenderScene) : undefined;
  const safeRequested: DirectorRoute = requested === 'blender' && !blenderScene ? 'auto' : requested;
  const route = resolveRoute(safeRequested, ok);

  const rawRemixId = typeof o.remixClipId === 'string' ? o.remixClipId.trim() : '';
  const remixClipUrl = rawRemixId && remixById.has(rawRemixId) ? remixById.get(rawRemixId) : undefined;
  const stockQueries = normalizeStockQueries(o.stockQuery, o.stockQueries);
  return {
    route,
    visualPrompt: str(o.visualPrompt, 400),
    stockQuery: stockQueries[0] ?? '',
    stockQueries,
    motion: pick(o.motion, MOTIONS) ?? 'zoom_in',
    transition: pick(o.transition, TRANSITIONS) ?? defaultTransition(i),
    characterBeat: pick(o.characterBeat, BEATS) ?? 'none',
    why: str(o.why, 200),
    ...(drawingFor(o) ? { drawing: drawingFor(o) } : {}),
    ...(route === 'blender' && blenderScene ? { blenderScene } : {}),
    ...(remixClipUrl ? { remixClipId: rawRemixId, remixClipUrl } : {}),
  };
}

/**
 * El modelo no siempre respeta los topes del prompt: aquí se imponen. Como máximo 2 maquetas "blender", nunca seguidas, y no
 * más de un tercio de las escenas dibujadas (blender + text). Las sobrantes pasan a "auto" (vídeo de archivo / IA).
 */
function limitDrawnRoutes(scenes: DirectorScenePlan[], ok: Record<DirectorRoute, boolean>): void {
  if (!ok.stock && !ok.ai_image && !ok.ai) return; // sin recursos reales no hay a qué cambiar
  const maxDrawn = Math.max(1, Math.floor(scenes.length / 3));
  let blender = 0;
  let drawn = 0;
  scenes.forEach((s, i) => {
    if (s.remixClipUrl) return;
    if (s.route !== 'blender' && s.route !== 'text') return;
    // El arranque (escena 1) va con imagen real o de IA: un dibujo no retiene a nadie en los primeros segundos.
    if (i === 0) { s.route = 'auto'; delete s.blenderScene; delete s.drawing; return; }
    const tooMany3d = s.route === 'blender' && (blender >= 2 || scenes[i - 1]?.route === 'blender');
    if (tooMany3d || drawn >= maxDrawn) {
      s.route = 'auto';
      delete s.blenderScene;
      delete s.drawing;
      return;
    }
    drawn++;
    if (s.route === 'blender') blender++;
  });
}

/**
 * Personajes constantes por código: los que salen en 2 o más escenas llevan SIEMPRE la misma descripción al principio del prompt,
 * y sus escenas van a vídeo IA si lo hay (en un banco de archivo no existe ese mismo personaje dos veces).
 */
function applyRecurringCast(scenes: DirectorScenePlan[], raw: Record<string, unknown>, ok: Record<DirectorRoute, boolean>): void {
  const looks = new Map<string, string>();
  for (const c of Array.isArray(raw.characters) ? raw.characters.slice(0, 6) : []) {
    const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const id = str(o.id, 40).toLowerCase();
    const look = str(o.look, 220).replace(/[.\s]+$/, '');
    if (id && look.length >= 10) looks.set(id, look);
  }
  if (!looks.size) return;
  const casts = scenes.map((_, i) => {
    const list = ((raw.scenes as unknown[])[i] as { cast?: unknown } | undefined)?.cast;
    return [...new Set((Array.isArray(list) ? list : []).map((x) => str(x, 40).toLowerCase()))].filter((id) => looks.has(id));
  });
  const recurring = new Set([...looks.keys()].filter((id) => casts.filter((c) => c.includes(id)).length >= 2));
  scenes.forEach((s, i) => {
    const here = casts[i].filter((id) => recurring.has(id)).slice(0, MAX_CAST_REFS).map((id): CastMember => ({ id, look: looks.get(id) as string }));
    if (!here.length || s.remixClipUrl) return;
    s.cast = here;
    s.visualPrompt = `${castPrefix(here)}${s.visualPrompt}`.trim().slice(0, 1150);
    if (ok.ai) { s.route = 'ai'; delete s.blenderScene; delete s.drawing; }
  });
}

/**
 * El vídeo IA es el motor principal: las escenas que el Director deja abiertas ("auto") o resueltas con una foto animada pasan a él,
 * y siempre hay al menos una toma (el gancho). Lo que eligió a propósito como archivo real o dibujo se respeta: son sus apoyos.
 */
function leadWithAiVideo(scenes: DirectorScenePlan[], raw: Record<string, unknown>, ok: Record<DirectorRoute, boolean>): void {
  if (!ok.ai) return;
  let left = maxAiScenes() - scenes.filter((s) => s.route === 'ai').length;
  // Otra época o mundo imaginado: un vídeo de archivo de hoy contradice la historia.
  scenes.forEach((s, i) => {
    if (s.remixClipUrl) return;
    const setting = ((raw.scenes as unknown[])[i] as { setting?: unknown } | undefined)?.setting;
    if (left > 0 && s.route !== 'ai' && s.route !== 'text' && s.visualPrompt && ['past', 'future', 'imagined'].includes(String(setting))) { s.route = 'ai'; delete s.blenderScene; left--; }
  });
  for (const s of scenes) if (!s.remixClipUrl && left > 0 && (s.route === 'auto' || s.route === 'ai_image') && s.visualPrompt) { s.route = 'ai'; left--; }
  if (left > 0 && scenes[0]?.visualPrompt && !scenes[0].remixClipUrl && !scenes.some((s) => s.route === 'ai')) scenes[0].route = 'ai';
}

const STORY_SETTINGS = ['past', 'future', 'imagined'];

/**
 * Mezcla de herramientas: en un guion de hoy, como mucho la mitad de las escenas son tomas IA (más solo si ocurren en otra época o en un
 * mundo imaginado), y nunca más del tope por vídeo. Las que sobran pasan a su mejor apoyo: archivo real, dibujo o imagen.
 */
function balanceWithSupports(scenes: DirectorScenePlan[], raw: Record<string, unknown>, ok: Record<DirectorRoute, boolean>): void {
  const n = scenes.length;
  if (!ok.ai || n <= 3) return;
  const setting = (i: number) => String(((raw.scenes as unknown[])[i] as { setting?: unknown } | undefined)?.setting);
  const ai = scenes.flatMap((s, i) => (s.route === 'ai' ? [i] : []));
  const story = ai.filter((i) => STORY_SETTINGS.includes(setting(i)));
  const cap = Math.min(maxAiScenes(), Math.max(story.length, Math.ceil(n / 2)));
  if (ai.length <= cap) return;
  // Se quedan el gancho, lo que no existe en archivo y, del resto, tomas repartidas por todo el vídeo (los conceptos, las últimas).
  const rest = ai.filter((i) => i !== 0 && !story.includes(i));
  const fixed = [...new Set([...(ai[0] === 0 ? [0] : []), ...story])].slice(0, cap);
  const pool = [...rest.filter((i) => setting(i) !== 'concept'), ...rest.filter((i) => setting(i) === 'concept')];
  const free = cap - fixed.length;
  const main = pool.filter((i) => setting(i) !== 'concept');
  const spread = main.length > free && free > 0 ? Array.from({ length: free }, (_, k) => main[Math.floor(((k + 0.5) * main.length) / free)]) : pool.slice(0, free);
  const keep = new Set([...fixed, ...spread]);
  let drawn = scenes.filter((s) => s.route === 'text' || s.route === 'blender').length;
  for (const i of ai) {
    if (keep.has(i)) continue;
    const s = scenes[i];
    const isStory = STORY_SETTINGS.includes(setting(i));
    if (setting(i) === 'concept' && drawn < Math.floor(n / 3)) { s.route = 'text'; drawn++; delete s.cast; }
    else if (!isStory && ok.stock && s.stockQuery) { s.route = 'stock'; delete s.cast; }
    else if (ok.ai_image) s.route = 'ai_image';
    else if (ok.stock && s.stockQuery) { s.route = 'stock'; delete s.cast; }
  }
}

/** Solo se encadenan dos tomas IA seguidas, y nunca tres: cada salto arrastra los defectos del anterior. */
function markContinuations(scenes: DirectorScenePlan[], raw: Record<string, unknown>): void {
  scenes.forEach((s, i) => {
    const asked = ((raw.scenes as unknown[])[i] as { continues?: unknown } | undefined)?.continues === true;
    if (asked && i > 0 && s.route === 'ai' && scenes[i - 1].route === 'ai' && !scenes[i - 1].continues) s.continues = true;
    if (s.route === 'ai' && STORY_SETTINGS.includes(String(((raw.scenes as unknown[])[i] as { setting?: unknown } | undefined)?.setting))) s.unreal = true;
  });
}

function buildValidator(count: number, caps: LadderCapabilities, attempt: number, character: boolean, remixClips?: DirectorInput['remixClips']) {
  const ok = allowedRoutes(caps, attempt);
  const remixById = new Map((remixClips || []).map((c) => [c.id, c.url]));
  return (raw: unknown): Omit<DirectorPlanV2, 'source' | 'meta'> | null => {
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Record<string, unknown>;
    if (!Array.isArray(o.scenes) || o.scenes.length === 0) return null;
    const scenes: DirectorScenePlan[] = [];
    for (let i = 0; i < count; i++) {
      scenes.push(i < o.scenes.length
        ? normalizeScene(o.scenes[i], i, ok, remixById)
        : { route: 'auto', visualPrompt: '', stockQuery: '', stockQueries: [], motion: 'zoom_in', transition: defaultTransition(i), characterBeat: 'none', why: '' });
    }
    limitDrawnRoutes(scenes, ok);
    applyRecurringCast(scenes, o, ok);
    leadWithAiVideo(scenes, o, ok);
    balanceWithSupports(scenes, o, ok);
    markContinuations(scenes, o);
    // Un gesto del personaje como máximo cada 2 escenas; sin personaje, ninguno.
    scenes.forEach((s, i) => {
      if (!character || (i > 0 && scenes[i - 1].characterBeat !== 'none')) s.characterBeat = 'none';
    });
    return {
      scenes,
      style: str(o.style, 200),
      hookTreatment: str(o.hookTreatment, 200),
      pacing: pick(o.pacing, PACINGS) ?? 'balanced',
    };
  };
}

const SYSTEM = [
  'Eres el Director de un vídeo corto. Decides, escena por escena, el plano visual.',
  'Responde SOLO con JSON válido, sin texto extra, con este esquema exacto:',
  '{"characters":[{"id":"id corto","look":"aspecto fijo en inglés"}],"scenes":[{"cast":["id"],"continues":false,"setting":"today|past|future|imagined|concept","route":"ai|ai_image|stock|blender|text|auto","blenderScene":{"environment":"city|interior|lab|landscape|studio|product_stage|road","camera":"wide|push_in|orbit|tracking|aerial|static","lighting":"daylight|golden_hour|night|neon|studio|soft","animation":"none|turntable|drive_by|flythrough|assembly|idle","style":"cinematic|realistic|stylized|sci_fi|advertising","objects":[{"type":"building|vehicle|product|table|machine|person|tree|rock|light|sign","description":"descripción del objeto"}]},"visualPrompt":"descripción visual (máx 400)","stockQuery":"búsqueda de stock (máx 80)","stockQueries":["literal","otra forma de mostrar la acción","detalle o primer plano"],"motion":"zoom_in|zoom_out|pan_right|static","transition":"cut|whip|zoom|fade","characterBeat":"none|enter|pause_side|walk_across","why":"motivo breve","drawing":"growth|network|stickman_explain|stickman_talk|stickman_point|stickman_think|stickman_surprise|stickman_celebrate|stickman_walk|stickman_shrug|none"}],"style":"estilo general","hookTreatment":"cómo abrir el gancho","pacing":"fast|balanced|slow"}',
  'TU EQUIPO DE HERRAMIENTAS. El motor PRINCIPAL es el vídeo generado por IA (ruta "ai"); las demás lo apoyan donde son mejores que él. Elige por escena la que mejor cuente ESA frase, y combina:',
  '- "ai" (principal): toma de vídeo continua de hasta 10 s con cámara y personajes en movimiento. Para el gancho, historias, personajes, acciones, emociones, lugares imaginados, épocas pasadas o futuras y todo lo que no existe en un banco de vídeos. Cuesta minutos y cupo: resérvala para lo que la merece.',
  '- "stock" (apoyo): vídeo real grabado. Mejor que la IA para lo cotidiano y reconocible que debe verse auténtico: manos usando un objeto, comida, oficinas, ciudades reales, animales comunes, deportes, productos y pantallas.',
  '- "text" con "drawing" (apoyo): dibujo animado para cifras, procesos y conceptos que no se pueden filmar. "blender" (apoyo): maqueta 3D de un lugar u objeto genérico.',
  '- "ai_image" (apoyo): foto generada con movimiento de cámara. Solo para planos quietos (un paisaje, un objeto). Si hay acción o personajes, usa "ai".',
  '- "setting" dice CUÁNDO y DÓNDE ocurre lo que se ve: today (hoy, mundo real), past (otra época), future, imagined (fantasía), concept (cifra o idea). Con past, future o imagined la ruta es "ai": en el archivo solo hay imágenes de hoy y romperían la historia. Si el guion situó la acción en otra época, sigue siendo past hasta que el texto vuelva al presente.',
  '- Si una ruta falla, el sistema pasa solo a la siguiente: rellena siempre visualPrompt Y stockQuery.',
  '- MEZCLA: en un guion de hoy, cerca de la mitad de las escenas en "ai" y el resto con apoyos, alternando: una toma IA del protagonista, un plano real de archivo, una cifra dibujada. Solo una historia de otra época o inventada puede ir casi entera en "ai".',
  '- El espectador ("tú", "tu móvil", "alguien") NO es un personaje: no lo declares en "characters" ni lo repitas en cada escena. Declara solo a quien el guion presenta como protagonista.',
  '- "continues": true solo si la escena sigue SIN SALTO la acción y el lugar de la anterior y las dos son "ai" (entra en la casa → se sienta dentro). La segunda toma empezará justo donde acabó la primera. Ante la duda, false.',
  'Reglas: devuelve exactamente una entrada por escena, en orden. Usa solo las rutas permitidas que se indican.',
  'No copies texto de las referencias del Radar: úsalas solo como inspiración de ritmo y tono.',
  'characterBeat distinto de "none" como máximo una vez cada 2 escenas.',
  'La escena 1 es el gancho: NUNCA route "text" ni "blender". Dale un visualPrompt y un stockQuery con una imagen potente, con personas o acción clara y movimiento evidente, relacionada con la frase.',
  'Nunca pidas en stockQuery pantallas verdes, croma, mockups ni fondos abstractos.',
  'Blender es una ruta propia: úsala para escenas 3D creadas desde cero cuando aporten valor visual. Solo úsala si aparece entre las rutas permitidas.',
  'La ruta "blender" produce una maqueta 3D de estilo ilustrado, NO una imagen realista: úsala para situaciones genéricas o imaginarias (una calle, una oficina, un producto girando, un laboratorio). Para lugares, comida, animales o personas reales prefiere stock o IA. Como máximo 2 escenas "blender" por vídeo y nunca dos seguidas.',
  'Cuando route sea "blender", incluye blenderScene con environment: city|interior|lab|landscape|studio|product_stage|road; camera: wide|push_in|orbit|tracking|aerial|static; lighting: daylight|golden_hour|night|neon|studio|soft; animation: none|turntable|drive_by|flythrough|assembly|idle; style: cinematic|realistic|stylized|sci_fi|advertising.',
  'blenderScene.objects debe ser un array de hasta 12 objetos. Cada objeto lleva type: building|vehicle|product|table|machine|person|tree|rock|light|sign y description breve.',
  'Escenas dibujadas: route "text" NO es una tarjeta de texto, es una escena animada dibujada con Blender. Elígela A PROPÓSITO para ideas abstractas sin buena imagen real:',
  '- "growth": cifras, crecimiento, dinero, ventas, porcentajes, resultados. "network": tecnología, datos, internet, IA, conexiones, sistemas.',
  '- Stickman: "stickman_think" (preguntas, «¿sabías…?»), "stickman_surprise" (datos sorprendentes), "stickman_celebrate" (logros), "stickman_point" («mira esto»), "stickman_explain" o "stickman_talk" (explicar), "stickman_walk" (proceso, paso a paso), "stickman_shrug" (dudas).',
  'CONTINUIDAD: cada escena la genera un motor que NO ve las demás. Declara en "characters" a cada personaje, criatura u objeto protagonista de la historia con un id corto y "look": su aspecto físico fijo EN INGLÉS (15 a 30 palabras: tipo, edad, pelo o material, ropa y colores concretos), sin acciones ni lugar. En cada escena pon en "cast" los ids de los que SE VEN, también si la frase los nombra como "juntos", "él" o "ella". El sistema añade su aspecto: en visualPrompt no lo repitas. Si no hay protagonistas, characters y cast vacíos.',
  'visualPrompt va en inglés y describe UNA sola acción física que quepa en la duración de la frase: quién hace qué y hacia dónde ("climbs UP the stairs, seen from behind", "sits on the floor and slowly opens its eyes"), dónde se apoya, el lugar, UN movimiento de cámara sencillo (push in, pull back, tracking) y la luz. Evita órbitas y varias acciones encadenadas: el motor las deforma.',
  'visualPrompt NUNCA debe pedir texto, letras, rótulos, carteles, logotipos ni subtítulos dentro de la imagen (los generadores inventan letras ilegibles); si la frase es un llamado a la acción o un texto, usa route "text" con un dibujo.',
  'stockQuery es OBLIGATORIA en todas las escenas, sea cual sea la ruta, y siempre EN INGLÉS: 3 a 5 palabras concretas de lo que se VE y que cuenten esa frase (sujeto + acción + lugar), p. ej. "pouring water glass kitchen". Nunca conceptos abstractos. stockQueries son 3 búsquedas DISTINTAS en inglés para esa misma frase: la literal (igual que stockQuery), otra forma de mostrar la acción ("person drinking water at table") y un detalle o primer plano ("close up glass water"). visualPrompt también EN INGLÉS.',
  'Con route distinto de "text" pon "drawing":"none". No más de un tercio de las escenas dibujadas (rutas "text" y "blender" juntas).',
].join('\n');

export async function runDirectorAgent(llm: AgentLlm, input: DirectorInput): Promise<DirectorPlanV2 | null> {
  const count = input.sceneTexts.length;
  if (count === 0) return null;
  const ok = allowedRoutes(input.caps, input.attempt);
  const allowed = (['ai', 'ai_image', 'stock', 'blender', 'text', 'auto'] as const).filter((r) => ok[r]);
  const user = [
    `Propósito: ${input.purpose}. Plataforma: ${input.platform}. Intento: ${input.attempt}.`,
    `Rutas permitidas: ${allowed.join(', ')}.`,
    ok.ai ? `Motor principal de vídeo IA DISPONIBLE: hasta ${Math.min(count, maxAiScenes())} de las ${count} escenas pueden ser "ai". Dáselas a las que más ganan con ello; las demás, a su mejor herramienta de apoyo.` : 'El motor de vídeo IA no está disponible ahora: cuenta la historia con las herramientas de apoyo.',
    `Personaje en pantalla: ${input.character ? 'sí' : 'no'}.`,
    input.direction ? `Estilo visual pedido por la persona (respétalo en las descripciones, sin copiarlo como texto): ${input.direction}` : '',
    input.radarBlock ? `Referencias del Radar (no copiar texto):\n${input.radarBlock}` : '',
    input.remixClips?.length && input.remixBlock ? input.remixBlock : '',
    'ANTES de las escenas rellena "characters" con cada persona, animal, criatura o máquina que protagonice la historia (si los hay) y después "cast" en TODAS las escenas donde se les vea.',
    `Escenas (${count}):`,
    ...input.sceneTexts.map((t, i) => `${i + 1}. ${t}`),
  ].filter(Boolean).join('\n');
  const res = await llm.json({ system: SYSTEM, user, validate: buildValidator(count, input.caps, input.attempt, input.character, input.remixClips), timeoutMs: 30000, trace: input.trace });
  if (!res) return null;
  return { ...res.data, source: 'ai', meta: res.meta };
}

const KEEP_KINDS = new Set(['stickman', 'image', 'video']);

/** Traduce el plan al cuerpo de la petición: sceneMedia (conserva subidas del usuario y variant) y sceneStyle. */
export function directorPlanToBody(plan: DirectorPlanV2, current: { sceneMedia: SceneMediaSpec[] }, sceneTexts?: string[]): { sceneMedia: SceneMediaSpec[]; sceneStyle: SceneStyle[] } {
  const sceneMedia = plan.scenes.map((s, i): SceneMediaSpec => {
    const cur = current.sceneMedia[i];
    if (cur && KEEP_KINDS.has(cur.kind)) return cur;
    if (s.remixClipUrl && /^\/v1\/media\/uploads\/[A-Za-z0-9._-]+$/.test(s.remixClipUrl)) {
      return { kind: 'video', url: s.remixClipUrl };
    }
    const spec: SceneMediaSpec = { kind: s.route };
    if (s.route === 'blender' && s.blenderScene) spec.blenderScene = s.blenderScene;
    // Con "stock" también: es lo que usa el motor principal si ningún archivo encaja.
    if (s.route !== 'text' && s.visualPrompt) spec.prompt = s.visualPrompt;
    if ((s.route === 'ai' || s.route === 'ai_image' || s.route === 'auto') && s.cast?.length) spec.cast = s.cast;
    if (s.route === 'ai' && s.continues) spec.continues = true;
    if (s.route === 'ai' && s.unreal) spec.unreal = true;
    // También en las rutas IA: si el motor falla, la escena sigue por vídeo de archivo y necesita la búsqueda en inglés.
    if ((s.route === 'stock' || s.route === 'auto' || s.route === 'ai' || s.route === 'ai_image') && s.stockQuery) { spec.query = s.stockQuery; if (s.stockQueries?.length) spec.queries = s.stockQueries; }
    // Escena dibujada elegida a propósito: la etiqueta viaja en el prompt junto a la frase (respaldo de la tarjeta).
    if (s.route === 'text' && s.drawing && sceneTexts?.[i]) spec.prompt = `[dibujo:${s.drawing}] ${sceneTexts[i]}`;
    const variant = s.variant ?? cur?.variant;
    if (variant) spec.variant = variant;
    return spec;
  });
  const sceneStyle = plan.scenes.map((s): SceneStyle => ({ transition: s.transition, motion: s.motion, characterBeat: s.characterBeat }));
  return { sceneMedia, sceneStyle };
}

