/**
 * Capa de personaje (PNG transparente) para el grafo de FFmpeg local.
 * Port a TypeScript de las expresiones x/y de `contextual-overlay.mjs:buildCharacterOverlayFilter`,
 * con el ancla vertical subida para que la caja nunca entre en la banda de subtítulos.
 */

export interface CharacterOverlaySpec {
  assetPath: string;
  mode: 'pause_side' | 'walk_across';
  side: 'left' | 'right';
  startSec: number;
  endSec: number;
  scalePx: number;
}

export interface SubtitleBand {
  top: number;
  bottom: number;
}

/**
 * Banda vertical donde caen los subtítulos ASS (9:16 → 70–90 % del alto; 16:9 → 74–94 %).
 * Con `social_pro` los subtítulos van en la zona segura (línea base al 70 % del alto): banda 60–72 %.
 */
export function subtitleBandFor(width: number, height: number, preset?: 'social_pro'): SubtitleBand {
  if (preset === 'social_pro') return { top: Math.round(height * 0.6), bottom: Math.round(height * 0.72) };
  const landscape = width > height;
  return landscape
    ? { top: Math.round(height * 0.74), bottom: Math.round(height * 0.94) }
    : { top: Math.round(height * 0.7), bottom: Math.round(height * 0.9) };
}

const num = (n: unknown, fallback: number): number => {
  const v = Number(n);
  return Number.isFinite(v) ? v : fallback;
};

function motionExpressions(o: CharacterOverlaySpec, anchorY: string): { x: string; y: string } {
  const s = Math.max(0, num(o.startSec, 0));
  const e = Math.max(s + 0.1, num(o.endSec, s + 4));
  const span = Math.max(1.0, e - s);

  if (o.mode === 'walk_across') {
    return {
      x: `-w + (W + 2*w) * ((t - ${s}) / ${span})`,
      y: `${anchorY} - 6*abs(sin((t - ${s})*5.2))`,
    };
  }
  const inDur = Number(Math.min(1.1, span * 0.2).toFixed(2));
  const outDur = Number(Math.min(1.1, span * 0.2).toFixed(2));
  const inEnd = Number((s + inDur).toFixed(2));
  const outStart = Number((e - outDur).toFixed(2));
  const restX = o.side === 'left' ? '45' : 'W-w-45';
  const offX = o.side === 'left' ? '-w-40' : 'W+40';
  return {
    x:
      `if(between(t,${s},${inEnd}), (${offX}) + ((${restX}) - (${offX})) * (1 - pow(1 - ((t-${s})/${inDur}), 2)), ` +
      `if(between(t,${inEnd},${outStart}), ${restX}, ` +
      `if(between(t,${outStart},${e}), (${restX}) + ((${offX}) - (${restX})) * pow((t-${outStart})/${outDur}, 2), W+300)))`,
    y:
      `if(between(t,${s},${inEnd}), ${anchorY} + 12*sin(((t-${s})/${inDur})*3.1416), ` +
      `if(between(t,${inEnd},${outStart}), ${anchorY} - 2*sin((t-${inEnd})*1.2), ` +
      `if(between(t,${outStart},${e}), ${anchorY} + 7*sin(((t-${outStart})/${outDur})*3.1416), H+300)))`,
  };
}

export function buildCharacterLayerFilters(p: {
  overlays: CharacterOverlaySpec[];
  baseLabel: string;
  firstInputIndex: number;
  width: number;
  height: number;
  subtitleBand: SubtitleBand;
  /** El personaje se apoya en el borde inferior (debajo de los subtítulos) en vez de flotar por encima de ellos. */
  grounded?: boolean;
}): { filters: string[]; inputs: string[]; outLabel: string } {
  const overlays = Array.isArray(p.overlays) ? p.overlays : [];
  const filters: string[] = [];
  const inputs: string[] = [];
  let current = p.baseLabel;

  overlays.forEach((o, i) => {
    const s = Math.max(0, num(o.startSec, 0));
    const e = Math.max(s + 0.1, num(o.endSec, s + 4));
    const wanted = Math.max(40, Math.round(num(o.scalePx, 440)));
    const scalePx = p.grounded ? Math.min(wanted, Math.max(40, p.height - p.subtitleBand.bottom - 24)) : wanted;
    // Reposo: la caja termina 24 px por encima de la banda de subtítulos.
    // Apoyado: 14 px por debajo del borde, para que el balanceo nunca deje los pies en el aire.
    const anchorY = p.grounded ? 'H-h+14' : `${Math.round(p.subtitleBand.top)}-h-24`;
    const { x, y } = motionExpressions({ ...o, startSec: s, endSec: e }, anchorY);
    const inLabel = `[${p.firstInputIndex + i}:v]`;
    const spriteLabel = `[chsp${i}]`;
    const outLabel = `[vchar${i}]`;
    inputs.push(o.assetPath);
    filters.push(`${inLabel}format=rgba,scale=-1:${scalePx}:flags=lanczos${spriteLabel}`);
    filters.push(
      `${current}${spriteLabel}overlay=x='${x}':y='${y}':enable='between(t,${s},${e})':shortest=1${outLabel}`
    );
    current = outLabel;
  });

  return { filters, inputs, outLabel: current };
}
