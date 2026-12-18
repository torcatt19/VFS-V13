import type { buildLocalFfmpegArgs } from './ffmpeg-local.js';

type Params = Parameters<typeof buildLocalFfmpegArgs>[0];

/** Entradas mixtas (vídeo apaisado, imagen vertical, cuadrada, gif, sin medidas) para comparar los args con y sin preset. */
export function mixedFramingParams(aspectRatio: '9:16' | '16:9' = '9:16'): Params {
  return {
    inputFiles: [
      { filePath: 'a_land.mp4', kind: 'video', durationSec: 4, kenBurns: true, caption: 'uno', srcWidth: 1920, srcHeight: 1080, srcDurationSec: 6 },
      { filePath: 'b_port.jpg', kind: 'image', durationSec: 3, kenBurns: true, motion: 'zoom_in', transition: 'whip', caption: 'dos', srcWidth: 1080, srcHeight: 1920 },
      { filePath: 'c_sq.jpg', kind: 'image', durationSec: 3, kenBurns: true, motion: 'pan_right', caption: 'tres', srcWidth: 1000, srcHeight: 1000 },
      { filePath: 'd.gif', kind: 'image', isGif: true, durationSec: 2, kenBurns: false, caption: 'cuatro', srcWidth: 480, srcHeight: 270 },
      { filePath: 'e_nodims.mp4', kind: 'video', durationSec: 3, kenBurns: true, caption: 'cinco' },
      { filePath: 'f_static.png', kind: 'image', durationSec: 3, kenBurns: true, motion: 'static', caption: 'seis', srcWidth: 1600, srcHeight: 900 },
    ],
    audioVoicePath: 'voice.mp3',
    musicVolume: 0.16,
    aspectRatio,
    subtitleStyle: 'hormozi',
    assFilePath: 'subtitles.ass',
    watermarkHandle: '@x',
    outputPath: 'out.mp4',
  };
}
