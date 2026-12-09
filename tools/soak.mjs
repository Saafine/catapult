// Soak test: plays the game for a long time in several browsers at once and records every frame, to find
// frame-rate drops (sustained low FPS) and hitches (single long frames), with what the game was doing at the time.
//
//   node tools/soak.mjs                          all configs, 120 minutes, in parallel
//   node tools/soak.mjs --minutes 5 --configs chrome-gpu,webkit-ipad
//   node tools/soak.mjs --report soak-results/<run>        rebuild report.md from a finished (or running) run
//
// Configs (all headless; Chromium uses the real GPU through Vulkan, like a desktop Chrome / Edge):
//   chrome-gpu     Chromium, 1920x1080 1x, WebGL renderer          ~ Windows / Linux desktop, Chrome / Edge
//   chrome-2d      Chromium, no GPU (SwiftShader), 2D canvas       ~ a PC whose GPU Chrome blocklists
//   firefox        Firefox, 1920x1080 1x                           ~ Firefox on Windows / Mac
//   webkit-mac     WebKit, 1440x900 2x                             ~ Safari on a Retina MacBook
//   webkit-ipad    WebKit, iPad Pro 11 landscape, touch            ~ iPad Safari (engine only, not iOS)
//   webkit-iphone  WebKit, iPhone 15 landscape, touch              ~ iPhone Safari (engine only, not iOS)
//
// How it plays: through the real UI (keys, or taps on the touch configs): title -> dog select (a different dog
// each time) -> gauge / ramp / flight with the game's autopilot (DL.debug.autopilot) -> results -> fly again,
// change dog, top 10, back to the title, now and then a pause or a page reload. A run is cut off after
// --run-cap seconds (default 300) so the session covers many runs.
//
// What it records (soak-results/<run>/<config>.jsonl, one JSON object per line):
//   {k:'win'}    every 10 s: frames, FPS, frame-time percentiles, frames over 25 / 33 / 50 / 100 ms, JS work per
//                frame (game step + render), time per state, render level / DPR, objects, particles, JS heap
//                (Chromium), browser process RSS
//   {k:'hitch'}  every gap over 50 ms between two frames, charged to what ran in it: the previous frame's game JS
//                (work, split by layer / module), game JS between frames ('between:' layers: input handlers,
//                warm-up tasks), and the rest ('outside': browser style / layout / paint / raster / GC); events,
//                state, texture uploads, heap before / after (Chromium: a drop = GC), Long Animation Frame script
//                attribution (Chromium), render level, objects, particles
//   {k:'level'}  adaptive render-quality changes (the scaler stepping down = a drop it reacted to)
//   {k:'error'}  console errors, page errors, crashes;  {k:'run'} each finished run;  {k:'meta'} config info
import { chromium, firefox, webkit, devices } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d; };

const GPU_ARGS = ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=vulkan', '--enable-features=Vulkan'];
const CONFIGS = {
  'chrome-gpu': { type: chromium, launch: { args: [...GPU_ARGS, '--enable-precise-memory-info'] }, ctx: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } },
  'chrome-2d': { type: chromium, launch: { args: ['--enable-precise-memory-info'] }, ctx: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } },
  'firefox': { type: firefox, launch: {}, ctx: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } },
  'webkit-mac': { type: webkit, launch: {}, ctx: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } },
  'webkit-ipad': { type: webkit, launch: {}, ctx: { ...devices['iPad Pro 11 landscape'] }, touch: true },
  'webkit-iphone': { type: webkit, launch: {}, ctx: { ...devices['iPhone 15 landscape'] }, touch: true },
};

