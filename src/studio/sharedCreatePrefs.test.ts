import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SHARED_PREFS, PREFS_CHANGED_EVENT, patchSharedCreatePrefs, SHARED_PREFS_KEY, loadSharedCreatePrefs, parseSharedCreatePrefs, saveSharedCreatePrefs } from './sharedCreatePrefs.ts';

const memory = (initial?: string) => {
  const m = new Map<string, string>(initial === undefined ? [] : [[SHARED_PREFS_KEY, initial]]);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
};

test('los valores por defecto son los de Modo IA más useAgents = true', () => {
  assert.deepEqual(DEFAULT_SHARED_PREFS, { subStyle: 'hormozi', mood: 'auto', withMusic: true, withVoice: false, cta: '', handle: '', aspect: '9:16', useAgents: true, autoFix: true, socialFinish: true });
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

test('hasSavedPref: true solo si la clave está en el JSON guardado (no basta el valor por defecto)', async () => {
  const { hasSavedPref } = await import('./sharedCreatePrefs.ts');
  assert.equal(hasSavedPref('withVoice', memory()), false);
  assert.equal(hasSavedPref('withVoice', memory('{{roto')), false);
  assert.equal(hasSavedPref('withVoice', memory(JSON.stringify({ withMusic: true }))), false);
  assert.equal(hasSavedPref('withMusic', memory(JSON.stringify({ withMusic: true }))), true);
  assert.equal(hasSavedPref('withVoice', memory(JSON.stringify({ withVoice: false }))), true);
  assert.equal(hasSavedPref('withVoice', memory(JSON.stringify({ withVoice: 'x' }))), false, 'solo booleanos');
});

test('patchSharedCreatePrefs: cambiar un ajuste no vuelve explícitos los demás (voz/música siguen sin guardar)', async () => {
  const { patchSharedCreatePrefs, hasSavedPref } = await import('./sharedCreatePrefs.ts');
  const store = memory();
  const target = new EventTarget();
  let detail: any;
  target.addEventListener(PREFS_CHANGED_EVENT, (e) => { detail = (e as CustomEvent).detail; });
  const full = patchSharedCreatePrefs({ mood: 'cinematic' }, store, target);
  assert.equal(full.mood, 'cinematic');
  assert.equal(full.withVoice, false, 'el valor efectivo es el defecto');
  assert.equal(hasSavedPref('withVoice', store), false);
  assert.equal(hasSavedPref('withMusic', store), false);
  assert.equal(detail.mood, 'cinematic');
  patchSharedCreatePrefs({ withVoice: true }, store, target);
  assert.equal(hasSavedPref('withVoice', store), true);
  assert.equal(loadSharedCreatePrefs(store).mood, 'cinematic');
});

test('hasSavedPref(subStyle): true con un texto guardado (también hormozi), false si falta o está vacío', async () => {
  const { hasSavedPref } = await import('./sharedCreatePrefs.ts');
  assert.equal(hasSavedPref('subStyle', memory(JSON.stringify({ subStyle: 'hormozi' }))), true);
  assert.equal(hasSavedPref('subStyle', memory(JSON.stringify({ withMusic: true }))), false);
  assert.equal(hasSavedPref('subStyle', memory(JSON.stringify({ subStyle: '' }))), false);
  assert.equal(hasSavedPref('subStyle', memory(JSON.stringify({ subStyle: true }))), false);
  assert.equal(hasSavedPref('withMusic', memory(JSON.stringify({ withMusic: 'x' }))), false);
});

test('autoFix: defecto true, se respeta false y se guarda con un parche sin tocar lo demas', () => {
  assert.equal(parseSharedCreatePrefs(JSON.stringify({ subStyle: 'cinema' })).autoFix, true);
  assert.equal(parseSharedCreatePrefs(JSON.stringify({ autoFix: false })).autoFix, false);
  assert.equal(parseSharedCreatePrefs(JSON.stringify({ autoFix: 'no' })).autoFix, true);
  const store = memory(JSON.stringify({ mood: 'auto' }));
  const full = patchSharedCreatePrefs({ autoFix: false }, store, new EventTarget());
  assert.equal(full.autoFix, false);
  assert.deepEqual(JSON.parse(store.getItem(SHARED_PREFS_KEY) as string), { mood: 'auto', autoFix: false });
});

test('socialFinish: por defecto true; un false guardado se respeta; basura vuelve al defecto', () => {
  assert.equal(DEFAULT_SHARED_PREFS.socialFinish, true);
  assert.equal(parseSharedCreatePrefs(JSON.stringify({ socialFinish: false })).socialFinish, false);
  assert.equal(parseSharedCreatePrefs(JSON.stringify({ socialFinish: 'no' })).socialFinish, true);
  assert.equal(parseSharedCreatePrefs(JSON.stringify({ subStyle: 'cinema' })).socialFinish, true);
  const store = memory();
  const next = patchSharedCreatePrefs({ socialFinish: false }, store, new EventTarget());
  assert.equal(next.socialFinish, false);
  assert.equal(loadSharedCreatePrefs(store).socialFinish, false);
});
