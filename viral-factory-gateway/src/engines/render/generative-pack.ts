// Ruta de VÍDEO GENERATIVO gratis: el Gateway prepara el "paquete" (prompts visuales en inglés + cuaderno de Kaggle), y después
// recibe el .zip de clips generados, los extrae, los acaba (resolución, fps, nitidez, ping-pong) y los entrega listos para el montaje.
// HONESTO: el cuaderno NO se ha ejecutado nunca en una GPU; los clips de las pruebas son falsos. Los prompts salen de un diccionario
// de temas (no de una traducción literal) y los que no encajan en ningún tema se marcan para revisión.
import { spawn, spawnSync } from 'node:child_process';
import zlib from 'node:zlib';

// ── Prompts visuales ─────────────────────────────────────────────────────────────────────────────────────────────
interface Theme { re: RegExp; imagery: string; stock: string }
const THEMES: Theme[] = [
  { re: /\b(ciudad|urban\w*|calle|rascacielos|avenida)\b/, imagery: 'a modern city street at night with glowing neon signs and wet asphalt reflections', stock: 'city street night' },
  { re: /\b(lluvia|llueve|tormenta)\b/, imagery: 'steady rain falling, droplets and reflections on the ground', stock: 'rain' },
  { re: /\b(montan\w*|cumbre|sendero|camino)\b/, imagery: 'a wide mountain landscape with layered ridges and soft mist', stock: 'mountain landscape' },
  { re: /\b(amanecer|atardecer|sol|horizonte|luz dorada)\b/, imagery: 'golden sunrise light spilling over the horizon', stock: 'sunrise horizon' },
  { re: /\b(mar|oceano|playa|olas?|agua)\b/, imagery: 'ocean waves rolling onto a beach', stock: 'ocean waves' },
  { re: /\b(bosque|naturaleza|arbol\w*|selva)\b/, imagery: 'a lush forest with sunbeams through the trees', stock: 'forest' },
  { re: /\b(noche|estrellas?|cielo)\b/, imagery: 'a clear night sky full of stars', stock: 'night sky stars' },
  { re: /\b(tecnolog\w*|digital|algoritmo|datos|inteligencia artificial|\bia\b|sistema|red(es)? neuronal\w*)\b/, imagery: 'glowing data streams and a futuristic digital interface in a dark room', stock: 'technology digital' },
  { re: /\b(redes sociales|redes|instagram|tiktok|youtube|seguidores|viral|contenido|publica\w*)\b/, imagery: 'a creator filming content with a phone on a tripod, soft ring light', stock: 'content creator' },
  { re: /\b(crecer|crece|crecimiento|exito|resultados?|metricas?|ventas|negocio|empresa|emprend\w*)\b/, imagery: 'a business team looking at rising charts on a large screen in a bright modern office', stock: 'business growth' },
  { re: /\b(dinero|ingresos|ganar|ganancias|inversi\w*|ahorr\w*)\b/, imagery: 'close-up of hands counting money on a desk, warm light', stock: 'money' },
  { re: /\b(trabajo|oficina|reunion|equipo|proyecto)\b/, imagery: 'people collaborating around a table in a modern office', stock: 'office teamwork' },
  { re: /\b(escrib\w*|guion|idea|ideas|historia|cuenta|aprend\w*|estudi\w*|libro\w*)\b/, imagery: 'a person writing ideas in a notebook at a wooden desk, warm lamp light', stock: 'writing notebook' },
  { re: /\b(camina\w*|viaj\w*|recorr\w*|aventura|libertad)\b/, imagery: 'a lone traveler walking along a path, seen from behind', stock: 'traveler walking' },
  { re: /\b(corre\w*|deporte|entren\w*|gimnasio|fuerza|disciplina|constancia)\b/, imagery: 'an athlete training with determination, dramatic side light', stock: 'athlete training' },
  { re: /\b(cafe|manana|desayuno|rutina|habito\w*)\b/, imagery: 'a steaming cup of coffee on a table by a window in the morning', stock: 'coffee morning' },
  { re: /\b(familia|amigos?|juntos|comunidad|personas|gente)\b/, imagery: 'friends laughing together outdoors in warm natural light', stock: 'friends laughing' },
  { re: /\b(comida|cocin\w*|receta|restaurante)\b/, imagery: 'a chef plating a colorful dish in a professional kitchen', stock: 'chef cooking' },
  { re: /\b(coche|auto|carro|moto|carretera|velocidad)\b/, imagery: 'a car driving on an open road at golden hour, motion blur', stock: 'car road' },
  { re: /\b(miedo|tension|misterio|oscur\w*|secreto)\b/, imagery: 'a dark moody corridor with dramatic shadows and drifting fog', stock: 'dark corridor' },
  { re: /\b(feliz|alegr\w*|celebr\w*|fiesta|logro|meta)\b/, imagery: 'people celebrating with confetti and big smiles', stock: 'celebration' },
  { re: /\b(cohete|despega\w*|espacio|orbita|estrellas?|galaxia|cosmos|planeta\w*)\b/, imagery: 'a bright rocket launching amidst clouds of fire toward the stars in a starry night sky', stock: 'rocket launch stars' },
  { re: /\b(dragon\w*|criatura|cristal|fantasia|magia|niebla)\b/, imagery: 'a translucent crystal dragon flying over mist-covered mountain peaks in dramatic lighting', stock: 'dragon mountain mist' },
  { re: /\b(tren|ferrocarril|puente|rieles|via)\b/, imagery: 'a sleek high-speed train crossing an illuminated bridge over water in gentle rain', stock: 'train bridge rain' },
  { re: /\b(laboratorio|esfera|energia|experimento|ciencia|cientific\w*)\b/, imagery: 'a glowing blue energy sphere rotating slowly in the air inside a quiet modern laboratory', stock: 'laboratory energy sphere' },
];
const CAMERA = ['slow push-in', 'slow pan to the right', 'gentle dolly forward', 'slow tilt up', 'slow orbit around the subject', 'handheld subtle drift'];
export const PROMPT_STYLE = 'cinematic, high quality, realistic lighting, sharp focus across the scene, smooth natural camera motion, detailed';
export const NEGATIVE_PROMPT = 'worst quality, inconsistent motion, blurry, jittery, distorted, text, watermark, logo, subtitles';

