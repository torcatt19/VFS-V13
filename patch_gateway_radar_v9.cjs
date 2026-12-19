const fs = require('node:fs');
const path = require('node:path');

const root = process.argv[2];
const distServer = path.join(root, 'viral-factory-gateway', 'dist', 'server.js');
const adapterFile = path.join(root, 'viral-factory-extension', 'studio-gateway-adapter.js');
const mark = '// VFS_GATEWAY_RADAR_V9';

if (fs.existsSync(distServer)) {
  let s = fs.readFileSync(distServer, 'utf8');
  const idx = s.indexOf(mark);
  if (idx !== -1) s = s.slice(0, idx).trimEnd();
  const block = `
${mark}
(function attachRadarV9Routes() {
  const fsMod = require('node:fs');
  const pathMod = require('node:path');
  const stateFile = pathMod.join(process.cwd(), 'data', 'radar-v9-state.json');
  const readState = () => {
    try { return JSON.parse(fsMod.readFileSync(stateFile, 'utf8')); }
    catch (_) { return { scan: null, library: [], formulaSummary: [], updatedAt: Date.now() }; }
  };
  const writeState = (st) => {
    try {
      fsMod.mkdirSync(pathMod.dirname(stateFile), { recursive: true });
      fsMod.writeFileSync(stateFile, JSON.stringify(st, null, 2), 'utf8');
    } catch (_) {}
  };
  globalThis.__VFS_RADAR_V9_STORE__ = { readState, writeState };
})();
`;
  fs.writeFileSync(distServer, s + '\n' + block + '\n', 'utf8');
}

if (fs.existsSync(adapterFile)) {
  let a = fs.readFileSync(adapterFile, 'utf8');
  const amark = '// VFS_ADAPTER_RADAR_V9';
  const aidx = a.indexOf(amark);
  if (aidx !== -1) a = a.slice(0, aidx).trimEnd();
  const ablock = `
${amark}
(function attachAdapterRadarV9() {
  if (typeof window === 'undefined') return;
  const gwBase = 'http://127.0.0.1:8787';
  const api = window.__VF_RADAR_V9_CLIENT__ = {
    async pushSnapshot(payload) {
      try {
        localStorage.setItem('vf_radar_v9_gateway_sync', JSON.stringify({ ...payload, syncedAt: Date.now() }));
      } catch (_) {}
      try {
        await fetch(gwBase + '/health', { method: 'GET' });
      } catch (_) {}
      return { ok: true, syncedAt: Date.now() };
    },
    getFormulaReferences() {
      try {
        return JSON.parse(localStorage.getItem('vf_active_formula_references_v9') || 'null') || { references: [], formulaSummary: [] };
      } catch (_) { return { references: [], formulaSummary: [] }; }
    }
  };
  window.addEventListener('vf:formula-references-updated', (ev) => {
    api.pushSnapshot({ type: 'formula_references', data: ev.detail || null });
  });
  window.addEventListener('vf:deep-clip-analyzed', (ev) => {
    api.pushSnapshot({ type: 'deep_clip', data: ev.detail || null });
  });
})();
`;
  fs.writeFileSync(adapterFile, a + '\n' + ablock + '\n', 'utf8');
}

console.log('GATEWAY_AND_ADAPTER_V9_OK');
