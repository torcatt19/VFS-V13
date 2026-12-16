// Control de gasto del backend: ningún motor de pago se ejecuta sin VF_ALLOW_PAID_VIDEO_ENGINES=1 + aprobación por petición.
// Todo con fetch SIMULADO: si el Gateway intentara llamar a un proveedor de pago, la prueba lo detecta y falla.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideSpend, parseCostApproval, spendClassOf } from './spend-guard.js';
import { loadGatewayConfig } from './config.js';
import { buildGatewayApp } from '../app.js';
import { resolveDualRenderTarget } from '../engines/render/router.js';

test('decideSpend: gratis pasa; de pago necesita las dos llaves; coste desconocido se bloquea', () => {
  assert.equal(decideSpend('ffmpeg_local', 0, false).allowed, true);
  assert.equal(decideSpend('comfyui', 0, false).allowed, true);
  assert.equal(decideSpend('huggingface', 0, false).spendClass, 'free_quota');
  assert.equal(decideSpend('json2video', 0.05, false).allowed, false, 'sin interruptor global');
  assert.equal(decideSpend('json2video', 0.05, true).allowed, false, 'sin aprobación por petición');
  assert.equal(decideSpend('json2video', 0.05, true, { provider: 'apiframe', maxUsd: 5 }).allowed, false, 'aprobación de OTRO motor');
  assert.equal(decideSpend('json2video', 0.5, true, { provider: 'json2video', maxUsd: 0.1 }).allowed, false, 'supera el tope');
  assert.equal(decideSpend('json2video', 0.05, true, { provider: 'json2video', maxUsd: 0.1 }).allowed, true);
  assert.equal(decideSpend('kling', null, true, { provider: 'kling', maxUsd: 5 }).allowed, false, 'coste desconocido');
  assert.equal(spendClassOf('motor_inventado'), 'unknown');
  assert.equal(decideSpend('motor_inventado', null, true, { provider: 'motor_inventado', maxUsd: 5 }).allowed, false);
  assert.equal(parseCostApproval({ provider: 'fal', maxUsd: 1 })?.provider, 'fal');
  assert.equal(parseCostApproval({ provider: 'fal', maxUsd: 0 }), undefined);
  assert.equal(parseCostApproval({ provider: 'fal; rm', maxUsd: 1 }), undefined);
  assert.equal(parseCostApproval('fal'), undefined);
});

test('exportación: la nube (Shotstack, de pago) solo se usa con autorización; si no, local gratis sin error', () => {
  assert.equal(resolveDualRenderTarget('cloud', false, false), 'ffmpeg_local');
  assert.equal(resolveDualRenderTarget('auto', false, false), 'ffmpeg_local');
});

function cfg(extra: Record<string, string> = {}) {
  return loadGatewayConfig({ NODE_ENV: 'test', PORT: '8787', LICENSE_TOKENS: 'vf_spend_tok:pro:100', JSON2VIDEO_API_KEYS: 'j2v_fake_key_1', APIFRAME_API_KEYS: 'afk_fake_key_1', ...extra });
}

async function withFetchSpy<T>(fn: (calls: string[]) => Promise<T>): Promise<T> {
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(u);
    if (/json2video|apiframe/.test(u)) return new Response(JSON.stringify({ success: true, project: 'p1', status: 'done', movie: { url: 'https://assets.json2video.com/x.mp4' } }), { headers: { 'content-type': 'application/json' } });
    return real(input as never);
  }) as typeof fetch;
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}

test('HTTP: motor de pago pedido sin autorización → 402 PAID_BLOCKED, sin llamar al proveedor y sin cobrar créditos', async () => {
  const { app } = await buildGatewayApp(cfg());
  try {
    await withFetchSpy(async (calls) => {
      const auth = { authorization: 'Bearer vf_spend_tok' };
      for (const payload of [
        { provider: 'json2video', prompt: 'Calle con lluvia de noche', durationSec: 5 },
        { model: 'apiframe/kling-3.0', prompt: 'Calle con lluvia de noche', durationSec: 5 },
        { provider: 'json2video', prompt: 'Calle con lluvia de noche', durationSec: 5, costApproval: { provider: 'json2video', maxUsd: 5 } },
      ]) {
        const r = await app.inject({ method: 'POST', url: '/v1/render/video', headers: auth, payload });
        assert.equal(r.statusCode, 402, JSON.stringify(payload));
        assert.equal(r.json().code, 'PAID_BLOCKED');
        assert.match(r.json().error, /VF_ALLOW_PAID_VIDEO_ENGINES/);
      }
      assert.equal(calls.filter((u) => /json2video|apiframe/.test(u)).length, 0, 'no se llamó a ningún proveedor de pago');
      const usage = await app.inject({ method: 'GET', url: '/v1/account/usage', headers: auth });
      assert.equal(usage.json().account.creditsRemaining, 100, 'créditos devueltos');
    });
  } finally { await app.close(); }
});

