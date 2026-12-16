# PRUEBA HOY en tu PC (Windows) — Viral Studio Factory v11

**Esta carpeta no se probó en Windows.** Todo lo que sé viene de pruebas en Linux con motores simulados. Hoy la prueba real eres tú; este documento es para hacerla sin riesgo para lo que ya tienes.

## 0. Regla de oro: NO sobrescribas tu carpeta actual
Extrae el zip (es el proyecto completo, ~300 MB descomprimido) como una carpeta **nueva** (por ejemplo `Viral Studio Factory v7`) **al lado** de la actual, dentro de `Nueva carpeta (3)`. Así `Encender Viral Factory.bat` encuentra solo tu Node portable y tu FFmpeg, y tu proyecto actual queda intacto como respaldo.
- Esta carpeta trae el **Bridge de la base**, sin tus 12 cambios locales. No uses el Bridge de aquí; sigue con el tuyo.

## 1. Tu configuración (la haces tú; yo nunca veo tu `.env`)
1. Copia con el Explorador `viral-factory-gateway\.env` de tu carpeta actual a `viral-factory-gateway\` de la nueva.
2. Si no tienes uno: copia `.env.example` a `.env` y cambia solo `LICENSE_TOKENS=` por `LICENSE_TOKENS=Ant.1998:pro:5000` (o tu token). No hace falta ninguna clave de pago.

## 2. Encender
1. Si tienes la versión vieja encendida, ejecuta su `Apagar Viral Factory.bat`.
2. En la carpeta nueva: doble clic a `Encender Viral Factory.bat`. Este zip ya trae las dependencias (`node_modules` de Windows, las tuyas más el paquete `pg` que faltaba en el Gateway), así que no debería instalar nada; compila el Gateway y arranca. Si el .bat decide instalar algo, es normal y necesita Internet.
3. Se abre http://localhost:3000. Mira las dos ventanas negras (Gateway y Web Studio): si salen errores en rojo, cópialos.

## 3. Prueba automática (2 minutos)
En PowerShell, dentro de la carpeta nueva:
```
$env:VF_TOKEN="Ant.1998"
node tools\prueba-hoy\smoke.mjs
```
Cambia `Ant.1998` por tu token si usas otro. Comprueba salud, qué métodos tienes disponibles y produce `prueba_hoy.mp4` (3 escenas de texto, sin IA). Ábrelo: ¿se ve? ¿se oye música? ¿subtítulos legibles?

## 4. Prueba en el Studio (lo importante)
**Vía fácil (nueva en v9):** abre Crear vídeo → escribe o pega tu texto (o «Usar un ejemplo») → elige para qué es y dónde lo publicas → **Crear mi vídeo**. Verás qué decidió cada agente, el avance y, al final, el vídeo con un resumen honesto de lo que se usó. Si algo falla, reintenta solo con rutas más seguras. Novedades de v11: **«Solo tengo una idea»** (te escribe un borrador del guion), **«Qué puede hacer tu equipo hoy»** (semáforos de lo que está conectado), **«Mi marca»** (tu @, llamada a la acción, subtítulos y voz) y **«Retocar este vídeo»** (cambiar frases, «otra toma» por escena y voz). Todo lo de abajo es el **Modo avanzado**.

Studio → **Crear vídeo → Guion → vídeo por escenas**.
1. Pega un guion de 4–6 frases. Producir con todo en «Solo texto». Mira el resultado.
2. Escena 1 con **Mi imagen o clip** (sube una foto tuya) y escena 2 con **Automático**. Producir. En «De dónde salió cada escena» debe decir la verdad de lo que se usó.
3. Con voz activada, comprueba si suena (Edge necesita Internet; si falla, usa la de Windows) y si la música no tapa la voz.

## 5. Opcional hoy
- **Imagen IA gratis:** crea tu cuenta y token de Cloudflare Workers AI y añade al `.env` `CLOUDFLARE_ACCOUNT_ID=` y `CLOUDFLARE_API_TOKEN=` (reinicia el Gateway). El chip «Imagen IA + movimiento» se habilita. Prueba con una sola escena. Nunca pegues el token en un chat.
- **Vídeo generativo real (Kaggle):** `tools\kaggle-worker\LEEME.md`. Es la única ruta gratis a vídeo generado por IA; el cuaderno no se ha ejecutado nunca, así que puede pedir ajustes.

### Vídeo generativo desde el Studio (nuevo en v8, sin probar en GPU)
En «Guion → vídeo por escenas», abajo, abre **Vídeo generativo con IA gratis (Kaggle)**: 1 Preparar prompts (revisa los marcados) → 2 Descargar cuaderno → súbelo a kaggle.com (New Notebook → File → Import Notebook), Accelerator = GPU, Internet = On, Run All → descarga `vfs_clips.zip` → 3 Importar. Luego «Producir vídeo». Cuéntame qué falla en el cuaderno: es la primera vez que se ejecutaría.

## 6. Qué enviarme
Capturas del resultado, el texto de `smoke.mjs`, y los errores de las ventanas del Gateway/Studio. **Nunca** tu `.env`, tokens ni claves.

## 7. Si algo sale mal
Cierra con `Apagar Viral Factory.bat` y vuelve a usar tu carpeta anterior, que no tocaste. Nada de esto borra ni modifica tus archivos.
