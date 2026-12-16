import http from 'node:http';
import { startServer } from '../src/server.mjs';

export async function boot(bridge, opts = {}) {
  const s = await startServer(bridge, { host: '127.0.0.1', port: 0, ...opts });
  const call = (method, path, { token, body, headers = {}, raw, host } = {}) => new Promise((resolve, reject) => {
    const data = raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined;
    const h = { ...(host ? { host } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(data !== undefined && !('content-type' in headers) ? { 'content-type': 'application/json' } : {}), ...headers };
    if (data !== undefined) h['content-length'] = Buffer.byteLength(data);
    const req = http.request({ host: '127.0.0.1', port: s.port, method, path, headers: h }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* no JSON */ } resolve({ status: res.statusCode, headers: res.headers, json, text }); });
    });
    req.on('error', reject); if (data !== undefined) req.write(data); req.end();
  });
  return { ...s, call };
}
