import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Film,
  Flame,
  History,
  Layers,
  Loader2,
  Mic,
  Scissors,
  Sparkles,
  Upload,
  Wand2,
} from 'lucide-react';
import {
  analyzeVideoScenes,
  autoHighlightRemix,
  extractRemixBatch,
  extractRemixClip,
  fetchMediaObjectUrl,
  listRemixSessions,
  loadRemixSession,
  matchScriptToRemix,
  transcribeRemixSource,
  uploadLocalMediaM3,
  type ExtractedRemixClip,
  type GatewayConfig,
  type ReframePreset,
  type RemixSceneItem,
  type RemixSessionSummary,
  type RemixTranscript,
  type ScriptMatchResult,
  type SourceAnalysisResult,
} from '../../studio/gatewayClient.ts';
import type { MediaAsset } from '../../studio/types.ts';
import { GatewayVideo } from './GatewayVideo.tsx';

const REFRAME_OPTIONS: Array<{ id: ReframePreset; label: string }> = [
  { id: 'original', label: 'Original' },
  { id: '9:16_blur', label: '9:16 Fondo Blur' },
  { id: '9:16_crop', label: '9:16 Recorte' },
  { id: '1:1_blur', label: '1:1 Fondo Blur' },
  { id: '1:1_crop', label: '1:1 Recorte' },
  { id: '16:9_blur', label: '16:9 Fondo Blur' },
  { id: '16:9_crop', label: '16:9 Recorte' },
];

const SPEED_OPTIONS = [0.9, 1, 1.15, 1.25];

