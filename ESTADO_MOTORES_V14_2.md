# Estado de los motores — v14.2 (11-dic-2026)

Sigue a `ESTADO_MOTORES_V14_1.md`. Presupuesto: 0 USD. `VF_ALLOW_PAID_VIDEO_ENGINES=0` sin cambiar.

## Qué se añadió

| Motor / cambio | Vía | Coste | Estado | Evidencia |
|---|---|---|---|---|
| **Música real de fondo** (Openverse: Jamendo, ccMixter, Freesound, Wikimedia) | Web, sin clave | Gratis | **Conectado**, se usa por defecto en Modo fácil y en producción local | Simulado (mi entorno no llega a Openverse) |
| **Detector de instrucciones** en «Tengo el texto» | Gateway (lógica local) | Gratis | **Conectado** | Probado en Linux |
| **Duración pedida → largo del guion IA** | Cloudflare texto (el que ya tenías) | Cupo gratis | **Conectado** | Probado en Linux sin IA (plantilla) |

### Música real
- Elige por tono: viral → electrónica animada; anuncio → corporativa; explicar → piano tranquilo; historia → cinematográfica.
- Solo CC0 y CC BY (uso comercial y modificación permitidos). CC BY exige citar al autor: el Studio muestra el crédito al terminar.
- Seguridad: solo HTTPS, hosts permitidos, nada de IP privadas, tope de 15 MB y solo archivos de audio.
- Se guarda en `data\music` y se reutiliza si luego no hay internet. Si nada funciona, usa la música sintética de antes. El vídeo nunca se detiene por la música.
- Si eliges una música propia, se respeta. «Sin música» la quita.

### Texto limpio
- «Hazme un vídeo de 30 segundos sobre…» ya no se lee en voz alta. El Studio te pasa a «Solo tengo una idea» con la idea y los 30 s ya puestos.
- Texto con órdenes y narración mezcladas: se quitan las órdenes y el guionista te dice cuáles quitó.
- «Guion: …» marcado: solo eso se narra.
- Un guion de consejos («Haz esto cada mañana. Pon tu alarma…») se narra completo.

## Pendiente (sin cambios)
- Motores de vídeo de pago: conectados y bloqueados por gasto (ver v14.1). Hace falta tu autorización, el motor y un tope.
- Imagen→vídeo en Kling y PixVerse; id vigente de Veo; rutas de pago sin control de gasto G1–G4.
- **Primera prueba real de la música:** crear un vídeo en Modo fácil con internet y mirar el crédito 🎵 al final.
