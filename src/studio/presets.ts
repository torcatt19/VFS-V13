import type {
  CategoryId,
  MediaAsset,
  StudioProject,
  SubtitleStyleId,
  VideoModelSpec,
} from './types.ts';

export interface CategoryPreset {
  id: CategoryId;
  label: string;
  shortDesc: string;
  defaultAspect: '9:16' | '16:9';
  defaultStyleAnchorId: string;
  defaultSubtitleStyle: SubtitleStyleId;
  defaultAiInstruction: string;
  defaultCta: string;
}

export interface StyleAnchorPreset {
  id: string;
  label: string;
  promptSuffix: string;
}

export interface SubtitleStylePreset {
  id: SubtitleStyleId;
  label: string;
  description: string;
}

export const VERIFIED_FAL_VIDEO_MODELS: VideoModelSpec[] = [
  {
    id: 'json2video/v2/text-to-video',
    provider: 'json2video',
    label: 'JSON2Video v2 · Escena Texto / Prompt',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 10, 15],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Genera clips MP4 vía JSON2Video v2 Movie API con duración y resolución configurables.',
  },
  {
    id: 'json2video/v2/image-to-video',
    provider: 'json2video',
    label: 'JSON2Video v2 · Imagen/Clip + Texto',
    mode: 'image_to_video',
    supportedDurationsSec: [5, 10, 15],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: true,
    notes: 'Combina una URL de imagen o clip (imageUrl/src) con superposición y formato en JSON2Video v2.',
  },
  {
    id: 'json2video/v2/full-hd',
    provider: 'json2video',
    label: 'JSON2Video v2 · Full HD Cinematográfico',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 10, 15, 20],
    supportedAspectRatios: ['16:9', '9:16', '1:1'],
    requiresImageUrl: false,
    notes: 'Render MP4 Full HD (1080p) vía JSON2Video v2.',
  },
  {
    id: 'apiframe/kling-3.0',
    provider: 'apiframe',
    label: 'Apiframe · Kling 3.0 (Realismo IA)',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 10],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Generación de video IA realista vía Apiframe v2.',
  },
  {
    id: 'apiframe/luma-ray-2',
    provider: 'apiframe',
    label: 'Apiframe · Luma Ray 2 (Cinemático)',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 9],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Movimiento fluido de cámara y física realista vía Apiframe v2.',
  },
  {
    id: 'apiframe/runway-gen4',
    provider: 'apiframe',
    label: 'Apiframe · Runway Gen-4 (Estudio IA)',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 10],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Alta coherencia estética para clips virales vía Apiframe v2.',
  },
  {
    id: 'apiframe/veo-3',
    provider: 'apiframe',
    label: 'Apiframe · Veo 3 (Alta Fidelidad)',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 8],
    supportedAspectRatios: ['9:16', '16:9'],
    requiresImageUrl: false,
    notes: 'Síntesis audiovisual avanzada vía Apiframe v2.',
  },
  {
    id: 'replicate/wan-video/wan-2.1-t2v-480p',
    provider: 'replicate',
    label: 'Replicate · Wan 2.1 Text-to-Video',
    mode: 'text_to_video',
    supportedDurationsSec: [5],
    supportedAspectRatios: ['9:16', '16:9'],
    requiresImageUrl: false,
    notes: 'Genera clips de movimiento fluido con Wan 2.1 vía Replicate.',
  },
  {
    id: 'replicate/luma/ray-2-720p',
    provider: 'replicate',
    label: 'Replicate · Luma Ray 2 (720p)',
    mode: 'text_to_video',
    supportedDurationsSec: [5, 9],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    requiresImageUrl: false,
    notes: 'Movimiento cinematográfico HD vía Replicate.',
  },
  {
    id: 'huggingface/black-forest-labs/FLUX.1-schnell',
    provider: 'huggingface',
    label: 'Hugging Face · FLUX.1 Clip Animado ($0)',
    mode: 'text_to_video',
    supportedDurationsSec: [4, 5, 8],
    supportedAspectRatios: ['9:16', '16:9'],
    requiresImageUrl: false,
    notes: 'Genera escena original con FLUX.1 y la anima a MP4 con FFmpeg local ($0).',
  },
  {
    id: 'ffmpeg_local/stock-kenburns',
    provider: 'ffmpeg_local',
    label: 'FFmpeg 9.1 Local · B-Roll / Ken Burns ($0)',
    mode: 'text_to_video',
    supportedDurationsSec: [4, 5, 8, 12],
    supportedAspectRatios: ['9:16', '16:9'],
    requiresImageUrl: false,
    notes: 'Usa B-roll M3 o imagen guía animada con zoompan 60fps en FFmpeg local ($0).',
  },
];

