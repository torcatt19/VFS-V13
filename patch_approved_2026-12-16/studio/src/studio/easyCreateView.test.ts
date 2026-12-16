import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_BRAND, bumpVariant, brandToRequestFields, canCreateEasy, easyHeadline, joinSceneTexts, nextStep, parseBrand, qcFlagged, variantsFor } from './easyCreateView.ts';

test('nextStep: espera, acepta, reintenta con ruta más segura o se rinde tras agotar intentos', () => {
  assert.deepEqual(nextStep(null, 1, 3), { kind: 'wait' });
  assert.deepEqual(nextStep({ status: 'processing' }, 1, 3), { kind: 'wait' });
  assert.deepEqual(nextStep({ status: 'completed', qc: { flags: [] } }, 1, 3), { kind: 'done', flagged: false });
  assert.equal(nextStep({ status: 'failed', error: 'boom' }, 1, 3).kind, 'retry');
  assert.equal(nextStep({ status: 'failed', error: 'boom' }, 3, 3).kind, 'giveup');
  assert.equal(nextStep({ status: 'completed', qc: { flags: ['black_frames'] } }, 2, 3).kind, 'retry', 'clip defectuoso → reintento');
  assert.deepEqual(nextStep({ status: 'completed', qc: { flags: ['black_frames'] } }, 3, 3), { kind: 'done', flagged: true }, 'en el último intento se entrega lo que hay');
  assert.equal(nextStep({ status: 'cancelled' }, 1, 3).kind, 'giveup');
  assert.equal(qcFlagged(undefined), false);
});

test('canCreateEasy pide Gateway, texto suficiente sin [corchetes] y una finalidad', () => {
  const t = 'La constancia vence al talento cada semana.';
  assert.equal(canCreateEasy(t, 'viral', false).ok, false);
  assert.equal(canCreateEasy('hola', 'viral', true).ok, false);
  assert.match(canCreateEasy('Tres consejos para [tema] que funcionan.', 'viral', true).reason, /corchetes/);
  assert.match(canCreateEasy(t, null, true).reason, /para qué/);
  assert.equal(canCreateEasy(t, 'viral', true).ok, true);
  assert.equal(canCreateEasy('a'.repeat(2401), 'viral', true).ok, false);
});

test('easyHeadline cuenta lo realmente usado y avisa si salió en un reintento', () => {
  assert.equal(easyHeadline([{ used: 'text' }, { used: 'text' }], 1), 'Hecho con 2 tarjetas animadas con texto.');
  assert.match(easyHeadline([{ used: 'ai' }, { used: 'ai_image' }, { used: 'stock_video' }, { used: 'animation' }, { used: 'text' }], 1), /1 clip de vídeo generado por IA, 1 imagen IA con movimiento, 1 escena real de archivo, 1 animación de palitos, 1 tarjeta animada/);
  assert.match(easyHeadline([{ used: 'text' }], 3), /intento 3/);
  assert.equal(easyHeadline(undefined, 1), 'Vídeo listo.');
});

test('retoque: unir escenas editadas, «otra toma» y variantes que solo valen con el mismo número de escenas', () => {
  assert.equal(joinSceneTexts(['Hola mundo', ' Segunda frase. ', '']), 'Hola mundo. Segunda frase.');
  assert.deepEqual(bumpVariant([], 1, 3), [0, 1, 0]);
  assert.deepEqual(bumpVariant([0, 1, 0], 1, 3), [0, 2, 0]);
  assert.equal(bumpVariant([0, 5, 0], 1, 3)[1], 5, 'tope 5');
  assert.deepEqual(bumpVariant([1, 1], 0, 3), [1, 0, 0], 'si cambió el número de escenas se reinicia');
  assert.equal(variantsFor([0, 0, 0], 3), undefined);
  assert.deepEqual(variantsFor([0, 2, 0], 3), [0, 2, 0]);
  assert.equal(variantsFor([0, 2, 0], 4), undefined);
});

test('marca: se lee con seguridad y solo manda lo que el usuario puso', () => {
  assert.deepEqual(parseBrand(null), EMPTY_BRAND);
  assert.deepEqual(parseBrand('no es json'), EMPTY_BRAND);
  const b = parseBrand(JSON.stringify({ handle: '@ant 1998', cta: 'Sígueme', subtitleStyle: 'cinema', voice: 'masculina', extra: 1 }));
  assert.deepEqual(b, { handle: '@ant1998', cta: 'Sígueme', subtitleStyle: 'cinema', voice: 'masculina' });
  assert.equal(parseBrand(JSON.stringify({ subtitleStyle: 'x', voice: 'y' })).subtitleStyle, 'auto');
  assert.deepEqual(brandToRequestFields(EMPTY_BRAND), { subtitleStyle: 'auto', voice: 'auto' });
  assert.equal(brandToRequestFields(b).handle, '@ant1998');
});
