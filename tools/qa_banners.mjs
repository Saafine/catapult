#!/usr/bin/env node
// QA for banner/popup clutter (reviewer issue 1/3/5): reproduces the cluttered combos, samples
// DL.FX.layoutInfo() on every animation frame and asserts:
//   * at most 1 main + 1 sub banner (not counting one that is fading out)
//   * visible banners never overlap each other
//   * every banner / popup stays inside the SAFE (>= 60 px) screen margin
//   (frost/heat exclusivity is checked visually: qa-banners-*hot-and-cold / *frozen-and-hot shots)
// Usage: node tools/qa_banners.mjs [--only=name]   Screenshots -> tools/shots/qa-banners-*.png
import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'tools/shots'); fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1];
const MARGIN = +((process.argv.find((a) => a.startsWith('--margin=')) || '=60').split('=')[1]);
const failures = [];

const SAMPLER = (margin) => {
  window.__viol = []; window.__maxPop = 0; window.__frames = 0;
  if (window.__samplerOn) return;
  window.__samplerOn = true;
  const tick = () => {
    const L = DL.FX.layoutInfo(), S = DL.screen;
    window.__frames++;
    const vis = L.banners.filter((b) => !b.fading);
    const mains = vis.filter((b) => b.main).length, subs = vis.filter((b) => !b.main).length;
    if (mains > 1 || subs > 1) window.__viol.push('count main=' + mains + ' sub=' + subs + ' ' + vis.map((b) => b.text).join('|'));
    for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) {
      const a = vis[i], b = vis[j];
      if (a.y0 < b.y1 && b.y0 < a.y1 && a.x0 < b.x1 && b.x0 < a.x1) window.__viol.push('overlap ' + a.text + ' / ' + b.text);
    }
    for (const r of L.banners.concat(L.popups)) {
      if (r.x0 < margin - 0.5 || r.x1 > S.w - margin + 0.5 || r.y0 < margin - 0.5 || r.y1 > S.h - margin + 0.5)
        window.__viol.push('margin ' + r.text + ' [' + r.x0 + ',' + r.y0 + '..' + r.x1 + ',' + r.y1 + '] in ' + S.w + 'x' + S.h);
    }
    window.__maxPop = Math.max(window.__maxPop, L.popups.length);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

const P = () => { const p = DL.Game.world.player; return { x: p.x, y: p.y }; };
const setup = (o) => {
  DL.debug.teleport({ x: o.x || 60000, y: o.y || 2500, vx: o.vx || 1400, vy: o.vy == null ? 200 : o.vy });
  if (!o.keep) DL.debug.clearObjects();
  DL.debug.setPlayer({ stamina: 100 });
  DL.debug.setTimeScale(o.ts == null ? 1 : o.ts);
};

const SCEN = {
  async hf_frozen(page, tag) {
    await page.evaluate(setup, { y: 2600, ts: 0.15 });
    await page.evaluate(() => { const p = DL.Game.world.player; DL.events.emit('milestone', { id: 'highflyer', label: 'HIGH FLYER', alt: 1200, x: p.x, y: p.y }); });
    await sleep(450);
    await page.evaluate(() => DL.Game.freeze(3));
    await sleep(160); await shot(page, tag + 'hf-frozen-a');
    await sleep(500); await shot(page, tag + 'hf-frozen-b');
  },
  async clouds_ufo(page, tag) {
    await page.evaluate(setup, { x: 80000, y: DL_SPACE, vx: 1500, vy: 100, ts: 1, keep: true });
    await page.waitForFunction(() => DL.Game.world.player.tow && DL.Game.world.player.tow.kind === 'ufo', null, { timeout: 12000 });
    await page.evaluate(() => { const p = DL.Game.world.player; DL.events.emit('signpost', { name: 'Canmore', km: 99, x: p.x }); DL.events.emit('milestone', { id: 'clouds', label: 'ABOVE THE CLOUDS', alt: 3600, x: p.x, y: p.y }); });
    await sleep(250); await shot(page, tag + 'clouds-ufo-a');
    await page.evaluate(() => { const p = DL.Game.world.player; DL.events.emit('tow', { kind: 'ufo', phase: 'start', x: p.x, y: p.y }); });
    await sleep(350); await shot(page, tag + 'clouds-ufo-b');
  },
  async reindeer_sign_boing(page, tag) {
    await page.evaluate(setup, { y: 700, vy: 300, ts: 0.25 });
    await page.evaluate(() => {
      const p = DL.Game.world.player;
      DL.events.emit('signpost', { name: 'Cochrane', km: 44, x: p.x });
      DL.events.emit('pickup', { type: 'reindeer', kind: 'ground', x: p.x, y: p.y });
      DL.events.emit('trampoline', { x: p.x + 100, y: 0, vy: 2000 });
    });
    await sleep(300); await shot(page, tag + 'reindeer-sign-boing');
  },
  async gifts_splat(page, tag) {
    await page.evaluate(setup, { y: 900, vy: -200, ts: 0.6 });
    for (let i = 0; i < 7; i++) {
      await page.evaluate((n) => { const p = DL.Game.world.player; DL.Game.world.stats.presents = n; DL.events.emit('pickup', { type: 'present', x: p.x + 40, y: p.y + 20, count: n, combo: 1, golden: false, value: 1 }); }, 20 + i);
      await sleep(90);
    }
    const pops = await page.evaluate(() => DL.FX.layoutInfo().popups.map((p) => p.text));
    console.log('   gift popups before splat:', JSON.stringify(pops));
    if (pops.filter((t) => /GIFT/.test(t)).length > 1) failures.push(tag + 'gift popups not merged: ' + pops.join('|'));
    await shot(page, tag + 'gifts');
    await page.evaluate(() => { DL.Game.world.player.y = 0; DL.debug.forceEnd('splat'); });
    // a pickup right after the crash must not pop up
    await page.evaluate(() => { const p = DL.Game.world.player; DL.events.emit('pickup', { type: 'present', x: p.x, y: 100, count: 30, combo: 1, value: 1 }); });
    await sleep(260);
    const pops2 = await page.evaluate(() => DL.FX.layoutInfo().popups.map((p) => p.text));
    console.log('   popups 0.26 s after splat:', JSON.stringify(pops2));
    if (pops2.length) failures.push(tag + 'popups still visible after splat: ' + pops2.join('|'));
    await shot(page, tag + 'gifts-splat');
  },
  async rocket_slam(page, tag) {
    await page.evaluate(setup, { y: 2600, ts: 0.15 });
    await page.evaluate(() => { const p = DL.Game.world.player; DL.events.emit('zap', { x: p.x, y: p.y, cloudX: p.x, cloudY: p.y + 600 }); });
    await sleep(120);
    await page.evaluate(() => { const p = DL.Game.world.player; DL.events.emit('pickup', { type: 'rocket', kind: 'rocket', x: p.x, y: p.y }); });
    await shot(page, tag + 'rocket-slam-a');
    await sleep(40); await shot(page, tag + 'rocket-slam-b');
    await sleep(250); await shot(page, tag + 'rocket-slam-c');
  },
  async wind_edge(page, tag) {
    await page.evaluate(setup, { y: 2600, ts: 0.3 });
    await page.evaluate(() => { const p = DL.Game.world.player; DL.events.emit('wind', { phase: 'enter', x: p.x - 2500, y: p.y }); DL.events.emit('updraft', { phase: 'enter', x: p.x + 4000, y: p.y - 3000 }); });
    await sleep(250); await shot(page, tag + 'wind-edge');
  },
  async heat_frost(page, tag) {
    await page.evaluate(setup, { y: 3000, ts: 0 });
    await page.evaluate(() => DL.debug.setPlayer({ cold: 0.9, heat: 0.6, frozen: 0 }));
    await sleep(200); await shot(page, tag + 'hot-and-cold');
    await page.evaluate(() => DL.debug.setPlayer({ cold: 1, heat: 0.6, frozen: 2 }));
    await sleep(200); await shot(page, tag + 'frozen-and-hot');
    await page.evaluate(() => DL.debug.setPlayer({ cold: 0.9, heat: 0, frozen: 0 }));
    await sleep(200); await shot(page, tag + 'cold-only');
    await page.evaluate(() => DL.debug.setPlayer({ cold: 0, heat: 0, frozen: 0 }));
  }
};
const DL_SPACE = 9600 + 900;

async function shot(page, name) { await page.screenshot({ path: path.join(SHOTS, 'qa-banners-' + name + '.png') }); }

const browser = await chromium.launch({ channel: 'chrome' });
const VIEWS = [{ w: 1280, h: 720, dpr: 1, tag: '' }, { w: 390, h: 844, dpr: 2, tag: 'm-' }, { w: 800, h: 600, dpr: 1, tag: 's-' }];
for (const V of VIEWS) {
  const ctx = await browser.newContext({ viewport: { width: V.w, height: V.h }, deviceScaleFactor: V.dpr });
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.DL_TUTORIAL = 0; }); // no first-run tutorial stops in QA runs
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title');
  for (const [name, fn] of Object.entries(SCEN)) {
    if (ONLY && name !== ONLY) continue;
    await page.evaluate(() => { DL.debug.setTimeScale(1); DL.debug.skipTo('flight', { t: 0.2 }); });
    await page.evaluate(SAMPLER, MARGIN);
    await fn(page, V.tag);
    const r = await page.evaluate(() => ({ v: window.__viol, f: window.__frames, mp: window.__maxPop, re: DL.Game.renderErrors || 0 }));
    const uniq = [...new Set(r.v)];
    console.log(`${V.w}x${V.h} ${name}: frames ${r.f}, max popups ${r.mp}, violations ${r.v.length}${uniq.length ? ' -> ' + uniq.slice(0, 6).join(' ; ') : ''}`);
    if (r.v.length) failures.push(`${V.w}x${V.h} ${name}: ${uniq.slice(0, 4).join(' ; ')}`);
    if (r.re) failures.push(`${V.w}x${V.h} ${name}: render errors ${r.re}`);
    await page.evaluate(() => DL.debug.setTimeScale(1));
  }
  if (errs.length) failures.push(`${V.w}x${V.h} page errors: ${errs.join(' | ')}`);
  await ctx.close();
}
await browser.close();
console.log(failures.length ? 'FAILURES:\n  ' + failures.join('\n  ') : 'ALL OK');
process.exit(failures.length ? 1 : 0);