export const CATEGORY_PRESETS: CategoryPreset[] = [
  {
    id: 'storytelling',
    label: 'Storytelling',
    shortDesc: 'Relatos atrapantes con giro final',
    defaultAspect: '9:16',
    defaultStyleAnchorId: 'cine_35mm',
    defaultSubtitleStyle: 'hormozi',
    defaultAiInstruction: 'Tono cinematográfico, frases cortas de alto suspenso, ritmo de 3 segundos por corte.',
    defaultCta: 'Guarda este video para tu próximo guion.',
  },
  {
    id: 'tops_datos',
    label: 'Tops / Datos',
    shortDesc: 'Rankings y hechos con prueba visual',
    defaultAspect: '9:16',
    defaultStyleAnchorId: 'editorial_doc',
    defaultSubtitleStyle: 'hormozi',
    defaultAiInstruction: 'Estructura enumerada directa al grano, datos verificables y cierre con pregunta.',
    defaultCta: '¿Cuál dato te sorprendió más? Te leo abajo.',
  },
  {
    id: 'anime_gaming',
    label: 'Anime / Gaming',
    shortDesc: 'Edición rápida, energía y lore',
    defaultAspect: '9:16',
    defaultStyleAnchorId: 'anime_90s',
    defaultSubtitleStyle: 'gaming',
    defaultAiInstruction: 'Narración enérgica tipo creador gaming, cortes cada 2.5s con referencias visuales claras.',
    defaultCta: 'Suscríbete para la parte 2.',
  },
  {
    id: 'terror_misterio',
    label: 'Terror / Misterio',
    shortDesc: 'Atmósfera tensa y casos inexplicables',
    defaultAspect: '9:16',
    defaultStyleAnchorId: 'analog_horror',
    defaultSubtitleStyle: 'cinema',
    defaultAiInstruction: 'Voz pausada e inquietante, detalles sensoriales oscuros y clímax abrupto.',
    defaultCta: 'Comenta si conocías este caso.',
  },
  {
    id: 'negocios_finanzas',
    label: 'Negocios / Finanzas',
    shortDesc: 'Estrategia, casos y dinero real',
    defaultAspect: '16:9',
    defaultStyleAnchorId: 'minimal_tech',
    defaultSubtitleStyle: 'minimalist',
    defaultAiInstruction: 'Claridad ejecutiva sin humo, cifras concretas y ejemplos visuales limpios.',
    defaultCta: 'Sigue el canal para más análisis reales.',
  },
  {
    id: 'noticias',
    label: 'Noticias',
    shortDesc: 'Cobertura ágil y contexto inmediato',
    defaultAspect: '16:9',
    defaultStyleAnchorId: 'editorial_doc',
    defaultSubtitleStyle: 'minimalist',
    defaultAiInstruction: 'Titular en el segundo 1, qué pasó, por qué importa hoy y qué sigue.',
    defaultCta: 'Activa notificaciones para cobertura diaria.',
  },
  {
    id: 'tutoriales',
    label: 'Tutoriales',
    shortDesc: 'Paso a paso visual sin rodeos',
    defaultAspect: '16:9',
    defaultStyleAnchorId: 'minimal_tech',
    defaultSubtitleStyle: 'minimalist',
    defaultAiInstruction: 'Pasos numerados accionables, vocabulario claro y resultado visible en pantalla.',
    defaultCta: 'Descarga la guía desde el enlace fijado.',
  },
  {
    id: 'humor_reacciones',
    label: 'Humor / Reacciones',
    shortDesc: 'Remates rápidos con GIFs y SFX',
    defaultAspect: '9:16',
    defaultStyleAnchorId: 'cine_35mm',
    defaultSubtitleStyle: 'gaming',
    defaultAiInstruction: 'Setup corto de 2 segundos, contraste irónico y remate seco con efecto de sonido.',
    defaultCta: 'Envíaselo a quien necesita ver esto.',
  },
];

