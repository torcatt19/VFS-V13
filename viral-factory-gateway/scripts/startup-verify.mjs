import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const GW_DIR = path.resolve(__dirname, '..');
const ENV_PATH = path.join(GW_DIR, '.env');
const ENV_EXAMPLE_PATH = path.join(GW_DIR, '.env.example');
const ENGINES_PATH = path.join(GW_DIR, 'config', 'engines.json');

function parseDotEnv(content) {
  const map = new Map();
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    map.set(key, val);
  }
  return map;
}

function countKeys(envMap, ...names) {
  const seen = new Set();
  for (const name of names) {
    const raw = envMap.get(name) || process.env[name] || '';
    for (const part of raw.split(/[\r\n,;]+/)) {
      const clean = part.trim();
      if (clean && !clean.startsWith('replace_with_') && !clean.startsWith('your_')) {
        seen.add(clean);
      }
    }
  }
  return seen.size;
}

function resolveFirstLicenseToken(envMap) {
  const raw = envMap.get('LICENSE_TOKENS') || process.env.LICENSE_TOKENS || 'Ant.1998:pro:5000';
  for (const entry of raw.split(/[\r\n,;]+/)) {
    const token = entry.split(':')[0]?.trim();
    if (token) return token;
  }
  return 'Ant.1998';
}

function ensureEnvFile() {
  if (!fs.existsSync(ENV_PATH)) {
    if (fs.existsSync(ENV_EXAMPLE_PATH)) {
      fs.copyFileSync(ENV_EXAMPLE_PATH, ENV_PATH);
      console.log('[PREFLIGHT] Se creo viral-factory-gateway\\.env desde .env.example.');
      console.log('[AVISO] Agrega tus API keys reales dentro de viral-factory-gateway\\.env para activar los motores cloud.');
    } else {
      console.log('[AVISO] No se encontro .env ni .env.example en viral-factory-gateway.');
    }
  }
  if (!fs.existsSync(ENV_PATH)) return new Map();
  return parseDotEnv(fs.readFileSync(ENV_PATH, 'utf8'));
}

