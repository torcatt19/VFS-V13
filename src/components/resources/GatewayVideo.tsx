import { useEffect, useState } from 'react';
import { loadGatewayConfig } from '../../studio/gatewayClient.ts';
import { fetchVideoObjectUrl } from '../../studio/enginesClient.ts';

/** Reproduce un clip del Gateway: lo descarga con el token en cabecera y lo muestra como URL temporal del navegador. */
export function GatewayVideo({ url, className = 'w-full rounded bg-black max-h-48' }: { url: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    let made: string | null = null;
    setSrc(null);
    setErr(null);
    fetchVideoObjectUrl(loadGatewayConfig(), url, ctrl.signal)
      .then((u) => {
        if (ctrl.signal.aborted) URL.revokeObjectURL(u);
        else {
          made = u;
          setSrc(u);
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setErr(e instanceof Error ? e.message : 'No se pudo cargar el clip.');
      });
    return () => {
      ctrl.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [url]);
  if (err) return <p className="text-vf-2xs text-vf-danger">{err}</p>;
  if (!src) return <p className="text-vf-2xs text-vf-muted">Cargando clip…</p>;
  return <video src={src} controls muted loop playsInline className={className} />;
}

