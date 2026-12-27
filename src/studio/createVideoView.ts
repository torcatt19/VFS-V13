// Logica pura del panel "Crear video" (sin React ni red). Se prueba con node --test.
// Principio: el usuario solo ve opciones que SI se pueden usar con lo que eligio antes (tipo -> motor -> duracion).
import type { AgentSceneStyle, AgentsMix, AgentsPlanResponse, EngineRecommendation, ProduceLocalBody, SceneSourceReport } from './enginesClient.ts';

export type CreateKind = 't2v' | 'i2v';
export type CreateAspect = '9:16' | '16:9';

export interface EngineChoice {
  key: string;
  /** 'ai' = IA generativa; 'draft' = borrador tipografico local con FFmpeg (NO es IA). */
  type: 'ai' | 'draft';
  label: string;
  provider: string;
  model: string;
  durations: number[];
  note: string;
  engineId?: string;
  /** true solo si existe un vídeo real de este motor verificado por una persona (estado verified_generation). */
  verified?: boolean;
}

/** Animacion de una imagen con zoom lento (FFmpeg local). Solo se ofrece con imagen: sin ella el motor local produce un fondo vacio. */
export const DRAFT_CHOICE: EngineChoice = {
  key: 'draft:ffmpeg_local/stock-kenburns',
  type: 'draft',
  label: 'Animación con zoom (FFmpeg, sin IA)',
  provider: 'ffmpeg_local',
  model: 'ffmpeg_local/stock-kenburns',
  durations: [4, 5, 8, 12],
  note: 'Mueve tu imagen con un zoom lento. NO es vídeo generado por IA.',
};

/** Duraciones ofrecidas para motores de IA: el Gateway no publica las exactas, el motor puede ajustarlas. */
export const AI_DURATIONS = [4, 5, 8];

export function buildChoices(recs: EngineRecommendation[], ffmpegReady: boolean, kind: CreateKind = 't2v'): EngineChoice[] {
  const out: EngineChoice[] = [];
  for (const r of recs) {
    if (!r.route || !r.route.model || r.route.paid) continue; // presupuesto 0: nunca se ofrece una via de pago
    out.push({
      key: `ai:${r.engineId}`,
      type: 'ai',
      label: r.name.replace(/\s*\([^)]*\)\s*$/, ''),
      provider: r.route.via,
      model: r.route.model,
      durations: AI_DURATIONS,
      note: 'Conectado y sin coste por llamada',
      engineId: r.engineId,
      verified: r.state === 'verified_generation',
    });
  }
  if (ffmpegReady && kind === 'i2v') out.push(DRAFT_CHOICE);
  return out;
}

/** "Automatico": el mejor motor de IA conectado. El borrador sin IA nunca se elige solo. */
export function autoChoice(choices: EngineChoice[]): EngineChoice | undefined {
  return choices.find((c) => c.type === 'ai');
}

export function resolveChoice(choices: EngineChoice[], selectedKey: 'auto' | string): EngineChoice | undefined {
  if (selectedKey === 'auto') return autoChoice(choices);
  return choices.find((c) => c.key === selectedKey);
}

export function clampDuration(choice: EngineChoice | undefined, wanted: number): number {
  const list = choice?.durations?.length ? choice.durations : AI_DURATIONS;
  if (list.includes(wanted)) return wanted;
  return list.reduce((best, d) => (Math.abs(d - wanted) < Math.abs(best - wanted) ? d : best), list[0]);
}

export interface SubmitCheck {
  ok: boolean;
  reason?: string;
}

/** Imagen aceptada: dirección https o un archivo ya subido al Gateway. */
export function isUsableImageRef(ref: string): boolean {
  const r = ref.trim();
  return /^https:\/\/\S+$/i.test(r) || /^\/v1\/media\/uploads\/[A-Za-z0-9._-]+$/.test(r);
}

export function canSubmit(prompt: string, kind: CreateKind, imageUrl: string, choice: EngineChoice | undefined): SubmitCheck {
  if (!choice) return { ok: false, reason: 'No hay ningún motor disponible para esta opción.' };
  if (prompt.trim().length < 4) return { ok: false, reason: 'Describe el vídeo con al menos 4 caracteres.' };
  if (kind === 'i2v' && !isUsableImageRef(imageUrl)) return { ok: false, reason: 'Para animar una imagen, súbela o pega su dirección https.' };
  return { ok: true };
}