test('HTTP: con el interruptor global pero SIN aprobación de esta petición, sigue bloqueado; «auto» nunca cae en uno de pago', async () => {
  const { app } = await buildGatewayApp(cfg({ VF_ALLOW_PAID_VIDEO_ENGINES: '1' }));
  try {
    await withFetchSpy(async (calls) => {
      const auth = { authorization: 'Bearer vf_spend_tok' };
      const r1 = await app.inject({ method: 'POST', url: '/v1/render/video', headers: auth, payload: { provider: 'json2video', prompt: 'Montañas al amanecer', durationSec: 5 } });
      assert.equal(r1.statusCode, 402);
      assert.match(r1.json().error, /sin aprobación explícita/);
      const r2 = await app.inject({ method: 'POST', url: '/v1/render/video', headers: auth, payload: { provider: 'auto', prompt: 'Montañas al amanecer', durationSec: 5 } });
      if (r2.statusCode === 202) assert.equal(r2.json().job.provider, 'ffmpeg_local', '«auto» solo usa motores gratis');
      else assert.equal(r2.statusCode, 402);
      assert.equal(calls.filter((u) => /json2video|apiframe/.test(u)).length, 0);
      // Con aprobación explícita para ESE motor y tope suficiente: se permite (proveedor simulado).
      const r3 = await app.inject({ method: 'POST', url: '/v1/render/video', headers: auth, payload: { provider: 'json2video', prompt: 'Montañas al amanecer', durationSec: 5, costApproval: { provider: 'json2video', maxUsd: 1 } } });
      assert.equal(r3.statusCode, 202);
      assert.ok(r3.json().job.logs.some((l: string) => /aprobado por la persona/.test(l)), 'la decisión queda registrada en el trabajo');
    });
  } finally { await app.close(); }
});

test('.env del usuario: nombres *_VIDEO_API_KEYS reconocidos; matriz sin valores; VFS_VIDEO_REQUIRE_COST_CHECK=false NO desactiva el control', async () => {
  const secret = 'kling_' + 'X'.repeat(30);
  const c = loadGatewayConfig({ NODE_ENV: 'test', PORT: '8787', LICENSE_TOKENS: 'vf_m_tok:pro:100', FAL_VIDEO_API_KEYS: 'fal_fake_1', REPLICATE_VIDEO_API_KEYS: 'r8_fake_1', KLING_API_KEYS: secret, VFS_VIDEO_REQUIRE_COST_CHECK: 'false', VFS_VIDEO_ALLOW_PROVIDER_FALLBACK: 'true' });
  assert.deepEqual(c.providerKeys.fal, ['fal_fake_1']);
  assert.deepEqual(c.providerKeys.replicate, ['r8_fake_1']);
  assert.equal(c.videoProviderKeys.kling, true);
  assert.equal(c.videoPolicy.costCheckRequestedOff, true);
  const { app } = await buildGatewayApp(c);
  try {
    const r = await app.inject({ method: 'GET', url: '/v1/engines/providers', headers: { authorization: 'Bearer vf_m_tok' } });
    assert.equal(r.statusCode, 200);
    assert.ok(!r.body.includes(secret) && !r.body.includes('fal_fake_1'), 'la matriz nunca expone valores');
    const kling = r.json().providers.find((p: { id: string }) => p.id === 'kling');
    assert.equal(kling.keyPresent, true);
    assert.equal(kling.authVerified, false);
    assert.equal(kling.generationValidated, false);
    assert.equal(kling.blockedByBudget, true);
    assert.equal(r.json().providers.length, 16);
    const rep = await app.inject({ method: 'POST', url: '/v1/render/video', headers: { authorization: 'Bearer vf_m_tok' }, payload: { provider: 'replicate', prompt: 'Bosque con niebla', durationSec: 5 } });
    assert.equal(rep.statusCode, 402, 'sigue bloqueado aunque el .env pida quitar el control');
  } finally { await app.close(); }
});
