import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { EngineStatusMap } from '../studio/types.ts';

interface PopupPreviewModalProps {
  open: boolean;
  engineStatus: EngineStatusMap;
  onClose: () => void;
  onRadarCapturedFromPopup: (url: string) => void;
}

export function PopupPreviewModal({
  open,
  engineStatus,
  onClose,
  onRadarCapturedFromPopup,
}: PopupPreviewModalProps) {
  const [srcDoc, setSrcDoc] = useState<string>('');

  useEffect(() => {
    if (!open) return;

    function handleMessage(ev: MessageEvent) {
      if (ev.data && ev.data.type === 'VF_POPUP_OPEN_STUDIO') {
        if (ev.data.radarUrl) {
          onRadarCapturedFromPopup(String(ev.data.radarUrl));
        }
        onClose();
      }
    }

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [open, onClose, onRadarCapturedFromPopup]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function buildPreviewHtml() {
      try {
        const [htmlRes, jsRes] = await Promise.all([
          fetch('/viral-factory-extension/popup.html'),
          fetch('/viral-factory-extension/popup.js'),
        ]);
        const rawHtml = (await htmlRes.text()).replace(
          /<script[^>]*\/@vite\/client[^>]*><\/script>/gi,
          ''
        );
        const rawJs = await jsRes.text();

        const shimScript = `<script>
          window.chrome = {
            tabs: {
              query: function() {
                return Promise.resolve([
                  {
                    id: 1,
                    url: 'https://www.youtube.com/watch?v=demo_retention_24m',
                    title: 'Anatomía de retención en 3 segundos (24:25) - YouTube'
                  }
                ]);
              }
            },
            runtime: {
              lastError: null,
              sendMessage: function(msg, cb) {
                var mockStatus = {
                  connected: true,
                  engines: {
                    ingest: { enabled: true, status: 'online' },
                    ai: { enabled: true, status: 'online' },
                    media: { enabled: true, status: 'online' },
                    render: { enabled: true, status: 'online' }
                  }
                };
                var mockConfig = {
                  baseUrl: 'http://127.0.0.1:8787',
                  studioWebUrl: window.location.origin || 'http://localhost:3000',
                  hasLicenseToken: true,
                  tokenHint: 'Ant.••••98'
                };
                if (msg && (msg.type === 'VF_GATEWAY_GET_CONFIG' || msg.type === 'VF_GATEWAY_SET_CONFIG')) {
                  cb({ ok: true, config: mockConfig, status: mockStatus });
                  return;
                }
                if (msg && msg.type === 'VF_GATEWAY_HEALTH') {
                  cb({ ok: true, status: mockStatus });
                  return;
                }
                if (msg && msg.type === 'VF_OPEN_WEB_STUDIO') {
                  window.parent.postMessage({ type: 'VF_POPUP_OPEN_STUDIO', radarUrl: msg.radarUrl || '' }, '*');
                  cb({ ok: true });
                  return;
                }
                cb({ ok: true });
              }
            }
          };
        </script>`;

        const inlined = rawHtml.replace(
          /<script\s+src="popup\.js"><\/script>/i,
          `${shimScript}<script>${rawJs.replace(/<\/script>/gi, '<\\/script>')}</script>`
        );
        if (!cancelled) setSrcDoc(inlined);
      } catch {
        if (!cancelled) setSrcDoc('');
      }
    }

    void buildPreviewHtml();
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Vista previa del Popup Chrome MV3"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[440px] rounded-xl bg-vf-panel border border-white/[0.12] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
          <div>
            <h3 className="text-vf-base font-bold text-white">Popup Extensión Chrome MV3</h3>
            <p className="text-vf-xs text-vf-muted">
              Minimalista: Radar rápido · Estado M1–M4 · Abrir Studio ({engineStatus.online ? 'Gateway :8787 activo' : 'Vista previa interactiva'})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar vista previa del popup"
            className="p-1.5 rounded-md hover:bg-white/[0.08] text-vf-muted hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 flex justify-center bg-vf-bg">
          {srcDoc ? (
            <iframe
              title="Viral Factory Chrome Extension Popup"
              srcDoc={srcDoc}
              sandbox="allow-scripts"
              className="w-[376px] h-[510px] rounded-lg border border-white/[0.1] bg-vf-bg"
            />
          ) : (
            <div className="w-[376px] h-[510px] rounded-lg border border-white/[0.1] bg-vf-bg flex items-center justify-center text-vf-sm text-vf-muted">
              Cargando popup minimalista...
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