/* ------------------------------------------------------------ in-page recorder */
// Runs before the game's scripts. Wraps DL.Loop.start (at DOMContentLoaded, before game.js boots) to time each
// frame's step + render, and the modules' draw / update functions to split that time by layer.
function recorder() {
  window.DL_TUTORIAL = 0;
  const S = window.__soak = { hitches: [], levels: [], loaf: [], t0: performance.now(), pausedSoak: false };
  const HITCH_MS = 50, BUCKETS = [8, 12, 17, 20, 25, 33, 50, 67, 100, 200, 500, 1e9];
  let rafTs = 0, inFrame = false;
  const oraf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => oraf((ts) => { rafTs = ts; inFrame = true; try { cb(ts); } finally { inFrame = false; } });
  const mem = () => (performance.memory ? performance.memory.usedJSHeapSize : null);
  function newWin() { return { n: 0, dtSum: 0, hist: BUCKETS.map(() => 0), over: { 25: 0, 33: 0, 50: 0, 100: 0 }, workSum: 0, workMax: 0, dtMax: 0, states: {}, dts: [] }; }
  let win = newWin(), cur = { L: {}, step: 0, steps: 0 }, prevTs = 0, lastHidden = 0;
  document.addEventListener('visibilitychange', () => { lastHidden = performance.now(); });

  function wrap(obj, name, label) {
    const f = obj && obj[name];
    if (typeof f !== 'function' || f.__soak) return;
    const w = function () {
      const t = performance.now();
      try { return f.apply(this, arguments); } finally {
        // game JS run between frames (input handlers, warm-up tasks) delays the next frame: kept apart
        const lab = (inFrame ? '' : 'between:') + (typeof label === 'function' ? label(arguments) : label);
        cur.L[lab] = (cur.L[lab] || 0) + performance.now() - t;
      }
    };
    w.__soak = true;
    obj[name] = w;
  }

  // A long gap between two frames is charged to what ran in it: the previous frame's callback (its game JS:
  // step + render, by layer), game JS run between the frames (input handlers, warm-up tasks), and the rest
  // ('outside': the browser's style / layout / paint / raster / GC, or GPU work the next frame waits for).
  let last = null;
  function endFrame() {
    const DL = window.DL, G = DL.Game, now = performance.now();
    const ts = rafTs, dt = prevTs ? ts - prevTs : 0;
    const work = now - ts;  // this frame's JS: from the frame's start to the end of the game's render
    const heap = mem();
    const st = (G.paused ? 'paused:' : '') + G.state;
    const inL = {}, btw = {}; let between = 0;
    for (const k in cur.L) { if (k.startsWith('between:')) { btw[k] = cur.L[k]; between += cur.L[k]; } else inL[k] = cur.L[k]; }
    // skip the first 5 s (loading), frames after the tab was hidden, and frames while the harness reloads
    if (dt > 0 && last && now - S.t0 > 5000 && now - lastHidden > 1000 && !document.hidden) {
      win.n++; win.dtSum += dt; win.workSum += work; if (work > win.workMax) win.workMax = work; if (dt > win.dtMax) win.dtMax = dt;
      win.states[st] = (win.states[st] || 0) + dt;
      win.dts.push(Math.round(dt * 10) / 10);
      for (let i = 0; i < BUCKETS.length; i++) if (dt <= BUCKETS[i]) { win.hist[i]++; break; }
      for (const k in win.over) if (dt > +k) win.over[k]++;
      if (dt > HITCH_MS && S.hitches.length < 400) {
        const L = DL.debug.eventLog, ev = [];
        for (let i = L.length - 1; i >= 0 && L[i].t > prevTs - 5; i--) if (L[i].name !== 'input' && !ev.includes(L[i].name)) ev.unshift(L[i].name);
        const layers = {}, all = { ...last.L, ...btw };
        for (const k in all) if (all[k] >= 0.5) layers[k] = +all[k].toFixed(1);
        const ri = DL.Render.info(), w = G.world, gl = DL.Render.gl;
        S.hitches.push({
          k: 'hitch', at: +(now / 1000).toFixed(1), dt: +dt.toFixed(1), work: +last.work.toFixed(1), step: +last.step.toFixed(1), steps: last.steps,
          between: +between.toFixed(1), outside: +Math.max(0, dt - last.work - between).toFixed(1), state: last.state, events: ev, layers,
          heapBefore: last.heap, heapAfter: heap,
          level: ri.level, dpr: +(+ri.dpr).toFixed(2), gl: ri.gl, objs: (w.objects || []).length,
          parts: DL.FX.stats ? DL.FX.stats().parts : null, warmLeft: DL.Warm ? DL.Warm.info().left : null,
          glStats: last.glStats,
          km: w.player ? +(w.player.x / 1200).toFixed(1) : null, alt: w.player ? Math.round(w.player.y) : null,
          ts, prevTs,
        });
      }
    }
    const gl = DL.Render.gl;
    last = { work, step: cur.step, steps: cur.steps, L: inL, state: st, heap, glStats: gl && gl.stats ? { ...gl.stats } : null };
    prevTs = ts;
    cur = { L: {}, step: 0, steps: 0 };
  }

  // Chromium: Long Animation Frames with script attribution
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration < 50) continue;
        S.loaf.push({ start: e.startTime, dur: e.duration, block: e.blockingDuration, render: e.renderStart ? +(e.startTime + e.duration - e.renderStart).toFixed(1) : null,
          styleLayout: e.styleAndLayoutStart ? +(e.startTime + e.duration - e.styleAndLayoutStart).toFixed(1) : null,
          scripts: (e.scripts || []).slice(0, 6).map((s) => ({ inv: s.invoker, fn: s.sourceFunctionName, src: (s.sourceURL || '').split('/').pop() + ':' + s.sourceCharPosition, dur: Math.round(s.duration), layout: Math.round(s.forcedStyleAndLayoutDuration || 0) })) });
        if (S.loaf.length > 300) S.loaf.splice(0, 100);
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch (e) { /* not Chromium */ }

  document.addEventListener('DOMContentLoaded', () => {
    const DL = window.DL;
    const ostart = DL.Loop.start;
    DL.Loop.start = function (opts) {
      const ostep = opts.step, orender = opts.render;
      opts.step = function (dt) { const t = performance.now(); try { return ostep(dt); } finally { cur.step += performance.now() - t; cur.steps++; } };
      opts.render = function (a, r) { try { return orender(a, r); } finally { try { endFrame(); } catch (e) { /* never break the game */ } } };
      return ostart.call(this, opts);
    };
    const Sc = DL.Scenery, O = DL.Objects, D = DL.Dogs, F = DL.FX, U = DL.UI;
    ['drawSky', 'drawBackground', 'drawGround', 'drawFactory', 'drawForeground'].forEach((n) => wrap(Sc, n, n));
    wrap(O, 'draw', (a) => 'objects-' + a[2]); wrap(O, 'update', 'objects.update');
    wrap(D, 'draw', 'dog'); wrap(D, 'drawSled', 'sled');
    wrap(F, 'draw', (a) => 'fx-' + a[2]); wrap(F, 'drawScreen', 'fx-screen'); wrap(F, 'update', 'fx.update'); wrap(F, 'realUpdate', 'fx.realUpdate');
    wrap(U, 'drawHUD', 'hud'); wrap(U, 'update', 'ui.update'); wrap(U, 'show', (a) => 'ui.show:' + a[0]);
    if (DL.Audio) ['update', 'sfx', 'play'].forEach((n) => wrap(DL.Audio, n, 'audio.' + n));
    if (DL.GLCanvas) { wrap(DL.GLCanvas.prototype, 'begin', 'gl.begin'); wrap(DL.GLCanvas.prototype, 'end', 'gl.end'); }
    for (const P of [window.WebGLRenderingContext, window.WebGL2RenderingContext].filter(Boolean).map((c) => c.prototype)) {
      wrap(P, 'texImage2D', 'gl.upload'); wrap(P, 'texSubImage2D', 'gl.upload');
    }
    // idle-time warm-up tasks (DL.Warm, core.js): each task as 'warm'
    if (DL.Warm) {
      const ows = DL.Warm.start;
      DL.Warm.start = function () {
        const r = ows.apply(this, arguments);
        DL.Warm.queue = DL.Warm.queue.map((task) => { const o = { task }; wrap(o, 'task', 'warm'); return o.task; });
        return r;
      };
    }
    // adaptive render-quality changes
    const oset = DL.Render.setLevel;
    DL.Render.setLevel = function (i) {
      const from = DL.Render.level, r = oset.apply(this, arguments);
      if (DL.Render.level !== from) S.levels.push({ k: 'level', at: +(performance.now() / 1000).toFixed(1), from, to: DL.Render.level, dpr: +(+DL.screen.dpr).toFixed(2), fps: +DL.Loop.fps.toFixed(1), state: DL.Game && DL.Game.state });
      return r;
    };
  }, { once: true });

  // called by the harness every 10 s
  S.flush = function () {
    const DL = window.DL, G = DL.Game, w = win; win = newWin();
    const d = w.dts.sort((a, b) => a - b), q = (p) => (d.length ? d[Math.min(d.length - 1, Math.floor(d.length * p))] : null);
    const ri = DL.Render.info();
    const hitches = S.hitches.splice(0);
    for (const h of hitches) {  // attach the Long Animation Frame entries that overlap the hitch
      const m = S.loaf.filter((e) => e.start < h.ts - 1 && e.start + e.dur > h.prevTs - 1);
      if (m.length) h.loaf = m;
      delete h.ts; delete h.prevTs;
    }
    return {
      win: { k: 'win', at: +(performance.now() / 1000).toFixed(1), frames: w.n, fps: w.dtSum ? +(w.n * 1000 / w.dtSum).toFixed(1) : null,
        p50: q(0.5), p95: q(0.95), p99: q(0.99), max: +w.dtMax.toFixed(1), over: w.over, hist: w.hist,
        workAvg: w.n ? +(w.workSum / w.n).toFixed(2) : null, workMax: +w.workMax.toFixed(1),
        states: Object.fromEntries(Object.entries(w.states).map(([k, v]) => [k, Math.round(v)])),
        level: ri.level, dpr: +(+ri.dpr).toFixed(2), tier: ri.tier, gl: ri.gl, objs: (G.world.objects || []).length,
        parts: DL.FX.stats ? DL.FX.stats().parts : null, heap: mem(), dom: document.getElementsByTagName('*').length,
        km: G.world.player ? +(G.world.player.x / 1200).toFixed(1) : null, alt: G.world.player ? Math.round(G.world.player.y) : null },
      hitches, levels: S.levels.splice(0), errors: DL.debug.errors.splice(0),
    };
  };
}

