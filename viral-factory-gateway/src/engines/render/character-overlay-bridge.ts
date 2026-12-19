import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { LOCAL_UPLOAD_DIR } from './ffmpeg-local.js';
import { subtitleBandFor, type CharacterOverlaySpec } from './character-layer.js';

export interface SceneOverlaySegmentInput {
  startSec?: number;
  endSec?: number;
  narration?: string;
  sceneHint?: string;
  hasPhotoAsset?: boolean;
  photoPath?: string;
  photoUrl?: string;
  photoPosition?: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';
  characterSide?: 'left' | 'right';
}

export interface VideoCharacterInput {
  id?: string;
  name?: string;
  filePath?: string;
  url?: string;
  base64Png?: string;
  mode?: 'auto' | 'pause_side' | 'walk_across' | 'none';
}

export interface SceneOverlayPlanOptions {
  segments: SceneOverlaySegmentInput[];
  gatewayDir?: string;
  preferredCharacterId?: string;
  preferredMode?: 'auto' | 'pause_side' | 'walk_across' | 'none';
  videoCharacter?: VideoCharacterInput | null;
}

export async function planGatewayCharacterOverlays(opts: SceneOverlayPlanOptions): Promise<unknown> {
  const gwRoot = opts.gatewayDir || path.resolve(process.cwd());
  const hookMjs = path.join(gwRoot, 'overlay-render-hook.mjs');
  const mod = (await import(pathToFileURL(hookMjs).href)) as {
    buildSceneOverlayPlan?: (input: Record<string, unknown>) => unknown;
  };
  if (typeof mod.buildSceneOverlayPlan !== 'function') {
    return { activeCharacter: null, mode: opts.preferredMode || 'auto', segments: [] };
  }
  return mod.buildSceneOverlayPlan({
    segments: opts.segments || [],
    gatewayDir: gwRoot,
    preferredCharacterId: opts.preferredCharacterId || '',
    preferredMode: opts.preferredMode || 'auto',
    videoCharacter: opts.videoCharacter || null
  });
}

// ---------------------------------------------------------------------------
// Plan del personaje para `produce-local` (Tarea 2)
// ---------------------------------------------------------------------------

export interface CharacterPlanReport {
  requestedId?: string;
  usedId?: string;
  usedName?: string;
  scenes: number;
  note?: string;
}

interface PlannedSegmentLike {
  character?: { enabled?: boolean; mode?: string; side?: string; startSec?: number; endSec?: number; scalePx?: number; assetPath?: string };
}

function isInside(root: string, candidate: string): boolean {
  const real = (p: string) => {
    try { return fs.realpathSync(p); } catch { return path.resolve(p); }
  };
  const rel = path.relative(real(root), real(candidate));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Decide qué personaje dibujar en cada escena. Nunca lanza por un personaje roto:
 * devuelve `overlays: []` y una nota que el informe del trabajo muestra.
 */
export async function planCharacterOverlays(
  scenes: Array<{ text: string; durationSec: number }>,
  character: { id: string; mode: string } | undefined,
  beats: Array<string | undefined> | undefined,
  gatewayDir: string,
  dims: { width: number; height: number } = { width: 1080, height: 1920 },
  /** Lado libre por escena según la visión: 'none' = no cabe sin tapar algo importante. */
  sides?: Array<'left' | 'right' | 'none' | undefined>,
): Promise<{ overlays: CharacterOverlaySpec[]; report: CharacterPlanReport }> {
  const report: CharacterPlanReport = { scenes: scenes.length, ...(character?.id ? { requestedId: character.id } : {}) };
  if (!character || character.mode === 'none') return { overlays: [], report };

  const mode = (['auto', 'pause_side', 'walk_across'] as const).find((m) => m === character.mode) ?? 'auto';
  let t = 0;
  const segments = scenes.map((s) => {
    const dur = Math.max(0, Number(s.durationSec) || 0);
    const seg = { startSec: Number(t.toFixed(3)), endSec: Number((t + dur).toFixed(3)), narration: String(s.text || '') };
    t += dur;
    return seg;
  });

  const plan = (await planGatewayCharacterOverlays({
    segments,
    gatewayDir,
    preferredCharacterId: character.id,
    preferredMode: mode,
  })) as { activeCharacter?: { id?: string; name?: string } | null; segments?: PlannedSegmentLike[] };

  const active = plan.activeCharacter;
  if (!active) {
    report.note = 'Personaje: sin personaje (no hay ningún PNG válido en el catálogo).';
    return { overlays: [], report };
  }
  report.usedId = active.id;
  report.usedName = active.name;
  if (character.id && active.id !== character.id) {
    report.note = `El personaje «${character.id}» ya no existe; se usó «${active.name || active.id}».`;
  }

  const charsRoot = path.join(gatewayDir, 'assets', 'characters');
  const maxScale = Math.max(40, subtitleBandFor(dims.width, dims.height).top - 24 - 40);
  const overlays: CharacterOverlaySpec[] = [];
  let dropped = 0;
  (plan.segments || []).forEach((seg, i) => {
    const c = seg.character;
    if (!c?.enabled || !c.assetPath) return;
    let m: 'pause_side' | 'walk_across' = c.mode === 'walk_across' ? 'walk_across' : 'pause_side';
    let scale = Number(c.scalePx) || (m === 'walk_across' ? 420 : 445);
    const beat = beats?.[i];
    if (beat === 'none' || sides?.[i] === 'none') return;
    if (beat === 'enter' || beat === 'pause_side') m = 'pause_side';
    else if (beat === 'walk_across') m = 'walk_across';
    if (beat && beat !== c.mode) scale = m === 'walk_across' ? 420 : 445;
    if (!isInside(charsRoot, c.assetPath) && !isInside(LOCAL_UPLOAD_DIR, c.assetPath)) { dropped++; return; }
    overlays.push({
      assetPath: path.resolve(c.assetPath),
      mode: m,
      side: sides?.[i] ?? (c.side === 'left' || c.side === 'left_to_right' ? 'left' : 'right'),
      startSec: Number(c.startSec) || 0,
      endSec: Number(c.endSec) || 0,
      scalePx: Math.min(scale, maxScale),
    });
  });
  const covered = sides?.filter((x) => x === 'none').length ?? 0;
  if (covered) report.note = `${report.note ? `${report.note} ` : ''}Personaje: omitido en ${covered} escena(s) donde taparía algo importante.`;
  if (dropped) {
    report.note = `${report.note ? `${report.note} ` : ''}Personaje: sin personaje (el PNG queda fuera de la carpeta de personajes).`;
  }
  return { overlays, report };
}

/** ¿Hay que reintentar la exportación sin personaje tras un fallo del render? */
export function decideCharacterFallback(overlayCount: number, exportFailed: boolean): { retryWithoutCharacter: boolean; note: string } {
  return {
    retryWithoutCharacter: exportFailed && overlayCount > 0,
    note: 'Personaje: se omitió (el render con personaje falló)',
  };
}