export function originLabel(choice: EngineChoice | undefined): string {
  if (!choice) return '';
  return choice.type === 'ai' ? `Generado por IA · ${choice.label}${choice.verified ? '' : ' · motor aún sin verificar'}` : 'Animación sin IA · no es vídeo generado por IA';
}

export const SPLIT_MIN = 28;
export const SPLIT_MAX = 70;
export function clampSplit(pct: number): number {
  if (!Number.isFinite(pct)) return 42;
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, Math.round(pct)));
}

export interface JobSnapshot {
  status: string;
  qc?: unknown;
}

/** El QC puede llegar tras el estado final: se sigue consultando unas veces mas, con tope. */
export function jobSettled(job: JobSnapshot, extraPolls: number, maxExtra = 4): boolean {
  const terminal = job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled';
  if (!terminal) return false;
  if (job.status !== 'completed') return true;
  return (job.qc !== undefined && job.qc !== null) || extraPolls >= maxExtra;
}

export interface EmptyAdvice {
  title: string;
  lines: string[];
}

/** Mensaje cuando no hay ningun motor de IA conectado: una explicacion y UNA siguiente accion. */
export function emptyAdvice(nearest: Array<{ name: string; missing: string[] }>, ffmpegReady: boolean, kind: CreateKind): EmptyAdvice {
  const lines: string[] = [];
  if (nearest.length > 0) {
    const n = nearest[0];
    lines.push(`El más cercano a conectar es ${n.name.replace(/\s*\([^)]*\)\s*$/, '')}.${n.missing.length ? ` Le faltan ${n.missing.length} ajustes de configuración (el detalle está en «Motores»).` : ''}`);
  }
  if (!ffmpegReady) lines.push('Tampoco hay FFmpeg disponible para animar una imagen sin IA.');
  else if (kind === 't2v') lines.push('Para crear desde un texto hace falta un motor de IA. Si tienes una imagen, elige «Animar una imagen» para moverla con zoom (sin IA).');
  return { title: 'Ahora mismo no hay ningún motor de IA conectado', lines };
}

// ---------------------------------------------------------------------------------------------------------
// Modo "Guion -> video completo (sin IA)": produccion local del Gateway (POST /v1/render/produce-local).
// Los limites reflejan LOCAL_PRODUCTION_LIMITS del Gateway; el Gateway es quien valida de verdad.
// ---------------------------------------------------------------------------------------------------------
export type CreateMode = 'single' | 'script';
export type ScriptSubtitleStyle = 'hormozi' | 'minimalist' | 'gaming' | 'cinema';
export type ScriptMood = 'auto' | 'neon_cyber' | 'cinematic' | 'warm_film' | 'dark_moody';

export const SCRIPT_LIMITS = { minChars: 4, maxChars: 2400, wordsPerSecond: 2.7, minSceneSec: 3, maxSceneSec: 9 } as const;

export const SCRIPT_SUBTITLE_STYLES: Array<{ id: ScriptSubtitleStyle; label: string }> = [
  { id: 'hormozi', label: 'Grandes y de impacto' },
  { id: 'minimalist', label: 'Discretos' },
  { id: 'gaming', label: 'Gaming' },
  { id: 'cinema', label: 'Cine' },
];

export const SCRIPT_MOODS: Array<{ id: ScriptMood; label: string }> = [
  { id: 'auto', label: 'Variado' },
  { id: 'neon_cyber', label: 'Neón' },
  { id: 'cinematic', label: 'Cine' },
  { id: 'warm_film', label: 'Cálido' },
  { id: 'dark_moody', label: 'Oscuro' },
];

export interface ScriptEstimate {
  chars: number;
  words: number;
  /** Duracion aproximada (la real la decide el Gateway al dividir en escenas). */
  approxSec: number;
  tooLong: boolean;
}

export function estimateScript(script: string): ScriptEstimate {
  const text = script.trim();
  const words = text ? text.split(/\s+/).length : 0;
  const approxSec = words === 0 ? 0 : Math.max(SCRIPT_LIMITS.minSceneSec, Math.round(words / SCRIPT_LIMITS.wordsPerSecond + 1.2));
  return { chars: text.length, words, approxSec, tooLong: text.length > SCRIPT_LIMITS.maxChars };
}

