/* =====================================================================
 * debug.js  (owner: Core/Architect)
 * window.DL.debug — automation/test hooks. Always installed (harmless).
 * ?debug=1 additionally shows an on-screen overlay with the snapshot.
 *
 *   setSeed(n|null)              fixed seed for subsequent runs
 *   startRun({dog, power, jumpQuality, seed, autopilot})
 *                                power 0..1 locks the gauge immediately;
 *                                jumpQuality 'perfect'|'good'|'early'|'missed' auto-jumps
 *   skipTo(state, opts)          'title'|'select'|'gauge'|'ramp'|'cue'|'flight'|'results'|'scores'
 *   fastForward(seconds)         run the simulation synchronously (no rendering)
 *   teleport({x, y, vx, vy})     moves the player (switches to flight if needed)
 *   spawn(type, x, y, opts)      DL.Objects.spawn on the current world
 *   clearObjects(keepSpawning)   wipe world objects + disable procedural spawning (isolated tests)
 *   setPlayer({...})             assign arbitrary player fields (stamina, wings, cold...)
 *   setTimeScale(s)              simulation speed multiplier (1 = normal)
 *   autopilot(on)                sensible automatic gauge/jump/flap inputs
 *   getSnapshot()                plain-object summary for assertions
 *   forceEnd(kind)               'landed' | 'splat' | 'kaboom'
 *   finishNow()                  skip the end-of-run delay -> results
 *   simulate(n, opts)            run n full autopilot runs headlessly, returns stats
 *                                (opts.maxTime game s per run, default 3600: a run still going is
 *                                cut off and reported as ending 'cap' with its real distance)
 *   worldHash(world?)            FNV-1a hash of the gameplay state (player, stats, flags, objects):
 *                                equal hashes = identical runs (tools/qa_determinism.mjs)
 *   clearStorage()
 *   eventLog                     [{name, t}] of emitted events (cap 3000)
 * ===================================================================== */
