import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudflareTextGenerator } from './text-gen-cloudflare.js';

async function run(result: unknown): Promise<string> {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ success: true, result }), { status: 200 })) as typeof fetch;
  try {
    const g = new CloudflareTextGenerator({ accountId: 'abcdefgh12345678', apiToken: 'tok', dailyLimit: 5 });
    return await g.generate('s', 'u');
  } finally { globalThis.fetch = orig; }
}

test('texto Cloudflare: response string, response objeto (JSON ya parseado) y formato chat.completion', async () => {
  assert.equal(await run({ response: 'x'.repeat(30) }), 'x'.repeat(30));
  const asObj = await run({ response: { scenes: [{ route: 'stock', visualPrompt: 'algo largo aqui' }] } });
  assert.deepEqual(JSON.parse(asObj), { scenes: [{ route: 'stock', visualPrompt: 'algo largo aqui' }] });
  const chat = await run({ choices: [{ message: { content: '{"scenes":[{"route":"stock","why":"motivo largo"}]}' } }] });
  assert.deepEqual(JSON.parse(chat).scenes[0].route, 'stock');
  await assert.rejects(() => run({ response: 'corto' }), /sin texto/);
});
