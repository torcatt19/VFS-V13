import test from 'node:test';
import assert from 'node:assert/strict';
import { gatewayPath, ideaWithTone, parseBriefDraft, purposeForCategory, quotaReset, quotaShort, teamRequest } from './directorMode.ts';
import type { StudioProject } from './types.ts';

const project = { aspect: '16:9', category: 'terror_misterio', ctaScreenText: 'Guarda este flujo para tu próximo video.', subtitleStyle: 'hormozi', customStyleAnchor: '', aiInstruction: 'Oscuro', watermark: { enabled: true, handle: '@creadorstudio', position: 'top_right' }, audio: { voiceProvider: 'edge_tts', voiceId: 'es-MX-DaliaNeural', musicTrackUrl: 'music://dark-pulse', musicVolume: 0.15 } } as unknown as StudioProject;
const samples = { ctas: ['Guarda este flujo para tu próximo video.'], handles: ['@creadorstudio'] };

test('petición al equipo: sin textos de ejemplo, con los ajustes del proyecto', () => {
  const r = teamRequest(project, ' Hay un pueblo. ', { useAgents: true, socialFinish: true, character: { id: 'c1', mode: 'auto' } }, samples);
  assert.deepEqual([r.text, r.purpose, r.platform, r.cta, r.handle, r.finishPreset, r.useAgents], ['Hay un pueblo.', 'historia', 'horizontal', undefined, undefined, undefined, true]);
  assert.deepEqual([r.studio.voiceId, r.studio.musicAudioUrl, r.studio.direction], ['es-MX-DaliaNeural', undefined, 'Oscuro']);
  const own = teamRequest({ ...project, aspect: '9:16', ctaScreenText: 'Sígueme', watermark: { ...project.watermark, handle: '@yo' }, audio: { ...project.audio, musicTrackUrl: '/v1/media/uploads/a.mp3' } } as StudioProject, 'x', { useAgents: false, socialFinish: true }, samples);
  assert.deepEqual([own.cta, own.handle, own.finishPreset, own.platform, own.studio.musicAudioUrl, 'character' in own], ['Sígueme', '@yo', 'social_pro', 'vertical', '/v1/media/uploads/a.mp3', false]);
});

test('archivos del Gateway: solo sus rutas se piden con la licencia', () => {
  const base = 'http://127.0.0.1:8787';
  assert.equal(gatewayPath('/v1/media/uploads/up_1.mp4', base), '/v1/media/uploads/up_1.mp4');
  assert.equal(gatewayPath(`${base}/v1/render/jobs/job_render_1/download`, base), '/v1/render/jobs/job_render_1/download');
  for (const u of ['https://images.pexels.com/a.jpg', 'https://malo.example/v1/media/uploads/a.mp4', 'blob:http://x', '/src/assets/a.jpg', '/v1/media/uploads/../../x', '', undefined]) assert.equal(gatewayPath(u, base), null, String(u));
});

test('borrador, propósito, tono y textos del medidor', () => {
  assert.deepEqual(parseBriefDraft('{mal'), { kind: 'idea', text: '' });
  assert.deepEqual(parseBriefDraft('{"kind":"script","text":"a"}'), { kind: 'script', text: 'a' });
  assert.deepEqual(['storytelling', 'tutoriales', 'noticias'].map(purposeForCategory), ['historia', 'educar', 'viral']);
  assert.match(ideaWithTone('Un pueblo', { scriptTone: 'suspenso', hookIntensity: 'extreme' }), /^Un pueblo\n\(Tono de suspenso y misterio\. Gancho/);
  assert.deepEqual([quotaShort({ id: 'a', label: '', level: 'ok', left: 5, approx: true, note: '' }), quotaShort({ id: 'a', label: '', level: 'out', note: '' })], ['~5', 'no']);
  assert.match(quotaReset(new Date(90 * 60_000).toISOString(), 0), /en 1 h 30 min/);
  assert.equal(quotaReset('2020-01-01T00:00:00Z'), '');
});
