// Mide los vídeos de prueba de una carpeta: node scripts/medir-videos.mjs <carpeta> [ffmpeg]
// Espera <nombre>.mp4, <nombre>-job.json y <nombre>-inspection.json. Solo lee.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [dir, ffmpeg = process.env.FFMPEG_BIN || 'ffmpeg'] = process.argv.slice(2);
if (!dir) { console.error('Uso: node scripts/medir-videos.mjs <carpeta> [ffmpeg]'); process.exit(1); }
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
const probe = (file, filter, kind) => spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', file, kind === 'a' ? '-vn' : '-an', kind === 'a' ? '-af' : '-vf', filter, '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 }).stderr || '';

for (const mp4 of fs.readdirSync(dir).filter((f) => f.endsWith('.mp4')).sort()) {
  const name = mp4.slice(0, -4);
  const file = path.join(dir, mp4);
  const job = read(`${name}-job.json`);
  const ins = read(`${name}-inspection.json`)?.body?.inspection;
  const r = job?.result ?? {};
  const lufs = probe(file, 'ebur128=framelog=quiet', 'a').match(/Summary:[\s\S]*?I:\s*(-?[\d.]+) LUFS/)?.[1];
  const black = [...probe(file, 'blackdetect=d=0.4:pix_th=0.08', 'v').matchAll(/black_duration:([\d.]+)/g)].reduce((a, m) => a + Number(m[1]), 0);
  const cuts = [...probe(file, "select='gt(scene,0.12)',showinfo", 'v').matchAll(/pts_time:([\d.]+)/g)].length;
  const dur = Number(r.totalDurationSec) || 0;
  const src = r.sceneSources ?? [];
  console.log(`\n== ${name}`);
  console.log(`Inspector: ${ins?.score ?? '-'} (${ins?.usedAi ? 'IA' : 'reglas'}, ${ins?.evidence?.framesChecked ?? 0} fotogramas)`);
  console.log(`Duración: ${dur.toFixed(1)} s | LUFS: ${lufs ?? '-'} | negro: ${black.toFixed(1)} s | cortes visibles: ${cuts} (plano medio ≤ ${(dur / (cuts + 1)).toFixed(1)} s)`);
  console.log(`Producción: ${job ? Math.round((new Date(job.updatedAt) - new Date(job.createdAt)) / 1000) : '-'} s | rehechas: ${(r.preflight?.retried ?? []).map((i) => i + 1).join(', ') || 'ninguna'}`);
  for (const s of src) {
    const pf = r.preflight?.scenes?.find((x) => x.scene === s.scene - 1);
    const text = r.timeline?.scenes?.[s.scene - 1]?.narration ?? '';
    console.log(`  ${s.scene}. ${s.used}${s.visualPick ? ` elegido ${s.visualPick.score}` : ''}${pf ? ` | revisión ${pf.unreviewed ? 'sin mirar' : pf.score}${pf.freeSide ? ` lado ${pf.freeSide}` : ''}` : ''}${s.enhanced ? ` | ${s.enhanced.join(', ')}` : ''} | «${text.slice(0, 60)}» ← ${String(s.credit ?? s.fallbackReason ?? '').slice(0, 70)}`);
  }
  for (const i of ins?.issues ?? []) console.log(`  ! escena ${i.scene + 1}: ${i.kind} ${i.severity} — ${i.detail}`);
}