const norm = (s: string) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Prompt visual en inglés para una escena. `needsReview` = ningún tema encajó: el usuario debe escribirlo/ajustarlo. */
export function buildVisualPrompt(text: string, index: number): { prompt: string; needsReview: boolean; themes: number } {
  const t = norm(text);
  const hits = THEMES.filter((th) => th.re.test(t)).slice(0, 2);
  const imagery = hits.length ? hits.map((h) => h.imagery).join(', ') : 'an abstract cinematic scene with soft light and gentle motion';
  return { prompt: `${imagery}, ${CAMERA[index % CAMERA.length]}, ${PROMPT_STYLE}`, needsReview: hits.length === 0, themes: hits.length };
}

/** Búsqueda corta en inglés para vídeo de archivo (stock). `undefined` si ningún tema encaja (se usará el texto de la escena). */
export function stockQueryFor(text: string): string | undefined {
  const t = norm(text);
  const hit = THEMES.find((th) => th.re.test(t));
  return hit?.stock;
}

// ── Escenas y cuaderno ───────────────────────────────────────────────────────────────────────────────────────────
export interface GenerativeScene {
  index: number;
  file: string;
  text: string;
  visual: string;
  needsReview: boolean;
  width: number;
  height: number;
  num_frames: number;
  seed: number;
  durationSec: number;
}

/** LTX-Video: ancho y alto múltiplos de 32 y fotogramas = 8k+1. */
export function generativeSize(aspect: '9:16' | '16:9'): { width: number; height: number } {
  return aspect === '16:9' ? { width: 832, height: 480 } : { width: 480, height: 832 };
}
export function generativeFrames(durationSec: number, fps = 24, maxFrames = 161): number {
  const want = Math.max(49, Math.ceil(durationSec * fps));
  return Math.min(maxFrames, 8 * Math.ceil((want - 1) / 8) + 1);
}

export function buildGenerativeScenes(
  plan: Array<{ index?: number; text: string; durationSec: number }>,
  aspect: '9:16' | '16:9',
  overrides: Array<string | null | undefined> = []
): GenerativeScene[] {
  const { width, height } = generativeSize(aspect);
  return plan.map((s, i) => {
    const auto = buildVisualPrompt(s.text, i);
    const custom = String(overrides[i] ?? '').trim().slice(0, 600);
    return {
      index: i + 1,
      file: `clip_${String(i + 1).padStart(2, '0')}.mp4`,
      text: s.text,
      visual: custom || auto.prompt,
      needsReview: custom ? false : auto.needsReview,
      width,
      height,
      num_frames: generativeFrames(s.durationSec),
      seed: 1000 + i,
      durationSec: s.durationSec,
    };
  });
}

const asciiJson = (v: unknown) => JSON.stringify(v, null, 2).replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const lines = (s: string) => s.split('\n').map((l, i, a) => (i < a.length - 1 ? l + '\n' : l));
const mdCell = (s: string) => ({ cell_type: 'markdown', metadata: {}, source: lines(s) });
const codeCell = (s: string) => ({ cell_type: 'code', metadata: {}, execution_count: null, outputs: [], source: lines(s) });