export function canSubmitScript(script: string, online: boolean): SubmitCheck {
  if (!online) return { ok: false, reason: 'Sin conexión con el Gateway.' };
  const e = estimateScript(script);
  if (e.chars < SCRIPT_LIMITS.minChars) return { ok: false, reason: 'Escribe el guion con al menos 4 caracteres.' };
  if (e.tooLong) return { ok: false, reason: `El guion es demasiado largo (${e.chars} de ${SCRIPT_LIMITS.maxChars} caracteres).` };
  return { ok: true };
}

/** Etiqueta honesta del resultado de la produccion local. */
export const SCRIPT_ORIGIN_LABEL = 'Producción local con FFmpeg · sin IA · no es vídeo generado por IA';

// ---------------------------------------------------------------------------------------------------------
// Editor de escenas: de donde sale la imagen de cada escena.
// ---------------------------------------------------------------------------------------------------------
export type SceneSource = 'text' | 'upload' | 'stock' | 'ai' | 'ai_image' | 'stickman' | 'auto';

export interface SceneEdit {
  source: SceneSource;
  /** upload: archivo ya subido al Gateway y su tipo. */
  uploadUrl?: string;
  uploadKind?: 'image' | 'video';
  uploadName?: string;
  /** Clip importado por la ruta generativa (Kaggle): el Gateway lo etiqueta como vídeo generado por IA. */
  generated?: boolean;
  /** stock: busqueda (vacio = se usa el texto de la escena). */
  query?: string;
  /** ai / ai_image / auto: descripcion visual (vacio = se usa el texto de la escena). */
  prompt?: string;
  /** «Otra toma» (0-5): el Inspector o la persona piden otra versión de esta escena. */
  variant?: number;
  /** Búsquedas de archivo que propuso el Director y el texto (busqueda o descripcion) para el que valen: si la persona lo cambia, no se envian. */
  searches?: { queries: string[]; for: string };
  /** Personajes que se repiten en la historia (aspecto fijo) y la descripcion para la que valen. */
  cast?: { members: Array<{ id: string; look: string }>; for: string };
}

export const SOURCE_LABELS: Record<SceneSource, string> = {
  text: 'Solo texto',
  upload: 'Mi imagen o clip',
  stock: 'Stock / archivo público',
  ai: 'Vídeo IA (GPU)',
  ai_image: 'Imagen IA + movimiento',
  stickman: 'Animación de palitos',
  auto: 'Automático',
};

export function emptyEdit(): SceneEdit {
  return { source: 'text' };
}

/** Mantiene lo ya elegido cuando el guion cambia y el numero de escenas cambia. */
export function resizeEdits(prev: SceneEdit[], count: number): SceneEdit[] {
  return Array.from({ length: count }, (_, i) => prev[i] ?? emptyEdit());
}

export type SceneMediaItem = { kind: 'text' | 'image' | 'video' | 'stock' | 'ai' | 'ai_image' | 'stickman' | 'auto'; url?: string; query?: string; queries?: string[]; cast?: Array<{ id: string; look: string }>; prompt?: string; generated?: boolean; variant?: number } | null;

/** Convierte lo elegido en el cuerpo de la API. Una subida a medias (sin archivo) cuenta como "solo texto". */
export function buildSceneMedia(edits: SceneEdit[]): SceneMediaItem[] | undefined {
  const items: SceneMediaItem[] = edits.map((e) => {
    if (e.source === 'upload') return e.uploadUrl && e.uploadKind ? { kind: e.uploadKind, url: e.uploadUrl, ...(e.generated && e.uploadKind === 'video' ? { generated: true } : {}) } : null;
    const v = e.variant && e.variant > 0 ? { variant: Math.min(5, Math.floor(e.variant)) } : {};
    const own = (e.source === 'stock' ? e.query : e.prompt) ?? '';
    const s = e.searches?.queries.length && e.searches.for === own ? e.searches.queries : undefined;
    if (e.source === 'stock') return { kind: 'stock', query: e.query?.trim() || undefined, ...(s ? { queries: s } : {}), ...v };
    if (e.source === 'ai' || e.source === 'ai_image' || e.source === 'auto') return { kind: e.source, prompt: e.prompt?.trim() || undefined, ...(s ? { query: s[0], queries: s } : {}), ...(e.cast && e.cast.for === own ? { cast: e.cast.members } : {}), ...v };
    if (e.source === 'stickman') return { kind: 'stickman' };
    return null;
  });
  return items.some((x) => x !== null) ? items : undefined;
}

