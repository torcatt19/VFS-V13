import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CirclePlay, X } from 'lucide-react';

/** Ejemplos listos para usar: cada uno enseña una forma distinta de dar instrucciones. */
const EXAMPLES: Array<{ title: string; text: string }> = [
  { title: 'Una historia', text: 'Haz un vídeo de 30 segundos sobre un faro abandonado. Empieza diciendo: «Nadie sube al faro después de las tres». Mientras, que se vea el mar de noche. Luego un pescador sube la escalera con una linterna y cuenta que la luz se encendió sola. Tono de misterio, con voz de hombre. Termina con una pregunta.' },
  { title: 'Vender algo', text: 'Vídeo vertical de 25 segundos para vender mi miel casera. Empieza diciendo: «Esta miel no la vas a encontrar en el súper». Que se vean abejas en flores y luego miel cayendo sobre pan. Di que la hago yo en mi pueblo. Tono cercano, con voz de mujer. Termina invitando a pedirla.' },
  { title: 'Explicar un tema', text: 'Explica en 40 segundos por qué el cielo es azul, como si se lo contaras a un niño. Todo con dibujos hechos con IA. Usa palabras sencillas y termina con una curiosidad.' },
  { title: 'Escena por escena', text: 'Escena 1\nVoz: Este pueblo desapareció en una sola noche.\nSe ve: un pueblo vacío con niebla\n\nEscena 2\nVoz: Las mesas seguían puestas y las luces, encendidas.\nSe ve: una cocina antigua con la mesa servida\n\nEscena 3\nVoz: ¿Tú qué crees que pasó?\nSe ve: una puerta abierta de noche' },
];

const Step = ({ n, title, children }: { n: number; title: string; children: ReactNode }) => (
  <li className="flex gap-3">
    <span aria-hidden className="shrink-0 w-7 h-7 rounded-full bg-vf-accent text-vf-on-accent text-sm font-bold grid place-items-center">{n}</span>
    <div><p className="font-semibold text-vf-text">{title}</p><p className="text-sm text-vf-subtle">{children}</p></div>
  </li>
);
const Block = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-3"><h3 className="text-base font-bold text-vf-text">{title}</h3>{children}</section>
);
const Row = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="rounded-lg border border-white/10 bg-vf-card/60 p-3"><dt className="font-semibold text-sm text-vf-text">{name}</dt><dd className="text-sm text-vf-subtle">{children}</dd></div>
);

