# Clips de vídeo GENERATIVO gratis con Kaggle → Viral Factory Studio

**Estado honesto:** el lado VFS (generar el cuaderno, importar los clips, mezclarlos con el resto de métodos) está probado en Linux con clips falsos. **El cuaderno de Kaggle NO se ha ejecutado nunca** (Claude no tiene GPU ni acceso a Kaggle/Hugging Face desde su entorno): puede necesitar ajustes la primera vez. Hasta que lo corras tú, no hay ningún vídeo generativo real verificado.

## Pasos (Windows, PowerShell; Node ya lo tienes)
1. Escribe tu guion en `guion.txt` (el Gateway debe estar encendido).
2. `$env:VF_TOKEN="<tu token>"` (no lo pegues en chats) y, en esta carpeta: `node make_notebook.mjs --script guion.txt --aspect 9:16`
   → crea `vfs_kaggle_clips.ipynb` y `scenes.json`. **Edita los prompts `visual` de `scenes.json`** (mejor en inglés; el modelo entiende peor el español) y, si los cambiaste, regenera: `node make_notebook.mjs --scenes scenes.json`.
3. En kaggle.com: cuenta gratis + verificar teléfono → *Create → New Notebook → File → Import Notebook* (sube el `.ipynb`). En el panel derecho: **Accelerator = GPU T4 x2 (o P100)** e **Internet = On**. *Run All*.
4. Cuando termine, pestaña **Output** → descarga `vfs_clips.zip`.
5. `node import_clips.mjs --script guion.txt --clips vfs_clips.zip --aspect 9:16 --out video_final.mp4`
   → sube cada `clip_NN.mp4` a su escena; las escenas sin clip van en modo **auto** (imagen IA + 2.5D si configuraste Cloudflare, stock o texto). Imprime qué se usó en cada escena.

## Lo que NO sé (y debes comprobar)
- Tiempo por clip en la T4: sin medir. Con `enable_model_cpu_offload` y 30 pasos, podría ir de minutos a decenas de minutos por clip; si es demasiado, baja `STEPS` o el número de escenas.
- Si `bfloat16` funciona bien en T4 (sin soporte nativo): si falla o sale negro, cambia `DTYPE = "float16"`.
- La licencia del modelo para uso comercial (D2): revísala en su página de Hugging Face antes de publicar.
- La cuota gratuita de Kaggle (~30 h de GPU/semana según el informe de investigación) puede cambiar.
- Los clips son de ~4–6 s y 480p; el Gateway los reescala y los repite en bucle si la escena dura más.
