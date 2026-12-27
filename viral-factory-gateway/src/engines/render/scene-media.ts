/**
 * Medios por escena para la producción local. Lógica pura (sin red): valida lo que pide el usuario, elige el mejor
 * resultado de una búsqueda de stock y compone el crédito de autoría. La red y los archivos viven en la ruta.
 */
import type { UnifiedMediaItem } from '../media/router.js';
import { sanitizeCast, type CastMember } from './ai-keyframe.js';

export type SceneSourceKind = 'text' | 'image' | 'video' | 'stock' | 'ai' | 'ai_image' | 'stickman' | 'blender' | 'auto';

export interface BlenderSceneSpec {
  environment: 'city' | 'interior' | 'lab' | 'landscape' | 'studio' | 'product_stage' | 'road';
  camera: 'wide' | 'push_in' | 'orbit' | 'tracking' | 'aerial' | 'static';
  lighting: 'daylight' | 'golden_hour' | 'night' | 'neon' | 'studio' | 'soft';
  animation: 'none' | 'turntable' | 'drive_by' | 'flythrough' | 'assembly' | 'idle';
  style: 'cinematic' | 'realistic' | 'stylized' | 'sci_fi' | 'advertising';
  objects: Array<{
    type: 'building' | 'vehicle' | 'product' | 'table' | 'machine' | 'person' | 'tree' | 'rock' | 'light' | 'sign';
    description?: string;
  }>;
}

export interface SceneMediaSpec {
  kind: SceneSourceKind;
  /** Instrucciones 3D estructuradas para el renderizador local Blender. */
  blenderScene?: BlenderSceneSpec;
  /** image/video: archivo ya subido al Gateway (/v1/media/uploads/…). */
  url?: string;
  /** stock: búsqueda (si falta se usa el texto de la escena). */
  query?: string;
  /** stock / auto: hasta 3 búsquedas en inglés (literal, otra forma de mostrar la acción, detalle); la primera es `query`. */
  queries?: string[];
  /** video: clip generado por IA importado por la ruta Kaggle (solo válido si el archivo se llama gen_… y lo creó el Gateway). */
  generated?: boolean;
  /** ai / ai_image / auto: descripción visual del plano (si falta se usa el texto de la escena). */
  prompt?: string;
  /** Lo que la persona pidió VER en esta escena: los revisores juzgan la imagen con esto y no solo con la frase. */
  show?: string;
  /** Otra toma: 0 = la mejor; n = salta las n mejores opciones de stock / añade variación al prompt de IA (máx. 5). */
  variant?: number;
  /** Movimiento 2.5D elegido por el director de arte (si falta, rota por índice). */
  camera?: 'push' | 'pull' | 'drift_left' | 'drift_right';
  /** ai / ai_image / auto: personajes que se repiten en la historia y salen en esta escena (aspecto fijo). */
  cast?: CastMember[];
  /** ai: sigue la misma acción y lugar que la escena anterior; su toma empieza en el último fotograma de aquella. */
  continues?: boolean;
  unreal?: boolean;
  /** auto: modalidad que el Director Visual eligió para ESTE plano (la escalera empieza por ella). */
  prefer?: ScenePreference;
}

/** Modalidad preferida por escena: vídeo real de archivo, vídeo generado por IA, imagen IA animada o tarjeta tipográfica. */
export type ScenePreference = 'stock' | 'ai_video' | 'ai_image' | 'stickman' | 'text';

export const MAX_STOCK_SCENES = 15;
export const MAX_AI_SCENES = 12;
/** Imágenes IA con movimiento 2.5D (cada una gasta 1 imagen del cupo diario gratuito). */
export const MAX_AI_IMAGE_SCENES = 8;

const UPLOAD_RE = /^\/v1\/media\/uploads\/([A-Za-z0-9._-]+)\.([A-Za-z0-9]+)$/;
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);
const VIDEO_EXT = new Set(['mp4', 'webm']);


