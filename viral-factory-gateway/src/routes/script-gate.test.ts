// Compuerta del guion en produce-local: instrucciones en el guion -> 422 sin cobrar; guion limpio sigue igual.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGatewayConfig } from '../core/config.js';
import { buildGatewayApp } from '../app.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import type { AgentLlm } from '../engines/agents/types.js';

const TOKEN = 'vf_script_gate_tok';
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const OWNER = 'Mostrar un amanecer sobre el mar con primeros planos. Explicar por qué el agua calma la mente. Narración en español, utilizar imágenes de olas y datos sorprendentes.';
const noLlm: AgentLlm = { available: () => false, vision: () => false, async json() { return null; } };
const usage = async (app: Awaited<ReturnType<typeof buildGatewayApp>>['app']) => (await app.inject({ method: 'GET', url: '/v1/account/usage', headers: H })).json();

test('produce-local: guion con instrucciones y sin IA -> 422 script_has_instructions, sin cobrar ni crear job', async () => {
  setAgentLlmForTests(noLlm);
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const before = JSON.stringify(await usage(app));
    const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script: OWNER, music: 'none', sceneMedia: [{ kind: 'text' }] } });
    assert.equal(res.statusCode, 422, res.body);
    const b = res.json();
    assert.equal(b.ok, false);
    assert.equal(b.code, 'script_has_instructions');
    assert.match(b.error, /instrucciones/i);
    assert.ok(Array.isArray(b.removed) && b.removed.length >= 2);
    assert.equal(JSON.stringify(await usage(app)), before);
    const plan = await app.inject({ method: 'POST', url: '/v1/render/produce-local/plan', headers: H, payload: { script: OWNER } });
    assert.equal(plan.statusCode, 422);
    assert.equal(plan.json().code, 'script_has_instructions');
  } finally {
    setAgentLlmForTests(null);
    await app.close();
  }
});

test("produce-local/plan: scriptPolish 'off' bloquea si hay meta; un guion limpio sale igual con script.source clean", async () => {
  setAgentLlmForTests(noLlm);
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const off = await app.inject({ method: 'POST', url: '/v1/render/produce-local/plan', headers: H, payload: { script: OWNER, scriptPolish: 'off' } });
    assert.equal(off.statusCode, 422);
    const clean = 'Primero, apunta cada gasto durante una semana. Así se ve tu mes en una hoja. Por último, guarda un poco cada día.';
    const ok = await app.inject({ method: 'POST', url: '/v1/render/produce-local/plan', headers: H, payload: { script: clean } });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.deepEqual(ok.json().script, { source: 'clean', changed: false, removed: [] });
  } finally {
    setAgentLlmForTests(null);
    await app.close();
  }
});

test('produce-local/plan: con IA se narra el guion reescrito (script.source ai)', async () => {
  const GOOD = 'El mar al amanecer tiene un truco secreto. Su ruido baja el ritmo de tu mente. Guarda este vídeo y vuelve cuando lo necesites.';
  const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
  setAgentLlmForTests({ available: () => true, vision: () => false, async json<T>(p: { validate: (r: unknown) => T | null }) { const d = p.validate({ narration: GOOD }); return d === null ? null : { data: d, meta }; } });
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local/plan', headers: H, payload: { script: OWNER } });
    assert.equal(res.statusCode, 200, res.body);
    const j = res.json();
    assert.equal(j.script.source, 'ai');
    assert.equal(j.script.changed, true);
    assert.match(JSON.stringify(j.plan), /truco secreto/);
    assert.doesNotMatch(JSON.stringify(j.plan), /Mostrar|Narración/);
  } finally {
    setAgentLlmForTests(null);
    await app.close();
  }
});

test('director/brief: texto mixto con IA -> la narración se pule por polishScript (y sin IA solo se quitan las órdenes)', async () => {
  const GOOD = 'El ahorro no es privarse de todo. Es decidir adónde va tu dinero cada semana. Empieza hoy con un pequeño paso y verás el cambio.';
  const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
  let polishCalls = 0;
  setAgentLlmForTests({ available: () => true, vision: () => false, async json<T>(p: { validate: (r: unknown) => T | null }) { const d = p.validate({ narration: GOOD }); if (d !== null) polishCalls++; return d === null ? null : { data: d, meta }; } });
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const text = 'El vídeo debe ser vertical y durar 40 segundos.\nMostrar un banco con primeros planos. Ahorrar no es privarse. Es decidir a dónde va tu dinero.';
    const res = await app.inject({ method: 'POST', url: '/v1/director/brief', headers: H, payload: { text, purpose: 'viral', platform: 'vertical' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.match(res.json().sceneTexts.join(' '), /decidir adónde va tu dinero/);
    assert.doesNotMatch(res.json().sceneTexts.join(' '), /Mostrar|vídeo debe/);
    assert.ok(polishCalls >= 1);
  } finally {
    setAgentLlmForTests(null);
    await app.close();
  }
});
