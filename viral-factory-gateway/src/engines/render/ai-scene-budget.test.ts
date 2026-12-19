import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiSceneBudget, keyAiScenes, settleFailedAiJob } from './ai-scene-budget.js';

const specs = (s: string) => [...s].map((c) => ({ kind: c === 'a' ? 'ai' : 'stock' }));

test('keyAiScenes: primera, última y la del medio de las pedidas como IA', () => {
  assert.deepEqual([...keyAiScenes([])], []);
  assert.deepEqual([...keyAiScenes(specs('sss'))], []);
  assert.deepEqual([...keyAiScenes(specs('a'))], [0]);
  assert.deepEqual([...keyAiScenes(specs('asa'))], [0, 2]);
  assert.deepEqual([...keyAiScenes(specs('aaaaaaaa'))].sort((x, y) => x - y), [0, 3, 7]);
});

test('presupuesto: tope por escena y por vídeo, motores fallidos y escenas no clave', () => {
  const b = createAiSceneBudget(specs('asaa'), { sceneMs: 100, videoMs: 150 });
  assert.match(b.refuse(1)!, /reservado/);
  assert.equal(b.refuse(0), undefined);
  assert.equal(b.waitMs(0), 100);
  b.spend(0, 100, 'lento');
  assert.match(b.refuse(0)!, /agotado/);
  assert.equal(b.isDead('lento'), true);
  assert.equal(b.isDead('otro'), false);
  assert.equal(b.waitMs(2), 50, 'queda lo del vídeo, no los 100 de la escena');
  b.spend(2, 50);
  assert.match(b.refuse(3)!, /agotado/);
});

test('settleFailedAiJob: un solo reembolso en cada caso, y cancela lo que sigue en marcha', async () => {
  const run = async (job: { status: string; creditsRefunded?: boolean } | undefined, cancelFails = false) => {
    let refunds = 0;
    let cancels = 0;
    await settleFailedAiJob({
      get: () => job,
      cancel: async (j) => { cancels++; if (cancelFails) throw new Error('red'); j.status = 'cancelled'; j.creditsRefunded = true; refunds++; },
      refund: () => { refunds++; },
    });
    return { refunds, cancels };
  };
  assert.deepEqual(await run(undefined), { refunds: 1, cancels: 0 }, 'falló el envío');
  assert.deepEqual(await run({ status: 'failed', creditsRefunded: true }), { refunds: 1 - 1, cancels: 0 }, 'el hijo ya devolvió');
  assert.deepEqual(await run({ status: 'processing' }), { refunds: 1, cancels: 1 }, 'se agotó la espera');
  assert.deepEqual(await run({ status: 'processing' }, true), { refunds: 1, cancels: 1 }, 'la cancelación falla');
  assert.deepEqual(await run({ status: 'completed' }), { refunds: 1, cancels: 0 }, 'terminó sin archivo');
});
