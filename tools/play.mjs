#!/usr/bin/env node
// Headless Playwright harness for Falkbuilt Flight.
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
    // mouse is the main control: with a mouse the how-to shows CLICK / RIGHT-CLICK, never SPACE (touch shows TAP)
    const h = await page.evaluate(() => ({ mode: DL.UI.inputMode(), how: document.querySelector('.howto').textContent, hint: document.querySelector('.title .hint').textContent }));
    if (MOBILE) check(h.mode === 'touch' && /TAP/.test(h.how), 'touch device shows TAP hints (' + h.mode + ')');
    else check(h.mode === 'mouse' && /RIGHT-CLICK/.test(h.how) && !/SPACE/.test(h.how + h.hint), 'mouse device shows CLICK / RIGHT-CLICK, no SPACE (' + h.mode + ': ' + h.how + ')');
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
    for (let i = 0; i < 6; i++) { await page.mouse.click(640, 360); await page.mouse.click(640, 360, { button: 'right' }); await sleep(60); }
    await waitFor(page, () => DL.Game.state === 'end' || DL.Game.state === 'results', 9000);
    const mr = await page.evaluate(() => ({ r: DL.Game.world.result, flaps: DL.Game.world.stats.flaps, stomps: DL.Game.world.stats.stomps }));
    check(mr.r && mr.r.ending === 'splat' && mr.r.cause === 'roof' && mr.flaps === f0 && mr.stomps === 0, 'missed jump crashes, no recovery (' + JSON.stringify({ ending: mr.r && mr.r.ending, cause: mr.r && mr.r.cause, km: mr.r && +(mr.r.dist / 1200).toFixed(2), flaps: mr.flaps, stomps: mr.stomps }) + ')');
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
    // rare easter egg: never at the SPACE milestone, only near ORBIT (TUNE.ufo.minY) and only on a lucky seed roll
    await page.evaluate(() => { window.__uf = 0; DL.events.on('ufo', () => window.__uf++); DL.debug.teleport({ x: 80000, y: DL.CFG.SPACE_Y + 900, vx: 1500, vy: 100 }); window.__uc0 = DL.Objects.TUNE.ufo.chance; DL.Objects.TUNE.ufo.chance = 1; });
    await sleep(1500);
    check(!(await page.evaluate(() => DL.Game.world.objects.some((o) => o.type === 'ufo'))), 'no UFO just above the SPACE milestone');
    await page.evaluate(() => DL.debug.teleport({ x: 90000, y: DL.Objects.TUNE.ufo.minY + 400, vx: 1500, vy: 100 }));
    await sleep(60);
    const uv = await page.evaluate(() => { const o = DL.Game.world.objects.find((q) => q.type === 'ufo'), v = DL.Game.view; return o ? { left: DL.Objects.extent(o)[0], right: v.right } : null; });
    check(uv && uv.left > uv.right - 5, 'UFO enters from beyond the right screen edge (' + JSON.stringify(uv) + ')');
    await waitFor(page, () => DL.debug.getSnapshot().flags.tow === 'ufo', 12000);
    await sleep(700);
    await snap(page, 'ufo');
    // same seeded roll as objects.js (cellRng(world, 912, 94)) over many run seeds, with the shipped chance
    const rate = await page.evaluate(() => { const T = DL.Objects.TUNE.ufo; T.chance = window.__uc0; let n = 0; for (let s = 0; s < 4000; s++) { const seed = (1000 + s * 7919) >>> 0; if (DL.RNG((seed ^ Math.imul(913, 0x9E3779B1) ^ Math.imul(101, 0x85EBCA6B)) >>> 0).chance(T.chance)) n++; } return n / 4000; });
    console.log('   UFO roll rate for runs that reach ORBIT height: 1 in ' + (1 / rate).toFixed(1));
    check(rate > 1 / 26 && rate < 1 / 14, 'UFO is rare near ORBIT (~1 in 15-25 such runs)');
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
    await page.evaluate(() => { const D = DL.debug; D.setTimeScale(1); D.teleport({ x: 40000, y: 2500, vx: 1200, vy: 0 }); D.clearObjects(); const c = DL.Game.world.cam; D.spawn('wind', c.x + DL.screen.w / 2 / c.zoom + 1500, 2500, { w: 2200, h: 1400 }); D.setTimeScale(0.0001); });
    await sleep(200);
    await snap(page, 'wind-cue');
    const s = await snapshot(page);
    check(!s.renderErrors, 'wind draws without errors');
    await page.evaluate(() => DL.debug.setTimeScale(1));
  },

  async meteor(page) {
    await page.evaluate(() => {
      DL.debug.teleport({ x: 90000, y: 9000, vx: 1000, vy: -1300 });
      DL.debug.setPlayer({ stamina: 0, fromOrbit: true }); // meteors only happen diving back from ORBIT
    });
    await waitFor(page, () => DL.Game.world.player.meteor, 10000);
    await sleep(250);
    await snap(page, 'meteor');
    await waitState(page, 'end', 15000);
    await sleep(450);
    await snap(page, 'kaboom');
    const s = await snapshot(page);
    check(s.result && s.result.ending === 'kaboom', 'kaboom ending');
    // with stamina for METEOR_FLAPS flaps, that many flaps put the meteor out (no kaboom)
    const m = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, C = DL.CFG;
      D.startRun({ dog: 'maple', seed: 3, power: 0.86, jumpQuality: 'perfect' }); D.fastForward(8, () => G.state === 'flight');
      D.teleport({ x: 90000, y: 9000, vx: 1000, vy: -1300 }); D.clearObjects();
      const cost = C.FLAP_COST * G.world.dog.stats.flapCost;
      D.setPlayer({ stamina: cost * C.METEOR_FLAPS + 0.5, fromOrbit: true });
      D.fastForward(10, () => G.world.player.meteor);
      const was = G.world.player.meteor, outs = [];
      DL.events.on('meteorOut', function h() { outs.push(1); DL.events.off('meteorOut', h); });
      for (let i = 0; i < C.METEOR_FLAPS; i++) { D.setPlayer({ flapCd: 0 }); DL.Input.press('action'); G.step(C.STEP); }
      const p = G.world.player;
      return { was, meteor: p.meteor, out: outs.length, vy: Math.round(p.vy), state: G.state, y: Math.round(p.y) };
    });
    // a long free fall that never reached ORBIT never becomes a meteor
    const noOrbit = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game;
      D.startRun({ dog: 'maple', seed: 3, power: 0.86, jumpQuality: 'perfect' }); D.fastForward(8, () => G.state === 'flight');
      D.teleport({ x: 90000, y: 14000, vx: 1000, vy: -1300 }); D.clearObjects(); D.setPlayer({ stamina: 0, fromOrbit: false });
      let met = false; D.fastForward(20, () => { met = met || G.world.player.meteor; return G.state !== 'flight'; });
      return { met, heat: G.world.player.heat, ending: G.world.result && G.world.result.ending };
    });
    check(!noOrbit.met && noOrbit.ending !== 'kaboom', 'no meteor from a fall that never reached ORBIT (' + JSON.stringify(noOrbit) + ')');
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
    // Falkbuilt helicopter: edge cue, any touch = chopper ride (tow) + the bucket dirt poured onto the snow
    await page.evaluate(() => { window.__hv = []; ['heliRide', 'dirtDump', 'falkedUp'].forEach((n) => DL.events.on(n, (e) => window.__hv.push(n + (e && e.reason ? ':' + e.reason : '')))); });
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
    // flying into the bucket also grabs a ride, and the dirt is poured onto the snow (no penalty)
    await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 60000, y: 1100, vx: 1100, vy: 0 }); D.clearObjects(); D.spawn('helicopter', 60420, 1560, { vx: 0 }); D.setPlayer({ stamina: 100, tow: null, boost: null }); });
    await waitFor(page, () => DL.Game.world.player.tow && DL.Game.world.player.tow.kind === 'heli', 4000);
    await sleep(350);
    await snap(page, 'heli-dump');
    await waitFor(page, () => (DL.Game.world.dirtPiles || []).some((q) => q.amt > 0.3), 6000);
    const pile = await page.evaluate(() => { const q = DL.Game.world.dirtPiles[0]; return { x: q.x, amt: q.amt, dirty: DL.Game.world.player.dirty || 0 }; });
    check(pile.amt > 0.3 && !pile.dirty, 'bucket dirt lands in a pile on the snow (amt=' + pile.amt.toFixed(2) + ' at x=' + Math.round(pile.x) + '), dog stays clean');
    // look back at the heap
    await page.evaluate((x) => { const D = DL.debug; D.teleport({ x: x - 250, y: 160, vx: 300, vy: 0 }); D.setPlayer({ tow: null }); D.setTimeScale(0.0001); }, pile.x);
    await sleep(300);
    await snap(page, 'heli-pile');
    await page.evaluate(() => DL.debug.setTimeScale(1));
    const ev = await page.evaluate(() => window.__hv);
    console.log('   heli events:', ev.join(' '));
    check(ev.includes('heliRide') && ev.includes('dirtDump') && !ev.includes('falkedUp:dirt'), 'heliRide + dirtDump emitted, no mishap banner');
  },

  async dash(page) {
    // U6/U8 (controls): stamina regen (CFG.STAMINA_REGEN per 1 s tick), dashing down is free and works at 0 stamina,
    // stomp tiredness bounds free stomp chains, player.spaceT counts continuous seconds in space
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, C = DL.CFG, out = {};
      // the stomp mechanics below (zero stamina, tiredness, chains) are tested with the 5 s dash cooldown off;
      // the cooldown itself is checked at the end
      const CD = C.STOMP_COOLDOWN; C.STOMP_COOLDOWN = 0;
      D.startRun({ dog: 'maple', seed: 11 }); D.teleport({ x: 50000, y: 6000, vx: 800, vy: 0 }); D.clearObjects(); D.setTimeScale(0.0001);
      D.setPlayer({ stamina: 0 });
      for (let i = 0; i < 120 * 4; i++) { D.teleport({ x: 50000, y: 6000, vx: 800, vy: 0 }); G.step(C.STEP); }
      out.regen4s = G.world.player.stamina;
      D.clearObjects(); D.teleport({ x: 60000, y: 260, vx: 1200, vy: -600 }); D.setPlayer({ stamina: 0, stomping: false, stompTire: 0, regenT: 0 });
      const st0 = G.world.stats.stomps; DL.Input.press('down'); G.step(C.STEP);
      out.downStomp = G.world.stats.stomps - st0; out.downStamina = G.world.player.stamina;
      D.teleport({ x: 61000, y: 260, vx: 1200, vy: -600 }); D.setPlayer({ stamina: 0, stomping: false, regenT: 0 });
      DL.Input.press('action'); G.step(C.STEP);
      out.spaceStomp = G.world.stats.stomps - st0;
      // tiredness: the 1st stomp bounce vs one after many stomps in a row (fully tired = the plain bounce it
      // would have made without dashing, never a cliff), and hole safety: a tired bounce that would come down
      // in a hole is a full-power stomp instead
      let lastTired = null; const offT = DL.events.on('stompLand', (e) => { lastTired = e.tired; });
      const bounceVy = (tire, x) => { D.teleport({ x: x || 62000, y: 100, vx: 1200, vy: -600 }); D.setPlayer({ stomping: false, chain: 0, stompTire: tire }); G.stomp(); for (let i = 0; i < 60 && G.world.player.vy < 0; i++) G.step(C.STEP); return G.world.player.vy; };
      out.freshVy = bounceVy(0); out.tiredVy = bounceVy(C.STOMP_FATIGUE_AFTER + C.STOMP_FATIGUE_RAMP);
      const p = G.world.player, land = p.x + p.vx * 2 * p.vy / (C.GRAVITY * G.world.dog.stats.weight); // where the tired bounce comes down
      D.clearObjects(); D.spawn('hole', 64000 + (land - 62000), 0, { w: 260 });
      out.holeVy = bounceVy(C.STOMP_FATIGUE_AFTER + C.STOMP_FATIGUE_RAMP, 64000); out.holeTired = lastTired;
      D.clearObjects();
      // forced sequence: 8 stomps back to back stay full power and keep building (like HEAD), then fade
      D.teleport({ x: 80000, y: 260, vx: 1200, vy: -600 }); D.setPlayer({ stomping: false, chain: 0, stompTire: 0 });
      const seq = []; const offS = DL.events.on('stompLand', (e) => seq.push([Math.round(e.vy), +e.tired.toFixed(2)]));
      for (let i = 0; i < 120 * 60 && seq.length < 12 && G.state === 'flight'; i++) {
        const q = G.world.player; if (!q.stomping && !q.onGround && q.vy < -250 && q.y < 300) G.stomp();
        if (i % 120 === 0) D.clearObjects(); G.step(C.STEP);
      }
      out.seq = seq; DL.events.off('stompLand', offS); DL.events.off('stompLand', offT);
      // SPACE mashed a frame after a stomp landing is swallowed (it used to flap and cut the bounce)
      D.startRun({ dog: 'maple', seed: 11 }); D.setTimeScale(0.0001); D.clearObjects();
      D.teleport({ x: 90000, y: 60, vx: 1200, vy: -1700 }); D.setPlayer({ stamina: 50, stomping: false, stompTire: 0 }); G.stomp();
      for (let i = 0; i < 30 && G.world.player.vy < 0; i++) G.step(C.STEP);
      const vyB = G.world.player.vy, fl0 = G.world.stats.flaps; DL.Input.press('action'); G.step(C.STEP);
      out.graceVy = [Math.round(vyB), Math.round(G.world.player.vy)]; out.graceFlaps = G.world.stats.flaps - fl0;
      // arctic wind never blows the dog backwards (objects can't take airborne vx below CFG.MIN_AIR_VX)
      D.clearObjects(); D.teleport({ x: 100000, y: 3000, vx: 300, vy: 0 }); D.spawn('wind', 100000, 3000, { w: 4000, h: 2000 });
      let minVx = 1e9; for (let i = 0; i < 120 * 4; i++) { D.setPlayer({ cold: 0, frozen: 0 }); G.step(C.STEP); minVx = Math.min(minVx, G.world.player.vx); }
      out.windMinVx = Math.round(minVx); D.clearObjects();
      D.teleport({ x: 70000, y: C.SPACE_Y + 500, vx: 1000, vy: 0 }); D.setPlayer({ spaceT: 0 });
      for (let i = 0; i < 120 * 2; i++) { D.teleport({ x: 70000 + i, y: C.SPACE_Y + 500, vx: 1000, vy: 0 }); G.step(C.STEP); }
      out.spaceT2 = D.getSnapshot().spaceT;
      D.teleport({ x: 71000, y: C.SPACE_Y * 0.9, vx: 1000, vy: 0 }); G.step(C.STEP); out.spaceTBand = D.getSnapshot().spaceT;
      D.teleport({ x: 72000, y: C.SPACE_Y * 0.8, vx: 1000, vy: 0 }); G.step(C.STEP); out.spaceTBelow = D.getSnapshot().spaceT;
      // dash cooldown: one dash down per STOMP_COOLDOWN s (↓ / right click and the auto-stomp near the ground)
      C.STOMP_COOLDOWN = CD; D.clearObjects();
      const hold = (y, vy) => D.teleport({ x: 120000, y, vx: 1200, vy });
      let denied = 0; const hd = DL.events.on('stompCooldown', () => denied++);
      hold(900, -600); D.setPlayer({ stompReadyAt: 0, stomping: false, tumble: 0, stun: 0, stamina: 100, flapCd: 0 });
      const cs0 = G.world.stats.stomps, cf0 = G.world.stats.flaps;
      DL.Input.press('down'); G.step(C.STEP);
      const after1 = G.world.stats.stomps - cs0; D.setPlayer({ stomping: false });
      DL.Input.press('down'); G.step(C.STEP);
      const after2 = G.world.stats.stomps - cs0;
      // in the stomp zone while recharging: SPACE / left click flaps instead of stomping
      hold(240, -600); D.setPlayer({ stomping: false, flapCd: 0 }); DL.Input.press('action'); G.step(C.STEP);
      const zoneFlap = G.world.stats.flaps - cf0, zoneStomp = G.world.stats.stomps - cs0;
      const t0 = G.world.player.t, ch0 = G.stompCharge();
      while (G.world.player.t - t0 < CD - 0.3) { hold(900, -600); D.setPlayer({ stomping: false }); G.step(C.STEP); }
      DL.Input.press('down'); G.step(C.STEP); const at47 = G.world.stats.stomps - cs0;
      while (!G.stompReady()) { hold(900, -600); D.setPlayer({ stomping: false }); G.step(C.STEP); }
      const readyAfter = +(G.world.player.t - t0).toFixed(2);
      DL.Input.press('down'); G.step(C.STEP); const at5 = G.world.stats.stomps - cs0;
      DL.events.off('stompCooldown', hd);
      out.cd = { after1, after2, zoneFlap, zoneStomp, at47, readyAfter, at5, denied, ch0: +ch0.toFixed(2) };
      return out;
    });
    console.log('   dash:', JSON.stringify(r));
    const DL_REGEN = await page.evaluate(() => DL.CFG.STAMINA_REGEN);
    check(r.regen4s >= 3 * DL_REGEN - 0.01 && r.regen4s <= 4 * DL_REGEN + 0.01, 'stamina regen ticks ' + DL_REGEN + ' every second in flight (' + r.regen4s.toFixed(2) + ' after 4 s)');
    check(r.downStomp === 1 && r.downStamina < 0.05, '↓ stomps at zero stamina, costs nothing');
    check(r.cd.after1 === 1 && r.cd.after2 === 1 && r.cd.zoneFlap === 1 && r.cd.zoneStomp === 1 && r.cd.at47 === 1 && r.cd.at5 === 2 && r.cd.denied >= 2 && r.cd.readyAfter > 4.6 && r.cd.ch0 < 0.1,
      'one dash down per 5 s; while recharging ↓ is refused and a click near the ground flaps (' + JSON.stringify(r.cd) + ')');
    check(r.spaceStomp === 2, 'SPACE in the stomp zone stomps at zero stamina');
    check(r.freshVy > 1000 && r.tiredVy < r.freshVy * 0.7 && r.tiredVy > 300, 'stomp tiredness lowers the bounce after many stomps (' + Math.round(r.freshVy) + ' -> ' + Math.round(r.tiredVy) + ')');
    check(r.holeTired === 1 && r.holeVy > 1000, 'a tired stomp that would come down in a hole is a full-power stomp (' + Math.round(r.holeVy) + ')');
    check(r.seq.length >= 10 && r.seq.slice(0, 8).every((x, i) => x[1] === 1 && (i === 0 || x[0] >= r.seq[i - 1][0] - 5)) && r.seq.slice(8).some((x) => x[1] < 1), '8 back-to-back stomps stay full power and build, then fade: ' + r.seq.map((x) => x[0]).join(' '));
    check(r.graceFlaps === 0 && r.graceVy[1] > r.graceVy[0] - 20, 'SPACE right after a stomp landing does not flap (bounce ' + r.graceVy.join(' -> ') + ')');
    check(r.windMinVx >= 100, 'arctic wind never blows the dog backwards (min vx ' + r.windMinVx + ', was about -500 after a push)');
    check(Math.abs(r.spaceT2 - 2) < 0.05 && Math.abs(r.spaceTBand - r.spaceT2) < 0.05 && r.spaceTBelow === 0, 'player.spaceT counts space time, holds in the band, resets below 0.84*SPACE_Y');
    // real keyboard: zero stamina, ↓ in the stomp zone still dashes down (STOMP! prompt shown)
    await page.evaluate(() => { const D = DL.debug; D.setTimeScale(1); D.startRun({ dog: 'maple', seed: 12 }); D.teleport({ x: 110000, y: 280, vx: 1200, vy: -500 }); D.clearObjects(); D.setPlayer({ stamina: 0, stomping: false, stompTire: 0, flapCd: 0, stompReadyAt: 0 }); D.setTimeScale(0.08); });
    await sleep(250);
    await snap(page, 'dash-prompt');
    const n0 = (await snapshot(page)).stats.stomps;
    await page.keyboard.press('ArrowDown');
    await sleep(150);
    const s = await snapshot(page);
    check(s.stats.stomps === n0 + 1 && s.flags.stomping, 'keyboard ↓ dashes down with an empty stamina bar');
    await snap(page, 'dash');
    await page.evaluate(() => DL.debug.setTimeScale(1));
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
    await page.evaluate(() => { DL.debug.teleport({ x: 103000, y: 240, vx: 1000, vy: -600 }); DL.debug.setPlayer({ stamina: 100, stomping: false, stompReadyAt: 0 }); }); // dash recharged (one per 5 s)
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
    // chickadees: fly into a flock = slowed + short tumble, birds scatter; spawned in the low sky only
    const r = await page.evaluate(() => {
      const D = DL.debug, G = DL.Game, C = DL.CFG, ev = [], out = {};
      const h = (e) => ev.push(e.phase); DL.events.on('chickadee', h);
      D.startRun({ dog: 'maple', seed: 9, power: 0.86, jumpQuality: 'good' }); D.fastForward(15, () => G.state === 'flight');
      const fly = (s) => { for (let i = 0; i < s * 120 && G.state === 'flight'; i++) G.step(C.STEP); };
      D.clearObjects(); D.teleport({ x: 30000, y: 1500, vx: 1800, vy: 0 }); D.setPlayer({ boost: null, slip: null, tumble: 0 });
      const p = G.world.player, g = C.GRAVITY * G.gravityScale(p.y) * G.world.dog.stats.weight, t = 600 / p.vx;
      D.spawn('chickadee', p.x + 600, p.y - 0.5 * g * t * t, { vx: 0, n: 4 });
      const vx0 = p.vx; fly(0.5);
      out.hit = { ev: ev.join(' '), vx0: Math.round(vx0), vx: Math.round(p.vx), hits: G.world.stats.chickHits, scatter: G.world.objects.some((o) => o.type === 'chickadee' && o.phase === 'scatter') };
      // generation
      const w = G.world; D.clearObjects(true); w.noSpawn = false;
      for (let i = 2; i < 102; i++) { DL.Objects._genCell(w, i, 0); for (let bb = 1; bb < 6; bb++) DL.Objects._genCell(w, i, bb); }
      const ck = w.objects.filter((o) => o.type === 'chickadee');
      out.gen = { n: ck.length, maxY: Math.round(Math.max(...ck.map((o) => o.y))) };
      DL.events.off('chickadee', h);
      return out;
    });
    console.log('   chickadees:', JSON.stringify(r));
    check(/hit/.test(r.hit.ev) && r.hit.hits === 1 && r.hit.scatter && r.hit.vx < r.hit.vx0 * 0.8, 'flying into a chickadee flock slows the dog and scatters the birds (' + JSON.stringify(r.hit) + ')');
    check(r.gen.n >= 15 && r.gen.n <= 80 && r.gen.maxY < 3600, 'chickadee flocks spawn in the low sky (' + JSON.stringify(r.gen) + ')');
    // screenshot: a flock just ahead of the dog
    await page.evaluate(() => { const D = DL.debug; D.startRun({ dog: 'maple', seed: 5, power: 0.86, jumpQuality: 'perfect' }); D.fastForward(8, () => DL.Game.state === 'flight'); D.teleport({ x: 20000, y: 1400, vx: 900, vy: 200 }); D.clearObjects(); D.spawn('chickadee', 20000 + 450, 1500, { vx: -150, n: 5 }); D.fastForward(0.1, () => false); D.setTimeScale(0.0001); });
    await sleep(250);
    await snap(page, 'chickadees');
    await page.evaluate(() => DL.debug.setTimeScale(1));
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
    // no firework pickups any more: a legacy {variant:'firework'} spawn is a plain ROCKET (and no world rocket is a firework)
    await trial('legacy firework -> rocket', new Function(base(26000, 900, 900, 0) + "DL.debug.spawn('rocket', 26250, 900, { variant: 'firework' });"), () => DL.Game.world.player.boost && DL.Game.world.player.boost.kind === 'rocket');
    await sleep(350);
    await snap(page, 'rocket-legacy');
    check(!(await page.evaluate(() => window.__pk.some((k) => /firework/.test(k)))), 'no firework pickups');
    const fwWorld = await page.evaluate(() => { const w = DL.Game.world, cx = w.cam.x; w.cam.x = -1e9; for (let i = 2; i < 30; i++) for (let b = 0; b < 4; b++) DL.Objects._genCell(w, i, b); w.cam.x = cx; const n = w.objects.filter((o) => o.type === 'rocket' && o.variant !== 'rocket').length; DL.debug.clearObjects(); return n; });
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
    // hooks for the rare space super-rocket + the space shiver (objects/dogs emit them; here they are emitted directly)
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
    await page.evaluate(() => DL.events.emit('shiver', {}));
    await sleep(350);
    const pops = await page.evaluate(() => DL.FX.layoutInfo().popups.map((p) => p.text));
    check(pops.includes('BRRR!'), 'BRRR! popup on shiver (' + pops.join(',') + ')');
    await snap(page, 'shiver-brrr');
    // BRRR! follows the dog even at high space speed (no popup left far behind)
    await page.evaluate(() => DL.debug.setPlayer({ vx: 4500 }));
    await page.evaluate(() => DL.events.emit('shiver', {}));
    await sleep(900);
    const bd = await page.evaluate(() => { const v = DL.Game.view, b = DL.FX.layoutInfo().popups.find((p) => p.text === 'BRRR!'); if (!b) return null; return Math.round(Math.hypot((b.x0 + b.x1) / 2 - v.sx(v.player.x), (b.y0 + b.y1) / 2 - v.sy(v.player.y))); });
    check(bd != null && bd < 220, 'BRRR! stays by the dog at 4500 vx (' + bd + ' px)');
    await page.evaluate(() => clearInterval(window.__hold));
    const lv = await page.evaluate(() => DL.Audio._measure(['spaceRocketSpot', 'spaceRocketRide', 'shiver', 'rocket'], 2.5));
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

  async shiver(page) {
    // U10: after ~6 s in space the helmeted dog shivers (emits 'shiver' once per space stint), fades out when descending
    const r = await page.evaluate(() => new Promise((res) => {
      const ev = []; DL.events.on('shiver', () => ev.push(DL.Game.world.time));
      DL.debug.startRun({ dog: 'pixel' }); DL.debug.clearObjects();
      DL.debug.teleport({ x: 60000, y: 11000, vx: 1200, vy: 300 }); DL.debug.setPlayer({ spaceT: 5.5 });
      setTimeout(() => {
        DL.debug.teleport({ x: 61000, y: 11000, vx: 1200, vy: 300 });
        setTimeout(() => {
          const a = DL.Dogs.helmet().shiver, n1 = ev.length;
          DL.debug.teleport({ x: 62000, y: 7000, vx: 1200, vy: 0 });
          setTimeout(() => {
            const b = DL.Dogs.helmet().shiver;
            DL.debug.teleport({ x: 63000, y: 11000, vx: 1200, vy: 300 }); DL.debug.setPlayer({ spaceT: 7 });
            setTimeout(() => res({ a, b, n1, n2: ev.length, c: DL.Dogs.helmet().shiver }), 900);
          }, 1500);
        }, 900);
      }, 900);
    }));
    console.log('   shiver:', JSON.stringify(r));
    check(r.n1 === 1 && r.a > 0.3, 'shivering after 6 s in space, one shiver event (' + r.n1 + ', ' + r.a.toFixed(2) + ')');
    check(r.b < 0.05, 'shiver fades out below space (' + r.b.toFixed(2) + ')');
    check(r.n2 === 2 && r.c > 0.3, 'new space stint shivers + announces again (' + r.n2 + ')');
    await snap(page, 'shiver');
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
    while (Date.now() - t0 < 250000) { // runs can last up to CFG.MAX_RUN_TIME (240 s)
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

const METEOR_FLAPS_MSG = 'stamina for 3 flaps: 3 flaps put the meteor out ';
const ORDER = ['title', 'select', 'gauge', 'ramp', 'cue', 'missed', 'flight', 'objects', 'pickups', 'freeze', 'chinook', 'sleigh', 'storm', 'space', 'ufo', 'spacerocket', 'orbit', 'warp', 'falked', 'brand', 'srhooks', 'meteor', 'hole', 'holewarn', 'holehop', 'heli', 'popin', 'wind', 'stomp', 'dash', 'controls', 'jumpwin', 'signpost', 'leaving', 'helmet', 'shiver', 'crew', 'results', 'scoreboard', 'storage', 'music', 'ghost', 'visitors', 'sats', 'wildlife', 'santa', 'pause', 'loop', 'touch', 'balance', 'full', 'perf'];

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
