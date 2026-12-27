import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { spaceEnabled, FLUX_SPACE, HF_SPACE_MODELS, HfSpaceVideoAdapter, firstFileUrl, parseGradioSse } from './adapters/hf-space.js';
import { buildLocalFfmpegArgs, LOCAL_UPLOAD_DIR } from '../render/ffmpeg-local.js';
import { naturalModality, planSceneMix } from '../render/director.js';
import { sceneLadder } from '../render/scene-media.js';
import { spendClassOf } from '../../core/spend-guard.js';

// Contrato tal como lo devolvieron los Spaces REALES el 11-dic-2026 (respuesta copiada del navegador del usuario).
const LTX = HF_SPACE_MODELS[0].host;
const WAN = HF_SPACE_MODELS[1].host;
const mp4 = () => { const b = Buffer.alloc(8192, 1); b.write('ftypisom', 4, 'latin1'); return b; };

function fakeSpaces(opts: { error?: string; token?: string } = {}) {
  const calls: Array<{ url: string; method: string; auth?: string; body?: string }> = [];
  const impl = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const h = (init.headers || {}) as Record<string, string>;
    calls.push({ url, method: init.method || 'GET', auth: h.authorization, body: typeof init.body === 'string' ? init.body : undefined });
    if (init.method === 'POST' && url.endsWith('/upload')) return Response.json(['/tmp/gradio/abc/frame.webp']);
    if (init.method === 'POST') return Response.json({ event_id: 'ev123abc' });
    if (url.endsWith('/ev123abc')) {
      if (opts.error !== undefined) return new Response(`event: error\ndata: ${opts.error}\n\n`);
      const host = new URL(url).origin;
      const file = host === FLUX_SPACE.host ? `${host}/gradio_api/file=/tmp/gradio/x/image.webp` : `${host}/gradio_api/file=/tmp/gradio/x/out.mp4`;
      const data = host === FLUX_SPACE.host ? [{ path: '/tmp/x', url: file, meta: { _type: 'gradio.FileData' } }, 1] : [{ video: { path: '/tmp/x', url: file }, subtitles: null }, 42];
      return new Response(`event: heartbeat\ndata: null\n\nevent: complete\ndata: ${JSON.stringify(data)}\n\n`);
    }
    if (url.includes('image.webp')) return new Response(Buffer.alloc(2048, 3), { headers: { 'content-type': 'image/webp' } });
    if (url.includes('out.mp4')) return new Response(mp4(), { headers: { 'content-type': 'video/mp4' } });
    return new Response('no', { status: 404 });
  };
  return { impl, calls };
}

test('SSE de Gradio: complete, error sin detalle (cuota) y URL del archivo', () => {
  const ok = parseGradioSse('event: heartbeat\ndata: null\n\nevent: complete\ndata: [{"video": {"url": "https://a.hf.space/f.mp4"}}, 3]\n\n');
  assert.ok(ok && ok.ok);
  assert.equal(firstFileUrl((ok as { data: unknown }).data), 'https://a.hf.space/f.mp4');
  const bad = parseGradioSse('event: error\ndata: null\n\n');
  assert.ok(bad && !bad.ok && /cuota diaria de GPU/.test(bad.message));
  assert.equal(parseGradioSse(''), null);
});

test('LTX texto→vídeo: parámetros como el Space real, token solo a hf.space y MP4 guardado', async () => {
  const f = fakeSpaces();
  const a = new HfSpaceVideoAdapter(() => 'hf_secret_token_123', f.impl);
  const sub = await a.submit({ model: 'hf_space/ltx-video-distilled', prompt: 'A coffee cup with steam', aspectRatio: '9:16', durationSec: 6 });
  const res = await a.wait(sub.externalJobId);
  assert.equal(res?.status, 'completed', res?.error);
  assert.match(res!.videoUrl!, /^\/v1\/media\/uploads\/hfs_[a-f0-9]+\.mp4$/);
  assert.ok(fs.existsSync(path.join(LOCAL_UPLOAD_DIR, path.basename(res!.videoUrl!))));
  const post = f.calls.find((c) => c.method === 'POST')!;
  assert.equal(post.url, `${LTX}/gradio_api/call/text_to_video`);
  const data = JSON.parse(post.body!).data;
  assert.deepEqual([data[4], data[5], data[6], data[7]], [832, 480, 'text-to-video', 6]);
  assert.ok(f.calls.every((c) => !c.auth || new URL(c.url).hostname.endsWith('.hf.space')));
  assert.equal((await a.poll({ externalJobId: sub.externalJobId })).status, 'completed');
});

