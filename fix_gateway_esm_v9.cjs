const fs = require('node:fs');
const path = require('node:path');

const distServer = path.join(process.argv[2], 'viral-factory-gateway', 'dist', 'server.js');
const mark = '// VFS_GATEWAY_RADAR_V9';
let src = fs.readFileSync(distServer, 'utf8');
const idx = src.indexOf(mark);
if (idx !== -1) src = src.slice(0, idx).trimEnd();

const esmBlock = `
${mark}
(async function attachRadarV9RoutesEsm() {
  try {
    const fsMod = await import('node:fs');
    const pathMod = await import('node:path');
    const stateFile = pathMod.default.join(process.cwd(), 'data', 'radar-v9-state.json');
    const readState = () => {
      try { return JSON.parse(fsMod.default.readFileSync(stateFile, 'utf8')); }
      catch (_) { return { scan: null, library: [], formulaSummary: [], updatedAt: Date.now() }; }
    };
    const writeState = (st) => {
      try {
        fsMod.default.mkdirSync(pathMod.default.dirname(stateFile), { recursive: true });
        fsMod.default.writeFileSync(stateFile, JSON.stringify(st, null, 2), 'utf8');
      } catch (_) {}
    };
    globalThis.__VFS_RADAR_V9_STORE__ = { readState, writeState };
  } catch (_) {}
})();
`;

fs.writeFileSync(distServer, src + '\n' + esmBlock + '\n', 'utf8');
console.log('GATEWAY_ESM_FIXED_OK');
