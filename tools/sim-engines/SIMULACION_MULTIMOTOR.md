# Simulación multi-motor (Linux) — qué se probó y qué no

**Qué es:** guion de 6 escenas → `POST /v1/render/produce-local` con 4 escenas «IA» + 2 de texto. El director del catálogo eligió motores entre los **conectados** (los dos simulados) con presupuesto 0 USD.
**Qué NO es:** vídeo generado por IA. Los «clips de IA» los dibuja `scenegen.cjs`. Los textos «Generado por IA» que muestra el Gateway se deben a que no puede distinguir un servidor simulado de uno real.

## Ranking de partida (54 motores; criterio explícito, mío, no medido)
Puntos = nivel (S5…D1) + madurez (producción +3, estable +2, experimental 0, legacy −1) + ruta gratuita ComfyUI/GPU propia (+4) + uso comercial (sí +2, condicional +1) + t2v e i2v (+1) + multi-plano (+1) + audio nativo (+1) − 4 si no es t2v.
Los de pago (Kling, Veo 3.1, Seedance, Runway, Luma…) quedan desactivados por presupuesto y por defecto.

Top 10: ver `ranking_top10.md`. Simulados: **wan-2.2** (Apache-2.0, por GPU remota) y **ltx-2.5** (licencia condicionada, por ComfyUI).

## Resultado observado (9:16, 25 s)
- Director (estilos del texto de cada escena + presupuesto 0): Wan 2.2 puntuó 16 y LTX 2.5 puntuó 13 para «cinematic, environments».
- Escenas 1, 2 y 5 → Wan 2.2. Escena 4: Wan falló a propósito (3.ª petición) → **respaldo automático a LTX 2.5**, crédito devuelto por el fallo.
- Salida: 1080×1920, H.264+AAC, con subtítulos animados, música normalizada (−19,7 LUFS), barra de progreso y transiciones.
