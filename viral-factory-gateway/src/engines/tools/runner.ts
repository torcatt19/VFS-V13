/**
 * Ejecución controlada de herramientas (v14.5). Cada ejecución es un trabajo normal del Gateway (jobStore, kind
 * `tool_run`): se consulta con GET /v1/render/jobs/:id y su resultado se guarda como recurso del proyecto con su
 * procedencia. Reglas de seguridad:
 *  - Solo herramientas del registro (manifiestos en código). Entradas validadas contra el manifiesto.
 *  - Archivos de entrada: solo de la carpeta de subidas del Gateway. Salidas: solo a la carpeta de subidas.
 *  - Procesos locales: sin shell, en una carpeta de trabajo propia que se borra al terminar, con entorno mínimo,
 *    límite de tiempo y tamaño de salida comprobado.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { GatewayJob, JobStore } from '../../core/job-store.js';
import type { PersistentStateStore } from '../../core/state-store.js';
import { redactSecrets } from '../../core/security.js';
import { LOCAL_UPLOAD_DIR, resolveSafeFile } from '../render/ffmpeg-local.js';
import type { MediaSearchEngine, UnifiedMediaItem } from '../media/router.js';
import { localExe, toolById, type ToolCapability, type ToolManifest, VENDOR_DIR } from './registry.js';

export interface ToolRunContext {
  jobStore: JobStore;
  stateStore?: PersistentStateStore;
  ffmpegBin: string;
  media?: MediaSearchEngine;
  /** Motores del Gateway (para herramientas `gateway_engine`). */
  render?: {
    isVideoProviderReady(pid: string): boolean;
    createVideoGenerationJob(licenseId: string, input: Record<string, unknown>, opts: { idempotencyKey?: string; creditCost?: number; strictProvider?: boolean }): Promise<{ job: GatewayJob }>;
  };
  vendorDir?: string;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  getHfToken?: () => string | undefined;
  /** Solo pruebas sin DNS: no resuelve el dominio (la lista de hosts permitidos se sigue aplicando). */
  skipDnsCheck?: boolean;
}

export interface ToolStatus { id: string; available: boolean; reason?: string }

/** Ejecuta un proceso SIN shell, con entorno mínimo, carpeta propia y límite de tiempo. */
export function runProcess(exe: string, args: string[], opts: { cwd: string; timeoutMs: number; env?: Record<string, string> }): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const env: Record<string, string> = { PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '', TEMP: opts.cwd, TMP: opts.cwd, ...(opts.env || {}) };
    const child = spawn(exe, args, { cwd: opts.cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`tiempo agotado (${Math.round(opts.timeoutMs / 1000)} s)`)); }, opts.timeoutMs);
    child.stderr.on('data', (b) => { stderr = (stderr + b).slice(-1500); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stderr }); });
  });
}

/** Ruta local de un archivo de entrada: solo /v1/media/uploads/<archivo> del propio Gateway. */
export function uploadPath(url: unknown, accept?: string[]): string {
  const m = String(url || '').match(/^\/v1\/media\/uploads\/([a-zA-Z0-9._-]+)$/);
  if (!m) throw new Error('El archivo debe estar subido al Gateway (/v1/media/uploads/…).');
  const ext = path.extname(m[1]).toLowerCase();
  if (accept && !accept.includes(ext)) throw new Error(`Tipo de archivo no admitido (${ext}); se aceptan: ${accept.join(', ')}.`);
  const p = resolveSafeFile(LOCAL_UPLOAD_DIR, m[1]);
  if (!fs.existsSync(p)) throw new Error('El archivo no existe en el Gateway.');
  return p;
}

/** Valida y normaliza las entradas según el manifiesto. */
export function validateInputs(t: ToolManifest, raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, spec] of Object.entries(t.inputs)) {
    const v = raw[k];
    if (v === undefined || v === null || v === '') {
      if (spec.required) throw new Error(`Falta «${k}»: ${spec.help}`);
      continue;
    }
    if (spec.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n) || (spec.min !== undefined && n < spec.min) || (spec.max !== undefined && n > spec.max)) throw new Error(`«${k}» fuera de rango (${spec.min}–${spec.max}).`);
      out[k] = n;
    } else if (spec.type === 'enum') {
      if (!spec.enum!.includes(String(v))) throw new Error(`«${k}» debe ser uno de: ${spec.enum!.join(', ')}.`);
      out[k] = String(v);
    } else if (spec.type === 'boolean') out[k] = v === true || v === 'true';
    else if (spec.type === 'file') out[k] = uploadPath(v, spec.accept);
    else {
      const s = String(v).replace(/\s+/g, ' ').trim();
      if (s.length < 2 || s.length > 400) throw new Error(`«${k}» debe tener entre 2 y 400 caracteres.`);
      out[k] = s;
    }
  }
  return out;
}

