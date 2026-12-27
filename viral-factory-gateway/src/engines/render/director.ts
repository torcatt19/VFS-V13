/**
 * Director de producción: la vía fácil. El usuario solo da su texto, para qué es y dónde lo publicará; el director
 * (cuatro "agentes" que son reglas deterministas, no modelos de IA) decide el formato, el estilo, la ruta de cada escena
 * y el plan de reintentos. Lógica pura (sin red ni archivos) para poder probarla.
 *
 * HONESTO: "elegir lo mejor" aquí significa recorrer la escalera de métodos que el Gateway tiene realmente disponibles
 * (vídeo IA en GPU → imagen IA + 2.5D → vídeo de archivo → tarjeta animada). Si hoy solo hay tarjetas, el resultado
 * será tipográfico y el informe lo dice; no se promete una calidad que el equipo no tiene.
 */
import { stockQueryFor } from './generative-pack.js';
import { composeImagePrompt, fallbackStoryboard, type Storyboard } from './storyboard.js';
import { MAX_AI_IMAGE_SCENES, MAX_AI_SCENES, MAX_STOCK_SCENES, type LadderCapabilities, type SceneMediaSpec, type ScenePreference } from './scene-media.js';
import type { BriefScene } from './video-brief.js';
import { planLocalProduction, type LocalMood, type LocalProductionPlan } from './local-production.js';

export type PurposeId = 'viral' | 'venta' | 'educar' | 'historia';
export type PlatformId = 'vertical' | 'horizontal';
export type SubtitleStyle = 'hormozi' | 'minimalist' | 'gaming' | 'cinema';

export interface Purpose {
  id: PurposeId;
  label: string;
  hint: string;
  mood: LocalMood | 'auto';
  subtitleStyle: SubtitleStyle;
  defaultPlatform: PlatformId;
  cta: string;
  example: string;
}

export const PURPOSES: Purpose[] = [
  { id: 'viral', label: 'Vídeo viral para redes', hint: 'Corto, directo y con gancho en el primer segundo.', mood: 'auto', subtitleStyle: 'hormozi', defaultPlatform: 'vertical', cta: 'Sígueme para más', example: 'Nadie te dice esto sobre crecer en redes. La constancia vence al talento cada semana. Publica una idea clara, no diez confusas. Hoy es el día: publica tu primer vídeo.' },
  { id: 'venta', label: 'Anuncio o vender algo', hint: 'Muestra el problema, la solución y qué hacer ahora.', mood: 'clean_bright', subtitleStyle: 'hormozi', defaultPlatform: 'vertical', cta: 'Escríbenos hoy', example: 'Estás perdiendo clientes cada día por no responder a tiempo. Nuestro sistema contesta por ti en segundos. Sin instalar nada y sin contratos. Pruébalo hoy y mira la diferencia.' },
  { id: 'educar', label: 'Explicar o enseñar', hint: 'Claro y ordenado, para que se entienda a la primera.', mood: 'clean_bright', subtitleStyle: 'minimalist', defaultPlatform: 'horizontal', cta: 'Guarda este vídeo', example: 'Cómo funciona un algoritmo de recomendación. Primero recoge lo que ves y lo que te gusta. Después compara tus gustos con los de otras personas. Por último te muestra lo que probablemente te interese.' },
  { id: 'historia', label: 'Historia o motivación', hint: 'Emocional, con inicio, tensión y cierre.', mood: 'cinematic', subtitleStyle: 'cinema', defaultPlatform: 'vertical', cta: 'Sígueme para más historias', example: 'Hace un año nadie veía mis vídeos. Seguí publicando aunque me dolía. Un día uno de ellos llegó a miles de personas. No fue suerte: fue no rendirme cuando nadie miraba.' },
];

export const PLATFORMS: Array<{ id: PlatformId; label: string; aspect: '9:16' | '16:9'; hint: string }> = [
  { id: 'vertical', label: 'TikTok · Reels · Shorts', aspect: '9:16', hint: 'Vertical, para el móvil.' },
  { id: 'horizontal', label: 'YouTube · web · presentaciones', aspect: '16:9', hint: 'Horizontal, para pantalla ancha.' },
];

export const MAX_ATTEMPTS = 3;

