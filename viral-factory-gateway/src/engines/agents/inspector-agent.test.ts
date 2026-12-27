import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectVideo, pickKeyframeTimes, technicalScore, type MediaProbe } from './inspector-agent.js';
import type { AgentLlm } from './types.js';

const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

function fakeProbe(over: Partial<MediaProbe> = {}): MediaProbe & { frames: number[] } {
  const frames: number[] = [];
  return {
    frames,
    async frameJpeg(_p, t) { frames.push(t); return JPG; },
    async loudness() { return -16; },
    async duration() { return 9; },
    ...over,
  };
}
/** Responde por lote: filtra los frames de `raw` a las escenas recibidas y eco de framesSeen (o el que diga seen()). */
function fakeLlm(raw: { frames: Array<{ scene: number; [k: string]: unknown }> } | null, vision = true, seen?: (call: number, n: number) => number): AgentLlm & { calls: number; images: number; perCall: number[] } {
  const llm = {
    calls: 0, images: 0, perCall: [] as number[],
    available: () => true,
    vision: () => vision,
    async json<T>(p: { validate: (r: unknown) => T | null; images?: Array<{ label: string }> }) {
      llm.calls++; llm.images = p.images?.length ?? 0; llm.perCall.push(llm.images);
      if (raw === null) return null;
      const labels = (p.images ?? []).map((i) => Number(i.label.replace('escena ', '')));
      const n = labels.length;
      const data = p.validate({ framesSeen: seen ? seen(llm.calls, n) : n, frames: raw.frames.filter((f) => labels.includes(f.scene)) });
      return data === null ? null : { data, meta };
    },
  };
  return llm;
}
const scenes3 = [
  { text: 'Nadie te cuenta esto', durationSec: 3 },
  { text: 'Gasta menos de lo que ganas', durationSec: 3 },
  { text: 'Sigue para mas trucos', durationSec: 3 },
];
const baseInput = (over: Record<string, unknown> = {}) => ({ videoPath: 'x.mp4', scenes: scenes3, character: false, env: {} as NodeJS.ProcessEnv, ...over });

test('pickKeyframeTimes: 1 escena -> 1 fotograma en el medio', () => {
  assert.deepEqual(pickKeyframeTimes([{ durationSec: 4 }]), [{ scene: 0, t: 2 }]);
});

test('pickKeyframeTimes: 12 escenas -> 8, con la primera y la última', () => {
  const out = pickKeyframeTimes(Array.from({ length: 12 }, () => ({ durationSec: 2 })));
  assert.equal(out.length, 8);
  assert.equal(out[0].scene, 0);
  assert.equal(out[7].scene, 11);
  assert.equal(new Set(out.map((o) => o.scene)).size, 8);
  assert.deepEqual(out[0], { scene: 0, t: 1 });
});

test('pickKeyframeTimes: nunca más fotogramas que escenas', () => {
  assert.equal(pickKeyframeTimes(Array.from({ length: 3 }, () => ({ durationSec: 2 }))).length, 3);
  assert.equal(pickKeyframeTimes([]).length, 0);
});

test('technicalScore: sin banderas y valores buenos -> 100', () => {
  const r = technicalScore({ clipFlags: [[], [], []], lufs: -16, durationSec: 9, expectedSec: 9 });
  assert.equal(r.score, 100);
  assert.deepEqual(r.issues, []);
});

test('technicalScore: una mostly_black -> 75; static -10; loudness -10; duración -10; piso 0', () => {
  assert.equal(technicalScore({ clipFlags: [['mostly_black'], []], expectedSec: 6 }).score, 75);
  assert.equal(technicalScore({ clipFlags: [[], ['low_motion']], expectedSec: 6 }).score, 90);
  const loud = technicalScore({ clipFlags: [], lufs: -9, expectedSec: 6 });
  assert.equal(loud.score, 90);
  assert.equal(loud.issues[0].kind, 'loudness');
  const dur = technicalScore({ clipFlags: [], durationSec: 12, expectedSec: 6 });
  assert.equal(dur.score, 90);
  assert.equal(dur.issues[0].kind, 'duration');
  const zero = technicalScore({ clipFlags: Array.from({ length: 6 }, () => ['unreadable']), lufs: -5, durationSec: 30, expectedSec: 6 });
  assert.equal(zero.score, 0);
});

