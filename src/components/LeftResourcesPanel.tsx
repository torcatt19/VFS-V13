import { useEffect, useRef, useState } from 'react';
import {
  Clapperboard,
  Image as ImageIcon,
  Music,
  Search,
  Sparkles,
  Sticker,
  Upload,
  Wand2,
} from 'lucide-react';
import { estimateClientActionCost, formatUsd } from '../studio/costEstimator.ts';
import type {
  GatewayConfig,
  LiveProviderValidationResponse,
} from '../studio/gatewayClient.ts';
import {
  CATEGORY_PRESETS,
  CURATED_OVERLAY_PRESETS,
  CURATED_SFX_LIBRARY,
  STUDIO_LOCAL_MEDIA_LIBRARY,
  STYLE_ANCHOR_PRESETS,
} from '../studio/presets.ts';
import type {
  ActiveStudioJob,
  CategoryId,
  EditorMode,
  EngineStatusMap,
  MediaAsset,
  MediaTabId,
  SceneOverlay,
  StudioProject,
  StudioScene,
  VideoGenerationParams,
  VideoModelSpec,
} from '../studio/types.ts';
import { buildSmartStockQuery } from '../studio/validators.ts';
import { GatewayStatusDrawer } from './resources/GatewayStatusDrawer.tsx';
import { VideoAiTab } from './resources/VideoAiTab.tsx';
import { SourceRemixPanel } from './resources/SourceRemixPanel.tsx';

interface LeftResourcesPanelProps {
  project: StudioProject;
  editorMode: EditorMode;
  activeScene: StudioScene | null;
  activeTab: MediaTabId;
  onTabChange: (tab: MediaTabId) => void;
  onCategorySelect: (categoryId: CategoryId) => void;
  onStyleAnchorChange: (styleAnchorId: string) => void;
  onApplyMediaToActiveScene: (asset: MediaAsset) => void;
  onApplyOverlayToActiveScene: (overlay: SceneOverlay | null) => void;
  onApplySfxToActiveScene: (sfxTag: string) => void;
  onApplyMusicTrack: (title: string, url: string) => void;
  onGenerateAiVideo: (params: VideoGenerationParams) => Promise<void>;
  onGenerateFalVisual: (prompt: string) => Promise<void>;
  onSearchStockM3: (
    query: string,
    kind: 'image' | 'video' | 'gif' | 'audio'
  ) => Promise<MediaAsset[]>;
  onUploadFile: (file: File) => Promise<void>;
  videoModels: VideoModelSpec[];
  activeJobs: ActiveStudioJob[];
  onCancelJob: (jobId: string) => Promise<void>;
  onApplyJobOutputToScene: (job: ActiveStudioJob) => void;
  stockQueryOverride?: string;
  busyAction: string | null;
  gatewayConfig: GatewayConfig;
  engineStatus: EngineStatusMap;
  providerCheck: LiveProviderValidationResponse | null;
  checkingProviders: boolean;
  onSaveGatewayConfig: (cfg: GatewayConfig) => void;
  onRefreshHealth: () => void;
  onValidateProvidersLive: () => Promise<void>;
}

const TABS: Array<{ id: MediaTabId; label: string; icon: typeof Sparkles }> = [
  { id: 'video_ai', label: 'Video IA', icon: Clapperboard },
  { id: 'ai_fal', label: 'Visuales', icon: Sparkles },
  { id: 'stock_m3', label: 'Stock', icon: ImageIcon },
  { id: 'gifs_giphy', label: 'GIFs', icon: Sticker },
  { id: 'audio_sfx', label: 'Audio', icon: Music },
  { id: 'upload_local', label: 'Subir', icon: Upload },
];

