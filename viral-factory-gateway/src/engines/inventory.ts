// Inventario ÚNICO de todo lo que usa Viral Factory: lo del PC, las APIs con clave y los servicios web sin clave.
// Es la única fuente que leen el Web Studio, la extensión y el userscript, para que las tres pantallas muestren lo mismo.
// Reglas: nunca devuelve valores de claves (solo cuántas hay); no llama a ningún proveedor externo; las únicas
// comprobaciones «en vivo» son locales (archivos del PC y puertos 127.0.0.1 del propio Studio y del Bridge).
// «configurado» = hay clave, NO que la clave funcione: la validación real es otra acción, explícita.
import fs from 'node:fs';
import path from 'node:path';
import type { GatewayConfig } from '../core/config.js';
import type { KeyPoolManager } from '../core/key-pool.js';
import { depthStatus } from './render/depth-estimator.js';
import { adapterMissing } from './video-catalog/registry.js';
import { PROVIDERS } from './video-catalog/providers-matrix.js';
import { DIRECT_SPECS } from './video-catalog/adapters/direct.js';

export type InventoryWhere = 'pc' | 'api' | 'web';
export type InventorySpend = 'gratis' | 'cupo_gratis' | 'pago';
export type InventoryState =
  | 'activo' // comprobado en este PC (archivo, programa o puerto que responde)
  | 'disponible' // servicio web sin clave: se puede usar
  | 'configurado' // hay clave o configuración (no verificada)
  | 'bloqueado_gasto' // hay clave pero es de pago y el presupuesto 0 USD lo bloquea
  | 'falta_configurar' // falta la clave o la configuración
  | 'apagado' // programa local que no responde ahora
  | 'no_instalado' // programa local que no se encuentra
  | 'sin_adaptador'; // hay clave pero VFS aún no tiene motor para ese proveedor

export interface InventoryItem {
  id: string;
  name: string;
  where: InventoryWhere;
  modules: string[];
  spend: InventorySpend;
  state: InventoryState;
  /** Número de claves cargadas (nunca su valor). */
  keys?: number;
  /** Variables del .env que lo controlan (solo nombres). */
  env?: string[];
  /** De pago y su ruta todavía no pasa por el control de gasto (ver DIAGNOSTICO_ENV.md, G1-G4). */
  unguardedSpend?: boolean;
  detail: string;
}

export interface InventoryGroup {
  id: string;
  title: string;
  items: InventoryItem[];
}

export interface InventoryDeps {
  config: GatewayConfig;
  keyPool: Pick<KeyPoolManager, 'hasKeys' | 'getStatus'>;
  render: { isVideoProviderReady(pid: string): boolean; registeredVideoProviders(): string[] };
  ffmpegReady: boolean;
  persistenceMode: string;
  /** Sonda local de un puerto 127.0.0.1 (inyectable para pruebas). */
  probeLocal?: (url: string) => Promise<boolean>;
  /** Herramientas y skills del registro (engines/tools) con su estado. */
  tools?: Array<{ id: string; name: string; available: boolean; reason?: string; cost: 'gratis' | 'cupo_gratis'; where: InventoryWhere; capabilities: string[]; license: string }>;
}

const M = { radar: 'M1 Radar', guion: 'M2 Guion', medios: 'M3 Medios', video: 'M4 Vídeo', voz: 'Voz', imagen: 'Imagen', exportar: 'Exportar', agentes: 'Agentes' };

async function defaultProbe(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(800) });
    return res.status > 0;
  } catch {
    return false;
  }
}

/** ¿Existe el programa? Ruta explícita o búsqueda en el PATH (con las extensiones de Windows). Sin ejecutarlo. */
export function findExecutable(bin: string): boolean {
  const b = String(bin || '').trim();
  if (!b) return false;
  if (b.includes('/') || b.includes('\\')) return fs.existsSync(b);
  const exts = process.platform === 'win32' ? ['', ...(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')] : [''];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      if (fs.existsSync(path.join(dir, b + ext.toLowerCase())) || fs.existsSync(path.join(dir, b + ext))) return true;
    }
  }
  return false;
}

