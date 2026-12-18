import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBrief } from './director.js';
import { parseSharedPrefFields } from '../../routes/director.js';

const TEXT = 'La constancia vence al talento cada semana. Publica una idea clara, no diez confusas. Hoy es el día: publica tu primer vídeo.';
const ALL = { aiVideo: true, aiImage: true, stock: true };

test('buildBrief: finishPreset social_pro llega al cuerpo de produce-local solo en 9:16; sin él, el cuerpo no cambia', () => {
  const plain = buildBrief({ text: TEXT, purpose: 'viral' }, ALL, 1);
  assert.ok(!('finishPreset' in plain.body));
  const pro = buildBrief({ text: TEXT, purpose: 'viral', finishPreset: 'social_pro' }, ALL, 1);
  assert.equal(pro.body.finishPreset, 'social_pro');
  assert.deepEqual({ ...pro.body, finishPreset: undefined }, { ...plain.body, finishPreset: undefined });
  const wide = buildBrief({ text: TEXT, purpose: 'viral', platform: 'horizontal', finishPreset: 'social_pro' }, ALL, 1);
  assert.equal(wide.aspectRatio, '16:9');
  assert.ok(!('finishPreset' in wide.body), 'el acabado social es solo vertical');
});

test('parseSharedPrefFields: finishPreset solo acepta social_pro', () => {
  assert.deepEqual(parseSharedPrefFields({ finishPreset: 'social_pro' }), { finishPreset: 'social_pro' });
  assert.deepEqual(parseSharedPrefFields({ finishPreset: 'otro' }), {});
  assert.deepEqual(parseSharedPrefFields({ finishPreset: true }), {});
});