(function () {
  'use strict';
  var DL = window.DL, CFG = DL.CFG, U = DL.U, G = DL.Game, E = DL.events, Input = DL.Input;
  var D = (DL.debug = DL.debug || {});
  D.logEvents = true;
  D.eventLog = [];
  D.errors = [];
  D.seed = null;
  var auto = false;

  // cap the event log
  E.on('state', function () { if (D.eventLog.length > 3000) D.eventLog.splice(0, 1000); });
  window.addEventListener('error', function (e) { D.errors.push(String(e.message)); });

  D.setSeed = function (s) { D.seed = s == null ? null : s >>> 0; return D.seed; };

  D.startRun = function (o) {
    o = o || {};
    var seed = o.seed != null ? o.seed : D.seed;
    var so = seed != null ? { seed: seed } : {};
    if (o.player) so.player = true;   // as if started from the UI: player helpers from saved state (tests only)
    if (o.assist) so.assist = o.assist;
    G.startRun(o.dog || 'maple', so);
    var w = G.world;
    if (o.jumpQuality) w.debugJump = o.jumpQuality;
    if (o.autopilot != null) D.autopilot(o.autopilot);
    if (o.power != null) {
      G.lockGauge(o.power);
      w.gauge.lockT = 10; // skip the wind-up
    }
    return D.getSnapshot();
  };

  D.fastForward = function (seconds, until) {
    var n = Math.round(seconds / CFG.STEP);
    for (var i = 0; i < n; i++) {
      G.step(CFG.STEP);
      if (until && until(G)) break;
    }
    return D.getSnapshot();
  };

  D.skipTo = function (state, o) {
    o = o || {};
    switch (state) {
      case 'title': G.toTitle(); break;
      case 'select': G.toSelect(); break;
      case 'gauge': D.startRun({ dog: o.dog }); break;
      case 'ramp':
        D.startRun({ dog: o.dog, power: o.power != null ? o.power : 0.86 });
        D.fastForward(0.05);
        break;
      case 'cue':
        D.startRun({ dog: o.dog, power: o.power != null ? o.power : 0.86 });
        D.fastForward(10, function () { return G.world.ramp.cue; });
        break;
      case 'flight':
        D.startRun({ dog: o.dog, power: o.power != null ? o.power : 0.86, jumpQuality: o.jumpQuality || 'perfect' });
        D.fastForward(15, function () { return G.state === 'flight'; });
        if (o.t) D.fastForward(o.t);
        break;
      case 'results':
        if (G.state !== 'flight' && G.state !== 'end') D.skipTo('flight', o);
        if (G.state === 'flight') G.endRun(o.ending || 'landed');
        D.finishNow();
        break;
      case 'scores':
        DL.UI.show('scores', { from: 'title' });
        break;
    }
    return D.getSnapshot();
  };

  D.finishNow = function () {
    if (G.state === 'end') { G.world.endTimer = 0; G.realUpdateNow && G.realUpdateNow(); }
    return D.getSnapshot();
  };

  D.teleport = function (o) {
    var w = G.world, p = w.player;
    if (G.state !== 'flight') {
      if (G.state !== 'gauge' && G.state !== 'ramp') G.startRun(w.dogId, D.seed != null ? { seed: D.seed } : {});
      w = G.world; p = w.player;
      w.sled.free = true;
      p.mode = 'fly';
      G.setState('flight');
    }
    if (o.x != null) p.x = p.px = o.x;
    if (o.y != null) p.y = p.py = o.y;
    if (o.vx != null) p.vx = o.vx;
    if (o.vy != null) p.vy = o.vy;
    p.onGround = false;
    // signposts already behind the teleport target count as passed (no stale banners in test shots)
    CFG.SIGNPOSTS.forEach(function (s) { if (U.fromKm(s.km) < p.x) w.flags.signposts[s.name] = true; });
    G.updateCamera(0, true);
    w.cam.px = w.cam.x; w.cam.py = w.cam.y; w.cam.pzoom = w.cam.zoom;
    return D.getSnapshot();
  };

  D.setPlayer = function (o) { var p = G.world.player; for (var k in o) p[k] = o[k]; return D.getSnapshot(); };
  D.spawn = function (type, x, y, opts) { var ob = DL.Objects.spawn(G.world, type, x, y, opts); return { id: ob.id, type: ob.type, x: ob.x, y: ob.y }; };
  /** Remove all world objects (except craters) and stop procedural spawning for this run (isolated tests). */
  D.clearObjects = function (keepSpawning) {
    var w = G.world;
    DL.Objects.update(0, w); // make sure chunks up to the look-ahead exist, then wipe them
    w.objects = (w.objects || []).filter(function (o) { return o.type === 'crater'; });
    w.noSpawn = !keepSpawning;
    return D.getSnapshot();
  };
  D.setTimeScale = function (s) { G.debugTimeScale = s; return s; };
  D.forceEnd = function (kind) {
    if (G.state !== 'flight') return D.getSnapshot();
    if (kind === 'splat' || kind === 'kaboom') G.crash(kind); else G.endRun(kind || 'landed');
    return D.getSnapshot();
  };
  D.clearStorage = function () { try { localStorage.clear(); } catch (e) {} };

  /* ------------------------------------------------------------ autopilot */
  D.autopilot = function (on) { auto = !!on; return auto; };
  function autoStep(dt, w) {
    if (!auto || G.paused) return;
    var p = w.player;
    if (G.state === 'gauge' && !w.gauge.locked) {
      var mid = (CFG.SWEET_MIN + CFG.SWEET_MAX) / 2;
      if (Math.abs(w.gauge.value - mid) < 0.03) Input.press('action');
    } else if (G.state === 'ramp') {
      if (w.ramp.cue && !w.ramp.jumped && !w.ramp.early && w.ramp.ttl < G.jumpPerfectMid()) Input.press('action');
    } else if (G.state === 'flight') {
      if (p.frozen > 0) { if (w.rng.next() < 0.1) Input.press('action'); return; } // seeded: same seed, same run
      if (p.flapCd > 0 || p.tow) return;
      // fireball: flap it out (CFG.METEOR_FLAPS flaps at a normal flap's stamina), as the HUD tells a player to
      if (p.meteor) { if (p.stamina >= CFG.FLAP_COST * w.dog.stats.flapCost) Input.press('action'); return; }
      // holes: follow the game's own hole check (p.holeRisk = the HUD "HOP!" cue): flap over it
      if (p.holeRisk && (p.vy < 0 || p.onGround)) { if (p.stamina >= CFG.FLAP_COST * w.dog.stats.flapCost) Input.press('action'); return; }
      if (p.heat > 0.25 && p.stamina > CFG.FLAP_COST) { Input.press('action'); return; }
      if (p.vy < -300 && p.y > CFG.LOW_ZONE && p.y < 900 && p.stamina > 45) Input.press('action');
      else if (p.onGround && p.stamina > 30) Input.press('action');
    }
  }
  G.hooks.preStep.push(autoStep);

  /* ------------------------------------------------------------ snapshot */
  D.getSnapshot = function () {
    var w = G.world, p = w.player;
    var counts = {};
    (w.objects || []).forEach(function (o) { counts[o.type] = (counts[o.type] || 0) + 1; });
    return {
      state: G.state, paused: G.paused, seed: w.seed, dog: w.dogId,
      x: p.x, y: p.y, vx: p.vx, vy: p.vy, speed: Math.hypot(p.vx, p.vy),
      dist: Math.max(0, p.x), distKm: U.toKm(Math.max(0, p.x)), alt: p.y, altM: U.toM(p.y),
      mode: p.mode, stamina: p.stamina, spaceT: p.spaceT || 0,
      flags: {
        meteor: p.meteor, heat: p.heat, frozen: p.frozen, cold: p.cold, wings: p.wings, stun: p.stun,
        tow: p.tow ? p.tow.kind : null, boost: p.boost ? p.boost.kind : null, 
        onGround: p.onGround, inSpace: w.flags.inSpace, ufoUsed: w.flags.ufoUsed,
        milestones: Object.keys(w.flags.milestones), signposts: Object.keys(w.flags.signposts)
      },
      gauge: { value: w.gauge.value, locked: w.gauge.locked, sweet: w.gauge.sweet },
      ramp: { s: w.ramp.s, v: w.ramp.v, ttl: w.ramp.ttl, cue: w.ramp.cue, jumped: w.ramp.jumped, quality: w.ramp.quality },
      stats: JSON.parse(JSON.stringify(w.stats)),
      runTime: w.runTime,
      result: w.result ? JSON.parse(JSON.stringify(w.result)) : null,
      objects: counts,
      fps: DL.Loop.fps, timeScale: G.timeScale(),
      errors: D.errors.slice(), renderErrors: G.renderErrors || 0
    };
  };

  /* ------------------------------------------------------------ determinism */
  // Hash of everything that decides how a run plays out (cosmetic state like particles, the camera or the Santa
  // hat is left out). Numbers are hashed at full precision: one ulp of drift changes the hash.
  var PKEYS = ['x', 'y', 'vx', 'vy', 'angle', 'mode', 'onGround', 'stamina', 'flapCd', 'fallT', 'heat', 'meteor', 'meteorFlaps',
    'fromOrbit', 'cold', 'frozen', 'wings', 'wingsN', 'stun', 'tumble', 'spin', 'updraft', 'crashed', 'spaceT', 'helmet', 'oxygen',
    'blackout', 'holeRisk', 'doomed'];
  var OKEYS = ['type', 'x', 'y', 'vx', 'vy', 'used', 'phase', 'w', 'h', 'r', 'seed', 'variant', 'golden', 'warn'];
  D.worldHash = function (w) {
    w = w || G.world;
    var h = 0x811c9dc5, p = w.player, i, k;
    function add(v) {
      var s = typeof v === 'number' ? (v === 0 ? '0' : String(v)) : v == null ? '~' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      for (var j = 0; j < s.length; j++) { h ^= s.charCodeAt(j); h = Math.imul(h, 0x01000193); }
      h ^= 124; h = Math.imul(h, 0x01000193);
    }
    add(w.seed); add(w.runTime); add(G.state);
    for (i = 0; i < PKEYS.length; i++) add(p[PKEYS[i]]);
    add(p.boost ? [p.boost.kind, p.boost.t, p.boost.n] : null); add(p.tow ? [p.tow.kind, p.tow.t] : null);
    add(w.stats); add(w.flags); add(w.result ? [w.result.ending, w.result.dist] : null);
    var objs = w.objects || [];
    add(objs.length);
    for (i = 0; i < objs.length; i++) {
      var o = objs[i];
      // (o.id is page-global, so it is left out; o.seed comes from the run's own spawn counter)
      for (k = 0; k < OKEYS.length; k++) add(o[OKEYS[k]]);
    }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  };

  /* ------------------------------------------------------------ simulate */
  // Headless balance testing: n autopilot runs (or o.policy: 'none' for no input). There is no run time limit in
  // the game, so each run is cut off after o.maxTime game seconds (default 3600): such a run reports ending 'cap'
  // with the distance it had reached (QA tools fail on it rather than count it as a 0 km run).
  D.SIM_MAX_TIME = 3600;
  D.simulate = function (n, o) {
    o = o || {};
    var out = [], prevAuto = auto, maxSteps = Math.round((o.maxTime || D.SIM_MAX_TIME) / CFG.STEP);
    for (var i = 0; i < n; i++) {
      var seed = (o.seed || 1000) + i * 7919;
      D.startRun({ dog: o.dog || DL.Dogs.list[i % DL.Dogs.list.length].id, seed: seed, power: o.power != null ? o.power : 0.86, jumpQuality: o.jumpQuality || 'perfect' });
      auto = o.policy !== 'none';
      var steps = 0;
      while ((G.state === 'gauge' || G.state === 'ramp' || G.state === 'flight') && steps < maxSteps) { G.step(CFG.STEP); steps++; }
      var w = G.world, r = w.result, dist = r ? r.dist : Math.max(0, w.player.x);
      out.push({ seed: seed, dog: w.dogId, ending: r ? r.ending : 'cap', km: +U.toKm(dist).toFixed(2), time: +w.runTime.toFixed(1), maxAltM: Math.round(U.toM(w.stats.maxAlt)), presents: w.stats.presents, bounces: w.stats.bounces, milestones: Object.keys(w.flags.milestones).join(','), ufo: w.flags.ufoUsed, satHits: w.stats.satHits || 0, hash: D.worldHash(w) });
    }
    auto = prevAuto;
    G.toTitle();
    return out;
  };

  /* ------------------------------------------------------------ overlay */
  if (/[?&]debug=1/.test(location.search)) {
    var box = document.createElement('pre');
    box.style.cssText = 'position:fixed;left:6px;bottom:6px;margin:0;padding:6px 8px;background:rgba(0,0,0,0.6);color:#9f9;font:11px/1.3 monospace;z-index:99;pointer-events:none;max-width:46vw;white-space:pre-wrap';
    document.body.appendChild(box);
    setInterval(function () {
      var s = D.getSnapshot();
      box.textContent = 'state ' + s.state + ' fps ' + s.fps.toFixed(0) + ' ts ' + s.timeScale.toFixed(2) + '\n' +
        'x ' + s.x.toFixed(0) + ' y ' + s.y.toFixed(0) + ' vx ' + s.vx.toFixed(0) + ' vy ' + s.vy.toFixed(0) + '\n' +
        'mode ' + s.mode + ' stam ' + s.stamina.toFixed(0) + ' heat ' + s.flags.heat.toFixed(2) + ' cold ' + s.flags.cold.toFixed(2) + '\n' +
        'objs ' + JSON.stringify(s.objects);
    }, 200);
  }

  /* ------------------------------------------------------- ?fps counter */
  // ?fps (or ?fps=1; ?fps=0 / ?fps=false = off): a small frame-rate readout, bottom-right corner, ignores taps.
  // Lines: frames per second over the last half second; average / worst frame time in ms; the render level
  // the adaptive scaler picked (tier + device-pixel ratio) and the renderer (gl = WebGL, 2d = 2D canvas); the
  // lowest half-second FPS and the longest single frame since load ("min"), so a short hitch stays visible.
  // The min skips the first 3 s (loading) and time with the tab hidden; DL.debug.fpsMeter.reset() clears it.
  // Short lines keep it narrow beside the stamina bar.
  var fpsParam = new URLSearchParams(location.search).get('fps');
  if (fpsParam !== null && !/^(0|false|off|no)$/i.test(fpsParam)) {
    var fbox = document.createElement('div');
    fbox.id = 'fps-meter';
    fbox.style.cssText = 'position:fixed;right:calc(env(safe-area-inset-right, 0px) + 4px);bottom:calc(env(safe-area-inset-bottom, 0px) + 4px);margin:0;padding:2px 7px;border-radius:6px;background:rgba(0,0,0,0.55);color:#9f9;font:700 11px/1.25 ui-monospace,monospace;text-align:right;z-index:9999;pointer-events:none;white-space:pre';
    document.body.appendChild(fbox);
    var fLast = performance.now(), fAcc = 0, fN = 0, fWorst = 0, fFrom = fLast + 3000, fSkip = false;
    D.fpsMeter = { fps: 0, avgMs: 0, worstMs: 0, minFps: null, maxMs: 0,
      worst: null, worstFrameMs: 0, // {state, events} of the longest frame (= maxMs)
      reset: function () { D.fpsMeter.minFps = null; D.fpsMeter.maxMs = 0; D.fpsMeter.worst = null; D.fpsMeter.worstFrameMs = 0; } };
    // a hidden tab gets no frames (or throttled ones): that window and the next don't count toward the min
    document.addEventListener('visibilitychange', function () { fSkip = true; });
    // where the longest frame happened: the game state + the events emitted during it (DL.debug.eventLog), so a
    // one-off hitch can be traced ("340 ms @ results: results uiScreen"); every frame over 100 ms is also logged
    function frameContext(now, dt) {
      var L = D.eventLog, names = [];
      for (var i = L.length - 1; i >= 0 && L[i].t > now - dt - 30; i--) if (L[i].name !== 'input' && names.indexOf(L[i].name) < 0) names.unshift(L[i].name);
      return { state: (G.paused ? 'paused ' : '') + (G.tutStop ? 'tutorial-stop ' : '') + G.state, events: names };
    }
    function tick(now) {
      var dt = now - fLast;
      fLast = now; fAcc += dt; fN++; if (dt > fWorst) fWorst = dt;
      if (now > fFrom && !fSkip && !document.hidden) {
        if (dt > D.fpsMeter.worstFrameMs) { D.fpsMeter.worstFrameMs = dt; D.fpsMeter.worst = frameContext(now, dt); }
        if (dt > 100) { var fc = frameContext(now, dt); console.info('[fps] ' + Math.round(dt) + ' ms frame @ ' + fc.state + (fc.events.length ? ': ' + fc.events.join(' ') : '')); }
      }
      if (fAcc >= 500) {
        var m = D.fpsMeter, ri = DL.Render && DL.Render.info ? DL.Render.info() : null;
        m.fps = fN * 1000 / fAcc; m.avgMs = fAcc / fN; m.worstMs = fWorst;
        if (fSkip || document.hidden) fSkip = document.hidden;
        else if (now > fFrom) {
          if (m.minFps == null || m.fps < m.minFps) m.minFps = m.fps;
          if (fWorst > m.maxMs) m.maxMs = fWorst;
        }
        fbox.style.color = m.fps >= 55 ? '#9f9' : m.fps >= 40 ? '#ffd60a' : '#ff6b6b';
        fbox.textContent = Math.round(m.fps) + ' FPS\n' + m.avgMs.toFixed(1) + ' / ' + Math.round(fWorst) + ' ms' +
          (ri ? '\n' + ri.tier + ' ' + (+ri.dpr).toFixed(2) + 'x ' + (ri.gl ? 'gl' : '2d') : '') +
          (m.minFps != null ? '\nmin ' + Math.round(m.minFps) + ' FPS / ' + Math.round(m.maxMs) + ' ms' : '') +
          (m.worst && m.maxMs > 0 ? '\n@ ' + m.worst.state + (m.worst.events.length ? ': ' + m.worst.events.slice(-3).join(' ') : '') : '');
        fAcc = 0; fN = 0; fWorst = 0;
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }
})();
