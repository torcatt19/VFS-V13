import { useCallback, useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import type { GatewayConfig } from '../studio/gatewayClient.ts';
import { characterImageUrl, listCharacters, uploadCharacter, type CharacterCatalogItem } from '../studio/enginesClient.ts';
import { CHARACTER_EVENT, readCharacterSelection, writeCharacterSelection, type CharacterMode, type CharacterSelection } from '../studio/characterSelection.ts';
import { chip } from '../ui/styles.ts';

const MODE_LABELS: Array<{ id: CharacterMode; label: string }> = [
  { id: 'auto', label: 'Automático' },
  { id: 'pause_side', label: 'Quieto a un lado' },
  { id: 'walk_across', label: 'Cruza la pantalla' },
  { id: 'none', label: 'Sin personaje' },
];
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

interface Props { cfg: GatewayConfig; compact?: boolean; disabled?: boolean }

/** Elige el personaje (PNG del catálogo del Gateway) y cómo aparece en el vídeo. Lo comparten el Modo IA y el modo fácil. */
export function CharacterPicker({ cfg, compact = false, disabled = false }: Props) {
  const [items, setItems] = useState<CharacterCatalogItem[]>([]);
  const [sel, setSel] = useState<CharacterSelection>(() => readCharacterSelection());
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const mounted = useRef(true);
  const cfgKey = `${cfg.baseUrl}|${cfg.token}`;

  const refresh = useCallback(async () => {
    try {
      const list = await listCharacters(cfg);
      if (!mounted.current) return;
      setItems(list); setError(null);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'No se pudo leer el catálogo de personajes.');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfgKey]);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const onChange = () => setSel(readCharacterSelection());
    window.addEventListener(CHARACTER_EVENT, onChange);
    window.addEventListener('vfs:character-changed', onChange);
    return () => { window.removeEventListener(CHARACTER_EVENT, onChange); window.removeEventListener('vfs:character-changed', onChange); };
  }, []);

  const pick = (c: CharacterCatalogItem | null) => {
    setSel(writeCharacterSelection(c ? { characterId: c.id, characterName: c.name, ...(sel.mode === 'none' ? { mode: 'auto' as const } : {}) } : { characterId: '', characterName: '' }));
  };

  async function onFile(f: File) {
    setError(null);
    if (!/^image\/(png|webp|jpeg)$/.test(f.type)) { setError('Sube una imagen PNG (mejor con fondo transparente).'); return; }
    if (f.size > MAX_UPLOAD_BYTES) { setError('La imagen pesa más de 4 MB.'); return; }
    setUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error('No se pudo leer el archivo.'));
        r.readAsDataURL(f);
      });
      const created = await uploadCharacter(cfg, { name: f.name.replace(/\.[^.]+$/, ''), fileName: f.name, dataUrl, mode: sel.mode === 'none' ? 'auto' : sel.mode });
      await refresh();
      if (mounted.current) pick(created);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'No se pudo subir el personaje.');
    } finally {
      if (mounted.current) setUploading(false);
    }
  }

  const off = sel.mode === 'none';
  const size = compact ? 'w-12 h-12' : 'w-16 h-16';
  return (
    <div className="space-y-2" data-testid="character-picker">
      <p className="text-sm text-vf-subtle" id="vf-char-mode-lbl">Personaje en el vídeo</p>
      <div className="flex flex-wrap gap-2" role="group" aria-labelledby="vf-char-mode-lbl">
        {MODE_LABELS.map((m) => (
          <button key={m.id} type="button" className={chip(sel.mode === m.id)} aria-pressed={sel.mode === m.id} disabled={disabled}
            onClick={() => setSel(writeCharacterSelection({ mode: m.id }))}>{m.label}</button>
        ))}
      </div>
      <div className={`flex flex-wrap items-center gap-2 ${off ? 'opacity-50' : ''}`} role="listbox" aria-label="Personajes disponibles">
        {items.map((c) => {
          const active = sel.characterId === c.id;
          return (
            <button key={c.id} type="button" role="option" aria-selected={active} title={c.name} disabled={disabled || off}
              onClick={() => pick(active ? null : c)}
              className={`${size} rounded-lg border bg-vf-card grid place-items-center overflow-hidden cursor-pointer ${active ? 'border-vf-accent ring-2 ring-vf-accent' : 'border-white/15'}`}>
              {broken[c.id]
                ? <span className="text-[10px] px-1 text-vf-muted truncate">{c.name}</span>
                : <img src={characterImageUrl(cfg, c.id)} alt={c.name} loading="lazy" className="max-w-full max-h-full object-contain" onError={() => setBroken((b) => ({ ...b, [c.id]: true }))} />}
            </button>
          );
        })}
        <label className={`${size} rounded-lg border border-dashed border-white/25 grid place-items-center cursor-pointer text-vf-muted ${disabled || uploading ? 'opacity-50 pointer-events-none' : ''}`} title="Subir un PNG">
          <Upload className="w-5 h-5" aria-hidden />
          <span className="sr-only">Subir personaje</span>
          <input type="file" accept="image/png,image/webp,image/jpeg" className="sr-only" disabled={disabled || uploading}
            onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ''; if (f) void onFile(f); }} />
        </label>
      </div>
      {!compact && <p className="text-xs text-vf-faint">{sel.characterId && !off ? `Elegido: ${sel.characterName || sel.characterId}. ` : off ? '' : 'Elige uno para que salga en el vídeo. '}Va por debajo de los subtítulos y solo aparece en escenas de más de ~3 s.</p>}
      {error && <p role="alert" className="text-xs text-vf-warn">{error}</p>}
    </div>
  );
}
