#!/usr/bin/env node
// Hero readability + factory framing QA (camera-scenery fix round 1).
// Usage: node tools/qa_hero.mjs [--w=1280 --h=720 --dpr=1]
// Saves tools/shots/hero-*.png and prints the on-screen dog size (measured bbox of a rendered dog at the live zoom).
import { chromium } from 'playwright';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const URL_BASE = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
const args = process.argv.slice(2);
const flag = (n, d) => { const a = args.find((x) => x.startsWith('--' + n)); return a ? a.split('=')[1] : d; };
const W = +flag('w', 1280), H = +flag('h', 720), DPR = +flag('dpr', 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [], errors = [];

// measured dog size (px) at the current camera: width/height of the alpha bbox of a glide-pose dog
const measure = (page) => page.evaluate(() => {
  const G = DL.Game, v = G.makeView(1), k = DL.Dogs.heroScale(v), zk = v.z * k;
  const c = document.createElement('canvas'); c.width = c.height = 600; const x = c.getContext('2d');
  x.translate(300, 300); x.scale(zk * 1.1, zk * 1.1);
  DL.Dogs.drawDog(x, G.world.dog, { t: 0, mode: 'fly', speed: 1500, flap: 0, cape: false });
  const d = x.getImageData(0, 0, 600, 600).data; let x0 = 600, x1 = 0, y0 = 600, y1 = 0;
  for (let yy = 0; yy < 600; yy++) for (let xx = 0; xx < 600; xx++) if (d[(yy * 600 + xx) * 4 + 3] > 40) { if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (yy < y0) y0 = yy; if (yy > y1) y1 = yy; }
  const zb = G.baseZoom();
  return { state: G.state, y: Math.round(G.world.player.y), zoomXbase: +(v.z / zb).toFixed(3), heroScale: +k.toFixed(2), dogW: x1 - x0, dogH: y1 - y0,
    oldDogW: Math.round((x1 - x0) / zk * zb * 0.48) };
});

const SC = {
  async gaugeIntro(page) {
    await page.evaluate(() => DL.debug.startRun({ dog: 'maple' }));
    await sleep(120); await page.screenshot({ path: path.join(SHOTS, 'hero-gauge-0.png') });
    await sleep(900); await page.screenshot({ path: path.join(SHOTS, 'hero-gauge-1.png') });
    await sleep(1500); await page.screenshot({ path: path.join(SHOTS, 'hero-gauge-2.png') });
    // roof + rooftop sign on screen?
    const r = await page.evaluate(() => { const v = DL.Game.makeView(1); return { roofSy: v.sy(420), signSy: v.sy(420 + 160), signSx: v.sx(-1060), dogSy: v.sy(v.player.y), h: v.h, w: v.w }; });
    if (!(r.roofSy < r.h && r.signSy > 0 && r.signSy < r.h && r.dogSy > 60)) failures.push('gauge framing ' + JSON.stringify(r));
    console.log('   gauge framing', JSON.stringify(r));
  },
  async ramp(page) {
    await page.evaluate(() => DL.debug.skipTo('ramp', { dog: 'dash' }));
    await sleep(500); await page.screenshot({ path: path.join(SHOTS, 'hero-ramp.png') });
    const r = await page.evaluate(() => { const v = DL.Game.makeView(1); return { roofSy: v.sy(420), dogSy: v.sy(v.player.y), h: v.h }; });
    if (!(r.roofSy < r.h && r.dogSy > 60)) failures.push('ramp framing ' + JSON.stringify(r));
    console.log('   ramp framing', JSON.stringify(r));
  },
  async meteorWarn(page) {
    await page.evaluate(() => { DL.debug.teleport({ x: 90000, y: 9000, vx: 1000, vy: -1300 }); DL.debug.setPlayer({ stamina: 0 }); });
    await page.waitForFunction(() => DL.Game.world.player.heat > 0.4 && !DL.Game.world.player.meteor, null, { timeout: 10000, polling: 30 });
    await page.screenshot({ path: path.join(SHOTS, 'hero-meteorwarn.png') });
  },
  async meteor(page) {
    await page.evaluate(() => { DL.debug.teleport({ x: 90000, y: 9000, vx: 1000, vy: -1300 }); DL.debug.setPlayer({ stamina: 0 }); });
    await page.waitForFunction(() => DL.Game.world.player.meteor, null, { timeout: 10000, polling: 30 });
    await sleep(250); await page.screenshot({ path: path.join(SHOTS, 'hero-meteor.png') });
  },
  async freezeHigh(page) {
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 30000, y: 3600, vx: 1200, vy: 300 }); D.clearObjects(); D.spawn('wind', 32000, 3600, { w: 6000, h: 3000 }); });
    await page.waitForFunction(() => DL.Game.world.player.frozen > 0, null, { timeout: 6000, polling: 30 });
    await sleep(250); await page.screenshot({ path: path.join(SHOTS, 'hero-freeze.png') });
  },
  async stormZap(page) {
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 60000, y: 3400, vx: 1500, vy: 0 }); D.clearObjects(); D.spawn('storm', 60500, 3400); });
    await page.waitForFunction(() => DL.Game.world.player.stun > 0, null, { timeout: 5000, polling: 20 });
    await sleep(60); await page.screenshot({ path: path.join(SHOTS, 'hero-zap.png') });
    await sleep(450); await page.screenshot({ path: path.join(SHOTS, 'hero-zap2.png') });
  },
  async wings(page) {
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 40000, y: 3300, vx: 1400, vy: 200 }); D.clearObjects(); D.setPlayer({ wings: 6 }); });
    await sleep(500); await page.screenshot({ path: path.join(SHOTS, 'hero-wings.png') });
  },
  async rocket(page) {
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 45000, y: 3300, vx: 1400, vy: 200 }); D.clearObjects(); D.spawn('rocket', 45250, 3330); });
    await page.waitForFunction(() => !!DL.Game.world.player.boost, null, { timeout: 5000, polling: 20 });
    await sleep(200); await page.screenshot({ path: path.join(SHOTS, 'hero-rocket.png') });
  },
  async sleigh(page) {
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 50000, y: 3200, vx: 1200, vy: 0 }); D.clearObjects(); D.spawn('sleigh', 50350, 3200, { vx: 0 }); });
    await page.waitForFunction(() => DL.debug.getSnapshot().flags.tow === 'sleigh', null, { timeout: 5000, polling: 30 });
    await sleep(500); await page.screenshot({ path: path.join(SHOTS, 'hero-sleigh.png') });
  },
  async ufo(page) {
    await page.evaluate(() => DL.debug.teleport({ x: 80000, y: DL.CFG.SPACE_Y + 900, vx: 1500, vy: 100 }));
    await page.waitForFunction(() => DL.debug.getSnapshot().flags.tow === 'ufo', null, { timeout: 12000, polling: 30 });
    await sleep(700); await page.screenshot({ path: path.join(SHOTS, 'hero-ufo.png') });
  },
  async space(page) {
    await page.evaluate(() => DL.debug.teleport({ x: 70000, y: DL.CFG.SPACE_Y + 3000, vx: 2600, vy: 150 }));
    await sleep(900); await page.screenshot({ path: path.join(SHOTS, 'hero-space.png') });
  },
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
for (const [name, fn] of Object.entries(SC)) {
  const want = args.filter((a) => !a.startsWith('--'));
  if (want.length && !want.includes(name)) continue;
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DPR });
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.DL_TUTORIAL = 0; }); // no first-run tutorial stops in QA runs
  page.on('console', (m) => { if (m.type() === 'error') errors.push(name + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
  await page.goto(URL_BASE);
  await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug, null, { timeout: 8000 });
  console.log('-> ' + name);
  try {
    await fn(page);
    const m = await measure(page);
    console.log('   size', JSON.stringify(m));
    if (m.state === 'flight' && m.dogW < 60) failures.push(name + ': dog only ' + m.dogW + 'px wide');
    const re = await page.evaluate(() => DL.Game.renderErrors || 0);
    if (re) errors.push(name + ': renderErrors ' + re);
  } catch (e) { failures.push(name + ': ' + e.message.split('\n')[0]); }
  await ctx.close();
}
await browser.close();
errors.forEach((e) => console.log('ERROR ' + e));
failures.forEach((f) => console.log('FAIL ' + f));
process.exit(errors.length || failures.length ? 1 : 0);