const CHEAPER_SOURCE: Partial<Record<SceneSource, SceneSource>> = { ai: 'ai_image', ai_image: 'stock', auto: 'stock', stock: 'text', stickman: 'text' };

/** Modo IA, «Corregir con el Inspector»: aplica los problemas a las ediciones de escena (sin llamar a la red ni gastar créditos).
 *  change_route → la siguiente fuente más barata; bump_variant/new_prompt → «otra toma» (+1, máx. 5); move_character → solo nota;
 *  escena -1 o fuera de rango → se ignora. Una escena cambia a lo sumo una vez por tipo de arreglo. */
export function applyInspectionToEdits(edits: SceneEdit[], issues: Array<{ scene: number; fix: string; detail?: string }>): { edits: SceneEdit[]; changed: number[]; notes: string[] } {
  const out = edits.map((e) => ({ ...e }));
  const changed = new Set<number>();
  const done = new Set<string>();
  const notes: string[] = [];
  for (const it of issues) {
    const i = it.scene;
    if (!Number.isInteger(i) || i < 0 || i >= out.length || it.fix === 'none') continue;
    const key = `${i}:${it.fix === 'new_prompt' ? 'bump_variant' : it.fix}`;
    if (done.has(key)) continue;
    done.add(key);
    const e = out[i];
    if (it.fix === 'move_character') { notes.push(`Escena ${i + 1}: el personaje estorbaba; en el Modo IA muévelo o quítalo en el selector de personaje.`); continue; }
    if (it.fix === 'change_route') {
      const next = CHEAPER_SOURCE[e.source];
      if (!next) { notes.push(`Escena ${i + 1}: ya usa la opción más simple (${SOURCE_LABELS[e.source]}); cámbiala tú si no te convence.`); continue; }
      out[i] = { ...e, source: next };
      changed.add(i);
    } else if (it.fix === 'bump_variant' || it.fix === 'new_prompt') {
      if (e.source === 'text' || e.source === 'upload' || e.source === 'stickman') { notes.push(`Escena ${i + 1}: «${SOURCE_LABELS[e.source]}» no admite otra toma.`); continue; }
      const v = Math.min(5, (e.variant ?? 0) + 1);
      if (v === (e.variant ?? 0)) continue;
      out[i] = { ...e, variant: v };
      changed.add(i);
    }
  }
  return { edits: out, changed: [...changed].sort((a, b) => a - b), notes };
}

/** Modo fácil: solo las escenas que la persona tocó (`touched[i]`) viajan como ajuste; el resto es null = «el Director decide».
 *  «Solo texto» elegido a propósito sí cuenta. Una subida a medias no es un ajuste. Sin ajustes válidos → undefined. */
export function buildSceneOverrides(edits: SceneEdit[], touched: boolean[]): SceneMediaItem[] | undefined {
  const built = buildSceneMedia(edits) ?? edits.map(() => null);
  const items: SceneMediaItem[] = edits.map((e, i) => {
    if (!touched[i]) return null;
    if (e.source === 'text') return { kind: 'text' };
    return built[i] ?? null;
  });
  return items.some((x) => x !== null) ? items : undefined;
}

/** Aplica los clips importados (ruta generativa) a las escenas correspondientes; las demás escenas no se tocan. */
export function applyImportedClips(edits: SceneEdit[], clips: Array<{ scene: number; url: string }>): SceneEdit[] {
  const byScene = new Map(clips.map((c) => [c.scene, c]));
  return edits.map((e, i) => {
    const c = byScene.get(i + 1);
    return c ? { source: 'upload' as const, uploadUrl: c.url, uploadKind: 'video' as const, uploadName: `clip_${String(i + 1).padStart(2, '0')}.mp4 (IA)`, generated: true } : e;
  });
}

