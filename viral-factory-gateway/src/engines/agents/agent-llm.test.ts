import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentLlm, agentsEnabled, extractJson, type AgentRouter } from './agent-llm.js';
import { activityBus } from './activity-bus.js';

const validate = (raw: unknown) => (raw && typeof raw === 'object' && 'ok' in (raw as object) ? (raw as { ok: number }) : null);
const env = (extra: Record<string, string> = {}) => ({ VF_AGENT_PROVIDERS: 'cloudflare,groq,openrouter', ...extra }) as NodeJS.ProcessEnv;

function fakeTextGen(answers: Array<string | Error | 'hang'>) {
  let i = 0;
  const calls: unknown[] = [];
  return {
    calls,
    generate: async (_s: string, _u: string, opts: { timeoutMs?: number }) => {
      calls.push(opts);
      const a = answers[Math.min(i++, answers.length - 1)];
      if (a === 'hang') return new Promise<string>(() => {});
      if (a instanceof Error) throw a;
      return a;
    },
    remaining: () => 42,
    planningModel: 'cf-model',
  };
}
type AgentCompleteRequest = Parameters<AgentRouter['complete']>[0];
function fakeRouter(answers: Array<string | Error>, providers: string[] = ['groq']): AgentRouter & { calls: AgentCompleteRequest[] } {
  let i = 0;
  const calls: AgentCompleteRequest[] = [];
  return {
    calls,
    complete: async (req) => {
      calls.push(req);
      const a = answers[Math.min(i++, answers.length - 1)];
      if (a instanceof Error) throw a;
      return {
        provider: req.preferredProvider ?? 'groq',
        model: 'm',
        text: a,
        usage: { inputTokens: 0, outputTokens: 0, estimatedUsd: 0 },
        latencyMs: 1,
      };
    },
    getHealth: () => ({ configuredProviders: providers }),
  };
}

test('extractJson con fences y texto previo', () => {
  assert.deepEqual(extractJson('Claro:\n```json\n{"a":1}\n```\nfin'), { a: 1 });
  assert.deepEqual(extractJson('texto [1,2] mas'), [1, 2]);
  assert.throws(() => extractJson('sin json'));
});

test('agentsEnabled', () => {
  assert.equal(agentsEnabled({} as NodeJS.ProcessEnv), true);
  assert.equal(agentsEnabled({ VF_AGENTS: 'off' } as NodeJS.ProcessEnv), false);
});

test('JSON valido a la primera', async () => {
  const llm = createAgentLlm({ textGen: fakeTextGen(['{"ok":1}']), env: env() });
  const r = await llm.json({ system: 's', user: 'u', validate });
  assert.equal(r?.data.ok, 1);
  assert.equal(r?.meta.repaired, false);
  assert.equal(r?.meta.provider, 'cloudflare');
  assert.equal(r?.meta.model, 'cf-model');
});

test('invalido y luego valido -> repaired', async () => {
  const llm = createAgentLlm({ textGen: fakeTextGen(['no json', '{"ok":2}']), env: env() });
  const r = await llm.json({ system: 's', user: 'u', validate });
  assert.equal(r?.data.ok, 2);
  assert.equal(r?.meta.repaired, true);
});

test('invalido dos veces -> null', async () => {
  const llm = createAgentLlm({ textGen: fakeTextGen(['no', 'tampoco']), env: env({ VF_AGENT_PROVIDERS: 'cloudflare' }) });
  assert.equal(await llm.json({ system: 's', user: 'u', validate }), null);
});

test('primer proveedor lanza (cupo) -> usa el segundo', async () => {
  const router = fakeRouter(['{"ok":3}']);
  const llm = createAgentLlm({ textGen: fakeTextGen([new Error('quota')]), router, env: env() });
  const r = await llm.json({ system: 's', user: 'u', validate });
  assert.equal(r?.data.ok, 3);
  assert.equal(r?.meta.provider, 'groq');
  assert.equal(router.calls[0].responseFormat, 'json');
});