test('Wan 2.2 imagen→vídeo: sin imagen crea el fotograma con FLUX, lo sube y anima (duración ≤ 5 s)', async () => {
  const f = fakeSpaces();
  const a = new HfSpaceVideoAdapter(() => undefined, f.impl);
  const sub = await a.submit({ model: 'hf_space/wan2.2-i2v', prompt: 'Lighthouse at sunset, waves crash', aspectRatio: '9:16', durationSec: 8 });
  const res = await a.wait(sub.externalJobId);
  assert.equal(res?.status, 'completed', res?.error);
  const urls = f.calls.map((c) => `${c.method} ${c.url}`);
  assert.ok(urls.includes(`POST ${FLUX_SPACE.host}/gradio_api/call/infer`));
  assert.ok(urls.includes(`POST ${WAN}/gradio_api/upload`));
  const call = JSON.parse(f.calls.find((c) => c.url === `${WAN}/gradio_api/call/generate_video`)!.body!).data;
  assert.equal(call[0].path, '/tmp/gradio/abc/frame.webp');
  assert.equal(call[4], 5);
  assert.ok(f.calls.every((c) => !c.auth)); // sin token configurado no se envía cabecera
});

test('Wan 2.2: imagen indicada inexistente falla sin recurrir a FLUX', async () => {
  const f = fakeSpaces();
  const a = new HfSpaceVideoAdapter(() => undefined, f.impl);
  const sub = await a.submit({
    model: 'hf_space/wan2.2-i2v',
    prompt: 'Animate the supplied street image',
    imageUrl: '/v1/media/uploads/imagen-inexistente.webp',
    aspectRatio: '9:16',
    durationSec: 5
  });
  const res = await a.wait(sub.externalJobId);
  assert.equal(res?.status, 'failed');
  assert.match(res!.error!, /no se pudo localizar la imagen indicada/i);
  assert.ok(!f.calls.some((c) => c.url.includes(FLUX_SPACE.host)), 'No debe llamar a FLUX');
  assert.ok(!f.calls.some((c) => c.url === `${WAN}/gradio_api/upload`), 'No debe subir una imagen alternativa');
});

test('cuota agotada: falla con explicación, entra en espera y el formato no admitido se rechaza', async () => {
  const a = new HfSpaceVideoAdapter(() => undefined, fakeSpaces({ error: 'null' }).impl);
  const sub = await a.submit({ model: 'hf_space/ltx-video-distilled', prompt: 'A red fox', aspectRatio: '9:16', durationSec: 3 });
  const res = await a.wait(sub.externalJobId);
  assert.equal(res?.status, 'failed');
  assert.match(res!.error!, /cuota diaria de GPU/);
  assert.ok(a.coolingDown('hf_space/ltx-video-distilled'));
  await assert.rejects(a.submit({ model: 'hf_space/ltx-video-distilled', prompt: 'A red fox', aspectRatio: '9:16' }), /cuota gratuita de GPU agotada/);
  await assert.rejects(a.submit({ model: 'hf_space/cogvideox-5b', prompt: 'A red fox', aspectRatio: '9:16' }), /no admite el formato 9:16/);
  assert.equal(spendClassOf('hf_space'), 'free_quota');
});