// ─────────────────────────── Licencias de medios ───────────────────────────
/** ¿Se puede reutilizar este recurso? Solo licencias que permiten uso comercial y modificación (o licencias propias de bancos libres). */
export function licensePolicy(item: Pick<UnifiedMediaItem, 'source' | 'license'>): { ok: boolean; label: string; attribution: boolean; reason?: string } {
  const l = String(item.license || '').trim();
  const s = String(item.source || '').toLowerCase();
  const own: Record<string, string> = { pexels: 'Pexels License', pixabay: 'Pixabay Content License', unsplash: 'Unsplash License', coverr: 'Coverr Free License' };
  if (own[s] && l === own[s]) return { ok: true, label: l, attribution: false };
  if (/^public domain$|^cc0|dominio público|publicdomain/i.test(l)) return { ok: true, label: l, attribution: false };
  if (/^CC BY-SA/i.test(l) || /atribución, compartir igual/i.test(l)) return { ok: true, label: l, attribution: true };
  if (/^CC BY(\b| |$)/i.test(l) && !/NC|ND/i.test(l)) return { ok: true, label: l, attribution: true };
  if (s === 'wikimedia' && /^CC \/ Public Domain$/.test(l)) return { ok: true, label: 'Wikimedia Commons (licencia libre; revisa la ficha)', attribution: true };
  return { ok: false, label: l || 'desconocida', attribution: false, reason: l ? `licencia «${l}» no confirma reutilización libre` : 'sin licencia indicada' };
}

export class ToolRunner {
  private readonly vendorDir: string;
  constructor(private readonly ctx: ToolRunContext) {
    this.vendorDir = ctx.vendorDir || VENDOR_DIR;
  }

  status(t: ToolManifest): ToolStatus {
    switch (t.runtime.kind) {
      case 'gateway_engine':
        return this.ctx.render?.isVideoProviderReady(t.runtime.engine!) ? { id: t.id, available: true } : { id: t.id, available: false, reason: `el motor ${t.runtime.engine} no está instalado o registrado` };
      case 'ffmpeg':
        return { id: t.id, available: Boolean(this.ctx.ffmpegBin) };
      case 'local_cli': {
        const exe = localExe(t, this.vendorDir);
        return exe && fs.existsSync(exe) ? { id: t.id, available: true } : { id: t.id, available: false, reason: `no instalado (falta ${exe ? path.relative(path.dirname(this.vendorDir), exe) : 'el ejecutable'})` };
      }
      case 'hf_space':
        return { id: t.id, available: true, reason: 'necesita Internet; la cuota de GPU gratuita es diaria' };
      case 'internal':
        return this.ctx.media ? { id: t.id, available: true } : { id: t.id, available: false, reason: 'buscador de medios desactivado' };
    }
  }

  /** Primera herramienta DISPONIBLE para una capacidad, en el orden de preferencia indicado. */
  pick(capability: ToolCapability, prefer: string[] = []): ToolManifest | undefined {
    const ids = [...prefer, ...['rife', 'ffmpeg_minterpolate', 'realesrgan', 'stickman', 'whisper_space', 'media_acquire']];
    for (const id of ids) {
      const t = toolById(id);
      if (t && t.capabilities.includes(capability) && this.status(t).available) return t;
    }
    return undefined;
  }