test('VF_AGENTS=off no llama a nadie', async () => {
  const tg = fakeTextGen(['{"ok":1}']);
  const llm = createAgentLlm({ textGen: tg, env: env({ VF_AGENTS: 'off' }) });
  assert.equal(llm.available(), false);
  assert.equal(await llm.json({ system: 's', user: 'u', validate }), null);
  assert.equal(tg.calls.length, 0);
});

test('timeout pasa al siguiente proveedor', async () => {
  const router = fakeRouter(['{"ok":4}']);
  const llm = createAgentLlm({ textGen: fakeTextGen(['hang']), router, env: env() });
  const r = await llm.json({ system: 's', user: 'u', validate, timeoutMs: 30 });
  assert.equal(r?.meta.provider, 'groq');
});

test('con imagenes solo proveedores con vision', async () => {
  const tg = fakeTextGen(['{"ok":1}']);
  const router = fakeRouter(['{"ok":5}'], ['groq']);
  const llm = createAgentLlm({ textGen: tg, router, env: env() });
  assert.equal(llm.vision(), true);
  const r = await llm.json({ system: 's', user: 'u', validate, images: [{ label: 'f1', base64: 'AAAA' }] });
  assert.equal(r?.meta.provider, 'groq');
  assert.equal(tg.calls.length, 0);
  const noVis = createAgentLlm({ textGen: tg, router: fakeRouter(['{"ok":1}'], ['cloudflare']), env: env() });
  assert.equal(noVis.vision(), false);
  assert.equal(await noVis.json({ system: 's', user: 'u', validate, images: [{ label: 'f1', base64: 'AAAA' }] }), null);
});

test('trace emite thinking y done / rules', async () => {
  const lic = 'lic-trace-1';
  const llm = createAgentLlm({ textGen: fakeTextGen(['{"ok":1}']), env: env() });
  await llm.json({ system: 's', user: 'u', validate, trace: { agent: 'director', licenseId: lic, jobId: 'j1' } });
  const ev = activityBus.since(lic, 0);
  assert.deepEqual(ev.map((e) => e.state), ['thinking', 'done']);
  assert.equal(ev[1].provider, 'cloudflare');
  assert.equal(ev[1].agent, 'director');

  const lic2 = 'lic-trace-2';
  const bad = createAgentLlm({ textGen: fakeTextGen(['x', 'y']), env: env({ VF_AGENT_PROVIDERS: 'cloudflare' }) });
  assert.equal(await bad.json({ system: 's', user: 'u', validate, trace: { agent: 'producer', licenseId: lic2 } }), null);
  assert.deepEqual(activityBus.since(lic2, 0).map((e) => e.state), ['thinking', 'rules']);
});

test('reparacion que lanza es terminal: no se llama al proveedor B', async () => {
  const router = fakeRouter(['{"ok":9}']);
  const llm = createAgentLlm({ textGen: fakeTextGen(['basura', new Error('boom')]), router, env: env() });
  assert.equal(await llm.json({ system: 's', user: 'u', validate }), null);
  assert.equal(router.calls.length, 0);
});

test('A agota el timeout y B responde', async () => {
  const router = fakeRouter(['{"ok":7}']);
  const llm = createAgentLlm({ textGen: fakeTextGen(['hang']), router, env: env() });
  const r = await llm.json({ system: 's', user: 'u', validate, timeoutMs: 30 });
  assert.equal(r?.data.ok, 7);
  assert.equal(r?.meta.provider, 'groq');
});

test('deadline agotado por A: B no se llama', async () => {
  let t = 0;
  const tg = { ...fakeTextGen([]), generate: async () => { t += 6000; throw new Error('lento'); } };
  const router = fakeRouter(['{"ok":1}']);
  const llm = createAgentLlm({ textGen: tg, router, env: env(), now: () => t });
  assert.equal(await llm.json({ system: 's', user: 'u', validate, timeoutMs: 100 }), null);
  assert.equal(router.calls.length, 0);
});

