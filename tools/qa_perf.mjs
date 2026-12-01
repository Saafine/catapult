// QA: per-module render cost during autopilot flights.
import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const W = +(process.argv[2] || 1280), H = +(process.argv[3] || 720), DPR = +(process.argv[4] || 1);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-gpu-rasterization', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: DPR });
const errs = [];
page.on('pageerror', e => errs.push(e.message));
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title');
await page.evaluate(() => {
  const T = window.__T = {}; const wrap = (obj, name, label) => { const f = obj[name]; obj[name] = function () { const t = performance.now(); try { return f.apply(this, arguments); } finally { const d = performance.now() - t; (T[label] = T[label] || []).push(d); } }; };
  wrap(DL.Scenery, 'drawSky', 'sky'); wrap(DL.Scenery, 'drawBackground', 'bg'); wrap(DL.Scenery, 'drawGround', 'ground'); wrap(DL.Scenery, 'drawFactory', 'factory'); wrap(DL.Scenery, 'drawForeground', 'fg');
  wrap(DL.Objects, 'draw', 'objects'); wrap(DL.Dogs, 'draw', 'dog'); wrap(DL.FX, 'draw', 'fx'); wrap(DL.FX, 'drawScreen', 'fxscreen'); wrap(DL.UI, 'drawHUD', 'hud');
  wrap(DL.Game, 'step', 'step'); wrap(DL.Objects, 'update', 'objUpdate'); wrap(DL.FX, 'update', 'fxUpdate');
});
const phases = [
  ['ramp', async () => { await page.evaluate(() => { DL.debug.skipTo('ramp', { dog: 'maple' }); }); await sleep(1500); }],
  ['lowflight', async () => { await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.3 }); DL.debug.autopilot(true); }); await sleep(4000); }],
  ['clouds', async () => { await page.evaluate(() => { DL.debug.teleport({ x: 40000, y: 3200, vx: 1500, vy: 300 }); }); await sleep(3000); }],
  ['space', async () => { await page.evaluate(() => { DL.debug.teleport({ x: 80000, y: 11000, vx: 1500, vy: 200 }); }); await sleep(3000); }],
  ['mountains', async () => { await page.evaluate(() => { DL.debug.teleport({ x: 150000, y: 600, vx: 1500, vy: 200 }); }); await sleep(3000); }],
];
for (const [name, fn] of phases) {
  await page.evaluate(() => { for (const k in window.__T) window.__T[k] = []; window.__frames = 0; const s = performance.now(); window.__s = s; });
  await fn();
  const r = await page.evaluate(() => { const o = {}; for (const k in window.__T) { const a = window.__T[k]; if (!a.length) continue; const sum = a.reduce((x, y) => x + y, 0); const srt = a.slice().sort((x, y) => x - y); o[k] = { n: a.length, avg: +(sum / a.length).toFixed(3), p95: +srt[Math.floor(a.length * .95)].toFixed(3) }; } return { o, fps: DL.Loop.fps, parts: DL.FX.stats ? DL.FX.stats() : null, objs: (DL.Game.world.objects || []).length }; });
  const frameN = r.o.sky ? r.o.sky.n : 1;
  let tot = 0; for (const k of ['sky', 'bg', 'ground', 'factory', 'fg', 'objects', 'dog', 'fx', 'fxscreen', 'hud']) if (r.o[k]) tot += r.o[k].avg * r.o[k].n / frameN;
  const stepPer = r.o.step ? r.o.step.avg * r.o.step.n / frameN : 0;
  console.log(`== ${name}: fps ${r.fps.toFixed(1)} objs ${r.objs} drawJS/frame ${tot.toFixed(2)}ms step/frame ${stepPer.toFixed(2)}ms`, JSON.stringify(r.parts));
  for (const k in r.o) console.log('   ', k.padEnd(10), 'avg', r.o[k].avg, 'p95', r.o[k].p95, 'n', r.o[k].n);
}
console.log('errors', errs);
await browser.close();
