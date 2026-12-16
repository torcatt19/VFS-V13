// P-15 (deuda tecnica): idempotencia de las rutas que crean trabajos de pago. Modo JSON (no necesita PostgreSQL).
// Usa un ADAPTADOR SIMULADO de video: no se llama a ningun proveedor real ni se consumen creditos reales.
//
//  - Las pruebas normales CARACTERIZAN el comportamiento actual (pasan hoy).
//  - Las marcadas `todo` describen el comportamiento DESEADO tras la correccion (fallan hoy; el informe las cita):
//      T1 dos peticiones simultaneas con la misma clave -> 1 solo envio al proveedor y 1 solo cobro.
//      T2 la misma clave con un cuerpo distinto -> se rechaza (no devuelve en silencio el trabajo anterior).
//    Cuando se implemente la propuesta (PROPUESTA_P15_IDEMPOTENCIA.md), basta quitar `todo` y deben pasar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGatewayApp } from '../../src/app.js';
import { loadGatewayConfig } from '../../src/core/config.js';
import { track } from './helpers.js';

// Token FALSO de prueba (no es una credencial real).
const TOKEN = 'vf_test_token_p15000001';
const auth = { authorization: `Bearer ${TOKEN}` };

const cfg = () =>
  loadGatewayConfig({
    NODE_ENV: 'test',
    PORT: '8787',
    ALLOWED_EXTENSION_IDS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    LICENSE_TOKENS: `${TOKEN}:pro:1000`,
    ADMIN_API_KEY: 'admin_prueba_no_real',
    WEBHOOK_SECRET: 'hook_prueba_no_real',
    RATE_LIMIT_MAX_PER_MIN: '100000',
  });

async function open() {
  const g = track(await buildGatewayApp(cfg(), { stateFilePath: null }));
  const calls = { submits: 0 };
  // Sustituye el adaptador `ffmpeg_local` por uno simulado y lento (la ventana de la carrera): nada sale de la maquina.
  (g.ctx.renderEngine as unknown as { registerVideoAdapter(a: unknown): void }).registerVideoAdapter({
    providerId: 'ffmpeg_local',
    listModels: () => [],
    submit: async (input: { prompt: string }) => {
      calls.submits++;
      await new Promise((r) => setTimeout(r, 100));
      return { provider: 'ffmpeg_local', model: 'ffmpeg_local/simulado', externalJobId: `sim_${calls.submits}`, status: 'processing', statusUrl: '', responseUrl: '', enrichedPrompt: input.prompt };
    },
    poll: async () => ({ status: 'processing', progress: 10, logs: [] }),
    cancel: async () => true,
  });
  const lic = g.ctx.auth.authenticateBearer(auth.authorization)!;
  const credits = () => g.ctx.auth.snapshot(lic).creditsRemaining;
  const post = (key: string, prompt: string) =>
    g.app.inject({ method: 'POST', url: '/v1/render/video', headers: { ...auth, 'idempotency-key': key }, payload: { provider: 'ffmpeg_local', prompt } });
  return { g, calls, credits, post };
}

test('P15 caracterizacion: reintento SECUENCIAL con la misma clave devuelve el mismo trabajo (1 envio, 1 cobro)', async () => {
  const { calls, credits, post } = await open();
  const before = credits();
  const a = await post('clave-p15-0001', 'gato');
  const b = await post('clave-p15-0001', 'gato');
  assert.equal(a.statusCode, 202);
  assert.equal(b.statusCode, 200);
  assert.equal(b.json().idempotent, true);
  assert.equal(a.json().job.id, b.json().job.id);
  assert.equal(calls.submits, 1);
  assert.equal(before - credits(), 10, 'un solo cobro');
});

test('P15 caracterizacion: claves distintas crean trabajos distintos', async () => {
  const { calls, post } = await open();
  const a = await post('clave-p15-0002', 'gato');
  const b = await post('clave-p15-0003', 'gato');
  assert.notEqual(a.json().job.id, b.json().job.id);
  assert.equal(calls.submits, 2);
});

test('P15 T1 [TODO P-15] dos peticiones SIMULTANEAS con la misma clave: 1 solo envio y 1 solo cobro', { todo: 'P-15: hoy hay 2 envios y 2 cobros (la clave se registra tras llamar al proveedor)' }, async () => {
  const { calls, credits, post } = await open();
  const before = credits();
  const [a, b] = await Promise.all([post('clave-p15-0004', 'gato'), post('clave-p15-0004', 'gato')]);
  assert.equal(calls.submits, 1, `envios al proveedor: ${calls.submits}`);
  assert.equal(before - credits(), 10, `creditos cobrados: ${before - credits()}`);
  assert.equal(a.json().job.id, b.json().job.id, 'ambas respuestas apuntan al mismo trabajo');
});

test('P15 T2 [TODO P-15] la misma clave con un cuerpo DISTINTO se rechaza (no se devuelve en silencio el trabajo anterior)', { todo: 'P-15: hoy devuelve 200 idempotent:true con el trabajo del primer cuerpo' }, async () => {
  const { post } = await open();
  await post('clave-p15-0005', 'gato');
  const r = await post('clave-p15-0005', 'perro totalmente distinto');
  assert.ok([409, 422].includes(r.statusCode), `esperaba 409/422 y recibi ${r.statusCode}`);
});