export const STYLE_ANCHOR_PRESETS: StyleAnchorPreset[] = [
  {
    id: 'cine_35mm',
    label: 'Cine realista 35mm',
    promptSuffix: '35mm anamorphic cinema still, natural tungsten rim lighting, crisp shallow depth of field, high contrast film grain',
  },
  {
    id: 'anime_90s',
    label: 'Anime oscuro 90s',
    promptSuffix: '1990s dark cel-shaded anime frame, dramatic rain reflections, moody cyan and amber lighting, hand-painted background',
  },
  {
    id: 'minimal_tech',
    label: 'Minimalista tech',
    promptSuffix: 'ultra-clean obsidian architectural lighting, minimalist studio photography, subtle cyan reflections, razor-sharp focus',
  },
  {
    id: 'analog_horror',
    label: 'Terror analógico',
    promptSuffix: 'atmospheric foggy night cinematography, deep shadows, muted desaturated teal palette, tense suspense framing',
  },
  {
    id: 'editorial_doc',
    label: 'Documental editorial',
    promptSuffix: 'Netflix documentary grade cinematography, crisp editorial framing, realistic textures, dramatic key light',
  },
];

export const SUBTITLE_STYLE_PRESETS: SubtitleStylePreset[] = [
  {
    id: 'hormozi',
    label: 'Hormozi',
    description: 'Palabra activa resaltada en alto contraste',
  },
  {
    id: 'minimalist',
    label: 'Minimalista',
    description: 'Limpio editorial, tipografía nítida con sombra suave',
  },
  {
    id: 'gaming',
    label: 'Gaming',
    description: 'Impacto rápido con contorno oscuro y acento cian',
  },
  {
    id: 'cinema',
    label: 'Cine',
    description: 'Subtítulo clásico inferior con interlineado sobrio',
  },
];

export const STUDIO_LOCAL_MEDIA_LIBRARY: MediaAsset[] = [
  {
    id: 'asset-tokyo-neon',
    kind: 'image',
    title: 'Tokio lluvia y neón nocturno (9:16)',
    url: '/src/assets/images/scene_tokyo_neon_hook_1796371540453.jpg',
    previewUrl: '/src/assets/images/scene_tokyo_neon_hook_1796371540453.jpg',
    source: 'Visual Studio',
  },
  {
    id: 'asset-creator-desk',
    kind: 'image',
    title: 'Estudio de edición cinematográfico (9:16)',
    url: '/src/assets/images/scene_creator_desk_cinema_1796371539422.jpg',
    previewUrl: '/src/assets/images/scene_creator_desk_cinema_1796371539422.jpg',
    source: 'Visual Studio',
  },
  {
    id: 'asset-anime-alley',
    kind: 'image',
    title: 'Callejón anime oscuro 90s (9:16)',
    url: '/src/assets/images/scene_anime_dark_alley_1796371540897.jpg',
    previewUrl: '/src/assets/images/scene_anime_dark_alley_1796371540897.jpg',
    source: 'Visual Studio',
  },
  {
    id: 'asset-finance-vault',
    kind: 'image',
    title: 'Bóveda minimalista finanzas (16:9)',
    url: '/src/assets/images/scene_finance_vault_minimal_1796371540701.jpg',
    previewUrl: '/src/assets/images/scene_finance_vault_minimal_1796371540701.jpg',
    source: 'Visual Studio',
  },
];

