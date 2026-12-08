// QA: autopilot (DL.debug.simulate) ending mix over fixed seeds + why each SPLAT happened.
//   node tools/qa_autosplat.mjs [runs=160] [seed=1000]
import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N = +(process.argv[2] || 160), SEED = +(process.argv[3] || 1000);
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
await page.addInitScript(() => { window.DL_TUTORIAL = 0; }); // no first-run tutorial stops in QA runs
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug);
const out = await page.evaluate(({ n, seed }) => {
  const G = DL.Game, E = DL.events, why = [];
  let trail = [];
  const keep = (name) => (e) => { const p = G.world.player; trail.push(name + '@y' + Math.round(p.y) + ',vy' + Math.round(p.vy) + ',st' + Math.round(p.stamina)); if (trail.length > 6) trail.shift(); };
  ['flap', 'stomp', 'stompCancel', 'land', 'bounce', 'stompLand'].forEach((n) => E.on(n, keep(n)));
  E.on('state', () => { trail = []; });
  let pre = null;
  G.hooks.preStep.push(() => { if (G.state === 'flight') { const p = G.world.player; pre = { y: Math.round(p.y), vy: Math.round(p.vy), vx: Math.round(p.vx), st: Math.round(p.stamina), stomping: p.stomping, ground: p.onGround, risk: p.holeRisk, zone: p.inStompZone, frozen: p.frozen > 0 }; } });
  E.on('crash', (e) => { if (e.kind === 'splat') why.push({ seed: G.world.seed, pre, trail: trail.join(' > ') }); });
  const res = DL.debug.simulate(n, { seed });
  return { res, why };
}, { n: N, seed: SEED });
for (const w of out.why) console.log(JSON.stringify(w.pre), '|', w.trail);
const res0 = out.res;
const ends = {}; res0.forEach((r) => { ends[r.ending] = (ends[r.ending] || 0) + 1; });
const km = res0.map((r) => r.km).sort((a, b) => a - b), q = (p) => km[Math.floor(km.length * p)];
console.log(`autopilot x${N} seed ${SEED}: km p25/med/p75 ${q(.25)}/${q(.5)}/${q(.75)}`);
console.log('endings', Object.entries(ends).map(([k, v]) => `${k} ${v} (${Math.round(100 * v / N)}%)`).join(' | '));
console.log('errors', errs);
await browser.close();
const capped = res0.filter((r) => r.ending === 'cap');
if (capped.length) { console.log('CAPPED RUNS (hit the simulate time cap):', JSON.stringify(capped)); process.exit(1); }
if (errs.length) process.exit(1);
