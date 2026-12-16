// Stickman Video Director (MIT, github.com/kaomei/stickman-video-director) como motor de animación de VFS (v14.4).
// No es otro servicio ni otro Gateway: es un adaptador más del registro de motores. Cada trabajo lanza, en un proceso hijo
// de Node, el trabajador `tools/stickman/render-scene.mjs`, que usa el motor de dibujo ORIGINAL del repositorio (estilo B1
// «Minimal Line Art»: papel con rejilla, personaje de palitos con tres poses, props dibujados a mano) y entrega un MP4 sin
// audio ni subtítulos: la voz, la música y los subtítulos los pone el montaje de VFS.
// Coste: 0 USD. Sin red, sin claves. Necesita la carpeta del repositorio con sus dependencias (`Instalar Stickman.bat`).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import type {
  VideoGenerationInput,
  VideoGenerationProviderAdapter,
  VideoJobPollResult,
  VideoJobSubmitResult,
  VideoModelSpec,
} from '../../render/video-gen-adapter.js';
import { LOCAL_UPLOAD_DIR, resolveSafeFile } from '../../render/ffmpeg-local.js';

export const STICKMAN_MODEL = 'stickman/b1-minimal';
export const STICKMAN_DEFAULT_DIR = path.resolve(process.cwd(), '..', 'vendor', 'stickman-video-director', 'skills', 'directing-stickman-videos');
export const STICKMAN_WORKER = path.resolve(process.cwd(), 'tools', 'stickman', 'render-scene.mjs');

/** Duración máxima de una escena de palitos (s). Una escena con voz larga no debe quedar en bucle ni a cámara lenta. */
export const STICKMAN_MAX_SEC = 30;

export type StickmanProp = 'idea' | 'time' | 'camera' | 'video' | 'note' | 'code' | 'script' | 'social';
export interface StickmanSpec { aspect: '9:16' | '16:9'; durationSec: number; title: string; prop: StickmanProp; pose: 0 | 1 | 2 }

const norm = (t: string) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const PROP_RULES: Array<[RegExp, StickmanProp]> = [
  [/\b(redes|youtube|tiktok|instagram|seguidor|viral|canal|suscri|likes?|publica)/, 'social'],
  [/\b(video|grabar|grabacion|pelicula|contenido|editar|edicion)/, 'video'],
  [/\b(foto|camara|imagen|retrato)/, 'camera'],
  [/\b(codigo|program|software|app|aplicacion|tecnolog|ordenador|computador|internet|web)/, 'code'],
  [/\b(guion|texto|escrib|libro|leer|lectura|estudi|aprend|curso|clase|examen)/, 'script'],
  [/\b(tiempo|dia|dias|semana|mes|meses|ano|anos|hora|horas|calendario|rutina|habito|constancia|manana|plazo|fecha)/, 'time'],
  [/\b(paso|pasos|consejo|lista|nota|apunt|primero|despues|por ultimo|clave|regla|truco|metodo)/, 'note'],
];

const LEAD_RE = /^(primero|segundo|tercero|despues|luego|ademas|entonces|finalmente|por ultimo|por eso|asi que|y|pero|o sea|en resumen|recuerda|ojo)[,:]?\s+/i;
const STOP_END = new Set(['un', 'una', 'unos', 'unas', 'el', 'la', 'los', 'las', 'lo', 'de', 'del', 'a', 'al', 'en', 'con', 'por', 'para', 'que', 'y', 'o', 'su', 'sus', 'tu', 'tus', 'mi', 'mis', 'se', 'te', 'me', 'es', 'no', 'cada', 'muy', 'mas', 'tan', 'sin', 'como']);