test('VF_INSPECTOR_VISION=off -> usedAi false, puntuación técnica y sin llamar al LLM', async () => {
  const llm = fakeLlm({ frames: [] });
  const probe = fakeProbe();
  const r = await inspectVideo(llm, baseInput({ env: { VF_INSPECTOR_VISION: 'off' }, clipFlags: [['mostly_black'], [], []] }), probe);
  assert.equal(r.usedAi, false);
  assert.equal(r.score, 75);
  assert.equal(r.passed, true);
  assert.equal(llm.calls, 0);
  assert.equal(probe.frames.length, 0);
});

test('sin visión disponible -> usedAi false', async () => {
  const r = await inspectVideo(fakeLlm({ frames: [] }, false), baseInput(), fakeProbe());
  assert.equal(r.usedAi, false);
  assert.equal(r.score, 100);
});

test('visión: un problema high aparece con su fix; resta más que la media 50/50', async () => {
  const llm = fakeLlm({ frames: [
    { scene: 0, score: 90, issues: [] },
    { scene: 1, score: 40, issues: [{ kind: 'unreadable_text', severity: 'high', fix: 'new_prompt', detail: 'texto ilegible' }] },
    { scene: 2, score: 80, issues: [{ kind: 'inventado', severity: 'high', fix: 'x', detail: 'descartado' }] },
  ] });
  const probe = fakeProbe();
  const r = await inspectVideo(llm, baseInput({ clipFlags: [[], ['static'], []] }), probe);
  assert.equal(r.usedAi, true);
  assert.equal(llm.calls, 2);
  assert.deepEqual(llm.perCall, [2, 1]);
  assert.equal(r.evidence.framesChecked, 3);
  assert.equal(r.evidence.lufs, -16);
  assert.equal(r.evidence.durationSec, 9);
  // técnica 90, visión media 70 -> 80
  assert.equal(r.score, 75);
  assert.equal(r.passed, true);
  const issue = r.issues.find((i) => i.kind === 'unreadable_text');
  assert.deepEqual(issue && [issue.scene, issue.severity, issue.fix], [1, 'high', 'new_prompt']);
  assert.ok(!r.issues.some((i) => String(i.kind) === 'inventado'));
  assert.equal(r.meta?.length, 2);
});

test('VF_INSPECTOR_MIN_SCORE sube el umbral', async () => {
  const r = await inspectVideo(fakeLlm(null), baseInput({ env: { VF_INSPECTOR_MIN_SCORE: '101' } }), fakeProbe());
  assert.equal(r.passed, false);
  assert.equal(r.usedAi, false);
});

test('vídeo de 1 escena: un solo fotograma', async () => {
  const llm = fakeLlm({ frames: [{ scene: 0, score: 60, issues: [] }] } as never);
  const probe = fakeProbe();
  const r = await inspectVideo(llm, baseInput({ scenes: [scenes3[0]] }), probe);
  assert.equal(probe.frames.length, 1);
  assert.equal(llm.images, 1);
  assert.equal(r.evidence.framesChecked, 1);
});

test('si fallan todos los fotogramas, cae a técnica', async () => {
  const llm = fakeLlm({ frames: [] });
  const r = await inspectVideo(llm, baseInput(), fakeProbe({ async frameJpeg() { throw new Error('boom'); } }));
  assert.equal(r.usedAi, false);
  assert.equal(llm.calls, 0);
});

test('transcripción apagada: el transcriptor nunca se llama', async () => {
  let called = 0;
  await inspectVideo(fakeLlm(null), baseInput({ transcribe: async () => { called++; return 'x'; } }), fakeProbe());
  assert.equal(called, 0);
});

