import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPolished, undoPolish, isScriptInstructionsError, AI_DURATIONS, DRAFT_CHOICE, isUsableImageRef, autoChoice, buildChoices, canSubmit, clampDuration, clampSplit, emptyAdvice, jobSettled, originLabel, resolveChoice } from './createVideoView.ts';
import { DEFAULT_SCRIPT_PREFS, SCRIPT_TEMPLATES, parseScriptPrefs, placeholderCount, buildSceneMedia, countSources, describeSceneReport, emptyEdit, applyImportedClips, resizeEdits, sceneWarnings, scriptOriginLabel, SCRIPT_LIMITS, SCRIPT_ORIGIN_LABEL, canSubmitScript, estimateScript } from './createVideoView.ts';
import type { EngineRecommendation } from './enginesClient.ts';

const rec = (id: string, over: Partial<EngineRecommendation> = {}): EngineRecommendation => ({
  engineId: id, name: id.toUpperCase(), score: 10, state: 'configured', route: { via: 'comfyui', paid: false, model: `m-${id}` }, reasons: ['gratis'], warnings: [], ...over,
});

test('buildChoices descarta vias de pago y sin modelo; la animacion sin IA solo con imagen y FFmpeg', () => {
  const recs = [rec('a'), rec('b', { route: { via: 'fal', paid: true, model: 'x' } }), rec('c', { route: undefined }), rec('d', { route: { via: 'comfyui', paid: false } })];
  assert.deepEqual(buildChoices(recs, true, 'i2v').map((x) => x.key), ['ai:a', DRAFT_CHOICE.key]);
  assert.deepEqual(buildChoices(recs, true, 't2v').map((x) => x.key), ['ai:a']);
  assert.deepEqual(buildChoices(recs, false, 'i2v').map((x) => x.key), ['ai:a']);
  assert.deepEqual(buildChoices([], false), []);
  assert.equal(buildChoices([rec('w', { name: 'Wan 2.2 (T2V-A14B / I2V-A14B)' })], false)[0].label, 'Wan 2.2');
});

test('el modo automatico nunca elige el borrador sin IA', () => {
  const onlyDraft = buildChoices([], true, 'i2v');
  assert.equal(autoChoice(onlyDraft), undefined);
  assert.equal(resolveChoice(onlyDraft, 'auto'), undefined);
  assert.equal(resolveChoice(onlyDraft, DRAFT_CHOICE.key)?.type, 'draft');
  const withAi = buildChoices([rec('a')], true, 'i2v');
  assert.equal(autoChoice(withAi)?.engineId, 'a');
});

test('la duracion se ajusta a las que admite el motor elegido', () => {
  assert.equal(clampDuration(DRAFT_CHOICE, 12), 12);
  assert.equal(clampDuration(buildChoices([rec('a')], false)[0], 12), 8);
  assert.equal(clampDuration(undefined, 6), AI_DURATIONS.includes(6) ? 6 : 5);
});

test('canSubmit exige motor, prompt y, para imagen, una URL https', () => {
  const ch = buildChoices([rec('a')], false)[0];
  assert.equal(canSubmit('hola', 't2v', '', undefined).ok, false);
  assert.equal(canSubmit('ab', 't2v', '', ch).ok, false);
  assert.equal(canSubmit('un zorro en la nieve', 't2v', '', ch).ok, true);
  assert.equal(canSubmit('un zorro en la nieve', 'i2v', 'http://x/a.png', ch).ok, false);
  assert.equal(canSubmit('un zorro en la nieve', 'i2v', 'https://x/a.png', ch).ok, true);
  assert.equal(canSubmit('un zorro en la nieve', 'i2v', '/v1/media/uploads/img_1.png', ch).ok, true);
  assert.equal(isUsableImageRef('/v1/media/uploads/../../etc/passwd'), false);
  assert.equal(isUsableImageRef('file:///etc/passwd'), false);
});

