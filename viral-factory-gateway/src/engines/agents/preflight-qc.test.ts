import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { QcCache, qcKey, runPreflight, runPreflightWithDeadline, type PreflightDeps, type PreflightSceneInput } from './preflight-qc.js';
import type { AgentLlm } from './types.js';
import type { ClipQcReport } from '../render/clip-qc.js';

const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vf_pf_'));

/** Visión simulada: `verdict(scene)` decide score/issues; `seen` permite romper el eco framesSeen. */
function fakeLlm(verdict: (scene: number) => { score: number; issues?: unknown[] }, opts: { seen?: (n: number) => number; vision?: boolean } = {}): AgentLlm & { calls: number; perCall: number[] } {
  const llm = {
    calls: 0, perCall: [] as number[],
    available: () => true,
    vision: () => opts.vision !== false,
    async json<T>(p: { validate: (r: unknown) => T | null; images?: Array<{ label: string }> }) {
      llm.calls++;
      const labels = (p.images ?? []).map((i) => Number(i.label.replace('escena ', '')));
      llm.perCall.push(labels.length);
      const data = p.validate({ framesSeen: opts.seen ? opts.seen(labels.length) : labels.length, frames: labels.map((s) => ({ scene: s, ...verdict(s) })) });
      return data === null ? null : { data, meta };
    },
  };
  return llm;
}
const okClip = async (): Promise<ClipQcReport> => ({ ok: true, flags: [], metrics: { durationSec: 4, width: 1080, height: 1920, fps: 30, hasAudio: false, meanLuma: 90, blackRatio: 0, freezeRatio: 0, motionScore: 9 }, checkedAt: '' });
const scene = (i: number, over: Partial<PreflightSceneInput> = {}): PreflightSceneInput => ({ index: i, text: `Frase de la escena ${i}`, durationSec: 3, kind: 'video', url: `/v1/media/uploads/clip${i}.mp4`, file: `C:/x/clip${i}.mp4`, ...over });
const mk = (llm: AgentLlm, over: Partial<PreflightDeps> = {}): PreflightDeps => ({
  llm, assessClip: okClip, probe: { frameJpeg: async () => JPG }, cache: new QcCache(path.join(tmp(), 'qc.json')), env: {} as NodeJS.ProcessEnv, ...over,
});

test('técnica: un clip casi negro falla sin gastar visión y deja el motivo', async () => {
  const llm = fakeLlm(() => ({ score: 90 }));
  const deps = mk(llm, { assessClip: async (f) => (f.includes('clip1') ? { ok: false, flags: ['mostly_black'], metrics: null, checkedAt: '' } : okClip()) });
  const r = await runPreflight([scene(0), scene(1)], deps);
  assert.equal(r.scenes[1].ok, false);
  assert.ok(r.scenes[1].reasons.includes('mostly_black'));
  assert.equal(r.scenes[0].ok, true);
  assert.deepEqual(llm.perCall, [1], 'solo la escena sana va a visión');
});

test('visión en lotes de 2 y como mucho 4 llamadas por vídeo', async () => {
  const llm = fakeLlm(() => ({ score: 90 }));
  const r = await runPreflight(Array.from({ length: 11 }, (_, i) => scene(i)), mk(llm));
  assert.equal(llm.calls, 4);
  assert.ok(llm.perCall.every((n) => n <= 2));
  assert.equal(r.visionCalls, 4);
  assert.equal(r.scenes.filter((s) => s.visionChecked).length, 8);
  assert.ok(r.notes.some((n) => /tope de 4/.test(n)));
  assert.equal(r.usedAi, true);
});

test('un eco framesSeen incorrecto descarta el lote: nada se da por visto', async () => {
  const llm = fakeLlm(() => ({ score: 10, issues: [{ kind: 'off_topic', severity: 'high', fix: 'none', detail: 'x' }] }), { seen: () => 99 });
  const r = await runPreflight([scene(0), scene(1)], mk(llm));
  assert.equal(r.usedAi, false);
  assert.ok(r.scenes.every((s) => s.ok && !s.visionChecked));
  assert.ok(r.notes.some((n) => /sin respuesta válida/.test(n)));
});

