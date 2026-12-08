// QA: skill-vs-outcome balance. Runs headless in-page policies that press the real
// logical buttons (DL.Input.press) with a human-like decision interval, and reports
// distance / time / altitude / milestones per policy.
//   node tools/qa_skill.mjs [runsPerPolicy=40] [policy,policy...]
// Policies:
//   none      no input at all (push 0.86, perfect jump, never flaps)
//   poor      off-sweet push, early jump, occasional random flaps, never aims
//   kb        the `full` keyboard scenario policy (sweet push, perfect jump, sensible flaps,
//             SPACE near the ground = stomp)
//   human     sweet push, perfect jump, flaps whenever the dog sinks (SPACE in the stomp zone = stomp)
//   skilled   human + follows boost lanes + ↓ stomp chains, avoids stomping into holes
//   pro       kb + steers toward visible boosts / boost lanes and keeps stomp chains going
import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N = +(process.argv[2] || 40);
const POLICIES = (process.argv[3] || 'none,poor,kb,pro').split(',');
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
await page.addInitScript(() => { window.DL_TUTORIAL = 0; }); // no first-run tutorial stops in QA runs
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug);

const TUNE = process.env.TUNE ? JSON.parse(process.env.TUNE) : null; // e.g. TUNE='{"lane":{"max":2}}'
const out = await page.evaluate(({ n, policies, tune }) => {
  if (tune) for (const k in tune) Object.assign(DL.Objects.TUNE[k], tune[k]);
  const G = DL.Game, CFG = DL.CFG, U = DL.U, Input = DL.Input, D = DL.debug;
  D.autopilot(false);
  const DECIDE = 0.06; // s between "human" decisions
  function target(w, p) {
    // nearest worthwhile pickup ahead that a human would aim for
    let best = null, bd = 1e9;
    for (const o of w.objects || []) {
      if (o.used) continue;
      const boost = o.type === 'rocket' || o.type === 'wings' || o.type === 'sleigh' || (o.type === 'present' && (o.lane || o.golden));
      if (!boost) continue;
      const dx = o.x - p.x;
      if (dx < 150 || dx > 3200 || Math.abs(o.y - p.y) > 1600) continue;
      const score = dx + Math.abs(o.y - p.y) * 0.5 - (o.type === 'rocket' ? 600 : 0) - (o.lane ? 5000 : 0); // the glowing boost lane wins
      if (score < bd) { bd = score; best = o; }
    }
    return best;
  }
  function decide(pol, w, p, rnd) {
    if (pol === 'none') return null;
    if (p.frozen > 0) return pol === 'poor' ? (rnd() < 0.3 ? 'action' : null) : 'action';
    if (p.tow || p.meteor) return null;
    if (pol === 'skilled') {
      // a good human: sensible flapping + follows the glowing boost lane + ↓ to keep stomp chains (not into holes)
      if (p.heat > 0.3 && p.stamina > 11) return 'action';
      let lane = null;
      for (const o of w.objects) if (o.lane && !o.used && (o.type === 'present' || o.type === 'rocket') && o.x - p.x > 150 && o.x - p.x < 3200 && (!lane || o.x < lane.x)) lane = o;
      if (lane && !(!p.onGround && p.y < CFG.LOW_ZONE && p.vy < -250)) {
        const tt = Math.min(0.35, (lane.x - p.x) / Math.max(300, p.vx));
        return p.y + p.vy * tt < lane.y - 30 && p.stamina > 12 && p.vy < 450 ? 'action' : null;
      }
      const tl = p.vy < 0 ? p.y / -p.vy : 99, landX = p.x + p.vx * Math.min(tl, 3);
      const hole = w.objects.some((o) => o.type === 'hole' && o.x > p.x - 100 && Math.abs(o.x - landX) < o.w / 2 + 160);
      if ((!p.onGround && p.y < CFG.LOW_ZONE && p.vy < -250)) return null;
      if (hole && p.vy < 0 && p.y < 900 && p.stamina > CFG.FLAP_COST) return 'action';
      if (p.vy < -450 && p.stamina > 30) return 'action';
      if (p.onGround && p.stamina > 30) return 'action';
      return null;
    }
    if (pol === 'human') {
      // the reviewer's "sensible flapping": flap whenever the dog sinks, keep a little stamina, SPACE near the ground
      if (p.heat > 0.3 && p.stamina > 11) return 'action';
      if (p.vy < -450 && p.stamina > 30) return 'action';
      if (p.onGround && p.stamina > 30) return 'action';
      return null;
    }
    if (pol === 'poor') {
      if (p.heat > 0.6 && p.stamina > 11) return 'action';
      if (p.vy < -200 && p.stamina > 40 && rnd() < 0.12) return 'action';
      return null;
    }
    if (p.heat > (pol === 'pro' ? 0.12 : 0.25) && p.stamina > 11) return 'action';
    if (pol === 'pro') {
      // look before you stomp: flap over a hole under the landing point
      const tl = p.vy < 0 ? p.y / -p.vy : 99, landX = p.x + p.vx * Math.min(tl, 3);
      const hole = (w.objects || []).find((o) => o.type === 'hole' && o.x > p.x - 100 && Math.abs(o.x - landX) < o.w / 2 + 160);
      if (hole && p.vy < 0 && p.y < 900) return !(!p.onGround && p.y < CFG.LOW_ZONE && p.vy < -250) && p.stamina > CFG.FLAP_COST && p.flapCd <= 0 ? 'action' : null; // SPACE in the stomp zone would stomp
      const t = target(w, p);
      if (t && !(!p.onGround && p.y < CFG.LOW_ZONE && p.vy < -250) && (p.stamina > 26 || t.type === 'rocket')) {
        // altitude-hold toward the target: flap when we'll sink below it shortly
        const time = Math.min(0.35, (t.x - p.x) / Math.max(300, p.vx));
        if (p.y + p.vy * time < t.y - 30 && p.stamina > 12 && p.vy < 450) return 'action';
        return null;
      }
            if (p.onGround && p.stamina > 30) return 'action';
      return null; // no low flaps: ride the stomp chain instead
    }
    if ((!p.onGround && p.y < CFG.LOW_ZONE && p.vy < -250) && p.stamina > 20) return 'action';
    if (p.vy < -300 && p.y > CFG.LOW_ZONE && p.y < 900 && p.stamina > 45) return 'action';
    if (p.onGround && p.stamina > 30) return 'action';
    return null;
  }
  const res = {};
  for (const pol of policies) {
    const rows = [];
    for (let i = 0; i < n; i++) {
      const seed = 5000 + i * 7919;
      let s = seed >>> 0; const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
      const dog = DL.Dogs.list[i % DL.Dogs.list.length].id;
      const power = pol === 'poor' ? 0.4 + rnd() * 0.35 : 0.86;
      D.startRun({ dog, seed, power, jumpQuality: pol === 'poor' ? (rnd() < 0.5 ? 'early' : 'good') : 'perfect' });
      let steps = 0, acc = 0, maxChain = 0; const laneLog = [];
      while ((G.state === 'gauge' || G.state === 'ramp' || G.state === 'flight') && steps < 120 * 300) {
        const w = G.world, p = w.player;
        if (G.state === 'flight') {
          acc += CFG.STEP;
          if (acc >= DECIDE) { acc = 0; const b = decide(pol, w, p, rnd); if (b) Input.press(b); }
          maxChain = Math.max(maxChain, p.chain || 0);
          for (const o of w.objects) if (o.type === 'lane' && !o._qa) { o._qa = { st: Math.round(p.stamina), vx: Math.round(p.vx), vy: Math.round(p.vy), dy: [] }; laneLog.push(o); }
          for (const o of laneLog) { const q = o._qa; for (let k = q.dy.length; k < o.pts.length && p.x >= o.pts[k][0]; k++) q.dy.push(Math.round(p.y - o.pts[k][1])); }
        }
        G.step(CFG.STEP); steps++;
      }
      const w = G.world, r = w.result || {};
      rows.push({ km: +U.toKm(r.dist || 0).toFixed(1), t: +w.runTime.toFixed(1), alt: Math.round(U.toM(w.stats.maxAlt)), end: r.ending, ms: Object.keys(w.flags.milestones), boosts: w.stats.boosts, chain: maxChain, lanes: (w.lanes && w.lanes.hit) || 0, lanesN: (w.lanes && w.lanes.n) || 0, laneLog: laneLog.map((o) => ({ i: o.idx, hit: o.rocket.used, ...o._qa })) });
    }
    res[pol] = rows;
  }
  G.toTitle();
  return res;
}, { n: N, policies: POLICIES, tune: TUNE });

