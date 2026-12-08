import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
await page.addInitScript(() => { window.DL_TUTORIAL = 0; }); // no first-run tutorial stops in QA runs
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title');
const out = await page.evaluate(() => {
  const res = DL.debug.simulate(300, { seed: 5 });
  const long = res.filter(r => r.time > 120);
  const traces = [];
  for (const L of long.slice(0, 3)) {
    DL.debug.startRun({ dog: L.dog, seed: L.seed, power: 0.86, jumpQuality: 'perfect', autopilot: true });
    const tr = []; let n = 0;
    while (['gauge', 'ramp', 'flight'].includes(DL.Game.state) && n < DL.debug.SIM_MAX_TIME / DL.CFG.STEP) { DL.Game.step(DL.CFG.STEP); n++; if (n % 1200 === 0) { const p = DL.Game.world.player; tr.push([Math.round(DL.Game.world.runTime), Math.round(p.x / 1200), Math.round(p.y), Math.round(p.vx), Math.round(p.vy), Math.round(p.stamina), p.tow ? p.tow.kind : '', p.boost ? p.boost.kind : '', p.wings > 0 ? 'W' : '']); } }
    traces.push({ L, tr });
  }
  DL.debug.autopilot(false);
  const t = res.map(r => r.time).sort((a, b) => a - b);
  return { n: res.length, long: long.map(r => [r.dog, r.time, r.km, r.ending, r.maxAltM]), traces, p95: t[Math.floor(t.length * 0.95)], capped: res.filter(r => r.ending === 'cap') };
});
console.log(JSON.stringify(out.long), 'p95 time', out.p95);
for (const t of out.traces) { console.log(JSON.stringify(t.L)); t.tr.forEach(r => console.log('  ', r.join('\t'))); }
await browser.close();
if (out.capped.length) { console.log('CAPPED RUNS (hit the simulate time cap):', JSON.stringify(out.capped)); process.exit(1); }