test('originLabel distingue IA de borrador', () => {
  assert.match(originLabel(buildChoices([rec('a')], false)[0]), /Generado por IA · A · motor aún sin verificar/);
  assert.doesNotMatch(originLabel(buildChoices([rec('v', { state: 'verified_generation' })], false)[0]), /sin verificar/);
  assert.match(originLabel(DRAFT_CHOICE), /no es vídeo generado por IA/);
  assert.match(originLabel(DRAFT_CHOICE), /Animación sin IA/);
});

test('clampSplit y jobSettled', () => {
  assert.equal(clampSplit(5), 28);
  assert.equal(clampSplit(99), 70);
  assert.equal(clampSplit(NaN), 42);
  assert.equal(jobSettled({ status: 'running' }, 0), false);
  assert.equal(jobSettled({ status: 'completed' }, 0), false);
  assert.equal(jobSettled({ status: 'completed' }, 4), true);
  assert.equal(jobSettled({ status: 'completed', qc: { flags: [] } }, 0), true);
  assert.equal(jobSettled({ status: 'failed' }, 0), true);
});

test('emptyAdvice explica que falta y no promete un borrador sin imagen', () => {
  const t2v = emptyAdvice([{ name: 'Wan 2.2', missing: ['COMFYUI_URL'] }], true, 't2v').lines.join(' ');
  assert.match(t2v, /Le faltan 1 ajustes/);
  assert.match(t2v, /Wan 2\.2\./);
  assert.match(t2v, /Animar una imagen/);
  assert.doesNotMatch(emptyAdvice([], true, 'i2v').lines.join(' '), /Animar una imagen/);
  assert.match(emptyAdvice([], false, 't2v').lines.join(' '), /Tampoco hay FFmpeg/);
});

test('estimateScript cuenta palabras y duracion aproximada', () => {
  assert.deepEqual(estimateScript('   '), { chars: 0, words: 0, approxSec: 0, tooLong: false });
  const e = estimateScript('uno dos tres cuatro cinco seis siete ocho nueve diez');
  assert.equal(e.words, 10);
  assert.equal(e.approxSec, Math.round(10 / 2.7 + 1.2));
  assert.equal(estimateScript('hola').approxSec, SCRIPT_LIMITS.minSceneSec);
  assert.equal(estimateScript('a'.repeat(SCRIPT_LIMITS.maxChars + 1)).tooLong, true);
});

test('canSubmitScript exige conexion, minimo y maximo', () => {
  assert.equal(canSubmitScript('Hola mundo, esto es un guion.', true).ok, true);
  assert.equal(canSubmitScript('Hola mundo, esto es un guion.', false).ok, false);
  assert.match(canSubmitScript('abc', true).reason || '', /al menos 4/);
  assert.match(canSubmitScript('a'.repeat(SCRIPT_LIMITS.maxChars + 5), true).reason || '', /demasiado largo/);
});

test('la etiqueta del modo guion no se presenta como IA', () => {
  assert.match(SCRIPT_ORIGIN_LABEL, /sin IA/);
  assert.match(SCRIPT_ORIGIN_LABEL, /no es vídeo generado por IA/);
});

test('buildSceneMedia: solo texto = sin sceneMedia; una subida a medias cuenta como texto', () => {
  assert.equal(buildSceneMedia([emptyEdit(), emptyEdit()]), undefined);
  assert.equal(buildSceneMedia([{ source: 'upload' }]), undefined);
  const m = buildSceneMedia([
    { source: 'upload', uploadUrl: '/v1/media/uploads/up_1.png', uploadKind: 'image' },
    { source: 'upload', uploadUrl: '/v1/media/uploads/up_2.mp4', uploadKind: 'video' },
    { source: 'stock', query: '  ciudad ' },
    { source: 'ai', prompt: '' },
    emptyEdit(),
  ]);
  assert.deepEqual(m, [
    { kind: 'image', url: '/v1/media/uploads/up_1.png' },
    { kind: 'video', url: '/v1/media/uploads/up_2.mp4' },
    { kind: 'stock', query: 'ciudad' },
    { kind: 'ai', prompt: undefined },
    null,
  ]);
});

