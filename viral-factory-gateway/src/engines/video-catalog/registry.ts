// Registro de motores: (1) registra adaptadores SOLO con configuracion valida y activacion expresa, y
// (2) calcula el estado real de cada entrada del catalogo. Nada de esto realiza llamadas de generacion ni consume creditos.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { GatewayConfig } from '../../core/config.js';
import type { KeyPoolManager } from '../../core/key-pool.js';
import type { VideoGenerationProviderAdapter, VideoModelSpec } from '../render/video-gen-adapter.js';
import { ComfyUiVideoAdapter } from './adapters/comfyui.js';
import { FalQueueVideoAdapter } from './adapters/fal.js';
import { OpenAiCompatVideoAdapter } from './adapters/openai-compat.js';
import { OpenRouterVideoAdapter } from './adapters/openrouter.js';
import { WaveSpeedVideoAdapter } from './adapters/wavespeed.js';
import { HfSpaceVideoAdapter } from './adapters/hf-space.js';
import { STICKMAN_DEFAULT_DIR, StickmanVideoAdapter, stickmanInstalled } from './adapters/stickman.js';

/** Carpeta de Stickman Video Director (VF_STICKMAN_DIR opcional; por defecto vendor/ en la raíz del proyecto). */
export const stickmanDir = (): string => (process.env.VF_STICKMAN_DIR || '').trim() || STICKMAN_DEFAULT_DIR;
import { DIRECT_SPECS, DirectVideoAdapter } from './adapters/direct.js';
import { VIDEO_CATALOG } from './catalog-data.js';
import type { AdapterDescriptor, CatalogEntry, EngineEvidence, EngineRoute, EngineState, EngineStatus, ReportGroup } from './types.js';

/** Motores que cobran por uso: requieren VF_VIDEO_ENGINES + VF_ALLOW_PAID_VIDEO_ENGINES=1 + credencial. */
export const PAID_PROVIDERS = new Set(['openrouter', 'fal', 'wavespeed', ...DIRECT_SPECS.map((d) => d.id)]);

