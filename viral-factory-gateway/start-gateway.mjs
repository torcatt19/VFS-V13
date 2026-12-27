import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const cwd = process.cwd();
const entry = path.join(cwd, "dist", "server.js");
const envPath = path.join(cwd, ".env");

if (!fs.existsSync(entry)) {
  console.error(`[gw] No se encontró ${entry}. Ejecuta primero: npm run build`);
  process.exit(1);
}

const env = {
  ...process.env,
  PORT: process.env.PORT || "8787",
  HOST: process.env.HOST || "127.0.0.1",
};

if (fs.existsSync(envPath)) {
  for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      env[key] = val;
    }
  }
}

const ffmpegCandidates = [
  env.FFMPEG_PATH,
  path.resolve(cwd, "..", "ffmpeg", "bin", "ffmpeg.exe"),
  path.resolve(cwd, "..", "ffmpeg-9.1-essentials_build", "bin", "ffmpeg.exe"),
].filter(Boolean);

const ffmpegExe = ffmpegCandidates.find((p) => fs.existsSync(p));
if (ffmpegExe) {
  env.FFMPEG_PATH = ffmpegExe;
  const ffmpegBin = path.dirname(ffmpegExe);
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
  const currentPath = env[pathKey] || "";
  if (!currentPath.toLowerCase().includes(ffmpegBin.toLowerCase())) {
    env[pathKey] = `${ffmpegBin};${currentPath}`;
  }
}

let stopping = false;
let child = null;
let restartTimer = null;
let attempts = 0;

function start() {
  attempts += 1;
  console.log(`[gw] Iniciando dist/server.js en http://${env.HOST}:${env.PORT} (intento ${attempts})...`);
  child = spawn(process.execPath, [entry], {
    cwd,
    env,
    stdio: "inherit",
    windowsHide: true,
  });

  child.on("exit", (code, signal) => {
    child = null;
    if (stopping) {
      process.exit(0);
    }
    const delayMs = Math.min(10000, 1500 * attempts);
    console.error(`[gw] Proceso detenido (code=${code}, signal=${signal}). Reintentando en ${delayMs}ms...`);
    restartTimer = setTimeout(start, delayMs);
  });
}

function shutdown(sig) {
  if (stopping) return;
  stopping = true;
  if (restartTimer) clearTimeout(restartTimer);
  if (!child) process.exit(0);
  console.log(`[gw] Deteniendo con ${sig}...`);
  child.kill(sig);
  setTimeout(() => {
    if (child) child.kill("SIGKILL");
    process.exit(0);
  }, 5000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

start();
