#!/usr/bin/env node
// QA: determinism. The same seed must play out the same run whatever the window size / DPR and whatever ran
// before in the page (daily / shared seeds build on this).
//   node tools/qa_determinism.mjs [runs=10] [seed=4242]
// Every viewport gets a fresh page load and runs, all headless through DL.debug.simulate (rows carry
// DL.debug.worldHash() = the full gameplay state at the end of the run):
//   A  autopilot runs to the end
//   B  autopilot runs cut off after 40 game s (world hash after a fixed number of steps)
//   C  no-input runs
//   D  A again after page history: an autopilot run played in real time (rendering, FX, camera) + other runs
// Every row must match the first viewport's, and D must match A. Exits 1 on any mismatch or page error.
import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const N = +(process.argv[2] || 10), SEED = +(process.argv[3] || 4242);
const VIEWS = [
  { name: '1280x720', viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 },
  { name: '390x844 phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true },
  { name: '844x390 phone', viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
  { name: '2560x1080', viewport: { width: 2560, height: 1080 }, deviceScaleFactor: 1 },
  { name: '1000x1000', viewport: { width: 1000, height: 1000 }, deviceScaleFactor: 1 }
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ channel: 'chrome' });
const results = [], errors = [];
for (const v of VIEWS) {
  const ctx = await browser.newContext(v);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(v.name + ': ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(v.name + ': ' + m.text()); });
  await page.goto(URL);
  await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug);
  const t0 = Date.now();
  const row = (r) => [r.seed, r.dog, r.ending, r.km, r.time, r.hash].join(' ');
  const A = await page.evaluate(({ n, seed }) => DL.debug.simulate(n, { seed }), { n: N, seed: SEED });
  const B = await page.evaluate(({ n, seed }) => DL.debug.simulate(n, { seed, maxTime: 40 }), { n: N, seed: SEED + 1 });
  const C = await page.evaluate(({ seed }) => DL.debug.simulate(4, { seed, policy: 'none' }), { seed: SEED + 2 });
  // page history: a different run played in real time (render loop, FX, real camera at this size), then others
  await page.evaluate(() => DL.debug.startRun({ dog: 'bruno', seed: 99, power: 0.5, jumpQuality: 'good', autopilot: true }));
  await sleep(2500);
  await page.evaluate(() => { DL.debug.autopilot(false); DL.debug.simulate(3, { seed: 31337 }); });
  const D = await page.evaluate(({ n, seed }) => DL.debug.simulate(n, { seed }), { n: N, seed: SEED });
  results.push({ name: v.name, A: A.map(row), B: B.map(row), C: C.map(row), D: D.map(row) });
  console.log(v.name.padEnd(14), 'sim', ((Date.now() - t0) / 1000).toFixed(1) + ' s', '| A', A.map((r) => r.ending[0] + r.km).join(' '));
  await ctx.close();
}
await browser.close();

let bad = 0;
const ref = results[0];
function cmp(label, a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) { bad++; console.log('MISMATCH ' + label + ' run ' + i + ':\n   ' + a[i] + '\n   ' + b[i]); return; }
  }
}
for (const r of results) {
  for (const k of ['A', 'B', 'C', 'D']) if (r !== ref) cmp(k + ' ' + ref.name + ' vs ' + r.name, ref[k], r[k]);
  cmp('A vs D (page history) @ ' + r.name, r.A, r.D);
}
if (results.some((r) => r.A.concat(r.D).some((s) => s.split(' ')[2] === 'cap'))) { bad++; console.log('a full run hit the simulate time cap'); }
if (errors.length) { bad++; console.log('ERRORS', errors); }
console.log(bad ? 'DETERMINISM FAILED (' + bad + ')' : 'DETERMINISTIC: ' + results.length + ' viewports x ' + (3 * N + 4) + ' runs (seed ' + SEED + ') identical, page history included');
process.exit(bad ? 1 : 0);
