import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSceneMedia } from './scene-media.js';

test('normalizeSceneMedia conserva queries (max 3, 120 caracteres, sin vacias) en stock y auto', () => {
  const long = 'x'.repeat(200);
  const { specs, errors } = normalizeSceneMedia([
    { kind: 'stock', query: 'a', queries: ['a', '  ', long, 'c', 'd', 7] },
    { kind: 'auto', prompt: 'p', query: 'a', queries: ['a', 'b'] },
    { kind: 'stock', query: 'a', queries: 'no' },
  ], 3);
  assert.deepEqual(errors, []);
  assert.deepEqual(specs[0].queries, ['a', 'x'.repeat(120), 'c']);
  assert.deepEqual(specs[1].queries, ['a', 'b']);
  assert.equal(specs[2].queries, undefined);
});