export interface Strategy { attempt: 1 | 2 | 3; label: string; useAi: boolean; useStock: boolean; voice: boolean; music: boolean }
export const STRATEGIES: Strategy[] = [
  { attempt: 1, label: 'Mejor ruta disponible', useAi: true, useStock: true, voice: true, music: true },
  { attempt: 2, label: 'Ruta segura sin IA (vídeo de archivo y tarjetas)', useAi: false, useStock: true, voice: true, music: true },
  { attempt: 3, label: 'Versión mínima garantizada (tarjetas animadas, subtítulos y música local)', useAi: false, useStock: false, voice: false, music: false },
];

export type VoiceChoice = 'auto' | 'femenina' | 'masculina';
/** Voces de Edge (gratis, necesitan Internet). Si Edge falla y entra la voz de Windows, el Gateway usa la suya y el género puede no respetarse. */
export const VOICE_IDS: Record<Exclude<VoiceChoice, 'auto'>, string> = { femenina: 'es-MX-DaliaNeural', masculina: 'es-CO-GonzaloNeural' };
export interface DirectorInput {
  text: string; purpose: PurposeId; platform?: PlatformId; cta?: string; handle?: string;
  voice?: VoiceChoice; subtitleStyle?: SubtitleStyle | 'auto';
  /** «Otra toma» por escena (0 = la mejor). Solo cuenta si el número de escenas no cambió. */
  variants?: number[];
  /** Presupuesto total en USD para vídeo IA de pago (solo cuenta con VF_ALLOW_PAID_VIDEO_ENGINES=1). Los reintentos no gastan. */
  videoBudgetUsd?: number;
  /** Estilo visual de todo el vídeo: «auto» (el Director decide por escena) o «stickman» (animación de palitos explicativa). */
  visualStyle?: 'auto' | 'stickman';
  /** Personaje elegido en el Studio: produce-local lo dibuja bajo los subtítulos. Sin clave = sin personaje. */
  character?: { id: string; mode: 'auto' | 'pause_side' | 'walk_across' | 'none' };
  /** Ajustes por escena hechos por la persona: null = «el Director decide»; un valor sustituye el sceneMedia de esa escena.
   *  Si la longitud no coincide con el número de escenas se ignora entero. */
  sceneOverrides?: Array<SceneMediaSpec | null>;
  /** Vídeo descrito con instrucciones: qué se dice y qué se ve en cada escena. Fija `text` y `sceneOverrides`. */
  briefScenes?: BriefScene[];
  /** Vídeo fuente de Video Remix cuyos clips/escenas/transcripción el equipo puede decidir reutilizar (o no). */
  sourceRemixAssetId?: string;
  /** Si es false, los agentes ignoran los clips guardados de Video Remix. */
  useRemixClips?: boolean;
  /** Preferencias compartidas (Modo IA / fácil). Un `false` explícito solo puede APAGAR música o voz; los reintentos mantienen sus propios apagados. */
  visualMood?: LocalMood | 'auto';
  withMusic?: boolean;
  withVoice?: boolean;
  /** «Acabado profesional para redes»: se reenvía a produce-local (solo en 9:16). Sin clave = acabado de siempre. */
  finishPreset?: 'social_pro';
  /** Lo que la persona fijó en el Modo director: manda sobre lo que elijan el Productor y las reglas. */
  studio?: StudioChoices;
}

export interface StudioChoices {
  voiceProvider?: 'auto' | 'edge_tts' | 'local_windows' | 'gemini' | 'openai' | 'elevenlabs';
  voiceId?: string; voiceRate?: number; musicAudioUrl?: string; musicVolume?: number;
  watermarkPosition?: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';
  /** Dirección visual pedida (ancla de estilo e instrucciones): la lee el Director, nunca se narra. */
  direction?: string;
}

const STUDIO_VOICES = ['elevenlabs', 'auto', 'edge_tts', 'local_windows', 'gemini', 'openai'] as const;
const STUDIO_CORNERS = ['top_left', 'top_right', 'bottom_left', 'bottom_right'] as const;

/** Solo valores válidos; lo raro no viaja. */
export function parseStudioChoices(raw: unknown): StudioChoices | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined);
  const music = str(o.musicAudioUrl, 2000);
  const out: StudioChoices = {
    voiceProvider: STUDIO_VOICES.find((v) => v === o.voiceProvider),
    voiceId: str(o.voiceId, 120),
    voiceRate: num(o.voiceRate, 0.5, 2),
    musicAudioUrl: music && /^(music:\/\/|https?:\/\/|\/v1\/media\/uploads\/)/.test(music) ? music : undefined,
    musicVolume: num(o.musicVolume, 0, 1),
    watermarkPosition: STUDIO_CORNERS.find((v) => v === o.watermarkPosition),
    direction: str(o.direction, 500),
  };
  const set = Object.entries(out).filter(([, v]) => v !== undefined);
  return set.length ? (Object.fromEntries(set) as StudioChoices) : undefined;
}

