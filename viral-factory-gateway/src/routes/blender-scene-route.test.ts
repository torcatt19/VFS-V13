// Ruta 3D del Director dentro de produce-local: render real y respaldo cuando Blender no está. Sin red (stock simulado vacío).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { loadGatewayConfig } from '../core/config.js';
import { buildGatewayApp } from '../app.js';
import { setAgentLlmForTests } from '../engines/agents/agent-runtime.js';
import { findBlenderBin } from '../engines/render/blender-scenes.js';
import { LOCAL_UPLOAD_DIR } from '../engines/render/ffmpeg-local.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const TOKEN = 'vf_blender_route_tok';
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const SCENE = { environment: 'product_stage', camera: 'orbit', lighting: 'studio', animation: 'turntable', style: 'advertising', objects: [{ type: 'product', description: 'teléfono' }] };

async function produce() {
  setAgentLlmForTests({ available: () => false, vision: () => false, async json() { return null; } });
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  (ctx.mediaEngine as unknown as { search: unknown }).search = async (p: { query: string }) => ({ cached: false, query: p.query, originalQuery: p.query, total: 0, sourcesQueried: [], items: [] });
  try {
    const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script: 'Solo necesitas tu teléfono.', aspectRatio: '9:16', music: 'none', sceneMedia: [{ kind: 'blender', blenderScene: SCENE }] } });
    assert.equal(res.statusCode, 202, res.body);
    const id = res.json().job.id as string;
    for (let i = 0; i < 280; i++) {
      const job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job;
      if (job.status === 'completed' || job.status === 'failed') return job;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error('tiempo agotado');
  } finally {
    setAgentLlmForTests(null);
    await app.close();
  }
}
const leftovers = () => fs.readdirSync(LOCAL_UPLOAD_DIR).filter((f) => f.startsWith('vf_blender_')).length;

test('sin Blender, una escena 3D baja a la cadena automática y el vídeo termina', { skip: hasFfmpeg ? false : 'sin FFmpeg', timeout: 300_000 }, async () => {
  process.env.VF_BLENDER = 'off';
  try {
    const job = await produce();
    assert.equal(job.status, 'completed', job.error);
    assert.match(JSON.stringify(job), /escena 3D:/);
  } finally { delete process.env.VF_BLENDER; }
});

test('con Blender, la escena 3D se renderiza dentro del vídeo y no deja temporales', { skip: hasFfmpeg && findBlenderBin() ? false : 'sin FFmpeg o Blender', timeout: 400_000 }, async () => {
  process.env.VF_BLENDER = 'on';
  const before = leftovers();
  try {
    const job = await produce();
    assert.equal(job.status, 'completed', job.error);
    assert.match(JSON.stringify(job), /Escena 3D renderizada localmente por Blender/);
    assert.doesNotMatch(JSON.stringify(job), /escena 3D:/);
    assert.equal(leftovers(), before);
  } finally { delete process.env.VF_BLENDER; }
});