/** Detecta el formato real del archivo mediante su firma binaria. */
export function detectMediaType(buffer: Buffer): 'video/mp4' | 'video/webm' | 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buffer.length >= 12 && ['ftyp', 'styp'].includes(buffer.toString('ascii', 4, 8))) return 'video/mp4';
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'video/webm';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
export function uploadKind(url: string): 'image' | 'video' | null {
  const m = UPLOAD_RE.exec(String(url || '').trim());
  if (!m) return null;
  const ext = m[2].toLowerCase();
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  return null;
}

/** Normaliza lo que llega del cliente: una entrada por escena; lo no válido es un error claro (nunca se ignora en silencio). */
/** Hasta 3 búsquedas de 120 caracteres, sin vacías ni repetidas; undefined si no queda ninguna. */
function cleanQueries(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const q of raw) {
    if (typeof q !== 'string') continue;
    const t = q.trim().slice(0, 120);
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
    if (out.length === 3) break;
  }
  return out.length ? out : undefined;
}

export function normalizeSceneMedia(raw: unknown, sceneCount: number): { specs: SceneMediaSpec[]; errors: string[] } {
  const errors: string[] = [];
  const specs: SceneMediaSpec[] = Array.from({ length: sceneCount }, () => ({ kind: 'auto' as const }));
  if (raw === undefined || raw === null) return { specs, errors };
  if (!Array.isArray(raw)) return { specs, errors: ['"sceneMedia" debe ser una lista (una entrada por escena).'] };
  if (raw.length > sceneCount) errors.push(`"sceneMedia" tiene ${raw.length} entradas pero el guion tiene ${sceneCount} escenas.`);
  raw.slice(0, sceneCount).forEach((item, i) => {
    const n = i + 1;
    if (item === null || item === undefined) return;
    const o = item as Record<string, unknown>;
    const kind = String(o.kind || 'text') as SceneSourceKind;
    if (!['text', 'image', 'video', 'stock', 'ai', 'ai_image', 'stickman', 'blender', 'auto'].includes(kind)) {
      errors.push(`Escena ${n}: tipo de fuente no válido (${String(o.kind).slice(0, 20)}).`);
      return;
    }
    if (kind === 'image' || kind === 'video') {
      const url = String(o.url || '').trim();
      const k = uploadKind(url);
      if (!k) errors.push(`Escena ${n}: sube primero el archivo al Gateway (se esperaba /v1/media/uploads/… con extensión de imagen o vídeo).`);
      else if (k !== kind) errors.push(`Escena ${n}: el archivo es ${k === 'image' ? 'una imagen' : 'un vídeo'} pero se pidió ${kind === 'image' ? 'imagen' : 'vídeo'}.`);
      else if (o.generated === true) {
        if (kind !== 'video' || !/\/gen_[A-Za-z0-9]+\.mp4$/.test(url)) errors.push(`Escena ${n}: marca «generado por IA» no válida (solo clips importados por la ruta generativa).`);
        else specs[i] = { kind, url, generated: true };
      } else specs[i] = { kind, url };
      return;
    }
    if (kind === 'blender') {
      const rawScene = o.blenderScene;
      if (!rawScene || typeof rawScene !== 'object' || Array.isArray(rawScene)) {
        errors.push(`Escena ${n}: falta la especificación 3D del Director.`);
        return;
      }
      const b = rawScene as Record<string, unknown>;
      const oneOf = (value: unknown, values: string[]) =>
        typeof value === 'string' && values.includes(value);

      const environments = ['city','interior','lab','landscape','studio','product_stage','road'];
      const cameras = ['wide','push_in','orbit','tracking','aerial','static'];
      const lights = ['daylight','golden_hour','night','neon','studio','soft'];
      const animations = ['none','turntable','drive_by','flythrough','assembly','idle'];
      const styles = ['cinematic','realistic','stylized','sci_fi','advertising'];
      const objectTypes = ['building','vehicle','product','table','machine','person','tree','rock','light','sign'];

      if (!oneOf(b.environment, environments) ||
          !oneOf(b.camera, cameras) ||
          !oneOf(b.lighting, lights) ||
          !oneOf(b.animation, animations) ||
          !oneOf(b.style, styles) ||
          !Array.isArray(b.objects) ||
          b.objects.length > 12 ||
          !b.objects.every((item) =>
            !!item && typeof item === 'object' &&
            oneOf((item as Record<string, unknown>).type, objectTypes) &&
            ((item as Record<string, unknown>).description === undefined ||
             typeof (item as Record<string, unknown>).description === 'string')
          )) {
        errors.push(`Escena ${n}: especificación 3D inválida o contiene objetos no permitidos.`);
        return;
      }

      const objects = (b.objects as Array<Record<string, unknown>>).map((item) => ({
        type: item.type as BlenderSceneSpec['objects'][number]['type'],
        ...(typeof item.description === 'string'
          ? { description: item.description.slice(0, 60) }
          : {})
      }));

      specs[i] = {
        kind: 'blender',
        prompt: typeof o.prompt === 'string' ? o.prompt.slice(0, 900) : undefined,
        blenderScene: {
          environment: b.environment as BlenderSceneSpec['environment'],
          camera: b.camera as BlenderSceneSpec['camera'],
          lighting: b.lighting as BlenderSceneSpec['lighting'],
          animation: b.animation as BlenderSceneSpec['animation'],
          style: b.style as BlenderSceneSpec['style'],
          objects
        }
      };
      return;
    }
    const variant = Number.isInteger(o.variant) && Number(o.variant) > 0 ? Math.min(5, Number(o.variant)) : undefined;
    if (kind === 'text') {
      // Solo se conserva el prompt si es una escena dibujada elegida por el Director ([dibujo:…] frase).
      const p = typeof o.prompt === 'string' ? o.prompt.trim() : '';
      specs[i] = /^\[dibujo:[a-z_]{3,24}\]/.test(p) ? { kind, prompt: p.slice(0, 900) } : { kind };
      return;
    }
    const queries = cleanQueries(o.queries);
    const cast = sanitizeCast(o.cast);
    if (kind === 'stock') specs[i] = { kind, ...(typeof o.prompt === 'string' && o.prompt.trim() ? { prompt: o.prompt.trim().slice(0, 1200) } : {}), query: typeof o.query === 'string' ? o.query.slice(0, 120) : undefined, ...(queries ? { queries } : {}), ...(variant ? { variant } : {}) };
    else if (kind === 'ai' || kind === 'ai_image' || kind === 'stickman' || kind === 'auto') specs[i] = { kind, prompt: typeof o.prompt === 'string' ? o.prompt.slice(0, 1200) : undefined, ...(['push', 'pull', 'drift_left', 'drift_right'].includes(String(o.camera)) ? { camera: o.camera as NonNullable<SceneMediaSpec['camera']> } : {}), ...(kind !== 'stickman' && typeof o.query === 'string' && o.query.trim() ? { query: o.query.trim().slice(0, 120) } : {}), ...(kind !== 'stickman' && queries ? { queries } : {}), ...(kind !== 'stickman' && cast ? { cast } : {}), ...(kind === 'ai' && o.continues === true && i > 0 ? { continues: true } : {}), ...(kind === 'auto' && ['stock', 'ai_video', 'ai_image', 'stickman', 'text'].includes(String(o.prefer)) ? { prefer: o.prefer as ScenePreference } : {}), ...(variant ? { variant } : {}) };
  });
  raw.slice(0, sceneCount).forEach((item, i) => {
    const show = (item as { show?: unknown } | null)?.show;
    if (typeof show === 'string' && show.trim() && !['text', 'image', 'video'].includes(specs[i].kind)) specs[i] = { ...specs[i], show: show.trim().slice(0, 400) };
  });
  const stock = specs.filter((s) => (!isHistoricalVisualContext(JSON.stringify(s || '')) || !HISTORICAL_BLOCK_TERMS.some(t => JSON.stringify(s || '').toLowerCase().includes(t))) && s.kind === 'stock').length;
  const ai = specs.filter((s) => s.kind === 'ai').length;
  if (stock > MAX_STOCK_SCENES) errors.push(`Máximo ${MAX_STOCK_SCENES} escenas con stock por vídeo.`);
  if (ai > MAX_AI_SCENES) errors.push(`Máximo ${MAX_AI_SCENES} escenas con IA por vídeo.`);
  const aiImg = specs.filter((s) => s.kind === 'ai_image').length;
  if (aiImg > MAX_AI_IMAGE_SCENES) errors.push(`Máximo ${MAX_AI_IMAGE_SCENES} escenas con imagen IA por vídeo.`);
  if (specs.filter((s) => s.kind === 'auto').length > 15) errors.push('Demasiadas escenas en modo automático.');
  return { specs, errors };
}