/** Campos de produce-local que fija la persona. No encienden la voz ni la música que el intento o la preferencia apagaron. */
export function studioBody(s: StudioChoices | undefined, body: { voiceProvider?: unknown; music?: unknown }): Record<string, unknown> {
  if (!s) return {};
  const voice = body.voiceProvider !== 'none', music = body.music !== 'none';
  return {
    ...(voice && s.voiceProvider ? { voiceProvider: s.voiceProvider } : {}),
    ...(voice && s.voiceId ? { voiceId: s.voiceId } : {}),
    ...(voice && s.voiceRate !== undefined ? { voiceRate: s.voiceRate } : {}),
    ...(music && s.musicAudioUrl ? { musicAudioUrl: s.musicAudioUrl } : {}),
    ...(music && s.musicVolume !== undefined ? { musicVolume: s.musicVolume } : {}),
    ...(s.watermarkPosition ? { watermarkPosition: s.watermarkPosition } : {}),
  };
}
export interface AgentNote { agent: 'guionista' | 'director' | 'productor' | 'calidad'; text: string }

export interface Brief {
  plan: LocalProductionPlan;
  sceneTexts: string[];
  aspectRatio: '9:16' | '16:9';
  strategy: Strategy;
  body: {
    title: string;
    script: string;
    aspectRatio: '9:16' | '16:9';
    subtitleStyle: SubtitleStyle;
    visualMood: LocalMood | 'auto';
    voiceProvider: 'auto' | 'none';
    voiceId?: string;
    music: 'auto' | 'none';
    ctaText?: string;
    watermarkHandle?: string;
    progressBar: boolean;
    sceneMedia: Array<SceneMediaSpec | null>;
    /** Rutas que la ESTRATEGIA de este intento permite. La producción no prueba otras aunque el Gateway las tenga
     *  (p. ej. el intento 2 «sin IA» no debe volver a la IA en la escalera de una escena). */
    allowedRoutes: LadderCapabilities;
    character?: { id: string; mode: 'auto' | 'pause_side' | 'walk_across' | 'none' };
    finishPreset?: 'social_pro';
  };
  routes: string[];
  agents: AgentNote[];
  upgrades: string[];
  storyboard: Storyboard;
}

const SUB_NAMES: Record<SubtitleStyle, string> = { hormozi: 'grandes y dinámicos', minimalist: 'limpios y discretos', gaming: 'llamativos', cinema: 'elegantes tipo cine' };
const PLACEHOLDER_RE = /\[[^\]]{1,80}\]/;
const MAX_AUTO = 15;

export function purposeById(id: unknown): Purpose | undefined {
  return PURPOSES.find((p) => p.id === id);
}

/** Rutas que el Gateway tiene disponibles hoy, en lenguaje llano y por orden de preferencia. */
function mixSummary(mix: SceneChoice[]): string {
  const c = (k: ScenePreference) => mix.filter((m) => m.prefer === k).length;
  const parts = [[c('ai_video'), 'vídeo generado por IA'], [c('stickman'), 'animación de palitos'], [c('stock'), 'vídeo real de archivo'], [c('ai_image'), 'imagen IA animada'], [c('text'), 'tarjeta']] as const;
  return parts.filter(([n]) => n > 0).map(([n, w]) => `${n} con ${w}`).join(', ');
}

export function routeNames(caps: LadderCapabilities): string[] {
  const r: string[] = [];
  if (caps.aiVideo) r.push('vídeo generado por IA');
  if (caps.aiImage) r.push('imagen IA con movimiento');
  if (caps.stock) r.push('vídeo real de archivo');
  if (caps.stickman) r.push('animación de palitos (Stickman)');
  r.push('tarjeta animada con texto');
  return r;
}