export function countSources(edits: SceneEdit[]): { upload: number; stock: number; ai: number; aiImage: number; auto: number } {
  return {
    upload: edits.filter((e) => e.source === 'upload' && e.uploadUrl).length,
    stock: edits.filter((e) => e.source === 'stock').length,
    ai: edits.filter((e) => e.source === 'ai').length,
    aiImage: edits.filter((e) => e.source === 'ai_image').length,
    auto: edits.filter((e) => e.source === 'auto').length,
  };
}

/** Avisos antes de producir (limites del Gateway) para no descubrirlos tras esperar. */
export function sceneWarnings(edits: SceneEdit[], aiAvailable: boolean, aiImageAvailable = true): string[] {
  const c = countSources(edits);
  const out: string[] = [];
  if (c.stock > 8) out.push('Máximo 8 escenas con stock por vídeo.');
  if (c.ai > 4) out.push('Máximo 4 escenas con IA por vídeo.');
  if (c.ai > 0 && !aiAvailable) out.push('No hay ningún motor de IA gratuito conectado: esas escenas saldrán como texto y se te dirá el motivo.');
  if (c.aiImage > 8) out.push('Máximo 8 escenas con imagen IA por vídeo.');
  if (c.aiImage > 0 && !aiImageAvailable) out.push('La imagen IA no está configurada (Cloudflare) o se agotó el cupo de hoy: esas escenas saldrán como texto y se te dirá el motivo.');
  if (edits.some((e) => e.source === 'upload' && !e.uploadUrl)) out.push('Hay escenas con «Mi imagen o clip» sin archivo: saldrán como texto.');
  return out;
}

const USED_LABELS: Record<SceneSourceReport['used'], string> = {
  text: 'texto animado',
  image: 'tu imagen',
  video: 'tu clip',
  stock_video: 'vídeo de stock',
  stock_photo: 'foto de stock',
  ai: 'vídeo generado por IA',
  ai_image: 'imagen generada por IA con movimiento 2.5D (no es vídeo IA)',
  animation: 'animación de palitos (Stickman Video Director, en tu PC)',
};

const STEP_LABELS: Record<NonNullable<SceneSourceReport['attempts']>[number]['step'], string> = { ai_video: 'vídeo IA', ai_image: 'imagen IA', stock: 'stock', stickman: 'palitos', text: 'texto' };

/** Una linea por escena para el resultado; si hubo sustitucion la dice con el motivo. */
export function describeSceneReport(r: SceneSourceReport): string {
  const base = `Escena ${r.scene}: ${USED_LABELS[r.used]}`;
  if (r.fallbackReason) return `${base} (pediste ${SOURCE_LABELS[r.requested === 'image' || r.requested === 'video' ? 'upload' : (r.requested as SceneSource)].toLowerCase()}, pero ${r.fallbackReason})`;
  const failed = (r.attempts || []).filter((a) => !a.ok);
  const prior = failed.length ? ` · antes falló: ${failed.map((a) => STEP_LABELS[a.step]).join(', ')}` : '';
  return r.credit ? `${base} · ${r.credit}${prior}` : `${base}${prior}`;
}

/** Etiqueta honesta del resultado segun lo que realmente se uso. */
export function scriptOriginLabel(reports: SceneSourceReport[] | undefined, aiUsed: boolean | undefined): string {
  if (!reports || reports.length === 0) return SCRIPT_ORIGIN_LABEL;
  const ai = reports.filter((r) => r.used === 'ai').length;
  const aiImg = reports.filter((r) => r.used === 'ai_image').length;
  const anim = reports.filter((r) => r.used === 'animation').length;
  const real = reports.filter((r) => r.used !== 'text' && r.used !== 'ai' && r.used !== 'ai_image' && r.used !== 'animation').length;
  const text = reports.filter((r) => r.used === 'text').length;
  const tail = `${real ? `, ${real} con imagen o clip real` : ''}${anim ? `, ${anim} con animación de palitos` : ''}${text ? `, ${text} de texto` : ''}`;
  const imgPart = aiImg ? `, ${aiImg} ${aiImg === 1 ? 'imagen' : 'imágenes'} IA animada${aiImg === 1 ? '' : 's'} (2.5D, no es vídeo IA)` : '';
  if (aiUsed && ai > 0) return `Mezcla · ${ai} escena${ai === 1 ? '' : 's'} de vídeo generado por IA${imgPart}${tail}`;
  if (aiImg > 0) return `Mezcla · ${aiImg} ${aiImg === 1 ? 'imagen generada' : 'imágenes generadas'} por IA con movimiento 2.5D (no es vídeo generado por IA)${tail}`;
  if (real > 0 || anim > 0) return `Producción local con FFmpeg · ${[real ? `${real} escena${real === 1 ? '' : 's'} con imagen o clip real` : '', anim ? `${anim} con animación de palitos` : '', text ? `${text} de texto` : ''].filter(Boolean).join(', ')} · sin IA`;
  return SCRIPT_ORIGIN_LABEL;
}

