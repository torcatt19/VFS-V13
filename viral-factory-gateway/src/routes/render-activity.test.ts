// Sala de control: produce-local emite stage 'render' al empezar y al terminar (con el jobId del vídeo).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { loadGatewayConfig } from '../core/config.js';
import { buildGatewayApp } from '../app.js';
import { activityBus } from '../engines/agents/activity-bus.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const SKIP = hasFfmpeg ? false : 'ffmpeg no disponible';
const TOKEN = 'vf_render_activity_tok';
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };

test('produce-local emite render working al empezar y render done al terminar', { skip: SKIP, timeout: 300_000 }, async () => {
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script: 'Una sola escena de texto para probar la sala de control.', music: 'none', sceneMedia: [{ kind: 'text' }] } });
    assert.equal(res.statusCode, 202, res.body);
    const jobId = res.json().job.id as string;
    let job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${jobId}`, headers: H })).json().job;
    for (let i = 0; i < 240 && job.status !== 'completed' && job.status !== 'failed'; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${jobId}`, headers: H })).json().job;
    }
    assert.equal(job.status, 'completed', job.error);
    // El licenseId interno no se expone en la respuesta: se buscan los eventos del jobId en todos los búferes.
    const buffers = (activityBus as unknown as { buffers: Map<string, Array<{ jobId?: string; stage?: string; state?: string }>> }).buffers;
    const all = [...buffers.values()].flat().filter((e) => e.jobId === jobId && e.stage === 'render');
    assert.deepEqual(all.map((e) => e.state), ['working', 'done']);
  } finally {
    await app.close();
  }
});
