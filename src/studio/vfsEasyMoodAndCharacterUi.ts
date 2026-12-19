import { getActiveCharacterSelection, setActiveCharacterSelection, type VfsOverlayMode } from './characterOverlayBridge';

export type { VfsOverlayMode };

export function readCharacterOverlayState() {
  return getActiveCharacterSelection();
}

export function applyCharacterOverlayMode(mode: VfsOverlayMode) {
  const cur = getActiveCharacterSelection();
  return setActiveCharacterSelection({
    characterId: cur.characterId || 'vfs_default',
    characterName: cur.characterName || 'Personaje VFS',
    mode,
  });
}

export function mountVfsEasyMoodAndCharacterBar(): void {
  // Sin dock flotante externo: la integracion va dentro de los paneles nativos del Studio.
}
