import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { isMontageTimeout, montageLimitMs, oneMontageAtATime, retryStalled, runMontage } from './ffmpeg-run.js';

const SKIP = spawnSync('ffmpeg', ['-version']).status === 0 ? false : 'ffmpeg no disponible';

test('montageLimitMs: crece con la duración, entre 10 y 30 minutos', () => {
  assert.equal(montageLimitMs(10), 600_000);
  assert.equal(montageLimitMs(58), 1_400_000);
  assert.equal(montageLimitMs(600), 1_800_000);
  assert.equal(montageLimitMs(NaN), 600_000);
});

test('runMontage: informa del avance, entrega el error de FFmpeg y corta lo que no avanza o se pasa de tiempo', { skip: SKIP }, async () => {
  const seen: number[] = [];
  await runMontage({ bin: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:d=2', '-f', 'null', '-'], limitMs: 60_000, videoSec: 2, onProgress: (r) => seen.push(r) });
  assert.ok(seen.length > 0 && seen.at(-1)! > 0.9, seen.join());
  await assert.rejects(() => runMontage({ bin: 'ffmpeg', args: ['-v', 'error', '-i', 'no-existe.mp4', '-f', 'null', '-'], limitMs: 60_000 }), /no-existe/);
  // Lee de la red un puerto que no responde: está vivo pero no avanza.
  const server = (await import('node:net')).createServer((s) => { s.on('error', () => undefined); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/a.mp4`;
  try {
    const t = Date.now();
    await assert.rejects(() => runMontage({ bin: 'ffmpeg', args: ['-v', 'error', '-i', url, '-f', 'null', '-'], limitMs: 60_000, stallMs: 1500 }), /dejó de avanzar/);
    assert.ok(Date.now() - t < 20_000);
    await assert.rejects(() => runMontage({ bin: 'ffmpeg', args: ['-v', 'error', '-i', url, '-f', 'null', '-'], limitMs: 1000 }), /tiempo límite/);
  } finally { server.close(); }
});

test('un montaje lento que avanza no se corta por inactividad', { skip: SKIP }, async () => {
  await runMontage({ bin: 'ffmpeg', args: ['-v', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=s=160x120:d=4', '-f', 'null', '-'], limitMs: 60_000, stallMs: 2500 });
});

test('oneMontageAtATime: en orden, y un fallo no bloquea al siguiente', async () => {
  const log: string[] = [];
  const job = (id: string, fail = false) => oneMontageAtATime(async () => { log.push(`+${id}`); await new Promise((r) => setTimeout(r, 10)); log.push(`-${id}`); if (fail) throw new Error(id); return id; });
  const r = await Promise.allSettled([job('a', true), job('b'), job('c')]);
  assert.deepEqual(log, ['+a', '-a', '+b', '-b', '+c', '-c']);
  assert.deepEqual(r.map((x) => x.status), ['rejected', 'fulfilled', 'fulfilled']);
});

test('isMontageTimeout distingue el tiempo agotado de un error de verdad', () => {
  assert.ok(isMontageTimeout('FFmpeg excedió el tiempo límite (600s).') && isMontageTimeout('FFmpeg dejó de avanzar (120s sin progreso).') && isMontageTimeout('Exportación: tiempo de espera agotado.'));
  assert.ok(!isMontageTimeout('Invalid data found when processing input'));
});

test('retryStalled: repite una vez el montaje parado y nada más', async () => {
  const run = async (...errors: string[]) => { let n = 0; const r = await retryStalled(async () => { const e = errors[n++]; if (e) throw new Error(e); }).then(() => 'ok', (e: Error) => e.message); return [n, r]; };
  const stall = 'FFmpeg dejó de avanzar (120s sin progreso).';
  assert.deepEqual(await run(stall), [2, 'ok']);
  assert.deepEqual(await run(stall, stall, ''), [2, stall]);
  assert.deepEqual(await run('Invalid data'), [1, 'Invalid data']);
  assert.deepEqual(await run('FFmpeg excedió el tiempo límite (600s).'), [1, 'FFmpeg excedió el tiempo límite (600s).']);
});
