#!/usr/bin/env node
// Genera el cuaderno de Kaggle que crea los clips de vídeo con IA GENERATIVA (modelo abierto LTX-Video) para las escenas de tu guion.
// Sin dependencias. Uso:
//   set VF_TOKEN=<tu token del Gateway>          (variable de entorno; este script NUNCA lo imprime)
//   node make_notebook.mjs --script guion.txt [--aspect 9:16|16:9] [--gateway http://127.0.0.1:8787] [--out vfs_kaggle_clips.ipynb]
// o, sin Gateway, con tus propias escenas:   node make_notebook.mjs --scenes scenes.json
// Además escribe scenes.json: ahí puedes editar el prompt visual de cada escena (mejor en inglés) y volver a generar con --scenes.
import fs from 'node:fs';

export const STYLE_SUFFIX = 'cinematic, high quality, realistic lighting, smooth natural camera motion, detailed';
export const DEFAULT_NEGATIVE = 'worst quality, inconsistent motion, blurry, jittery, distorted, text, watermark, logo';

/** Medidas válidas para LTX-Video: ancho y alto múltiplos de 32 y fotogramas = 8k+1. */
export function sizeFor(aspect) {
  return aspect === '16:9' ? { width: 832, height: 480 } : { width: 480, height: 832 };
}
export function framesFor(durationSec, fps = 24, maxFrames = 161) {
  const want = Math.max(49, Math.ceil(durationSec * fps));
  const k = Math.ceil((want - 1) / 8);
  return Math.min(maxFrames, 8 * k + 1);
}

export function buildScenes(planScenes, aspect = '9:16', fps = 24) {
  const { width, height } = sizeFor(aspect);
  return planScenes.map((s, i) => {
    const text = String(s.text ?? s.visual ?? '').trim();
    return {
      index: i + 1,
      file: `clip_${String(i + 1).padStart(2, '0')}.mp4`,
      text,
      // EDÍTALO: los modelos abiertos entienden mucho mejor un prompt visual en inglés que la frase del guion.
      visual: String(s.visual ?? `${text}. ${STYLE_SUFFIX}`).trim(),
      width,
      height,
      num_frames: framesFor(Number(s.durationSec) || 5, fps),
      seed: 1000 + i,
    };
  });
}

const md = (s) => ({ cell_type: 'markdown', metadata: {}, source: s.split('\n').map((l, i, a) => (i < a.length - 1 ? l + '\n' : l)) });
const code = (s) => ({ cell_type: 'code', metadata: {}, execution_count: null, outputs: [], source: s.split('\n').map((l, i, a) => (i < a.length - 1 ? l + '\n' : l)) });