/** Qué falta conectar para subir la calidad (solo lo gratuito; presupuesto 0). */
export function upgradesFor(caps: LadderCapabilities): string[] {
  const u: string[] = [];
  if (!caps.aiImage) u.push('Conectar una cuenta gratuita de Cloudflare Workers AI para imágenes IA con movimiento.');
  if (!caps.aiVideo) u.push('Revisar Internet: el vídeo IA gratis usa los Spaces de Hugging Face (con HUGGINGFACE_API_KEYS se usa la cuota diaria de tu cuenta).');
  if (!caps.stock) u.push('Revisar la conexión a Internet o añadir claves gratuitas de Pexels/Pixabay para vídeo de archivo.');
  return u;
}

// ---------------------------------------------------------------------------------------------------------------------
// Director Visual por escena (v14.3): cada plano recibe la modalidad que MEJOR lo representa, sin cuotas artificiales.
//  - movimiento, acción, naturaleza en movimiento, fantasía o ciencia ficción → vídeo generado por IA
//  - personas, lugares y acciones cotidianas reales → vídeo real de archivo (la IA aún falla con caras y manos)
//  - ideas abstractas o emociones quietas → imagen IA animada (2.5D)
//  - cifras y frases para leer → tarjeta tipográfica
// Solo se cambia la modalidad si el recurso no está disponible o si se acaba la cuota gratuita por vídeo (y se explica).
// ---------------------------------------------------------------------------------------------------------------------
const norm = (t: string) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const REAL_RE = /\b(persona|personas|gente|mujer|hombre|nino|nina|ninos|familia|amig|equipo|cliente|clientes|oficina|trabaj|negocio|tienda|empresa|ciudad|calle|casa|cocina|comida|cafe|restaurante|mercado|playa|mar|montan|bosque|naturaleza|campo|parque|deporte|gimnasio|correr|coche|carro|auto|viaj|avion|aeropuerto|escuela|universidad|estudi|hospital|medico|mano|manos|telefono|celular|computador|ordenador|portatil|dinero|compr|vend|reunion|evento|concierto|fiesta|perro|gato|animal|lluvia|sol|atardecer|amanecer|noche|cielo|agua|fabrica|construccion)/;
const ABSTRACT_RE = /\b(idea|ideas|imagina|sueno|suenos|futuro|magia|magic|universo|espacio|galaxia|planeta|energia|alma|mente|pensamiento|emocion|miedo|esperanza|exito|fracaso|libertad|tiempo|destino|algoritmo|inteligencia artificial|\bia\b|virtual|digital|tecnologia|robot|neon|fantas|epico|leyenda|secreto|misterio|poder|crecer|cambio|transform|motivacion|inspira|nadie|siempre|nunca)/;
// Movimiento que una foto no puede contar (en el texto o en el plano en inglés del storyboard).
const MOTION_RE = /\b(vuela|volar|vuelo|explot|estall|corre[nr]?\b|corriendo|salta|baila|gira|cae|caen|cayendo|ola|olas|fuego|llamas|tormenta|rayo|cascada|despega|persig|carrera|choca|nada[nr]?\b|nadando|galop|crece|florece|derrite|transforma|flying|flies|explod|explosion|running|jumping|dancing|spinning|falling|waves?|crashing|fire|flames|storm|lightning|waterfall|launch|chase|racing|swimming|growing|blooming|melting|morph|timelapse|time-lapse|drone shot|camera flies)/;
const FANTASY_RE = /\b(dragon|dragones|criatura|monstruo|nave espacial|galaxia|planeta|universo|portal|hechizo|magia|fantasia|futurista|robot|cyberpunk|spaceship|galaxy|planet|creature|monster|wizard|spell|fantasy|futuristic|sci-?fi)/;
// Explicaciones paso a paso, consejos y reglas: lo que mejor cuenta un personaje de palitos.
const EXPLAIN_RE = /\b(paso|pasos|primero|segundo|tercero|despues|luego|por ultimo|finalmente|consejo|truco|clave|regla|metodo|como se|como hacer|significa|es decir|por ejemplo|recuerda|aprende|explic|define|diferencia)/;
const NUMERIC_RE = /(\d+\s*%|\$\s*\d|\d+\s*(usd|dolares|pesos|euros|mil|millones)|\b\d+\s*(pasos|claves|razones|consejos|segundos|minutos|dias|semanas|meses|anos)\b)/;

export interface SceneChoice { prefer: ScenePreference; why: string }

