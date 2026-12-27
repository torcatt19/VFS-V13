import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { GatewayVideo } from '../resources/GatewayVideo.tsx';
import { TeamReport } from '../TeamReport.tsx';
import { loadGatewayConfig } from '../../studio/gatewayClient.ts';
import { fetchVideoObjectUrl, getSingleJob, type AgentNoteView, type ProduceLocalJobResult } from '../../studio/enginesClient.ts';
import { describeSceneReport } from '../../studio/createVideoView.ts';
import type { AgentsRunView, InspectionReport } from '../../studio/teamReport.ts';

export interface TeamRunView { jobId: string; agents?: AgentNoteView[]; agentsRun?: AgentsRunView; inspection?: InspectionReport }

const ignoreFix = () => undefined;

/** El vídeo terminado dentro del Modo director: reproductor, descarga e informe del equipo. */
export function FinishedVideo({ url, jobId, team }: { url: string; jobId?: string; team?: TeamRunView | null }) {
  const [result, setResult] = useState<ProduceLocalJobResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    setResult(null);
    if (jobId) getSingleJob(loadGatewayConfig(), jobId).then((j) => { if (alive) setResult(j.result ?? null); }).catch(() => undefined);
    return () => { alive = false; };
  }, [jobId]);
  async function download() {
    setSaving(true);
    setError(null);
    try {
      const href = await fetchVideoObjectUrl(loadGatewayConfig(), url);
      const a = document.createElement('a');
      a.href = href;
      a.download = `viral-factory-${jobId || 'video'}.mp4`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo descargar.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <section aria-label="Vídeo terminado" className="space-y-2.5">
      <GatewayVideo url={url} className="w-full rounded-lg bg-black max-h-[46vh]" />
      <button type="button" onClick={() => void download()} disabled={saving} className="w-full h-9 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:opacity-50 text-vf-on-accent text-vf-sm font-bold flex items-center justify-center gap-2 cursor-pointer">
        <Download className="w-4 h-4" aria-hidden />{saving ? 'Preparando…' : 'Descargar MP4'}
      </button>
      {error && <p role="alert" className="text-vf-xs text-vf-danger">{error}</p>}
      {team && <TeamReport readOnly publishJobId={jobId} job={{ agents: team.agents, agentsRun: team.agentsRun, character: result?.character, inspection: team.inspection, inspectionStatus: team.inspection ? 'ready' : 'unavailable' }} onFix={ignoreFix} autoFix={false} />}
      {result?.sceneSources?.length ? (
        <details className="rounded-md border border-white/[0.1] p-2 text-vf-xs text-vf-subtle">
          <summary className="cursor-pointer">De dónde salió cada escena</summary>
          <ul className="mt-1.5 space-y-1 list-disc pl-4">{result.sceneSources.map((r) => <li key={r.scene}>{describeSceneReport(r)}</li>)}</ul>
        </details>
      ) : null}
      {result?.music?.source === 'library' && result.music.credit && <p className="text-vf-xs text-vf-muted">Música: {result.music.credit}. Si es CC BY, copia este crédito al publicar.</p>}
      {result?.music?.source === 'synthetic' && <p className="text-vf-xs text-vf-muted">Música sintética: no se pudo traer una pista real.</p>}
    </section>
  );
}
