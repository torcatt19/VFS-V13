import { clearRemixSession, saveRemixSession, useRemixSession } from '../../studio/remixSession';
import { useEffect, useState } from 'react';
import { AlertTriangle, Clapperboard } from 'lucide-react';
import { estimateClientActionCost, formatUsd } from '../../studio/costEstimator.ts';
import type {
  ActiveStudioJob,
  AspectRatio,
  EditorMode,
  EngineStatusMap,
  StudioScene,
  SubtitleStyleId,
  VideoCameraMotion,
  VideoGenerationParams,
  VideoGenerationProvider,
  VideoModelSpec,
  VideoQualityPreset,
  VideoTransitionStyle,
  VideoVisualMood,
} from '../../studio/types.ts';
import { createPortal } from 'react-dom';
import { CreateVideoPanel } from '../CreateVideoPanel.tsx';
import { JobsQueueList } from './JobsQueueList.tsx';

interface VideoAiTabProps {
  aspect: AspectRatio;
  subtitleStyle?: SubtitleStyleId;
  editorMode: EditorMode;
  activeScene: StudioScene | null;
  videoModels: VideoModelSpec[];
  activeJobs: ActiveStudioJob[];
  busyAction: string | null;
  engineStatus: EngineStatusMap;
  onGenerateAiVideo: (params: VideoGenerationParams) => Promise<void>;
  onCancelJob: (jobId: string) => Promise<void>;
  onApplyJobOutputToScene: (job: ActiveStudioJob) => void;
}

