import crypto from 'node:crypto';
import type { EngineId } from './config.js';
import type { IdempotencyRecord, PersistentStateStore } from './state-store.js';

export type JobStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';

export type GatewayJobKind =
  | 'image_generation'
  | 'video_generation'
  | 'composition_export'
  | 'ingest'
  /** Ejecución de una herramienta del registro (engines/tools). */
  | 'tool_run';

export interface GatewayJob<TResult = unknown> {
  id: string;
  engine: EngineId;
  kind: GatewayJobKind;
  provider: string;
  model?: string;
  licenseId: string;
  status: JobStatus;
  progress: number;
  externalJobId?: string;
  idempotencyKey?: string;
  creditCost?: number;
  creditsRefunded?: boolean;
  queuePosition?: number;
  logs?: string[];
  outputUrl?: string;
  result?: TResult;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export class JobStore {
  private readonly jobs = new Map<string, GatewayJob>();
  private readonly idempotency = new Map<string, IdempotencyRecord>();
  private readonly maxJobs = 1000;
  private readonly stateStore?: PersistentStateStore;

  constructor(
    stateStore?: PersistentStateStore,
    onInterruptedJob?: (job: GatewayJob) => void
  ) {
    this.stateStore = stateStore;
    if (stateStore) {
      for (const job of stateStore.getJobs()) {
        // Recover interrupted local FFmpeg jobs cleanly on server restart; remote fal/shotstack stay pollable
        if (job.provider === 'ffmpeg_local' && (job.status === 'queued' || job.status === 'processing')) {
          job.status = 'failed';
          job.error = 'Render local interrumpido por reinicio del servidor. Puedes reintentar sin costo duplicado.';
          job.updatedAt = new Date().toISOString();
          if (!job.creditsRefunded && job.creditCost && job.creditCost > 0 && onInterruptedJob) {
            onInterruptedJob(job);
            job.creditsRefunded = true;
          }
        }
        this.jobs.set(job.id, job);
      }
      for (const rec of stateStore.getIdempotencyRecords()) {
        this.idempotency.set(`${rec.licenseId}:${rec.key}`, rec);
      }
      if (stateStore.getJobs().length > 0) {
        this.flush();
      }
    }
  }

  private flush(): void {
    if (!this.stateStore) return;
    this.stateStore.saveJobs(Array.from(this.jobs.values()));
    this.stateStore.saveIdempotencyRecords(Array.from(this.idempotency.values()));
  }

  findByIdempotencyKey(licenseId: string, key: string | undefined): GatewayJob | undefined {
    const clean = String(key || '').trim();
    if (!clean) return undefined;
    const rec = this.idempotency.get(`${licenseId}:${clean}`);
    if (!rec) return undefined;
    return this.jobs.get(rec.jobId);
  }

  create(params: {
    engine: EngineId;
    kind?: GatewayJobKind;
    provider: string;
    model?: string;
    licenseId: string;
    externalJobId?: string;
    idempotencyKey?: string;
    creditCost?: number;
  }): GatewayJob {
    if (this.jobs.size >= this.maxJobs) {
      const oldest = this.jobs.keys().next().value;
      if (oldest) this.jobs.delete(oldest);
    }
    const now = new Date().toISOString();
    const job: GatewayJob = {
      id: `job_${params.engine}_${crypto.randomBytes(6).toString('hex')}`,
      engine: params.engine,
      kind: params.kind || 'composition_export',
      provider: params.provider,
      model: params.model,
      licenseId: params.licenseId,
      status: 'queued',
      progress: 0,
      externalJobId: params.externalJobId,
      idempotencyKey: params.idempotencyKey?.trim() || undefined,
      creditCost: params.creditCost,
      creditsRefunded: false,
      logs: [],
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(job.id, job);

    if (job.idempotencyKey) {
      this.idempotency.set(`${params.licenseId}:${job.idempotencyKey}`, {
        key: job.idempotencyKey,
        licenseId: params.licenseId,
        jobId: job.id,
        createdAt: now,
      });
    }
    this.flush();
    return job;
  }

  get(id: string): GatewayJob | undefined {
    return this.jobs.get(id);
  }

  listByLicense(licenseId: string, opts?: { engine?: EngineId; kind?: GatewayJobKind; limit?: number }): GatewayJob[] {
    const limit = Math.max(1, Math.min(1000, opts?.limit || 50));
    const out: GatewayJob[] = [];
    for (const job of this.jobs.values()) {
      if (job.licenseId !== licenseId) continue;
      if (opts?.engine && job.engine !== opts.engine) continue;
      if (opts?.kind && job.kind !== opts.kind) continue;
      out.push(job);
    }
    return out
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .slice(0, limit);
  }

  findByExternalId(provider: string, externalJobId: string): GatewayJob | undefined {
    for (const job of this.jobs.values()) {
      if (job.provider === provider && job.externalJobId === externalJobId) {
        return job;
      }
    }
    return undefined;
  }

  update(
    id: string,
    patch: Partial<
      Pick<
        GatewayJob,
        | 'status'
        | 'progress'
        | 'result'
        | 'outputUrl'
        | 'error'
        | 'externalJobId'
        | 'queuePosition'
        | 'logs'
        | 'creditsRefunded'
      >
    >
  ): GatewayJob | undefined {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    this.flush();
    return job;
  }
}
