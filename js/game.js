/* =====================================================================
 * game.js  (owner: Core/Architect)
 * Ramp geometry (DL.Ramp), world model, state machine, physics,
 * camera, render pipeline. Specialist modules hook in via DL.events
 * and the module draw/update APIs documented in CONTRACT.md.
 * ===================================================================== */
(function () {
  'use strict';
  var DL = window.DL, CFG = DL.CFG, U = DL.U, E = DL.events, Input = DL.Input;

  /* ================================================================ RAMP */
  // Ski-jump in-run built on the Falkbuilt factory roof. Cubic Bezier from
  // the start tower down to the lip at x = 0 (the roof's west edge).
  var Ramp = (DL.Ramp = (function () {
    var P = [[-1400, 1200], [-900, 820], [-350, 380], [0, 560]];
    var N = 300, pts = [], len = 0, prev = null;
    for (var i = 0; i <= N; i++) {
      var t = i / N, mt = 1 - t;
      var x = mt * mt * mt * P[0][0] + 3 * mt * mt * t * P[1][0] + 3 * mt * t * t * P[2][0] + t * t * t * P[3][0];
      var y = mt * mt * mt * P[0][1] + 3 * mt * mt * t * P[1][1] + 3 * mt * t * t * P[2][1] + t * t * t * P[3][1];
      var dx = 3 * mt * mt * (P[1][0] - P[0][0]) + 6 * mt * t * (P[2][0] - P[1][0]) + 3 * t * t * (P[3][0] - P[2][0]);
      var dy = 3 * mt * mt * (P[1][1] - P[0][1]) + 6 * mt * t * (P[2][1] - P[1][1]) + 3 * t * t * (P[3][1] - P[2][1]);
      if (prev) len += Math.hypot(x - prev.x, y - prev.y);
      prev = { x: x, y: y, angle: Math.atan2(dy, dx), s: len };
      pts.push(prev);
    }
    function at(s) {
      s = U.clamp(s, 0, len);
      var lo = 0, hi = pts.length - 1;
      while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (pts[mid].s < s) lo = mid; else hi = mid; }
      var a = pts[lo], b = pts[hi], k = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
      return { x: U.lerp(a.x, b.x, k), y: U.lerp(a.y, b.y, k), angle: U.lerp(a.angle, b.angle, k), s: s };
    }
    var lowest = pts.reduce(function (m, p) { return p.y < m.y ? p : m; }, pts[0]);
    return {
      control: P,
      pts: pts,            // [{x,y,angle,s}] dense polyline along the deck surface
      length: len,
      at: at,              // at(s) -> {x,y,angle,s}
      start: pts[0],
      lip: pts[pts.length - 1],
      lowest: lowest,
      // building footprint (world units); roof surface at roofY. Lip sits above the west roof edge.
      factory: { x0: -2000, x1: 40, roofY: 420, name: 'FALKBUILT' },
      towerX: P[0][0],
      DECK_OFFSET: 26      // sled runner height above the deck centre line
    };
  })());

  /* ================================================================ GAME */
  var G = (DL.Game = {
    state: 'boot',
    world: null,
    paused: false,
    debugTimeScale: 1,
    cueSlow: 1,
    tutStop: null,     // first-run tutorial: {kind:'jump'|'flap', t (real s shown)} while time is stopped for a tap
    hooks: { preStep: [], postStep: [] },
    view: null
  });

  function gravityScale(y) {
    // thinner air & weaker gravity way up high so space feels floaty
    return 1 - 0.5 * U.smoothstep(CFG.SPACE_Y * 0.55, CFG.SPACE_Y * 1.5, y);
  }
  G.gravityScale = gravityScale;

  function newPlayer() {
    var a = Ramp.start;
    return {
      x: a.x, y: a.y + Ramp.DECK_OFFSET, vx: 0, vy: 0, px: a.x, py: a.y, angle: a.angle, pangle: a.angle,
      mode: 'sled',        // sled | fly | slide | splat | crater | stopped
      onGround: false, stamina: CFG.STAMINA_MAX, flapCd: 0, flapT: 99,
      fallT: 0, heat: 0, meteor: false, meteorFlaps: 0, fromOrbit: false,
      cold: 0, frozen: 0, wings: 0, stun: 0, boost: null, tow: null, updraft: 0,
      tumble: 0, spin: 0, squash: 0, crashed: false, t: 0,
      spaceT: 0,           // continuous s at/above SPACE_Y (held in the hysteresis band, 0 below 0.84*SPACE_Y)
      wingsN: 0,           // stacked angel wings (each one adds CFG/TUNE wings push while p.wings > 0)
      helmet: false,       // astronaut helmet on (on at SPACE_Y, off below 0.84*SPACE_Y; same band as dogs.js)
      oxygen: 1,           // helmet air tank 0..1 (drains in space, see CFG.OXYGEN_*)
      blackout: false      // out of air: no flaps / dashes until back below the helmet line
    };
  }

  function newWorld(dogId, opts) {
    opts = opts || {};
    var seed = opts.seed != null ? opts.seed >>> 0 : ((Date.now() ^ (Math.random() * 1e9)) >>> 0);
    var dog = DL.Dogs.get(dogId);
    var w = {
      seed: seed,
      rng: DL.RNG(seed),
      time: 0, runTime: 0,
      dogId: dog.id, dog: dog,
      player: newPlayer(),
      sled: { x: Ramp.start.x, y: Ramp.start.y + Ramp.DECK_OFFSET, vx: 0, vy: 0, angle: Ramp.start.angle, spin: 0, free: false, px: 0, py: 0 },
      cam: { x: -700, y: 700, zoom: 0.8, px: -700, py: 700, pzoom: 0.8 },
      // logical cameras for simulation decisions (G.simView): never the real one, whose framing depends on the window
      simCams: [{ x: -700, y: 700, zoom: 0.8 }, { x: -700, y: 700, zoom: 0.8 }],
      gauge: { t: 0, value: 0, locked: false, lockT: 0, sweet: false, power: 0 },
      ramp: { phase: 'idle', s: 0, v: 0, pushT: 0, cue: false, cueT: 0, jumped: false, ttl: 99, quality: null },
      stats: { maxAlt: 0, maxSpeed: 0, airTime: 0, bounces: 0, presents: 0, flaps: 0, jumpQuality: null, boosts: 0, sweet: false, power: 0 },
      flags: { milestones: {}, signposts: {}, ufoUsed: false, inSpace: false, meteorWarned: false },
      result: null, endTimer: 0,
      assist: { forgive: false, tutorial: false }, // player helpers (G.startRun opts.player); always off for debug / autopilot / simulate
      tut: { jump: false, flap: false }, // first-run tutorial stops done this run
      why: { blackouts: 0 }, // what happened, for the results card's "what happened -> try this" line (not hashed, no gameplay effect)
      debugJump: null, autopilot: false
    };
    w.sled.px = w.sled.x; w.sled.py = w.sled.y;
    w.player.stamina = CFG.STAMINA_MAX * dog.stats.stamina; // a full bar for this dog (its max scales with the stamina stat)
    return w;
  }
  G.newWorld = newWorld;

  /* ------------------------------------------------------------ states */
  function setState(s, data) {
    var from = G.state;
    G.state = s;
    G.stateT = 0;
    Input.clear();
    E.emit('state', { from: from, to: s, data: data });
  }
  G.setState = setState;

  G.toTitle = function () {
    G.paused = false;
    G.cueSlow = 1; // quitting during the jump cue must not leave the menus in slow-mo
    G.tutStop = null;
    G.world = newWorld(G.world ? G.world.dogId : DL.Dogs.list[0].id, {});
    setState('title');
  };
  G.toSelect = function () {
    G.paused = false;
    G.cueSlow = 1;
    G.tutStop = null;
    if (!G.world || G.state !== 'title') G.world = newWorld(G.world ? G.world.dogId : DL.Dogs.list[0].id, {});
    setState('select');
  };
  /** Start a new run with the given dog: goes to the power gauge. */
  /** Player helpers for a run. They change the sim (an early press becomes a weak jump), so they depend only on
   *  explicit saved state: a run the player starts from the UI (opts.player) gets first-jump forgiveness for the
   *  first CFG.FORGIVE_JUMPS jumps ever; debug / autopilot / simulate runs get none unless
   *  opts.assist says so. */
  function runAssist(opts) {
    var a = { forgive: false, jump: 'off', tutorial: false };
    if (opts.player) {
      try {
        a.jump = DL.Storage.prefs().jumpAssist; // settings: 'off' | 'wide' (early presses held, PERFECT band x1.6) | 'auto'
        a.forgive = (DL.Storage.get('jumps', 0) || 0) < CFG.FORGIVE_JUMPS;
        var force = tutorialOverride();
        a.tutorial = force != null ? force : !DL.Storage.get('tutorial', 0);
      } catch (e) {}
    }
    if (opts.assist) for (var k in opts.assist) a[k] = opts.assist[k];
    return a;
  }
  /** ?tutorial / ?tutorial=1: every player run is a tutorial run (try it out); ?tutorial=0 or window.DL_TUTORIAL = 0
   *  (test harnesses): never. null = go by the saved settings.tutorial. */
  function tutorialOverride() {
    if (window.DL_TUTORIAL != null) return !!window.DL_TUTORIAL;
    var m = /[?&]tutorial(?:=([^&]*))?/.exec(location.search);
    return m ? m[1] !== '0' : null;
  }

  /* ---- first-run tutorial: two time stops that wait for a tap. jump: the sled freezes in the PERFECT band
   * (presses before it are ignored, the cue says GET READY); flap: the first time the dog falls below
   * CFG.TUTORIAL_FLAP_Y. The sim doesn't step while stopped (timeScale 0); the tap that ends the stop stays pending
   * in Input and is consumed by the next step, so it is the jump / the flap. */
  function tutStart(kind) {
    var w = G.world;
    w.tut[kind] = true;
    G.tutStop = { kind: kind, t: 0 };
    Input.consume('action');
    E.emit('tutorial', { kind: kind, phase: 'stop', x: w.player.x, y: w.player.y });
  }
  function tutReal(realDt) {
    var s = G.tutStop;
    if (!s) return;
    s.t += realDt;
    if (s.t < CFG.TUTORIAL_GUARD) { Input.consume('action'); return; } // a press mashed into the stop doesn't count
    if (!Input.peek('action')) return;
    G.tutStop = null;
    if (s.kind === 'flap') tutDone();
    E.emit('tutorial', { kind: s.kind, phase: 'go' });
  }
  function tutDone() {
    try { DL.Storage.set('tutorial', 1); } catch (e) {}
  }
  G.tutorialActive = function () { var w = G.world; return !!(w && w.assist && w.assist.tutorial); };

  G.startRun = function (dogId, opts) {
    G.paused = false;
    G.cueSlow = 1;
    G.tutStop = null;
    opts = opts || {};
    if (opts.seed == null && DL.debug && DL.debug.seed != null) opts.seed = DL.debug.seed;
    G.world = newWorld(dogId || (G.world && G.world.dogId) || DL.Dogs.list[0].id, opts);
    G.world.assist = runAssist(opts);
    if (DL.Objects && DL.Objects.reset) DL.Objects.reset(G.world);
    if (DL.FX && DL.FX.reset) DL.FX.reset();
    E.emit('runStart', { dogId: G.world.dogId, seed: G.world.seed });
    setState('gauge');
    E.emit('gaugeStart', {});
  };
  // FLY AGAIN / RESTART come from the player (results card, pause menu): player helpers apply
  G.playAgain = function () { G.startRun(G.world ? G.world.dogId : null, { player: true }); };

  G.setPaused = function (on) {
    if (!(G.state === 'gauge' || G.state === 'ramp' || G.state === 'flight' || G.state === 'end')) on = false;
    if (G.paused === on) return;
    G.paused = on;
    Input.clear();
    E.emit('pause', { paused: on });
  };
  G.togglePause = function () { G.setPaused(!G.paused); };
  // window blur (alt-tab, notification click...): pause the gauge too, or the needle keeps sweeping unseen
  G.autoPause = function () { if (G.state === 'gauge' || G.state === 'flight' || G.state === 'ramp') G.setPaused(true); };
  G.quitToTitle = function () { G.paused = false; E.emit('pause', { paused: false }); G.toTitle(); };

  E.on('input', function (e) {
    if (e.button === 'pause' && !(DL.UI && DL.UI.modalOpen && DL.UI.modalOpen())) G.togglePause();
  });

  /* ------------------------------------------------------------ gauge */
  function stepGauge(dt) {
    var g = G.world.gauge;
    if (!g.locked) {
      g.t += dt;
      g.value = (1 - Math.cos(g.t * CFG.GAUGE_SPEED * Math.PI)) / 2;
      // presses in the first GAUGE_INPUT_GUARD s are dropped: a key mashed through the crash + results card would
      // otherwise lock the needle at the very bottom 40-90 ms after the gauge opens
      if (Input.consume('action') && g.t >= CFG.GAUGE_INPUT_GUARD) lockGauge(g.value);
    } else {
      g.lockT += dt;
      if (g.lockT > 0.55) {
        setState('ramp');
        startRide();
      }
    }
  }
  function lockGauge(value) {
    var w = G.world, g = w.gauge;
    g.locked = true; g.lockT = 0; g.value = value;
    g.sweet = value >= CFG.SWEET_MIN && value <= CFG.SWEET_MAX;
    g.power = value;
    w.stats.sweet = g.sweet; w.stats.power = value;
    E.emit('gaugeLock', { power: value, sweet: g.sweet });
  }
  G.lockGauge = lockGauge;

  /* ------------------------------------------------------------ ramp */
  function startRide() {
    var w = G.world, g = w.gauge, r = w.ramp;
    var push = U.lerp(CFG.PUSH_MIN, CFG.PUSH_MAX, g.power) * (g.sweet ? CFG.SWEET_BONUS : 1) * w.dog.stats.ramp;
    // the sled starts from a standstill: the push is a strong shove spread over the first RAMP_PUSH_TIME s
    // (it used to set the full push speed instantly, so the HUD read ~90 km/h on the very first frame)
    r.phase = 'ride'; r.v = 0; r.s = 0; r.push = push; r.pushT = 0;
    w.player.mode = 'sled';
    try { DL.Storage.incTodayFlights(w.dogId); } catch (e) { console.error(e); }
    E.emit('launch', { power: g.power, sweet: g.sweet, speed: push, dogId: w.dogId });
  }

  function placeOnRamp(s) {
    var w = G.world, a = Ramp.at(s), p = w.player, sl = w.sled;
    var nx = -Math.sin(a.angle), ny = Math.cos(a.angle);
    sl.x = a.x + nx * Ramp.DECK_OFFSET; sl.y = a.y + ny * Ramp.DECK_OFFSET; sl.angle = a.angle;
    p.x = sl.x; p.y = sl.y; p.angle = a.angle;
    return a;
  }

  function stepRamp(dt) {
    var w = G.world, r = w.ramp, p = w.player, L = Ramp.length;
    var a = Ramp.at(r.s);
    var pushA = 0;
    if (r.push && r.pushT < CFG.RAMP_PUSH_TIME) { pushA = r.push * CFG.RAMP_PUSH_GAIN / CFG.RAMP_PUSH_TIME; r.pushT += dt; }
    r.v += (pushA - CFG.GRAVITY * Math.sin(a.angle) - CFG.RAMP_FRICTION * r.v) * dt;
    r.v = Math.max(r.v, 10);
    r.s += r.v * dt;
    r.ttl = (L - r.s) / r.v;
    p.vx = Math.cos(a.angle) * r.v; p.vy = Math.sin(a.angle) * r.v;
    if (!r.cue && r.ttl < CFG.JUMP_CUE_TIME) {
      r.cue = true;
      E.emit('jumpCue', { ttl: r.ttl, x: p.x, y: p.y });
    }
    if (r.cue) r.cueT += dt;
    var pressed = Input.consume('action');
    var tutJump = w.assist.tutorial && !w.tut.jump;
    if (tutJump && pressed) {
      // tutorial: presses before the stop don't jump (or get held); the cue says GET READY, time stops at the lip
      pressed = false;
      if (r.cue) E.emit('tutorial', { kind: 'jump', phase: 'wait', ttl: r.ttl });
    }
    if (w.debugJump && r.cue && !r.jumped) {
      var q = w.debugJump;
      if ((q === 'perfect' && r.ttl < G.jumpPerfectMid()) ||
          (q === 'good' && r.ttl < CFG.JUMP_GOOD_TIME * 0.7) ||
          (q === 'early' && r.ttl < CFG.JUMP_CUE_TIME * 0.95)) pressed = true;
      if (q === 'missed') pressed = false;
    }
    if (pressed && r.cue && !r.jumped && !r.early) {
      // PERFECT is a narrow band just before the lip (~80 ms real); a hair later is a forgiving
      // late GOOD rather than a miss; before JUMP_GOOD_TIME it's EARLY, which is as fatal as a miss:
      // the jump is wasted (no second try), the dog slides on and falls off the lip
      var LATE = CFG.JUMP_LATE_TIME || 0, PT = CFG.JUMP_PERFECT_TIME * (w.assist.jump === 'wide' ? CFG.ASSIST_PERFECT_K : 1);
      var quality = r.ttl > CFG.JUMP_GOOD_TIME ? 'early' : (r.ttl <= PT && r.ttl >= LATE) ? 'perfect' : 'good';
      if (quality === 'early' && (w.assist.forgive || w.assist.jump !== 'off')) {
        // first jumps ever / jump assist on: hold the early press and jump (WEAK) as soon as the GOOD window opens
        r.held = true; w.why.pressTtl = r.ttl;
      } else if (quality === 'early') {
        r.early = true; r.quality = 'early'; w.why.pressTtl = r.ttl;
        E.emit('earlyJump', { x: p.x, y: p.y, ttl: r.ttl });
      } else {
        placeOnRamp(r.s);
        doJump(quality, a, quality === 'good' && r.ttl < LATE, G.jumpAccuracy(r.ttl));
        return;
      }
    }
    // jump assist 'auto': no press by ASSIST_AUTO_TTL before the lip -> the game jumps for you (a GOOD jump)
    if (w.assist.jump === 'auto' && !tutJump && r.cue && !r.jumped && !r.early && !r.held && r.ttl <= CFG.ASSIST_AUTO_TTL) {
      r.autoJump = true;
      placeOnRamp(r.s);
      doJump('good', a, false, G.jumpAccuracy(r.ttl));
      return;
    }
    if (r.held && !r.jumped && r.ttl <= CFG.JUMP_GOOD_TIME) {
      r.forgiven = true; r.held = false;
      placeOnRamp(r.s);
      doJump('good', a, false, G.jumpAccuracy(r.ttl));
      return;
    }
    if (r.s >= L) {
      placeOnRamp(L);
      doMissed(r.early);
      return;
    }
    placeOnRamp(r.s);
    G.cueSlow = r.cue && !r.early ? CFG.CUE_SLOWMO : 1;
    // tutorial stop just before the PERFECT band's centre: ttl drops ~1 STEP per step, so the tap that ends the
    // stop is judged on the next step, right in the middle of the band
    if (tutJump && r.cue && !r.jumped && r.ttl <= G.jumpPerfectMid() + CFG.STEP * 1.5) tutStart('jump');
  }

  function takeoffCommon(quality) {
    var w = G.world, p = w.player, sl = w.sled;
    G.cueSlow = 1;
    w.ramp.jumped = true; w.ramp.quality = quality;
    w.stats.jumpQuality = quality;
    p.mode = 'fly';
    sl.free = true;
    setState('flight');
  }

  /** Timing accuracy 0..1 of a jump pressed at ttl (1 = PERFECT band; GOOD presses scale down to 0 at the
   *  start of the GOOD window; a hair late 0.95 -> 0.55 at the lip; EARLY 0). */
  G.jumpAccuracy = function (ttl) {
    var PT = CFG.JUMP_PERFECT_TIME, LT = CFG.JUMP_LATE_TIME || 0, GT = CFG.JUMP_GOOD_TIME;
    if (ttl > GT) return 0;
    if (ttl >= LT && ttl <= PT) return 1;
    if (ttl > PT) return U.clamp(1 - (ttl - PT) / (GT - PT), 0, 1);
    return LT > 0 ? U.clamp(0.55 + 0.4 * ttl / LT, 0.55, 0.95) : 0.55;
  };
  /** Jump tier label for an accuracy: PERFECT / GREAT / GOOD / WEAK. */
  G.jumpTier = function (quality, acc) {
    if (quality !== 'good') return quality;
    return acc >= 0.7 ? 'great' : acc >= 0.35 ? 'good' : 'weak';
  };

  function doJump(quality, a, late, acc) {
    var w = G.world, p = w.player, r = w.ramp, dog = w.dog.stats, sl = w.sled;
    acc = quality === 'perfect' ? 1 : acc != null ? acc : 0.5;
    var good = quality === 'good';
    var speed = r.v * (good ? U.lerp(CFG.JUMP_GOOD_MULT[0], CFG.JUMP_GOOD_MULT[1], acc) : CFG.JUMP_MULT[quality]);
    var nx = -Math.sin(a.angle), ny = Math.cos(a.angle);
    var kick = (good ? U.lerp(CFG.JUMP_GOOD_KICK[0], CFG.JUMP_GOOD_KICK[1], acc) : CFG.JUMP_KICK[quality]) * dog.jump;
    var tier = G.jumpTier(quality, acc);
    r.acc = acc; r.tier = tier; w.stats.jumpAcc = acc; w.stats.jumpTier = tier;
    p.vx = Math.cos(a.angle) * speed + nx * kick;
    p.vy = Math.sin(a.angle) * speed + ny * kick;
    p.y += 10;
    sl.vx = Math.cos(a.angle) * r.v * 0.9; sl.vy = Math.sin(a.angle) * r.v * 0.9 - 100; sl.spin = 2.5;
    takeoffCommon(quality);
    E.emit('jump', { quality: quality, tier: tier, acc: acc, late: !!late, forgiven: !!r.forgiven, x: p.x, y: p.y, speed: speed, vx: p.vx, vy: p.vy });
    // (the guided tutorial jump doesn't use up a forgiven one)
    if (w.assist.forgive && !w.assist.tutorial) { try { DL.Storage.set('jumps', (DL.Storage.get('jumps', 0) || 0) + 1); } catch (e) {} }
    if (quality === 'perfect') {
      p.slip = { t: CFG.PERFECT_SLIP.t, ax: CFG.PERFECT_SLIP.ax };
      E.emit('perfectJump', { x: p.x, y: p.y, speed: speed });
    } else if (good && acc > CFG.JUMP_SLIP_FROM) {
      // near-perfect: part of the PERFECT forward push (up to ~60 % of it just outside the band)
      var sk = (acc - CFG.JUMP_SLIP_FROM) / (1 - CFG.JUMP_SLIP_FROM) * 0.6;
      p.slip = { t: CFG.PERFECT_SLIP.t * (0.5 + 0.5 * sk), ax: CFG.PERFECT_SLIP.ax * sk };
    }
    E.emit('takeoff', { quality: quality, late: !!late, x: p.x, y: p.y, vx: p.vx, vy: p.vy });
  }
  /** ttl (game s) at the centre of the PERFECT band (autopilot / debug jumps aim here). */
  G.jumpPerfectMid = function () { return (CFG.JUMP_PERFECT_TIME + (CFG.JUMP_LATE_TIME || 0)) / 2; };

  function doMissed(early) {
    var w = G.world, p = w.player, r = w.ramp, sl = w.sled;
    var speed = r.v * CFG.JUMP_MULT.missed;
    p.vx = speed; p.vy = 40;
    // a missed jump is fatal: the dog tumbles off the roof, can't flap / dash / grab anything and SPLATs
    // face-first into the snow where it lands (crash 'splat', cause 'roof')
    p.tumble = 30; p.spin = 7; p.doomed = true;
    sl.vx = speed * 0.95; sl.vy = 20; sl.spin = 4;
    takeoffCommon(early ? 'early' : 'missed');
    E.emit('missedJump', { x: p.x, y: p.y, speed: speed, early: !!early });
    E.emit('takeoff', { quality: 'missed', x: p.x, y: p.y, vx: p.vx, vy: p.vy });
  }

  /* ------------------------------------------------------------ flight */
  function flap() {
    var w = G.world, p = w.player, dog = w.dog.stats;
    if (p.flapCd > 0 || p.stun > 0 || p.tumble > 0 || p.doomed) return;
    if (p.blackout) { E.emit('flapFail', { x: p.x, y: p.y, blackout: true }); p.flapCd = 0.35; return; }
    var cost = p.wings > 0 ? 0 : CFG.FLAP_COST * dog.flapCost;
    var vy = Math.max(p.vy, 0) * 0.35 + CFG.FLAP_VY * dog.flap * (p.wings > 0 ? 1.15 : 1);
    // already rising faster than a flap would (e.g. right after a trampoline bounce): no flap, no cost
    if (vy <= p.vy) return;
    if (p.stamina < cost) { E.emit('flapFail', { x: p.x, y: p.y }); p.flapCd = 0.25; return; }
    p.stamina -= cost;
    p.vy = vy;
    p.vx += CFG.FLAP_VX;
    p.flapCd = CFG.FLAP_COOLDOWN;
    p.flapT = 0;
    p.fallT = 0;
    p.onGround = false;
    w.stats.flaps++;
    E.emit('flap', { x: p.x, y: p.y, stamina: p.stamina, wings: p.wings > 0 });
  }
  G.flap = flap;

  /** Flap while a meteor: costs a normal flap's stamina and brakes the fall; CFG.METEOR_FLAPS of them put the
   *  fire out (meteorOut) and pop the dog back up like a flap. */
  function meteorFlap() {
    var w = G.world, p = w.player, dog = w.dog.stats;
    if (p.flapCd > 0) return;
    var cost = CFG.FLAP_COST * dog.flapCost;
    if (p.stamina < cost) { E.emit('flapFail', { x: p.x, y: p.y }); p.flapCd = 0.25; return; }
    p.stamina -= cost;
    p.flapCd = CFG.FLAP_COOLDOWN; p.flapT = 0;
    w.stats.flaps++;
    p.meteorFlaps = (p.meteorFlaps || 0) + 1;
    var need = CFG.METEOR_FLAPS;
    if (p.meteorFlaps >= need) {
      p.meteor = false; p.meteorFlaps = 0; p.fallT = 0; p.heat = 0; w.flags.meteorWarned = false;
      rescueAir(p); // still up in the helmet band with an empty tank: don't black out again in the same step
      p.vy = CFG.FLAP_VY * dog.flap;
      E.emit('flap', { x: p.x, y: p.y, stamina: p.stamina, wings: false });
      E.emit('meteorOut', { x: p.x, y: p.y });
    } else {
      p.vy *= CFG.METEOR_FLAP_BRAKE;
      E.emit('flap', { x: p.x, y: p.y, stamina: p.stamina, wings: false });
      E.emit('meteorFlap', { x: p.x, y: p.y, n: p.meteorFlaps, need: need });
    }
  }

  // ---- hole safety (SPLAT fix). Predicted touchdown x falling from p.y with vertical speed vy.
  function touchdownX(p, vy, g) {
    var t = (vy + Math.sqrt(Math.max(0, vy * vy + 2 * g * Math.max(0, p.y)))) / Math.max(1, g);
    return p.x + p.vx * t;
  }
  /** Hole check for the landing path: the hole the fall (bounce / slide) would come down in, or touch down
   *  just short of (touching down just before a hole slides you in), else null. */
  function holeCheck(w, p) {
    var list = w.objects;
    if (!list || !list.length || p.onGround) return null;
    var dog = w.dog.stats;
    var g = CFG.GRAVITY * gravityScale(p.y) * (p.wings > 0 ? 0.38 : 1) * (p.frozen > 0 ? 1.3 : 1) * dog.weight;
    var xb = touchdownX(p, p.vy, g);
    var before = 70 + 0.1 * Math.max(0, p.vx), after = 40;
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (o.type !== 'hole') continue;
      var h0 = o.x - o.w / 2, h1 = o.x + o.w / 2;
      if (h1 + after < p.x) continue;
      if ((p.x > h0 - 20 && p.x < h1) || (xb > h0 - before && xb < h1 + after)) return o;
    }
    return null;
  }
  /** Sliding on the ground: the hole the slide reaches within ~0.7 s, else null. */
  function holeAheadOnGround(w, p) {
    var list = w.objects || [], reach = 60 + p.vx * 0.7;
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (o.type === 'hole' && o.x + o.w / 2 > p.x && o.x - o.w / 2 - p.x < reach) return o;
    }
    return null;
  }
  /** The hole the current fall would come down in, else null (debug/tests). */
  G.holeInPath = function () { var w = G.world; return w && w.player ? holeCheck(w, w.player) : null; };

  function crash(kind, cause) {
    var w = G.world, p = w.player;
    if (p.crashed) return;
    p.crashed = true; w.crashCause = cause || null;
    w.why.slide = !!p.onGround; w.why.stamina = p.stamina; w.why.meteorFlaps = p.meteorFlaps || 0;
    p.mode = kind === 'kaboom' ? 'crater' : 'splat';
    var vx = p.vx, vy = p.vy;
    p.vx = 0; p.vy = 0; p.y = kind === 'splat' ? -18 : 0;
    // heat is only recomputed in stepFlight: clear it, or the heat vignette / HUD heat bar stay on through end + results
    p.meteor = false; p.heat = 0; p.fallT = 0; p.tow = null; p.boost = null; p.slip = null; p.spirit = null; p.launch = null;
    p.wings = 0; p.wingsN = 0; p.blackout = false;
    if (kind === 'kaboom' && DL.Objects && DL.Objects.addCrater) DL.Objects.addCrater(w, p.x);
    E.emit('crash', { kind: kind, cause: cause || null, x: p.x, y: 0, vx: vx, vy: vy });
    endRun(kind);
  }
  G.crash = crash;

  function endRun(ending) {
    var w = G.world, p = w.player;
    if (G.state === 'end' || G.state === 'results') return;
    w.result = {
      ending: ending,                    // 'landed' | 'splat' | 'kaboom' | 'timeout'
      cause: w.crashCause || null,       // 'roof' = missed the jump (splat off the roof), 'mud' = stuck in a mud patch, else null
      dist: Math.max(0, p.x),
      dogId: w.dogId, dogName: w.dog.name,
      maxAlt: w.stats.maxAlt, maxSpeed: w.stats.maxSpeed, airTime: w.stats.airTime,
      presents: w.stats.presents, bounces: w.stats.bounces, flaps: w.stats.flaps,
      jumpQuality: w.stats.jumpQuality, jumpAcc: w.stats.jumpAcc, jumpTier: w.stats.jumpTier, sweet: w.stats.sweet, runTime: w.runTime,
      milestones: Object.keys(w.flags.milestones),
      assist: w.assist.jump !== 'off' ? w.assist.jump : w.ramp.forgiven ? 'forgiven' : null, // jump helper used this run
      why: whyInfo(w)
    };
    w.endTimer = CFG.END_DELAY;
    setState('end');
    E.emit('runEnd', w.result);
  }
  G.endRun = endRun;

  /** Details for the results card's "what happened -> try this" line. */
  function whyInfo(w) {
    var p = w.player, y = w.why || {}, cost = CFG.FLAP_COST * w.dog.stats.flapCost, st = p.crashed ? y.stamina : p.stamina;
    return {
      earlyMs: y.pressTtl != null ? Math.round((y.pressTtl - CFG.JUMP_GOOD_TIME) / CFG.CUE_SLOWMO * 1000) : null, // real ms before the GOOD window
      lateMs: y.lateMs != null ? y.lateMs : null,
      slide: !!y.slide,
      flapsLeft: Math.floor((st || 0) / cost),
      meteorFlaps: y.meteorFlaps || 0,
      hopSeen: y.hopAt != null && w.runTime - y.hopAt < 1.5,
      blackouts: y.blackouts || 0
    };
  }

  function finishResults() {
    var w = G.world, r = w.result;
    var rec = { rank: 0, isBest: false, prevBest: 0 };
    try {
      rec = DL.Storage.addScore({
        dist: r.dist, dogId: r.dogId, dogName: r.dogName, alt: r.maxAlt,
        presents: r.presents, ending: r.ending
      });
    } catch (e) { console.error(e); }
    r.rank = rec.rank; r.isBest = rec.isBest; r.prevBest = rec.prevBest;
    r.best = DL.Storage.getBest();
    r.next = DL.Storage.nextTarget(r.dist);
    r.todayFlights = DL.Storage.getTodayFlights(r.dogId);
    setState('results', r);
    E.emit('results', r);
  }

  function stepFlight(dt) {
    var w = G.world, p = w.player, dog = w.dog.stats, st = w.stats;
    w.runTime += dt; p.t += dt;
    p.flapCd -= dt; p.flapT += dt;
    p.stun = Math.max(0, p.stun - dt);
    p.wings = Math.max(0, p.wings - dt);
    if (p.wings <= 0) p.wingsN = 0;
    p.squash = Math.max(0, p.squash - dt * 4);
    if (p.tumble > 0) { p.tumble -= dt; if (!p.doomed) p.spin *= Math.exp(-1.2 * dt); }
    if (p.frozen > 0) { p.frozen -= dt; if (p.frozen <= 0) thaw(true); }
    else if (p.frozen < 0) p.frozen = 0; // never leave a negative freeze behind (it disabled the hole checks)

    // ---- input: one button. action = SPACE / ↑ / W / left click / tap = flap (mash it to break out of an ice
    // block, flap a meteor out). There is no dash down / stomp.
    var act = Input.consume('action'); Input.consume('up'); Input.consume('down');
    if (act && p.doomed && w.why.lateMs == null && w.stats.jumpQuality === 'missed') w.why.lateMs = Math.round(w.runTime * 1000); // pressed after the lip
    // hole check whenever the dog is coming down low: p.holeRisk (HUD "HOP!", autopilot) = flap now
    var low = !p.onGround && p.y < CFG.LOW_ZONE && p.vy < 0 && !p.frozen;
    var hole = low && !p.meteor && !p.tow ? holeCheck(w, p) : null;
    // sliding along the ground toward a hole: SPACE hops (flap) out of it
    if (p.onGround && !p.meteor && !p.tow && p.vx > 40) hole = holeAheadOnGround(w, p);
    p.holeRisk = !!hole;
    if (hole) w.why.hopAt = w.runTime;
    if (p.meteor) {
      if (act) meteorFlap();
    } else if (!p.tow && act) {
      if (p.frozen > 0) { p.frozen -= 0.18; E.emit('iceStruggle', { x: p.x, y: p.y }); if (p.frozen <= 0) thaw(true); } // mashed free: shatter
      else flap();
    }

    // ---- forces
    if (p.tow) {
      var tw = p.tow;
      tw.t -= dt;
      p.vx = U.approach(p.vx, tw.vx, 3, dt);
      p.vy = U.approach(p.vy, tw.vy + (tw.ty != null ? (tw.ty - p.y) * 1.5 : 0), 3, dt);
      p.fallT = 0;
      if (tw.t <= 0) {
        p.vy += tw.releaseVy || 0;
        p.vx += tw.releaseVx || 0;
        E.emit('tow', { kind: tw.kind, phase: 'end', x: p.x, y: p.y });
        p.tow = null;
      }
    } else if (p.meteor) {
      p.vy = Math.max(p.vy - 1600 * dt, -3400);
      p.vx *= Math.exp(-0.05 * dt);
    } else {
      var g = CFG.GRAVITY * gravityScale(p.y) * (p.wings > 0 ? 0.38 : 1) * (p.frozen > 0 ? 1.3 : 1) * dog.weight;
      if (!p.onGround) p.vy -= g * dt;
      if (p.launch) {
        // Alberta bear kick: steer the climb speed to exactly what reaches launch.ty (just into space) and let go
        // there; aiming keeps it reliable for every dog (a fixed shove either stalled or coasted past ORBIT)
        var need = Math.sqrt(2 * CFG.GRAVITY * 0.85 * dog.weight * Math.max(0, p.launch.ty - p.y));
        p.vy = U.approach(p.vy, Math.max(need, 250), 5, dt);
        p.vx += p.launch.ax * dt;
        p.launch.t -= dt; p.fallT = 0;
        if (p.y >= p.launch.ty - 60 || p.launch.t <= 0 || p.crashed) p.launch = null;
      }
      if (p.spirit) {
        // ghost angel dog's blessing: an immense forward-and-up push that eases off over its duration
        var gk2 = U.clamp(p.spirit.t / 3, 0, 1);
        p.vx += p.spirit.ax * (0.4 + 0.6 * gk2) * dt; p.vy += p.spirit.ay * gk2 * dt;
        p.spirit.t -= dt; p.fallT = 0;
        if (p.spirit.t <= 0 || p.crashed) { p.spirit = null; E.emit('ghostDog', { phase: 'end', x: p.x, y: p.y }); }
      }
      if (p.slip) {
        // PERFECT jump slipstream: a forward push that eases off over its duration
        var sk = U.clamp(p.slip.t / CFG.PERFECT_SLIP.t, 0, 1);
        p.vx += p.slip.ax * (0.35 + 0.65 * sk) * dt;
        p.slip.t -= dt;
        if (p.slip.t <= 0 || p.crashed || p.onGround) p.slip = null;
      }
      if (p.boost) stepBoost(p, dt);
      if (p.wings > 0 && p.wingsN > 0) {
        // angel wings: a steady forward glide push on top of the low gravity, one share per stacked pair
        var WT = DL.Objects && DL.Objects.TUNE && DL.Objects.TUNE.wings;
        p.vx += (WT && WT.ax || 0) * p.wingsN * dt;
      }
      var air = 1 - 0.7 * U.smoothstep(CFG.SPACE_Y * 0.7, CFG.SPACE_Y, p.y);
      var sp = Math.hypot(p.vx, p.vy);
      var drag = (CFG.AIR_DRAG_LIN + CFG.AIR_DRAG_QUAD * sp) * dog.drag * air;
      p.vx -= p.vx * drag * dt;
      if (p.vy > 0) p.vy -= p.vy * drag * dt;
      else p.vy += p.vy * p.vy * CFG.VERT_DRAG_QUAD * air * dt;
    }

    // world objects (pickups, hazards, zones). May modify p.* directly.
    var vx0 = p.vx;
    if (DL.Objects && DL.Objects.update) DL.Objects.update(dt, w);
    if (p.crashed) return;
    // arctic wind / storms slow the dog but never blow it backwards (a reversed dog could flap back east
    // through the wind zone for ~45 s): objects can't take airborne vx below CFG.MIN_AIR_VX (or below
    // what it already was). Nothing adds speed here; tows (UFO, heli, sleigh...) set their own vx.
    if (!p.onGround && !p.tow && p.vx < vx0 && p.vx < CFG.MIN_AIR_VX) p.vx = Math.min(vx0, CFG.MIN_AIR_VX);

    // ---- integrate
    p.x += p.vx * dt;
    p.y += p.vy * dt;

    // ---- meteor check (re-entry): only a dog falling back down from space can burn up (p.fromOrbit: set on
    // reaching SPACE_Y, cleared on touching the ground). CFG.METEOR_TIME s of free fall (no flap, boost, tow,
    // angel push or bear kick) and it's a fireball.
    if (p.y >= CFG.SPACE_Y) p.fromOrbit = true;
    else if (p.y <= 1 && !p.meteor) p.fromOrbit = false;
    // a blacked-out dog can't flap, so it can't build up heat either (it would be told to flap and couldn't)
    if (!p.meteor && !p.blackout && !p.tow && !p.boost && !p.spirit && !p.launch && p.fromOrbit && p.vy < CFG.METEOR_FALL_VY && p.y > 300) p.fallT += dt;
    else if (!p.meteor) p.fallT = Math.max(0, p.fallT - dt * 3);
    p.heat = p.meteor ? 1 : U.clamp((p.fallT - CFG.METEOR_WARN_TIME) / (CFG.METEOR_TIME - CFG.METEOR_WARN_TIME), 0, 1);
    if (!p.meteor && p.fallT > CFG.METEOR_WARN_TIME && !w.flags.meteorWarned) {
      w.flags.meteorWarned = true;
      E.emit('meteorWarn', { x: p.x, y: p.y });
    }
    if (p.fallT < 0.2) w.flags.meteorWarned = false;
    if (!p.meteor && p.fallT > CFG.METEOR_TIME && p.y > CFG.METEOR_MIN_ALT) {
      p.meteor = true; p.meteorFlaps = 0; p.frozen = 0; p.cold = 0; p.wings = 0; p.wingsN = 0;
      if (p.blackout) { p.blackout = false; rescueAir(p); E.emit('oxygen', { phase: 'wake', x: p.x, y: p.y }); } // the heat wakes it up
      E.emit('meteor', { x: p.x, y: p.y, vx: p.vx, vy: p.vy });
    }

    // ---- ground
    if (p.y <= 0) groundContact(dt);
    if (p.crashed || G.state !== 'flight') return;

    // ---- sliding
    if (p.onGround) {
      p.y = 0; p.vy = 0; p.mode = 'slide';
      p.vx -= CFG.SLIDE_DECEL * (p.frozen > 0 ? 0.4 : 1) * dt;
      if (p.vx < CFG.STOP_SPEED) {
        p.vx = 0; p.mode = 'stopped';
        E.emit('stop', { x: p.x });
        endRun('landed');
        return;
      }
    } else {
      p.mode = 'fly';
      st.airTime += dt;
    }

    // ---- tutorial flap stop: coming down after the jump (or already sliding), time stops until a tap = a flap.
    // A player who flapped on their own already knows: no stop.
    if (w.assist.tutorial && !w.tut.flap && !p.doomed) {
      if (st.flaps > 0) { w.tut.flap = true; tutDone(); }
      else if (!p.tow && !(p.frozen > 0) && !p.meteor && !p.blackout && p.flapCd <= 0 && p.stamina >= CFG.FLAP_COST * dog.flapCost &&
               ((p.vy < -150 && p.y < CFG.TUTORIAL_FLAP_Y) || p.onGround)) tutStart('flap');
    }

    // ---- angle (visual): along velocity, with tumble spin
    var target = Math.atan2(p.vy, Math.max(1, p.vx));
    if (p.onGround || (p.tow && p.tow.kind === 'gondola')) target = 0;   // sits level in the gondola cabin
    if (p.tumble > 0) p.angle += p.spin * dt;
    else p.angle = U.angLerp(p.angle, target, 1 - Math.exp(-8 * dt));

    // ---- stats, milestones, space, signposts
    var speed = Math.hypot(p.vx, p.vy);
    if (p.y > st.maxAlt) st.maxAlt = p.y;
    if (speed > st.maxSpeed) st.maxSpeed = speed;
    // stamina comes back in a visible tick every second (HUD pulses the bar on player.regenAt)
    p.regenT = (p.regenT || 0) + dt;
    if (p.regenT >= CFG.STAMINA_TICK_T) {
      p.regenT -= CFG.STAMINA_TICK_T;
      var smax = CFG.STAMINA_MAX * dog.stamina;
      if (p.stamina < smax) { p.stamina = Math.min(smax, p.stamina + CFG.STAMINA_REGEN); p.regenAt = w.time; }
    }
    for (var i = 0; i < CFG.MILESTONES.length; i++) {
      var m = CFG.MILESTONES[i];
      if (!w.flags.milestones[m.id] && p.y >= m.y) {
        w.flags.milestones[m.id] = true;
        E.emit('milestone', { id: m.id, label: m.label, alt: m.y, x: p.x, y: p.y });
      }
    }
    var inSpace = p.y >= CFG.SPACE_Y;
    if (inSpace) p.spaceT += dt; else if (p.y < CFG.SPACE_Y * 0.84) p.spaceT = 0;
    if (inSpace !== w.flags.inSpace) { w.flags.inSpace = inSpace; E.emit('space', { entered: inSpace, x: p.x, y: p.y }); }
    stepOxygen(w, p, dt);
    for (var j = 0; j < CFG.SIGNPOSTS.length; j++) {
      var sp2 = CFG.SIGNPOSTS[j];
      if (!w.flags.signposts[sp2.name] && p.x >= U.fromKm(sp2.km)) {
        w.flags.signposts[sp2.name] = true;
        E.emit('signpost', { name: sp2.name, km: sp2.km, x: p.x, border: !!sp2.border });
      }
    }
  }

  /** Rocket boosts stack: every rocket grabbed while one is burning adds its own thrust for its own burn time
   *  (p.boost.parts). p.boost.{t, ax, ay, n} are kept as the totals (t = longest burn left) for FX / HUD. */
  function stepBoost(p, dt) {
    var b = p.boost, parts = b.parts || (b.parts = [{ t: b.t, ax: b.ax, ay: b.ay }]);
    var ax = 0, ay = 0, t = 0;
    for (var i = parts.length - 1; i >= 0; i--) {
      var q = parts[i];
      ax += q.ax; ay += q.ay;
      q.t -= dt;
      if (q.t <= 0) parts.splice(i, 1); else if (q.t > t) t = q.t;
    }
    p.vx += ax * dt; p.vy += ay * dt; p.fallT = 0;
    b.ax = ax; b.ay = ay; b.t = t; b.n = parts.length;
    if (!parts.length) { E.emit('boostEnd', { kind: b.kind }); p.boost = null; }
  }
  /** Add a rocket-style boost (objects.js pickups). Stacks on top of a burning one. */
  G.addBoost = function (kind, t, ax, ay) {
    var p = G.world.player, b = p.boost;
    if (b && b.kind === kind) {
      if (!b.parts) b.parts = [{ t: b.t, ax: b.ax, ay: b.ay }];
      b.parts.push({ t: t, ax: ax, ay: ay });
      b.ax += ax; b.ay += ay; b.t = Math.max(b.t, t); b.n = b.parts.length;
    } else {
      p.boost = b = { kind: kind, t: t, ax: ax, ay: ay, n: 1, parts: [{ t: t, ax: ax, ay: ay }] };
    }
    return b;
  };
  /** Add a pair of angel wings: low gravity + free flaps for the wings time, and a forward push that
   *  stacks (2 pairs push twice as hard). kick: instant extra forward speed. */
  G.addWings = function (t, kick) {
    var p = G.world.player;
    p.wings = Math.max(p.wings || 0, t);
    p.wingsN = (p.wingsN || 0) + 1;
    if (kick) p.vx += kick;
    return p.wingsN;
  };

  /** Helmet air tank: drains while the helmet is on (space), refills once it's off. Empty = blackout:
   *  the dog can't flap and just drops until it's back in breathable air (or a meteor wakes it). */
  /** Top the tank up to CFG.OXYGEN_RESCUE (while the helmet is on) when a meteor wakes the dog or is put out. */
  function rescueAir(p) { if (p.helmet) p.oxygen = Math.max(p.oxygen, CFG.OXYGEN_RESCUE || 0); }
  function stepOxygen(w, p, dt) {
    if (!p.helmet && p.y >= CFG.SPACE_Y) p.helmet = true;
    else if (p.helmet && p.y < CFG.SPACE_Y * 0.84) p.helmet = false;
    if (p.helmet) {
      var was = p.oxygen;
      p.oxygen = Math.max(0, p.oxygen - dt / CFG.OXYGEN_TIME);
      if (was >= CFG.OXYGEN_LOW && p.oxygen < CFG.OXYGEN_LOW && p.oxygen > 0) E.emit('oxygen', { phase: 'low', x: p.x, y: p.y });
      if (p.oxygen <= 0 && !p.blackout && !p.meteor) {
        p.blackout = true; w.why.blackouts++;
        E.emit('oxygen', { phase: 'out', x: p.x, y: p.y });
      }
    } else {
      if (p.blackout) { p.blackout = false; E.emit('oxygen', { phase: 'wake', x: p.x, y: p.y }); }
      p.oxygen = Math.min(1, p.oxygen + CFG.OXYGEN_REFILL * dt);
    }
  }

  function groundContact(dt) {
    var w = G.world, p = w.player, dog = w.dog.stats;
    var hit = DL.Objects && DL.Objects.groundContact ? DL.Objects.groundContact(w, p.x) : null;
    if (p.meteor) { p.y = 0; crash('kaboom'); return; }
    if (p.doomed) { crash('splat', 'roof'); return; }
    if (hit && hit.type === 'hole') { crash('splat', hit.obj && hit.obj.variant === 'mud' ? 'mud' : null); return; }
    if (p.onGround && p.vy <= 0 && !(hit && hit.type === 'trampoline')) { p.y = 0; p.vy = 0; return; }
    var impact = Math.max(0, -p.vy);
    p.y = 0;
    if (hit && hit.type === 'trampoline') {
      // CFG.TRAMPOLINE_VY: the minimum launch (u/s up); a hard landing bounces back harder (same ratio as the
      // old 1700 min / 1.08x impact)
      p.vy = Math.max(CFG.TRAMPOLINE_VY, impact * 1.08 * CFG.TRAMPOLINE_VY / 1700) * dog.bounce;
      p.vx = Math.max(p.vx * 1.05, 600);
      p.onGround = false; p.squash = 1;
      if (p.frozen > 0) thaw(true);
      w.stats.bounces++;
      E.emit('trampoline', { x: p.x, y: 0, vy: p.vy, obj: hit.obj });
      E.emit('bounce', { x: p.x, y: 0, vx: p.vx, vy: impact, strength: 1, kind: 'trampoline' });
      return;
    }
    var kind = 'normal';
    if (p.frozen > 0) {
      kind = 'ice';
      p.vy = impact * 0.38;
      p.vx *= 0.93;
      p.frozen -= 1.0;
      if (p.frozen <= 0) thaw(true);
    } else {
      p.vy = impact * CFG.BOUNCE_REST * dog.bounce;
      p.vx *= CFG.BOUNCE_FRICTION;
    }
    p.squash = U.clamp(impact / 1400, 0.2, 1);
    if (p.vy < CFG.SLIDE_MIN_VY) {
      p.vy = 0;
      if (!p.onGround) { p.onGround = true; E.emit('land', { x: p.x, y: 0, vx: p.vx }); }
    } else {
      p.onGround = false;
    }
    w.stats.bounces++;
    E.emit('bounce', { x: p.x, y: 0, vx: p.vx, vy: impact, strength: U.clamp(impact / 1600, 0, 1), kind: kind });
  }

  function thaw(shatter) {
    var p = G.world.player;
    p.frozen = 0; p.cold = 0;
    E.emit('thaw', { x: p.x, y: p.y, shatter: !!shatter });
  }
  G.thaw = thaw;

  /** Freeze the dog into an ice block (called by Objects when cold reaches 1). */
  G.freeze = function (dur) {
    var p = G.world.player;
    if (p.frozen > 0 || p.meteor) return;
    p.frozen = dur || 3.2; p.cold = 1;
    E.emit('freeze', { x: p.x, y: p.y });
  };

  function stepSled(dt) {
    var sl = G.world.sled;
    if (!sl.free) return;
    sl.vy -= CFG.GRAVITY * dt;
    sl.x += sl.vx * dt; sl.y += sl.vy * dt;
    sl.angle += sl.spin * dt;
    // sled lands on the roof if still above it, otherwise on the snow
    var floor = (sl.x < Ramp.factory.x1 && sl.x > Ramp.factory.x0) ? Ramp.factory.roofY : 0;
    if (sl.y < floor + 10) {
      sl.y = floor + 10;
      if (sl.vy < -200) { sl.vy = -sl.vy * 0.3; sl.spin *= -0.5; } else { sl.vy = 0; sl.spin *= 0.9; }
      sl.vx *= 0.9;
    }
  }

  /* ------------------------------------------------------------ camera */
  // portrait phones: frame ~820 u across instead of 1250 so the dog stays readable (UI/Meta edit)
  function baseZoom(S) { S = S || DL.screen; return Math.min(S.h / 1000, S.w / (S.h > S.w * 1.2 ? 820 : 1250)); }
  G.baseZoom = baseZoom;
  G.FAST_FLIGHT_ZOOM = 0.46; // × base: floor at high speed (camera zooms out with speed)
  G.MIN_FLIGHT_ZOOM = 0.58;   // × base; was 0.48 (hero got lost at altitude). Dogs.draw also up-scales the hero below ~0.82×.

  // gauge / ramp: keep the Falkbuilt roof line (+ the lit rooftop sign) in shot while the sled is on the in-run
  function rooftopFrame(S, tzWant, tyWant, p, zb) {
    var roof = Ramp.factory.roofY;
    var topNeed = p.y + 240, botNeed = roof - 80;         // headroom for the dog + HUD; a strip of facade under the roof
    var tz = Math.max(zb * 0.8, Math.min(tzWant, S.h / (topNeed - botNeed)));
    var visH = S.h / tz;
    var ty = Math.min(tyWant, botNeed + visH * 0.5);      // lower the camera until the roof is on screen
    ty = Math.max(ty, topNeed - visH * 0.5);              // ...but never lose the dog
    return [tz, ty];
  }

  /** One camera c framing the player on a screen S {w, h} (CSS px). */
  function camStep(c, S, dt, snap) {
    var w = G.world, p = w.player;
    var zb = baseZoom(S), tx, ty, tz, rate = 6, zrate = 2.5, fr, dive = 0, yrate = 0;
    var st = G.state;
    if (st === 'title' || st === 'select' || st === 'boot') {
      tz = zb * 0.62;
      tx = -500 + Math.sin(w.time * 0.07) * 160;
      ty = S.h / tz * 0.5 - S.h / tz * 0.1;
      rate = 1.5; zrate = 1;
    } else if (st === 'gauge') {
      fr = rooftopFrame(S, zb * 1.05, p.y - 80, p, zb); tz = fr[0]; ty = fr[1];
      tx = p.x + Math.min(260, S.w / tz * 0.14); // narrower lead on portrait phones so the dog isn't cut off
      if (!c.intro) {
        // establishing shot: open wide on the factory (facade sign, roof, tower) and ease up into the gauge framing
        c.intro = true;
        if (!snap) {
          var ez = zb * 0.62, evH = S.h / ez;
          c.x = c.px = Ramp.factory.x0 * 0.5 + 60; c.zoom = c.pzoom = ez;
          c.y = c.py = Math.max(evH * 0.5 - 60, p.y + 200 - evH * 0.5);
        }
      }
      if (G.stateT < 1.6) { rate = 2.2; zrate = 1.8; }
    } else if (st === 'ramp') {
      tz = zb * U.lerp(1.05, 0.85, U.clamp(w.ramp.s / Ramp.length, 0, 1));
      tx = p.x + 300; ty = Math.max(p.y - 40, S.h / tz * 0.36);
      fr = rooftopFrame(S, tz, ty, p, zb); tz = fr[0]; ty = fr[1];
      rate = 7;
    } else {
      // speed zoom: pull out a lot more when fast (was 1/(1+v/7000), floor 0.58x). Uses a smoothed speed so
      // bounces and flaps don't pump the zoom; the floor drops to FAST_FLIGHT_ZOOM at high speed (Dogs.heroScale
      // keeps the hero readable down to ~0.46x).
      var speed = Math.hypot(p.vx, p.vy);
      c.spd = c.spd == null || snap ? speed : U.approach(c.spd, speed, 1.6, dt);
      var altF = 1 / (1 + Math.max(0, p.y - 300) / 5000);
      var spF = 1 / (1 + c.spd / 3200);
      var zFloor = U.lerp(G.MIN_FLIGHT_ZOOM, G.FAST_FLIGHT_ZOOM, U.smoothstep(1400, 4200, c.spd));
      tz = zb * U.clamp(altF * spF * 1.35, zFloor, 1.1);
      if (st === 'flight') {
        // ground hold: through the low cruise band, zoom out just enough to keep both the dog
        // (<= 33% from the top) and the real ground (10% from the bottom) in frame, so trampolines,
        // reindeer and holes don't slide off-screen while a look-alike backdrop fills the bottom.
        // Dogs.heroScale keeps the hero's on-screen size; above HOLD_Y the zoom eases back to normal.
        // Dive look-ahead (objects round 1, pop-in fix): diving toward the ground, the old framing only showed the
        // real ground ~0.25-0.5 s before touchdown (camera lag + the ground only fitting below HOLD_Y), so its
        // trampolines / reindeer / holes seemed to appear out of nowhere. While diving below ~2.5x HOLD_Y the hold
        // may zoom out further (to 0.34x base, 0.28x on a hard dash-down; dog up to 28% from the top) and the
        // camera catches up faster, so the ground shows up ~0.8-1 s before touchdown.
        var holdY0 = S.h * 0.57 / (zb * 0.45);
        var dGate = 1 - U.smoothstep(holdY0 * 2.2, holdY0 * 2.8, p.y);
        dive = !p.onGround && !p.tow && p.vy < 0 ? U.smoothstep(250, 1400, -p.vy) * dGate : 0;
        var dash = dive > 0 ? U.smoothstep(1600, 2700, -p.vy) * dGate : 0;
        var top = 0.57 + 0.05 * dive;
        var holdLo = zb * (0.45 - 0.11 * dive - 0.06 * dash), holdY = S.h * top / holdLo;
        var fit = S.h * top / Math.max(1, p.y);
        tz = Math.min(tz, fit >= holdLo ? fit : U.lerp(holdLo, tz, U.smoothstep(holdY, holdY * 1.8, p.y)));
      }
      if (st === 'end' && w.result && w.result.ending !== 'landed') tz = zb * 1.25;
      if (st === 'results' && w.result) tz = zb * 1.0;
      var visW = S.w / tz, visH = S.h / tz;
      tx = p.x + visW * (0.1 + 0.12 * U.clamp(p.vx / 3000, 0, 1));
      if (st !== 'flight') tx = p.x + visW * 0.08;
      var groundCam = visH * 0.5 - visH * 0.16;
      if (st === 'flight' && !snap) {
        // vertical deadzone: the dog may roam from 8% below to 17% above centre before the camera
        // follows, so flap bobbing doesn't scroll the real ground (and its trampolines, reindeer and
        // holes) in and out of frame
        var lead = U.clamp(p.vy, 0, 2500) * 0.18; // look ahead on fast climbs so the hero never hides under the HUD
        var dTop = 0.17 + 0.05 * dive;
        ty = U.clamp(c.y, p.y + lead - visH * dTop, p.y + visH * 0.08);
        // ...and never lift the ground out of frame while the dog still fits under the top 33% (28% diving)
        ty = Math.min(ty, Math.max(visH * 0.4, p.y + lead - visH * dTop));
      } else ty = p.y;
      ty = Math.max(groundCam, ty);
      rate = 9; zrate = st === 'end' ? 3 : 2.2;
      if (dive > 0) { zrate = U.lerp(2.2, 4.5, dive); yrate = U.lerp(rate * 0.75, 11, dive); }
    }
    if (snap) { c.x = tx; c.y = ty; c.zoom = tz; return; }
    c.zoom = U.approach(c.zoom, tz, zrate, dt);
    c.x = U.approach(c.x, tx, rate, dt);
    c.y = U.approach(c.y, ty, yrate || rate * 0.75, dt);
  }

  // Determinism: the real camera (w.cam) depends on the window size, so the simulation never reads it. Spawn
  // decisions ("just beyond the right screen edge", "not inside the view") use G.simView(): the box around two
  // logical cameras run by the same code on fixed screens, a 2.4:1 landscape and a 9:20 portrait one, i.e. at
  // least what any screen from a tall phone to a 21:9 monitor shows. Same seed -> same run on every device.
  G.SIM_SCREENS = [{ w: 2400, h: 1000 }, { w: 820, h: 1850 }];
  function updateCamera(dt, snap) {
    var w = G.world;
    camStep(w.cam, DL.screen, dt, snap);
    var sc = w.simCams;
    if (sc) for (var i = 0; i < sc.length; i++) camStep(sc[i], G.SIM_SCREENS[i], dt, snap);
  }
  G.updateCamera = updateCamera;
  /** Logical view box for simulation decisions: {l, r, b, t} (world u, + pad), or null. */
  G.simView = function (w, pad) {
    w = w || G.world;
    var sc = w && w.simCams;
    if (!sc) return null;
    pad = pad || 0;
    var v = { l: 1e9, r: -1e9, b: 1e9, t: -1e9 };
    for (var i = 0; i < sc.length; i++) {
      var c = sc[i], S = G.SIM_SCREENS[i], hw = S.w / 2 / c.zoom, hh = S.h / 2 / c.zoom;
      v.l = Math.min(v.l, c.x - hw); v.r = Math.max(v.r, c.x + hw); v.b = Math.min(v.b, c.y - hh); v.t = Math.max(v.t, c.y + hh);
    }
    v.l -= pad; v.r += pad; v.b -= pad; v.t += pad;
    return v;
  };

  /* ------------------------------------------------------------ step */
  function step(dt) {
    var w = G.world;
    if (!w || G.tutStop) return; // tutorial stop: nothing moves (also for DL.debug.fastForward) until the tap
    var p = w.player, c = w.cam;
    // snapshot for interpolation
    p.px = p.x; p.py = p.y; p.pangle = p.angle;
    c.px = c.x; c.py = c.y; c.pzoom = c.zoom;
    w.sled.px = w.sled.x; w.sled.py = w.sled.y;
    w.time += dt;
    G.stateT = (G.stateT || 0) + dt;

    for (var i = 0; i < G.hooks.preStep.length; i++) G.hooks.preStep[i](dt, w);

    switch (G.state) {
      case 'title': case 'select': case 'results': case 'boot':
        Input.consume('action'); Input.consume('down'); Input.consume('up');
        break;
      case 'gauge': stepGauge(dt); break;
      case 'ramp': stepRamp(dt); break;
      case 'flight': stepFlight(dt); break;
      case 'end':
        Input.consume('action'); Input.consume('down'); Input.consume('up');
        if (DL.Objects && DL.Objects.update) DL.Objects.update(dt, w);
        break;
    }
    stepSled(dt);
    updateCamera(dt);
    if (DL.FX && DL.FX.update) DL.FX.update(dt, w);
    for (var j = 0; j < G.hooks.postStep.length; j++) G.hooks.postStep[j](dt, w);
  }
  G.step = step;

  function timeScale() {
    if (G.paused || G.tutStop) return 0;
    var fx = DL.FX && DL.FX.timeScale ? DL.FX.timeScale() : 1;
    return G.debugTimeScale * fx * G.cueSlow;
  }
  G.timeScale = timeScale;

  /* ------------------------------------------------------------ render */
  function makeView(alpha) {
    var S = DL.screen, w = G.world, c = w.cam;
    var cx = U.lerp(c.px, c.x, alpha), cy = U.lerp(c.py, c.y, alpha), z = U.lerp(c.pzoom, c.zoom, alpha);
    var sh = DL.FX && DL.FX.shakeOffset ? DL.FX.shakeOffset() : { x: 0, y: 0, a: 0 };
    var hw = S.w / 2, hh = S.h / 2;
    var v = G.view || (G.view = {});
    v.w = S.w; v.h = S.h; v.dpr = S.dpr;
    v.x = cx; v.y = cy; v.z = z;
    v.shakeX = sh.x; v.shakeY = sh.y; v.shakeA = sh.a || 0;
    v.left = cx - hw / z; v.right = cx + hw / z; v.top = cy + hh / z; v.bottom = cy - hh / z;
    v.t = w.time; v.alpha = alpha; v.world = w; v.state = G.state;
    v.frame = (v.frame || 0) + 1; // render frame id (w.time stands still while paused / in hit-stop)
    v.sx = function (x) { return hw + (x - cx) * z + sh.x; };
    v.sy = function (y) { return hh - (y - cy) * z + sh.y; };
    v.wx = function (sx) { return cx + (sx - hw - sh.x) / z; };
    v.wy = function (sy) { return cy - (sy - hh - sh.y) / z; };
    // interpolated player/sled (draw these, not raw state)
    var p = w.player;
    v.player = v.player || {};
    v.player.x = U.lerp(p.px, p.x, alpha); v.player.y = U.lerp(p.py, p.y, alpha);
    v.player.angle = U.angLerp(p.pangle, p.angle, alpha);
    v.sled = v.sled || {};
    v.sled.x = U.lerp(w.sled.px, w.sled.x, alpha); v.sled.y = U.lerp(w.sled.py, w.sled.y, alpha);
    return v;
  }
  G.makeView = makeView;

  function safe(fn, label) {
    try { fn(); } catch (e) {
      G.renderErrors = (G.renderErrors || 0) + 1;
      if (G.renderErrors < 20) console.error('[render:' + label + ']', e);
    }
  }

  // Low render tier: the sky and the far background (the biggest raster cost, all soft gradients and haze) are
  // drawn into a buffer at half the canvas resolution and upscaled in one copy; ground, objects, dog, FX and
  // HUD stay at full resolution. view.dpr is the buffer's scale while it draws (scenery snaps to it).
  var bdC = null, bdX = null;
  function drawBackdropLow(v, S, ctx) {
    var bs = S.dpr * 0.5, W = Math.ceil(S.w * bs), H = Math.ceil(S.h * bs);
    if (!bdC || bdC.width !== W || bdC.height !== H) {
      bdC = bdC || document.createElement('canvas'); bdC.width = W; bdC.height = H;
      bdX = bdC.getContext('2d', { alpha: false });
    }
    var dpr0 = v.dpr;
    bdX.setTransform(bs, 0, 0, bs, 0, 0); bdX.globalAlpha = 1; bdX.globalCompositeOperation = 'source-over';
    if (v.shakeA) { bdX.translate(S.w / 2, S.h / 2); bdX.rotate(v.shakeA); bdX.translate(-S.w / 2, -S.h / 2); }
    v.dpr = bs;
    try {
      safe(function () { DL.Scenery.drawSky(bdX, v); }, 'sky');
      safe(function () { DL.Scenery.drawBackground(bdX, v); }, 'background');
    } finally { v.dpr = dpr0; }
    ctx.drawImage(bdC, 0, 0, W, H, 0, 0, S.w, S.h);
  }

  // the world layers, back to front. With the WebGL layer on (DL.Render.gl), the first Render.glLayers of them
  // are drawn by it (behind the 2D canvas, which is cleared to transparent and draws the rest on top)
  var LAYERS = [
    ['sky', function (c, v) { DL.Scenery.drawSky(c, v); }],
    ['background', function (c, v) { DL.Scenery.drawBackground(c, v); }],
    ['ground', function (c, v) { DL.Scenery.drawGround(c, v); }],
    ['objects-back', function (c, v) { DL.Objects.draw(c, v, 'back'); }],
    ['factory', function (c, v) { DL.Scenery.drawFactory(c, v); }],
    ['fx-back', function (c, v) { DL.FX.draw(c, v, 'back'); }],
    ['sled', function (c, v, w) { if (w.sled.free) DL.Dogs.drawSled(c, v, w.sled); }],
    ['dog', function (c, v, w) { DL.Dogs.draw(c, v, w.player, w); }],
    ['objects-front', function (c, v) { DL.Objects.draw(c, v, 'front'); }],
    ['fx-front', function (c, v) { DL.FX.draw(c, v, 'front'); }],
    ['foreground', function (c, v) { DL.Scenery.drawForeground(c, v); }],
    // screen space (unshaken)
    ['fx-screen', function (c, v) { DL.FX.drawScreen(c, v); }, true],
    ['hud', function (c, v, w) { DL.UI.drawHUD(c, v, w, G); }, true]
  ];
  G.LAYERS = LAYERS.map(function (l) { return l[0]; });
  function prep(c, S, v) {
    c.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
  }
  function shake(c, S, v) { if (v.shakeA) { c.translate(S.w / 2, S.h / 2); c.rotate(v.shakeA); c.translate(-S.w / 2, -S.h / 2); } }

  // paused: the scene is frozen under the pause card, so it is redrawn twice a second (and right after a resize)
  // instead of every frame: the card's backdrop blur then sits on a still image, cheap for the GPU (iPhone)
  var pauseDrawnAt = 0;
  E.on('resize', function () { pauseDrawnAt = 0; });
  E.on('pause', function () { pauseDrawnAt = 0; });
  function render(alpha, realDt) {
    var S = DL.screen, ctx = S.ctx, w = G.world;
    if (!w) return;
    if (G.paused) {
      var pnow = performance.now();
      if (pauseDrawnAt && pnow - pauseDrawnAt < 500) return;
      pauseDrawnAt = pnow;
    }
    realUpdate(realDt);
    var v = makeView(alpha), R = DL.Render || {};
    var GLc = R.gl && !R.gl.lost ? R.gl : null, nGL = GLc ? Math.max(0, Math.min(R.glLayers | 0, LAYERS.length)) : 0;
    var low = R.low && nGL === 0;   // the half-resolution backdrop is a 2D-canvas measure
    var all = nGL === LAYERS.length;
    if (R.gl) {
      // the 2D canvas has alpha: clear it (when everything is on it, the opaque sky covers it anyway). With every
      // layer on WebGL it is left empty and made invisible (opacity 0: not composited, still gets the input)
      if ((nGL > 0 && !all) || R._glWas) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, S.canvas.width, S.canvas.height); }
      R._glWas = nGL > 0 && !all;
      if (R._glAll !== all) { S.canvas.style.opacity = all ? '0' : ''; R._glAll = all; }
    }
    if (nGL > 0) { GLc.begin(); prep(GLc, S, v); shake(GLc, S, v); }
    prep(ctx, S, v);
    if (low) drawBackdropLow(v, S, ctx);
    shake(ctx, S, v);
    for (var i = 0; i < LAYERS.length; i++) {
      if (low && i < 2) continue;
      var L = LAYERS[i], c = i < nGL ? GLc : ctx;
      if (L[2] && !(LAYERS[i - 1] || [])[2]) { ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0); if (nGL > i) GLc.setTransform(S.dpr, 0, 0, S.dpr, 0, 0); }
      safe(function () { L[1](c, v, w); }, L[0]);
    }
    if (nGL > 0) safe(function () { GLc.end(); }, 'gl');
  }

  G.realUpdateNow = function () { if (G.state === 'end' && G.world.endTimer <= 0) finishResults(); };

  // real-time (unscaled) bookkeeping: end-of-run delay, UI animation
  function realUpdate(realDt) {
    var w = G.world;
    if (G.paused) return;
    tutReal(realDt);
    if (G.state === 'end') {
      w.endTimer -= realDt * Math.max(1, G.debugTimeScale);
      if (w.endTimer <= 0) finishResults();
    }
    if (DL.UI && DL.UI.update) DL.UI.update(realDt, w, G);
    if (DL.FX && DL.FX.realUpdate) DL.FX.realUpdate(realDt);
  }

  /* ------------------------------------------------------------ boot */
  G.init = function () {
    var canvas = document.getElementById('game');
    DL.initCanvas(canvas);
    DL.bindPointer(canvas);
    G.world = newWorld(DL.Dogs.list[0].id, {});
    if (DL.Objects && DL.Objects.reset) DL.Objects.reset(G.world);
    if (DL.Audio && DL.Audio.init) DL.Audio.init();
    if (DL.FX && DL.FX.init) DL.FX.init();
    if (DL.Scenery && DL.Scenery.init) DL.Scenery.init();
    if (DL.Dogs && DL.Dogs.init) DL.Dogs.init();
    if (DL.UI && DL.UI.init) DL.UI.init(G);
    updateCamera(0, true);
    setState('title');
    DL.Loop.start({ step: step, render: render, timeScale: timeScale });
    E.emit('ready', {});
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', G.init);
  else setTimeout(G.init, 0);
})();