export function VideoAiTab({
  aspect,
  subtitleStyle = 'hormozi',
  editorMode,
  activeScene,
  videoModels: allAvailableModels = [],
  activeJobs,
  busyAction,
  engineStatus,
  onGenerateAiVideo,
  onCancelJob,
  onApplyJobOutputToScene,
}: VideoAiTabProps) {
  const remixSession = useRemixSession();
  const [providerFilter, setProviderFilter] = useState<VideoGenerationProvider>('auto');
  // VFS_CLEAN_SCENE_TYPE_AND_TOOLS
  const [videoType, setVideoType] = useState<'viral' | 'educativo' | 'historia' | 'resumen'>('viral');
  const CUSTOM_TOOLS_KEY = 'vf_custom_ai_video_tools_v1';
  const [customTools, setCustomTools] = useState<Array<{ id: string; provider: string; label: string }>>(() => {
    try {
      const raw = window.localStorage.getItem(CUSTOM_TOOLS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [newToolName, setNewToolName] = useState('');
  const [newToolModel, setNewToolModel] = useState('');

  const handleSelectVideoType = (vt: 'viral' | 'educativo' | 'historia' | 'resumen') => {
    setVideoType(vt);
    if (vt === 'viral') {
      setCameraMotion('zoom_in');
      setTransition('fade');
      setQuality('high');
      setFps(30);
    } else if (vt === 'educativo') {
      setCameraMotion('zoom_out');
      setTransition('fade');
      setQuality('high');
      setFps(30);
    } else if (vt === 'historia') {
      setCameraMotion('pan_right');
      setTransition('fade');
      setQuality('high');
      setFps(30);
    } else {
      setCameraMotion('static');
      setTransition('slide');
      setQuality('medium');
      setFps(30);
    }
  };

  const handleAddCustomTool = () => {
    const cleanName = newToolName.trim();
    const cleanModel = (newToolModel.trim() || cleanName).toLowerCase().replace(/\s+/g, '-');
    if (!cleanName) return;
    const providerKey = cleanName.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
    const fullId = providerKey + '/' + cleanModel;
    const next = [
      ...customTools.filter((t) => t.id !== fullId),
      { id: fullId, provider: providerKey, label: cleanName },
    ];
    setCustomTools(next);
    try {
      window.localStorage.setItem(CUSTOM_TOOLS_KEY, JSON.stringify(next));
    } catch {}
    setProviderFilter(providerKey as VideoGenerationProvider);
    setSelectedVideoModelId(fullId);
    setNewToolName('');
    setNewToolModel('');
  };
  // Por defecto, un motor GRATIS (FFmpeg local o Hugging Face). Los de pago se eligen a mano y piden confirmación de costo.
  const preferFree = (list: typeof allAvailableModels = []) =>
    (Array.isArray(list) ? list : []).find((m) => m.provider === 'ffmpeg_local') || list.find((m) => m.provider === 'huggingface') || list[0];
  const [selectedVideoModelId, setSelectedVideoModelId] = useState<string>(
    preferFree(allAvailableModels)?.id || 'ffmpeg_local/stock-kenburns'
  );
  const [videoPrompt, setVideoPrompt] = useState(
    activeScene?.videoMotionPrompt ||
      activeScene?.visualPrompt ||
      'Slow dolly push through rainy Tokyo neon alley'
  );
  const [negativePrompt, setNegativePrompt] = useState('');
  const [videoDurationSec, setVideoDurationSec] = useState<number>(5);
  const [videoRefImageUrl, setVideoRefImageUrl] = useState<string>('');
  const [cameraMotion, setCameraMotion] = useState<VideoCameraMotion>('zoom_in');
  const [visualMood, setVisualMood] = useState<VideoVisualMood>('cinematic');
  const [transition, setTransition] = useState<VideoTransitionStyle>('fade');
  const [quality, setQuality] = useState<VideoQualityPreset>('high');
  const [fps, setFps] = useState<number>(30);
  const [showTextOverlay, setShowTextOverlay] = useState<boolean>(false);
  const [createOpen, setCreateOpen] = useState(false);

  // Proveedores = los que el Gateway tiene registrados (no una lista fija): agregadores, directos y locales.
  const PROVIDER_NAMES: Record<string, string> = { apiframe: 'Apiframe', replicate: 'Replicate', huggingface: 'Hugging Face', hf_space: 'Hugging Face Spaces (GPU gratis)', ffmpeg_local: 'FFmpeg local', fal: 'fal.ai', wavespeed: 'WaveSpeed', openrouter: 'OpenRouter', comfyui: 'ComfyUI (tu GPU)', remote_gpu: 'GPU remota', openai_compat: 'Pasarela compatible', kling: 'Kling', runway: 'Runway', luma: 'Luma', google_veo: 'Google Veo', minimax: 'MiniMax', pixverse: 'PixVerse', vidu: 'Vidu', krea: 'Krea' };
    const baseSceneModels = Array.isArray(allAvailableModels) ? allAvailableModels : [];
  const combinedSceneModels = [
    ...baseSceneModels,
    ...(typeof customTools !== 'undefined' ? customTools : []).map((ct) => ({
      id: ct.id,
      provider: ct.provider as VideoGenerationProvider,
      label: ct.label,
      mode: 'text_to_video' as const,
      supportedDurationsSec: [4, 5, 8, 12],
      supportedAspectRatios: ['9:16', '16:9'],
      requiresImageUrl: false,
      available: true,
      spend: 'gratis' as const,
      notes: 'Herramienta manual agregada para esta escena.',
    })),
  ];
  const providerOptions = Array.from(new Set(combinedSceneModels.map((m) => m.provider))).map((id) => {
    const ms = combinedSceneModels.filter((m) => m.provider === id);
    const spend = ms[0]?.spend;
    const tag = spend === 'pago_bloqueado' ? 'de pago · bloqueado (0 USD)' : spend === 'pago' ? 'de pago' : spend === 'cupo_gratis' ? 'cupo gratis' : 'gratis';
    return { id, label: `${PROVIDER_NAMES[id] || id} · ${ms.length} modelo${ms.length === 1 ? '' : 's'} · ${tag}${ms.some((m) => m.available) ? '' : ' · sin configurar'}` };
  });
  const visibleModels =
    providerFilter === 'auto'
      ? combinedSceneModels
      : combinedSceneModels.filter((m) => m.provider === providerFilter);

  const selectedModel =
    visibleModels.find((m) => m.id === selectedVideoModelId) ||
    preferFree(visibleModels as unknown as typeof baseSceneModels) ||
    allAvailableModels[0];

  useEffect(() => {
    if (!activeScene) return;
    setVideoPrompt(activeScene.videoMotionPrompt || activeScene.visualPrompt);
    if (
      activeScene.mediaUrl.startsWith('https://') ||
      activeScene.mediaUrl.startsWith('http://')
    ) {
      setVideoRefImageUrl(activeScene.mediaUrl);
    }
  }, [activeScene?.id]);

  useEffect(() => {
    if (visibleModels.length > 0 && !visibleModels.some((m) => m.id === selectedVideoModelId)) {
      setSelectedVideoModelId((preferFree(visibleModels as unknown as typeof baseSceneModels) || visibleModels[0]).id);
    }
  }, [providerFilter, allAvailableModels]);

  const isImageToVideoMissingRemoteUrl =
    Boolean(selectedModel?.requiresImageUrl) &&
    !videoRefImageUrl.trim().startsWith('http://') &&
    !videoRefImageUrl.trim().startsWith('https://');

  const resolvedDuration = selectedModel?.supportedDurationsSec.includes(videoDurationSec)
    ? videoDurationSec
    : selectedModel?.supportedDurationsSec[0] || 5;

  const estimate = estimateClientActionCost({
    action: 'video_generation',
    provider: providerFilter === 'auto' ? selectedModel?.provider : providerFilter,
    model: selectedModel?.id,
    durationSec: resolvedDuration,
  });


  async function handleSubmit() {
    if (!selectedModel) return;
    const remoteRef = videoRefImageUrl.trim();
    const hasHttpRef = remoteRef.startsWith('http://') || remoteRef.startsWith('https://');
    await onGenerateAiVideo({
      provider: providerFilter,
      model: selectedModel.id,
      prompt: videoPrompt,
      negativePrompt: negativePrompt.trim() || undefined,
      durationSec: resolvedDuration,
      imageUrl: selectedModel.requiresImageUrl || hasHttpRef ? remoteRef : undefined,
      quality,
      fps,
      transition,
      cameraMotion,
      visualMood,
      textStyle: showTextOverlay ? subtitleStyle : 'none',
      showTextOverlay,
    });
  }

  return (
    <div className="space-y-3">
      {remixSession.sourceRemixAssetId && (
        <div data-vf-remix-chip="ai" className="flex flex-wrap items-center justify-between gap-2 text-xs rounded-lg border border-vf-ok/30 bg-vf-ok/10 text-vf-ok px-2.5 py-1.5">
          <span>Vídeo base Remix: {remixSession.sourceRemixAssetId}</span>
          <label className="inline-flex items-center gap-1 cursor-pointer">
            <input type="checkbox" checked={remixSession.useRemixClips} onChange={(e) => saveRemixSession({ useRemixClips: e.target.checked })} />
            <span>Reutilizar clips</span>
          </label>
          <button type="button" className="underline cursor-pointer" onClick={() => clearRemixSession()}>Quitar</button>
        </div>
      )}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label htmlFor="vf-video-provider" className="text-vf-xs font-semibold text-vf-text">
            Motor de Video IA
          </label>
          <span
            className={`font-mono text-vf-2xs ${
              estimate.isPaid ? 'text-vf-warn' : 'text-vf-ok'
            }`}
          >
            {aspect} · {formatUsd(estimate.estimatedUsd)}
          </span>
        </div>

        <select
          id="vf-video-provider"
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value as VideoGenerationProvider)}
          className="w-full h-8 px-2 rounded-md bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
        >
          <option value="auto" className="bg-vf-panel">
            Automático (el Director elige; solo motores permitidos)
          </option>
          {providerOptions.map((p) => (
            <option key={p.id} value={p.id} className="bg-vf-panel">
              {p.label}
            </option>
          ))}
        </select>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="block text-vf-2xs font-semibold uppercase tracking-wide text-vf-muted">
              Tipo de video para esta escena
            </label>
            <span className="text-[11px] text-vf-accent">Editable por escena</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Tipo de video">
            {(
              [
                { id: 'viral', title: 'Viral rápido', hint: 'Gancho y ritmo ágil' },
                { id: 'educativo', title: 'Educativo', hint: 'Explicación paso a paso' },
                { id: 'historia', title: 'Historia', hint: 'Relato y giro narrativo' },
                { id: 'resumen', title: 'Resumen / datos', hint: 'Puntos clave directos' },
              ] as const
            ).map((vt) => {
              const active = videoType === vt.id;
              return (
                <button
                  key={vt.id}
                  type="button"
                  onClick={() => handleSelectVideoType(vt.id)}
                  className={"text-left rounded-xl border px-2.5 py-2 transition cursor-pointer " + (active ? "border-vf-accent bg-vf-accent/15 text-vf-text shadow-sm ring-1 ring-vf-accent/35" : "border-white/10 bg-vf-card/75 text-vf-subtle hover:border-white/25 hover:text-vf-text")}
                >
                  <div className="text-xs font-semibold leading-tight">{vt.title}</div>
                  <div className="text-[11px] text-vf-muted mt-0.5 leading-tight">{vt.hint}</div>
                </button>
              );
            })}
          </div>
        </div>

        {selectedModel && (
          <p className="text-vf-2xs text-vf-muted leading-snug">{selectedModel.notes}</p>
        )}

        <div>
          <div className="flex items-center justify-between mb-1">
            <label htmlFor="vf-video-prompt" className="text-vf-xs font-medium text-vf-subtle">
              Prompt de movimiento / plano MP4
            </label>
            {activeScene && (
              <button
                type="button"
                onClick={() =>
                  setVideoPrompt(activeScene.videoMotionPrompt || activeScene.visualPrompt)
                }
                className="text-vf-2xs text-vf-accent hover:underline cursor-pointer"
              >
                Usar escena activa
              </button>
            )}
          </div>
          <textarea
            id="vf-video-prompt"
            rows={3}
            value={videoPrompt}
            onChange={(e) => setVideoPrompt(e.target.value)}
            placeholder="Describe movimiento de cámara, luz y acción del clip..."
            className="w-full rounded-md bg-vf-card border border-white/[0.1] p-2 text-vf-sm text-vf-text placeholder:text-vf-faint focus:outline-none focus:border-vf-accent resize-none"
          />
        </div>

        {/* Creative Variables Grid */}
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label htmlFor="vf-cam-motion" className="block text-vf-2xs text-vf-muted mb-0.5">
              Movimiento cámara
            </label>
            <select
              id="vf-cam-motion"
              value={cameraMotion}
              onChange={(e) => setCameraMotion(e.target.value as VideoCameraMotion)}
              className="w-full h-7 px-1.5 rounded bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
            >
              <option value="zoom_in" className="bg-vf-panel">Zoom In lento</option>
              <option value="dolly_forward" className="bg-vf-panel">Dolly Forward</option>
              <option value="zoom_out" className="bg-vf-panel">Zoom Out</option>
              <option value="pan_right" className="bg-vf-panel">Paneo Derecha</option>
              <option value="pan_left" className="bg-vf-panel">Paneo Izquierda</option>
              <option value="orbit" className="bg-vf-panel">Órbita suave</option>
              <option value="static" className="bg-vf-panel">Estático</option>
            </select>
          </div>

          <div>
            <label htmlFor="vf-visual-mood" className="block text-vf-2xs text-vf-muted mb-0.5">
              Atmósfera / Color
            </label>
            <select
              id="vf-visual-mood"
              value={visualMood}
              onChange={(e) => setVisualMood(e.target.value as VideoVisualMood)}
              className="w-full h-7 px-1.5 rounded bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
            >
              <option value="cinematic" className="bg-vf-panel">Cinemático 35mm</option>
              <option value="neon_cyber" className="bg-vf-panel">Neón Cyber</option>
              <option value="warm_film" className="bg-vf-panel">Film Cálido</option>
              <option value="dark_moody" className="bg-vf-panel">Oscuro Tenso</option>
              <option value="clean_bright" className="bg-vf-panel">Limpio Comercial</option>
            </select>
          </div>

          <div>
            <label htmlFor="vf-video-transition" className="block text-vf-2xs text-vf-muted mb-0.5">
              Transición
            </label>
            <select
              id="vf-video-transition"
              value={transition}
              onChange={(e) => setTransition(e.target.value as VideoTransitionStyle)}
              className="w-full h-7 px-1.5 rounded bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
            >
              <option value="fade" className="bg-vf-panel">Fade suave</option>
              <option value="zoom" className="bg-vf-panel">Zoom cut</option>
              <option value="slide" className="bg-vf-panel">Slide</option>
              <option value="wipe" className="bg-vf-panel">Wipe</option>
              <option value="none" className="bg-vf-panel">Corte seco</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <div>
              <label htmlFor="vf-video-quality" className="block text-vf-2xs text-vf-muted mb-0.5">
                Calidad
              </label>
              <select
                id="vf-video-quality"
                value={quality}
                onChange={(e) => setQuality(e.target.value as VideoQualityPreset)}
                className="w-full h-7 px-1 rounded bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
              >
                <option value="high" className="bg-vf-panel">Alta</option>
                <option value="medium" className="bg-vf-panel">Media</option>
                <option value="low" className="bg-vf-panel">Borrador</option>
              </select>
            </div>
            <div>
              <label htmlFor="vf-video-fps" className="block text-vf-2xs text-vf-muted mb-0.5">
                FPS
              </label>
              <select
                id="vf-video-fps"
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
                className="w-full h-7 px-1 rounded bg-vf-card border border-white/[0.1] font-mono text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
              >
                <option value={24} className="bg-vf-panel">24</option>
                <option value={30} className="bg-vf-panel">30</option>
                <option value={60} className="bg-vf-panel">60</option>
              </select>
            </div>
          </div>
        </div>

        {selectedModel && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-vf-xs text-vf-muted">Duración del clip</span>
            <div className="flex gap-1">
              {selectedModel.supportedDurationsSec.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setVideoDurationSec(d)}
                  className={`h-7 px-2.5 rounded border font-mono text-vf-xs cursor-pointer ${
                    videoDurationSec === d
                      ? 'border-vf-accent bg-vf-accent/15 text-vf-accent'
                      : 'border-white/[0.1] bg-vf-card text-vf-subtle'
                  }`}
                >
                  {d}s
                </button>
              ))}
            </div>
          </div>
        )}

        {(selectedModel?.requiresImageUrl || selectedModel?.provider === 'apiframe' || editorMode === 'pro') && (
          <div className="space-y-1">
            <label htmlFor="vf-i2v-url" className="block text-vf-xs font-medium text-vf-subtle">
              {selectedModel?.requiresImageUrl
                ? 'URL HTTPS de imagen base (Obligatoria)'
                : 'Imagen guía HTTPS opcional (Image-to-Video)'}
            </label>
            <input
              id="vf-i2v-url"
              type="url"
              value={videoRefImageUrl}
              onChange={(e) => setVideoRefImageUrl(e.target.value)}
              placeholder="https://... (opcional para guiar encuadre)"
              className="w-full h-7 px-2 rounded-md bg-vf-card border border-white/[0.1] font-mono text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
            />
            {isImageToVideoMissingRemoteUrl && (
              <p className="text-vf-2xs text-vf-warn flex items-start gap-1">
                <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                <span>
                  Este modelo necesita una URL pública HTTPS (usa Visuales M3 / Stock primero).
                </span>
              </p>
            )}
          </div>
        )}

        {(editorMode === 'pro' || selectedModel?.provider === 'apiframe') && (
          <div>
            <label htmlFor="vf-negative-prompt" className="block text-vf-2xs text-vf-muted mb-0.5">
              Negative prompt (evitar artefactos)
            </label>
            <input
              id="vf-negative-prompt"
              type="text"
              value={negativePrompt}
              onChange={(e) => setNegativePrompt(e.target.value)}
              placeholder="blurry, watermark, distorted hands, low quality"
              className="w-full h-7 px-2 rounded bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
            />
          </div>
        )}

        <label className="flex items-center gap-2 text-vf-xs text-vf-subtle cursor-pointer select-none">
          <input
            type="checkbox"
            checked={showTextOverlay}
            onChange={(e) => setShowTextOverlay(e.target.checked)}
            className="rounded border-white/20 bg-vf-card accent-vf-accent"
          />
          <span>Incrustar texto del prompt sobre el clip</span>
        </label>

        <button
          type="button"
          disabled={
            busyAction === 'video_ai' || !videoPrompt.trim() || isImageToVideoMissingRemoteUrl
          }
          onClick={handleSubmit}
          className="w-full h-8 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:bg-white/10 disabled:text-vf-faint text-vf-on-accent text-vf-sm font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed"
        >
          <Clapperboard className="w-3.5 h-3.5" />
          {busyAction === 'video_ai'
            ? 'Enviando a Motor Video IA...'
            : 'Generar clip MP4 original'}
        </button>

        {!engineStatus.online && (
          <p className="text-vf-2xs text-vf-muted">
            Requiere Gateway local en <code className="font-mono text-vf-subtle">:8787</code> con{' '}
            {' '}
            <code className="font-mono text-vf-subtle">APIFRAME</code>,{' '}
            <code className="font-mono text-vf-subtle">REPLICATE</code>,{' '}
            <code className="font-mono text-vf-subtle">HUGGINGFACE</code> o <code className="font-mono text-vf-subtle">FFmpeg 9.1</code>.
          </p>
        )}
      </div>

      <button
        type="button"
        onClick={() => setCreateOpen(true)}
        className="w-full min-h-10 rounded-md border border-vf-accent/50 bg-vf-accent/10 text-vf-sm font-semibold text-vf-accent cursor-pointer"
      >
        Crear vídeo con IA (pantalla completa, más simple)
      </button>
      {createOpen &&
        createPortal(
          <CreateVideoPanel
            onClose={() => setCreateOpen(false)}
            initialPrompt={videoPrompt}
            initialAspect={aspect}
          />,
          document.body
        )}

      <JobsQueueList
        jobs={activeJobs}
        editorMode={editorMode}
        onApplyJobOutputToScene={onApplyJobOutputToScene}
        onCancelJob={onCancelJob}
      />
    </div>
  );
}

// VFS_HIDE_PAID_ENGINES_TAB
