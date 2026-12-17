import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSceneOverrides, parseSharedPrefFields } from './director.js';

test('parseSceneOverrides: URL de subida mala, tipo desconocido y no-objetos pasan a null; variant se acota', () => {
  const r = parseSceneOverrides([
    { kind: 'image', url: 'https://evil.example/x.png' },
    { kind: 'video', url: '/v1/media/uploads/../../etc' },
    { kind: 'warp', query: 'x' },
    'texto',
    { kind: 'image', url: '/v1/media/uploads/a_1.png' },
    { kind: 'stock', query: 'mar', variant: 99 },
    { kind: 'stock', variant: -3 },
  ]).sceneOverrides!;
  assert.deepEqual(r.slice(0, 4), [null, null, null, null]);
  assert.deepEqual(r[4], { kind: 'image', url: '/v1/media/uploads/a_1.png' });
  assert.deepEqual(r[5], { kind: 'stock', query: 'mar', variant: 5 });
  assert.deepEqual(r[6], { kind: 'stock' });
});

test('parseSceneOverrides: más de 15 elementos, vacío, no-array o todo inválido → sin ajustes; 15 sí se aceptan', () => {
  const ok = Array.from({ length: 15 }, () => ({ kind: 'stock' }));
  assert.equal(parseSceneOverrides(ok).sceneOverrides?.length, 15);
  assert.deepEqual(parseSceneOverrides([...ok, { kind: 'stock' }]), {});
  assert.deepEqual(parseSceneOverrides([]), {});
  assert.deepEqual(parseSceneOverrides('x'), {});
  assert.deepEqual(parseSceneOverrides([{ kind: 'warp' }, null]), {});
});

test('parseSharedPrefFields: solo moods válidos y booleanos estrictos', () => {
  assert.deepEqual(parseSharedPrefFields({ visualMood: 'cinematic', withMusic: false, withVoice: true }), { visualMood: 'cinematic', withMusic: false, withVoice: true });
  assert.deepEqual(parseSharedPrefFields({ visualMood: 'rosa', withMusic: 'false', withVoice: 0 }), {});
  assert.deepEqual(parseSharedPrefFields({}), {});
});
