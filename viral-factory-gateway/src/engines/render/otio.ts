// Exporta la producción como línea de tiempo OpenTimelineIO (.otio, Apache-2.0, formato abierto de la Academy Software Foundation)
// para seguir editando en DaVinci Resolve, Premiere (vía plugin), Kdenlive u otros. Se genera el JSON directamente: sin dependencias.
// Pista de vídeo = una toma por escena (los clips ya renderizados por el Gateway); pista de audio = la voz.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface TimelineScene { order: number; url?: string; mediaKind: 'image' | 'video'; durationSec: number; narration: string; used: string }
export interface ProductionTimeline { fps: number; aspect: '9:16' | '16:9'; title: string; voiceAudioUrl?: string; voiceDurationSec?: number; scenes: TimelineScene[] }

const rt = (sec: number, fps: number) => ({ OTIO_SCHEMA: 'RationalTime.1', rate: fps, value: Math.max(0, Math.round(sec * fps)) });
const range = (start: number, dur: number, fps: number) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: rt(start, fps), duration: rt(dur, fps) });

/** `/v1/media/uploads/x.mp4` → file:///…/viral-factory-uploads/x.mp4 (solo nombres seguros); otras URL se dejan tal cual. */
export function mediaTarget(url: string | undefined, uploadDir: string): string | undefined {
  if (!url) return undefined;
  const m = /^\/v1\/media\/uploads\/([A-Za-z0-9._-]+)$/.exec(url);
  if (m) { const href = pathToFileURL(path.join(uploadDir, m[1])).href; return (process.platform === 'win32' && /^\/[^A-Za-z]/.test(uploadDir.replace(/\\/g, '/'))) ? href.replace(/^file:\/\/\/[A-Za-z]:/, 'file://') : href; }
  return /^https:\/\//.test(url) ? url : undefined;
}

export function buildOtio(t: ProductionTimeline, uploadDir: string): Record<string, unknown> {
  const fps = t.fps || 30;
  const clip = (name: string, target: string | undefined, dur: number, meta: Record<string, unknown>) => ({
    OTIO_SCHEMA: 'Clip.2',
    name,
    metadata: { viral_factory: meta },
    source_range: range(0, dur, fps),
    media_references: { DEFAULT_MEDIA: target ? { OTIO_SCHEMA: 'ExternalReference.1', name, target_url: target, available_range: range(0, dur, fps), metadata: {} } : { OTIO_SCHEMA: 'MissingReference.1', name, metadata: {} } },
    active_media_reference_key: 'DEFAULT_MEDIA',
    effects: [],
    markers: [],
    enabled: true,
  });
  const video = t.scenes.map((s) => clip(`Escena ${s.order}`, mediaTarget(s.url, uploadDir), s.durationSec, { narration: s.narration, source: s.used, mediaKind: s.mediaKind }));
  const total = t.scenes.reduce((a, s) => a + s.durationSec, 0);
  const audio = t.voiceAudioUrl ? [clip('Voz', mediaTarget(t.voiceAudioUrl, uploadDir), t.voiceDurationSec || total, { kind: 'voice' })] : [];
  const track = (name: string, kind: 'Video' | 'Audio', children: unknown[]) => ({ OTIO_SCHEMA: 'Track.1', name, kind, children, source_range: null, metadata: {}, effects: [], markers: [], enabled: true });
  return {
    OTIO_SCHEMA: 'Timeline.1',
    name: t.title || 'Viral Factory',
    global_start_time: null,
    metadata: { viral_factory: { aspect: t.aspect, generator: 'Viral Factory Studio Gateway' } },
    tracks: { OTIO_SCHEMA: 'Stack.1', name: 'tracks', children: [track('V1', 'Video', video), track('A1', 'Audio', audio)], source_range: null, metadata: {}, effects: [], markers: [], enabled: true },
  };
}
