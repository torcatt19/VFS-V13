# Stickman 3D (Blender)

Plantilla y scripts para renderizar el stickman con Blender en segundo plano.
Todavía **no** está conectado al Gateway: la integración (ruta «stickman 3D», elección por el Director IA, aviso en «Estado del equipo») va después de la fase de acabado profesional.

## Archivos

- `build_stickman.py`: crea `stickman.blend`, que contiene el muñeco con esqueleto, la cámara ortográfica 9:16 y los materiales planos.
- `stickman_anims.py`: biblioteca de animaciones: `idle`, `talk`, `explain`, `point`, `walk`, `surprise`, `celebrate`, `think` y `shrug`.
- `render_stickman.py`: renderiza un clip en forma de secuencia PNG. Hay que convertirlo con FFmpeg.
- `stickman.blend`: la plantilla generada.

## Uso

```powershell
$B = "C:\Users\LIDER2\Desktop\Nueva carpeta (3)\Viral Studio Factory\tools\blender-portable\blender-5.3.1-windows-x64\blender.exe"
& $B -b --factory-startup --python build_stickman.py
& $B -b stickman.blend --python render_stickman.py -- --anim talk --duration 3 --out C:\temp\frames
ffmpeg -framerate 30 -i C:\temp\frames\frame_%04d.png -c:v libx264 -pix_fmt yuv420p clip.mp4
```

### Opciones de `render_stickman.py`

| Opción | Valor por defecto |
|---|---|
| `--fps` | 30 |
| `--width` × `--height` | 1080 × 1920 |
| `--bg` | `f4efe6` (color hexadecimal) |
| `--transparent` | desactivada; PNG con canal alfa para superponer |
| `--scale` | 1.0 |
| `--engine` | `workbench` (plano, rápido); alternativa: `eevee` |

### Rendimiento

En este PC, con Workbench a 1080×1920, un clip de 2 s tarda unos 22 s.
