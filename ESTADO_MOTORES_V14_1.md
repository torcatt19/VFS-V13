# Estado de los motores de vídeo — v14.1 (11-dic-2026)

Registro persistente de progreso. Leyenda de evidencia: **simulado** = probado contra un servidor local que reproduce el contrato documentado; **real** = generación real con la API del proveedor (ninguna todavía: presupuesto 0 USD).

## Qué cambió en v14.1

1. **Registrar no es gastar.** Los motores de pago con clave se registran en el Gateway y aparecen en el Studio, la extensión y el Director. El control de gasto (`core/spend-guard.ts`) sigue bloqueando su ejecución mientras `VF_ALLOW_PAID_VIDEO_ENGINES=0` o falte la aprobación de la petición. Antes, fal, WaveSpeed y OpenRouter ni siquiera se registraban, y por eso no aparecían.
2. **Ocho adaptadores directos nuevos** (`video-catalog/adapters/direct.ts`), con un único protocolo: crear la tarea, consultarla, descargar el MP4 al Gateway y entregarlo al pipeline.
3. **Selección del Director con motores de pago:** usa el motor de pago solo si el dueño activa `VF_ALLOW_PAID_VIDEO_ENGINES=1` y el vídeo trae `videoBudgetUsd`. Cada escena descuenta su techo de coste y nunca se supera el total. Las escenas de una persona o un lugar real siguen prefiriendo vídeo de archivo; las abstractas prueban primero vídeo IA y después imagen IA.
4. **El selector del Studio y la extensión** muestra los proveedores registrados (ya no una lista fija), cada uno con «gratis», «de pago» o «de pago BLOQUEADO» y el techo de coste antes de ejecutar.
5. **Error corregido:** el Studio enviaba la aprobación de gasto con el nombre visible del proveedor («Apiframe IA»), que el Gateway rechazaba. Ahora envía el identificador correcto.

## Matriz

| Motor | Vía | Adaptador | Estado con 0 USD | Evidencia | Falta para usarlo |
|---|---|---|---|---|---|
| FFmpeg local (archivo + movimiento, tarjetas, 2.5D) | PC | Existente | **Funcional** | Real en tu PC | — |
| Imagen IA Cloudflare + 2.5D | API, cupo gratis | Existente | **Funcional** | Real en tu PC | — |
| Hugging Face (vídeo) | API, cupo gratis | Existente | Configurado, no validado | Pruebas del Gateway | Prueba real con tu cupo |
| ComfyUI / GPU remota | Tu GPU | Existente | Sin configurar | Simulado | GPU de ≥24 GB y `COMFYUI_URL` |
| JSON2Video | Intermediario | Existente | Bloqueado por gasto | Pruebas del Gateway | Autorización + tope |
| Apiframe (Kling, Luma, Runway, Veo…) | Intermediario | Existente | Bloqueado por gasto | Pruebas del Gateway | Autorización + tope |
| Replicate | Intermediario | Existente | Bloqueado por gasto | Pruebas del Gateway | Autorización + tope |
| fal.ai | Intermediario | Existente, ahora registrado | Bloqueado por gasto | Simulado | Autorización + tope y `FAL_VIDEO_MODEL` |
| WaveSpeed | Intermediario | Existente, ahora registrado | Bloqueado por gasto | Simulado | Autorización + tope y `WAVESPEED_VIDEO_MODEL` |
| OpenRouter (vídeo) | Intermediario | Existente, ahora registrado | Bloqueado por gasto | Simulado | Autorización + tope |
| Kling 2.6 (texto→vídeo) | Directo | **Nuevo** | Bloqueado por gasto | Simulado | Autorización + tope. Imagen→vídeo pendiente: la documentación no daba el campo |
| Runway gen4.5 / gen4_turbo | Directo | **Nuevo** | Bloqueado por gasto | Simulado | Autorización + tope |
| Luma Ray 2 | Directo | **Nuevo** | Bloqueado por gasto | Simulado | Autorización + tope (Luma avisa de una API más nueva) |
| Google Veo | Directo | **Nuevo** | Bloqueado por gasto | Simulado | Un id de modelo vigente: Google cerró los `veo-3.1-*-preview` el 22-oct-2026 |
| MiniMax H3 | Directo | **Nuevo** | Bloqueado por gasto | Simulado | Autorización + tope (tarifa publicada: ~0,04 USD/s en H3-Lite 768P) |
| PixVerse v6 | Directo | **Nuevo** | Bloqueado por gasto | Simulado | Autorización + tope |
| Vidu Q3 | Directo | **Nuevo** | Bloqueado por gasto | Simulado | Autorización + tope |
| Krea | Directo | **Nuevo** (protocolo de trabajos) | Bloqueado por gasto | Simulado | La ruta exacta de cada modelo de vídeo no estaba documentada |
| Pika | — | No (solo a través de fal) | — | — | Usar fal |
| Wan / Hunyuan | Tu GPU | ComfyUI | Sin GPU | — | GPU de ≥24 GB / ≥45 GB |

