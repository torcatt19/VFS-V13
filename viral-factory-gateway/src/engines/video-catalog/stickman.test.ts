import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';
import { LOCAL_RENDER_DIR, LOCAL_UPLOAD_DIR } from '../render/ffmpeg-local.js';
import { stickmanSpecFor, stickmanTitle } from './adapters/stickman.js';
import { planSceneMix } from '../render/director.js';
import { sceneLadder } from '../render/scene-media.js';

test('Stickman: spec de escena (título corto, objeto y pose) a partir del texto', () => {
  assert.equal(stickmanTitle('Ahorrar no es privarse. Es decidir.'), 'AHORRAR NO ES PRIVARSE');
  assert.equal(stickmanTitle('Primero, apunta cada gasto durante una semana.'), 'APUNTA CADA GASTO');
  assert.equal(stickmanTitle('Por último, guarda un poco cada día.'), 'GUARDA UN POCO');
  assert.equal(stickmanTitle('Después, separa lo necesario de lo que sobra.'), 'SEPARA LO NECESARIO');
  const s = stickmanSpecFor('¿Por qué publicar en TikTok cada día?', '9:16', 4.2);
  assert.deepEqual([s.aspect, s.prop, s.pose, s.durationSec], ['9:16', 'social', 2, 4.2]);
  assert.equal(stickmanSpecFor('Primero, apunta cada gasto.', '16:9', 3).prop, 'note');
  assert.equal(stickmanSpecFor('¡Cuidado con las deudas!', '16:9', 3).pose, 1);
});

test('Director: palitos en explicaciones, estilo elegido y respaldo antes de la tarjeta', () => {
  const caps = { aiVideo: true, aiImage: true, stock: true, stickman: true };
  const mix = planSceneMix([{ text: 'Primero, apunta cada gasto durante una semana.' }, { text: 'Una familia cocina en casa.' }, { text: 'El 70% no ahorra nada.' }], caps, { purpose: 'educar' });
  assert.deepEqual(mix.map((m) => m.prefer), ['stickman', 'stock', 'text']);
  const all = planSceneMix([{ text: 'Una familia cocina en casa.' }, { text: 'El 70% no ahorra.' }], caps, { visualStyle: 'stickman' });
  assert.deepEqual(all.map((m) => m.prefer), ['stickman', 'text']);
  const none = planSceneMix([{ text: 'Una familia cocina en casa.' }], { aiVideo: false, aiImage: false, stock: false, stickman: true });
  assert.equal(none[0].prefer, 'stickman'); // sin fuentes externas: palitos antes que tarjeta
  const off = planSceneMix([{ text: 'Primero, apunta cada gasto.' }], { aiVideo: false, aiImage: false, stock: true, stickman: false }, { visualStyle: 'stickman' });
  assert.equal(off[0].prefer, 'stock');
  assert.deepEqual(sceneLadder(caps, 'stickman'), ['stickman', 'ai_video', 'ai_image', 'stock', 'text']);
  assert.deepEqual(sceneLadder(caps, 'stock'), ['stock', 'ai_video', 'ai_image', 'stickman', 'text']);
});

// Aceptación de punta a punta (Studio → Gateway → Stickman → recurso → escena → exportación). Necesita el repositorio
// instalado con sus dependencias: VF_STICKMAN_DIR=…/skills/directing-stickman-videos. Sin él, la prueba se salta.
const DIR = process.env.VF_STICKMAN_DIR || '';
const ready = DIR && fs.existsSync(path.join(DIR, 'node_modules', '@napi-rs', 'canvas')) && spawnSync('ffmpeg', ['-version']).status === 0;

