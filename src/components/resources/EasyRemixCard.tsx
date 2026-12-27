import { useRef, useState } from 'react';
import { Check, Clapperboard, Loader2, Upload } from 'lucide-react';
import {
  autoHighlightRemix,
  uploadLocalMediaM3,
  type GatewayConfig,
} from '../../studio/gatewayClient.ts';
import { SourceRemixPanel } from './SourceRemixPanel.tsx';

export interface EasyRemixCardProps {
  gatewayConfig: GatewayConfig;
  platform: 'vertical' | 'horizontal';
  initialScript: string;
  objective: string;
  sourceRemixAssetId: string | null;
  useRemixClips: boolean;
  onChangeUseRemix: (value: boolean) => void;
  onPrepared: (info: {
    sourceAssetId: string;
    fileName: string;
    clipCount: number;
    sceneCount: number;
    topScore: number;
  }) => void;
  onClear: () => void;
  onApplyAdvancedOverrides: (
    overrides: Array<{ kind: 'video'; url: string } | null>,
    sceneTexts: string[],
    note: string,
  ) => void;
}

/**
 * Entrada simple de «Crear desde un vídeo» para Modo fácil:
 * subir MP4/WebM → VFS analiza escenas, silencios y ganchos automáticamente →
 * el equipo (Director y Productor) decide qué clips reales reutilizar y qué generar.
 */
export function EasyRemixCard({
  gatewayConfig,
  platform,
  initialScript,
  objective,
  sourceRemixAssetId,
  useRemixClips,
  onChangeUseRemix,
  onPrepared,
  onClear,
  onApplyAdvancedOverrides,
}: EasyRemixCardProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{
    fileName: string;
    clipCount: number;
    sceneCount: number;
    topScore: number;
  } | null>(null);

  async function handlePick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setError(null);
    setBusy(true);
    try {
      setStatus('Subiendo tu vídeo al Gateway…');
      const asset = await uploadLocalMediaM3(gatewayConfig, file);
      if (asset.kind !== 'video') {
        throw new Error('Selecciona un archivo de vídeo MP4 o WebM.');
      }
      setStatus('Analizando escenas, silencios y preparando los mejores fragmentos…');
      const res = await autoHighlightRemix(gatewayConfig, asset.id, {
        count: 3,
        reframe: platform === 'vertical' ? '9:16_blur' : '16:9_blur',
        normalizeAudio: true,
        snapToSilence: true,
        speed: 1,
        includeAudio: true,
      });
      const topScore = res.analysis.scenes.reduce(
        (acc, s) => Math.max(acc, s.highlightScore || 0),
        0,
      );
      const info = {
        fileName: asset.title,
        clipCount: res.clips.length,
        sceneCount: res.analysis.scenes.length,
        topScore,
      };
      setSummary(info);
      setStatus(null);
      onPrepared({ sourceAssetId: asset.id, ...info });
    } catch (err) {
      setStatus(null);
      setError(err instanceof Error ? err.message : 'No se pudo preparar el vídeo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-white/15 bg-vf-card p-4">
      <input
        ref={inputRef}
        type="file"
        accept="video/mp4,video/webm"
        onChange={handlePick}
        className="hidden"
      />

      {!sourceRemixAssetId ? (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className="w-full py-6 px-4 rounded-xl border border-dashed border-white/25 hover:border-vf-accent/70 bg-black/20 flex flex-col items-center gap-2 text-center cursor-pointer disabled:opacity-60 transition-colors"
        >
          {busy ? (
            <Loader2 className="w-6 h-6 animate-spin text-vf-accent" aria-hidden />
          ) : (
            <Upload className="w-6 h-6 text-vf-accent" aria-hidden />
          )}
          <span className="text-sm font-medium text-vf-text">
            {busy ? status || 'Preparando tu vídeo…' : 'Sube tu vídeo MP4 o WebM'}
          </span>
          <span className="text-xs text-vf-muted">
            VFS detecta escenas y mejores momentos en formato {platform === 'vertical' ? 'vertical (9:16)' : 'horizontal (16:9)'}.
          </span>
        </button>
      ) : (
        <div className="space-y-2.5 rounded-lg border border-vf-ok/35 bg-vf-ok/10 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <Check className="w-4 h-4 text-vf-ok shrink-0 mt-0.5" aria-hidden />
              <div className="min-w-0">
                <p className="text-sm font-medium text-vf-text truncate">
                  {summary?.fileName || sourceRemixAssetId}
                </p>
                <p className="text-xs text-vf-subtle">
                  {summary
                    ? `${summary.sceneCount} escenas analizadas · ${summary.clipCount} fragmentos listos (mejor gancho ${summary.topScore}/100).`
                    : 'Vídeo analizado y disponible para el equipo.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setSummary(null);
                onClear();
              }}
              className="text-xs underline text-vf-muted hover:text-vf-text shrink-0 cursor-pointer"
            >
              Quitar
            </button>
          </div>
          <label className="flex items-start gap-2 text-xs text-vf-text cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={useRemixClips}
              onChange={(e) => onChangeUseRemix(e.target.checked)}
              className="mt-0.5 accent-vf-accent"
            />
            <span>
              Dejar que el equipo (Director y Productor) decida en qué escenas reutilizar estos clips reales y en cuáles generar o buscar material nuevo.
            </span>
          </label>
          <p className="text-[11px] text-vf-muted flex items-center gap-1.5">
            <Clapperboard className="w-3.5 h-3.5 text-vf-accent shrink-0" aria-hidden />
            Ahora escribe tu texto o idea abajo (o cambia a «Tengo el texto») y pulsa «Crear mi vídeo».
          </p>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs rounded-lg border border-vf-danger/30 bg-vf-danger/15 text-vf-danger px-3 py-2">
          {error}
        </p>
      )}

      <details className="text-xs text-vf-muted">
        <summary className="cursor-pointer hover:text-vf-text py-1">
          Ajustes avanzados de Remix (recortes manuales, lotes, transcripción)
        </summary>
        <div className="mt-2">
          <SourceRemixPanel
            gatewayConfig={gatewayConfig}
            compact
            initialScript={initialScript}
            objective={objective}
            onApplySceneOverrides={(overrides, sceneTexts, _clips, match) => {
              const reused = overrides.filter(Boolean).length;
              onApplyAdvancedOverrides(
                overrides,
                sceneTexts,
                `Video Remix activo: ${reused} de ${sceneTexts.length} escenas usan tus clips reales (${match.source === 'ai' ? 'IA Director' : 'reglas'}).`,
              );
            }}
          />
        </div>
      </details>
    </div>
  );
}