// ---------------------------------------------------------------------------------------------------------
// Plantillas de guion y recuerdo de ajustes
// ---------------------------------------------------------------------------------------------------------
export interface ScriptTemplate {
  id: string;
  label: string;
  script: string;
}

/** Estructuras de guion cortas para redes. Los corchetes [así] son huecos que la persona debe rellenar. */
export const SCRIPT_TEMPLATES: ScriptTemplate[] = [
  {
    id: 'consejos',
    label: 'Gancho + 3 consejos',
    script: '¿Quieres [resultado que busca tu público]? Te doy tres consejos que sí funcionan. Primero: [consejo uno]. Segundo: [consejo dos]. Tercero: [consejo tres]. Guárdalo y sígueme para más.',
  },
  {
    id: 'errores',
    label: '3 errores comunes',
    script: 'Tres errores que te hacen fallar en [tema]. Error uno: [error uno]. Error dos: [error dos]. Error tres: [error tres]. Corrígelos hoy y notarás la diferencia.',
  },
  {
    id: 'historia',
    label: 'Mini historia',
    script: 'Hace [tiempo] yo estaba [situación difícil]. Probé [lo que hiciste] y no funcionó al principio. Entonces cambié [la clave del cambio]. Hoy [resultado]. Si estás igual, empieza por ahí.',
  },
  {
    id: 'antes_despues',
    label: 'Antes y después',
    script: 'Antes: [cómo era tu situación]. El problema: [qué fallaba]. La solución: [qué hiciste]. Después: [cómo es ahora]. Cuéntame si quieres que explique el proceso completo.',
  },
  {
    id: 'producto',
    label: 'Presentar un producto',
    script: 'Te presento [producto]. Sirve para [problema que resuelve]. Lo mejor: [ventaja principal]. Cuesta [precio o forma de acceder]. Pruébalo y cuéntame qué te parece.',
  },
];

/** Huecos [así] sin rellenar: se avisa antes de producir para no publicar «[consejo uno]» por error. */
export function placeholderCount(script: string): number {
  return (script.match(/\[[^\]\n]{1,80}\]/g) || []).length;
}

export interface ScriptPrefs {
  subStyle: ScriptSubtitleStyle;
  mood: ScriptMood;
  withMusic: boolean;
  withVoice: boolean;
  cta: string;
  handle: string;
  aspect: CreateAspect;
}

export const DEFAULT_SCRIPT_PREFS: ScriptPrefs = { subStyle: 'hormozi', mood: 'auto', withMusic: true, withVoice: false, cta: '', handle: '', aspect: '9:16' };

/** Lee los ajustes guardados con validacion estricta: un valor raro vuelve al valor por defecto, nunca rompe el panel. */
export function parseScriptPrefs(raw: string | null | undefined): ScriptPrefs {
  const d = DEFAULT_SCRIPT_PREFS;
  if (!raw) return { ...d };
  let o: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...d };
    o = parsed as Record<string, unknown>;
  } catch {
    return { ...d };
  }
  const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback);
  const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
  return {
    subStyle: pick(o.subStyle, SCRIPT_SUBTITLE_STYLES.map((x) => x.id), d.subStyle),
    mood: pick(o.mood, SCRIPT_MOODS.map((x) => x.id), d.mood),
    withMusic: typeof o.withMusic === 'boolean' ? o.withMusic : d.withMusic,
    withVoice: typeof o.withVoice === 'boolean' ? o.withVoice : d.withVoice,
    cta: text(o.cta, 80),
    handle: text(o.handle, 40),
    aspect: pick(o.aspect, ['9:16', '16:9'] as const, d.aspect),
  };
}

// ── Agentes IA en el Modo IA ─────────────────────────────────────────────────────────────────────────────────────────

