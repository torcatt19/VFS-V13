import test from 'node:test';
import assert from 'node:assert/strict';
import { applyInspectionFixes, derivePlanFromMedia, effectiveCaps } from './targeted-fix.js';
import type { DirectorPlanV2 } from './director-agent.js';
import type { InspectionIssue } from './inspector-agent.js';

const scene = (over: Record<string, unknown> = {}) => ({ route: 'ai_image', visualPrompt: 'un plano', stockQuery: 'ahorro', motion: 'zoom_in', transition: 'fade', characterBeat: 'enter', why: '', ...over });
const plan = (n = 3, over: Record<string, unknown> = {}): DirectorPlanV2 => ({ scenes: Array.from({ length: n }, () => scene(over)) as never, style: 's', hookTreatment: 'h', pacing: 'balanced', source: 'ai' });
const issue = (over: Partial<InspectionIssue>): InspectionIssue => ({ scene: 0, kind: 'artifact', severity: 'high', fix: 'change_route', detail: 'd', ...over });
const ALL = { aiVideo: true, aiImage: true, stock: true };

test('change_route: ai_image baja a stock si hay stock', () => {
  const out = applyInspectionFixes(plan(), [issue({ scene: 1 })], ALL);
  assert.equal(out.scenes[1].route, 'stock');
  assert.equal(out.scenes[0].route, 'ai_image');
});
test('change_route: salta rutas no permitidas y se queda en text al final', () => {
  assert.equal(applyInspectionFixes(plan(), [issue({})], { ...ALL, stock: false }).scenes[0].route, 'text');
  assert.equal(applyInspectionFixes(plan(1, { route: 'text' }), [issue({})], ALL).scenes[0].route, 'text');
  assert.equal(applyInspectionFixes(plan(1, { route: 'ai' }), [issue({})], ALL).scenes[0].route, 'ai_image');
});
test('move_character -> none', () => {
  assert.equal(applyInspectionFixes(plan(), [issue({ scene: 2, fix: 'move_character' })], ALL).scenes[2].characterBeat, 'none');
});
test('bump_variant suma 1 con tope 5, usando la variante actual si el plan no la trae', () => {
  const p = applyInspectionFixes(plan(), [issue({ scene: 0, fix: 'bump_variant' }), issue({ scene: 1, fix: 'bump_variant' })], ALL, [2, 5, 0]);
  assert.equal(p.scenes[0].variant, 3);
  assert.equal(p.scenes[1].variant, 5);
});
test('new_prompt: añade la pista una sola vez y sube la variante, sin LLM', () => {
  const once = applyInspectionFixes(plan(), [issue({ fix: 'new_prompt' })], ALL);
  assert.match(once.scenes[0].visualPrompt, /otra composición, encuadre distinto/);
  assert.equal(once.scenes[0].variant, 1);
  const twice = applyInspectionFixes(once, [issue({ fix: 'new_prompt' })], ALL);
  assert.equal(twice.scenes[0].visualPrompt.match(/encuadre distinto/g)?.length, 1);
  assert.ok(twice.scenes[0].visualPrompt.length <= 400);
});
test('escena inexistente, -1 y fix none se ignoran; no muta el original', () => {
  const p = plan();
  const snap = JSON.stringify(p);
  const out = applyInspectionFixes(p, [issue({ scene: 9 }), issue({ scene: -1 }), issue({ scene: 0, fix: 'none' })], ALL);
  assert.deepEqual(out, p);
  assert.equal(JSON.stringify(p), snap);
});
test('effectiveCaps respeta la estrategia del intento', () => {
  assert.deepEqual(effectiveCaps({ aiVideo: true, aiImage: true, stock: true }, 3), { aiVideo: false, aiImage: false, stock: false });
});
test('derivePlanFromMedia convierte sceneMedia en plan editable', () => {
  const p = derivePlanFromMedia([{ kind: 'ai_image', prompt: 'x', variant: 2 }, { kind: 'stock', query: 'q' }, null] as never);
  assert.equal(p.scenes.length, 3);
  assert.equal(p.scenes[0].route, 'ai_image');
  assert.equal(p.scenes[0].visualPrompt, 'x');
  assert.equal(p.scenes[1].stockQuery, 'q');
  assert.equal(p.scenes[2].route, 'auto');
});

test('change_route a stock sin stockQuery usa visualPrompt (máx 80)', () => {
  const out = applyInspectionFixes(plan(1, { stockQuery: '', visualPrompt: 'x'.repeat(200) }), [issue({})], ALL);
  assert.equal(out.scenes[0].route, 'stock');
  assert.equal(out.scenes[0].stockQuery, 'x'.repeat(80));
  const keep = applyInspectionFixes(plan(1, { stockQuery: 'ahorro' }), [issue({})], ALL);
  assert.equal(keep.scenes[0].stockQuery, 'ahorro');
});
