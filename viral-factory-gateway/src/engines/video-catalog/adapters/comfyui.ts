// Adaptador ComfyUI (servidor propio o remoto del usuario). ES LA VIA GRATUITA PARA MODELOS ABIERTOS (Wan 2.x, LTX,
// HunyuanVideo, CogVideoX, Mochi, AnimateDiff...): el modelo lo define el flujo de trabajo (workflow) que el usuario
// exporta en formato API; el Gateway solo lo rellena y lo envia. NO instala ni descarga ningun modelo.
// Protocolo del servidor ComfyUI (conocimiento general de su API HTTP; la pagina de documentacion no pudo leerse en
// esta sesion, por eso `protocolSource` figura como "general_knowledge_unverified" hasta probar contra un servidor real):
//   POST /prompt {prompt: <grafo API>, client_id} -> {prompt_id, number, node_errors}
//   GET  /history/{prompt_id}  -> {} mientras no termina; {[id]:{status:{completed,status_str,messages}, outputs:{nodo:{videos|gifs|images:[{filename,subfolder,type}]}}}}
//   GET  /queue -> {queue_running:[[n,id,...]], queue_pending:[[n,id,...]]}
//   GET  /view?filename=&subfolder=&type= -> bytes
//   POST /queue {delete:[id]} -> cancela un trabajo en cola;  GET /system_stats -> sonda sin coste
// Marcadores admitidos dentro de los valores de texto del workflow: {{prompt}} {{negative_prompt}} {{seed}} {{width}}
// {{height}} {{frames}} {{fps}} {{image}}. Un valor que es SOLO un marcador numerico se convierte a numero.
// ESTADO: probado solo contra un servidor simulado.
import fs from 'node:fs';
import type {
  VideoGenerationInput,
  VideoGenerationProviderAdapter,
  VideoJobPollResult,
  VideoJobSubmitResult,
  VideoModelSpec,
} from '../../render/video-gen-adapter.js';
import { downloadVideoToUploads, validateOwnServerUrl } from '../net.js';
import { resolveSafeFile, LOCAL_UPLOAD_DIR } from '../../render/ffmpeg-local.js';

type Graph = Record<string, { inputs?: Record<string, unknown>; class_type?: string }>;
const NUMERIC = new Set(['seed', 'width', 'height', 'frames', 'fps']);
const VIDEO_EXT = /\.(mp4|webm|mov|mkv)$/i;

export function dimensionsFor(aspect: string | undefined, resolution?: string): { width: number; height: number } {
  const short = /720/.test(resolution || '') ? 720 : /1080/.test(resolution || '') ? 1080 : 480;
  const long = Math.round((short * 16) / 9 / 16) * 16;
  if (aspect === '16:9') return { width: long, height: short };
  if (aspect === '1:1') return { width: short, height: short };
  return { width: short, height: long };
}