export function LeftResourcesPanel({
  project,
  editorMode,
  activeScene,
  activeTab,
  onTabChange,
  onCategorySelect,
  onStyleAnchorChange,
  onApplyMediaToActiveScene,
  onApplyOverlayToActiveScene,
  onApplySfxToActiveScene,
  onApplyMusicTrack,
  onGenerateAiVideo,
  onGenerateFalVisual,
  onSearchStockM3,
  onUploadFile,
  videoModels,
  activeJobs,
  onCancelJob,
  onApplyJobOutputToScene,
  stockQueryOverride,
  busyAction,
  gatewayConfig,
  engineStatus,
  providerCheck,
  checkingProviders,
  onSaveGatewayConfig,
  onRefreshHealth,
  onValidateProvidersLive,
}: LeftResourcesPanelProps) {
  const [falPrompt, setFalPrompt] = useState(
    activeScene?.visualPrompt || 'tokio noche lluvia neon'
  );
  const [stockQuery, setStockQuery] = useState(
    activeScene?.smartStockQuery || activeScene?.visualPrompt || 'estudio creador edicion'
  );
  const [stockKind, setStockKind] = useState<'image' | 'video'>('video');
  const [stockResults, setStockResults] = useState<MediaAsset[]>(STUDIO_LOCAL_MEDIA_LIBRARY);
  const [gifQuery, setGifQuery] = useState('reaction wow');
  const [gifResults, setGifResults] = useState<MediaAsset[]>([]);
  const [uploadedAssets, setUploadedAssets] = useState<MediaAsset[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [showRemix, setShowRemix] = useState(false);

  useEffect(() => {
    if (!activeScene) return;
    setFalPrompt(activeScene.visualPrompt);
    setStockQuery(activeScene.smartStockQuery || activeScene.visualPrompt);
  }, [activeScene?.id]);

  useEffect(() => {
    if (!stockQueryOverride) return;
    setStockQuery(stockQueryOverride);
    void onSearchStockM3(stockQueryOverride, stockKind).then((items) => {
      if (items.length > 0) setStockResults(items);
    });
  }, [stockQueryOverride]);

  const smartEnglishQuery = buildSmartStockQuery(stockQuery);
  const autoVisualCost = estimateClientActionCost({ action: 'image_generation' });

  async function handleStockSearch(e: React.FormEvent) {
    e.preventDefault();
    const items = await onSearchStockM3(stockQuery, stockKind);
    if (items.length > 0) setStockResults(items);
  }

  async function handleGifSearch(e: React.FormEvent) {
    e.preventDefault();
    const items = await onSearchStockM3(gifQuery, 'gif');
    setGifResults(items);
  }

  async function handleLocalFilePick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    await onUploadFile(file);
    const localUrl = URL.createObjectURL(file);
    const kind = file.type.startsWith('video/')
      ? 'video'
      : file.type.startsWith('audio/')
        ? 'audio'
        : 'image';
    setUploadedAssets((prev) => [
      {
        id: `local-${Date.now()}`,
        kind,
        title: file.name,
        url: localUrl,
        previewUrl: localUrl,
        source: 'Archivo local',
      },
      ...prev,
    ]);
    e.target.value = '';
  }

  return (
    <aside className="w-[270px] xl:w-[316px] shrink-0 bg-vf-panel border-r border-white/[0.08] flex flex-col min-h-0">
      {/* Category & Fixed Style Anchor Selectors */}
      <div className="p-3 border-b border-white/[0.08] space-y-2 shrink-0">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="vf-category" className="block text-vf-xs font-medium text-vf-muted mb-1">
              Categoría (8 listas)
            </label>
            <select
              id="vf-category"
              value={project.category}
              onChange={(e) => onCategorySelect(e.target.value as CategoryId)}
              className="w-full h-8 px-1.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
            >
              {CATEGORY_PRESETS.map((cat) => (
                <option key={cat.id} value={cat.id} className="bg-vf-panel">
                  {cat.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="vf-style-anchor" className="block text-vf-xs font-medium text-vf-muted mb-1">
              Estilo visual fijo
            </label>
            <select
              id="vf-style-anchor"
              value={project.styleAnchorId}
              onChange={(e) => onStyleAnchorChange(e.target.value)}
              className="w-full h-8 px-1.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
            >
              {STYLE_ANCHOR_PRESETS.map((st) => (
                <option key={st.id} value={st.id} className="bg-vf-panel">
                  {st.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* 6 Media Source Tabs */}
      <div
        role="tablist"
        aria-label="Fuentes de medios"
        className="grid grid-cols-6 border-b border-white/[0.08] shrink-0"
      >
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => onTabChange(tab.id)}
              className={`py-2 px-0.5 flex flex-col items-center gap-1 text-vf-2xs font-semibold border-b-2 transition-colors cursor-pointer ${
                isActive
                  ? 'border-vf-accent text-vf-accent bg-white/[0.02]'
                  : 'border-transparent text-vf-muted hover:text-vf-text'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span className="truncate max-w-full">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Scrollable Media Tab Content */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3 min-h-0">
        {activeTab === 'video_ai' && (
          <VideoAiTab
            aspect={project.aspect}
            subtitleStyle={project.subtitleStyle}
            editorMode={editorMode}
            activeScene={activeScene}
            videoModels={videoModels}
            activeJobs={activeJobs}
            busyAction={busyAction}
            engineStatus={engineStatus}
            onGenerateAiVideo={onGenerateAiVideo}
            onCancelJob={onCancelJob}
            onApplyJobOutputToScene={onApplyJobOutputToScene}
          />
        )}

        {activeTab === 'ai_fal' && (
          <div className="space-y-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="vf-fal-prompt" className="text-vf-xs font-medium text-vf-subtle">
                  Auto-visual HD M3 (Pexels · Pixabay · Unsplash)
                </label>
                <span className="font-mono text-vf-2xs text-vf-ok">
                  {formatUsd(autoVisualCost.estimatedUsd)}
                </span>
              </div>
              <textarea
                id="vf-fal-prompt"
                rows={2}
                value={falPrompt}
                onChange={(e) => setFalPrompt(e.target.value)}
                placeholder="Ej: Callejón lluvioso en Tokio con luces neón..."
                className="w-full rounded-md bg-vf-card border border-white/[0.1] p-2 text-vf-sm text-vf-text placeholder:text-vf-faint focus:outline-none focus:border-vf-accent resize-none"
              />
              <button
                type="button"
                disabled={busyAction === 'fal'}
                onClick={() => onGenerateFalVisual(falPrompt)}
                className="mt-2 w-full h-8 rounded-md bg-vf-accent hover:bg-vf-accent-strong disabled:opacity-50 text-vf-on-accent text-vf-sm font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Wand2 className="w-3.5 h-3.5" />
                {busyAction === 'fal' ? 'Buscando visual en M3...' : 'Buscar y aplicar visual M3'}
              </button>
            </div>

            <div className="pt-1">
              <div className="flex items-center justify-between mb-2">
                <span className="text-vf-xs font-semibold uppercase tracking-wider text-vf-muted">
                  Visuales listos del estudio
                </span>
                <span className="text-vf-xs text-vf-faint">Clic = aplicar</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {STUDIO_LOCAL_MEDIA_LIBRARY.map((asset) => {
                  const selected = activeScene?.mediaUrl === asset.url;
                  return (
                    <button
                      key={asset.id}
                      type="button"
                      onClick={() => onApplyMediaToActiveScene(asset)}
                      className={`group text-left rounded-md overflow-hidden border transition-colors cursor-pointer ${
                        selected
                          ? 'border-vf-accent bg-vf-accent/10'
                          : 'border-white/[0.08] bg-vf-card hover:border-white/25'
                      }`}
                    >
                      <div className="aspect-[4/3] w-full overflow-hidden bg-black">
                        <img
                          src={asset.previewUrl}
                          alt={asset.title}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      </div>
                      <div className="p-1.5">
                        <p className="text-vf-xs font-medium text-vf-text truncate">{asset.title}</p>
                        <p className="text-vf-2xs text-vf-faint truncate">{asset.source}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'stock_m3' && (
          <div className="space-y-3">
            <form onSubmit={handleStockSearch} className="space-y-2">
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={stockQuery}
                  onChange={(e) => setStockQuery(e.target.value)}
                  placeholder="Ej: tokio noche neon..."
                  aria-label="Buscar en stock M3"
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent"
                />
                <button
                  type="submit"
                  disabled={busyAction === 'stock'}
                  aria-label="Ejecutar búsqueda de stock"
                  className="h-8 px-2.5 rounded-md bg-vf-raised hover:bg-vf-raised border border-white/[0.1] text-vf-text cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center justify-between text-vf-xs">
                <span className="text-vf-muted truncate">
                  M3: <code className="font-mono text-vf-accent">{smartEnglishQuery}</code>
                </span>
                <div className="flex gap-1 shrink-0">
                  {(['image', 'video'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setStockKind(k)}
                      className={`px-1.5 py-0.5 rounded text-vf-2xs font-semibold cursor-pointer ${
                        stockKind === k
                          ? 'bg-vf-accent/15 text-vf-accent'
                          : 'text-vf-muted hover:text-vf-text'
                      }`}
                    >
                      {k === 'image' ? 'Fotos' : 'Clips'}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-vf-2xs text-vf-faint">
                Fuentes activas: Pexels · Pixabay · Coverr · Unsplash
              </p>
            </form>

            <div className="grid grid-cols-2 gap-2">
              {stockResults.map((asset) => (
                <button
                  key={asset.id}
                  type="button"
                  onClick={() => onApplyMediaToActiveScene(asset)}
                  className="text-left rounded-md overflow-hidden border border-white/[0.08] bg-vf-card hover:border-vf-accent/70 transition-colors cursor-pointer"
                >
                  <div className="aspect-[4/3] w-full overflow-hidden bg-black">
                    <img
                      src={asset.previewUrl}
                      alt={asset.title}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="p-1.5">
                    <p className="text-vf-xs font-medium text-vf-text truncate">{asset.title}</p>
                    <p className="text-vf-2xs text-vf-faint truncate">{asset.source}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'gifs_giphy' && (
          <div className="space-y-3">
            <form onSubmit={handleGifSearch} className="flex gap-1.5">
              <input
                type="text"
                value={gifQuery}
                onChange={(e) => setGifQuery(e.target.value)}
                placeholder="Buscar meme o GIF en GIPHY..."
                aria-label="Buscar GIF en GIPHY"
                className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-vf-card border border-white/[0.1] text-vf-sm text-vf-text focus:outline-none focus:border-vf-accent"
              />
              <button
                type="submit"
                disabled={busyAction === 'stock'}
                className="h-8 px-2.5 rounded-md bg-vf-raised hover:bg-vf-raised border border-white/[0.1] text-vf-sm text-vf-text cursor-pointer"
              >
                <Search className="w-3.5 h-3.5" />
              </button>
            </form>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-vf-xs font-semibold uppercase tracking-wider text-vf-muted">
                  Overlays rápidos de creador
                </span>
                {activeScene?.overlay && (
                  <button
                    type="button"
                    onClick={() => onApplyOverlayToActiveScene(null)}
                    className="text-vf-xs text-vf-danger hover:text-vf-danger cursor-pointer"
                  >
                    Quitar
                  </button>
                )}
              </div>
              {CURATED_OVERLAY_PRESETS.map((ov) => {
                const isApplied = activeScene?.overlay?.id === ov.id;
                return (
                  <button
                    key={ov.id}
                    type="button"
                    onClick={() =>
                      onApplyOverlayToActiveScene({
                        id: ov.id,
                        label: ov.label,
                        url: ov.badgeText,
                        position: ov.position,
                        startOffsetSec: 0.2,
                        durationSec: 2.5,
                      })
                    }
                    className={`w-full px-2.5 py-2 rounded-md border text-left flex items-center justify-between text-vf-sm transition-colors cursor-pointer ${
                      isApplied
                        ? 'border-vf-accent bg-vf-accent/10 text-white'
                        : 'border-white/[0.08] bg-vf-card text-vf-subtle hover:border-white/20'
                    }`}
                  >
                    <span className="truncate font-medium">{ov.label}</span>
                    <span className="font-mono text-vf-2xs text-vf-accent shrink-0 ml-2">
                      {ov.badgeText}
                    </span>
                  </button>
                );
              })}
            </div>

            {gifResults.length > 0 && (
              <div className="grid grid-cols-2 gap-2 pt-1">
                {gifResults.map((gif) => (
                  <button
                    key={gif.id}
                    type="button"
                    onClick={() =>
                      onApplyOverlayToActiveScene({
                        id: gif.id,
                        label: gif.title,
                        url: gif.url,
                        position: 'top_right',
                        startOffsetSec: 0.2,
                        durationSec: 2.5,
                      })
                    }
                    className="rounded-md overflow-hidden border border-white/[0.08] bg-black hover:border-vf-accent cursor-pointer"
                  >
                    <img src={gif.previewUrl} alt={gif.title} className="w-full h-20 object-cover" />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'audio_sfx' && (
          <div className="space-y-3">
            <div>
              <span className="block text-vf-xs font-semibold uppercase tracking-wider text-vf-muted mb-2">
                SFX de impacto y cortes (mezcla FFmpeg)
              </span>
              <div className="space-y-1.5">
                {CURATED_SFX_LIBRARY.filter((a) => a.url.startsWith('sfx://')).map((sfx) => {
                  const tag = sfx.url.replace('sfx://', '');
                  const active = activeScene?.sfxTag === tag;
                  return (
                    <button
                      key={sfx.id}
                      type="button"
                      onClick={() => onApplySfxToActiveScene(tag)}
                      className={`w-full px-2.5 py-2 rounded-md border text-left flex items-center justify-between text-vf-sm cursor-pointer transition-colors ${
                        active
                          ? 'border-vf-accent bg-vf-accent/10 text-white'
                          : 'border-white/[0.08] bg-vf-card text-vf-subtle hover:border-white/20'
                      }`}
                    >
                      <span className="truncate">{sfx.title}</span>
                      <span className="font-mono text-vf-2xs text-vf-muted tabular-nums">
                        {sfx.durationSec}s
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <span className="block text-vf-xs font-semibold uppercase tracking-wider text-vf-muted mb-2">
                Música de fondo (auto-ducking)
              </span>
              {CURATED_SFX_LIBRARY.filter((a) => a.url.startsWith('music://')).map((track) => {
                const active = project.audio.musicTrackUrl === track.url;
                return (
                  <button
                    key={track.id}
                    type="button"
                    onClick={() => onApplyMusicTrack(track.title, track.url)}
                    className={`w-full px-2.5 py-2 rounded-md border text-left flex items-center justify-between text-vf-sm cursor-pointer ${
                      active
                        ? 'border-vf-accent bg-vf-accent/10 text-white'
                        : 'border-white/[0.08] bg-vf-card text-vf-subtle hover:border-white/20'
                    }`}
                  >
                    <span className="truncate">{track.title}</span>
                    <span className="font-mono text-vf-2xs text-vf-accent">Activa</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'upload_local' && (
          <div className="space-y-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/*,audio/*"
              onChange={handleLocalFilePick}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full py-6 px-3 rounded-md border border-dashed border-white/20 hover:border-vf-accent/70 bg-vf-card flex flex-col items-center gap-2 text-center transition-colors cursor-pointer"
            >
              <Upload className="w-5 h-5 text-vf-accent" />
              <span className="text-vf-sm font-semibold text-vf-text">
                Subir imagen, clip MP4 o audio
              </span>
              <span className="text-vf-xs text-vf-muted">
                Se asigna directo a la escena activa
              </span>
            </button>

            <button
              type="button"
              onClick={() => setShowRemix((v) => !v)}
              className="w-full px-3 py-2 rounded-md border border-vf-accent/50 bg-vf-card hover:bg-vf-accent/10 text-vf-sm font-medium text-vf-accent cursor-pointer transition-colors"
            >
              {showRemix ? 'Ocultar Video Remix' : 'Analizar y recortar vídeo (Remix)'}
            </button>

            {showRemix && (
              <SourceRemixPanel
                gatewayConfig={gatewayConfig}
                objective={project.title || ''}
                onApplyClipToScene={onApplyMediaToActiveScene}
              />
            )}

            {uploadedAssets.length > 0 && (
              <div className="space-y-1.5">
                <span className="block text-vf-xs font-semibold uppercase tracking-wider text-vf-muted">
                  Tus archivos ({uploadedAssets.length})
                </span>
                {uploadedAssets.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onApplyMediaToActiveScene(item)}
                    className="w-full px-2.5 py-2 rounded-md border border-white/[0.08] bg-vf-card hover:border-vf-accent/70 flex items-center justify-between text-vf-sm text-vf-text cursor-pointer"
                  >
                    <span className="truncate">{item.title}</span>
                    <span className="text-vf-2xs uppercase text-vf-accent ml-2">{item.kind}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <GatewayStatusDrawer
        gatewayConfig={gatewayConfig}
        engineStatus={engineStatus}
        providerCheck={providerCheck}
        checkingProviders={checkingProviders}
        onSaveGatewayConfig={onSaveGatewayConfig}
        onRefreshHealth={onRefreshHealth}
        onValidateProvidersLive={onValidateProvidersLive}
      />
    </aside>
  );
}