**Coste desconocido = bloqueado.** Para los motores sin tarifa verificada se usa un techo conservador de 0,6 USD/s, el mismo que ya usaba el Gateway con fal y WaveSpeed. Para MiniMax, la tarifa publicada (máximo 0,13 USD/s). La aprobación de cada petición debe cubrir ese techo.

## Pruebas ejecutadas (Linux)

- **Gateway:** 106 de 107. La que falla necesita descargar de cdn.pixabay.com, que mi entorno no alcanza.
- **Nuevas del Gateway:**
  - `direct-adapters.test.ts`, 11 pruebas: los 8 adaptadores con crear, consultar, descargar y autenticar; que una clave nunca aparezca en los errores; el registro con clave y el bloqueo de gasto; y la elección de Kling por el Director con y sin autorización.
  - Inventario: los adaptadores directos registrados figuran como «bloqueado (de pago)».
- **Studio:** 44 de 44 y `tsc` sin errores. **Extensión:** 7 de 7.

## Archivos

- **Nuevos:** `viral-factory-gateway/src/engines/video-catalog/adapters/direct.ts` y `direct-adapters.test.ts`.
- **Gateway:**
  - `core/config.ts` (reservas de claves de los motores directos);
  - `core/cost-estimator.ts`;
  - `engines/render/router.ts`;
  - en `engines/video-catalog/`: `registry.ts`, `types.ts`, `director.ts` y `catalog-data.ts` (rutas directas en Kling, Runway, Luma, Veo, MiniMax, PixVerse y Vidu);
  - `engines/inventory.ts`;
  - `routes/render.ts` (modelos con gasto y coste, presupuesto del Director);
  - `routes/director.ts` y `engines/render/director.ts`;
  - `package.json`.
- **Studio:**
  - en `studio/`: `types.ts`, `gatewayClient.ts`, `costEstimator.ts` y `enginesClient.ts`;
  - en `components/`: `resources/VideoAiTab.tsx` y `EasyCreatePanel.tsx` (campo de presupuesto, visible solo si el gasto está activado);
  - `App.tsx`.
- **Extensión:** `popup.js`.
- **Respaldo:** `Respaldo antes de v14.1 (motores).zip`.

## Pendiente

- **Decisión tuya:**
  - Una generación real de prueba por motor, con el motor y el tope que elijas. Requiere que pongas `VF_ALLOW_PAID_VIDEO_ENGINES=1` en el `.env`.
  - El id de un modelo Veo vigente.
- **Siguiente etapa de trabajo:**
  - Centro de agentes con el estado real de cada trabajo.
  - Pantallas Inicio, Biblioteca y Production Canvas según tus maquetas.
  - Imagen→vídeo en Kling y PixVerse (subida de imagen).
  - Cerrar las rutas de pago sin control de gasto en voz y texto (G1–G4).