export function fillWorkflow(template: Graph, vars: Record<string, string | number>): Graph {
  const g = structuredClone(template) as Graph;
  for (const node of Object.values(g)) {
    if (!node.inputs) continue;
    for (const [k, v] of Object.entries(node.inputs)) {
      if (typeof v !== 'string') continue;
      const only = /^\{\{(\w+)\}\}$/.exec(v.trim());
      if (only && only[1] in vars) {
        node.inputs[k] = NUMERIC.has(only[1]) ? Number(vars[only[1]]) : String(vars[only[1]]);
        continue;
      }
      node.inputs[k] = v.replace(/\{\{(\w+)\}\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
    }
  }
  return g;
}

export class ComfyUiVideoAdapter implements VideoGenerationProviderAdapter {
  readonly providerId = 'comfyui';
  private readonly base: URL;
  private readonly clientId = `vf-gateway-${Math.random().toString(36).slice(2, 10)}`;
  private readonly done = new Map<string, VideoJobPollResult>();

  constructor(
    baseUrl: string,
    private readonly workflowFile: string,
    private readonly token?: string,
    private readonly label = 'ComfyUI (workflow del usuario)'
  ) {
    this.base = validateOwnServerUrl(baseUrl, 'COMFYUI_URL');
  }

  isConfigured(): boolean {
    return fs.existsSync(this.workflowFile);
  }

  listModels(): VideoModelSpec[] {
    return [
      {
        id: 'comfyui/workflow',
        provider: 'comfyui',
        label: this.label,
        mode: 'text_to_video',
        supportedDurationsSec: [3, 4, 5, 6, 8],
        supportedAspectRatios: ['9:16', '16:9', '1:1'],
        requiresImageUrl: false,
        notes: 'Gratis: usa los modelos abiertos que tu servidor ComfyUI tenga instalados. Sin coste por llamada para el Gateway.',
      },
    ];
  }

  private url(p: string): string {
    return `${this.base.origin}${this.base.pathname.replace(/\/+$/, '')}/${p.replace(/^\/+/, '')}`;
  }

  private headers(json = false): Record<string, string> {
    return { ...(json ? { 'content-type': 'application/json' } : {}), ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) };
  }

  /** Sonda sin coste: GET /system_stats. */
  async probe(): Promise<{ ok: boolean; detail: string }> {
    try {
      const res = await fetch(this.url('system_stats'), { headers: this.headers(), signal: AbortSignal.timeout(8_000) });
      return res.ok ? { ok: true, detail: 'ComfyUI responde en /system_stats.' } : { ok: false, detail: `ComfyUI respondio HTTP ${res.status}.` };
    } catch (e) {
      return { ok: false, detail: `No se pudo conectar con ComfyUI (${(e as Error).message}).` };
    }
  }

  private async uploadImage(imageUrl?: string): Promise<string | undefined> {
    const m = /^\/v1\/media\/uploads\/([a-zA-Z0-9._-]+)$/.exec(imageUrl || '');
    if (!m) return undefined;
    const f = resolveSafeFile(LOCAL_UPLOAD_DIR, m[1]);
    if (!fs.existsSync(f) || fs.statSync(f).size > 8 * 1024 * 1024) return undefined;
    const form = new FormData();
    form.append('image', new Blob([fs.readFileSync(f)]), `vf_${m[1]}`);
    form.append('overwrite', 'true');
    const res = await fetch(this.url('upload/image'), { method: 'POST', headers: this.headers(), body: form, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`ComfyUI: HTTP ${res.status} al subir la imagen de entrada.`);
    const d = (await res.json()) as { name?: string };
    return d.name;
  }

  async submit(input: VideoGenerationInput): Promise<VideoJobSubmitResult> {
    if (!fs.existsSync(this.workflowFile)) throw new Error('ComfyUI: no se encuentra el archivo de workflow (COMFYUI_WORKFLOW_FILE).');
    let template: Graph;
    try {
      template = JSON.parse(fs.readFileSync(this.workflowFile, 'utf-8')) as Graph;
    } catch {
      throw new Error('ComfyUI: el workflow no es JSON valido (debe exportarse en formato API).');
    }
    const prompt = String(input.prompt || '').trim();
    if (prompt.length < 4) throw new Error('ComfyUI: el prompt debe tener al menos 4 caracteres.');
    const enriched = [prompt, input.styleAnchor].filter(Boolean).join(' | ');
    const fps = Number(input.fps) || 16;
    const duration = Number(input.durationSec ?? input.duration) || 5;
    const { width, height } = dimensionsFor(input.aspectRatio, input.resolution);
    const image = await this.uploadImage(input.imageUrl);
    const graph = fillWorkflow(template, {
      prompt: enriched,
      negative_prompt: input.negativePrompt || '',
      seed: Math.floor(Math.random() * 2 ** 31),
      width,
      height,
      fps,
      frames: Math.round(fps * duration) + 1,
      ...(image ? { image } : {}),
    });
    const res = await fetch(this.url('prompt'), {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ prompt: graph, client_id: this.clientId }),
      signal: AbortSignal.timeout(30_000),
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(`ComfyUI HTTP ${res.status} al enviar el workflow: ${raw.slice(0, 200)}`);
    const d = JSON.parse(raw) as { prompt_id?: string; node_errors?: Record<string, unknown> };
    if (d.node_errors && Object.keys(d.node_errors).length) throw new Error(`ComfyUI rechazo el workflow (nodos con error: ${Object.keys(d.node_errors).join(', ')}).`);
    const id = String(d.prompt_id || '').trim();
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(id)) throw new Error('ComfyUI: respuesta sin prompt_id valido.');
    const statusUrl = this.url(`history/${id}`);
    return { provider: 'comfyui', model: 'comfyui/workflow', externalJobId: id, status: 'queued', statusUrl, responseUrl: statusUrl, cancelUrl: this.url(`queue?job=${encodeURIComponent(id)}`), enrichedPrompt: enriched };
  }

  async poll(meta: { statusUrl: string; externalJobId?: string }): Promise<VideoJobPollResult> {
    const id = String(meta.externalJobId || '');
    const cached = id ? this.done.get(id) : undefined;
    if (cached) return cached;
    const hres = await fetch(this.url(`history/${encodeURIComponent(id)}`), { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    if (!hres.ok) throw new Error(`ComfyUI: HTTP ${hres.status} al consultar el historial.`);
    const hist = (await hres.json()) as Record<string, { status?: { completed?: boolean; status_str?: string; messages?: unknown[] }; outputs?: Record<string, Record<string, unknown>> }>;
    const entry = hist[id];
    if (!entry) {
      const qres = await fetch(this.url('queue'), { headers: this.headers(), signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
      const q = qres?.ok ? ((await qres.json()) as { queue_running?: unknown[][]; queue_pending?: unknown[][] }) : {};
      const running = (q.queue_running || []).some((r) => r[1] === id);
      const pendingIdx = (q.queue_pending || []).findIndex((r) => r[1] === id);
      return running
        ? { status: 'processing', progress: 40, logs: [] }
        : { status: 'queued', progress: 10, queuePosition: pendingIdx >= 0 ? pendingIdx + 1 : undefined, logs: [] };
    }
    if (entry.status?.status_str === 'error') return { status: 'failed', progress: 0, logs: [], error: 'ComfyUI marco la ejecucion como error (revisa el workflow y la memoria de GPU).' };
    if (!entry.status?.completed) return { status: 'processing', progress: 60, logs: [] };
    type F = { filename?: string; subfolder?: string; type?: string };
    const files: F[] = [];
    for (const out of Object.values(entry.outputs || {})) {
      for (const key of ['videos', 'gifs', 'images']) {
        const arr = out[key];
        if (Array.isArray(arr)) files.push(...(arr as F[]));
      }
    }
    const vf = files.find((f) => f.filename && VIDEO_EXT.test(f.filename));
    if (!vf?.filename) return { status: 'failed', progress: 0, logs: [], error: 'ComfyUI termino pero el workflow no produjo un archivo de video (mp4/webm). Usa un nodo que guarde video.' };
    const q = new URLSearchParams({ filename: vf.filename, subfolder: vf.subfolder || '', type: vf.type || 'output' });
    const { localUrl, bytes } = await downloadVideoToUploads(new URL(this.url(`view?${q.toString()}`)), `comfyui_${id}.mp4`, {
      headers: this.headers(),
      authOrigin: this.base.origin,
    });
    const result: VideoJobPollResult = { status: 'completed', progress: 100, logs: ['Video recibido de ComfyUI'], videoUrl: localUrl, contentType: 'video/mp4', fileSize: bytes };
    if (id) this.done.set(id, result);
    return result;
  }

  async cancel(cancelUrl: string): Promise<boolean> {
    let jobId: string | null = null;
    try {
      jobId = new URL(cancelUrl).searchParams.get('job');
    } catch {
      jobId = null;
    }
    if (!jobId) return false;
    try {
      const res = await fetch(this.url('queue'), { method: 'POST', headers: this.headers(true), body: JSON.stringify({ delete: [jobId] }), signal: AbortSignal.timeout(10_000) });
      return res.ok;
    } catch {
      return false;
    }
  }
}
