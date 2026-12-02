#!/usr/bin/env node
// Headless Playwright harness for Falk Off the Roof.
// Usage: node tools/play.mjs [scenario|all] [--headed] [--dpr=2] [--w=1280 --h=720] [--mobile]
// Screenshots -> tools/shots/<scenario>.png. Exits non-zero on console errors / page errors / failed checks.
import { chromium } from 'playwright';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const URL_BASE = pathToFileURL(path.join(ROOT, 'index.html')).href;

const args = process.argv.slice(2);
const flag = (name, def) => { const a = args.find((x) => x.startsWith('--' + name)); if (!a) return def; const v = a.split('=')[1]; return v === undefined ? true : v; };
const wanted = args.filter((a) => !a.startsWith('--'));
const DPR = +flag('dpr', 1), W = +flag('w', 1280), H = +flag('h', 720), HEADED = !!flag('headed', false), MOBILE = !!flag('mobile', false);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
function check(cond, msg) { if (!cond) { failures.push(msg); console.log('   CHECK FAILED: ' + msg); } }

async function snap(page, name) {
  const file = path.join(SHOTS, name + '.png');
  await page.screenshot({ path: file });
  console.log('   shot: tools/shots/' + name + '.png');
}
const snapshot = (page) => page.evaluate(() => DL.debug.getSnapshot());
async function waitFor(page, fnSrc, timeout = 10000, arg) {
  await page.waitForFunction(fnSrc, arg, { timeout, polling: 50 });
}
const waitState = (page, s, timeout = 10000) => waitFor(page, (st) => DL.Game.state === st, timeout, s);