test('Director Visual: movimiento → vídeo IA, real → archivo, abstracto → imagen IA; sin porcentajes forzados', () => {
  assert.equal(naturalModality('Un cohete despega entre llamas hacia las estrellas').prefer, 'ai_video');
  assert.equal(naturalModality('Las olas rompen contra las rocas al atardecer').prefer, 'stock'); // naturaleza real: el archivo real gana
  assert.equal(naturalModality('Un dragón vuela sobre el castillo').prefer, 'ai_video');
  assert.equal(naturalModality('Una mujer trabaja en su oficina').prefer, 'stock');
  assert.equal(naturalModality('La esperanza es una idea poderosa').prefer, 'ai_image');
  const caps = { aiVideo: true, aiImage: true, stock: true };
  const allReal = planSceneMix(Array.from({ length: 6 }, () => ({ text: 'Una familia cocina en casa' })), caps);
  assert.ok(allReal.every((m) => m.prefer === 'stock'), 'no se fuerza variedad artificial');
  const motion = planSceneMix(Array.from({ length: 6 }, () => ({ text: 'Las olas rompen con fuerza' })), caps);
  assert.equal(motion.filter((m) => m.prefer === 'ai_video').length, 6); // dentro del tope actual de vídeo IA por vídeo
  assert.match(motion[5].why, /movimiento que una foto no cuenta/);
  const noVideo = planSceneMix([{ text: 'Las olas rompen con fuerza' }], { aiVideo: false, aiImage: true, stock: true });
  assert.equal(noVideo[0].prefer, 'stock', 'sin vídeo IA, primero el material real');
  assert.deepEqual(sceneLadder(caps, 'ai_video'), ['ai_video', 'stock', 'ai_image', 'text']);
  assert.deepEqual(sceneLadder(caps, 'ai_image'), ['ai_image', 'stock', 'ai_video', 'text']);
});

test('montaje: un clip IA de 3 s en una escena de 5 s va a cámara lenta (sin salto de bucle) y FFmpeg lo acepta', () => {
  const ff = spawnSync('ffmpeg', ['-version']);
  if (ff.status !== 0) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-stretch-'));
  const clip = path.join(dir, 'clip.mp4');
  assert.equal(spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=480x832:d=3:r=16', '-pix_fmt', 'yuv420p', clip]).status, 0);
  const out = path.join(dir, 'out.mp4');
  const base = { kind: 'video' as const, durationSec: 5, kenBurns: false, caption: '', filePath: clip, srcWidth: 480, srcHeight: 832 };
  const args = buildLocalFfmpegArgs({ inputFiles: [{ ...base, srcDurationSec: 3 }], musicVolume: 0.16, aspectRatio: '9:16', subtitleStyle: 'hormozi', watermarkHandle: '', preset: 'veryfast', outputPath: out });
  assert.ok(args.join(' ').includes('setpts=1.6867*PTS'), args.join(' ').slice(0, 400));
  assert.ok(!args.includes('-stream_loop'));
  assert.equal(spawnSync('ffmpeg', args).status, 0);
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out], { encoding: 'utf8' });
  assert.ok(Math.abs(Number(probe.stdout) - 5) < 0.3, probe.stdout);
  const loopArgs = buildLocalFfmpegArgs({ inputFiles: [{ ...base, srcDurationSec: 1 }], musicVolume: 0.16, aspectRatio: '9:16', subtitleStyle: 'hormozi', watermarkHandle: '', preset: 'veryfast', outputPath: out });
  assert.ok(loopArgs.includes('-stream_loop')); // 1 s en 5 s: demasiada cámara lenta, se mantiene el bucle
});

test('v14.7: LTX-2.5, LTX-2.3 y HunyuanVideo 1.5 con la API leída de cada Space (límites reales de duración)', () => {
  const by = (id: string) => HF_SPACE_MODELS.find((m) => m.id === id)!;
  const ltx25 = by('hf_space/ltx-2.5');
  assert.equal(ltx25.verified, false);
  assert.equal(ltx25.maxSec, 5);
  assert.deepEqual([by('hf_space/ltx-2.3').maxSec, by('hf_space/ltx-2.3').verified], [10, true]);
  assert.deepEqual(ltx25.build({ prompt: 'p', negative: '', aspect: '9:16', sec: 4 }), ['p', null, 1024, 576, 4, 42, 'conv', false, true, true]);
  const ltx23 = by('hf_space/ltx-2.3');
  const img = { path: '/tmp/gradio/k.png' };
  assert.deepEqual(ltx23.build({ prompt: 'p', negative: '', aspect: '16:9', sec: 3, image: img }), [{ path: img.path, meta: { _type: 'gradio.FileData' } }, 'p', 3, false, 42, true, 576, 1024]);
  const hy = by('hf_space/hunyuan-1.5');
  assert.deepEqual(hy.build({ prompt: 'p', negative: '', aspect: '9:16', sec: 5, image: img }).slice(1), ['p', 121, 6, 5, -1, 1, true]);
  for (const m of [ltx25, ltx23, hy]) assert.match(m.host, /^https:\/\/[a-z0-9-]+\.hf\.space$/);
});