test('off_topic falla la escena y se re-resuelve UNA vez; el medio nuevo se revisa y no se reintenta', async () => {
  let seen1 = 0;
  const llm = fakeLlm((s) => (s === 1 && seen1++ === 0 ? { score: 12, issues: [{ kind: 'off_topic', severity: 'high', fix: 'change_route', detail: 'pasillo de ciencia ficción' }] } : { score: 88 }));
  let calls = 0;
  const r = await runPreflight([scene(0), scene(1), scene(2)], mk(llm, {
    reResolve: async (i) => { calls++; return scene(i, { url: `/v1/media/uploads/nuevo${i}.mp4`, file: `C:/x/nuevo${i}.mp4` }); },
  }));
  assert.equal(calls, 1);
  assert.deepEqual(r.retried, [1]);
  assert.equal(r.scenes[1].ok, true, 'el reemplazo pasa la visión');
  assert.equal(r.scenes[1].score, 88);
});

test('si el reemplazo también falla no hay segundo reintento y el motivo queda', async () => {
  const llm = fakeLlm(() => ({ score: 5, issues: [{ kind: 'off_topic', severity: 'medium', fix: 'none', detail: 'otro tema' }] }));
  let calls = 0;
  const r = await runPreflight([scene(0)], mk(llm, { reResolve: async (i) => { calls++; return scene(i, { url: '/v1/media/uploads/otro.mp4', file: 'C:/x/otro.mp4' }); } }));
  assert.equal(calls, 1);
  assert.deepEqual(r.retried, [0]);
  assert.equal(r.scenes[0].ok, false);
  assert.ok(r.scenes[0].reasons.some((x) => x.startsWith('off_topic')));
});

test('sin alternativa: queda no_alternative y no cuenta como re-resuelta; medios del usuario no se reintentan', async () => {
  const llm = fakeLlm(() => ({ score: 5, issues: [{ kind: 'off_topic', severity: 'high', fix: 'none', detail: 'x' }] }));
  let calls = 0;
  const r = await runPreflight([scene(0), scene(1, { retryable: false })], mk(llm, { reResolve: async () => { calls++; return null; } }));
  assert.equal(calls, 1);
  assert.deepEqual(r.retried, []);
  assert.ok(r.scenes[0].reasons.includes('no_alternative'));
  assert.equal(r.scenes[1].ok, false);
});

test('caché: la segunda pasada con los mismos medios no llama a la visión ni a assessClip; sobrevive en disco', async () => {
  const file = path.join(tmp(), 'qc.json');
  const llm1 = fakeLlm(() => ({ score: 90 }));
  let qc = 0;
  const assess = async () => { qc++; return okClip(); };
  await runPreflight([scene(0), scene(1)], mk(llm1, { cache: new QcCache(file), assessClip: assess }));
  assert.equal(llm1.calls, 1);
  assert.equal(qc, 2);
  assert.ok(fs.existsSync(file));
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp')), [], 'escritura atómica: sin temporales');
  const llm2 = fakeLlm(() => ({ score: 10 }));
  const r = await runPreflight([scene(0), scene(1)], mk(llm2, { cache: new QcCache(file), assessClip: assess }));
  assert.equal(llm2.calls, 0);
  assert.equal(qc, 2);
  assert.ok(r.scenes.every((s) => s.ok && s.visionChecked));
  // La clave depende de la frase: otra frase = otra comprobación.
  const llm3 = fakeLlm(() => ({ score: 90 }));
  await runPreflight([scene(0, { text: 'Otra frase distinta' })], mk(llm3, { cache: new QcCache(file), assessClip: assess }));
  assert.equal(llm3.calls, 1);
});

test('QcCache: TTL de 7 días y tope de entradas (expulsa las más antiguas)', () => {
  const file = path.join(tmp(), 'qc.json');
  let now = 1_000;
  const c = new QcCache(file, { now: () => now, max: 3 });
  for (let i = 0; i < 5; i++) { now += 10; c.set(qcKey(`u${i}`, 't'), { ok: true, reasons: [], score: 90, vision: true }); }
  assert.equal(c.get(qcKey('u0', 't')), undefined);
  assert.equal(c.get(qcKey('u1', 't')), undefined);
  assert.ok(c.get(qcKey('u4', 't')));
  c.flush();
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: Record<string, unknown> };
  assert.equal(Object.keys(onDisk.entries).length, 3);
  now += 7 * 24 * 3600 * 1000 + 1;
  assert.equal(new QcCache(file, { now: () => now }).get(qcKey('u4', 't')), undefined);
  assert.equal(qcKey('a', 'b'), qcKey('ab', ''), 'sha256(mediaUrl + sceneText)');
});