/** Modalidad «natural» de un plano según su texto y la descripción visual del storyboard (lógica pura, probada). */
export function naturalModality(sceneText: string, shotPrompt = '', stockQuery = ''): SceneChoice {
  const t = norm(sceneText), v = norm(`${shotPrompt} ${stockQuery}`);
  if (NUMERIC_RE.test(t) && t.split(/\s+/).length <= 18) return { prefer: 'text', why: 'cifra o dato para leer' };
  if (FANTASY_RE.test(t) || FANTASY_RE.test(v)) return { prefer: 'ai_video', why: 'algo imaginado que no existe en archivo' };
  const motion = MOTION_RE.test(t) || MOTION_RE.test(v);
  const real = (REAL_RE.test(t) ? 2 : 0) + (REAL_RE.test(v) ? 1 : 0);
  const abstract = (ABSTRACT_RE.test(t) ? 2 : 0) + (ABSTRACT_RE.test(v) ? 1 : 0);
  if (motion && real <= abstract + 1) return { prefer: 'ai_video', why: 'movimiento que una foto no cuenta' };
  if (real > abstract) return { prefer: 'stock', why: 'personas, lugares o acciones reales' };
  if (abstract > real) return { prefer: 'ai_image', why: 'idea abstracta o emocional' };
  if (motion) return { prefer: 'ai_video', why: 'movimiento que una foto no cuenta' };
  return { prefer: 'stock', why: 'plano neutro' };
}

/**
 * Ajusta la modalidad de cada escena a lo DISPONIBLE hoy y a los topes de cuota gratuita por vídeo. No impone
 * porcentajes: si todas las escenas piden archivo y hay archivo, todas van con archivo.
 */
export function planSceneMix(scenes: Array<{ text: string; prompt?: string; query?: string }>, caps: LadderCapabilities, opts: { purpose?: string; visualStyle?: 'auto' | 'stickman' } = {}): SceneChoice[] {
  const out = scenes.map((s) => {
    const nat = naturalModality(s.text, s.prompt, s.query);
    if (!caps.stickman || nat.prefer === 'text') return nat;
    // Estilo elegido por la persona: todo el vídeo en animación de palitos (salvo cifras, que siguen como tarjeta).
    if (opts.visualStyle === 'stickman') return { prefer: 'stickman' as const, why: 'estilo elegido: animación de palitos' };
    // Las explicaciones y consejos usan Stickman, salvo cuando el plano requiere personas, lugares o acciones reales.
    const sceneText = norm(s.text);
    const visualText = norm(`${s.prompt || ''} ${s.query || ''}`);
    if (EXPLAIN_RE.test(sceneText) && !REAL_RE.test(sceneText) && !REAL_RE.test(visualText)) {
      return { prefer: 'stickman' as const, why: 'explicación o consejo: lo cuenta mejor un personaje de palitos' };
    }
    // No mezclar pizarra Stickman en escenas fotorrealistas salvo selección explícita.
    return nat;
  });
  const fallback = (c: SceneChoice, why: string): SceneChoice => {
    const last = (): SceneChoice => (caps.stickman ? { prefer: 'stickman', why: `${why}; la cuenta un personaje de palitos` } : { prefer: 'text', why: 'sin fuentes externas' });
    if (c.prefer === 'ai_video') return caps.stock ? { prefer: 'stock', why } : caps.aiImage ? { prefer: 'ai_image', why } : last();
    if (c.prefer === 'ai_image') return caps.stock ? { prefer: 'stock', why } : caps.aiVideo ? { prefer: 'ai_video', why } : last();
    if (c.prefer === 'stock') return caps.aiVideo ? { prefer: 'ai_video', why } : caps.aiImage ? { prefer: 'ai_image', why } : last();
    if (c.prefer === 'stickman') return caps.stock ? { prefer: 'stock', why } : caps.aiImage ? { prefer: 'ai_image', why } : { prefer: 'text', why };
    return c;
  };
  for (let i = 0; i < out.length; i += 1) {
    const c = out.at(i)!;
    if (c.prefer === 'ai_video' && !caps.aiVideo) out.splice(i, 1, fallback(c, 'no hay vídeo IA disponible hoy'));
    else if (c.prefer === 'ai_image' && !caps.aiImage) out.splice(i, 1, fallback(c, 'no hay imagen IA disponible hoy'));
    else if (c.prefer === 'stock' && !caps.stock) out.splice(i, 1, fallback(c, 'no hay vídeo de archivo disponible'));
    else if (c.prefer === 'stickman' && !caps.stickman) out.splice(i, 1, fallback(c, 'Stickman no está instalado'));
  }
  // Topes por vídeo (cuotas gratuitas reales): vídeo IA (GPU gratuita), imagen IA (cupo diario) y escenas de archivo.
  let vid = 0, ai = 0, st = 0;
  for (let i = 0; i < out.length; i += 1) {
    if (out.at(i)!.prefer === 'ai_video' && ++vid > MAX_AI_SCENES) out.splice(i, 1, caps.aiImage ? { prefer: 'ai_image', why: 'tope de vídeo IA gratis por vídeo (cuota de GPU)' } : caps.stock ? { prefer: 'stock', why: 'tope de vídeo IA gratis por vídeo (cuota de GPU)' } : { prefer: 'text', why: 'tope de vídeo IA' });
    if (out.at(i)!.prefer === 'ai_image' && ++ai > MAX_AI_IMAGE_SCENES) out.splice(i, 1, caps.stock && st < MAX_STOCK_SCENES ? { prefer: 'stock', why: 'tope de imágenes IA' } : { prefer: 'text', why: 'tope de imágenes IA' });
    if (out.at(i)!.prefer === 'stock') st++;
  }
  return out;
}

