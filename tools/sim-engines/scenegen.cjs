// Generador PROCEDURAL de escenas animadas (Chromium + canvas 2D → FFmpeg). Es la "salida" del motor SIMULADO:
// ilustración en movimiento, NO vídeo generativo por IA.
const { chromium } = require('playwright'); const { spawn } = require('child_process'); const crypto = require('crypto');
let browserP; const getBrowser = () => (browserP ||= chromium.launch());
const MOTIFS = ['city', 'mountain', 'ocean', 'tech', 'growth', 'flow'];
function motifFor(prompt) {
  const t = String(prompt).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (/(ciudad|noche|calle|luces|urban)/.test(t)) return 'city';
  if (/(montan|amanecer|\bsol\b|cumbre|camino|viaje|horizonte)/.test(t)) return 'mountain';
  if (/(\bmar\b|playa|ola|oceano|agua)/.test(t)) return 'ocean';
  if (/(tecnolog|dato|\bred\b|\bredes\b|algoritmo|\bia\b|inteligencia|sistema|digital)/.test(t)) return 'tech';
  if (/(crec|metric|grafic|exito|mide|resultado|publica|constancia|semana)/.test(t)) return 'growth';
  if (/(idea|historia|cuenta|tension|futuro)/.test(t)) return 'flow';
  return MOTIFS[crypto.createHash('md5').update(t).digest()[0] % MOTIFS.length];
}
const PAGE = `<html><body style="margin:0;background:#000"><canvas id=c></canvas><script>
function RNG(s){return function(){s|=0;s=s+0x6D2B79F5|0;let t=Math.imul(s^s>>>15,1|s);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
let W,H,ctx,R,motif,seed,state={};
function init(w,h,m,s){const c=document.getElementById('c');c.width=W=w;c.height=H=h;ctx=c.getContext('2d');motif=m;seed=s;R=RNG(s);state={};setup()}
function lg(y0,y1,stops){const g=ctx.createLinearGradient(0,y0,0,y1);stops.forEach(([o,c])=>g.addColorStop(o,c));return g}
function ridge(base,amp,freq,off,color,t,speed){ctx.fillStyle=color;ctx.beginPath();ctx.moveTo(0,H);for(let x=0;x<=W;x+=6){const u=(x+off+t*speed)*freq;const y=base-amp*(0.55*Math.sin(u)+0.3*Math.sin(u*2.3+1.7)+0.15*Math.sin(u*5.1+0.4));ctx.lineTo(x,y)}ctx.lineTo(W,H);ctx.closePath();ctx.fill()}
function glow(x,y,r,col,a){const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,col.replace('A',a));g.addColorStop(1,col.replace('A',0));ctx.fillStyle=g;ctx.fillRect(x-r,y-r,2*r,2*r)}
function setup(){
 if(motif==='city'){state.stars=[...Array(70)].map(()=>[R()*W,R()*H*0.5,R()*1.4+.3,R()*6]);state.layers=[0,1,2].map(l=>{const b=[];let x=-40;while(x<W*2.4){const w=30+R()*(55-l*8);const h=(H*(0.16+0.12*(2-l)))*(0.5+R()*0.9);b.push({x,w,h,win:[...Array(30)].map(()=>R())});x+=w+R()*10}return b});state.cars=[...Array(14)].map(()=>({y:H*(0.86+R()*0.1),x:R()*W,v:(R()>.5?1:-1)*(120+R()*220),c:R()>.5?'255,70,70':'255,235,200',l:60+R()*90}))}
 if(motif==='mountain'){state.birds=[...Array(6)].map(()=>[R()*W,H*(0.18+R()*0.2),R()*2*Math.PI,30+R()*20]);state.clouds=[...Array(5)].map(()=>[R()*W*1.5,H*(0.12+R()*0.28),W*(0.25+R()*0.3),20+R()*40])}
 if(motif==='ocean'){state.sp=[...Array(60)].map(()=>[R()*W,H*(0.52+R()*0.35),R()*6])}
 if(motif==='tech'){state.n=[...Array(46)].map(()=>({x:R()*W,y:R()*H,vx:(R()-.5)*38,vy:(R()-.5)*38,r:2+R()*3}))}
 if(motif==='growth'){state.p=[...Array(50)].map(()=>[R()*W,H*(0.5+R()*0.5),R()*40+10,R()*3+1])}
 if(motif==='flow'){}
}
function draw(t,D){
 ctx.setTransform(1,0,0,1,0,0);
 const sway=Math.sin(t*0.9)*3, zoom=1+0.03*(t/D);
 ctx.translate(W/2,H/2);ctx.scale(zoom,zoom);ctx.translate(-W/2+sway,-H/2);
 if(motif==='city'){
  ctx.fillStyle=lg(0,H,[[0,'#0a0620'],[0.55,'#2b0f4d'],[0.85,'#ff3d7f'],[1,'#ff9a3c']]);ctx.fillRect(-20,0,W+40,H);
  state.stars.forEach(s=>{ctx.fillStyle='rgba(255,255,255,'+(0.4+0.5*Math.sin(t*2+s[3]))+')';ctx.fillRect(s[0],s[1],s[2],s[2])});
  glow(W*0.75,H*0.16,W*0.28,'rgba(255,200,240,A)',0.5);ctx.fillStyle='#ffe9f6';ctx.beginPath();ctx.arc(W*0.75,H*0.16,W*0.06,0,7);ctx.fill();
  state.layers.forEach((L,li)=>{const sp=[10,26,60][li],col=['#1a1038','#120a2a','#08051a'][li];const off=(t*sp)%(W*1.2);L.forEach(b=>{const x=b.x-off,y=H*0.8-b.h;if(x>W+60||x<-b.w-60)return;ctx.fillStyle=col;ctx.fillRect(x,y,b.w,b.h+H*0.3);b.win.forEach((w,i)=>{const cx=x+6+(i%4)*(b.w-12)/4,cy=y+10+Math.floor(i/4)*16;if(cy>H*0.8)return;const on=((w*97+Math.floor(t*(0.4+li*0.2)+w*10))%5)>1.2;if(on){ctx.fillStyle=li===2?'rgba(255,220,120,.95)':'rgba(120,200,255,.55)';ctx.fillRect(cx,cy,4,7)}})})});
  ctx.fillStyle='#05030f';ctx.fillRect(-20,H*0.8,W+40,H*0.2);
  ctx.globalCompositeOperation='lighter';state.cars.forEach(c=>{const x=((c.x+c.v*t)%(W+400)+W+400)%(W+400)-200;const g=ctx.createLinearGradient(x,0,x-Math.sign(c.v)*c.l,0);g.addColorStop(0,'rgba('+c.c+',1)');g.addColorStop(1,'rgba('+c.c+',0)');ctx.fillStyle=g;ctx.fillRect(Math.min(x,x-Math.sign(c.v)*c.l),c.y,c.l,3.5);glow(x,c.y+2,18,'rgba('+c.c+',A)',0.55)});ctx.globalCompositeOperation='source-over';
  const g2=lg(H*0.55,H*0.8,[[0,'rgba(255,90,160,0)'],[1,'rgba(255,90,160,.25)']]);ctx.fillStyle=g2;ctx.fillRect(-20,H*0.55,W+40,H*0.25);
 }
 if(motif==='mountain'){
  const p=Math.min(1,t/D*1.1);ctx.fillStyle=lg(0,H,[[0,'#16254f'],[0.4,'#8a4f8f'],[0.7,'#ff8a5b'],[1,'#ffd27a']]);ctx.fillRect(-20,0,W+40,H);
  const sy=H*0.62-p*H*0.22;glow(W*0.5,sy,W*0.9,'rgba(255,200,110,A)',0.55);ctx.fillStyle='#fff3c8';ctx.beginPath();ctx.arc(W*0.5,sy,W*0.11,0,7);ctx.fill();
  state.clouds.forEach(c=>{const x=((c[0]+t*c[3])%(W*1.6))-W*0.3;ctx.fillStyle='rgba(255,230,230,.22)';ctx.beginPath();ctx.ellipse(x,c[1],c[2],c[2]*0.12,0,0,7);ctx.fill()});
  ridge(H*0.66,H*0.1,0.006,0,'#5a3a7a',t,6);ridge(H*0.74,H*0.11,0.008,200,'#3a2658',t,12);ridge(H*0.84,H*0.1,0.011,500,'#1d1236',t,22);ridge(H*0.95,H*0.07,0.015,900,'#0b0719',t,40);
  ctx.strokeStyle='rgba(20,10,40,.8)';ctx.lineWidth=2;state.birds.forEach(b=>{const x=(b[0]+t*40)%(W+80)-40,y=b[1]+Math.sin(t*1.5+b[2])*12,f=Math.sin(t*9+b[2])*7;ctx.beginPath();ctx.moveTo(x-9,y+f);ctx.quadraticCurveTo(x,y-5,x+9,y+f);ctx.stroke()});
 }
 if(motif==='ocean'){
  ctx.fillStyle=lg(0,H*0.5,[[0,'#081a3a'],[1,'#ff9a6a']]);ctx.fillRect(-20,0,W+40,H*0.52);glow(W*0.5,H*0.5,W*0.8,'rgba(255,190,120,A)',0.6);
  for(let i=0;i<9;i++){const y0=H*0.5+i*H*0.055;ctx.fillStyle=lg(y0,y0+H*0.07,[[0,'rgba('+(10+i*3)+','+(60+i*10)+','+(120+i*9)+',1)'],[1,'rgba(6,30,70,1)']]);ctx.beginPath();ctx.moveTo(-20,H);for(let x=-20;x<=W+20;x+=6)ctx.lineTo(x,y0+Math.sin(x*0.02*(1+i*0.15)+t*(0.8+i*0.25))*(4+i*2.2));ctx.lineTo(W+20,H);ctx.fill()}
  ctx.globalCompositeOperation='lighter';state.sp.forEach(s=>{const a=Math.max(0,Math.sin(t*3+s[2]));ctx.fillStyle='rgba(255,220,170,'+a*0.7+')';ctx.fillRect(s[0]+Math.sin(t+s[2])*6,s[1],2.4,1.6)});ctx.globalCompositeOperation='source-over';
 }
 if(motif==='tech'){
  ctx.fillStyle=lg(0,H,[[0,'#04101f'],[1,'#0b2a4a']]);ctx.fillRect(-20,0,W+40,H);ctx.strokeStyle='rgba(60,160,255,.07)';ctx.lineWidth=1;for(let x=0;x<W;x+=40){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,H);ctx.stroke()}for(let y=((t*20)%40);y<H;y+=40){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(W,y);ctx.stroke()}
  const N=state.n;N.forEach(n=>{n.x=(n.x+n.vx/60+W)%W;n.y=(n.y+n.vy/60+H)%H});
  ctx.globalCompositeOperation='lighter';for(let i=0;i<N.length;i++)for(let j=i+1;j<N.length;j++){const dx=N[i].x-N[j].x,dy=N[i].y-N[j].y,d=Math.hypot(dx,dy);if(d<W*0.3){ctx.strokeStyle='rgba(70,200,255,'+(1-d/(W*0.3))*0.45+')';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(N[i].x,N[i].y);ctx.lineTo(N[j].x,N[j].y);ctx.stroke();const k=((t*0.6+i*0.13+j*0.07)%1);ctx.fillStyle='rgba(255,255,255,.8)';ctx.fillRect(N[i].x+(N[j].x-N[i].x)*k-1.5,N[i].y+(N[j].y-N[i].y)*k-1.5,3,3)}}
  N.forEach(n=>{glow(n.x,n.y,n.r*7,'rgba(90,210,255,A)',0.55);ctx.fillStyle='#bff0ff';ctx.beginPath();ctx.arc(n.x,n.y,n.r,0,7);ctx.fill()});ctx.globalCompositeOperation='source-over';
 }
 if(motif==='growth'){
  ctx.fillStyle=lg(0,H,[[0,'#0a0f25'],[1,'#1a1250']]);ctx.fillRect(-20,0,W+40,H);const p=Math.min(1,t/(D*0.8));const e=1-Math.pow(1-p,3);
  const bars=7,bw=W*0.085,gap=W*0.04,x0=(W-(bars*bw+(bars-1)*gap))/2;for(let i=0;i<bars;i++){const hh=H*0.5*(0.12+0.88*Math.pow((i+1)/bars,1.4))*Math.min(1,Math.max(0,e*1.6-i*0.13));const x=x0+i*(bw+gap),y=H*0.78-hh;ctx.fillStyle=lg(y,H*0.78,[[0,'#38e8ff'],[1,'#5b3df5']]);ctx.fillRect(x,y,bw,hh);glow(x+bw/2,y,bw*1.4,'rgba(60,230,255,A)',0.35)}
  ctx.strokeStyle='#ffd166';ctx.lineWidth=4;ctx.shadowColor='#ffb703';ctx.shadowBlur=18;ctx.beginPath();const pts=40;for(let i=0;i<=pts*e;i++){const u=i/pts;const x=x0+u*(bars*bw+(bars-1)*gap),y=H*0.74-H*0.46*Math.pow(u,1.5)+Math.sin(u*14)*6;if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y)}ctx.stroke();ctx.shadowBlur=0;
  ctx.globalCompositeOperation='lighter';state.p.forEach(q=>{const y=((q[1]-t*q[2]*2)%H+H)%H;ctx.fillStyle='rgba(120,220,255,.55)';ctx.fillRect(q[0],y,q[3],q[3])});ctx.globalCompositeOperation='source-over';
 }
 if(motif==='flow'){
  ctx.fillStyle='#07040f';ctx.fillRect(-20,0,W+40,H);ctx.globalCompositeOperation='lighter';
  for(let k=0;k<7;k++){ctx.strokeStyle=['rgba(255,60,140,.28)','rgba(80,120,255,.28)','rgba(0,230,200,.26)'][k%3];ctx.lineWidth=26+k*7;ctx.beginPath();for(let y=-20;y<=H+20;y+=10){const x=W*(0.2+k*0.1)+Math.sin(y*0.006+t*(0.6+k*0.08)+k)*W*0.22+Math.sin(y*0.015-t*0.9)*W*0.05;if(y===-20)ctx.moveTo(x,y);else ctx.lineTo(x,y)}ctx.stroke()}
  ctx.globalCompositeOperation='source-over';
 }
 ctx.setTransform(1,0,0,1,0,0);
 const v=ctx.createRadialGradient(W/2,H/2,Math.min(W,H)*0.35,W/2,H/2,Math.max(W,H)*0.75);v.addColorStop(0,'rgba(0,0,0,0)');v.addColorStop(1,'rgba(0,0,0,.55)');ctx.fillStyle=v;ctx.fillRect(0,0,W,H);
}
</script></body></html>`;
async function render(prompt, w, h, dur, fps, out, tag) {
  const br = await getBrowser(); const page = await br.newPage({ viewport: { width: w, height: h } });
  await page.setContent(PAGE); const motif = motifFor(prompt); const seed = crypto.createHash('md5').update(prompt).digest().readUInt32LE(0);
  await page.evaluate(([w, h, m, s]) => init(w, h, m, s), [w, h, motif, seed]);
  const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-', '-vf', `noise=alls=6:allf=t,format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', out]);
  let err = ''; ff.stderr.on('data', d => err += d); const closed = new Promise(r => ff.on('close', r));
  const n = Math.round(dur * fps);
  for (let i = 0; i < n; i++) { await page.evaluate(([t, D]) => draw(t, D), [i / fps, dur]); const buf = await page.screenshot({ type: 'jpeg', quality: 88 }); if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r)); }
  ff.stdin.end(); const code = await closed; await page.close(); if (code !== 0) throw new Error('ffmpeg: ' + err.slice(0, 200)); return motif;
}
module.exports = { render, motifFor };
if (require.main === module) { (async () => { const [, , prompt, out] = process.argv; const t0 = Date.now(); const m = await render(prompt, 480, 848, 5, 24, out); console.log(m, ((Date.now() - t0) / 1000).toFixed(1) + 's'); process.exit(0); })(); }
