import test from 'node:test';
import assert from 'node:assert/strict';
import { PlanCache, hashText } from './plan-cache.js';
import type { DirectorPlanV2 } from './director-agent.js';

const plan = { scenes: [], style: 's', hookTreatment: 'h', pacing: 'balanced', source: 'ai' } as DirectorPlanV2;

test('hashText: 16 hex, estable y distinto por texto', () => {
  assert.match(hashText('hola'), /^[0-9a-f]{16}$/);
  assert.equal(hashText('hola'), hashText('hola'));
  assert.notEqual(hashText('hola'), hashText('hola!'));
});

test('put/get: planId de 12 hex; solo con misma licencia y mismo texto', () => {
  const c = new PlanCache();
  const id = c.put('L1', hashText('a'), plan);
  assert.match(id, /^[0-9a-f]{12}$/);
  assert.equal(c.get('L1', id, hashText('a')), plan);
  assert.equal(c.get('L1', id, hashText('b')), null);
  assert.equal(c.get('L2', id, hashText('a')), null);
  assert.equal(c.get('L1', 'nope', hashText('a')), null);
});

test('TTL de 2 h: caduca', () => {
  let t = 1000;
  const c = new PlanCache(() => t);
  const id = c.put('L1', 'h', plan);
  t += 2 * 60 * 60 * 1000 - 1;
  assert.equal(c.get('L1', id, 'h'), plan);
  t += 2;
  assert.equal(c.get('L1', id, 'h'), null);
});