test('quota() devuelve el cupo del generador de texto y undefined sin el', () => {
  const withTg = createAgentLlm({ textGen: { remaining: () => 7 } as never, env: {} as NodeJS.ProcessEnv });
  assert.equal(withTg.quota?.(), 7);
  assert.equal(createAgentLlm({ env: {} as NodeJS.ProcessEnv }).quota?.(), undefined);
});

test('visión: varios fotogramas viajan en un solo mosaico y el prompt explica los paneles; si el mosaico falla, van sueltos', async () => {
  const seen: Array<{ images?: Array<{ label: string }>; prompt: string }> = [];
  const router = { getHealth: () => ({ configuredProviders: ['groq'] }), async complete(req: { images?: Array<{ label: string }>; prompt: string }) { seen.push(req); return { text: '{"ok":true}', model: 'm' } as never; } };
  const images = [0, 3].map((i) => ({ label: `escena ${i}`, base64: 'AA' }));
  const call = (mosaic: () => Promise<{ label: string; base64: string }>) => createAgentLlm({ router, env: {}, mosaic }).json({ system: 's', user: 'u', images, validate: (r) => r });
  assert.ok(await call(async () => ({ label: 'mosaico', base64: 'BB' })));
  assert.deepEqual(seen[0].images?.map((i) => i.label), ['mosaico']);
  assert.match(seen[0].prompt, /panel 1 = escena 0; panel 2 = escena 3/);
  assert.ok(await call(async () => { throw new Error('ffmpeg'); }));
  assert.equal(seen[1].images?.length, 2);
  assert.equal(seen[1].prompt, 'u');
});

const visionCase = (fail: string[], opts: { configured?: string[]; env?: Record<string, string>; providers?: string[] } = {}) => {
  const asked: string[] = [];
  const strict: unknown[] = [];
  const router = { getHealth: () => ({ configuredProviders: opts.configured ?? ['groq', 'gemini', 'openrouter'] }), async complete(req: { preferredProvider?: string; strictProvider?: boolean }) { asked.push(String(req.preferredProvider)); strict.push(req.strictProvider); if (fail.includes(String(req.preferredProvider))) throw new Error('429'); return { text: '{"ok":1}', model: 'm' } as never; } };
  const llm = createAgentLlm({ router, env: opts.env ?? {} });
  return { asked, strict, llm, run: () => llm.json({ system: 's', user: 'u', images: [{ label: 'escena 0', base64: 'AA' }], validate, ...(opts.providers ? { providers: opts.providers } : {}) }) };
};

test('visión: gemini va antes que groq; si falla, sigue groq', async () => {
  const a = visionCase([]);
  assert.equal((await a.run())?.meta.provider, 'gemini');
  assert.deepEqual(a.asked, ['gemini']);
  const b = visionCase(['gemini']);
  assert.equal((await b.run())?.meta.provider, 'groq');
  assert.deepEqual(b.asked, ['gemini', 'groq']);
  assert.ok(b.strict.every((x) => x === true), 'cada intento va solo a su proveedor');
});

test('providers limita la llamada: con [gemini] no se toca groq', async () => {
  const a = visionCase(['gemini'], { providers: ['gemini'] });
  assert.equal(await a.run(), null);
  assert.deepEqual(a.asked, ['gemini']);
  assert.equal(a.llm.canUse?.('gemini', true), true);
  assert.equal(visionCase([], { configured: ['groq'] }).llm.canUse?.('gemini', true), false);
});

test('visión: VF_AGENT_PROVIDERS filtra proveedores y basta con gemini configurado', async () => {
  const a = visionCase([], { env: { VF_AGENT_PROVIDERS: 'groq,cloudflare' } });
  await a.run();
  assert.deepEqual(a.asked, ['groq']);
  assert.equal(visionCase([], { configured: ['gemini'] }).llm.vision(), true);
});