export const CURATED_SFX_LIBRARY: MediaAsset[] = [
  {
    id: 'sfx-boom',
    kind: 'audio',
    title: 'Impacto Cine Boom (Entrada)',
    url: 'sfx://boom',
    previewUrl: '',
    source: 'Freesound SFX',
    durationSec: 1.4,
  },
  {
    id: 'sfx-whoosh',
    kind: 'audio',
    title: 'Transición Whoosh Rápido',
    url: 'sfx://whoosh',
    previewUrl: '',
    source: 'Freesound SFX',
    durationSec: 0.7,
  },
  {
    id: 'sfx-pop',
    kind: 'audio',
    title: 'Pop Limpio (Subtítulo / Dato)',
    url: 'sfx://pop',
    previewUrl: '',
    source: 'Freesound SFX',
    durationSec: 0.3,
  },
  {
    id: 'sfx-riser',
    kind: 'audio',
    title: 'Riser Tensión (Clímax)',
    url: 'sfx://riser',
    previewUrl: '',
    source: 'Freesound SFX',
    durationSec: 2.1,
  },
  {
    id: 'music-dark-pulse',
    kind: 'audio',
    title: 'Pulso Nocturno Lo-Fi · Fondo',
    url: 'music://dark-pulse',
    previewUrl: '',
    source: 'Freesound Música',
    durationSec: 120,
  },
];

export const CURATED_OVERLAY_PRESETS: Array<{
  id: string;
  label: string;
  badgeText: string;
  position: 'top_right' | 'top_left' | 'bottom_right' | 'center';
}> = [
  { id: 'ov-alert', label: 'Alerta · Dato Clave', badgeText: 'DATO CLAVE', position: 'top_right' },
  { id: 'ov-rec', label: 'Indicador REC 4K', badgeText: 'REC · 00:01', position: 'top_left' },
  { id: 'ov-plot', label: 'Reacción · Plot Twist', badgeText: 'GIRO FINAL', position: 'top_right' },
  { id: 'ov-subscribe', label: 'Recordatorio Suscripción', badgeText: 'PARTE 2 ACTIVA', position: 'bottom_right' },
];

