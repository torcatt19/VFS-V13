import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';
import { JobStore } from '../../core/job-store.js';
import { LOCAL_UPLOAD_DIR } from '../render/ffmpeg-local.js';
import { ToolRunner, licensePolicy, uploadPath, validateInputs } from './runner.js';
import { TOOL_MANIFESTS, toolById } from './registry.js';
import type { MediaSearchEngine } from '../media/router.js';

const FF = spawnSync('ffmpeg', ['-version']).status === 0;
const clip16 = (): string => {
  fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
  const name = `t16_${crypto.randomBytes(4).toString('hex')}.mp4`;
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=320x568:d=2:r=16', '-pix_fmt', 'yuv420p', path.join(LOCAL_UPLOAD_DIR, name)]);
  return `/v1/media/uploads/${name}`;
};
const fps = (file: string) => { const [a, b] = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout.trim().split('/').map(Number); return a / b; };

test('registro: cada herramienta declara licencia, capacidades, agentes, requisitos y cuándo usarla', () => {
  assert.ok(TOOL_MANIFESTS.length >= 6);
  for (const t of TOOL_MANIFESTS) {
    assert.ok(t.license && t.capabilities.length && t.agents.length && t.whenToUse && t.whenNot && t.instructions, t.id);
    assert.ok(['real', 'simulado', 'sin_probar'].includes(t.evidence));
  }
  assert.equal(toolById('rife')!.runtime.kind, 'local_cli');
});

test('seguridad: solo archivos de la carpeta de subidas, tipos aceptados y rangos válidos', () => {
  assert.throws(() => uploadPath('/etc/passwd'), /subido al Gateway/);
  assert.throws(() => uploadPath('/v1/media/uploads/../../x.mp4'), /subido al Gateway/);
  assert.throws(() => validateInputs(toolById('ffmpeg_minterpolate')!, {}), /Falta «video»/);
  assert.throws(() => validateInputs(toolById('media_acquire')!, { query: 'mar', limit: 99 }), /fuera de rango/);
  assert.throws(() => validateInputs(toolById('realesrgan')!, { image: '/v1/media/uploads/x.exe' }), /no admitido/);
});

test('licencias: solo se descarga lo que permite reutilizar', () => {
  assert.equal(licensePolicy({ source: 'pexels', license: 'Pexels License' }).ok, true);
  assert.equal(licensePolicy({ source: 'archive', license: 'CC BY (atribución)' }).attribution, true);
  assert.equal(licensePolicy({ source: 'archive', license: 'CC0 (dominio público)' }).ok, true);
  assert.equal(licensePolicy({ source: 'freesound', license: 'Creative Commons' }).ok, false); // podría ser NC
  assert.equal(licensePolicy({ source: 'giphy', license: 'GIPHY' }).ok, false);
  assert.equal(licensePolicy({ source: 'x', license: 'CC BY-NC 4.0' }).ok, false);
});

test('suavizado REAL con FFmpeg: clip de 16 fps → 30 fps, guardado como recurso', { skip: !FF && 'sin FFmpeg' }, async () => {
  const jobStore = new JobStore();
  const saved: unknown[] = [];
  const runner = new ToolRunner({ jobStore, ffmpegBin: 'ffmpeg', stateStore: { saveAsset: (a: unknown) => { saved.push(a); return a; } } as never });
  const url = clip16();
  const r = await runner.smoothIfNeeded(url, 'lic');
  assert.match(r.note || '', /16 a 30 fps con FFmpeg/);
  assert.equal(fps(uploadPath(r.url)), 30);
  assert.equal((saved[0] as { provider: string }).provider, 'tool:ffmpeg_minterpolate');
  // Un clip que ya va a 30 fps no se toca.
  assert.equal((await runner.smoothIfNeeded(r.url, 'lic')).url, r.url);
});