export const ADAPTERS: Record<string, AdapterDescriptor> = {
  stickman: {
    providerId: 'stickman', label: 'Stickman Video Director (animación de palitos en tu PC) — GRATIS', paid: false,
    requiredEnv: ['carpeta vendor/stickman-video-director con dependencias (Instalar Stickman.bat)'], optionalEnv: ['VF_STICKMAN_DIR (si el repositorio está en otra carpeta)'],
    freeProbe: 'comprueba la carpeta y sus dependencias (no dibuja)', protocolSource: 'official_docs_fetched',
  },
  hf_space: {
    providerId: 'hf_space', label: 'Spaces oficiales de Hugging Face en ZeroGPU (LTX-Video, Wan 2.2, CogVideoX, AnimateDiff) — GRATIS con cuota diaria', paid: false,
    requiredEnv: [], optionalEnv: ['HUGGINGFACE_API_KEYS (usa la cuota diaria de tu cuenta en vez de la anónima por IP)'],
    freeProbe: 'GET /gradio_api/info de cada Space (no genera)', protocolSource: 'official_docs_fetched',
  },
  comfyui: {
    providerId: 'comfyui', label: 'ComfyUI (servidor propio / remoto, modelos abiertos)', paid: false,
    requiredEnv: ['VF_VIDEO_ENGINES (incluir comfyui)', 'COMFYUI_URL', 'COMFYUI_WORKFLOW_FILE'], optionalEnv: ['COMFYUI_TOKEN', 'COMFYUI_WORKFLOW_MODEL'],
    freeProbe: 'GET /system_stats (no genera nada)', protocolSource: 'general_knowledge_unverified',
  },
  remote_gpu: {
    providerId: 'remote_gpu', label: 'GPU remota propia (protocolo remote_gpu)', paid: false,
    requiredEnv: ['REMOTE_GPU_URL'], optionalEnv: ['REMOTE_GPU_TOKEN', 'REMOTE_GPU_MODEL'], freeProbe: 'ninguna (solo se verifica al generar en tu servidor)', protocolSource: 'general_knowledge_unverified',
  },
  openai_compat: {
    providerId: 'openai_compat', label: 'Pasarela de video asincrona compatible (p. ej. CogVideoX-Flash gratuito de terceros)', paid: false,
    requiredEnv: ['VF_VIDEO_ENGINES (incluir openai_compat)', 'OPENAI_COMPAT_VIDEO_URL', 'OPENAI_COMPAT_VIDEO_API_KEY', 'OPENAI_COMPAT_VIDEO_MODEL'], optionalEnv: [],
    freeProbe: 'ninguna documentada', protocolSource: 'official_docs_fetched',
  },
  openrouter: {
    providerId: 'openrouter', label: 'OpenRouter Video API (agregador, DE PAGO)', paid: true,
    requiredEnv: ['VF_VIDEO_ENGINES (incluir openrouter)', 'VF_ALLOW_PAID_VIDEO_ENGINES=1', 'OPENROUTER_API_KEY'], optionalEnv: ['OPENROUTER_VIDEO_MODEL'],
    freeProbe: 'GET /api/v1/videos/models (lista modelos; no genera)', protocolSource: 'official_docs_fetched',
  },
  fal: {
    providerId: 'fal', label: 'fal.ai cola (DE PAGO)', paid: true,
    requiredEnv: ['VF_VIDEO_ENGINES (incluir fal)', 'VF_ALLOW_PAID_VIDEO_ENGINES=1', 'FAL_KEY'], optionalEnv: ['FAL_VIDEO_MODEL'],
    freeProbe: 'ninguna (no hay endpoint de listado sin coste en la doc consultada)', protocolSource: 'official_docs_fetched',
  },
  wavespeed: {
    providerId: 'wavespeed', label: 'WaveSpeedAI (DE PAGO)', paid: true,
    requiredEnv: ['VF_VIDEO_ENGINES (incluir wavespeed)', 'VF_ALLOW_PAID_VIDEO_ENGINES=1', 'WAVESPEED_API_KEY'], optionalEnv: ['WAVESPEED_VIDEO_MODEL'],
    freeProbe: 'ninguna documentada', protocolSource: 'official_docs_fetched',
  },
  replicate: {
    providerId: 'replicate', label: 'Replicate (adaptador previo del Gateway, DE PAGO)', paid: true,
    requiredEnv: ['REPLICATE_API_KEYS'], optionalEnv: [], freeProbe: 'ninguna', protocolSource: 'official_docs_fetched',
  },
  apiframe: {
    providerId: 'apiframe', label: 'Apiframe (adaptador previo del Gateway, DE PAGO)', paid: true,
    requiredEnv: ['APIFRAME_API_KEYS'], optionalEnv: [], freeProbe: 'ninguna', protocolSource: 'official_docs_fetched',
  },
};

interface Registrar {
  registerVideoAdapter(a: VideoGenerationProviderAdapter): void;
  getVideoAdapter(id: string): VideoGenerationProviderAdapter | undefined;
}

export function replicateExtraSpecs(catalog: CatalogEntry[] = VIDEO_CATALOG): VideoModelSpec[] {
  const out: VideoModelSpec[] = [];
  for (const e of catalog) {
    for (const r of e.routes) {
      if (r.via !== 'replicate' || !r.modelId || !r.modelIdVerified) continue;
      const t2v = e.kinds.includes('t2v');
      out.push({
        id: `replicate/${r.modelId}`, provider: 'replicate', label: `Replicate · ${e.name}`, mode: t2v ? 'text_to_video' : 'image_to_video',
        supportedDurationsSec: [5], supportedAspectRatios: ['9:16', '16:9', '1:1'], requiresImageUrl: !t2v,
        notes: 'Catalogo VFS: id verificado en la coleccion de Replicate; esquema de entrada del modelo SIN verificar. De pago.',
      });
    }
  }
  return out;
}

function validOwnUrl(raw: string, kind: 'cloud' | 'own'): string | null {
  try {
    const u = new URL(raw);
    if (u.username || u.password) return 'la URL no debe llevar usuario ni clave';
    if (u.protocol === 'https:') return null;
    if (kind === 'own' && u.protocol === 'http:' && /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname)) return null;
    return kind === 'own' ? 'debe ser https (http solo en localhost o red privada)' : 'debe ser https';
  } catch {
    return 'no es una URL valida';
  }
}

