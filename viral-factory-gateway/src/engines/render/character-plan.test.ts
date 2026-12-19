import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planCharacterOverlays, decideCharacterFallback } from './character-overlay-bridge.js';

// PNG 4x4 mínimo válido (RGBA)
const PNG_4X4 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAEAQMAAACTPww9AAAAA1BMVEX/AAAZ4gk3AAAAAXRSTlMAQObYZgAAAApJREFUCNdjYAAAAAIAAeIhvDMAAAAASUVORK5CYII=', 'base64');
// Reglas reales del Gateway (planSceneOverlays las carga de <gatewayDir>/vfs-overlay-rules.json)
const REAL_GATEWAY = fileURLToPath(new URL('../../../', import.meta.url));

function makeGateway(opts: { png?: boolean; chars?: Array<{ id: string; name: string; file: string }> } = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-charplan-'));
  fs.mkdirSync(path.join(dir, 'assets', 'characters'), { recursive: true });
  fs.copyFileSync(path.join(REAL_GATEWAY, 'vfs-overlay-rules.json'), path.join(dir, 'vfs-overlay-rules.json'));
  fs.copyFileSync(path.join(REAL_GATEWAY, 'contextual-overlay.mjs'), path.join(dir, 'contextual-overlay.mjs'));
  fs.copyFileSync(path.join(REAL_GATEWAY, 'overlay-render-hook.mjs'), path.join(dir, 'overlay-render-hook.mjs'));
  const chars = opts.chars ?? [{ id: 'c1', name: 'Uno', file: 'uno.png' }];
  fs.writeFileSync(path.join(dir, 'assets', 'characters', 'manifest.json'), JSON.stringify({ characters: chars.map((c) => ({ ...c, mode: 'auto', enabled: true })) }));
  if (opts.png !== false) for (const c of chars) if (!path.isAbsolute(c.file)) fs.writeFileSync(path.join(dir, 'assets', 'characters', c.file), PNG_4X4);
  return dir;
}

const two = [{ text: 'Mira esto con calma', durationSec: 5 }, { text: 'Y ahora el resumen final', durationSec: 5 }];

test('mode none → sin overlays', async () => {
  const r = await planCharacterOverlays(two, { id: 'c1', mode: 'none' }, undefined, makeGateway());
  assert.deepEqual(r.overlays, []);
});

test('2 escenas de 5 s con auto → 2 overlays con startSec acumulado', async () => {
  const r = await planCharacterOverlays(two, { id: 'c1', mode: 'auto' }, undefined, makeGateway());
  assert.equal(r.overlays.length, 2);
  assert.ok(r.overlays[1].startSec >= 5);
  assert.ok(r.overlays[0].endSec <= 5);
  assert.equal(r.report.usedId, 'c1');
  assert.equal(r.report.scenes, 2);
  assert.ok(path.isAbsolute(r.overlays[0].assetPath));
});

test('id inexistente → usa el primero con aviso «ya no existe»', async () => {
  const r = await planCharacterOverlays(two, { id: 'borrado', mode: 'auto' }, undefined, makeGateway());
  assert.equal(r.overlays.length, 2);
  assert.equal(r.report.usedId, 'c1');
  assert.equal(r.report.requestedId, 'borrado');
  assert.match(r.report.note || '', /ya no existe/);
});

test('PNG que falta en disco → sin overlays y nota «sin personaje»', async () => {
  const r = await planCharacterOverlays(two, { id: 'c1', mode: 'auto' }, undefined, makeGateway({ png: false }));
  assert.deepEqual(r.overlays, []);
  assert.match(r.report.note || '', /sin personaje/);
});

test('escena de 2 s → sin overlay', async () => {
  const r = await planCharacterOverlays([{ text: 'Corto', durationSec: 2 }], { id: 'c1', mode: 'auto' }, undefined, makeGateway());
  assert.deepEqual(r.overlays, []);
});

test('beats [none, walk_across] → solo la escena 2 en walk_across', async () => {
  const r = await planCharacterOverlays(two, { id: 'c1', mode: 'auto' }, ['none', 'walk_across'], makeGateway());
  assert.equal(r.overlays.length, 1);
  assert.equal(r.overlays[0].mode, 'walk_across');
  assert.ok(r.overlays[0].startSec >= 5);
});

test('beat enter → pause_side', async () => {
  const r = await planCharacterOverlays(two, { id: 'c1', mode: 'walk_across' }, ['enter', undefined], makeGateway());
  assert.equal(r.overlays[0].mode, 'pause_side');
  assert.equal(r.overlays[1].mode, 'walk_across');
});

test('un PNG fuera de assets/characters se descarta con nota', async () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-out-'));
  fs.writeFileSync(path.join(outside, 'x.png'), PNG_4X4);
  const gw = makeGateway({ chars: [{ id: 'c1', name: 'Fuera', file: path.join(outside, 'x.png') }] });
  const r = await planCharacterOverlays(two, { id: 'c1', mode: 'auto' }, undefined, gw);
  assert.deepEqual(r.overlays, []);
  assert.match(r.report.note || '', /fuera/i);
});

test('scalePx se recorta para no invadir la banda de subtítulos (16:9)', async () => {
  const r = await planCharacterOverlays(two, { id: 'c1', mode: 'auto' }, undefined, makeGateway(), { width: 1920, height: 1080 });
  assert.ok(r.overlays.length > 0);
  for (const o of r.overlays) assert.ok(o.scalePx <= 799 - 24 - 40);
  const small = await planCharacterOverlays(two, { id: 'c1', mode: 'auto' }, undefined, makeGateway(), { width: 200, height: 360 });
  for (const o of small.overlays) assert.ok(o.scalePx <= Math.round(360 * 0.7) - 64);
});

test('decideCharacterFallback: reintenta sin personaje solo si había overlays', () => {
  assert.deepEqual(decideCharacterFallback(3, true), { retryWithoutCharacter: true, note: 'Personaje: se omitió (el render con personaje falló)' });
  assert.equal(decideCharacterFallback(0, true).retryWithoutCharacter, false);
  assert.equal(decideCharacterFallback(3, false).retryWithoutCharacter, false);
});

test('lado libre de la visión: none quita el personaje, left/right manda sobre el plan y sin dato queda como estaba', async () => {
  const dir = makeGateway();
  const plan = (sides?: Array<'left' | 'right' | 'none' | undefined>) => planCharacterOverlays(two, { id: 'c1', mode: 'auto' }, undefined, dir, undefined, sides);
  const base = (await plan()).overlays;
  const none = (await plan(['none', undefined])).overlays;
  assert.equal(none.length, 1);
  assert.ok(none[0].startSec >= 5);
  assert.equal(none[0].side, base[1].side);
  for (const side of ['left', 'right'] as const) assert.deepEqual((await plan([side, side])).overlays.map((o) => o.side), [side, side]);
});
