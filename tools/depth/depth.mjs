#!/usr/bin/env node
// Mapa de profundidad local con Depth Anything V2 Small (ONNX, CPU) para el movimiento 2.5D de Viral Factory.
// Uso: node depth.mjs <imagen> <salida.png> [--ffmpeg <ruta>] [--model <archivo.onnx>]
// Salida: PNG en gris del MISMO tamaño que la imagen; blanco = cerca. Si algo falla, sale con código ≠ 0 y el Gateway
// usa la pseudo-profundidad de siempre (no se rompe la producción).
// Licencias: Depth Anything V2 SMALL = Apache-2.0 (Base/Large/Giant son CC-BY-NC-4.0: NO usar). onnxruntime-node = MIT.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
const [input, output] = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const ffmpeg = opt('--ffmpeg', process.env.FFMPEG_BIN || 'ffmpeg');
const modelPath = opt('--model', path.join(HERE, 'models', 'depth-anything-v2-small-int8.onnx'));
const SIDE = Number(opt('--side', '518')); // lado del modelo (múltiplo de 14)
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

function fail(msg) { process.stderr.write(`depth: ${msg}\n`); process.exit(2); }
if (!input || !output) fail('uso: node depth.mjs <imagen> <salida.png>');
if (!fs.existsSync(input)) fail('no existe la imagen');
if (!fs.existsSync(modelPath)) fail('falta el modelo (ejecuta «Instalar profundidad 2.5D.bat»)');

// Tamaño real de la imagen.
const probe = spawnSync(ffmpeg, ['-hide_banner', '-i', input], { encoding: 'utf8' });
const m = /Stream[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})/.exec(probe.stderr || '');
if (!m) fail('no se pudo leer la imagen');
const W0 = Number(m[1]), H0 = Number(m[2]);
// Lado corto = SIDE, el otro proporcional y múltiplo de 14 (lo que espera el ViT del modelo).
const r14 = (v) => Math.max(14, Math.round(v / 14) * 14);
const w = W0 <= H0 ? SIDE : r14((SIDE * W0) / H0);
const h = W0 <= H0 ? r14((SIDE * H0) / W0) : SIDE;

const raw = spawnSync(ffmpeg, ['-v', 'error', '-i', input, '-frames:v', '1', '-vf', `scale=${w}:${h}:flags=bicubic,format=rgb24`, '-f', 'rawvideo', '-'], { maxBuffer: 64 * 1024 * 1024 });
if (raw.status !== 0 || raw.stdout.length !== w * h * 3) fail('no se pudo decodificar la imagen');
const px = raw.stdout;
const chw = new Float32Array(3 * w * h);
for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) chw[c * w * h + i] = (px[i * 3 + c] / 255 - MEAN[c]) / STD[c];

// Windows (motor nativo): en Windows 10/11 existe a veces un onnxruntime.dll MÁS VIEJO en C:\Windows\System32 que se carga antes que el
// nuestro y rompe el módulo. Se precarga el onnxruntime.dll propio (process.dlopen falla al no ser un addon, pero la DLL queda
// cargada en el proceso y Windows la reutiliza). Además se añade su carpeta al PATH para sus dependencias (DirectML, etc.).
function diagWindows(binDir) {
  const sys = process.env.SystemRoot || 'C:\\Windows';
  const has = (f) => fs.existsSync(path.join(sys, 'System32', f));
  return `node ${process.version} ${process.arch}; System32: onnxruntime.dll=${has('onnxruntime.dll')} vcruntime140.dll=${has('vcruntime140.dll')} vcruntime140_1.dll=${has('vcruntime140_1.dll')} msvcp140.dll=${has('msvcp140.dll')}; bin=${fs.existsSync(path.join(binDir, 'onnxruntime.dll'))}`;
}
// Motor de inferencia, en este orden:
//  1) onnxruntime-node (nativo, más rápido). En Windows necesita el «Visual C++ Redistributable» instalado en el sistema.
//  2) onnxruntime-web (WebAssembly, MIT): corre dentro del propio Node, sin DLL del sistema ni instalación global ni
//     administrador. Más lento (medido con el modelo real: ≈2,6 s con 2 hilos frente a ≈1,2 s nativo en el servidor de pruebas)
//     y con el MISMO resultado (correlación 0,9999 entre ambos mapas).
let ort;
let backend = '';
const nativeErrors = [];
{
  const binDir = path.join(HERE, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', process.platform, process.arch);
  if (!args.includes('--wasm') && fs.existsSync(path.join(HERE, 'node_modules', 'onnxruntime-node'))) {
    if (process.platform === 'win32' && fs.existsSync(binDir)) {
      process.env.PATH = `${binDir};${process.env.PATH || ''}`;
      try { process.dlopen({ exports: {} }, path.join(binDir, 'onnxruntime.dll')); } catch { /* esperado: no es un addon */ }
    }
    try {
      ort = await import('onnxruntime-node');
      backend = 'nativo';
    } catch (e) {
      nativeErrors.push(`${String(e && e.message || e).split('\n')[0].slice(0, 200)}${process.platform === 'win32' ? ` | ${diagWindows(binDir)}` : ''}`);
    }
  }
  if (!ort) {
    try {
      ort = await import('onnxruntime-web');
      ort.env.wasm.numThreads = Math.max(1, Math.min(4, os.cpus().length));
      backend = `wasm (${ort.env.wasm.numThreads} hilos)`;
    } catch (e) {
      fail(`no se pudo cargar ningún motor ONNX. Nativo: ${nativeErrors.join(' ') || 'no instalado'} · WebAssembly: ${String(e && e.message || e).split('\n')[0].slice(0, 200)}`);
    }
  }
}
if (args.includes('--diag')) { process.stdout.write(JSON.stringify({ ok: true, ort: 'cargado' }) + '\n'); }
const t0 = Date.now();
const session = await ort.InferenceSession.create(modelPath, { executionProviders: [backend === 'nativo' ? 'cpu' : 'wasm'], graphOptimizationLevel: 'all' });
const inName = session.inputNames[0];
const outName = session.outputNames[0];
const res = await session.run({ [inName]: new ort.Tensor('float32', chw, [1, 3, h, w]) });
const out = res[outName];
const dims = out.dims; // [1,h,w] o [1,1,h,w]
const oh = dims[dims.length - 2], ow = dims[dims.length - 1];
const d = out.data;
let lo = Infinity, hi = -Infinity;
for (let i = 0; i < d.length; i++) { if (d[i] < lo) lo = d[i]; if (d[i] > hi) hi = d[i]; }
const span = hi - lo || 1;
const gray = Buffer.alloc(ow * oh);
// Depth Anything da «disparidad relativa»: valor alto = cerca → blanco = cerca (lo que espera parallax.ts).
for (let i = 0; i < ow * oh; i++) gray[i] = Math.round(((d[i] - lo) / span) * 255);
const enc = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${ow}x${oh}`, '-i', '-', '-vf', `scale=${W0}:${H0}:flags=bicubic`, '-frames:v', '1', output], { input: gray });
if (enc.status !== 0 || !fs.existsSync(output)) fail('no se pudo guardar el mapa');
process.stdout.write(JSON.stringify({ ok: true, width: W0, height: H0, modelInput: `${w}x${h}`, ms: Date.now() - t0, model: path.basename(modelPath), backend, ...(nativeErrors.length ? { nativo: 'no disponible: ' + nativeErrors[0].slice(0, 160) } : {}) }) + '\n');