/** Textos comunes: los usan tal cual el Studio, la extensión y el userscript, para que digan exactamente lo mismo. */
export const INVENTORY_LABELS = {
  state: {
    activo: 'Activo en este PC',
    disponible: 'Disponible (sin clave)',
    configurado: 'Configurado',
    bloqueado_gasto: 'Bloqueado (de pago)',
    falta_configurar: 'Falta configurar',
    apagado: 'Apagado',
    no_instalado: 'No instalado',
    sin_adaptador: 'Clave sin motor',
  } as Record<InventoryState, string>,
  spend: { gratis: 'Gratis', cupo_gratis: 'Cupo gratis', pago: 'De pago' } as Record<InventorySpend, string>,
  where: { pc: 'PC', api: 'API', web: 'Web' } as Record<InventoryWhere, string>,
  note: '«Configurado» significa que hay clave o ajuste, no que se haya comprobado. Las claves nunca se muestran.',
};

export async function buildInventory(deps: InventoryDeps): Promise<{ groups: InventoryGroup[]; totals: Record<InventoryState, number>; budget: { allowPaid: boolean; fallback: boolean }; labels: typeof INVENTORY_LABELS }> {
  const { config, keyPool, render } = deps;
  const probe = deps.probeLocal || defaultProbe;
  const allowPaid = config.videoEngines.allowPaid;
  const keyCount = (id: string): number => {
    try {
      return keyPool.getStatus(id as never)[0]?.totalKeys ?? (keyPool.hasKeys(id as never) ? 1 : 0);
    } catch {
      return keyPool.hasKeys(id as never) ? 1 : 0;
    }
  };
  const has = (id: string) => keyPool.hasKeys(id as never);
  const keyed = (o: Omit<InventoryItem, 'state' | 'keys' | 'where'> & { pool: string; where?: InventoryWhere; guarded?: boolean }): InventoryItem => {
    const n = keyCount(o.pool);
    const paidBlocked = o.spend === 'pago' && o.guarded !== false && !allowPaid;
    const state: InventoryState = n === 0 ? 'falta_configurar' : paidBlocked ? 'bloqueado_gasto' : 'configurado';
    const { pool: _pool, guarded, ...rest } = o;
    void _pool;
    return { ...rest, where: o.where || 'api', keys: n, state, ...(o.spend === 'pago' && guarded === false && n > 0 ? { unguardedSpend: true } : {}) };
  };

  const [studioUp, bridgeUp] = await Promise.all([probe('http://127.0.0.1:3000/'), probe('http://127.0.0.1:8788/v1/health')]);
  const ytdlp = findExecutable(config.ytDlpBin);
  const depth = depthStatus();
  const cf = Boolean(config.cloudflareAi.accountId && config.cloudflareAi.apiToken);
  const cloudinary = Boolean(config.cloudinary.cloudName && config.cloudinary.apiKey && config.cloudinary.apiSecret);
  const comfyLocal = /^https?:\/\/(localhost|127\.)/i.test(config.videoEngines.comfyUiUrl || '');

  const pc: InventoryGroup = {
    id: 'pc',
    title: 'Este PC',
    items: [
      { id: 'gateway', name: 'API Gateway (:8787)', where: 'pc', modules: Object.values(M), spend: 'gratis', state: 'activo', detail: `Responde. Licencias: ${config.licenses.length}. Escucha en ${config.host}.` },
      { id: 'studio', name: 'Web Studio (:3000)', where: 'pc', modules: ['Interfaz'], spend: 'gratis', state: studioUp ? 'activo' : 'apagado', detail: studioUp ? 'Responde en 127.0.0.1:3000.' : 'No responde: ábrelo con «Encender Viral Factory.bat».' },
      { id: 'bridge', name: 'Bridge de agentes (:8788)', where: 'pc', modules: [M.agentes], spend: 'gratis', state: bridgeUp ? 'activo' : 'apagado', detail: bridgeUp ? 'Responde en 127.0.0.1:8788.' : 'No está encendido (opcional: «Iniciar Viral Factory Bridge.bat»).' },
      { id: 'storage', name: 'Almacenamiento de proyectos', where: 'pc', modules: ['Proyectos'], spend: 'gratis', state: 'activo', detail: deps.persistenceMode === 'json' ? 'Archivo local data\\gateway-state.json.' : `Modo ${deps.persistenceMode}.` },
      { id: 'ffmpeg', name: 'FFmpeg (montaje y exportación)', where: 'pc', modules: [M.video, M.exportar], spend: 'gratis', state: deps.ffmpegReady ? 'activo' : 'no_instalado', env: ['FFMPEG_BIN'], detail: deps.ffmpegReady ? 'Encontrado.' : 'No encontrado: revisa FFMPEG_BIN.' },
      { id: 'ytdlp', name: 'yt-dlp (lectura de vídeos)', where: 'pc', modules: [M.radar], spend: 'gratis', state: ytdlp ? 'activo' : 'no_instalado', env: ['YTDLP_BIN'], detail: ytdlp ? 'Encontrado.' : 'No encontrado: el Radar usa solo la vía directa de YouTube.' },
      { id: 'depth', name: 'Profundidad 2.5D (Depth Anything V2)', where: 'pc', modules: [M.video], spend: 'gratis', state: depth.available ? 'activo' : 'no_instalado', detail: depth.note },
      { id: 'windows_tts', name: 'Voz de Windows (SAPI)', where: 'pc', modules: [M.voz], spend: 'gratis', state: process.platform === 'win32' ? 'activo' : 'no_instalado', detail: process.platform === 'win32' ? 'Disponible en este Windows.' : 'Solo en Windows.' },
    ],
  };

  const freeText = [
    ['groq', 'Groq'], ['sambanova', 'SambaNova'], ['nvidia', 'NVIDIA NIM'], ['huggingface', 'Hugging Face'], ['openrouter', 'OpenRouter (modelos gratis)'], ['gemini', 'Google Gemini'], ['cerebras', 'Cerebras'],
  ] as const;
  const paidText = [['mistral', 'Mistral'], ['deepseek', 'DeepSeek'], ['openai', 'OpenAI'], ['claude', 'Anthropic Claude'], ['grok', 'xAI Grok']] as const;
  const envOf: Record<string, string> = { claude: 'ANTHROPIC_API_KEYS', grok: 'XAI_API_KEYS' };
  const texto: InventoryGroup = {
    id: 'texto',
    title: 'IA de texto (guion y agentes)',
    items: [
      ...freeText.map(([id, name]) => keyed({ id: `text_${id}`, pool: id, name, modules: [M.guion, M.agentes], spend: 'cupo_gratis', env: [envOf[id] || `${id.toUpperCase()}_API_KEYS`], detail: 'Cupo gratuito de tu cuenta; rota entre claves.' })),
      { id: 'text_cloudflare', name: 'Cloudflare Workers AI (texto)', where: 'api', modules: [M.guion], spend: 'cupo_gratis', state: cf ? 'configurado' : 'falta_configurar', env: ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'], detail: `Respaldo del guion. Límite local: ${config.cloudflareAi.dailyTexts}/día.` },
      ...paidText.map(([id, name]) => keyed({ id: `text_${id}`, pool: id, name, modules: [M.guion, M.agentes], spend: 'pago', guarded: false, env: [envOf[id] || `${id.toUpperCase()}_API_KEYS`], detail: 'De pago por uso. Su ruta aún NO pasa por el control de gasto: déjala vacía con presupuesto 0.' })),
    ],
  };

  const imagen: InventoryGroup = {
    id: 'imagen',
    title: 'Imagen',
    items: [
      { id: 'img_cloudflare', name: 'Cloudflare FLUX (storyboard e imágenes)', where: 'api', modules: [M.imagen, M.video], spend: 'cupo_gratis', state: cf ? 'configurado' : 'falta_configurar', env: ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'], detail: `Modelo ${config.cloudflareAi.imageModel}. Límite local: ${config.cloudflareAi.dailyImages}/día.` },
    ],
  };

  const voz: InventoryGroup = {
    id: 'voz',
    title: 'Voz',
    items: [
      { id: 'tts_edge', name: 'Microsoft Edge TTS', where: 'web', modules: [M.voz], spend: 'gratis', state: 'disponible', detail: 'Servicio web sin clave (necesita internet). Primera opción automática.' },
      { id: 'tts_windows', name: 'Voz de Windows (SAPI)', where: 'pc', modules: [M.voz], spend: 'gratis', state: process.platform === 'win32' ? 'activo' : 'no_instalado', detail: 'Respaldo sin internet.' },
      keyed({ id: 'tts_gemini', pool: 'gemini', name: 'Gemini TTS', modules: [M.voz], spend: 'pago', guarded: false, env: ['GEMINI_API_KEYS'], detail: 'Usa la clave de Gemini. Entra en la prioridad automática y su ruta aún no pasa por el control de gasto.' }),
      keyed({ id: 'tts_openai', pool: 'openai', name: 'OpenAI TTS', modules: [M.voz], spend: 'pago', guarded: false, env: ['OPENAI_API_KEYS'], detail: 'De pago; entra en la prioridad automática sin control de gasto.' }),
      keyed({ id: 'tts_elevenlabs', pool: 'elevenlabs', name: 'ElevenLabs', modules: [M.voz], spend: 'pago', guarded: false, env: ['ELEVENLABS_API_KEYS'], detail: 'De pago; solo se usa si eliges esa voz a mano.' }),
    ],
  };

  const medios: InventoryGroup = {
    id: 'medios',
    title: 'Medios, archivo y radar',
    items: [
      keyed({ id: 'media_pexels', pool: 'pexels', name: 'Pexels', modules: [M.medios], spend: 'gratis', env: ['PEXELS_API_KEYS'], detail: 'Vídeo y foto de archivo.' }),
      keyed({ id: 'media_pixabay', pool: 'pixabay', name: 'Pixabay', modules: [M.medios], spend: 'gratis', env: ['PIXABAY_API_KEYS'], detail: 'Vídeo y foto de archivo.' }),
      keyed({ id: 'media_unsplash', pool: 'unsplash', name: 'Unsplash', modules: [M.medios], spend: 'gratis', env: ['UNSPLASH_ACCESS_KEYS'], detail: 'Fotos.' }),
      keyed({ id: 'media_coverr', pool: 'coverr', name: 'Coverr', modules: [M.medios], spend: 'gratis', env: ['COVERR_API_KEYS'], detail: 'Vídeo de archivo.' }),
      keyed({ id: 'media_freesound', pool: 'freesound', name: 'Freesound', modules: [M.medios], spend: 'gratis', env: ['FREESOUND_API_KEYS'], detail: 'Sonidos.' }),
      keyed({ id: 'media_giphy', pool: 'giphy', name: 'GIPHY', modules: [M.medios], spend: 'gratis', env: ['GIPHY_API_KEY'], detail: 'GIF.' }),
      ...(['NASA Image Library', 'Wikimedia Commons', 'Internet Archive'] as const).map((name, i) => ({
        id: ['media_nasa', 'media_wikimedia', 'media_archive'][i], name, where: 'web' as const, modules: [M.medios], spend: 'gratis' as const,
        state: (config.engines.media.enablePublicArchives ? 'disponible' : 'apagado') as InventoryState,
        detail: i === 2 ? 'Sin clave. Solo dominio público y CC0/CC BY/CC BY-SA.' : 'Sin clave. Archivo público.',
      })),
      { id: 'music_openverse', name: 'Música real (Openverse: Jamendo, ccMixter, Freesound, Wikimedia)', where: 'web', modules: [M.medios, M.video], spend: 'gratis', state: (config.engines.media.enablePublicArchives ? 'disponible' : 'apagado') as InventoryState, detail: 'Sin clave. Música de fondo por tono, solo CC0 y CC BY (crédito incluido). Si no hay red, música sintética.' },
      { id: 'radar_youtube_api', name: 'YouTube Data API (radar)', where: 'api', modules: [M.radar], spend: 'cupo_gratis', state: config.youtubeDataApiKey ? 'configurado' : 'falta_configurar', env: ['YOUTUBE_DATA_API_KEY'], detail: 'Estadísticas de vídeos. Una sola clave (sin rotación).' },
      { id: 'radar_youtube_web', name: 'YouTube / TikTok / Instagram (lectura pública)', where: 'web', modules: [M.radar], spend: 'gratis', state: 'disponible', detail: ytdlp ? 'Lectura de páginas públicas y subtítulos (con yt-dlp).' : 'Lectura de páginas públicas de YouTube (sin yt-dlp: el resto de redes no).' },
    ],
  };

  const registered = new Set(render.registeredVideoProviders());
  const videoState = (pid: string, paid: boolean): InventoryState => {
    if (registered.has(pid) && render.isVideoProviderReady(pid)) return paid && !allowPaid ? 'bloqueado_gasto' : pid === 'ffmpeg_local' ? 'activo' : 'configurado';
    if (paid && keyPool.hasKeys(pid as never) && !allowPaid) return 'bloqueado_gasto';
    return 'falta_configurar';
  };
  const missingNote = (pid: string) => {
    const m = adapterMissing(pid, config, keyPool as KeyPoolManager).filter((x) => !/VF_ALLOW_PAID/.test(x));
    return m.length ? ` Falta: ${m.join('; ')}.` : '';
  };
  const video: InventoryGroup = {
    id: 'video',
    title: 'Generación de vídeo',
    items: [
      { id: 'video_ffmpeg', name: 'FFmpeg local (archivo + movimiento, tarjetas, 2.5D)', where: 'pc', modules: [M.video], spend: 'gratis', state: videoState('ffmpeg_local', false), detail: 'Motor gratuito por defecto. Montaje en tu PC.' },
      { id: 'video_comfyui', name: 'ComfyUI (Wan 2.2, HunyuanVideo… en tu GPU)', where: comfyLocal ? 'pc' : 'api', modules: [M.video], spend: 'gratis', state: registered.has('comfyui') ? 'configurado' : 'falta_configurar', env: ['VF_VIDEO_ENGINES', 'COMFYUI_URL', 'COMFYUI_WORKFLOW_FILE'], detail: `Necesita una GPU de ≥24 GB (esta PC no la tiene).${missingNote('comfyui')}` },
      { id: 'video_remote_gpu', name: 'GPU remota propia', where: 'api', modules: [M.video], spend: 'gratis', state: registered.has('remote_gpu') ? 'configurado' : 'falta_configurar', env: ['REMOTE_GPU_URL'], detail: 'Servidor tuyo (p. ej. Kaggle/Colab).' },
      { id: 'video_stickman', name: 'Animación de palitos (Stickman Video Director, B1)', where: 'pc', modules: [M.video], spend: 'gratis', state: registered.has('stickman') && render.isVideoProviderReady('stickman') ? 'activo' : registered.has('stickman') ? 'no_instalado' : 'apagado', env: ['VF_STICKMAN_DIR (opcional)'], detail: render.isVideoProviderReady('stickman') ? 'Instalado: el Director lo usa en explicaciones y como respaldo antes de las tarjetas. MIT, sin Internet.' : 'Falta instalarlo: «Instalar Stickman.bat» en la carpeta del proyecto, y reiniciar el Gateway.' },
      { id: 'video_hf_space', name: 'Vídeo IA gratis: Spaces de Hugging Face (LTX-Video, Wan 2.2 + FLUX; CogVideoX y AnimateDiff sin comprobar)', where: 'web', modules: [M.video, M.imagen], spend: 'cupo_gratis', state: registered.has('hf_space') ? 'configurado' : 'apagado', keys: keyCount('huggingface'), env: ['HUGGINGFACE_API_KEYS (opcional)'], detail: `GPU gratuita (ZeroGPU) con cuota diaria; nunca cobra. ${keyCount('huggingface') ? 'Usa la cuota de tu cuenta.' : 'Sin clave usa la cuota anónima por IP, más pequeña.'} Generación real comprobada en LTX-Video y Wan 2.2 (11-dic-2026).` },
      { id: 'video_huggingface', name: 'Hugging Face Inference (FLUX + movimiento, adaptador antiguo)', where: 'api', modules: [M.video], spend: 'cupo_gratis', state: videoState('huggingface', false), keys: keyCount('huggingface'), env: ['HUGGINGFACE_API_KEYS'], detail: 'Solo a mano en «Vídeo IA»: no es vídeo generativo (imagen con zoom). El Director usa los Spaces de arriba.' },
      ...([['json2video', 'JSON2Video'], ['apiframe', 'Apiframe (Kling, Luma, Runway, Veo…)'], ['replicate', 'Replicate'], ['fal', 'fal.ai'], ['wavespeed', 'WaveSpeed AI'], ['openrouter', 'OpenRouter (vídeo)']] as const).map(([pid, name]) => ({
        id: `video_${pid}`, name, where: 'api' as const, modules: [M.video], spend: 'pago' as const, state: videoState(pid, true), keys: keyCount(pid),
        detail: `De pago. Bloqueado salvo VF_ALLOW_PAID_VIDEO_ENGINES=1 y aprobación por petición.${['fal', 'wavespeed', 'openrouter'].includes(pid) ? missingNote(pid) : ''}`,
      })),
    ],
  };

  const directo: InventoryGroup = {
    id: 'video_directo',
    title: 'Proveedores de vídeo directos',
    items: PROVIDERS.filter((p) => p.adapter !== 'directo').map((p) => {
      const present = Boolean((config.videoProviderKeys as Record<string, boolean>)[p.id]);
      const spec = DIRECT_SPECS.find((d) => d.id === p.id);
      if (spec) {
        // Adaptador directo propio (video-catalog/adapters/direct.ts): registrado si hay clave; el gasto decide si corre.
        const reg = registered.has(spec.id);
        return {
          id: `direct_${p.id}`, name: `${p.label} (API directa)`, where: 'api' as const, modules: [M.video], spend: 'pago' as const,
          state: (reg ? (allowPaid ? 'configurado' : 'bloqueado_gasto') : 'falta_configurar') as InventoryState,
          keys: keyCount(spec.id), env: p.keyEnv.filter((k) => /KEYS$/.test(k)),
          detail: `${reg ? 'Adaptador registrado; ' : 'Sin clave; '}probado con servidor simulado, no con la API real. ${spec.verified}`,
        };
      }
      return {
        id: `direct_${p.id}`, name: p.label, where: 'api' as const, modules: [M.video], spend: (p.adapter === 'solo_gpu_propia' ? 'gratis' : 'pago') as InventorySpend,
        state: (present ? 'sin_adaptador' : 'falta_configurar') as InventoryState,
        env: p.keyEnv.filter((k) => /KEYS$/.test(k)),
        detail: `${present ? 'Clave presente, pero VFS aún no tiene motor directo.' : 'Sin clave.'}${p.via.length ? ` Hoy se usa a través de: ${p.via.join(', ')}.` : ''}`,
      };
    }),
  };

  const exportar: InventoryGroup = {
    id: 'exportar',
    title: 'Exportación y nube',
    items: [
      { id: 'export_ffmpeg', name: 'Exportación local (FFmpeg)', where: 'pc', modules: [M.exportar], spend: 'gratis', state: deps.ffmpegReady ? 'activo' : 'no_instalado', detail: 'MP4 en tu PC.' },
      keyed({ id: 'export_shotstack', pool: 'shotstack', name: 'Shotstack (exportación en la nube)', modules: [M.exportar], spend: 'pago', env: ['SHOTSTACK_API_KEYS'], detail: 'De pago. La exportación lo bloquea con presupuesto 0; /v1/render/generate aún no (G1).' }),
      { id: 'export_cloudinary', name: 'Cloudinary (almacenamiento)', where: 'api', modules: [M.exportar], spend: 'cupo_gratis', state: cloudinary ? 'configurado' : 'falta_configurar', env: ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'], detail: 'Plan gratuito con cupo.' },
    ],
  };

  const herramientas: InventoryGroup = {
    id: 'herramientas',
    title: 'Herramientas y skills (GitHub)',
    items: (deps.tools || []).map((t) => ({
      id: `tool_${t.id}`, name: t.name, where: t.where, modules: [M.agentes], spend: t.cost,
      state: (t.available ? (t.where === 'web' ? 'disponible' : 'activo') : t.reason?.startsWith('no instalado') ? 'no_instalado' : 'apagado') as InventoryState,
      detail: `${t.capabilities.join(', ')} · licencia ${t.license}${t.reason ? ` · ${t.reason}` : ''}`,
    })),
  };
  const groups = [pc, texto, imagen, voz, medios, video, directo, herramientas, exportar];
  const totals = { activo: 0, disponible: 0, configurado: 0, bloqueado_gasto: 0, falta_configurar: 0, apagado: 0, no_instalado: 0, sin_adaptador: 0 } as Record<InventoryState, number>;
  for (const g of groups) for (const it of g.items) totals[it.state] += 1;
  return { groups, totals, budget: { allowPaid, fallback: config.videoPolicy.allowProviderFallback }, labels: INVENTORY_LABELS };
}
