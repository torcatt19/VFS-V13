import crypto from 'node:crypto';
import { NonRetryableError, type QueueJob, type WorkQueue } from './work-queue.js';

export interface JobContext {
  job: QueueJob;
  /**
   * Clave estable para que el efecto externo sea idempotente. La entrega es "al menos una vez": si el proceso
   * muere tras el efecto y antes de registrar el resultado, el trabajo se vuelve a ejecutar con la MISMA clave.
   */
  idempotencyKey: string;
  /** Se activa si el worker pierde el lease (otro proceso recupero el trabajo) o se detiene. */
  signal: AbortSignal;
}

export type JobHandler = (ctx: JobContext) => Promise<unknown>;

export interface QueueWorkerOptions {
  queue?: string;
  workerId?: string;
  concurrency?: number;
  pollIntervalMs?: number;
  leaseMs?: number;
  /** Si es true, al iniciar devuelve a la cola todo `running` (solo para un proceso). */
  singleNode?: boolean;
  onError?: (err: Error) => void;
}

/**
 * Consumidor de la cola: reclama trabajos, renueva el lease mientras se ejecutan y registra el resultado.
 * Los errores `NonRetryableError` no se reintentan.
 */
export class QueueWorker {
  readonly workerId: string;
  private readonly handlers = new Map<string, JobHandler>();
  private readonly inflight = new Set<Promise<void>>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;
  private readonly opts: Required<Omit<QueueWorkerOptions, 'onError' | 'workerId'>> & Pick<QueueWorkerOptions, 'onError'>;

  constructor(
    private readonly queue: WorkQueue,
    opts: QueueWorkerOptions = {}
  ) {
    this.workerId = opts.workerId || `w-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    this.opts = {
      queue: opts.queue || 'default',
      concurrency: Math.max(1, opts.concurrency ?? 2),
      pollIntervalMs: Math.max(20, opts.pollIntervalMs ?? 1000),
      leaseMs: Math.max(1000, opts.leaseMs ?? 60_000),
      singleNode: opts.singleNode ?? false,
      onError: opts.onError,
    };
  }

  register(type: string, handler: JobHandler): this {
    this.handlers.set(type, handler);
    return this;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (this.opts.singleNode) await this.queue.recoverAllRunning();
      else await this.queue.recoverExpired();
    } catch (err) {
      this.opts.onError?.(err as Error);
    }
    // stop() pudo llamarse mientras esperabamos la recuperacion: no se arranca el sondeo (si no, el temporizador queda huerfano).
    if (!this.running) return;
    this.timer = setInterval(() => void this.tick(), this.opts.pollIntervalMs);
    void this.tick();
  }

  /** Detiene el sondeo y espera a que terminen los trabajos en curso. */
  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.allSettled([...this.inflight]);
  }

  /** Ejecuta una vuelta de sondeo (expuesto para pruebas deterministas). */
  async tick(): Promise<number> {
    if (!this.running || this.ticking) return 0;
    this.ticking = true;
    try {
      await this.queue.recoverExpired();
      const free = this.opts.concurrency - this.inflight.size;
      if (free <= 0 || this.handlers.size === 0) return 0;
      const jobs = await this.queue.claim({
        workerId: this.workerId,
        queue: this.opts.queue,
        types: [...this.handlers.keys()],
        limit: free,
        leaseMs: this.opts.leaseMs,
      });
      for (const job of jobs) {
        const p: Promise<void> = this.execute(job).finally(() => this.inflight.delete(p));
        this.inflight.add(p);
      }
      return jobs.length;
    } catch (err) {
      this.opts.onError?.(err as Error);
      return 0;
    } finally {
      this.ticking = false;
    }
  }

  /** Espera a que no haya trabajos en curso (pruebas). */
  async idle(): Promise<void> {
    while (this.inflight.size > 0) await Promise.allSettled([...this.inflight]);
  }

  private async execute(job: QueueJob): Promise<void> {
    const handler = this.handlers.get(job.type);
    const ac = new AbortController();
    const beat = setInterval(() => {
      void this.queue
        .heartbeat(job.id, this.workerId, job.attempts, this.opts.leaseMs)
        .then((ok) => {
          if (!ok) ac.abort();
        })
        .catch((e) => this.opts.onError?.(e as Error));
    }, Math.max(200, Math.floor(this.opts.leaseMs / 3)));
    try {
      if (!handler) throw new NonRetryableError(`Sin manejador para el tipo "${job.type}".`);
      const result = await handler({ job, idempotencyKey: job.idempotencyKey || `queue:${job.id}`, signal: ac.signal });
      await this.queue.complete(job.id, this.workerId, job.attempts, result);
    } catch (err) {
      try {
        await this.queue.fail(job.id, this.workerId, job.attempts, err, {
          retryable: !(err instanceof NonRetryableError),
        });
      } catch (e) {
        this.opts.onError?.(e as Error);
      }
    } finally {
      clearInterval(beat);
    }
  }
}
