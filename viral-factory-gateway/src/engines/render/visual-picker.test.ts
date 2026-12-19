// Tarea 2: elegir el clip mirando las miniaturas. LLM y descargas simulados (ninguna red, sin FFmpeg).
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickByLooking, type PickCandidate } from './visual-picker.js';
import type { AgentLlm } from '../agents/types.js';

const meta = { provider: 'gemini', model: 'm', ms: 1, repaired: false };
const cands = (n: number): PickCandidate[] => Array.from({ length: n }, (_, i) => ({ id: `c${i + 1}`, previewUrl: `https://x.test/${i + 1}.jpg`, title: `t${i + 1}` }));
type Call = { images?: Array<{ label: string; base64: string }>; providers?: string[]; user: string; timeoutMs?: number };
function llmReplying(answer: unknown | null, calls: Call[] = [], extra: Partial<AgentLlm> = {}): AgentLlm {
  return {
    available: () => true,
    vision: () => true,
    async json<T>(p: { validate: (r: unknown) => T | null } & Call) {
      calls.push(p);
      if (answer === null) return null;
      const data = p.validate(answer);
      return data === null ? null : { data, meta };
    },
    ...extra,
  };
}
const okFetch = async (u: string) => Buffer.from(u);
const okJpeg = async (b: Buffer) => b;

test('elige el panel indicado y devuelve el id de ese candidato', async () => {
  const calls: Call[] = [];
  const r = await pickByLooking({ llm: llmReplying({ best: 3, score: 88, reason: 'vaso de agua' }, calls), fetchImage: okFetch, toJpeg: okJpeg }, 'Bebe un vaso grande de agua', cands(4));
  assert.deepEqual(r, { id: 'c3', score: 88, reason: 'vaso de agua', checked: ['c1', 'c2', 'c3', 'c4'] });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].providers, ['gemini']);
  assert.deepEqual(calls[0].images?.map((i) => i.label), ['panel 1', 'panel 2', 'panel 3', 'panel 4']);
  assert.equal(calls[0].timeoutMs, 12_000);
  assert.match(calls[0].user, /Bebe un vaso grande de agua/);
});

test('best 0 -> id null (ninguna sirve)', async () => {
  const r = await pickByLooking({ llm: llmReplying({ best: 0, score: 90, reason: 'un perro' }), fetchImage: okFetch, toJpeg: okJpeg }, 'x', cands(3));
  assert.equal(r?.id, null);
  assert.equal(r?.reason, 'un perro');
});

test('score 59 -> id null; score 60 -> se acepta', async () => {
  const mk = (score: number) => pickByLooking({ llm: llmReplying({ best: 2, score, reason: 'r' }), fetchImage: okFetch, toJpeg: okJpeg }, 'x', cands(3));
  assert.equal((await mk(59))?.id, null);
  assert.equal((await mk(60))?.id, 'c2');
});

test('una sola miniatura valida tambien se mira; con ninguna -> null sin llamar al LLM', async () => {
  const calls: Call[] = [];
  const fetchImage = async (u: string) => { if (!u.endsWith('/1.jpg')) throw new Error('404'); return Buffer.from('a'); };
  const r = await pickByLooking({ llm: llmReplying({ best: 1, score: 99, reason: 'r' }, calls), fetchImage, toJpeg: okJpeg }, 'x', cands(3));
  assert.equal(r?.id, 'c1');
  assert.equal((await pickByLooking({ llm: llmReplying({ best: 0, score: 0, reason: 'no' }), fetchImage, toJpeg: okJpeg }, 'x', cands(1)))?.id, null);
  calls.length = 0;
  assert.equal(await pickByLooking({ llm: llmReplying({ best: 1, score: 99, reason: 'r' }, calls), fetchImage: async () => { throw new Error('404'); }, toJpeg: okJpeg }, 'x', cands(3)), null);
  assert.equal(calls.length, 0);
});