function GuideDialog({ onClose, onUseExample }: { onClose: () => void; onUseExample: (text: string) => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [noVideo, setNoVideo] = useState(false);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    // En captura: si está abierto el panel del Modo IA, Escape cierra solo la guía.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); back?.focus?.(); };
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[1100] bg-black/70 grid place-items-center p-3" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="vf-guide-title" className="w-full max-w-3xl max-h-[92vh] flex flex-col rounded-2xl border border-white/15 bg-vf-bg text-vf-text shadow-2xl">
        <header className="flex items-center gap-3 px-4 py-3 border-b border-white/10">
          <h2 id="vf-guide-title" className="flex-1 text-lg font-bold">Cómo se usa VFS</h2>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Cerrar la guía" className="min-h-10 min-w-10 grid place-items-center rounded-lg border border-white/15 cursor-pointer"><X className="w-5 h-5" aria-hidden /></button>
        </header>
        <div className="overflow-y-auto p-4 space-y-7">
          {!noVideo && <video controls preload="metadata" src="/ayuda/guia-vfs.mp4" poster="/ayuda/guia-vfs.jpg" onError={() => setNoVideo(true)} className="w-full rounded-xl bg-black aspect-video" />}

          <Block title="Tu primer vídeo en 3 pasos">
            <ol className="space-y-3">
              <Step n={1} title="Explica el vídeo">Escribe qué debe decir, qué se debe ver y cómo termina. Con tus palabras, como se lo dirías a una persona.</Step>
              <Step n={2} title="Pulsa «Preparar las escenas» y revisa">Verás cada escena con lo que <b>dice</b> y lo que <b>se ve</b>. Cambia, quita o añade lo que quieras. Todavía no se crea nada.</Step>
              <Step n={3} title="Crea el vídeo">Pulsa el botón de crear y espera unos minutos. Al terminar puedes verlo, descargarlo y copiar un texto para publicarlo.</Step>
            </ol>
          </Block>

          <Block title="Ejemplos para empezar">
            <div className="grid gap-2 sm:grid-cols-2">
              {EXAMPLES.map((e) => (
                <div key={e.title} className="rounded-lg border border-white/10 bg-vf-card/60 p-3 flex flex-col gap-2">
                  <p className="font-semibold text-sm">{e.title}</p>
                  <p className="text-sm text-vf-subtle whitespace-pre-line flex-1">{e.text}</p>
                  <button type="button" onClick={() => { onUseExample(e.text); onClose(); }} className="self-start min-h-9 px-3 rounded-md border border-vf-accent/60 text-sm font-semibold text-vf-accent cursor-pointer">Usar este ejemplo</button>
                </div>
              ))}
            </div>
          </Block>

          <Block title="Para que te entienda mejor">
            <ul className="list-disc pl-5 space-y-1.5 text-sm text-vf-subtle">
              <li><b className="text-vf-text">Lo que quieras palabra por palabra, entre comillas:</b> di «Nadie sube al faro».</li>
              <li><b className="text-vf-text">Describe imágenes concretas:</b> «una mujer camina bajo la lluvia» funciona mejor que «algo triste».</li>
              <li><b className="text-vf-text">Si te importa, dilo:</b> duración, vertical u horizontal, voz de hombre o de mujer, con o sin música.</li>
              <li><b className="text-vf-text">Lo que no digas, lo decide tu equipo.</b> No hace falta explicarlo todo.</li>
              <li><b className="text-vf-text">Revisa cifras y promesas</b> antes de crear, sobre todo si vendes algo.</li>
            </ul>
          </Block>

          <Block title="Qué modo elegir">
            <dl className="grid gap-2 sm:grid-cols-3">
              <Row name="Modo fácil">Para ir rápido. Eliges para qué es y dónde lo publicas; VFS hace el resto.</Row>
              <Row name="Modo director">Para controlar más: escenas, voz, música, línea de tiempo y resultado, en 5 pasos.</Row>
              <Row name="Modo IA">A pantalla completa. Se abre en el Modo director, pestaña «Video IA», con «Crear vídeo con IA». También hace clips sueltos.</Row>
            </dl>
          </Block>

          <Block title="Con qué puedes empezar">
            <dl className="grid gap-2 sm:grid-cols-3">
              <Row name="Una idea">Una frase. VFS escribe el guion y tú lo revisas. En el Modo fácil y en el Modo director.</Row>
              <Row name="Un texto">El texto exacto que dirá la voz, ya escrito.</Row>
              <Row name="Instrucciones">Explicas qué se dice y qué se ve. VFS lo ordena en escenas.</Row>
            </dl>
          </Block>

          <Block title="Quién hace tu vídeo">
            <dl className="grid gap-2 sm:grid-cols-3">
              <Row name="Director">Elige la imagen de cada escena.</Row>
              <Row name="Productor">Elige la voz, la música y los efectos.</Row>
              <Row name="Inspector">Mira el vídeo terminado y avisa de lo que falla.</Row>
            </dl>
          </Block>

          <Block title="Las 5 partes del Modo director">
            <ol className="list-decimal pl-5 space-y-1 text-sm text-vf-subtle">
              <li><b className="text-vf-text">Radar:</b> estudia qué formatos funcionan.</li>
              <li><b className="text-vf-text">Crear:</b> tu idea, tu guion o tus instrucciones.</li>
              <li><b className="text-vf-text">Visuales:</b> cambia la imagen o el clip de una escena.</li>
              <li><b className="text-vf-text">Voz y marca:</b> la voz, la música y tu @usuario.</li>
              <li><b className="text-vf-text">Resultado:</b> mira, descarga y publica.</li>
            </ol>
          </Block>

          <Block title="Si algo no va">
            <dl className="space-y-2">
              <Row name="Dice que no hay conexión">Abre «Encender Viral Factory» en tu PC y espera a que el punto se ponga verde.</Row>
              <Row name="Una imagen no me gusta">Vuelve a las escenas, cambia lo que escribiste en «Se ve» y créalo otra vez.</Row>
              <Row name="No aparece vídeo hecho con IA">El cupo gratis del día se puede acabar. Míralo en el medidor de arriba. Mientras tanto, VFS usa clips reales o imágenes.</Row>
              <Row name="Quiero que un personaje hable moviendo la boca">Todavía no se puede. La voz suena sobre las imágenes.</Row>
            </dl>
          </Block>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Botón «Cómo se usa VFS»: abre el vídeo y la guía. */
export function VfsGuide({ disabled = false, onUseExample }: { disabled?: boolean; onUseExample: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const close = useRef(() => setOpen(false)).current;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 min-h-9 text-sm font-semibold text-vf-accent hover:underline cursor-pointer">
        <CirclePlay className="w-4 h-4" aria-hidden />Cómo se usa VFS: vídeo y guía
      </button>
      {open && <GuideDialog onClose={close} onUseExample={(t) => { if (!disabled) onUseExample(t); }} />}
    </>
  );
}