export interface ProduceLocalState {
  script: string; aspect: CreateAspect; subStyle: ScriptSubtitleStyle; mood: ScriptMood; withVoice: boolean; withMusic: boolean;
  /** «Acabado profesional para redes»: con 9:16 el cuerpo lleva finishPreset: 'social_pro'. Ausente/false = cuerpo de siempre. */ socialFinish?: boolean;
  cta: string; handle: string; /** La persona eligió los subtítulos a propósito (aunque sea el de por defecto): el Productor no los cambia. */ subLocked?: boolean; sceneMedia: SceneMediaItem[] | undefined; character: { id: string; mode: 'auto' | 'pause_side' | 'walk_across' | 'none' } | undefined;
  sourceRemixAssetId?: string;
  useRemixClips?: boolean;
  visualBrief?: string;
  audioMode?: 'voice_and_sfx' | 'sfx_only' | 'muted';
}
export interface ProduceAgents { sceneStyle: AgentSceneStyle[]; mix: AgentsMix }

const BODY_SUBTITLES = ['hormozi', 'minimalist', 'gaming', 'cinema'];
const BODY_MOODS = ['neon_cyber', 'cinematic', 'warm_film', 'dark_moody', 'clean_bright'];
const BODY_PROVIDERS = ['elevenlabs', 'edge_tts', 'local_windows', 'gemini', 'openai'];

/** `social_pro` solo con la preferencia activada y formato vertical 9:16; si no, undefined (no se envía nada). */
export function socialFinishFor(socialFinish: boolean | undefined, aspect: CreateAspect): 'social_pro' | undefined {
  return socialFinish === true && aspect === '9:16' ? 'social_pro' : undefined;
}

/** Cuerpo de submitProduceLocal. Sin `agents` es exactamente el de siempre; con ellos solo AÑADE campos y respeta lo fijado por la persona. */
export function buildProduceLocalBody(s: ProduceLocalState, agents?: ProduceAgents): ProduceLocalBody {
  const script = s.script.trim();
  const body: ProduceLocalBody = {
    title: script.slice(0, 60),
    script,
    aspectRatio: s.aspect,
    subtitleStyle: s.subStyle,
    visualMood: s.mood,
    voiceProvider: s.withVoice ? 'auto' : 'none',
    music: s.withMusic ? 'auto' : 'none',
    ctaText: s.cta.trim() || undefined,
    watermarkHandle: s.handle.trim() || undefined,
    sceneMedia: s.sceneMedia,
    character: s.character,
  };
  const extra = body as unknown as Record<string, unknown>;
  const brief = s.visualBrief?.trim().slice(0, 8000);
  if (brief) extra.visualBrief = brief;
  if (s.audioMode === 'muted') {
    extra.audioMode = 'muted';
    body.music = 'none';
  } else if (s.audioMode === 'sfx_only') {
    extra.audioMode = 'sfx_only';
    body.voiceProvider = 'none';
  } else if (s.audioMode === 'voice_and_sfx') {
    extra.audioMode = 'voice_and_sfx';
  }
  if (s.sourceRemixAssetId) {
    extra.sourceRemixAssetId = s.sourceRemixAssetId;
    extra.useRemixClips = s.useRemixClips !== false;
  }
  const finish = socialFinishFor(s.socialFinish, s.aspect);
  if (finish) body.finishPreset = finish;
  // Sin el acabado para redes (horizontal, o vertical con agentes y la casilla quitada) los clips también se eligen mirándolos y se revisan antes de montar.
  if (!finish && (agents || s.aspect === '16:9')) body.sceneReview = true;
  if (!agents) return body;
  const { mix } = agents;
  body.sceneStyle = agents.sceneStyle.map((st, i) => ({ ...st, ...(mix.sfxByScene[i] ? { sfx: mix.sfxByScene[i] } : {}) }));
  body.audioMix = { ...mix.audioMix };
  // Fijado por la persona: subtítulos distintos del defecto, música/voz apagadas.
  if (!s.subLocked && mix.subtitleStyle && BODY_SUBTITLES.includes(mix.subtitleStyle)) body.subtitleStyle = mix.subtitleStyle as ProduceLocalBody['subtitleStyle'];
  if (s.withVoice && mix.voiceId) {
    body.voiceId = mix.voiceId;
    if (mix.voiceProvider && BODY_PROVIDERS.includes(mix.voiceProvider)) body.voiceProvider = mix.voiceProvider as ProduceLocalBody['voiceProvider'];
  }
  if (s.withVoice && mix.voiceRate !== undefined) body.voiceRate = mix.voiceRate;
  if (s.withMusic) {
    // La pista se elige con musicMood; visualMood (el tono de las imágenes) no se toca.
    if (mix.music && BODY_MOODS.includes(mix.music)) body.musicMood = mix.music;
    if (mix.musicVolume !== undefined) body.musicVolume = mix.musicVolume;
  }
  return body;
}

