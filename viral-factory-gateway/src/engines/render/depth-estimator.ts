// Puente del Gateway al estimador de profundidad local (tools/depth: Depth Anything V2 Small, Apache-2.0, ONNX en CPU).
// Motor: onnxruntime-node (nativo) o, si Windows no tiene el runtime de Visual C++, onnxruntime-web (WebAssembly, sin DLL del sistema).
// Se activa SOLO si el usuario instaló la herramienta («Instalar profundidad 2.5D.bat»): modelo + onnxruntime-node.
// Si no está o falla, devuelve null y parallax.ts usa la pseudo-profundidad de siempre. Nunca usa red ni cuotas.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const DEPTH_MODEL_FILE = 'depth-anything-v2-small-int8.onnx';

/** Carpeta de la herramienta: junto al Gateway (../tools/depth) o dentro (tools/depth). */
export function findDepthTool(cwd = process.cwd()): { dir: string; script: string; model: string } | null {
  for (const dir of [path.resolve(cwd, '..', 'tools', 'depth'), path.resolve(cwd, 'tools', 'depth')]) {
    const script = path.join(dir, 'depth.mjs');
    const model = path.join(dir, 'models', DEPTH_MODEL_FILE);
    const hasRuntime = ['onnxruntime-node', 'onnxruntime-web'].some((m) => fs.existsSync(path.join(dir, 'node_modules', m)));
    if (fs.existsSync(script) && fs.existsSync(model) && hasRuntime) return { dir, script, model };
  }
  return null;
}

export function depthStatus(cwd = process.cwd()): { available: boolean; note: string } {
  return findDepthTool(cwd)
    ? { available: true, note: 'Profundidad real (Depth Anything V2 Small, CPU) instalada.' }
    : { available: false, note: 'Profundidad real no instalada: se usa pseudo-profundidad. Ejecuta «Instalar profundidad 2.5D.bat» (≈27 MB de modelo + dependencias; no pide administrador).' };
}

/** Crea el mapa de profundidad (PNG gris, blanco = cerca). Devuelve la ruta o null si no está instalado o falla. */
export function estimateDepth(ffmpegBin: string, inputPath: string, outputPath: string, opts: { cwd?: string; timeoutMs?: number; node?: string } = {}): Promise<string | null> {
  const tool = findDepthTool(opts.cwd);
  if (!tool) return Promise.resolve(null);
  return new Promise((resolve) => {
    const p = spawn(opts.node || process.execPath, [tool.script, inputPath, outputPath, '--ffmpeg', ffmpegBin, '--model', tool.model], { stdio: ['ignore', 'pipe', 'pipe'], cwd: tool.dir });
    const t = setTimeout(() => { p.kill('SIGKILL'); resolve(null); }, opts.timeoutMs ?? 120_000);
    p.on('error', () => { clearTimeout(t); resolve(null); });
    p.on('close', (code) => { clearTimeout(t); resolve(code === 0 && fs.existsSync(outputPath) ? outputPath : null); });
  });
}
