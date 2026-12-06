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
      onGround: false, stamina: CFG.STAMINA_MAX, flapCd: 0, flapT: 99, stomping: false,
      fallT: 0, heat: 0, meteor: false, meteorFlaps: 0, fromOrbit: false,
      cold: 0, frozen: 0, wings: 0, stun: 0, boost: null, tow: null, updraft: 0,
      tumble: 0, spin: 0, squash: 0, inStompZone: false, crashed: false, t: 0, stompTire: 0, stompTired: false,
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
      gauge: { t: 0, value: 0, locked: false, lockT: 0, sweet: false, power: 0 },
      ramp: { phase: 'idle', s: 0, v: 0, pushT: 0, cue: false, cueT: 0, jumped: false, ttl: 99, quality: null },
      stats: { maxAlt: 0, maxSpeed: 0, airTime: 0, bounces: 0, presents: 0, flaps: 0, stomps: 0, jumpQuality: null, boosts: 0, sweet: false, power: 0 },
      flags: { milestones: {}, signposts: {}, ufoUsed: false, inSpace: false, meteorWarned: false },
      result: null, endTimer: 0,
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
    G.world = newWorld(G.world ? G.world.dogId : DL.Dogs.list[0].id, {});
    setState('title');
  };
  G.toSelect = function () {
    G.paused = false;
    G.cueSlow = 1;
    if (!G.world || G.state !== 'title') G.world = newWorld(G.world ? G.world.dogId : DL.Dogs.list[0].id, {});
    setState('select');
  };
  /** Start a new run with the given dog: goes to the power gauge. */
  G.startRun = function (dogId, opts) {
    G.paused = false;
    G.cueSlow = 1;
    opts = opts || {};
    if (opts.seed == null && DL.debug && DL.debug.seed != null) opts.seed = DL.debug.seed;
    G.world = newWorld(dogId || (G.world && G.world.dogId) || DL.Dogs.list[0].id, opts);
    if (DL.Objects && DL.Objects.reset) DL.Objects.reset(G.world);
    if (DL.FX && DL.FX.reset) DL.FX.reset();
    E.emit('runStart', { dogId: G.world.dogId, seed: G.world.seed });
    setState('gauge');
    E.emit('gaugeStart', {});
  };
  G.playAgain = function () { G.startRun(G.world ? G.world.dogId : null); };

  G.setPaused = function (on) {
    if (!(G.state === 'gauge' || G.state === 'ramp' || G.state === 'flight' || G.state === 'end')) on = false;
    if (G.paused === on) return;
    G.paused = on;
    Input.clear();
    E.emit('pause', { paused: on });
  };
  G.togglePause = function () { G.setPaused(!G.paused); };
  G.autoPause = function () { if (G.state === 'flight' || G.state === 'ramp') G.setPaused(true); };
  G.quitToTitle = function () { G.paused = false; E.emit('pause', { paused: false }); G.toTitle(); };

  E.on('input', function (e) {
    if (e.button === 'pause') G.togglePause();
  });

  /* ------------------------------------------------------------ gauge */
  function stepGauge(dt) {
    var g = G.world.gauge;
    if (!g.locked) {
      g.t += dt;
      g.value = (1 - Math.cos(g.t * CFG.GAUGE_SPEED * Math.PI)) / 2;
      if (Input.consume('action')) lockGauge(g.value);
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
      var LATE = CFG.JUMP_LATE_TIME || 0;
      var quality = r.ttl > CFG.JUMP_GOOD_TIME ? 'early' : (r.ttl <= CFG.JUMP_PERFECT_TIME && r.ttl >= LATE) ? 'perfect' : 'good';
      if (quality === 'early') {
        r.early = true; r.quality = 'early';
        E.emit('earlyJump', { x: p.x, y: p.y, ttl: r.ttl });
      } else {
        placeOnRamp(r.s);
        doJump(quality, a, quality === 'good' && r.ttl < LATE, G.jumpAccuracy(r.ttl));
        return;
      }
    }
    if (r.s >= L) {
      placeOnRamp(L);
      doMissed(r.early);
      return;
    }
    placeOnRamp(r.s);
    G.cueSlow = r.cue && !r.early ? CFG.CUE_SLOWMO : 1;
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
    E.emit('jump', { quality: quality, tier: tier, acc: acc, late: !!late, x: p.x, y: p.y, speed: speed, vx: p.vx, vy: p.vy });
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
    // already rising faster than a flap would (e.g. SPACE a frame after a stomp bounce): no flap, no cost
    // (it used to cut a 1500 u/s stomp bounce to ~1150 and burn a flap of stamina)
    if (vy <= p.vy) return;
    if (p.stamina < cost) { E.emit('flapFail', { x: p.x, y: p.y }); p.flapCd = 0.25; return; }
    p.stamina -= cost;
    p.vy = vy;
    p.chain = 0; p.chainMult = 1; // a stomp chain is stomp bounces back to back: flapping between them breaks it
    p.vx += CFG.FLAP_VX;
    p.flapCd = CFG.FLAP_COOLDOWN;
    p.flapT = 0;
    p.fallT = 0;
    p.onGround = false;
    p.stomping = false;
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
      p.vy = CFG.FLAP_VY * dog.flap;
      E.emit('flap', { x: p.x, y: p.y, stamina: p.stamina, wings: false });
      E.emit('meteorOut', { x: p.x, y: p.y });
    } else {
      p.vy *= CFG.METEOR_FLAP_BRAKE;
      E.emit('flap', { x: p.x, y: p.y, stamina: p.stamina, wings: false });
      E.emit('meteorFlap', { x: p.x, y: p.y, n: p.meteorFlaps, need: need });
    }
  }

  /** dash down available? (one per CFG.STOMP_COOLDOWN s) */
  function stompReady(p) { return !(p.t < (p.stompReadyAt || 0)); }
  G.stompReady = function () { var w = G.world; return !!w && stompReady(w.player); };
  /** 0..1 dash cooldown progress (1 = ready) for the HUD */
  G.stompCharge = function () { var w = G.world; if (!w) return 1; var p = w.player; return U.clamp(1 - ((p.stompReadyAt || 0) - p.t) / CFG.STOMP_COOLDOWN, 0, 1); };

  function stomp() {
    var w = G.world, p = w.player;
    if (p.stomping || p.stun > 0 || p.tumble > 0 || p.doomed || p.blackout) return false;
    if (!stompReady(p)) { E.emit('stompCooldown', { x: p.x, y: p.y, left: p.stompReadyAt - p.t }); return false; }
    p.stompReadyAt = p.t + (CFG.STOMP_COOLDOWN || 0);
    // dashing down is free (CFG.STOMP_COST = 0): it works even at zero stamina
    var sc = CFG.STOMP_COST || 0;
    if (sc > 0 && p.stamina < sc) { E.emit('flapFail', { x: p.x, y: p.y }); return false; }
    p.stamina -= sc;
    p.stomping = true;
    p.stompVy0 = p.vy; p.stompVy1 = Math.min(p.vy, CFG.STOMP_VY); // fall speed without / with the dash (tired bounce)
    p.vy = p.stompVy1;
    w.stats.stomps++;
    E.emit('stomp', { x: p.x, y: p.y });
    return true;
  }
  G.stomp = stomp;

  // ---- hole safety (SPLAT fix). Predicted touchdown x falling from p.y with vertical speed vy.
  function touchdownX(p, vy, g) {
    var t = (vy + Math.sqrt(Math.max(0, vy * vy + 2 * g * Math.max(0, p.y)))) / Math.max(1, g);
    return p.x + p.vx * t;
  }
  /** Hole checks for the landing path. A STOMP that touches down on solid ground, even just short of
   *  a hole, is allowed: its big bounce (>= ~1000 u/s up) carries the dog over or gives the player a
   *  whole bounce to react (HOP! cue on the way down). So the stomp check only flags a hole the stomp
   *  itself would land in (measured: also blocking stomps whose bounce *might* come down in a hole
   *  raised autopilot SPLATs 9% -> 24%, flaps are much weaker than stomp bounces). The plain fall
   *  (normal bounce / slide) is checked more cautiously: touching down just before a hole slides you in.
   *  Returns { stomp: hole|null, fall: hole|null }. */
  function holeCheck(w, p) {
    var out = { stomp: null, fall: null };
    var list = w.objects;
    if (!list || !list.length || p.onGround) return out;
    var dog = w.dog.stats;
    var g = CFG.GRAVITY * gravityScale(p.y) * (p.wings > 0 ? 0.38 : 1) * (p.frozen > 0 ? 1.3 : 1) * dog.weight;
    var xs = touchdownX(p, Math.min(p.vy, CFG.STOMP_VY), g), xb = touchdownX(p, p.vy, g);
    var before = 70 + 0.1 * Math.max(0, p.vx), after = 40;
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (o.type !== 'hole') continue;
      var h0 = o.x - o.w / 2, h1 = o.x + o.w / 2;
      if (h1 + after < p.x) continue;
      var over = p.x > h0 - 20 && p.x < h1;
      if (!out.stomp && (over || (xs > h0 - 12 && xs < h1 + after))) out.stomp = o;
      if (!out.fall && (over || (xb > h0 - before && xb < h1 + after))) out.fall = o;
    }
    return out;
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
  /** The hole a stomp (or the current fall) would come down in, else null (debug/tests). */
  function holeInPath(w, p) { var h = holeCheck(w, p); return h.stomp || h.fall; }
  G.holeInPath = function () { var w = G.world; return w && w.player ? holeInPath(w, w.player) : null; };

  /** A flap during a stomp over (or just before) a hole: cancel the stomp with a small hop. Always
   *  works (it's a rescue): costs up to half a flap of stamina, whatever is left. */
  function stompRescue(hole) {
    var w = G.world, p = w.player, dog = w.dog.stats;
    p.stomping = false;
    p.stamina -= Math.min(p.stamina, CFG.FLAP_COST * 0.5 * dog.flapCost);
    p.vy = CFG.HOP_VY * dog.flap;
    p.vx = Math.max(p.vx + CFG.FLAP_VX, 260);   // enough carry to clear the hole
    p.flapCd = CFG.FLAP_COOLDOWN; p.flapT = 0; p.fallT = 0;
    w.stats.flaps++;
    E.emit('stompCancel', { x: p.x, y: p.y, hole: hole });
    E.emit('flap', { x: p.x, y: p.y, stamina: p.stamina, wings: p.wings > 0, hop: true });
  }
  G.stompRescue = function () { var w = G.world; if (w && w.player.stomping) stompRescue(holeInPath(w, w.player)); };

  function crash(kind, cause) {
    var w = G.world, p = w.player;
    if (p.crashed) return;
    p.crashed = true; w.crashCause = cause || null;
    p.mode = kind === 'kaboom' ? 'crater' : 'splat';
    var vx = p.vx, vy = p.vy;
    p.vx = 0; p.vy = 0; p.y = kind === 'splat' ? -18 : 0;
    // heat is only recomputed in stepFlight: clear it, or the heat vignette / HUD heat bar stay on through end + results
    p.meteor = false; p.heat = 0; p.fallT = 0; p.stomping = false; p.tow = null; p.boost = null; p.slip = null; p.spirit = null; p.launch = null;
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
      cause: w.crashCause || null,       // 'roof' = missed the jump (splat off the roof), else null
      dist: Math.max(0, p.x),
      dogId: w.dogId, dogName: w.dog.name,
      maxAlt: w.stats.maxAlt, maxSpeed: w.stats.maxSpeed, airTime: w.stats.airTime,
      presents: w.stats.presents, bounces: w.stats.bounces, flaps: w.stats.flaps, stomps: w.stats.stomps,
      jumpQuality: w.stats.jumpQuality, jumpAcc: w.stats.jumpAcc, jumpTier: w.stats.jumpTier, sweet: w.stats.sweet, runTime: w.runTime,
      milestones: Object.keys(w.flags.milestones)
    };
    w.endTimer = CFG.END_DELAY;
    setState('end');
    E.emit('runEnd', w.result);
  }
  G.endRun = endRun;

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
    p.stompTire = Math.max(0, (p.stompTire || 0) - (CFG.STOMP_TIRE_RECOVER || 0) * dt);
    p.stompTired = p.stompTire + 1 > (CFG.STOMP_FATIGUE_AFTER || 1e9); // the next stomp lands tired (HUD cue)
    if (p.tumble > 0) { p.tumble -= dt; if (!p.doomed) p.spin *= Math.exp(-1.2 * dt); }
    if (p.frozen > 0) { p.frozen -= dt; if (p.frozen <= 0) thaw(true); }
    else if (p.frozen < 0) p.frozen = 0; // never leave a negative freeze behind (it disabled the stomp zone + hole checks)

    // ---- input
    // action = SPACE / ↑ / W / left click / tap; 'up' marks ↑/W (pure flap, never auto-stomp);
    // down = ↓ / S / right click (explicit stomp, allowed anywhere, holes included)
    var act = Input.consume('action'), dn = Input.consume('down'), upKey = Input.consume('up');
    p.inStompZone = !p.onGround && p.y < CFG.STOMP_ZONE && p.vy < -250 && !p.meteor && !p.frozen && !p.tow;
    // hole check whenever the dog is coming down low (also slow, low bounces that aren't in the stomp zone)
    var low = p.inStompZone || p.stomping || (!p.onGround && p.y < CFG.STOMP_ZONE && p.vy < 0 && !p.frozen);
    var hc = low && !p.meteor && !p.tow ? holeCheck(w, p) : null;
    // p.holeRisk (HUD "HOP!", autopilot): SPACE here should hop/flap rather than stomp, or the fall needs help
    var hole = hc ? (p.stomping ? hc.stomp : (hc.fall || (p.inStompZone ? hc.stomp : null))) : null;
    // sliding along the ground toward a hole: SPACE hops (flap) out of it
    if (p.onGround && !p.meteor && !p.tow && p.vx > 40) hole = holeAheadOnGround(w, p);
    p.holeRisk = !!hole;
    if (p.meteor) {
      if (act || upKey) meteorFlap();
    } else if (!p.tow) {
      if (p.frozen > 0) {
        if (act || dn) { p.frozen -= 0.18; E.emit('iceStruggle', { x: p.x, y: p.y }); if (p.frozen <= 0) thaw(true); } // mashed free: shatter
      } else if (dn && !p.onGround) {
        stomp();
      } else if (act && !upKey && p.t - (p.stompLandAt || -9) < CFG.STOMP_GRACE) {
        // SPACE mashed for a stomp that just landed: swallowed (it used to flap right off the stomp bounce)
      } else if (act) {
        if (p.stomping && hole) stompRescue(hole);                 // flap cancels a stomp heading into a hole
        else if (p.inStompZone && !upKey && !(hc && hc.stomp) && stompReady(p)) stomp(); // SPACE near the ground = stomp (if the dash is ready), unless it would land in a hole
        else flap();
      }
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
      else if (!p.stomping) p.vy += p.vy * p.vy * CFG.VERT_DRAG_QUAD * air * dt;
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
    if (!p.meteor && !p.tow && !p.boost && !p.spirit && !p.launch && p.fromOrbit && p.vy < CFG.METEOR_FALL_VY && p.y > 300) p.fallT += dt;
    else if (!p.meteor) p.fallT = Math.max(0, p.fallT - dt * 3);
    p.heat = p.meteor ? 1 : U.clamp((p.fallT - CFG.METEOR_WARN_TIME) / (CFG.METEOR_TIME - CFG.METEOR_WARN_TIME), 0, 1);
    if (!p.meteor && p.fallT > CFG.METEOR_WARN_TIME && !w.flags.meteorWarned) {
      w.flags.meteorWarned = true;
      E.emit('meteorWarn', { x: p.x, y: p.y });
    }
    if (p.fallT < 0.2) w.flags.meteorWarned = false;
    if (!p.meteor && p.fallT > CFG.METEOR_TIME && p.y > CFG.METEOR_MIN_ALT) {
      p.meteor = true; p.meteorFlaps = 0; p.frozen = 0; p.cold = 0; p.wings = 0; p.wingsN = 0; p.stomping = false;
      if (p.blackout) { p.blackout = false; E.emit('oxygen', { phase: 'wake', x: p.x, y: p.y }); } // the heat wakes it up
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

    // ---- angle (visual): along velocity, with tumble spin
    var target = Math.atan2(p.vy, Math.max(1, p.vx));
    if (p.onGround) target = 0;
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
        E.emit('signpost', { name: sp2.name, km: sp2.km, x: p.x });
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
   *  the dog can't flap or dash and just drops until it's back in breathable air (or a meteor wakes it). */
  function stepOxygen(w, p, dt) {
    if (!p.helmet && p.y >= CFG.SPACE_Y) p.helmet = true;
    else if (p.helmet && p.y < CFG.SPACE_Y * 0.84) p.helmet = false;
    if (p.helmet) {
      var was = p.oxygen;
      p.oxygen = Math.max(0, p.oxygen - dt / CFG.OXYGEN_TIME);
      if (was >= CFG.OXYGEN_LOW && p.oxygen < CFG.OXYGEN_LOW && p.oxygen > 0) E.emit('oxygen', { phase: 'low', x: p.x, y: p.y });
      if (p.oxygen <= 0 && !p.blackout && !p.meteor) {
        p.blackout = true; p.stomping = false;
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
    if (hit && hit.type === 'hole') { crash('splat'); return; }
    if (p.onGround && p.vy <= 0 && !(hit && hit.type === 'trampoline')) { p.y = 0; p.vy = 0; return; }
    var impact = Math.max(0, -p.vy);
    p.y = 0;
    if (hit && hit.type === 'trampoline') {
      p.vy = Math.max(1700, impact * 1.08) * dog.bounce;
      p.vx = Math.max(p.vx * 1.05, 600);
      p.onGround = false; p.stomping = false; p.squash = 1;
      if (p.frozen > 0) thaw(true);
      w.stats.bounces++;
      E.emit('trampoline', { x: p.x, y: 0, vy: p.vy, obj: hit.obj });
      E.emit('bounce', { x: p.x, y: 0, vx: p.vx, vy: impact, strength: 1, kind: 'trampoline' });
      return;
    }
    var kind = 'normal', tired = 1;
    var SC = DL.Objects && DL.Objects.TUNE && DL.Objects.TUNE.chain;
    if (p.stomping) {
      kind = 'stomp';
      // stomps are free, so a long burst of them tires the dog: p.stompTire +1 per stomp landing (recovers
      // in stepFlight). The first CFG.STOMP_FATIGUE_AFTER of a burst are full power; after that the stomp
      // kick fades over CFG.STOMP_FATIGUE_RAMP stomps into the plain bounce it would have made without the
      // dash (never worse than not stomping, no cliff), breaking the chain. tired = remaining stomp power 1..0 (stompLand, FX/HUD).
      p.stompTire = (p.stompTire || 0) + 1;
      tired = 1 - U.clamp((p.stompTire - (CFG.STOMP_FATIGUE_AFTER || 1e9)) / (CFG.STOMP_FATIGUE_RAMP || 1), 0, 1);
      // fully tired = as if the dog hadn't dashed: a plain bounce of the impact it would have had without
      // the dash's extra speed (v^2 = v0^2 + 2gh), so a tired dash is never a free energy source
      var v0 = p.stompVy0 != null ? p.stompVy0 : -impact, v1 = p.stompVy1 != null ? p.stompVy1 : -impact;
      var impact0 = Math.sqrt(Math.max(0, v0 * v0 + impact * impact - v1 * v1));
      var plainVy = impact0 * CFG.BOUNCE_REST * dog.bounce, plainVx = p.vx * CFG.BOUNCE_FRICTION;
      var kickVy = CFG.STOMP_BOUNCE_VY * dog.stomp + 0.1 * p.vx, kickVx = p.vx * CFG.STOMP_BOUNCE_VX_MULT;
      // hole safety: a tired bounce that would come down in / just short of a hole (or slide into one)
      // is a full-power stomp instead, whose big bounce carries over like any stomp
      if (tired < 1 && tiredStompHole(w, p, dog, U.lerp(plainVy, kickVy, tired), U.lerp(plainVx, kickVx, tired))) tired = 1;
      // stomp chains: consecutive stomp landings build a speed multiplier (Objects.TUNE.chain),
      // relative to the speed the chain started with (bounded: no runaway compounding)
      var ch = p.chain = tired < 1 ? 0 : (p.chain || 0) + 1;
      var cm = SC && ch ? 1 + Math.min(SC.max, (ch - 1) * SC.step) : 1;
      if (ch === 1) p.chainVx = p.vx;
      p.chainMult = cm;
      if (ch > (w.stats.chain || 0)) w.stats.chain = ch;
      if (tired < 1) { p.vy = U.lerp(plainVy, kickVy, tired); p.vx = U.lerp(plainVx, kickVx, tired); }
      else {
        p.vy = kickVy * (SC ? 1 + Math.min(SC.vyMax, (ch - 1) * SC.vyStep) : 1);
        p.vx = Math.max(kickVx, (p.chainVx || p.vx) * CFG.STOMP_BOUNCE_VX_MULT * cm);
      }
      p.stomping = false; p.stompLandAt = p.t;
      E.emit('stompLand', { x: p.x, y: 0, vy: p.vy, impact: impact, chain: ch, mult: cm, tired: tired });
    } else if (p.frozen > 0) {
      p.chain = 0; p.chainMult = 1;
      kind = 'ice';
      p.vy = impact * 0.38;
      p.vx *= 0.93;
      p.frozen -= 1.0;
      if (p.frozen <= 0) thaw(true);
    } else {
      p.chain = 0; p.chainMult = 1;
      p.vy = impact * CFG.BOUNCE_REST * dog.bounce;
      p.vx *= CFG.BOUNCE_FRICTION;
    }
    p.squash = U.clamp(impact / 1400, 0.2, 1);
    if (p.vy < CFG.SLIDE_MIN_VY && (kind !== 'stomp' || tired < 1)) { // a tired stomp can land into a slide too
      p.vy = 0;
      if (!p.onGround) { p.onGround = true; E.emit('land', { x: p.x, y: 0, vx: p.vx }); }
    } else {
      p.onGround = false;
    }
    w.stats.bounces++;
    E.emit('bounce', { x: p.x, y: 0, vx: p.vx, vy: impact, strength: U.clamp(impact / 1600, 0, 1), kind: kind });
  }

  /** Hole safety for a tired stomp bounce (vy, vx just after the bounce): the hole it would come down in
   *  or just short of (bounce landing window, drag-shortened), or slide into when too low to fly, else null.
   *  The full-power stomp is then used instead (its big bounce carries over, like any stomp). */
  function tiredStompHole(w, p, dog, vy, vx) {
    vx = Math.max(0, vx);
    var lo, hi;
    if (vy < CFG.SLIDE_MIN_VY) { lo = p.x - 20; hi = p.x + vx * vx / (2 * CFG.SLIDE_DECEL) + 60; }
    else {
      var d = vx * 2 * vy / (CFG.GRAVITY * dog.weight);
      lo = p.x + d * 0.6 - 150 - 0.1 * vx; hi = p.x + d * 1.05 + 60;
    }
    var list = w.objects || [];
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (o.type === 'hole' && o.x + o.w / 2 > lo && o.x - o.w / 2 < hi) return o;
    }
    return null;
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
    p.frozen = dur || 3.2; p.cold = 1; p.stomping = false;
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
  function baseZoom() { var S = DL.screen; return Math.min(S.h / 1000, S.w / (S.h > S.w * 1.2 ? 820 : 1250)); }
  G.baseZoom = baseZoom;
  G.FAST_FLIGHT_ZOOM = 0.46; // × base: floor at high speed (camera zooms out with speed)
  G.MIN_FLIGHT_ZOOM = 0.58;   // × base; was 0.48 (hero got lost at altitude). Dogs.draw also up-scales the hero below ~0.82×.

  // gauge / ramp: keep the Falkbuilt roof line (+ the lit rooftop sign) in shot while the sled is on the in-run
  function rooftopFrame(tzWant, tyWant, p, zb) {
    var S = DL.screen, roof = Ramp.factory.roofY;
    var topNeed = p.y + 240, botNeed = roof - 80;         // headroom for the dog + HUD; a strip of facade under the roof
    var tz = Math.max(zb * 0.8, Math.min(tzWant, S.h / (topNeed - botNeed)));
    var visH = S.h / tz;
    var ty = Math.min(tyWant, botNeed + visH * 0.5);      // lower the camera until the roof is on screen
    ty = Math.max(ty, topNeed - visH * 0.5);              // ...but never lose the dog
    return [tz, ty];
  }

  function updateCamera(dt, snap) {
    var w = G.world, c = w.cam, p = w.player, S = DL.screen;
    var zb = baseZoom(), tx, ty, tz, rate = 6, zrate = 2.5, fr, dive = 0, yrate = 0;
    var st = G.state;
    if (st === 'title' || st === 'select' || st === 'boot') {
      tz = zb * 0.62;
      tx = -500 + Math.sin(w.time * 0.07) * 160;
      ty = S.h / tz * 0.5 - S.h / tz * 0.1;
      rate = 1.5; zrate = 1;
    } else if (st === 'gauge') {
      fr = rooftopFrame(zb * 1.05, p.y - 80, p, zb); tz = fr[0]; ty = fr[1];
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
      fr = rooftopFrame(tz, ty, p, zb); tz = fr[0]; ty = fr[1];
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
  G.updateCamera = updateCamera;

  /* ------------------------------------------------------------ step */
  function step(dt) {
    var w = G.world;
    if (!w) return;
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
    if (G.paused) return 0;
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

  function render(alpha, realDt) {
    var S = DL.screen, ctx = S.ctx, w = G.world;
    if (!w) return;
    realUpdate(realDt);
    var v = makeView(alpha);
    ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (v.shakeA) { ctx.translate(S.w / 2, S.h / 2); ctx.rotate(v.shakeA); ctx.translate(-S.w / 2, -S.h / 2); }
    var Sc = DL.Scenery, O = DL.Objects, D = DL.Dogs, FX = DL.FX, UI = DL.UI;
    safe(function () { Sc.drawSky(ctx, v); }, 'sky');
    safe(function () { Sc.drawBackground(ctx, v); }, 'background');
    safe(function () { Sc.drawGround(ctx, v); }, 'ground');
    safe(function () { O.draw(ctx, v, 'back'); }, 'objects-back');
    safe(function () { Sc.drawFactory(ctx, v); }, 'factory');
    safe(function () { FX.draw(ctx, v, 'back'); }, 'fx-back');
    safe(function () { if (w.sled.free) D.drawSled(ctx, v, w.sled); }, 'sled');
    safe(function () { D.draw(ctx, v, w.player, w); }, 'dog');
    safe(function () { O.draw(ctx, v, 'front'); }, 'objects-front');
    safe(function () { FX.draw(ctx, v, 'front'); }, 'fx-front');
    safe(function () { Sc.drawForeground(ctx, v); }, 'foreground');
    ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    safe(function () { FX.drawScreen(ctx, v); }, 'fx-screen');
    safe(function () { UI.drawHUD(ctx, v, w, G); }, 'hud');
  }

  G.realUpdateNow = function () { if (G.state === 'end' && G.world.endTimer <= 0) finishResults(); };

  // real-time (unscaled) bookkeeping: end-of-run delay, UI animation
  function realUpdate(realDt) {
    var w = G.world;
    if (G.paused) return;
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
