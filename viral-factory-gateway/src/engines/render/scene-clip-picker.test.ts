import test from 'node:test';
import assert from 'node:assert/strict';
import type { UnifiedMediaItem } from '../media/router.js';
import { pickSceneClips } from './scene-clip-picker.js';
import type { PickCandidate, VisualPick } from './visual-picker.js';

const clip = (id: string, title: string, type: 'video' | 'photo' = 'video') => ({ id, type, title, source: 'pexels', width: 1080, height: 1920, duration: 8, previewUrl: `https://x.test/${id}.jpg`, downloadUrl: `https://x.test/${id}`, proxyUrl: '', author: 'a', license: 'l' }) as unknown as UnifiedMediaItem;
const looker = (choose: (c: PickCandidate[]) => string | null | undefined) => async (_n: string, c: PickCandidate[]): Promise<VisualPick | null> => {
  const id = choose(c);
  return id === undefined ? null : { id, score: id ? 80 : 0, reason: 'r', checked: c.map((x) => x.id) };
};
const base = { aspect: '9:16' as const, social: true };

test('rechaza el primer clip, acepta el de la segunda búsqueda y no vuelve a enseñar lo rechazado', async () => {
  const shown: string[][] = [];
  const by: Record<string, UnifiedMediaItem[]> = { 'dog water': [clip('dog', 'Dog drinking water')], 'glass water': [clip('dog', 'Dog drinking water'), clip('glass', 'Person glass water')] };
  const [r] = await pickSceneClips({ ...base, search: async (q, t) => (t === 'video' ? by[q] : []), look: looker((c) => { shown.push(c.map((x) => x.id)); return c.some((x) => x.id === 'glass') ? 'glass' : null; }) }, [{ narration: 'Bebe un vaso de agua', queries: ['dog water', 'glass water'] }]);
  assert.equal(r.item?.id, 'glass');
  assert.deepEqual(r.visualPick, { score: 80, reason: 'r', query: 'glass water' });
  assert.deepEqual(shown, [['dog'], ['glass']]);
});

test('si ningún vídeo sirve mira fotos; si nada sirve, usa lo mejor y lo marca', async () => {
  const search = async (_q: string, t: 'video' | 'photo') => [clip(`${t}1`, 'Coffee cup morning', t)];
  const photo = await pickSceneClips({ ...base, search, look: looker((c) => (c[0].id === 'photo1' ? 'photo1' : null)) }, [{ narration: 'Café', queries: ['coffee morning'] }]);
  assert.equal(photo[0].item?.id, 'photo1');
  const none = await pickSceneClips({ ...base, search, look: looker(() => null) }, [{ narration: 'Café', queries: ['coffee morning'] }]);
  assert.equal(none[0].item?.id, 'video1');
  assert.equal(none[0].low, true);
});

test('sin repetir clip entre escenas en paralelo, aunque la visión elija el mismo', async () => {
  const pool = ['a', 'b', 'c', 'd'].map((x) => clip(x, `Coffee ${x}`));
  const r = await pickSceneClips({ ...base, search: async (_q, t) => (t === 'video' ? pool : []), look: looker(() => 'a') }, Array.from({ length: 3 }, () => ({ narration: 'Café', queries: ['coffee'] })));
  assert.equal(new Set(r.map((x) => x.item?.id)).size, 3);
});

test('sin acabado para redes: 0 miradas y el orden de la búsqueda; la lista prohibida se aplica igual', async () => {
  let looks = 0;
  const r = await pickSceneClips({ ...base, social: false, search: async (_q, t) => (t === 'video' ? [clip('p', 'La falsa plandemia'), clip('bird', 'Bird'), clip('cafe', 'Coffee')] : []), look: looker(() => { looks++; return 'cafe'; }) }, [{ narration: 'Café', queries: ['coffee'] }]);
  assert.equal(r[0].item?.id, 'bird');
  assert.equal(looks, 0);
});

test('visión sin respuesta: tras 2 fallos deja de preguntar; búsqueda caída o vacía no rompe el resto', async () => {
  let looks = 0;
  const scenes = Array.from({ length: 8 }, (_, i) => ({ narration: `Café ${i}`, queries: [i === 3 ? 'vacia' : `coffee ${i}`] }));
  const r = await pickSceneClips({ ...base, search: async (q, t) => { if (q === 'vacia') throw new Error('red'); return t === 'video' ? [clip(q, 'Coffee cup')] : []; }, look: looker(() => { looks++; return undefined; }) }, scenes);
  assert.ok(looks <= 4, `como mucho las que ya estaban en marcha (${looks})`);
  assert.equal(r[3].item, undefined);
  assert.equal(r.filter((x) => x.item).length, 7);
});
