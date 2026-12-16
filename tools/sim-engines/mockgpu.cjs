// SIMULACIÓN de servidores de motores de vídeo (remote_gpu y ComfyUI). NO genera vídeo con IA:
// fabrica con FFmpeg un clip procedural en movimiento para comprobar enrutado, descarga, QC y ensamblado.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const DIR = path.join(__dirname, 'sim', 'clips'); fs.mkdirSync(DIR, { recursive: true });
const LOG = path.join(__dirname, 'sim', 'requests.jsonl');
const PAL = [['0x0b1d3a','0x1e90ff','0x7b2ff7','0x00e5ff'],['0x2a0f0a','0xff6a00','0xffc400','0xb3261e'],['0x06251f','0x00c48c','0x3ddc97','0x0a5c7a'],['0x1a0b2e','0xff2e93','0x6a00f4','0x00d4ff'],['0x0d1117','0x5a6b8c','0xc7d2e8','0x2b3a55'],['0x2b1b0e','0xe8a33d','0xf4d58d','0x8c3b1c']];
const log = (o) => fs.appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n');
const { render } = require('./scenegen.cjs'); let queue = Promise.resolve();
function makeClip(engine, prompt, w, h, dur, fps, done) {
  const id = crypto.randomBytes(5).toString('hex'); const out = path.join(DIR, `${engine}_${id}.mp4`);
  queue = queue.then(() => render(prompt, w, h, dur, fps, out).then((m) => { log({ engine, motif: m, out: path.basename(out) }); done(out); }).catch((e) => done(null, String(e))));
}
function dims(aspect, res) { const s = 480; const l = Math.round(s*16/9/16)*16; return aspect==='16:9'?{w:l,h:s}:aspect==='1:1'?{w:s,h:s}:{w:s,h:l}; }
const jobs = new Map(); let wanCount = 0; const FAIL_NTH = Number(process.env.SIM_WAN_FAIL_NTH || 0);
function json(res, code, o) { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); }
function body(req) { return new Promise(r => { let b=''; req.on('data', d => b += d); req.on('end', () => { try { r(JSON.parse(b||'{}')); } catch { r({}); } }); }); }
function serveFile(res, f) { if (!f || !fs.existsSync(f)) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(f).size }); fs.createReadStream(f).pipe(res); }

// ---- remote_gpu (Wan 2.2 simulado) :9101 ----
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'POST' && u.pathname === '/v1/videos') {
    const b = await body(req); const { w, h } = dims(b.aspectRatio); wanCount++; const id = 'wan' + crypto.randomBytes(4).toString('hex');
    jobs.set(id, { status: 'processing' }); log({ engine: 'wan-2.2 (remote_gpu SIM)', prompt: b.prompt, aspect: b.aspectRatio, durationSec: b.durationSec });
    if (FAIL_NTH && wanCount === FAIL_NTH) { log({ engine: 'wan-2.2 (remote_gpu SIM)', forcedFailure: true }); jobs.set(id, { status: 'failed' }); return json(res, 200, { id, status: 'queued' }); }
    makeClip('wan', String(b.prompt||''), w, h, Number(b.durationSec)||5, 24, (f) => jobs.set(id, f ? { status: 'completed', file: f } : { status: 'failed' }));
    return json(res, 200, { id, status: 'queued' });
  }
  const m = /^\/v1\/videos\/([\w-]+)$/.exec(u.pathname);
  if (m && req.method === 'GET') { const j = jobs.get(m[1]); if (!j) return json(res, 404, {}); return json(res, 200, j.status === 'completed' ? { status: 'completed', progress: 100, videoUrl: `http://127.0.0.1:9101/files/${path.basename(j.file)}` } : { status: j.status, progress: 50, ...(j.status==='failed'?{error:'sim failed'}:{}) }); }
  const f = /^\/files\/([\w.-]+)$/.exec(u.pathname); if (f) return serveFile(res, path.join(DIR, f[1]));
  if (req.method === 'DELETE') return json(res, 200, { ok: true });
  res.writeHead(404); res.end();
}).listen(9101, '127.0.0.1', () => console.log('remote_gpu SIM :9101'));

// ---- ComfyUI (LTX 2.5 simulado) :9102 ----
const hist = new Map();
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'GET' && u.pathname === '/system_stats') return json(res, 200, { system: { sim: true } });
  if (req.method === 'GET' && u.pathname === '/queue') return json(res, 200, { queue_running: [], queue_pending: [] });
  if (req.method === 'POST' && u.pathname === '/prompt') {
    const b = await body(req); const g = b.prompt || {}; let text = '', w = 480, h = 848, frames = 81;
    for (const n of Object.values(g)) { const i = n.inputs || {}; if (typeof i.text === 'string') text = i.text; if (i.width) w = i.width; if (i.height) h = i.height; if (i.length) frames = i.length; }
    const id = 'ltx' + crypto.randomBytes(4).toString('hex'); log({ engine: 'ltx-2.5 (ComfyUI SIM)', prompt: text, size: `${w}x${h}`, frames });
    hist.set(id, null); makeClip('ltx', text, w, h, Math.max(2, (frames - 1) / 16), 16, (f) => hist.set(id, f));
    return json(res, 200, { prompt_id: id, number: 1, node_errors: {} });
  }
  const m = /^\/history\/([\w-]+)$/.exec(u.pathname);
  if (m) { const f = hist.get(m[1]); if (!f) return json(res, 200, {}); return json(res, 200, { [m[1]]: { status: { completed: true, status_str: 'success' }, outputs: { 3: { videos: [{ filename: path.basename(f), subfolder: '', type: 'output' }] } } } }); }
  if (u.pathname === '/view') return serveFile(res, path.join(DIR, path.basename(u.searchParams.get('filename') || '')));
  res.writeHead(404); res.end();
}).listen(9102, '127.0.0.1', () => console.log('ComfyUI SIM :9102'));
