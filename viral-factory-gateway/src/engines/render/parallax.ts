// Movimiento 2.5D (paralaje) para una imagen fija, solo con FFmpeg en CPU: el sujeto (zona central y nítida) se separa del
// fondo con una MÁSCARA DE PSEUDO-PROFUNDIDAD y cada capa se mueve a distinta velocidad, con el fondo desenfocado.
// HONESTO: no es un mapa de profundidad real (eso pide un modelo como Depth Anything V2 en ONNX, aún no integrado);
// separa bien un sujeto central sobre un fondo distinto y mal escenas planas o con varios sujetos.
// Si se pasa `depthPath` (imagen en gris, blanco = cerca) se usa ese mapa en lugar de la pseudo-profundidad.
import { spawn } from 'node:child_process';

/** Sobremuestreo del lienzo de trabajo (antes 1,3×; 1,15× basta para el zoom máximo y ahorra ~25 % de CPU). */
export const OVERSAMPLE = 1.15;
/** La máscara de capas (difuminada) se mueve a 1/3 de resolución y luego se amplía: mismo resultado visual, mucho menos cálculo. */
const MASK_DIV = 3;

export type ParallaxVariant = 'push' | 'pull' | 'drift_left' | 'drift_right';
export const PARALLAX_VARIANTS: ParallaxVariant[] = ['push', 'drift_left', 'pull', 'drift_right'];
export function parallaxVariantFor(index: number): ParallaxVariant {
  return PARALLAX_VARIANTS[((index % PARALLAX_VARIANTS.length) + PARALLAX_VARIANTS.length) % PARALLAX_VARIANTS.length];
}

export interface ParallaxParams {
  inputPath: string;
  outputPath: string;
  width: number;
  height: number;
  durationSec: number;
  fps?: number;
  variant?: ParallaxVariant;
  depthPath?: string;
  /** Tamaño real de la imagen (si se conoce). Con él se decide el encuadre automáticamente. */
  srcWidth?: number;
  srcHeight?: number;
  /** cover = recorta para llenar (bien si la imagen ya tiene la proporción); fit_blur = imagen entera, nítida, sobre un fondo difuminado de sí misma. */
  layout?: 'cover' | 'fit_blur';
  /** Brillo medio medido por el control de calidad (0–255): corrige imágenes muy oscuras o lavadas. */
  brightness?: number;
}

/** Corrección tonal suave según el brillo medido (no toca imágenes normales). Función pura. */
export function toneFilter(brightness?: number): string {
  if (typeof brightness !== 'number' || !Number.isFinite(brightness)) return '';
  if (brightness < 60) return `eq=gamma=${(1 + Math.min(0.45, (60 - brightness) / 80)).toFixed(2)}:contrast=1.03,`;
  if (brightness > 190) return `eq=gamma=${(1 - Math.min(0.25, (brightness - 190) / 160)).toFixed(2)}:contrast=1.05,`;
  return '';
}

/** Encuadre automático: si llenar el formato obliga a ampliar >1,5× (p. ej. imagen cuadrada de 1024 px en 1080×1920), se encaja. */
export function chooseLayout(p: Pick<ParallaxParams, 'srcWidth' | 'srcHeight' | 'width' | 'height' | 'layout'>): 'cover' | 'fit_blur' {
  if (p.layout) return p.layout;
  if (!p.srcWidth || !p.srcHeight) return 'cover';
  return Math.max(p.width / p.srcWidth, p.height / p.srcHeight) > 1.5 ? 'fit_blur' : 'cover';
}