export function buildBrief(input: DirectorInput, rawCaps: LadderCapabilities, attempt: number, storyboard?: Storyboard): Brief {
  const purpose = purposeById(input.purpose);
  if (!purpose) throw new Error('Elige para qué es el vídeo.');
  const text = String(input.text || '').trim();
  if (PLACEHOLDER_RE.test(text)) throw new Error('Tu texto todavía tiene partes entre corchetes [así]. Reemplázalas por lo tuyo.');
  const platform = PLATFORMS.find((p) => p.id === (input.platform || purpose.defaultPlatform));
  if (!platform) throw new Error('Elige dónde vas a publicarlo.');
  const strategy = STRATEGIES[Math.min(Math.max(Math.floor(attempt), 1), MAX_ATTEMPTS) - 1];
  const plan = planLocalProduction(text, { mood: purpose.mood });

  // Stickman es local (CPU): se mantiene en los intentos 1 y 2; el 3 (mínimo garantizado) usa solo tarjetas.
  const caps: LadderCapabilities = { aiVideo: rawCaps.aiVideo && strategy.useAi, aiImage: rawCaps.aiImage && strategy.useAi, stock: rawCaps.stock && strategy.useStock, stickman: Boolean(rawCaps.stickman) && strategy.attempt < 3 };
  const variantOf = (i: number, prevQuery?: string, curQuery?: string): { variant?: number } => {
    if (input.variants && input.variants.length === plan.scenes.length) {
      const v = Math.floor(Number(input.variants[i]));
      return v > 0 ? { variant: Math.min(5, v) } : {};
    }
    if (i > 0 && prevQuery && curQuery && prevQuery.trim().toLowerCase() === curQuery.trim().toLowerCase()) {
      return { variant: ((i % 4) + 1) };
    }
    return {};
  };
  // Plan visual: el del director de arte (IA) si llegó; si no, el diccionario de respaldo (nítido, sin desenfoque).
  const sb = storyboard && storyboard.shots.length >= plan.scenes.length ? storyboard : fallbackStoryboard(plan.scenes.map((x) => x.text));
  const autoMedia = (strategy.useAi && (caps.aiVideo || caps.aiImage)) || Boolean(caps.stickman);
  const mix = autoMedia
    ? planSceneMix(plan.scenes.map((sc, i) => ({ text: sc.text, prompt: sb.shots[i]?.prompt, query: sb.shots[i]?.stock })), caps, { purpose: purpose.id, visualStyle: input.visualStyle })
    : [];
  const queries = plan.scenes.map((sc, i) => sb.shots[i]?.stock || stockQueryFor(sc.text));
  const overrides = Array.isArray(input.sceneOverrides) && input.sceneOverrides.length === plan.scenes.length ? input.sceneOverrides : undefined;
  const sceneMedia: Brief['body']['sceneMedia'] = plan.scenes.map((sc, i) => {
    const manual = overrides?.[i];
    if (manual) return { ...manual };
    const query = queries[i];
    const prevQuery = i > 0 ? queries[i - 1] : undefined;
    const visual = composeImagePrompt(sb, i);
    const camera = sb.shots[i]?.camera;
    const vOpt = variantOf(i, prevQuery, query);
    if (autoMedia) {
      const prefer = mix.at(i)?.prefer;
      return i < MAX_AUTO ? { kind: 'auto' as const, prompt: visual, ...(camera ? { camera } : {}), ...(query ? { query } : {}), ...(prefer ? { prefer } : {}), ...vOpt } : { kind: 'text' as const };
    }
    if (caps.stock) {
      return i < MAX_STOCK_SCENES ? { kind: 'stock' as const, ...(query ? { query } : {}), ...vOpt } : { kind: 'text' as const };
    }
    return { kind: 'text' as const };
  });
  // Con IA disponible, "auto" ya cae a vídeo de archivo y luego a tarjeta si algo falla; sin IA ni stock todo son tarjetas.
  const routes = routeNames(caps);
  const sec = Math.round(plan.totalDurationSec);
  const cta = (input.cta && input.cta.trim()) || purpose.cta;
  const subs: SubtitleStyle = (['hormozi', 'minimalist', 'gaming', 'cinema'] as const).find((x) => x === input.subtitleStyle) ?? purpose.subtitleStyle;
  const voiceKey: VoiceChoice = input.voice === 'femenina' || input.voice === 'masculina' ? input.voice : 'auto';
  const voiceOn = strategy.voice && input.withVoice !== false;
  const musicOn = strategy.music && input.withMusic !== false;
  const voiceWords = !voiceOn ? 'sin voz, ' : voiceKey === 'auto' ? 'voz automática, ' : `voz ${voiceKey}, `;
  const handle = input.handle && input.handle.trim() ? input.handle.trim().slice(0, 40) : undefined;

  const agents: AgentNote[] = [
    { agent: 'guionista', text: `Dividí tu texto en ${plan.scenes.length} escenas de unos ${Math.max(3, Math.round(sec / Math.max(1, plan.scenes.length)))} s (≈ ${sec} s en total).` },
    { agent: 'director', text: `${sb.source === 'ia' ? `Planifiqué cada plano según lo que dice tu texto, con un estilo común («${sb.style.slice(0, 90)}»). ` : `Plan visual de respaldo por palabras clave${sb.note ? ` (${sb.note.slice(0, 60)})` : ''}. `}${mix.length ? `Mezcla por escena: ${mixSummary(mix)}. ` : ''}Si la ruta elegida para una escena falla, paso a la siguiente (${routes.join(' → ')}) sin detener el vídeo.` },
    { agent: 'productor', text: `Formato ${platform.aspect === '9:16' ? 'vertical 9:16' : 'horizontal 16:9'}, subtítulos ${SUB_NAMES[subs]}, ${voiceWords}${musicOn ? 'música de fondo suave' : 'sin música'}, barra de progreso y llamada a la acción «${cta}».` },
    { agent: 'calidad', text: attempt <= 1 ? 'Reviso que no haya clips negros, vacíos o congelados. Si el resultado falla o sale defectuoso, reintento solo con una ruta más segura (hasta 3 intentos).' : `Intento ${strategy.attempt} de ${MAX_ATTEMPTS}: ${strategy.label}.` },
  ];

  return {
    plan,
    sceneTexts: plan.scenes.map((x) => x.text),
    aspectRatio: platform.aspect,
    strategy,
    body: {
      title: text.slice(0, 60),
      script: text,
      aspectRatio: platform.aspect,
      subtitleStyle: subs,
      visualMood: input.visualMood && input.visualMood !== 'auto' ? input.visualMood : purpose.mood,
      voiceProvider: voiceOn ? 'auto' : 'none',
      ...(voiceOn && voiceKey !== 'auto' ? { voiceId: VOICE_IDS[voiceKey] } : {}),
      music: musicOn ? 'auto' : 'none',
      ctaText: cta.slice(0, 80),
      ...(handle ? { watermarkHandle: handle } : {}),
      progressBar: true,
      sceneMedia,
      ...(input.character ? { character: { id: input.character.id, mode: input.character.mode } } : {}),
      ...(input.finishPreset === 'social_pro' && platform.aspect === '9:16' ? { finishPreset: 'social_pro' as const } : {}),
      allowedRoutes: { ...caps },
    },
    routes,
    agents,
    upgrades: upgradesFor(rawCaps),
    storyboard: sb,
  };
}