test('cola de Gradio: LTX-2.3 recibe los 8 s pedidos y, si falla, VFS da el motivo real del Space', async () => {
  const LTX23 = HF_SPACE_MODELS.find((m) => m.id === 'hf_space/ltx-2.3')!;
  const run = async (last: Record<string, unknown>) => {
    const f = fakeSpaces();
    const joins: Array<{ data: unknown[]; fn_index: number }> = [];
    const impl = async (url: string, init: RequestInit = {}): Promise<Response> => {
      if (url === `${LTX23.host}/config`) return Response.json({ dependencies: [{ id: 1, api_name: 'otro' }, { id: 4, api_name: 'generate_video' }] });
      if (url.endsWith('/queue/join')) { joins.push(JSON.parse(String(init.body))); return Response.json({ event_id: 'x' }); }
      if (url.includes('/queue/data')) return new Response(`data: {"msg":"estimation","rank":0}\n\ndata: {"msg":"heartbeat"}\n\ndata: ${JSON.stringify({ msg: 'process_completed', ...last })}\n\n`);
      return f.impl(url, init);
    };
    const a = new HfSpaceVideoAdapter(() => undefined, impl);
    const sub = await a.submit({ model: 'hf_space/ltx-2.3', prompt: 'An astronaut walks in the rain', aspectRatio: '9:16', durationSec: 8 });
    return { a, res: await a.wait(sub.externalJobId), joins };
  };
  const ok = await run({ success: true, output: { data: [{ url: `${LTX23.host}/gradio_api/file=/tmp/out.mp4` }, 42] } });
  assert.equal(ok.res?.status, 'completed', ok.res?.error);
  assert.equal(ok.joins[0].fn_index, 4);
  assert.equal(ok.joins[0].data[2], 8);
  const bad = await run({ success: false, output: { error: 'Value 12 is greater than maximum value 10.0.' } });
  assert.match(bad.res!.error!, /Value 12 is greater than maximum value 10/);
  assert.ok(!bad.a.coolingDown('hf_space/ltx-2.3'), 'un parámetro inválido no es falta de cupo');
  const quota = await run({ success: false, output: { error: 'You have exceeded your GPU quota (120s requested vs. 4s left).' } });
  assert.match(quota.res!.error!, /120s requested vs\. 4s left/);
  assert.ok(quota.a.coolingDown('hf_space/ltx-2.3'));
});

test('el Director llega a LTX-2.3: está en el catálogo y va primero entre los gratuitos', async () => {
  const { motorWeightByName } = await import('../render/motor-priority.js');
  assert.ok(motorWeightByName('ltx-2.3 LTX-2.3 hf_space/ltx-2.3') > motorWeightByName('wan-2.2'));
  const src = fs.readFileSync(new URL('./catalog-data.ts', import.meta.url), 'utf8');
  for (const m of HF_SPACE_MODELS) assert.ok(src.includes(`'${m.id}'`), `${m.id} no tiene ruta en el catálogo: ningún Director puede usarlo`);
});