/** Argumentos de FFmpeg (función pura, testeable sin ejecutar nada). */
export function buildParallaxArgs(p: ParallaxParams): string[] {
  const W = Math.max(2, Math.round(p.width / 2) * 2);
  const H = Math.max(2, Math.round(p.height / 2) * 2);
  const fps = p.fps === 60 ? 60 : 30;
  const dur = Math.min(20, Math.max(1, p.durationSec));
  const frames = Math.round(dur * fps);
  const variant = p.variant || 'push';
  // Sobremuestreo para que el zoom no se pixele; el lienzo de trabajo es 1,3× el de salida.
  const SW = Math.round((W * OVERSAMPLE) / 2) * 2;
  const SH = Math.round((H * OVERSAMPLE) / 2) * 2;
  const n = Math.max(1, frames - 1);
  // z: zoom (1 = sin zoom). x,y: esquina superior izquierda de la ventana (centrada + desplazamiento).
  const motion = (zoomFrom: number, zoomTo: number, dx: number) => {
    const z = `${zoomFrom}+(${(zoomTo - zoomFrom).toFixed(4)})*on/${n}`;
    return `zoompan=z='${z}':x='iw/2-(iw/zoom/2)+(${dx})*on/${n}*iw/zoom':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${fps}`;
  };
  const dir = variant === 'drift_left' ? -1 : variant === 'drift_right' ? 1 : 0;
  const bgZ = variant === 'pull' ? [1.2, 1.1] : [1.08, 1.16];
  const fgZ = variant === 'pull' ? [1.32, 1.1] : [1.0, 1.26];
  const bgMove = motion(bgZ[0], bgZ[1], dir * 0.012);
  const fgMove = motion(fgZ[0], fgZ[1], dir * -0.035);

  if (chooseLayout(p) === 'fit_blur' && !p.depthPath) {
    // Imagen ENTERA y nítida (casi sin ampliar) sobre un fondo difuminado y oscurecido de sí misma, que se mueve más despacio.
    const ar = (p.srcWidth || 1) / (p.srcHeight || 1);
    let FW = W, FH = Math.round(W / ar / 2) * 2;
    if (FH > H) { FH = H; FW = Math.round((H * ar) / 2) * 2; }
    const FSW = Math.round((FW * 1.2) / 2) * 2, FSH = Math.round((FH * 1.2) / 2) * 2;
    const fz = variant === 'pull' ? ['1.12', '1.0'] : ['1.0', '1.12'];
    const fgZoom = `zoompan=z='${fz[0]}+(${(Number(fz[1]) - Number(fz[0])).toFixed(4)})*on/${n}':x='iw/2-(iw/zoom/2)+(${dir * 0.02})*on/${n}*iw/zoom':y='ih/2-(ih/zoom/2)':d=1:s=${FW}x${FH}:fps=${fps}`;
    const g2 = [
      `[0:v]${toneFilter(p.brightness)}setsar=1,split=2[a][b]`,
      `[a]scale=${SW}:${SH}:force_original_aspect_ratio=increase,crop=${SW}:${SH},gblur=sigma=30,eq=brightness=-0.08:saturation=0.95,${bgMove}[bg]`,
      `nullsrc=s=${FW}x${FH}:r=${fps}:d=${(1 / fps).toFixed(4)},format=gray,geq=lum='255*min(1\\,min(min(Y\\,${FH}-1-Y)\\,min(X\\,${FW}-1-X)*${FW < W ? 1 : 99})/70)',loop=loop=${frames}:size=1,setpts=N/${fps}/TB[fm]`,
      `[b]scale=${FSW}:${FSH}:flags=lanczos,${fgZoom},unsharp=5:5:0.5:5:5:0.0,format=rgba[fgc]`,
      `[fgc][fm]alphamerge[fg]`,
      `[bg][fg]overlay=(W-w)/2:(H-h)/2:shortest=1,eq=contrast=1.04:saturation=1.06,vignette=PI/6,format=yuv420p[out]`,
    ];
    return ['-hide_banner', '-nostats', '-loglevel', 'error', '-y', '-loop', '1', '-framerate', String(fps), '-t', dur.toFixed(2), '-i', p.inputPath,
      '-filter_complex', g2.join(';'), '-map', '[out]', '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-movflags', '+faststart', '-an', p.outputPath];
  }

  const args = ['-hide_banner', '-nostats', '-loglevel', 'error', '-y', '-loop', '1', '-framerate', String(fps), '-t', dur.toFixed(2), '-i', p.inputPath];
  const maskIsDepth = Boolean(p.depthPath);
  if (maskIsDepth) args.push('-loop', '1', '-framerate', String(fps), '-t', dur.toFixed(2), '-i', p.depthPath as string);

  const graph: string[] = [];
  graph.push(`[0:v]${toneFilter(p.brightness)}scale=${SW}:${SH}:force_original_aspect_ratio=increase:flags=lanczos,crop=${SW}:${SH},setsar=1,${maskIsDepth ? 'split=2[a][b]' : 'split=3[a][b][c]'}`);
  if (maskIsDepth) {
    graph.push(`[1:v]scale=${SW}:${SH}:force_original_aspect_ratio=increase,crop=${SW}:${SH},format=gray,curves=all='0/0 0.45/0 0.7/1 1/1',gblur=sigma=10[m0]`);
  } else {
    // Pseudo-profundidad: bordes nítidos (sujeto) × peso central, suavizado y con curva dura.
    graph.push(`[c]scale=270:480,format=gray,edgedetect=low=0.04:high=0.15:mode=wires,gblur=sigma=14,eq=contrast=3.2:brightness=-0.02[edg]`);
    graph.push(`nullsrc=s=270x480,format=gray,geq=lum='255*exp(-((X-135)*(X-135)/(2*70*70)+(Y-230)*(Y-230)/(2*170*170)))'[rad]`);
    graph.push(`[edg][rad]blend=all_mode=multiply,gblur=sigma=10,curves=all='0/0 0.25/0 0.55/1 1/1',scale=${SW}:${SH}:flags=bicubic,format=gray[m0]`);
  }
  const MW = Math.max(2, Math.round(W / MASK_DIV / 2) * 2), MH = Math.max(2, Math.round(H / MASK_DIV / 2) * 2);
  graph.push(`[m0]scale=${Math.round(SW / MASK_DIV / 2) * 2}:${Math.round(SH / MASK_DIV / 2) * 2},${fgMove.replace(`s=${W}x${H}`, `s=${MW}x${MH}`)},scale=${W}:${H}:flags=bicubic[mask]`);
  // Fondo: se mueve a media resolución y se amplía (va detrás y ligeramente suavizado: no se nota y ahorra CPU).
  graph.push(`[a]scale=${Math.round(SW / 2 / 2) * 2}:${Math.round(SH / 2 / 2) * 2},${bgMove.replace(`s=${W}x${H}`, `s=${Math.round(W / 2 / 2) * 2}x${Math.round(H / 2 / 2) * 2}`)},scale=${W}:${H}:flags=bicubic,eq=brightness=-0.03:saturation=1.04[bg]`);
  graph.push(`[b]${fgMove},format=rgba[fgc]`);
  graph.push(`[fgc][mask]alphamerge[fg]`);
  graph.push(`[bg][fg]overlay=format=auto,unsharp=5:5:0.55:5:5:0.0,eq=contrast=1.04:saturation=1.06,vignette=PI/6,format=yuv420p[out]`);
  args.push('-filter_complex', graph.join(';'), '-map', '[out]', '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-movflags', '+faststart', '-an', p.outputPath);
  return args;
}

export function renderParallaxClip(ffmpegBin: string, p: ParallaxParams, timeoutMs = 240_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, buildParallaxArgs(p), { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', (d) => { err = (err + String(d)).slice(-600); });
    const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error('el movimiento 2.5D tardó demasiado')); }, timeoutMs);
    proc.on('error', (e) => { clearTimeout(timer); reject(new Error(`FFmpeg no se pudo ejecutar: ${e.message}`)); });
    proc.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`FFmpeg (2.5D) terminó con código ${code}: ${err.replace(/\s+/g, ' ').slice(-200)}`)); });
  });
}