test('resizeEdits conserva lo elegido y countSources/sceneWarnings avisan antes de producir', () => {
  const prev = [{ source: 'stock' as const }, { source: 'ai' as const }];
  assert.deepEqual(resizeEdits(prev, 3).map((e) => e.source), ['stock', 'ai', 'text']);
  assert.deepEqual(resizeEdits(prev, 1).map((e) => e.source), ['stock']);
  assert.deepEqual(countSources([{ source: 'stock' }, { source: 'ai' }, { source: 'upload', uploadUrl: '/v1/media/uploads/a.png', uploadKind: 'image' }, { source: 'upload' }]), { upload: 1, stock: 1, ai: 1, aiImage: 0, auto: 0 });
  assert.match(sceneWarnings([{ source: 'ai' }], false).join(' '), /No hay ningún motor de IA/);
  assert.deepEqual(sceneWarnings([{ source: 'ai' }], true), []);
  assert.match(sceneWarnings(Array.from({ length: 9 }, () => ({ source: 'stock' as const })), true).join(' '), /Máximo 8/);
  assert.match(sceneWarnings([{ source: 'upload' }], true).join(' '), /sin archivo/);
});

test('describeSceneReport y scriptOriginLabel dicen la verdad de lo que se uso', () => {
  assert.equal(describeSceneReport({ scene: 1, requested: 'image', used: 'image' }), 'Escena 1: tu imagen');
  assert.match(describeSceneReport({ scene: 2, requested: 'stock', used: 'text', fallbackReason: 'sin resultados' }), /pediste stock \/ archivo público, pero sin resultados/);
  assert.match(describeSceneReport({ scene: 3, requested: 'stock', used: 'stock_photo', credit: 'Autor · pexels' }), /foto de stock · Autor/);
  assert.match(describeSceneReport({ scene: 4, requested: 'ai', used: 'text', fallbackReason: 'ningún motor' }), /pediste vídeo ia \(gpu\), pero ningún motor/);
  assert.equal(scriptOriginLabel(undefined, false), SCRIPT_ORIGIN_LABEL);
  assert.equal(scriptOriginLabel([{ scene: 1, requested: 'text', used: 'text' }], false), SCRIPT_ORIGIN_LABEL);
  assert.match(scriptOriginLabel([{ scene: 1, requested: 'image', used: 'image' }, { scene: 2, requested: 'text', used: 'text' }], false), /1 escena con imagen o clip real, 1 de texto · sin IA/);
  const mix = scriptOriginLabel([{ scene: 1, requested: 'ai', used: 'ai' }, { scene: 2, requested: 'image', used: 'image' }], true);
  assert.match(mix, /1 escena de vídeo generado por IA, 1 con imagen o clip real/);
  assert.doesNotMatch(scriptOriginLabel([{ scene: 1, requested: 'ai', used: 'text', fallbackReason: 'x' }], false), /Mezcla|generada por IA ·|escena generada/);
});

test('plantillas: caben en el limite del guion y sus huecos se detectan', () => {
  assert.ok(SCRIPT_TEMPLATES.length >= 5);
  for (const t of SCRIPT_TEMPLATES) {
    assert.ok(t.script.length <= SCRIPT_LIMITS.maxChars, t.id);
    assert.ok(placeholderCount(t.script) >= 3, `${t.id} tiene huecos`);
  }
  assert.equal(placeholderCount('Un guion ya rellenado, sin huecos.'), 0);
  assert.equal(placeholderCount('Mira [esto] y [aquello].'), 2);
  assert.equal(new Set(SCRIPT_TEMPLATES.map((t) => t.id)).size, SCRIPT_TEMPLATES.length);
});