/** Elige el mejor resultado: el que más se parece a la orientación pedida; los vídeos antes que las fotos si se prefieren. */

const HISTORICAL_BLOCK_TERMS = ['cartoon', 'anime', 'stickman', 'monigote', 'tv', 'television', 'neon', 'traffic', 'highway', 'city skyline'];
function isHistoricalVisualContext(text = '') {
  return /epecu|ruinas|histori|documental|archivo|epoca|antiguo|inundad/i.test(text);
}

export function pickStockItem(
  items: UnifiedMediaItem[],
  aspect: '9:16' | '16:9',
  preferVideo = true,
  query?: string
): UnifiedMediaItem | undefined {
  const usable = items.filter((i) =>
    (i.type === 'video' || i.type === 'photo') &&
    /^https:\/\//i.test(i.downloadUrl || '')
  );
  if (!usable.length) return undefined;

  const tokenize = (raw: string): string[] =>
    [...new Set(
      String(raw || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w))
        .filter((word) => word.length >= 3)
    )];

  const terms = tokenize(query || '');

  const relevanceScore = (item: UnifiedMediaItem): number => {
    if (!terms.length) return 1;
    const titleTokens = new Set(tokenize(item.title || ''));
    if (!titleTokens.size) return 0.25;
    let score = 0;
    for (const term of terms) {
      if (titleTokens.has(term)) {
        score += 1;
      } else if ([...titleTokens].some((t) => t.startsWith(term) || term.startsWith(t))) {
        score += 0.6;
      }
    }
    return score / terms.length;
  };

  const scored = usable.map((item) => ({ item, rel: relevanceScore(item) }));
  const filtered = terms.length
    ? scored.filter(({ rel }) => (terms.length === 1 ? rel >= 0.45 : rel >= 0.30))
    : scored;

  // Sin coincidencias de palabras (p. ej. búsqueda en español contra títulos en inglés) se usa el orden por puntuación, no se descarta todo.

  const pool = filtered.length ? filtered : scored;

  const wantPortrait = aspect === '9:16';
  const rank = (entry: { item: UnifiedMediaItem; rel: number }): number => {
    const i = entry.item;
    const ratio = i.width > 0 && i.height > 0 ? i.width / i.height : 1;
    const orient = wantPortrait
      ? (ratio < 0.85 ? 2 : ratio < 1.2 ? 1 : 0)
      : (ratio > 1.3 ? 2 : ratio > 0.9 ? 1 : 0);
    const res = Math.min(1, Math.max(i.width, i.height) / 1920);
    return entry.rel * 6 + orient * 2.5 + res;
  };

  const preferredType = preferVideo ? 'video' : 'photo';
  const sorted = [...pool].sort((a, b) => {
    const typePriority = Number(b.item.type === preferredType) - Number(a.item.type === preferredType);
    return typePriority || rank(b) - rank(a);
  });

  const sameType = sorted.filter((e) => e.item.type === preferredType);
  // Variedad sin perder calidad: solo se sortea entre los que son casi tan buenos como el mejor (antes, entre los 7 primeros, aunque fuesen peores o de la orientación contraria).
  const ranked = sameType.length ? sameType : sorted;
  const best = rank(ranked[0]);
  const candidates = ranked.filter((e) => best - rank(e) <= 0.9).slice(0, 7);
  if (candidates.length === 1) return candidates[0].item;

  const seedStr = String(query || '') + '|' + aspect + '|' + Date.now().toString().slice(-4) + '|' + String(candidates.length);
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = ((hash << 5) - hash + seedStr.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash) % candidates.length;
  return candidates[idx]?.item;
}
export function formatCredit(item: Pick<UnifiedMediaItem, 'title' | 'author' | 'source' | 'license'>): string {
  const bits = [String(item.title || '').slice(0, 70), item.author, item.source, item.license].map((s) => String(s || '').trim()).filter(Boolean);
  return bits.join(' · ');
}

