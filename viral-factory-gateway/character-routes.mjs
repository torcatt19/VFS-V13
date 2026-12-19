import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadCharacterCatalog, addCharacterToCatalog } from "./contextual-overlay.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function stripBom(str) {
  return String(str || "").replace(/^\uFEFF/, "");
}

// Quitar fondo con rembg (gratis, local). Si no está o falla, el personaje se guarda tal cual.
import { spawn } from "node:child_process";
const TOOLS_DIR = path.join(__dirname, "..", "tools");
export function findRembg() {
  const exe = path.join(TOOLS_DIR, "pyenv", "Scripts", process.platform === "win32" ? "rembg.exe" : "rembg");
  return fs.existsSync(exe) ? exe : null;
}
export function removeBackgroundInPlace(pngPath, timeoutMs = 180000) {
  return new Promise((resolve) => {
    const off = String(process.env.VF_FREE_TOOLS || "auto").toLowerCase() === "off";
    const exe = findRembg();
    if (off || !exe || !fs.existsSync(pngPath)) return resolve(false);
    const out = pngPath.replace(/\.png$/i, "") + ".nobg.png";
    const env = { ...process.env, U2NET_HOME: path.join(TOOLS_DIR, "rembg-models") };
    const child = spawn(exe, ["i", "-m", "u2net", pngPath, out], { shell: false, stdio: "ignore", env, windowsHide: true });
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(false); }, timeoutMs);
    child.on("error", () => { clearTimeout(timer); resolve(false); });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        if (code === 0 && fs.existsSync(out) && fs.statSync(out).size > 1000) {
          const orig = pngPath.replace(/\.png$/i, "") + ".original.png";
          if (!fs.existsSync(orig)) fs.copyFileSync(pngPath, orig);
          fs.renameSync(out, pngPath);
          return resolve(true);
        }
      } catch {}
      try { fs.rmSync(out, { force: true }); } catch {}
      resolve(false);
    });
  });
}

function sendJson(reply, statusCode, payload) {
  if (reply && typeof reply.code === "function" && typeof reply.send === "function") {
    return reply.code(statusCode).send(payload);
  }
  if (reply && typeof reply.status === "function" && typeof reply.json === "function") {
    return reply.status(statusCode).json(payload);
  }
  return payload;
}

export function registerCharacterRoutes(app, gatewayDir = __dirname) {
  if (!app || typeof app.get !== "function" || typeof app.post !== "function") {
    throw new Error("registerCharacterRoutes requiere una instancia HTTP con .get y .post");
  }

  const baseDir = gatewayDir || __dirname;
  const charDir = path.join(baseDir, "assets", "characters");
  const manifestFile = path.join(charDir, "manifest.json");

  app.get("/api/characters", async (_req, reply) => {
    try {
      let rawManifest = { characters: [] };
      if (fs.existsSync(manifestFile)) {
        rawManifest = JSON.parse(stripBom(fs.readFileSync(manifestFile, "utf8")));
      }
      const catalog = loadCharacterCatalog(baseDir);
      return sendJson(reply, 200, {
        ok: true,
        characters: catalog.characters,
        manifest: rawManifest
      });
    } catch (err) {
      return sendJson(reply, 500, { ok: false, error: err?.message || String(err) });
    }
  });

  // Miniatura de un personaje del catálogo. Solo sirve archivos que loadCharacterCatalog resuelve Y que están dentro
  // de assets/characters (nunca rutas arbitrarias del manifiesto).
  app.get("/api/characters/:id/image", async (req, reply) => {
    try {
      const id = String(req.params?.id ?? "");
      const catalog = loadCharacterCatalog(baseDir);
      const hit = catalog.characters.find((c) => c.id === id);
      if (!hit) return sendJson(reply, 404, { ok: false, error: "Personaje no encontrado" });
      const full = path.resolve(hit.fullPath);
      const root = path.resolve(charDir) + path.sep;
      const ext = path.extname(full).toLowerCase();
      const types = { ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };
      if (!full.startsWith(root) || !types[ext] || !fs.existsSync(full)) {
        return sendJson(reply, 404, { ok: false, error: "Imagen no disponible" });
      }
      const buf = fs.readFileSync(full);
      return reply.code(200).header("cache-control", "no-cache").type(types[ext]).send(buf);
    } catch (err) {
      return sendJson(reply, 500, { ok: false, error: err?.message || String(err) });
    }
  });

  app.post("/api/characters", async (req, reply) => {
    try {
      const body = req.body || {};
      const base64Png = body.base64Png || body.dataUrl || "";
      if (!base64Png) {
        return sendJson(reply, 400, { ok: false, error: "Falta base64Png o dataUrl" });
      }
      const created = addCharacterToCatalog(baseDir, {
        name: body.name,
        fileName: body.fileName,
        base64Png,
        mode: body.mode || "auto"
      });
      let backgroundRemoved = false;
      if (body.keepBackground !== true && created?.file) {
        backgroundRemoved = await removeBackgroundInPlace(path.join(charDir, created.file));
      }
      return sendJson(reply, 201, { ok: true, character: created, backgroundRemoved });
    } catch (err) {
      return sendJson(reply, 500, { ok: false, error: err?.message || String(err) });
    }
  });

  // Quitar el fondo a un personaje que ya está en el catálogo (se guarda copia .original.png).
  app.post("/api/characters/:id/remove-background", async (req, reply) => {
    try {
      const id = req.params?.id;
      const c = loadCharacterCatalog(baseDir).characters.find((x) => x.id === id);
      if (!c) return sendJson(reply, 404, { ok: false, error: "Personaje no encontrado" });
      const ok = await removeBackgroundInPlace(c.fullPath);
      return sendJson(reply, ok ? 200 : 503, { ok, backgroundRemoved: ok, ...(ok ? {} : { error: "No se pudo quitar el fondo (rembg no disponible o falló)." }) });
    } catch (err) {
      return sendJson(reply, 500, { ok: false, error: err?.message || String(err) });
    }
  });

  if (typeof app.delete === "function") {
    app.delete("/api/characters/:id", async (req, reply) => {
      try {
        if (!fs.existsSync(manifestFile)) {
          return sendJson(reply, 404, { ok: false, error: "manifest.json no encontrado" });
        }
        const data = JSON.parse(stripBom(fs.readFileSync(manifestFile, "utf8")));
        const list = Array.isArray(data.characters) ? data.characters : [];
        const id = req.params?.id;
        const target = list.find((c) => c.id === id);
        if (!target) {
          return sendJson(reply, 404, { ok: false, error: "Personaje no encontrado" });
        }
        data.characters = list.filter((c) => c.id !== id);
        fs.writeFileSync(manifestFile, JSON.stringify(data, null, 2), "utf8");
        if (target.file && !String(target.file).includes("..")) {
          const imgPath = path.join(charDir, path.basename(target.file));
          if (fs.existsSync(imgPath) && path.basename(imgPath) !== "personaje_vfs_limpio.png") {
            fs.unlinkSync(imgPath);
          }
        }
        return sendJson(reply, 200, { ok: true, deletedId: id });
      } catch (err) {
        return sendJson(reply, 500, { ok: false, error: err?.message || String(err) });
      }
    });
  }
}