test('una miniatura rota (descarga, conversion, vacia o enorme) se omite y los paneles siguen casando con su id', async () => {
  const calls: Call[] = [];
  const fetchImage = async (u: string) => {
    if (u.endsWith('/1.jpg')) throw new Error('404');
    if (u.endsWith('/3.jpg')) return Buffer.alloc(0);
    if (u.endsWith('/5.jpg')) return Buffer.alloc(3 * 1024 * 1024 + 1, 1);
    return Buffer.from(u);
  };
  const toJpeg = async (b: Buffer) => { if (b.toString().endsWith('/4.jpg')) throw new Error('webp roto'); return b; };
  const r = await pickByLooking({ llm: llmReplying({ best: 1, score: 80, reason: 'r' }), fetchImage, toJpeg }, 'x', cands(6));
  // 6 candidatos: solo se miran los 4 primeros (c1..c4); c1, c3 y c4 fallan -> solo se mira c2
  assert.deepEqual(r?.checked, ['c2']);
  const r2 = await pickByLooking({ llm: llmReplying({ best: 2, score: 80, reason: 'r' }, calls), fetchImage: async (u) => { if (u.endsWith('/1.jpg')) throw new Error('404'); return Buffer.from(u); }, toJpeg: okJpeg }, 'x', cands(4));
  // panel 2 = segundo valido = c3
  assert.equal(r2?.id, 'c3');
  assert.deepEqual(r2?.checked, ['c2', 'c3', 'c4']);
  assert.deepEqual(calls[0].images?.map((i) => i.label), ['panel 1', 'panel 2', 'panel 3']);
});

test('json -> null devuelve null; respuesta con best fuera de rango tambien', async () => {
  assert.equal(await pickByLooking({ llm: llmReplying(null), fetchImage: okFetch, toJpeg: okJpeg }, 'x', cands(3)), null);
  assert.equal(await pickByLooking({ llm: llmReplying({ best: 9, score: 90, reason: 'r' }), fetchImage: okFetch, toJpeg: okJpeg }, 'x', cands(3)), null);
});

test('Gemini con vision no configurado (canUse false) -> null sin llamar', async () => {
  const calls: Call[] = [];
  const llm = llmReplying({ best: 1, score: 99, reason: 'r' }, calls, { canUse: () => false });
  assert.equal(await pickByLooking({ llm, fetchImage: okFetch, toJpeg: okJpeg }, 'x', cands(3)), null);
  assert.equal(calls.length, 0);
});

test('descargas lentas: se omiten pasado el plazo de miniaturas', async () => {
  const calls: Call[] = [];
  const fetchImage = (u: string) => (u.endsWith('/1.jpg') ? new Promise<Buffer>(() => {}) : Promise.resolve(Buffer.from(u)));
  const r = await pickByLooking({ llm: llmReplying({ best: 1, score: 80, reason: 'r' }, calls), fetchImage, toJpeg: okJpeg, thumbTimeoutMs: 30 }, 'x', cands(3));
  assert.equal(r?.id, 'c2');
});

import { spawnSync } from 'node:child_process';
import { createToJpeg } from './visual-picker.js';
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

test('createToJpeg convierte PNG y WebP a JPEG y rechaza SVG o basura', { skip: hasFfmpeg ? false : 'ffmpeg no disponible' }, async () => {
  const run = (args: string[]) => spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:d=1', '-frames:v', '1', ...args], { encoding: 'buffer' });
  const os = await import('node:os'); const fs = await import('node:fs'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf_tj_'));
  try {
    const toJpeg = createToJpeg('ffmpeg');
    for (const ext of ['png', 'webp']) {
      const f = path.join(dir, `a.${ext}`);
      const r = run([f]);
      if (r.status !== 0) continue; // sin codificador webp en esta build
      const out = await toJpeg(fs.readFileSync(f));
      assert.equal(out[0], 0xff); assert.equal(out[1], 0xd8);
    }
    await assert.rejects(() => toJpeg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')));
    await assert.rejects(() => toJpeg(Buffer.from('basura')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
