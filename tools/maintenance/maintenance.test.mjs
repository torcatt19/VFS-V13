import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { detect, buildCandidates, readFfmpegBinFromEnvFile, probe } from './verify-ffmpeg.mjs';
import { planQuarantine, applyQuarantine } from './quarantine.mjs';
import { checkProject } from './check-project.mjs';

const tmp = (p = 'vfm-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const w = (root, rel, c = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); return f; };
const posix = process.platform !== 'win32';
const fake = (dir, name, banner, code = 0) => { const f = path.join(dir, name); fs.writeFileSync(f, `#!/bin/sh\nif [ "$1" = "-version" ]; then echo "${banner}"; exit ${code}; fi\nif [ "$1" = "-hide_banner" ] && [ "$2" = "-encoders" ]; then echo "Encoders:"; echo " V....D libx264              H.264"; echo " A....D aac                  AAC"; exit 0; fi\nif [ "$1" = "-hide_banner" ] && [ "$2" = "-hwaccels" ]; then echo "Hardware acceleration methods:"; echo "cuda"; exit 0; fi\nexit 0\n`, { mode: 0o755 }); return f; };

test('ffmpeg: detecta ffmpeg y ffprobe falsos, versión, codificadores y aceleración', { skip: !posix }, async () => {
  const d = tmp(); const ff = fake(d, 'ffmpeg', 'ffmpeg version 9.1-test Copyright'); fake(d, 'ffprobe', 'ffprobe version 9.1-test Copyright');
  const r = await detect({ env: { PATH: '' }, extraCandidates: [ff] });
  assert.equal(r.ok, true); assert.equal(r.ffmpeg.version, '9.1-test'); assert.equal(r.ffprobe.version, '9.1-test');
  assert.equal(r.capabilities.encoders.libx264, true); assert.equal(r.capabilities.encoders.libx265, false); assert.deepEqual(r.capabilities.hwaccels, ['cuda']);
  fs.rmSync(d, { recursive: true, force: true });
});

test('ffmpeg: rechaza binarios que fallan o no son ffmpeg, y reporta incompleto sin ffprobe', { skip: !posix }, async () => {
  const d = tmp(); const roto = fake(d, 'ffmpeg-roto', 'ffmpeg version 1', 3); const otro = fake(d, 'otro', 'hola mundo');
  assert.equal((await probe(roto, 'ffmpeg')).works, false); assert.match((await probe(otro, 'ffmpeg')).reason, /no parece/); assert.equal((await probe(path.join(d, 'nada'), 'ffmpeg')).found, false);
  const ff = fake(d, 'ffmpeg', 'ffmpeg version 9.1-test'); const r = await detect({ env: { PATH: '' }, extraCandidates: [roto, otro, ff] });
  assert.equal(r.ffmpeg.path, ff); assert.equal(r.ok, false); assert.equal(r.ffprobe.works, false);
  assert.equal((await detect({ env: { PATH: '' } })).ffmpeg, null); fs.rmSync(d, { recursive: true, force: true });
});

test('ffmpeg: del .env solo se lee la línea FFMPEG_BIN (nunca otras variables)', () => {
  const d = tmp(); const f = w(d, '.env', 'GROQ_API_KEYS=FICTICIA_999\nFFMPEG_BIN="C:\\ruta\\ffmpeg.exe"\nOTRA=1\n');
  assert.equal(readFfmpegBinFromEnvFile(f), 'C:\\ruta\\ffmpeg.exe'); assert.equal(readFfmpegBinFromEnvFile(path.join(d, 'no.env')), null);
  const c = buildCandidates({ root: path.join(d, 'x'), env: { PATH: '' }, platform: 'win32' }); assert.ok(c.some((x) => x.path.endsWith(path.join('ffmpeg', 'bin', 'ffmpeg.exe')))); assert.equal(JSON.stringify(c).includes('FICTICIA'), false);
  fs.rmSync(d, { recursive: true, force: true });
});

test('ffmpeg real del sistema (si existe)', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 }, async () => {
  const r = await detect({}); assert.equal(r.ok, true); assert.match(r.ffmpeg.version, /\d/);
});

function proyecto() {
  const r = tmp('vfp-'); const g = (f, c) => w(r, f, c);
  g('package.json', '{}'); g('vite.config.ts'); g('index.html'); g('tsconfig.json', '{}'); g('src/App.tsx'); g('src/main.tsx'); g('viral-factory-gateway/package.json', '{}'); g('viral-factory-gateway/src/server.ts');
  g('viral-factory-gateway/config/engines.json', '{}'); g('viral-factory-extension/manifest.json', '{}'); g('viral-factory-userscript/viral-factory-studio-gateway.user.js'); g('Encender Viral Factory.bat', '@echo off\r\n');
  g('.gitignore', '.env*\n!.env.example\n'); g('.env.example', 'A=1\n'); return r;
}