test('medios solo remotos se omiten con nota; las tarjetas pasan; VF_INSPECTOR_VISION=off no llama a la IA', async () => {
  const llm = fakeLlm(() => ({ score: 90 }));
  const r = await runPreflight([scene(0, { file: null }), scene(1, { kind: 'text', url: undefined, file: null })], mk(llm));
  assert.equal(llm.calls, 0);
  assert.ok(r.scenes.every((s) => s.ok));
  assert.ok(r.notes.some((n) => /solo remoto/.test(n)));
  const llm2 = fakeLlm(() => ({ score: 90 }));
  await runPreflight([scene(0)], mk(llm2, { env: { VF_INSPECTOR_VISION: 'off' } as NodeJS.ProcessEnv }));
  assert.equal(llm2.calls, 0);
  const llm3 = fakeLlm(() => ({ score: 90 }), { vision: false });
  const r3 = await runPreflight([scene(0)], mk(llm3));
  assert.equal(llm3.calls, 0);
  assert.equal(r3.usedAi, false);
});

test('las escenas con relevancia más baja pasan primero a la visión', async () => {
  const order: number[] = [];
  const llm = fakeLlm((s) => { order.push(s); return { score: 90 }; });
  await runPreflight([scene(0, { relevance: 90 }), scene(1, { relevance: 40 }), scene(2, { relevance: undefined }), scene(3, { relevance: 70 })], mk(llm, { maxVisionCalls: 1 }));
  assert.deepEqual(order.sort(), [1, 2], 'con 1 llamada de 2 fotogramas: la desconocida y la más baja');
});

test('no se cachean fallos pasajeros: negro/estático, error de ffmpeg ni visión fallida; sí lo aprobado y el off_topic por visión', async () => {
  const file = path.join(tmp(), 'qc.json');
  const cache = new QcCache(file);
  const llmNull = fakeLlm(() => ({ score: 90 }), { seen: () => 99 });
  await runPreflight([scene(0)], mk(llmNull, { cache }));
  assert.equal(cache.get(qcKey('/v1/media/uploads/clip0.mp4', 'Frase de la escena 0')), undefined, 'visión fallida');
  await runPreflight([scene(1)], mk(fakeLlm(() => ({ score: 90 })), { cache, assessClip: async () => ({ ok: false, flags: ['static'], metrics: null, checkedAt: '' }) }));
  assert.equal(cache.get(qcKey('/v1/media/uploads/clip1.mp4', 'Frase de la escena 1')), undefined, 'estático');
  await runPreflight([scene(2)], mk(fakeLlm(() => ({ score: 90 })), { cache, assessClip: async () => { throw new Error('ffmpeg'); } }));
  assert.equal(cache.get(qcKey('/v1/media/uploads/clip2.mp4', 'Frase de la escena 2')), undefined, 'error de ffmpeg');
  await runPreflight([scene(3)], mk(fakeLlm(() => ({ score: 90 })), { cache }));
  assert.ok(cache.get(qcKey('/v1/media/uploads/clip3.mp4', 'Frase de la escena 3')), 'aprobado se cachea');
  await runPreflight([scene(4)], mk(fakeLlm(() => ({ score: 5, issues: [{ kind: 'off_topic', severity: 'high', fix: 'none', detail: 'x' }] })), { cache }));
  assert.equal(cache.get(qcKey('/v1/media/uploads/clip4.mp4', 'Frase de la escena 4'))?.ok, false, 'off_topic por visión se cachea');
});

test('la extracción de fotograma tiene plazo propio y un plazo global corta la preflight', async () => {
  const llm = fakeLlm(() => ({ score: 90 }));
  const r = await runPreflight([scene(0)], mk(llm, { frameTimeoutMs: 20, probe: { frameJpeg: () => new Promise(() => { /* nunca responde */ }) } }));
  assert.equal(llm.calls, 0);
  assert.ok(r.notes.some((n) => /no se pudo extraer el fotograma/.test(n)));
  const slow = await runPreflightWithDeadline([scene(0)], mk(llm, { assessClip: () => new Promise(() => { /* colgado */ }) }), 30);
  assert.ok('timedOut' in slow);
});

