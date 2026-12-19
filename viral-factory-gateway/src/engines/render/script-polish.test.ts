import test from 'node:test';
import assert from 'node:assert/strict';
import { META_RESIDUE, polishScript } from './script-polish.js';
import { isDirective, splitSentences } from './text-intent.js';
import type { AgentLlm } from '../agents/types.js';

const meta = { provider: 'fake', model: 'm', ms: 1, repaired: false };
function fakeLlm(raw: unknown | null, calls: { n: number } = { n: 0 }): AgentLlm {
  return {
    available: () => true,
    vision: () => false,
    async json<T>(p: { validate: (r: unknown) => T | null }) {
      calls.n++;
      if (raw === null) return null;
      const data = p.validate(raw);
      return data === null ? null : { data, meta };
    },
  };
}

const OWNER = 'Mostrar un amanecer sobre el mar con primeros planos. Explicar por qué el agua calma la mente. Narración en español, utilizar imágenes de olas y datos sorprendentes.';
const GOOD = 'El mar al amanecer tiene un truco secreto. Su ruido baja el ritmo de tu mente. Por eso cuesta tanto irse de la orilla. Guarda este vídeo y vuelve cuando lo necesites.';

test('META_RESIDUE: una frase normal pasa; la del dueño se detecta', () => {
  assert.equal(META_RESIDUE.test('El agua de este lago es tan clara que parece un espejo.'), false);
  assert.equal(META_RESIDUE.test('Muestra datos sorprendentes con primeros planos.'), true);
  for (const s of ['Mostrar un amanecer', 'Explicar por qué sube el mar', 'Narración en español', 'utilizar imágenes de olas', 'con voz en off', 'añade subtítulos grandes', 'un plano general del puerto', 'transiciones rápidas', 'usa b-roll de la ciudad', 'encuadre vertical', 'la cámara lenta', 'Escena 3: el puerto', 'Escena uno: amanecer', 'Escena primera, el mar', 'Escena: el puerto', 'Escena 1 - olas', 'En esta escena vemos el mar', 'Narrador en español, tono cálido', 'con un narrador joven']) {
    assert.equal(META_RESIDUE.test(s), true, s);
  }
  for (const s of ['Toma tu tiempo y respira.', 'El terreno es plano y largo.', 'Una muestra de agua bastó.', 'La transición energética ya empezó.', 'Primera escena de la vida de un buzo.', 'Esta es una escena larga mientras el narrador sigue explicando la idea con calma.']) {
    assert.equal(META_RESIDUE.test(s), false, s);
  }
});

test('guion limpio: pasa sin cambios y sin llamar a la IA', async () => {
  const calls = { n: 0 };
  const r = await polishScript(fakeLlm({ narration: 'x' }, calls), GOOD, {});
  assert.equal(r.source, 'clean');
  assert.equal(r.changed, false);
  assert.equal(r.narration, GOOD);
  assert.deepEqual(r.removed, []);
  assert.equal(r.blocked, undefined);
  assert.equal(calls.n, 0);
});

test('muestra del dueño con IA: sale narración sin directivas', async () => {
  const r = await polishScript(fakeLlm({ narration: GOOD }), OWNER, { targetSec: 30, purpose: 'viral' });
  assert.equal(r.source, 'ai');
  assert.equal(r.changed, true);
  assert.equal(r.blocked, undefined);
  assert.ok(r.removed.length >= 2);
  for (const s of splitSentences(r.narration)) {
    assert.equal(isDirective(s), false, s);
    assert.equal(META_RESIDUE.test(s), false, s);
  }
});

test('la IA devuelve meta -> se rechaza y cae a reglas; sin frases útiles queda bloqueado', async () => {
  const r = await polishScript(fakeLlm({ narration: 'Mostrar un amanecer con planos cerrados. Narración en español con subtítulos.' }), OWNER, {});
  assert.equal(r.source, 'rules');
  assert.ok(r.blocked);
  assert.match(r.blocked!, /Mostrar un amanecer/);
  assert.equal(r.narration, '');
});