test('parseScriptPrefs: valida y nunca rompe con datos raros', () => {
  assert.deepEqual(parseScriptPrefs(null), DEFAULT_SCRIPT_PREFS);
  assert.deepEqual(parseScriptPrefs('no es json'), DEFAULT_SCRIPT_PREFS);
  assert.deepEqual(parseScriptPrefs('[1,2]'), DEFAULT_SCRIPT_PREFS);
  const ok = parseScriptPrefs(JSON.stringify({ subStyle: 'cinema', mood: 'warm_film', withMusic: false, withVoice: true, cta: 'Sígueme', handle: '@yo', aspect: '16:9' }));
  assert.deepEqual(ok, { subStyle: 'cinema', mood: 'warm_film', withMusic: false, withVoice: true, cta: 'Sígueme', handle: '@yo', aspect: '16:9' });
  const bad = parseScriptPrefs(JSON.stringify({ subStyle: 'x', mood: 7, withMusic: 'si', cta: 'a'.repeat(500), handle: 5, aspect: '1:1' }));
  assert.equal(bad.subStyle, 'hormozi');
  assert.equal(bad.mood, 'auto');
  assert.equal(bad.withMusic, true);
  assert.equal(bad.cta.length, 80);
  assert.equal(bad.handle, '');
  assert.equal(bad.aspect, '9:16');
});

test('imagen IA + movimiento y modo automático: cuerpo de la API, avisos y etiquetas honestas', () => {
  assert.deepEqual(buildSceneMedia([{ source: 'ai_image', prompt: ' un faro ' }, { source: 'auto' }, { source: 'text' }]), [{ kind: 'ai_image', prompt: 'un faro' }, { kind: 'auto', prompt: undefined }, null]);
  assert.match(sceneWarnings([{ source: 'ai_image' }], true, false).join(' '), /imagen IA no está configurada/);
  assert.deepEqual(sceneWarnings([{ source: 'ai_image' }], true, true), []);
  assert.match(sceneWarnings(Array.from({ length: 9 }, () => ({ source: 'ai_image' as const })), true, true).join(' '), /Máximo 8 escenas con imagen IA/);
  const r = describeSceneReport({ scene: 2, requested: 'auto', used: 'ai_image', credit: 'FLUX', attempts: [{ step: 'ai_video', ok: false, reason: 'x' }, { step: 'ai_image', ok: true }] });
  assert.match(r, /imagen generada por IA con movimiento 2\.5D \(no es vídeo IA\)/);
  assert.match(r, /antes falló: vídeo IA/);
  const lbl = scriptOriginLabel([{ scene: 1, requested: 'ai_image', used: 'ai_image' }, { scene: 2, requested: 'text', used: 'text' }], false);
  assert.match(lbl, /1 imagen generada por IA con movimiento 2\.5D \(no es vídeo generado por IA\), 1 de texto/);
  const mixed = scriptOriginLabel([{ scene: 1, requested: 'ai', used: 'ai' }, { scene: 2, requested: 'ai_image', used: 'ai_image' }], true);
  assert.match(mixed, /1 escena de vídeo generado por IA, 1 imagen IA animada \(2\.5D, no es vídeo IA\)/);
});

test('clips importados de la ruta generativa: se aplican por escena y viajan marcados como generados', () => {
  const base = [emptyEdit(), emptyEdit(), emptyEdit()];
  const out = applyImportedClips(base, [{ scene: 1, url: 'http://x/gen_ab12.mp4' }, { scene: 3, url: 'http://x/gen_cd34.mp4' }]);
  assert.equal(out[1], base[1]);
  assert.equal(out[0].generated, true);
  const media = buildSceneMedia(out)!;
  assert.deepEqual(media[0], { kind: 'video', url: 'http://x/gen_ab12.mp4', generated: true });
  assert.equal(media[1], null);
  assert.deepEqual(media[2], { kind: 'video', url: 'http://x/gen_cd34.mp4', generated: true });
});

test('un clip subido a mano nunca lleva la marca de generado', () => {
  const e = { ...emptyEdit(), source: 'upload' as const, uploadUrl: 'http://x/up_1.mp4', uploadKind: 'video' as const, generated: false };
  assert.deepEqual(buildSceneMedia([e])![0], { kind: 'video', url: 'http://x/up_1.mp4' });
});

