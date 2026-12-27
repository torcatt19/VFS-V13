import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';
import { LOCAL_PRODUCTION_LIMITS, planLocalProduction, splitScriptIntoSentences } from './local-production.js';

test('Producción local: divide el guion en frases y une las muy cortas', () => {
  const sentences = splitScriptIntoSentences('Hola.\nEsta es la segunda idea del vídeo. ¿Y la tercera? Sí!');
  assert.ok(sentences.length >= 3);
  const plan = planLocalProduction('Hola. Esta es la segunda idea del vídeo. ¿Y la tercera idea? Sí.');
  assert.ok(plan.scenes.every((s) => s.text.split(/\s+/).length >= 3), 'ninguna escena con menos de 3 palabras');
  assert.equal(plan.scenes[0].text.startsWith('Hola.'), true);
});

test('Producción local: duración por lectura dentro de límites y total coherente', () => {
  const plan = planLocalProduction('Primera idea corta aquí. ' + 'palabra '.repeat(40) + 'fin.');
  for (const s of plan.scenes) {
    assert.ok(s.durationSec >= LOCAL_PRODUCTION_LIMITS.minSceneSec && s.durationSec <= LOCAL_PRODUCTION_LIMITS.maxSceneSec);
    assert.ok(s.text.length <= LOCAL_PRODUCTION_LIMITS.maxSceneChars, 'cabe en la tarjeta');
  }
  const sum = plan.scenes.reduce((a, s) => a + s.durationSec, 0);
  assert.ok(Math.abs(sum - plan.totalDurationSec) < 0.05);
});

test('Producción local: rota los colores o respeta el elegido', () => {
  const guion = 'Una idea larga número uno. Otra idea larga número dos. Una tercera idea larga. Y la cuarta idea larga.';
  const auto = planLocalProduction(guion);
  assert.ok(new Set(auto.scenes.map((s) => s.mood)).size > 1);
  const fixed = planLocalProduction(guion, { mood: 'warm_film' });
  assert.ok(fixed.scenes.every((s) => s.mood === 'warm_film'));
});

test('Producción local: rechaza guion vacío o demasiado largo; con muchas ideas las agrupa y conserva toda la narración', () => {
  assert.throws(() => planLocalProduction('  '), /demasiado corto/);
  assert.throws(() => planLocalProduction('a'.repeat(LOCAL_PRODUCTION_LIMITS.maxChars + 1)), /demasiado largo/);
  const muchas = Array.from({ length: 20 }, (_, i) => `Idea número ${i} ${'palabra '.repeat(8).trim()}.`).join(' ');
  const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
  for (const historia of [muchas, Array(17).fill('El viejo faro llevaba años apagado cuando la niña subió por primera vez las escaleras con una linterna en la mano.').join(' ')]) {
    const p = planLocalProduction(historia);
    assert.ok(p.scenes.length <= LOCAL_PRODUCTION_LIMITS.maxScenes);
    assert.equal(squash(p.scenes.map((s) => s.text).join(' ')), squash(historia), 'no se pierde ni una palabra');
    assert.ok(p.scenes.every((s) => s.durationSec >= s.text.split(/\s+/).length / LOCAL_PRODUCTION_LIMITS.wordsPerSecond - 0.01), 'da tiempo a decirla');
  }
});

test('Producción local: un solo pedido produce un MP4 real, sin IA (se omite sin ffmpeg)', async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return t.skip('ffmpeg no disponible');
  const cfg = loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: 'vf_local_prod_tok:pro:100' });
  const { app, ctx } = await buildGatewayApp(cfg);
  // Sin Internet: antes esperaba a un archivo público real y a veces no terminaba a tiempo.
  (ctx.mediaEngine as unknown as { search: unknown }).search = async (p: { query: string }) => ({ cached: false, query: p.query, originalQuery: p.query, total: 0, sourcesQueried: [], items: [] });
  const H = { authorization: 'Bearer vf_local_prod_tok', 'content-type': 'application/json' };
  try {
    const bad = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script: '   ' } });
    assert.equal(bad.statusCode, 400);
    const sq = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script: 'Una frase de prueba larga.', aspectRatio: '1:1' } });
    assert.equal(sq.statusCode, 400);
    const noAuth = await app.inject({ method: 'POST', url: '/v1/render/produce-local', payload: { script: 'Una frase de prueba larga.' } });
    assert.ok([401, 403].includes(noAuth.statusCode));

    const res = await app.inject({
      method: 'POST',
      url: '/v1/render/produce-local',
      headers: { ...H, 'idempotency-key': 'prod-local-test-1' },
      payload: { script: 'Primera idea de prueba para el vídeo. Segunda idea para comprobar la unión.', aspectRatio: '9:16', watermarkHandle: '@prueba' },
    });
    assert.equal(res.statusCode, 202);
    const first = res.json();
    assert.equal(first.aiUsed, false);
    assert.equal(first.plan.scenes.length, 2);

    const again = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: { ...H, 'idempotency-key': 'prod-local-test-1' }, payload: { script: 'otra cosa totalmente distinta y larga.' } });
    assert.equal(again.statusCode, 200);
    assert.equal(again.json().idempotent, true);
    assert.equal(again.json().job.id, first.job.id);

    let job = first.job;
    for (let i = 0; i < 120 && job.status !== 'completed' && job.status !== 'failed'; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${job.id}`, headers: H })).json().job;
    }
    assert.equal(job.status, 'completed', job.error);
    assert.equal(job.result.aiUsed, false);
    const dl = await app.inject({ method: 'GET', url: job.outputUrl, headers: H });
    assert.equal(dl.statusCode, 200);
    assert.ok(dl.rawPayload.length > 20_000, 'el MP4 tiene contenido');
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vf_pl_')), 'out.mp4');
    fs.writeFileSync(tmp, dl.rawPayload);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', tmp]);
    assert.match(String(probe.stdout), /1080,1920/);
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  } finally {
    await app.close();
  }
});