export function createInitialStudioProject(): StudioProject {
  return {
    id: 'proj-tokyo-retention',
    title: 'Cómo retener el 78% en los primeros 3 segundos',
    category: 'storytelling',
    aspect: '9:16',
    styleAnchorId: 'cine_35mm',
    customStyleAnchor: '',
    aiInstruction:
      'Guion estilo documental ágil para YouTube Shorts. Sin relleno ni frases genéricas; cortes visuales cada 4 a 5 segundos.',
    targetDurationSec: 55,
    scriptTone: 'cinematico',
    hookIntensity: 'medium',
    pacing: 'balanced',
    preferredAiProvider: 'auto',
    ctaScreenText: 'Guarda este flujo para tu próximo video.',
    scriptSource: 'm2',
    subtitleStyle: 'hormozi',
    watermark: {
      enabled: true,
      handle: '@creadorstudio',
      position: 'top_right',
      opacity: 0.85,
    },
    audio: {
      voiceId: 'es-MX-DaliaNeural',
      voiceLabel: 'Dalia (Español México · Edge Neural $0)',
      voiceProvider: 'auto',
      musicTrackTitle: 'Pulso Nocturno Lo-Fi · Fondo',
      musicTrackUrl: 'music://dark-pulse',
      voiceVolume: 0.95,
      musicVolume: 0.24,
      autoSfxOnCuts: true,
    },
    renderMode: 'auto',
    radar: {
      url: 'https://www.youtube.com/watch?v=demo_retention_24m',
      kind: 'video',
      title: 'Anatomía de un gancho viral de 24 minutos (Análisis M1 sin límite)',
      author: '@StudioLab',
      sourceDurationSec: 1465,
      hookFormula: 'Conflicto visual en segundo 0.5 + promesa concreta sin saludo',
      avgCutSec: 3.1,
      transcriptExcerpt:
        'Si pierdes al espectador en los primeros tres segundos, ningún algoritmo salva el video. Observa cómo cambia la retención cuando el corte visual coincide con la promesa.',
      viralSkeleton: {
        formatName: 'Desglose Cinematográfico de Retención',
        hookType: 'ruptura_patron',
        hookVerbalPattern: 'Dato concreto de pérdida + promesa visual inmediata',
        hookVisualPattern: 'Plano nocturno de alto contraste con texto de alerta en el segundo 0.5',
        estimatedCutPaceSec: 3.1,
        whyItWorks: 'Elimina saludos iniciales y entrega una prueba visual verificable antes del segundo 3.',
        reusableFormula: 'Gancho de dato -> Causa real en estudio -> Regla de coherencia -> Cierre accionable',
        retentionBeats: [
          { phase: 'Gancho', timeRange: '0-3.5s', purpose: 'Romper el scroll', editorDirection: 'Zoom in + Boom SFX' },
          { phase: 'Diagnóstico', timeRange: '3.5-7.5s', purpose: 'Mostrar error real', editorDirection: 'Paneo suave sobre timeline' },
          { phase: 'Sistema', timeRange: '7.5-12s', purpose: 'Probar coherencia', editorDirection: 'Zoom out con paleta fija' },
          { phase: 'Cierre', timeRange: '12-16s', purpose: 'Impulsar guardado', editorDirection: 'Riser + CTA en pantalla' },
        ],
        suggestedIdeas: [
          'Abre mostrando el error exacto en la línea de tiempo antes de explicarlo',
          'Cambia de plano cada 3 segundos sincronizando el acento de voz con un whoosh',
          'Cierra devolviendo la pregunta al viewer con un CTA corto en pantalla',
        ],
      },
      suggestedAngles: [
        'Abre mostrando el error exacto en la línea de tiempo antes de explicarlo',
        'Cambia de plano cada 3 segundos sincronizando el acento de voz con un whoosh',
        'Cierra devolviendo la pregunta al viewer con un CTA corto en pantalla',
      ],
      peakMoments: [
        { startSec: 14, endSec: 28, reason: 'Pico de retención al revelar comparativa real' },
        { startSec: 412, endSec: 448, reason: 'Desglose de ritmo de cortes 2.5s vs 7s' },
      ],
    },
    scenes: [
      {
        id: 'sc-1',
        order: 1,
        title: 'Gancho visual nocturno',
        narrativeGoal: 'Gancho · Romper scroll en <3s con dato real',
        narration: 'El ochenta por ciento abandona tu video antes del segundo tres.',
        visualPrompt: 'tokio noche lluvia neon calle cinematografica',
        smartStockQuery: 'tokyo night neon',
        videoMotionPrompt: 'Slow dolly push through rainy Tokyo neon alley, wet reflections shimmering, 35mm cinema',
        durationSec: 3.5,
        mediaKind: 'image',
        mediaUrl: '/src/assets/images/scene_tokyo_neon_hook_1796371540453.jpg',
        mediaSource: 'Visual Studio',
        motion: 'zoom_in',
        sfxTag: 'boom',
        overlay: {
          id: 'ov-alert',
          label: 'Alerta · Dato Clave',
          url: 'DATO CLAVE',
          position: 'top_right',
          startOffsetSec: 0.2,
          durationSec: 2.5,
        },
      },
      {
        id: 'sc-2',
        order: 2,
        title: 'El escritorio real del editor',
        narrativeGoal: 'Diagnóstico · Explicar la causa real de fuga',
        narration: 'No es tu cámara: es que tardas demasiado en mostrar el primer cambio de plano.',
        visualPrompt: 'escritorio estudio creador edicion video camara',
        smartStockQuery: 'desk studio creator',
        videoMotionPrompt: 'Smooth lateral camera pan across dark creator editing desk with glowing color grading monitors',
        durationSec: 4.0,
        mediaKind: 'image',
        mediaUrl: '/src/assets/images/scene_creator_desk_cinema_1796371539422.jpg',
        mediaSource: 'Visual Studio',
        motion: 'pan_right',
        sfxTag: 'whoosh',
        overlay: null,
      },
      {
        id: 'sc-3',
        order: 3,
        title: 'Coherencia de estilo fijo',
        narrativeGoal: 'Prueba · Demostrar sistema visual consistente',
        narration: 'Cuando fijas una misma paleta y alternas ritmo corto con sonido limpio, el ojo no se desconecta.',
        visualPrompt: 'anime oscuro callejon lluvia luces neon',
        smartStockQuery: 'anime dark alley',
        videoMotionPrompt: 'Dramatic slow pull-back along moody rain-soaked anime alley with cyan neon reflections',
        durationSec: 4.5,
        mediaKind: 'image',
        mediaUrl: '/src/assets/images/scene_anime_dark_alley_1796371540897.jpg',
        mediaSource: 'Visual Studio',
        motion: 'zoom_out',
        sfxTag: 'pop',
        overlay: null,
      },
      {
        id: 'sc-4',
        order: 4,
        title: 'Cierre y llamada a la acción',
        narrativeGoal: 'Cierre · Impulsar guardado y acción final',
        narration: 'Aplica cortes limpios, subtítulos claros y exporta listo para publicar en menos de cinco minutos.',
        visualPrompt: 'finanzas boveda minimalista luces oscuras',
        smartStockQuery: 'finance vault dark',
        videoMotionPrompt: 'Minimalist architectural push-in into obsidian vault with dramatic key light beams',
        durationSec: 4.0,
        mediaKind: 'image',
        mediaUrl: '/src/assets/images/scene_finance_vault_minimal_1796371540701.jpg',
        mediaSource: 'Visual Studio',
        motion: 'zoom_in',
        sfxTag: 'riser',
        overlay: null,
      },
    ],
  };
}