  /** Lanza la herramienta como trabajo del Gateway. Devuelve el trabajo enseguida; el resultado llega por el estado. */
  start(toolId: string, rawInputs: Record<string, unknown>, licenseId: string): GatewayJob {
    const t = toolById(toolId);
    if (!t) throw new Error('Herramienta desconocida.');
    const st = this.status(t);
    if (!st.available) throw new Error(`${t.name} no está disponible: ${st.reason}.`);
    const inputs = validateInputs(t, rawInputs);
    const job = this.ctx.jobStore.create({ engine: 'render', kind: 'tool_run', provider: `tool:${t.id}`, model: t.id, licenseId, creditCost: 0 });
    this.ctx.jobStore.update(job.id, { status: 'processing', progress: 5, logs: [`${t.name}: empezando.`] });
    void this.execute(t, inputs, licenseId, job.id)
      .then((result) => {
        this.ctx.jobStore.update(job.id, { status: 'completed', progress: 100, outputUrl: result.outputUrl, result: { tool: t.id, ...result }, logs: [`${t.name}: listo.`] });
      })
      .catch((err) => {
        this.ctx.jobStore.update(job.id, { status: 'failed', error: redactSecrets(`${t.name}: ${err instanceof Error ? err.message : String(err)}`).slice(0, 400) });
      });
    return this.ctx.jobStore.get(job.id)!;
  }

  /** Ejecuta y espera (para el pipeline). */
  async run(toolId: string, rawInputs: Record<string, unknown>, licenseId: string): Promise<{ outputUrl?: string; [k: string]: unknown }> {
    const t = toolById(toolId);
    if (!t) throw new Error('Herramienta desconocida.');
    return this.execute(t, validateInputs(t, rawInputs), licenseId);
  }