test('cuarentena: simulación no toca nada; --apply mueve con copia verificada, fuera del proyecto', () => {
  const base = tmp(); const root = path.join(base, 'Proyecto'); fs.mkdirSync(root); fs.cpSync(proyecto(), root, { recursive: true });
  w(root, 'public/assets/aistudio/.env_abc', 'FICTICIO_NO_REAL'); w(root, 'public/assets/aistudio/ok.js', 'ok'); w(root, 'viral-factory-gateway/cd', ''); w(root, 'viral-factory-gateway/tsc', 'NO ESTA VACIO'); w(root, 'dist/.env', 'FICT2');
  const plan = planQuarantine(root); assert.deepEqual(plan.map((p) => p.rel).sort(), ['dist/.env', 'public/assets/aistudio/.env_abc', 'viral-factory-gateway/cd']);
  assert.ok(fs.existsSync(path.join(root, 'public/assets/aistudio/.env_abc')), 'planificar no mueve');
  const r = applyQuarantine(root, plan, { stamp: 'T1' }); assert.deepEqual(r.failed, []); assert.equal(r.moved.length, 3);
  assert.equal(fs.existsSync(path.join(root, 'public/assets/aistudio/.env_abc')), false); assert.equal(fs.existsSync(path.join(root, 'public/assets/aistudio/ok.js')), true); assert.equal(fs.existsSync(path.join(root, 'viral-factory-gateway/tsc')), true, 'archivo no vacío intacto');
  assert.equal(fs.readFileSync(path.join(r.destRoot, 'public/assets/aistudio/.env_abc'), 'utf8'), 'FICTICIO_NO_REAL'); assert.equal(path.dirname(path.dirname(r.destRoot)), base, 'la cuarentena queda FUERA del proyecto');
  assert.equal(fs.readFileSync(path.join(r.destRoot, 'REGISTRO.json'), 'utf8').includes('FICTICIO'), false, 'el registro no contiene contenidos');
  assert.deepEqual(planQuarantine(root), []); fs.rmSync(base, { recursive: true, force: true });
});

test('cuarentena: no sigue enlaces simbólicos', () => {
  const base = tmp(); const root = path.join(base, 'P'); fs.mkdirSync(root); w(root, 'package.json', '{}'); const fuera = w(base, 'fuera/.env', 'NO_TOCAR');
  try { fs.mkdirSync(path.join(root, 'public')); fs.symlinkSync(path.join(base, 'fuera'), path.join(root, 'public', 'enlace'), 'dir'); } catch { fs.rmSync(base, { recursive: true, force: true }); return; }
  assert.deepEqual(planQuarantine(root), []); assert.equal(fs.readFileSync(fuera, 'utf8'), 'NO_TOCAR'); fs.rmSync(base, { recursive: true, force: true });
});

test('check-project: proyecto sano pasa; cada defecto se detecta', () => {
  const r = proyecto(); assert.equal(checkProject(r).ok, true, JSON.stringify(checkProject(r).checks.filter((c) => !c.ok)));
  const falla = (mut, id) => { const p = proyecto(); mut(p); const c = checkProject(p); assert.equal(c.ok, false, id); assert.equal(c.checks.find((x) => x.id === id).ok, false, id); fs.rmSync(p, { recursive: true, force: true }); };
  falla((p) => fs.rmSync(path.join(p, 'src/App.tsx')), 'archivos_requeridos');
  falla((p) => w(p, 'package.json', '{roto'), 'json_validos');
  falla((p) => w(p, 'Encender Viral Factory.bat', '```bat\n@echo off\n```\n'), 'bat_sin_marcas_markdown');
  falla((p) => fs.writeFileSync(path.join(p, '.env.example'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('A=1\n')])), 'env_example_codificacion');
  falla((p) => w(p, '.env.example', '# extensiÃ³n\n'), 'env_example_codificacion');
  falla((p) => w(p, 'public/assets/aistudio/.env_x'), 'sin_credenciales_servibles');
  falla((p) => w(p, 'viral-factory-gateway/cd', ''), 'sin_archivos_accidentales');
  falla((p) => w(p, '.gitignore', 'node_modules/\n'), 'gitignore_protege_env');
  w(r, '.env.example', 'extensión con acentos: Orígenes, Ñ, ¿qué?\n'); assert.equal(checkProject(r).ok, true, 'UTF-8 correcto no es un falso positivo'); fs.rmSync(r, { recursive: true, force: true });
});
