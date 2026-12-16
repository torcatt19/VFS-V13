# VFS v14.6 — Reparación de la integración de Stickman Video Director (B1)

Fecha: 2026-12-12 · Proyecto: Viral Factory Studio · Respaldo previo en el PC: `Respaldo antes de v14.6 (reparacion Stickman).zip`

## Estado

**Integración completa y validada en el PC real (Windows)**, desde la interfaz del Studio hasta el MP4 final:

| Flujo | Resultado en el PC | MP4 final (ffprobe) |
|---|---|---|
| Endpoint de agentes, 9:16 | completado y validado | 720×1280 · H.264 · yuv420p · 30 fps · 5,4 s |
| Endpoint de agentes, 16:9 | completado y validado | 1280×720 · H.264 · yuv420p · 30 fps · 6,4 s |
| Studio «Crear vídeo», 3 escenas de palitos + 1 tarjeta, sin voz ni música | completado | 1080×1920 · H.264 + AAC · 30 fps · 15,9 s |
| Studio Modo fácil, estilo Automático, «Explicar o enseñar» (Director) | 3 palitos + 2 vídeo de archivo (Pixabay), voz Edge TTS, música sintética | 1080×1920 · H.264 + AAC · 30 fps · 16,2 s |

Los motores de pago siguen bloqueados (`VF_ALLOW_PAID_VIDEO_ENGINES=0`): el Studio los lista todos como «de pago · bloqueado (0 USD)».

## Problemas encontrados y corregidos

1. **La selección de «Animación de palitos» en una escena concreta devolvía error 400.** El Studio enviaba `{kind:'stickman'}`, pero el validador de escenas del Gateway no aceptaba ese tipo («tipo de fuente no válido»). Afectaba al editor por escenas y al panel «Crear vídeo». → `scene-media.ts`: se acepta `stickman`.
2. **El intento 2 del Director («ruta segura sin IA») volvía a usar IA.** El Director decidía sin IA, pero la producción armaba la escalera de cada escena con las capacidades del Gateway, no con las de la estrategia. Lo introdujo la v14.4, cuando Stickman hizo que el intento 2 usara escenas «auto». → El Brief envía `allowedRoutes` y `produce-local` solo restringe con ellas (nunca amplía). El intento 3 sigue siendo la producción mínima, solo con tarjetas.
3. **Los clips de Stickman no se validaban antes del montaje.** El adaptador se fiaba de lo que decía el trabajador; el control de calidad del router corre después y no bloquea. → `validateStickmanClip` (ffprobe) comprueba que el archivo existe y no está vacío, pista H.264 yuv420p, orientación pedida, 24–61 fps y duración ≥ la de la escena. Un clip inválido se borra y la escena pasa al siguiente método de respaldo.
4. **Escenas largas limitadas a 15 s.** Una escena con voz larga quedaba en bucle o a cámara lenta. → Límite de 30 s (`STICKMAN_MAX_SEC`) en el adaptador, el trabajador y el endpoint; tiempos de espera proporcionales.
5. **Riesgos en Windows.**
   - Al expirar el tiempo, matar Node no mata a su FFmpeg hijo → el trabajador tiene su propio tiempo límite y cierra a FFmpeg.
   - Si FFmpeg moría, la espera de escritura podía colgarse → ahora se controla.
   - `rmSync` sobre un archivo abierto (EBUSY) podía dejar el trabajo «procesando» para siempre → la limpieza ya no lanza errores.
   - La ventana de FFmpeg se abre oculta (`windowsHide`).
6. **El Director ponía palitos en escenas con personas o lugares reales** (propósito «Explicar o enseñar» con palabras como «primero»). → Ya no fuerza palitos si la escena nombra personas, lugares o acciones reales («una familia cocina en casa» va con vídeo de archivo, como se vio en el PC).

## Hallazgos en el PC que NO se tocaron