/* ------------------------------------------------------------ scenarios */
const SCENARIOS = {
  async title(page) {
    await sleep(900);
    const s = await snapshot(page);
    check(s.state === 'title', 'title state, got ' + s.state);
    await snap(page, 'title');
  },

  async select(page) {
    await page.keyboard.press('Space');
    await waitState(page, 'select');
    await page.keyboard.press('ArrowRight');
    await sleep(500);
    check(await page.locator('.dog-card').count() >= 4, 'dog cards present');
    check(await page.locator('.dog-card .today').count() >= 4, 'today flights per dog shown');
    await snap(page, 'select');
  },

  async gauge(page) {
    await page.evaluate(() => DL.debug.startRun({ dog: 'biscuit' }));
    await sleep(700);
    const s = await snapshot(page);
    check(s.state === 'gauge' && s.gauge.value > 0, 'gauge oscillating');
    await snap(page, 'gauge');
  },

  async ramp(page) {
    await page.evaluate(() => DL.debug.skipTo('ramp', { dog: 'dash' }));
    await sleep(450);
    const s = await snapshot(page);
    check(s.state === 'ramp', 'ramp state, got ' + s.state);
    await snap(page, 'ramp');
  },

  async cue(page) {
    await page.evaluate(() => DL.debug.skipTo('cue', { dog: 'maple' }));
    await sleep(120);
    const s = await snapshot(page);
    check(s.ramp.cue && !s.ramp.jumped, 'jump cue visible');
    await snap(page, 'cue');
    // press SPACE for real and verify a jump happened
    await page.keyboard.press('Space');
    await sleep(200);
    const s2 = await snapshot(page);
    check(s2.state === 'flight' && s2.ramp.jumped, 'jump via keyboard -> flight (' + s2.state + ', q=' + s2.ramp.quality + ')');
  },

  async missed(page) {
    await page.evaluate(() => DL.debug.startRun({ dog: 'bruno', power: 0.5, jumpQuality: 'missed' }));
    await waitState(page, 'flight', 8000);
    await sleep(350);
    const s = await snapshot(page);
    check(s.ramp.quality === 'missed', 'missed jump recorded');
    await snap(page, 'missed');
  },

  async flight(page) {
    await page.evaluate(() => DL.debug.skipTo('flight', { dog: 'maple', t: 0.25 }));
    await sleep(500);
    const s = await snapshot(page);
    check(s.state === 'flight' && s.vx > 500, 'flying fast');
    await snap(page, 'flight');
    await page.keyboard.press('Space');
    await sleep(80);
    const s2 = await snapshot(page);
    check(s2.stats.flaps >= 1, 'flap registered');
  },

  async objects(page) {
    await page.evaluate(() => {
      const D = DL.debug;
      D.setSeed(4242);
      D.teleport({ x: 20000, y: 450, vx: 0, vy: 0 });
      D.clearObjects();
      D.spawn('present', 20250, 700); D.spawn('present', 20400, 760); D.spawn('present', 20550, 700);
      D.spawn('rocket', 20800, 650); D.spawn('wings', 21050, 700);
      D.spawn('storm', 20500, 1050); D.spawn('sleigh', 19750, 900, { vx: 0 });
      D.spawn('reindeer', 19900, 0); D.spawn('trampoline', 20400, 0); D.spawn('hole', 20850, 0); D.spawn('wind', 19500, 700, { w: 500, h: 500 });
      D.setPlayer({ stamina: 100 });
      D.setTimeScale(0.0001);
    });
    await sleep(500);
    await snap(page, 'objects');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async freeze(page) {
    await page.evaluate(() => {
      const D = DL.debug;
      D.teleport({ x: 30000, y: 2000, vx: 1200, vy: 300 });
      D.clearObjects();
      D.spawn('wind', 32000, 2000, { w: 6000, h: 3000 });
    });
    await waitFor(page, () => DL.Game.world.player.frozen > 0, 6000);
    await sleep(250);
    await snap(page, 'freeze');
  },

  async chinook(page) {
    await page.evaluate(() => {
      const D = DL.debug;
      D.teleport({ x: 40000, y: 600, vx: 900, vy: -200 });
      D.clearObjects();
      D.spawn('chinook', 40400, 0);
    });
    await sleep(900);
    const s = await snapshot(page);
    check(s.vy > 0, 'chinook lifts the dog (vy=' + s.vy.toFixed(0) + ')');
    await snap(page, 'chinook');
  },

  async sleigh(page) {
    await page.evaluate(() => {
      const D = DL.debug;
      D.teleport({ x: 50000, y: 2200, vx: 1200, vy: 0 });
      D.clearObjects();
      D.spawn('sleigh', 50350, 2200, { vx: 0 });
    });
    await waitFor(page, () => DL.debug.getSnapshot().flags.tow === 'sleigh', 5000);
    await sleep(400);
    await snap(page, 'sleigh');
  },

  async storm(page) {
    await page.evaluate(() => {
      const D = DL.debug;
      D.teleport({ x: 60000, y: 2500, vx: 1500, vy: 0 });
      D.clearObjects();
      D.spawn('storm', 60500, 2500);
    });
    await waitFor(page, () => DL.Game.world.player.stun > 0, 5000);
    await sleep(80);
    await snap(page, 'storm');
  },

  async space(page) {
    await page.evaluate(() => DL.debug.teleport({ x: 70000, y: DL.CFG.SPACE_Y + 600, vx: 1600, vy: 150 }));
    await sleep(900);
    const s = await snapshot(page);
    check(s.flags.inSpace, 'in space');
    check(s.flags.milestones.includes('space'), 'SPACE milestone');
    await snap(page, 'space');
  },

  async ufo(page) {
    await page.evaluate(() => DL.debug.teleport({ x: 80000, y: DL.CFG.SPACE_Y + 900, vx: 1500, vy: 100 }));
    await waitFor(page, () => DL.debug.getSnapshot().flags.tow === 'ufo', 12000);
    await sleep(700);
    await snap(page, 'ufo');
  },

  async meteor(page) {
    await page.evaluate(() => {
      DL.debug.teleport({ x: 90000, y: 9000, vx: 1000, vy: -1300 });
      DL.debug.setPlayer({ stamina: 0 });
    });
    await waitFor(page, () => DL.Game.world.player.meteor, 10000);
    await sleep(250);
    await snap(page, 'meteor');
    await waitState(page, 'end', 15000);
    await sleep(450);
    await snap(page, 'kaboom');
    const s = await snapshot(page);
    check(s.result && s.result.ending === 'kaboom', 'kaboom ending');
  },

  async hole(page) {
    await page.evaluate(() => {
      const D = DL.debug;
      D.teleport({ x: 100000, y: 400, vx: 900, vy: -600 });
      D.clearObjects();
      D.setPlayer({ stamina: 0 });
      D.spawn('hole', 100470, 0, { w: 700 });
    });
    await waitState(page, 'end', 6000);
    const ts = await page.evaluate(() => DL.FX.timeScale());
    check(ts < 0.8, 'crash slow motion (timeScale ' + ts.toFixed(2) + ')');
    await sleep(500);
    await snap(page, 'hole');
    const s = await snapshot(page);
    check(s.result && s.result.ending === 'splat', 'splat ending');
  },

  async holewarn(page) {
    // a hole in the landing path pulses a THIN ICE warning once the dog is in stomp range
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 100000, y: 420, vx: 900, vy: -300 }); D.clearObjects(); D.setPlayer({ stamina: 100 }); D.spawn('hole', 100700, 0, { w: 300 }); D.spawn('hole', 104500, 0, { w: 260 }); });
    await waitFor(page, () => DL.Game.world.objects.some((o) => o.type === 'hole' && o.warn > 0.9), 2000);
    await page.evaluate(() => DL.debug.setTimeScale(0.0001));
    await sleep(150);
    const h = await page.evaluate(() => DL.Game.world.objects.filter((o) => o.type === 'hole').map((o) => ({ warn: o.warn, danger: o.danger })));
    check(h[0].warn > 0.9 && h[0].danger, 'hole in the landing path is flagged');
    check(!(h[1].warn > 0.1), 'hole far beyond the landing point is not flagged');
    await snap(page, 'holewarn');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async heli(page) {
    // Falkbuilt helicopter: edge cue, skids = ride (tow), bucket = dirt dump (player.dirty)
    await page.evaluate(() => { window.__hv = []; ['heliRide', 'dirtDump', 'falkedUp'].forEach((n) => DL.events.on(n, (e) => window.__hv.push(n + (e && e.reason ? ':' + e.reason : '')))); });
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 40000, y: 1300, vx: 1200, vy: 0 }); D.clearObjects(); D.spawn('helicopter', DL.Game.world.cam.x + DL.screen.w / 2 / DL.Game.world.cam.zoom + 900, 1700, { vx: 0 }); D.setPlayer({ stamina: 100 }); D.setTimeScale(0.0001); });
    await sleep(250);
    await snap(page, 'heli-cue');
    await page.evaluate(() => { const D = DL.debug; D.setTimeScale(1); D.teleport({ x: 50000, y: 1400, vx: 1100, vy: 0 }); D.clearObjects(); D.spawn('helicopter', 50450, 1430, { vx: 0 }); D.setPlayer({ stamina: 100, dirty: 0, boost: null }); });
    await waitFor(page, () => DL.Game.world.player.tow && DL.Game.world.player.tow.kind === 'heli', 4000);
    await sleep(500);
    await snap(page, 'heli-ride');
    await waitFor(page, () => !DL.Game.world.player.tow, 4000);
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 60000, y: 1100, vx: 1100, vy: 0 }); D.clearObjects(); D.spawn('helicopter', 60420, 1560, { vx: 0 }); D.setPlayer({ stamina: 100, tow: null, boost: null, dirty: 0 }); });
    await waitFor(page, () => DL.Game.world.player.dirty > 0, 4000);
    const vx = await page.evaluate(() => DL.Game.world.player.vx);
    check(vx < 1050, 'dirt dump slows the dog (vx=' + Math.round(vx) + ')');
    await sleep(200);
    await snap(page, 'heli-dump');
    const ev = await page.evaluate(() => window.__hv);
    console.log('   heli events:', ev.join(' '));
    check(ev.includes('heliRide') && ev.includes('dirtDump') && ev.includes('falkedUp:dirt'), 'heliRide + dirtDump + falkedUp{dirt} emitted');
  },

  async controls(page) {
    // right click = stomp (no context menu), ↑ = pure flap (even in the stomp zone), left click = flap, SPACE in zone = stomp
    await page.evaluate(() => {
      window.__ctx = []; window.__kd = [];
      window.addEventListener('contextmenu', (e) => window.__ctx.push(e.defaultPrevented));
      window.addEventListener('keydown', (e) => window.__kd.push(e.code + ':' + e.defaultPrevented));
      const D = DL.debug; D.teleport({ x: 100000, y: 1500, vx: 1000, vy: 0 }); D.clearObjects(); D.setPlayer({ stamina: 100 });
    });
    await sleep(150);
    await page.mouse.click(640, 400, { button: 'right' });
    await sleep(60);
    let s = await snapshot(page);
    check(s.stats.stomps === 1 && s.flags.stomping, 'right click stomps in flight (stomps=' + s.stats.stomps + ')');
    check((await page.evaluate(() => window.__ctx)).every((x) => x) && (await page.evaluate(() => window.__ctx.length)) > 0, 'context menu suppressed');
    await page.evaluate(() => DL.debug.teleport({ x: 101000, y: 1500, vx: 1000, vy: 0 }));
    await page.evaluate(() => DL.debug.setPlayer({ stomping: false, stamina: 100 }));
    const f0 = (await snapshot(page)).stats.flaps;
    await page.keyboard.press('ArrowUp');
    await sleep(60);
    check((await snapshot(page)).stats.flaps === f0 + 1, 'ArrowUp flaps');
    await sleep(250);
    await page.mouse.click(640, 400);
    await sleep(60);
    check((await snapshot(page)).stats.flaps === f0 + 2, 'left click flaps');
    // in the stomp zone (no hole): ↑ still flaps, SPACE stomps
    await page.evaluate(() => { DL.debug.teleport({ x: 102000, y: 240, vx: 1000, vy: -600 }); DL.debug.setPlayer({ stamina: 100, flapCd: 0 }); DL.debug.setTimeScale(0.15); });
    await sleep(40);
    const st0 = (await snapshot(page)).stats;
    await page.keyboard.press('ArrowUp');
    await sleep(60);
    s = await snapshot(page);
    check(s.stats.flaps === st0.flaps + 1 && s.stats.stomps === st0.stomps, 'ArrowUp in the stomp zone = flap, not stomp');
    await page.evaluate(() => { DL.debug.teleport({ x: 103000, y: 240, vx: 1000, vy: -600 }); DL.debug.setPlayer({ stamina: 100, stomping: false }); });
    await sleep(40);
    await page.keyboard.press('Space');
    await sleep(60);
    s = await snapshot(page);
    check(s.stats.stomps === st0.stomps + 1, 'SPACE in the stomp zone = stomp');
    await page.evaluate(() => DL.debug.setTimeScale(1));
    const kd = await page.evaluate(() => window.__kd);
    check(kd.filter((k) => k.startsWith('ArrowUp')).every((k) => k.endsWith('true')), 'ArrowUp default prevented (no page scroll)');
    // right click on menus does nothing
    await page.evaluate(() => DL.Game.toTitle());
    await sleep(200);
    await page.mouse.click(640, 400, { button: 'right' });
    await sleep(100);
    check((await snapshot(page)).state === 'title', 'right click ignored on title');
  },

  async holehop(page) {
    // SPLAT fix: SPACE doesn't auto-stomp into a hole (flaps instead), a flap during a stomp over a hole hops, ↓ still stomps
    const setup = (x) => page.evaluate((x) => {
      const D = DL.debug; D.teleport({ x, y: 250, vx: 900, vy: -500 }); D.clearObjects(); D.setPlayer({ stamina: 100, stomping: false, flapCd: 0 });
      D.spawn('hole', x + 250, 0, { w: 500 }); D.setTimeScale(0.12);
      window.__hh = []; if (!window.__hhOn) window.__hhOn = ['stomp', 'stompCancel', 'crash', 'flap'].forEach((n) => DL.events.on(n, (e) => window.__hh.push(n + (e.hop ? ':hop' : ''))));
    }, x);
    await setup(100000);
    await sleep(80);
    check(await page.evaluate(() => DL.Game.world.player.holeRisk), 'hole in the landing path detected');
    await page.evaluate(() => DL.debug.setTimeScale(0.0001));
    await sleep(150);
    await snap(page, 'holehop-prompt');
    await page.evaluate(() => DL.debug.setTimeScale(0.12));
    await page.keyboard.press('Space');
    await sleep(80);
    let ev = await page.evaluate(() => window.__hh);
    check(ev.includes('flap') && !ev.includes('stomp'), 'SPACE over a hole flaps instead of stomping (' + ev.join(',') + ')');
    await page.evaluate(() => DL.debug.setTimeScale(1));
    await sleep(1800);
    check((await snapshot(page)).state === 'flight', 'flap carried the dog over the hole');
    // stomp started (↓) toward the hole, then SPACE = rescue hop
    await setup(110000);
    await page.keyboard.press('ArrowDown');
    await sleep(160); // > one sim step at 0.12x
    await page.keyboard.press('Space');
    await sleep(80);
    ev = await page.evaluate(() => window.__hh);
    check(ev.includes('stomp') && ev.includes('stompCancel') && ev.includes('flap:hop'), 'flap cancels a stomp over a hole with a hop (' + ev.join(',') + ')');
    await page.evaluate(() => DL.debug.setTimeScale(1));
    await sleep(1800);
    let s = await snapshot(page);
    check(s.state === 'flight', 'hop cleared the hole (state ' + s.state + ')');
    // explicit ↓ into a hole still stomps (and splats)
    await setup(120000);
    await page.evaluate(() => DL.debug.setTimeScale(1));
    await page.keyboard.press('ArrowDown');
    await waitState(page, 'end', 4000);
    s = await snapshot(page);
    check(s.result.ending === 'splat', 'explicit ↓ stomp into a hole splats');
    // SPACE still stomps when the stomp lands on solid ground just before a hole (its bounce clears it),
    // and a dog sliding toward a hole gets HOP! (SPACE flaps out of the slide)
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, C = DL.CFG, out = {};
      const prep = (o) => { D.startRun({ dog: 'maple', seed: 5, power: 0.86, jumpQuality: 'perfect' }); D.fastForward(8, () => G.state === 'flight'); D.setTimeScale(1); D.teleport(o); D.clearObjects(); D.setPlayer({ stamina: 100, stomping: false, flapCd: 0, onGround: !!o.ground }); };
      prep({ x: 130000, y: 250, vx: 700, vy: -500 });
      D.spawn('hole', 130000 + 700 * (250 / 1700) + 60 + 120, 0, { w: 240 }); // stomp touchdown 60 u before the near edge
      G.step(C.STEP); DL.Input.press('action'); G.step(C.STEP);
      out.stomped = G.world.player.stomping;
      D.fastForward(6, () => G.state !== 'flight' || G.world.player.onGround);
      out.after = G.state === 'flight' ? 'flight' : G.world.result.ending;
      prep({ x: 140000, y: 0, vx: 400, vy: 0, ground: true });
      D.spawn('hole', 140000 + 250, 0, { w: 200 });
      G.step(C.STEP); out.slideRisk = G.world.player.holeRisk;
      DL.Input.press('action'); G.step(C.STEP); out.hopped = !G.world.player.onGround && G.world.player.vy > 0;
      D.fastForward(3, () => G.state !== 'flight');
      out.slideAfter = G.state === 'flight' ? 'flight' : G.world.result.ending;
      return out;
    });
    check(r.stomped && r.after === 'flight', 'SPACE stomps onto solid ground just before a hole and the bounce clears it (' + JSON.stringify(r) + ')');
    check(r.slideRisk && r.hopped && r.slideAfter !== 'splat', 'sliding toward a hole: HOP! + SPACE hops over it (no SPLAT) (' + JSON.stringify(r) + ')');
  },

  async jumpwin(page) {
    // PERFECT is a narrow band before the lip; earlier = GOOD/EARLY, a hair late = GOOD (late), never PERFECT
    const C = await page.evaluate(() => ({ PT: DL.CFG.JUMP_PERFECT_TIME, LT: DL.CFG.JUMP_LATE_TIME, GT: DL.CFG.JUMP_GOOD_TIME, SL: DL.CFG.CUE_SLOWMO, mid: DL.Game.jumpPerfectMid() }));
    const at = (ttl) => page.evaluate((ttl) => {
      DL.debug.startRun({ dog: 'maple', power: 0.86 });
      DL.debug.fastForward(15, () => DL.Game.world.ramp.ttl < ttl);
      DL.Input.press('action');
      DL.debug.fastForward(0.05, () => DL.Game.state !== 'ramp');
      return DL.Game.world.ramp.quality;
    }, ttl);
    console.log('   perfect band ' + Math.round((C.PT - C.LT) / C.SL * 1000) + ' ms real, late grace ' + Math.round(C.LT / C.SL * 1000) + ' ms, good ' + Math.round((C.GT - C.PT) / C.SL * 1000) + ' ms');
    check((C.PT - C.LT) / C.SL < 0.1, 'perfect band under 100 ms real');
    check(await at(C.mid) === 'perfect', 'press at the band centre = perfect');
    check(await at(C.PT + 0.04) === 'good', 'press a bit early = good');
    check(await at(C.LT - 0.012) === 'good', 'press a hair late = good');
    check(await at(C.GT + 0.06) === 'early', 'press well early = early');
    await page.evaluate((mid) => { DL.debug.startRun({ dog: 'maple', power: 0.86 }); DL.debug.fastForward(15, () => DL.Game.world.ramp.ttl < mid); DL.debug.setTimeScale(0.0001); }, C.mid);
    await sleep(200);
    await snap(page, 'jumpwin');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async stomp(page) {
    await page.evaluate(() => {
      DL.debug.teleport({ x: 110000, y: 260, vx: 1300, vy: -500 });
      DL.debug.setPlayer({ stamina: 100 });
      DL.debug.clearObjects();
    });
    await page.keyboard.press('Space');
    await waitFor(page, () => DL.debug.eventLog.some((e) => e.name === 'stompLand'), 4000);
    const sh = await page.evaluate(() => { const o = DL.FX.shakeOffset(); return DL.FX.stats().trauma + Math.abs(o.x) + Math.abs(o.y); });
    check(sh > 0, 'camera shake on stomp landing');
    await sleep(120);
    await snap(page, 'stomp');
  },

  async results(page) {
    await page.evaluate(() => DL.debug.skipTo('flight', { dog: 'pixel', t: 4 }));
    await page.evaluate(() => DL.debug.forceEnd('landed'));
    await waitState(page, 'results', 6000);
    await sleep(600);
    check(await page.locator('.results .dist').count() === 1, 'results card shows distance');
    await snap(page, 'results');
  },

  async scoreboard(page) {
    await page.evaluate(() => {
      DL.debug.clearStorage();
      const dogs = DL.Dogs.list;
      for (let i = 0; i < 12; i++) DL.Storage.addScore({ dist: DL.U.fromKm(5 + i * 9.3), dogId: dogs[i % dogs.length].id, dogName: dogs[i % dogs.length].name, alt: 1500 + i * 800, presents: i, ending: ['landed', 'splat', 'kaboom'][i % 3] });
    });
    await page.evaluate(() => DL.debug.skipTo('flight', { dog: 'maple', t: 3 }));
    await page.evaluate(() => DL.debug.forceEnd('landed'));
    await waitState(page, 'results', 6000);
    await sleep(900);
    await page.keyboard.press('ArrowRight');
    await sleep(500);
    const rows = await page.locator('.board tr').count();
    check(rows === 11, 'top-10 board has 10 rows (+header), got ' + (rows - 1));
    await snap(page, 'scoreboard');
  },

  async pause(page) {
    await page.evaluate(() => DL.debug.skipTo('flight', { t: 0.5 }));
    await page.keyboard.press('Escape');
    await sleep(300);
    const s = await snapshot(page);
    check(s.paused, 'paused');
    await snap(page, 'pause');
    await page.keyboard.press('Escape');
    await sleep(100);
    check(!(await snapshot(page)).paused, 'unpaused');
  },

  async pickups(page) {
    // every pickup/interactable fires its event and changes the player as specified
    await page.evaluate(() => { window.__pk = []; DL.events.on('pickup', (e) => window.__pk.push(e.santa ? 'santa-gifts' : e.type + (e.kind ? ':' + e.kind : ''))); DL.events.on('trampoline', () => window.__pk.push('trampoline')); DL.events.on('updraft', (e) => window.__pk.push('updraft:' + e.phase)); });
    const trial = async (label, setup, cond, timeout = 4000) => {
      await page.evaluate(setup);
      try { await waitFor(page, cond, timeout); } catch (e) { check(false, label + ' did not trigger'); }
    };
    const base = (x, y, vx, vy) => `DL.debug.teleport({ x: ${x}, y: ${y}, vx: ${vx}, vy: ${vy} }); DL.debug.clearObjects(); DL.debug.setPlayer({ stamina: 100, wings: 0, boost: null, tow: null, cold: 0, frozen: 0, stun: 0, fallT: 0 });`;
    await trial('present', new Function(base(20000, 900, 900, 0) + "DL.debug.spawn('present', 20250, 900);"), () => window.__pk.includes('present'));
    await trial('golden present', new Function(base(21000, 900, 900, 0) + "window.__g0 = DL.Game.world.stats.presents; DL.debug.spawn('present', 21250, 900, { golden: true, r: 58 });"), () => DL.Game.world.stats.presents - window.__g0 >= 5);
    await trial('rocket', new Function(base(22000, 900, 900, 0) + "DL.debug.spawn('rocket', 22250, 900);"), () => DL.Game.world.player.boost && DL.Game.world.player.boost.kind === 'rocket');
    await snap(page, 'rocket');
    await trial('firework', new Function(base(26000, 900, 900, 0) + "DL.debug.spawn('rocket', 26250, 900, { variant: 'firework' });"), () => DL.Game.world.player.boost && DL.Game.world.player.boost.kind === 'firework');
    await sleep(350);
    await snap(page, 'firework');
    await trial('wings', new Function(base(30000, 900, 900, 0) + "DL.debug.spawn('wings', 30250, 900);"), () => DL.Game.world.player.wings > 0);
    await sleep(300);
    const g = await page.evaluate(() => DL.Game.gravityScale(DL.Game.world.player.y) * (DL.Game.world.player.wings > 0 ? 0.38 : 1));
    check(g < 0.5, 'wings lower gravity (' + g.toFixed(2) + ')');
    await snap(page, 'wings');
    await trial('ground reindeer kick', new Function(base(34000, 160, 900, 0) + "DL.debug.spawn('reindeer', 34400, 0);"), () => window.__pk.includes('reindeer:ground'));
    await sleep(250);
    await snap(page, 'reindeer');
    await trial('flying reindeer', new Function(base(38000, 1200, 900, 0) + "DL.debug.spawn('reindeer', 38300, 1200, { variant: 'flying', vx: 0 });"), () => window.__pk.includes('reindeer:flying'));
    await trial('elf trampoline', new Function(base(42000, 260, 600, -700) + "DL.debug.spawn('trampoline', 42260, 0);"), () => window.__pk.includes('trampoline'));
    const vy = await page.evaluate(() => DL.Game.world.player.vy);
    check(vy > 1000, 'trampoline launches upward (vy=' + Math.round(vy) + ')');
    await sleep(120);
    await snap(page, 'trampoline');
    await trial('chinook updraft', new Function(base(46000, 500, 800, -100) + "DL.debug.spawn('chinook', 46300, 0);"), () => window.__pk.includes('updraft:enter'));
    await trial('santa sleigh', new Function(base(50000, 1600, 1200, 0) + "DL.debug.spawn('sleigh', 50300, 1600, { vx: 0 });"), () => DL.Game.world.player.tow && DL.Game.world.player.tow.kind === 'sleigh');
    await trial('santa gifts on release', () => {}, () => window.__pk.includes('santa-gifts'), 6000);
    console.log('   pickup events:', [...new Set(await page.evaluate(() => window.__pk))].join(' '));
  },

  async orbit(page) {
    await page.evaluate(() => DL.debug.teleport({ x: 120000, y: 17200, vx: 1500, vy: 200 }));
    await sleep(900);
    const s = await snapshot(page);
    check(s.flags.milestones.includes('orbit'), 'ORBIT milestone');
    check(s.flags.milestones.length === 4, 'all 4 milestones (' + s.flags.milestones.join(',') + ')');
    await snap(page, 'orbit');
  },

  async warp(page) {
    // speed easter egg: WARP n events as speed climbs, RED ALERT at WARP 9, warp ends when slow again
    await page.evaluate(() => { window.__wl = []; DL.events.on('warp', (e) => window.__wl.push(e.level)); DL.debug.teleport({ x: 70000, y: DL.CFG.SPACE_Y + 1400, vx: 2000, vy: 0 }); DL.debug.clearObjects(); DL.debug.setPlayer({ stamina: 100 }); });
    await sleep(150);
    check((await page.evaluate(() => DL.FX.warp().level)) === 0, 'no warp at cruising speed');
    await page.evaluate(() => DL.debug.setPlayer({ vx: DL.FX.warp().th[0] + 300, vy: 200 }));
    await waitFor(page, () => DL.FX.warp().level >= 1, 2000);
    await page.evaluate(() => DL.debug.setPlayer({ vx: DL.FX.warp().th[8] + 600, vy: 300 }));
    await waitFor(page, () => DL.FX.warp().level === 9, 2000);
    await sleep(450);
    await snap(page, 'warp');
    const w = await page.evaluate(() => ({ lv: window.__wl, red: DL.FX.warp().red, banners: DL.FX.layoutInfo().banners.map((b) => b.text) }));
    console.log('   warp levels:', w.lv.join(','), '| banners:', w.banners.join(' | '));
    check(w.lv[0] >= 1 && w.lv.includes(9) && w.red, 'WARP levels climb to 9 with red alert');
    check(w.banners.includes('RED ALERT!'), 'RED ALERT! banner at WARP 9');
    await page.evaluate(() => DL.debug.setPlayer({ vx: 1200, vy: 0 }));
    await waitFor(page, () => DL.FX.warp().level === 0, 2000);
  },

  async falked(page) {
    // FALKED UP! sub banner after a mishap (zap) - emitted exactly once, shown after the ZAP! banner clears
    await page.evaluate(() => { window.__fu = []; DL.events.on('falkedUp', (e) => window.__fu.push(e.reason)); DL.debug.teleport({ x: 60000, y: 2500, vx: 1500, vy: 0 }); DL.debug.clearObjects(); DL.debug.spawn('storm', 60500, 2500); });
    await waitFor(page, () => window.__fu.length > 0, 5000);
    await waitFor(page, () => DL.FX.layoutInfo().banners.some((b) => b.text === 'FALKED UP!'), 4000);
    await sleep(200);
    await snap(page, 'falked');
    const fu = await page.evaluate(() => window.__fu);
    check(fu.length === 1 && fu[0] === 'zap', 'one falkedUp{zap} (' + fu.join(',') + ')');
  },

  async signpost(page) {
    // approach Banff; the sign and banner must appear
    await page.evaluate(() => { DL.debug.teleport({ x: DL.U.fromKm(124.2), y: 500, vx: 1400, vy: 150 }); DL.debug.clearObjects(); DL.debug.setPlayer({ stamina: 100 }); });
    await waitFor(page, () => DL.Game.world.flags.signposts['Banff'], 4000);
    await sleep(350);
    await snap(page, 'signpost');
    const s = await snapshot(page);
    check(!s.flags.signposts.includes('Lake Louise'), 'future signposts not triggered');
  },

  async leaving(page) {
    // first sign is WELCOME TO CALGARY with a tagline instead of a km pill; the HUD never targets it
    await page.evaluate(() => { DL.debug.startRun({ dog: 'maple' }); DL.debug.teleport({ x: 300, y: 420, vx: 0, vy: 0 }); DL.debug.clearObjects(); DL.debug.setTimeScale(0.0001); });
    await sleep(500);
    await snap(page, 'calgary-sign');
    const cal = await page.evaluate(() => DL.CFG.SIGNPOSTS.find((p) => p.name === 'Calgary'));
    check(cal && cal.home, 'Calgary signpost flagged home (no km pill)');
  },

  async helmet(page) {
    // astronaut helmet pops on at SPACE (helmetOn), stays on with hysteresis, comes off lower down (helmetOff)
    const r = await page.evaluate(() => new Promise((res) => {
      const ev = []; ['helmetOn', 'helmetOff'].forEach((n) => DL.events.on(n, () => ev.push(n)));
      DL.debug.startRun({ dog: 'bruno' }); DL.debug.clearObjects(); DL.debug.teleport({ x: 60000, y: 9800, vx: 1400, vy: 0 });
      setTimeout(() => {
        const a = DL.Dogs.helmet().on;
        DL.debug.teleport({ x: 61000, y: 9000, vx: 1400, vy: 0 });
        setTimeout(() => {
          const b = DL.Dogs.helmet().on;
          DL.debug.teleport({ x: 62000, y: 7800, vx: 1400, vy: -200 });
          setTimeout(() => res({ ev, a, b, c: DL.Dogs.helmet().on }), 300);
        }, 200);
      }, 700);
    }));
    check(r.a && r.b && !r.c, 'helmet on in space, kept at 9000 u, off at 7800 u (' + [r.a, r.b, r.c] + ')');
    check(r.ev.join() === 'helmetOn,helmetOff', 'helmet events ' + r.ev.join());
    await page.evaluate(() => { DL.debug.teleport({ x: 63000, y: 10200, vx: 1400, vy: 0 }); DL.debug.setPlayer({ dirty: 6 }); });
    await sleep(900);
    await snap(page, 'helmet');
  },

  async crew(page) {
    // Falker crew on the roof reacts to a missed jump (facepalm) and a perfect one (cheer)
    await page.evaluate(() => DL.debug.startRun({ dog: 'biscuit', power: 0.5, jumpQuality: 'missed' }));
    await waitFor(page, () => DL.Scenery.crewMood() === 'facepalm', 9000);
    await sleep(250);
    await snap(page, 'crew-missed');
    await page.evaluate(() => DL.debug.startRun({ dog: 'pixel', power: 0.86, jumpQuality: 'perfect' }));
    await waitFor(page, () => DL.Scenery.crewMood() === 'cheer', 9000);
    check(true, 'crew cheered');
  },

  async storage(page) {
    // today's flights per dog + top-10 capping/sorting + next target
    const r = await page.evaluate(async () => {
      const S = DL.Storage, out = {};
      S.clearScores && S.clearScores();
      for (let i = 0; i < 3; i++) { DL.debug.startRun({ dog: 'pixel', power: 0.86, jumpQuality: 'perfect' }); DL.debug.fastForward(8, () => DL.Game.state === 'flight'); }
      DL.debug.startRun({ dog: 'bruno', power: 0.5, jumpQuality: 'good' }); DL.debug.fastForward(8, () => DL.Game.state === 'flight');
      out.flights = S.getTodayFlights();
      out.total = S.getTodayTotal();
      for (let i = 0; i < 14; i++) S.addScore({ dist: DL.U.fromKm(3 + ((i * 37) % 50)), dogId: 'maple', dogName: 'Maple', alt: 1000, presents: 1, ending: 'landed' });
      const sc = S.getScores();
      out.n = sc.length; out.sorted = sc.every((e, i) => i === 0 || sc[i - 1].dist >= e.dist);
      out.next = S.nextTarget(DL.U.fromKm(20));
      out.best = DL.U.toKm(S.getBest());
      out.persist = JSON.parse(localStorage.getItem('woofwest.scores.v1') || '[]').length;
      return out;
    });
    console.log('   storage:', JSON.stringify(r));
    check(r.flights.pixel === 3 && r.flights.bruno === 1, 'today flights per dog counted');
    check(r.total === 4, 'today total');
    check(r.n === 10 && r.sorted && r.persist === 10, 'top 10 capped + sorted + persisted');
    check(r.next && r.next.dist > 24000, 'next target above current distance');
    await page.reload();
    await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title');
    const after = await page.evaluate(() => ({ n: DL.Storage.getScores().length, pixel: DL.Storage.getTodayFlights('pixel') }));
    check(after.n === 10 && after.pixel === 3, 'storage survives reload');
  },

  async loop(page) {
    // state machine robustness: repeated runs, restart from pause, quit, play again, results hotkeys
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => { DL.debug.skipTo('flight', { dog: 'dash', t: 0.6 }); DL.debug.forceEnd(['landed', 'splat', 'kaboom'][Math.floor(Math.random() * 3)]); });
      await waitState(page, 'results', 6000);
      await sleep(900);
      await page.keyboard.press('Space');
      await waitState(page, 'gauge', 3000);
    }
    // pause during ramp -> restart from overlay
    await page.evaluate(() => DL.debug.skipTo('ramp', { dog: 'maple' }));
    await page.keyboard.press('Escape'); await sleep(200);
    check((await snapshot(page)).paused, 'paused on ramp');
    await page.locator('.ui-overlay .btn', { hasText: 'RESTART' }).click();
    await sleep(200);
    let s = await snapshot(page);
    check(s.state === 'gauge' && !s.paused, 'restart -> gauge (' + s.state + ')');
    // pause in flight -> quit to title
    await page.evaluate(() => DL.debug.skipTo('flight', { t: 0.3 }));
    await page.keyboard.press('Escape'); await sleep(200);
    await page.locator('.ui-overlay .btn', { hasText: 'QUIT' }).click();
    await sleep(300);
    s = await snapshot(page);
    check(s.state === 'title' && !s.paused, 'quit -> title');
    check(await page.locator('.ui-overlay .btn').count() === 0, 'pause overlay removed');
    // paused game must not advance
    await page.evaluate(() => DL.debug.skipTo('flight', { t: 0.3 }));
    await page.keyboard.press('Escape'); await sleep(100);
    const x0 = (await snapshot(page)).x; await sleep(500); const x1 = (await snapshot(page)).x;
    check(x0 === x1, 'simulation frozen while paused');
    await page.keyboard.press('Escape'); await sleep(300);
    check((await snapshot(page)).x > x1, 'simulation resumes');
    // a mashed SPACE right when the results appear must not skip the card
    await page.evaluate(() => DL.debug.forceEnd('landed'));
    await waitState(page, 'results', 6000);
    await page.keyboard.press('Space');
    await sleep(150);
    check((await snapshot(page)).state === 'results', 'results card not skipped by an immediate SPACE');
    await sleep(800);
    await page.keyboard.press('ArrowLeft');
    await waitState(page, 'select', 2000);
    await page.keyboard.press('Escape');
    await waitState(page, 'title', 2000);
  },

  async touch(page) {
    // a full run on a touch phone: tap through menus, tap to push / jump / flap
    const tapCanvas = (x = 195, y = 600) => page.touchscreen.tap(x, y);
    await page.locator('.btn', { hasText: 'PLAY' }).tap();
    await waitState(page, 'select');
    await sleep(300);
    await page.locator('.btn.launch').tap();
    await waitState(page, 'gauge');
    await sleep(250);
    await snap(page, 'touch-gauge');
    await waitFor(page, () => { const g = DL.Game.world.gauge; return g.value > DL.CFG.SWEET_MIN + 0.02 && g.value < DL.CFG.SWEET_MAX - 0.02; }, 8000);
    await tapCanvas();
    await waitState(page, 'ramp', 3000);
    await waitFor(page, () => DL.Game.world.ramp.cue, 10000);
    await sleep(60);
    await snap(page, 'touch-cue');
    await waitFor(page, () => DL.Game.world.ramp.ttl < 0.25 || DL.Game.state !== 'ramp', 5000);
    await tapCanvas();
    await waitState(page, 'flight', 3000);
    const q = (await snapshot(page)).ramp.quality;
    check(q === 'perfect' || q === 'good', 'touch jump quality ' + q);
    await sleep(500);
    await tapCanvas();
    await sleep(100);
    check((await snapshot(page)).stats.flaps >= 1, 'tap flaps');
    await sleep(600);
    await snap(page, 'touch-flight');
    await page.evaluate(() => DL.debug.forceEnd('landed'));
    await waitState(page, 'results', 6000);
    await sleep(1200);
    await snap(page, 'touch-results');
    await page.locator('.btn', { hasText: 'FLY AGAIN' }).tap();
    await waitState(page, 'gauge', 3000);
  },

  async balance(page) {
    const res = await page.evaluate(() => DL.debug.simulate(30, { seed: 77 }));
    const km = res.map((r) => r.km).sort((a, b) => a - b), time = res.map((r) => r.time).sort((a, b) => a - b);
    const med = (a) => a[Math.floor(a.length / 2)];
    const endings = {};
    res.forEach((r) => { endings[r.ending] = (endings[r.ending] || 0) + 1; });
    const space = res.filter((r) => r.milestones.includes('space')).length;
    console.log('   autopilot x30: km min/med/max', km[0], med(km), km[km.length - 1], '| time min/med/max', time[0], med(time), time[time.length - 1]);
    console.log('   endings', JSON.stringify(endings), '| reached space', space, '| ufo', res.filter((r) => r.ufo).length);
    const res2 = await page.evaluate(() => DL.debug.simulate(15, { seed: 991, policy: 'none' }));
    const km2 = res2.map((r) => r.km).sort((a, b) => a - b), t2 = res2.map((r) => r.time).sort((a, b) => a - b);
    console.log('   no-input x15: km min/med/max', km2[0], med(km2), km2[km2.length - 1], '| time med', med(t2));
    if (flag('verbose', false)) console.table(res);
  },

  async full(page) {
    // A genuine run driven only through keyboard input.
    await page.keyboard.press('Space');                 // title -> select
    await waitState(page, 'select');
    await page.keyboard.press('ArrowRight');
    await sleep(150);
    await page.keyboard.press('Space');                 // choose dog -> gauge
    await waitState(page, 'gauge');
    // wait for the needle to enter the sweet spot (rising or falling)
    await waitFor(page, () => { const g = DL.Game.world.gauge; return g.value > DL.CFG.SWEET_MIN + 0.02 && g.value < DL.CFG.SWEET_MAX - 0.02; }, 8000);
    await page.keyboard.press('Space');
    await waitState(page, 'ramp', 3000);
    await waitFor(page, () => DL.Game.world.ramp.cue, 10000);
    await waitFor(page, () => DL.Game.world.ramp.ttl < 0.12 || DL.Game.state !== 'ramp', 5000);
    await page.keyboard.press('Space');
    await waitState(page, 'flight', 3000);
    let s = await snapshot(page);
    console.log('   jump quality:', s.ramp.quality, 'sweet:', s.gauge.sweet);
    let shot = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 120000) {
      s = await snapshot(page);
      if (s.state !== 'flight') break;
      const f = s.flags;
      let press = false;
      if (f.frozen > 0) press = true;
      else if (f.heat > 0.25 && s.stamina > 11) press = true;
      else if (f.inStompZone && s.stamina > 20) press = true;
      else if (s.vy < -300 && s.y > 300 && s.y < 900 && s.stamina > 45) press = true;
      else if (f.onGround && s.stamina > 30) press = true;
      if (press) await page.keyboard.press('Space');
      if (!shot && s.runTime > 6) { await snap(page, 'full-flight'); shot = true; }
      await sleep(60);
    }
    await waitState(page, 'results', 10000);
    s = await snapshot(page);
    console.log('   full run: ' + s.result.ending + ' ' + s.distKm.toFixed(2) + ' km in ' + s.runTime.toFixed(1) + 's, max alt ' + Math.round(s.result.maxAlt / 1.2) + ' m, presents ' + s.result.presents);
    check(s.state === 'results', 'full run reached results');
    await sleep(500);
    await snap(page, 'full-results');
  },

  async perf(page) {
    await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.5 }); DL.debug.autopilot(true); });
    await sleep(DPR > 1 || MOBILE ? 7000 : 3000); // HiDPI: give adaptive resolution time to settle
    const s = await snapshot(page);
    console.log('   fps during flight:', s.fps.toFixed(1), '| canvas dpr', await page.evaluate(() => DL.screen.dpr.toFixed(2)));
    check(s.fps > 40, 'flight fps ' + s.fps.toFixed(1));
    await page.evaluate(() => DL.debug.autopilot(false));
  }
};

