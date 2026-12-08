// QA: several consecutive real keyboard runs, state-machine + storage checks, frame timing.
import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'tools', 'shots');
const RUNS = +(process.argv[2] || 4);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.addInitScript(() => { window.DL_TUTORIAL = 0; }); // no first-run tutorial stops in QA runs
const errs = [];
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.type() + ': ' + m.text()); });
page.on('pageerror', e => errs.push('pageerror ' + e.stack));
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title');
await page.evaluate(() => { DL.debug.clearStorage(); });
await page.reload();
await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title');
// frame-time probe
await page.evaluate(() => {
  window.__ft = []; let last = performance.now();
  (function f(now) { window.__ft.push(now - last); last = now; requestAnimationFrame(f); })(performance.now());
});
const st = () => page.evaluate(() => DL.Game.state);
const waitState = (s, t = 15000) => page.waitForFunction((s) => DL.Game.state === s, s, { timeout: t, polling: 30 });
await page.keyboard.press('Space'); await waitState('select');
const results = [];
for (let run = 0; run < RUNS; run++) {
  // choose dog: move right `run` times
  if (run > 0) {
    // from results: ArrowLeft = change dog
    await page.keyboard.press('ArrowLeft'); await waitState('select');
  }
  await sleep(200);
  await page.keyboard.press('ArrowRight'); await sleep(120);
  await page.keyboard.press('Space');
  await waitState('gauge');
  const dog = await page.evaluate(() => DL.Game.world.dogId);
  // aim: lock in sweet spot on some runs, random on others
  if (run % 2 === 0) await page.waitForFunction(() => { const g = DL.Game.world.gauge; return g.value > DL.CFG.SWEET_MIN + 0.015 && g.value < DL.CFG.SWEET_MAX - 0.015; }, null, { timeout: 8000, polling: 16 });
  else await sleep(300 + run * 170);
  await page.keyboard.press('Space');
  await waitState('ramp', 3000);
  await page.waitForFunction(() => DL.Game.world.ramp.cue, null, { timeout: 10000, polling: 16 });
  const tgt = [0.08, 0.3, 0.6, -1][run % 4];
  if (tgt >= 0) {
    await page.waitForFunction((t) => DL.Game.world.ramp.ttl < t || DL.Game.state !== 'ramp', tgt, { timeout: 5000, polling: 8 });
    await page.keyboard.press('Space');
  }
  await waitState('flight', 5000);
  const q = await page.evaluate(() => DL.Game.world.ramp.quality);
  const t0 = Date.now(); let pauseDone = false;
  while (Date.now() - t0 < 150000) {
    const s = await page.evaluate(() => DL.debug.getSnapshot());
    if (s.state !== 'flight') break;
    if (!pauseDone && s.runTime > 3) {
      await page.keyboard.press('Escape'); await sleep(250);
      const p = await page.evaluate(() => DL.Game.paused);
      if (!p) errs.push('pause did not engage');
      await page.keyboard.press('Space'); await sleep(150); // should NOT flap or resume? (overlay may treat Space as Resume)
      const after = await page.evaluate(() => ({ p: DL.Game.paused, flaps: DL.Game.world.stats.flaps }));
      if (after.p) { await page.keyboard.press('Escape'); await sleep(100); }
      pauseDone = true;
    }
    const f = s.flags; let press = null;
    if (f.frozen > 0) press = 'Space';
    else if (f.heat > 0.2 && s.stamina > 11) press = 'Space';
    else if (s.vy < -300 && s.y > 300 && s.y < 1400 && s.stamina > 40) press = 'Space';
    else if (f.onGround && s.stamina > 30) press = 'Space';
    if (press) await page.keyboard.press(press);
    await sleep(50);
  }
  await waitState('results', 12000);
  await sleep(1500);
  const r = await page.evaluate(() => DL.debug.getSnapshot().result);
  results.push({ run, dog, jump: q, ending: r.ending, km: (r.dist / 1200).toFixed(2), rank: r.rank, isBest: r.isBest, today: r.todayFlights, alt: Math.round(r.maxAlt / 1.2) });
  await page.screenshot({ path: path.join(SHOTS, 'qa-results-' + run + '.png') });
  // type a name on first result
  if (run === 0) {
    const inp = page.locator('.results input');
    if (await inp.count()) { await inp.click(); await page.keyboard.type('Sasha W'); await page.keyboard.press('Enter'); await sleep(200); }
    const s2 = await st(); if (s2 !== 'results') errs.push('typing name left results: ' + s2);
  }
}
const store = await page.evaluate(() => ({ scores: DL.Storage.getScores().map(s => [s.name, s.dogId, +(s.dist / 1200).toFixed(2)]), flights: DL.Storage.getTodayFlights(), total: DL.Storage.getTodayTotal() }));
const ft = await page.evaluate(() => { const a = window.__ft.slice(5).sort((x, y) => x - y); const q = p => a[Math.floor(a.length * p)]; return { n: a.length, med: q(.5), p95: q(.95), p99: q(.99), max: a[a.length - 1], over33: a.filter(x => x > 33).length }; });
console.table(results);
console.log('storage', JSON.stringify(store));
console.log('frame ms', ft);
console.log('errors', errs);
await page.keyboard.press('ArrowRight'); await sleep(600);
await page.screenshot({ path: path.join(SHOTS, 'qa-top10.png') });
await browser.close();
