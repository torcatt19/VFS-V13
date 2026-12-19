(() => {
  const STORAGE_KEY = "vfs_characters_catalog_v1";
  const SELECTED_KEY = "vfs_selected_character_id_v1";

  function readLocalList() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeLocalList(list) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  }

  function getSelectedId() {
    return localStorage.getItem(SELECTED_KEY) || "";
  }

  function setSelectedId(id) {
    if (id) localStorage.setItem(SELECTED_KEY, id);
    else localStorage.removeItem(SELECTED_KEY);
  }

  async function syncWithGateway(item) {
    const bases = [window.VFS_GATEWAY_URL, "http://127.0.0.1:8787", "http://localhost:8787"].filter(Boolean);
    for (const base of bases) {
      try {
        const res = await fetch(`${String(base).replace(/\/+$/, "")}/api/characters`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(item)
        });
        if (res.ok) return await res.json();
      } catch {
        // Si el gateway aun no tiene la ruta o esta apagado, se conserva en localStorage sin fallar
      }
    }
    return null;
  }

  function mountCharacterBar(targetSelector) {
    const existing = document.getElementById("vfs-universal-character-bar");
    if (existing) return existing;

    const host =
      (targetSelector && document.querySelector(targetSelector)) ||
      document.querySelector("[data-vfs-character-slot]") ||
      document.body;
    if (!host) return null;

    const bar = document.createElement("div");
    bar.id = "vfs-universal-character-bar";
    bar.style.cssText =
      "display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 10px;margin:8px 0;" +
      "border:1px solid rgba(148,163,184,0.35);border-radius:10px;background:rgba(15,23,42,0.88);" +
      "color:#f8fafc;font-family:system-ui,sans-serif;font-size:12px;z-index:9999;";

    const btnAdd = document.createElement("button");
    btnAdd.type = "button";
    btnAdd.textContent = "+ Añadir personaje";
    btnAdd.style.cssText =
      "padding:6px 12px;border-radius:7px;border:1px solid #38bdf8;background:#0284c7;" +
      "color:#ffffff;font-weight:600;cursor:pointer;";

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/png,image/webp";
    fileInput.style.display = "none";

    const selectChar = document.createElement("select");
    selectChar.style.cssText =
      "padding:6px 10px;border-radius:7px;border:1px solid #475569;background:#1e293b;color:#f8fafc;";

    const selectMode = document.createElement("select");
    selectMode.style.cssText =
      "padding:6px 10px;border-radius:7px;border:1px solid #475569;background:#1e293b;color:#f8fafc;";
    [
      ["auto", "Modo: Automático (contexto VFS)"],
      ["pause_side", "Modo: Pausa lateral"],
      ["walk_across", "Modo: Cruce en escena con espacio"],
      ["none", "Modo: Desactivado"]
    ].forEach(([val, label]) => {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      selectMode.appendChild(opt);
    });

    const statusSpan = document.createElement("span");
    statusSpan.style.cssText = "color:#94a3b8;font-size:11px;";

    function refreshUI(preferredId) {
      const list = readLocalList();
      const activeId = preferredId !== undefined ? preferredId : getSelectedId();
      selectChar.innerHTML = `<option value="">Sin personaje (solo si aplica o apagado)</option>`;
      for (const c of list) {
        const opt = document.createElement("option");
        opt.value = c.id;
        opt.textContent = c.name || c.fileName || c.id;
        if (c.id === activeId) opt.selected = true;
        selectChar.appendChild(opt);
      }
      const chosen = list.find((c) => c.id === selectChar.value) || null;
      window.VFS_ACTIVE_CHARACTER = chosen;
      window.VFS_CHARACTER_MODE = selectMode.value;
      statusSpan.textContent = chosen
        ? `Activo: ${chosen.name}`
        : "Sin personaje fijo seleccionado";
      window.dispatchEvent(new CustomEvent("vfs:character-changed", {
        detail: { character: chosen, mode: selectMode.value }
      }));
    }

    btnAdd.addEventListener("click", () => fileInput.click());

    fileInput.addEventListener("change", (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        const id = `char_${Date.now()}`;
        const cleanName = file.name.replace(/\.(png|webp)$/i, "");
        const item = {
          id,
          name: cleanName,
          fileName: file.name,
          mode: selectMode.value,
          enabled: true,
          dataUrl: String(reader.result || "")
        };
        const next = [...readLocalList(), item];
        writeLocalList(next);
        setSelectedId(id);
        refreshUI(id);
        statusSpan.textContent = `Añadido: ${cleanName}`;
        await syncWithGateway(item);
      };
      reader.readAsDataURL(file);
      ev.target.value = "";
    });

    selectChar.addEventListener("change", () => {
      setSelectedId(selectChar.value);
      refreshUI(selectChar.value);
    });

    selectMode.addEventListener("change", () => {
      refreshUI(selectChar.value);
    });

    bar.append(btnAdd, fileInput, selectChar, selectMode, statusSpan);
    host.prepend(bar);
    refreshUI();
    return bar;
  }

  window.VFS_CHARACTER_MANAGER = {
    mount: mountCharacterBar,
    getAll: readLocalList,
    getActive: () => window.VFS_ACTIVE_CHARACTER || null,
    getMode: () => window.VFS_CHARACTER_MODE || "auto"
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => mountCharacterBar());
  } else {
    mountCharacterBar();
  }
})();
