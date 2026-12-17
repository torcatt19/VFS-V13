// Selección de personaje del Studio: UNA sola interfaz y un solo lugar que lee/escribe el almacenamiento.
// Mantiene las claves y el evento que ya usa vfs-character-ui.js (script externo cargado desde index.html).

export type CharacterMode = 'auto' | 'pause_side' | 'walk_across' | 'none';

export interface CharacterSelection {
  characterId: string;
  characterName: string;
  mode: CharacterMode;
}

export const CHARACTER_ACTIVE_KEY = 'vfs_active_character_selection';
export const CHARACTER_SELECTED_ID_KEY = 'vfs_selected_character_id_v1';
export const CHARACTER_MODE_KEY = 'vfs_character_overlay_mode';
export const CHARACTER_CATALOG_KEY = 'vfs_characters_catalog_v1';
export const CHARACTER_EVENT = 'vfs:character-selection-changed';

const MODES: readonly CharacterMode[] = ['auto', 'pause_side', 'walk_across', 'none'];

function asMode(v: unknown): CharacterMode | null {
  return typeof v === 'string' && (MODES as readonly string[]).includes(v) ? (v as CharacterMode) : null;
}

function storage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch { /* sin almacenamiento */ }
  return null;
}

function parseJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}

function str(v: unknown): string { return typeof v === 'string' ? v : ''; }

/** Lee la selección. Acepta el formato nuevo {characterId,characterName,mode} y el antiguo {id,name,mode}. */
export function readCharacterSelection(): CharacterSelection {
  const ls = storage();
  if (!ls) return { characterId: '', characterName: '', mode: 'auto' };
  let json: Record<string, unknown> | null = null;
  try { json = parseJson(ls.getItem(CHARACTER_ACTIVE_KEY)); } catch { json = null; }
  const jsonId = str(json?.characterId) || str(json?.id);
  const jsonName = str(json?.characterName) || str(json?.name);
  let selectedKey = '';
  try { selectedKey = ls.getItem(CHARACTER_SELECTED_ID_KEY) || ''; } catch { /* nada */ }
  // vfs-character-ui.js solo escribe la clave del id seleccionado: si difiere del JSON, manda ese id.
  const characterId = selectedKey || jsonId;
  let characterName = characterId === jsonId ? jsonName : '';
  if (characterId && !characterName) {
    try {
      const list = JSON.parse(ls.getItem(CHARACTER_CATALOG_KEY) || '[]');
      const hit = Array.isArray(list) ? list.find((c: { id?: unknown }) => c && c.id === characterId) : null;
      if (hit) characterName = str((hit as Record<string, unknown>).name) || str((hit as Record<string, unknown>).title);
    } catch { /* catálogo ilegible */ }
  }
  let winMode: unknown;
  try { winMode = (window as unknown as { VFS_CHARACTER_MODE?: unknown }).VFS_CHARACTER_MODE; } catch { winMode = undefined; }
  let keyMode: string | null = null;
  try { keyMode = ls.getItem(CHARACTER_MODE_KEY); } catch { /* nada */ }
  // ui.js deja el modo en window; nosotros en la clave y en el JSON. El JSON solo vale si es de este mismo personaje.
  const mode = asMode(winMode) ?? asMode(characterId === jsonId ? json?.mode : null) ?? asMode(keyMode) ?? 'auto';
  return { characterId, characterName, mode };
}

/** Escribe (parcialmente) la selección y avisa con el evento de siempre. Devuelve la selección completa. */
export function writeCharacterSelection(p: Partial<CharacterSelection>): CharacterSelection {
  const cur = readCharacterSelection();
  const next: CharacterSelection = {
    characterId: p.characterId ?? cur.characterId,
    characterName: p.characterName ?? (p.characterId !== undefined && p.characterId !== cur.characterId ? '' : cur.characterName),
    mode: asMode(p.mode) ?? cur.mode,
  };
  const ls = storage();
  if (ls) {
    try {
      ls.setItem(CHARACTER_ACTIVE_KEY, JSON.stringify(next));
      ls.setItem(CHARACTER_MODE_KEY, next.mode);
      if (next.characterId) ls.setItem(CHARACTER_SELECTED_ID_KEY, next.characterId);
      else ls.removeItem(CHARACTER_SELECTED_ID_KEY);
      try { (window as unknown as { VFS_CHARACTER_MODE?: string }).VFS_CHARACTER_MODE = next.mode; } catch { /* nada */ }
      window.dispatchEvent(new CustomEvent(CHARACTER_EVENT, { detail: next }));
    } catch { /* sin almacenamiento */ }
  }
  return next;
}

/** Lo que se manda al Gateway. `undefined` = sin personaje (modo «none» o nada elegido). */
export function toRequestCharacter(s: CharacterSelection): { id: string; mode: CharacterMode } | undefined {
  if (s.mode === 'none' || !s.characterId) return undefined;
  return { id: s.characterId, mode: s.mode };
}
