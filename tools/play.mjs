#!/usr/bin/env node
// Headless Playwright harness for Falkbuilt Flight.
// Usage: node tools/play.mjs [scenario|all] [--headed] [--dpr=2] [--w=1280 --h=720] [--mobile] [--gl] [--dist]
//   --gl: run with the WebGL renderer forced on (?gl=99; headless Chrome has no real GPU, so it is off by default)
//   --dist: run against the built page dist/index.html (node tools/build.mjs) instead of the sources
// Screenshots -> tools/shots/<scenario>.png. Exits non-zero on console errors / page errors / failed checks.
import { chromium } from 'playwright';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
// --dist: run against the built page (node tools/build.mjs) instead of the sources
const URL_BASE = pathToFileURL(path.join(ROOT, process.argv.includes('--dist') ? 'dist' : '', 'index.html')).href;

const args = process.argv.slice(2);
const flag = (name, def) => { const a = args.find((x) => x.startsWith('--' + name)); if (!a) return def; const v = a.split('=')[1]; return v === undefined ? true : v; };
const wanted = args.filter((a) => !a.startsWith('--'));
const DPR = +flag('dpr', 1), W = +flag('w', 1280), H = +flag('h', 720), HEADED = !!flag('headed', false), MOBILE = !!flag('mobile', false), GL = !!flag('gl', false);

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
    // one button: before any input the how-to says TAP (also on a touch-only device); afterwards the hints
    // follow what the player used: a left click -> CLICK, a play key -> TAP. No stomp / right-click hints.
    const h = await page.evaluate(() => ({ mode: DL.UI.inputMode(), how: document.querySelector('.howto').textContent, hint: document.querySelector('.title .hint').textContent }));
    check(!/stomp|RIGHT-CLICK/i.test(h.how + h.hint), 'no stomp / right-click hints (' + h.how + ')');
    if (MOBILE) check(h.mode === 'touch' && /TAP/.test(h.how), 'touch device shows TAP hints (' + h.mode + ')');
    else {
      check(h.mode === 'keys' && /TAP/.test(h.how) && !/ANY KEY|SPACE/.test(h.how), 'before any input the hints say TAP (' + h.mode + ': ' + h.how + ')');
      const m = await page.evaluate(() => {
        const out = [], fire = (type, init) => document.documentElement.dispatchEvent(new PointerEvent(type, Object.assign({ bubbles: true }, init)));
        fire('pointerdown', { pointerType: 'mouse', button: 2 }); out.push(DL.UI.inputMode());   // right click: no switch
        fire('pointerdown', { pointerType: 'mouse', button: 0 }); out.push(DL.UI.inputMode());   // left click: mouse hints
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM' })); out.push(DL.UI.inputMode()); // mute key: no switch
        return out;
      });
      check(m.join() === 'keys,mouse,mouse', 'hints follow the input used: left click -> mouse, right click / M ignored (' + m.join() + ')');
    }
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
    // input guard: a press carried over from the last run (mashing through the crash + results card) in the
    // first CFG.GAUGE_INPUT_GUARD s doesn't lock the needle at the bottom; a press after it does
    const r = await page.evaluate(() => {
      const G = DL.Game, C = DL.CFG, out = {};
      G.startRun('biscuit');
      for (let k = 0; k < 4; k++) { DL.Input.press('action'); DL.debug.fastForward(0.06); }
      out.early = G.world.gauge.locked;
      DL.debug.fastForward(C.GAUGE_INPUT_GUARD);
      DL.Input.press('action'); G.step(C.STEP);
      out.later = G.world.gauge.locked; out.power = G.world.gauge.power;
      return out;
    });
    check(!r.early && r.later && r.power > 0.3, 'gauge ignores presses in its first 0.3 s, then locks ' + JSON.stringify(r));
    // window blur (alt-tab) pauses the gauge too
    await page.evaluate(() => { DL.debug.startRun({ dog: 'biscuit' }); window.dispatchEvent(new Event('blur')); });
    const b = await snapshot(page);
    check(b.state === 'gauge' && b.paused, 'window blur pauses the gauge (' + b.state + ', paused ' + b.paused + ')');
    await page.evaluate(() => DL.Game.setPaused(false));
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
    // press SPACE for real inside the GOOD window (an EARLY press is fatal) and verify a jump happened
    await page.waitForFunction(() => DL.Game.world.ramp.ttl < DL.CFG.JUMP_GOOD_TIME * 0.6, null, { timeout: 5000 });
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
    await waitFor(page, () => DL.FX.layoutInfo().banners.some((b) => b.text === 'FALK OFF THE ROOF!'), 3000);
    await sleep(250);
    const mb = await page.evaluate(() => DL.FX.layoutInfo().banners.map((b) => b.text));
    check(mb.includes('FALK OFF THE ROOF!') && !mb.some((t) => /FALKED/i.test(t)), 'missed jump shows FALK OFF THE ROOF! (' + mb.join(' | ') + ')');
    await snap(page, 'missed');
    // a missed jump is fatal: no flapping or dashing out of it, the dog SPLATs where it lands
    const f0 = await page.evaluate(() => DL.Game.world.stats.flaps);
    for (let i = 0; i < 6; i++) { await page.mouse.click(640, 360); await sleep(60); }
    await waitFor(page, () => DL.Game.state === 'end' || DL.Game.state === 'results', 9000);
    const mr = await page.evaluate(() => ({ r: DL.Game.world.result, flaps: DL.Game.world.stats.flaps }));
    check(mr.r && mr.r.ending === 'splat' && mr.r.cause === 'roof' && mr.flaps === f0, 'missed jump crashes, no recovery (' + JSON.stringify({ ending: mr.r && mr.r.ending, cause: mr.r && mr.r.cause, km: mr.r && +(mr.r.dist / 1200).toFixed(2), flaps: mr.flaps }) + ')');
    await sleep(500);
    await snap(page, 'missed-splat');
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
      D.teleport({ x: 40000, y: 900, vx: 900, vy: -100 });
      D.clearObjects();
      D.spawn('chinook', 40420, 880);
    });
    await sleep(350);
    await snap(page, 'chinook-in');
    await sleep(350);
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
    // rare easter egg: a seeded roll (TUNE.ufo.chance) every time the dog enters space; re-armed below the helmet line
    await page.evaluate(() => {
      window.__uf = 0; DL.events.on('ufo', () => window.__uf++);
      DL.debug.clearObjects(); DL.Game.world.srocket = { roll: false, done: true, obj: null }; // keep the super-rocket out of the way
      DL.debug.teleport({ x: 80000, y: DL.CFG.SPACE_Y * 0.8, vx: 1500, vy: 0 });
      window.__uc0 = DL.Objects.TUNE.ufo.chance; DL.Objects.TUNE.ufo.chance = 1;
    });
    await sleep(100);
    check(!(await page.evaluate(() => DL.Game.world.objects.some((o) => o.type === 'ufo'))), 'no UFO below space');
    await page.evaluate(() => DL.debug.teleport({ x: 81000, y: DL.CFG.SPACE_Y + 300, vx: 1500, vy: 100 }));
    await sleep(60);
    const uv = await page.evaluate(() => { const o = DL.Game.world.objects.find((q) => q.type === 'ufo'), v = DL.Game.view; return o ? { left: DL.Objects.extent(o)[0], right: v.right } : null; });
    check(uv && uv.left > uv.right - 5, 'UFO on entering space, from beyond the right screen edge (' + JSON.stringify(uv) + ')');
    await waitFor(page, () => DL.debug.getSnapshot().flags.tow === 'ufo', 12000);
    await sleep(700);
    await snap(page, 'ufo');
    // every space entry rolls again (seeded per entry: cellRng(world, 912, 94 + n)); the shipped chance per entry
    const rate = await page.evaluate(() => {
      const T = DL.Objects.TUNE.ufo; T.chance = window.__uc0; let n = 0, N = 4000;
      for (let s = 0; s < N; s++) { const seed = (1000 + s * 7919) >>> 0, k = s % 3; if (DL.RNG((seed ^ Math.imul(913, 0x9E3779B1) ^ Math.imul(94 + k + 7, 0x85EBCA6B)) >>> 0).chance(T.chance)) n++; }
      return n / N;
    });
    console.log('   UFO roll rate per space entry: 1 in ' + (1 / rate).toFixed(1));
    check(rate > 1 / 26 && rate < 1 / 14, 'UFO is rare: ~5.5 % per space entry');
  },

  async spacerocket(page) {
    // very rare stainless super-rocket in space: edge cue + spot, touch = ride (NEXT STOP: MARS!), release
    await page.evaluate(() => {
      window.__sr = []; DL.events.on('spaceRocket', (e) => window.__sr.push(e.phase));
      DL.debug.teleport({ x: 70000, y: DL.CFG.SPACE_Y + 1600, vx: 2000, vy: 300 }); DL.debug.clearObjects(); DL.debug.setPlayer({ stamina: 100 });
      DL.Game.world.srocket = { roll: false, done: true, obj: null }; // no natural seeded roll on top of the forced one (flaky 'spot spot')
      window.__srFl = setInterval(() => { const p = DL.Game.world.player; if (!p.tow && p.vy < -150) DL.Input.press('action'); }, 250);
    });
    await sleep(2200);
    const c0 = await page.evaluate(() => { const o = DL.Objects.spawnSpaceRocket(), v = DL.Game.view, e = DL.Objects.extent(o); return { left: e[0], right: v.right, bottom: v.bottom, top: e[3] }; });
    check(c0.left > c0.right || c0.top < c0.bottom, 'super-rocket starts off-screen (edge cue first) ' + JSON.stringify(c0));
    await page.evaluate(() => { DL.debug.fastForward(0.25); DL.debug.setTimeScale(0.0001); });
    await sleep(250);
    await snap(page, 'srocket-cue');
    await page.evaluate(() => DL.debug.setTimeScale(1));
    await waitFor(page, () => DL.Game.world.player.tow && DL.Game.world.player.tow.kind === 'spaceRocket', 9000);
    await sleep(900);
    await snap(page, 'srocket-ride-real');
    const tl = await page.evaluate(() => DL.UI.towLabelInfo());
    check(tl && tl.clear, 'MARS RIDE label sits off the rocket hull ' + JSON.stringify(tl));
    const vx = await page.evaluate(() => DL.Game.world.player.vx);
    check(vx > 3500, 'super-rocket ride boosts forward (vx=' + Math.round(vx) + ')');
    await waitFor(page, () => !DL.Game.world.player.tow, 5000);
    const ev = await page.evaluate(() => { clearInterval(window.__srFl); return window.__sr; });
    console.log('   spaceRocket events:', ev.join(' '));
    check(ev.join(',') === 'spot,ride,release', 'spaceRocket spot -> ride -> release');
  },

  async popin(page) {
    // descending toward the ground: no object may pop into existence inside the visible screen (it must enter from an
    // edge), and the dive look-ahead must reveal the real ground (and its trampolines / reindeer / holes) early
    const r = await page.evaluate(async () => {
      const G = DL.Game, D = DL.debug, out = { pops: [], leads: [] };
      let seen = {}, cur = null;
      const drawn = new Set();
      DL.Objects._trace = (o) => drawn.add(o.id);
      const orig = DL.Objects.draw;
      DL.Objects.draw = function (ctx, v, layer) {
        orig.apply(this, arguments);
        if (layer !== 'front' || G.state !== 'flight') return;
        for (const o of G.world.objects) {
          if (o.type === 'crater' || (o.type === 'present' && o.used)) continue;
          const e = DL.Objects.extent(o), L = v.sx(e[0]), R = v.sx(e[1]), T = v.sy(e[3]), B = v.sy(e[2]);
          const ov = Math.min(R, v.w) - Math.max(L, 0) > 3 && Math.min(B, v.h) - Math.max(T, 0) > 3;
          let s = seen[o.id];
          if (!s) s = seen[o.id] = { fresh: true, drawn: false, prev: false };
          if (drawn.has(o.id) && !s.drawn) { s.drawn = true; if (ov && (s.fresh || s.prev)) out.pops.push(o.type + (s.fresh ? ':spawn' : ':cull')); }
          s.prev = ov; s.fresh = false;
        }
        drawn.clear();
      };
      G.hooks.postStep.push((dt, w) => {
        if (!cur || (G.state !== 'flight' && G.state !== 'end')) return; // (a dive may end in a SPLAT)
        const gyF = (DL.screen.h / 2 + w.cam.y * w.cam.zoom) / DL.screen.h;
        if (cur.reveal == null && gyF < 0.92) cur.reveal = w.time;
        if (w.player.y <= 2 || w.player.onGround) { out.leads.push(+(w.time - (cur.reveal == null ? w.time : cur.reveal)).toFixed(2)); cur = null; }
      });
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      for (const d of [{ vx: 900, vy: -300 }, { vx: 1600, vy: -900 }, { vx: 1300, vy: -2600 }]) {
        D.startRun({ dog: 'maple', seed: 4321, power: 0.86, jumpQuality: 'perfect' });
        D.fastForward(15, () => G.state === 'flight');
        D.teleport({ x: 30000, y: 2700, vx: d.vx, vy: d.vy }); D.setPlayer({ stamina: 0, slip: null });
        DL.Objects.update(0, G.world);
        // a floating Chinook pocket would lift the dive back up (by design); this test is about the ground
        G.world.objects = G.world.objects.filter((o) => o.type !== 'chinook');
        seen = {}; for (const o of G.world.objects) seen[o.id] = { fresh: false, drawn: true, prev: true };
        cur = { reveal: null };
        const t0 = performance.now();
        while (cur && performance.now() - t0 < 8000) await sleep(100);
        await sleep(600);
      }
      DL.Objects.draw = orig; DL.Objects._trace = null;
      return out;
    });
    console.log('   pop-ins:', r.pops.length, r.pops.join(' '), '| ground shown before touchdown (s):', r.leads.join(' '));
    check(r.pops.length === 0, 'no object pops into view on the way down (' + r.pops.join(',') + ')');
    check(r.leads.length === 3 && Math.min(...r.leads) >= 0.6, 'ground revealed >= 0.6 s before touchdown (' + r.leads.join(',') + ')');
  },

  async wind(page) {
    // arctic wind art: organic (no rectangle), readable at several zooms, edge cue still glows before it enters
    const shots = [{ n: 'wind-low', y: 1300, vx: 900, wy: 1300, dx: 1300, w: 2200, h: 1400 }, { n: 'wind-high', y: 5200, vx: 2200, wy: 5400, dx: 1700, w: 2600, h: 1600 }, { n: 'wind-inside', y: 4000, vx: 1200, wy: 4000, dx: 300, w: 2400, h: 1500 }];
    for (const c of shots) {
      await page.evaluate((c) => { const D = DL.debug; D.setTimeScale(1); D.teleport({ x: 30000, y: c.y, vx: c.vx, vy: 0 }); D.clearObjects(); D.setPlayer({ stamina: 100, cold: 0, frozen: 0 }); D.spawn('wind', 30000 + c.dx, c.wy, { w: c.w, h: c.h }); D.setTimeScale(0.02); }, c);
      await sleep(700);
      await snap(page, c.n);
    }
    // value rule: inside the (pale) wind the dog gets its contrast rim at any altitude; out of it, low down, it doesn't
    const rimIn = await page.evaluate(() => DL.Dogs.rimNeed());
    await page.evaluate(() => { const D = DL.debug; D.setTimeScale(1); D.clearObjects(); D.teleport({ x: 30000, y: 1200, vx: 1200, vy: 0 }); D.setPlayer({ cold: 0, frozen: 0 }); });
    await sleep(900);
    const rimOut = await page.evaluate(() => DL.Dogs.rimNeed());
    check(rimIn > 0.8 && rimOut < 0.05, 'contrast rim on inside the arctic wind, off outside (' + rimIn.toFixed(2) + ' / ' + rimOut.toFixed(2) + ')');
    await page.evaluate(() => { const D = DL.debug; D.setTimeScale(1); D.teleport({ x: 40000, y: 2500, vx: 1200, vy: 0 }); D.clearObjects(); const c = DL.Game.world.cam; D.spawn('wind', c.x + DL.screen.w / 2 / c.zoom + 1500, 2500, { w: 2200, h: 1400 }); D.setTimeScale(0.0001); });
    await sleep(200);
    await snap(page, 'wind-cue');
    const s = await snapshot(page);
    check(!s.renderErrors, 'wind draws without errors');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async meteor(page) {
    await page.evaluate(() => {
      DL.debug.teleport({ x: 90000, y: 16000, vx: 1000, vy: -300 });
      DL.debug.setPlayer({ stamina: 0, fromOrbit: true }); // meteors only happen falling back from space (5 s of free fall)
    });
    await waitFor(page, () => DL.Game.world.player.meteor, 15000);
    await sleep(250);
    await snap(page, 'meteor');
    await waitState(page, 'end', 15000);
    await sleep(450);
    await snap(page, 'kaboom');
    const s = await snapshot(page);
    check(s.result && s.result.ending === 'kaboom', 'kaboom ending');
    check(!s.renderErrors, 'meteor + KABOOM draw without render errors');
    check(await page.evaluate(() => DL.FX.stats().emitters > 0), 'KABOOM leaves a lingering smoke column (emitter alive)');
    // with stamina for METEOR_FLAPS flaps, that many flaps put the meteor out (no kaboom)
    const m = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, C = DL.CFG;
      D.startRun({ dog: 'maple', seed: 3, power: 0.86, jumpQuality: 'perfect' }); D.fastForward(8, () => G.state === 'flight');
      D.teleport({ x: 90000, y: 16000, vx: 1000, vy: -300 }); D.clearObjects();
      const cost = C.FLAP_COST * G.world.dog.stats.flapCost;
      D.setPlayer({ stamina: cost * C.METEOR_FLAPS + 0.5, fromOrbit: true });
      D.fastForward(10, () => G.world.player.meteor);
      const was = G.world.player.meteor, outs = [];
      DL.events.on('meteorOut', function h() { outs.push(1); DL.events.off('meteorOut', h); });
      for (let i = 0; i < C.METEOR_FLAPS; i++) { D.setPlayer({ flapCd: 0 }); DL.Input.press('action'); G.step(C.STEP); }
      const p = G.world.player;
      return { was, meteor: p.meteor, out: outs.length, vy: Math.round(p.vy), state: G.state, y: Math.round(p.y) };
    });
    // a long free fall that never reached space never becomes a meteor
    const noOrbit = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game;
      D.startRun({ dog: 'maple', seed: 3, power: 0.86, jumpQuality: 'perfect' }); D.fastForward(8, () => G.state === 'flight');
      D.teleport({ x: 90000, y: DL.CFG.SPACE_Y - 200, vx: 1000, vy: 0 }); D.clearObjects(); D.setPlayer({ stamina: 0, fromOrbit: false });
      let met = false; D.fastForward(20, () => { met = met || G.world.player.meteor; return G.state !== 'flight'; });
      return { met, heat: G.world.player.heat, ending: G.world.result && G.world.result.ending };
    });
    check(!noOrbit.met && noOrbit.ending !== 'kaboom', 'no meteor from a fall that never reached space (' + JSON.stringify(noOrbit) + ')');
    check(m.was && !m.meteor && m.out === 1 && m.vy > 0 && m.state === 'flight', METEOR_FLAPS_MSG + JSON.stringify(m));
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
    // a hole in the landing path pulses a THIN ICE warning once the dog is low and coming down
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

  async mud(page) {
    // mud patches (hole {variant:'mud'}): generated past TUNE.mud.fromKm only, flagged + HOP! like an
    // ice hole, a flap hops it, landing in it = STUCK! (crash splat, cause 'mud', muddy dog, mud mishap line)
    const gen = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, O = DL.Objects, U = DL.U, M = O.TUNE.mud; let mud = 0, ice = 0, early = 0;
      for (let s = 0; s < 6; s++) {
        D.startRun({ dog: 'maple', seed: 700 + s }); const w = G.world; w.objects = []; w.genCells = {};
        for (let i = 2; i < 80; i++) O._genCell(w, i, 0);
        w.objects.forEach((o) => { if (o.type !== 'hole') return; if (o.variant === 'mud') { mud++; if (U.toKm(o.x) < M.fromKm) early++; } else ice++; });
      }
      return { mud, ice, early };
    });
    const share = gen.mud / Math.max(1, gen.mud + gen.ice);
    check(gen.mud > 0 && gen.ice > 0 && !gen.early && share > 0.15 && share < 0.5, 'mud patches mixed in with the ice holes (' + JSON.stringify(gen) + ', share ' + share.toFixed(2) + ')');
    // flagged in the landing path
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 100000, y: 420, vx: 900, vy: -300 }); D.clearObjects(); D.setPlayer({ stamina: 100 }); D.spawn('hole', 100700, 0, { w: 300, variant: 'mud' }); });
    await waitFor(page, () => DL.Game.world.objects.some((o) => o.type === 'hole' && o.warn > 0.9), 2000);
    await page.evaluate(() => DL.debug.setTimeScale(0.0001));
    await sleep(150);
    const mw = await page.evaluate(() => DL.Game.world.objects.filter((o) => o.type === 'hole').map((o) => ({ warn: +o.warn.toFixed(2), danger: o.danger })));
    check(mw[0] && mw[0].warn > 0.9 && mw[0].danger, 'mud patch in the landing path is flagged (' + JSON.stringify(mw) + ')');
    await snap(page, 'mud-warn');
    // a flap hops it
    const hop = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game; D.setTimeScale(1);
      D.teleport({ x: 110000, y: 250, vx: 900, vy: -500 }); D.clearObjects(); D.setPlayer({ stamina: 100, flapCd: 0 }); D.spawn('hole', 110250, 0, { w: 500, variant: 'mud' });
      G.step(DL.CFG.STEP); const risk = G.world.player.holeRisk; DL.Input.press('action');
      D.fastForward(2.5, () => G.state !== 'flight' || G.world.player.x > 110700);
      return { risk, state: G.state, x: Math.round(G.world.player.x) };
    });
    check(hop.risk && hop.state === 'flight' && hop.x > 110500, 'a flap hops over the mud (' + JSON.stringify(hop) + ')');
    // landing in it: STUCK!
    await page.evaluate(() => {
      window.__mud = []; if (!window.__mudOn) { window.__mudOn = 1; ['crash', 'falkedUp'].forEach((n) => DL.events.on(n, (e) => window.__mud.push(n + ':' + (e.cause || e.reason || '')))); }
      const D = DL.debug; D.teleport({ x: 120000, y: 400, vx: 900, vy: -600 }); D.clearObjects(); D.setPlayer({ stamina: 0 }); D.spawn('hole', 120470, 0, { w: 700, variant: 'mud' });
    });
    await waitState(page, 'end', 6000);
    await sleep(700);
    await snap(page, 'mud-stuck');
    const st = await page.evaluate(() => ({ r: DL.Game.world.result, dirty: DL.Game.world.player.dirty > 0, ev: window.__mud }));
    check(st.r.ending === 'splat' && st.r.cause === 'mud' && st.dirty, 'landing in mud: splat ending, cause mud, muddy dog (' + JSON.stringify({ e: st.r.ending, c: st.r.cause, d: st.dirty }) + ')');
    check(st.ev.includes('crash:mud') && st.ev.includes('falkedUp:mud'), 'crash{cause:mud} + falkedUp{mud} (' + st.ev.join(',') + ')');
    await waitState(page, 'results', 8000);
    await sleep(500);
    const card = await page.evaluate(() => ({ t: (document.querySelector('.results .ending') || {}).textContent || '', sub: (document.querySelector('.results .ending-sub') || {}).textContent || '', why: (document.querySelector('.results .why') || {}).textContent || '' }));
    check(/STUCK/.test(card.t) && /mud/.test(card.sub), 'results card: STUCK! / mud (' + JSON.stringify(card) + ')');
    await snap(page, 'mud-results');
  },

  async heli(page) {
    // Falkbuilt helicopter: edge cue, touching its body / skids = chopper ride (tow); no dirt bucket any more
    await page.evaluate(() => { window.__hv = []; ['heliRide', 'falkedUp'].forEach((n) => DL.events.on(n, (e) => window.__hv.push(n + (e && e.reason ? ':' + e.reason : '')))); });
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 40000, y: 1300, vx: 1200, vy: 0 }); D.clearObjects(); D.spawn('helicopter', DL.Game.world.cam.x + DL.screen.w / 2 / DL.Game.world.cam.zoom + 900, 1700, { vx: 0 }); D.setPlayer({ stamina: 100 }); D.setTimeScale(0.0001); });
    await sleep(250);
    await snap(page, 'heli-cue');
    await page.evaluate(() => { const D = DL.debug; D.setTimeScale(1); D.teleport({ x: 50000, y: 1400, vx: 1100, vy: 0 }); D.clearObjects(); D.spawn('helicopter', 50450, 1430, { vx: 0 }); D.setPlayer({ stamina: 100, boost: null }); });
    await waitFor(page, () => DL.Game.world.player.tow && DL.Game.world.player.tow.kind === 'heli', 4000);
    await sleep(500);
    await snap(page, 'heli-ride');
    const rel = await page.evaluate(() => new Promise((res) => {
      const t0 = performance.now();
      (function poll() { const p = DL.Game.world.player; if (!p.tow || performance.now() - t0 > 5000) res({ vx: p.vx, vy: p.vy, y: p.y }); else setTimeout(poll, 16); })();
    }));
    check(rel.vx > 2000 && rel.vy > 300, 'chopper ride releases the dog fast and climbing (vx=' + Math.round(rel.vx) + ', vy=' + Math.round(rel.vy) + ')');
    // flying well under it (where the old dirt bucket hung) is no ride: nothing hangs below the skids
    const under = await page.evaluate(() => new Promise((res) => {
      const D = DL.debug; D.teleport({ x: 60000, y: 1100, vx: 1100, vy: 0 }); D.clearObjects(); D.spawn('helicopter', 60420, 1560, { vx: 0 }); D.setPlayer({ stamina: 100, tow: null, boost: null, wings: 0 });
      const t0 = performance.now();
      (function poll() { const p = DL.Game.world.player; if (p.tow || p.x > 60900 || performance.now() - t0 > 3000) res({ tow: !!p.tow, x: Math.round(p.x) }); else setTimeout(poll, 16); })();
    }));
    check(!under.tow && under.x > 60900, 'passing under the helicopter is no ride (no bucket) (' + JSON.stringify(under) + ')');
    // the director puts it on the dog's no-input path: at either end of its `off` range, no input = a ride
    const dir = await page.evaluate(() => {
      const G = DL.Game, D = DL.debug, H = DL.Objects.TUNE.heli;
      return H.off.map((off) => {
        D.teleport({ x: 30000, y: 2200, vx: 1700, vy: 700 }); D.clearObjects(); D.setPlayer({ stamina: 0, boost: null, wings: 0, tow: null });
        const w = G.world; w.noSpawn = false; w.genChunk = 1e6; w.genCells = new Proxy({}, { get: () => 1 });
        w.heli = { armed: true, x: 29990, off, done: false };
        let got = false; D.fastForward(6, () => (got = !!(G.world.player.tow && G.world.player.tow.kind === 'heli')));
        return { off, spawned: !!w.heli.obj, ride: got };
      });
    });
    const dirOk = dir.every((d) => d.spawned && d.ride);
    check(dirOk, 'heliDirector places the helicopter on the no-input path (' + JSON.stringify(dir) + ')');
    const ev = await page.evaluate(() => window.__hv);
    console.log('   heli events:', ev.join(' '));
    check(ev.includes('heliRide') && !ev.some((e) => e.startsWith('falkedUp')), 'heliRide emitted, no mishap banner');
  },

  async flightrules(page) {
    // stamina regen (CFG.STAMINA_REGEN per 1 s tick), arctic wind never reverses vx, player.spaceT counts
    // continuous seconds in space, a trampoline bounce reaches ~3x the old 1700 u/s bounce's height
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, C = DL.CFG, out = {};
      D.startRun({ dog: 'maple', seed: 11 }); D.teleport({ x: 50000, y: 6000, vx: 800, vy: 0 }); D.clearObjects(); D.setTimeScale(0.0001);
      D.setPlayer({ stamina: 0 });
      for (let i = 0; i < 120 * 4; i++) { D.teleport({ x: 50000, y: 6000, vx: 800, vy: 0 }); G.step(C.STEP); }
      out.regen4s = G.world.player.stamina;
      D.clearObjects(); D.teleport({ x: 100000, y: 3000, vx: 300, vy: 0 }); D.spawn('wind', 100000, 3000, { w: 4000, h: 2000 });
      let minVx = 1e9; for (let i = 0; i < 120 * 4; i++) { D.setPlayer({ cold: 0, frozen: 0 }); G.step(C.STEP); minVx = Math.min(minVx, G.world.player.vx); }
      out.windMinVx = Math.round(minVx); D.clearObjects();
      D.teleport({ x: 70000, y: C.SPACE_Y + 500, vx: 1000, vy: 0 }); D.setPlayer({ spaceT: 0 });
      for (let i = 0; i < 120 * 2; i++) { D.teleport({ x: 70000 + i, y: C.SPACE_Y + 500, vx: 1000, vy: 0 }); G.step(C.STEP); }
      out.spaceT2 = D.getSnapshot().spaceT;
      D.teleport({ x: 71000, y: C.SPACE_Y * 0.9, vx: 1000, vy: 0 }); G.step(C.STEP); out.spaceTBand = D.getSnapshot().spaceT;
      D.teleport({ x: 72000, y: C.SPACE_Y * 0.8, vx: 1000, vy: 0 }); G.step(C.STEP); out.spaceTBelow = D.getSnapshot().spaceT;
      // trampoline: soft landing (vy -300), apex vs the old 1700 u/s launch
      const apex = (tv) => {
        const keep = C.TRAMPOLINE_VY; C.TRAMPOLINE_VY = tv;
        D.clearObjects(); G.world.noSpawn = true; D.spawn('trampoline', 80000, 0);
        D.teleport({ x: 79995, y: 2, vx: 50, vy: -300 }); D.setPlayer({ stamina: 0, onGround: false });
        let top = 0, up = false;
        for (let i = 0; i < 6000; i++) { G.step(C.STEP); const p = G.world.player; if (p.vy > 0) up = true; if (up) top = Math.max(top, p.y); if (up && p.vy < 0) break; }
        C.TRAMPOLINE_VY = keep; return Math.round(top);
      };
      out.trampOld = apex(1700); out.trampNew = apex(C.TRAMPOLINE_VY);
      G.world.noSpawn = false; D.setTimeScale(1);
      return out;
    });
    console.log('   flight rules:', JSON.stringify(r));
    const DL_REGEN = await page.evaluate(() => DL.CFG.STAMINA_REGEN);
    check(r.regen4s >= 3 * DL_REGEN - 0.01 && r.regen4s <= 4 * DL_REGEN + 0.01, 'stamina regen ticks ' + DL_REGEN + ' every second in flight (' + r.regen4s.toFixed(2) + ' after 4 s)');
    check(r.windMinVx >= 100, 'arctic wind never blows the dog backwards (min vx ' + r.windMinVx + ')');
    check(Math.abs(r.spaceT2 - 2) < 0.05 && Math.abs(r.spaceTBand - r.spaceT2) < 0.05 && r.spaceTBelow === 0, 'player.spaceT counts space time, holds in the band, resets below 0.84*SPACE_Y');
    const k = r.trampNew / r.trampOld;
    check(k > 2.7 && k < 3.3, 'trampoline bounces ~3x higher than before (' + r.trampOld + ' -> ' + r.trampNew + ', x' + k.toFixed(2) + ')');
  },

  async controls(page) {
    // one button: during a run ANY key / mouse button flaps (↑, ↓, J, Enter, right click, ...), except the keys
    // with their own job (M mute, Esc / P pause); no context menu
    await page.evaluate(() => {
      window.__ctx = []; window.__kd = [];
      window.addEventListener('contextmenu', (e) => window.__ctx.push(e.defaultPrevented));
      window.addEventListener('keydown', (e) => window.__kd.push(e.code + ':' + e.defaultPrevented));
      DL.debug.clearObjects();
    });
    const tryPress = async (x, fn) => {
      await page.evaluate((x) => { DL.debug.teleport({ x, y: 1500, vx: 1000, vy: 0 }); DL.debug.setPlayer({ stamina: 100, flapCd: 0 }); }, x);
      await sleep(80);
      const f = (await snapshot(page)).stats.flaps;
      await fn();
      await sleep(80);
      const s2 = await snapshot(page);
      return { flaps: s2.stats.flaps - f, state: s2.state, paused: s2.paused };
    };
    const any = [];
    any.push(['right click', await tryPress(100000, () => page.mouse.click(640, 400, { button: 'right' }))]);
    any.push(['ArrowDown', await tryPress(100500, () => page.keyboard.press('ArrowDown'))]);
    any.push(['KeyJ', await tryPress(101000, () => page.keyboard.press('KeyJ'))]);
    any.push(['Enter', await tryPress(101500, () => page.keyboard.press('Enter'))]);
    any.push(['ArrowLeft', await tryPress(102000, () => page.keyboard.press('ArrowLeft'))]);
    const mute = await tryPress(102500, async () => { await page.keyboard.press('KeyM'); await page.keyboard.press('KeyM'); });
    let s = await snapshot(page);
    check(any.every((a) => a[1].flaps === 1 && a[1].state === 'flight'), 'any key / mouse button flaps in flight: ' + any.map((a) => a[0] + '=' + a[1].flaps).join(' '));
    check(mute.flaps === 0, 'M mutes, does not flap');
    check((await page.evaluate(() => window.__ctx)).every((x) => x) && (await page.evaluate(() => window.__ctx.length)) > 0, 'context menu suppressed');
    await page.evaluate(() => DL.debug.teleport({ x: 103000, y: 1500, vx: 1000, vy: 0 }));
    await page.evaluate(() => DL.debug.setPlayer({ stamina: 100, flapCd: 0 }));
    let f0 = (await snapshot(page)).stats.flaps;
    await page.keyboard.press('ArrowUp');
    await sleep(60);
    check((await snapshot(page)).stats.flaps === f0 + 1, 'ArrowUp flaps');
    await page.evaluate(() => { DL.debug.teleport({ x: 103500, y: 1500, vx: 1000, vy: 0 }); DL.debug.setPlayer({ stamina: 100, flapCd: 0 }); });
    await sleep(80);
    await page.mouse.click(640, 400);
    await sleep(60);
    check((await snapshot(page)).stats.flaps === f0 + 2, 'left click flaps');
    // low over the ground and diving: SPACE still just flaps
    await page.evaluate(() => { DL.debug.teleport({ x: 102000, y: 240, vx: 1000, vy: -600 }); DL.debug.setPlayer({ stamina: 100, flapCd: 0 }); DL.debug.setTimeScale(0.15); });
    await sleep(40);
    const fl0 = (await snapshot(page)).stats.flaps;
    await page.keyboard.press('Space');
    await sleep(60);
    s = await snapshot(page);
    check(s.stats.flaps === fl0 + 1 && (await page.evaluate(() => DL.Game.world.player.vy)) > 0, 'SPACE low over the ground = flap');
    await page.evaluate(() => DL.debug.setTimeScale(1));
    const kd = await page.evaluate(() => window.__kd);
    check(kd.filter((k) => k.startsWith('ArrowUp')).every((k) => k.endsWith('true')), 'ArrowUp default prevented (no page scroll)');
    // right click on menus does nothing
    await page.evaluate(() => DL.Game.toTitle());
    await sleep(200);
    await page.mouse.click(640, 400, { button: 'right' });
    await sleep(100);
    check((await snapshot(page)).state === 'title', 'right click ignored on title');
    await page.keyboard.press('KeyJ');
    await sleep(100);
    check((await snapshot(page)).state === 'title', 'other keys do nothing on menus');
  },

  async holehop(page) {
    // a hole in the landing path: HOP! cue, SPACE flaps over it; sliding toward a hole: SPACE hops out of the slide
    const setup = (x) => page.evaluate((x) => {
      const D = DL.debug; D.teleport({ x, y: 250, vx: 900, vy: -500 }); D.clearObjects(); D.setPlayer({ stamina: 100, flapCd: 0 });
      D.spawn('hole', x + 250, 0, { w: 500 }); D.setTimeScale(0.12);
      window.__hh = []; if (!window.__hhOn) window.__hhOn = ['crash', 'flap'].forEach((n) => DL.events.on(n, (e) => window.__hh.push(n + (e.hop ? ':hop' : ''))));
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
    check(ev.includes('flap') && !ev.includes('crash'), 'SPACE over a hole flaps (' + ev.join(',') + ')');
    await page.evaluate(() => DL.debug.setTimeScale(1));
    await sleep(1800);
    check((await snapshot(page)).state === 'flight', 'flap carried the dog over the hole');
    // a dog sliding toward a hole gets HOP! (SPACE flaps out of the slide)
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, C = DL.CFG, out = {};
      const prep = (o) => { D.startRun({ dog: 'maple', seed: 5, power: 0.86, jumpQuality: 'perfect' }); D.fastForward(8, () => G.state === 'flight'); D.setTimeScale(1); D.teleport(o); D.clearObjects(); D.setPlayer({ stamina: 100, flapCd: 0, onGround: !!o.ground }); };
      prep({ x: 140000, y: 0, vx: 400, vy: 0, ground: true });
      D.spawn('hole', 140000 + 250, 0, { w: 200 });
      G.step(C.STEP); out.slideRisk = G.world.player.holeRisk;
      DL.Input.press('action'); G.step(C.STEP); out.hopped = !G.world.player.onGround && G.world.player.vy > 0;
      D.fastForward(3, () => G.state !== 'flight');
      out.slideAfter = G.state === 'flight' ? 'flight' : G.world.result.ending;
      return out;
    });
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
    // GOOD jumps are graded: closer to the PERFECT band = faster takeoff, tier WEAK < GOOD < GREAT
    const g = await page.evaluate((C) => {
      const D = DL.debug, G = DL.Game, out = [];
      for (const ttl of [C.GT - 0.02, (C.GT + C.PT) / 2, C.PT + 0.03]) {
        D.startRun({ dog: 'maple', power: 0.86 });
        D.fastForward(15, () => G.world.ramp.ttl < ttl);
        DL.Input.press('action'); D.fastForward(0.05, () => G.state !== 'ramp');
        const r = G.world.ramp, p = G.world.player;
        out.push({ tier: r.tier, acc: Math.round(r.acc * 100), v: Math.round(Math.hypot(p.vx, p.vy)) });
      }
      return out;
    }, C);
    console.log('   graded GOOD jumps:', JSON.stringify(g));
    check(g[0].tier === 'weak' && g[1].tier === 'good' && g[2].tier === 'great', 'jump tiers WEAK / GOOD / GREAT by timing (' + JSON.stringify(g) + ')');
    check(g[0].v < g[1].v && g[1].v < g[2].v && g[2].v > g[0].v * 1.25, 'closer to perfect = clearly faster takeoff');
    // an EARLY press is fatal: no jump, a second press is ignored, the dog falls off the lip and SPLATs
    const e = await page.evaluate((GT) => {
      const D = DL.debug, G = DL.Game;
      D.startRun({ dog: 'maple', power: 0.86 });
      D.fastForward(15, () => G.world.ramp.ttl < GT + 0.06);
      DL.Input.press('action'); D.fastForward(0.05, () => false);
      const stillRamp = G.state === 'ramp', early = !!G.world.ramp.early;
      D.fastForward(15, () => G.world.ramp.ttl < DL.Game.jumpPerfectMid());
      DL.Input.press('action'); D.fastForward(0.1, () => G.state !== 'ramp');
      const doomed = !!G.world.player.doomed;
      D.fastForward(20, () => G.state !== 'flight');
      const r = G.world.result || {};
      return { stillRamp, early, doomed, ending: r.ending, cause: r.cause, jq: r.jumpQuality, flaps: G.world.stats.flaps };
    }, C.GT);
    check(e.stillRamp && e.early && e.doomed && e.ending === 'splat' && e.cause === 'roof' && e.jq === 'early' && e.flaps === 0, 'early press = no jump, second press ignored, SPLAT off the roof (' + JSON.stringify(e) + ')');
    await page.evaluate((mid) => { DL.debug.startRun({ dog: 'maple', power: 0.86 }); DL.debug.fastForward(15, () => DL.Game.world.ramp.ttl < mid); DL.debug.setTimeScale(0.0001); }, C.mid);
    await sleep(200);
    await snap(page, 'jumpwin');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async clutter(page) {
    // Art 4 (less clutter): small milestones = HUD toast + altimeter pulse only (no FX banner, no burst on the dog);
    // SPACE / ORBIT = the big main banner and no toast; bottom HUD panels fade over ground hazards
    await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.3 }); DL.debug.clearObjects(); DL.debug.teleport({ x: 20000, y: 1150, vx: 1500, vy: 900 }); });
    await sleep(700);
    let r = await page.evaluate(() => ({ hud: DL.UI.hudInfo(), banners: DL.FX.layoutInfo().banners.map((b) => b.text) }));
    check(r.hud.toasts.includes('HIGH FLYER') && !r.banners.includes('HIGH FLYER') && r.hud.pulse.includes('highflyer'), 'HIGH FLYER: toast + altimeter pulse, no banner ' + JSON.stringify(r));
    await page.evaluate(() => { DL.debug.clearObjects(); DL.debug.teleport({ x: 60000, y: 9500, vx: 1500, vy: 600 }); });
    await sleep(900);
    r = await page.evaluate(() => ({ hud: DL.UI.hudInfo(), banners: DL.FX.layoutInfo().banners.map((b) => b.text) }));
    check(r.banners.includes('SPACE') && !r.hud.toasts.includes('SPACE'), 'SPACE: main banner, no toast ' + JSON.stringify(r));
    await snap(page, 'clutter-space');
    await page.setViewportSize({ width: 844, height: 390 });
    await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.3 }); DL.debug.clearObjects(); DL.debug.teleport({ x: 30000, y: 200, vx: 700, vy: 0 }); DL.debug.setPlayer({ onGround: true, y: 0 }); DL.debug.setTimeScale(0.02); });
    await sleep(300);
    await page.evaluate(() => { const v = DL.Game.view; DL.debug.spawn('trampoline', v.wx(120), 0, {}); });
    await sleep(800);
    const f1 = await page.evaluate(() => DL.UI.hudInfo().fade.stamina);
    await snap(page, 'clutter-fade');
    await page.evaluate(() => { DL.Game.world.objects.length = 0; });
    // poll instead of a fixed sleep: under load (full suite, right after a screenshot) the eased fade can lag
    await waitFor(page, () => DL.UI.hudInfo().fade.stamina > 0.9, 4000).catch(() => {});
    const f2 = await page.evaluate(() => ({ fade: DL.UI.hudInfo().fade.stamina, paused: DL.Game.paused, st: DL.Game.state }));
    check(f1 < 0.5 && f2.fade > 0.9, 'stamina panel fades over a trampoline under it and comes back (' + f1 + ' -> ' + JSON.stringify(f2) + ')');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async hudlayout(page) {
    // UX 5: one banner per slot at a time (queued, each shown >= FX.BANNER_MIN_SHOW), big crash banners jump the queue;
    // a new milestone toast replaces the old one; air tank = a labelled bar in the stamina panel
    await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.3 }); DL.debug.clearObjects(); DL.debug.teleport({ x: 40000, y: 2500, vx: 1400, vy: 200 }); DL.debug.setTimeScale(0.05); });
    await sleep(2600); // the PERFECT JUMP! banner clears
    await page.evaluate(() => { DL.FX.banner('FIRST ONE'); DL.FX.banner('SECOND ONE'); DL.FX.banner('FIRST ONE'); });
    await sleep(250);
    const a = await page.evaluate(() => ({ b: DL.FX.layoutInfo().banners.map((x) => x.text), q: DL.FX.bannerQueue() }));
    await sleep(1100);
    const b = await page.evaluate(() => ({ b: DL.FX.layoutInfo().banners.filter((x) => !x.fading).map((x) => x.text), q: DL.FX.bannerQueue() }));
    check(a.b.join() === 'FIRST ONE' && a.q.join() === 'SECOND ONE' && b.b.join() === 'SECOND ONE' && !b.q.length, 'main banners queue one at a time ' + JSON.stringify([a, b]));
    await page.evaluate(() => { DL.FX.banner('THIRD ONE'); DL.FX.banner('BIG ONE', { size: 104 }); });
    await sleep(150);
    const c = await page.evaluate(() => ({ b: DL.FX.layoutInfo().banners.filter((x) => !x.fading).map((x) => x.text), q: DL.FX.bannerQueue() }));
    check(c.b.join() === 'BIG ONE' && !c.q.length, 'a big crash banner skips the queue ' + JSON.stringify(c));
    await page.evaluate(() => { const p = DL.Game.world.player; DL.events.emit('milestone', { id: 'highflyer', label: 'HIGH FLYER', alt: 1200, x: p.x, y: p.y }); });
    await sleep(400);
    await page.evaluate(() => { const p = DL.Game.world.player; DL.events.emit('milestone', { id: 'clouds', label: 'ABOVE THE CLOUDS', alt: 3600, x: p.x, y: p.y }); });
    await sleep(500);
    const t = await page.evaluate(() => DL.UI.hudInfo().toasts);
    check(t.join() === 'ABOVE THE CLOUDS', 'a new milestone toast replaces the old one (' + t.join() + ')');
    await page.evaluate(() => { DL.debug.setPlayer({ helmet: true, oxygen: 0.2 }); });
    await sleep(500);
    await snap(page, 'hudlayout');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async results(page) {
    await page.evaluate(() => DL.debug.skipTo('flight', { dog: 'pixel', t: 4 }));
    await page.evaluate(() => DL.debug.forceEnd('landed'));
    await waitState(page, 'results', 6000);
    await sleep(600);
    check(await page.locator('.results .dist').count() === 1, 'results card shows distance');
    await snap(page, 'results');
  },

  async whyline(page) {
    // UX 2: the results card says what ended the run + one tip; a run that never left the roof gets no celebration
    const card = () => page.evaluate(() => ({ sub: (document.querySelector('.results .ending-sub') || {}).textContent || '', why: (document.querySelector('.results .why') || {}).textContent || '',
      best: !!document.querySelector('.results .newbest'), confetti: !!document.querySelector('.results .confetti'), next: (document.querySelector('.results .next') || {}).textContent || '', r: DL.Game.world.result.why }));
    await page.evaluate(() => DL.debug.startRun({ dog: 'maple', power: 0.6, jumpQuality: 'early' }));
    await waitState(page, 'results', 15000);
    await sleep(400);
    let c = await card();
    check(/too early/.test(c.sub) && c.r.earlyMs > 0 && /ring/.test(c.why) && !c.best && !c.confetti && !/New record/.test(c.next), 'early roof miss: why + tip, no celebration ' + JSON.stringify(c));
    await snap(page, 'why-roof');
    await page.evaluate(() => DL.debug.startRun({ dog: 'maple', power: 0.6, jumpQuality: 'missed' }));
    await waitState(page, 'results', 15000);
    c = await card();
    check(/No jump pressed/.test(c.sub), 'missed jump: no press ' + c.sub);
    await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.3 }); DL.debug.clearObjects(); const x = DL.Game.world.player.x + 2000; DL.debug.spawn('hole', x + 400, 0, { w: 300 }); DL.debug.teleport({ x: x, y: 0, vx: 900, vy: 0 }); DL.debug.setPlayer({ onGround: true, stamina: 0 }); });
    await waitState(page, 'results', 15000);
    c = await card();
    check(/Slid/.test(c.sub) && /No stamina/.test(c.sub) && /gifts/.test(c.why), 'slide into a hole without stamina ' + JSON.stringify(c));
    await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.3 }); DL.debug.setPlayer({ stamina: 0 }); DL.debug.forceEnd('landed'); DL.debug.finishNow(); });
    await waitState(page, 'results', 6000);
    await sleep(500);
    c = await card();
    check(/Out of stamina/.test(c.sub), 'landed out of stamina ' + c.sub);
    await snap(page, 'why-landed');
  },

  async tutorial(page) {
    // first-run tutorial: a player's first run stops time twice and waits for a tap. jump: presses before the stop
    // do nothing (GET READY / NOT YET!), time stops in the PERFECT band and the tap jumps PERFECT; flap: the first time
    // the dog falls below CFG.TUTORIAL_FLAP_Y, the tap flaps. Then saved: the next run has no stops. Debug runs never.
    const st = () => page.evaluate(() => { const G = DL.Game, w = G.world, r = w.ramp, p = w.player;
      return { state: G.state, stop: G.tutStop && G.tutStop.kind, ts: G.timeScale(), s: r.s, ttl: r.ttl, jumped: r.jumped, held: !!r.held, early: !!r.early,
        q: w.stats.jumpQuality, flaps: w.stats.flaps, y: p.y, vy: p.vy, x: p.x, tut: !!w.assist.tutorial, saved: DL.Storage.get('tutorial', 0), jumps: DL.Storage.get('jumps', 0) }; });
    let s = await page.evaluate(() => { DL.debug.startRun({ dog: 'maple', power: 0.86 }); return !!DL.Game.world.assist.tutorial; });
    check(!s, 'debug run: no tutorial');
    await page.evaluate(() => { DL.debug.startRun({ dog: 'maple', power: 0.86, player: true }); DL.debug.fastForward(15, () => DL.Game.world.ramp.cue && DL.Game.world.ramp.ttl < 0.6); });
    s = await st();
    check(s.tut && s.state === 'ramp', 'first player run is a tutorial run ' + JSON.stringify(s));
    await page.keyboard.press('Space'); // early: ignored, not held
    await page.evaluate(() => DL.debug.fastForward(0.05));
    s = await st();
    check(!s.jumped && !s.held && !s.early, 'early press in the tutorial does nothing ' + JSON.stringify(s));
    await sleep(150);
    await snap(page, 'tutorial-wait');
    await page.evaluate(() => DL.debug.fastForward(15, () => DL.Game.tutStop));
    s = await st();
    check(s.stop === 'jump' && s.ts === 0 && s.ttl > 0.04 && s.ttl < 0.07 && !s.jumped, 'time stops at the lip ' + JSON.stringify(s));
    await sleep(120);
    await page.keyboard.press('Space'); // inside the guard: dropped
    await sleep(120);
    const s1 = await st();
    check(s1.stop === 'jump' && s1.s === s.s, 'stopped: nothing moves, a mashed press is dropped ' + JSON.stringify(s1));
    await sleep(400);
    await snap(page, 'tutorial-jump');
    await page.keyboard.press('Space');
    await waitState(page, 'flight', 3000);
    s = await st();
    check(s.q === 'perfect' && s.jumps === 0, 'the tap jumps PERFECT (no forgiven jump used) ' + JSON.stringify(s));
    await waitFor(page, () => DL.Game.tutStop, 8000);
    s = await st();
    check(s.stop === 'flap' && s.y < 800 && s.vy < 0 && s.flaps === 0 && s.saved === 0, 'flap stop on the way down ' + JSON.stringify(s));
    await sleep(500);
    await snap(page, 'tutorial-flap');
    await page.keyboard.press('Space');
    await sleep(300);
    s = await st();
    check(!s.stop && s.flaps === 1 && s.saved === 1, 'the tap flaps, tutorial saved as done ' + JSON.stringify(s));
    await sleep(500);
    await snap(page, 'tutorial-keep');
    s = await page.evaluate(() => { DL.debug.startRun({ dog: 'maple', power: 0.86, player: true }); return !!DL.Game.world.assist.tutorial; });
    check(!s, 'next player run: no tutorial');
    // TUTORIAL on the title screen replays it: flag cleared, off to dog select, the next player run stops again
    await page.evaluate(() => DL.Game.toTitle());
    await sleep(300);
    await page.click('text=TUTORIAL');
    await waitState(page, 'select', 3000);
    s = await page.evaluate(() => { const saved = DL.Storage.get('tutorial', 0); DL.debug.startRun({ dog: 'maple', power: 0.86, player: true }); return { saved, tut: !!DL.Game.world.assist.tutorial }; });
    check(s.saved === 0 && s.tut, 'TUTORIAL button: the next run is a tutorial run again ' + JSON.stringify(s));
    // a player who flaps on their own before the flap stop gets none
    await page.evaluate(() => { DL.debug.clearStorage(); DL.debug.startRun({ dog: 'maple', power: 0.86, player: true });
      DL.debug.fastForward(15, () => DL.Game.tutStop); });
    await sleep(450);
    await page.keyboard.press('Space');
    await waitState(page, 'flight', 3000);
    s = await page.evaluate(() => { const G = DL.Game, p = G.world.player;
      DL.debug.fastForward(10, () => p.vy < -100 && p.y < 1000); DL.Input.press('action'); DL.debug.fastForward(10, () => p.y < 500 || G.tutStop || G.state !== 'flight');
      return { stop: !!G.tutStop, flaps: G.world.stats.flaps, saved: DL.Storage.get('tutorial', 0) }; });
    check(!s.stop && s.flaps === 1 && s.saved === 1, 'flapped on their own: no flap stop, tutorial done ' + JSON.stringify(s));
  },

  async forgive(page) {
    // UX 1: a player's first CFG.FORGIVE_JUMPS jumps ever: an EARLY press is held and becomes a WEAK jump; debug /
    // autopilot runs (no opts.player) keep the fatal early press
    const run = (player) => page.evaluate((player) => {
      const G = DL.Game, CFG = DL.CFG;
      DL.debug.startRun({ dog: 'maple', power: 0.86, player });
      DL.debug.fastForward(15, () => G.world.ramp.cue && G.world.ramp.ttl < CFG.JUMP_GOOD_TIME + 0.15);
      DL.Input.press('action');
      DL.debug.fastForward(15, () => G.state === 'flight');
      const w = G.world;
      return { q: w.stats.jumpQuality, tier: w.stats.jumpTier, forgiven: !!w.ramp.forgiven, doomed: !!w.player.doomed, jumps: DL.Storage.get('jumps', 0) };
    }, player);
    let r = await run(false);
    check(r.q === 'early' && r.doomed && r.jumps === 0, 'debug run: early press still fatal, no jump counted ' + JSON.stringify(r));
    r = await run(true);
    check(r.q === 'good' && r.tier === 'weak' && r.forgiven && !r.doomed && r.jumps === 1, 'first jump ever: early press held -> WEAK jump ' + JSON.stringify(r));
    await sleep(400);
    const b = await page.evaluate(() => DL.FX.layoutInfo().banners.map((x) => x.text));
    check(b.includes('WEAK JUMP'), 'forgiven jump shows WEAK JUMP ' + b);
    await snap(page, 'forgive');
    r = await run(true);
    check(r.forgiven && r.jumps === 2, 'second jump forgiven too ' + JSON.stringify(r));
    r = await run(true);
    check(r.q === 'early' && r.doomed, 'third jump: early is fatal again ' + JSON.stringify(r));
  },


  async warmup(page) {
    // DL.Warm: on the title, idle-time warm-up builds the object sprites, bakes the jump banners' letters (pinned)
    // and the screen overlays; banners seen in a run are saved at its end and warmed on the next visit
    await page.evaluate(() => DL.Storage.setSeenBanners([]));
    await page.goto(URL_BASE + (GL ? '?gl=99' : ''));
    await page.waitForFunction(() => DL.Warm && DL.Warm.total > 0 && !DL.Warm.queue.length, null, { timeout: 60000 });
    const w0 = await page.evaluate(() => ({ info: DL.Warm.info(), baked: DL.FX._bakedCount(), state: DL.Game.state }));
    check(w0.info.total >= 40 && w0.info.done === w0.info.total && w0.baked >= 30 && w0.state === 'title', 'warm-up done on the title (' + JSON.stringify(w0) + ')');
    // nothing first-time left at the takeoff: no canvas is created there (jump banner letters, sprites ready)
    await page.evaluate(() => { const ce = Document.prototype.createElement; window.__cv = 0; window.__cvOn = false;
      Document.prototype.createElement = function (t) { if (window.__cvOn && String(t).toLowerCase() === 'canvas') window.__cv++; return ce.apply(this, arguments); };
      DL.events.on('takeoff', () => { window.__cvOn = true; setTimeout(() => { window.__cvOn = false; window.__toDone = true; }, 0); });
      DL.debug.startRun({ dog: 'maple', autopilot: true }); DL.debug.setTimeScale(4); });
    await page.waitForFunction(() => window.__toDone, null, { timeout: 30000 });
    // (the takeoff's own frame: the jump banner is made in the takeoff event and baked when first drawn)
    await sleep(150);
    const cvAtTakeoff = await page.evaluate(() => window.__cv);
    await page.waitForFunction(() => DL.Game.state === 'results', null, { timeout: 120000 });
    const seen = await page.evaluate(() => DL.Storage.getSeenBanners().map((b) => b.t));
    check(seen.length > 0, 'banners seen in a run are saved (' + seen.slice(0, 6).join(', ') + ')');
    await page.reload();
    await page.waitForFunction(() => DL.Warm && DL.Warm.total > 0 && !DL.Warm.queue.length, null, { timeout: 60000 });
    const w1 = await page.evaluate(() => DL.Warm.info());
    check(w1.total >= w0.info.total + Math.min(seen.length, 30) - 6, 'next visit warms the seen banners too (' + w0.info.total + ' -> ' + w1.total + ')');
    console.log('   warm-up:', w0.info.total, 'tasks,', w0.baked, 'letters | canvases made at takeoff:', cvAtTakeoff, '| next visit', w1.total, 'tasks');
  },

  async webgl(page) {
    // the WebGL renderer (DL.GLCanvas, on by default on a real GPU; headless Chrome has none, so ?gl=99 forces it):
    // it draws every layer and the 2D canvas is hidden; a lost WebGL context falls back to the 2D canvas, and a
    // restored one switches back
    const ready = () => page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug, null, { timeout: 8000 });
    if (!GL) check((await page.evaluate(() => DL.Render.info().gl)) === false, 'no WebGL renderer by default without a GPU');
    await page.goto(URL_BASE + '?gl=99'); await ready();
    const state = () => page.evaluate(() => ({ gl: DL.Render.info().gl, st: DL.Render.gl && DL.Render.gl.stats, op: DL.screen.canvas.style.opacity, re: DL.Game.renderErrors || 0 }));
    for (const [x, y, nm] of [[8000, 900, 'city'], [30000, 4500, 'clouds'], [60000, 8000, 'strato'], [150000, 600, 'mountains']]) {
      await page.evaluate(([x, y]) => { const D = DL.debug; D.skipTo('flight', { dog: 'maple', t: 0.3 }); D.teleport({ x, y, vx: 1500, vy: 0 }); D.setPlayer({ stamina: 99 }); }, [x, y]);
      await sleep(700);
      const r = await state();
      check(r.gl && r.st.draws > 0 && r.st.verts > 500 && r.op === '0' && !r.re, 'WebGL draws the ' + nm + ' frame, 2D canvas hidden ' + JSON.stringify(r));
      await snap(page, 'webgl-' + nm);
    }
    await page.evaluate(() => { window.__lose = DL.Render.gl.gl.getExtension('WEBGL_lose_context'); __lose.loseContext(); });
    await sleep(500);
    let r = await state();
    check(!r.gl && r.op === '' && !r.re, 'lost WebGL context: the 2D canvas draws ' + JSON.stringify(r));
    await snap(page, 'webgl-lost');
    await page.evaluate(() => __lose.restoreContext());
    await sleep(800);
    r = await state();
    check(r.gl && r.op === '0' && r.st.draws > 0 && !r.re, 'restored WebGL context: back on WebGL ' + JSON.stringify(r));
  },
  async fpsflag(page) {
    // ?fps shows a frame-rate readout (bottom-right, no pointer events); no flag or ?fps=0 shows nothing
    const ready = () => page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug, null, { timeout: 8000 });
    check(await page.locator('#fps-meter').count() === 0, 'no FPS meter without ?fps');
    await page.goto(URL_BASE + '?fps'); await ready();
    await page.waitForFunction(() => /\d+ FPS/.test((document.getElementById('fps-meter') || {}).textContent || ''), null, { timeout: 3000 });
    const m = await page.evaluate(() => { const e = document.getElementById('fps-meter'); return { t: e.textContent, pe: getComputedStyle(e).pointerEvents, fps: DL.debug.fpsMeter.fps }; });
    check(/\d+ FPS/.test(m.t) && /ms/.test(m.t) && m.pe === 'none' && m.fps > 5, '?fps shows the meter (' + JSON.stringify(m) + ')');
    // the min line appears after the 3 s warm-up and keeps the lowest FPS / longest frame since load
    await page.waitForFunction(() => /min \d+ FPS \/ \d+ ms/.test(document.getElementById('fps-meter').textContent), null, { timeout: 6000 });
    const mm = await page.evaluate(() => { const f = DL.debug.fpsMeter; return { min: f.minFps, max: f.maxMs, fps: f.fps, t: document.getElementById('fps-meter').textContent }; });
    check(mm.min > 0 && mm.min <= mm.fps + 0.01 && mm.max > 0 && /(gl|2d)\n/.test(mm.t), '?fps min line (' + JSON.stringify(mm) + ')');
    await page.evaluate(() => DL.debug.skipTo('flight', { t: 0.3 }));
    await sleep(600);
    await snap(page, 'fpsflag');
    await page.goto(URL_BASE + '?fps=0'); await ready();
    await sleep(300);
    check(await page.locator('#fps-meter').count() === 0, 'no FPS meter with ?fps=0');
  },
  async chromepos(page) {
    // UX 3: mute / pause sit top-right during the HUD on every screen shape (out of the thumb zone), clear of the
    // canvas HUD panels; the results card keeps FLY AGAIN on screen at 844x390 and a tap outside the card flies again
    for (const [w, h] of [[1280, 720], [390, 844], [844, 390]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.3 }); DL.debug.clearObjects(); DL.debug.teleport({ x: 30000, y: 800, vx: 900, vy: 0 }); });
      await sleep(450);
      const r = await page.evaluate(() => {
        const b = document.querySelector('.chrome').getBoundingClientRect();
        const hit = DL.UI.hudZones().filter((z) => z.x1 > b.left && z.x0 < b.right && z.y1 > b.top && z.y0 < b.bottom && !(z.x0 <= b.left && z.y0 <= b.top && z.x1 >= b.right && z.y1 >= b.bottom));
        return { top: b.top, right: innerWidth - b.right, bottom: b.bottom, hit: hit.map((z) => z.tag + ' ' + Math.round(z.x0) + ',' + Math.round(z.y0)) };
      });
      check(r.top < 20 && r.right < 20 && r.hit.length === 0, w + 'x' + h + ': fullscreen / mute / pause top-right, no HUD panel under them ' + JSON.stringify(r));
      check(await page.evaluate(() => document.querySelectorAll('.chrome .icon-btn').length === 3 && !!document.querySelector('.chrome .fs-btn')), w + 'x' + h + ': fullscreen button in the top-right row');
      await snap(page, 'chromepos-' + w + 'x' + h);
    }
    // the fullscreen button (and F) toggles fullscreen; the icon follows
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.click('.chrome .fs-btn');
    await waitFor(page, () => !!document.fullscreenElement, 2000).catch(() => {});
    await sleep(250);
    const fs1 = await page.evaluate(() => ({ on: !!document.fullscreenElement, label: document.querySelector('.chrome .fs-btn').getAttribute('aria-label') }));
    await page.keyboard.press('KeyF');
    await waitFor(page, () => !document.fullscreenElement, 2000).catch(() => {});
    await sleep(250);
    const fs2 = await page.evaluate(() => ({ on: !!document.fullscreenElement, label: document.querySelector('.chrome .fs-btn').getAttribute('aria-label'), state: DL.Game.state, paused: DL.Game.paused }));
    check(fs1.on && /Exit/.test(fs1.label) && !fs2.on && !/Exit/.test(fs2.label), 'fullscreen button enters, F leaves (' + JSON.stringify([fs1, fs2]) + ')');
    await page.setViewportSize({ width: 844, height: 390 });
    await page.evaluate(() => DL.debug.skipTo('results', {}));
    await sleep(900);
    let r = await page.evaluate(() => { const b = [...document.querySelectorAll('.results .btn')].find((x) => /FLY AGAIN/.test(x.textContent)).getBoundingClientRect(); return { top: b.top, bottom: b.bottom, h: innerHeight }; });
    check(r.bottom <= r.h && r.top >= 0, '844x390 results: FLY AGAIN on screen without scrolling ' + JSON.stringify(r));
    await snap(page, 'chromepos-results');
    await page.mouse.click(12, 200); // outside the card
    await sleep(300);
    r = await page.evaluate(() => DL.Game.state);
    check(r === 'gauge', 'click outside the results card = fly again (' + r + ')');
  },

  async settings(page) {
    // UX 4: comfort & accessibility settings (title + pause), saved; reduce flashes & shake, UI size, larger text
    await page.click('text=SETTINGS');
    await sleep(400);
    let r = await page.evaluate(() => ({ open: DL.UI.modalOpen(), rows: document.querySelectorAll('.settings .set-row').length, calm: DL.FX.calm() }));
    check(r.open && r.rows === 6 && r.calm === false, 'settings card from the title: 6 rows, calm off by default ' + JSON.stringify(r));
    // Graphics quality row drives DL.Render (settings.quality), not prefs()
    await page.click('.set-row:nth-child(6) .segbtn:nth-child(3)'); // LOW
    await sleep(150);
    r = await page.evaluate(() => ({ q: DL.Render.getQuality(), saved: DL.Storage.getSettings().quality, on: document.querySelector('.set-row:nth-child(6) .segbtn.on').textContent }));
    check(r.q === 'low' && r.saved === 'low' && r.on === 'LOW', 'settings Graphics quality LOW reaches DL.Render and is saved ' + JSON.stringify(r));
    await page.click('.set-row:nth-child(6) .segbtn:nth-child(1)'); // back to AUTO
    await sleep(150);
    await page.click('.set-row:nth-child(1) .segbtn:nth-child(2)'); // reduce flashes & shake ON
    await page.click('.set-row:nth-child(3) .segbtn:nth-child(2)'); // larger text ON
    await sleep(200);
    await snap(page, 'settings');
    r = await page.evaluate(() => {
      DL.FX.reset && DL.FX.reset();
      return { calm: DL.FX.calm(), cls: document.documentElement.className, saved: DL.Storage.getSettings().reduceMotion };
    });
    check(r.calm && /reduce-motion/.test(r.cls) && /big-text/.test(r.cls) && r.saved === true, 'reduce motion + larger text on and saved ' + JSON.stringify(r));
    // keyboard: focus is on the last clicked row (larger text); up x1 to UI size, right x2 -> XL; ESC closes
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
    await sleep(100);
    r = await page.evaluate(() => DL.Storage.prefs().uiScale);
    check(r === 1.3, 'arrow keys change UI size to XL (' + r + ')');
    await page.keyboard.press('Escape');
    await sleep(300);
    r = await page.evaluate(() => ({ open: DL.UI.modalOpen(), st: DL.Game.state, screen: DL.UI.current && DL.UI.current() }));
    check(!r.open && r.st === 'title', 'ESC closes settings back to the title ' + JSON.stringify(r));
    // in flight: a big HUD at XL, calm flashes / shake
    await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.3 }); DL.debug.clearObjects(); DL.debug.teleport({ x: 30000, y: 800, vx: 900, vy: 0 }); });
    await sleep(500);
    r = await page.evaluate(() => { DL.FX.shake(1); DL.FX.flash('#fff', 0.8); const st = DL.FX.stats ? DL.FX.stats() : {}; return { st }; });
    await snap(page, 'settings-xl-hud');
    // pause -> SETTINGS -> ESC goes back to the pause menu, still paused
    await page.keyboard.press('Escape');
    await sleep(300);
    await page.click('text=SETTINGS');
    await sleep(300);
    await page.keyboard.press('Escape');
    await sleep(300);
    r = await page.evaluate(() => ({ paused: DL.Game.paused, open: DL.UI.modalOpen(), pause: !!document.querySelector('.screen.pause') }));
    check(r.paused && !r.open && r.pause, 'pause -> settings -> ESC: back on the pause card, still paused ' + JSON.stringify(r));
    await page.keyboard.press('Escape');
    await page.evaluate(() => { DL.Storage.setPref('uiScale', 1); DL.Storage.setPref('bigText', false); DL.Storage.setPref('reduceMotion', false); });
  },

  async assist(page) {
    // UX 4: jump timing assist (settings, player runs only): WIDER = early presses held + PERFECT band x1.6, AUTO = jumps by itself
    const run = (o) => page.evaluate((o) => {
      const G = DL.Game, CFG = DL.CFG;
      DL.Storage.setPref('jumpAssist', o.mode);
      DL.Storage.set('jumps', 99); // past first-jump forgiveness
      DL.debug.startRun({ dog: 'maple', power: 0.86, player: o.player });
      if (o.at != null) { DL.debug.fastForward(15, () => G.world.ramp.cue && G.world.ramp.ttl < o.at); DL.Input.press('action'); }
      DL.debug.fastForward(15, () => G.state === 'flight');
      const w = G.world;
      return { q: w.stats.jumpQuality, auto: !!w.ramp.autoJump, doomed: !!w.player.doomed };
    }, o);
    let r = await run({ mode: 'auto', player: true });
    check(r.q === 'good' && r.auto && !r.doomed, 'AUTO: no press -> the dog jumps by itself (GOOD) ' + JSON.stringify(r));
    r = await run({ mode: 'auto', player: false });
    check(r.q === 'missed' && r.doomed, 'AUTO is off in debug / autopilot runs ' + JSON.stringify(r));
    r = await run({ mode: 'wide', player: true, at: 0.115 });
    check(r.q === 'perfect', 'WIDER: a press at ttl 0.115 is PERFECT (band x1.6) ' + JSON.stringify(r));
    r = await run({ mode: 'off', player: true, at: 0.115 });
    check(r.q === 'good', 'OFF: the same press is GOOD ' + JSON.stringify(r));
    r = await run({ mode: 'wide', player: true, at: 0.6 });
    check(r.q === 'good' && !r.doomed, 'WIDER: an early press is held, not fatal ' + JSON.stringify(r));
    await page.evaluate(() => { DL.Storage.setPref('jumpAssist', 'off'); DL.debug.skipTo('results', {}); });
    await sleep(500);
  },

  async gamepad(page) {
    // UX 4: Gamepad API: in menus A = action / d-pad moves, in a run any button flaps, Start pauses; off in settings
    await page.evaluate(() => {
      const pad = { index: 0, connected: true, buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })), axes: [0, 0, 0, 0] };
      window.__pad = pad;
      Object.defineProperty(navigator, 'getGamepads', { value: () => [pad], configurable: true });
    });
    const tap = async (i) => {
      await page.evaluate((i) => { window.__pad.buttons[i].pressed = true; }, i); await sleep(80);
      await page.evaluate((i) => { window.__pad.buttons[i].pressed = false; }, i); await sleep(80);
    };
    await tap(0); // A on the title: PLAY
    await sleep(500);
    let r = await page.evaluate(() => ({ st: DL.Game.state, mode: DL.UI.inputMode() }));
    check(r.st === 'select' && r.mode === 'pad', 'pad A on the title -> dog select, hints switch to pad ' + JSON.stringify(r));
    await tap(0); // launch
    await sleep(300);
    r = await page.evaluate(() => DL.Game.state);
    check(r === 'gauge', 'pad A launches (' + r + ')');
    await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.3 }); DL.debug.clearObjects(); DL.debug.teleport({ x: 30000, y: 800, vx: 900, vy: 0 }); });
    await sleep(200);
    const f0 = await page.evaluate(() => DL.Game.world.stats.flaps);
    await tap(3); // Y flaps too
    await sleep(100);
    const f1 = await page.evaluate(() => DL.Game.world.stats.flaps);
    check(f1 === f0 + 1, 'any pad button flaps in flight (' + f0 + ' -> ' + f1 + ')');
    await tap(9); // Start = pause
    await sleep(200);
    r = await page.evaluate(() => DL.Game.paused);
    check(r === true, 'Start pauses');
    await snap(page, 'gamepad-pause');
    await tap(9);
    await sleep(200);
    await page.evaluate(() => DL.Storage.setPref('gamepad', false));
    await tap(3);
    await sleep(100);
    const f2 = await page.evaluate(() => DL.Game.world.stats.flaps);
    check(!(await page.evaluate(() => DL.Game.paused)) && f2 === f1, 'gamepad OFF in settings: pad ignored (' + f1 + ' -> ' + f2 + ')');
    await page.evaluate(() => DL.Storage.setPref('gamepad', true));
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

  async ghost(page) {
    // easter egg: ghost of an angel dog above the clouds; touching it = huge spirit boost + angel wings
    await page.evaluate(() => { window.__gd = []; DL.events.on('ghostDog', (e) => window.__gd.push(e.phase)); });
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 70000, y: 5200, vx: 1300, vy: 0 }); D.clearObjects(); D.setPlayer({ stamina: 100 }); DL.Objects.spawnGhostDog(); });
    await sleep(900);
    await page.evaluate(() => DL.debug.setTimeScale(0.0001)); await sleep(250);
    await snap(page, 'ghost-spot');
    const g0 = await page.evaluate(() => { const o = DL.Game.world.objects.find((q) => q.type === 'ghostDog'); const v = DL.Game.view; return o && { onScreen: v.sx(o.x) < v.w + 50, dx: Math.round(o.x - DL.Game.world.player.x) }; });
    await page.evaluate(() => DL.debug.setTimeScale(1));
    const before = await page.evaluate(() => ({ vx: DL.Game.world.player.vx, vy: DL.Game.world.player.vy }));
    await waitFor(page, () => window.__gd.includes('bless'), 8000);
    await sleep(900);
    await snap(page, 'ghost-bless');
    const after = await page.evaluate(() => { const p = DL.Game.world.player; return { vx: p.vx, vy: p.vy, wings: p.wings, spirit: !!p.spirit }; });
    check(g0 && g0.dx > 0, 'ghost dog spawns ahead of the dog (' + JSON.stringify(g0) + ')');
    check(after.vx > before.vx + 1200 && after.wings > 0, 'angel boost: vx ' + Math.round(before.vx) + ' -> ' + Math.round(after.vx) + ', vy ' + Math.round(after.vy) + ', wings ' + (after.wings || 0).toFixed(1));
    console.log('   ghost events:', (await page.evaluate(() => window.__gd)).join(' '));
  },

  async visitors(page) {
    // rare Falkbuilt delivery truck on the highway (cosmetic + honk) and the Alberta bear that kicks you to space
    await page.evaluate(() => { window.__vz = []; ['truck', 'bearKick'].forEach((n) => DL.events.on(n, (e) => window.__vz.push(n + (e && e.phase ? ':' + e.phase : '')))); });
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 80000, y: 420, vx: 1100, vy: 0 }); D.clearObjects(); D.setPlayer({ stamina: 100 }); DL.Objects.spawnTruck(); });
    // hold the dog in a level glide until the truck has rolled into view and honked
    await page.evaluate(() => new Promise((res) => { const t0 = performance.now(); (function f() { const p = DL.Game.world.player; DL.debug.teleport({ x: p.x, y: 420, vx: 1100, vy: 0 }); if (window.__vz.includes('truck:honk') && !f.done) { f.done = performance.now(); } if ((f.done && performance.now() - f.done > 600) || performance.now() - t0 > 9000) res(); else requestAnimationFrame(f); })(); }));
    check(await page.evaluate(() => window.__vz.includes('truck:honk')), 'Falkbuilt truck rolls into view and honks');
    await page.evaluate(() => DL.debug.setTimeScale(0.0001)); await sleep(250);
    await snap(page, 'truck');
    await page.evaluate(() => DL.debug.setTimeScale(1));
    // bear: approach low, it gets ready; come down onto it -> BEAR KICK -> space
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 90000, y: 700, vx: 800, vy: -150 }); D.clearObjects(); D.setPlayer({ stamina: 0, slip: null, wings: 0 }); DL.Objects.spawnBear(DL.Game.world, 90900); });
    await sleep(500);
    await page.evaluate(() => DL.debug.setTimeScale(0.0001)); await sleep(250);
    await snap(page, 'bear-ready');
    await page.evaluate(() => DL.debug.setTimeScale(1));
    await waitFor(page, () => window.__vz.includes('bearKick'), 6000);
    await sleep(250);
    await snap(page, 'bear-kick');
    await waitFor(page, () => DL.Game.world.player.y >= DL.CFG.SPACE_Y, 15000);
    const by = await page.evaluate(() => ({ y: DL.Game.world.player.y, space: DL.CFG.SPACE_Y }));
    check(by.y >= by.space, 'bear kick reaches space (y=' + Math.round(by.y) + ')');
    console.log('   visitor events:', (await page.evaluate(() => window.__vz)).join(' '));
  },

  async biomes(page) {
    // per-biome content mix (TUNE.biome): hay bales (ranch), springy pine tops + moose (forest),
    // ridge updraft + bighorn ram (mountains), and the generated mix per biome
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, O = DL.Objects, U = DL.U, out = { ev: [] };
      ['propBounce', 'bearKick', 'pickup'].forEach((n) => DL.events.on(n, (e) => out.ev.push(n + ':' + (e.kind || e.type || ''))));
      const at = (km, y, vx, vy, type, dx, opts) => {
        D.teleport({ x: U.fromKm(km), y, vx, vy }); D.clearObjects();
        D.setPlayer({ stamina: 100, slip: null, wings: 0, boost: null, cold: 0, frozen: 0, launch: null });
        return O.spawn(G.world, type, U.fromKm(km) + dx, 0, opts);
      };
      const P = () => G.world.player;
      out.biomes = [10, 22, 40, 70, 100].map((k) => U.biome(k)).join();
      let o = at(40, 260, 900, -500, 'hay', 250, { n: 2 });
      D.fastForward(2, () => o.used); out.hay = { used: o.used, vy: Math.round(P().vy) };
      o = at(40, 0, 700, 0, 'hay', 300, { n: 2 }); D.setPlayer({ onGround: true, mode: 'slide' });
      D.fastForward(2, () => o.used); out.haySlide = { used: o.used, vy: Math.round(P().vy) };
      o = at(70, 650, 900, -300, 'pine', 220);
      D.fastForward(2, () => o.used); out.pine = { used: o.used, vy: Math.round(P().vy) };
      o = at(70, 200, 900, 0, 'pine', 300); D.fastForward(0.6, () => o.used); out.pineLow = o.used;
      o = at(70, 250, 800, -200, 'reindeer', 150, { variant: 'moose' }); D.fastForward(2, () => o.used); out.moose = { used: o.used, vy: Math.round(P().vy) };
      o = at(100, 300, 800, -200, 'bear', 300, { variant: 'ram' }); D.fastForward(3, () => o.used); out.ram = { used: o.used, launch: !!P().launch };
      o = at(100, 1000, 900, 0, 'chinook', 300, { variant: 'ridge' }); o.y = 1000; D.fastForward(0.6, () => P().updraft); out.ridge = P().updraft;
      // the generated mix: lay out ground cells of each biome for a few seeds and count what appeared
      const mix = {};
      for (let s = 0; s < 6; s++) {
        D.startRun({ dog: 'maple', seed: 500 + s }); const w = G.world; w.objects = []; w.genCells = {};
        for (let i = 2; i < 100; i++) O._genCell(w, i, 0);
        w.objects.forEach((ob) => { const b = U.biome(U.toKm(ob.x)), k = ob.type + (ob.variant === 'moose' || ob.variant === 'ridge' ? ':' + ob.variant : ''); (mix[b] = mix[b] || {})[k] = (mix[b][k] || 0) + 1; });
      }
      out.mix = mix;
      return out;
    });
    console.log('   biomes:', JSON.stringify(r));
    check(r.biomes === 'city,cop,ranch,forest,mountain', 'U.biome along the route (' + r.biomes + ')');
    check(r.hay.used && r.hay.vy > 1000, 'landing on hay bales bounces the dog up (' + JSON.stringify(r.hay) + ')');
    check(r.haySlide.used && r.haySlide.vy > 800, 'sliding into hay bales hops the dog up (' + JSON.stringify(r.haySlide) + ')');
    check(r.pine.used && r.pine.vy > 1000 && !r.pineLow, 'springy pine top bounces, its trunk does not (' + JSON.stringify(r.pine) + ' low ' + r.pineLow + ')');
    check(r.moose.used && r.moose.vy > 1200 && r.ev.includes('pickup:moose'), 'moose kick (' + JSON.stringify(r.moose) + ')');
    check(r.ram.used && r.ram.launch && r.ev.includes('bearKick:ram'), 'bighorn ram kick launches like the bear (' + JSON.stringify(r.ram) + ')');
    check(r.ridge === 1, 'ridge updraft lifts');
    const m = r.mix;
    check((m.ranch || {}).hay > 0 && !(m.forest || {}).hay && !(m.mountain || {}).hay, 'hay bales only on the ranch');
    check((m.forest || {})['reindeer:moose'] > 0 && !(m.forest || {}).reindeer, 'moose instead of reindeer in the forest');
    check((m.forest || {}).pine > 0 && (m.mountain || {})['chinook:ridge'] > 0 && !(m.mountain || {}).avalanche, 'pines in the forest, ridge lift (no avalanches) in the mountains');
    await page.evaluate(() => { const D = DL.debug, U = DL.U; D.teleport({ x: U.fromKm(70), y: 380, vx: 1200, vy: 0 }); D.clearObjects(); ['pine', 'reindeer'].forEach((t, k) => DL.Objects.spawn(DL.Game.world, t, U.fromKm(70) + 300 + k * 600, 0, t === 'reindeer' ? { variant: 'moose' } : null)); D.setTimeScale(0.0001); });
    await sleep(250);
    await snap(page, 'biomes-forest');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async towns(page) {
    // towns as arrival set pieces (TUNE.towns): COP ski jump, Ghost Lake skating, Banff gondola, Lake Louise ice castle
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, O = DL.Objects, U = DL.U, T = O.TUNE, out = { ev: [] };
      DL.events.on('townHook', (e) => out.ev.push(e.kind));
      DL.events.on('tow', (e) => out.ev.push('tow:' + e.kind + ':' + e.phase));
      const town = (type) => T.towns.find((t) => t.type === type);
      const at = (type, dx, y, vx, vy) => {
        const tw = town(type), X = U.fromKm(tw.km);
        D.teleport({ x: X + dx, y, vx, vy }); D.clearObjects();
        D.setPlayer({ stamina: 0, slip: null, wings: 0, boost: null, cold: 0, frozen: 0, launch: null, onGround: false });
        return O.spawn(G.world, type, X, 0, Object.assign({ town: tw.name }, tw.opts || {}));
      };
      const P = () => G.world.player;
      // ski jump: come down onto the in-run, ride it, get thrown off the lip
      let o = at('skijump', -620, 760, 900, -500);
      D.fastForward(3, () => o.used); out.ski = { used: !!o.used, vx: Math.round(P().vx), vy: Math.round(P().vy), y: Math.round(P().y) };
      // ...but sliding along the snow under it does nothing
      o = at('skijump', -900, 0, 900, 0); D.setPlayer({ onGround: true, mode: 'slide' }); D.fastForward(1.2, () => o.ride); out.skiUnder = !!(o.ride || o.used);
      // Ghost Lake: sliding on the ice speeds the dog up
      o = at('lake', -o.w / 2 + 200, 0, 700, 0); D.setPlayer({ onGround: true, mode: 'slide' });
      D.fastForward(1.5, () => false); out.lake = { vx: Math.round(P().vx), onGround: P().onGround };
      // Banff gondola: fly into a cabin's path, ride to the summit, get thrown off the top
      o = at('gondola', 0, 0, 0, 0);
      { const GD = T.gondola, ax = 110, ay = 210, bx = GD.len - 120, by = GD.top + 120, s = 0.3; D.teleport({ x: o.x + ax + (bx - ax) * s - 20, y: ay + (by - ay) * s - 110, vx: 900, vy: 0 }); }
      D.fastForward(0.2, () => P().tow); out.gTow = P().tow && P().tow.kind;
      D.fastForward(6, () => !P().tow); out.gond = { used: !!o.used, y: Math.round(P().y), vx: Math.round(P().vx), vy: Math.round(P().vy) };
      // Lake Louise ice castle: land on the roof -> bounce, up to n times
      o = at('icecastle', -100, 600, 700, -600);
      D.fastForward(2, () => o.n > 0); out.castle = { n: o.n, vy: Math.round(P().vy) };
      // town stretches are kept clear of holes / trampolines / ground pieces
      let bad = 0;
      for (let s = 0; s < 6; s++) {
        D.startRun({ dog: 'maple', seed: 900 + s }); const w = G.world; w.objects = []; w.genCells = {};
        T.towns.forEach((t) => { const i = Math.floor(U.fromKm(t.km) / 2400); for (let k = i - 2; k <= i + 3; k++) O._genCell(w, k, 0); });
        w.objects.forEach((ob) => { if (/^(hole|trampoline|hay|pine|reindeer)$/.test(ob.type) && O._inTown(ob.x, 0)) bad++; });
        out.placed = T.towns.every((t) => w.objects.some((ob) => ob.type === t.type && Math.abs(ob.x - U.fromKm(t.km)) < 1));
      }
      out.bad = bad;
      return out;
    });
    console.log('   towns:', JSON.stringify(r));
    check(r.ski.used && r.ski.vy > 1200 && r.ski.vx >= 1600 && r.ev.includes('skijump'), 'COP ski jump: land on the in-run, ride it, launch off the lip (' + JSON.stringify(r.ski) + ')');
    check(!r.skiUnder, 'sliding under the ski jump does nothing');
    check(r.lake.vx > 1100 && r.ev.includes('skate'), 'Ghost Lake: sliding on the ice skates the dog faster (' + JSON.stringify(r.lake) + ')');
    check(r.gTow === 'gondola' && r.gond.used && r.gond.y > 1300 && r.ev.includes('tow:gondola:end'), 'Banff gondola: ride a cabin to the summit (' + JSON.stringify(r.gond) + ')');
    check(r.castle.n === 1 && r.castle.vy > 1800 && r.ev.includes('castle'), 'Lake Louise ice castle roof bounces (' + JSON.stringify(r.castle) + ')');
    check(r.placed && r.bad === 0, 'every town set piece is laid out by its ground cell, with no holes / pads in its stretch (' + r.bad + ')');
    for (const [type, dx, y] of [['skijump', -500, 700], ['lake', 0, 260], ['gondola', 1700, 1100], ['icecastle', -200, 420]]) {
      await page.evaluate(([type, dx, y]) => { const D = DL.debug, U = DL.U, O = DL.Objects, tw = O.TUNE.towns.find((t) => t.type === type), X = U.fromKm(tw.km); D.teleport({ x: X + dx, y, vx: 1100, vy: 0 }); D.clearObjects(); if (type === 'icecastle') O.spawn(DL.Game.world, 'lake', X, 0, Object.assign({}, O.TUNE.towns.find((t) => t.variant === 'louise' || (t.opts && t.opts.variant === 'louise')).opts)); O.spawn(DL.Game.world, type, X, 0, Object.assign({ town: tw.name }, tw.opts || {})); D.setTimeScale(0.0001); }, [type, dx, y]);
      await sleep(250);
      await snap(page, 'town-' + type);
      await page.evaluate(() => DL.debug.setTimeScale(1));
    }
  },

  async spacelevels(page) {
    // space altitude levels: the Canadarm station (ORBIT), debris above it, MOON SHOT + cap
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, O = DL.Objects, U = DL.U, C = DL.CFG, out = { ev: [] };
      ['station', 'milestone'].forEach((n) => DL.events.on(n, (e) => out.ev.push(n + ':' + (e.phase || e.id || ''))));
      DL.events.on('tow', (e) => out.ev.push('tow:' + e.kind + ':' + e.phase));
      const P = () => G.world.player;
      D.startRun({ dog: 'maple', seed: 31 });
      // station: climb past ORBIT - armAt on the no-input path -> the arm catches the dog, refills the tank, throws it
      D.teleport({ x: 120000, y: C.ORBIT_Y - 700, vx: 1300, vy: 260 }); D.clearObjects(true); G.world.stationZ = null; D.setPlayer({ oxygen: 0.2 });
      D.fastForward(0.2, () => G.world.objects.some((ob) => ob.type === 'station'));
      const st = G.world.objects.find((ob) => ob.type === 'station');
      D.fastForward(5, () => P().tow && P().tow.kind === 'canadarm'); out.caught = !!(P().tow && P().tow.kind === 'canadarm'); out.oxyCaught = +P().oxygen.toFixed(2);
      const vx0 = P().vx; D.fastForward(3, () => !P().tow); out.thrown = { dvx: Math.round(P().vx - vx0), oxygen: +P().oxygen.toFixed(2), spawned: !!st };
      // the generated mix: debris only above ORBIT
      const mix = { debrisLow: 0, debrisHigh: 0 };
      for (let s = 0; s < 4; s++) {
        D.startRun({ dog: 'maple', seed: 600 + s }); const w = G.world; w.objects = [];
        for (let i = 30; i < 50; i++) for (let b = 4; b <= 10; b++) O._genCell(w, i, b);
        w.objects.forEach((ob) => { const hi = ob.y >= C.ORBIT_Y; if (ob.debris) mix[hi ? 'debrisHigh' : 'debrisLow']++; });
      }
      out.mix = mix;
      // MOON SHOT + the hard cap
      D.startRun({ dog: 'maple', seed: 32 });
      D.teleport({ x: 150000, y: 29000, vx: 1300, vy: 4000 }); D.clearObjects();
      let maxY = 0; for (let k = 0; k < 360; k++) { D.fastForward(1 / 120, () => false); maxY = Math.max(maxY, P().y); D.setPlayer({ vy: Math.max(P().vy, 4000) }); }
      out.moon = { maxY: Math.round(maxY), cap: C.ALT_CAP, alt: U.fmtAlt(30000), above: U.fmtAlt(40000), orbit: U.fmtAlt(C.ORBIT_Y) };
      return out;
    });
    console.log('   space levels:', JSON.stringify(r));
    check(r.thrown.spawned && r.caught && r.oxyCaught === 1 && r.thrown.dvx > 800 && r.ev.includes('station:catch') && r.ev.includes('tow:canadarm:end'), 'Canadarm station catches the dog at ORBIT, refills its air and throws it forward (' + JSON.stringify(r.thrown) + ')');
    check(r.mix.debrisHigh > 0 && !r.mix.debrisLow, 'debris above ORBIT only (' + JSON.stringify(r.mix) + ')');
    check(r.ev.includes('milestone:moon') && r.moon.maxY <= r.moon.cap && r.moon.maxY > r.moon.cap - 200, 'MOON SHOT milestone, hard altitude cap (' + JSON.stringify(r.moon) + ')');
    check(r.moon.alt === '384,400 km' && r.moon.above === '384,400 km' && r.moon.orbit === '400 km', 'altimeter: MOON SHOT reads 384,400 km and stops counting there');
    await page.evaluate(() => { const D = DL.debug, G = DL.Game, C = DL.CFG; D.teleport({ x: 130000, y: C.ORBIT_Y - 400, vx: 1300, vy: 120 }); D.clearObjects(true); G.world.stationZ = null; });
    await waitFor(page, () => DL.Game.world.player.tow && DL.Game.world.player.tow.kind === 'canadarm', 6000);
    await sleep(300);
    await page.evaluate(() => DL.debug.setTimeScale(0.0001)); await sleep(250);
    await snap(page, 'station');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async santa(page) {
    // Santa hat on the sled ride; it flies off at takeoff and lands on the roof / snow
    await page.evaluate(() => { DL.debug.startRun({ dog: 'maple', power: 0.86, jumpQuality: 'perfect' }); DL.debug.fastForward(15, () => DL.Game.world.ramp.cue); DL.debug.setTimeScale(0.0001); });
    await sleep(250);
    await snap(page, 'santa-ramp');
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game; D.setTimeScale(1);
      const before = !!G.world.santaHat;
      D.fastForward(15, () => G.state === 'flight');
      const h0 = G.world.santaHat && { ...G.world.santaHat };
      D.fastForward(6, () => G.world.santaHat && G.world.santaHat.landed);
      const h = G.world.santaHat;
      return { before, off: !!h0, landed: h && h.landed, y: h && Math.round(h.y), x: h && Math.round(h.x) };
    });
    check(!r.before && r.off && r.landed && (r.y === 8 || r.y === 428), 'Santa hat stays on until the jump, then falls off and lands (' + JSON.stringify(r) + ')');
    await page.evaluate(() => { DL.debug.startRun({ dog: 'bruno', power: 0.86, jumpQuality: 'perfect' }); DL.debug.fastForward(15, () => DL.Game.state === 'flight'); DL.debug.fastForward(0.25, () => false); DL.debug.setTimeScale(0.0001); });
    await sleep(250);
    await snap(page, 'santa-off');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async wildlife(page) {
    // decoration wildlife (bison on the ranchland, moose in the foothill forest, bighorn sheep in the mountains)
    const wl = await page.evaluate(() => {
      const S = DL.Scenery, n = (a, b, k) => S._wildlife(a, b).filter((o) => o.kind === k).length;
      return { bisonRanch: n(25, 60, 'bison'), bisonCity: n(0, 20, 'bison'), moose: n(60, 84, 'moose'), bighorn: n(84, 160, 'bighorn'), mooseMtn: n(90, 160, 'moose'),
        first: { bison: S._wildlife(25, 60).find((o) => o.kind === 'bison'), moose: S._wildlife(60, 84).find((o) => o.kind === 'moose'), bighorn: S._wildlife(84, 160).find((o) => o.kind === 'bighorn') } };
    });
    console.log('   wildlife:', JSON.stringify({ bison: wl.bisonRanch, moose: wl.moose, bighorn: wl.bighorn }));
    check(wl.bisonRanch >= 4 && wl.moose >= 4 && wl.bighorn >= 6, 'bison, moose and bighorn sheep appear in their biomes');
    check(wl.bisonCity === 0 && wl.mooseMtn === 0, 'animals stay in their own biome');
    for (const k of ['bison', 'moose', 'bighorn']) {
      await page.evaluate((x) => { const D = DL.debug; D.startRun({ dog: 'maple', seed: 5, power: 0.86, jumpQuality: 'perfect' }); D.fastForward(8, () => DL.Game.state === 'flight'); D.teleport({ x: x - 420, y: 260, vx: 300, vy: 0 }); D.clearObjects(); D.fastForward(0.3, () => false); D.setTimeScale(0.0001); }, wl.first[k].x);
      await sleep(250);
      await snap(page, 'wildlife-' + k);
      await page.evaluate(() => DL.debug.setTimeScale(1));
    }
  },

  async sats(page) {
    // space traffic: satellites + satellite trains to dodge. Deterministic: stepped in-page, gravity-aware placement.
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, C = DL.CFG, ev = [], out = {};
      const h = DL.events.on('sat', (e) => ev.push(e.phase + ':' + e.kind));
      D.startRun({ dog: 'maple', seed: 9, power: 0.86, jumpQuality: 'good' }); D.fastForward(15, () => G.state === 'flight');
      const fly = (s) => { for (let i = 0; i < s * 120 && G.state === 'flight'; i++) G.step(C.STEP); };
      // where will the dog be dx ahead?
      const ahead = (dx) => { const p = G.world.player, g = C.GRAVITY * G.gravityScale(p.y) * G.world.dog.stats.weight, t = dx / p.vx; return [p.x + dx, p.y + p.vy * t - 0.5 * g * t * t]; };
      const reset = (x) => { D.clearObjects(); D.teleport({ x, y: 11000, vx: 2500, vy: 0 }); D.setPlayer({ stamina: 10, tumble: 0, boost: null, slip: null, spirit: null, launch: null }); G.world.satCd = 0; ev.length = 0; };
      reset(200000); let A = ahead(900);
      D.spawn('satellite', A[0], A[1], { ang: 0.2, spin: 0, vx: 0 });
      fly(0.8); const p = G.world.player;
      out.hit = { ev: ev.join(' '), vx: Math.round(p.vx), hits: G.world.stats.satHits, knocked: G.world.objects.some((o) => o.type === 'satellite' && o.phase === 'knocked') };
      reset(300000); A = ahead(900); const st0 = G.world.player.stamina;
      D.spawn('satellite', A[0], A[1] - 165, { ang: 0, spin: 0, vx: 0 });
      fly(0.8); out.near = { ev: ev.join(' '), gain: G.world.player.stamina - st0 };
      // invulnerable while riding the angel-dog boost
      reset(500000); A = ahead(900); D.setPlayer({ spirit: { t: 3, ax: 0, ay: 0 } });
      D.spawn('satellite', A[0], A[1], { ang: 0, spin: 0, vx: 0 });
      fly(0.5); out.spirit = ev.filter((e) => e.startsWith('hit')).length;
      // they actually get generated in space cells
      const w = G.world; D.clearObjects(true); w.noSpawn = false;
      for (let i = 100; i < 160; i++) for (let bb = 4; bb < 6; bb++) DL.Objects._genCell(w, i, bb);
      out.gen = { sat: w.objects.filter((o) => o.type === 'satellite').length, other: w.objects.filter((o) => !['present', 'rocket', 'satellite'].includes(o.type)).map((o) => o.type) };
      DL.events.off('sat', h);
      return out;
    });
    check(/hit:satellite/.test(r.hit.ev) && r.hit.vx < 2000 && r.hit.hits === 1 && r.hit.knocked, 'flying into a satellite = CLANK, slowed, satellite knocked away (' + JSON.stringify(r.hit) + ')');
    check(/near:satellite/.test(r.near.ev) && !/hit/.test(r.near.ev) && r.near.gain >= 3, 'skimming past a satellite = CLOSE CALL + stamina (' + JSON.stringify(r.near) + ')');
    check(r.spirit === 0, 'angel boost passes through satellites');
    check(r.gen.sat >= 5 && r.gen.sat <= 30 && !r.gen.other.length, 'satellites (rare: ~12 % of space cells, no satellite trains) spawn in space (' + JSON.stringify(r.gen) + ')');
    // visual
    await page.evaluate(() => {
      const D = DL.debug, G = DL.Game; D.clearObjects(); D.teleport({ x: 600000, y: 11500, vx: 2200, vy: 0 }); D.setPlayer({ stamina: 50, tumble: 0 });
      const p = G.world.player;
      D.spawn('satellite', p.x + 1300, p.y - 60, { ang: 0.3, spin: 0, vx: 0, v: 0 });
      for (let i = 0; i < 30; i++) G.step(DL.CFG.STEP);
      D.setTimeScale(0.0001);
    });
    await sleep(300);
    await snap(page, 'satellites');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async music(page) {
    // background track: Ride of the Valkyries (2022, Philip Milman, CC BY 3.0) during a run only, synth tune on menus/results
    const A = () => page.evaluate(() => DL.Audio._state().bgm);
    await page.keyboard.press('Space'); await sleep(600);
    let b = await A();
    check(b && !b.playing, 'track loaded but silent on the menus (' + JSON.stringify(b) + ')');
    await page.evaluate(() => DL.debug.startRun({ dog: 'maple', power: 0.9, jumpQuality: 'perfect', autopilot: true, seed: 7 }));
    await sleep(2500);
    b = await A();
    check(b.playing && b.vol > 0.3 && b.t > 0.5, 'Valkyries playing during the run (' + JSON.stringify(b) + ')');
    await page.keyboard.press('KeyM'); await sleep(900);
    b = await A();
    check(!b.playing, 'M mutes the track');
    await page.keyboard.press('KeyM'); await sleep(1200);
    b = await A();
    check(b.playing, 'unmute resumes the track');
    await page.evaluate(() => DL.debug.forceEnd()); await page.waitForFunction(() => DL.Game.state === 'results', null, { timeout: 8000 }); await sleep(900);
    b = await A();
    check(!b.playing, 'track fades out on the results card');
  },

  async pause(page) {
    await page.evaluate(() => DL.debug.skipTo('flight', { t: 0.5 }));
    await page.keyboard.press('Escape');
    await sleep(300);
    const s = await snapshot(page);
    check(s.paused, 'paused');
    await snap(page, 'pause');
    // paused: the frozen scene is redrawn ~2x a second, not every frame (the card's blur sits on a still image), and
    // auto quality doesn't adapt (an iPhone stepped all the way down under the pause card and never came back)
    const pz = await page.evaluate(async () => {
      let n = 0; const h = DL.UI.drawHUD; DL.UI.drawHUD = function () { n++; return h.apply(this, arguments); };
      await new Promise((r) => setTimeout(r, 1200));
      const drawn = n;
      const R = DL.Render, lv = R.level, t = performance.now() / 1000 + 100;
      for (let i = 0; i < 20; i++) R._adapt(20, t + i * 0.5); // 10 s of 20 fps while paused
      const pausedLevel = R.level;
      DL.UI.drawHUD = h;
      return { drawn, lv, pausedLevel, levels: R.levels.length };
    });
    check(pz.drawn <= 4, 'paused: scene redrawn ~2x a second, got ' + pz.drawn + ' frames in 1.2 s');
    check(pz.pausedLevel === pz.lv, 'paused: auto quality holds its level under low fps ' + JSON.stringify(pz));
    await page.keyboard.press('Escape');
    await sleep(100);
    check(!(await snapshot(page)).paused, 'unpaused');
    const up = await page.evaluate(async () => {
      let n = 0; const h = DL.UI.drawHUD; DL.UI.drawHUD = function () { n++; return h.apply(this, arguments); };
      await new Promise((r) => setTimeout(r, 1200));
      DL.UI.drawHUD = h;
      const R = DL.Render, lv = R.level, t = performance.now() / 1000 + 200;
      for (let i = 0; i < 4; i++) R._adapt(20, t + i * 0.5); // in play, low fps still steps down
      const r = { drawn: n, lv, after: R.level, levels: R.levels.length };
      R.setQuality('auto', true);
      return r;
    });
    check(up.drawn > Math.max(6, pz.drawn * 2), 'unpaused: every frame drawn again (' + up.drawn + ' in 1.2 s, paused ' + pz.drawn + ')');
    check(up.levels < 2 || up.after > up.lv, 'in play, low fps still steps quality down ' + JSON.stringify(up));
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
    // no firework pickups any more: a legacy {variant:'firework'} spawn is a plain ROCKET (and no world rocket is a firework)
    await trial('legacy firework -> rocket', new Function(base(26000, 900, 900, 0) + "DL.debug.spawn('rocket', 26250, 900, { variant: 'firework' });"), () => DL.Game.world.player.boost && DL.Game.world.player.boost.kind === 'rocket');
    await sleep(350);
    await snap(page, 'rocket-legacy');
    check(!(await page.evaluate(() => window.__pk.some((k) => /firework/.test(k)))), 'no firework pickups');
    const fwWorld = await page.evaluate(() => { const w = DL.Game.world, sc = w.simCams; w.simCams = null; for (let i = 2; i < 30; i++) for (let b = 0; b < 4; b++) DL.Objects._genCell(w, i, b); w.simCams = sc; const n = w.objects.filter((o) => o.type === 'rocket' && o.variant !== 'rocket').length; DL.debug.clearObjects(); return n; });
    check(fwWorld === 0, 'generated rockets are all ROCKETs (' + fwWorld + ' fireworks)');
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
    await trial('chinook updraft', new Function(base(46000, 500, 800, -100) + "DL.debug.spawn('chinook', 46300, 480);"), () => window.__pk.includes('updraft:enter'));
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
    // Falker mishap sub banner (OOPS, FALKER! / FALK-TASTROPHE! / ...) after a mishap (zap) - emitted exactly once, shown after the ZAP! banner clears
    await page.evaluate(() => { window.__fu = []; DL.events.on('falkedUp', (e) => window.__fu.push(e.reason)); DL.debug.teleport({ x: 60000, y: 2500, vx: 1500, vy: 0 }); DL.debug.clearObjects(); DL.debug.spawn('storm', 60500, 2500); });
    await waitFor(page, () => window.__fu.length > 0, 5000);
    await waitFor(page, () => DL.FX.layoutInfo().banners.some((b) => DL.FX.MISHAP_LINES.includes(b.text)), 4000);
    await sleep(200);
    await snap(page, 'falked');
    const fu = await page.evaluate(() => window.__fu);
    check(fu.length === 1 && fu[0] === 'zap', 'one falkedUp{zap} (' + fu.join(',') + ')');
  },

  async brand(page) {
    // game name everywhere user-visible = Falkbuilt Flight; FALK OFF THE ROOF! only as the missed-jump banner; nothing "falked up"
    const bad = /falked|falk off/i;
    check(/Falkbuilt Flight/.test(await page.title()), 'document title (' + await page.title() + ')');
    const t = await page.evaluate(() => document.querySelector('.logo').getAttribute('aria-label') + ' | ' + document.getElementById('ui').innerText);
    check(/Falkbuilt Flight/i.test(t) && !bad.test(t), 'title screen text clean');
    await page.evaluate(() => DL.debug.skipTo('flight', { dog: 'maple', t: 0.3 }));
    await sleep(300);
    await page.keyboard.press('Escape');
    await sleep(300);
    const pz = await page.evaluate(() => document.getElementById('ui').innerText);
    check(/Falkbuilt Flight/i.test(pz) && !bad.test(pz), 'pause card brand (' + pz.split('\n')[0] + ')');
    await page.keyboard.press('Escape');
    for (const kind of ['splat', 'kaboom', 'landed']) {
      await page.evaluate((k) => { DL.debug.skipTo('flight', { dog: 'maple', t: 0.3 }); DL.debug.forceEnd(k); }, kind);
      await waitState(page, 'results', 8000);
      await sleep(400);
      const rt = await page.evaluate(() => document.getElementById('ui').innerText);
      // the brand tag is hidden on narrow (phone) screens by design, so only require it on desktop
      check(!bad.test(rt) && (MOBILE || /FALKBUILT FLIGHT/i.test(rt)), 'results card clean + branded (' + kind + ')');
    }
    // every mishap line fits on screen, stays under the top HUD strip and is family-friendly
    const lines = await page.evaluate(() => DL.FX.MISHAP_LINES);
    check(lines.length === 4 && !lines.some((l) => bad.test(l)), 'mishap lines: ' + lines.join(' / '));
  },

  async srhooks(page) {
    // hooks for the rare space super-rocket + the oxygen popups (objects/game emit them; here they are emitted directly)
    await page.evaluate(() => {
      DL.debug.teleport({ x: 80000, y: DL.CFG.SPACE_Y + 1500, vx: 1500, vy: 0 }); DL.debug.clearObjects();
      window.__hold = setInterval(() => DL.debug.setPlayer({ y: DL.CFG.SPACE_Y + 1500, vy: 120, fallT: 0, heat: 0, stamina: 100 }), 30); // cruise in space (no meteor)
    });
    await sleep(2600); // let the SPACE milestone banner clear
    await page.evaluate(() => { const p = DL.Game.world.player; DL.events.emit('spaceRocket', { phase: 'spot', x: p.x + 1400, y: p.y + 200 }); });
    await waitFor(page, () => DL.FX.layoutInfo().banners.some((b) => b.text === 'SUPER ROCKET AHEAD!'), 3000);
    await sleep(900);
    await page.evaluate(() => DL.events.emit('spaceRocket', { phase: 'ride' }));
    await waitFor(page, () => DL.FX.layoutInfo().banners.some((b) => b.text === 'NEXT STOP: MARS!'), 3000);
    await sleep(500);
    const r = await page.evaluate(() => {
      const L = DL.FX.layoutInfo(), Z = DL.UI.hudZones().filter((z) => z.tag === 'top'), S = DL.screen;
      const bad = L.banners.filter((b) => !b.fading && (b.x0 < 0 || b.x1 > S.w || Z.some((z) => z.x1 > b.x0 && z.x0 < b.x1 && b.y0 < z.y1 - 1)));
      return { ride: DL.FX.spaceRocketRide(), shake: Math.hypot(DL.FX.shakeOffset().x, DL.FX.shakeOffset().y), bad: bad.map((b) => b.text), banners: L.banners.map((b) => b.text) };
    });
    await snap(page, 'srocket-ride');
    console.log('   banners:', r.banners.join(' | '), '| shake', r.shake.toFixed(2));
    check(r.ride, 'ride rumble active');
    check(!r.bad.length, 'banners clear of the top HUD strip (' + r.bad.join(',') + ')');
    await page.evaluate(() => DL.events.emit('spaceRocket', { phase: 'release' }));
    await sleep(200);
    check(!(await page.evaluate(() => DL.FX.spaceRocketRide())), 'ride rumble ends on release');
    await sleep(1600);
    await page.evaluate(() => DL.events.emit('oxygen', { phase: 'low' }));
    await sleep(350);
    const pops = await page.evaluate(() => DL.FX.layoutInfo().popups.map((p) => p.text));
    check(pops.includes('LOW OXYGEN!'), 'LOW OXYGEN! popup (' + pops.join(',') + ')');
    await snap(page, 'oxygen-low');
    // the oxygen popup follows the dog even at high space speed (no popup left far behind)
    await page.evaluate(() => DL.debug.setPlayer({ vx: 4500 }));
    await page.evaluate(() => DL.events.emit('oxygen', { phase: 'low' }));
    await sleep(900);
    const bd = await page.evaluate(() => { const v = DL.Game.view, b = DL.FX.layoutInfo().popups.find((p) => p.text === 'LOW OXYGEN!'); if (!b) return null; return Math.round(Math.hypot((b.x0 + b.x1) / 2 - v.sx(v.player.x), (b.y0 + b.y1) / 2 - v.sy(v.player.y))); });
    check(bd != null && bd < 260, 'LOW OXYGEN! stays by the dog at 4500 vx (' + bd + ' px)');
    await page.evaluate(() => clearInterval(window.__hold));
    const lv = await page.evaluate(() => DL.Audio._measure(['spaceRocketSpot', 'spaceRocketRide', 'meteorWarn', 'rocket'], 2.5));
    console.log('   audio levels:', lv.map((x) => x.name + ' peak ' + x.peak + ' rms ' + x.rms).join(' | '));
    check(lv.length === 4 && lv.every((x) => x.peak > 0.02 && x.peak < 1.0), 'new SFX render audibly without clipping');
  },

  async signpost(page) {
    // approach Banff; the sign and banner must appear
    await page.evaluate(() => { DL.debug.teleport({ x: DL.U.fromKm(114.2), y: 500, vx: 1400, vy: 150 }); DL.debug.clearObjects(); DL.debug.setPlayer({ stamina: 100 }); });
    await waitFor(page, () => DL.Game.world.flags.signposts['Banff'], 4000);
    await sleep(350);
    await snap(page, 'signpost');
    const s = await snapshot(page);
    check(!s.flags.signposts.includes('Lake Louise'), 'future signposts not triggered');
  },

  async pacing(page) {
    // past Banff: signposts at real straight-line km, late biomes, terrain that keeps changing, and a guaranteed
    // prize ring on the dog's path at every signpost past Banff
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, U = DL.U, S = DL.Scenery, out = {};
      out.posts = DL.CFG.SIGNPOSTS.filter((s) => s.km > 115).map((s) => s.km).join();
      out.biomes = [150, 300, 600, 700].map((k) => U.biome(k)).join();
      const t = (k) => S._terrain(k);
      out.terrain = { banff: +t(120).prox.toFixed(2), kam: +t(448).prox.toFixed(2), hope: +t(561).prox.toFixed(2), sea: +t(700).sea.toFixed(2) };
      const ev = []; DL.events.on('signRing', (e) => ev.push(e));
      D.startRun({ dog: 'maple', seed: 77 });
      D.teleport({ x: U.fromKm(139.4), y: 700, vx: 1300, vy: 100 }); D.clearObjects(true);
      G.world.signRings = {};   // (clearObjects' look-ahead pass already placed + wiped it)
      D.setPlayer({ stamina: 0 });
      const g0 = G.world.stats.presents;
      D.fastForward(1.5, () => ev.length > 0);
      const ring = ev[0], objs = ring ? G.world.objects.filter((o) => Math.hypot(o.x - ring.x, o.y - ring.y) < 260) : [];
      out.ring = ring && { name: ring.name, dx: Math.round(ring.x - U.fromKm(141)), gifts: objs.filter((o) => o.type === 'present').length, gold: objs.some((o) => o.golden), rocket: objs.some((o) => o.type === 'rocket') };
      D.fastForward(6, () => G.world.player.x > (ring ? ring.x + 400 : 0));
      out.got = G.world.stats.presents - g0;
      out.ev = ev.map((e) => e.name).join();
      return out;
    });
    console.log('   pacing:', JSON.stringify(r));
    check(r.posts === '141,163,171,183,213,251,297,374,448,491,561,632,679', 'signposts past Banff at real km (' + r.posts + ')');
    check(r.biomes === 'mountain,valley,rainforest,ocean', 'late biomes (' + r.biomes + ')');
    check(r.terrain.kam < r.terrain.banff - 0.3 && r.terrain.hope > r.terrain.kam && r.terrain.sea > 0.9, 'terrain keeps changing past Banff (' + JSON.stringify(r.terrain) + ')');
    check(r.ring && r.ring.name === 'Castle Mountain' && r.ring.gifts === 8 && r.ring.gold && r.ring.rocket && r.ring.dx >= 0, 'prize ring at the Castle Mountain signpost (' + JSON.stringify(r.ring) + ')');
    check(r.got >= 1, 'the prize ring sits on the no-input path (' + r.got + ' gifts flying through)');
    await page.evaluate(() => { const D = DL.debug, U = DL.U; D.teleport({ x: U.fromKm(170.4), y: 500, vx: 1300, vy: 60 }); D.clearObjects(true); D.setPlayer({ stamina: 100 }); });
    await waitFor(page, () => DL.Game.world.flags.signposts['British Columbia'], 6000);
    await sleep(150);
    await page.evaluate(() => DL.debug.setTimeScale(0.0001)); await sleep(250);
    await snap(page, 'pacing-bc');
    await page.evaluate(() => DL.debug.setTimeScale(1));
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
    await page.evaluate(() => { DL.debug.teleport({ x: 63000, y: 10200, vx: 1400, vy: 0 }); });
    await sleep(900);
    await snap(page, 'helmet');
  },

  async oxygen(page) {
    // space: no shivering any more; the helmet's air tank drains (CFG.OXYGEN_TIME s), empty = blackout
    // (no flaps), waking up again back below the helmet line (0.84 * SPACE_Y)
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, C = DL.CFG, ev = [];
      D.startRun({ dog: 'pixel', seed: 5, power: 0.86, jumpQuality: 'perfect' }); D.fastForward(8, () => G.state === 'flight');
      D.clearObjects(); G.world.noSpawn = true;
      DL.events.on('oxygen', (e) => ev.push(e.phase));
      D.teleport({ x: 60000, y: C.SPACE_Y + 2000, vx: 1200, vy: 0 });
      let shv = 0, tOut = null; const t0 = G.world.runTime, p = G.world.player;
      D.fastForward(C.OXYGEN_TIME + 2, () => {
        shv = Math.max(shv, DL.Dogs.helmet().shiver);
        if (p.blackout) { if (tOut == null) tOut = G.world.runTime - t0; return true; }
        p.y = Math.max(p.y, C.SPACE_Y + 2000); p.vy = Math.max(p.vy, 0); p.fallT = 0; return false; // pinned up here: no heat (the free fall below checks heat)
      });
      let flaps = 0, warns = 0, maxHeat = 0; DL.events.on('flap', () => flaps++); DL.events.on('meteorWarn', () => warns++);
      D.setPlayer({ flapCd: 0, stamina: 100 }); DL.Input.press('action'); G.step(C.STEP);
      const flapsOut = flaps;
      // the asleep dog drops ~10 s from orbit height back to the helmet line: no heat, no TOO HOT! FLAP! meanwhile
      D.teleport({ y: C.ORBIT_Y + 1500, vy: 0 });
      D.fastForward(30, () => { maxHeat = Math.max(maxHeat, p.heat); return !p.blackout || G.state !== 'flight'; });
      const wakeY = p.y;
      D.setPlayer({ flapCd: 0, stamina: 100 }); DL.Input.press('action'); G.step(C.STEP);
      const flapsAfter = flaps - flapsOut;
      // a fireball put out high in space with an empty tank: a small air top-up, no instant second blackout
      D.teleport({ x: 90000, y: C.ORBIT_Y, vx: 1400, vy: -1800 });
      D.setPlayer({ oxygen: 0, helmet: true, blackout: false, meteor: true, meteorFlaps: C.METEOR_FLAPS - 1, flapCd: 0, stamina: 100, fromOrbit: true });
      const nOut = ev.length;
      DL.Input.press('action'); G.step(C.STEP);
      const afterOut = { meteor: p.meteor, blackout: p.blackout, oxygen: +p.oxygen.toFixed(3) };
      D.fastForward(C.OXYGEN_RESCUE * C.OXYGEN_TIME - 0.5);
      const stillAwake = !p.blackout;
      return { ev, shv, tOut, otime: C.OXYGEN_TIME, flapsOut, flapsAfter, wakeY: Math.round(wakeY), state: G.state,
               warns, maxHeat: +maxHeat.toFixed(3), afterOut, stillAwake, evOut: ev.slice(nOut) };
    });
    console.log('   oxygen:', JSON.stringify(r));
    check(r.shv === 0, 'no space shivering');
    check(r.tOut != null && Math.abs(r.tOut - r.otime) < 0.5 && r.ev[0] === 'low' && r.ev[1] === 'out', 'air runs out after OXYGEN_TIME in space, LOW warning first (' + r.tOut + ')');
    check(r.flapsOut === 0, 'no flapping while blacked out');
    check(r.warns === 0 && r.maxHeat === 0, 'no heat / TOO HOT! FLAP! while blacked out (warns ' + r.warns + ', heat ' + r.maxHeat + ')');
    check(r.ev[2] === 'wake' && r.flapsAfter === 1 && r.state === 'flight', 'wakes up back in breathable air and can flap again');
    check(!r.afterOut.meteor && !r.afterOut.blackout && r.afterOut.oxygen >= 0.24 && r.stillAwake && !r.evOut.includes('out'),
      'putting a meteor out in space tops the tank up (no instant re-blackout) ' + JSON.stringify(r.afterOut) + ' ' + r.evOut);
    await snap(page, 'oxygen');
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
    const capped = res.concat(res2).filter((r) => r.ending === 'cap');
    check(!capped.length, 'no autopilot run hits the simulate time cap (' + capped.map((r) => r.seed + ':' + r.km + 'km').join(' ') + ')');
    // the cap itself (maxTime counts from startRun, gauge + ramp included): a run cut short reports ending 'cap' with the distance it had reached (not undefined / 0 km)
    const cut = await page.evaluate(() => DL.debug.simulate(1, { seed: 77, maxTime: 6 })[0]);
    check(cut.ending === 'cap' && cut.km > 1 && cut.time > 4 && cut.time <= 6, 'simulate maxTime cut-off reports ending cap + real km ' + JSON.stringify(cut));
    if (flag('verbose', false)) console.table(res);
  },

  async mechanics(page) {
    // newer mechanics and how they combine: stacked rockets / wings, perks thinning out with distance, the
    // autopilot flapping a meteor out, and an old saved score with the retired 'timeout' ending
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, C = DL.CFG, O = DL.Objects, T = O.TUNE, out = {}, ev = [];
      const fresh = (x, y, vy) => {
        ev.length = 0;
        D.startRun({ dog: 'maple', seed: 5, power: 0.86, jumpQuality: 'perfect' }); D.fastForward(8, () => G.state === 'flight');
        D.clearObjects(); D.teleport({ x, y, vx: 900, vy: vy || 0 });
        D.setPlayer({ stamina: 100, fallT: 0, boost: null, slip: null, wings: 0, wingsN: 0, cold: 0, frozen: 0, stun: 0 });
        return G.world.player;
      };
      const on = (n) => DL.events.on(n, (e) => ev.push(n + (e.stack ? ':' + e.stack : '')));
      ['pickup', 'meteor', 'meteorOut', 'crash'].forEach(on);
      // two rockets back to back: the second adds its own thrust while the first one burns
      let p = fresh(20000, 1500);
      D.spawn('rocket', 20150, 1500); D.spawn('rocket', 20200, 1500);
      let maxN = 0, maxAx = 0, maxAy = 0;
      D.fastForward(0.6, () => { const b = p.boost; if (b) { maxN = Math.max(maxN, b.n); maxAx = Math.max(maxAx, b.ax); maxAy = Math.max(maxAy, b.ay); } return false; });
      out.rockets = { n: maxN, ax: maxAx, ay: maxAy, oneAx: T.rocket.ax, oneAy: T.rocket.ay };
      // two pairs of angel wings: wingsN 2, twice the forward push, and the pickup reports the stack
      p = fresh(30000, 1500);
      D.spawn('wings', 30150, 1500); D.spawn('wings', 30200, 1500);
      D.fastForward(0.3);
      out.wings = { n: p.wingsN, t: +p.wings.toFixed(2), stackEv: ev.filter((e) => /^pickup:/.test(e)) };
      // the push itself: vx gain over 0.5 s with 2 pairs vs 1 pair (same start state) differs by ~ax * 0.5
      const gain = (pairs) => { const q = fresh(40000, 3000); for (let k = 0; k < pairs; k++) G.addWings(5, 0); const v0 = q.vx; D.fastForward(0.5); return q.vx - v0; };
      out.wings.extra = +(gain(2) - gain(1)).toFixed(1); out.wings.ax = T.wings.ax;
      // difficulty: perk chances x perkScale(km) (1 at the start, 0.8 at 20 km, 0.5 at 80 km, floor 0.3 from ~187 km)
      out.perk = [0, 20, 80, 187, 500].map((k) => +O.perkScale(k).toFixed(3));
      const w = G.world, sc = w.simCams, PERK = { rocket: 1, wings: 1, sleigh: 1, trampoline: 1, chinook: 1 };
      const count = (i0) => { w.objects = []; w.simCams = null; for (let i = i0; i < i0 + 60; i++) O._genCell(w, i, 0); w.simCams = sc; return w.objects.filter((o) => PERK[o.type] && !o.lane).length; };
      out.perkNear = count(5); out.perkFar = count(300); // ~10-70 km vs ~600-660 km
      D.clearObjects();
      // the autopilot puts a fireball out (it used to sit still and KABOOM every time)
      p = fresh(60000, 6000, -1500);
      D.setPlayer({ meteor: true, meteorFlaps: 0, fromOrbit: true, stamina: 100, flapCd: 0 });
      ev.length = 0; D.autopilot(true);
      D.fastForward(6, () => !p.meteor || G.state !== 'flight');
      D.autopilot(false);
      out.autoMeteor = ev.slice();
      return out;
    });
    console.log('   mechanics:', JSON.stringify(r));
    check(r.rockets.n === 2 && Math.abs(r.rockets.ax - 2 * r.rockets.oneAx) < 1 && Math.abs(r.rockets.ay - 2 * r.rockets.oneAy) < 1, 'two rockets stack (n 2, twice the thrust) ' + JSON.stringify(r.rockets));
    check(r.wings.n === 2 && r.wings.stackEv.join() === 'pickup:1,pickup:2', 'two wing pairs stack (wingsN 2, pickup stack 1 then 2) ' + JSON.stringify(r.wings));
    check(Math.abs(r.wings.extra - r.wings.ax * 0.5) < r.wings.ax * 0.5 * 0.25, 'a second wing pair adds its forward push (~' + r.wings.ax * 0.5 + ' u/s in 0.5 s, got ' + r.wings.extra + ')');
    check(r.perk.join() === '1,0.8,0.5,0.3,0.3', 'perkScale 1 / 0.8 / 0.5 / 0.3 / 0.3 at 0 / 20 / 80 / 187 / 500 km (' + r.perk + ')');
    check(r.perkFar < r.perkNear * 0.6, 'perks thin out with distance (' + r.perkNear + ' near vs ' + r.perkFar + ' far, 60 ground cells each)');
    check(r.autoMeteor.includes('meteorOut') && !r.autoMeteor.includes('crash'), 'the autopilot flaps a meteor out (' + r.autoMeteor + ')');
    // an old saved score with the retired 'timeout' ending still loads, ranks and shows (scores + results card)
    await page.evaluate(() => {
      localStorage.setItem('woofwest.scores.v1', JSON.stringify([{ dist: 150000, dogId: 'maple', dogName: 'Maple', name: 'OLDTIMER', alt: 9000, presents: 40, ending: 'timeout', date: '2026-11-30', ts: 1 }]));
    });
    await page.reload();
    await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug, null, { timeout: 8000 });
    const o = await page.evaluate(() => { DL.debug.skipTo('scores'); return { best: DL.Storage.getBest(), text: document.body.innerText }; });
    check(/OLDTIMER/.test(o.text) && o.best > 0, 'old timeout score shows on the scoreboard (best ' + o.best + ')');
    await sleep(300);
    await snap(page, 'mechanics-old-timeout');
    const t = await page.evaluate(() => { DL.debug.skipTo('results', { ending: 'timeout' }); return document.body.innerText; });
    check(/STILL FLYING/.test(t), 'results card still knows the timeout ending');
  },

  async contract(page) {
    // CONTRACT.md must not drift from the code: every documented `CFG.NAME` value / `TUNE.path` value, the
    // display scales (SPACE / ORBIT on the altimeter, the speedometer factor) and the scenario list
    const doc = fs.readFileSync(path.join(ROOT, 'CONTRACT.md'), 'utf8');
    // index.html cache-busting stamps (tools/stamp.mjs) match the files, and DL.Update reads the build
    const idx = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const { stamp } = await import('./stamp.mjs');
    check(stamp(idx, (rel) => fs.readFileSync(path.join(ROOT, rel))).html === idx, 'index.html ?v= stamps are current (run node tools/stamp.mjs)');
    const up = await page.evaluate((h) => ({ b: DL.Update.build, same: DL.Update.isNewer(h), newer: DL.Update.isNewer(h.replace(/content="[0-9a-f]+"/, 'content="0badf00d"')) }), idx.match(/<meta name="build"[^>]*>/)[0]);
    check(up.b && !up.same && up.newer, 'DL.Update: build ' + up.b + ', a different build is newer, the same one is not');
    const refs = [];
    // `CFG.NAME` 16 | `CFG.NAME` (16 s) | `CFG.NAME` = 16 | `NAME` = 16 ... (only names that exist in DL.CFG)
    for (const m of doc.matchAll(/`(?:DL\.)?(?:CFG\.)?([A-Z][A-Z0-9_]{2,})`\s*(?:=\s*|\(\s*)?(-?\d+(?:\.\d+)?)/g)) refs.push(['CFG', m[1], +m[2]]);
    for (const m of doc.matchAll(/`(?:DL\.)?(?:CFG\.)?([A-Z][A-Z0-9_]{2,})\s*=\s*(-?\d+(?:\.\d+)?)(?![\d./])[^`]*`/g)) refs.push(['CFG', m[1], +m[2]]);
    for (const m of doc.matchAll(/`(?:DL\.Objects\.)?TUNE\.([a-zA-Z.]+)`\s*(?:=\s*|\(\s*)?(-?\d+(?:\.\d+)?)/g)) refs.push(['TUNE', m[1], +m[2]]);
    const r = await page.evaluate((refs) => {
      const bad = [], seen = [];
      for (const [kind, name, v] of refs) {
        let cur = kind === 'CFG' ? DL.CFG[name] : name.split('.').reduce((o, k) => (o == null ? o : o[k]), DL.Objects.TUNE);
        if (kind === 'CFG' && cur === undefined) continue; // not a CFG constant (e.g. a G.* zoom or a TUNE field)
        if (typeof cur !== 'number') { bad.push(kind + '.' + name + ' documented ' + v + ', is ' + JSON.stringify(cur)); continue; }
        seen.push(kind + '.' + name);
        if (Math.abs(cur - v) > 1e-9) bad.push(kind + '.' + name + ' documented ' + v + ', is ' + cur);
      }
      const ms = {}; DL.CFG.MILESTONES.forEach((m) => { ms[m.id] = DL.U.fmtAlt ? DL.U.fmtAlt(m.y) : m.y; });
      return { bad, n: seen.length, ms, spaceY: DL.CFG.SPACE_Y, speedK: DL.CFG.SPEED_DISPLAY_K, ui: DL.UI.fmtSpeed(1000), u: DL.U.fmtSpeed(1000) };
    }, refs);
    console.log('   contract: ' + r.n + ' documented constants checked; milestones ' + JSON.stringify(r.ms));
    check(!r.bad.length, 'documented constants match the code:\n     ' + r.bad.join('\n     '));
    check(r.n >= 20, 'found the documented constants (' + r.n + ')');
    check(doc.includes('`CFG.SPACE_Y = ' + r.spaceY + '`'), 'SPACE_Y documented as ' + r.spaceY);
    for (const [id, label] of [['space', 'SPACE'], ['orbit', 'ORBIT']]) {
      const shown = String(r.ms[id]).replace(/\s+/g, ' ');
      check(doc.includes(label + ' ' + shown), label + ' documented as it reads on the altimeter (' + shown + ')');
    }
    const kDoc = [...doc.matchAll(/u\/s × (?:`[^`]*` )?(\d+(?:\.\d+)?)/g)].map((m) => +m[1]);
    check(r.ui === r.u && kDoc.length && kDoc.every((k) => k === r.speedK), 'speedometer: UI.fmtSpeed = U.fmtSpeed (' + r.ui + ' / ' + r.u + '), documented factors ' + kDoc + ' = ' + r.speedK);
    const listed = (doc.match(/Scenarios: `([^`]+)`/) || [])[1] || '';
    const missing = ORDER.filter((n) => !listed.split(/\s+/).includes(n));
    check(!missing.length, 'every play.mjs scenario is listed in CONTRACT.md Testing (missing: ' + missing.join(' ') + ')');
  },

  async determinism(page) {
    // same seed -> same run (daily / shared seeds rely on it): page history and a fresh load at another window
    // size must not change a single bit of the gameplay state (DL.debug.worldHash). Full check over 5 viewports:
    // tools/qa_determinism.mjs.
    const run = () => page.evaluate(() => DL.debug.simulate(4, { seed: 4242 }).concat(DL.debug.simulate(2, { seed: 77, maxTime: 30 }))
      .map((r) => r.ending + ':' + r.km + ':' + r.hash).join(' '));
    const a = await run();
    await page.evaluate(() => DL.debug.startRun({ dog: 'bruno', seed: 99, power: 0.5, jumpQuality: 'good', autopilot: true }));
    await sleep(1500);
    await page.evaluate(() => { DL.debug.autopilot(false); DL.debug.simulate(2, { seed: 31337 }); });
    const b = await run();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug, null, { timeout: 8000 });
    const c = await run();
    console.log('   1280x720:', a);
    check(a === b, 'same seed, same run after page history:\n     ' + a + '\n     ' + b);
    check(a === c, 'same seed, same run in a fresh 390x844 page:\n     ' + a + '\n     ' + c);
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
    while (Date.now() - t0 < 300000) { // no run time limit any more: give up after 300 s real
      s = await snapshot(page);
      if (s.state !== 'flight') break;
      const f = s.flags;
      let press = false;
      if (f.frozen > 0) press = true;
      else if (f.heat > 0.25 && s.stamina > 11) press = true;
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

  async quality(page) {
    // render quality (DL.Render): Auto / High / Low, persisted; the Auto ladder starts at <= 2x, steps down after
    // 1.5 s under 55 fps in play (two steps under 40) and keeps the step only if the frame rate got clearly better
    // (else back up, that rate a floor), never steps down on the menus, climbs after 10 s at >= 56 (55-56 samples
    // hold the climb), and a failed up-step blocks that level for 30 s (no oscillation); a steady 30 that two
    // step-downs don't change is a throttled display: back up, ignored
    const r = await page.evaluate(() => {
      const R = DL.Render, out = { def: R.getQuality(), levels: R.levels.length };
      R.setQuality('low'); out.low = { low: R.low, dpr: DL.screen.dpr, saved: DL.Storage.getSettings().quality };
      R.setQuality('high'); out.high = { low: R.low, dpr: DL.screen.dpr, dev: R.deviceDpr(), levels: R.levels.length };
      R.setQuality('auto');
      const s0 = out.s0 = R.level; out.startDpr = DL.screen.dpr; out.gl = R.info().gl;
      const NL = R.levels.length;
      let t = 100; const tick = (f, n) => { for (let i = 0; i < n; i++) { t += 0.5; R._adapt(typeof f === 'function' ? f(R.level) : f, t); } };
      const rel = () => R.level - s0;
      // menus: low fps never steps down (DOM screens / warm-up, not the resolution)
      out.menuState = DL.Game.state;
      tick(60, 8); // (past the 3 s start-up grace)
      tick(20, 20); out.menuLow = rel();
      DL.debug.skipTo('flight', { dog: 'maple', jumpQuality: 'good' });
      out.playState = DL.Game.state;
      // GPU-bound model: every level down buys 6 fps -> steps are kept
      const gpu = (lv) => 44 + 6 * (lv - s0);
      tick(gpu, 6); out.down1 = rel();
      tick(gpu, 6); out.down2 = rel();
      tick(60, 20); out.up = rel();
      tick(50, 3); out.fail = rel();
      tick(60, 20); out.blocked = rel();
      tick(60, 60); out.later = rel();
      tick(55.5, 30); out.dead = rel();          // 55..56: hold
      // not resolution-bound (throttled phone): a step that changes nothing goes back, that rate is a floor
      R.setQuality('auto', true); const top = R.level;
      tick(60, 8); tick(38, 3); out.tried = R.level - top;
      tick(38, 3); out.undone = R.level - top;
      tick(38, 30); out.floorHolds = R.level - top;
      tick(36, 10); out.floorJitter = R.level - top;
      tick(60, 2); tick(gpu, 3); out.floorGone = R.level - top;   // (back to good: the floor goes)
      // a climb holds through 55-56 samples (a phone reading 55-57 still gets back up)
      R.setQuality('auto', true); tick(60, 8); tick(gpu, 6); const lvClimb = R.level;
      for (let i = 0; i < 20; i++) { tick(57, 1); tick(55.5, 1); } out.climbed = lvClimb - R.level;
      // 30 Hz cap rule (unchanged)
      R.setQuality('auto', true); tick(60, 8); const c0 = R.level;
      tick(30, 3); out.c1 = R.level - c0; tick(30, 3); out.c2 = R.level - c0; tick(30, 3); out.capped30 = R.level - c0;
      tick(30, 20); out.capped30b = R.level - c0;
      tick(60, 4); tick(20, 3); out.far = R.level - c0 - out.capped30b;
      // all the way down when every step helps
      tick((lv) => 55 - 5 * (NL - 1 - lv), 80); out.bottom = { level: R.level, dpr: DL.screen.dpr, low: R.low };
      R.setQuality('auto');
      return out;
    });
    console.log('   ' + JSON.stringify(r));
    check(r.def === 'auto', 'default quality is auto (' + r.def + ')');
    check(r.low.low && r.low.dpr <= 1 && r.low.saved === 'low', 'Low: low tier at <= 1x, saved (' + JSON.stringify(r.low) + ')');
    check(!r.high.low && Math.abs(r.high.dpr - r.high.dev) < 0.01 && r.high.levels === 1, 'High: full device DPR, no adaptation (' + JSON.stringify(r.high) + ')');
    check(r.gl ? r.s0 === 0 && Math.abs(r.startDpr - r.high.dev) < 0.01 : r.startDpr <= 2.01 && (r.s0 === 0 || r.startDpr < r.high.dev), 'auto starts at <= 2x on the 2D canvas, at full DPR with WebGL (' + r.startDpr + ', level ' + r.s0 + ', gl ' + r.gl + ')');
    check(r.menuState === 'title' && r.menuLow === 0 && r.playState === 'flight', 'on a menu low fps never steps down (' + r.menuState + ': ' + r.menuLow + ')');
    check(r.down1 === 1 && r.down2 === 2 && r.up === 1, 'auto steps down after 1.5 s under 55 fps (kept: it helped) and back up after 10 s at 60 (' + [r.down1, r.down2, r.up] + ')');
    check(r.fail === 2 && r.blocked === 2 && r.later < 2, 'a failed up-step blocks that level for a while, then it may retry (' + [r.fail, r.blocked, r.later] + ')');
    check(r.dead === r.later, '55-56 fps holds the level (' + r.dead + ' vs ' + r.later + ')');
    check(r.tried === 2 && r.undone === 0 && r.floorHolds === 0 && r.floorJitter === 0 && r.floorGone >= 1, 'a step down that changes nothing is undone; that rate is a floor until the rate is good again (' + [r.tried, r.undone, r.floorHolds, r.floorJitter, r.floorGone] + ')');
    check(r.climbed === 1, 'a climb holds through 55-56 samples (' + r.climbed + ')');
    check(r.c1 === 1 && r.c2 === 2 && r.capped30 === 0 && r.capped30b === 0, 'a steady 30 is overload first; two step-downs that change nothing mean a throttled display: back to the start level, then ignored (' + [r.c1, r.c2, r.capped30, r.capped30b] + ')');
    check(r.far === 2, 'far under (< 40 fps) steps down two levels at once (' + r.far + ')');
    check(r.bottom.low && r.bottom.dpr < 0.65 && r.bottom.dpr >= 0.59, 'auto bottoms out at 0.6x, low tier, when every step helps (' + JSON.stringify(r.bottom) + ')');
    // low tier draws a flight without errors; Q cycles the quality and is not a flap key
    await page.evaluate(() => { DL.Render.setQuality('low'); DL.debug.skipTo('flight', { dog: 'maple', jumpQuality: 'good' }); DL.debug.teleport({ x: 30000, y: 1400, vx: 1500, vy: 150 }); });
    await sleep(900);
    await snap(page, 'quality-low');
    const fl0 = await page.evaluate(() => DL.Game.world.stats.flaps);
    await page.keyboard.press('KeyQ');
    await sleep(150);
    const q = await page.evaluate(() => ({ q: DL.Render.getQuality(), flaps: DL.Game.world.stats.flaps, err: DL.Game.renderErrors || 0 }));
    check(q.q === 'auto' && q.flaps === fl0, 'Q cycles low -> auto and does not flap (' + JSON.stringify(q) + ', flaps before ' + fl0 + ')');
    check(!q.err, 'low tier renders without errors');
    await page.evaluate(() => DL.Render.setQuality('low'));
    await page.reload();
    await waitFor(page, () => window.DL && DL.Game && DL.Game.state === 'title');
    const kept = await page.evaluate(() => ({ q: DL.Render.getQuality(), low: DL.Render.low }));
    check(kept.q === 'low' && kept.low, 'quality setting survives a reload (' + JSON.stringify(kept) + ')');
    await page.evaluate(() => DL.Render.setQuality('auto'));
  },

  async perf(page) {
    await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.5 }); DL.debug.autopilot(true); });
    await sleep(DPR > 1 || MOBILE ? 7000 : 3000); // HiDPI: give adaptive resolution time to settle
    const s = await snapshot(page);
    console.log('   fps during flight:', s.fps.toFixed(1), '| canvas dpr', await page.evaluate(() => DL.screen.dpr.toFixed(2)));
    // (--gl in headless Chrome = WebGL on SwiftShader, i.e. on the CPU: players never get that path (DL.Render.gpu
    //  excludes software GL, so they stay on the 2D canvas), so the frame-rate floor is only reported there)
    if (GL) console.log('   (--gl: WebGL on SwiftShader, fps floor not checked)'); else check(s.fps > 40, 'flight fps ' + s.fps.toFixed(1));
    await page.evaluate(() => DL.debug.autopilot(false));
  }
};

const METEOR_FLAPS_MSG = 'stamina for 3 flaps: 3 flaps put the meteor out ';
const ORDER = ['title', 'select', 'gauge', 'ramp', 'cue', 'missed', 'flight', 'objects', 'pickups', 'freeze', 'chinook', 'sleigh', 'storm', 'space', 'ufo', 'spacerocket', 'orbit', 'warp', 'falked', 'brand', 'srhooks', 'meteor', 'hole', 'holewarn', 'holehop', 'mud', 'heli', 'popin', 'wind', 'flightrules', 'controls', 'jumpwin', 'signpost', 'pacing', 'leaving', 'helmet', 'oxygen', 'crew', 'clutter', 'hudlayout', 'results', 'whyline', 'tutorial', 'forgive', 'chromepos', 'fpsflag', 'settings', 'assist', 'gamepad', 'scoreboard', 'storage', 'music', 'ghost', 'visitors', 'sats', 'wildlife', 'biomes', 'towns', 'spacelevels', 'santa', 'pause', 'loop', 'touch', 'balance', 'determinism', 'mechanics', 'contract', 'quality', 'webgl', 'warmup', 'full', 'perf'];

async function main() {
  const list = !wanted.length || wanted.includes('all') ? ORDER : wanted;
  for (const n of list) if (!SCENARIOS[n]) { console.error('Unknown scenario: ' + n + '\nAvailable: ' + Object.keys(SCENARIOS).join(', ')); process.exit(2); }
  const browser = await chromium.launch({ channel: 'chrome', headless: !HEADED, args: ['--autoplay-policy=no-user-gesture-required'] });
  const errors = [];
  for (const name of list) {
    const mob = MOBILE || name === 'touch';
    const context = await browser.newContext({ viewport: mob ? { width: 390, height: 844 } : { width: W, height: H }, deviceScaleFactor: mob ? 3 : DPR, hasTouch: mob, isMobile: name === 'touch' });
    const page = await context.newPage();
    if (name !== 'tutorial') await page.addInitScript(() => { window.DL_TUTORIAL = 0; }); // first-run tutorial stops only in its own scenario
    page.on('console', (m) => { if (m.type() === 'error') errors.push('[' + name + '] console.error: ' + m.text()); });
    page.on('pageerror', (e) => errors.push('[' + name + '] pageerror: ' + (e.stack || e.message)));
    console.log('-> ' + name);
    try {
      await page.goto(URL_BASE + (GL ? '?gl=99' : ''));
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