test('ACEPTACIÓN: el Director produce un vídeo con escenas de Stickman y lo exporta', { skip: ready ? false : 'Stickman no instalado en este entorno (VF_STICKMAN_DIR)' }, async () => {
  const TOKEN = 'vf_stickman_tok_2026';
  const H = { authorization: `Bearer ${TOKEN}` };
  const cfg = loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:500`, VF_VIDEO_ENGINES: 'stickman', VF_STICKMAN_DIR: DIR });
  const { app } = await buildGatewayApp(cfg);
  try {
    const st = (await app.inject({ method: 'GET', url: '/v1/engines/stickman', headers: H })).json();
    assert.equal(st.available, true, JSON.stringify(st));
    const caps = (await app.inject({ method: 'GET', url: '/v1/render/produce-local/capabilities', headers: H })).json().capabilities;
    assert.equal(caps.stickman.available, true);
    const health = (await app.inject({ method: 'GET', url: '/v1/director/health', headers: H })).json();
    assert.equal(health.items.find((i: { id: string }) => i.id === 'stickman').status, 'ok');

    const text = 'Primero, apunta cada gasto durante una semana. Después, separa lo necesario de lo que sobra. Por último, guarda un poco cada día.';
    const res = await app.inject({ method: 'POST', url: '/v1/director/produce', headers: H, payload: { text, purpose: 'educar', platform: 'vertical', visualStyle: 'stickman', voice: 'auto' } });
    assert.equal(res.statusCode, 200, res.body);
    const run = res.json();
    assert.ok(run.routes.some((r: string) => /palitos/.test(r)));
    let job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${run.jobId}`, headers: H })).json().job;
    for (let i = 0; i < 600 && job.status !== 'completed' && job.status !== 'failed'; i++) {
      await new Promise((r) => setTimeout(r, 500));
      job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${run.jobId}`, headers: H })).json().job;
    }
    assert.equal(job.status, 'completed', JSON.stringify(job.error || job.logs?.slice(-4)));
    const sources = job.result.sceneSources as Array<{ used: string; credit?: string }>;
    assert.ok(sources.length >= 3);
    assert.ok(sources.every((s) => s.used === 'animation'), JSON.stringify(sources));
    assert.match(sources[0].credit || '', /Stickman Video Director/);
    // Recurso guardado en el almacén de medios del proyecto, con su procedencia.
    const assets = (await app.inject({ method: 'GET', url: '/v1/render/assets?kind=video', headers: H })).json().assets as Array<{ provider?: string; model?: string }>;
    assert.ok(assets.some((a) => a.provider === 'stickman' && a.model === 'stickman/b1-minimal'), JSON.stringify(assets.slice(0, 3)));
    // Exportación final real: MP4 vertical con vídeo y audio.
    const dl = await app.inject({ method: 'GET', url: `/v1/render/jobs/${run.jobId}/download`, headers: H });
    assert.equal(dl.statusCode, 200);
    const out = path.join(LOCAL_RENDER_DIR, 'stickman-acceptance.mp4');
    fs.writeFileSync(out, dl.rawPayload);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-show_entries', 'format=duration', '-of', 'json', out], { encoding: 'utf8' });
    const info = JSON.parse(probe.stdout) as { streams: Array<{ codec_type: string; width?: number; height?: number }>; format: { duration: string } };
    const v = info.streams.find((s) => s.codec_type === 'video')!;
    assert.deepEqual([v.width, v.height], [1080, 1920]);
    assert.ok(Number(info.format.duration) > 5);
    // Endpoint para agentes y herramientas.
    const agent = await app.inject({ method: 'POST', url: '/v1/engines/stickman/render', headers: H, payload: { text: 'La constancia gana al talento.', aspectRatio: '16:9', durationSec: 3 } });
    assert.equal(agent.statusCode, 202, agent.body);
    let aj = agent.json().job;
    for (let i = 0; i < 200 && aj.status !== 'completed' && aj.status !== 'failed'; i++) {
      await new Promise((r) => setTimeout(r, 300));
      aj = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${aj.id}`, headers: H })).json().job;
    }
    assert.equal(aj.status, 'completed', aj.error);
    assert.ok(fs.existsSync(path.join(LOCAL_UPLOAD_DIR, path.basename(aj.outputUrl))));
    process.stdout.write(`# ACEPTACIÓN stickman: ${out} (${Number(info.format.duration).toFixed(1)} s)\n`);
  } finally {
    await app.close();
  }
});
