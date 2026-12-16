import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import type { ActiveStudioJob, EditorMode } from '../../studio/types.ts';

interface JobsQueueListProps {
  jobs: ActiveStudioJob[];
  editorMode: EditorMode;
  onApplyJobOutputToScene: (job: ActiveStudioJob) => void;
  onCancelJob: (jobId: string) => Promise<void>;
}

export function JobsQueueList({
  jobs,
  editorMode,
  onApplyJobOutputToScene,
  onCancelJob,
}: JobsQueueListProps) {
  const visibleJobs = jobs
    .filter((j) => j.kind === 'video_generation' || j.kind === 'image_generation')
    .slice(0, 5);

  return (
    <div className="border-t border-white/[0.08] pt-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-vf-xs font-semibold uppercase tracking-wider text-vf-muted">
          Cola de trabajos IA ({visibleJobs.length})
        </span>
        {editorMode === 'pro' && (
          <span className="font-mono text-vf-2xs text-vf-faint">Polling real</span>
        )}
      </div>

      {visibleJobs.length === 0 ? (
        <p className="text-vf-xs text-vf-faint py-2">
          Los clips que envíes a JSON2Video aparecerán aquí con progreso real, posición en cola y aplicación en 1 clic.
        </p>
      ) : (
        <div className="space-y-2">
          {visibleJobs.map((job) => {
            const isRunning = job.status === 'queued' || job.status === 'processing';
            return (
              <div
                key={job.id}
                className="p-2 rounded-md border border-white/[0.08] bg-vf-card space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-vf-xs font-semibold text-vf-text truncate">
                    {job.label}
                  </span>
                  <span className="font-mono text-vf-2xs shrink-0 flex items-center gap-1">
                    {isRunning && <Loader2 className="w-3 h-3 animate-spin text-vf-accent" />}
                    {job.status === 'completed' && (
                      <CheckCircle2 className="w-3 h-3 text-vf-ok" />
                    )}
                    {(job.status === 'failed' || job.status === 'cancelled') && (
                      <XCircle className="w-3 h-3 text-vf-danger" />
                    )}
                    <span className="text-vf-subtle">
                      {job.status === 'queued' && job.queuePosition !== undefined
                        ? `Cola #${job.queuePosition}`
                        : job.status === 'processing'
                          ? `${job.progress}%`
                          : job.status === 'completed'
                            ? 'Listo'
                            : job.status === 'cancelled'
                              ? 'Cancelado'
                              : 'Error'}
                    </span>
                  </span>
                </div>

                {isRunning && (
                  <div className="w-full h-1 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-vf-accent transition-all"
                      style={{ width: `${Math.max(10, job.progress)}%` }}
                    />
                  </div>
                )}

                {editorMode === 'pro' && job.logs && job.logs.length > 0 && (
                  <p className="font-mono text-vf-2xs text-vf-muted truncate">
                    {job.logs[job.logs.length - 1]}
                  </p>
                )}

                {job.error && (
                  <p className="text-vf-2xs text-vf-danger leading-snug">{job.error}</p>
                )}

                <div className="flex items-center gap-1.5 pt-0.5">
                  {job.status === 'completed' && job.outputUrl && (
                    <button
                      type="button"
                      onClick={() => onApplyJobOutputToScene(job)}
                      className="flex-1 h-6 rounded bg-vf-accent/15 hover:bg-vf-accent/25 border border-vf-accent/35 text-vf-2xs font-semibold text-vf-accent cursor-pointer"
                    >
                      Aplicar a escena activa
                    </button>
                  )}
                  {isRunning && (
                    <button
                      type="button"
                      onClick={() => void onCancelJob(job.id)}
                      className="h-6 px-2 rounded bg-vf-danger/15 hover:bg-vf-danger/25 border border-vf-danger/30 text-vf-2xs font-medium text-vf-danger cursor-pointer"
                    >
                      Cancelar
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