test('buildSceneOverrides: solo las escenas tocadas van como ajuste; el resto es null (decide el Director)', async () => {
  const { buildSceneOverrides } = await import('./createVideoView.ts');
  const edits = [emptyEdit(), { source: 'stock' as const, query: ' mar ' }, emptyEdit(), { source: 'text' as const }];
  assert.equal(buildSceneOverrides(edits, [false, false, false, false]), undefined, 'nada tocado → sin ajustes');
  assert.deepEqual(buildSceneOverrides(edits, [false, true, false, false]), [null, { kind: 'stock', query: 'mar' }, null, null]);
  assert.deepEqual(buildSceneOverrides(edits, [false, false, false, true]), [null, null, null, { kind: 'text' }], 'elegir «solo texto» a propósito cuenta');
  assert.deepEqual(buildSceneOverrides([{ source: 'upload' }], [true]), undefined, 'una subida a medias no es un ajuste');
});

test('buildProduceLocalBody con useAgents:false es idéntico al cuerpo de siempre', async () => {
  const { buildProduceLocalBody } = await import('./createVideoView.ts');
  const media = [{ kind: 'stock' as const, query: 'mar' }, null];
  const state = { script: ' Hola mundo. Segunda frase aquí. ', aspect: '9:16' as const, subStyle: 'hormozi' as const, mood: 'auto' as const, withVoice: true, withMusic: false, cta: ' Sigue ', handle: ' @yo ', sceneMedia: media, character: { id: 'c1', mode: 'auto' as const } };
  const expected = {
    title: 'Hola mundo. Segunda frase aquí.', script: 'Hola mundo. Segunda frase aquí.', aspectRatio: '9:16', subtitleStyle: 'hormozi', visualMood: 'auto',
    voiceProvider: 'auto', music: 'none', ctaText: 'Sigue', watermarkHandle: '@yo', sceneMedia: media, character: { id: 'c1', mode: 'auto' },
  };
  assert.deepEqual(buildProduceLocalBody(state), expected);
  assert.deepEqual(buildProduceLocalBody(state, undefined), expected);
  assert.deepEqual(Object.keys(buildProduceLocalBody(state)).sort(), Object.keys(expected).sort());
});

test('buildProduceLocalBody con plan de agentes añade sceneStyle, audioMix y lo no fijado; respeta lo fijado', async () => {
  const { buildProduceLocalBody } = await import('./createVideoView.ts');
  const base = { script: 'Hola mundo. Segunda frase aquí.', aspect: '9:16' as const, subStyle: 'hormozi' as const, mood: 'auto' as const, withVoice: true, withMusic: true, cta: '', handle: '', sceneMedia: undefined, character: undefined };
  const agents = {
    sceneStyle: [{ motion: 'zoom_in' as const }, {}],
    mix: { voiceId: 'v1', voiceProvider: 'edge_tts', subtitleStyle: 'gaming', music: 'cinematic', musicVolume: 0.2, sfxByScene: ['boom' as const, 'none' as const], audioMix: { loudnessTarget: -14, musicDuckDb: -6 }, source: 'ai' as const },
  };
  const b = buildProduceLocalBody(base, agents) as unknown as Record<string, unknown>;
  assert.deepEqual(b.sceneStyle, [{ motion: 'zoom_in', sfx: 'boom' }, { sfx: 'none' }]);
  assert.deepEqual(b.audioMix, { loudnessTarget: -14, musicDuckDb: -6 });
  assert.equal(b.voiceId, 'v1');
  assert.equal(b.musicMood, 'cinematic');
  assert.equal(b.musicVolume, 0.2);
  assert.equal(b.subtitleStyle, 'gaming', 'sin fijar, el Productor elige los subtítulos');
  const pinned = buildProduceLocalBody({ ...base, subLocked: true }, agents) as unknown as Record<string, unknown>;
  assert.equal(pinned.subtitleStyle, 'hormozi', 'un «hormozi» guardado a propósito gana al Productor');
  assert.equal(b.visualMood, 'auto', 'el Productor nunca toca visualMood');
  const locked = buildProduceLocalBody({ ...base, subStyle: 'cinema', subLocked: true, withMusic: false, withVoice: false }, agents) as unknown as Record<string, unknown>;
  assert.equal(locked.subtitleStyle, 'cinema');
  assert.equal(locked.music, 'none');
  assert.equal(locked.musicMood, undefined);
  assert.equal(locked.voiceId, undefined);
});