const q = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
for (const pol of POLICIES) {
  const r = out[pol];
  const km = r.map((x) => x.km).sort((a, b) => a - b), t = r.map((x) => x.t).sort((a, b) => a - b);
  const cnt = (m) => r.filter((x) => x.ms.includes(m)).length;
  const end = {}; r.forEach((x) => { end[x.end] = (end[x.end] || 0) + 1; });
  console.log(`${pol.padEnd(5)} n=${r.length} km p10/p25/med/p75/p90 ${q(km, .1)}/${q(km, .25)}/${q(km, .5)}/${q(km, .75)}/${q(km, .9)} max ${km[km.length - 1]} | t p10/med/p90 ${q(t, .1)}/${q(t, .5)}/${q(t, .9)} | clouds ${cnt('clouds')} space ${cnt('space')} | ${JSON.stringify(end)} | boosts med ${q(r.map((x) => x.boosts).sort((a, b) => a - b), .5)} | chain max med ${q(r.map((x) => x.chain).sort((a, b) => a - b), .5)} | lanes hit/spawned ${r.reduce((a, x) => a + x.lanes, 0)}/${r.reduce((a, x) => a + x.lanesN, 0)}`);
}
if (process.argv.includes('--verbose')) console.log(JSON.stringify(out, null, 1));
console.log('errors', errs);
await browser.close();
if (errs.length) process.exit(1);