/** Condiciones que faltan (nombres de variables, nunca valores) para que un adaptador quede registrado y listo. */
export function adapterMissing(providerId: string, config: GatewayConfig, keyPool: KeyPoolManager): string[] {
  const v = config.videoEngines;
  const miss: string[] = [];
  // VF_VIDEO_ENGINES vacía = se registran todos los que tengan su configuración; con valor = solo los listados.
  // Registrar NO es gastar: un motor de pago registrado queda visible y seleccionable, pero el control de gasto
  // (core/spend-guard.ts) bloquea su ejecución mientras VF_ALLOW_PAID_VIDEO_ENGINES=0 o falte la aprobación.
  const listed = v.enabled.length === 0 || v.enabled.includes(providerId);
  const needList = ['comfyui', 'openai_compat', 'openrouter', 'fal', 'wavespeed', ...DIRECT_SPECS.map((d) => d.id)].includes(providerId);
  if (needList && !listed) miss.push(`VF_VIDEO_ENGINES no incluye "${providerId}"`);
  const direct = DIRECT_SPECS.find((d) => d.id === providerId);
  if (direct && !keyPool.hasKeys(providerId as never)) miss.push(`clave de ${direct.label} en el .env`);
  switch (providerId) {
    case 'comfyui': {
      if (!v.comfyUiUrl) miss.push('COMFYUI_URL');
      else {
        const bad = validOwnUrl(v.comfyUiUrl, 'own');
        if (bad) miss.push(`COMFYUI_URL invalida: ${bad}`);
      }
      if (!v.comfyUiWorkflowFile) miss.push('COMFYUI_WORKFLOW_FILE');
      else if (!fs.existsSync(v.comfyUiWorkflowFile)) miss.push('COMFYUI_WORKFLOW_FILE apunta a un archivo que no existe');
      break;
    }
    case 'remote_gpu':
      if (!config.remoteGpuUrl) miss.push('REMOTE_GPU_URL');
      break;
    case 'stickman': {
      const st = stickmanInstalled(stickmanDir());
      if (!st.ok) miss.push(st.reason || 'instalar Stickman');
      break;
    }
    case 'openai_compat': {
      if (!v.compatUrl) miss.push('OPENAI_COMPAT_VIDEO_URL');
      else {
        const bad = validOwnUrl(v.compatUrl, 'cloud');
        if (bad) miss.push(`OPENAI_COMPAT_VIDEO_URL invalida: ${bad}`);
      }
      if (!v.compatModel) miss.push('OPENAI_COMPAT_VIDEO_MODEL');
      if (!keyPool.hasKeys('openai_compat')) miss.push('OPENAI_COMPAT_VIDEO_API_KEY');
      break;
    }
    case 'openrouter':
      if (!keyPool.hasKeys('openrouter')) miss.push('OPENROUTER_API_KEY');
      break;
    case 'fal':
      if (!keyPool.hasKeys('fal')) miss.push('FAL_KEY');
      break;
    case 'wavespeed':
      if (!keyPool.hasKeys('wavespeed')) miss.push('WAVESPEED_API_KEY');
      break;
    case 'replicate':
      if (!keyPool.hasKeys('replicate')) miss.push('REPLICATE_API_KEYS');
      break;
    case 'apiframe':
      if (!keyPool.hasKeys('apiframe')) miss.push('APIFRAME_API_KEYS');
      break;
  }
  return miss;
}

