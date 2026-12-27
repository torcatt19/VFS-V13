// Kaggle como segunda GPU: código de conexión, prioridad sobre el túnel caducado del .env y una toma de principio a fin
// contra un servidor que habla como el cuaderno (vfs_gpu_kaggle.ipynb). Sin red ni GPU reales.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { ADDRESS_TTL_MS, parseConnectionCode, readAddress, saveAddress } from './remote-gpu-address.js';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';

const codeFor = (o: object) => 'vfsgpu1.' + Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = 'k'.repeat(43);

test('código de conexión: dirección y clave en una línea; lo raro se rechaza con un mensaje claro', () => {
  const p = parseConnectionCode(codeFor({ url: 'https://abc-def.trycloudflare.com/', token: TOKEN, label: 'Kaggle Tesla T4' }));
  assert.equal(p.url, 'https://abc-def.trycloudflare.com');
  assert.equal(p.token, TOKEN);
  assert.equal(parseConnectionCode('https://x.ngrok-free.app').url, 'https://x.ngrok-free.app');
  assert.throws(() => parseConnectionCode('vfsgpu1.basura'), /incompleto/);
  assert.throws(() => parseConnectionCode(codeFor({ url: 'http://evil.example.com' })), /https/);
  assert.throws(() => parseConnectionCode('hola'), /vfsgpu1/);
});

test('la dirección guardada caduca a las 12 h (un túnel de Kaggle no dura más)', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vf_rga_')), 'a.json');
  saveAddress({ url: 'https://a.trycloudflare.com' }, f, 1000);
  assert.equal(readAddress(f, 1000 + ADDRESS_TTL_MS - 1)?.url, 'https://a.trycloudflare.com');
  assert.equal(readAddress(f, 1000 + ADDRESS_TTL_MS + 1), null);
});

test('de punta a punta: se pega el código, manda sobre el túnel muerto del .env y la toma llega a VFS', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 ? 'ffmpeg no disponible' : false, timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_kaggle_'));
  const clip = path.join(dir, 'c.mp4');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=704x1216:r=24', '-t', '3', '-pix_fmt', 'yuv420p', clip]).status, 0);
  const seen: Array<{ prompt?: string; aspectRatio?: string; imageBase64?: unknown }> = [];
  let jobs = 0;
  const srv = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401).end(); return; }
    if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, gpu: 'Tesla T4', models: ['Lightricks/LTX-Video'], maxSec: 6 })); return; }
    if (req.method === 'POST' && req.url === '/v1/videos') {
      let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { seen.push(JSON.parse(b)); jobs++; res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'job' + jobs, status: 'queued' })); });
      return;
    }
    if (req.url?.startsWith('/v1/videos/')) { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'completed', progress: 100, videoUrl: '/files/' + req.url.split('/').pop() + '.mp4' })); return; }
    if (req.url?.startsWith('/files/')) { res.writeHead(200, { 'content-type': 'video/mp4' }); fs.createReadStream(clip).pipe(res); return; }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const local = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  process.env.VF_REMOTE_GPU_ADDRESS_FILE = path.join(dir, 'address.json');
  // REMOTE_GPU_URL del .env apunta a un túnel que ya no existe, como en el PC del dueño.
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: 'vf_kg_tok:pro:100', REMOTE_GPU_URL: 'https://tunel-caducado.trycloudflare.com', REMOTE_GPU_TOKEN: 'viejo-viejo-viejo-viejo' }));
  const H = { authorization: 'Bearer vf_kg_tok', 'content-type': 'application/json' };
  try {
    const before = (await app.inject({ method: 'GET', url: '/v1/engines/remote-gpu', headers: H })).json();
    assert.equal(before.connected, false);
    assert.equal(before.source, 'env');
    const bad = await app.inject({ method: 'POST', url: '/v1/engines/remote-gpu', headers: H, payload: { code: codeFor({ url: local, token: 'clave-equivocada-1234567' }) } });
    assert.equal(bad.statusCode, 409, 'con la clave mal no se guarda');
    assert.match(bad.json().error, /rechazó la clave/);
    const ok = await app.inject({ method: 'POST', url: '/v1/engines/remote-gpu', headers: H, payload: { code: codeFor({ url: local, token: TOKEN }) } });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().health.gpu, 'Tesla T4');
    assert.equal(ok.json().registered, true);
    const now = (await app.inject({ method: 'GET', url: '/v1/engines/remote-gpu', headers: H })).json();
    assert.equal(now.connected, true);
    assert.equal(now.source, 'codigo');
    const job = await app.inject({ method: 'POST', url: '/v1/render/video', headers: H, payload: { provider: 'remote_gpu', model: 'remote_gpu/default', prompt: 'a lighthouse at night, waves, slow push in', aspectRatio: '9:16', durationSec: 3, idempotencyKey: 'kg-1' } });
    assert.ok(job.statusCode < 300, job.body);
    let j = job.json().job;
    for (let i = 0; i < 40 && !['completed', 'failed'].includes(j.status); i++) { await new Promise((r) => setTimeout(r, 300)); j = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${j.id}`, headers: H })).json().job; }
    assert.equal(j.status, 'completed', j.error);
    assert.equal(seen[0].prompt?.includes('lighthouse'), true);
    assert.equal(seen[0].aspectRatio, '9:16');
    const dl = await app.inject({ method: 'GET', url: j.outputUrl, headers: H });
    assert.equal(dl.statusCode, 200);
    assert.ok(dl.rawPayload.length > 10_000, 'llegó el vídeo de la GPU remota');
  } finally {
    delete process.env.VF_REMOTE_GPU_ADDRESS_FILE;
    await app.close(); srv.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