export function buildKaggleNotebook(scenes: GenerativeScene[], opts: { steps?: number; model?: string } = {}) {
  const steps = opts.steps ?? 30;
  const model = opts.model ?? 'Lightricks/LTX-Video';
  const slim = scenes.map(({ index, file, text, visual, width, height, num_frames, seed }) => ({ index, file, text, visual, width, height, num_frames, seed }));
  return {
    cells: [
      mdCell(`# Viral Factory Studio · clips de vídeo generativo (Kaggle, GPU gratis)\n\n**Estado: BORRADOR SIN PROBAR.** Lo escribió Claude sin poder ejecutarlo (sin GPU ni acceso a estos servicios); puede necesitar ajustes la primera vez.\n\nAntes: **Accelerator → GPU (T4 x2 o P100)** e **Internet → On** (Kaggle pide verificar tu teléfono). Luego *Run All*. Al terminar, descarga \`vfs_clips.zip\` desde la pestaña **Output** y súbelo en el Studio (Vídeo generativo → Importar clips).\n\nModelo: \`${model}\` (pesos abiertos; revisa su licencia antes de uso comercial). Si la sesión se corta, vuelve a ejecutar: los clips ya hechos se saltan.`),
      codeCell('!pip -q install -U "diffusers>=0.32" transformers accelerate sentencepiece imageio imageio-ffmpeg protobuf'),
      codeCell(`# ── Escenas (puedes editar los prompts "visual", en inglés) ──\nSCENES = ${asciiJson(slim)}\n\nMODEL_ID = ${JSON.stringify(model)}\nSTEPS = ${steps}          # menos pasos = más rápido y algo peor\nFPS = 24\nNEGATIVE = ${JSON.stringify(NEGATIVE_PROMPT)}\nMAX_MINUTES = 660         # se detiene antes de que Kaggle corte la sesión (12 h)\nDTYPE = "bfloat16"        # si da error o sale negro, prueba "float16"`),
      codeCell(`import torch, time, os, json, gc\nfrom diffusers import LTXPipeline\nfrom diffusers.utils import export_to_video\n\nassert torch.cuda.is_available(), "No hay GPU: activa Accelerator -> GPU en la configuración del cuaderno."\ndtype = getattr(torch, DTYPE)\npipe = LTXPipeline.from_pretrained(MODEL_ID, torch_dtype=dtype)\npipe.enable_model_cpu_offload()      # cabe en 16 GB a costa de velocidad\ntry:\n    pipe.vae.enable_tiling()\nexcept Exception as e:\n    print("sin tiling:", e)\nprint("modelo cargado:", MODEL_ID, DTYPE, torch.cuda.get_device_name(0))`),
      codeCell(`OUT = "/kaggle/working/clips"\nos.makedirs(OUT, exist_ok=True)\nt_start = time.time()\nmanifest = []\nfor sc in SCENES:\n    path = os.path.join(OUT, sc["file"])\n    if os.path.exists(path) and os.path.getsize(path) > 10_000:\n        print("ya existe, se salta:", sc["file"]); manifest.append({"file": sc["file"], "status": "ok", "skipped": True}); continue\n    if (time.time() - t_start) / 60 > MAX_MINUTES:\n        print("tiempo agotado; vuelve a ejecutar para continuar"); break\n    t0 = time.time()\n    try:\n        gen = torch.Generator(device="cpu").manual_seed(int(sc["seed"]))\n        frames = pipe(\n            prompt=sc["visual"], negative_prompt=NEGATIVE,\n            width=int(sc["width"]), height=int(sc["height"]), num_frames=int(sc["num_frames"]),\n            num_inference_steps=STEPS, generator=gen,\n        ).frames[0]\n        export_to_video(frames, path, fps=FPS)\n        manifest.append({"file": sc["file"], "status": "ok", "seconds": round(time.time() - t0)})\n        print(f"OK {sc['file']} en {round(time.time() - t0)} s")\n    except Exception as e:\n        manifest.append({"file": sc["file"], "status": "error", "error": str(e)[:300]})\n        print("ERROR", sc["file"], str(e)[:300])\n    gc.collect(); torch.cuda.empty_cache()\njson.dump(manifest, open(os.path.join(OUT, "manifest.json"), "w"), indent=2)`),
      codeCell('import shutil\nshutil.make_archive("/kaggle/working/vfs_clips", "zip", OUT)\nprint("Listo: descarga vfs_clips.zip desde la pestaña Output")'),
    ],
    metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' } },
    nbformat: 4,
    nbformat_minor: 5,
  };
}

// ── Lector de .zip (sin dependencias; solo clip_NN.mp4) ──────────────────────────────────────────────────────────
export const CLIP_NAME_RE = /^clip_(\d{1,3})\.mp4$/i;
export interface ZipClip { scene: number; name: string; data: Buffer }
export interface ZipReadResult { clips: ZipClip[]; ignored: string[] }

