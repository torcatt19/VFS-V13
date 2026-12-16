import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGatewayConfig } from '../../core/config.js';
import { buildGatewayApp } from '../../app.js';

const TOKEN = 'vf_intent_tok_2026';
const H = { authorization: `Bearer ${TOKEN}` };

test('Director: instrucciones pegadas → 422 con la idea (no se narra); mezcla → se quitan las órdenes', async () => {
  const cfg = loadGatewayConfig({ NODE_ENV: 'test', LICENSE_TOKENS: `${TOKEN}:pro:100` });
  const { app } = await buildGatewayApp(cfg);
  try {
    const bad = await app.inject({ method: 'POST', url: '/v1/director/produce', headers: H, payload: { text: 'Hazme un vídeo de 30 segundos sobre el ahorro para jóvenes, con música épica.', purpose: 'viral', platform: 'vertical' } });
    assert.equal(bad.statusCode, 422);
    const b = bad.json();
    assert.equal(b.code, 'LOOKS_LIKE_INSTRUCTIONS');
    assert.equal(b.targetDurationSec, 30);
    assert.match(b.idea, /ahorro para jóvenes/);

    const mixed = await app.inject({ method: 'POST', url: '/v1/director/brief', headers: H, payload: { text: 'El vídeo debe ser vertical y durar 40 segundos.\nAhorrar no es privarse. Es decidir a dónde va tu dinero. Empieza apartando un poco cada semana.', purpose: 'viral', platform: 'vertical' } });
    assert.equal(mixed.statusCode, 200, mixed.body);
    const m = mixed.json();
    assert.ok(m.sceneTexts.every((t: string) => !/vídeo debe/i.test(t)));
    assert.match(m.sceneTexts.join(' '), /Ahorrar no es privarse/);

    const ok = await app.inject({ method: 'POST', url: '/v1/director/brief', headers: H, payload: { text: 'Haz esto cada mañana. Pon tu alarma diez minutos antes. Usa ese tiempo para planear tu día.', purpose: 'viral', platform: 'vertical' } });
    assert.equal(ok.statusCode, 200);
    assert.match(ok.json().sceneTexts.join(' '), /Pon tu alarma/);

    const sc = await app.inject({ method: 'POST', url: '/v1/director/script', headers: H, payload: { idea: 'el ahorro para jóvenes', purpose: 'viral', durationSec: 45 } });
    assert.equal(sc.statusCode, 200);
    assert.equal(sc.json().source, 'plantilla'); // sin IA de texto en la prueba
  } finally {
    await app.close();
  }
});