const isUntouched = (e: SceneEdit | undefined): boolean => !e || (e.source === 'text' && !e.query && !e.prompt && !e.uploadUrl);

/** Rellena con lo que sugirió el Director SOLO las escenas que la persona no ha tocado. */
export function applyAgentSuggestions(edits: SceneEdit[], media: AgentsPlanResponse['sceneMedia'], suggested: boolean[]): SceneEdit[] {
  return edits.map((e, i) => {
    const m = media[i];
    if (!suggested[i] || !m || !isUntouched(e)) return e;
    const queries = m.queries?.length ? m.queries : m.query && m.kind !== 'stock' ? [m.query] : undefined;
    const searches = (text: string | undefined) => (queries ? { searches: { queries, for: text ?? '' } } : {});
    if (m.kind === 'stock') return { source: 'stock', ...(m.query ? { query: m.query } : {}), ...searches(m.query) };
    if (m.kind === 'ai' || m.kind === 'ai_image' || m.kind === 'auto') return { source: m.kind, ...(m.prompt ? { prompt: m.prompt } : {}), ...searches(m.prompt), ...(m.cast?.length ? { cast: { members: m.cast, for: m.prompt ?? '' } } : {}) };
    return e;
  });
}

const sameEdit = (a: SceneEdit | undefined, b: SceneEdit | undefined): boolean => !!a && !!b && a.source === b.source && (a.query ?? '') === (b.query ?? '') && (a.prompt ?? '') === (b.prompt ?? '') && (a.uploadUrl ?? '') === (b.uploadUrl ?? '');

/** Escenas que siguen como las dejó el Director (si la persona las cambia, deja de ponerse «sugerido»). */
export function stillSuggested(current: SceneEdit[], applied: SceneEdit[], suggested: boolean[]): boolean[] {
  return suggested.map((s, i) => s && !isUntouched(applied[i]) && sameEdit(current[i], applied[i]));
}

/** Vacía las escenas que aún están como las dejó el Director (para apagar los agentes o pedir un plan nuevo). */
export function revertSuggestions(edits: SceneEdit[], applied: SceneEdit[], filled: boolean[]): SceneEdit[] {
  const keep = stillSuggested(edits, applied, filled);
  return edits.map((e, i) => (keep[i] ? emptyEdit() : e));
}

/** Aplica un plan del Director a las ediciones ACTUALES (lo que la persona cambió mientras esperaba no se pisa). */
export function mergeAgentPlan(current: SceneEdit[], prev: { applied: SceneEdit[]; filled: boolean[] } | null, media: AgentsPlanResponse['sceneMedia'], suggested: boolean[]): { edits: SceneEdit[]; applied: SceneEdit[]; filled: boolean[] } {
  const base = prev ? revertSuggestions(current, prev.applied, prev.filled) : current;
  const applied = applyAgentSuggestions(base, media, suggested);
  return { edits: applied, applied, filled: suggested.map((sg, i) => sg && applied[i] !== base[i]) };
}

/** «Reescribir con IA» del guion: estado del editor antes/después y para deshacer (puro). */
export interface PolishState { script: string; undo: string | null }
export function applyPolished(state: PolishState, narration: string): PolishState {
  return { script: narration, undo: state.script };
}
export function undoPolish(state: PolishState): PolishState {
  return state.undo === null ? state : { script: state.undo, undo: null };
}
/** ¿El error del plan es el 422 «el guion todavía tiene instrucciones» (se puede ofrecer reescribirlo con IA)? */
export function isScriptInstructionsError(e: unknown): boolean {
  const body = (e as { status?: unknown; body?: { code?: unknown } } | null)?.body;
  return !!body && body.code === 'script_has_instructions';
}