  private workDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'vf-tool-'));
  }

  private saveOutput(src: string, ext: string, t: ToolManifest, licenseId: string, kind: 'video' | 'image' | 'audio', extra: { prompt?: string; durationSec?: number; jobId?: string } = {}): string {
    const id = `tool_${t.id}_${crypto.randomBytes(6).toString('hex')}${ext}`;
    const dest = resolveSafeFile(LOCAL_UPLOAD_DIR, id);
    fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
    fs.copyFileSync(src, dest);
    const url = `/v1/media/uploads/${id}`;
    this.ctx.stateStore?.saveAsset({ id: `ast_${crypto.randomBytes(6).toString('hex')}`, licenseId, kind, provider: `tool:${t.id}`, model: t.name, url, localPath: dest, createdAt: new Date().toISOString(), ...extra });
    return url;
  }

  private async execute(t: ToolManifest, inputs: Record<string, unknown>, licenseId: string, jobId?: string): Promise<{ outputUrl?: string; [k: string]: unknown }> {
    switch (t.id) {
      case 'ffmpeg_minterpolate': return this.interpolateFfmpeg(t, inputs, licenseId, jobId);
      case 'rife': return this.interpolateRife(t, inputs, licenseId, jobId);
      case 'realesrgan': return this.upscale(t, inputs, licenseId, jobId);
      case 'whisper_space': return this.transcribe(t, inputs);
      case 'media_acquire': return this.acquire(t, inputs, licenseId);
      case 'stickman': return this.stickman(inputs, licenseId);
      default: throw new Error('Herramienta sin ejecutor.');
    }
  }

  private async stickman(inputs: Record<string, unknown>, licenseId: string): Promise<{ outputUrl?: string; engineJobId: string }> {
    if (!this.ctx.render) throw new Error('Motor de render no disponible.');
    const d = Number(inputs.durationSec) || 4;
    const { job } = await this.ctx.render.createVideoGenerationJob(licenseId, { provider: 'stickman', model: 'stickman/b1-minimal', prompt: inputs.text, voiceoverText: inputs.text, aspectRatio: inputs.aspectRatio || '9:16', durationSec: d, duration: d }, { creditCost: 0, strictProvider: true });
    for (let i = 0; i < 600; i++) {
      const j = this.ctx.jobStore.get(job.id);
      if (j?.status === 'completed') return { outputUrl: j.outputUrl, engineJobId: job.id };
      if (j?.status === 'failed') throw new Error(j.error || 'Stickman falló');
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error('Stickman tardó demasiado.');
  }

  /** Suavizado por compensación de movimiento con FFmpeg (sin binarios nuevos). */
  private async interpolateFfmpeg(t: ToolManifest, inputs: Record<string, unknown>, licenseId: string, jobId?: string): Promise<{ outputUrl: string; fps: number }> {
    const fps = Math.round(Number(inputs.fps) || 30);
    const dir = this.workDir();
    try {
      const out = path.join(dir, 'out.mp4');
      const r = await runProcess(this.ctx.ffmpegBin, ['-v', 'error', '-y', '-i', String(inputs.video), '-vf', `minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,format=yuv420p`, '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', out], { cwd: dir, timeoutMs: 300_000 });
      if (r.code !== 0 || !fs.existsSync(out) || fs.statSync(out).size < 2048) throw new Error(`FFmpeg falló: ${r.stderr.slice(-200)}`);
      return { outputUrl: this.saveOutput(out, '.mp4', t, licenseId, 'video', { jobId }), fps };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** RIFE: extrae fotogramas → rife-ncnn-vulkan (x2) → codifica al doble de fps. */
  private async interpolateRife(t: ToolManifest, inputs: Record<string, unknown>, licenseId: string, jobId?: string): Promise<{ outputUrl: string; fps: number }> {
    const exe = localExe(t, this.vendorDir)!;
    const dir = this.workDir();
    try {
      const inDir = path.join(dir, 'in'), outDir = path.join(dir, 'out');
      fs.mkdirSync(inDir); fs.mkdirSync(outDir);
      const probe = await runProcess(this.ctx.ffmpegBin, ['-v', 'error', '-i', String(inputs.video), '-fps_mode', 'passthrough', path.join(inDir, '%06d.png')], { cwd: dir, timeoutMs: 120_000 });
      if (probe.code !== 0) throw new Error(`no pude leer el clip: ${probe.stderr.slice(-160)}`);
      const frames = fs.readdirSync(inDir).length;
      if (frames < 2) throw new Error('el clip no tiene fotogramas suficientes');
      const srcFps = await this.fpsOf(String(inputs.video), dir);
      const r = await runProcess(exe, ['-i', inDir, '-o', outDir, '-m', path.join(path.dirname(exe), 'rife-v4.6'), '-n', String(frames * 2)], { cwd: dir, timeoutMs: 600_000 });
      if (r.code !== 0 || fs.readdirSync(outDir).length < frames) throw new Error(`RIFE falló: ${r.stderr.slice(-200)}`);
      const fps = Math.min(60, Math.round(srcFps * 2));
      const out = path.join(dir, 'out.mp4');
      const e = await runProcess(this.ctx.ffmpegBin, ['-v', 'error', '-y', '-framerate', String(fps), '-i', path.join(outDir, '%08d.png'), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', out], { cwd: dir, timeoutMs: 300_000 });
      if (e.code !== 0 || !fs.existsSync(out)) throw new Error(`no pude codificar: ${e.stderr.slice(-160)}`);
      return { outputUrl: this.saveOutput(out, '.mp4', t, licenseId, 'video', { jobId }), fps };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  private async fpsOf(file: string, cwd: string): Promise<number> {
    const ffprobe = this.ctx.ffmpegBin.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe'));
    return new Promise((resolve) => {
      const c = spawn(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', file], { cwd, shell: false, windowsHide: true });
      let out = '';
      c.stdout.on('data', (b) => { out += b; });
      c.on('close', () => { const [a, b] = out.trim().split('/').map(Number); resolve(a && b ? a / b : 16); });
      c.on('error', () => resolve(16));
    });
  }

  private async upscale(t: ToolManifest, inputs: Record<string, unknown>, licenseId: string, jobId?: string): Promise<{ outputUrl: string; scale: number }> {
    const exe = localExe(t, this.vendorDir)!;
    const scale = Number(inputs.scale || 2);
    const dir = this.workDir();
    try {
      const out = path.join(dir, 'out.png');
      const model = scale === 4 ? 'realesrgan-x4plus' : 'realesr-animevideov3-x2';
      const r = await runProcess(exe, ['-i', String(inputs.image), '-o', out, '-n', model, '-s', String(scale), '-m', path.join(path.dirname(exe), 'models')], { cwd: dir, timeoutMs: 300_000 });
      if (r.code !== 0 || !fs.existsSync(out)) throw new Error(`Real-ESRGAN falló: ${r.stderr.slice(-200)}`);
      return { outputUrl: this.saveOutput(out, '.png', t, licenseId, 'image', { jobId }), scale };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Whisper oficial en Hugging Face: audio a WAV 16 kHz mono → subida al Space → texto. */
  private async transcribe(t: ToolManifest, inputs: Record<string, unknown>): Promise<{ text: string }> {
    const host = t.runtime.space!;
    const f = this.ctx.fetchImpl || ((u, i) => fetch(u, i));
    const token = this.ctx.getHfToken?.();
    const auth: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
    const dir = this.workDir();
    try {
      const wav = path.join(dir, 'a.wav');
      const r = await runProcess(this.ctx.ffmpegBin, ['-v', 'error', '-y', '-i', String(inputs.media), '-t', '600', '-vn', '-ac', '1', '-ar', '16000', wav], { cwd: dir, timeoutMs: 120_000 });
      if (r.code !== 0 || !fs.existsSync(wav)) throw new Error('no pude extraer el audio');
      const fd = new FormData();
      fd.append('files', new Blob([new Uint8Array(fs.readFileSync(wav))], { type: 'audio/wav' }), 'audio.wav');
      const up = await f(`${host}/gradio_api/upload`, { method: 'POST', headers: auth, body: fd, signal: AbortSignal.timeout(120_000) });
      if (!up.ok) throw new Error(`subida al Space: HTTP ${up.status}`);
      const pathOnSpace = ((await up.json()) as string[])[0];
      const call = await f(`${host}/gradio_api/call/predict`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ data: [{ path: pathOnSpace, meta: { _type: 'gradio.FileData' } }, inputs.task || 'transcribe'] }), signal: AbortSignal.timeout(30_000) });
      const { event_id } = (await call.json()) as { event_id?: string };
      if (!event_id) throw new Error('el Space no aceptó el trabajo');
      const sse = await (await f(`${host}/gradio_api/call/predict/${event_id}`, { headers: auth, signal: AbortSignal.timeout(600_000) })).text();
      const done = sse.match(/event:\s*complete\s*\ndata:\s*(.*)/);
      if (!done) throw new Error('el Space devolvió error (lo habitual: cuota diaria de GPU gratuita agotada)');
      const data = JSON.parse(done[1]) as unknown[];
      const text = String(data[0] || '').trim();
      if (!text) throw new Error('transcripción vacía');
      return { text };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Busca en todas las fuentes, filtra por licencia/duración, descarga sin duplicados y guarda la procedencia. */
  private async acquire(t: ToolManifest, inputs: Record<string, unknown>, licenseId: string): Promise<{ items: unknown[]; rejected: unknown[] }> {
    if (!this.ctx.media) throw new Error('Buscador de medios desactivado.');
    const type = (inputs.type as 'video' | 'photo' | 'audio' | 'all') || 'video';
    const res = await this.ctx.media.search({ query: String(inputs.query), type, aspect: (inputs.aspect as '9:16') || '9:16', limit: 30 });
    const minD = Number(inputs.minDurationSec) || 0, maxD = Number(inputs.maxDurationSec) || Infinity;
    const limit = Math.max(1, Math.min(10, Number(inputs.limit) || 3));
    const items: unknown[] = [], rejected: unknown[] = [];
    const index = this.provenanceIndex();
    const f = this.ctx.fetchImpl || ((u, i) => fetch(u, i));
    for (const it of res.items) {
      if (items.length >= limit) break;
      if (type !== 'all' && it.type !== type) continue;
      const pol = licensePolicy(it);
      if (!pol.ok) { rejected.push({ id: it.id, source: it.source, reason: pol.reason }); continue; }
      if ((it.type === 'video' || it.type === 'audio') && (it.duration < minD || it.duration > maxD)) { rejected.push({ id: it.id, source: it.source, reason: `duración ${it.duration}s fuera del rango` }); continue; }
      const known = Object.values(index).find((e) => e.sourceId === it.id);
      if (known) { items.push({ ...known, duplicate: true }); continue; }
      try {
        const { assertAllowedMediaProxyUrl, assertSafeResolvedUrl } = await import('../../core/security.js');
        // Redirecciones seguidas a mano: cada salto se revalida contra la lista de hosts permitidos (sin SSRF).
        let target = it.downloadUrl, resp: Response | undefined;
        for (let hop = 0; hop < 4; hop++) {
          const allowed = assertAllowedMediaProxyUrl(target);
          const safe = this.ctx.skipDnsCheck ? allowed : await assertSafeResolvedUrl(allowed);
          resp = await f(safe.toString(), { redirect: 'manual', signal: AbortSignal.timeout(120_000) });
          const loc = resp.status >= 300 && resp.status < 400 ? resp.headers.get('location') : null;
          if (!loc) break;
          target = new URL(loc, safe).toString();
        }
        if (!resp || !resp.ok) throw new Error(`HTTP ${resp?.status ?? 'sin respuesta'}`);
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.byteLength > 120 * 1024 * 1024 || buf.byteLength < 1024) throw new Error('tamaño no válido');
        const sha = crypto.createHash('sha256').update(buf).digest('hex');
        const dup = index[sha];
        if (dup) { items.push({ ...dup, duplicate: true }); continue; }
        const ext = it.type === 'video' ? '.mp4' : it.type === 'audio' ? '.mp3' : /\.png(\?|$)/i.test(it.downloadUrl) ? '.png' : '.jpg';
        const file = `acq_${sha.slice(0, 16)}${ext}`;
        const dest = resolveSafeFile(LOCAL_UPLOAD_DIR, file);
        fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
        fs.writeFileSync(dest, buf);
        const entry = { url: `/v1/media/uploads/${file}`, sha256: sha, sourceId: it.id, source: it.source, title: it.title, author: it.author, license: pol.label, attributionRequired: pol.attribution, attribution: `${it.title || 'Sin título'} — ${it.author || it.source} (${pol.label}) vía ${it.source}`, type: it.type, width: it.width, height: it.height, duration: it.duration, query: inputs.query, acquiredAt: new Date().toISOString() };
        fs.writeFileSync(`${dest}.json`, JSON.stringify(entry, null, 1)); // procedencia junto al archivo
        index[sha] = entry;
        this.saveProvenanceIndex(index);
        this.ctx.stateStore?.saveAsset({ id: `ast_${crypto.randomBytes(6).toString('hex')}`, licenseId, kind: it.type === 'video' ? 'video' : it.type === 'audio' ? 'audio' : 'image', provider: `tool:${t.id}:${it.source}`, model: pol.label, prompt: `${String(inputs.query)} · ${entry.attribution}`, url: entry.url, localPath: dest, durationSec: it.duration || undefined, createdAt: entry.acquiredAt });
        items.push(entry);
      } catch (err) {
        rejected.push({ id: it.id, source: it.source, reason: `descarga: ${err instanceof Error ? err.message : String(err)}`.slice(0, 160) });
      }
    }
    return { items, rejected };
  }

  /** fps de un clip subido (/v1/media/uploads/…). */
  async videoFps(url: string): Promise<number> {
    return this.fpsOf(uploadPath(url), LOCAL_UPLOAD_DIR);
  }

  /** Agente de calidad: si un clip va a menos de 24 fps, lo suaviza con la mejor herramienta disponible (RIFE o FFmpeg). */
  async smoothIfNeeded(url: string, licenseId: string): Promise<{ url: string; note?: string }> {
    const tool = this.pick('interpolate_video');
    if (!tool) return { url };
    const fps = await this.videoFps(url).catch(() => 30);
    if (fps >= 24) return { url };
    const r = await this.run(tool.id, { video: url, fps: 30 }, licenseId);
    return r.outputUrl ? { url: String(r.outputUrl), note: `suavizado de ${Math.round(fps)} a ${r.fps ?? 30} fps con ${tool.id === 'rife' ? 'RIFE' : 'FFmpeg (compensación de movimiento)'}` } : { url };
  }

  /** Agente de calidad: si una imagen es pequeña para el vídeo, la amplía con Real-ESRGAN (solo si está instalado). */
  async upscaleIfNeeded(url: string, width: number | undefined, targetWidth: number, licenseId: string): Promise<{ url: string; note?: string }> {
    const tool = this.pick('upscale_image');
    if (!tool || !width || width >= targetWidth * 0.8) return { url };
    const r = await this.run(tool.id, { image: url, scale: width * 2 >= targetWidth ? '2' : '4' }, licenseId);
    return r.outputUrl ? { url: String(r.outputUrl), note: `ampliada ×${r.scale} con Real-ESRGAN` } : { url };
  }

  private provenanceIndex(): Record<string, Record<string, unknown> & { sourceId?: string }> {
    try { return JSON.parse(fs.readFileSync(path.join(LOCAL_UPLOAD_DIR, 'acquired-index.json'), 'utf8')); } catch { return {}; }
  }
  private saveProvenanceIndex(idx: Record<string, unknown>): void {
    try { fs.writeFileSync(path.join(LOCAL_UPLOAD_DIR, 'acquired-index.json'), JSON.stringify(idx)); } catch { /* opcional */ }
  }
}