/** Registra los adaptadores del catalogo que cumplan TODAS las condiciones. Por defecto no registra ninguno. */
export function registerCatalogVideoAdapters(engine: Registrar, config: GatewayConfig, keyPool: KeyPoolManager): string[] {
  const v = config.videoEngines;
  const registered: string[] = [];
  const key = (p: string) => () => keyPool.acquire(p)?.key;
  const tryReg = (id: string, make: () => VideoGenerationProviderAdapter) => {
    if (adapterMissing(id, config, keyPool).length) return;
    try {
      engine.registerVideoAdapter(make());
      registered.push(id);
    } catch {
      /* configuracion invalida: el estado mostrara la causa; el Gateway no debe caerse */
    }
  };
  // Gratis: se registra siempre (salvo que VF_VIDEO_ENGINES liste otros motores y no lo incluya). En las pruebas
  // automáticas (NODE_ENV=test) solo si se pide expresamente, para que ninguna prueba salga a Internet.
  if (v.enabled.includes('hf_space') || (v.enabled.length === 0 && config.nodeEnv !== 'test')) {
    try { engine.registerVideoAdapter(new HfSpaceVideoAdapter(() => keyPool.identity('huggingface'), undefined, { ffmpegBin: config.ffmpegBin })); registered.push('hf_space'); } catch { /* no debe tumbar el Gateway */ }
  }
  // Stickman: local y gratis. Se registra aunque falte instalarlo (el estado dice qué falta); en pruebas, solo si se pide.
  if (v.enabled.includes('stickman') || (v.enabled.length === 0 && config.nodeEnv !== 'test')) {
    try { engine.registerVideoAdapter(new StickmanVideoAdapter({ dir: stickmanDir(), ffmpegBin: config.ffmpegBin })); registered.push('stickman'); } catch { /* no debe tumbar el Gateway */ }
  }
  tryReg('comfyui', () => new ComfyUiVideoAdapter(v.comfyUiUrl, v.comfyUiWorkflowFile, v.comfyUiToken || undefined));
  tryReg('openai_compat', () => new OpenAiCompatVideoAdapter(v.compatUrl, key('openai_compat'), v.compatModel));
  tryReg('openrouter', () => new OpenRouterVideoAdapter(key('openrouter'), undefined, v.openrouterModel || undefined));
  tryReg('fal', () => new FalQueueVideoAdapter(key('fal'), undefined, v.falModel || undefined));
  for (const spec of DIRECT_SPECS) tryReg(spec.id, () => new DirectVideoAdapter(spec, key(spec.id)));
  tryReg('wavespeed', () => new WaveSpeedVideoAdapter(key('wavespeed'), undefined, v.wavespeedModel || undefined));
  const rep = engine.getVideoAdapter('replicate') as (VideoGenerationProviderAdapter & { addModels?: (s: VideoModelSpec[]) => void }) | undefined;
  rep?.addModels?.(replicateExtraSpecs());
  return registered;
}

// ───────────────────────── Estado de cada entrada ─────────────────────────

export interface RegistryDeps {
  config: GatewayConfig;
  keyPool: KeyPoolManager;
  render: {
    getVideoAdapter(id: string): VideoGenerationProviderAdapter | undefined;
    isVideoProviderReady(id: string): boolean;
  };
  catalog?: CatalogEntry[];
}

export interface ProbeRecord { ok: boolean; detail: string; at: string; supported: boolean }

const RANK: Record<EngineState, number> = { verified_generation: 4, connected_no_video: 3, configured: 2, ready_to_connect: 1, researched: 0 };
const IMPLEMENTED = new Set(['stickman', 'hf_space', 'comfyui', 'remote_gpu', 'openrouter', 'fal', 'replicate', 'wavespeed', 'openai_compat', 'apiframe', ...DIRECT_SPECS.map((d) => d.id)]);

export function groupOf(state: EngineState): ReportGroup {
  if (state === 'verified_generation') return 'conectados_y_probados';
  if (state === 'researched') return 'investigados';
  return 'preparados_para_conectar';
}

export class EngineRegistry {
  private readonly probes = new Map<string, ProbeRecord>();
  readonly catalog: CatalogEntry[];

  constructor(private readonly deps: RegistryDeps) {
    this.catalog = deps.catalog || VIDEO_CATALOG;
  }

