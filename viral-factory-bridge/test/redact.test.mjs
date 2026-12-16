import test from 'node:test';
import assert from 'node:assert/strict';
import { createRedactor, containsSecret, scrubEnv, isSensitiveKey } from '../src/redact.mjs';

// Todas las "claves" son FICTICIAS y se construyen por partes para no parecer credenciales reales en el repositorio.
const F = {
  groq: ['gsk', '_', 'Zq8Lm2Xp7Vb4Nc1Rt6Yh3Jk9Wd5'].join(''),
  openai: ['sk', '-proj-', 'Ab12Cd34Ef56Gh78Ij90Kl12'].join(''),
  google: ['AI', 'zaSy', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'].join(''),
  gh: ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join(''),
  jwt: ['eyJ', 'hbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0NTY3', '.', 'c2lnbmF0dXJlX2ZpY3RpY2lh'].join(''),
  bridge: ['vfb1', '.', 'eyJ2IjoxLCJqdGkiOiJhYmMifQ', '.', 'c2ln-ZmFsc2FfZGVfcHJ1ZWJhcw'].join(''),
};

test('redacta formatos de credenciales conocidos', () => {
  const r = createRedactor();
  for (const [n, v] of Object.entries(F)) { const out = r.redactString(`antes ${v} después`); assert.ok(!out.includes(v), n); assert.ok(out.includes('[REDACTADO]'), n); assert.ok(out.startsWith('antes ') && out.endsWith(' después'), `conserva el contexto (${n})`); }
  assert.ok(!r.redactString('-----BEGIN PRIVATE KEY-----\nMIIabc123\n-----END PRIVATE KEY-----').includes('MIIabc'));
  assert.equal(r.redactString('Authorization: Bearer abcdefghijklmnop123456').includes('abcdefghijklmnop'), false);
  assert.equal(r.redactString('https://usuario:claveSecreta99@host.local/x').includes('claveSecreta99'), false);
});

test('redacta KEY=valor, JSON y valores exactos registrados; no toca texto normal', () => {
  const r = createRedactor({ secrets: ['VALOR_EXACTO_QUE_NO_TIENE_FORMATO'] });
  assert.equal(r.redactString('GROQ_API_KEYS=zzzz1234abcd').includes('zzzz1234abcd'), false);
  assert.equal(r.redactString('LICENSE_TOKENS=abc-def-1234').includes('abc-def-1234'), false);
  assert.equal(r.redactString('{"apiKey":"abcd1234efgh","otro":1}').includes('abcd1234efgh'), false);
  assert.ok(!r.redactString('x VALOR_EXACTO_QUE_NO_TIENE_FORMATO y').includes('VALOR_EXACTO'));
  const normal = 'PORT=8787\nHOST=127.0.0.1\nfunción con acentos y números 12345';
  assert.equal(r.redactString(normal), normal);
  r.addSecret('OTRO_VALOR_REGISTRADO_DESPUES'); assert.ok(!r.redactString('OTRO_VALOR_REGISTRADO_DESPUES').includes('OTRO'));
});

test('redacta objetos anidados y claves sensibles sin alterar el resto', () => {
  const r = createRedactor();
  const o = r.redact({ ok: true, n: 3, password: 'x1234567', nested: { token: 'abc12345', nombre: 'Ana', lista: [{ secret: 'zz998877' }, `valor ${F.groq}`] } });
  assert.equal(o.ok, true); assert.equal(o.n, 3); assert.equal(o.password, '[REDACTADO]'); assert.equal(o.nested.token, '[REDACTADO]'); assert.equal(o.nested.nombre, 'Ana'); assert.equal(o.nested.lista[0].secret, '[REDACTADO]');
  assert.ok(!JSON.stringify(o).includes(F.groq));
  assert.equal(isSensitiveKey('GROQ_API_KEY'), true); assert.equal(isSensitiveKey('puerto'), false);
});

test('containsSecret detecta credenciales y no marca texto corriente', () => {
  assert.equal(containsSecret(`const k = "${F.groq}"`), true); assert.equal(containsSecret(F.google), true); assert.equal(containsSecret('const x = 1; // sin secretos'), false); assert.equal(containsSecret('gsk_corto'), false);
});

test('scrubEnv no hereda claves ni tokens del entorno del puente', () => {
  const env = scrubEnv({ PATH: '/bin', HOME: '/h', GROQ_API_KEY: 'zz', MI_TOKEN: 't', SECRET_X: '1', ADMIN_API_KEY: 'a', WEBHOOK_SECRET: 'w', NODE_ENV: 'test' }, { EXTRA: '1' });
  assert.deepEqual(Object.keys(env).sort(), ['EXTRA', 'HOME', 'NODE_ENV', 'PATH']);
});

test('scrubEnv en Windows: Path/SystemRoot llegan con el nombre canónico y nada arbitrario ni sensible', () => {
  const env = scrubEnv({
    Path: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe', PATHEXT: '.EXE', 'ProgramFiles(x86)': 'C:\\PF86', temp: 'C:\\t',
    Groq_Api_Key: 'zz', github_token: 't', Admin_Api_Key: 'a', OTRA_VARIABLE_CUALQUIERA: '1', USERNAME: 'x', ComputerName: 'pc',
  }, { GIT_TERMINAL_PROMPT: '0' }, { platform: 'win32' });
  assert.deepEqual(Object.keys(env).sort(), ['COMSPEC', 'GIT_TERMINAL_PROMPT', 'PATH', 'PATHEXT', 'PROGRAMFILES(X86)', 'SYSTEMROOT', 'TEMP']);
  assert.equal(env.PATH, 'C:\\Windows\\System32'); assert.ok(!('Path' in env));
  assert.ok(!JSON.stringify(env).match(/zz|"a"/), 'ninguna clave se hereda');
});

test('scrubEnv en Windows: variantes de mayúsculas de PATH son deterministas (gana el nombre canónico)', () => {
  assert.equal(scrubEnv({ Path: 'uno', PATH: 'dos', path: 'tres' }, {}, { platform: 'win32' }).PATH, 'dos');
  assert.equal(scrubEnv({ Path: 'uno', path: 'tres' }, {}, { platform: 'win32' }).PATH, 'uno');
  assert.deepEqual(Object.keys(scrubEnv({ Path: 'uno', PATH: 'dos' }, {}, { platform: 'win32' })), ['PATH']);
});

test('scrubEnv en POSIX: conserva PATH tal cual y descarta lo sensible y lo arbitrario', () => {
  const env = scrubEnv({ PATH: '/bin', HOME: '/h', TMPDIR: '/t', LANG: 'C', GITHUB_TOKEN: 't', AWS_SECRET_ACCESS_KEY: 's', DB_PASSWORD: 'p', FOO: '1' }, {}, { platform: 'linux' });
  assert.equal(env.PATH, '/bin'); assert.deepEqual(Object.keys(env).sort(), ['HOME', 'LANG', 'PATH', 'TMPDIR']);
});

test('scrubEnv usa el entorno real del proceso: conserva PATH y no filtra variables sensibles ni arbitrarias', () => {
  process.env.VFB_TEST_API_KEY = 'valor-sensible-de-prueba'; process.env.VFB_TEST_ARBITRARIA = '1';
  try {
    const env = scrubEnv(process.env);
    assert.ok(typeof env.PATH === 'string' && env.PATH.length > 0, 'PATH presente con ese nombre exacto');
    assert.ok(!('VFB_TEST_API_KEY' in env) && !('VFB_TEST_ARBITRARIA' in env));
    assert.ok(Object.keys(env).every((k) => !/(key|token|secret|password)/i.test(k)));
  } finally { delete process.env.VFB_TEST_API_KEY; delete process.env.VFB_TEST_ARBITRARIA; }
});

test('rendimiento lineal: archivos grandes y entradas adversas no cuelgan el redactor', () => {
  const r = createRedactor();
  const casos = { 'texto plano 1,5 MB': 'a'.repeat(1_500_000), 'palabras clave repetidas': 'token '.repeat(200_000), 'claves sin valor': 'api_key=\n'.repeat(150_000), 'URLs repetidas': '://a'.repeat(300_000), 'espacios tras clave': `secret${' '.repeat(1_000_000)}x`, 'Bearer repetido': 'Bearer ab '.repeat(100_000), 'mezcla': 'KEY=valor_largo_1234 '.repeat(60_000) };
  for (const [n, s] of Object.entries(casos)) {
    const t0 = performance.now(); r.redactString(s); containsSecret(s); const ms = performance.now() - t0;
    assert.ok(ms < 1500, `${n}: ${Math.round(ms)} ms`);
  }
});

test('redacta varias claves en una misma línea y conserva comillas y separadores', () => {
  const r = createRedactor(); const out = r.redactString('{"apiKey":"abcd1234efgh","token":"zzzz9999yyyy","puerto":8787} SECRET_X=pppp1111, GEMINI_API_KEYS="kkkk2222"');
  for (const v of ['abcd1234efgh', 'zzzz9999yyyy', 'pppp1111', 'kkkk2222']) assert.ok(!out.includes(v), v);
  assert.ok(out.includes('"puerto":8787') && out.includes('"apiKey":"[REDACTADO]"'));
});
