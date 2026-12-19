import type { ScriptMood, ScriptSubtitleStyle } from './createVideoView';
import { SHARED_PREFS_KEY, loadSharedCreatePrefs } from './sharedCreatePrefs';
import { getActiveCharacterSelection, setActiveCharacterSelection, type VfsActiveCharacterSelection, type VfsOverlayMode } from './characterOverlayBridge';

export const SHARED_AI_PREFS_KEY = SHARED_PREFS_KEY;

export interface VfsSyncedAiPrefs {
  subStyle: ScriptSubtitleStyle;
  mood: ScriptMood;
  withMusic: boolean;
  withVoice: boolean;
  cta: string;
  handle: string;
  aspect: string;
  useAgents: boolean;
  character: VfsActiveCharacterSelection;
}

/** Alias de loadSharedCreatePrefs() (las preferencias son las mismas en Modo IA y Modo fácil) más el personaje activo. */
export function loadSyncedAiModePrefs(): VfsSyncedAiPrefs {
  return {
    ...loadSharedCreatePrefs(),
    character: getActiveCharacterSelection(),
  };
}

export function saveSyncedAiCharacterMode(mode: VfsOverlayMode): VfsActiveCharacterSelection {
  const current = getActiveCharacterSelection();
  const next: VfsActiveCharacterSelection = {
    character: null,
    characterId: current.characterId || 'vfs_default',
    characterName: current.characterName || 'Personaje VFS',
    mode,
  };
  setActiveCharacterSelection(next);
  return next;
}

// VFS_SYNC_SAFE_SELECTION