export const MOTIONS = ['zoom_in', 'pan_right', 'zoom_out'] as const;
export function motionFor(index: number): (typeof MOTIONS)[number] {
  return MOTIONS[index % MOTIONS.length];
}

export type SceneSourceUsed = 'text' | 'image' | 'video' | 'stock_video' | 'stock_photo' | 'ai' | 'ai_image' | 'animation';
export interface SceneSourceReport {
  scene: number;
  requested: SceneSourceKind;
  used: SceneSourceUsed;
  /** Si se pidió otra cosa y hubo que usar tarjeta de texto, por qué. */
  fallbackReason?: string;
  credit?: string;
  /** Solo en modo `auto`: pasos probados en orden y su resultado (para que el usuario vea por qué se usó cada método). */
  attempts?: Array<{ step: LadderStep; ok: boolean; reason?: string }>;
  /** Control de calidad de la imagen (solo imagen IA): nitidez medida, avisos, si se regeneró y el encuadre usado. */
  qc?: { sharpness: number; flags: string[]; regenerated: boolean; layout: 'cover' | 'fit_blur'; depth?: 'depth_anything_v2_small' | 'pseudo' };
  /** Solo con finishPreset 'social_pro': puntuación 0-100 de relevancia del stock elegido (título + ruta, orientación, resolución). */
  relevance?: { score: number; title?: string };
  /** Solo con finishPreset 'social_pro' y visión disponible: el clip se eligió mirando miniaturas (puntuación 0-100, motivo y la búsqueda que lo dio). */
  visualPick?: { score: number; reason: string; query: string };
}