test('plazo vencido: un reResolve en vuelo que acaba tarde no emite eventos ni cuenta; la preflight no escribe caché', async () => {
  const llm = fakeLlm(() => ({ score: 5, issues: [{ kind: 'off_topic', severity: 'high', fix: 'none', detail: 'x' }] }));
  const events: string[] = [];
  const abort = { aborted: false };
  let late = 0;
  const out = await runPreflightWithDeadline([scene(0), scene(1)], mk(llm, {
    abort,
    say: (_s, t) => events.push(t),
    reResolve: async (i) => { await new Promise((r) => setTimeout(r, 150)); late++; return scene(i, { url: '/v1/media/uploads/tarde.mp4', file: 'C:/x/tarde.mp4' }); },
  }), 40);
  assert.ok('timedOut' in out);
  assert.equal(abort.aborted, true);
  const before = events.length;
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(events.length, before, 'sin eventos tras el plazo');
  assert.ok(late <= 1, 'no se lanza un segundo reResolve');
});

test('una escena que la visión no llega a mirar queda sin revisar con 50, no con 100', async () => {
  const says: string[] = [];
  const r = await runPreflight([scene(0)], mk(fakeLlm(() => ({ score: 90 }), { seen: () => 99 }), { say: (_s, t) => says.push(t) }));
  assert.equal(r.scenes[0].score, 50);
  assert.equal(r.scenes[0].unreviewed, true);
  assert.ok(r.scenes[0].reasons.includes('sin_revisar'));
  assert.match(says.at(-1) ?? '', /0\/1 escenas bien, 1 sin revisar/);
});

test('si la IA no responde a la primera, se reintenta una vez y la escena queda revisada', async () => {
  let n = 0;
  const llm = { ...fakeLlm(() => ({ score: 91 })), visionRetryWaitMs: 1 };
  const json = llm.json.bind(llm);
  llm.json = (async (p: Parameters<typeof json>[0]) => (n++ === 0 ? null : json(p))) as typeof llm.json;
  const r = await runPreflight([scene(0)], mk(llm));
  assert.equal(n, 2);
  assert.equal(r.scenes[0].score, 91);
  assert.equal(r.scenes[0].unreviewed, undefined);
});

test('pantalla verde, tramos en negro y un arranque sin movimiento se rehacen; una escena 2 tranquila no', async () => {
  const flags: Record<string, string[]> = { clip0: ['low_motion'], clip1: ['green_screen'], clip2: ['dark_flash'], clip3: ['low_motion'] };
  const assessClip = async (f: string) => { const k = /(clip\d)/.exec(f)?.[1]; return { ...(await okClip()), flags: ((k && flags[k]) || []) as ClipQcReport['flags'] }; };
  const r = await runPreflight([0, 1, 2, 3].map((i) => scene(i)), mk(fakeLlm(() => ({ score: 90 })), { assessClip, reResolve: async (i) => scene(i, { url: `/v1/media/uploads/nuevo${i}.mp4`, file: `C:/x/nuevo${i}.mp4` }) }));
  assert.deepEqual(r.retried, [0, 1, 2]);
  assert.ok(r.scenes.every((s) => s.ok));
});

test('freeSide: se guarda el lado libre válido, se ignora lo inválido y la visión mira el recorte vertical', async () => {
  const asked: unknown[] = [];
  const llm = { ...fakeLlm(() => ({ score: 90 })), async json<T>(p: { validate: (r: unknown) => T | null; system: string }) {
    assert.match(p.system, /freeSide/);
    const data = p.validate({ framesSeen: 2, frames: [{ scene: 0, score: 90, issues: [], freeSide: 'none' }, { scene: 1, score: 90, issues: [], freeSide: 'arriba' }] });
    return data === null ? null : { data, meta: { provider: 'f', model: 'm', ms: 1, repaired: false } };
  } } as never;
  const r = await runPreflight([scene(0), scene(1)], mk(llm, { vertical: true, probe: { async frameJpeg(_f: string, _t: number, _w: number, vertical?: boolean) { asked.push(vertical); return Buffer.from('x'); } } }));
  assert.equal(r.scenes[0].freeSide, 'none');
  assert.equal(r.scenes[1].freeSide, undefined);
  assert.deepEqual(asked, [true, true]);
  assert.ok(Array.isArray(r.scenes[0].flags), 'las banderas medidas viajan al Inspector');
});