test('Wan 2.2 Lightning: los 16 argumentos en orden, fotograma incluido, y la clave NO sale hacia un Space comunitario', async () => {
  const m = HF_SPACE_MODELS.find((x) => x.id === 'hf_space/wan2.2-lightning-i2v')!;
  assert.equal(HF_SPACE_MODELS.at(-1), m, 'al final: no altera el motor por defecto');
  assert.deepEqual([m.verified, m.maxSec, m.engineId], [false, 5, 'wan-2.2-lightning']);
  const f = fakeSpaces();
  const a = new HfSpaceVideoAdapter(() => 'hf_secret_token_123', f.impl);
  assert.equal(a.findModel(m.id), m, 'no cae en el primer modelo');
  assert.equal(a.findModel('hf_space/wan2.2-i2v').engineId, 'wan-2.2', 'Wan 2.2 sigue siendo Wan 2.2');
  const sub = await a.submit({ model: m.id, prompt: 'A woman opens a door', aspectRatio: '16:9', durationSec: 9 });
  const res = await a.wait(sub.externalJobId);
  assert.equal(res?.status, 'completed', res?.error);
  const call = f.calls.find((c) => c.url === `${m.host}/gradio_api/call/generate_video`)!;
  const data = JSON.parse(call.body!).data;
  assert.equal(data.length, 16);
  assert.equal(data[0].path, '/tmp/gradio/abc/frame.webp');
  assert.deepEqual([data[1], data[2], data[3], data[5], data[11], data[13], data[14], data[15]], [null, 'A woman opens a door', 4, 5, 'FlowMatchEulerDiscrete', 32, false, true]);
  const host = new URL(m.host).hostname;
  assert.ok(f.calls.filter((c) => new URL(c.url).hostname === host).every((c) => !c.auth), 'sin clave en el Space comunitario');
  assert.ok(f.calls.some((c) => c.url.startsWith(FLUX_SPACE.host) && c.auth), 'los oficiales siguen identificados');
});

test('Lightning es seleccionable: el recomendador real lo ofrece como motor gratuito conectado, detrás de LTX-2.3 y Wan 2.2', async () => {
  const [{ loadGatewayConfig }, { KeyPoolManager }, reg, { recommendEngines }, { motorWeightByName }] = await Promise.all([import('../../core/config.js'), import('../../core/key-pool.js'), import('./registry.js'), import('./director.js'), import('../render/motor-priority.js')]);
  const config = loadGatewayConfig({ NODE_ENV: 'development' } as NodeJS.ProcessEnv);
  const adapters = new Map<string, unknown>();
  const engine = { registerVideoAdapter: (x: { providerId: string }) => { adapters.set(x.providerId, x); }, getVideoAdapter: (id: string) => adapters.get(id), isVideoProviderReady: (id: string) => adapters.has(id), listVideoModels: () => [] };
  const keyPool = new KeyPoolManager(config.providerKeys);
  reg.registerCatalogVideoAdapters(engine as never, config, keyPool);
  const registry = new reg.EngineRegistry({ config, keyPool, render: engine as never });
  const recs = recommendEngines(registry, config, { kind: 't2v', styles: ['cinematic'], budget: 'free_only', onlyConnectable: true, limit: 12 });
  const light = recs.find((r) => r.engineId === 'wan-2.2-lightning');
  assert.deepEqual([light?.route?.via, light?.route?.paid, light?.route?.model], ['hf_space', false, 'hf_space/wan2.2-lightning-i2v'], JSON.stringify(recs.map((r) => r.engineId)));
  const order = recs.filter((r) => r.route?.via === 'hf_space').sort((a, b) => motorWeightByName(`${b.engineId} ${b.name}`) - motorWeightByName(`${a.engineId} ${a.name}`)).map((r) => r.engineId);
  assert.deepEqual(order.slice(0, 2), ['ltx-2.3', 'wan-2.2']);
  assert.ok(order.indexOf('wan-2.2-lightning') < order.indexOf('ltx-video'), order.join());
});

test('los Spaces de particulares vienen apagados; los demás motores no se ven afectados', () => {
  assert.deepEqual(HF_SPACE_MODELS.filter((m) => !spaceEnabled(m, {})).map((m) => m.id), ['hf_space/wan2.2-lightning-i2v']);
  assert.ok(HF_SPACE_MODELS.every((m) => spaceEnabled(m, { VF_HF_COMMUNITY_AUTH: '1' })));
});
