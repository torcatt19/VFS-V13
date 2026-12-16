// SIMULACIÓN de Cloudflare Workers AI (FLUX.1 schnell). NO genera imágenes con IA: dibuja una ilustración procedural según
// las palabras del prompt (scenegen.cjs) y la devuelve con el formato JSON que VFS espera ({success, result:{image:base64}}).
// Valida ruta y cabecera Bearer; usa un token FALSO (SIMULATED_*). Puerto 9103.
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { render } = require('./scenegen.cjs'); const { spawnSync } = require('child_process');
const PORT = Number(process.env.CFMOCK_PORT || 9103), TOKEN = process.env.CFMOCK_TOKEN || 'SIMULATED_CF_TOKEN_not_real';
const DIR = path.join(__dirname, 'sim', 'cf'); fs.mkdirSync(DIR, { recursive: true });
const LOG = path.join(__dirname, 'sim', 'requests.jsonl'); let queue = Promise.resolve();
http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (!/^\/client\/v4\/accounts\/[A-Za-z0-9_-]+\/ai\/run\/@cf\/black-forest-labs\/flux-1-schnell$/.test(req.url || '')) return send(404, { success: false });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { success: false });
    let prompt = ''; try { prompt = String(JSON.parse(Buffer.concat(chunks).toString()).prompt || ''); } catch {}
    queue = queue.then(async () => {
      const id = crypto.randomBytes(4).toString('hex'), mp4 = path.join(DIR, `s_${id}.mp4`), jpg = path.join(DIR, `s_${id}.jpg`);
      const motif = await render(prompt, 1024, 1024, 2, 4, mp4);
      spawnSync('ffmpeg', ['-v', 'error', '-y', '-sseof', '-0.3', '-i', mp4, '-frames:v', '1', '-q:v', '2', jpg]);
      fs.appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), engine: 'cloudflare-sim', motif, prompt: prompt.slice(0, 80) }) + '\n');
      send(200, { success: true, result: { image: fs.readFileSync(jpg).toString('base64') } });
    }).catch((e) => send(500, { success: false, error: String(e).slice(0, 100) }));
  });
}).listen(PORT, '127.0.0.1', () => console.log('cfmock en', PORT));