export type LadderStep = 'ai_video' | 'ai_image' | 'stock' | 'stickman' | 'text';

/** Qué hay disponible ahora mismo en este Gateway (lo calcula la ruta; aquí solo se decide el orden). */
export interface LadderCapabilities {
  /** Hay al menos un motor de vídeo IA gratuito conectado (GPU remota / ComfyUI / etc.). */
  aiVideo: boolean;
  /** Hay token de Cloudflare y queda cupo de imágenes hoy. */
  aiImage: boolean;
  /** Hay al menos una fuente de stock utilizable. */
  stock: boolean;
  /** Stickman Video Director instalado en este PC (animación de palitos, local y gratis). */
  stickman?: boolean;
  /** Motor 3D Blender EEVEE/Workbench disponible en el Gateway. */
  blender?: boolean;
}

function available(caps: LadderCapabilities, s: LadderStep): boolean {
  return s === 'text' || (s === 'ai_video' ? caps.aiVideo : s === 'ai_image' ? caps.aiImage : s === 'stickman' ? Boolean(caps.stickman) : caps.stock);
}

/**
 * Escalera de métodos de una escena en modo `auto`, de más a menos ambicioso. Siempre acaba en `text` (tarjeta animada),
 * que no depende de nada externo, de modo que una escena nunca se queda sin imagen.
 *  1) ai_video  — clip generado por IA en tu GPU / servidor (el único que es vídeo generativo de verdad)
 *  2) ai_image  — imagen IA + movimiento 2.5D en tu CPU (NO es vídeo generativo: es una imagen animada)
 *  3) stock     — clip o foto real de bancos libres (con crédito de autoría)
 *  4) text      — tarjeta tipográfica animada
 * `prefer` permite al usuario forzar el arranque en un escalón concreto (p. ej. gastar menos GPU: empezar en ai_image).
 */