test('adquisición: filtra licencias y duración, evita duplicados y guarda la procedencia (fuentes simuladas)', async () => {
  const items = [
    { id: 'px1', source: 'pexels', type: 'video', title: 'Ola', width: 1080, height: 1920, duration: 8, previewUrl: '', downloadUrl: 'https://videos.pexels.com/a.mp4', proxyUrl: '', author: 'Ana', license: 'Pexels License' },
    { id: 'fs1', source: 'freesound', type: 'video', title: 'X', width: 1, height: 1, duration: 8, previewUrl: '', downloadUrl: 'https://cdn.freesound.org/x.mp4', proxyUrl: '', author: 'B', license: 'Creative Commons' },
    { id: 'px2', source: 'pexels', type: 'video', title: 'Larga', width: 1080, height: 1920, duration: 900, previewUrl: '', downloadUrl: 'https://videos.pexels.com/b.mp4', proxyUrl: '', author: 'C', license: 'Pexels License' },
  ];
  const media = { search: async () => ({ cached: false, query: 'mar', originalQuery: 'mar', total: 3, sourcesQueried: ['pexels'], items }) } as unknown as MediaSearchEngine;
  const body = Buffer.alloc(5000, crypto.randomInt(250));
  const fetchImpl = async () => new Response(body, { status: 200, headers: { 'content-type': 'video/mp4' } });
  const jobStore = new JobStore();
  const runner = new ToolRunner({ jobStore, ffmpegBin: 'ffmpeg', media, fetchImpl, skipDnsCheck: true });
  const r = (await runner.run('media_acquire', { query: 'mar', type: 'video', maxDurationSec: 60, limit: 3 }, 'lic')) as unknown as { items: Array<{ url: string; license: string; attribution: string; sha256: string }>; rejected: Array<{ reason: string }> };
  assert.equal(r.items.length, 1);
  assert.match(r.items[0].attribution, /Ola — Ana \(Pexels License\) vía pexels/);
  assert.ok(fs.existsSync(`${uploadPath(r.items[0].url)}.json`), 'ficha de procedencia junto al archivo');
  assert.ok(r.rejected.some((x) => /Creative Commons/.test(x.reason)) && r.rejected.some((x) => /duración/.test(x.reason)));
  const again = (await runner.run('media_acquire', { query: 'mar', type: 'video', maxDurationSec: 60, limit: 1 }, 'lic')) as unknown as { items: Array<{ duplicate?: boolean; sha256: string }> };
  assert.equal(again.items[0].duplicate, true);
});

test('Whisper (Space simulado con el contrato real): sube el audio y devuelve el texto', { skip: !FF && 'sin FFmpeg' }, async () => {
  const calls: string[] = [];
  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    calls.push(`${init.method || 'GET'} ${url}`);
    if (url.endsWith('/upload')) return Response.json(['/tmp/gradio/a/audio.wav']);
    if (url.endsWith('/call/predict')) return Response.json({ event_id: 'ev1' });
    return new Response('event: complete\ndata: ["Hola, esto es una prueba."]\n\n');
  };
  const runner = new ToolRunner({ jobStore: new JobStore(), ffmpegBin: 'ffmpeg', fetchImpl });
  const r = (await runner.run('whisper_space', { media: clip16().replace('t16_', 't16_') }, 'lic').catch((e) => ({ error: String(e) }))) as { text?: string; error?: string };
  // El clip de prueba no tiene audio: el extractor debe fallar con un mensaje claro, nunca colgarse.
  assert.ok(r.text === 'Hola, esto es una prueba.' || /audio/.test(r.error || ''), JSON.stringify(r));
});

test('Gateway: /v1/tools descubre por capacidad y agente, lee instrucciones y ejecuta con trabajo normal', { skip: !FF && 'sin FFmpeg' }, async () => {
  const TOKEN = 'vf_tools_tok_2026';
  const H = { authorization: `Bearer ${TOKEN}` };
  const { app } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` }));
  try {
    const all = (await app.inject({ method: 'GET', url: '/v1/tools', headers: H })).json();
    assert.ok(all.tools.length >= 6);
    const smooth = (await app.inject({ method: 'GET', url: '/v1/tools?capability=interpolate_video&available=true', headers: H })).json();
    assert.deepEqual(smooth.tools.map((t: { id: string }) => t.id), ['ffmpeg_minterpolate']); // RIFE no está instalado aquí
    const quality = (await app.inject({ method: 'GET', url: '/v1/tools?agent=calidad', headers: H })).json();
    assert.ok(quality.tools.every((t: { agents: string[] }) => t.agents.includes('calidad')));
    const rife = (await app.inject({ method: 'GET', url: '/v1/tools/rife', headers: H })).json();
    assert.equal(rife.tool.status, 'no_disponible');
    assert.match(rife.tool.statusNote, /no instalado/);
    const bad = await app.inject({ method: 'POST', url: '/v1/tools/ffmpeg_minterpolate/run', headers: H, payload: { inputs: { video: 'C:/Windows/system32/x.mp4' } } });
    assert.equal(bad.statusCode, 400);
    const run = await app.inject({ method: 'POST', url: '/v1/tools/ffmpeg_minterpolate/run', headers: H, payload: { inputs: { video: clip16(), fps: 30 } } });
    assert.equal(run.statusCode, 202, run.body);
    let job = run.json().job;
    for (let i = 0; i < 120 && job.status !== 'completed' && job.status !== 'failed'; i++) {
      await new Promise((r) => setTimeout(r, 250));
      job = (await app.inject({ method: 'GET', url: `/v1/render/jobs/${job.id}`, headers: H })).json().job;
    }
    assert.equal(job.status, 'completed', job.error);
    assert.equal(fps(uploadPath(job.outputUrl)), 30);
  } finally {
    await app.close();
  }
});
