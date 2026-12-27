import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCaption, rulesPost, writePost } from './publish-meta.js';
import type { AgentLlm } from './types.js';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';
import { setAgentLlmForTests } from './agent-runtime.js';

const SCRIPT = 'Hace 300 años, alguien comenzó a observar la Tierra desde el espacio. Nadie lo notó. Solo una extraña estructura flotando en la oscuridad. Y entonces dejó una señal desde la cara oculta de la Luna.';
const fake = (data: unknown): AgentLlm & { calls: number } => { const l = { calls: 0, available: () => true, vision: () => false, async json<T>(p: { validate: (r: unknown) => T | null }) { l.calls++; const d = p.validate(data); return d === null ? null : { data: d, meta: { provider: 'f', model: 'm', ms: 1, repaired: false } }; } }; return l; };

test('con IA: gancho, pregunta, aviso de ficción, frase para compartir y hashtags del tema, listo para pegar', async () => {
  const p = await writePost(fake({ hook: 'Llevaba 300 años mirándonos y nadie se dio cuenta 👁️', question: '¿Qué crees que había en la cara oculta de la Luna?', shareLine: 'Mándaselo a quien cree que estamos solos.', hashtags: ['espacio', '#misterio', 'Luna', 'extraterrestres', 'universo', 'shorts'], fiction: true }), { script: SCRIPT });
  assert.equal(p.source, 'ia');
  assert.ok(p.caption.startsWith('Llevaba 300 años'));
  assert.match(p.caption, /¿Qué crees que había/);
  assert.match(p.caption, /Relato de ficción creado con IA/);
  assert.match(p.caption, /#espacio #misterio #luna/);
});

test('sin IA o con respuesta inválida: texto por reglas, nunca vacío, con ficción si suena a relato', async () => {
  const p = await writePost(fake({ hook: 'x' }), { script: SCRIPT });
  assert.equal(p.source, 'reglas');
  assert.ok(p.hook.startsWith('Hace 300 años'));
  assert.equal(p.fiction, true);
  assert.ok(p.hashtags.length >= 3 && p.hashtags.every((h) => /^#[a-z0-9ñ]+$/.test(h)), p.hashtags.join(' '));
  assert.equal(rulesPost('Ahorra un diez por ciento de cada sueldo y págate primero a ti.', 'educar').fiction, false);
  assert.doesNotMatch(formatCaption({ ...p, fiction: false }), /ficción/);
});

test('ruta: guarda el texto en el vídeo y no vuelve a pedirlo; vídeos ajenos o sin terminar no', async () => {
  const llm = fake({ hook: 'Llevaba 300 años mirándonos', question: '¿Qué crees que era?', shareLine: 'Mándaselo a alguien.', hashtags: ['espacio', 'misterio', 'luna'], fiction: true });
  setAgentLlmForTests(llm);
  const { app, ctx } = await buildGatewayApp(loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: 'vf_pub_tok:pro:10,vf_otro_tok:pro:10' }));
  const H = { authorization: 'Bearer vf_pub_tok', 'content-type': 'application/json' };
  try {
    const lic = ctx.auth.authenticateBearer('Bearer vf_pub_tok')!.licenseId;
    const job = ctx.jobStore.create({ engine: 'render', kind: 'composition_export', provider: 'ffmpeg_local', licenseId: lic } as never);
    ctx.jobStore.update(job.id, { status: 'completed', result: { timeline: { scenes: SCRIPT.split('. ').map((narration) => ({ narration })) } } });
    const a = await app.inject({ method: 'POST', url: `/v1/agents/publish/${job.id}`, headers: H, payload: {} });
    assert.equal(a.statusCode, 200, a.body);
    assert.match(a.json().publish.caption, /Relato de ficción/);
    const b = await app.inject({ method: 'POST', url: `/v1/agents/publish/${job.id}`, headers: H, payload: {} });
    assert.equal(b.json().cached, true);
    assert.equal(llm.calls, 1);
    const other = await app.inject({ method: 'POST', url: `/v1/agents/publish/${job.id}`, headers: { ...H, authorization: 'Bearer vf_otro_tok' }, payload: {} });
    assert.equal(other.statusCode, 404);
    const pending = ctx.jobStore.create({ engine: 'render', kind: 'composition_export', provider: 'ffmpeg_local', licenseId: lic } as never);
    assert.equal((await app.inject({ method: 'POST', url: `/v1/agents/publish/${pending.id}`, headers: H, payload: {} })).statusCode, 409);
  } finally { setAgentLlmForTests(null); await app.close(); }
});

test('las ideas del dueño siguen igual: título, descripción con gancho y CTA, hashtags y nota del Inspector', async () => {
  const { buildPublishSuggestion } = await import('./publish-meta.js');
  const s = buildPublishSuggestion({ conceptTitle: 'El observador', ctaText: 'Síguenos', scenes: [{ text: 'Hace 300 años alguien nos observaba.' }], characterName: 'Valeria', score: 82, passed: true });
  assert.equal(s.title, 'El observador');
  assert.equal(s.description, 'Hace 300 años alguien nos observaba. Con Valeria. Síguenos');
  assert.deepEqual(s.hashtags, ['#shorts', '#viral', '#valeria']);
  assert.equal(s.basedOnInspectionScore, 82);
  assert.equal(s.passed, true);
});

test('sin IA: los hashtags no son verbos sueltos y una historia inventada lleva el aviso de ficción', () => {
  const p = rulesPost('Aquella noche el pueblo entero escuchó tres golpes. Atrévete a descubrir quién llamaba. De repente la niña desapareció y la puerta quedó abierta. El pueblo nunca volvió a dormir.', 'viral');
  assert.equal(p.fiction, true);
  for (const bad of ['#atrevete', '#descubrir', '#escucho', '#llamaba', '#desaparecio']) assert.ok(!p.hashtags.includes(bad), p.hashtags.join(' '));
  assert.ok(p.hashtags.includes('#pueblo'), p.hashtags.join(' '));
});

test('sin IA, caso real: el relato del observador espacial es ficción y sus hashtags son sustantivos del tema', () => {
  const p = rulesPost(fs.readFileSync('C:/Users/LIDER2/AppData/Local/Temp/claude/s/526015241969/scratchpad/guion_espacio.txt', 'utf8'), 'viral');
  assert.equal(p.fiction, true);
  assert.ok(['#estructura', '#tierra', '#imagenes', '#planeta', '#espacio', '#senal', '#luna'].some((t) => p.hashtags.includes(t)), p.hashtags.join(' '));
  for (const t of p.hashtags) assert.doesNotMatch(t, /(?:ar|er|ir|aron|ieron|aba|ando|iendo)$/, p.hashtags.join(' '));
});

test('sin IA: un vídeo educativo real sobre el espacio no se marca como ficción', () => {
  const p = rulesPost('La Estación Espacial Internacional orbita la Tierra a unos 400 kilómetros de altura. Da dieciséis vueltas al planeta cada día. Los astronautas duermen sujetos a la pared para no flotar. Su estructura mide lo mismo que un campo de fútbol.', 'educar');
  assert.equal(p.fiction, false, p.hashtags.join(' '));
});

test('sin IA: una noticia real no es ficción, la pregunta encaja con un vídeo educativo y no salen hashtags vacíos', () => {
  assert.equal(rulesPost('Los científicos detectaron una señal de radio desde una galaxia a 5.000 millones de años luz.', 'viral').fiction, false);
  const edu = rulesPost('El Sol tarda ocho minutos en llegar a la Tierra. Su luz viaja a trescientos mil kilómetros por segundo.', 'educar');
  assert.doesNotMatch(edu.question, /qué crees que pasó/);
  const viral = rulesPost('Hace 300 años alguien comenzó a observar la Tierra. Siempre en la misma posición. Muestra una señal desde la cara oculta de la Luna. Millones de luces y la Luna.', 'viral');
  for (const bad of ['#alguien', '#siempre', '#muestra', '#millones']) assert.ok(!viral.hashtags.includes(bad), viral.hashtags.join(' '));
  assert.ok(viral.hashtags.includes('#luna'), viral.hashtags.join(' '));
});
