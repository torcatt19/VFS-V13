import { useEffect } from 'react';
import { pollRenderJob, type GatewayConfig } from '../studio/gatewayClient.ts';
import type { ActiveStudioJob, StudioScene } from '../studio/types.ts';

interface UseGatewayJobsParams {
  activeJobs: ActiveStudioJob[];
  setActiveJobs: React.Dispatch<React.SetStateAction<ActiveStudioJob[]>>;
  gatewayConfig: GatewayConfig;
  activeSceneId: string;
  onUpdateScene: (sceneId: string, patch: Partial<StudioScene>) => void;
  onNotice: (text: string, kind?: 'info' | 'error') => void;
}

export function useGatewayJobs({
  activeJobs,
  setActiveJobs,
  gatewayConfig,
  activeSceneId,
  onUpdateScene,
  onNotice,
}: UseGatewayJobsParams) {
  useEffect(() => {
    const running = activeJobs.filter(
      (j) =>
        (j.kind === 'video_generation' || j.kind === 'image_generation') &&
        (j.status === 'queued' || j.status === 'processing')
    );
    if (running.length === 0) return;

    const timer = window.setInterval(() => {
      void Promise.all(
        running.map(async (job) => {
          try {
            const st = await pollRenderJob(gatewayConfig, job.id);
            const resolvedUrl =
              st.downloadUrl && !st.downloadUrl.startsWith('http')
                ? `${gatewayConfig.baseUrl}${st.downloadUrl}`
                : st.downloadUrl;

            setActiveJobs((prev) =>
              prev.map((item) =>
                item.id === job.id
                  ? {
                      ...item,
                      status: st.status,
                      progress: st.progress,
                      queuePosition: st.queuePosition,
                      logs: st.logs || item.logs,
                      outputUrl: resolvedUrl || item.outputUrl,
                      error: st.error,
                      updatedAt: new Date().toISOString(),
                    }
                  : item
              )
            );

            if (st.status === 'completed' && resolvedUrl) {
              const targetSceneId = job.sceneId || activeSceneId;
              const isVideo = job.kind === 'video_generation';
              onUpdateScene(targetSceneId, {
                mediaUrl: resolvedUrl,
                mediaKind: isVideo ? 'video' : 'image',
                mediaSource: isVideo ? `Video IA · ${job.provider}` : `Img IA · ${job.provider}`,
              });
              onNotice(
                isVideo
                  ? 'Clip de Video IA completado y aplicado a tu escena.'
                  : 'Imagen IA completada y aplicada a tu escena.'
              );
            } else if (st.status === 'failed') {
              onNotice(
                `Trabajo IA fallido (${st.error || 'error del proveedor'}). Créditos reembolsados automáticamente.`,
                'error'
              );
            }
          } catch {
            // Keep polling on transient network hiccup
          }
        })
      );
    }, 2800);

    return () => window.clearInterval(timer);
  }, [activeJobs, gatewayConfig, activeSceneId, onUpdateScene, onNotice, setActiveJobs]);
}
