import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBrief, addScene, briefReady, briefSummary, editScene, parseStoredBrief, removeScene, tooShort, type VideoBrief } from './videoBrief.ts';
import { parseBriefDraft } from './directorMode.ts';

const brief: VideoBrief = {
  title: 'El faro', purpose: 'historia', platform: 'vertical', voice: 'masculina', withMusic: false, cta: 'Sígueme', direction: 'Misterio', notes: [], source: 'ia',
  scenes: [{ say: 'Nadie sube al faro de noche.', show: 'un faro', queries: ['lighthouse'], prompt: 'a lighthouse', source: 'real' }, { say: '¿Tú subirías?', show: '', source: 'auto' }],
};

test('petición: lo pedido manda sobre los ajustes guardados y lo no mencionado no se toca', () => {
  const r = applyBrief({ text: 'x', purpose: 'historia', platform: 'horizontal', subtitleStyle: 'cinema', cta: 'Otra', sceneOverrides: [null], studio: { voiceId: 'es-MX-DaliaNeural', musicVolume: 0.2, direction: 'Azul' } } as never, brief) as Record<string, any>;
  assert.equal(r.text, 'Nadie sube al faro de noche. ¿Tú subirías?');
  assert.deepEqual([r.voice, r.cta, r.withMusic, 'withVoice' in r, r.subtitleStyle, r.platform, r.sceneOverrides], ['masculina', 'Sígueme', false, false, 'cinema', 'horizontal', undefined]);
  assert.deepEqual(r.studio, { musicVolume: 0.2, direction: 'Misterio. Azul' });
  assert.equal(r.briefScenes.length, 2);
});

test('editar: cambiar lo que se ve descarta la traducción anterior; cambiar la frase, no', () => {
  assert.deepEqual(editScene(brief, 0, { say: 'Otra.' }).scenes[0].queries, ['lighthouse']);
  const s = editScene(brief, 0, { show: 'una barca' }).scenes[0];
  assert.deepEqual([s.show, s.queries, s.prompt], ['una barca', undefined, undefined]);
  assert.equal(removeScene(addScene(brief), 0).scenes.length, 2);
  assert.deepEqual([tooShort(editScene(brief, 0, { say: 'Uno.' }), 0), tooShort(editScene(brief, 0, { say: 'Nadie lo notó.' }), 0)], [true, false]);
  const warned = { ...brief, notes: ['Esto no estaba en tus instrucciones: «de noche». Quítalo si no es verdad.'] };
  assert.equal(editScene(warned, 1, { say: 'Hola.' }).notes.length, 1);
  assert.equal(editScene(warned, 0, { say: 'Nadie sube.' }).notes.length, 0);
  assert.equal(briefReady({ ...brief, scenes: [{ say: 'Corto', show: 'x', source: 'auto' }] }), false);
  assert.match(briefSummary(brief).join(' | '), /2 escenas.*Vertical.*Voz masculina.*Sin música/);
});

test('borrador guardado: se recupera entero, y uno roto no rompe la pantalla', () => {
  assert.deepEqual(parseBriefDraft(JSON.stringify({ kind: 'brief', text: 'a', brief })), { kind: 'brief', text: 'a', brief });
  assert.deepEqual(parseBriefDraft('{"kind":"brief","text":"a","brief":{"scenes":[{}]}}'), { kind: 'brief', text: 'a' });
  assert.equal(parseStoredBrief({ scenes: [{ say: 'a', show: 'b', source: 'raro' }] }), null);
});
