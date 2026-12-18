import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { SceneEditor } from './SceneEditor.tsx';
import { GenerativePanel } from './GenerativePanel.tsx';
import type { GatewayConfig } from '../studio/gatewayClient.ts';
import type { PlanScene } from '../studio/enginesClient.ts';
import { sceneWarnings, type SceneEdit } from '../studio/createVideoView.ts';
import { chip } from '../ui/styles.ts';

interface Props {
  scenes: PlanScene[];
  edits: SceneEdit[];
  onEdits: (next: SceneEdit[]) => void;
  script: string;
  aspect: '9:16' | '16:9';
  mood: string;
  disabled: boolean;
  aiAvailable: boolean;
  aiImageAvailable?: boolean;
  stickmanAvailable?: boolean;
  getConfig: () => GatewayConfig;
  /** La subida de un archivo a una escena está en curso (Modo IA bloquea «Crear» mientras tanto). */
  onUploadingChange?: (uploading: boolean) => void;
  /** «Otra toma» por escena (0 = la mejor). Si no se pasan, no se muestra. */
  variants?: number[];
  onBumpVariant?: (scene: number) => void;
  /** El paquete generativo (Kaggle) es del Modo IA; el modo fácil lo oculta. */
  showGenerative?: boolean;
  /** Escenas que rellenó el Director IA y la persona aún no cambió. */
  suggested?: boolean[];
}

/**
 * Lista de escenas con su fuente (subir, stock, IA…), avisos y, opcionalmente, «otra toma» y el paquete generativo.
 * Lo comparten Modo IA y Modo fácil: construye sus ajustes con buildSceneMedia / buildSceneOverrides (createVideoView).
 */
export function ScenePlanEditor({ scenes, edits, onEdits, script, aspect, mood, disabled, aiAvailable, aiImageAvailable = false, stickmanAvailable = false, getConfig, onUploadingChange, variants, onBumpVariant, showGenerative = true, suggested }: Props) {
  const [uploading, setUploading] = useState(false);
  const warnings = sceneWarnings(edits, aiAvailable, aiImageAvailable);
  return (
    <>
      <SceneEditor scenes={scenes} edits={edits} onChange={onEdits} disabled={disabled} aiAvailable={aiAvailable} aiImageAvailable={aiImageAvailable} stickmanAvailable={stickmanAvailable} getConfig={getConfig} onUploadingChange={(u) => { setUploading(u); onUploadingChange?.(u); }} />
      {suggested?.some(Boolean) && (
        <ul className="text-xs text-vf-accent space-y-0.5" aria-label="Sugerencias del Director IA">
          {suggested.map((s, i) => (s ? <li key={i}>Escena {i + 1}: sugerido por el Director IA</li> : null))}
        </ul>
      )}
      {onBumpVariant && (
        <div className="space-y-1" aria-label="Otra toma por escena">
          <p className="text-xs text-vf-muted">¿No te convence el vídeo de una escena? Pide otra toma: se busca una opción distinta.</p>
          <div className="flex flex-wrap gap-2">
            {scenes.map((sc, i) => (
              <button key={sc.index} type="button" disabled={disabled} className={chip(Boolean(variants?.[i]), disabled)} onClick={() => onBumpVariant(i)}>
                <RefreshCw className="w-4 h-4 inline mr-1 -mt-0.5" aria-hidden />Otra toma · escena {i + 1}{variants?.[i] ? ` ×${variants[i]}` : ''}
              </button>
            ))}
          </div>
        </div>
      )}
      {warnings.map((w) => <p key={w} className="text-xs text-vf-warn">{w}</p>)}
      {showGenerative && scenes.length > 0 && (
        <GenerativePanel script={script} aspect={aspect} mood={mood} sceneCount={scenes.length} edits={edits} onEdits={onEdits} disabled={disabled || uploading} getConfig={getConfig} />
      )}
    </>
  );
}
