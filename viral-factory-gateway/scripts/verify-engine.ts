// Prueba tecnica CONTROLADA de un motor del catalogo: comprueba, genera UN clip, lo verifica y deja un informe.
// No se ejecuta sola ni en las pruebas automaticas. Por defecto es un ENSAYO: no genera nada.
//
//   npx tsx scripts/verify-engine.ts --engine wan-2.2                       (ensayo: estado + sonda sin coste)
//   npx tsx scripts/verify-engine.ts --engine wan-2.2 --confirm-generate    (genera UN clip de 4 s)
//   npx tsx scripts/verify-engine.ts --record-evidence <informe.json> --human-reviewed
//
// Reglas: (1) un motor de pago exige ademas --i-authorize-paid y VF_ALLOW_PAID_VIDEO_ENGINES=1; (2) la evidencia
// que convierte un motor en "conectado y probado" solo se escribe con --human-reviewed, es decir, despues de que una
// persona haya VISTO el video; (3) nunca se imprimen claves.
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildGatewayApp } from '../src/app.js';
import { loadGatewayConfig } from '../src/core/config.js';
import { LOCAL_UPLOAD_DIR } from '../src/engines/render/ffmpeg-local.js';
import { assessClip, describeQc } from '../src/engines/render/clip-qc.js';
import { modelForRoute } from '../src/engines/video-catalog/director.js';
import { EngineRegistry } from '../src/engines/video-catalog/registry.js';
import type { EngineEvidence } from '../src/engines/video-catalog/types.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fail = (code: number, msg: string): never => {
  console.error(msg);
  process.exit(code);
};

async function recordEvidence(reportFile: string): Promise<void> {
  if (!flag('human-reviewed')) fail(2, 'Para registrar la evidencia debes haber visto el video y pasar --human-reviewed.');
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf-8')) as { engineId: string; videoFile: string; sha256: string; qc: { ok: boolean }; prompt: string; generatedAt: string };
  if (!report.qc?.ok) fail(2, 'El QC automatico marco alertas en este video: no se registra como evidencia.');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(report.videoFile)).digest('hex');
  if (sha !== report.sha256) fail(2, 'El video cambio desde el informe (SHA-256 distinto).');
  const target = process.env.VF_VIDEO_EVIDENCE_FILE;
  if (!target) fail(2, 'Define VF_VIDEO_EVIDENCE_FILE (ruta del archivo de evidencia) antes de registrar.');
  const list: EngineEvidence[] = fs.existsSync(target!) ? JSON.parse(fs.readFileSync(target!, 'utf-8')) : [];
  const entry: EngineEvidence = { engineId: report.engineId, videoFile: report.videoFile, sha256: sha, verifiedAt: new Date().toISOString(), verifiedBy: 'ffprobe+clip-qc', humanReviewed: true, prompt: report.prompt };
  fs.writeFileSync(target!, `${JSON.stringify([...list.filter((e) => e.engineId !== entry.engineId), entry], null, 2)}\n`);
  console.log(`Evidencia registrada para ${report.engineId} en ${target}.`);
}

async function main(): Promise<void> {
  const rec = arg('record-evidence');
  if (rec) return recordEvidence(rec);
  const engineId = arg('engine');
  if (!engineId) fail(1, 'Indica --engine <id del catalogo>.');
  const config = loadGatewayConfig(process.env);
  const g = await buildGatewayApp(config, { stateFilePath: null });
  try {
    const registry = new EngineRegistry({ config, keyPool: g.ctx.keyPool, render: g.ctx.renderEngine });
    const entry = registry.catalog.find((e) => e.id === engineId);
    if (!entry) return fail(1, `Motor desconocido: ${engineId}.`);
    const opt = registry.routeOptions(entry)[0];
    const st = registry.statusOf(entry);
    console.log(`Motor: ${entry.name}\nEstado: ${st.state}\n${st.reason}`);
    if (!opt || (opt.s.state !== 'configured' && opt.s.state !== 'connected_no_video')) {
      if (st.missing.length) console.log(`Falta: ${st.missing.join('; ')}`);
      return fail(2, 'El motor no esta conectado: no se genera nada.');
    }
    const auth = { authorization: `Bearer ${config.licenses[0]?.token}` };
    const chk = await g.app.inject({ method: 'POST', url: `/v1/engines/${engineId}/check`, headers: auth });
    console.log(`Sonda sin coste: ${JSON.stringify(chk.json().checks)}`);
    if (!flag('confirm-generate')) {
      console.log('ENSAYO: no se genero nada. Anade --confirm-generate para generar UN clip.');
      return;
    }
    if (opt.r.paid && !(flag('i-authorize-paid') && config.videoEngines.allowPaid)) {
      return fail(3, 'Esta via es de PAGO: requiere --i-authorize-paid y VF_ALLOW_PAID_VIDEO_ENGINES=1. No se genera nada.');
    }
    const model = modelForRoute(entry, opt.r, config);
    const prompt = arg('prompt') || 'a red fox walking through snow at dawn, soft light, cinematic';
    const post = await g.app.inject({
      method: 'POST', url: '/v1/render/video', headers: auth,
      payload: { provider: opt.r.via, model, prompt, duration: Number(arg('duration')) || 4, aspectRatio: '9:16' },
    });
    if (post.statusCode !== 202) return fail(4, `El Gateway rechazo el envio (HTTP ${post.statusCode}): ${post.json().error || ''}`);
    const jobId = post.json().job.id as string;
    console.log(`Trabajo enviado: ${jobId}`);
    const deadline = Date.now() + 15 * 60_000;
    let job = post.json().job;
    while (job.status !== 'completed' && job.status !== 'failed' && Date.now() < deadline) {
      await sleep(5000);
      job = (await g.app.inject({ method: 'GET', url: `/v1/render/jobs/${jobId}`, headers: auth })).json().job;
      console.log(`  ${job.status} ${job.progress ?? ''}%`);
    }
    if (job.status !== 'completed') return fail(5, `El trabajo no termino bien: ${job.status} ${job.error || ''}`);
    const src = path.join(LOCAL_UPLOAD_DIR, path.basename(String(job.outputUrl)));
    const outDir = path.resolve(arg('out') || path.join('data', 'engine-verification'));
    fs.mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const videoFile = path.join(outDir, `${engineId}_${stamp}.mp4`);
    fs.copyFileSync(src, videoFile);
    const qc = await assessClip(videoFile, { ffmpegBin: config.ffmpegBin });
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(videoFile)).digest('hex');
    const reportFile = path.join(outDir, `${engineId}_${stamp}.json`);
    fs.writeFileSync(reportFile, `${JSON.stringify({ engineId, route: opt.r.via, model, prompt, generatedAt: new Date().toISOString(), videoFile, sha256, qc, note: 'Pendiente de revision humana: mira el video y, si corresponde a la descripcion, registra la evidencia.' }, null, 2)}\n`);
    console.log(`Video: ${videoFile}\nSHA-256: ${sha256}\nQC: ${describeQc(qc)}\nInforme: ${reportFile}`);
    console.log(`PENDIENTE: revisa el video. Si es correcto: npx tsx scripts/verify-engine.ts --record-evidence "${reportFile}" --human-reviewed`);
  } finally {
    await g.app.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message.replace(/(Bearer|Key)\s+\S+/g, '$1 [REDACTADO]') : String(e));
  process.exit(1);
});
