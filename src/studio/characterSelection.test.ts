import test from 'node:test';
import assert from 'node:assert/strict';
import { readCharacterSelection, writeCharacterSelection, toRequestCharacter } from './characterSelection.ts';

function installFakeWindow(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const events: Array<{ type: string; detail: unknown }> = [];
  const localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = { localStorage, dispatchEvent: (e: { type: string; detail: unknown }) => { events.push({ type: e.type, detail: e.detail }); return true; } };
  g.localStorage = localStorage;
  g.CustomEvent = class { type: string; detail: unknown; constructor(t: string, i?: { detail?: unknown }) { this.type = t; this.detail = i?.detail; } };
  return { store, events };
}

test('sin nada guardado: selección vacía en modo auto', () => {
  installFakeWindow();
  assert.deepEqual(readCharacterSelection(), { characterId: '', characterName: '', mode: 'auto' });
});

test('escribir y leer devuelve lo mismo, con las claves y el evento de siempre', () => {
  const { store, events } = installFakeWindow();
  const w = writeCharacterSelection({ characterId: 'char_1', characterName: 'Pepe', mode: 'walk_across' });
  assert.deepEqual(w, { characterId: 'char_1', characterName: 'Pepe', mode: 'walk_across' });
  assert.deepEqual(readCharacterSelection(), w);
  assert.equal(store.get('vfs_selected_character_id_v1'), 'char_1');
  assert.equal(store.get('vfs_character_overlay_mode'), 'walk_across');
  assert.ok(store.get('vfs_active_character_selection'));
  assert.equal(events.at(-1)?.type, 'vfs:character-selection-changed');
});

test('escritura parcial conserva el resto', () => {
  installFakeWindow();
  writeCharacterSelection({ characterId: 'a', characterName: 'A', mode: 'pause_side' });
  assert.deepEqual(writeCharacterSelection({ mode: 'none' }), { characterId: 'a', characterName: 'A', mode: 'none' });
});

test('lee el formato antiguo {id,name,mode} de vfs-character-ui.js', () => {
  installFakeWindow({ vfs_active_character_selection: JSON.stringify({ id: 'char_9', name: 'Viejo', mode: 'pause_side' }) });
  assert.deepEqual(readCharacterSelection(), { characterId: 'char_9', characterName: 'Viejo', mode: 'pause_side' });
});

test('JSON corrupto o modo inválido caen a valores seguros', () => {
  installFakeWindow({ vfs_active_character_selection: '{no json' });
  assert.deepEqual(readCharacterSelection(), { characterId: '', characterName: '', mode: 'auto' });
  installFakeWindow({ vfs_active_character_selection: JSON.stringify({ characterId: 'x', mode: 'volar' }) });
  assert.equal(readCharacterSelection().mode, 'auto');
});

test('toRequestCharacter: none o sin id → undefined', () => {
  assert.equal(toRequestCharacter({ characterId: 'c', characterName: '', mode: 'none' }), undefined);
  assert.equal(toRequestCharacter({ characterId: '', characterName: '', mode: 'auto' }), undefined);
  assert.deepEqual(toRequestCharacter({ characterId: 'c', characterName: 'C', mode: 'auto' }), { id: 'c', mode: 'auto' });
});
