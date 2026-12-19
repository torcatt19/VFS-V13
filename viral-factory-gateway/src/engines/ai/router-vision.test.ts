import test from 'node:test';
import assert from 'node:assert/strict';
import { AiRouterEngine } from './router.js';

const FAKE_KEY = `gsk_${'a1B2'.repeat(12)}`;
const router = (defaultModels: Record<string, string>) => new AiRouterEngine({ defaultModels } as any, {} as any) as any;

test('visión: Groq usa un modelo vigente que ve imágenes y nunca los de solo texto ni el retirado', () => {
  const m: string[] = router({ groq: 'llama-3.3-70b-versatile' }).getModelCandidates('groq', { prompt: 'x' }, true);
  assert.equal(m[0], 'qwen/qwen3.8-27b');
  assert.ok(!m.some((x) => /llama-4-scout|llama-3\.[13]/.test(x)), m.join());
});

test('visión: OpenRouter prueba modelos gratuitos con imagen', () => {
  const m: string[] = router({}).getModelCandidates('openrouter', { prompt: 'x' }, true);
  assert.ok(m.length >= 2 && m.every((x) => x.endsWith(':free')), m.join());
});

test('visión: un modelo pedido expresamente va primero', () => {
  const m: string[] = router({}).getModelCandidates('groq', { prompt: 'x', preferredProvider: 'groq', model: 'otro/vl' }, true);
  assert.equal(m[0], 'otro/vl');
});

test('una clave pegada en *_DEFAULT_MODEL no se usa como nombre de modelo', () => {
  const listed = new AiRouterEngine({ defaultModels: { groq: FAKE_KEY }, engines: { ai: { priority: ['groq'] } } } as any, { hasKeys: () => true, canAttempt: () => true } as any).listProviders();
  assert.equal(listed[0].model, '', 'la lista de proveedores tampoco la muestra');
  for (const bad of ['csk-'+'a1'.repeat(16), 'Ab3'.repeat(12), FAKE_KEY, `sk-or-v1-${'0f'.repeat(32)}`, `grok_${'0f'.repeat(16)}_${'ab'.repeat(32)}`]) {
    const m: string[] = router({ groq: bad }).getModelCandidates('groq', { prompt: 'x' }, false);
    assert.ok(!m.includes(bad));
    assert.equal(m[0], 'openai/gpt-oss-120b');
  }
  assert.equal(router({ groq: 'openai/gpt-oss-20b' }).getModelCandidates('groq', { prompt: 'x' }, false)[0], 'openai/gpt-oss-20b');
  // Un modelo retirado que siga en la configuración tampoco se intenta.
  assert.ok(!router({ groq: 'llama-3.3-70b-versatile' }).getModelCandidates('groq', { prompt: 'x' }, false).includes('llama-3.3-70b-versatile'));
});

test('gemini: modelos vigentes para texto y visión; los 2.x retirados no se intentan aunque sigan configurados', () => {
  for (const withImages of [true, false]) {
    const m: string[] = router({ gemini: 'gemini-2.5-flash' }).getModelCandidates('gemini', { prompt: 'x' }, withImages);
    assert.equal(m[0], 'gemini-3.5-flash-lite');
    assert.ok(!m.some((x) => /gemini-2\.[05]-flash$/.test(x)), m.join());
  }
});

test('strictProvider: solo se usa el proveedor pedido, sin saltar a otros', () => {
  const r = new AiRouterEngine({ defaultModels: {}, engines: { ai: { priority: ['groq', 'gemini'], rotationMode: 'round_robin' } } } as any, { hasKeys: () => true, canAttempt: () => true } as any) as any;
  assert.deepEqual(r.buildProviderOrder({ prompt: 'x', preferredProvider: 'gemini', strictProvider: true }), ['gemini']);
  assert.ok(r.buildProviderOrder({ prompt: 'x', preferredProvider: 'gemini' }).length > 1);
});

test('strictProvider con imágenes: un 400 es un error, nunca se repite la pregunta sin la imagen', async () => {
  const pool = { hasKeys: () => true, canAttempt: () => true, getStatus: () => [{ totalKeys: 1 }], acquire: () => ({ key: 'k', index: 0 }), recordFailure: () => undefined, recordSuccess: () => undefined };
  const r = new AiRouterEngine({ defaultModels: {}, engines: { ai: { enabled: true, priority: ['gemini'] } } } as any, pool as any) as any;
  const sent: number[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init: { body: string }) => { sent.push((init.body.match(/inline_data/g) ?? []).length); return new Response('{"error":"bad image"}', { status: 400 }); }) as typeof fetch;
  try {
    await assert.rejects(() => r.complete({ prompt: 'x', preferredProvider: 'gemini', strictProvider: true, images: [{ label: 'a', base64: 'AA' }] }));
    assert.ok(sent.length > 0 && sent.every((n) => n === 1), sent.join());
  } finally { globalThis.fetch = realFetch; }
});
