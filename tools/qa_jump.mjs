// QA: how hard is the PERFECT jump? Presses SPACE (a real keydown through the game's input handler)
// at a uniformly random REAL time inside the jump window and tallies the resulting jump quality.
//   node tools/qa_jump.mjs [trials=120] [--par=3] [--window=cue|late]
//   cue  = random over the whole visible cue (cue appears -> lip)          [default]
//   late = random over the last 600 ms before the lip (a player who waits for the marker)
// Also measures the real-time (ms) width of the PERFECT and GOOD windows at the lip, slow-mo included.
import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n, d) => { const a = args.find((x) => x.startsWith('--' + n + '=')); return a ? a.slice(n.length + 3) : d; };
const pos = args.filter((a) => !a.startsWith('--'));
const TRIALS = +(pos[0] || 120), PAR = +flag('par', 3), WIN = flag('window', 'cue');
const DOGS = ['maple', 'biscuit', 'dash', 'bruno', 'pixel'];
const browser = await chromium.launch({ channel: 'chrome' });
const errs = [];

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.DL_TUTORIAL = 0; }); // no first-run tutorial stops in QA runs
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug);
  await page.evaluate(() => DL.debug.clearStorage());
  return { ctx, page };
}

// one ride with no press: real-time timeline of the cue (ms from cue to each zone edge and to the lip)
async function measureWindows(page, dog) {
  return page.evaluate((dog) => new Promise((res) => {
    const G = DL.Game, C = DL.CFG, LATE = C.JUMP_LATE_TIME || 0;
    DL.debug.startRun({ dog, power: 0.86 });
    let t0 = null, tGood = null, tPerf = null, tLate = null;
    const hook = () => {
      const r = G.world.ramp, now = performance.now();
      if (G.state !== 'ramp') {
        G.hooks.postStep.splice(G.hooks.postStep.indexOf(hook), 1);
        const tLip = now;
        res({ dog, cueMs: tLip - t0, goodMs: tLip - tGood, perfectMs: (tLate || tLip) - tPerf, lateMs: tLate ? tLip - tLate : 0 });
        return;
      }
      if (r.cue && t0 == null) t0 = now;
      if (r.cue && tGood == null && r.ttl <= C.JUMP_GOOD_TIME) tGood = now;
      if (r.cue && tPerf == null && r.ttl <= C.JUMP_PERFECT_TIME) tPerf = now;
      if (r.cue && LATE && tLate == null && r.ttl < LATE) tLate = now;
    };
    G.hooks.postStep.push(hook);
  }), dog);
}

async function trial(page, dog, win) {
  return page.evaluate(({ dog, win }) => new Promise((res) => {
    const G = DL.Game, E = DL.events;
    DL.debug.startRun({ dog, power: 0.86 });
    const fire = () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));
      setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true })), 40);
    };
    const onCue = () => {
      E.off('jumpCue', onCue);
      const start = win.lateMs ? Math.max(0, win.cueMs - win.lateMs) : 0;
      const delay = start + Math.random() * (win.cueMs - start);
      setTimeout(fire, delay);
    };
    E.on('jumpCue', onCue);
    const onTake = (e) => { E.off('takeoff', onTake); E.off('jumpCue', onCue); res({ dog, q: e.quality, late: !!e.late }); };
    E.on('takeoff', onTake);
  }), { dog, win });
}

const pages = [];
for (let i = 0; i < PAR; i++) pages.push(await newPage());
// window widths per dog (ramp speed differs by dog)
const widths = {};
for (const dog of DOGS) widths[dog] = await measureWindows(pages[0].page, dog);
console.table(Object.values(widths).map((w) => ({ dog: w.dog, cueMs: Math.round(w.cueMs), goodMs: Math.round(w.goodMs), perfectMs: Math.round(w.perfectMs), lateGoodMs: Math.round(w.lateMs) })));

const tally = { perfect: 0, good: 0, early: 0, missed: 0 };
let n = 0;
const lanes = pages.map(({ page }, li) => (async () => {
  for (let i = li; i < TRIALS; i += PAR) {
    const dog = DOGS[i % DOGS.length];
    const win = { cueMs: widths[dog].cueMs, lateMs: WIN === 'late' ? 600 : 0 };
    const r = await trial(page, dog, win);
    tally[r.q] = (tally[r.q] || 0) + 1; n++;
  }
})());
await Promise.all(lanes);
const pct = (k) => (100 * tally[k] / n).toFixed(1) + '%';
console.log(`random SPACE over the ${WIN === 'late' ? 'last 600 ms' : 'whole cue window'} x${n}: perfect ${pct('perfect')} | good ${pct('good')} | early ${pct('early')} | missed ${pct('missed')}`);
console.log('errors', errs);
await browser.close();
if (errs.length) process.exit(1);
