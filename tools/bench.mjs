// Performance benchmark: deterministic frame-by-frame replay of fixed game scenes.
//
//   node tools/bench.mjs                      measure the working tree, print a table, save JSON
//   node tools/bench.mjs --base HEAD          A/B: git ref (A) vs working tree (B), interleaved runs
//   node tools/bench.mjs --base main --head feature-branch
//   node tools/bench.mjs --compare a.json b.json   compare two saved result files
//
// Options: --runs N (default 5; pairs in A/B mode)  --frames N (measured frames per scene, 240)
//          --warmup N (20)  --scenes title,city,...  --size 1280x720  --dpr 1  --cpu 4 (CDP CPU throttle)
//          --quality auto|high|low (render-quality setting, DL.Render)
//          --breakdown (per-layer ms; adds a little overhead)  --no-flush (JS time only)  --headed (real window/GPU)
//          --inject-ms X (busy-wait X ms per frame on side B: checks the bench can detect a slowdown)
//          --sites (cost of every canvas draw call by source line: finds what to optimize; slow)
//          --profile (Chrome CPU profile of the measured frames: top functions by self time)
//          --shots DIR (screenshot of each scene's last frame, per side: DIR/A, DIR/B; for visual diffs)
//          --out file.json
//
// How it works (see PERF.md):
//   * requestAnimationFrame is captured, so the bench drives DL.Loop itself with a virtual clock
//     advancing exactly 1/60 s per frame -> every frame is exactly one sim step + one render.
//   * Math.random and performance.now (as seen by the game) are replaced with a seeded PRNG and the
//     virtual clock, and the run seed is fixed -> both builds draw the identical sequence of frames.
//   * Per frame:  js = step + render JavaScript (canvas commands recorded)
//                 raster = time to execute those commands (forced by a 1-pixel getImageData; the
//                          headless canvas is software-rendered, so this is the real pixel cost)
//                 total = js + raster   <- the headline number
//   * Works black-box on any version of the game (no game code hooks needed), so old commits can
//     be benchmarked as the baseline.
import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (k) => argv.includes('--' + k);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d; };

const SCENES = {
  title:     'title screen (snow, factory, skyline, crew)',
  launch:    'gauge -> ramp ride -> perfect jump -> first seconds of flight',
  city:      'low autopilot flight over the city',
  clouds:    'cloud layer, ~40 km',
  stratosphere: 'upper atmosphere at ~7 km (aurora, cloud sea, Earth fading in)',
  space:     'space at ~11 km altitude (stars, satellites)',
  mountains: 'mountains at 125 km (dense scenery, wildlife)',
  results:   'results screen after a landing',
};
const cfg = {
  runs: +opt('runs', 5),
  frames: +opt('frames', 240),
  warmup: +opt('warmup', 20),
  scenes: opt('scenes', Object.keys(SCENES).join(',')).split(','),
  size: opt('size', '1280x720').split('x').map(Number),
  dpr: +opt('dpr', 1),
  cpu: +opt('cpu', 1),
  quality: opt('quality', ''),
  breakdown: flag('breakdown'),
  flush: !flag('no-flush'),
  injectMs: +opt('inject-ms', 0),
  sites: flag('sites'),
  profile: flag('profile'),
  shots: opt('shots', ''),
};
for (const s of cfg.scenes) if (!SCENES[s]) { console.error('unknown scene', s, '- known:', Object.keys(SCENES).join(', ')); process.exit(2); }

/* ------------------------------------------------------------------ page-side harness */
const INIT = `(() => {
  const realNow = performance.now.bind(performance);
  const B = window.__bench = { realNow, cb: null, vt: 1000, inject: 0 };
  performance.now = () => B.vt;                       // the game sees only the virtual clock
  window.requestAnimationFrame = (f) => { B.cb = f; return 1; };
  window.cancelAnimationFrame = () => {};
  let s = 1;
  B.reseed = (n) => { s = n >>> 0; };
  Math.random = () => {                               // mulberry32
    s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();`;

