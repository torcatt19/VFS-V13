// Puente de compatibilidad: la selección vive en characterSelection.ts (una sola interfaz). Aquí solo se re-exporta
// con los nombres que ya usan SceneEditor, vfsAiPanelSync y vfsEasyMoodAndCharacterUi.
import { readCharacterSelection, writeCharacterSelection, type CharacterMode, type CharacterSelection } from './characterSelection';

export type VfsOverlayMode = CharacterMode;

export interface VfsCharacterItem {
  id: string;
  name: string;
  fileName?: string;
  mode?: VfsOverlayMode;
  enabled?: boolean;
  dataUrl?: string;
}

export interface VfsActiveCharacterSelection extends CharacterSelection {
  /** Heredado: ya nadie lo necesita; la selección se identifica por characterId. */
  character?: VfsCharacterItem | null;
}

export function getActiveCharacterSelection(): VfsActiveCharacterSelection {
  return readCharacterSelection();
}

export function setActiveCharacterSelection(next: Partial<VfsActiveCharacterSelection>): VfsActiveCharacterSelection {
  return writeCharacterSelection({ characterId: next.characterId, characterName: next.characterName, mode: next.mode });
}

// VFS_BRIDGE_SAFE_SELECTION
