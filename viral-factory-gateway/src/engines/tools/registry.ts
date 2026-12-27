/**
 * Registro de herramientas y skills de VFS (v14.5). Cada herramienta externa (repositorio de GitHub, CLI, Space o motor
 * del Gateway) se describe con un MANIFIESTO declarativo: qué es, licencia, qué sabe hacer (capacidades), cuándo usarla,
 * qué agentes la usan, qué necesita (CPU/RAM/GPU/disco) y cómo se ejecuta. El manifiesto vive en el código del Gateway
 * (no se cargan ejecutables ni manifiestos de fuera): así ninguna herramienta puede ejecutar algo no declarado aquí.
 *
 * Tipos de ejecución:
 *  - gateway_engine: ya es un motor del Gateway (p. ej. Stickman) → se pide como trabajo normal de vídeo.
 *  - ffmpeg: filtros de FFmpeg (ya instalado) con argumentos fijos y validados.
 *  - local_cli: binario local en vendor/tools/<id>/, sin shell, en una carpeta de trabajo propia, con límite de tiempo.
 *  - hf_space: Space oficial de Hugging Face (GPU gratuita con cuota diaria).
 *  - internal: lógica del propio Gateway (p. ej. adquisición de medios con licencia).
 */
import fs from 'node:fs';
import path from 'node:path';

export type ToolCapability =
  | 'stickman_animation'
  | 'interpolate_video'
  | 'upscale_image'
  | 'transcribe_audio'
  | 'acquire_media'
  | 'analyze_scenes'
  | 'extract_clip';

export type AgentRole = 'guionista' | 'director' | 'productor' | 'calidad' | 'investigador';
export type ToolRuntimeKind = 'gateway_engine' | 'ffmpeg' | 'local_cli' | 'hf_space' | 'internal';

export interface ToolInputSpec {
  type: 'file' | 'string' | 'number' | 'enum' | 'boolean';
  required?: boolean;
  enum?: string[];
  min?: number;
  max?: number;
  /** file: tipos aceptados (extensiones). */
  accept?: string[];
  help: string;
}

export interface ToolManifest {
  id: string;
  name: string;
  repo?: string;
  license: string;
  commercialUse: 'yes' | 'conditional' | 'no';
  licenseNote?: string;
  category: 'acquisition' | 'animation' | 'enhance_image' | 'enhance_video' | 'audio' | 'character';
  capabilities: ToolCapability[];
  agents: AgentRole[];
  runtime: { kind: ToolRuntimeKind; engine?: string; dir?: string; exe?: { win32: string; linux: string }; space?: string };
  requirements: { cpu: string; ram: string; gpu: string; disk: string; network: boolean };
  cost: 'gratis' | 'cupo_gratis';
  inputs: Record<string, ToolInputSpec>;
  output: 'video' | 'image' | 'audio' | 'text' | 'media_list';
  whenToUse: string;
  whenNot: string;
  /** Instrucciones breves para los agentes (qué pedir y qué esperar). */
  instructions: string;
  /** Archivo de documentación del propio repositorio, si está instalado (se sirve como «instrucciones originales»). */
  docsFile?: string;
  evidence: 'real' | 'simulado' | 'sin_probar';
  evidenceNote: string;
}

export const VENDOR_DIR = path.resolve(process.cwd(), '..', 'vendor');