async function pageSetup(page) {
  await page.evaluate(({ breakdown, flush, sites }) => {
    const B = window.__bench;
    B.T = {};
    if (breakdown) {
      const wrap = (obj, name, label) => {
        if (!obj || typeof obj[name] !== 'function') return;
        const f = obj[name];
        // with flush on, rasterize everything queued before this layer (untimed), then include this
        // layer's own raster cost in its time: the breakdown shows where pixels cost, not just JS
        obj[name] = function () {
          const c = DL.screen.ctx;
          if (flush) c.getImageData(0, 0, 1, 1);
          const t = B.realNow();
          try { return f.apply(this, arguments); } finally { if (flush) c.getImageData(0, 0, 1, 1); B.T[label] = (B.T[label] || 0) + B.realNow() - t; }
        };
      };
      const { Scenery: Sc, Objects: O, Dogs: D, FX, UI, Game: G } = DL;
      wrap(Sc, 'drawSky', 'sky'); wrap(Sc, 'drawBackground', 'background'); wrap(Sc, 'drawGround', 'ground');
      wrap(Sc, 'drawFactory', 'factory'); wrap(Sc, 'drawForeground', 'foreground');
      wrap(O, 'draw', 'objects'); wrap(D, 'draw', 'dog'); wrap(D, 'drawSled', 'sled');
      wrap(FX, 'draw', 'fx'); wrap(FX, 'drawScreen', 'fxScreen'); wrap(UI, 'drawHUD', 'hud');
      wrap(O, 'update', 'simObjects'); wrap(FX, 'update', 'simFx'); // (DL.Loop holds step privately)
    }
    if (sites) {
      // every draw call on the main canvas: flush what is queued (untimed), run it, flush again (timed)
      // and charge the time to the calling source line
      B.S = {};
      const P = CanvasRenderingContext2D.prototype;
      for (const m of ['fill', 'fillRect', 'stroke', 'strokeRect', 'drawImage', 'fillText', 'strokeText', 'clearRect', 'putImageData']) {
        const f = P[m];
        P[m] = function () {
          if (this !== DL.screen.ctx) return f.apply(this, arguments);
          this.getImageData(0, 0, 1, 1);
          const t = B.realNow(), r = f.apply(this, arguments);
          this.getImageData(0, 0, 1, 1);
          const d = B.realNow() - t;
          const st = new Error().stack.split('\n');
          const fr = (i) => (st[i] || '').trim().replace(/^at /, '').replace(/\(?file:\/\/\/.*\/(js\/[^:]+:\d+):\d+\)?/, '$1');
          const k = m + ' ' + fr(2) + '  <- ' + fr(3);
          B.S[k] = (B.S[k] || 0) + d;
          return r;
        };
      }
    }
    B.frame = (flush) => {
      const ctx = DL.screen.ctx, t0 = B.realNow();
      if (B.inject) { const e = t0 + B.inject; while (B.realNow() < e); }
      B.vt += 1000 / 60;
      const cb = B.cb; B.cb = null; cb(B.vt);
      const t1 = B.realNow();
      if (flush) ctx.getImageData(0, 0, 1, 1);
      return [t1 - t0, B.realNow() - t1];
    };
    // run n frames, yielding to the event loop between frames (DOM, GC, timers get their turn)
    B.run = (n, flush) => new Promise((res) => {
      const js = new Float64Array(n), ras = new Float64Array(n), mc = new MessageChannel();
      let i = 0;
      for (const k in B.T) B.T[k] = 0;
      if (B.S) B.S = {};
      mc.port1.onmessage = () => {
        const r = B.frame(flush); js[i] = r[0]; ras[i] = r[1];
        if (++i < n) mc.port2.postMessage(0);
        else { mc.port1.close(); res({ js: Array.from(js), raster: Array.from(ras), parts: Object.assign({}, B.T), sites: B.S ? Object.assign({}, B.S) : null }); }
      };
      mc.port2.postMessage(0);
    });
    B.setup = (scene) => {
      const D = DL.debug, G = DL.Game;
      B.reseed(0xC0FFEE); D.setSeed(4242); D.autopilot(false); D.setTimeScale(1);
      const fly = (o) => { D.skipTo('flight', { dog: 'maple', t: 0.3 }); D.autopilot(true); D.teleport(o); D.setPlayer({ stamina: 99 }); };
      switch (scene) {
        case 'title': D.skipTo('title'); break;
        case 'launch': D.startRun({ dog: 'maple', power: 0.86, jumpQuality: 'perfect' }); break;
        case 'city': D.skipTo('flight', { dog: 'maple', t: 0.3 }); D.autopilot(true); D.setPlayer({ stamina: 99 }); break;
        case 'clouds': fly({ x: 40000, y: 3200, vx: 1500, vy: 300 }); break;
        case 'stratosphere': fly({ x: 60000, y: 7000, vx: 1500, vy: 600 }); break;
        case 'space': fly({ x: 80000, y: 11000, vx: 1500, vy: 200 }); break;
        case 'mountains': fly({ x: 150000, y: 600, vx: 1500, vy: 200 }); break;
        case 'results': D.skipTo('title'); D.skipTo('results', { dog: 'maple', t: 3 }); break;
      }
    };
    // what the scene ended up doing: if A and B differ here they did not run the same workload
    B.fingerprint = () => {
      const w = DL.Game.world, p = w.player;
      return DL.Game.state + ' x' + Math.round(p.x / 10) + ' y' + Math.round(p.y / 10) + ' obj' + (w.objects || []).length;
    };
  }, { breakdown: cfg.breakdown, flush: cfg.flush, sites: cfg.sites });
}