- **Firma C2PA en las imágenes.** La transferencia de archivos al PC añade una firma de procedencia C2PA (chunk `caBX`, +5.770 bytes) a los PNG/JPG; los píxeles son idénticos. Eso rompía la huella SHA-256 de las tres imágenes de referencia de Stickman («bundled reference hash mismatch»). Alguien ya las restauró: hoy coinciden con el manifiesto oficial y las versiones alteradas quedaron como `.anterior` y en `respaldo-antes-de-restaurar-20261211-233045`. Los PNG de los objetos (calendario, bombilla…) llevan la firma, pero dibujan igual y el motor no comprueba su huella: no se sustituyeron. **Regla desde ahora:** no se transfieren imágenes de Stickman al PC por esa vía.
- **`Instalar Stickman.bat`** del PC ya no es el instalador de VFS: se sustituyó por un script de «Diagnóstico Stickman». Se dejó como está.

## Archivos modificados (viral-factory-gateway)

- `src/engines/video-catalog/adapters/stickman.ts` — validación ffprobe, límite de 30 s, tiempo límite proporcional, limpieza segura.
- `tools/stickman/render-scene.mjs` — límite de 30 s, tiempo límite propio, FFmpeg oculto, errores de escritura controlados.
- `src/engines/render/scene-media.ts` — se acepta `kind: 'stickman'`.
- `src/engines/render/director.ts` — `allowedRoutes` en el Brief; no fuerza palitos en escenas reales.
- `src/routes/render.ts` — respeta `allowedRoutes`; espera de Stickman proporcional.
- `src/routes/engines.ts` — límite de duración alineado (30 s).
- `src/engines/video-catalog/stickman-integration.test.ts` — **nuevo**, 8 pruebas.
- `package.json` — la prueba nueva entra en `npm test`.

## Pruebas ejecutadas

**Entorno Linux (Claude):**
- Stickman: 11 de 11 (8 nuevas + 3 anteriores, incluida la aceptación de punta a punta).
- Gateway completo: 141 de 142; la que falla es la de siempre, porque necesita `cdn.pixabay.com` y el entorno no tiene red.
- Studio: 44 de 44. `tsc` sin errores en el Gateway y en el Studio.
- Las pruebas nuevas bloquean `fetch`: no hubo ninguna llamada externa.

| Prueba obligatoria | Dónde | Resultado |
|---|---|---|
| 1. Render 9:16 | PC + Linux | OK (ffprobe) |
| 2. Render 16:9 | PC + Linux | OK (ffprobe) |
| 3. Stickman desde el flujo del Director | PC (Modo fácil) + Linux (aceptación) | OK |
| 4. Clip Stickman en el montaje final | PC (2 vídeos) + Linux | OK |
| 5. Respaldo cuando Stickman falla | Linux: fallo real del proceso hijo (motor ausente) y clip corrupto rechazado | OK; en el PC no se rompió Stickman a propósito |
| 6. Varias escenas y fuentes distintas | PC: palitos + Pixabay; palitos + tarjeta · Linux: palitos + imagen propia + tarjeta | OK |
| 7. Verificación MP4 con FFprobe | automática en el adaptador (PC: «Validada con ffprobe») + manual de los MP4 finales | OK |
| 8. Motores de pago bloqueados | Linux: pruebas del control de gasto · PC: el Studio los lista como bloqueados | OK; no se envió ninguna petición a un motor de pago en el PC (el control de seguridad lo impidió y no se reintentó) |
| 9. Rutas existentes intactas | suite completa del Gateway y del Studio | OK |

## Pendientes

- Prueba en el PC de un fallo real de Stickman: solo se hizo en Linux, para no romper la instalación del PC.
- La calidad de las búsquedas de archivo (Pixabay) para frases abstractas no es de Stickman: en el vídeo del Director, «familia cocina en casa» trajo un clip poco relacionado.
- El cambio del límite de 30 s en `routes/engines.ts` se compiló **después** del último reinicio: entra con el próximo «Apagar» + «Encender» (solo cambia lo que anuncia la ficha del motor).