test('sugerencias del Director: solo rellenan escenas sin tocar y se marcan mientras no se editen', async () => {
  const { applyAgentSuggestions, stillSuggested } = await import('./createVideoView.ts');
  const edits = [emptyEdit(), { source: 'stock' as const, query: 'a' }, emptyEdit()];
  const media = [{ kind: 'ai' as const, prompt: 'p' }, { kind: 'ai' as const, prompt: 'z' }, { kind: 'auto' as const }];
  const suggested = [true, true, false];
  const out = applyAgentSuggestions(edits, media, suggested);
  assert.deepEqual(out[0], { source: 'ai', prompt: 'p' });
  assert.equal(out[1], edits[1], 'lo tocado por la persona no se pisa');
  assert.equal(out[2], edits[2]);
  const filled = suggested.map((s, i) => s && out[i] !== edits[i]);
  assert.deepEqual(filled, [true, false, false]);
  assert.deepEqual(stillSuggested(out, out, filled), [true, false, false]);
  const edited = [{ source: 'ai' as const, prompt: 'otro' }, out[1], out[2]];
  assert.deepEqual(stillSuggested(edited, out, filled), [false, false, false]);
});

test('mergeAgentPlan: una edición hecha durante la espera sobrevive', async () => {
  const { mergeAgentPlan } = await import('./createVideoView.ts');
  const current = [{ source: 'stock' as const, query: 'mía' }, emptyEdit(), emptyEdit()];
  const media = [{ kind: 'ai' as const, prompt: 'a' }, { kind: 'stock' as const, query: 'b' }, { kind: 'auto' as const }];
  const r = mergeAgentPlan(current, null, media, [true, true, false]);
  assert.equal(r.edits[0], current[0]);
  assert.deepEqual(r.edits[1], { source: 'stock', query: 'b' });
  assert.deepEqual(r.filled, [false, true, false]);
  assert.deepEqual(r.applied, r.edits);
});

test('revertSuggestions: al apagar los agentes se vacían solo las escenas aún sugeridas y el cuerpo vuelve al de siempre', async () => {
  const { mergeAgentPlan, revertSuggestions, buildProduceLocalBody } = await import('./createVideoView.ts');
  const start = [emptyEdit(), { source: 'stock' as const, query: 'x' }, emptyEdit()];
  const r = mergeAgentPlan(start, null, [{ kind: 'ai', prompt: 'p' }, { kind: 'stock', query: 'x' }, { kind: 'ai_image', prompt: 'q' }], [true, false, true]);
  const edited = [r.edits[0], r.edits[1], { source: 'ai_image' as const, prompt: 'cambiada' }];
  const back = revertSuggestions(edited, r.applied, r.filled);
  assert.deepEqual(back, [emptyEdit(), start[1], edited[2]]);
  const st = { script: 'Hola mundo. Otra frase.', aspect: '9:16' as const, subStyle: 'hormozi' as const, mood: 'auto' as const, withVoice: false, withMusic: true, cta: '', handle: '', character: undefined };
  const today = buildProduceLocalBody({ ...st, sceneMedia: buildSceneMedia(start) });
  assert.deepEqual(buildProduceLocalBody({ ...st, sceneMedia: buildSceneMedia([back[0], back[1], emptyEdit()]) }), today);
});

import { applyInspectionToEdits } from './createVideoView.ts';
import type { SceneEdit } from './createVideoView.ts';