const shotTaken = {};
async function runOnce(browser, dir, side) {
  const ctx = await browser.newContext({ viewport: { width: cfg.size[0], height: cfg.size[1] }, deviceScaleFactor: cfg.dpr });
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.DL_TUTORIAL = 0; }); // no first-run tutorial stops in QA runs
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await page.addInitScript(INIT);
  // --quality auto|high|low: the saved render-quality setting (DL.Render; builds without it just ignore it)
  if (cfg.quality) await page.addInitScript((q) => { try { const k = 'woofwest.settings.v1', s = JSON.parse(localStorage.getItem(k) || '{}'); s.quality = q; localStorage.setItem(k, JSON.stringify(s)); } catch (e) {} }, cfg.quality);
  if (cfg.cpu > 1) { const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: cfg.cpu }); }
  await page.goto(pathToFileURL(path.join(dir, 'index.html')).href);
  await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && window.__bench.cb);
  await pageSetup(page);
  await page.evaluate((x) => { window.__bench.inject = x; }, side === 'B' ? cfg.injectMs : 0);
  const out = {};
  for (const scene of cfg.scenes) {
    await page.evaluate((s) => window.__bench.setup(s), scene);
    await page.evaluate(([n, f]) => window.__bench.run(n, f), [cfg.warmup, cfg.flush]);
    let cdp = null;
    if (cfg.profile) { cdp = await ctx.newCDPSession(page); await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 100 }); await cdp.send('Profiler.start'); }
    const r = await page.evaluate(([n, f]) => window.__bench.run(n, f), [cfg.frames, cfg.flush]);
    if (cdp) {
      const { profile } = await cdp.send('Profiler.stop');
      const self = {}, dt = {};
      profile.timeDeltas.forEach((d, i) => { dt[profile.samples[i]] = (dt[profile.samples[i]] || 0) + d; });
      const parent = {}, byId = {};
      for (const nd of profile.nodes) { byId[nd.id] = nd; for (const c of nd.children || []) parent[c] = nd.id; }
      const name = (cf) => (cf.functionName || '(anon)') + (cf.url ? ' ' + cf.url.replace(/^.*\/(js\/)/, '$1') + ':' + (cf.lineNumber + 1) : '');
      for (const nd of profile.nodes) {
        const cf = nd.callFrame, par = byId[parent[nd.id]];
        // native canvas calls (no url) are labelled with their JS caller
        const k = name(cf) + (!cf.url && par && par.callFrame.url ? '  <- ' + name(par.callFrame) : '');
        self[k] = (self[k] || 0) + (dt[nd.id] || 0);
      }
      r.profile = Object.entries(self).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, us]) => [k, us / 1000 / cfg.frames]);
    }
    r.fingerprint = await page.evaluate(() => window.__bench.fingerprint());
    out[scene] = summarize(r);
    if (cfg.shots && !shotTaken[side + scene]) {
      shotTaken[side + scene] = true;
      const d = path.join(cfg.shots, side); fs.mkdirSync(d, { recursive: true });
      await page.screenshot({ path: path.join(d, scene + '.png') });
    }
    if (r.profile) {
      console.log(`  profile ${scene}: ms per frame, self time`);
      for (const [k, ms] of r.profile) console.log(`    ${ms.toFixed(3).padStart(7)}  ${k}`);
    }
  }
  out._errors = errs.slice(0, 5);
  await ctx.close();
  return out;
}