function formatSec(sec: number): string {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${rem}`;
}

function scoreTone(score: number): string {
  if (score >= 82) return 'bg-vf-ok/20 text-vf-ok border-vf-ok/40';
  if (score >= 66) return 'bg-vf-accent/20 text-vf-accent border-vf-accent/40';
  if (score >= 48) return 'bg-white/10 text-vf-subtle border-white/15';
  return 'bg-vf-warn/15 text-vf-warn border-vf-warn/30';
}

function AuthThumb({
  cfg,
  url,
  alt,
  className = 'w-full h-20 object-cover rounded bg-black/40',
}: {
  cfg: GatewayConfig;
  url: string;
  alt: string;
  className?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    let made: string | null = null;
    fetchMediaObjectUrl(cfg, url, ctrl.signal)
      .then((u) => {
        if (ctrl.signal.aborted) URL.revokeObjectURL(u);
        else {
          made = u;
          setSrc(u);
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setSrc(null);
      });
    return () => {
      ctrl.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [cfg.baseUrl, cfg.token, url]);

  if (!src) {
    return (
      <div className={`${className} flex items-center justify-center text-vf-2xs text-vf-muted`}>
        Cargando…
      </div>
    );
  }
  return <img src={src} alt={alt} className={className} />;
}

export interface SourceRemixPanelProps {
  gatewayConfig: GatewayConfig;
  /** Modo compacto para integrarse en Modo fácil; completo para Modo director. */
  compact?: boolean;
  /** Texto del guion actual (opcional) para vincular fragmentos en un clic. */
  initialScript?: string;
  /** Objetivo narrativo opcional enviado al análisis de visión/vinculación. */
  objective?: string;
  /** Callback de Modo director: aplica un clip recortado a la escena activa. */
  onApplyClipToScene?: (asset: MediaAsset) => void;
  /** Callback de Modo fácil: entrega overrides de vídeo real + texto de guion vinculado. */
  onApplySceneOverrides?: (
    overrides: Array<{ kind: 'video'; url: string } | null>,
    sceneTexts: string[],
    clips: ExtractedRemixClip[],
    match: ScriptMatchResult,
  ) => void;
}

export function SourceRemixPanel({
  gatewayConfig,
  compact = false,
  initialScript = '',
  objective = '',
  onApplyClipToScene,
  onApplySceneOverrides,
}: SourceRemixPanelProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [sourceAsset, setSourceAsset] = useState<MediaAsset | null>(null);
  const [savedSessions, setSavedSessions] = useState<RemixSessionSummary[]>([]);
  const [uploading, setUploading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [autoBusy, setAutoBusy] = useState(false);
  const [matching, setMatching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [useAiVision, setUseAiVision] = useState(true);
  const [threshold, setThreshold] = useState(0.28);
  const [analysis, setAnalysis] = useState<SourceAnalysisResult | null>(null);
  const [transcript, setTranscript] = useState<RemixTranscript | null>(null);
  const [clips, setClips] = useState<ExtractedRemixClip[]>([]);
  const [selectedSceneIds, setSelectedSceneIds] = useState<string[]>([]);

  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(4);
  const [clipLabel, setClipLabel] = useState('');
  const [includeAudio, setIncludeAudio] = useState(true);
  const [reframe, setReframe] = useState<ReframePreset>('9:16_blur');
  const [normalizeAudio, setNormalizeAudio] = useState(true);
  const [snapToSilence, setSnapToSilence] = useState(true);
  const [speed, setSpeed] = useState<number>(1);

  const [scriptDraft, setScriptDraft] = useState(initialScript);
  const [matchResult, setMatchResult] = useState<ScriptMatchResult | null>(null);
  const [previewClipId, setPreviewClipId] = useState<string | null>(null);

  useEffect(() => {
    if (initialScript && !scriptDraft) setScriptDraft(initialScript);
  }, [initialScript, scriptDraft]);

  // Cargar biblioteca persistida de sesiones Remix al abrir el panel
  useEffect(() => {
    let active = true;
    listRemixSessions(gatewayConfig)
      .then((sessions) => {
        if (active) setSavedSessions(sessions);
      })
      .catch(() => {
        // Silencioso si el Gateway aún no responde
      });
    return () => {
      active = false;
    };
  }, [gatewayConfig.baseUrl, gatewayConfig.token]);

  const maxDur = analysis?.metadata.durationSec || 60;
  const anyBusy = uploading || analyzing || transcribing || extracting || batchBusy || autoBusy || matching;

  async function refreshLibrary() {
    try {
      const sessions = await listRemixSessions(gatewayConfig);
      setSavedSessions(sessions);
    } catch {
      // ignore
    }
  }

  async function handleRestoreSession(summary: RemixSessionSummary) {
    setError(null);
    setNotice(null);
    try {
      const session = await loadRemixSession(gatewayConfig, summary.sourceAssetId);
      setSourceAsset({
        id: summary.sourceAssetId,
        kind: 'video',
        title: summary.sourceAssetId,
        url: summary.sourceUrl,
        previewUrl: `${gatewayConfig.baseUrl}${summary.sourceUrl}`,
        source: 'Biblioteca Remix',
        durationSec: summary.durationSec || undefined,
      });
      setAnalysis(session.analysis);
      setClips(session.clips || []);
      setTranscript(session.transcript || session.analysis?.transcript || null);
      setMatchResult(null);
      if (session.transcript?.text && !scriptDraft.trim()) {
        setScriptDraft(session.transcript.text);
      }
      if (session.analysis?.scenes.length) {
        const first = session.analysis.scenes[0];
        setStartSec(first.startSec);
        setEndSec(first.endSec);
        setClipLabel(`Escena ${first.index}`);
        setSelectedSceneIds(session.analysis.highlights.slice(0, 3));
      } else {
        setSelectedSceneIds([]);
      }
      setNotice(`Sesión restaurada: ${summary.sceneCount} escenas y ${session.clips.length} clips guardados.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la sesión guardada.');
    }
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setError(null);
    setNotice(null);
    setUploading(true);
    try {
      const asset = await uploadLocalMediaM3(gatewayConfig, file);
      if (asset.kind !== 'video') {
        throw new Error('Selecciona un vídeo MP4 o WebM para analizar escenas y recortar.');
      }
      setSourceAsset(asset);
      setAnalysis(null);
      setTranscript(null);
      setClips([]);
      setSelectedSceneIds([]);
      setMatchResult(null);
      setStartSec(0);
      setEndSec(4);
      setNotice(`Vídeo subido: ${asset.title}. Pulsa «Analizar escenas» o usa «Top 3 virales» directo.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo subir el vídeo al Gateway.');
    } finally {
      setUploading(false);
    }
  }

  async function handleAnalyze() {
    if (!sourceAsset) return;
    setError(null);
    setNotice(null);
    setAnalyzing(true);
    try {
      const res = await analyzeVideoScenes(gatewayConfig, sourceAsset.id, {
        threshold,
        maxScenes: compact ? 8 : 12,
        useAi: useAiVision,
        objective: objective || undefined,
      });
      setAnalysis(res);
      if (res.transcript) setTranscript(res.transcript);
      if (res.scenes.length > 0) {
        const hook = res.scenes.find((s) => s.isRecommendedHook) || res.scenes[0];
        setStartSec(hook.startSec);
        setEndSec(hook.endSec);
        setClipLabel(`Gancho (${hook.highlightScore}/100)`);
        setSelectedSceneIds(res.highlights.slice(0, 3));
      }
      const silInfo = res.audioSummary.hasAudio
        ? ` · ${res.audioSummary.silenceCount} silencios (${Math.round(res.audioSummary.speechRatio * 100)}% audio activo)`
        : '';
      setNotice(
        res.analysisMode === 'ffmpeg_ai'
          ? `${res.scenes.length} escenas analizadas con FFmpeg + visión IA${silInfo}.`
          : `${res.scenes.length} escenas analizadas y puntuadas con FFmpeg${silInfo}.`,
      );
      void refreshLibrary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error analizando escenas con FFmpeg.');
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleTranscribe() {
    if (!sourceAsset) return;
    setError(null);
    setNotice(null);
    setTranscribing(true);
    try {
      const res = await transcribeRemixSource(gatewayConfig, sourceAsset.id);
      setTranscript(res);
      if (!scriptDraft.trim()) {
        setScriptDraft(res.text);
      }
      setNotice(`Transcripción lista (${res.provider}): ${res.text.length} caracteres.`);
      void refreshLibrary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No hay motor de transcripción activo en el Gateway.');
    } finally {
      setTranscribing(false);
    }
  }

  function loadSceneIntoTrim(scene: RemixSceneItem) {
    setStartSec(scene.startSec);
    setEndSec(scene.endSec);
    setClipLabel(`Escena ${scene.index} (${scene.highlightScore}/100)`);
    setNotice(`Rango cargado: ${formatSec(scene.startSec)} – ${formatSec(scene.endSec)} · ${scene.highlightLabel}.`);
  }

  function toggleSceneSelection(sceneId: string) {
    setSelectedSceneIds((prev) =>
      prev.includes(sceneId) ? prev.filter((id) => id !== sceneId) : [...prev, sceneId],
    );
  }

  async function handleExtractClip() {
    if (!sourceAsset) return;
    setError(null);
    setNotice(null);
    setExtracting(true);
    try {
      const clip = await extractRemixClip(gatewayConfig, sourceAsset.id, {
        startSec,
        endSec,
        label: clipLabel.trim() || undefined,
        includeAudio,
        reframe,
        normalizeAudio,
        speed,
        snapToSilence,
      });
      setClips((prev) => [clip, ...prev]);
      setPreviewClipId(clip.id);
      setNotice(
        `Fragmento extraído (${formatSec(clip.durationSec)}, ${clip.reframe}${clip.snappedToSilence ? ', ajustado a silencio' : ''}).`,
      );
      void refreshLibrary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error extrayendo el fragmento MP4.');
    } finally {
      setExtracting(false);
    }
  }

  async function handleExtractBatch() {
    if (!sourceAsset || !analysis) return;
    const chosen = analysis.scenes.filter((s) => selectedSceneIds.includes(s.id));
    if (chosen.length === 0) {
      setError('Marca al menos una escena del storyboard para extraer en lote.');
      return;
    }
    setError(null);
    setNotice(null);
    setBatchBusy(true);
    try {
      const created = await extractRemixBatch(gatewayConfig, sourceAsset.id, {
        ranges: chosen.map((s) => ({
          startSec: s.startSec,
          endSec: s.endSec,
          label: `Escena ${s.index} (${s.highlightScore}/100)`,
        })),
        includeAudio,
        reframe,
        normalizeAudio,
        speed,
        snapToSilence,
      });
      setClips((prev) => [...created.reverse(), ...prev]);
      if (created[0]) setPreviewClipId(created[0].id);
      setNotice(`Lote listo: ${created.length} clips MP4 generados con ${reframe}.`);
      void refreshLibrary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error extrayendo el lote de clips.');
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleAutoHighlights() {
    if (!sourceAsset) return;
    setError(null);
    setNotice(null);
    setAutoBusy(true);
    try {
      const res = await autoHighlightRemix(gatewayConfig, sourceAsset.id, {
        count: 3,
        reframe: reframe === 'original' ? '9:16_blur' : reframe,
        normalizeAudio,
        snapToSilence,
        speed,
        includeAudio,
      });
      setAnalysis(res.analysis);
      setClips((prev) => [...res.clips.slice().reverse(), ...prev]);
      setSelectedSceneIds(res.analysis.highlights.slice(0, 3));
      if (res.clips[0]) setPreviewClipId(res.clips[0].id);
      setNotice(
        `¡Preset viral listo! ${res.clips.length} mejores momentos extraídos (gancho primero, normalizados a -14 LUFS).`,
      );
      if (onApplySceneOverrides && res.clips.length > 0 && scriptDraft.trim()) {
        const lines = scriptDraft
          .split(/\n+|(?<=[.!?])\s+/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 3)
          .slice(0, 15);
        if (lines.length > 0) {
          onApplySceneOverrides(
            lines.map((_, i) => (res.clips[i] ? { kind: 'video', url: res.clips[i].url } : null)),
            lines,
            res.clips,
            {
              source: 'rules',
              continuityNote: 'Preset viral aplicado automáticamente con tus clips mejor puntuados.',
              matches: [],
              sceneOverrides: res.sceneOverrides,
            },
          );
        }
      }
      void refreshLibrary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error generando los highlights virales.');
    } finally {
      setAutoBusy(false);
    }
  }

  function toMediaAsset(clip: ExtractedRemixClip): MediaAsset {
    return {
      id: clip.id,
      kind: 'video',
      title: clip.label || `Fragmento ${formatSec(clip.durationSec)}`,
      url: clip.url,
      previewUrl: clip.url.startsWith('http') ? clip.url : `${gatewayConfig.baseUrl}${clip.url}`,
      source: 'Video Remix Pro',
      durationSec: clip.durationSec,
    };
  }

  async function handleMatchScript() {
    if (!sourceAsset) return;
    const sceneTexts = scriptDraft
      .split(/\n+|(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3)
      .slice(0, 15);
    if (sceneTexts.length === 0) {
      setError('Escribe al menos una frase en el guion para vincularla con tus fragmentos.');
      return;
    }
    setError(null);
    setNotice(null);
    setMatching(true);
    try {
      const res = await matchScriptToRemix(gatewayConfig, sourceAsset.id, {
        sceneTexts,
        scenes: analysis?.scenes || [],
        clips,
        objective: objective || undefined,
      });
      setMatchResult(res);
      const reused = res.sceneOverrides.filter(Boolean).length;
      setNotice(
        `Guion vinculado (${res.source === 'ai' ? 'IA Director' : 'reglas locales'}): ${reused} de ${sceneTexts.length} escenas usan clips reales.`,
      );
      if (onApplySceneOverrides) {
        const videoOverrides = res.sceneOverrides.map((ov) =>
          ov && ov.kind === 'video' && ov.url ? { kind: 'video' as const, url: ov.url } : null,
        );
        onApplySceneOverrides(videoOverrides, sceneTexts, clips, res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo vincular el guion con las escenas.');
    } finally {
      setMatching(false);
    }
  }

  return (
    <div className={`rounded-lg border border-white/10 bg-vf-card/70 p-3 space-y-3 ${compact ? 'text-xs' : 'text-vf-sm'}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-vf-text">
          <Film className="w-4 h-4 text-vf-accent shrink-0" aria-hidden />
          <span>Video Remix Pro · Escenas y Ganchos</span>
        </div>
        {analysis && (
          <span className="text-[10px] text-vf-muted whitespace-nowrap">
            {analysis.metadata.width}×{analysis.metadata.height} · {formatSec(analysis.metadata.durationSec)}
          </span>
        )}
      </div>

      {/* Biblioteca de sesiones persistidas */}
      {savedSessions.length > 0 && !sourceAsset && (
        <div className="space-y-1.5 rounded-md border border-white/10 bg-black/20 p-2">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-vf-muted">
            <History className="w-3 h-3 text-vf-accent" aria-hidden />
            <span>Remixes guardados ({savedSessions.length})</span>
          </div>
          <div className="space-y-1 max-h-28 overflow-y-auto">
            {savedSessions.slice(0, 5).map((s) => (
              <button
                key={s.sourceAssetId}
                type="button"
                onClick={() => void handleRestoreSession(s)}
                className="w-full px-2 py-1 rounded bg-vf-card hover:border-vf-accent/60 border border-white/10 flex items-center justify-between gap-2 text-left text-[11px] cursor-pointer"
              >
                <span className="truncate text-vf-text">{s.sourceAssetId}</span>
                <span className="text-[10px] text-vf-muted shrink-0">
                  {s.sceneCount} esc · {s.clipCount} clips · ★{s.topHighlightScore}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="video/mp4,video/webm"
        onChange={handleUpload}
        className="hidden"
      />

      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        disabled={anyBusy}
        className="w-full px-3 py-2.5 rounded-md border border-dashed border-white/25 hover:border-vf-accent/70 bg-vf-card flex items-center justify-center gap-2 text-vf-text cursor-pointer disabled:opacity-50"
      >
        {uploading ? (
          <Loader2 className="w-4 h-4 animate-spin text-vf-accent" aria-hidden />
        ) : (
          <Upload className="w-4 h-4 text-vf-accent" aria-hidden />
        )}
        <span>{sourceAsset ? `Cambiar vídeo (${sourceAsset.title})` : 'Subir vídeo MP4 o WebM para remix'}</span>
      </button>

      {error && (
        <p role="alert" className="text-xs rounded bg-vf-danger/15 border border-vf-danger/30 text-vf-danger px-2.5 py-1.5">
          {error}
        </p>
      )}
      {notice && !error && (
        <p role="status" className="text-xs rounded bg-vf-ok/10 border border-vf-ok/25 text-vf-ok px-2.5 py-1.5">
          {notice}
        </p>
      )}

      {sourceAsset && (
        <>
          <GatewayVideo
            url={sourceAsset.url.startsWith('http') ? sourceAsset.url : `${gatewayConfig.baseUrl}${sourceAsset.url}`}
            className="w-full rounded bg-black max-h-44"
          />

          {/* Preset creativo rápido + análisis */}
          <div className="space-y-2 rounded-md border border-white/10 p-2.5 bg-black/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[11px] text-vf-subtle cursor-pointer">
                <input
                  type="checkbox"
                  checked={useAiVision}
                  onChange={(e) => setUseAiVision(e.target.checked)}
                  className="accent-vf-accent"
                />
                Visión IA si hay clave
              </label>
              <label className="flex items-center gap-1.5 text-[11px] text-vf-muted">
                Sensibilidad
                <input
                  type="range"
                  min={0.12}
                  max={0.65}
                  step={0.02}
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  className="w-20 accent-vf-accent"
                />
                <span>{threshold.toFixed(2)}</span>
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleAnalyze}
                disabled={anyBusy}
                className="px-3 py-2 rounded-md bg-vf-accent text-white font-medium flex items-center justify-center gap-1.5 hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {analyzing ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Sparkles className="w-4 h-4" aria-hidden />}
                <span>{analyzing ? 'Analizando…' : analysis ? 'Reanalizar' : 'Analizar escenas'}</span>
              </button>
              <button
                type="button"
                onClick={handleAutoHighlights}
                disabled={anyBusy}
                className="px-3 py-2 rounded-md border border-vf-ok/50 bg-vf-ok/15 text-vf-ok font-medium flex items-center justify-center gap-1.5 hover:bg-vf-ok/25 disabled:opacity-50 cursor-pointer"
              >
                {autoBusy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Flame className="w-4 h-4" aria-hidden />}
                <span>{autoBusy ? 'Creando…' : 'Top 3 virales (9:16)'}</span>
              </button>
            </div>
          </div>

          {/* Resumen de audio y transcripción */}
          {analysis && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/10 bg-black/20 px-2.5 py-2">
              <div className="text-[11px] text-vf-subtle">
                {analysis.audioSummary.hasAudio ? (
                  <>
                    Audio activo <strong>{Math.round(analysis.audioSummary.speechRatio * 100)}%</strong> ·{' '}
                    {analysis.audioSummary.silenceCount} silencios
                    {analysis.audioSummary.meanVolumeDb !== null ? ` · ${analysis.audioSummary.meanVolumeDb} dB` : ''}
                  </>
                ) : (
                  'Sin pista de audio'
                )}
              </div>
              {analysis.audioSummary.hasAudio && (
                <button
                  type="button"
                  onClick={handleTranscribe}
                  disabled={anyBusy}
                  className="px-2 py-1 rounded border border-white/20 hover:border-vf-accent/60 text-[11px] text-vf-text flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                >
                  {transcribing ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden /> : <Mic className="w-3 h-3 text-vf-accent" aria-hidden />}
                  <span>{transcribing ? 'Transcribiendo…' : transcript ? 'Retranscribir' : 'Transcribir audio'}</span>
                </button>
              )}
            </div>
          )}

          {transcript && (
            <div className="rounded-md border border-white/10 bg-vf-card p-2 space-y-1">
              <div className="flex items-center justify-between text-[10px] text-vf-muted">
                <span>Transcripción ({transcript.provider})</span>
                <button
                  type="button"
                  className="underline text-vf-accent cursor-pointer"
                  onClick={() => setScriptDraft(transcript.text)}
                >
                  Usar como guion
                </button>
              </div>
              <p className="text-[11px] text-vf-subtle line-clamp-3">{transcript.text}</p>
            </div>
          )}

          {/* Storyboard con ranking de ganchos y selección múltiple */}
          {analysis && analysis.scenes.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-vf-muted">
                  Storyboard ({analysis.scenes.length} escenas)
                </p>
                {selectedSceneIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleExtractBatch}
                    disabled={anyBusy}
                    className="px-2 py-0.5 rounded bg-vf-accent/20 border border-vf-accent/40 text-vf-accent text-[10px] font-medium flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                  >
                    {batchBusy ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden /> : <Layers className="w-3 h-3" aria-hidden />}
                    <span>Extraer lote ({selectedSceneIds.length})</span>
                  </button>
                )}
              </div>
              <div className={`grid gap-2 ${compact ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2'}`}>
                {analysis.scenes.map((scene) => {
                  const checked = selectedSceneIds.includes(scene.id);
                  return (
                    <div
                      key={scene.id}
                      className={`rounded-md border overflow-hidden bg-vf-card transition-colors ${checked ? 'border-vf-accent' : 'border-white/10 hover:border-white/25'}`}
                    >
                      <button
                        type="button"
                        onClick={() => loadSceneIntoTrim(scene)}
                        className="w-full text-left cursor-pointer block"
                      >
                        <AuthThumb cfg={gatewayConfig} url={scene.frameUrl} alt={scene.visualDescription} className="w-full h-16 object-cover bg-black/50" />
                      </button>
                      <div className="p-1.5 space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <label className="flex items-center gap-1 text-[10px] font-medium text-vf-text cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSceneSelection(scene.id)}
                              className="accent-vf-accent"
                            />
                            #{scene.index} · {formatSec(scene.startSec)}
                          </label>
                          <span
                            title={scene.scoreReasons.join(' · ')}
                            className={`text-[9px] px-1 py-0.5 rounded border font-semibold ${scoreTone(scene.highlightScore)}`}
                          >
                            {scene.highlightScore}
                          </span>
                        </div>
                        <p className="text-[10px] text-vf-subtle line-clamp-2">{scene.visualDescription}</p>
                        {scene.isRecommendedHook && (
                          <span className="inline-block text-[9px] text-vf-ok font-medium">★ Gancho recomendado</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Controles Pro de recorte, reencuadre y audio */}
          <div className="space-y-2 rounded-md border border-white/10 p-2.5 bg-black/20">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-vf-text">
              <Scissors className="w-3.5 h-3.5 text-vf-accent" aria-hidden />
              <span>Recorte y acabado Pro</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-vf-muted space-y-0.5">
                Formato / Reencuadre
                <select
                  value={reframe}
                  onChange={(e) => setReframe(e.target.value as ReframePreset)}
                  className="w-full rounded bg-vf-card border border-white/15 px-1.5 py-1 text-[11px] text-vf-text"
                >
                  {REFRAME_OPTIONS.map((o) => (
                    <option key={o.id} value={o.id}>{o.label}</option>
                  ))}
                </select>
              </label>
              <label className="text-[11px] text-vf-muted space-y-0.5">
                Velocidad
                <select
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  className="w-full rounded bg-vf-card border border-white/15 px-1.5 py-1 text-[11px] text-vf-text"
                >
                  {SPEED_OPTIONS.map((sp) => (
                    <option key={sp} value={sp}>{sp}×</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-vf-subtle">
              <label className="flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={normalizeAudio} onChange={(e) => setNormalizeAudio(e.target.checked)} className="accent-vf-accent" />
                Loudnorm (-14 LUFS)
              </label>
              <label className="flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={snapToSilence} onChange={(e) => setSnapToSilence(e.target.checked)} className="accent-vf-accent" />
                Ajustar a silencios
              </label>
              <label className="flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={includeAudio} onChange={(e) => setIncludeAudio(e.target.checked)} className="accent-vf-accent" />
                Audio
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-vf-muted space-y-0.5">
                Inicio ({formatSec(startSec)})
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, maxDur - 0.3)}
                  step={0.1}
                  value={Math.min(startSec, Math.max(0, maxDur - 0.3))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setStartSec(v);
                    if (endSec <= v + 0.3) setEndSec(Math.min(maxDur, v + 1));
                  }}
                  className="w-full accent-vf-accent"
                />
              </label>
              <label className="text-[11px] text-vf-muted space-y-0.5">
                Fin ({formatSec(endSec)})
                <input
                  type="range"
                  min={0.3}
                  max={Math.max(0.5, maxDur)}
                  step={0.1}
                  value={Math.min(endSec, maxDur)}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setEndSec(Math.max(startSec + 0.3, v));
                  }}
                  className="w-full accent-vf-accent"
                />
              </label>
            </div>
            <input
              type="text"
              value={clipLabel}
              onChange={(e) => setClipLabel(e.target.value)}
              placeholder="Etiqueta del recorte (ej. Gancho principal)"
              className="w-full rounded bg-vf-card border border-white/15 px-2 py-1 text-xs text-vf-text"
            />
            <button
              type="button"
              onClick={handleExtractClip}
              disabled={anyBusy || endSec <= startSec + 0.25}
              className="w-full px-3 py-1.5 rounded-md border border-vf-accent/60 text-vf-accent hover:bg-vf-accent/10 font-medium flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {extracting ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden /> : <Scissors className="w-3.5 h-3.5" aria-hidden />}
              <span>{extracting ? 'Procesando con FFmpeg…' : `Extraer fragmento (${formatSec(endSec - startSec)})`}</span>
            </button>
          </div>

          {/* Lista de clips extraídos */}
          {clips.length > 0 && (
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-vf-muted">
                Fragmentos listos ({clips.length})
              </p>
              {clips.map((clip) => (
                <div key={clip.id} className="rounded-md border border-white/10 bg-vf-card p-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-vf-text truncate">{clip.label}</p>
                      <p className="text-[10px] text-vf-muted">
                        {formatSec(clip.durationSec)} · {clip.width}×{clip.height} · {clip.reframe}
                        {clip.normalizedAudio ? ' · -14 LUFS' : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setPreviewClipId((id) => (id === clip.id ? null : clip.id))}
                        className="px-2 py-1 rounded border border-white/15 text-[10px] text-vf-subtle hover:border-white/30 cursor-pointer"
                      >
                        {previewClipId === clip.id ? 'Ocultar' : 'Ver'}
                      </button>
                      {onApplyClipToScene && (
                        <button
                          type="button"
                          onClick={() => onApplyClipToScene(toMediaAsset(clip))}
                          className="px-2 py-1 rounded bg-vf-accent text-white text-[10px] font-medium hover:opacity-90 cursor-pointer"
                        >
                          Usar en escena
                        </button>
                      )}
                    </div>
                  </div>
                  {previewClipId === clip.id && (
                    <GatewayVideo
                      url={clip.url.startsWith('http') ? clip.url : `${gatewayConfig.baseUrl}${clip.url}`}
                      className="w-full rounded bg-black max-h-36"
                    />
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Vincular guion → sceneOverrides para el Director */}
          {onApplySceneOverrides && (
            <div className="space-y-2 rounded-md border border-white/10 p-2.5 bg-black/20">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-vf-text">
                <Wand2 className="w-3.5 h-3.5 text-vf-accent" aria-hidden />
                <span>Vincular guion (híbrido: tus clips + IA)</span>
              </div>
              <textarea
                rows={3}
                value={scriptDraft}
                onChange={(e) => setScriptDraft(e.target.value)}
                placeholder="Una frase por escena (o pulsa «Transcribir audio» arriba). VFS asignará tus clips y marcará huecos para IA/stock."
                className="w-full rounded bg-vf-card border border-white/15 px-2.5 py-1.5 text-xs text-vf-text"
              />
              <button
                type="button"
                onClick={handleMatchScript}
                disabled={anyBusy || clips.length === 0}
                className="w-full px-3 py-2 rounded-md bg-vf-accent text-white font-medium flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {matching ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden /> : <Check className="w-3.5 h-3.5" aria-hidden />}
                <span>{matching ? 'Vinculando…' : 'Aplicar fragmentos al Director'}</span>
              </button>
              {clips.length === 0 && (
                <p className="text-[10px] text-vf-muted">
                  Pulsa «Top 3 virales (9:16)» o extrae al menos un fragmento arriba para asignarlo.
                </p>
              )}
              {matchResult && (
                <div className="space-y-1 pt-1">
                  <p className="text-[10px] text-vf-subtle">{matchResult.continuityNote}</p>
                  {matchResult.matches.map((m) => (
                    <div key={m.sceneIndex} className="text-[10px] flex items-start justify-between gap-2 border-t border-white/5 pt-1">
                      <span className="text-vf-text truncate">#{m.sceneIndex + 1} {m.sceneText}</span>
                      <span className={m.matchedClipUrl ? 'text-vf-ok shrink-0' : 'text-vf-warn shrink-0'}>
                        {m.matchedClipUrl ? 'Clip real' : m.recommendedRoute}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