const ORDER = ['title', 'select', 'gauge', 'ramp', 'cue', 'missed', 'flight', 'objects', 'pickups', 'freeze', 'chinook', 'sleigh', 'storm', 'space', 'ufo', 'orbit', 'warp', 'falked', 'meteor', 'hole', 'holewarn', 'holehop', 'heli', 'stomp', 'controls', 'jumpwin', 'signpost', 'leaving', 'helmet', 'crew', 'results', 'scoreboard', 'storage', 'pause', 'loop', 'touch', 'balance', 'full', 'perf'];

async function main() {
  const list = !wanted.length || wanted.includes('all') ? ORDER : wanted;
  for (const n of list) if (!SCENARIOS[n]) { console.error('Unknown scenario: ' + n + '\nAvailable: ' + Object.keys(SCENARIOS).join(', ')); process.exit(2); }
  const browser = await chromium.launch({ channel: 'chrome', headless: !HEADED, args: ['--autoplay-policy=no-user-gesture-required'] });
  const errors = [];
  for (const name of list) {
    const mob = MOBILE || name === 'touch';
    const context = await browser.newContext({ viewport: mob ? { width: 390, height: 844 } : { width: W, height: H }, deviceScaleFactor: mob ? 3 : DPR, hasTouch: mob, isMobile: name === 'touch' });
    const page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push('[' + name + '] console.error: ' + m.text()); });
    page.on('pageerror', (e) => errors.push('[' + name + '] pageerror: ' + (e.stack || e.message)));
    console.log('-> ' + name);
    try {
      await page.goto(URL_BASE + (name === 'balance' ? '' : ''));
      await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug, null, { timeout: 8000 });
      if (name !== 'scoreboard' && name !== 'full') { await page.evaluate(() => DL.debug.clearStorage()); }
      await SCENARIOS[name](page);
      const s = await snapshot(page);
      if (s.renderErrors) errors.push('[' + name + '] render errors: ' + s.renderErrors);
    } catch (e) {
      failures.push('[' + name + '] ' + (e.message || e).split('\n')[0]);
      console.log('   FAILED: ' + (e.message || e).split('\n')[0]);
      try { await snap(page, name + '-FAIL'); } catch (e2) {}
    }
    await context.close();
  }
  await browser.close();
  if (errors.length) { console.log('\nERRORS (' + errors.length + '):'); [...new Set(errors)].slice(0, 30).forEach((e) => console.log('  ' + e)); }
  if (failures.length) { console.log('\nFAILED CHECKS (' + failures.length + '):'); failures.forEach((f) => console.log('  ' + f)); }
  if (errors.length || failures.length) process.exit(1);
  console.log('\nALL OK (' + list.length + ' scenarios)');
}
main().catch((e) => { console.error(e); process.exit(1); });