/* ------------------------------------------------------------------ statistics */
const sum = (a) => a.reduce((x, y) => x + y, 0);
const mean = (a) => sum(a) / a.length;
const q = (a, p) => { const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
function summarize(r) {
  const tot = r.js.map((v, i) => v + r.raster[i]);
  const n = tot.length, parts = {};
  for (const k in r.parts) parts[k] = r.parts[k] / n;
  return {
    mean: mean(tot), p50: q(tot, 0.5), p95: q(tot, 0.95), p99: q(tot, 0.99), max: Math.max(...tot),
    js: mean(r.js), raster: mean(r.raster), over16: tot.filter((v) => v > 1000 / 60).length / n,
    parts, fingerprint: r.fingerprint,
    sites: r.sites ? Object.fromEntries(Object.entries(r.sites).map(([k, v]) => [k, v / n])) : undefined,
  };
}
// t critical values (two-sided 95%) by degrees of freedom
const T95 = [NaN, 12.71, 4.30, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23, 2.20, 2.18, 2.16, 2.14, 2.13, 2.12, 2.11, 2.10, 2.09, 2.09];
const t95 = (df) => T95[Math.min(df, 20)] || 1.96;
// paired comparison on log ratios: mean change and its 95% CI, in %
function pairedDelta(a, b) {
  const d = a.map((x, i) => Math.log(b[i] / x));
  const m = mean(d), n = d.length;
  const sd = n > 1 ? Math.sqrt(sum(d.map((x) => (x - m) ** 2)) / (n - 1)) : 0;
  const h = n > 1 ? t95(n - 1) * sd / Math.sqrt(n) : NaN;
  const pct = (x) => (Math.exp(x) - 1) * 100;
  return { pct: pct(m), lo: pct(m - h), hi: pct(m + h) };
}
const med = (a) => q(a, 0.5);
const cv = (a) => a.length > 1 ? Math.sqrt(sum(a.map((x) => (x - mean(a)) ** 2)) / (a.length - 1)) / mean(a) * 100 : 0;

/* ------------------------------------------------------------------ reporting */
const f2 = (x) => x.toFixed(2).padStart(6);
const sgn = (x) => (x >= 0 ? '+' : '') + x.toFixed(1) + '%';
function reportSingle(res) {
  console.log(`\nms per frame (median of ${res.runs.length} runs; 16.7 ms = 60 fps budget)`);
  console.log('scene          total    p95    p99    js  raster  >16.7ms  run-to-run');
  const means = [];
  for (const s of res.config.scenes) {
    const g = (k) => med(res.runs.map((r) => r[s][k]));
    means.push(g('mean'));
    console.log(`${s.padEnd(13)} ${f2(g('mean'))} ${f2(g('p95'))} ${f2(g('p99'))} ${f2(g('js'))} ${f2(g('raster'))}   ${(g('over16') * 100).toFixed(1).padStart(5)}%   ±${cv(res.runs.map((r) => r[s].mean)).toFixed(1)}%`);
  }
  console.log(`${'OVERALL'.padEnd(10)} ${f2(Math.exp(mean(means.map(Math.log))))}  (geometric mean of scene totals)`);
  if (res.config.breakdown) {
    console.log(`\nbreakdown, ms per frame (${res.config.flush ? 'JS + raster per layer' : 'JS only'}, median of runs; the extra flushes inflate the sum a little):`);
    for (const s of res.config.scenes) {
      const keys = Object.keys(res.runs[0][s].parts);
      console.log(' ', s.padEnd(10), keys.map((k) => `${k} ${med(res.runs.map((r) => r[s].parts[k] || 0)).toFixed(2)}`).join('  '));
    }
  }
  if (res.config.sites) {
    console.log('\ncostliest draw calls, ms per frame incl. raster (first run; flushing around every call inflates totals):');
    for (const s of res.config.scenes) {
      const e = Object.entries(res.runs[0][s].sites).sort((a, b) => b[1] - a[1]);
      const tot = e.reduce((a, x) => a + x[1], 0);
      console.log(`  ${s} (sum ${tot.toFixed(2)} ms)`);
      for (const [k, v] of e.slice(0, +opt('top', 14))) console.log(`    ${v.toFixed(2).padStart(6)}  ${k}`);
    }
  }
  console.log('\nscene end states:', res.config.scenes.map((s) => s + ': ' + res.runs[0][s].fingerprint).join(' | '));
  const errs = res.runs.flatMap((r) => r._errors || []);
  if (errs.length) console.log('\npage errors:', [...new Set(errs)]);
}
function reportCompare(A, B, labelA, labelB) {
  const n = Math.min(A.runs.length, B.runs.length);
  console.log(`\nA = ${labelA}\nB = ${labelB}\n${n} paired runs. Change = B vs A; negative = faster. 95% confidence interval in brackets.`);
  console.log('scene           A ms    B ms   mean change                p95 change                verdict');
  const all = [];
  for (const s of A.config.scenes) {
    if (!B.config.scenes.includes(s)) continue;
    const a = A.runs.slice(0, n).map((r) => r[s].mean), b = B.runs.slice(0, n).map((r) => r[s].mean);
    const a95 = A.runs.slice(0, n).map((r) => r[s].p95), b95 = B.runs.slice(0, n).map((r) => r[s].p95);
    const d = pairedDelta(a, b), d95 = pairedDelta(a95, b95);
    all.push(a.map((x, i) => Math.log(b[i] / x)));
    const ci = (d) => `${sgn(d.pct).padStart(7)} [${sgn(d.lo)}, ${sgn(d.hi)}]`.padEnd(26);
    const verdict = !(d.hi < 0 || d.lo > 0) ? 'no clear change' : (d.pct < 0 ? 'FASTER' : 'SLOWER');
    console.log(`${s.padEnd(13)} ${f2(med(a))}  ${f2(med(b))}   ${ci(d)} ${ci(d95)} ${verdict}`);
    const fa = A.runs[0][s].fingerprint, fb = B.runs[0][s].fingerprint;
    if (fa !== fb) console.log(`           ! workload differs (A: ${fa} | B: ${fb}): gameplay changed, compare with care`);
  }
  // overall: per run, mean of scene log-ratios (= geometric mean ratio), then CI across runs
  const per = Array.from({ length: n }, (_, i) => mean(all.map((sc) => sc[i])));
  const m = mean(per), sd = n > 1 ? Math.sqrt(sum(per.map((x) => (x - m) ** 2)) / (n - 1)) : 0, h = t95(n - 1) * sd / Math.sqrt(n);
  const pc = (x) => (Math.exp(x) - 1) * 100;
  console.log(`${'OVERALL'.padEnd(13)}                  ${sgn(pc(m)).padStart(7)} [${sgn(pc(m - h))}, ${sgn(pc(m + h))}]  (geometric mean over scenes)`);
}

/* ------------------------------------------------------------------ build sources */
function gitSha(ref) { return execSync(`git rev-parse --short ${ref}`, { cwd: ROOT }).toString().trim(); }
function dirty() { return execSync('git status --porcelain -- index.html js css assets', { cwd: ROOT }).toString().trim() !== ''; }
function checkout(ref) {
  const sha = gitSha(ref), dir = path.join(os.tmpdir(), 'falk-bench-' + sha);
  if (!fs.existsSync(path.join(dir, 'index.html'))) {
    fs.mkdirSync(dir, { recursive: true });
    execSync(`git archive --format=tar ${sha} | tar -x -C "${dir}" --exclude=legacy`, { cwd: ROOT, shell: '/bin/bash' });
  }
  return { dir, label: `${ref} (${sha})` };
}
const working = () => ({ dir: ROOT, label: `working tree (${gitSha('HEAD')}${dirty() ? ' + uncommitted changes' : ''})` });

async function launch() {
  return chromium.launch({ channel: 'chrome', headless: !flag('headed'), args: ['--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--mute-audio'] });
}
function save(res, file) {
  const dir = path.join(ROOT, 'bench-results');
  const out = file || path.join(dir, new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '-' + res.label.replace(/[^\w.-]+/g, '_').slice(0, 60) + '.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(res, null, 1));
  return out;
}
const meta = () => ({ date: new Date().toISOString(), cpu: os.cpus()[0].model, cores: os.cpus().length, load: os.loadavg()[0] });

/* ------------------------------------------------------------------ main */
console.log(`bench: ${cfg.scenes.length} scenes x ${cfg.frames} frames, ${cfg.size.join('x')} @${cfg.dpr}x${cfg.cpu > 1 ? `, CPU throttled ${cfg.cpu}x` : ''}${cfg.quality ? `, quality ${cfg.quality}` : ''}${cfg.flush ? '' : ', JS only (no raster flush)'}`);
if (os.loadavg()[0] > os.cpus().length * 0.5) console.log(`warning: machine is busy (load ${os.loadavg()[0].toFixed(1)}); results will be noisier`);

if (flag('compare')) {
  const [fa, fb] = argv.slice(argv.indexOf('--compare') + 1, argv.indexOf('--compare') + 3);
  const A = JSON.parse(fs.readFileSync(fa)), B = JSON.parse(fs.readFileSync(fb));
  console.log('note: comparing saved files is only fair if both were measured on the same machine in similar conditions.');
  reportCompare(A, B, A.label + ' @ ' + A.meta.date, B.label + ' @ ' + B.meta.date);
} else if (opt('base')) {
  const a = checkout(opt('base')), b = opt('head') ? checkout(opt('head')) : working();
  if (cfg.injectMs) b.label += ` + ${cfg.injectMs} ms/frame injected`;
  const A = { label: a.label, config: cfg, meta: meta(), runs: [] }, B = { label: b.label, config: cfg, meta: meta(), runs: [] };
  const browser = await launch();
  await runOnce(browser, b.dir, 'B'); // warm the browser/disk cache (discarded)
  for (let i = 0; i < cfg.runs; i++) {
    // ABBA ordering cancels slow drift (thermal, background load)
    const order = i % 2 ? ['B', 'A'] : ['A', 'B'];
    for (const side of order) {
      const t = Date.now();
      (side === 'A' ? A : B).runs.push(await runOnce(browser, side === 'A' ? a.dir : b.dir, side));
      process.stdout.write(`  pair ${i + 1}/${cfg.runs} ${side} ${((Date.now() - t) / 1000).toFixed(1)}s\n`);
    }
  }
  await browser.close();
  reportCompare(A, B, a.label, b.label);
  console.log('\nsaved', path.relative(ROOT, save(A)), 'and', path.relative(ROOT, save(B)));
} else {
  const b = working();
  const res = { label: b.label, config: cfg, meta: meta(), runs: [] };
  const browser = await launch();
  await runOnce(browser, b.dir, 'A'); // warm-up run (discarded)
  for (let i = 0; i < cfg.runs; i++) {
    const t = Date.now();
    res.runs.push(await runOnce(browser, b.dir, 'A'));
    process.stdout.write(`  run ${i + 1}/${cfg.runs} ${((Date.now() - t) / 1000).toFixed(1)}s\n`);
  }
  await browser.close();
  reportSingle(res);
  console.log('\nsaved', path.relative(ROOT, save(res, opt('out'))));
}
