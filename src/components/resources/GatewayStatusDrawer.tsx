import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Server,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_DEV_TOKEN,
  DEFAULT_GATEWAY_URL,
  type GatewayConfig,
  type LiveProviderValidationResponse,
} from '../../studio/gatewayClient.ts';
import type { EngineStatusMap } from '../../studio/types.ts';
import { InventoryPanel } from './InventoryPanel.tsx';

interface GatewayStatusDrawerProps {
  gatewayConfig: GatewayConfig;
  engineStatus: EngineStatusMap;
  providerCheck: LiveProviderValidationResponse | null;
  checkingProviders: boolean;
  onSaveGatewayConfig: (cfg: GatewayConfig) => void;
  onRefreshHealth: () => void;
  onValidateProvidersLive: () => Promise<void>;
}

export function GatewayStatusDrawer({
  gatewayConfig,
  engineStatus,
  providerCheck,
  checkingProviders,
  onSaveGatewayConfig,
  onRefreshHealth,
  onValidateProvidersLive,
}: GatewayStatusDrawerProps) {
  const [open, setOpen] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [gwUrlDraft, setGwUrlDraft] = useState(gatewayConfig.baseUrl);
  const [gwTokenDraft, setGwTokenDraft] = useState(gatewayConfig.token);

  useEffect(() => {
    setGwUrlDraft(gatewayConfig.baseUrl);
    setGwTokenDraft(gatewayConfig.token);
  }, [gatewayConfig.baseUrl, gatewayConfig.token]);

  const isAuthError = engineStatus.online && engineStatus.authOk === false;
  const isFullyReady = engineStatus.online && engineStatus.authOk !== false;

  const statusDotClass = isFullyReady
    ? 'bg-vf-ok'
    : isAuthError
      ? 'bg-vf-warn'
      : 'bg-vf-danger';

  const statusPillText = isFullyReady
    ? `v${engineStatus.contractVersion || '2.1'} OK`
    : isAuthError
      ? 'Key 401'
      : 'Offline';

  function handleConnectClick() {
    onSaveGatewayConfig({
      baseUrl: gwUrlDraft.trim() || DEFAULT_GATEWAY_URL,
      token: gwTokenDraft.trim(),
    });
  }

  // Restaura solo la dirección local. El token NO tiene valor por defecto (el antiguo quedó expuesto): se conserva el escrito.
  function handleRestoreLocalDefaults() {
    setGwUrlDraft(DEFAULT_GATEWAY_URL);
    onSaveGatewayConfig({
      baseUrl: DEFAULT_GATEWAY_URL,
      token: gwTokenDraft.trim() || DEFAULT_DEV_TOKEN,
    });
  }

  return (
    <div className="border-t border-white/[0.08] bg-vf-panel shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid="vf-gateway-drawer-toggle"
        className="w-full px-3 py-2 flex items-center justify-between text-vf-xs text-vf-subtle hover:text-white cursor-pointer"
      >
        <span className="flex items-center gap-2">
          <Server className="w-3.5 h-3.5 text-vf-muted" />
          <span className="font-medium">Gateway local :8787</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className={`w-1.5 h-1.5 rounded-full ${statusDotClass}`} />
          <span
            className={`text-vf-2xs font-mono ${
              isFullyReady
                ? 'text-vf-ok'
                : isAuthError
                  ? 'text-vf-warn'
                  : 'text-vf-danger'
            }`}
          >
            {statusPillText}
          </span>
          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </span>
      </button>

      {open && (
        <div className="px-3 pb-3 pt-1.5 space-y-2 border-t border-white/[0.06]">
          <div className="grid grid-cols-4 gap-1 text-center font-mono text-vf-2xs">
            {[
              { key: 'M1', ok: engineStatus.m1.ok },
              { key: 'M2', ok: engineStatus.m2.ok },
              { key: 'M3', ok: engineStatus.m3.ok },
              { key: 'M4', ok: engineStatus.m4.ok },
            ].map((m) => (
              <div
                key={m.key}
                className={`py-1 rounded border ${
                  m.ok
                    ? 'border-vf-ok/30 bg-vf-ok/10 text-vf-ok'
                    : 'border-white/[0.08] bg-vf-card text-vf-faint'
                }`}
              >
                {m.key}
              </div>
            ))}
          </div>

          {isFullyReady && (
            <div className="px-2 py-1.5 rounded bg-vf-ok/10 border border-vf-ok/25 space-y-0.5">
              <p className="font-mono text-vf-2xs text-vf-ok leading-snug">
                Conectado{engineStatus.plan ? ` · Plan ${engineStatus.plan.toUpperCase()}` : ''}
                {typeof engineStatus.creditsRemaining === 'number'
                  ? ` · ${engineStatus.creditsRemaining} cr`
                  : ''}
              </p>
              <p className="font-mono text-vf-2xs text-vf-muted leading-snug">
                Video IA:{' '}
                {engineStatus.m4.activeVideoProviders?.length
                  ? engineStatus.m4.activeVideoProviders
                      .map((p) =>
                        p === 'apiframe'
                          ? 'Apiframe'
                          : p === 'replicate'
                            ? 'Replicate'
                            : p === 'huggingface'
                              ? 'HF'
                              : p === 'ffmpeg_local'
                                ? 'FFmpeg'
                                : 'JSON2Video'
                      )
                      .join(' + ')
                  : engineStatus.m4.falVideoReady
                    ? 'activo'
                    : 'no'}{' '}
                · TTS: {engineStatus.m4.ttsReady ? 'activo' : 'no'} · Disco:{' '}
                {engineStatus.persistenceEnabled ? 'sí' : 'mem'}
              </p>
            </div>
          )}

          <InventoryPanel gatewayConfig={gatewayConfig} online={isFullyReady} />

          {isAuthError && engineStatus.authError && (
            <div
              role="alert"
              className="px-2 py-1.5 rounded bg-vf-warn/10 border border-vf-warn/35 text-vf-xs text-vf-warn leading-snug flex items-start gap-1.5"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-vf-warn shrink-0 mt-0.5" />
              <span>{engineStatus.authError}</span>
            </div>
          )}

          {!engineStatus.online && engineStatus.connectionError && (
            <div
              role="alert"
              className="px-2 py-1.5 rounded bg-vf-danger/10 border border-vf-danger/30 text-vf-xs text-vf-danger leading-snug flex items-start gap-1.5"
            >
              <XCircle className="w-3.5 h-3.5 text-vf-danger shrink-0 mt-0.5" />
              <span>{engineStatus.connectionError}</span>
            </div>
          )}

          <input
            type="url"
            value={gwUrlDraft}
            onChange={(e) => setGwUrlDraft(e.target.value)}
            placeholder="http://127.0.0.1:8787"
            aria-label="URL del Gateway local"
            className="w-full h-7 px-2 rounded bg-vf-card border border-white/[0.1] font-mono text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
          />

          <div className="relative">
            <input
              type={showToken ? 'text' : 'password'}
              value={gwTokenDraft}
              onChange={(e) => setGwTokenDraft(e.target.value)}
              placeholder="Token de LICENSE_TOKENS (antes de «:»)"
              autoComplete="off"
              aria-label="Token del Gateway"
              className="w-full h-7 pl-2 pr-7 rounded bg-vf-card border border-white/[0.1] font-mono text-vf-xs text-vf-text focus:outline-none focus:border-vf-accent"
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              aria-label={showToken ? 'Ocultar token' : 'Mostrar token'}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-vf-muted hover:text-vf-text cursor-pointer"
            >
              {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>

          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={handleConnectClick}
              className="flex-1 h-7 rounded bg-vf-accent/15 hover:bg-vf-accent/25 border border-vf-accent/35 text-vf-xs font-semibold text-vf-accent cursor-pointer"
            >
              Conectar
            </button>
            <button
              type="button"
              onClick={onRefreshHealth}
              className="h-7 px-2.5 rounded bg-vf-card hover:bg-vf-raised border border-white/[0.1] text-vf-xs text-vf-subtle cursor-pointer"
            >
              Probar
            </button>
          </div>

          <button
            type="button"
            onClick={handleRestoreLocalDefaults}
            className="w-full h-6 rounded bg-transparent hover:bg-white/[0.04] border border-white/[0.08] font-mono text-vf-2xs text-vf-muted hover:text-vf-text cursor-pointer"
          >
            Usar dirección local ({DEFAULT_GATEWAY_URL})
          </button>

          {/* Live API Key Verification */}
          <button
            type="button"
            disabled={checkingProviders}
            onClick={() => void onValidateProvidersLive()}
            className="w-full h-7 rounded bg-vf-card hover:bg-vf-raised disabled:opacity-50 border border-white/[0.12] text-vf-xs font-semibold text-vf-text flex items-center justify-center gap-1.5 cursor-pointer"
          >
            {checkingProviders ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-vf-accent" />
            ) : (
              <KeyRound className="w-3.5 h-3.5 text-vf-accent" />
            )}
            {checkingProviders ? 'Verificando llaves en vivo...' : 'Verificar llaves reales (consulta a cada proveedor)'}
          </button>

          {providerCheck && (
            <div className="p-2 rounded bg-vf-panel border border-white/[0.08] space-y-1.5 max-h-[150px] overflow-y-auto">
              <div className="flex items-center justify-between text-vf-2xs font-mono text-vf-muted">
                <span>
                  OK: <strong className="text-vf-ok">{providerCheck.summary.healthy}</strong> /{' '}
                  {providerCheck.summary.totalConfigured}
                </span>
                {providerCheck.summary.failed > 0 && (
                  <span className="text-vf-danger">Fallos: {providerCheck.summary.failed}</span>
                )}
              </div>
              {providerCheck.results
                .filter((r) => r.configured)
                .map((r) => (
                  <div
                    key={`${r.engine}-${r.provider}`}
                    title={r.message}
                    className="flex flex-col gap-0.5 text-vf-2xs border-b border-white/[0.04] pb-1 last:border-b-0 last:pb-0"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1 text-vf-text min-w-0">
                        {r.ok ? (
                          <CheckCircle2 className="w-3 h-3 text-vf-ok shrink-0" />
                        ) : (
                          <XCircle className="w-3 h-3 text-vf-danger shrink-0" />
                        )}
                        <span className="truncate font-medium">
                          {r.engine} · {r.provider}
                          {r.kind === 'local_runtime'
                            ? ' [Local]'
                            : typeof r.totalKeys === 'number' && r.totalKeys > 1
                              ? ` (${r.availableKeys ?? r.totalKeys}/${r.totalKeys}k)`
                              : ''}
                        </span>
                      </span>
                      <span
                        className={`font-mono shrink-0 ${
                          r.ok ? 'text-vf-ok/90' : 'text-vf-danger'
                        }`}
                      >
                        {r.ok ? `${r.latencyMs}ms` : 'Fallo'}
                      </span>
                    </div>
                    {!r.ok && (
                      <p className="pl-4 text-vf-2xs font-mono text-vf-danger/90 break-words leading-snug">
                        {r.message}
                      </p>
                    )}
                  </div>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