const ed = (source: SceneEdit['source'], extra: Partial<SceneEdit> = {}): SceneEdit => ({ source, ...extra });
const iss = (scene: number, fix: 'change_route' | 'new_prompt' | 'bump_variant' | 'move_character' | 'none') => ({ scene, fix, detail: `d${scene}` });

test('applyInspectionToEdits: change_route baja a la siguiente fuente mas barata', () => {
  const r = applyInspectionToEdits([ed('ai'), ed('ai_image'), ed('auto'), ed('stock'), ed('stickman')], [0, 1, 2, 3, 4].map((i) => iss(i, 'change_route')));
  assert.deepEqual(r.edits.map((e) => e.source), ['ai_image', 'stock', 'stock', 'text', 'text']);
  assert.deepEqual(r.changed, [0, 1, 2, 3, 4]);
});

test('applyInspectionToEdits: bump_variant y new_prompt suben la variante (maximo 5) y no mutan la entrada', () => {
  const input = [ed('stock'), ed('ai', { variant: 5 })];
  const r = applyInspectionToEdits(input, [iss(0, 'bump_variant'), iss(1, 'new_prompt')]);
  assert.equal(r.edits[0].variant, 1);
  assert.equal(r.edits[1].variant, 5);
  assert.equal(input[0].variant, undefined);
});

test('applyInspectionToEdits: move_character, scene -1, fuera de rango y fuentes sin cambio solo dejan nota', () => {
  const r = applyInspectionToEdits([ed('text'), ed('upload', { uploadUrl: 'u', uploadKind: 'image' })], [iss(0, 'move_character'), iss(-1, 'change_route'), iss(9, 'bump_variant'), iss(1, 'change_route'), iss(0, 'none')]);
  assert.deepEqual(r.edits.map((e) => e.source), ['text', 'upload']);
  assert.deepEqual(r.changed, []);
  assert.ok(r.notes.some((n) => /personaje/i.test(n)));
  assert.ok(r.notes.length >= 1);
});

test('applyInspectionToEdits: una escena con dos avisos iguales cambia una sola vez', () => {
  const r = applyInspectionToEdits([ed('ai')], [iss(0, 'change_route'), iss(0, 'change_route')]);
  assert.equal(r.edits[0].source, 'ai_image');
});

test('buildSceneMedia envia la variante de las fuentes que la admiten', () => {
  const m = buildSceneMedia([ed('stock', { variant: 2 }), ed('ai', { variant: 1 }), ed('text', { variant: 3 })]);
  assert.equal(m?.[0]?.variant, 2);
  assert.equal(m?.[1]?.variant, 1);
  assert.equal(m?.[2], null);
});

test('reescribir con IA: antes, después y deshacer', () => {
  const before = { script: 'Mostrar un amanecer. Explicar por qué.', undo: null as string | null };
  const after = applyPolished(before, 'El mar al amanecer calma tu mente.');
  assert.equal(after.script, 'El mar al amanecer calma tu mente.');
  assert.equal(after.undo, before.script);
  const back = undoPolish(after);
  assert.deepEqual(back, { script: before.script, undo: null });
  assert.deepEqual(undoPolish(back), back, 'sin nada que deshacer no cambia');
  assert.equal(before.script, 'Mostrar un amanecer. Explicar por qué.', 'no muta la entrada');
  // dos reescrituras seguidas: deshacer vuelve a la última versión, no a la primera
  const again = applyPolished(after, 'Otra versión.');
  assert.equal(undoPolish(again).script, after.script);
});

test('isScriptInstructionsError: solo el 422 script_has_instructions', () => {
  assert.equal(isScriptInstructionsError({ status: 422, body: { code: 'script_has_instructions' } }), true);
  assert.equal(isScriptInstructionsError({ status: 422, body: { code: 'otra' } }), false);
  assert.equal(isScriptInstructionsError(new Error('x')), false);
  assert.equal(isScriptInstructionsError(null), false);
});

