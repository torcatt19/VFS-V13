// Preferencias de creación compartidas por Modo IA y Modo fácil. Una sola clave (`vf_create_script_prefs`), un solo formato:
// lo que se cambia en un modo se ve igual en el otro. Lógica pura: el almacenamiento y el destino del evento se inyectan.
import { DEFAULT_SCRIPT_PREFS, parseScriptPrefs, type CreateAspect, type ScriptMood, type ScriptSubtitleStyle } from './createVideoView.ts';

export const SHARED_PREFS_KEY = 'vf_create_script_prefs';
/** Se lanza en window al guardar: los paneles abiertos a la vez se refrescan sin recargar. detail = las preferencias guardadas. */
export const PREFS_CHANGED_EVENT = 'vf:create-prefs-changed';

export interface SharedCreatePrefs {
  subStyle: ScriptSubtitleStyle;
  mood: ScriptMood;
  withMusic: boolean;
  withVoice: boolean;
  cta: string;
  handle: string;
  aspect: CreateAspect;
  /** Los agentes IA (Director, Productor, Inspector) mejoran el vídeo; apagado = reglas de siempre. */
  useAgents: boolean;
  /** Si el Inspector halla problemas corregibles, rehacer el vídeo solo con esas correcciones (una vez, modo fácil). */
  autoFix: boolean;
  /** «Acabado profesional para redes» (finishPreset social_pro): ritmo, subtítulos en zona segura y audio a −14 LUFS. Solo se aplica en 9:16. */
  socialFinish: boolean;
}

export const DEFAULT_SHARED_PREFS: SharedCreatePrefs = { ...DEFAULT_SCRIPT_PREFS, useAgents: true, autoFix: true, socialFinish: true };

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

// Con el almacenamiento bloqueado (cookies, iframe) solo leer `localStorage` ya lanza: se sigue con los valores por defecto.
const defaultStorage = (): StorageLike | undefined => { try { return typeof window !== 'undefined' ? window.localStorage : undefined; } catch { return undefined; } };
const defaultTarget = (): EventTarget | undefined => (typeof window !== 'undefined' ? window : undefined);

/** Lee el formato actual (con o sin useAgents). Un valor raro vuelve al defecto, nunca rompe el panel. */
export function parseSharedCreatePrefs(raw: string | null | undefined): SharedCreatePrefs {
  const base = parseScriptPrefs(raw);
  let useAgents = DEFAULT_SHARED_PREFS.useAgents;
  let autoFix = DEFAULT_SHARED_PREFS.autoFix;
  let socialFinish = DEFAULT_SHARED_PREFS.socialFinish;
  try {
    const o = raw ? JSON.parse(raw) : null;
    if (o && typeof o === 'object' && typeof (o as Record<string, unknown>).useAgents === 'boolean') useAgents = (o as { useAgents: boolean }).useAgents;
    if (o && typeof o === 'object' && typeof (o as Record<string, unknown>).autoFix === 'boolean') autoFix = (o as { autoFix: boolean }).autoFix;
    if (o && typeof o === 'object' && typeof (o as Record<string, unknown>).socialFinish === 'boolean') socialFinish = (o as { socialFinish: boolean }).socialFinish;
  } catch { /* parseScriptPrefs ya devolvió los defectos */ }
  return { ...base, useAgents, autoFix, socialFinish };
}

export function loadSharedCreatePrefs(storage: StorageLike | undefined = defaultStorage()): SharedCreatePrefs {
  try {
    return parseSharedCreatePrefs(storage?.getItem(SHARED_PREFS_KEY));
  } catch {
    return { ...DEFAULT_SHARED_PREFS };
  }
}

export function saveSharedCreatePrefs(p: SharedCreatePrefs, storage: StorageLike | undefined = defaultStorage(), target: EventTarget | undefined = defaultTarget()): void {
  try {
    storage?.setItem(SHARED_PREFS_KEY, JSON.stringify(p));
  } catch { /* sin almacenamiento: el panel sigue con lo que tiene en memoria */ }
  target?.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: p }));
}

/** ¿Guardó la persona esta preferencia a propósito? Solo entonces el modo fácil la manda (si no, el Director decide como siempre). */
export function hasSavedPref(key: 'withMusic' | 'withVoice' | 'subStyle', storage: StorageLike | undefined = defaultStorage()): boolean {
  try {
    const raw = storage?.getItem(SHARED_PREFS_KEY);
    const o = raw ? JSON.parse(raw) : null;
    const v = o && typeof o === 'object' ? (o as Record<string, unknown>)[key] : undefined;
    return key === 'subStyle' ? typeof v === 'string' && v.trim() !== '' : typeof v === 'boolean';
  } catch {
    return false;
  }
}

/** Guarda SOLO las claves del parche sobre lo ya guardado (las demás no pasan a ser «explícitas») y avisa con las preferencias completas. */
export function patchSharedCreatePrefs(patch: Partial<SharedCreatePrefs>, storage: StorageLike | undefined = defaultStorage(), target: EventTarget | undefined = defaultTarget()): SharedCreatePrefs {
  let stored: Record<string, unknown> = {};
  try {
    const o = JSON.parse(storage?.getItem(SHARED_PREFS_KEY) || 'null');
    if (o && typeof o === 'object' && !Array.isArray(o)) stored = o as Record<string, unknown>;
  } catch { /* se parte de cero */ }
  const merged = { ...stored, ...patch };
  try { storage?.setItem(SHARED_PREFS_KEY, JSON.stringify(merged)); } catch { /* sin almacenamiento */ }
  const full = parseSharedCreatePrefs(JSON.stringify(merged));
  target?.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: full }));
  return full;
}
