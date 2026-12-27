# Viral Factory Studio (VFS)

**Un estudio de vídeo con inteligencia artificial que convierte una idea en un vídeo vertical listo para publicar.**

Escribes un tema, o cuentas escena por escena qué se dice y qué se ve. VFS escribe el guion, pone la voz, crea o busca las imágenes, añade música y subtítulos, monta el vídeo y prepara el texto para publicarlo.

Funciona en tu propio PC con Windows. La GPU para el vídeo con IA se conecta desde la nube.

---

## Resultados reales

Un vídeo hecho con VFS y publicado en Instagram superó las **23.000 reproducciones** y los **800 me gusta**.

---

## Tres formas de crear

| Modo | Para qué sirve |
|---|---|
| **Fácil** | Escribes una idea y VFS se ocupa de todo |
| **IA** | Revisas el guion y eliges qué se ve en cada escena |
| **Director** | Das las instrucciones: qué decir, qué mostrar, tono, ritmo y formato |

En los tres, lo que escribe la persona manda sobre lo que decide la IA.

---

## Un equipo de agentes trabaja en cada vídeo

```mermaid
flowchart LR
  A["Tu idea"] --> B["Guionista"]
  R["Radar de tendencias"] -.-> B
  B --> C["Director<br/>decide cada escena"]
  C --> D["Productor<br/>voz, música y mezcla"]
  D --> E["Vídeo IA, imágenes<br/>y clips reales"]
  E --> F["Inspector<br/>revisa antes de montar"]
  F -- "escena floja" --> E
  F --> G["Montaje vertical"]
  G --> H["Vídeo y texto<br/>para publicar"]
```

Mientras trabajan, una **pantalla en vivo** muestra qué hace cada agente y permite elegir sin parar el vídeo, por ejemplo con qué imagen empezar.

---

## Qué hace

**Imagen**
- Tomas de vídeo generadas con IA, con cámara en movimiento, una acción clara y profundidad.
- Las ideas abstractas se cuentan con imágenes concretas: la felicidad puede ser alguien que baila solo en su cocina.
- Clips e imágenes de archivo de varias fuentes, elegidos mirándolos y no solo por su título.
- Fotos con efecto de profundidad, escenas 3D con Blender y dibujos animados para cifras y procesos.

**Personajes y series**
- **Protagonista:** un personaje propio que actúa dentro de las escenas y mantiene su aspecto.
- **Plantillas de serie:** el mismo reparto, estilo y tono en cada episodio.
- Personaje superpuesto, como presentador o cruzando la pantalla.

**Sonido y montaje**
- Voz narrada en el idioma del tema y música con su crédito.
- Subtítulos grandes sincronizados con la voz.
- Formato vertical 1080×1920, ritmo para redes y volumen al estándar de las plataformas.

**Antes y después del vídeo**
- **Radar:** una extensión de Chrome que estudia vídeos que funcionan y propone ideas a partir de sus ganchos, temas y audios.
- **Inspector:** revisa cada escena, cambia las que no cuentan la frase y pone nota al resultado.
- **Texto para publicar:** gancho, pregunta, llamada a compartir y etiquetas, listo para copiar.

---

## Con qué está hecho

| Parte | Tecnología |
|---|---|
| Estudio web | React, Vite, Tailwind |
| Motor local (Gateway) | Node.js, TypeScript, Fastify |
| Montaje | FFmpeg |
| 3D y animación | Blender |
| Vídeo con IA | LTX, Wan y otros motores intercambiables en Hugging Face, Kaggle o una GPU propia |
| Agentes | Varios modelos de lenguaje y visión, con relevo automático si uno falla |
| Radar | Extensión de Chrome (Manifest V3) |

Las claves se guardan solo en el PC del usuario, y los motores de pago tienen control de gasto. Más de 700 pruebas automáticas vigilan que los cambios no rompan lo que ya funciona.

---

## Cómo ha avanzado

| Etapa | Qué llegó |
|---|---|
| **Inicio** | Editor, montaje local, voz y música |
| **Modo Director** | Control de cada escena y clips elegidos mirándolos |
| **Vídeo con IA** | Tomas generadas dentro del montaje |
| **Calidad para redes** | Pantalla completa, subtítulos de impacto y volumen estándar |
| **Radar 10** | Rendimiento real de los vídeos de referencia |
| **Equipo de agentes** | Revisión de escenas, pantalla en vivo y texto para publicar |
| **Personajes y series** | Protagonistas que actúan y plantillas de episodios |
| **Ahora, en prueba** | Más movimiento, profundidad y variedad de cámara en todas las tomas |

---

## Sobre este repositorio

Este README presenta el **estado actual** del proyecto. El código que hay aquí es de una **versión anterior** y se deja como muestra: no incluye las últimas mejoras, como los personajes que actúan, las series o la pantalla en vivo de los agentes. El desarrollo sigue en privado.

¿Te interesa VFS? Abre un *issue* en este repositorio.