export function planLadder(caps: LadderCapabilities, prefer?: LadderStep): LadderStep[] {
  const all: LadderStep[] = ['ai_video', 'ai_image', 'stock', 'stickman', 'text'];
  const start = prefer ? Math.max(0, all.indexOf(prefer)) : 0;
  return all.slice(start).filter((s) => available(caps, s));
}

/**
 * Escalera de UNA escena según la modalidad que el Director Visual eligió para ese plano. Nunca se pierde una escena:
 * lo elegido va primero y el resto queda como respaldo, siempre terminando en la tarjeta.
 *  - stock    → vídeo real de archivo → vídeo IA → imagen IA → tarjeta (lugares, personas, acciones reales)
 *  - ai_video → vídeo IA → imagen IA → archivo → tarjeta (movimiento, acción, fantasía: lo que una foto no cuenta)
 *  - ai_image → imagen IA → vídeo IA → archivo → palitos → tarjeta (ideas abstractas, emociones, conceptos quietos)
 *  - stickman → animación de palitos → imagen IA → archivo → tarjeta (explicaciones, pasos, consejos)
 *  - text     → tarjeta tipográfica (cifras, frases para leer)
 *  - sin preferencia → la escalera clásica (`planLadder`).
 */
export function sceneLadder(caps: LadderCapabilities, prefer?: ScenePreference): LadderStep[] {
  if (prefer === 'text') return ['text'];
  const order: LadderStep[] =
    prefer === 'stickman'
      ? ['stickman', 'ai_video', 'ai_image', 'stock', 'text']
      : prefer === 'stock'
        ? ['stock', 'ai_video', 'ai_image', 'stickman', 'text']
        : prefer === 'ai_image'
          ? ['ai_image', 'stock', 'ai_video', 'stickman', 'text']
          : ['ai_video', 'stock', 'ai_image', 'stickman', 'text'];
  return order.filter((s) => available(caps, s));
}

/**
 * Especialidades del catálogo que sugiere un prompt de escena (para que el director elija el motor).
 * Vocabulario del catálogo: cinematic, realistic, humans_faces, complex_motion, environments, advertising_product,
 * animals_nature, vehicles, anime_cartoon, fantasy_scifi… Siempre incluye `cinematic` como base.
 */
export function stylesForPrompt(prompt: string): string[] {
  const t = String(prompt || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const rules: Array<[RegExp, string]> = [
    [/\b(persona|gente|rostro|cara|mujer|hombre|joven|equipo|emprendedor\w*|creador\w*|person|people|face|woman|man|portrait)\b/, 'humans_faces'],
    [/\b(ciudad|paisaje|montan\w*|playa|bosque|cielo|amanecer|atardecer|noche|calle|city|landscape|mountains?|beach|forest|sky|sunrise|sunset|night|street|ocean|waves?)\b/, 'environments'],
    [/\b(producto|marca|anuncio|lanzamiento|venta\w*|tienda)\b/, 'advertising_product'],
    [/\b(corre\w*|salta\w*|baila\w*|accion|velocidad|persecucion|movimiento|explosi\w*|running|jumping|dancing|action|speed|chase|explosion|flying|crashing)\b/, 'complex_motion'],
    [/\b(animal\w*|perro|gato|ave\w*|pajaro|naturaleza)\b/, 'animals_nature'],
    [/\b(autos?|coches?|motos?|carros?|aviones?|avion|trenes?|tren)\b/, 'vehicles'],
    [/\b(anime|caricatura|dibujo animado|cartoon|animated)\b/, 'anime_cartoon'],
    [/\b(futuro|futurista|robot|espacio|galaxia|ciencia ficcion|future|futuristic|space|galaxy|sci-?fi|fantasy|magic)\b/, 'fantasy_scifi'],
  ];
  const out = ['cinematic'];
  for (const [re, tag] of rules) if (re.test(t) && !out.includes(tag)) out.push(tag);
  return out.slice(0, 4);
}