function checkFfmpegBinary(ffmpegBin) {
  const bin = ffmpegBin || process.env.FFMPEG_BIN || 'ffmpeg';
  try {
    const versionOut = execFileSync(bin, ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const firstLine = versionOut.split(/\r?\n/)[0] || 'ffmpeg ok';
    const hasLibx264 = versionOut.includes('libx264');
    const hasLibass = versionOut.includes('libass');
    console.log(`[OK] FFmpeg listo: ${firstLine}`);
    console.log(`     Path: ${bin} (libx264=${hasLibx264 ? 'SI' : 'NO'}, libass=${hasLibass ? 'SI' : 'NO'})`);
    return true;
  } catch (err) {
    console.log(`[WARN] No se pudo ejecutar FFmpeg (${bin}): ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

function runPreflight() {
  const envMap = ensureEnvFile();

  if (fs.existsSync(ENGINES_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(ENGINES_PATH, 'utf8'));
      const videoList = parsed?.engines?.render?.videoPriority?.join(', ') || 'auto';
      const ttsList = parsed?.engines?.render?.ttsPriority?.join(', ') || 'auto';
      console.log(`[OK] engines.json cargado.`);
      console.log(`     Prioridad Video M4: ${videoList}`);
      console.log(`     Prioridad Voz TTS : ${ttsList}`);
    } catch (err) {
      console.log(`[WARN] engines.json invalido: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  checkFfmpegBinary(process.env.FFMPEG_BIN || envMap.get('FFMPEG_BIN'));

  const aiCount =
    countKeys(envMap, 'GROQ_API_KEYS', 'GROQ_API_KEY') +
    countKeys(envMap, 'SAMBANOVA_API_KEYS', 'SAMBANOVA_API_KEY') +
    countKeys(envMap, 'NVIDIA_API_KEYS', 'NVIDIA_API_KEY', 'NVIDIA_NIM_API_KEY') +
    countKeys(envMap, 'HUGGINGFACE_API_KEYS', 'HUGGINGFACE_API_KEY', 'HF_TOKEN') +
    countKeys(envMap, 'OPENROUTER_API_KEYS', 'OPENROUTER_API_KEY') +
    countKeys(envMap, 'GEMINI_API_KEYS', 'GEMINI_API_KEY', 'GOOGLE_API_KEY') +
    countKeys(envMap, 'CEREBRAS_API_KEYS', 'CEREBRAS_API_KEY') +
    countKeys(envMap, 'MISTRAL_API_KEYS', 'MISTRAL_API_KEY') +
    countKeys(envMap, 'DEEPSEEK_API_KEYS', 'DEEPSEEK_API_KEY') +
    countKeys(envMap, 'OPENAI_API_KEYS', 'OPENAI_API_KEY');

  const mediaCount =
    countKeys(envMap, 'PEXELS_API_KEYS', 'PEXELS_API_KEY') +
    countKeys(envMap, 'PIXABAY_API_KEYS', 'PIXABAY_API_KEY') +
    countKeys(envMap, 'UNSPLASH_ACCESS_KEYS', 'UNSPLASH_ACCESS_KEY') +
    countKeys(envMap, 'COVERR_API_KEYS', 'COVERR_API_KEY') +
    countKeys(envMap, 'FREESOUND_API_KEYS', 'FREESOUND_API_KEY') +
    countKeys(envMap, 'GIPHY_API_KEY', 'GIPHY_API_KEYS');

  const videoCount =
    countKeys(envMap, 'JSON2VIDEO_API_KEYS', 'JSON2VIDEO_API_KEY') +
    countKeys(envMap, 'APIFRAME_API_KEYS', 'APIFRAME_API_KEY') +
    countKeys(envMap, 'REPLICATE_API_KEYS', 'REPLICATE_API_KEY', 'REPLICATE_API_TOKENS', 'REPLICATE_API_TOKEN') +
    countKeys(envMap, 'SHOTSTACK_API_KEYS', 'SHOTSTACK_API_KEY');

  const ytKeys = countKeys(envMap, 'YOUTUBE_DATA_API_KEY', 'YOUTUBE_DATA_API_KEYS');

  console.log(
    `[ENV] Llaves detectadas -> M1 YouTube: ${ytKeys} | M2 LLMs: ${aiCount} | M3 Stock: ${mediaCount} | M4 Video IA: ${videoCount} (+ Edge TTS, Windows Local y FFmpeg $0)`
  );
}

async function pollUrl(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (res.ok || res.status < 500) return res;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  return null;
}

async function runWaitAndVerify() {
  const envMap = fs.existsSync(ENV_PATH) ? parseDotEnv(fs.readFileSync(ENV_PATH, 'utf8')) : new Map();
  const port = Number(envMap.get('PORT') || process.env.PORT || 8787);
  const gwUrl = `http://127.0.0.1:${port}`;
  const studioUrl = 'http://127.0.0.1:3000';
  const token = resolveFirstLicenseToken(envMap);

  console.log(`[WAIT] Esperando Gateway (${gwUrl}/v1/health) y Web Studio (${studioUrl})...`);
  const [gwRes, studioRes] = await Promise.all([
    pollUrl(`${gwUrl}/v1/health`, 30000),
    pollUrl(studioUrl, 30000),
  ]);

  if (!gwRes) {
    console.log(`[ERROR] El Gateway en ${gwUrl} no respondio en 30s. Revisa su ventana de consola.`);
    process.exitCode = 1;
  } else {
    const health = await gwRes.json().catch(() => ({}));
    const aiActive = Array.isArray(health?.engines?.ai?.configuredProviders)
      ? health.engines.ai.configuredProviders.join(', ')
      : 'ninguno';
    console.log(`[OK] Gateway :${port} en linea (v${health.contractVersion || '2.1.0'})`);
    console.log(`     IA M2 activa: ${aiActive || 'ninguno'}`);

    try {
      const probeRes = await fetch(`${gwUrl}/v1/health/providers`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ resetCooldowns: true }),
        signal: AbortSignal.timeout(20000),
      });
      if (probeRes.ok) {
        const probe = await probeRes.json();
        const activeList = (probe.providers || []).filter((p) => p.status === 'active');
        const failedList = (probe.providers || []).filter((p) => p.configured && p.status !== 'active');
        console.log(
          `[MOTORES] Activos: ${activeList.length}/${probe?.summary?.configured ?? activeList.length} comprobados`
        );
        for (const item of activeList) {
          const tag = item.kind === 'local_runtime' ? 'Local' : 'API';
          console.log(`  + [${item.engine}] ${item.label} (${tag}, ${item.latencyMs}ms)`);
        }
        for (const item of failedList) {
          console.log(`  ! [${item.engine}] ${item.label}: ${item.messageEs || item.status}`);
        }
      } else {
        console.log(`[WARN] Validacion de proveedores HTTP ${probeRes.status}. Revisa LICENSE_TOKENS en .env.`);
      }
    } catch (err) {
      console.log(`[WARN] No se pudo completar /v1/health/providers: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (!studioRes) {
    console.log(`[WARN] Web Studio (:3000) aun esta iniciando o tuvo un bloqueo. Revisa su ventana.`);
  } else {
    console.log(`[OK] Web Studio listo en http://localhost:3000`);
  }
}

const mode = process.argv.includes('--wait') ? 'wait' : 'preflight';
if (mode === 'wait') {
  await runWaitAndVerify();
} else {
  runPreflight();
}
