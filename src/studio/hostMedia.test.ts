import test from 'node:test';
import assert from 'node:assert/strict';
import { hostLocalMediaForExport, isGatewayReadyMediaUrl } from './gatewayClient.ts';
import { createInitialStudioProject } from './presets.ts';

const fakeDeps = () => {
  const fetched: string[] = [];
  const uploads: string[] = [];
  return {
    fetched,
    uploads,
    deps: {
      fetchBlob: async (url: string) => {
        fetched.push(url);
        return new Blob(['x'], { type: 'image/jpeg' });
      },
      upload: async (file: File) => {
        uploads.push(file.name);
        return `/v1/media/uploads/up_${uploads.length}_${file.name}`;
      },
    },
  };
};

test('P-17: el proyecto de ejemplo (rutas /src/assets/...) se sube y sale con URL que el Gateway acepta', async () => {
  const project = createInitialStudioProject();
  assert.ok(project.scenes.some((s) => s.mediaUrl.startsWith('/src/assets/')), 'precondicion: el ejemplo usa rutas locales');
  const { deps, uploads } = fakeDeps();
  const out = await hostLocalMediaForExport(project, deps);
  for (const sc of out.scenes) assert.ok(isGatewayReadyMediaUrl(sc.mediaUrl), `no apta para el Gateway: ${sc.mediaUrl}`);
  assert.ok(uploads.length > 0);
  // no muta el original
  assert.ok(project.scenes.some((s) => s.mediaUrl.startsWith('/src/assets/')));
});

test('P-17: el mismo archivo usado en varias escenas se sube una sola vez', async () => {
  const project = createInitialStudioProject();
  project.scenes = project.scenes.map((s) => ({ ...s, mediaUrl: '/src/assets/images/a.jpg' }));
  const { deps, fetched } = fakeDeps();
  await hostLocalMediaForExport(project, deps);
  assert.equal(fetched.length, 1);
});

test('P-17: https, /v1/media/uploads/, music:// y vacios no se tocan', async () => {
  const project = createInitialStudioProject();
  project.scenes = project.scenes.map((s, i) => ({ ...s, mediaUrl: i === 0 ? 'https://cdn.ejemplo.com/a.mp4' : '/v1/media/uploads/ya_subido.jpg' }));
  project.audio.musicTrackUrl = 'music://dark-pulse';
  project.audio.voiceAudioUrl = undefined;
  const { deps, fetched } = fakeDeps();
  const out = await hostLocalMediaForExport(project, deps);
  assert.equal(fetched.length, 0);
  assert.equal(out.scenes[0].mediaUrl, 'https://cdn.ejemplo.com/a.mp4');
  assert.equal(out.audio.musicTrackUrl, 'music://dark-pulse');
});

test('P-17: si falla la lectura del recurso local el error se propaga (no se exporta a medias)', async () => {
  const project = createInitialStudioProject();
  await assert.rejects(
    hostLocalMediaForExport(project, { fetchBlob: async () => { throw new Error('404'); }, upload: async () => '/v1/media/uploads/x' }),
    /404/
  );
});
