import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectSystemCheck, explainSystemCheck, type SystemCheckItem } from './system-inspector.js';
import type { AgentLlm } from './types.js';

const REAL_GATEWAY = fileURLToPath(new URL('../../../', import.meta.url));
const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
const noAi: AgentLlm = { available: () => false, vision: () => false, async json() { return null; } };
const withAi = (raw: unknown): AgentLlm => ({
  available: () => true, vision: () => true,
  async json<T>(p: { validate: (r: unknown) => T | null }) { const d = p.validate(raw); return d === null ? null : { data: d, meta }; },
});

function gwDirWith(characters: Array<{ id: string; file: string }>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-sysinsp-'));
  fs.copyFileSync(path.join(REAL_GATEWAY, 'contextual-overlay.mjs'), path.join(dir, 'contextual-overlay.mjs'));
  const cd = path.join(dir, 'assets', 'characters');
  fs.mkdirSync(cd, { recursive: true });
  for (const f of new Set(characters.map((c) => c.file))) fs.writeFileSync(path.join(cd, f), Buffer.from('x'));
  fs.writeFileSync(path.join(cd, 'manifest.json'), JSON.stringify({ characters: characters.map((c) => ({ ...c, name: c.id, enabled: true })) }));
  return dir;
}
const health = { ok: true, items: [
  { id: 'archivo', status: 'ok', detail: 'Con claves.' }, { id: 'imagen_ia', status: 'off', detail: 'No conectado.', howTo: 'Pon CLOUDFLARE_API_TOKEN=abc' },
  { id: 'video_ia', status: 'ok', detail: 'GPU' }, { id: 'guion_ia', status: 'ok', detail: 'IA' }, { id: 'voz', status: 'ok', detail: 'Edge' },
] };
const inject = async (url: string) => (url.includes('director/health') ? health : null);
const byId = (items: SystemCheckItem[], id: string) => items.find((i) => i.id === id)!;

test('catalogo con 2 ids al mismo archivo -> characters warn con la lista', async () => {
  const gatewayDir = gwDirWith([{ id: 'a', file: 'x.png' }, { id: 'b', file: 'x.png' }, { id: 'c', file: 'y.png' }]);
  const items = await collectSystemCheck({ inject, llm: noAi, gatewayDir, ffmpegBin: 'ffmpeg-no-existe-xyz' });
  const c = byId(items, 'characters');
  assert.equal(c.status, 'warn');
  assert.match(c.detail, /a/); assert.match(c.detail, /b/); assert.match(c.detail, /x\.png/);
});

test('catalogo sin duplicados -> characters ok', async () => {
  const gatewayDir = gwDirWith([{ id: 'a', file: 'x.png' }, { id: 'c', file: 'y.png' }]);
  const items = await collectSystemCheck({ inject, llm: noAi, gatewayDir, ffmpegBin: 'ffmpeg-no-existe-xyz' });
  assert.equal(byId(items, 'characters').status, 'ok');
});

test('sin ffmpeg -> fail con fix; devuelve los 11 items', async () => {
  const gatewayDir = gwDirWith([]);
  const items = await collectSystemCheck({ inject, llm: noAi, gatewayDir, ffmpegBin: 'ffmpeg-no-existe-xyz' });
  assert.equal(byId(items, 'ffmpeg').status, 'fail');
  assert.ok(byId(items, 'ffmpeg').fix);
  assert.equal(items.length, 11);
  assert.equal(byId(items, 'ai_image').status, 'warn');
});

test('ningun detail/fix filtra secretos', async () => {
  const gatewayDir = gwDirWith([]);
  const leaky = async () => ({ items: [{ id: 'imagen_ia', status: 'off', detail: 'key sk-abcdefghijklmnopqrstuvwx', howTo: 'Bearer abc123def456' }] });
  const items = await collectSystemCheck({ inject: leaky, llm: noAi, gatewayDir, ffmpegBin: 'x-no' });
  const txt = JSON.stringify(items);
  assert.ok(!txt.includes('sk-abcdefghijklmnopqrstuvwx'));
  assert.ok(!txt.includes('abc123def456'));
});

test('explainSystemCheck sin IA -> rules con "de" y cada fix', async () => {
  const items: SystemCheckItem[] = [
    { id: 'ffmpeg', status: 'ok', detail: 'ok' },
    { id: 'radar', status: 'warn', detail: 'sin refs', fix: 'Marca una referencia' },
    { id: 'quota', status: 'fail', detail: 'agotado', fix: 'Espera a manana' },
  ];
  const r = await explainSystemCheck(noAi, items);
  assert.equal(r.source, 'rules');
  assert.match(r.summary, /1 de 3/);
  assert.match(r.summary, /Marca una referencia/); assert.match(r.summary, /Espera a manana/);
});

test('explainSystemCheck con IA valida y recorta a 600; si falla -> rules', async () => {
  const items: SystemCheckItem[] = [{ id: 'ffmpeg', status: 'ok', detail: 'ok' }];
  const ok = await explainSystemCheck(withAi({ summary: 'Todo bien.' }), items);
  assert.deepEqual(ok, { summary: 'Todo bien.', source: 'ai' });
  const bad = await explainSystemCheck(withAi({ nope: 1 }), items);
  assert.equal(bad.source, 'rules');
  const long = await explainSystemCheck(withAi({ summary: 'x'.repeat(900) }), items);
  assert.ok(long.summary.length <= 600);
});
