import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditScript, buildScriptPrompt, buildScriptRepairPrompt, cleanScript } from './script-writer.js';

test('cleanScript conserva signos de apertura', () => {
  const raw = '¿Qué harías si midieras un centímetro? Escalas la pata de la mesa. Una gota de agua parece una roca.';
  const cleaned = cleanScript(raw)!;
  assert.match(cleaned, /^¿Qué harías/);
});

test('auditScript detecta frases repetidas, clichés motivacionales y preguntas sueltas', () => {
  const bad = 'Despierto pequeño. Despierto pequeño. ¿Cómo? Cada minuto es una batalla. La hora de la verdad está cerca.';
  const res = auditScript(bad, 'historia');
  assert.equal(res.ok, false);
  assert.ok(res.issues.includes('contiene frases repetidas'));
  assert.ok(res.issues.length >= 3);

  const good = 'Despierto midiendo un centímetro sobre la alfombra. Una zapatilla cae a milímetros de mí. Corro hacia la pata de la mesa buscando refugio. Al final logro trepar hasta el teléfono para pedir ayuda.';
  assert.equal(auditScript(good, 'historia').ok, true);
});

test('buildScriptPrompt y buildScriptRepairPrompt mantienen las reglas del contrato', () => {
  const p = buildScriptPrompt('vivir 24 horas del tamaño de una hormiga', 'historia', 30);
  assert.match(p.system, /español/);
  assert.match(p.system, /No inventes cifras/);
  assert.match(p.system, /protagonista/);
  const r = buildScriptRepairPrompt('hormiga', 'historia', 'Borrador malo.', ['demasiado corto'], 30);
  assert.match(r.user, /demasiado corto/);
});