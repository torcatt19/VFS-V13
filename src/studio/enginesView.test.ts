import test from 'node:test';
import assert from 'node:assert/strict';
import { pollingSettled, allTerminal, compareGate, groupCounts, qcSummary, toggleSelection, whyNotComparable, MAX_COMPARE } from './enginesView.ts';
import type { EngineCatalogItem, EngineState } from './enginesClient.ts';

function eng(id: string, state: EngineState, over: Partial<EngineCatalogItem['status']> = {}): EngineCatalogItem {
  const group = state === 'researched' ? 'investigados' : state === 'ready_to_connect' || state === 'configured' ? 'preparados_para_conectar' : 'conectados_y_probados';
  return {
    id, name: id.toUpperCase(), vendor: 'x', availability: ['open_source'], kinds: ['t2v'], specialties: [], tier: 'B',
    maxDuration: '5s', resolution: '720p', license: 'MIT', commercialUse: 'yes', freeAccess: '', cost: '',
    status: { id, name: id.toUpperCase(), state, group, missing: [], reason: '', paid: false, ...over },
  };
}

test('groupCounts cuenta los tres grupos', () => {
  const c = groupCounts([eng('a', 'configured'), eng('b', 'researched'), eng('c', 'researched'), eng('d', 'verified_generation')]);
  assert.deepEqual(c, { conectados_y_probados: 1, preparados_para_conectar: 1, investigados: 2 });
});

test('toggleSelection respeta el maximo y permite quitar', () => {
  let s: string[] = [];
  for (const id of ['a', 'b', 'c', 'd', 'e']) s = toggleSelection(s, id);
  assert.equal(s.length, MAX_COMPARE);
  assert.deepEqual(toggleSelection(s, 'a'), ['b', 'c', 'd']);
});

test('compareGate bloquea motores no conectados y explica que falta', () => {
  const list = [eng('a', 'configured'), eng('b', 'ready_to_connect', { missing: ['COMFYUI_URL'] }), eng('c', 'researched')];
  const g = compareGate(['a', 'b'], list, 'un gato corriendo');
  assert.equal(g.ok, false);
  assert.match(g.reason!, /COMFYUI_URL/);
  assert.match(whyNotComparable(list[2])!, /sin adaptador|todavía no hay adaptador/i);
});

test('compareGate exige 2 motores, prompt valido y avisa de los de pago', () => {
  const list = [eng('a', 'configured'), eng('b', 'connected_no_video', { paid: true })];
  assert.equal(compareGate(['a'], list, 'prompt valido').ok, false);
  assert.equal(compareGate(['a', 'b'], list, 'ab').ok, false);
  const ok = compareGate(['a', 'b'], list, 'prompt valido');
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.paidEngines, ['B']);
});

test('allTerminal y qcSummary no sobrevaloran el QC', () => {
  assert.equal(allTerminal([]), false);
  assert.equal(allTerminal([{ status: 'completed' }, { status: 'running' }]), false);
  assert.equal(allTerminal([{ status: 'completed' }, { status: 'failed' }]), true);
  assert.match(qcSummary({ ok: true, flags: [] }), /no prueba/);
  assert.match(qcSummary({ ok: false, flags: ['static', 'mostly_black'] }), /congelado, casi todo negro/);
  assert.equal(qcSummary({ alerts: [] }), 'QC no disponible');
  assert.equal(qcSummary(undefined), 'QC no disponible');
});

test('pollingSettled espera al QC tras el estado final, con tope', () => {
  const sinQc = [{ status: 'completed', qc: { ok: true, flags: [] } }, { status: 'completed' }];
  assert.equal(pollingSettled([{ status: 'running' }], 0), false);
  assert.equal(pollingSettled(sinQc, 0), false);
  assert.equal(pollingSettled(sinQc, 4), true);
  assert.equal(pollingSettled([{ status: 'completed', qc: { flags: [] } }, { status: 'failed' }], 0), true);
});