  private evidence(): { valid: Map<string, EngineEvidence>; invalid: Array<{ engineId: string; reason: string }> } {
    const valid = new Map<string, EngineEvidence>();
    const invalid: Array<{ engineId: string; reason: string }> = [];
    const file = this.deps.config.videoEngines.evidenceFile;
    if (!file || !fs.existsSync(file)) return { valid, invalid };
    try {
      const list = JSON.parse(fs.readFileSync(file, 'utf-8')) as EngineEvidence[];
      for (const ev of Array.isArray(list) ? list : []) {
        if (!ev?.engineId || !ev.videoFile || !ev.sha256) continue;
        if (!fs.existsSync(ev.videoFile)) { invalid.push({ engineId: ev.engineId, reason: 'el archivo de video de la evidencia no existe' }); continue; }
        const h = crypto.createHash('sha256').update(fs.readFileSync(ev.videoFile)).digest('hex');
        if (h !== ev.sha256) { invalid.push({ engineId: ev.engineId, reason: 'el SHA-256 del video no coincide con la evidencia' }); continue; }
        if (ev.verifiedBy !== 'ffprobe+clip-qc') { invalid.push({ engineId: ev.engineId, reason: 'verificador no reconocido' }); continue; }
        if (ev.humanReviewed !== true) { invalid.push({ engineId: ev.engineId, reason: 'falta la revision humana del video (humanReviewed)' }); continue; }
        valid.set(ev.engineId, ev);
      }
    } catch {
      invalid.push({ engineId: '*', reason: 'el archivo de evidencia no es JSON valido' });
    }
    return { valid, invalid };
  }

  recordProbe(providerId: string, rec: Omit<ProbeRecord, 'at'>): ProbeRecord {
    const full = { ...rec, at: new Date().toISOString() };
    this.probes.set(providerId, full);
    return full;
  }

  getProbe(providerId: string): ProbeRecord | undefined {
    return this.probes.get(providerId);
  }

  private routeStatus(entry: CatalogEntry, route: EngineRoute): { state: EngineState; missing: string[]; reason: string } | null {
    if (!IMPLEMENTED.has(route.via)) return null;
    const { config, keyPool, render } = this.deps;
    const pid = route.via;
    if (pid === 'comfyui' || pid === 'remote_gpu') {
      const declared = pid === 'comfyui' ? config.videoEngines.comfyUiWorkflowModel === entry.id : config.videoEngines.remoteGpuModel === entry.id;
      if (!declared && !route.modelIdVerified) return null; // sin soporte citado ni declaracion del usuario: sigue "investigado"
    }
    const missing = adapterMissing(pid, config, keyPool);
    const v = config.videoEngines;
    const extra: string[] = [];
    if (pid === 'comfyui' && v.comfyUiWorkflowModel !== entry.id) {
      extra.push(`COMFYUI_WORKFLOW_MODEL=${entry.id}`, `workflow API de ${entry.name} y el modelo instalado en tu servidor`);
    }
    if (pid === 'remote_gpu' && v.remoteGpuModel !== entry.id) extra.push(`REMOTE_GPU_MODEL=${entry.id}`, `servidor que sirva ${entry.name}`);
    if ((pid === 'replicate' || pid === 'apiframe') && !route.modelIdVerified) extra.push('id de modelo verificado (el del catalogo no esta confirmado)');
    if (['openrouter', 'fal', 'wavespeed'].includes(pid) && !route.modelIdVerified) {
      const envName = pid === 'openrouter' ? 'OPENROUTER_VIDEO_MODEL' : pid === 'fal' ? 'FAL_VIDEO_MODEL' : 'WAVESPEED_VIDEO_MODEL';
      const chosen = pid === 'openrouter' ? v.openrouterModel : pid === 'fal' ? v.falModel : v.wavespeedModel;
      if (!chosen) extra.push(`${envName} (id exacto del modelo en ese proveedor; el del catalogo no esta verificado)`);
    }
    const BASE_REPLICATE = ['wan-video/wan-2.1-t2v-480p', 'minimax/video-01', 'luma/ray', 'black-forest-labs/flux-schnell'];
    const caveat = pid === 'replicate' && !BASE_REPLICATE.includes(route.modelId || '') ? ' Aviso: el esquema de entrada de este modelo en Replicate no esta verificado; puede requerir ajustes.' : '';
    const all = [...missing, ...extra];
    if (all.length) return { state: 'ready_to_connect', missing: all, reason: `Adaptador ${pid} implementado; falta: ${all.join('; ')}.${caveat}` };
    if (!render.getVideoAdapter(pid) || !render.isVideoProviderReady(pid)) {
      return { state: 'ready_to_connect', missing: [], reason: `Adaptador ${pid} no registrado (reinicia el Gateway tras configurar).` };
    }
    const probe = this.probes.get(pid);
    if (probe?.ok) return { state: 'connected_no_video', missing: [], reason: `Comunicacion verificada sin coste (${probe.detail}). Aun no hay un video real generado y verificado con este motor.` };
    return { state: 'configured', missing: [], reason: `Configuracion valida; la comunicacion aun no se ha verificado (usa POST /v1/engines/{id}/check).${caveat}` };
  }

