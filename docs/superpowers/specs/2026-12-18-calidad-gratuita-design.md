# Calidad de vídeo con recursos gratuitos: de 5/10 a 7–8/10 (diseño)

Fecha: 2026-12-18. Viene después de la fase 7 (acabado profesional, tareas 15–19) del plan `2026-12-17-agentes-ia-produccion`.

## Intención

El dueño quiere que VFS saque vídeos de nivel profesional para TikTok, Reels y Shorts usando **solo recursos gratuitos**.

Sus condiciones, con sus palabras: «sin dañar mi proyecto, solo implementando estas mejoras a lo que tenemos, no creando nuevos apartados, solo usando lo que tenemos y reemplazándolo por cosas mejores solo si es necesario».

## Reglas que no se rompen

1. **Sin pantallas, modos ni apartados nuevos.** Todo mejora piezas que ya existen:
   - la búsqueda de stock;
   - el Director, el Productor y el Inspector;
   - la voz, la música, los subtítulos y el montaje de `produce-local`;
   - la ruta de texto con Blender.
2. **Sustituir solo si lo nuevo es mejor y tiene respaldo.** Si un recurso gratuito no está, se agota su cupo o falla, se usa exactamente lo de hoy.
3. **Copia antes de editar** los archivos con cambios sin commitear del dueño (`backups/*.antes-calidad-20261218`). Esos archivos no se commitean.
4. **Las pruebas existentes siguen en verde.** Cada mejora trae sus propias pruebas. `tsc` queda limpio en el Gateway y sin errores nuevos en el Studio.
5. **Solo recursos gratuitos:**
   - Pexels, Pixabay y Coverr;
   - Cloudflare Workers AI;
   - Groq (texto, visión y Whisper);
   - Gemini Flash en su plan gratuito;
   - Edge TTS;
   - Blender;
   - Real-ESRGAN (versión ligera, en el procesador);
   - Kaggle y ZeroGPU de Hugging Face para vídeo IA con cupo.

   Nunca se activa un motor de pago.

## Cambios (todos sobre lo existente)

| # | Pieza que ya existe | Mejora | Respaldo si falla |
|---|---|---|---|
| 1 | Búsqueda de stock por escena | La IA escribe 2–3 búsquedas concretas en inglés por escena. Los candidatos se puntúan y la visión (Gemini o Groq, gratis) confirma el mejor. Se bloquean títulos y temas inapropiados (conspiración, violencia, política). | La búsqueda y el orden de hoy |
| 2 | Limpieza del guion (tarea 15) | Reescritura con estructura viral: gancho en 2 s, frases de 8–12 palabras, giro a mitad y cierre con acción; 25–40 s | El guion limpio de la tarea 15 |
| 3 | Voz Edge | Prosodia ajustada para redes: velocidad +8 %, pausas cortas entre frases, énfasis en palabras clave (SSML) y la mejor voz neuronal en español disponible | La voz de hoy |
| 4 | Montaje (`social_pro`) | Dos tomas por frase cuando hay material; acercamiento brusco en la palabra clave; SFX en cada corte; primer plano fuerte en el segundo 0 | El montaje de la tarea 18 |
| 5 | Subtítulos | Tiempos exactos por palabra con Whisper (Groq) sobre la voz final, palabras clave resaltadas, en la zona segura | Los tiempos de la síntesis de hoy |
| 6 | Inspector | La visión pasa antes de exportar (preflight). Proveedores: Gemini Flash gratis primero, luego Groq. Las escenas que fallan se rehacen solas una vez. | La inspección por reglas |
| 7 | Exportación | Una corrección de color común para todo el vídeo (curva suave, saturación igualada) y la paleta de Blender alineada con ella | Sin corrección de color |
| 8 | Ruta de vídeo IA | Solo para 2–3 escenas clave del vídeo, en Kaggle o ZeroGPU cuando haya cupo, con un tiempo máximo | La cadena actual: imagen 2.5D, stock o Blender |
| 9 | Clips de stock de baja resolución | Real-ESRGAN (versión ligera) solo cuando el clip escalado se vería borroso | El escalado actual |
| 10 | Personaje | No aparece en escenas de stickman de Blender ni encima de caras o texto | Las reglas de hoy |

## Medición

- **Prueba de referencia fija:** el texto de la cafetería, en el modo fácil y el Modo IA, en 9:16.
- **Medidas automáticas de cada render, comparadas con las pruebas anteriores:**
  - relevancia por escena según la visión;
  - planos con borde borroso;
  - duración media de los planos;
  - LUFS;
  - subtítulos fuera de la zona segura;
  - escenas casi negras;
  - escenas de texto sin dibujo;
  - tiempo total de render.
- **Objetivo:** al menos 7/10 en la nota del Inspector con visión, y ningún fallo de los listados en las pruebas del 18/12.

## Fuera de alcance

- Servicios de pago y voces clonadas.
- Pantallas nuevas.
- Reescribir motores que ya funcionan.

## Orden

Empieza después de que la sesión principal cierre las tareas 16–19, porque los cambios 1, 4, 5 y 6 tocan sus mismos archivos. Cada cambio será una tarea con revisión independiente, como en las fases anteriores.