export function buildNotebook(scenes, opts = {}) {
  const steps = opts.steps ?? 30;
  const model = opts.model ?? 'Lightricks/LTX-Video';
  const scenesJson = JSON.stringify(scenes, null, 2);
  const cells = [
    md(`# Viral Factory Studio · clips de vídeo generativo (Kaggle, GPU gratis)

**Estado: BORRADOR SIN PROBAR.** Este cuaderno lo escribió Claude sin poder ejecutarlo (no tiene GPU ni acceso a estos servicios). Puede necesitar ajustes en la primera ejecución.

Antes de ejecutar: **Accelerator → GPU (T4 x2 o P100)** e **Internet → On** (Kaggle pide verificar tu teléfono). Luego *Run All*. Al terminar, descarga \`vfs_clips.zip\` desde la pestaña **Output** y úsalo con \`import_clips.mjs\`.

Modelo: \`${model}\` (pesos abiertos; revisa su licencia antes de uso comercial). Genera una escena cada pocos minutos; si la sesión se corta, vuelve a ejecutar: los clips ya hechos se saltan.`),
    code(`!pip -q install -U "diffusers>=0.32" transformers accelerate sentencepiece imageio imageio-ffmpeg protobuf`),
    code(`# ── Escenas (edita los prompts "visual", mejor en inglés) ──
SCENES = ${scenesJson}

MODEL_ID = ${JSON.stringify(model)}
STEPS = ${steps}          # menos pasos = más rápido y algo peor
FPS = 24
NEGATIVE = ${JSON.stringify(DEFAULT_NEGATIVE)}
MAX_MINUTES = 660         # se detiene antes de que Kaggle corte la sesión (12 h)
DTYPE = "bfloat16"        # si da error o imagen negra, prueba "float16"`),
    code(`import torch, time, os, json, gc
from diffusers import LTXPipeline
from diffusers.utils import export_to_video

assert torch.cuda.is_available(), "No hay GPU: activa Accelerator -> GPU en la configuración del cuaderno."
dtype = getattr(torch, DTYPE)
pipe = LTXPipeline.from_pretrained(MODEL_ID, torch_dtype=dtype)
pipe.enable_model_cpu_offload()      # cabe en 16 GB a costa de velocidad
try:
    pipe.vae.enable_tiling()
except Exception as e:
    print("sin tiling:", e)
print("modelo cargado:", MODEL_ID, DTYPE, torch.cuda.get_device_name(0))`),
    code(`OUT = "/kaggle/working/clips"
os.makedirs(OUT, exist_ok=True)
t_start = time.time()
manifest = []
for sc in SCENES:
    path = os.path.join(OUT, sc["file"])
    if os.path.exists(path) and os.path.getsize(path) > 10_000:
        print("ya existe, se salta:", sc["file"]); manifest.append({"file": sc["file"], "status": "ok", "skipped": True}); continue
    if (time.time() - t_start) / 60 > MAX_MINUTES:
        print("tiempo agotado; vuelve a ejecutar para continuar"); break
    t0 = time.time()
    try:
        gen = torch.Generator(device="cpu").manual_seed(int(sc["seed"]))
        frames = pipe(
            prompt=sc["visual"], negative_prompt=NEGATIVE,
            width=int(sc["width"]), height=int(sc["height"]), num_frames=int(sc["num_frames"]),
            num_inference_steps=STEPS, generator=gen,
        ).frames[0]
        export_to_video(frames, path, fps=FPS)
        manifest.append({"file": sc["file"], "status": "ok", "seconds": round(time.time() - t0)})
        print(f"OK {sc['file']} en {round(time.time() - t0)} s")
    except Exception as e:
        manifest.append({"file": sc["file"], "status": "error", "error": str(e)[:300]})
        print("ERROR", sc["file"], str(e)[:300])
    gc.collect(); torch.cuda.empty_cache()
json.dump(manifest, open(os.path.join(OUT, "manifest.json"), "w"), indent=2)`),
    code(`import shutil
shutil.make_archive("/kaggle/working/vfs_clips", "zip", OUT)
print("Listo: descarga vfs_clips.zip desde la pestaña Output")`),
  ];
  return { cells, metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' } }, nbformat: 4, nbformat_minor: 5 };
}

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

async function main() {
  const aspect = arg('aspect', '9:16') === '16:9' ? '16:9' : '9:16';
  const out = arg('out', 'vfs_kaggle_clips.ipynb');
  let scenes;
  if (arg('scenes')) {
    scenes = JSON.parse(fs.readFileSync(arg('scenes'), 'utf8'));
    if (!Array.isArray(scenes) || !scenes.length) throw new Error('scenes.json debe ser una lista de escenas.');
  } else {
    const scriptFile = arg('script');
    if (!scriptFile) throw new Error('Indica --script guion.txt (o --scenes scenes.json).');
    const token = process.env.VF_TOKEN;
    if (!token) throw new Error('Falta la variable de entorno VF_TOKEN (tu token del Gateway).');
    const gw = arg('gateway', 'http://127.0.0.1:8787').replace(/\/+$/, '');
    const res = await fetch(`${gw}/v1/render/produce-local/plan`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ script: fs.readFileSync(scriptFile, 'utf8'), visualMood: 'cinematic' }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.plan) throw new Error(`El Gateway no pudo planificar el guion (HTTP ${res.status}): ${String(j.error || '').slice(0, 160)}`);
    scenes = buildScenes(j.plan.scenes, aspect);
  }
  fs.writeFileSync('scenes.json', JSON.stringify(scenes, null, 2));
  fs.writeFileSync(out, JSON.stringify(buildNotebook(scenes), null, 1));
  console.log(`Escribí ${out} (${scenes.length} escenas) y scenes.json. Sube el .ipynb a Kaggle (File → Import Notebook).`);
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('make_notebook.mjs')) {
  main().catch((e) => { console.error('Error:', e.message); process.exit(1); });
}
