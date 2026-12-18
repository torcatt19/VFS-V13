import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldAutoFix, teamReportLines, type InspectionReport } from './teamReport.ts';

const report = (over: Partial<InspectionReport> = {}): InspectionReport => ({
  score: 82, passed: true, issues: [], evidence: { framesChecked: 3 }, usedAi: true, ...over,
});
const failing = report({ score: 52, passed: false, issues: [{ scene: 1, kind: 'black', severity: 'high', fix: 'change_route', detail: 'Escena negra' }] });

test('una linea por agente con su fuente (IA o reglas)', () => {
  const lines = teamReportLines({
    agents: [{ agent: 'director', text: 'Plan de 3 escenas' }, { agent: 'productor', text: 'Productor: reglas (sin cupo)' }, { agent: 'guionista', text: 'ignorado' }],
    agentsRun: { director: 'ai', producer: 'rules' },
  });
  assert.deepEqual(lines, [
    { who: 'Director', source: 'IA', text: 'Plan de 3 escenas' },
    { who: 'Productor', source: 'reglas', text: 'Productor: reglas (sin cupo)' },
  ]);
});

test('sin agentsRun todo se informa como reglas', () => {
  const lines = teamReportLines({ agents: [{ agent: 'director', text: 'x' }] });
  assert.equal(lines[0].source, 'reglas');
});

test('inspeccion aprobada y no aprobada', () => {
  const ok = teamReportLines({ inspection: report() });
  assert.deepEqual(ok, [{ who: 'Inspector', source: 'IA', text: 'Nota 82/100 · aprobado' }]);
  const bad = teamReportLines({ inspection: report({ score: 55.4, passed: false, usedAi: false }) });
  assert.deepEqual(bad, [{ who: 'Inspector', source: 'reglas', text: 'Nota 55/100 · necesita ajustes' }]);
});

test('el personaje aparece solo si hay nota', () => {
  assert.equal(teamReportLines({ character: {} }).length, 0);
  const l = teamReportLines({ character: { note: 'Sin personaje: falta el PNG' } });
  assert.deepEqual(l, [{ who: 'Personaje', source: 'reglas', text: 'Sin personaje: falta el PNG' }]);
});

test('orden: Director, Productor, Inspector, Personaje', () => {
  const l = teamReportLines({ character: { note: 'c' }, inspection: report(), agents: [{ agent: 'productor', text: 'p' }, { agent: 'director', text: 'd' }] });
  assert.deepEqual(l.map((x) => x.who), ['Director', 'Productor', 'Inspector', 'Personaje']);
});

test('shouldAutoFix', () => {
  assert.equal(shouldAutoFix(report(), true, 0, 1), false, 'aprobado no se corrige');
  assert.equal(shouldAutoFix(undefined, true, 0, 1), false, 'sin informe no se corrige');
  assert.equal(shouldAutoFix(failing, true, 0, 1), true);
  assert.equal(shouldAutoFix(failing, false, 0, 1), false, 'casilla apagada');
  assert.equal(shouldAutoFix(failing, true, 1, 1), false, 'ya se uso el reintento');
  assert.equal(shouldAutoFix(report({ passed: false, issues: [] }), true, 0, 1), false, 'sin problemas que corregir');
  assert.equal(shouldAutoFix(report({ passed: false, issues: [{ scene: -1, kind: 'loudness', severity: 'low', fix: 'none', detail: 'x' }] }), true, 0, 1), false, 'solo problemas sin arreglo');
});
