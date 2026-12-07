import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N = +(process.argv[2] || 100);
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
const errs = [];
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', e => errs.push(e.message));
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title');
const t0 = Date.now();
// node tools/qa_balance.mjs [runs=100] [seed=random]: the same seed replays the same runs (DL.debug.simulate is deterministic)
const SEED = process.argv[3] != null && /^\d+$/.test(process.argv[3]) ? +process.argv[3] : +Date.now() % 100000;
console.log('seed', SEED);
const res = await page.evaluate(({ n, seed }) => DL.debug.simulate(n, { seed }), { n: N, seed: SEED });
console.log('sim time', (Date.now() - t0) / 1000, 's');
const q = (a, p) => a[Math.floor(a.length * p)];
const km = res.map(r => r.km).sort((a, b) => a - b), tm = res.map(r => r.time).sort((a, b) => a - b);
console.log('km p10/p25/med/p75/p90/max', q(km, .1), q(km, .25), q(km, .5), q(km, .75), q(km, .9), km[km.length - 1]);
console.log('time p10/med/p90/max', q(tm, .1), q(tm, .5), q(tm, .9), tm[tm.length - 1]);
const end = {}; res.forEach(r => end[r.ending] = (end[r.ending] || 0) + 1); console.log('endings', end);
const ms = {}; res.forEach(r => r.milestones.split(',').filter(Boolean).forEach(m => ms[m] = (ms[m] || 0) + 1)); console.log('milestones', ms, 'ufo', res.filter(r => r.ufo).length);
const byDog = {}; res.forEach(r => (byDog[r.dog] = byDog[r.dog] || []).push(r.km));
for (const d in byDog) { const a = byDog[d].sort((x, y) => x - y); console.log(d, 'med', q(a, .5), 'max', a[a.length - 1], 'space', res.filter(r => r.dog === d && r.milestones.includes('space')).length + '/' + a.length); }
console.log('presents med', q(res.map(r => r.presents).sort((a, b) => a - b), .5));
console.log('errors', errs);
await browser.close();
// a run that never ended within DL.debug.SIM_MAX_TIME game s is a bug (stuck autopilot / endless flight)
const capped = res.filter(r => r.ending === 'cap');
if (capped.length) { console.log('CAPPED RUNS (hit the simulate time cap):', JSON.stringify(capped)); process.exit(1); }
if (errs.length) process.exit(1);
