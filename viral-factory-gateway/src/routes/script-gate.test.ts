// Compuerta del guion en produce-local: instrucciones en el guion -> 422 sin cobrar; guion limpio sigue igual.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGatewayConfig } from '../core/config.js';
import { buildGatewayApp } from '../app.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import type { AgentLlm } from '../engines/agents/types.js';
import { polishScriptCached, ScriptPolishCache, scriptPolishCache } from '../engines/render/script-polish-cache.js';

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

const GOODN = 'El mar al amanecer tiene un truco secreto. Su ruido baja el ritmo de tu mente. Guarda este vídeo y vuelve cuando lo necesites.';
const countingLlm = (raw: unknown, calls: { n: number }): AgentLlm => ({ available: () => true, vision: () => false, async json<T>(p: { validate: (r: unknown) => T | null }) { calls.n++; const d = p.validate(raw); return d === null ? null : { data: d, meta: { provider: 'fake', model: 'm', ms: 1, repaired: false } }; } });

test('produce-local/plan: nunca llama a la IA; con instrucciones mezcladas limpia por reglas y avisa pendingRewrite', async () => {
  const calls = { n: 0 };
  setAgentLlmForTests(countingLlm({ narration: GOODN }, calls));
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local/plan', headers: H, payload: { script: `Mostrar un amanecer con primeros planos. ${GOODN}` } });
    assert.equal(res.statusCode, 200, res.body);
    const j = res.json();
    assert.equal(j.script.source, 'rules');
    assert.equal(j.script.pendingRewrite, true);
    assert.doesNotMatch(JSON.stringify(j.plan), /Mostrar/);
    const clean = await app.inject({ method: 'POST', url: '/v1/render/produce-local/plan', headers: H, payload: { script: GOODN } });
    assert.equal(clean.json().script.pendingRewrite, undefined);
    assert.equal(calls.n, 0);
  } finally {
    setAgentLlmForTests(null);
    await app.close();
  }
});

test('produce-local: sin sceneMedia llama a la IA una vez y el segundo igual sale de la caché; con sceneMedia no llama', async () => {
  scriptPolishCache.clear();
  const calls = { n: 0 };
  setAgentLlmForTests(countingLlm({ narration: GOODN }, calls));
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const post = (extra: Record<string, unknown>, key: string) => app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: { ...H, 'idempotency-key': key }, payload: { script: OWNER, music: 'none', voiceProvider: 'none', ...extra } });
    const r1 = await post({}, 'sg-1');
    assert.equal(r1.statusCode, 202, r1.body);
    assert.equal(r1.json().script.source, 'ai');
    assert.equal(calls.n, 1);
    const r2 = await post({}, 'sg-2');
    assert.equal(r2.statusCode, 202, r2.body);
    assert.equal(r2.json().script.source, 'ai');
    assert.equal(calls.n, 1, 'segunda producción idéntica: caché');
    // Los renders reales no hacen falta: se cancelan para que el proceso de prueba termine pronto.
    for (const r of [r1, r2]) await app.inject({ method: 'POST', url: `/v1/render/jobs/${r.json().job.id}/cancel`, headers: H });
    scriptPolishCache.clear();
    calls.n = 0;
    const r3 = await post({ sceneMedia: [{ kind: 'text' }, { kind: 'text' }, { kind: 'text' }] }, 'sg-3');
    // OWNER solo tiene instrucciones: con reglas queda bloqueado y la IA no se consulta
    assert.equal(r3.statusCode, 422, r3.body);
    assert.equal(calls.n, 0);
  } finally {
    setAgentLlmForTests(null);
    scriptPolishCache.clear();
    await app.close();
  }
});

test('caché: un resultado fallido (reglas o bloqueado) no se guarda; uno de IA sí', async () => {
  const cache = new ScriptPolishCache(2);
  const failing: AgentLlm = { available: () => true, vision: () => false, async json() { return null; } };
  const r1 = await polishScriptCached(failing, 'lic', `Mostrar un amanecer. ${GOODN}`, {}, cache);
  assert.equal(r1.source, 'rules');
  assert.equal(cache.size, 0);
  const r2 = await polishScriptCached(failing, 'lic', OWNER, {}, cache);
  assert.ok(r2.blocked);
  assert.equal(cache.size, 0);
  const calls = { n: 0 };
  const good = countingLlm({ narration: GOODN }, calls);
  await polishScriptCached(good, 'lic', OWNER, {}, cache);
  await polishScriptCached(good, 'lic', OWNER, {}, cache);
  assert.equal(calls.n, 1);
  assert.equal(cache.size, 1);
  await polishScriptCached(good, 'otra', OWNER, {}, cache);
  await polishScriptCached(good, 'otra', OWNER + ' x', {}, cache);
  assert.equal(cache.size, 2, 'FIFO acotada');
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

test('las negritas pegadas de un chat no llegan a la voz ni a los subtítulos', async () => {
  const { sanitizeNarrationText } = await import('../engines/render/narration-sanitize.js');
  assert.equal(sanitizeNarrationText('**Hay alguien sentado en la cama.** Y tiene su `rostro`. Sigue #misterio y @mi_cuenta.'), 'Hay alguien sentado en la cama. Y tiene su rostro. Sigue #misterio y @mi_cuenta.');
});

test('con instrucciones: /interpret avisa sin IA, y las escenas ya separadas no se vuelven a filtrar ni se descuadran', async () => {
  setAgentLlmForTests(noLlm);
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: H, payload });
    assert.equal((await post('/v1/director/interpret', { text: 'corto' })).statusCode, 400);
    assert.equal((await post('/v1/director/interpret', { text: OWNER })).json().code, 'brief_unreadable');
    const labeled = await post('/v1/director/interpret', { text: 'Voz: Nadie sube al faro de noche.\nSe ve: un faro' });
    assert.equal(labeled.json().brief.scenes[0].show, 'un faro');
    const plan = await post('/v1/director/brief', { purpose: 'viral', platform: 'vertical', briefScenes: [{ say: 'Mostrar tu casa a un desconocido da miedo.', show: 'una puerta' }, { say: 'Yo lo hice una vez y aprendí esto.', show: 'un salón' }] });
    assert.equal(plan.statusCode, 200, plan.body);
    assert.equal(plan.json().sceneTexts.length, 2);
  } finally {
    setAgentLlmForTests(null);
    await app.close();
  }
});
