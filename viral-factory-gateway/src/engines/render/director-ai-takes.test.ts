import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectorTakes, directorTakes, weakestScene, type TakeDeps } from './director-ai-takes.js';

const world = (over: Partial<TakeDeps> = {}) => {
  const log: string[] = [];
  const deps: TakeDeps = {
    engines: () => [{ id: 'ltx', via: 'hf', model: 'a' }, { id: 'wan', via: 'hf', model: 'b' }],
    keyframe: async () => { log.push('fotograma'); return '/v1/media/uploads/k.png'; },
    charge: () => { log.push('cobro'); return true; },
    start: async (e, p) => { log.push(`${e.id}:${p.scene}:${p.durationSec}:${p.imageUrl ? 'img' : '-'}`); return `job-${e.id}`; },
    wait: async (id) => `/clip-${id}`,
    settle: async (id) => { log.push(`devuelto:${id ?? 'sin-trabajo'}`); },
    ...over,
  };
  return { log, deps };
};

test('toma correcta: un cobro, un fotograma y duración entre 3 y 10 s', async () => {
  const w = world();
  const r = await createDirectorTakes(w.deps, Date.now() + 200_000)(0, 'a person', 14);
  assert.deepEqual(r, { url: '/clip-job-ltx', engine: 'ltx' });
  assert.deepEqual(w.log, ['fotograma', 'cobro', 'ltx:0:10:img']);
});

test('un motor que falla devuelve los créditos, pasa al siguiente y no se repite en la otra toma', async () => {
  const w = world({ wait: async (id) => { if (id === 'job-ltx') throw new Error('sin cupo'); return `/clip-${id}`; } });
  const take = createDirectorTakes(w.deps, Date.now() + 200_000);
  assert.equal((await take(0, 'x', 4))?.engine, 'wan');
  assert.equal((await take(3, 'y', 4))?.engine, 'wan');
  assert.deepEqual(w.log.filter((x) => /^(ltx|wan|devuelto)/.test(x)), ['ltx:0:4:img', 'devuelto:job-ltx', 'wan:0:4:img', 'wan:3:4:img']);
});

test('sin tiempo, sin motores, sin créditos o sin descripción no empieza ninguna toma', async () => {
  for (const [over, ms, prompt] of [[{}, 30_000, 'x'], [{ engines: () => [] }, 200_000, 'x'], [{ charge: () => false }, 200_000, 'x'], [{}, 200_000, '']] as Array<[Partial<TakeDeps>, number, string]>) {
    const w = world(over);
    assert.equal(await createDirectorTakes(w.deps, Date.now() + ms)(0, prompt, 4), undefined);
    assert.ok(!w.log.some((x) => /^(ltx|wan)/.test(x)), w.log.join());
  }
});

test('todo falla: undefined, sin lanzar; si el envío falla no hay trabajo que cancelar', async () => {
  const w = world({ start: async () => { throw new Error('red'); }, keyframe: async () => { throw new Error('cupo'); } });
  assert.equal(await createDirectorTakes(w.deps, Date.now() + 200_000)(0, 'x', 4), undefined);
  assert.deepEqual(w.log.filter((x) => x.startsWith('devuelto')), ['devuelto:sin-trabajo', 'devuelto:sin-trabajo']);
  const broken = world({ engines: () => { throw new Error('registro'); } });
  assert.equal(await createDirectorTakes(broken.deps, Date.now() + 200_000)(0, 'x', 4), undefined);
});

test('weakestScene: nunca el arranque; primero la marcada como floja y luego la nota más baja', () => {
  assert.equal(weakestScene([{ low: true }, { visualPick: { score: 80 } }, { visualPick: { score: 60 } }]), 2);
  assert.equal(weakestScene([{}, { visualPick: { score: 60 } }, { low: true }]), 2);
  assert.equal(weakestScene([{}]), undefined);
});

test('VF_DIRECTOR_AI_TAKES: 2 por defecto, 0 las apaga, máximo 2', () => {
  assert.deepEqual([undefined, '0', '1', '9', 'x'].map((v) => directorTakes({ VF_DIRECTOR_AI_TAKES: v } as NodeJS.ProcessEnv)), [2, 0, 1, 2, 2]);
});
