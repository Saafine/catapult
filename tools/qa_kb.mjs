// QA: real-keyboard runs (like the `full` scenario), several in parallel pages.
//   node tools/qa_kb.mjs [runs=8] [policy=kb|aim] [--par=4] [--tune='{"lane":{"max":0}}']
// kb  = the `full` scenario policy: sweet push, perfect jump, sensible flaps, SPACE near the ground (= stomp)
// aim = kb + a human-like eye for the glowing boost lane (flap along it) and ↓ to keep stomp chains going
import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n, d) => { const a = args.find((x) => x.startsWith('--' + n + '=')); return a ? a.slice(n.length + 3) : d; };
const pos = args.filter((a) => !a.startsWith('--'));
const RUNS = +(pos[0] || 8), POL = pos[1] || 'kb', PAR = +flag('par', 4), TUNE = flag('tune', null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ channel: 'chrome' });
const errs = [];

async function oneRun(idx) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.DL_TUTORIAL = 0; }); // no first-run tutorial stops in QA runs
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
  await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug);
  if (TUNE) await page.evaluate((t) => { t = JSON.parse(t); for (const k in t) Object.assign(DL.Objects.TUNE[k], t[k]); }, TUNE);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => DL.Game.state === 'select');
  for (let k = 0; k < idx % 5; k++) { await page.keyboard.press('ArrowRight'); await sleep(120); }
  await sleep(200);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => DL.Game.state === 'gauge');
  await page.waitForFunction(() => { const g = DL.Game.world.gauge; return g.value > DL.CFG.SWEET_MIN + 0.02 && g.value < DL.CFG.SWEET_MAX - 0.02; }, null, { timeout: 8000, polling: 16 });
  await page.keyboard.press('Space');
  await page.waitForFunction(() => DL.Game.state === 'ramp', null, { timeout: 3000 });
  await page.waitForFunction(() => DL.Game.world.ramp.cue, null, { timeout: 10000, polling: 16 });
  await page.waitForFunction(() => DL.Game.world.ramp.ttl < (DL.Game.jumpPerfectMid ? DL.Game.jumpPerfectMid() + 0.012 : 0.12) || DL.Game.state !== 'ramp', null, { timeout: 5000, polling: 8 }); // aim at the PERFECT band
  await page.keyboard.press('Space');
  await page.waitForFunction(() => DL.Game.state !== 'ramp', null, { timeout: 3000 });
  const t0 = Date.now();
  while (Date.now() - t0 < 150000) {
    // read what a player would see this frame
    const s = await page.evaluate((pol) => {
      const G = DL.Game, w = G.world, p = w.player, C = DL.CFG;
      let lane = null;
      if (pol === 'aim') {
        let bd = 1e9;
        for (const o of w.objects) {
          if (!o.lane || o.used || (o.type !== 'present' && o.type !== 'rocket')) continue;
          const dx = o.x - p.x;
          if (dx > 150 && dx < 3200 && dx < bd) { bd = dx; lane = { x: o.x, y: o.y }; }
        }
      }
      const tl = p.vy < 0 ? p.y / -p.vy : 99, landX = p.x + p.vx * Math.min(tl, 3);
      const hole = w.objects.some((o) => o.type === 'hole' && o.x > p.x - 100 && Math.abs(o.x - landX) < o.w / 2 + 160);
      return { risk: !!p.holeRisk, state: G.state, x: p.x, y: p.y, vx: p.vx, vy: p.vy, st: p.stamina, frozen: p.frozen, heat: p.heat, zone: !p.onGround && p.y < DL.CFG.LOW_ZONE && p.vy < -250, ground: p.onGround, tow: !!p.tow, meteor: p.meteor, lane, hole, cost: C.FLAP_COST };
    }, POL);
    if (s.state !== 'flight') break;
    let key = null;
    if (s.frozen > 0) key = 'Space';
    else if (s.tow || s.meteor) key = null;
    else if (s.heat > 0.25 && s.st > 11) key = 'Space';
    else if (POL === 'aim' && s.lane && !s.zone) { const tt = Math.min(0.35, (s.lane.x - s.x) / Math.max(300, s.vx)); if (s.y + s.vy * tt < s.lane.y - 30 && s.st > 12 && s.vy < 450) key = 'Space'; }
    else if (POL === 'aim' && s.hole && s.vy < 0 && s.y < 900 && !s.zone && s.st > s.cost) key = 'Space';
    else if (s.risk && s.st > s.cost) key = 'Space'; // the HUD says HOP! over a hole (game sets p.holeRisk)
    else if (s.zone && s.st > 20) key = POL === 'aim' ? (s.hole ? null : 'ArrowDown') : 'Space';
    else if (s.vy < -300 && s.y > 300 && s.y < 900 && s.st > 45) key = 'Space';
    else if (s.ground && s.st > 30) key = 'Space';
    if (key) await page.keyboard.press(key);
    await sleep(50);
  }
  await page.waitForFunction(() => DL.Game.state === 'end' || DL.Game.state === 'results', null, { timeout: 10000 });
  const r = await page.evaluate(() => { const w = DL.Game.world; return { km: +(w.result.dist / 1200).toFixed(1), t: +w.runTime.toFixed(1), alt: Math.round(w.stats.maxAlt / 1.2), end: w.result.ending, ms: Object.keys(w.flags.milestones).join(','), dog: w.dogId, jump: w.stats.jumpQuality, chain: w.stats.chain || 0, lanes: (w.lanes ? w.lanes.hit + '/' + w.lanes.n : '-'), boosts: w.stats.boosts }; });
  await ctx.close();
  return r;
}

const rows = [];
for (let i = 0; i < RUNS; i += PAR) {
  const batch = [];
  for (let k = i; k < Math.min(RUNS, i + PAR); k++) batch.push(oneRun(k).catch((e) => ({ err: String(e).split('\n')[0] })));
  rows.push(...(await Promise.all(batch)));
}
console.table(rows);
const ok = rows.filter((r) => r.km != null), km = ok.map((r) => r.km).sort((a, b) => a - b), t = ok.map((r) => r.t).sort((a, b) => a - b);
const q = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
console.log(`${POL} real-keyboard x${ok.length}: km p25/med/p75 ${q(km, .25)}/${q(km, .5)}/${q(km, .75)} | t med ${q(t, .5)} | clouds ${ok.filter((r) => r.ms.includes('clouds')).length} space ${ok.filter((r) => r.ms.includes('space')).length}`);
const ends = {}; ok.forEach((r) => { ends[r.end] = (ends[r.end] || 0) + 1; });
console.log('endings', Object.entries(ends).map(([k, v]) => `${k} ${v} (${Math.round(100 * v / ok.length)}%)`).join(' | '), '| jumps', JSON.stringify(ok.reduce((m, r) => { m[r.jump] = (m[r.jump] || 0) + 1; return m; }, {})));
console.log('errors', errs);
await browser.close();
if (errs.length) process.exit(1);