test('transcripción on: <70% de palabras -> issue duration/none; completa -> sin issue', async () => {
  const on = { VF_INSPECTOR_TRANSCRIBE: 'on' } as NodeJS.ProcessEnv;
  const bad = await inspectVideo(fakeLlm(null), baseInput({ env: on, transcribe: async () => 'hola' }), fakeProbe());
  const iss = bad.issues.find((i) => i.kind === 'duration' && i.fix === 'none');
  assert.ok(iss);
  assert.match(iss!.detail, /la voz no dice el guion completo/);
  const full = 'Nadie te cuenta esto. Gasta menos de lo que ganas. Sigue para más trucos';
  const ok = await inspectVideo(fakeLlm(null), baseInput({ env: on, transcribe: async () => full }), fakeProbe());
  assert.ok(!ok.issues.some((i) => /guion completo/.test(i.detail)));
});

const eight = Array.from({ length: 8 }, (_, i) => ({ text: `escena ${i}`, durationSec: 3 }));
const okFrames = Array.from({ length: 8 }, (_, i) => ({ scene: i, score: 80, issues: [] as unknown[] }));

test('8 escenas -> 4 llamadas con 2 imágenes como máximo', async () => {
  const llm = fakeLlm({ frames: okFrames });
  const r = await inspectVideo(llm, baseInput({ scenes: eight }), fakeProbe());
  assert.equal(llm.calls, 4);
  assert.ok(llm.perCall.every((n) => n <= 2));
  assert.equal(r.evidence.framesChecked, 8);
  assert.equal(r.meta?.length, 4);
  assert.equal(r.usedAi, true);
});

test('un lote con framesSeen incorrecto se descarta: framesChecked baja en 2 y se anota', async () => {
  const llm = fakeLlm({ frames: okFrames }, true, (call, n) => (call === 2 ? 0 : n));
  const r = await inspectVideo(llm, baseInput({ scenes: eight }), fakeProbe());
  assert.equal(r.evidence.framesChecked, 6);
  assert.equal(r.usedAi, true);
  assert.equal(r.meta?.length, 3);
  assert.ok(r.evidence.notes?.some((n) => /descartado/.test(n)));
});

test('todos los lotes fallan -> usedAi false y nota técnica', async () => {
  const llm = fakeLlm({ frames: okFrames }, true, () => 0);
  const r = await inspectVideo(llm, baseInput({ scenes: eight, clipFlags: [['mostly_black'], [], [], [], [], [], [], []] }), fakeProbe({ async duration() { return 24; } }));
  assert.equal(llm.calls, 4);
  assert.equal(r.usedAi, false);
  assert.equal(r.evidence.framesChecked, 0);
  assert.equal(r.score, 75);
  assert.equal(r.meta, undefined);
});

test('priorVision: usedAi no se activa si en esta inspección ninguna llamada de IA tuvo éxito', async () => {
  const llm = fakeLlm(null);
  const r = await inspectVideo(llm, baseInput({ priorVision: [{ scene: 0, score: 90 }] }), fakeProbe());
  assert.equal(r.usedAi, false);
  assert.ok(llm.images >= 1, 'los fotogramas finales se siguen enviando');
});

test('visión con mosaico: lotes de 4 y un solo reintento en toda la inspección si el cupo por minuto estaba agotado', async () => {
  const base = fakeLlm({ frames: okFrames });
  let calls = 0;
  const llm = { ...base, visionBatch: 4, visionRetryWaitMs: 1, async json<T>(p: Parameters<AgentLlm['json']>[0]) { calls++; return calls === 1 ? null : base.json<T>(p as never); } } as AgentLlm;
  const ok = await inspectVideo(llm, baseInput({ scenes: eight }), fakeProbe({ async duration() { return 24; } }));
  assert.equal(calls, 3, '2 lotes + 1 reintento');
  assert.deepEqual(base.perCall, [4, 4]);
  assert.equal(ok.evidence.framesChecked, 8);
  calls = 0;
  const dead = { ...llm, async json() { calls++; return null; } } as AgentLlm;
  assert.equal((await inspectVideo(dead, baseInput({ scenes: eight }), fakeProbe({ async duration() { return 24; } }))).usedAi, false);
  assert.equal(calls, 3, 'no reintenta cada lote');
});