export const TOOL_MANIFESTS: ToolManifest[] = [
  {
    id: 'stickman', name: 'Stickman Video Director (B1 dibujo a línea)', repo: 'https://github.com/kaomei/stickman-video-director',
    license: 'MIT', commercialUse: 'yes', category: 'animation', capabilities: ['stickman_animation'], agents: ['director', 'productor'],
    runtime: { kind: 'gateway_engine', engine: 'stickman' },
    requirements: { cpu: '1 núcleo por escena', ram: '~300 MB', gpu: 'no', disk: '~60 MB con dependencias', network: false }, cost: 'gratis',
    inputs: { text: { type: 'string', required: true, help: 'Frase de la escena (3–400 caracteres).' }, aspectRatio: { type: 'enum', enum: ['9:16', '16:9'], help: 'Formato.' }, durationSec: { type: 'number', min: 2, max: 15, help: 'Duración en segundos.' } },
    output: 'video',
    whenToUse: 'Explicaciones, pasos, consejos y conceptos; respaldo antes de la tarjeta de texto.',
    whenNot: 'Escenas que piden realismo, personas reales o lugares concretos.',
    instructions: 'Devuelve un MP4 sin audio ni subtítulos con un personaje de palitos, un título corto y un objeto dibujado. VFS añade voz, música y subtítulos.',
    docsFile: path.join('stickman-video-director', 'skills', 'directing-stickman-videos', 'references', 'autopilot-runtime.md'),
    evidence: 'real', evidenceNote: 'Recorrido completo probado en Linux (Director → Stickman → exportación).',
  },
  {
    id: 'ffmpeg_minterpolate', name: 'Suavizado de movimiento (FFmpeg minterpolate)', repo: 'https://github.com/FFmpeg/FFmpeg',
    license: 'LGPL-2.1+ (FFmpeg)', commercialUse: 'yes', category: 'enhance_video', capabilities: ['interpolate_video'], agents: ['calidad', 'productor'],
    runtime: { kind: 'ffmpeg' },
    requirements: { cpu: 'medio (≈1–3 s por segundo de clip a 480p)', ram: '~200 MB', gpu: 'no', disk: 'temporal', network: false }, cost: 'gratis',
    inputs: { video: { type: 'file', required: true, accept: ['.mp4', '.webm', '.mov'], help: 'Clip subido al Gateway (/v1/media/uploads/…).' }, fps: { type: 'number', min: 24, max: 60, help: 'Fotogramas por segundo de salida (por defecto 30).' } },
    output: 'video',
    whenToUse: 'Clips de vídeo IA a 16–24 fps (Wan, LTX) que se ven a saltos: genera fotogramas intermedios por compensación de movimiento.',
    whenNot: 'Clips que ya van a 30 fps o más, o con cortes bruscos dentro (crea artefactos).',
    instructions: 'Interpola por compensación de movimiento (mci, aobmc, bidireccional). Mantiene la duración; solo sube los fps.',
    evidence: 'real', evidenceNote: 'Probado en Linux con FFmpeg real.',
  },
  {
    id: 'rife', name: 'RIFE (rife-ncnn-vulkan, modelo v4.6)', repo: 'https://github.com/nihui/rife-ncnn-vulkan',
    license: 'MIT', commercialUse: 'yes', category: 'enhance_video', capabilities: ['interpolate_video'], agents: ['calidad', 'productor'],
    runtime: { kind: 'local_cli', dir: 'tools/rife', exe: { win32: 'rife-ncnn-vulkan.exe', linux: 'rife-ncnn-vulkan' } },
    requirements: { cpu: 'bajo', ram: '~500 MB', gpu: 'Vulkan (sirve la gráfica integrada Intel)', disk: '~25 MB', network: false }, cost: 'gratis',
    inputs: { video: { type: 'file', required: true, accept: ['.mp4', '.webm', '.mov'], help: 'Clip subido al Gateway.' } },
    output: 'video',
    whenToUse: 'Igual que minterpolate pero con IA: mejor en movimientos grandes. Se prefiere si está instalado.',
    whenNot: 'Si no hay Vulkan en el PC.',
    instructions: 'Duplica los fotogramas con IA (RIFE v4.6). Se instala aparte (ver ESTADO_HERRAMIENTAS_V14_5.md).',
    evidence: 'sin_probar', evidenceNote: 'Integrado en código; pendiente de tu autorización para instalar (el zip oficial trae vcomp140.dll de Microsoft).',
  },
  {
    id: 'realesrgan', name: 'Real-ESRGAN (realesrgan-ncnn-vulkan)', repo: 'https://github.com/xinntao/Real-ESRGAN',
    license: 'BSD-3-Clause', commercialUse: 'yes', category: 'enhance_image', capabilities: ['upscale_image'], agents: ['calidad', 'productor'],
    runtime: { kind: 'local_cli', dir: 'tools/realesrgan', exe: { win32: 'realesrgan-ncnn-vulkan.exe', linux: 'realesrgan-ncnn-vulkan' } },
    requirements: { cpu: 'bajo', ram: '~600 MB', gpu: 'Vulkan (sirve la gráfica integrada Intel)', disk: '~45 MB', network: false }, cost: 'gratis',
    inputs: { image: { type: 'file', required: true, accept: ['.png', '.jpg', '.jpeg', '.webp'], help: 'Imagen subida al Gateway.' }, scale: { type: 'enum', enum: ['2', '4'], help: 'Factor (por defecto 2).' } },
    output: 'image',
    whenToUse: 'Imágenes IA pequeñas (p. ej. 576×1024 de FLUX gratis) antes de animarlas en 1080×1920.',
    whenNot: 'Imágenes que ya tienen la resolución final.',
    instructions: 'Aumenta la resolución con IA (realesrgan-x4plus; x2 con realesr-animevideov3).',
    evidence: 'sin_probar', evidenceNote: 'Integrado en código; pendiente de tu autorización para instalar (el zip oficial trae vcomp140.dll de Microsoft).',
  },
  {
    id: 'whisper_space', name: 'Whisper (Space oficial openai/whisper)', repo: 'https://github.com/openai/whisper',
    license: 'MIT', commercialUse: 'yes', category: 'audio', capabilities: ['transcribe_audio'], agents: ['guionista', 'investigador'],
    runtime: { kind: 'hf_space', space: 'https://openai-whisper.hf.space' },
    requirements: { cpu: 'no', ram: 'no', gpu: 'GPU gratuita de Hugging Face (cuota diaria)', disk: 'no', network: true }, cost: 'cupo_gratis',
    inputs: { media: { type: 'file', required: true, accept: ['.mp3', '.wav', '.m4a', '.mp4', '.webm', '.mov'], help: 'Audio o vídeo subido al Gateway (≤ 10 min).' }, task: { type: 'enum', enum: ['transcribe', 'translate'], help: 'Transcribir (idioma original) o traducir al inglés.' } },
    output: 'text',
    whenToUse: 'Sacar el texto de un vídeo o audio subido para usarlo como guion o subtítulos.',
    whenNot: 'La voz de VFS (Edge TTS ya da los tiempos exactos de cada palabra).',
    instructions: 'Devuelve el texto (sin tiempos por palabra). Para subtítulos, VFS reparte los tiempos por sílabas.',
    evidence: 'sin_probar', evidenceNote: 'API leída del Space real (/gradio_api/info); falta una transcripción real desde el Gateway.',
  },
  {
    id: 'media_acquire', name: 'Adquisición de medios con licencia (buscador de VFS)', license: 'código de VFS', commercialUse: 'yes',
    category: 'acquisition', capabilities: ['acquire_media'], agents: ['investigador', 'director'],
    runtime: { kind: 'internal' },
    requirements: { cpu: 'no', ram: 'no', gpu: 'no', disk: 'según descargas (≤ 120 MB por archivo)', network: true }, cost: 'gratis',
    inputs: { query: { type: 'string', required: true, help: 'Qué buscar.' }, type: { type: 'enum', enum: ['video', 'photo', 'audio', 'all'], help: 'Tipo.' }, aspect: { type: 'enum', enum: ['9:16', '16:9', '1:1'], help: 'Formato preferido.' }, minDurationSec: { type: 'number', min: 0, max: 600, help: 'Duración mínima (vídeo/audio).' }, maxDurationSec: { type: 'number', min: 1, max: 3600, help: 'Duración máxima.' }, limit: { type: 'number', min: 1, max: 10, help: 'Cuántos descargar (1–10).' } },
    output: 'media_list',
    whenToUse: 'Conseguir material real para escenas: busca en Pexels, Pixabay, Coverr, Unsplash, NASA, Wikimedia e Internet Archive.',
    whenNot: 'Contenido sin licencia clara: se descarta y se informa.',
    instructions: 'Solo descarga licencias que permiten reutilizar (licencias propias de Pexels/Pixabay/Unsplash/Coverr, dominio público, CC0, CC BY, CC BY-SA). Evita duplicados por huella SHA-256 y guarda autor, fuente, licencia y atribución junto a cada archivo.',
    evidence: 'simulado', evidenceNote: 'Probado con respuestas simuladas de las fuentes; en tu PC usa tus claves reales.',
  },
  {
    id: 'source_remix', name: 'Video Remix Pro: escenas, silencios, ganchos, reencuadre 9:16 y lotes', repo: 'https://github.com/FFmpeg/FFmpeg',
    license: 'LGPL-2.1+ (FFmpeg) / código de VFS', commercialUse: 'yes',
    category: 'enhance_video', capabilities: ['analyze_scenes', 'extract_clip'], agents: ['director', 'calidad', 'investigador'],
    runtime: { kind: 'ffmpeg' },
    requirements: { cpu: 'bajo (≈1–5 s según duración)', ram: '~200 MB', gpu: 'no', disk: 'temporal en uploads/', network: false }, cost: 'gratis',
    inputs: {
      video: { type: 'file', required: true, accept: ['.mp4', '.webm'], help: 'Vídeo fuente subido al Gateway (/v1/media/uploads/…).' },
      threshold: { type: 'number', min: 0.08, max: 0.85, help: 'Sensibilidad de detección de corte de escena (por defecto 0.28).' },
      startSec: { type: 'number', min: 0, max: 3600, help: 'Inicio del recorte en segundos.' },
      endSec: { type: 'number', min: 0.25, max: 3600, help: 'Fin del recorte en segundos.' },
    },
    output: 'video',
    whenToUse: 'Reutilizar un vídeo MP4 existente: detectar cortes visuales y silencios, puntuar ganchos virales, transcribir (aiEngine/whisper_space), recortar en lote con reencuadre 9:16 blur y loudnorm -14 LUFS, y vincular al guion del Director.',
    whenNot: 'Archivos sin pista de vídeo válida o cuando se desea generar material 100 % desde cero.',
    instructions: 'Se ejecuta vía POST /v1/media/uploads/:assetId/analyze-scenes, /extract-clip y /match-script. Los clips resultantes se registran en stateStore y entran como sceneOverrides en /v1/director/produce.',
    evidence: 'real', evidenceNote: 'Probado con FFmpeg y Fastify inject en Linux (source-remix.test.ts).',
  },
];

export function toolById(id: string): ToolManifest | undefined {
  return TOOL_MANIFESTS.find((t) => t.id === id);
}

/** Ruta del ejecutable de una herramienta local (solo dentro de vendor/tools/<id>/). */
export function localExe(t: ToolManifest, vendorDir = VENDOR_DIR): string | undefined {
  if (t.runtime.kind !== 'local_cli' || !t.runtime.dir || !t.runtime.exe) return undefined;
  const exe = process.platform === 'win32' ? t.runtime.exe.win32 : t.runtime.exe.linux;
  return path.join(vendorDir, t.runtime.dir, exe);
}

export function readToolDocs(t: ToolManifest, vendorDir = VENDOR_DIR, maxChars = 6000): string | undefined {
  if (!t.docsFile) return undefined;
  const p = path.join(vendorDir, t.docsFile);
  try {
    return fs.readFileSync(p, 'utf8').slice(0, maxChars);
  } catch {
    return undefined;
  }
}