/* ------------------------------------------------------------ helpers */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);
// resident memory of a process and all its descendants (MB)
function treeRssMb(rootPid) {
  try {
    const rows = execSync('ps -e -o pid=,ppid=,rss=', { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    const kids = new Map(); for (const [p, pp] of rows) { if (!kids.has(pp)) kids.set(pp, []); kids.get(pp).push(p); }
    const rss = new Map(rows.map(([p, , r]) => [p, r]));
    let sum = 0; const stack = [rootPid];
    while (stack.length) { const p = stack.pop(); sum += rss.get(p) || 0; for (const c of kids.get(p) || []) stack.push(c); }
    return Math.round(sum / 1024);
  } catch (e) { return null; }
}

/* ------------------------------------------------------------ one config */
async function runConfig(name, cfg, endAt, outDir, runCap) {
  const out = fs.createWriteStream(path.join(outDir, name + '.jsonl'), { flags: 'a' });
  const log = (o) => out.write(JSON.stringify({ t: Math.round((Date.now() - START) / 1000), ...o }) + '\n');
  const say = (s) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${name.padEnd(13)} ${s}`);
  const server = await cfg.type.launchServer({ headless: true, ...cfg.launch });
  const pid = server.process().pid;
  const browser = await cfg.type.connect(server.wsEndpoint());
  const context = await browser.newContext({ ...cfg.ctx });
  let page;
  const url = pathToFileURL(path.join(ROOT, opt('dist', null) ? 'dist' : '', 'index.html')).href;

  async function openPage() {
    if (page) await page.close().catch(() => {});
    page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') log({ k: 'error', kind: 'console', msg: m.text().slice(0, 500) }); });
    page.on('pageerror', (e) => log({ k: 'error', kind: 'pageerror', msg: String(e.stack || e.message).slice(0, 800) }));
    page.on('crash', () => log({ k: 'error', kind: 'crash', msg: 'page crashed' }));
    await page.addInitScript(recorder);
    await page.goto(url);
    await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && window.__soak, null, { timeout: 30000 });
  }
  await openPage();
  const meta = await page.evaluate(() => ({ ua: navigator.userAgent, render: DL.Render.info(), screen: [innerWidth, innerHeight, devicePixelRatio] }));
  log({ k: 'meta', config: name, ...meta });
  say(`started: ${meta.screen.join('x')} gpu=${meta.render.gpu} gl=${meta.render.gl}`);

  // flush the page's recorder every 10 s
  let flushing = true, stats = { runs: 0, hitches: 0, errors: 0 };
  const flusher = (async () => {
    while (flushing) {
      await sleep(10000);
      try {
        const r = await page.evaluate(() => window.__soak && window.__soak.flush());
        if (!r) continue;
        log({ ...r.win, rss: treeRssMb(pid) });
        r.hitches.forEach((h) => log(h)); r.levels.forEach((l) => log(l));
        r.errors.forEach((e) => log({ k: 'error', kind: 'game', msg: e }));
        stats.hitches += r.hitches.length; stats.errors += r.errors.length;
      } catch (e) { /* page reloading */ }
    }
  })();

  const S = () => page.evaluate(() => ({ state: DL.Game.state, paused: DL.Game.paused, t: DL.Game.world.runTime || 0 }));
  const waitState = (st, ms = 15000) => page.waitForFunction((s) => [].concat(s).includes(DL.Game.state), st, { timeout: ms, polling: 100 })
    .catch(async (e) => { const now = await page.evaluate(() => DL.Game.state + (DL.Game.paused ? ' (paused)' : '')).catch(() => '?'); throw new Error(`waiting for ${[].concat(st).join('/')}: still ${now} after ${ms} ms`); });
  const tap = (sel, text) => page.locator(sel, text ? { hasText: text } : {}).first().tap();
  const press = (key) => page.keyboard.press(key);
  let dogIdx = 0;

  while (Date.now() < endAt) {
    try {
      let s = await S();
      if (s.state === 'results' || s.state === 'scores') {  // (back from the top 10 lands on the results card)
        await sleep(1000);  // (the results card ignores keys for 0.75 s after it appears)
        await press(s.state === 'scores' ? 'Escape' : 'ArrowLeft');
        await waitState(['select', 'results', 'title'], 5000);
        s = await S();
        if (s.state === 'results') { await sleep(1000); await press('ArrowLeft'); await waitState('select', 5000); s = await S(); }
      }
      if (s.state === 'title') {
        if (Math.random() < 0.1) { // look at the top 10 first
          if (cfg.touch) await tap('.btn', 'TOP 10'); else { await press('ArrowRight'); await press('Space'); }
          await sleep(rnd(1500, 3500));
          if (cfg.touch) await tap('.btn', 'BACK').catch(() => press('Escape')); else await press('Escape');
          await waitState('title', 5000).catch(() => {});
          await sleep(500);
        }
        if (cfg.touch) await tap('.btn', 'PLAY'); else await press('Space');
        await waitState('select');
        s = await S();
      }
      if (s.state === 'select') {
        await sleep(rnd(500, 1500));
        const n = await page.evaluate(() => DL.Dogs.list.length);
        const steps = (dogIdx++ % (n - 1)) + 1;
        for (let i = 0; i < steps; i++) { await press('ArrowRight'); await sleep(120); }
        await page.evaluate(() => DL.debug.autopilot(true));
        if (cfg.touch) await tap('.btn.launch'); else await press('Space');
        await waitState('gauge');
      }
      // gauge -> ramp -> flight -> end: the autopilot plays
      await page.evaluate(() => DL.debug.autopilot(true));
      await waitState('flight', 20000);
      const pauseAt = Math.random() < 0.15 ? rnd(5, 40) : -1;
      let paused = false;
      for (;;) {
        await sleep(1000);
        s = await S();
        if (s.state !== 'flight') break;
        if (s.paused && !paused) { log({ k: 'note', msg: 'unexpected pause, resuming' }); await press('Escape'); continue; }
        if (pauseAt > 0 && !paused && s.t > pauseAt) {
          paused = true; await press('Escape'); await sleep(rnd(2000, 5000)); await press('Escape');
        }
        if (s.t > runCap) { await page.evaluate(() => DL.debug.forceEnd('landed')); break; }
        if (Date.now() > endAt) break;
      }
      if (Date.now() > endAt) break;
      await waitState('results', 20000);
      const r = await page.evaluate(() => { const res = DL.Game.world.result || {}; return { dog: DL.Game.world.dogId, ending: res.ending, km: +(res.dist / 1200).toFixed(2), time: +DL.Game.world.runTime.toFixed(1) }; });
      log({ k: 'run', ...r }); stats.runs++;
      if (stats.runs % 5 === 0) say(`runs ${stats.runs}  hitches ${stats.hitches}  errors ${stats.errors}  rss ${treeRssMb(pid)} MB`);
      await sleep(rnd(1500, 4000));
      const roll = Math.random();
      if (roll < 0.03) { log({ k: 'note', msg: 'reload' }); await openPage(); }
      else if (roll < 0.13) { if (cfg.touch) await tap('.btn', 'TOP 10'); else await press('ArrowRight'); await sleep(rnd(1500, 3000)); await press('Escape'); await sleep(500); }
      else if (roll < 0.28) { await press('ArrowLeft'); await waitState('select', 5000); }
      else if (roll < 0.35) { await press('ArrowLeft'); await waitState('select', 5000); await press('Escape'); await waitState('title', 5000); }
      else { if (cfg.touch) await tap('.btn', 'FLY AGAIN'); else await press('Space'); await waitState(['gauge', 'ramp'], 5000); }
    } catch (e) {
      log({ k: 'error', kind: 'harness', msg: String(e.message || e).split('\n')[0] });
      say('harness: ' + String(e.message || e).split('\n')[0] + ' -> reloading');
      try { await openPage(); } catch (e2) { say('reload failed: ' + e2.message); await sleep(5000); }
    }
  }
  flushing = false; await flusher;
  say(`done: runs ${stats.runs}  hitches ${stats.hitches}  errors ${stats.errors}`);
  await browser.close().catch(() => {}); await server.close().catch(() => {});
  out.end();
}

/* ------------------------------------------------------------ report */
function report(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
  const md = [`# Soak test: ${path.basename(dir)}`, ''];
  const pct = (a, b) => (b ? (100 * a / b).toFixed(2) + '%' : '-');
  const summary = ['| Config | Played | Runs | Frames | Mean FPS | Worst 10 s FPS | Frames >25 ms | >50 ms | >100 ms | Max frame | Level changes | Errors | RSS start → end |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  const details = [];
  for (const f of files) {
    const name = f.replace('.jsonl', '');
    const rows = fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
    const wins = rows.filter((r) => r.k === 'win' && r.frames > 0), hitches = rows.filter((r) => r.k === 'hitch');
    const runs = rows.filter((r) => r.k === 'run'), errors = rows.filter((r) => r.k === 'error'), levels = rows.filter((r) => r.k === 'level');
    const meta = rows.find((r) => r.k === 'meta') || {};
    const frames = wins.reduce((a, w) => a + w.frames, 0), dtSum = wins.reduce((a, w) => a + w.frames * 1000 / w.fps, 0);
    const over = (k) => wins.reduce((a, w) => a + w.over[k], 0);
    const worst = wins.filter((w) => w.frames > 100).reduce((m, w) => (w.fps < m.fps ? w : m), { fps: 1e9 });
    const rss = wins.map((w) => w.rss).filter((x) => x != null);
    const played = wins.length ? Math.round((wins[wins.length - 1].t - wins[0].t) / 60) + ' min' : '-';
    summary.push(`| ${name} | ${played} | ${runs.length} | ${frames} | ${dtSum ? (frames * 1000 / dtSum).toFixed(1) : '-'} | ${worst.fps < 1e9 ? worst.fps + ' (' + Object.keys(worst.states).join('/') + ')' : '-'} | ${pct(over(25), frames)} | ${over(50)} | ${over(100)} | ${wins.length ? Math.max(...wins.map((w) => w.max)) : '-'} ms | ${levels.length} | ${errors.length} | ${rss.length ? rss[0] + ' → ' + rss[rss.length - 1] + ' MB' : '-'} |`);

    const d = [`## ${name}`, '', '`' + (meta.ua || '') + '`  ', `screen ${(meta.screen || []).join(' x ')}, renderer: ${meta.render ? (meta.render.gl ? 'WebGL' : '2D canvas') + ', gpu ' + meta.render.gpu : '?'}`, ''];
    // FPS by state
    const byState = {};
    for (const w of wins) for (const [s, ms] of Object.entries(w.states)) { byState[s] = byState[s] || { ms: 0 }; byState[s].ms += ms; }
    const hitchByState = {}; for (const h of hitches) hitchByState[h.state] = (hitchByState[h.state] || 0) + 1;
    d.push('| State | Time | Hitches >50 ms | per minute |', '|---|---|---|---|');
    for (const [s, v] of Object.entries(byState).sort((a, b) => b[1].ms - a[1].ms)) d.push(`| ${s} | ${(v.ms / 60000).toFixed(1)} min | ${hitchByState[s] || 0} | ${((hitchByState[s] || 0) / (v.ms / 60000)).toFixed(2)} |`);
    // hitch causes: by (state, events) and by the biggest layer
    const groups = {};
    for (const h of hitches) {
      const top = Object.entries(h.layers || {}).sort((a, b) => b[1] - a[1])[0];
      const js = h.work + (h.between || 0);
      const cause = js < 0.4 * h.dt ? 'outside game JS (' + (h.heapBefore && h.heapAfter && h.heapAfter < h.heapBefore - 2e6 ? 'GC' : 'browser/raster/other') + ')' : 'game JS: ' + (top ? top[0] : 'step') ;
      const key = `${h.state} | ${(h.events || []).slice(-4).join(' ') || '-'} | ${cause}`;
      const g = groups[key] = groups[key] || { n: 0, sum: 0, max: 0, ex: null };
      g.n++; g.sum += h.dt; if (h.dt > g.max) { g.max = h.dt; g.ex = h; }
    }
    d.push('', '**Hitches (frames over 50 ms), grouped** (state | events in the frame | where the time went):', '', '| Count | Mean | Max | Group |', '|---|---|---|---|');
    for (const [k, g] of Object.entries(groups).sort((a, b) => b[1].n - a[1].n).slice(0, 15)) d.push(`| ${g.n} | ${Math.round(g.sum / g.n)} ms | ${Math.round(g.max)} ms | ${k} |`);
    if (levels.length) d.push('', `Render level changes: ${levels.slice(0, 12).map((l) => `${l.from}→${l.to} (${l.dpr}x, ${l.fps} fps, ${l.state})`).join(', ')}${levels.length > 12 ? ' …' : ''}`);
    // slow windows
    const slow = wins.filter((w) => w.fps < 50 && w.frames > 100);
    if (slow.length) d.push('', `10 s windows under 50 FPS: ${slow.length} of ${wins.length}; e.g. ${slow.slice(0, 5).map((w) => `${w.fps} fps @ ${w.t}s ${Object.keys(w.states).join('/')} ${w.km} km alt ${w.alt} objs ${w.objs} parts ${w.parts}`).join('; ')}`);
    if (errors.length) { const u = {}; for (const e of errors) u[e.kind + ': ' + e.msg.split('\n')[0]] = (u[e.kind + ': ' + e.msg.split('\n')[0]] || 0) + 1; d.push('', '**Errors**', ...Object.entries(u).map(([m, n]) => `- ${n}x ${m}`)); }
    details.push(d.join('\n'));
  }
  md.push(...summary, '', ...details);
  fs.writeFileSync(path.join(dir, 'report.md'), md.join('\n') + '\n');
  return path.join(dir, 'report.md');
}

/* ------------------------------------------------------------ main */
const START = Date.now();
if (opt('report', null)) { console.log(report(path.resolve(opt('report')))); process.exit(0); }
const minutes = +opt('minutes', 120), runCap = +opt('run-cap', 300);
const names = opt('configs', Object.keys(CONFIGS).join(',')).split(',');
for (const n of names) if (!CONFIGS[n]) { console.error('unknown config ' + n + '; have ' + Object.keys(CONFIGS).join(', ')); process.exit(2); }
const outDir = path.resolve(opt('out', path.join(ROOT, 'soak-results', new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19))));
fs.mkdirSync(outDir, { recursive: true });
console.log(`soak: ${names.join(', ')} for ${minutes} min -> ${path.relative(ROOT, outDir)}`);
const endAt = START + minutes * 60000;
// write the report every 10 minutes while running, so a long run can be read before it ends
const reporter = setInterval(() => { try { report(outDir); } catch (e) {} }, 600000);
await Promise.all(names.map((n) => runConfig(n, CONFIGS[n], endAt, outDir, runCap).catch((e) => console.log(n, 'FAILED', e))));
clearInterval(reporter);
console.log('report: ' + path.relative(ROOT, report(outDir)));
