# Viral Factory Studio — Diseño global y unificación (v12, fase 1)

## Principios
1. **Un solo producto**: misma barra superior, misma marca, mismos colores y textos en Studio, Modo fácil y extensión.
2. **Dos niveles**: *Modo fácil* (crear en pocos pasos; el director decide) y *Modo director* (editor completo, motores, agentes, configuración). Un único interruptor en la barra superior; cualquier módulo puede pedir cambiar de modo con `requestProductMode()`.
3. **Tokens, no colores sueltos**: los componentes usan `bg-vf-panel`, `text-vf-muted`, `border-vf-accent`, `text-vf-sm`… definidos en `src/index.css` (`@theme`). La extensión usa los mismos valores en `viral-factory-extension/vf-tokens.css`.
4. **Componentes compartidos**: `src/ui/styles.ts` (botón, chip, tarjeta de opción, panel, campo, etiqueta, píldora de estado, aviso) y `src/ui/ModeSwitch.tsx`.
5. **Una acción principal por vista** (botón cian); el resto, secundarias.

## Identidad
| Token | Valor | Uso |
|---|---|---|
| vf-bg | #0B0D12 | fondo |
| vf-panel | #12151E | barras y paneles |
| vf-card | #181C28 | tarjetas, campos |
| vf-raised | #222839 | elevado / hover |
| vf-accent | #22D3EE | marca, acción principal, foco |
| vf-on-accent | #081018 | texto sobre cian |
| vf-text / subtle / muted / faint | #F1F5F9 / #CBD5E1 / #94A3B8 / #64748B | jerarquía de texto |
| vf-ok / warn / danger / info | #34D399 / #FBBF24 / #FB7185 / #38BDF8 | estados |
Tipografía: Inter (sistema si no está), escala 10–18 px (`text-vf-2xs` … `text-vf-xl`). Radios 8 / 12 px.

## Qué se hizo en la fase 1
- Antes: ~35 tonos oscuros distintos escritos a mano, 9 tamaños de letra sueltos, extensión con otro color de marca (índigo) y pestaña titulada «My Google AI Studio App».
- Ahora: 463 colores y 277 tamaños sustituidos por tokens en 24 componentes; 474 colores de Tailwind (slate/emerald/amber/rose…) unificados en los tokens de texto y estado.
- Modo fácil = vista propia dentro del Studio (antes estaba escondido en Recursos → Vídeo IA → Crear). Sin paneles laterales ni línea de tiempo; misma barra superior.
- Modo director = editor completo (pasos, recursos, copiloto, línea de tiempo).
- El botón «Modo fácil» del panel de creación avanzada ya no abre una segunda vía fácil: cambia el modo global.
- Enlaces directos: `http://localhost:3000/?modo=facil` y `?modo=director`.
- Extensión: mismos tokens, marca cian, textos alineados («Gateway», «Extensión»).

## Duplicaciones y desconexiones detectadas (siguiente fase)
- **Dos tuberías de producción**: Modo director (Radar → Guion M2 → Visuales → Voz → Exportar, usa /produce-auto con LLM y JSON2Video de pago como motor por defecto en «Vídeo IA») y Modo fácil (/v1/director: storyboard, FLUX, control de calidad, gratis). Hay que llevar el Modo director a usar el mismo director y dejar los motores de pago solo bajo confirmación.
- **Copiloto**: aplica reglas locales por palabras clave (no es IA). Debe decirlo o conectarse al director.
- **Modelos de texto por defecto del router IA desactualizados** (Groq/NVIDIA/OpenRouter 404/410; SambaNova pide pago): afecta al paso «Guion M2» del Modo director.
- Los proyectos del Modo fácil no se guardan aún en la biblioteca de proyectos del Modo director.