test('visión: toda la inspección cabe en su plazo; sin tiempo no espera ni llama de más', async () => {
  let calls = 0;
  const seen: number[] = [];
  const llm = { available: () => true, vision: () => true, visionBatch: 4, visionRetryWaitMs: 45_000, async json(p: { timeoutMs?: number }) { calls++; seen.push(p.timeoutMs ?? 0); return null; } } as unknown as AgentLlm;
  const t = Date.now();
  const r = await inspectVideo(llm, baseInput({ scenes: eight, budgetMs: 20_000 }), fakeProbe({ async duration() { return 24; } }));
  assert.ok(Date.now() - t < 5000, 'no esperó 45 s');
  assert.equal(calls, 2);
  assert.ok(seen.every((ms) => ms <= 15_000), seen.join());
  assert.equal(r.usedAi, false);
  calls = 0;
  await inspectVideo(llm, baseInput({ scenes: eight, budgetMs: 1000 }), fakeProbe({ async duration() { return 24; } }));
  assert.equal(calls, 0);
});

test('reglas: pantalla verde y arranque quieto son graves; la misma quietud en otra escena es media', () => {
  const t = technicalScore({ clipFlags: [['low_motion'], ['green_screen'], ['low_motion'], ['dark_flash']], expectedSec: 10 });
  assert.deepEqual(t.issues.map((i) => i.severity), ['high', 'high', 'medium', 'medium']);
  assert.equal(t.score, 100 - 25 - 25 - 10 - 15);
});

test('con mosaico se miran las 15 escenas, no 8, y cada llamada conoce la historia completa', async () => {
  const scenes = Array.from({ length: 15 }, (_, i) => ({ text: `frase ${i} del pueblo maldito`, durationSec: 4 }));
  const llm = fakeLlm({ frames: scenes.map((_, scene) => ({ scene, score: 95, issues: [] })) });
  const users: string[] = [];
  const json = llm.json.bind(llm);
  const eye = { ...llm, visionBatch: 4, json: async (p: never) => { users.push((p as { user: string }).user); return json(p); } } as unknown as AgentLlm;
  const r = await inspectVideo(eye, baseInput({ scenes }) as never, fakeProbe({ async duration() { return 60; } }));
  assert.equal(r.evidence.framesChecked, 15);
  assert.equal(users.length, 4);
  assert.ok(users.every((u) => u.includes('frase 0 del pueblo maldito') && u.includes('frase 14')));
});

test('una media alta no tapa las escenas malas: tres fuera de la historia suspenden el vídeo', async () => {
  const scenes = Array.from({ length: 15 }, (_, i) => ({ text: `frase ${i}`, durationSec: 4 }));
  const off = [{ kind: 'off_topic', severity: 'high', fix: 'new_prompt', detail: 'parece de otro vídeo' }];
  const llm = fakeLlm({ frames: scenes.map((_, scene) => ({ scene, score: scene > 11 ? 30 : 95, issues: scene > 11 ? off : [] })) });
  const r = await inspectVideo({ ...llm, json: llm.json, visionBatch: 4 } as unknown as AgentLlm, baseInput({ scenes }) as never, fakeProbe({ async duration() { return 60; } }));
  assert.equal(r.score, 64);
  assert.equal(r.passed, false);
});

test('sin mosaico, las escenas que no caben en la revisión se dicen', async () => {
  const scenes = Array.from({ length: 15 }, (_, i) => ({ text: `frase ${i}`, durationSec: 4 }));
  const r = await inspectVideo(fakeLlm({ frames: scenes.map((_, scene) => ({ scene, score: 95, issues: [] })) }), baseInput({ scenes }) as never, fakeProbe({ async duration() { return 60; } }));
  assert.ok(r.evidence.notes?.some((n) => /7 de 15 escenas no se miraron/.test(n)));
});
