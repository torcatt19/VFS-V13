// Medios por escena en /v1/render/produce-local: imagen y clip propios, stock (proveedor SIMULADO) e IA (GPU remota SIMULADA).
// Lo simulado prueba la integración (cobro, orden, respaldo, créditos de autoría), NO la calidad de ningún proveedor real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const SKIP = hasFfmpeg ? false : 'ffmpeg no disponible';
const TOKEN = 'vf_media_scene_tok';
const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vf_pm_'));
function makeFile(dir: string, name: string, args: string[]): string {
  const f = path.join(dir, name);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, f]);
  assert.equal(r.status, 0, String(r.stderr));
  return f;
}

async function mockGpu(videoPath: string) {
  const srv = http.createServer((req, res) => {
    const json = (o: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    req.resume();
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/v1/videos') return json({ id: 'sim-1', status: 'queued' });
      if (req.method === 'GET' && req.url === '/v1/videos/sim-1') return json({ status: 'completed', videoUrl: '/files/sim-1.mp4' });
      if (req.url === '/files/sim-1.mp4') { res.writeHead(200, { 'content-type': 'video/mp4' }); return fs.createReadStream(videoPath).pipe(res); }
      res.writeHead(404); res.end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

async function upload(app: Awaited<ReturnType<typeof buildGatewayApp>>['app'], file: string, mimeType: string): Promise<string> {
  const r = await app.inject({ method: 'POST', url: '/v1/media/upload', headers: H, payload: { base64: fs.readFileSync(file).toString('base64'), mimeType, filename: path.basename(file) } });
  assert.equal(r.statusCode, 200, r.body);
  return r.json().asset.url as string;
}

async function waitJob(app: Awaited<ReturnType<typeof buildGatewayApp>>['app'], id: string) {
  let job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job;
  for (let i = 0; i < 240 && job.status !== 'completed' && job.status !== 'failed'; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${id}`, headers: H })).json().job;
  }
  return job;
}

test('produce-local con medios: valida sceneMedia antes de cobrar y sin sorpresas', { skip: SKIP }, async () => {
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const script = 'Primera idea para comprobar. Segunda idea para comprobar.';
    const post = (sceneMedia: unknown) => app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script, sceneMedia } });
    for (const bad of [[{ kind: 'image', url: 'https://x.test/a.jpg' }], [{ kind: 'magia' }], 'x', [{}, {}, {}]]) {
      const r = await post(bad);
      assert.equal(r.statusCode, 400, JSON.stringify(bad));
    }
    const prev = await app.inject({ method: 'POST', url: '/v1/render/produce-local/plan', headers: H, payload: { script } });
    assert.equal(prev.statusCode, 200);
    assert.equal(prev.json().plan.scenes.length, 2);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/render/produce-local/plan', headers: H, payload: { script: ' ' } })).statusCode, 400);
    const usage = (await app.inject({ method: 'GET', url: '/v1/account/usage', headers: H })).json().account;
    assert.equal(usage.creditsUsed, 0, 'no se cobró nada por peticiones rechazadas');
  } finally {
    await app.close();
  }
});

test('produce-local con medios: imagen propia, clip propio, texto, stock (simulado) e IA (GPU simulada) en un solo vídeo', { skip: SKIP }, async () => {
  const dir = tmpDir();
  const img = makeFile(dir, 'imagen.png', ['-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:d=1', '-frames:v', '1']);
  const clip = makeFile(dir, 'clip.mp4', ['-f', 'lavfi', '-i', 'mandelbrot=s=540x960:r=24', '-t', '3', '-pix_fmt', 'yuv420p']);
  const stockPhoto = makeFile(dir, 'stock.png', ['-f', 'lavfi', '-i', 'smptebars=s=1080x1920:d=1', '-frames:v', '1']);
  const aiClip = makeFile(dir, 'ia.mp4', ['-f', 'lavfi', '-i', 'life=s=270x480:mold=10:r=24:ratio=0.1:death_color=#C83232:life_color=#00ff00,scale=540:960:flags=neighbor', '-t', '4', '-pix_fmt', 'yuv420p']);
  const gpu = await mockGpu(aiClip);
  const cfg = loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100`, REMOTE_GPU_URL: gpu.url, REMOTE_GPU_MODEL: 'wan-2.2' });
  const { app, ctx } = await buildGatewayApp(cfg);
  // Stock SIMULADO: ningún acceso a Internet.
  let searches = 0;
  (ctx.mediaEngine as unknown as { search: unknown }).search = async (p: { query: string }) => {
    searches++;
    return { cached: false, query: p.query, originalQuery: p.query, total: 1, sourcesQueried: ['simulado'], items: [{ id: 'sim_1', source: 'simulado', type: 'photo', title: 'Barras de prueba', width: 1080, height: 1920, duration: 3, previewUrl: '', downloadUrl: 'https://images.pexels.com/sim.png', proxyUrl: '', author: 'Autor Simulado', license: 'CC0 simulada' }] };
  };
  (ctx.mediaEngine as unknown as { fetchProxiedAsset: unknown }).fetchProxiedAsset = async () => ({ buffer: fs.readFileSync(stockPhoto), contentType: 'image/png' });
  try {
    const imgUrl = await upload(app, img, 'image/png');
    const clipUrl = await upload(app, clip, 'video/mp4');
    const res = await app.inject({
      method: 'POST', url: '/v1/render/produce-local', headers: { ...H, 'idempotency-key': 'prod-media-1' },
      payload: {
        script: 'Esta primera escena usa una imagen propia. La segunda escena usa un clip propio. La tercera escena es solo texto animado. La cuarta escena busca material de stock. La quinta escena pide una toma generada por IA.',
        aspectRatio: '9:16', music: 'none',
        sceneMedia: [{ kind: 'image', url: imgUrl }, { kind: 'video', url: clipUrl }, { kind: 'text' }, { kind: 'stock', query: 'barras de color' }, { kind: 'ai', prompt: 'una ciudad futurista al amanecer' }],
      },
    });
    assert.equal(res.statusCode, 202, res.body);
    assert.equal(res.json().aiRequested, true);
    const job = await waitJob(app, res.json().job.id);
    assert.equal(job.status, 'completed', job.error);
    const used = (job.result.sceneSources as Array<{ used: string }>).map((s) => s.used);
    assert.deepEqual(used, ['image', 'video', 'text', 'stock_photo', 'ai'], JSON.stringify(job.result.sceneSources));
    assert.equal(job.result.aiUsed, true);
    assert.ok(searches >= 1);
    const credits = job.result.attributions as Array<{ scene: number; credit: string }>;
    assert.ok(credits.some((c) => c.scene === 4 && /Autor Simulado/.test(c.credit)), 'crédito del stock');
    assert.ok(credits.some((c) => c.scene === 5 && /Generado por IA/.test(c.credit)), 'la escena de IA queda marcada');
    const dl = await app.inject({ method: 'GET', url: job.outputUrl, headers: H });
    const out = path.join(dir, 'salida.mp4');
    fs.writeFileSync(out, dl.rawPayload);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,duration', '-of', 'csv=p=0', out]);
    assert.match(String(probe.stdout), /1080,1920/);
    assert.ok(dl.rawPayload.length > 50_000);
  } finally {
    await app.close();
    await gpu.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('produce-local con medios: sin motor de IA ni stock, usa tarjeta y dice el motivo (nunca finge)', { skip: SKIP }, async () => {
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  (ctx.mediaEngine as unknown as { search: unknown }).search = async (p: { query: string }) => ({ cached: false, query: p.query, originalQuery: p.query, total: 0, sourcesQueried: [], items: [] });
  try {
    const res = await app.inject({
      method: 'POST', url: '/v1/render/produce-local', headers: H,
      payload: { script: 'Una escena que pide stock sin resultados. Una escena que pide IA sin motor conectado.', music: 'none', sceneMedia: [{ kind: 'stock' }, { kind: 'ai' }] },
    });
    assert.equal(res.statusCode, 202, res.body);
    const before = res.json().creditsRemaining as number;
    const job = await waitJob(app, res.json().job.id);
    assert.equal(job.status, 'completed', job.error);
    const rep = job.result.sceneSources as Array<{ requested: string; used: string; fallbackReason?: string }>;
    assert.deepEqual(rep.map((r) => r.used), ['text', 'text']);
    assert.match(rep[0].fallbackReason || '', /sin resultados/);
    assert.match(rep[1].fallbackReason || '', /ningún motor de IA/);
    assert.equal(job.result.aiUsed, false);
    assert.equal(job.result.attributions.length, 0);
    const after = (await app.inject({ method: 'GET', url: '/v1/account/usage', headers: H })).json().account;
    assert.equal(after.creditsRemaining, before, 'tras terminar no se cobró nada más: la IA que no se usó no consume créditos');
    assert.ok(after.creditsUsed >= 1 && after.creditsUsed < 100, 'solo se cobró la producción');
  } finally {
    await app.close();
  }
});

test('P-42: una imagen vertical en un vídeo 16:9 se ve entera sobre fondo difuminado (no se recorta ni deja barras negras)', { skip: SKIP }, async () => {
  const dir = tmpDir();
  const img = makeFile(dir, 'vertical.png', ['-f', 'lavfi', '-i', 'testsrc2=s=720x1280:d=1', '-frames:v', '1']);
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const url = await upload(app, img, 'image/png');
    const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script: 'Una sola escena con una imagen vertical dentro de un vídeo horizontal.', aspectRatio: '16:9', music: 'none', subtitleStyle: 'minimalist', sceneMedia: [{ kind: 'image', url }] } });
    assert.equal(res.statusCode, 202, res.body);
    const job = await waitJob(app, res.json().job.id);
    assert.equal(job.status, 'completed', job.error);
    const out = path.join(dir, 'h.mp4');
    fs.writeFileSync(out, (await app.inject({ method: 'GET', url: job.outputUrl, headers: H })).rawPayload);
    const lum = (crop: string): number => {
      const r = spawnSync('ffmpeg', ['-v', 'error', '-ss', '1.5', '-i', out, '-frames:v', '1', '-vf', `${crop},scale=1:1,format=gray`, '-f', 'rawvideo', '-']);
      assert.equal(r.status, 0, String(r.stderr));
      return (r.stdout as Buffer)[0];
    };
    const left = lum('crop=iw*0.12:ih*0.5:0:ih*0.25'); // franja izquierda: debe ser fondo difuminado de la imagen, no negro
    const centre = lum('crop=iw*0.12:ih*0.5:iw*0.44:ih*0.25');
    assert.ok(left > 25, `la franja lateral no es negra (luma ${left})`);
    assert.ok(centre > 25, `el centro tiene imagen (luma ${centre})`);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('IA por escena: si el mejor motor (Wan 2.2 por GPU remota) falla, el director prueba el siguiente (LTX 2.5 por ComfyUI) y devuelve el crédito del fallo', { skip: SKIP }, async () => {
  const dir = tmpDir();
  const aiClip = makeFile(dir, 'ia.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=480x848:r=24', '-t', '4', '-pix_fmt', 'yuv420p']);
  // GPU remota SIMULADA que siempre falla.
  const bad = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'POST') return res.end(JSON.stringify({ id: 'x1', status: 'queued' }));
      res.end(JSON.stringify({ status: 'failed', error: 'sin memoria de GPU simulada' }));
    });
  });
  await new Promise<void>((r) => bad.listen(0, '127.0.0.1', r));
  // ComfyUI SIMULADO que sí entrega un vídeo.
  const comfy = http.createServer((req, res) => {
    const j = (o: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    req.resume();
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/prompt') return j({ prompt_id: 'c1', number: 1, node_errors: {} });
      if (req.url === '/history/c1') return j({ c1: { status: { completed: true, status_str: 'success' }, outputs: { 3: { videos: [{ filename: 'c1.mp4', subfolder: '', type: 'output' }] } } } });
      if (req.url?.startsWith('/view')) { res.writeHead(200, { 'content-type': 'video/mp4' }); return fs.createReadStream(aiClip).pipe(res); }
      j({});
    });
  });
  await new Promise<void>((r) => comfy.listen(0, '127.0.0.1', r));
  const wf = path.join(dir, 'wf.json');
  fs.writeFileSync(wf, JSON.stringify({ '1': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } }, '3': { class_type: 'SaveVideo', inputs: {} } }));
  const cfg = loadGatewayConfig({
    NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100`,
    REMOTE_GPU_URL: `http://127.0.0.1:${(bad.address() as AddressInfo).port}`, REMOTE_GPU_MODEL: 'wan-2.2',
    VF_VIDEO_ENGINES: 'comfyui', COMFYUI_URL: `http://127.0.0.1:${(comfy.address() as AddressInfo).port}`, COMFYUI_WORKFLOW_FILE: wf, COMFYUI_WORKFLOW_MODEL: 'ltx-2.5',
  });
  const { app } = await buildGatewayApp(cfg);
  try {
    const res = await app.inject({
      method: 'POST', url: '/v1/render/produce-local', headers: H,
      payload: { script: 'Una escena pide una toma generada por IA con respaldo entre motores. Otra escena es solo texto.', music: 'none', sceneMedia: [{ kind: 'ai', prompt: 'una ciudad de noche' }, { kind: 'text' }] },
    });
    assert.equal(res.statusCode, 202, res.body);
    const job = await waitJob(app, res.json().job.id);
    assert.equal(job.status, 'completed', job.error);
    const rep = job.result.sceneSources as Array<{ used: string; credit?: string }>;
    assert.equal(rep[0].used, 'ai', JSON.stringify(rep));
    assert.match(rep[0].credit || '', /LTX/);
    assert.match(rep[0].credit || '', /tras fallar: 1/);
    const usage = (await app.inject({ method: 'GET', url: '/v1/account/usage', headers: H })).json().account;
    assert.ok(usage.creditsUsed < 100);
  } finally {
    await app.close();
    await new Promise<void>((r) => bad.close(() => r()));
    await new Promise<void>((r) => comfy.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Tarea 2: produce-local con `character` dibuja el PNG a la derecha, por encima de la banda de subtítulos, y sin `character` no cambia nada', { skip: SKIP, timeout: 300_000 }, async () => {
  const dir = tmpDir();
  const img = makeFile(dir, 'azul.png', ['-f', 'lavfi', '-i', 'color=c=0x1030a0:s=720x1280', '-frames:v', '1']);
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const url = await upload(app, img, 'image/png');
    const script = 'Esta es una sola escena larga para comprobar que el personaje aparece a un lado del vídeo mientras el narrador sigue explicando la idea completa con calma y sin prisa.';
    const render = async (extra: Record<string, unknown>, name: string) => {
      const res = await app.inject({ method: 'POST', url: '/v1/render/produce-local', headers: H, payload: { script, music: 'none', progressBar: false, subtitleStyle: 'minimalist', sceneMedia: [{ kind: 'image', url }], ...extra } });
      assert.equal(res.statusCode, 202, res.body);
      const job = await waitJob(app, res.json().job.id);
      assert.equal(job.status, 'completed', job.error);
      const out = path.join(dir, name);
      fs.writeFileSync(out, (await app.inject({ method: 'GET', url: job.outputUrl, headers: H })).rawPayload);
      return { job, out };
    };
    // El primer personaje activo del catálogo del usuario: el de ejemplo pudo quitarse.
    const charId = (JSON.parse(fs.readFileSync(path.resolve('assets/characters/manifest.json'), 'utf8').replace(/^\uFEFF/, '')) as { characters: Array<{ id: string; enabled?: boolean }> }).characters.find((c) => c.enabled !== false)!.id;
    const withChar = await render({ character: { id: charId, mode: 'pause_side' } }, 'con-personaje.mp4');
    const plain = await render({}, 'sin-personaje.mp4');
    assert.ok(withChar.job.result.character, 'el informe lleva `character`');
    assert.equal(withChar.job.result.character.usedId, charId);
    assert.equal(plain.job.result.character, undefined, 'sin `character` el informe no cambia');
    const dur = Number(withChar.job.result.totalDurationSec);
    assert.ok(dur >= 3.2, `la escena dura lo bastante (${dur}s)`);
    const t = (dur / 2).toFixed(2);
    const grab = (file: string, crop: string): Buffer => {
      const r = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-ss', t, '-i', file, '-frames:v', '1', '-vf', `${crop},scale=24:24,format=gray`, '-f', 'rawvideo', '-'], { timeout: 30_000 });
      assert.equal(r.status, 0, String(r.stderr));
      return r.stdout as Buffer;
    };
    const diff = (crop: string): number => {
      const a = grab(withChar.out, crop), b = grab(plain.out, crop);
      let s = 0, mx = 0;
      for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); s += d; if (d > mx) mx = d; }
      return crop.includes('0.20') ? s / a.length : mx;
    };
    const zone = diff('crop=iw*0.5:ih*0.40:iw*0.5:ih*0.45'); // derecha, por encima de la banda (70 % del alto)
    const band = diff('crop=iw:ih*0.20:0:ih*0.70');          // banda de subtítulos: no debe cambiar
    assert.ok(zone > 40, `hay personaje en la zona derecha (diferencia máxima ${zone})`);
    assert.ok(band < 1, `la banda de subtítulos queda libre (diferencia media ${band.toFixed(2)})`);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
