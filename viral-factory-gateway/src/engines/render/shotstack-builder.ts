import type { ExportProjectPayload } from './export-validator.js';

export function buildShotstackExportPayload(
  project: ExportProjectPayload,
  totalDurationSec: number
): Record<string, unknown> {
  let cursor = 0;
  const clips = project.scenes.map((s) => {
    const start = cursor;
    cursor += s.durationSec;
    return {
      asset: {
        type: s.mediaKind === 'video' ? 'video' : 'image',
        src: s.mediaUrl,
      },
      start: Number(start.toFixed(2)),
      length: Number(s.durationSec.toFixed(2)),
      effect: s.mediaKind === 'image' && s.kenBurns !== false ? 'zoomIn' : undefined,
    };
  });

  const tracks: Array<{ clips: unknown[] }> = [{ clips }];
  if (project.voiceAudioUrl && /^https:\/\//i.test(project.voiceAudioUrl)) {
    tracks.push({
      clips: [
        {
          asset: { type: 'audio', src: project.voiceAudioUrl, volume: 1 },
          start: 0,
          length: Number(totalDurationSec.toFixed(2)),
        },
      ],
    });
  }

  return {
    timeline: {
      background: '#090B10',
      tracks,
    },
    output: {
      format: 'mp4',
      resolution: 'hd',
      aspectRatio: project.aspectRatio,
    },
  };
}