export function readClipsFromZip(buf: Buffer, limits = { maxEntries: 400, maxClipBytes: 60 * 1024 * 1024, maxTotalBytes: 300 * 1024 * 1024 }): ZipReadResult {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('el archivo no es un .zip válido');
  const total = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || off === 0xffffffff) throw new Error('.zip de formato ZIP64 no admitido (usa un .zip normal)');
  if (total > limits.maxEntries) throw new Error(`el .zip tiene demasiadas entradas (${total})`);
  const clips: ZipClip[] = []; const ignored: string[] = []; let bytes = 0;
  for (let n = 0; n < total; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error('directorio del .zip dañado');
    const flags = buf.readUInt16LE(off + 8), method = buf.readUInt16LE(off + 10);
    const comp = buf.readUInt32LE(off + 20), uncomp = buf.readUInt32LE(off + 24);
    const nl = buf.readUInt16LE(off + 28), el = buf.readUInt16LE(off + 30), cl = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nl).replace(/\\/g, '/');
    off += 46 + nl + el + cl;
    const base = name.split('/').pop() || '';
    const m = CLIP_NAME_RE.exec(base);
    if (name.endsWith('/') || !m) { if (base && base !== 'manifest.json') ignored.push(base); continue; }
    if (flags & 1) { ignored.push(`${base} (cifrado)`); continue; }
    if (uncomp > limits.maxClipBytes) { ignored.push(`${base} (supera ${Math.round(limits.maxClipBytes / 1048576)} MB)`); continue; }
    bytes += uncomp; if (bytes > limits.maxTotalBytes) throw new Error('el .zip descomprimido es demasiado grande');
    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) throw new Error('entrada local del .zip dañada');
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(start, start + comp);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: limits.maxClipBytes });
    else { ignored.push(`${base} (compresión no admitida)`); continue; }
    if (data.length < 1000 || data.subarray(4, 8).toString() !== 'ftyp') { ignored.push(`${base} (no parece un MP4)`); continue; }
    clips.push({ scene: Number(m[1]), name: `clip_${m[1].padStart(2, '0')}.mp4`, data });
  }
  clips.sort((a, b) => a.scene - b.scene);
  return { clips, ignored };
}

// ── Acabado de clips ─────────────────────────────────────────────────────────────────────────────────────────────
export interface FinishParams {
  inputPath: string;
  outputPath: string;
  width: number;
  height: number;
  /** Duración que necesita la escena; si el clip es más corto se hace ping-pong (adelante+atrás) para que el bucle no dé saltos. */
  targetSec: number;
  inputSec: number;
}

/** Argumentos de FFmpeg (puros). Reverse sobre la resolución original (antes de ampliar) para no gastar memoria. */
export function buildFinishArgs(p: FinishParams): string[] {
  const W = Math.round(p.width / 2) * 2, H = Math.round(p.height / 2) * 2;
  const pingpong = p.inputSec + 0.05 < p.targetSec;
  const head = pingpong ? '[0:v]split[a][b];[b]reverse[r];[a][r]concat=n=2:v=1:a=0[pp];[pp]' : '[0:v]';
  const chain = `${head}fps=30,scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},hqdn3d=1.2:1.2:3:3,unsharp=5:5:0.5:5:5:0.0,noise=alls=3:allf=t,setsar=1,format=yuv420p[out]`;
  return ['-hide_banner', '-nostats', '-loglevel', 'error', '-y', '-i', p.inputPath, '-filter_complex', chain, '-map', '[out]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-movflags', '+faststart', '-an', p.outputPath];
}

export function probeDurationSec(ffprobeBin: string, file: string, ffmpegBin?: string): number {
  const r = spawnSync(ffprobeBin, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  let d = Number.parseFloat(String(r.stdout || '').trim());
  if ((!Number.isFinite(d) || d <= 0) && ffmpegBin) {
    // Respaldo: si ffprobe no existe junto a ffmpeg, FFmpeg imprime la duración en su cabecera ("Duration: 00:00:02.00").
    const f = spawnSync(ffmpegBin, ['-hide_banner', '-i', file], { encoding: 'utf8' });
    const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(f.stderr || ''));
    if (m) d = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  if (!Number.isFinite(d) || d <= 0) throw new Error('no se pudo leer la duración del clip (¿vídeo dañado?)');
  return d;
}

export function finishClip(ffmpegBin: string, p: FinishParams, timeoutMs = 180_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, buildFinishArgs(p), { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', (d) => { err = (err + String(d)).slice(-500); });
    const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error('el acabado del clip tardó demasiado')); }, timeoutMs);
    proc.on('error', (e) => { clearTimeout(timer); reject(new Error(`FFmpeg no se pudo ejecutar: ${e.message}`)); });
    proc.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`FFmpeg terminó con código ${code}: ${err.replace(/\s+/g, ' ').slice(-160)}`)); });
  });
}