/** Título corto (≤ 4 palabras / 22 letras, una línea) de la primera frase, sin muletillas iniciales ni palabras sueltas al final. */
export function stickmanTitle(sceneText: string): string {
  const first = String(sceneText || '').split(/[.!?¡¿:;]/).map((s) => s.trim()).find((s) => s.length > 2) || String(sceneText || '');
  let clean = first.replace(/["“”«»()[\]]/g, '').trim();
  for (let i = 0; i < 2; i++) {
    const m = norm(clean).match(LEAD_RE);
    if (!m) break;
    clean = clean.slice(m[0].length).trim();
  }
  const words = clean.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (const w of words) {
    if ([...out, w].join(' ').length > 22 || out.length >= 4) break;
    out.push(w);
  }
  while (out.length > 1 && STOP_END.has(norm(out[out.length - 1]))) out.pop();
  return (out.join(' ') || 'IDEA').toUpperCase();
}

/** Spec de una escena para el trabajador (lógica pura, probada). */
export function stickmanSpecFor(sceneText: string, aspect: string, durationSec: number): StickmanSpec {
  const t = norm(sceneText);
  const prop = PROP_RULES.find(([re]) => re.test(t))?.[1] ?? 'idea';
  const pose: 0 | 1 | 2 = /(\?|por que|duda|pregunta|no se|quiza|tal vez|pensar|piensa)/.test(t)
    ? 2
    : /(!|miedo|error|cuidado|nunca|peligro|estres|urgente|problema|panico|deuda)/.test(t) ? 1 : ([...t].reduce((a, c) => a + c.charCodeAt(0), 0) % 2 === 0 ? 0 : 2);
  return { aspect: aspect === '9:16' ? '9:16' : '16:9', durationSec: Math.max(2, Math.min(STICKMAN_MAX_SEC, Number(durationSec) || 4)), title: stickmanTitle(sceneText), prop, pose };
}

/** ¿Está instalado el repositorio con sus dependencias nativas? */
export function stickmanInstalled(dir: string): { ok: boolean; reason?: string } {
  if (!fs.existsSync(path.join(dir, 'scripts', 'autopilot-render.mjs'))) return { ok: false, reason: `falta la carpeta del repositorio (${dir})` };
  if (!fs.existsSync(path.join(dir, 'node_modules', '@napi-rs', 'canvas'))) return { ok: false, reason: 'faltan sus dependencias: ejecuta «Instalar Stickman.bat»' };
  if (!fs.existsSync(STICKMAN_WORKER)) return { ok: false, reason: 'falta tools/stickman/render-scene.mjs en el Gateway' };
  return { ok: true };
}

/** ffprobe junto a ffmpeg (misma carpeta; en Windows ffprobe.exe). Si no existe, se deja «ffprobe» del PATH. */
export function ffprobeNextTo(ffmpegBin: string): string {
  const dir = path.dirname(ffmpegBin || '');
  const base = path.basename(ffmpegBin || '').replace(/ffmpeg/i, 'ffprobe');
  const cand = dir && dir !== '.' ? path.join(dir, base || 'ffprobe') : '';
  return cand && fs.existsSync(cand) ? cand : 'ffprobe';
}

export interface StickmanClipCheck { ok: boolean; reason?: string; width?: number; height?: number; durationSec?: number; fps?: number; codec?: string; bytes?: number }

/**
 * Validación del clip ANTES de entregarlo al montaje (ffprobe): existe y no está vacío, trae una pista de vídeo H.264
 * yuv420p, la orientación es la pedida (9:16 vertical, 16:9 horizontal), unos 30 fps y dura al menos lo que pide la
 * escena. Un archivo vacío, cortado o corrupto se rechaza y la escena pasa al siguiente método de respaldo.
 */
export async function validateStickmanClip(file: string, spec: Pick<StickmanSpec, 'aspect' | 'durationSec'>, ffprobeBin: string): Promise<StickmanClipCheck> {
  let bytes = 0;
  try { bytes = fs.statSync(file).size; } catch { return { ok: false, reason: 'el trabajador no dejó el archivo MP4' }; }
  if (bytes < 4096) return { ok: false, reason: `MP4 vacío o incompleto (${bytes} bytes)`, bytes };
  let info: { streams?: Array<Record<string, unknown>>; format?: { duration?: string } };
  try {
    const stdout = await new Promise<string>((resolve, reject) =>
      execFile(ffprobeBin, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { timeout: 30_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (e, out) => (e ? reject(e) : resolve(String(out))))
    );
    info = JSON.parse(stdout);
  } catch (e) {
    return { ok: false, reason: `ffprobe no puede leer el MP4 (${e instanceof Error ? e.message.slice(0, 80) : 'error'})`, bytes };
  }
  const v = (info.streams || []).find((x) => x.codec_type === 'video');
  if (!v) return { ok: false, reason: 'el MP4 no tiene pista de vídeo', bytes };
  const width = Number(v.width) || 0, height = Number(v.height) || 0, codec = String(v.codec_name || '');
  const [fn, fd] = String(v.avg_frame_rate || v.r_frame_rate || '0/1').split('/').map(Number);
  const fps = fd ? Math.round((fn / fd) * 100) / 100 : 0;
  const durationSec = Math.round((Number(info.format?.duration) || Number(v.duration) || 0) * 100) / 100;
  const base = { width, height, durationSec, fps, codec, bytes };
  if (codec !== 'h264' || String(v.pix_fmt) !== 'yuv420p') return { ok: false, reason: `códec inesperado (${codec}/${String(v.pix_fmt)})`, ...base };
  if (!width || !height || (spec.aspect === '9:16') !== (height > width)) return { ok: false, reason: `orientación incorrecta (${width}×${height} para ${spec.aspect})`, ...base };
  if (fps < 24 || fps > 61) return { ok: false, reason: `fps fuera de rango (${fps})`, ...base };
  if (durationSec < spec.durationSec - 0.25) return { ok: false, reason: `clip más corto que la escena (${durationSec} s de ${spec.durationSec} s)`, ...base };
  return { ok: true, ...base };
}

/** rmSync que no lanza (en Windows un archivo aún abierto da EBUSY): limpiar nunca debe tumbar el trabajo. */
const removeQuietly = (f: string) => { try { fs.rmSync(f, { force: true }); } catch { /* se ignora */ } };

interface Pending { promise: Promise<VideoJobPollResult>; result?: VideoJobPollResult }

export class StickmanVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'stickman';
  private readonly jobs = new Map<string, Pending>();
  private running = 0;

  constructor(
    private readonly opts: { dir: string; ffmpegBin: string; nodeBin?: string; worker?: string; timeoutMs?: number; maxParallel?: number }
  ) {}

  isConfigured(): boolean {
    return stickmanInstalled(this.opts.dir).ok;
  }

  status(): { ok: boolean; reason?: string; dir: string } {
    return { ...stickmanInstalled(this.opts.dir), dir: this.opts.dir };
  }

  listModels(): VideoModelSpec[] {
    return [{
      id: STICKMAN_MODEL, provider: 'stickman' as never, label: 'Stickman Video Director · B1 dibujo a línea (animación de palitos, tu PC)',
      mode: 'text_to_video' as never, supportedDurationsSec: [3, 5, 8, 12], supportedAspectRatios: ['9:16', '16:9'] as never, requiresImageUrl: false,
      notes: 'Animación explicativa con personaje de palitos, título y objeto dibujado a mano. Local y gratis. Sin audio: VFS añade voz, música y subtítulos.',
    }];
  }

  async submit(input: VideoGenerationInput): Promise<VideoJobSubmitResult> {
    const inst = stickmanInstalled(this.opts.dir);
    if (!inst.ok) throw new Error(`Stickman no disponible: ${inst.reason}.`);
    const scene = String(input.voiceoverText || input.prompt || '').trim();
    if (scene.length < 3) throw new Error('Stickman necesita el texto de la escena.');
    const spec = stickmanSpecFor(scene, String(input.aspectRatio || '9:16'), Number(input.duration ?? input.durationSec) || 4);
    const jobId = `stk_${crypto.randomBytes(6).toString('hex')}`;
    const pending: Pending = { promise: this.run(jobId, spec) };
    pending.promise.then((r) => { pending.result = r; });
    this.jobs.set(jobId, pending);
    if (this.jobs.size > 200) this.jobs.delete(this.jobs.keys().next().value as string);
    const statusUrl = `stickman://${jobId}`;
    return { provider: 'stickman' as never, model: STICKMAN_MODEL, externalJobId: jobId, status: 'processing', statusUrl, responseUrl: statusUrl, enrichedPrompt: `${spec.title} · pose ${spec.pose} · ${spec.prop}` };
  }

  private async run(jobId: string, spec: StickmanSpec): Promise<VideoJobPollResult> {
    // Cola sencilla: el dibujo usa CPU; como mucho N a la vez para no ahogar el montaje.
    while (this.running >= (this.opts.maxParallel ?? 2)) await new Promise((r) => setTimeout(r, 300));
    this.running += 1;
    const work = path.join(LOCAL_UPLOAD_DIR, `${jobId}.spec.json`);
    const out = resolveSafeFile(LOCAL_UPLOAD_DIR, `${jobId}.mp4`);
    // Tiempo límite proporcional a la duración (el dibujo es ~1/3 del tiempo real en un PC modesto); el trabajador se
    // corta a sí mismo (y a su FFmpeg) un poco antes, para que en Windows no quede ningún proceso huérfano.
    const limitMs = this.opts.timeoutMs ?? Math.max(180_000, spec.durationSec * 12_000);
    try {
      fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
      fs.writeFileSync(work, JSON.stringify(spec));
      const line = await new Promise<string>((resolve, reject) => {
        const child = spawn(this.opts.nodeBin || process.execPath, [this.opts.worker || STICKMAN_WORKER, '--skill', this.opts.dir, '--spec', work, '--out', out, '--timeout-ms', String(Math.max(5_000, limitMs - 5_000))], {
          env: { ...process.env, FFMPEG: this.opts.ffmpegBin, FFPROBE: ffprobeNextTo(this.opts.ffmpegBin) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
        });
        let stdout = '', stderr = '';
        const timer = setTimeout(() => { child.kill(); reject(new Error('el dibujo tardó demasiado')); }, limitMs);
        child.stdout.on('data', (b) => { stdout += b; });
        child.stderr.on('data', (b) => { stderr = (stderr + b).slice(-600); });
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('close', () => { clearTimeout(timer); resolve(stdout.trim().split('\n').pop() || stderr || 'sin salida'); });
      });
      let res: { ok?: boolean; error?: string; durationSec?: number; width?: number; height?: number };
      try { res = JSON.parse(line); } catch { throw new Error(line.slice(0, 200)); }
      if (!res.ok) throw new Error(res.error || 'el trabajador falló');
      const check = await validateStickmanClip(out, spec, ffprobeNextTo(this.opts.ffmpegBin));
      if (!check.ok) throw new Error(`clip rechazado por la validación: ${check.reason}`);
      return {
        status: 'completed', progress: 100, videoUrl: `/v1/media/uploads/${jobId}.mp4`, contentType: 'video/mp4', fileSize: check.bytes,
        logs: [`Animación de palitos dibujada (B1, ${check.width}×${check.height}, ${check.durationSec} s, ${check.fps} fps, ${check.codec}): «${spec.title}», pose ${spec.pose}, objeto ${spec.prop}. Validada con ffprobe.`],
        raw: { engine: 'stickman-video-director', style: 'B1', license: 'MIT', spec, validation: check },
      };
    } catch (err) {
      removeQuietly(out);
      return { status: 'failed', progress: 0, logs: [], error: `Stickman: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) };
    } finally {
      removeQuietly(work);
      this.running -= 1;
    }
  }

  async poll(meta: { externalJobId?: string; statusUrl?: string }): Promise<VideoJobPollResult> {
    const id = meta.externalJobId || String(meta.statusUrl || '').replace('stickman://', '');
    const p = this.jobs.get(id);
    if (!p) return { status: 'failed', progress: 0, logs: [], error: 'Trabajo de Stickman desconocido (¿se reinició el Gateway?).' };
    return p.result ?? { status: 'processing', progress: 50, logs: ['Dibujando la animación de palitos…'] };
  }

  async wait(jobId: string): Promise<VideoJobPollResult | undefined> {
    return this.jobs.get(jobId)?.promise;
  }

  async cancel(): Promise<boolean> {
    return false;
  }
}
