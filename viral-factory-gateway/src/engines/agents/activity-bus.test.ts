import test from 'node:test';
import assert from 'node:assert/strict';
import { ActivityBus } from './activity-bus.js';

test('buffer de 200 por licencia y seq creciente', () => {
  const bus = new ActivityBus();
  for (let i = 0; i < 205; i++) bus.emit({ licenseId: 'A', text: `e${i}` });
  const ev = bus.since('A', 0);
  assert.equal(ev.length, 200);
  assert.equal(ev[0].text, 'e5');
  assert.ok(ev[1].seq > ev[0].seq);
  assert.equal(bus.since('A', ev[198].seq).length, 1);
});

test('otra licencia no ve nada', () => {
  const bus = new ActivityBus();
  bus.emit({ licenseId: 'A', text: 'hola' });
  assert.equal(bus.since('B', 0).length, 0);
});

test('text redactado y recortado a 240', () => {
  const bus = new ActivityBus();
  const e = bus.emit({ licenseId: 'A', text: 'clave sk-abc1234567890abcdefghij fin' });
  assert.ok(!e.text.includes('sk-abc1234567890abcdefghij'));
  const long = bus.emit({ licenseId: 'A', text: 'x'.repeat(500) });
  assert.ok(long.text.length <= 240);
  assert.ok(typeof long.at === 'string');
});

test('subscribe entrega y unsubscribe detiene', () => {
  const bus = new ActivityBus();
  const got: string[] = [];
  const off = bus.subscribe('A', (e) => got.push(e.text));
  bus.emit({ licenseId: 'A', text: 'uno' });
  bus.emit({ licenseId: 'B', text: 'otra' });
  off();
  bus.emit({ licenseId: 'A', text: 'dos' });
  assert.deepEqual(got, ['uno']);
});