const PROJECT_STORAGE_KEY = 'vf_studio_project_v2';

export function loadSavedStudioProject(): StudioProject {
  const fallback = createInitialStudioProject();
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(PROJECT_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as { schemaVersion?: number; project?: Partial<StudioProject> };
    const saved = parsed?.project;
    if (!saved || !Array.isArray(saved.scenes) || saved.scenes.length === 0) {
      return fallback;
    }
    const migratedScenes = saved.scenes.map((s, idx) => {
      const safeMediaUrl =
        typeof s.mediaUrl === 'string' && s.mediaUrl && !s.mediaUrl.startsWith('blob:')
          ? s.mediaUrl
          : STUDIO_LOCAL_MEDIA_LIBRARY[idx % STUDIO_LOCAL_MEDIA_LIBRARY.length].url;
      return {
        ...fallback.scenes[Math.min(idx, fallback.scenes.length - 1)],
        ...s,
        order: idx + 1,
        mediaUrl: safeMediaUrl,
        mediaKind: safeMediaUrl.startsWith('blob:') ? ('image' as const) : (s.mediaKind || 'image'),
      };
    });
    return {
      ...fallback,
      ...saved,
      watermark: { ...fallback.watermark, ...(saved.watermark || {}) },
      audio: {
        ...fallback.audio,
        ...(saved.audio || {}),
        // Strip transient blob: URLs safely across reloads; keep persisted Gateway /v1/media/uploads/ URLs
        voicePreviewUrl:
          saved.audio?.voicePreviewUrl && !saved.audio.voicePreviewUrl.startsWith('blob:')
            ? saved.audio.voicePreviewUrl
            : undefined,
      },
      scenes: migratedScenes,
    };
  } catch {
    return fallback;
  }
}

export function saveStudioProject(project: StudioProject): void {
  if (typeof window === 'undefined') return;
  try {
    const serializable: StudioProject = {
      ...project,
      audio: {
        ...project.audio,
        // Avoid blowing localStorage quota with multi-megabyte data:audio base64 strings; keep Gateway voiceAudioUrl
        voicePreviewUrl:
          project.audio.voicePreviewUrl && project.audio.voicePreviewUrl.length < 180_000
            ? project.audio.voicePreviewUrl
            : undefined,
      },
    };
    window.localStorage.setItem(
      PROJECT_STORAGE_KEY,
      JSON.stringify({ schemaVersion: 2, savedAt: new Date().toISOString(), project: serializable })
    );
  } catch {
    // Ignore quota errors gracefully
  }
}
