import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SHARED_PREFS, PREFS_CHANGED_EVENT, SHARED_PREFS_KEY, loadSharedCreatePrefs, parseSharedCreatePrefs, saveSharedCreatePrefs } from './sharedCreatePrefs.ts';

const memory = (initial?: string) => {
  const m = new Map<string, string>(initial === undefined ? [] : [[SHARED_PREFS_KEY, initial]]);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
};

test('los valores por defecto son los de Modo IA más useAgents = true', () => {
  assert.deepEqual(DEFAULT_SHARED_PREFS, { subStyle: 'hormozi', mood: 'auto', withMusic: true, withVoice: false, cta: '', handle: '', aspect: '9:16', useAgents: true });
  assert.deepEqual(loadSharedCreatePrefs(memory()), DEFAULT_SHARED_PREFS);
});

test('el formato actual de vf_create_script_prefs (sin useAgents) se lee con useAgents = true', () => {
  const old = JSON.stringify({ subStyle: 'cinema', mood: 'calm', withMusic: false, withVoice: true, cta: 'Sígueme', handle: '@yo', aspect: '16:9' });
  const p = loadSharedCreatePrefs(memory(old));
  assert.equal(p.useAgents, true);
  assert.equal(p.subStyle, 'cinema');
  assert.equal(p.withMusic, false);
  assert.equal(p.withVoice, true);
  assert.equal(p.aspect, '16:9');
  assert.equal(p.handle, '@yo');
});

test('useAgents guardado en false se respeta; basura vuelve al defecto', () => {
  assert.equal(parseSharedCreatePrefs(JSON.stringify({ useAgents: false })).useAgents, false);
  assert.equal(parseSharedCreatePrefs(JSON.stringify({ useAgents: 'no' })).useAgents, true);
  assert.deepEqual(parseSharedCreatePrefs('{{no es json'), DEFAULT_SHARED_PREFS);
});

test('guardar escribe en la misma clave y lanza vf:create-prefs-changed', () => {
  const store = memory();
  const target = new EventTarget();
  const seen: unknown[] = [];
  target.addEventListener(PREFS_CHANGED_EVENT, (e) => seen.push((e as CustomEvent).detail));
  const next = { ...DEFAULT_SHARED_PREFS, mood: 'auto' as const, withMusic: false, useAgents: false };
  saveSharedCreatePrefs(next, store, target);
  assert.equal(PREFS_CHANGED_EVENT, 'vf:create-prefs-changed');
  assert.deepEqual(loadSharedCreatePrefs(store), next);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], next);
});

test('guardar sin almacenamiento disponible no rompe y aun así avisa', () => {
  const target = new EventTarget();
  let n = 0;
  target.addEventListener(PREFS_CHANGED_EVENT, () => { n++; });
  saveSharedCreatePrefs(DEFAULT_SHARED_PREFS, { getItem: () => null, setItem: () => { throw new Error('lleno'); } }, target);
  assert.equal(n, 1);
});