  /** Vias implementadas de una entrada, de mejor a peor estado (a igualdad, primero las gratuitas). */
  routeOptions(entry: CatalogEntry, freeOnly = false) {
    return entry.routes
      .filter((r) => !freeOnly || !r.paid)
      .map((r) => ({ r, s: this.routeStatus(entry, r) }))
      .filter((x): x is { r: EngineRoute; s: NonNullable<ReturnType<EngineRegistry['routeStatus']>> } => Boolean(x.s))
      .sort((a, b) => RANK[b.s.state] - RANK[a.s.state] || Number(a.r.paid) - Number(b.r.paid));
  }

  statusOf(entry: CatalogEntry, ev = this.evidence()): EngineStatus {
    const good = ev.valid.get(entry.id);
    const options = this.routeOptions(entry);
    if (good) {
      return { id: entry.id, name: entry.name, state: 'verified_generation', group: 'conectados_y_probados', adapter: options[0]?.r.via, missing: [], paid: Boolean(options[0]?.r.paid), reason: `Video real generado y verificado (${good.verifiedAt}); SHA-256 ${good.sha256.slice(0, 12)}…` };
    }
    const best = options[0];
    if (!best) {
      return { id: entry.id, name: entry.name, state: 'researched', group: 'investigados', missing: [], paid: !entry.availability.some((a) => a !== 'commercial'), reason: 'Investigado: aun no hay adaptador utilizable para este motor (requiere desarrollo y validacion).' };
    }
    return { id: entry.id, name: entry.name, state: best.s.state, group: groupOf(best.s.state), adapter: best.r.via, missing: best.s.missing, paid: best.r.paid, reason: best.s.reason };
  }

  statuses(): EngineStatus[] {
    const ev = this.evidence();
    return this.catalog.map((e) => this.statusOf(e, ev));
  }

  invalidEvidence(): Array<{ engineId: string; reason: string }> {
    return this.evidence().invalid;
  }

  /** Resumen en los tres grupos pedidos y la distincion adaptador / gratuito / comercial. */
  summary() {
    const st = this.statuses();
    const pick = (f: (s: EngineStatus) => boolean) => st.filter(f).map((s) => s.id);
    return {
      grupos: {
        conectados_y_probados: pick((s) => s.group === 'conectados_y_probados'),
        preparados_para_conectar: pick((s) => s.group === 'preparados_para_conectar'),
        investigados: pick((s) => s.group === 'investigados'),
      },
      gratuitos_conectados: pick((s) => (s.state === 'connected_no_video' || s.state === 'verified_generation') && !s.paid),
      comerciales_preparados_desactivados: pick((s) => s.paid && s.state === 'ready_to_connect'),
      comerciales_configurados: pick((s) => s.paid && (s.state === 'configured' || s.state === 'connected_no_video' || s.state === 'verified_generation')),
      adaptadores: Object.values(ADAPTERS).map((a) => ({
        providerId: a.providerId, label: a.label, paid: a.paid, registrado: Boolean(this.deps.render.getVideoAdapter(a.providerId)),
        listo: this.deps.render.isVideoProviderReady(a.providerId), faltante: adapterMissing(a.providerId, this.deps.config, this.deps.keyPool),
      })),
      evidenciaInvalida: this.invalidEvidence(),
      total: st.length,
    };
  }
}