test('buildProduceLocalBody: finishPreset social_pro solo con socialFinish activado y 9:16; apagado = cuerpo idéntico', async () => {
  const { buildProduceLocalBody } = await import('./createVideoView.ts');
  const base = { script: 'Hola mundo. Segunda frase aquí.', aspect: '9:16' as const, subStyle: 'hormozi' as const, mood: 'auto' as const, withVoice: true, withMusic: true, cta: '', handle: '', sceneMedia: undefined, character: undefined };
  const off = buildProduceLocalBody({ ...base, socialFinish: false });
  assert.deepEqual(off, buildProduceLocalBody(base), 'apagado = idéntico al de siempre');
  assert.ok(!('finishPreset' in off));
  assert.equal(buildProduceLocalBody({ ...base, socialFinish: true }).finishPreset, 'social_pro');
  assert.ok(!('finishPreset' in buildProduceLocalBody({ ...base, aspect: '16:9', socialFinish: true })), 'solo en 9:16');
  assert.equal(buildProduceLocalBody({ ...base, aspect: '16:9' }).sceneReview, true, 'en horizontal se eligen los clips mirándolos');
  assert.ok(!('sceneReview' in off), 'en vertical sin agentes no cambia nada');
  assert.equal(buildProduceLocalBody(base, { sceneStyle: [{}], mix: { sfxByScene: [], audioMix: { loudnessTarget: -14, musicDuckDb: -6 }, source: 'rules' } as never }).sceneReview, true, 'en vertical con agentes, sin la casilla, también se eligen mirándolos');
  const withAgents = buildProduceLocalBody({ ...base, socialFinish: true }, { sceneStyle: [{}], mix: { sfxByScene: [], audioMix: { loudnessTarget: -14, musicDuckDb: -6 }, source: 'rules' } as never });
  assert.equal(withAgents.finishPreset, 'social_pro');
});

test('socialFinishFor: solo 9:16 con la preferencia activada', async () => {
  const { socialFinishFor } = await import('./createVideoView.ts');
  assert.equal(socialFinishFor(true, '9:16'), 'social_pro');
  assert.equal(socialFinishFor(true, '16:9'), undefined);
  assert.equal(socialFinishFor(false, '9:16'), undefined);
  assert.equal(socialFinishFor(undefined, '9:16'), undefined);
});

test('las búsquedas del Director llegan al Gateway y se descartan si la persona cambia la escena', async () => {
  const { applyAgentSuggestions } = await import('./createVideoView.ts');
  const media = [{ kind: 'stock' as const, query: 'glass water', queries: ['glass water', 'person drinking'] }, { kind: 'ai' as const, prompt: 'a person', query: 'person kitchen' }];
  const out = applyAgentSuggestions([emptyEdit(), emptyEdit()], media, [true, true]);
  assert.deepEqual(buildSceneMedia(out), [{ kind: 'stock', query: 'glass water', queries: ['glass water', 'person drinking'] }, { kind: 'ai', prompt: 'a person', query: 'person kitchen', queries: ['person kitchen'] }]);
  const changed = [{ ...out[0], query: 'playa' }, { ...out[1], prompt: 'un tren' }];
  assert.deepEqual(buildSceneMedia(changed), [{ kind: 'stock', query: 'playa' }, { kind: 'ai', prompt: 'un tren' }]);
});

test('los personajes fijos del Director llegan al Gateway y se quitan si la persona cambia la descripción', async () => {
  const { applyAgentSuggestions } = await import('./createVideoView.ts');
  const cast = [{ id: 'ana', look: 'woman in her thirties, red coat' }];
  const out = applyAgentSuggestions([emptyEdit()], [{ kind: 'ai' as const, prompt: 'climbs the stairs', cast }], [true]);
  assert.deepEqual(buildSceneMedia(out), [{ kind: 'ai', prompt: 'climbs the stairs', cast }]);
  assert.deepEqual(buildSceneMedia([{ ...out[0], prompt: 'un tren' }]), [{ kind: 'ai', prompt: 'un tren' }]);
});