test('sin IA: reglas conservan solo las frases habladas (>= 2 frases)', async () => {
  const raw = `Mostrar un amanecer con primeros planos. ${GOOD} Narración en español.`;
  const r = await polishScript(null, raw, {});
  assert.equal(r.source, 'rules');
  assert.equal(r.changed, true);
  assert.equal(r.narration, GOOD);
  assert.equal(r.blocked, undefined);
  assert.ok(r.removed.some((x) => /Mostrar un amanecer/.test(x)));
  assert.ok(r.removed.some((x) => /Narración en español/.test(x)));
});

test('sin IA y solo instrucciones: bloqueado con mensaje en español y frases a quitar', async () => {
  const r = await polishScript(null, OWNER, {});
  assert.ok(r.blocked);
  assert.equal(r.narration, '');
  assert.match(r.blocked!, /instrucciones|narraci[oó]n/i);
  assert.ok(r.removed.length >= 2);
});

test('IA que falla (null) cae a reglas', async () => {
  const r = await polishScript(fakeLlm(null), `${GOOD} Explicar por qué.`, {});
  assert.equal(r.source, 'rules');
  assert.equal(r.narration, GOOD);
});

test("modo 'off': no reescribe; si queda meta, bloquea; limpio pasa igual", async () => {
  const calls = { n: 0 };
  const bad = await polishScript(fakeLlm({ narration: GOOD }, calls), `${GOOD} Narración en español.`, { mode: 'off' });
  assert.ok(bad.blocked);
  assert.equal(calls.n, 0);
  const ok = await polishScript(fakeLlm({ narration: 'x' }, calls), GOOD, { mode: 'off' });
  assert.equal(ok.source, 'clean');
  assert.equal(ok.narration, GOOD);
});

test('instrucciones puras con IA: la IA escribe el guion', async () => {
  const r = await polishScript(fakeLlm({ narration: GOOD }), 'Hazme un vídeo de 30 segundos sobre el mar al amanecer, con música épica.', {});
  assert.equal(r.source, 'ai');
  assert.equal(r.narration, GOOD);
});

test('escenas deletreadas: «Escena uno… Escena dos…» se bloquea sin IA y se reescribe con IA', async () => {
  const raw = 'Escena uno: amanecer. Escena dos: olas.';
  assert.ok((await polishScript(null, raw, {})).blocked);
  const r = await polishScript(fakeLlm({ narration: GOOD }), raw, {});
  assert.equal(r.source, 'ai');
});

test('la IA no puede tirar contenido: si devuelve mucho menos de lo que la persona escribió, se usan las frases originales', async () => {
  const ideas = 'El café de la mañana no te despierta como crees. Tu cuerpo ya produce cortisol al levantarte. Espera noventa minutos y sal a caminar al sol. Bebe primero un vaso grande de agua. Hazlo una semana y notarás la energía toda la tarde.';
  const short = await polishScript(fakeLlm({ narration: '¿Sabes por qué el café no te despierta? Tu cuerpo ya está listo.' }), `${ideas} Narración en español.`, { targetSec: 30 });
  assert.equal(short.source, 'rules');
  assert.equal(short.narration, ideas);
  const full = await polishScript(fakeLlm({ narration: ideas }), `${ideas} Narración en español.`, { targetSec: 30 });
  assert.equal(full.source, 'ai');
});

test('social: pide gancho, giro y cierre sin inventar; sin social, las instrucciones de siempre', async () => {
  const asked: string[] = [];
  const llm = { available: () => true, vision: () => false, async json(p: { system: string }) { asked.push(p.system); return null; } } as unknown as AgentLlm;
  await polishScript(llm, `${GOOD} Narración en español.`, { social: true });
  await polishScript(llm, `${GOOD} Narración en español.`);
  assert.match(asked[0], /giro/);
  assert.match(asked[0], /solo con las ideas que el borrador ya contiene/);
  assert.doesNotMatch(asked[0], /contenido real/);
  assert.doesNotMatch(asked[1], /giro/);
  assert.match(asked[1], /8 a 14 palabras/);
});
