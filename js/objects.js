/* =====================================================================
 * objects.js  (owner: Gameplay)
 * All world pickups / hazards / interactables: spawning (deterministic
 * per world.seed + chunk/band cell), behaviour, collision effects on the
 * player, ground queries (holes, trampolines), craters, UFO, and the
 * procedural art for every object (sprite-cached where static).
 *
 * API:
 *   DL.Objects.reset(world)                 new run: clears world.objects
 *   DL.Objects.update(dt, world)            spawn ahead, animate, collide, despawn
 *   DL.Objects.groundContact(world, x)      -> {type:'hole'|'trampoline', obj} | null
 *   DL.Objects.addCrater(world, x)
 *   DL.Objects.spawn(world, type, x, y, opts) -> obj  (debug / scripted)
 *   DL.Objects.draw(ctx, view, layer)       layer 'back' | 'front'
 *   DL.Objects.TYPES                        list of type names
 *   DL.Objects.TUNE                         all strengths / spawn rates (live-tweakable)
 *
 * Spawning: the world is a grid of cells. Ground cells (one per CHUNK of x)
 * hold ground objects + the low sky (y < BAND). Sky cells (chunk, band b>=1)
 * cover y in [b*BAND, (b+1)*BAND) and are generated lazily when the player
 * gets within reach, so every altitude has things to do. Each cell is seeded
 * from (world.seed, chunk, band), so content is deterministic per seed.
 *
 * Object shape: { id, type, x, y, r, w, h, t, used, cd, vx, vy, phase, seed, variant, ... }
 * Effects mutate world.player (see CONTRACT.md "player fields").
 * ===================================================================== */
(function () {
  'use strict';
  var DL = window.DL, U = DL.U, CFG = DL.CFG, E = DL.events;
  var O = (DL.Objects = {});
  var CHUNK = 2400, BAND = 2400, AHEAD = 9000, BEHIND = 5000, VREACH = 5200;
  var TAU = Math.PI * 2;
  O.CHUNK = CHUNK; O.BAND = BAND;
  O.TYPES = ['present', 'rocket', 'wings', 'reindeer', 'trampoline', 'chinook', 'sleigh', 'storm', 'wind', 'hole', 'crater', 'ufo', 'helicopter'];
  var nextId = 1;

  /* ------------------------------------------------------------ tuning */
  var T = (O.TUNE = {
    present: { stamina: 4, goldStamina: 18, goldCount: 5, vx: 10, fallDamp: 0.96, magnetR: 130, comboWindow: 1.4, comboBonus: 1 },
    rocket: { t: 1.2, ax: 1500, ay: 3000, minVy: 250 },
    firework: { t: 1.15, ax: 800, ay: 2900, minVy: 400 },
    wings: { t: 7 },
    reindeer: { vx: 650, vy: 1250, stompVy: 1550, airVx: 520, airVy: 950 },
    chinook: { lift: 2600, coldMelt: 1.5 },
    sleigh: { t: 2.6, vx: 2700, vy: 280, releaseVx: 200, releaseVy: 750, gifts: 3, stamina: 25 },
    storm: { vxMul: 0.62, vy: -250, stun: 0.7, cd: 2 },
    wind: { push: 260, coldRate: 1.2, freeze: 3.2 },
    ufo: { t: 4.5, vx: 4200 },
    // boost lanes: above the cloud deck a line of gifts leads to a guaranteed rocket/firework.
    // launch lane (only after a PERFECT jump) after launchKm if y >= launchMinY; then only while minY <= y <= maxY. gapKm: km between lanes (+growKm per lane);
    // climb: how fast (u/s at the dog's speed) the lane rises from its entry point, so you must flap along it to reach the prize.
    lane: { launchKm: 3, launchMinY: 1100, minY: 2700, maxY: 4800, minVy: -900, gapKm: [5, 7], growKm: 2.5, max: 3, n: 7, dx: 230, climb: 520, launchClimb: 560, riseMin: 30, riseMax: 95, magnetR: 150, rocketMagnetR: 220 },
    // stomp-bounce chains: each consecutive stomp landing (no plain landing in between) adds
    // `step` to the horizontal speed multiplier (cap `max`) and `vyStep` to the bounce height.
    chain: { step: 0.08, max: 0.40, vyStep: 0.10, vyMax: 0.50 },
    // spawn-rate multipliers. rocket: applied to every random rocket/firework placement (+15% rockets per run).
    spawn: { rocket: 1.16 },
    // Falkbuilt heavy-lift helicopter hauling a bucket of dirt (rare: `chance` per run, appears between km[0]..km[1]
    // once the dog is below maxY; gives up past deadlineKm). Skids = hitch a ride (tow), bucket = dirt dump (p.dirty).
    heli: { scale: 1.2, chance: 0.22, km: [4, 18], deadlineKm: 40, maxY: 2300, minY: 780, topY: 2300, vx: 260, cable: 300, bucketR: 75,
            ride: { t: 1.7, vx: 1800, rise: 650, releaseVy: 420, releaseVx: 120 },
            dirty: 4, dirtyVxMul: 0.86, dirtyVy: 220, dirtyDrag: 0.05 },
    // hole warnings: holes in the landing path pulse once the dog is this low (and descending) or sliding
    holeWarn: { alt: 470, slideT: 1.3 }
  });
  function RM() { return (T.spawn && T.spawn.rocket) || 1; }

  O.reset = function (w) {
    w.objects = [];
    w.genChunk = 0;
    w.genCells = {};
    w.cold = 0;
    w.giftCombo = { n: 0, t: 0 };
    w.lanes = { n: 0, nextX: 0, hit: 0, armed: false };
    w.heli = null;
    if (w.player) w.player.dirty = 0;
    parts.length = 0; shells.length = 0;
  };

  function make(type, x, y, extra) {
    var o = { id: nextId++, type: type, x: x, y: y, r: 50, w: 0, h: 0, t: 0, used: false, cd: 0, vx: 0, vy: 0, phase: 'idle', seed: (nextId * 7919) % 1000 };
    if (extra) for (var k in extra) o[k] = extra[k];
    return o;
  }
  var DEFAULTS = {
    present: { r: 46 },
    rocket: { r: 52, variant: 'rocket' },
    wings: { r: 56 },
    reindeer: { r: 90, y: 0, variant: 'ground' },
    trampoline: { w: 300, y: 0 },
    chinook: { w: 1200, h: 9000 },
    sleigh: { r: 120, vx: 650 },
    storm: { r: 250 },
    wind: { w: 2200, h: 1400 },
    lane: { w: 2000, h: 800 },
    hole: { w: 240, y: 0 },
    crater: { w: 340, y: 0 },
    ufo: { r: 150 },
    helicopter: { r: 240, w: 640, h: 1200, vx: 260, phase: 'fly', swing: 0, swingV: 0 }
  };
  O.spawn = function (w, type, x, y, opts) {
    var d = DEFAULTS[type] || {};
    var o = make(type, x, 0, d);
    o.y = y != null ? y : (d.y != null ? d.y : 0);
    if (opts) for (var k in opts) o[k] = opts[k];
    if (type === 'reindeer' && o.variant === 'flying' && (y == null || y < 200)) o.y = 900;
    o.px = o.x; o.py = o.y;
    (w.objects = w.objects || []).push(o);
    return o;
  };

  /* ------------------------------------------------------------ generation */
  function cellRng(w, i, b) {
    return DL.RNG((w.seed ^ Math.imul(i + 1, 0x9E3779B1) ^ Math.imul(b + 7, 0x85EBCA6B)) >>> 0);
  }

  // Builder for one cell: keeps hazards/pickups from overlapping, optionally
  // refuses to place anything inside the current camera view (no pop-in).
  function Cell(w, r, x0, x1, avoidView) {
    this.w = w; this.r = r; this.x0 = x0; this.x1 = x1;
    this.ground = []; this.air = [];
    this.view = avoidView ? viewRect(w, 250) : null;
  }
  Cell.prototype.inView = function (x, y, rad) {
    var v = this.view;
    return v && x + rad > v.l && x - rad < v.r && y + rad > v.b && y - rad < v.t;
  };
  Cell.prototype.put = function (type, x, y, opts, rad) {
    if (this.inView(x, y, rad || 80)) return null;
    return O.spawn(this.w, type, x, y, opts);
  };
  Cell.prototype.freeGround = function (x, half) {
    var g = this.ground;
    for (var j = 0; j < g.length; j++) if (Math.abs(g[j][0] - x) < g[j][1] + half + 140) return false;
    g.push([x, half]); return true;
  };
  Cell.prototype.overlaps = function (x, y, rad) {
    var a = this.air;
    for (var j = 0; j < a.length; j++) { var dx = a[j][0] - x, dy = a[j][1] - y, rr2 = a[j][2] + rad; if (dx * dx + dy * dy < rr2 * rr2) return true; }
    return false;
  };
  Cell.prototype.freeAir = function (x, y, rad) {
    var a = this.air;
    for (var j = 0; j < a.length; j++) { var dx = a[j][0] - x, dy = a[j][1] - y, rr2 = a[j][2] + rad; if (dx * dx + dy * dy < rr2 * rr2) return false; }
    a.push([x, y, rad]); return true;
  };
  // place a thing somewhere free in [x0,x1] x [ya,yb]
  Cell.prototype.place = function (type, ya, yb, rad, opts) {
    for (var tries = 0; tries < 6; tries++) {
      var x = this.r.range(this.x0 + 100, this.x1 - 100), y = this.r.range(ya, yb);
      if (this.freeAir(x, y, rad)) return this.put(type, x, y, opts, rad);
    }
    return null;
  };
  // present formations
  Cell.prototype.gifts = function (kind, x, y, goldChance, n) {
    var r = this.r, pts = [], k;
    switch (kind) {
      case 'rise': n = n || r.int(4, 6); for (k = 0; k < n; k++) pts.push([x + k * 150, y + k * 115]); break;
      case 'fall': n = n || r.int(4, 6); for (k = 0; k < n; k++) pts.push([x + k * 150, y - k * 95]); break;
      case 'wave': n = n || r.int(7, 9); for (k = 0; k < n; k++) pts.push([x + k * 140, y + Math.sin(k / (n - 1) * TAU) * 130]); break;
      case 'ring': n = 8; for (k = 0; k < n; k++) pts.push([x + Math.cos(k / n * TAU) * 200, y + Math.sin(k / n * TAU) * 200]); break;
      case 'column': n = n || r.int(4, 6); for (k = 0; k < n; k++) pts.push([x + Math.sin(k * 1.3) * 60, y + k * 520]); break;
      default: { n = n || r.int(4, 7); var amp = r.range(90, 260); for (k = 0; k < n; k++) pts.push([x + k * 150, y + Math.sin(k / (n - 1) * Math.PI) * amp]); }
    }
    var last = pts.length - 1, gold = r.chance(goldChance || 0);
    var minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (k = 0; k < pts.length; k++) { minX = Math.min(minX, pts[k][0]); maxX = Math.max(maxX, pts[k][0]); minY = Math.min(minY, pts[k][1]); maxY = Math.max(maxY, pts[k][1]); }
    this.air.push([(minX + maxX) / 2, (minY + maxY) / 2, Math.max(maxX - minX, maxY - minY) / 2 + 60]);
    for (k = 0; k < pts.length; k++) if (pts[k][1] > 90) this.put('present', pts[k][0], pts[k][1], (gold && k === (kind === 'ring' ? 2 : last)) ? { golden: true, r: 58 } : null, 60);
  };
  Cell.prototype.randomGifts = function (ya, yb, gold) {
    var r = this.r;
    var kind = r.pick(['arc', 'arc', 'arc', 'rise', 'fall', 'wave']);
    var span = kind === 'wave' ? 1250 : 1000;
    for (var tries = 0; tries < 5; tries++) {
      var x = r.range(this.x0, this.x1 - span), y = r.range(ya, yb);
      if (kind === 'rise') y = Math.max(250, y - 300);
      if (kind === 'fall') y = Math.max(y, 600);
      var cy = kind === 'rise' ? y + 300 : kind === 'fall' ? y - 250 : y + 100;
      if (!this.overlaps(x + span / 2, cy, span / 2 + 80)) { this.gifts(kind, x, y, gold); return; }
    }
  };

  function viewRect(w, pad) {
    var S = DL.screen, c = w.cam;
    if (!c || !S) return null;
    var hw = S.w / 2 / c.zoom + pad, hh = S.h / 2 / c.zoom + pad;
    return { l: c.x - hw, r: c.x + hw, b: c.y - hh, t: c.y + hh };
  }

  // Ground cell: everything on the snow + the low sky (y < BAND).
  function genGround(w, i) {
    var r = cellRng(w, i, 0), x0 = i * CHUNK, x1 = x0 + CHUNK, km = U.toKm(x0);
    var c = new Cell(w, r, x0, x1, false);
    if (i === 0) {
      // tutorial: gifts right after the lip, a rising line inviting the first flaps
      for (var a = 0; a < 5; a++) O.spawn(w, 'present', 700 + a * 170, 700 + Math.sin(a / 4 * Math.PI) * 180);
      c.gifts('rise', 1700, 520, 0, 4);
      return;
    }
    if (i === 1) {
      // an early taste of the toys: a trampoline or a reindeer
      if (r.chance(0.5)) O.spawn(w, 'trampoline', x0 + r.range(500, 1900), 0);
      else O.spawn(w, 'reindeer', x0 + r.range(500, 1900), 0);
      c.randomGifts(250, 1300, 0);
      return;
    }

    // ---- ground set-pieces
    var hole = null;
    if (x0 > 4000 && r.chance(0.44 + Math.min(0.22, km / 300))) {
      var hx = r.range(x0 + 200, x1 - 200), hw = r.range(190, 330);
      if (c.freeGround(hx, hw / 2)) {
        hole = O.spawn(w, 'hole', hx, 0, { w: hw });
        // risk / reward: a low gift line skimming the hole
        if (r.chance(0.45)) c.gifts('arc', hx - 300, r.range(150, 260), 0.15, 5);
      }
    }
    if (km > 25 && r.chance(Math.min(0.3, (km - 25) / 250))) {
      var gx = r.range(x0 + 300, x1 - 300);
      // "gauntlet": trampoline flanked by holes
      if (c.freeGround(gx, 620)) {
        O.spawn(w, 'trampoline', gx, 0);
        O.spawn(w, 'hole', gx - 420, 0, { w: r.range(170, 240) });
        O.spawn(w, 'hole', gx + 420, 0, { w: r.range(170, 240) });
      }
    }
    if (r.chance(0.24)) { var tx = r.range(x0, x1); if (c.freeGround(tx, 210)) O.spawn(w, 'trampoline', tx, 0); }
    if (r.chance(0.30)) {
      var rx = r.range(x0, x1);
      if (c.freeGround(rx, 130)) {
        O.spawn(w, 'reindeer', rx, 0);
        if (r.chance(0.35)) c.gifts('rise', rx + 120, 420, 0.1, 4);
      }
      if (r.chance(0.25) && c.freeGround(rx + 330, 130)) O.spawn(w, 'reindeer', rx + 330, 0, { seed: 3 });
    }
    if (km > 4 && r.chance(0.13)) {
      var cx = r.range(x0, x1);
      O.spawn(w, 'chinook', cx, 0);
      // gifts riding the updraft
      if (r.chance(0.7)) c.gifts('column', cx, 900, 0.2, r.int(4, 6));
    }

    // ---- low sky
    var arcs = r.int(1, 2);
    for (var k = 0; k < arcs; k++) c.randomGifts(r.next() < 0.65 ? 200 : 1200, r.next() < 0.65 ? 1300 : 2100, 0.06);
    if (r.chance(0.30 * RM())) c.place('rocket', 300, 2200, 120, { variant: r.chance(0.4) ? 'firework' : 'rocket' });
    if (r.chance(0.08)) c.place('wings', 500, 2200, 120);
    if (r.chance(0.07)) c.place('sleigh', 1400, 2300, 260);
    if (km > 2 && r.chance(0.06)) c.place('reindeer', 700, 2000, 200, { variant: 'flying', vx: 260 });
    if (km > 3 && r.chance(0.18)) c.place('storm', 1300, 2300, 330);
    if (km > 6 && r.chance(0.10)) c.place('wind', 1000, 2200, 700);
    if (r.chance(0.07)) {
      // ring of gifts around a prize
      var ringX = r.range(x0 + 300, x1 - 300), ringY = r.range(700, 1900);
      if (c.freeAir(ringX, ringY, 260)) { c.gifts('ring', ringX, ringY, 0.25); O.spawn(w, r.chance(Math.min(0.85, 0.6 * RM())) ? 'rocket' : 'wings', ringX, ringY, r.chance(0.5) ? { variant: 'firework' } : null); }
    }
  }

  // Sky cell (band b >= 1): y in [b*BAND, (b+1)*BAND).
  function genSky(w, i, b) {
    var r = cellRng(w, i, b), x0 = i * CHUNK, x1 = x0 + CHUNK, km = U.toKm(x0);
    var y0 = b * BAND, y1 = y0 + BAND;
    var c = new Cell(w, r, x0, x1, true);
    var lo = y0 + 150, hi = y1 - 150;
    if (y0 >= CFG.SPACE_Y) {
      // space: sparse, golden gifts, a rare rocket
      if (r.chance(0.4)) c.randomGifts(lo, hi, 0.35);
      if (r.chance(0.06 * RM())) c.place('rocket', lo, hi, 120, { variant: 'rocket' });
      return;
    }
    var low = b === 1;
    var arcs = r.chance(low ? 0.75 : 0.5) ? 1 : 0;
    for (var k = 0; k < arcs; k++) c.randomGifts(lo, hi, low ? 0.12 : 0.2);
    if (r.chance((low ? 0.18 : 0.10) * RM())) c.place('rocket', lo, hi, 120, { variant: r.chance(0.45) ? 'firework' : 'rocket' });
    if (r.chance(low ? 0.07 : 0.05)) c.place('wings', lo, hi, 120);
    if (r.chance(low ? 0.12 : 0.06)) c.place('sleigh', lo, hi, 260);
    if (low && r.chance(0.05)) c.place('reindeer', lo, hi, 200, { variant: 'flying', vx: 260 });
    if (km > 3 && r.chance(low ? 0.38 : 0.36)) c.place('storm', lo, hi, 330);
    if (km > 3 && r.chance(0.12)) c.place('storm', lo, hi, 330);
    if (km > 6 && r.chance(low ? 0.2 : 0.26)) c.place('wind', lo, hi, 700);
  }

  // debug / QA: generate one cell directly (b = 0 -> ground cell)
  O._genCell = function (w, i, b) { if (b) genSky(w, i, b); else genGround(w, i); };

  function generate(w) {
    var p = w.player;
    var ahead = Math.max(p.x, w.cam ? w.cam.x : 0) + AHEAD;
    while (w.genChunk * CHUNK < ahead) { if (!w.noSpawn) genGround(w, w.genChunk); w.genChunk++; }
    if (w.noSpawn || DL.Game.state !== 'flight') return;
    var cells = w.genCells || (w.genCells = {});
    var i0 = Math.max(1, Math.floor((p.x - 1500) / CHUNK)), i1 = Math.floor(ahead / CHUNK);
    var b0 = Math.max(1, Math.floor((p.y - VREACH) / BAND)), b1 = Math.min(40, Math.floor((p.y + VREACH) / BAND));
    for (var b = b0; b <= b1; b++) {
      for (var i = i0; i <= i1; i++) {
        var key = i * 64 + b;
        if (cells[key]) continue;
        cells[key] = 1;
        genSky(w, i, b);
      }
    }
    laneDirector(w, p);
    heliDirector(w, p);
  }

  /* ------------------------------------------------------------ helicopter */
  // Once per run (TUNE.heli.chance, decided from the seed) a Falkbuilt heavy-lift helicopter crosses the
  // low sky with a bucket of dirt on a long cable. It enters just off-screen ahead (right-edge cue first),
  // placed so the dog's no-input path runs somewhere between the skids (ride) and the bucket (dirt dump).
  function heliDirector(w, p) {
    var H = T.heli, hz = w.heli;
    if (!hz) {
      var r0 = cellRng(w, 911, 93);
      hz = w.heli = { armed: r0.chance(H.chance), x: U.fromKm(r0.range(H.km[0], H.km[1])), off: r0.range(60, 560), done: false };
    }
    if (!hz.armed || hz.done || p.x < hz.x) return;
    if (U.toKm(p.x) > H.deadlineKm) { hz.done = true; return; }
    if (p.tow || p.meteor || p.boost || p.crashed || p.onGround || p.vx < 600 || p.y > H.maxY || p.y < 120) return;
    var view = viewRect(w, 0);
    var x = Math.max(view ? view.r + 420 : p.x + 2400, p.x + 1600);
    var vh = Math.min(H.vx, p.vx * 0.3);
    var meet = x + vh * (x - p.x) / Math.max(300, p.vx - vh);
    var y0 = U.clamp(predictPath(w, p, [meet])[0] + hz.off, H.minY, H.topY), y = null, fallback = null;
    // keep clear of an active boost lane (its gifts / prize firework + label) and of loose rockets/fireworks/wings:
    // try the planned height, then nudge it; if every height sits on a lane, wait until the dog is past it
    var tries = [0, 280, -280, 560, -560];
    for (var t = 0; t < tries.length && y == null; t++) {
      var cy = U.clamp(y0 + tries[t], H.minY, H.topY), laneHit = false, pickHit = false;
      for (var i = 0; i < w.objects.length && !laneHit; i++) {
        var lo = w.objects[i];
        if (lo.type === 'lane') {
          if (laneActive(lo, p) && heliLaneClash(x, cy, vh, p, lo.x - lo.w / 2, lo.x + lo.w / 2, lo.y - lo.h / 2, lo.y + lo.h / 2)) laneHit = true;
        } else if ((lo.type === 'rocket' || lo.type === 'wings') && !lo.used && !pickHit) {
          if (heliLaneClash(x, cy, vh, p, lo.x - 90, lo.x + 90, lo.y - 90, lo.y + 190)) pickHit = true;
        }
      }
      if (laneHit) continue;
      if (!pickHit) y = cy; else if (fallback == null) fallback = cy;
    }
    if (y == null && fallback != null) {
      // only loose pickups in the way at every height: lift/drop the off-screen ones clear of rotor and bucket
      y = fallback;
      for (var j = 0; j < w.objects.length; j++) {
        var po = w.objects[j];
        if ((po.type !== 'rocket' && po.type !== 'wings') || po.used || po.lane || (view && po.x < view.r + 100)) continue;
        if (!heliLaneClash(x, y, vh, p, po.x - 90, po.x + 90, po.y - 90, po.y + 190)) continue;
        var up = y + 200 + 300, dn = y - 720 - 330;
        po.y = dn > 260 && Math.abs(dn - po.y) < Math.abs(up - po.y) ? dn : up;
      }
    }
    if (y == null) return;
    hz.done = true;
    hz.obj = O.spawn(w, 'helicopter', x, y, { vx: vh });
  }
  // a lane still matters until its prize is taken or the dog is well past it
  function laneActive(lo, p) { return !(lo.rocket && (lo.rocket.used || p.x > lo.rocket.x + 300)); }
  // would a flying helicopter at (hx, hy) moving at vh overlap the box [lx0..lx1]x[ly0..ly1] before the dog
  // has flown past it? Covers the rotor/body (+-380 x, +200 up) and the bucket on its cable (~700 below).
  function heliLaneClash(hx, hy, vh, p, lx0, lx1, ly0, ly1) {
    var k = T.heli.scale / 1.2, pad = 140;
    if (hy + 200 * k + pad < ly0 || hy - 720 * k - pad > ly1) return false;
    var tPass = Math.max(0, lx1 + 600 - p.x) / Math.max(300, p.vx);
    var hx0 = hx - 380 * k - pad, hx1 = hx + vh * tPass + 380 * k + pad;
    return hx1 > lx0 && hx0 < lx1;
  }
  // a new lane is about to be placed over [x0..x1]x[y0..y1]: if the flying helicopter would sit on it, move it
  // out of the way (still off-screen: remove it and re-arm it for after the lane) or hold the lane back (in view).
  function laneClearOfHeli(w, p, x0, x1, y0, y1, view) {
    var hz = w.heli, o = hz && hz.obj;
    if (!o || o.phase !== 'fly' || w.objects.indexOf(o) < 0) return true;
    if (!heliLaneClash(o.x, o.y, o.vx, p, x0 - 200, x1 + 200, y0 - 200, y1 + 200)) return true;
    if (view && o.x - 380 * T.heli.scale / 1.2 > view.r) {
      w.objects.splice(w.objects.indexOf(o), 1);
      hz.obj = null; hz.done = false; hz.x = x1 + 600;
      return true;
    }
    return false;
  }
  // bucket centre (world) for a given swing angle: hook under the belly, cable, then the sling chains
  function heliBucket(o) {
    var k = T.heli.scale, a = o.swing || 0, L = (T.heli.cable + 105) * k;
    return [o.x + 40 * k + Math.sin(a) * L, o.y - 50 * k - Math.cos(a) * L];
  }
  // where the helicopter sits while the dog hangs from its front skid
  function heliTowPos(px, py) { var k = T.heli.scale; return [px - 80 * k, py + 105 * k + 20]; }

  /* ------------------------------------------------------------ boost lanes */
  // Lanes of glowing gifts that lead to a guaranteed rocket/firework, so a skilled
  // flyer can push further on purpose. Lane 0 is a "launch lane" (a firework, offered
  // after a PERFECT jump once past TUNE.lane.launchKm and flying high); lanes otherwise only appear while
  // you are above the cloud deck (y >= minY), every few km (the gap grows, max per run).
  // Each lane is placed just off-screen ahead along the dog's predicted no-input path
  // and rises above it, so you have to flap along it to reach the prize.
  // Deterministic per (seed, lane index, dog state).
  function laneDirector(w, p) {
    var L = T.lane, lz = w.lanes || (w.lanes = { n: 0, nextX: 0, hit: 0, armed: false });
    if (lz.n >= L.max || p.tow || p.meteor || p.boost || p.frozen > 0 || p.stun > 0 || p.vx < 700 || p.vy < L.minVy) return;
    if (!lz.armed) { lz.armed = true; lz.nextX = U.fromKm(L.launchKm); }
    if (p.x < lz.nextX || p.y > L.maxY) return;
    // the low launch lane is the reward for a PERFECT jump; otherwise lanes start above the clouds
    var launchOk = lz.n === 0 && w.stats.jumpQuality === 'perfect';
    if (p.y < (launchOk ? Math.min(L.launchMinY, L.minY) : L.minY)) return;
    spawnLane(w, p, lz);
  }
  // no-input trajectory (same gravity/drag as the game) sampled at x positions
  function predictPath(w, p, xs) {
    var dog = w.dog.stats, x = p.x, y = p.y, vx = Math.max(300, p.vx), vy = p.vy, out = [], k = 0, dt = 1 / 30;
    for (var it = 0; it < 240 && k < xs.length; it++) {
      var air = 1 - 0.7 * U.smoothstep(CFG.SPACE_Y * 0.7, CFG.SPACE_Y, y);
      var g = CFG.GRAVITY * DL.Game.gravityScale(y) * (p.wings > 0 ? 0.38 : 1) * dog.weight;
      var sp = Math.hypot(vx, vy), drag = (CFG.AIR_DRAG_LIN + CFG.AIR_DRAG_QUAD * sp) * dog.drag * air;
      vy -= g * dt; vx -= vx * drag * dt;
      if (vy > 0) vy -= vy * drag * dt; else vy += vy * vy * CFG.VERT_DRAG_QUAD * air * dt;
      var nx = x + vx * dt, ny = y + vy * dt;
      while (k < xs.length && xs[k] <= nx) { out.push(U.lerp(y, ny, (xs[k] - x) / Math.max(1e-6, nx - x))); k++; }
      x = nx; y = ny;
    }
    while (out.length < xs.length) out.push(y);
    return out;
  }
  function spawnLane(w, p, lz) {
    var L = T.lane, r = cellRng(w, 700 + lz.n, 97), launch = lz.n === 0 && p.y < L.minY;
    var view = viewRect(w, 320);
    var x0 = Math.max(view ? view.r + 120 : p.x + 2600, p.x + 1500);
    var xs = [], k;
    for (k = 0; k < L.n; k++) xs.push(x0 + k * L.dx);
    var rx = x0 + L.n * L.dx + 170;
    xs.push(rx);
    // the lane starts on the predicted path (easy to enter), then climbs at a steady rate in time
    // (TUNE.lane.climb u/s at the dog's speed) while the natural arc sinks away: flap along it
    var path = predictPath(w, p, xs), vxe = Math.max(700, p.vx * 0.95);
    var rise = U.clamp((launch ? L.launchClimb : L.climb) * L.dx / vxe, L.riseMin, L.riseMax);
    var ys = Math.max(launch ? 260 : L.minY - 500, Math.min(path[0], p.y + 900));
    var pts = [];
    for (k = 0; k < L.n; k++) pts.push([xs[k], ys + k * rise + Math.sin(k / (L.n - 1) * Math.PI) * 30]);
    var ry = pts[L.n - 1][1] + rise * (rx - xs[L.n - 1]) / L.dx + 30;
    var y0 = Math.min(pts[0][1], ry), y1 = Math.max(pts[0][1], ry);
    // never put a lane under the Falkbuilt helicopter (rotor over the FIREWORK! label): move it or wait
    if (!laneClearOfHeli(w, p, x0, rx, y0, y1, viewRect(w, 0))) return;
    // clear the lane of storms / arctic wind that are still off-screen
    for (var i = w.objects.length - 1; i >= 0; i--) {
      var o = w.objects[i];
      if (o.type !== 'storm' && o.type !== 'wind') continue;
      var hw = o.type === 'wind' ? o.w / 2 : o.r, hh = o.type === 'wind' ? o.h / 2 : o.r;
      if (o.x + hw < x0 - 200 || o.x - hw > rx + 400 || o.y - hh > y1 + 450 || o.y + hh < y0 - 450) continue;
      if (view && o.x - hw < view.r) continue;
      w.objects.splice(i, 1);
    }
    var fw = launch || (lz.n % 2 === 1 ? r.chance(0.6) : r.chance(0.35));
    var rocket = O.spawn(w, 'rocket', rx, ry, { variant: fw ? 'firework' : 'rocket', lane: true });
    var gifts = [];
    for (k = 0; k < pts.length; k++) gifts.push(O.spawn(w, 'present', pts[k][0], pts[k][1], k === pts.length - 1 && r.chance(0.5) ? { lane: true, golden: true, r: 58 } : { lane: true }));
    pts.push([rx, ry]);
    O.spawn(w, 'lane', (x0 + rx) / 2, (y0 + y1) / 2, { w: rx - x0 + 400, h: y1 - y0 + 400, pts: pts, rocket: rocket, gifts: gifts, idx: lz.n });
    lz.n++;
    lz.nextX = rx + U.fromKm(r.range(L.gapKm[0], L.gapKm[1]) + L.growKm * (lz.n - 1));
    E.emit('boostLane', { x: x0, y: pts[0][1], rocketX: rx, rocketY: ry, kind: fw ? 'firework' : 'rocket', n: lz.n, launch: launch });
  }

  /* ------------------------------------------------------------ helpers */
  function touch(p, o, extra) { var rr = o.r + (extra || 40); return U.dist2(p.x, p.y, o.x, o.y) < rr * rr; }
  function inZone(p, o) { return p.x > o.x - o.w / 2 && p.x < o.x + o.w / 2 && p.y > o.y - o.h / 2 && p.y < o.y + o.h / 2; }
  function pickup(w, o, extra) {
    var payload = { type: o.type, x: o.x, y: o.y, obj: o };
    if (extra) for (var k in extra) payload[k] = extra[k];
    E.emit('pickup', payload);
  }
  function rnd(a, b) { return a + (b - a) * Math.random(); }

  /* ------------------------------------------------------------ local object particles (cosmetic) */
  var parts = [], shells = [];
  function part(kind, x, y, vx, vy, life, size, color, opt) {
    if (parts.length > 500) return;
    var q = { kind: kind, x: x, y: y, vx: vx, vy: vy, life: life, max: life, size: size, color: color, g: 0, drag: 1.5, rot: rnd(0, TAU), spin: rnd(-6, 6) };
    if (opt) for (var k in opt) q[k] = opt[k];
    parts.push(q);
  }
  var FIREWORK_COLS = ['#ff6b6b', '#ffd43b', '#69db7c', '#4dabf7', '#da77f2', '#ffffff', '#ffa94d'];
  function firework(x, y, col, n, ivx, ivy) {
    n = n || 34; ivx = ivx || 0; ivy = ivy || 0;
    var col2 = FIREWORK_COLS[(FIREWORK_COLS.indexOf(col) + 3) % FIREWORK_COLS.length];
    for (var k = 0; k < n; k++) {
      var a = k / n * TAU + rnd(-0.08, 0.08), s = rnd(500, 760);
      part('shell', x, y, Math.cos(a) * s + ivx, Math.sin(a) * s + ivy, rnd(0.9, 1.3), rnd(6, 9), k % 3 ? col : col2, { g: 380, drag: 1.6 });
    }
    part('flash', x, y, ivx, ivy, 0.25, 220, col, { drag: 0 });
  }
  function updateParts(dt, w) {
    for (var i = parts.length - 1; i >= 0; i--) {
      var q = parts[i];
      q.life -= dt;
      if (q.life <= 0) { parts.splice(i, 1); continue; }
      if (q.home) {
        // gift flying into the dog
        var p = w.player, k = 1 - q.life / q.max, e = 1 - k * k;
        q.x = p.x + q.rx * e; q.y = p.y + q.ry * e + Math.sin(k * Math.PI) * 220;
        q.rot += q.spin * dt;
        continue;
      }
      q.vy -= q.g * dt;
      var d = Math.exp(-q.drag * dt);
      q.vx *= d; q.vy *= d;
      q.x += q.vx * dt; q.y += q.vy * dt;
      q.rot += q.spin * dt;
    }
    for (var j = shells.length - 1; j >= 0; j--) {
      var s = shells[j];
      s.t -= dt;
      if (s.t <= 0) { var pl = w.player; firework(pl.x + s.dx, pl.y + s.dy, s.col, 34, pl.vx * 0.75, pl.vy * 0.5); shells.splice(j, 1); }
    }
  }

  /* ------------------------------------------------------------ update */
  O.update = function (dt, w) {
    if (!w.objects) O.reset(w);
    var p = w.player, dog = w.dog.stats;
    var flying = DL.Game.state === 'flight';
    generate(w);

    // UFO appears once per run when in space
    if (flying && !w.flags.ufoUsed && !w.ufoSpawned && p.y > CFG.SPACE_Y * 0.97) {
      w.ufoSpawned = true;
      O.spawn(w, 'ufo', p.x + 1800, p.y + 700, { phase: 'approach' });
    }

    var gc = w.giftCombo || (w.giftCombo = { n: 0, t: 0 });
    if (gc.t > 0) { gc.t -= dt; if (gc.t <= 0) gc.n = 0; }

    // covered in dirt (helicopter bucket): a modest drag until it shakes off
    if (p.dirty > 0) {
      p.dirty = flying && !p.crashed ? Math.max(0, p.dirty - dt) : p.dirty;
      if (flying && !p.tow && !p.crashed) p.vx -= p.vx * T.heli.dirtyDrag * dt;
    }
    // hole warnings: where would the dog touch down from here?
    var hwX0 = 0, hwX1 = -1, hwLand = null;
    if (flying && !p.crashed && !p.tow) {
      if (p.onGround) { hwX0 = p.x - 40; hwX1 = p.x + p.vx * T.holeWarn.slideT; hwLand = null; }
      else if (p.y < T.holeWarn.alt && (p.vy < 0 || p.stomping || p.meteor)) {
        var gW = CFG.GRAVITY * DL.Game.gravityScale(p.y) * (p.wings > 0 ? 0.38 : 1) * dog.weight;
        var tl = (p.vy + Math.sqrt(Math.max(0, p.vy * p.vy + 2 * gW * Math.max(0, p.y)))) / Math.max(1, gW);
        hwLand = p.x + p.vx * tl; hwX0 = p.x - 40; hwX1 = hwLand + 260;
      }
    }

    var inWind = false, inUpdraft = false;
    var list = w.objects;
    for (var i = list.length - 1; i >= 0; i--) {
      var o = list[i];
      o.px = o.x; o.py = o.y;
      o.t += dt;
      if (o.cd > 0) o.cd -= dt;
      // despawn behind
      if (o.x + (o.w || 0) < p.x - BEHIND && o.type !== 'crater' && !(p.tow && p.tow.obj === o)) { list.splice(i, 1); continue; }
      switch (o.type) {
        case 'present': {
          if (!o.used && flying && !p.meteor) {
            // gentle magnet so near-misses still feel good
            var mr = (o.lane ? T.lane.magnetR : T.present.magnetR) + (o.golden ? 40 : 0), d2 = U.dist2(p.x, p.y, o.x, o.y);
            if (d2 < mr * mr) { var kk = Math.min(1, dt * 7); o.x += (p.x - o.x) * kk; o.y += (p.y - o.y) * kk; }
            if (touch(p, o, 45)) {
              o.used = true; o.t = 0;
              gc.n = gc.t > 0 ? gc.n + 1 : 1; gc.t = T.present.comboWindow;
              var add = o.golden ? T.present.goldCount : 1;
              w.stats.presents += add;
              var st = (o.golden ? T.present.goldStamina : T.present.stamina) + (gc.n >= 5 ? T.present.comboBonus : 0);
              p.stamina = Math.min(CFG.STAMINA_MAX * dog.stamina, p.stamina + st);
              p.vx += T.present.vx * (o.golden ? 3 : 1);
              if (p.vy < 0) p.vy *= T.present.fallDamp;
              p.fallT = Math.max(0, p.fallT - 0.25);
              pickup(w, o, { count: w.stats.presents, combo: gc.n, golden: !!o.golden, value: add });
              part('ring', o.x, o.y, p.vx * 0.6, p.vy * 0.6, 0.45, o.golden ? 150 : 95, o.golden ? '#ffd43b' : '#ffffff', { drag: 3 });
              for (var s = 0; s < (o.golden ? 14 : 6); s++) part('star', o.x, o.y, p.vx * 0.5 + rnd(-380, 380), p.vy * 0.5 + rnd(-380, 380), rnd(0.4, 0.8), rnd(7, 13), o.golden ? '#ffe066' : '#fff6c2', { drag: 3 });
            }
          }
          if (o.used && o.t > 0.45) list.splice(i, 1);
          break;
        }
        case 'rocket':
          if (o.lane && !o.used && flying && !p.meteor && !p.tow) {
            // lane rockets home in on a dog that made it close: "within reach"
            var lr = T.lane.rocketMagnetR, ld2 = U.dist2(p.x, p.y, o.x, o.y);
            // (carried along at the dog's own velocity, so it closes in instead of trailing ~180 u behind forever)
            if (ld2 < lr * lr) { var lk = Math.min(1, dt * 6); o.x += (p.x - o.x) * lk + p.vx * dt; o.y += (p.y - o.y) * lk + p.vy * dt; }
          }
          if (!o.used && flying && !p.meteor && touch(p, o, 55)) {
            o.used = true;
            if (o.lane && w.lanes) w.lanes.hit++;
            var fw = o.variant === 'firework', R = fw ? T.firework : T.rocket;
            p.boost = { kind: fw ? 'firework' : 'rocket', t: R.t, ax: R.ax, ay: R.ay };
            p.vy = Math.max(p.vy, R.minVy);
            p.onGround = false; p.stomping = false;
            if (p.frozen > 0) DL.Game.thaw(true);
            w.stats.boosts++;
            pickup(w, o, { kind: p.boost.kind });
            if (fw) for (var f = 0; f < 4; f++) shells.push({ t: 0.18 + f * 0.27, dx: rnd(-200, 500), dy: rnd(150, 500), col: FIREWORK_COLS[(o.seed + f) % FIREWORK_COLS.length] });
            list.splice(i, 1);
          }
          break;
        case 'wings':
          if (!o.used && flying && !p.meteor && touch(p, o, 55)) {
            o.used = true; p.wings = T.wings.t;
            if (p.frozen > 0) DL.Game.thaw(false);
            pickup(w, o);
            for (var wf = 0; wf < 16; wf++) part('feather', o.x, o.y, rnd(-300, 300), rnd(-100, 400), rnd(1, 1.8), rnd(12, 18), '#ffffff', { g: 120, drag: 2.5 });
            list.splice(i, 1);
          }
          break;
        case 'reindeer':
          if (o.variant === 'flying') {
            if (o.phase !== 'kick') { o.x += (o.vx || 0) * dt; o.y += Math.sin(o.t * 2 + o.seed) * 60 * dt; }
            else { o.x += 900 * dt; o.y += 500 * dt; if (o.t > 3) { list.splice(i, 1); break; } }
            if (Math.random() < dt * 20) part('star', o.x - 80, o.y - 10, rnd(-80, 0), rnd(-40, 40), 0.7, rnd(5, 9), '#fff3bf', { drag: 1 });
            if (!o.used && flying && !p.meteor && !p.tow && touch(p, o, 30)) {
              o.used = true; o.phase = 'kick'; o.t = 0;
              p.vx += T.reindeer.airVx; p.vy = Math.max(p.vy, 0) + T.reindeer.airVy;
              p.stomping = false;
              if (p.frozen > 0) p.frozen = Math.max(0.01, p.frozen - 1.5);
              E.emit('kick', { x: p.x, y: p.y });
              pickup(w, o, { kind: 'flying' });
            }
            break;
          }
          if (o.phase === 'kick') { if (o.t > 0.9) o.phase = 'idle'; }
          else if (!o.used) {
            var near = flying && p.x < o.x + 60 && o.x - p.x < 900 && p.y < 700;
            o.phase = near ? 'ready' : 'idle';
          }
          if (!o.used && flying && !p.meteor && !p.tow && p.x > o.x - 210 && p.x < o.x + 90 && p.y < 300) {
            o.used = true; o.phase = 'kick'; o.t = 0;
            var stompK = p.stomping;
            p.vx += T.reindeer.vx; p.vy = Math.max(p.vy, 0) + (stompK ? T.reindeer.stompVy : T.reindeer.vy);
            p.onGround = false; p.stomping = false;
            if (p.frozen > 0) p.frozen = Math.max(0.01, p.frozen - 1.5);
            E.emit('kick', { x: p.x, y: p.y });
            pickup(w, o, { kind: 'ground', super: stompK });
          }
          break;
        case 'trampoline':
          if (o.phase === 'boing' && o.t > 0.9) o.phase = 'idle';
          o.near = flying && o.x - p.x < 1400 && o.x - p.x > -200 && p.y < 1500;
          break;
        case 'chinook':
          if (flying && !p.meteor && p.x > o.x - o.w / 2 && p.x < o.x + o.w / 2 && p.y < o.h) {
            inUpdraft = true;
            var lift = T.chinook.lift * (1 - p.y / o.h) * (p.frozen > 0 ? 0.6 : 1);
            p.vy += lift * dt;
            p.fallT = 0;
            p.cold = Math.max(0, p.cold - dt * T.chinook.coldMelt);
            if (Math.random() < dt * 30) part('leaf', p.x + rnd(-200, 200), p.y - rnd(150, 300), rnd(-60, 60), rnd(500, 800), rnd(0.6, 1), rnd(6, 10), Math.random() < 0.5 ? '#ffb86b' : '#ffe08a', { drag: 1 });
          }
          break;
        case 'sleigh':
          if (o.phase === 'idle') {
            o.x += o.vx * dt; o.y += Math.sin(o.t * 1.5 + o.seed) * 30 * dt;
            if (Math.random() < dt * 18) part('star', o.x - 110, o.y + 20, rnd(-120, -40), rnd(-60, 20), 0.8, rnd(5, 9), '#ffe8a3', { drag: 1 });
          } else if (o.phase === 'tow') {
            o.x = p.x + 190; o.y = p.y + 60;
            if (!p.tow || p.tow.obj !== o) {
              o.phase = 'leave'; o.t = 0;
              if (!o.gifted && !p.crashed && flying) {
                // Santa tosses a few gifts as he lets go
                o.gifted = true;
                var gifts = T.sleigh.gifts;
                w.stats.presents += gifts;
                p.stamina = Math.min(CFG.STAMINA_MAX * dog.stamina, p.stamina + T.sleigh.stamina);
                for (var gk = 0; gk < gifts; gk++) part('gift', o.x, o.y, 0, 0, 0.45 + gk * 0.12, 30, null, { home: true, rx: o.x - p.x - 40 + gk * 40, ry: o.y - p.y + 70, ci: (o.seed + gk) % 5 });
                pickup(w, { type: 'present', x: p.x, y: p.y }, { count: w.stats.presents, combo: 1, golden: false, value: gifts, santa: true });
              }
            }
          } else if (o.phase === 'leave') {
            o.x += 2600 * dt; o.y += 600 * dt;
            if (o.t > 5) { list.splice(i, 1); break; }
          }
          if (!o.used && o.phase === 'idle' && flying && !p.meteor && !p.tow && touch(p, o, 50)) {
            var ST = T.sleigh;
            o.used = true; o.phase = 'tow'; o.t = 0;
            p.tow = { kind: 'sleigh', t: ST.t, vx: ST.vx, vy: ST.vy, releaseVy: ST.releaseVy, releaseVx: ST.releaseVx, obj: o };
            p.stomping = false; p.onGround = false;
            if (p.frozen > 0) DL.Game.thaw(false);
            E.emit('tow', { kind: 'sleigh', phase: 'start', x: p.x, y: p.y });
            pickup(w, o);
          }
          break;
        case 'storm': {
          o.x += Math.sin(o.t * 0.4 + o.seed) * 20 * dt;
          var dxs = o.x - p.x, dys = p.y - o.y;
          var threat = flying && !p.meteor && dxs > -300 && dxs < 1500 && Math.abs(dys) < 800;
          o.charge = U.clamp((o.charge || 0) + (threat ? dt * 1.6 : -dt * 0.8), 0, 1);
          // elliptical hitbox matches the cloud body (wide, not tall)
          var ex = dxs / (o.r + 20), ey = dys / (o.r * 0.62 + 20);
          if (o.cd <= 0 && flying && !p.meteor && !p.tow && ex * ex + ey * ey < 1) {
            var SS = T.storm;
            o.cd = SS.cd; o.flash = 0.4;
            p.vx *= SS.vxMul; p.vy = Math.min(p.vy, SS.vy); p.stun = SS.stun; p.boost = null;
            // lightning shatters ice: storms are a (painful) way out of a freeze
            if (p.frozen > 0) DL.Game.thaw(true);
            o.bolt = boltPts(0, o.r * 0.35, p.x - o.x, -(p.y - o.y));
            o.boltT = 0.4;
            E.emit('zap', { x: p.x, y: p.y, cloudX: o.x, cloudY: o.y });
          }
          if (o.flash > 0) o.flash -= dt;
          if (o.boltT > 0) o.boltT -= dt;
          break;
        }
        case 'wind':
          if (flying && !p.meteor && !p.tow && inZone(p, o)) {
            inWind = true;
            p.vx -= T.wind.push * dt;
            if (p.frozen <= 0) {
              p.cold = Math.min(1, p.cold + dt * T.wind.coldRate / dog.freezeRes);
              if (p.cold >= 1) DL.Game.freeze(T.wind.freeze);
            }
          }
          break;
        case 'lane':
          // fades out once the dog is past the rocket (or grabbed it)
          if (o.rocket && (o.rocket.used || p.x > o.rocket.x + 300)) o.done = Math.min(1, (o.done || 0) + dt * 2.5);
          break;
        case 'hole': {
          var inPath = hwX1 > hwX0 && o.x + o.w / 2 > hwX0 && o.x - o.w / 2 < hwX1;
          o.danger = inPath && (hwLand == null || Math.abs(hwLand - o.x) < o.w / 2 + 90);
          o.warn = U.clamp((o.warn || 0) + (inPath && !o.splat ? dt * 7 : -dt * 3), 0, 1);
          break;
        }
        case 'helicopter': {
          var H = T.heli;
          if (o.phase === 'fly') {
            o.x += o.vx * dt; o.y += Math.sin(o.t * 1.1 + o.seed) * 22 * dt;
          } else if (o.phase === 'tow') {
            var tp = heliTowPos(p.x, p.y); o.x = tp[0]; o.y = tp[1];
            if (!p.tow || p.tow.obj !== o) { o.phase = 'leave'; o.t = 0; o.vx = Math.max(900, p.vx * 0.8); }
          } else if (o.phase === 'leave') {
            o.x += o.vx * dt; o.y += 420 * dt;
            if (o.t > 6) { list.splice(i, 1); break; }
          }
          // the bucket swings on its cable (damped spring toward a speed-dependent trailing angle)
          var sTarget = (o.phase === 'tow' ? -0.7 : o.phase === 'leave' ? -0.4 : -0.05) + Math.sin(o.t * 1.25 + o.seed) * 0.13;
          o.swingV += (-(o.swing - sTarget) * 5 - o.swingV * 0.9) * dt;
          o.swing += o.swingV * dt;
          var B = heliBucket(o);
          if (o.phase === 'fly' && !o.dumped && Math.random() < dt * 9) part('dirt', B[0] + rnd(-45, 45), B[1] - 40, o.vx * 0.6 + rnd(-30, 30), rnd(-80, 0), rnd(1, 1.6), rnd(5, 9), Math.random() < 0.5 ? '#6b4a2b' : '#8a6239', { g: 900, drag: 0.4 });
          if (o.dumped && o.dumpT < 1.1) {
            o.dumpT += dt;
            for (var dd = 0; dd < 3; dd++) part('dirt', B[0] + rnd(-30, 30), B[1] - 30, o.vx * 0.5 + rnd(-90, 90), rnd(-260, -60), rnd(0.9, 1.5), rnd(7, 13), dd % 2 ? '#5a3d22' : '#8a6239', { g: 1000, drag: 0.4 });
          }
          if (flying && !p.meteor && !p.tow && !p.crashed && o.phase === 'fly') {
            var hk = H.scale, hx = (p.x - (o.x + 50 * hk)) / (230 * hk), hy = (p.y - (o.y - 30 * hk)) / (105 * hk);
            if (!o.used && hx * hx + hy * hy < 1) {
              // hitch a ride on the skids: a short tow up and forward
              var HR = H.ride;
              o.used = true; o.phase = 'tow'; o.t = 0;
              p.tow = { kind: 'heli', t: HR.t, vx: Math.max(p.vx, HR.vx), vy: 0, ty: p.y + HR.rise, releaseVy: HR.releaseVy, releaseVx: HR.releaseVx, obj: o };
              p.stomping = false; p.onGround = false; p.fallT = 0;
              if (p.frozen > 0) DL.Game.thaw(false);
              E.emit('tow', { kind: 'heli', phase: 'start', x: p.x, y: p.y });
              E.emit('heliRide', { x: p.x, y: p.y, obj: o });
            } else if (!o.dumped && U.dist2(p.x, p.y, B[0], B[1]) < (H.bucketR * hk + 40) * (H.bucketR * hk + 40)) {
              // straight into the dirt bucket: falked up
              o.dumped = true; o.dumpT = 0; o.swingV += p.vx > 0 ? 2.4 : -2.4;
              p.dirty = H.dirty;
              p.vx *= H.dirtyVxMul; p.vy -= H.dirtyVy; p.stomping = false;
              for (var dk = 0; dk < 36; dk++) part('dirt', p.x + rnd(-50, 50), p.y + rnd(-30, 60), p.vx * rnd(0.55, 0.95) + rnd(-380, 380), p.vy * 0.5 + rnd(-200, 520), rnd(0.7, 1.4), rnd(6, 14), dk % 3 ? '#6b4a2b' : '#3f2a17', { g: 1100, drag: 0.6 });
              for (var dp = 0; dp < 8; dp++) part('dust', p.x + rnd(-60, 60), p.y + rnd(-40, 40), p.vx * rnd(0.6, 0.9) + rnd(-120, 120), p.vy * 0.4 + rnd(-40, 160), rnd(0.8, 1.3), rnd(60, 110), '150,112,72', { drag: 1.2 });
              if (DL.FX) { DL.FX.burst('debris', p.x, p.y, { n: 12, speed: 520, vx: p.vx * 0.3 }); DL.FX.shake(0.25); }
              E.emit('dirtDump', { x: p.x, y: p.y, obj: o });
              E.emit('falkedUp', { reason: 'dirt', x: p.x, y: p.y });
            }
          }
          break;
        }
        case 'ufo':
          if (o.phase === 'approach') {
            // swoop toward the player, matching speed
            var tx = p.x + 120, ty = p.y + 260;
            o.vx = U.approach(o.vx, p.vx + (tx - o.x) * 2.2, 3, dt);
            o.vy = U.approach(o.vy, p.vy + (ty - o.y) * 2.2, 3, dt);
            o.x += o.vx * dt; o.y += o.vy * dt;
            if (flying && !p.meteor && !p.tow && U.dist2(o.x, o.y, tx, ty) < 220 * 220) {
              o.phase = 'tow'; o.t = 0;
              w.flags.ufoUsed = true;
              if (p.frozen > 0) DL.Game.thaw(false);
              p.meteor = false; p.fallT = 0;
              p.tow = { kind: 'ufo', t: T.ufo.t, vx: T.ufo.vx, vy: 0, ty: p.y + 200, releaseVy: -100, releaseVx: 0, obj: o };
              E.emit('tow', { kind: 'ufo', phase: 'start', x: p.x, y: p.y });
              E.emit('ufo', { x: o.x, y: o.y });
            }
            if (o.t > 14) { o.phase = 'leave'; o.t = 0; }
          } else if (o.phase === 'tow') {
            o.x = p.x + 30; o.y = p.y + 280;
            if (!p.tow || p.tow.obj !== o) { o.phase = 'leave'; o.t = 0; }
          } else if (o.phase === 'leave') {
            o.x += 3000 * dt; o.y += 1500 * dt;
            if (o.t > 4) list.splice(i, 1);
          }
          break;
      }
    }
    // zone transitions
    if (inUpdraft !== !!w.inUpdraft) { w.inUpdraft = inUpdraft; E.emit('updraft', { phase: inUpdraft ? 'enter' : 'exit', x: p.x, y: p.y }); }
    if (inWind !== !!w.inWind) { w.inWind = inWind; E.emit('wind', { phase: inWind ? 'enter' : 'exit', x: p.x, y: p.y }); }
    p.updraft = inUpdraft ? 1 : 0;
    if (!inWind && p.frozen <= 0) p.cold = Math.max(0, p.cold - dt * 0.45);

    // strapped-rocket / firework trail sparkles
    if (p.boost && (p.boost.kind === 'firework') && Math.random() < dt * 50) {
      part('shell', p.x - 40, p.y - 10, -p.vx * 0.2 + rnd(-200, 200), -p.vy * 0.2 + rnd(-200, 200), rnd(0.4, 0.7), rnd(4, 7), FIREWORK_COLS[(Math.random() * FIREWORK_COLS.length) | 0], { g: 200, drag: 2 });
    }
    updateParts(dt, w);
  };

  function boltPts(x0, y0, x1, y1) {
    var pts = [[x0, y0]], n = 9;
    for (var k = 1; k < n; k++) pts.push([U.lerp(x0, x1, k / n) + rnd(-50, 50), U.lerp(y0, y1, k / n) + rnd(-20, 20)]);
    pts.push([x1, y1]);
    return pts;
  }

  O.groundContact = function (w, x) {
    var list = w.objects || [];
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (o.type === 'hole' && Math.abs(x - o.x) < o.w / 2) return { type: 'hole', obj: o };
      if (o.type === 'trampoline' && Math.abs(x - o.x) < o.w / 2) { if (o.phase !== 'boing' || o.t > 0.3) { o.phase = 'boing'; o.t = 0; } return { type: 'trampoline', obj: o }; }
    }
    return null;
  };

  O.addCrater = function (w, x) { return O.spawn(w, 'crater', x, 0); };

  // stomp chains + boost lanes: tell the player what they just earned
  E.on('stompLand', function (e) {
    var FX = DL.FX;
    if (!FX || !e.chain || e.chain < 2) return;
    FX.banner('STOMP CHAIN x' + e.chain, { color: '#74c0fc', stroke: '#0b2a4a', size: 44, sub: 'SPEED x' + e.mult.toFixed(2), dur: 1.3, slot: 'sub', style: 'pop' });
  });
  E.on('boostLane', function (e) {
    if (DL.FX && e.n === 1) DL.FX.banner('BOOST LANE AHEAD', { color: '#ffd43b', stroke: '#5c3b00', size: 40, sub: 'follow the gifts to the ' + e.kind, dur: 1.8, slot: 'sub', style: 'drop' });
  });

  // mark the hole the dog dove into so it draws the front lip over the dog
  E.on('crash', function (e) {
    var w = DL.Game.world;
    if (!w || !w.objects) return;
    if (e.kind === 'splat') {
      for (var i = 0; i < w.objects.length; i++) { var o = w.objects[i]; if (o.type === 'hole' && Math.abs(e.x - o.x) < o.w / 2 + 20) { o.splat = true; o.t = 0; } }
    }
  });

  /* ================================================================ drawing */
  function shade(hex, amt) {
    var n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    if (amt > 0) { r += (255 - r) * amt; g += (255 - g) * amt; b += (255 - b) * amt; }
    else { r *= 1 + amt; g *= 1 + amt; b *= 1 + amt; }
    return 'rgb(' + (r | 0) + ',' + (g | 0) + ',' + (b | 0) + ')';
  }
  function rr(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  }
  function glowDisc(c, x, y, r, col, a) {
    var g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(' + col + ',' + a + ')'); g.addColorStop(1, 'rgba(' + col + ',0)');
    c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
  }
  function star4(c, x, y, r) {
    c.beginPath();
    c.moveTo(x, y - r); c.quadraticCurveTo(x, y, x + r, y); c.quadraticCurveTo(x, y, x, y + r);
    c.quadraticCurveTo(x, y, x - r, y); c.quadraticCurveTo(x, y, x, y - r); c.fill();
  }

  // ---- sprite cache (static art rendered once at 2x)
  var SPR = {}, SPR_SCALE = 2;
  function sprite(key, w, h, ax, ay, fn) {
    var s = SPR[key];
    if (!s) {
      var m = DL.makeCanvas(w, h, SPR_SCALE);
      m.ctx.translate(ax, ay);
      fn(m.ctx);
      s = SPR[key] = { c: m.canvas, w: w, h: h, ax: ax, ay: ay };
    }
    return s;
  }
  function blit(c, s, k) { k = k || 1; c.drawImage(s.c, -s.ax * k, -s.ay * k, s.w * k, s.h * k); }

  function lerpPos(o, v) {
    var a = v.alpha;
    return [o.px != null ? o.px + (o.x - o.px) * a : o.x, o.py != null ? o.py + (o.y - o.py) * a : o.y];
  }
  function at(ctx, v, x, y, s) { ctx.translate(v.sx(x), v.sy(y)); var k = v.z * (s || 1); ctx.scale(k, k); }
  function visible(v, o, pad) {
    pad = pad || 600;
    var hw = (o.w || 0) / 2, hh = (o.h || 0) / 2;
    return o.x + hw > v.left - pad && o.x - hw < v.right + pad && o.y - hh < v.top + pad && o.y + hh > v.bottom - pad;
  }

  O.draw = function (ctx, v, layer) {
    var w = v.world, list = w.objects || [];
    var D = layer === 'back' ? DRAW_BACK : DRAW_FRONT;
    for (var i = 0; i < list.length; i++) {
      var o = list[i], fn = D[o.type];
      if (!fn) continue;
      if (o.type === 'chinook') { if (o.x + o.w < v.left - 400 || o.x - o.w > v.right + 400) continue; }
      else if (!visible(v, o, o.type === 'ufo' || o.type === 'sleigh' ? 1200 : 700)) continue;
      ctx.save();
      try { fn(ctx, v, o, w); } finally { ctx.restore(); }
    }
    if (layer === 'back') drawAttached(ctx, v, w);
    else {
      drawParts(ctx, v);
      if (v.state === 'flight') { ctx.save(); try { drawEdgeCues(ctx, v, w); drawChainBadge(ctx, v, w); } finally { ctx.restore(); } }
    }
  };

  /* ------------------------------------------------------------ presents */
  var PRESENT_COLS = [['#e63946', '#ffd43b'], ['#2a9d8f', '#ffffff'], ['#3a86ff', '#ffd43b'], ['#9d4edd', '#ffd6ff'], ['#f77f00', '#fff3bf'], ['#ffd43b', '#e03131']];
  function presentSprite(ci) {
    return sprite('present' + ci, 150, 160, 75, 85, function (c) {
      var base = PRESENT_COLS[ci][0], rib = PRESENT_COLS[ci][1], gold = ci === 5;
      glowDisc(c, 0, -4, gold ? 74 : 62, gold ? '255,226,120' : '255,255,255', gold ? 0.8 : 0.5);
      // box
      var bg = c.createLinearGradient(-28, -20, 30, 30);
      bg.addColorStop(0, shade(base, 0.22)); bg.addColorStop(1, shade(base, -0.32));
      c.fillStyle = bg; rr(c, -28, -20, 56, 48, 6); c.fill();
      c.strokeStyle = shade(base, -0.55); c.lineWidth = 2.5; c.stroke();
      c.fillStyle = 'rgba(0,0,0,0.12)'; c.fillRect(-26, 12, 52, 14);
      // ribbons on the box
      c.fillStyle = rib; c.fillRect(-6, -20, 12, 48); c.fillRect(-28, -2, 56, 9);
      // lid
      var lg = c.createLinearGradient(0, -33, 0, -17);
      lg.addColorStop(0, shade(base, 0.38)); lg.addColorStop(1, shade(base, -0.12));
      c.fillStyle = lg; rr(c, -33, -33, 66, 15, 5); c.fill(); c.stroke();
      c.fillStyle = rib; c.fillRect(-6, -33, 12, 15);
      c.fillStyle = 'rgba(255,255,255,0.4)'; c.fillRect(-6, -33, 3.5, 61);
      // bow
      c.fillStyle = rib; c.strokeStyle = shade(rib, -0.4); c.lineWidth = 2;
      for (var s = -1; s <= 1; s += 2) {
        c.beginPath(); c.moveTo(0, -34);
        c.bezierCurveTo(s * 8, -58, s * 36, -56, s * 27, -38); c.bezierCurveTo(s * 20, -31, s * 8, -33, 0, -34);
        c.fill(); c.stroke();
        c.beginPath(); c.moveTo(0, -33); c.lineTo(s * 14, -18); c.lineTo(s * 9, -16); c.closePath(); c.fill(); c.stroke();
      }
      c.beginPath(); c.ellipse(0, -35, 7, 6, 0, 0, TAU); c.fill(); c.stroke();
      // highlight
      c.fillStyle = 'rgba(255,255,255,0.3)'; rr(c, -24, -15, 8, 26, 4); c.fill();
      if (gold) {
        c.fillStyle = '#fffbe0';
        star4(c, -18, -44, 8); star4(c, 22, 14, 6); star4(c, 30, -24, 5);
      }
    });
  }

  /* ------------------------------------------------------------ rockets */
  function rocketBody(c, x, col, len, wdt) {
    // fins
    c.fillStyle = '#3a86ff'; c.strokeStyle = 'rgba(0,0,0,0.3)'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(x - wdt / 2, len * 0.22); c.lineTo(x - wdt * 1.25, len * 0.55); c.lineTo(x - wdt / 2, len * 0.48); c.fill(); c.stroke();
    c.beginPath(); c.moveTo(x + wdt / 2, len * 0.22); c.lineTo(x + wdt * 1.25, len * 0.55); c.lineTo(x + wdt / 2, len * 0.48); c.fill(); c.stroke();
    // tube
    var g = c.createLinearGradient(x - wdt / 2, 0, x + wdt / 2, 0);
    g.addColorStop(0, shade(col, -0.4)); g.addColorStop(0.35, shade(col, 0.35)); g.addColorStop(1, shade(col, -0.45));
    c.fillStyle = g; rr(c, x - wdt / 2, -len * 0.5, wdt, len, 4); c.fill(); c.stroke();
    c.fillStyle = 'rgba(255,255,255,0.9)';
    c.fillRect(x - wdt / 2, -len * 0.22, wdt, len * 0.08); c.fillRect(x - wdt / 2, len * 0.06, wdt, len * 0.08);
    // nose cone
    var ng = c.createLinearGradient(x - wdt / 2, 0, x + wdt / 2, 0);
    ng.addColorStop(0, '#c99700'); ng.addColorStop(0.4, '#fff1a8'); ng.addColorStop(1, '#b07d00');
    c.fillStyle = ng; c.beginPath(); c.moveTo(x - wdt / 2 - 2, -len * 0.5); c.quadraticCurveTo(x - wdt * 0.2, -len * 0.82, x, -len * 0.9); c.quadraticCurveTo(x + wdt * 0.2, -len * 0.82, x + wdt / 2 + 2, -len * 0.5); c.closePath(); c.fill(); c.stroke();
  }
  // festive firework rocket: long striped paper tube, star-tipped nose cone, gold foil fins, a long
  // guide stick and a twisted fuse. Magenta/gold spiral paper (the plain rocket is red/white with blue fins).
  var FW = { tubeTop: -74, tubeBot: 40, half: 17, tip: -128, fuseX: -3, fuseY: 66 };
  function fireworkRocket(c) {
    var h = FW.half, t0 = FW.tubeTop, t1 = FW.tubeBot, k;
    // guide stick (lashed to the side of the tube, trailing far behind)
    c.lineCap = 'round';
    c.strokeStyle = '#7a5530'; c.lineWidth = 6; c.beginPath(); c.moveTo(h + 4, -24); c.lineTo(h + 4, 150); c.stroke();
    c.strokeStyle = '#c9a06b'; c.lineWidth = 2; c.beginPath(); c.moveTo(h + 3, -22); c.lineTo(h + 3, 148); c.stroke();
    // gold foil fins
    var fg = c.createLinearGradient(-h - 22, 0, h + 22, 0);
    fg.addColorStop(0, '#b07d00'); fg.addColorStop(0.5, '#fff1a8'); fg.addColorStop(1, '#b07d00');
    c.fillStyle = fg; c.strokeStyle = '#7a5200'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(-h, t1 - 34); c.lineTo(-h - 22, t1 + 14); c.lineTo(-h - 18, t1 + 20); c.lineTo(-h, t1 + 4); c.closePath(); c.fill(); c.stroke();
    c.beginPath(); c.moveTo(h, t1 - 34); c.lineTo(h + 22, t1 + 14); c.lineTo(h + 18, t1 + 20); c.lineTo(h, t1 + 4); c.closePath(); c.fill(); c.stroke();
    // twisted green fuse out of the nozzle
    c.strokeStyle = '#2f9e44'; c.lineWidth = 4;
    c.beginPath(); c.moveTo(0, t1 + 4); c.bezierCurveTo(8, t1 + 12, -10, t1 + 18, FW.fuseX, FW.fuseY); c.stroke();
    c.strokeStyle = 'rgba(255,255,255,0.5)'; c.lineWidth = 1.2; c.setLineDash([3, 3]);
    c.beginPath(); c.moveTo(0, t1 + 4); c.bezierCurveTo(8, t1 + 12, -10, t1 + 18, FW.fuseX, FW.fuseY); c.stroke(); c.setLineDash([]);
    // nozzle
    c.fillStyle = '#495057'; rr(c, -h * 0.6, t1 - 2, h * 1.2, 9, 3); c.fill();
    // the tube: magenta paper with gold + white spiral stripes and little stars
    c.save();
    rr(c, -h, t0, h * 2, t1 - t0, 5); c.clip();
    c.fillStyle = '#c2255c'; c.fillRect(-h, t0, h * 2, t1 - t0);
    for (k = -6; k < 12; k++) {
      var y0 = t0 + k * 22;
      c.fillStyle = '#ffd43b'; c.beginPath(); c.moveTo(-h, y0); c.lineTo(h, y0 - 16); c.lineTo(h, y0 - 7); c.lineTo(-h, y0 + 9); c.closePath(); c.fill();
      c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(-h, y0 + 11); c.lineTo(h, y0 - 5); c.lineTo(h, y0 - 2); c.lineTo(-h, y0 + 14); c.closePath(); c.fill();
    }
    c.fillStyle = '#ffffff';
    star4(c, -6, t0 + 30, 4.5); star4(c, 7, t0 + 62, 4); star4(c, -5, t0 + 92, 4.5);
    var cg = c.createLinearGradient(-h, 0, h, 0);
    cg.addColorStop(0, 'rgba(40,0,30,0.55)'); cg.addColorStop(0.32, 'rgba(255,255,255,0.28)'); cg.addColorStop(0.5, 'rgba(255,255,255,0)'); cg.addColorStop(1, 'rgba(40,0,30,0.6)');
    c.fillStyle = cg; c.fillRect(-h, t0, h * 2, t1 - t0);
    c.restore();
    c.strokeStyle = '#6b0f35'; c.lineWidth = 2.5; rr(c, -h, t0, h * 2, t1 - t0, 5); c.stroke();
    // silver foil collars
    var sg = c.createLinearGradient(-h, 0, h, 0);
    sg.addColorStop(0, '#868e96'); sg.addColorStop(0.4, '#f8f9fa'); sg.addColorStop(1, '#868e96');
    c.fillStyle = sg; c.fillRect(-h - 1, t0 - 2, h * 2 + 2, 8); c.fillRect(-h - 1, t1 - 10, h * 2 + 2, 8);
    // nose cone: gold paper with a red ring and a star on the tip
    var ng = c.createLinearGradient(-h, 0, h, 0);
    ng.addColorStop(0, '#c99700'); ng.addColorStop(0.4, '#fff1a8'); ng.addColorStop(1, '#b07d00');
    c.fillStyle = ng; c.strokeStyle = '#7a5200'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(-h - 3, t0 - 1); c.quadraticCurveTo(-h * 0.3, t0 - 34, 0, FW.tip); c.quadraticCurveTo(h * 0.3, t0 - 34, h + 3, t0 - 1); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#e03131'; c.beginPath(); c.moveTo(-h * 0.62, t0 - 18); c.lineTo(h * 0.62, t0 - 18); c.lineTo(h * 0.5, t0 - 25); c.lineTo(-h * 0.5, t0 - 25); c.closePath(); c.fill();
    c.fillStyle = '#ffffff'; star4(c, 0, FW.tip - 2, 9);
    // painted sparkle accents around it
    c.fillStyle = '#fff3bf'; star4(c, -34, -70, 7); star4(c, 36, -104, 6); star4(c, -30, 6, 5);
  }
  function rocketSprite(variant) {
    if (variant === 'firework') {
      return sprite('rocket-firework', 170, 330, 85, 160, function (c) {
        glowDisc(c, 0, -30, 92, '255,150,220', 0.6);
        fireworkRocket(c);
      });
    }
    return sprite('rocket-' + variant, 170, 260, 85, 130, function (c) {
      glowDisc(c, 0, 0, 82, '255,190,110', 0.55);
      c.strokeStyle = '#8d6e4a'; c.lineWidth = 4; c.lineCap = 'round';
      c.beginPath(); c.moveTo(0, 40); c.lineTo(0, 112); c.stroke();
      rocketBody(c, 0, '#d62828', 100, 28);
      c.fillStyle = '#ffd43b'; star4(c, 0, 0, 7);
    });
  }

  /* ------------------------------------------------------------ storm cloud */
  var STORM_PUFFS = [[-170, 30, 92], [-100, -20, 112], [10, -60, 128], [130, -26, 112], [205, 34, 80], [-30, 30, 118], [100, 44, 98], [-135, 62, 86], [40, 70, 92]];
  function stormSprite(lit) {
    return sprite(lit ? 'storm-lit' : 'storm', 660, 460, 330, 220, function (c) {
      var top = lit ? '#f3f5ff' : '#7a83a3', mid = lit ? '#c3c9ee' : '#4a516c', bot = lit ? '#8a93c4' : '#272c3f';
      for (var k = 0; k < STORM_PUFFS.length; k++) {
        var P = STORM_PUFFS[k];
        var g = c.createRadialGradient(P[0] - P[2] * 0.3, P[1] - P[2] * 0.45, P[2] * 0.1, P[0], P[1], P[2] * 1.05);
        g.addColorStop(0, top); g.addColorStop(0.55, mid); g.addColorStop(1, bot);
        c.fillStyle = g; c.beginPath(); c.arc(P[0], P[1], P[2], 0, TAU); c.fill();
      }
      // flat heavy underside
      var ug = c.createLinearGradient(0, 60, 0, 150);
      ug.addColorStop(0, lit ? 'rgba(120,130,190,0)' : 'rgba(25,28,42,0)'); ug.addColorStop(1, lit ? 'rgba(120,130,190,0.9)' : 'rgba(25,28,42,0.95)');
      c.fillStyle = ug; c.beginPath(); c.ellipse(10, 105, 235, 46, 0, 0, TAU); c.fill();
      // rim light on top
      c.strokeStyle = lit ? 'rgba(255,255,255,0.8)' : 'rgba(190,200,235,0.35)'; c.lineWidth = 5;
      c.beginPath(); c.arc(10, -60, 124, Math.PI * 1.15, Math.PI * 1.75); c.stroke();
      c.beginPath(); c.arc(-100, -20, 108, Math.PI * 1.1, Math.PI * 1.55); c.stroke();
    });
  }

  /* ------------------------------------------------------------ reindeer */
  function drawReindeer(c, t, o) {
    // o: { kick 0..1, ready, fly, red, scarf }
    var kick = o.kick || 0, gal = o.fly ? Math.sin(t * 11) : 0;
    var body = '#9a6440', dark = '#6e4229', light = '#d9b48c';
    if (!o.fly) { c.fillStyle = 'rgba(40,60,90,0.18)'; c.beginPath(); c.ellipse(0, 0, 95, 12, 0, 0, TAU); c.fill(); }
    c.save();
    if (kick) { c.translate(50, 0); c.rotate(0.28 * kick); c.translate(-50, 0); }
    if (o.ready && !kick) { c.translate(0, 4 + Math.sin(t * 10) * 2); }
    // hind legs (kick backwards toward -x)
    var hip = o.fly ? 0.6 + gal * 0.35 : kick * 1.5 + (o.ready ? 0.12 : 0);
    function legP(x, y, ang, len) {
      c.save(); c.translate(x, y); c.rotate(ang);
      c.fillStyle = dark; rr(c, -6, 0, 12, len, 6); c.fill();
      c.fillStyle = '#2b1a0e'; rr(c, -7, len - 8, 14, 12, 4); c.fill();
      c.restore();
    }
    legP(-52, -112, hip, 100); legP(-34, -110, hip * 0.8 - 0.05, 98);
    var fr = o.fly ? -0.7 - gal * 0.35 : -kick * 0.2;
    legP(40, -112, fr, 100); legP(56, -112, fr * 0.8 + 0.04, 98);
    // tail
    c.fillStyle = '#fffaf0'; c.beginPath(); c.ellipse(-82, -128, 12, 8, -0.6 - kick * 0.6, 0, TAU); c.fill();
    // body
    var g = c.createLinearGradient(0, -158, 0, -84);
    g.addColorStop(0, shade(body, 0.18)); g.addColorStop(1, shade(body, -0.25));
    c.fillStyle = g; c.beginPath(); c.ellipse(0, -122, 80, 38, 0, 0, TAU); c.fill();
    c.fillStyle = light; c.beginPath(); c.ellipse(6, -98, 52, 13, 0, 0, TAU); c.fill();
    // neck + head
    c.fillStyle = body;
    c.beginPath(); c.moveTo(38, -150); c.lineTo(62, -196); c.lineTo(92, -186); c.lineTo(76, -126); c.closePath(); c.fill();
    c.fillStyle = '#f2e3cf'; c.beginPath(); c.ellipse(62, -142, 16, 22, 0.4, 0, TAU); c.fill();
    var headA = o.ready && !kick ? -0.15 + Math.sin(t * 6) * 0.05 : 0;
    c.save(); c.translate(80, -198); c.rotate(headA);
    // antlers
    c.strokeStyle = '#d9b98a'; c.lineWidth = 7; c.lineCap = 'round'; c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(-8, -14); c.lineTo(-20, -56); c.lineTo(-44, -78); c.moveTo(-17, -46); c.lineTo(2, -74); c.moveTo(-30, -66); c.lineTo(-34, -90);
    c.moveTo(4, -14); c.lineTo(16, -52); c.lineTo(38, -70); c.moveTo(14, -44); c.lineTo(34, -46); c.moveTo(27, -61); c.lineTo(30, -84);
    c.stroke();
    // head
    c.fillStyle = body; c.beginPath(); c.ellipse(0, 0, 28, 21, 0.15, 0, TAU); c.fill();
    c.fillStyle = shade(body, 0.12); c.beginPath(); c.ellipse(24, 6, 18, 13, 0.1, 0, TAU); c.fill();
    c.fillStyle = dark; c.beginPath(); c.ellipse(-14, -16, 9, 15, -0.9, 0, TAU); c.fill();
    c.fillStyle = '#1b1b1b'; c.beginPath(); c.arc(8, -6, 4, 0, TAU); c.fill();
    c.fillStyle = '#ffffff'; c.beginPath(); c.arc(9.5, -7.5, 1.4, 0, TAU); c.fill();
    if (o.red) {
      glowDisc(c, 41, 5, 26, '255,60,60', 0.6 + 0.3 * Math.sin(t * 8));
      c.fillStyle = '#ff2d2d'; c.beginPath(); c.arc(41, 5, 9, 0, TAU); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.7)'; c.beginPath(); c.arc(38, 2, 3, 0, TAU); c.fill();
    } else { c.fillStyle = '#2b1a0e'; c.beginPath(); c.ellipse(40, 4, 7, 6, 0, 0, TAU); c.fill(); }
    c.restore();
    // collar + bell
    c.strokeStyle = o.scarf || '#d62828'; c.lineWidth = 9; c.beginPath(); c.moveTo(48, -170); c.quadraticCurveTo(64, -158, 84, -168); c.stroke();
    c.fillStyle = '#ffd43b'; c.beginPath(); c.arc(66, -154, 7, 0, TAU); c.fill();
    c.restore();
  }

  /* ------------------------------------------------------------ elves */
  function drawElf(c, t, cheer, side, hop) {
    c.save();
    c.translate(0, -hop);
    var arm = cheer ? -2.4 + Math.sin(t * 18) * 0.3 : -0.4 + Math.sin(t * 3 + side) * 0.15;
    // legs + curly boots
    c.fillStyle = '#c92a2a'; c.fillRect(-11, -30, 8, 24); c.fillRect(3, -30, 8, 24);
    c.fillStyle = '#5a3825';
    c.beginPath(); c.ellipse(-8, -5, 10, 6, 0, 0, TAU); c.ellipse(9, -5, 10, 6, 0, 0, TAU); c.fill();
    c.strokeStyle = '#5a3825'; c.lineWidth = 3; c.beginPath(); c.moveTo(17, -6); c.quadraticCurveTo(24, -10, 20, -15); c.stroke();
    // tunic
    c.fillStyle = '#2b9348';
    c.beginPath(); c.moveTo(-16, -30); c.lineTo(16, -30); c.lineTo(12, -66); c.lineTo(-12, -66); c.closePath(); c.fill();
    c.fillStyle = '#ffffff'; c.fillRect(-17, -34, 34, 6);
    c.fillStyle = '#212529'; c.fillRect(-14, -48, 28, 5); c.fillStyle = '#ffd43b'; c.fillRect(-4, -49, 8, 7);
    // arms
    for (var s = -1; s <= 1; s += 2) {
      c.save(); c.translate(s * 13, -62); c.rotate(s * arm * (s === side ? 1 : 0.6));
      c.fillStyle = '#2b9348'; rr(c, -4, 0, 8, 22, 4); c.fill();
      c.fillStyle = '#ffd6a5'; c.beginPath(); c.arc(0, 23, 5, 0, TAU); c.fill();
      c.restore();
    }
    // head
    c.fillStyle = '#ffd6a5';
    c.beginPath(); c.moveTo(-14, -82); c.lineTo(-26, -92); c.lineTo(-13, -76); c.fill();
    c.beginPath(); c.moveTo(14, -82); c.lineTo(26, -92); c.lineTo(13, -76); c.fill();
    c.beginPath(); c.arc(0, -80, 15, 0, TAU); c.fill();
    c.fillStyle = '#ff8787'; c.beginPath(); c.arc(-8, -75, 4, 0, TAU); c.arc(8, -75, 4, 0, TAU); c.fill();
    c.fillStyle = '#212529'; c.beginPath(); c.arc(-5, -82, 2.2, 0, TAU); c.arc(5, -82, 2.2, 0, TAU); c.fill();
    c.strokeStyle = '#7a2e1d'; c.lineWidth = 2; c.beginPath(); c.arc(0, -78, cheer ? 6 : 4, 0.2, Math.PI - 0.2); c.stroke();
    // hat
    var flop = Math.sin(t * 5 + side) * 4 + (cheer ? 10 : 0);
    c.fillStyle = '#d62828'; c.beginPath(); c.moveTo(-16, -90); c.quadraticCurveTo(-4, -130, side * 18 + flop, -128); c.quadraticCurveTo(8, -110, 16, -90); c.closePath(); c.fill();
    c.fillStyle = '#ffffff'; c.fillRect(-17, -94, 34, 7);
    c.beginPath(); c.arc(side * 18 + flop, -128, 6, 0, TAU); c.fill();
    c.restore();
  }

  /* ------------------------------------------------------------ sleigh */
  function sleighSprite() {
    return sprite('sleigh', 300, 260, 150, 175, function (c) {
      glowDisc(c, -10, -40, 140, '255,236,170', 0.35);
      // sack
      var sg = c.createRadialGradient(-80, -70, 5, -70, -55, 50);
      sg.addColorStop(0, '#b08968'); sg.addColorStop(1, '#6f4e37');
      c.fillStyle = sg; c.beginPath(); c.ellipse(-70, -56, 38, 42, -0.2, 0, TAU); c.fill();
      // gifts peeking from the sack
      c.fillStyle = '#3a86ff'; c.fillRect(-92, -104, 22, 20); c.fillStyle = '#ffd43b'; c.fillRect(-84, -104, 6, 20);
      c.fillStyle = '#2b9348'; c.fillRect(-66, -110, 20, 22); c.fillStyle = '#ffffff'; c.fillRect(-59, -110, 6, 22);
      // Santa body
      c.fillStyle = '#c92a2a'; c.beginPath(); c.ellipse(-8, -70, 36, 40, 0, 0, TAU); c.fill();
      c.fillStyle = '#212529'; c.fillRect(-42, -56, 68, 9); c.fillStyle = '#ffd43b'; c.fillRect(-14, -58, 12, 12);
      // head, beard, hat
      c.fillStyle = '#ffd6a5'; c.beginPath(); c.arc(4, -118, 19, 0, TAU); c.fill();
      c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(-14, -112); c.quadraticCurveTo(4, -70, 24, -110); c.quadraticCurveTo(4, -100, -14, -112); c.fill();
      c.beginPath(); c.ellipse(9, -110, 10, 5, 0, 0, TAU); c.fill();
      c.fillStyle = '#ff8787'; c.beginPath(); c.arc(16, -117, 5, 0, TAU); c.fill();
      c.fillStyle = '#212529'; c.beginPath(); c.arc(10, -123, 2.4, 0, TAU); c.fill();
      c.fillStyle = '#c92a2a'; c.beginPath(); c.moveTo(-16, -128); c.quadraticCurveTo(-10, -160, -40, -150); c.lineTo(-30, -142); c.quadraticCurveTo(-4, -142, 22, -128); c.closePath(); c.fill();
      c.fillStyle = '#ffffff'; rr(c, -18, -134, 42, 9, 4); c.fill(); c.beginPath(); c.arc(-40, -150, 7, 0, TAU); c.fill();
      // sleigh body
      var bg = c.createLinearGradient(0, -50, 0, 20);
      bg.addColorStop(0, '#e03131'); bg.addColorStop(1, '#8f1d1d');
      c.fillStyle = bg;
      c.beginPath(); c.moveTo(-118, -66); c.quadraticCurveTo(-96, -40, -96, -40); c.lineTo(52, -40); c.quadraticCurveTo(96, -44, 90, -78); c.quadraticCurveTo(112, -70, 104, -30);
      c.quadraticCurveTo(96, 12, 60, 12); c.lineTo(-92, 12); c.quadraticCurveTo(-124, 6, -118, -66); c.closePath(); c.fill();
      c.strokeStyle = '#ffd43b'; c.lineWidth = 4; c.stroke();
      c.strokeStyle = 'rgba(255,212,59,0.8)'; c.lineWidth = 3;
      c.beginPath(); c.moveTo(-90, -22); c.bezierCurveTo(-60, -40, -30, 0, 0, -18); c.bezierCurveTo(30, -36, 50, -4, 76, -20); c.stroke();
      // runners
      c.strokeStyle = '#e9c46a'; c.lineWidth = 6; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-104, 34); c.lineTo(86, 34); c.quadraticCurveTo(122, 34, 116, 6); c.quadraticCurveTo(112, -4, 102, 2); c.stroke();
      c.lineWidth = 4; c.beginPath(); c.moveTo(-70, 12); c.lineTo(-70, 34); c.moveTo(40, 12); c.lineTo(40, 34); c.stroke();
    });
  }

  /* ------------------------------------------------------------ UFO */
  function ufoSprite() {
    return sprite('ufo', 360, 200, 180, 110, function (c) {
      // dome
      var dg = c.createLinearGradient(-50, -80, 40, -10);
      dg.addColorStop(0, 'rgba(210,250,255,0.95)'); dg.addColorStop(1, 'rgba(90,170,220,0.75)');
      c.fillStyle = dg; c.beginPath(); c.ellipse(0, -22, 62, 52, 0, Math.PI, 0); c.fill();
      // alien
      c.fillStyle = '#69db7c'; c.beginPath(); c.ellipse(0, -40, 22, 26, 0, 0, TAU); c.fill();
      c.fillStyle = '#0b0b0b'; c.beginPath(); c.ellipse(-9, -44, 7, 10, -0.4, 0, TAU); c.ellipse(9, -44, 7, 10, 0.4, 0, TAU); c.fill();
      c.fillStyle = '#ffffff'; c.beginPath(); c.arc(-11, -48, 2.4, 0, TAU); c.arc(7, -48, 2.4, 0, TAU); c.fill();
      c.strokeStyle = '#69db7c'; c.lineWidth = 3; c.beginPath(); c.moveTo(-6, -64); c.lineTo(-14, -80); c.moveTo(6, -64); c.lineTo(14, -80); c.stroke();
      c.fillStyle = '#ffd43b'; c.beginPath(); c.arc(-14, -80, 4, 0, TAU); c.arc(14, -80, 4, 0, TAU); c.fill();
      c.strokeStyle = '#2f9e44'; c.lineWidth = 2; c.beginPath(); c.arc(0, -30, 6, 0.2, Math.PI - 0.2); c.stroke();
      c.fillStyle = 'rgba(255,255,255,0.45)'; c.beginPath(); c.ellipse(-26, -46, 9, 20, -0.5, 0, TAU); c.fill();
      // saucer
      var sg = c.createLinearGradient(0, -30, 0, 36);
      sg.addColorStop(0, '#f1f3f5'); sg.addColorStop(0.45, '#adb5bd'); sg.addColorStop(1, '#495057');
      c.fillStyle = sg; c.beginPath(); c.ellipse(0, 0, 160, 36, 0, 0, TAU); c.fill();
      c.strokeStyle = '#343a40'; c.lineWidth = 2.5; c.stroke();
      c.fillStyle = '#5c677d'; c.beginPath(); c.ellipse(0, 12, 120, 18, 0, 0, Math.PI); c.fill();
      c.strokeStyle = 'rgba(255,255,255,0.6)'; c.lineWidth = 3; c.beginPath(); c.ellipse(0, -6, 140, 22, 0, Math.PI * 1.1, Math.PI * 1.9); c.stroke();
    });
  }

  /* ------------------------------------------------------------ Falkbuilt helicopter */
  // heavy-lift helicopter facing west (+x), body centre at the origin, y down. Skids at y=+80,
  // cargo hook at (40,+50), main rotor mast top at (41,-76), tail rotor hub at (-252,-58).
  function heliSprite() {
    return sprite('heli', 600, 300, 300, 150, function (c) {
      var orange = '#ff7a1a', dk = '#9a3412';
      c.lineJoin = 'round'; c.lineCap = 'round';
      // skids + struts
      c.strokeStyle = '#343a40'; c.lineWidth = 7;
      c.beginPath(); c.moveTo(-6, 36); c.lineTo(-18, 80); c.moveTo(118, 36); c.lineTo(128, 80); c.stroke();
      c.lineWidth = 8; c.beginPath(); c.moveTo(-60, 81); c.lineTo(170, 81); c.quadraticCurveTo(196, 81, 198, 66); c.stroke();
      c.strokeStyle = '#868e96'; c.lineWidth = 2.5; c.beginPath(); c.moveTo(-56, 78); c.lineTo(168, 78); c.stroke();
      // tail fin + stabiliser
      c.fillStyle = orange; c.strokeStyle = dk; c.lineWidth = 3;
      c.beginPath(); c.moveTo(-222, -6); c.lineTo(-262, -92); c.lineTo(-238, -96); c.lineTo(-200, -12); c.closePath(); c.fill(); c.stroke();
      c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(-232, -40); c.lineTo(-248, -76); c.lineTo(-240, -78); c.lineTo(-224, -42); c.closePath(); c.fill();
      c.fillStyle = '#e8590c'; c.beginPath(); c.moveTo(-214, 6); c.lineTo(-262, 14); c.lineTo(-262, 22); c.lineTo(-208, 16); c.closePath(); c.fill();
      // tail boom
      var bg = c.createLinearGradient(0, -32, 0, 24);
      bg.addColorStop(0, '#ffa94d'); bg.addColorStop(0.5, orange); bg.addColorStop(1, '#d9480f');
      c.fillStyle = bg; c.strokeStyle = dk; c.lineWidth = 3;
      c.beginPath(); c.moveTo(-20, -32); c.lineTo(-256, -16); c.lineTo(-256, 8); c.lineTo(-20, 26); c.closePath(); c.fill(); c.stroke();
      c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(-20, 12); c.lineTo(-256, 2); c.lineTo(-256, 6); c.lineTo(-20, 18); c.closePath(); c.fill();
      c.save(); c.translate(-132, -6); c.rotate(-0.04);
      c.font = '900 22px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.lineWidth = 3; c.strokeStyle = dk; c.strokeText('FALKBUILT', 0, 0); c.fillStyle = '#ffffff'; c.fillText('FALKBUILT', 0, 0);
      c.restore();
      // engine hump + exhaust
      c.fillStyle = '#e9ecef'; c.strokeStyle = '#495057'; c.lineWidth = 2.5;
      rr(c, -30, -66, 150, 26, 12); c.fill(); c.stroke();
      c.fillStyle = '#495057'; rr(c, -44, -60, 18, 14, 4); c.fill();
      c.fillStyle = '#343a40'; c.fillRect(36, -80, 10, 16);
      // fuselage
      var fg = c.createLinearGradient(0, -48, 0, 46);
      fg.addColorStop(0, '#ffb066'); fg.addColorStop(0.35, orange); fg.addColorStop(1, '#c2410c');
      c.fillStyle = fg; c.strokeStyle = dk; c.lineWidth = 3.5;
      c.beginPath();
      c.moveTo(-44, -40); c.lineTo(130, -46); c.bezierCurveTo(186, -46, 226, -18, 230, 6);
      c.bezierCurveTo(232, 30, 196, 44, 150, 44); c.lineTo(-30, 40); c.quadraticCurveTo(-56, 30, -56, 0); c.quadraticCurveTo(-56, -36, -44, -40);
      c.closePath(); c.fill(); c.stroke();
      // white belly band + stripe
      c.save(); c.clip();
      c.fillStyle = '#f8f9fa'; c.fillRect(-60, 16, 300, 40);
      c.fillStyle = '#212529'; c.fillRect(-60, 12, 300, 5);
      c.restore();
      // cockpit glass with a Falker pilot in a yellow hard hat
      var gg = c.createLinearGradient(130, -44, 210, 0);
      gg.addColorStop(0, '#d0ebff'); gg.addColorStop(1, '#4dabf7');
      c.fillStyle = gg; c.strokeStyle = '#1c3d5a'; c.lineWidth = 3;
      c.beginPath(); c.moveTo(126, -40); c.bezierCurveTo(176, -42, 208, -24, 220, -2); c.lineTo(150, -2); c.lineTo(126, -10); c.closePath(); c.fill();
      c.fillStyle = '#ffd6a5'; c.beginPath(); c.arc(166, -16, 11, 0, TAU); c.fill();
      c.fillStyle = '#212529'; c.beginPath(); c.arc(171, -18, 2, 0, TAU); c.fill();
      c.fillStyle = '#ffd43b'; c.beginPath(); c.arc(166, -22, 13, Math.PI, TAU); c.fill(); c.fillRect(150, -23, 32, 4);
      c.fillStyle = 'rgba(255,255,255,0.45)'; c.beginPath(); c.moveTo(140, -36); c.lineTo(176, -36); c.lineTo(160, -26); c.lineTo(136, -28); c.closePath(); c.fill();
      c.strokeStyle = '#1c3d5a'; c.beginPath(); c.moveTo(126, -40); c.bezierCurveTo(176, -42, 208, -24, 220, -2); c.lineTo(150, -2); c.lineTo(126, -10); c.closePath(); c.stroke();
      // cabin door + windows
      c.strokeStyle = 'rgba(120,40,0,0.7)'; c.lineWidth = 2.5; rr(c, 40, -34, 62, 62, 6); c.stroke();
      c.fillStyle = '#a5d8ff'; c.strokeStyle = '#1c3d5a'; c.lineWidth = 2;
      rr(c, 50, -28, 40, 22, 5); c.fill(); c.stroke();
      rr(c, -16, -30, 36, 20, 5); c.fill(); c.stroke();
      // cargo hook
      c.fillStyle = '#343a40'; rr(c, 32, 38, 18, 10, 3); c.fill();
      // anti-collision beacon
      c.fillStyle = '#ff3b3b'; c.beginPath(); c.arc(60, -68, 5, 0, TAU); c.fill();
    });
  }
  // the dirt bucket hanging below (origin = bucket centre, y down)
  function bucketSprite(full) {
    return sprite(full ? 'bucket' : 'bucket-empty', 220, 240, 110, 150, function (c) {
      // sling chains up to the ring
      c.strokeStyle = '#495057'; c.lineWidth = 4; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-64, -44); c.lineTo(0, -105); c.lineTo(64, -44); c.moveTo(-20, -46); c.lineTo(0, -105); c.lineTo(20, -46); c.stroke();
      c.strokeStyle = '#212529'; c.lineWidth = 5; c.beginPath(); c.arc(0, -108, 8, 0, TAU); c.stroke();
      // dirt heap
      if (full) {
        var dg = c.createLinearGradient(0, -86, 0, -36);
        dg.addColorStop(0, '#9c6b3c'); dg.addColorStop(1, '#5a3d22');
        c.fillStyle = dg;
        c.beginPath(); c.moveTo(-66, -38); c.quadraticCurveTo(-50, -70, -20, -74); c.quadraticCurveTo(4, -90, 28, -72); c.quadraticCurveTo(56, -66, 66, -38); c.closePath(); c.fill();
        c.fillStyle = '#3f2a17';
        for (var k = 0; k < 7; k++) { c.beginPath(); c.arc(-44 + k * 15, -46 - (k % 3) * 9, 4 + (k % 2) * 2, 0, TAU); c.fill(); }
      }
      // bucket body (orange steel, dark rim, ribs)
      var bg = c.createLinearGradient(-66, 0, 66, 0);
      bg.addColorStop(0, '#a63e00'); bg.addColorStop(0.35, '#ff922b'); bg.addColorStop(1, '#8f3500');
      c.fillStyle = bg; c.strokeStyle = '#4a1e00'; c.lineWidth = 3.5;
      c.beginPath(); c.moveTo(-70, -42); c.lineTo(70, -42); c.lineTo(52, 50); c.quadraticCurveTo(0, 62, -52, 50); c.closePath(); c.fill(); c.stroke();
      c.fillStyle = '#343a40'; rr(c, -74, -48, 148, 12, 4); c.fill();
      c.strokeStyle = 'rgba(70,25,0,0.6)'; c.lineWidth = 3;
      c.beginPath(); c.moveTo(-34, -36); c.lineTo(-28, 52); c.moveTo(0, -36); c.lineTo(0, 56); c.moveTo(34, -36); c.lineTo(28, 52); c.stroke();
      c.fillStyle = '#ffffff'; c.font = '900 15px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('DIRT', 0, 8);
      c.fillStyle = 'rgba(255,255,255,0.25)'; c.fillRect(-56, -32, 10, 70);
    });
  }

  /* ------------------------------------------------------------ wind face */
  function windFaceSprite() {
    return sprite('windface', 360, 300, 180, 150, function (c) {
      var puffs = [[0, 0, 92], [-70, -40, 60], [60, -56, 66], [92, 18, 60], [-84, 30, 52], [20, 62, 60], [-30, -76, 50]];
      for (var k = 0; k < puffs.length; k++) {
        var P = puffs[k];
        var g = c.createRadialGradient(P[0] - P[2] * 0.3, P[1] - P[2] * 0.4, 4, P[0], P[1], P[2]);
        g.addColorStop(0, '#ffffff'); g.addColorStop(0.6, '#d7efff'); g.addColorStop(1, '#8ec5ee');
        c.fillStyle = g; c.beginPath(); c.arc(P[0], P[1], P[2], 0, TAU); c.fill();
      }
      // face looking left (east), blowing
      c.strokeStyle = '#3d6f98'; c.lineWidth = 5; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-50, -22); c.quadraticCurveTo(-36, -34, -22, -22); c.stroke();
      c.beginPath(); c.moveTo(-4, -26); c.quadraticCurveTo(10, -38, 24, -26); c.stroke();
      c.beginPath(); c.moveTo(-56, -40); c.lineTo(-24, -46); c.moveTo(-2, -48); c.lineTo(28, -44); c.stroke();
      c.fillStyle = '#a5d8ff'; c.beginPath(); c.arc(-52, 10, 16, 0, TAU); c.arc(20, 12, 16, 0, TAU); c.fill();
      c.fillStyle = '#3d6f98'; c.beginPath(); c.ellipse(-26, 26, 11, 13, 0, 0, TAU); c.fill();
      c.fillStyle = '#1e3a5f'; c.beginPath(); c.ellipse(-26, 27, 6, 8, 0, 0, TAU); c.fill();
      // icicle beard
      c.fillStyle = '#e7f5ff';
      for (var i = 0; i < 5; i++) { var x = -60 + i * 22; c.beginPath(); c.moveTo(x, 56); c.lineTo(x + 10, 92 + (i % 2) * 14); c.lineTo(x + 18, 56); c.fill(); }
    });
  }

  /* ------------------------------------------------------------ zone helpers */
  var LEAF_COLS = ['#ff922b', '#e8590c', '#ffd43b', '#d9480f'];
  function leafSprite(k) {
    return sprite('leaf' + k, 56, 56, 28, 28, function (c) {
      var col = LEAF_COLS[k % LEAF_COLS.length];
      if (DL.Scenery && DL.Scenery.mapleLeaf) DL.Scenery.mapleLeaf(c, col);
      else { c.fillStyle = col; c.beginPath(); c.ellipse(0, 0, 20, 10, 0, 0, TAU); c.fill(); }
      c.strokeStyle = 'rgba(90,30,0,0.55)'; c.lineWidth = 2; c.beginPath(); c.moveTo(0, 20); c.lineTo(0, -12); c.stroke();
    });
  }
  // the chinook arch: a long lens-shaped cloud bank, warm-lit underneath (cx,cy = screen px)
  function archCloud(ctx, cx, cy, width, s, alpha, t) {
    ctx.save();
    ctx.globalAlpha = alpha;
    var n = 11, half = width / 2;
    for (var k = 0; k < n; k++) {
      var f = k / (n - 1) * 2 - 1, ax = cx + f * half, ay = cy + f * f * 46 * s + Math.sin(t * 0.6 + k) * 3 * s;
      var rx = half / n * 1.9 + 18 * s, ry = (44 - Math.abs(f) * 16) * s;
      var g = ctx.createLinearGradient(0, ay - ry, 0, ay + ry);
      g.addColorStop(0, 'rgba(255,252,244,0.95)'); g.addColorStop(0.55, 'rgba(255,226,190,0.92)'); g.addColorStop(1, 'rgba(255,150,80,0.85)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(ax, ay, rx, ry, 0, 0, TAU); ctx.fill();
    }
    // orange underside rim (the arch glows with the sunset-coloured warm wind)
    ctx.strokeStyle = 'rgba(255,120,40,0.75)'; ctx.lineWidth = Math.max(2, 6 * s);
    ctx.beginPath();
    for (k = 0; k <= 24; k++) { var f2 = k / 24 * 2 - 1, X = cx + f2 * half * 1.02, Y = cy + f2 * f2 * 46 * s + 34 * s; if (k) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); }
    ctx.stroke();
    ctx.restore();
  }
  // six-armed frosty snowflake medallion marking the arctic wind's entry edge (screen px)
  function snowflakeEmblem(ctx, x, y, r, t) {
    ctx.save();
    ctx.translate(x, y); ctx.rotate(t * 0.4);
    ctx.fillStyle = 'rgba(30,95,170,0.55)'; ctx.beginPath(); ctx.arc(0, 0, r * 1.25, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = Math.max(2, r * 0.13); ctx.lineCap = 'round';
    ctx.beginPath();
    for (var k = 0; k < 6; k++) {
      var a = k / 6 * TAU, cx = Math.cos(a), sy = Math.sin(a);
      ctx.moveTo(0, 0); ctx.lineTo(cx * r, sy * r);
      for (var b = 0; b < 2; b++) {
        var m = r * (0.45 + b * 0.25), bl = r * (0.3 - b * 0.08);
        ctx.moveTo(cx * m, sy * m); ctx.lineTo(cx * m + Math.cos(a + 0.8) * bl, sy * m + Math.sin(a + 0.8) * bl);
        ctx.moveTo(cx * m, sy * m); ctx.lineTo(cx * m + Math.cos(a - 0.8) * bl, sy * m + Math.sin(a - 0.8) * bl);
      }
    }
    ctx.stroke();
    ctx.restore();
  }
  // soft glow on the right screen edge for an arctic wind / chinook / helicopter just beyond the view, so you
  // can plan ahead. The glow hands off to the thing itself: it keeps glowing (fading) until the zone is
  // clearly in view (the chinook column's soft edge needs ~150 px + its transparent fringe), so there is no gap.
  function drawEdgeCues(ctx, v, w) {
    var list = w.objects, S = 2600;
    for (var i = 0; i < list.length; i++) {
      var o = list[i], ty = o.type;
      if (ty !== 'wind' && ty !== 'chinook' && ty !== 'helicopter') continue;
      if (ty === 'helicopter' && o.phase !== 'fly') continue;
      var hsk = T.heli.scale, left = ty === 'helicopter' ? o.x - 270 * hsk : o.x - o.w / 2;
      var d = left - v.right, inPx = -d * v.z;
      var hold = ty === 'chinook' ? 150 + 0.12 * o.w * v.z : ty === 'wind' ? 40 : 120;
      if (d > S || inPx > hold) continue;
      var yt = ty === 'wind' ? o.y + o.h / 2 : ty === 'chinook' ? o.h : o.y + 120 * hsk;
      var yb = ty === 'wind' ? o.y - o.h / 2 : ty === 'chinook' ? 0 : o.y - 540 * hsk;
      var st = U.clamp(v.sy(yt), 0, v.h - 70), sb = U.clamp(v.sy(yb), 70, v.h);
      if (sb - st < 70) { var mid = (st + sb) / 2; st = mid - 35; sb = mid + 35; }
      var a = d >= 0 ? 0.95 * (1 - d / S) + 0.05 : 1 - U.smoothstep(hold * 0.35, hold, inPx), wdt = 120;
      var col = ty === 'wind' ? '110,185,255' : ty === 'chinook' ? '255,150,50' : '255,212,60';
      var g = ctx.createLinearGradient(v.w, 0, v.w - wdt, 0);
      g.addColorStop(0, 'rgba(' + col + ',' + a + ')'); g.addColorStop(1, 'rgba(' + col + ',0)');
      ctx.fillStyle = g; ctx.fillRect(v.w - wdt, st, wdt, sb - st);
      // little arrows pointing in from the edge
      ctx.fillStyle = 'rgba(255,255,255,' + Math.min(0.9, a * 1.3) + ')';
      var ay = U.clamp((st + sb) / 2, 90, v.h - 90), bob = Math.sin(v.t * 6) * 3;
      for (var k = 0; k < 2; k++) {
        var ax = v.w - 52 - k * 13 + bob;
        ctx.beginPath(); ctx.moveTo(ax - 8, ay); ctx.lineTo(ax, ay - 8); ctx.lineTo(ax, ay + 8); ctx.closePath(); ctx.fill();
      }
      if (ty === 'helicopter') {
        // tiny helicopter silhouette with a spinning rotor next to the arrows
        var hx = v.w - 30, hy2 = ay - 30;
        ctx.fillStyle = 'rgba(154,52,18,' + Math.min(1, a * 1.4) + ')';
        ctx.beginPath(); ctx.ellipse(hx, hy2, 11, 7, 0, 0, TAU); ctx.fill();
        ctx.fillRect(hx - 24, hy2 - 2, 14, 3);
        ctx.fillRect(hx - 3, hy2 - 11, 2, 4);
        var rw = 16 * Math.abs(Math.cos(v.t * 20));
        ctx.fillRect(hx - 2 - rw, hy2 - 12, rw * 2, 2);
        ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(hx, hy2 + 7); ctx.lineTo(hx, hy2 + 18); ctx.stroke();
        ctx.fillRect(hx - 5, hy2 + 18, 10, 6);
      }
    }
  }
  // stomp-chain speed badge riding behind the dog
  var chainFx = { n: 0, t: 0 };
  function drawChainBadge(ctx, v, w) {
    var p = w.player;
    if (p.chain !== chainFx.n) { chainFx.n = p.chain || 0; chainFx.t = v.t; }
    if (!p.chain || p.chain < 2 || DL.Game.state !== 'flight' || p.crashed) return;
    var age = v.t - chainFx.t, pop = (v.w < 600 ? 0.8 : 1) * (1 + Math.max(0, 0.45 - age) * 1.2);
    var hsc = DL.Dogs && DL.Dogs.heroScale ? DL.Dogs.heroScale(v) : 1;
    // behind (left of) the dog, kept fully on screen and clear of the bottom HUD
    var X = Math.max(14 + 54 * pop, v.sx(v.player.x) - 100 - 45 * hsc), Y = Math.min(v.h - 110, v.sy(v.player.y) + 10);
    var mult = p.chainMult || 1;
    ctx.save();
    ctx.translate(X, Y); ctx.scale(pop, pop); ctx.rotate(-0.08);
    ctx.fillStyle = 'rgba(11,42,74,0.82)'; rr(ctx, -52, -30, 104, 58, 14); ctx.fill();
    ctx.strokeStyle = '#74c0fc'; ctx.lineWidth = 3; ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#a5d8ff'; ctx.font = '800 12px system-ui, sans-serif'; ctx.fillText('STOMP CHAIN ' + p.chain, 0, -16);
    ctx.fillStyle = '#ffffff'; ctx.font = '900 26px system-ui, sans-serif'; ctx.fillText('x' + mult.toFixed(2), 0, 9);
    ctx.restore();
  }

  /* ================================================================ per-type drawing */
  var DRAW_FRONT = {
    present: function (ctx, v, o) {
      var P = lerpPos(o, v);
      var s = o.used ? 1 + o.t * 2.4 : 1, a = o.used ? Math.max(0, 1 - o.t / 0.45) : 1;
      var bob = o.used ? 0 : Math.sin(v.t * 3 + o.seed) * 8;
      at(ctx, v, P[0], P[1] + bob, s * (o.golden ? 1.3 : 1));
      ctx.globalAlpha = a;
      ctx.rotate(Math.sin(v.t * 2 + o.seed) * 0.14);
      blit(ctx, presentSprite(o.golden ? 5 : o.seed % 5));
      if (o.golden) {
        ctx.fillStyle = '#fffbe0';
        var tw = v.t * 3 + o.seed;
        ctx.globalAlpha = a * (0.5 + 0.5 * Math.sin(tw));
        star4(ctx, 34, -40, 9);
        ctx.globalAlpha = a * (0.5 + 0.5 * Math.sin(tw + 2));
        star4(ctx, -38, 10, 7);
      }
    },
    rocket: function (ctx, v, o) {
      var P = lerpPos(o, v);
      at(ctx, v, P[0], P[1] + Math.sin(v.t * 4 + o.seed) * 10);
      ctx.rotate(0.55 + Math.sin(v.t * 2.2 + o.seed) * 0.06);
      var isFw = o.variant === 'firework';
      blit(ctx, rocketSprite(isFw ? 'firework' : 'rocket'));
      // fizzing fuse
      var fx = isFw ? FW.fuseX : 0, fy = isFw ? FW.fuseY + 4 : 114;
      ctx.globalCompositeOperation = 'lighter';
      for (var k = 0; k < 4; k++) {
        var a = v.t * 37 + k * 1.7;
        ctx.fillStyle = k % 2 ? '#ffd43b' : '#ff922b';
        star4(ctx, fx + Math.sin(a) * 10, fy + Math.cos(a * 1.3) * 8, 5 + 3 * Math.abs(Math.sin(a * 2)));
      }
      if (isFw) {
        // festive twinkles around the firework
        for (var tw = 0; tw < 5; tw++) {
          var ta = v.t * (1.3 + tw * 0.21) + tw * 1.9 + o.seed, tr = 58 + (tw % 3) * 14;
          ctx.globalAlpha = 0.35 + 0.65 * Math.abs(Math.sin(v.t * 5 + tw * 2.3));
          ctx.fillStyle = FIREWORK_COLS[(tw + o.seed) % FIREWORK_COLS.length];
          star4(ctx, Math.cos(ta) * tr * 0.7, -30 + Math.sin(ta) * tr, 6 + (tw % 2) * 3);
        }
        ctx.globalAlpha = 1;
      }
    },
    wings: function (ctx, v, o) {
      var P = lerpPos(o, v);
      at(ctx, v, P[0], P[1] + Math.sin(v.t * 2.5 + o.seed) * 12);
      glowDisc(ctx, 0, 0, 95, '255,240,170', 0.6 + 0.15 * Math.sin(v.t * 4));
      var f = Math.sin(v.t * 7) * 0.28;
      for (var s = -1; s <= 1; s += 2) {
        ctx.save(); ctx.scale(s, 1); ctx.translate(6, 4); ctx.rotate(f - 0.1);
        var g = ctx.createLinearGradient(0, -50, 80, 10);
        g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#fff1c1');
        ctx.fillStyle = g; ctx.strokeStyle = '#e0b84f'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(0, 2);
        ctx.bezierCurveTo(10, -44, 60, -66, 88, -44);
        ctx.quadraticCurveTo(82, -28, 72, -26); ctx.quadraticCurveTo(74, -12, 60, -10);
        ctx.quadraticCurveTo(58, 2, 44, 2); ctx.quadraticCurveTo(36, 12, 22, 8); ctx.quadraticCurveTo(12, 12, 0, 2);
        ctx.fill(); ctx.stroke();
        ctx.strokeStyle = 'rgba(224,184,79,0.6)'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(14, -6); ctx.quadraticCurveTo(40, -30, 76, -34); ctx.moveTo(18, 2); ctx.quadraticCurveTo(40, -12, 62, -14); ctx.stroke();
        ctx.restore();
      }
      ctx.strokeStyle = '#ffd43b'; ctx.lineWidth = 6; ctx.shadowColor = '#fff3bf'; ctx.shadowBlur = 0;
      ctx.beginPath(); ctx.ellipse(0, -46 + Math.sin(v.t * 3) * 3, 24, 7, 0, 0, TAU); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(0, -47 + Math.sin(v.t * 3) * 3, 24, 7, 0, Math.PI * 1.1, Math.PI * 1.6); ctx.stroke();
    },
    reindeer: function (ctx, v, o) {
      if (o.variant !== 'flying') return;
      var P = lerpPos(o, v);
      at(ctx, v, P[0], P[1] - 105, 0.85);
      ctx.rotate(o.phase === 'kick' ? -0.3 : Math.sin(v.t * 2 + o.seed) * 0.06);
      glowDisc(ctx, 0, -130, 150, '255,240,190', 0.35);
      drawReindeer(ctx, v.t + o.seed, { fly: true, red: o.seed % 3 === 0, kick: o.phase === 'kick' ? Math.max(0, 1 - o.t * 2) : 0, scarf: '#2b9348' });
    },
    sleigh: function (ctx, v, o) {
      var P = lerpPos(o, v);
      if (o.phase === 'tow') { P[0] = v.player.x + 190; P[1] = v.player.y + 60; }
      at(ctx, v, P[0], P[1], 0.9);
      var tilt = o.phase === 'leave' ? -0.2 : Math.sin(v.t * 1.5 + o.seed) * 0.04;
      ctx.rotate(tilt);
      // reindeer team (single file, Rudolph leading)
      var team = 4;
      for (var k = team - 1; k >= 0; k--) {
        var rx = 175 + k * 120, ry = -18 + Math.sin(v.t * 8 + k * 0.9) * 7;
        ctx.strokeStyle = '#e9c46a'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(96, -28); ctx.quadraticCurveTo(rx - 60, ry + 4, rx - 30, ry - 8); ctx.stroke();
        ctx.save(); ctx.translate(rx, ry + 60); ctx.scale(0.5, 0.5);
        drawReindeer(ctx, v.t * 1.2 + k * 0.7, { fly: true, red: k === team - 1, scarf: k % 2 ? '#2b9348' : '#d62828' });
        ctx.restore();
      }
      blit(ctx, sleighSprite());
      // Santa's waving arm
      ctx.save(); ctx.translate(14, -88); ctx.rotate(-2.2 + Math.sin(v.t * 6) * 0.4);
      ctx.fillStyle = '#c92a2a'; rr(ctx, -7, 0, 14, 36, 7); ctx.fill();
      ctx.fillStyle = '#ffffff'; ctx.fillRect(-8, 30, 16, 6);
      ctx.fillStyle = '#212529'; ctx.beginPath(); ctx.arc(0, 42, 8, 0, TAU); ctx.fill();
      ctx.restore();
      // tow rope to the dog
      if (o.phase === 'tow') {
        ctx.strokeStyle = '#e9c46a'; ctx.lineWidth = 4;
        var sag = 26 + Math.sin(v.t * 9) * 6;
        ctx.beginPath(); ctx.moveTo(-104, 0); ctx.quadraticCurveTo(-160, 40 + sag, -190 / 0.9 + 30, 60 / 0.9 - 26); ctx.stroke();
      }
    },
    storm: function (ctx, v, o) {
      var P = lerpPos(o, v);
      at(ctx, v, P[0], P[1], o.r / 250);
      var ch = o.charge || 0;
      // rain / sleet curtain
      ctx.strokeStyle = 'rgba(160,175,215,0.45)'; ctx.lineWidth = 3;
      ctx.beginPath();
      for (var k = 0; k < 16; k++) {
        var rx = -200 + k * 27 + ((k * 53) % 17), ry = 120 + ((v.t * 700 + k * 97) % 160);
        ctx.moveTo(rx, ry); ctx.lineTo(rx - 10, ry + 30);
      }
      ctx.stroke();
      blit(ctx, stormSprite(false));
      var lit = Math.max(0, o.flash > 0 ? o.flash / 0.4 : 0);
      var flick = Math.sin(v.t * (9 + ch * 10) + o.seed) > (0.985 - ch * 0.08) ? 0.6 : 0;
      lit = Math.max(lit, flick);
      if (lit > 0) { ctx.globalAlpha = lit; blit(ctx, stormSprite(true)); ctx.globalAlpha = 1; }
      // angry eyes when the dog is close
      if (ch > 0.05) {
        ctx.globalAlpha = ch;
        ctx.fillStyle = '#ffe066';
        ctx.beginPath(); ctx.moveTo(-58, 2); ctx.lineTo(-18, 12); ctx.lineTo(-24, 24); ctx.lineTo(-56, 16); ctx.closePath(); ctx.fill();
        ctx.beginPath(); ctx.moveTo(52, 2); ctx.lineTo(12, 12); ctx.lineTo(18, 24); ctx.lineTo(50, 16); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#272c3f'; ctx.beginPath(); ctx.arc(-34, 16, 4, 0, TAU); ctx.arc(28, 16, 4, 0, TAU); ctx.fill();
        ctx.globalAlpha = 1;
      }
      // idle internal crackle
      if (flick || ch > 0.6 && Math.sin(v.t * 23 + o.seed) > 0.8) {
        ctx.strokeStyle = '#fff6a0'; ctx.lineWidth = 5; ctx.lineJoin = 'miter';
        ctx.beginPath(); ctx.moveTo(-30, 90); ctx.lineTo(0, 140); ctx.lineTo(-18, 150); ctx.lineTo(24, 230); ctx.stroke();
      }
      // the strike that hit the dog
      if (o.boltT > 0 && o.bolt) {
        var k2 = 250 / o.r;
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        for (var pass = 0; pass < 2; pass++) {
          ctx.strokeStyle = pass ? '#ffffff' : 'rgba(255,240,120,' + Math.min(1, o.boltT * 3) + ')';
          ctx.lineWidth = pass ? 4 : 16;
          ctx.beginPath();
          for (var j = 0; j < o.bolt.length; j++) { var bx = o.bolt[j][0] * k2, by = o.bolt[j][1] * k2; if (j) ctx.lineTo(bx, by); else ctx.moveTo(bx, by); }
          ctx.stroke();
        }
      }
    },
    ufo: function (ctx, v, o) {
      var P = lerpPos(o, v);
      if (o.phase === 'tow') { P[0] = v.player.x + 30; P[1] = v.player.y + 280; }
      at(ctx, v, P[0], P[1]);
      ctx.rotate(o.phase === 'tow' ? Math.sin(v.t * 3) * 0.04 : U.clamp(-(o.vy || 0) / 6000, -0.2, 0.2));
      glowDisc(ctx, 0, 20, 190, '140,255,170', 0.28);
      blit(ctx, ufoSprite());
      for (var k = 0; k < 9; k++) {
        var ang = (k / 9) * Math.PI;
        var lx = -Math.cos(ang) * 138, ly = 8 + Math.sin(ang) * 14;
        var on = (Math.floor(v.t * 10) + k) % 3 === 0;
        ctx.fillStyle = on ? '#fff3bf' : (k % 2 ? '#ff6b9d' : '#4dabf7');
        ctx.beginPath(); ctx.arc(lx, ly, on ? 8 : 6, 0, TAU); ctx.fill();
      }
      ctx.fillStyle = 'rgba(140,255,170,' + (0.6 + 0.3 * Math.sin(v.t * 12)) + ')';
      ctx.beginPath(); ctx.ellipse(0, 26, 56, 10, 0, 0, TAU); ctx.fill();
    },
    hole: function (ctx, v, o) {
      if (!o.splat) return;
      // front lip of the water hole over the diving dog + ripples
      var cx = v.sx(o.x), cy = v.sy(0) + 6 * v.z, rx = o.w / 2 * v.z, ry = 32 * v.z;
      var g = ctx.createLinearGradient(0, cy, 0, cy + ry);
      g.addColorStop(0, '#12405a'); g.addColorStop(1, '#0a2234');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI); ctx.lineTo(cx - rx, cy); ctx.closePath(); ctx.fill();
      // foam where the dog went in
      ctx.fillStyle = 'rgba(230,245,255,0.9)';
      for (var k = 0; k < 7; k++) { var fx = cx + (k - 3) * 14 * v.z, fy = cy + 2 * v.z; ctx.beginPath(); ctx.arc(fx, fy, (7 + (k % 3) * 3) * v.z, 0, TAU); ctx.fill(); }
      ctx.strokeStyle = '#eaf6ff'; ctx.lineWidth = Math.max(2, 9 * v.z);
      ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0.05, Math.PI - 0.05); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,' + Math.max(0, 0.8 - o.t * 0.4) + ')'; ctx.lineWidth = Math.max(1, 3 * v.z);
      for (var r = 0; r < 2; r++) {
        var rk = ((o.t * 0.8 + r * 0.5) % 1);
        ctx.beginPath(); ctx.ellipse(cx, cy - 2 * v.z, rx * (0.2 + rk * 0.7), ry * (0.2 + rk * 0.7), 0, 0, TAU); ctx.stroke();
      }
    },
    crater: function (ctx, v, o) {
      // front rim rocks over the dog
      var cx = v.sx(o.x), cy = v.sy(0) + 4 * v.z, rx = o.w / 2 * v.z, z = v.z;
      ctx.strokeStyle = '#4a3b36'; ctx.lineWidth = Math.max(2, 16 * z); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.ellipse(cx, cy, rx * 1.02, 40 * z, 0, 0.15, Math.PI - 0.15); ctx.stroke();
      var rocks = [[-0.8, 8, 22], [-0.45, 30, 18], [-0.1, 38, 26], [0.3, 34, 20], [0.65, 22, 24], [0.92, 6, 16]];
      for (var k = 0; k < rocks.length; k++) {
        var R = rocks[k];
        ctx.fillStyle = k % 2 ? '#5f4b44' : '#6d5850';
        ctx.beginPath(); ctx.ellipse(cx + R[0] * rx, cy + R[1] * z, R[2] * z, R[2] * 0.7 * z, k, 0, TAU); ctx.fill();
        ctx.fillStyle = 'rgba(255,140,60,' + Math.max(0, 0.6 - o.t / 8) + ')';
        ctx.beginPath(); ctx.arc(cx + R[0] * rx, cy + (R[1] - R[2] * 0.4) * z, R[2] * 0.3 * z, 0, TAU); ctx.fill();
      }
    }
  };

  var DRAW_BACK = {
    helicopter: function (ctx, v, o) {
      var P = o.phase === 'tow' ? heliTowPos(v.player.x, v.player.y) : lerpPos(o, v);
      at(ctx, v, P[0], P[1], T.heli.scale);
      var tilt = o.phase === 'tow' ? 0.16 : o.phase === 'leave' ? 0.1 : 0.05 + Math.sin(v.t * 1.1 + o.seed) * 0.03;
      // cable + bucket hang straight down from the hook (world-aligned, swinging)
      var hx = 40 * Math.cos(tilt) - 50 * Math.sin(tilt), hy = 40 * Math.sin(tilt) + 50 * Math.cos(tilt);
      var a = o.swing || 0, L = T.heli.cable, sa = Math.sin(a), ca = Math.cos(a);
      var rx = hx + sa * L, ry = hy + ca * L;
      ctx.strokeStyle = '#212529'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(hx, hy); ctx.quadraticCurveTo((hx + rx) / 2 - sa * 12, (hy + ry) / 2, rx, ry); ctx.stroke();
      ctx.save(); ctx.translate(rx + sa * 105, ry + ca * 105); ctx.rotate(-a + (o.dumped ? Math.min(1, (o.dumpT || 0) * 3) * 0.5 : 0));
      blit(ctx, bucketSprite(!o.dumped));
      ctx.restore();
      ctx.rotate(tilt);
      // tail rotor disc
      ctx.save(); ctx.translate(-252, -58);
      ctx.fillStyle = 'rgba(220,225,235,0.28)'; ctx.beginPath(); ctx.arc(0, 0, 36, 0, TAU); ctx.fill();
      ctx.strokeStyle = 'rgba(52,58,64,0.75)'; ctx.lineWidth = 5; ctx.lineCap = 'round';
      var tr = v.t * 47 + o.seed;
      ctx.beginPath(); ctx.moveTo(Math.cos(tr) * 34, Math.sin(tr) * 34); ctx.lineTo(-Math.cos(tr) * 34, -Math.sin(tr) * 34); ctx.stroke();
      ctx.fillStyle = '#343a40'; ctx.beginPath(); ctx.arc(0, 0, 6, 0, TAU); ctx.fill();
      ctx.restore();
      blit(ctx, heliSprite());
      // beacon blink
      if ((v.t * 1.6 + o.seed * 0.01) % 1 < 0.15) glowDisc(ctx, 60, -68, 28, '255,60,60', 0.9);
      // main rotor: a blurred disc + two swept blades (foreshortened)
      ctx.save(); ctx.translate(41, -80);
      var rg = ctx.createLinearGradient(-250, 0, 250, 0);
      rg.addColorStop(0, 'rgba(200,205,215,0)'); rg.addColorStop(0.2, 'rgba(200,205,215,0.35)'); rg.addColorStop(0.8, 'rgba(200,205,215,0.35)'); rg.addColorStop(1, 'rgba(200,205,215,0)');
      ctx.fillStyle = rg; ctx.beginPath(); ctx.ellipse(0, 0, 250, 14, 0, 0, TAU); ctx.fill();
      ctx.strokeStyle = 'rgba(33,37,41,0.8)'; ctx.lineCap = 'round';
      for (var b = 0; b < 2; b++) {
        var ra = v.t * 21 + b * Math.PI + o.seed, bx = Math.cos(ra) * 250, by = Math.sin(ra) * 10;
        ctx.lineWidth = 7 - 3 * Math.abs(Math.sin(ra));
        ctx.beginPath(); ctx.moveTo(-bx * 0.06, -by * 0.06); ctx.lineTo(bx, by); ctx.stroke();
      }
      ctx.fillStyle = '#212529'; rr(ctx, -12, -6, 24, 10, 4); ctx.fill();
      ctx.restore();
    },
    reindeer: function (ctx, v, o) {
      if (o.variant === 'flying') return;
      at(ctx, v, o.x, 0);
      var kick = o.phase === 'kick' ? Math.sin(Math.min(1, o.t / 0.3) * Math.PI) : 0;
      drawReindeer(ctx, v.t + o.seed, { kick: kick, ready: o.phase === 'ready', red: o.seed % 4 === 3, scarf: '#d62828' });
      // "kick zone" chevrons on the snow behind the reindeer while it is ready
      if (o.phase === 'ready') {
        ctx.fillStyle = 'rgba(255,146,43,' + (0.5 + 0.4 * Math.sin(v.t * 10)) + ')';
        for (var k = 0; k < 3; k++) {
          var x = -150 - k * 34;
          ctx.beginPath(); ctx.moveTo(x, -20); ctx.lineTo(x + 18, -34); ctx.lineTo(x + 18, -24); ctx.lineTo(x + 36, -34); ctx.lineTo(x + 36, -20); ctx.lineTo(x + 18, -6); ctx.lineTo(x + 18, -16); ctx.closePath(); ctx.fill();
        }
      }
    },
    trampoline: function (ctx, v, o) {
      at(ctx, v, o.x, 0);
      var boing = o.phase === 'boing', bt = o.t;
      var b = boing ? Math.sin(bt * 28) * Math.max(0, 1 - bt * 2.2) * 26 : 0;
      // shadow
      ctx.fillStyle = 'rgba(40,60,90,0.16)'; ctx.beginPath(); ctx.ellipse(0, 0, 175, 14, 0, 0, TAU); ctx.fill();
      // legs
      ctx.strokeStyle = '#343a40'; ctx.lineWidth = 7; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-120, -42); ctx.lineTo(-138, -2); ctx.moveTo(120, -42); ctx.lineTo(138, -2); ctx.moveTo(-40, -40); ctx.lineTo(-48, -2); ctx.moveTo(40, -40); ctx.lineTo(48, -2); ctx.stroke();
      // skirt panels
      for (var k = 0; k < 10; k++) {
        ctx.fillStyle = k % 2 ? '#2b9348' : '#d62828';
        ctx.fillRect(-150 + k * 30, -44, 30, 16);
      }
      ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(-150, -44, 300, 4);
      // frame
      ctx.fillStyle = '#495057'; rr(ctx, -156, -52, 312, 10, 5); ctx.fill();
      ctx.fillStyle = '#adb5bd'; ctx.fillRect(-150, -51, 300, 2);
      // springs
      ctx.strokeStyle = '#ced4da'; ctx.lineWidth = 2;
      ctx.beginPath();
      for (var s = 0; s < 9; s++) { var sx = -128 + s * 32; ctx.moveTo(sx, -52); ctx.lineTo(sx + 4, -56 + b * 0.25); ctx.lineTo(sx - 2, -60 + b * 0.5); }
      ctx.stroke();
      // mat
      ctx.strokeStyle = '#1b1b2f'; ctx.lineWidth = 9;
      ctx.beginPath(); ctx.moveTo(-134, -60); ctx.quadraticCurveTo(0, -60 + b * 2, 134, -60); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,212,59,0.9)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(-60, -62); ctx.quadraticCurveTo(0, -62 + b * 2, 60, -62); ctx.stroke();
      // elves either side: wave the dog in, cheer and hop on a bounce
      var hop = boing ? Math.abs(Math.sin(bt * 9)) * 34 * Math.max(0, 1 - bt / 0.9) : (o.near ? Math.abs(Math.sin(v.t * 6 + o.seed)) * 6 : 0);
      for (var e = -1; e <= 1; e += 2) {
        ctx.save(); ctx.translate(e * 192, 0);
        drawElf(ctx, v.t + o.seed + e, boing || o.near, e, hop * (e > 0 ? 1 : 0.85));
        ctx.restore();
      }
    },
    chinook: function (ctx, v, o) {
      // Chinook: a warm-orange column of rising air, leaves + heat shimmer, capped by the chinook arch cloud
      var z = v.z, hw = o.w / 2, x0 = v.sx(o.x - hw), x1 = v.sx(o.x + hw), top = v.sy(o.h), gy = v.sy(0), cxs = v.sx(o.x);
      var yTop = Math.max(top, -20), yBot = Math.min(gy, v.h + 20);
      if (yBot > yTop) {
        var g = ctx.createLinearGradient(x0, 0, x1, 0);
        g.addColorStop(0, 'rgba(255,128,40,0)'); g.addColorStop(0.12, 'rgba(255,140,50,0.20)'); g.addColorStop(0.5, 'rgba(255,160,70,0.42)');
        g.addColorStop(0.88, 'rgba(255,140,50,0.20)'); g.addColorStop(1, 'rgba(255,128,40,0)');
        ctx.fillStyle = g; ctx.fillRect(x0, yTop, x1 - x0, yBot - yTop);
        // hotter glow near the ground where the warm wind pours over the snow
        if (gy > -60 && gy < v.h + 400) {
          var hg = ctx.createLinearGradient(0, gy, 0, gy - 700 * z);
          hg.addColorStop(0, 'rgba(255,120,30,0.30)'); hg.addColorStop(1, 'rgba(255,120,30,0)');
          ctx.fillStyle = hg; ctx.fillRect(x0 + (x1 - x0) * 0.1, Math.max(yTop, gy - 700 * z), (x1 - x0) * 0.8, Math.min(gy, yBot) - Math.max(yTop, gy - 700 * z));
        }
        // warm dashed borders so the width of the column reads at any zoom
        ctx.setLineDash([Math.max(6, 26 * z), Math.max(5, 20 * z)]); ctx.lineDashOffset = -v.t * 90;
        ctx.strokeStyle = 'rgba(255,146,43,0.55)'; ctx.lineWidth = Math.max(1.5, 5 * z);
        ctx.beginPath(); ctx.moveTo(x0 + (x1 - x0) * 0.08, yTop); ctx.lineTo(x0 + (x1 - x0) * 0.08, yBot); ctx.moveTo(x1 - (x1 - x0) * 0.08, yTop); ctx.lineTo(x1 - (x1 - x0) * 0.08, yBot); ctx.stroke();
        ctx.setLineDash([]);
        var yLo = Math.max(0, v.bottom - 600), yHi = Math.min(o.h - 300, v.top + 600);
        // heat shimmer
        ctx.strokeStyle = 'rgba(255,248,230,0.26)'; ctx.lineWidth = Math.max(1.2, 4 * z);
        for (var sh = 0; sh < 5; sh++) {
          var sx0 = o.x - hw * 0.7 + sh * hw * 0.35;
          ctx.beginPath();
          for (var y3 = Math.floor(yLo / 90) * 90, f3 = true; y3 < yHi; y3 += 90) {
            var X3 = v.sx(sx0 + Math.sin(y3 / 150 + v.t * 5 + sh * 1.7) * 22), Y3 = v.sy(y3);
            if (f3) { ctx.moveTo(X3, Y3); f3 = false; } else ctx.lineTo(X3, Y3);
          }
          ctx.stroke();
        }
        // rising chevrons
        var sp = 520, off = (v.t * 760) % sp;
        ctx.fillStyle = 'rgba(255,236,200,0.62)'; ctx.strokeStyle = 'rgba(214,100,20,0.45)'; ctx.lineWidth = Math.max(1, 2.5 * z);
        ctx.beginPath();
        for (var col = -1; col <= 1; col++) {
          var cxw = o.x + col * o.w * 0.27, stagger = col === 0 ? sp / 2 : 0;
          for (var yy = Math.floor((yLo - off - stagger) / sp) * sp + off + stagger; yy < yHi; yy += sp) {
            if (yy < 80) continue;
            var X = v.sx(cxw), Y = v.sy(yy), chw = Math.max(9, 78 * z), chh = Math.max(6, 50 * z), th = Math.max(3, 22 * z);
            ctx.moveTo(X - chw, Y + chh); ctx.lineTo(X, Y); ctx.lineTo(X + chw, Y + chh); ctx.lineTo(X + chw, Y + chh + th); ctx.lineTo(X, Y + th); ctx.lineTo(X - chw, Y + chh + th); ctx.closePath();
          }
        }
        ctx.fill(); ctx.stroke();
        // rising maple leaves (deterministic field: same everywhere, no per-frame randomness)
        var LSP = 300, lspd = 520, lsz = Math.max(0.2, 0.62 * z);
        for (var ln = 0; ln < 7; ln++) {
          var lh = ((ln + 3) * 2654435761 >>> 0) % 1000, lx0 = o.x - hw * 0.8 + ln * hw * 0.27;
          var loff = (v.t * (lspd + lh % 160) + lh) % LSP;
          for (var ly = Math.floor((yLo - loff) / LSP) * LSP + loff; ly < yHi; ly += LSP) {
            if (ly < 30) continue;
            var lk = ((ln * 31 + Math.round((ly - loff) / LSP) * 7) % 4 + 4) % 4;
            ctx.save();
            ctx.translate(v.sx(lx0 + Math.sin(ly / 180 + v.t * 2 + ln) * 70), v.sy(ly));
            ctx.rotate(Math.sin(v.t * 3 + ly * 0.01 + ln) * 0.9);
            ctx.scale(lsz, lsz);
            blit(ctx, leafSprite(lk));
            ctx.restore();
          }
        }
      }
      // the chinook arch: a long warm-lit cloud bank capping the column. While the real top is above
      // the view it hangs at the top of the screen as a beacon, so the column reads from far below.
      var pinned = top < 34, ay = pinned ? 34 : top;
      if (ay < v.h + 200 * z) archCloud(ctx, cxs, ay, Math.max(240, o.w * 2.4 * z), Math.max(0.35, z), pinned ? 0.85 : 1, v.t);
      // melted ground patches (chinooks melt the snow)
      if (gy < v.h + 40 && gy > -40) {
        for (var m = 0; m < 6; m++) {
          var mx = o.x - o.w * 0.42 + m * o.w * 0.17 + ((o.seed * (m + 3)) % 90);
          ctx.fillStyle = m % 2 ? 'rgba(150,130,80,0.55)' : 'rgba(120,150,80,0.5)';
          ctx.beginPath(); ctx.ellipse(v.sx(mx), gy + 6 * z, (50 + (m * 37 + o.seed) % 60) * z, 9 * z, 0, 0, TAU); ctx.fill();
        }
      }
    },
    wind: function (ctx, v, o) {
      // Arctic wind: a clearly tinted icy-blue band, frost-edged, with snow streaming east (against the flight)
      var z = v.z, zl = o.x - o.w / 2, zr = o.x + o.w / 2, zb = o.y - o.h / 2, zt = o.y + o.h / 2;
      var X0 = v.sx(zl), X1 = v.sx(zr), YT = v.sy(zt), YB = v.sy(zb), W = X1 - X0, H = YB - YT, rad = Math.min(H / 2, 200 * z);
      var g = ctx.createLinearGradient(0, YT, 0, YB);
      g.addColorStop(0, 'rgba(90,165,245,0.58)'); g.addColorStop(0.2, 'rgba(130,195,255,0.38)'); g.addColorStop(0.5, 'rgba(155,210,255,0.32)');
      g.addColorStop(0.8, 'rgba(130,195,255,0.38)'); g.addColorStop(1, 'rgba(90,165,245,0.58)');
      ctx.fillStyle = g; rr(ctx, X0, YT, W, H, rad); ctx.fill();
      // steel-blue rim (reads on a pale sky) + white frost line
      ctx.strokeStyle = 'rgba(30,95,170,0.62)'; ctx.lineWidth = Math.max(2, 7 * z); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = Math.max(1, 2.5 * z);
      ctx.setLineDash([Math.max(5, 30 * z), Math.max(4, 16 * z)]); ctx.lineDashOffset = v.t * 60; ctx.stroke(); ctx.setLineDash([]);
      // frost crystals growing inward from the top and bottom edges
      var step = 70, i0 = Math.max(0, Math.floor((v.left - zl) / step)), i1 = Math.min(Math.floor(o.w / step), Math.ceil((v.right - zl) / step));
      ctx.fillStyle = 'rgba(240,250,255,0.92)';
      ctx.beginPath();
      for (var e = 0; e < 2; e++) {
        var ey = e ? zb : zt, dir = e ? 1 : -1;
        for (var i = i0; i < i1; i++) {
          var fx = zl + i * step, hsh = ((i * 7 + e * 13 + o.seed) * 2654435761 >>> 0) % 1000;
          var dx = fx - zl, dxr = zr - fx;
          if (dx < rad / z || dxr < rad / z) continue;
          var hgt = Math.max(5 / z, 34 + hsh % 60) * 1, wdt = step * 0.42;
          ctx.moveTo(v.sx(fx - wdt), v.sy(ey)); ctx.lineTo(v.sx(fx), v.sy(ey + dir * hgt)); ctx.lineTo(v.sx(fx + wdt), v.sy(ey));
        }
      }
      // ... and from the east (entry) / west edges
      var j0 = Math.max(0, Math.floor((v.bottom - zb) / step)), j1 = Math.min(Math.floor(o.h / step), Math.ceil((v.top - zb) / step));
      for (e = 0; e < 2; e++) {
        var ex2 = e ? zr : zl, dir2 = e ? -1 : 1;
        if (ex2 < v.left - 200 || ex2 > v.right + 200) continue;
        for (var j = j0; j < j1; j++) {
          var fy3 = zb + j * step, h3 = ((j * 11 + e * 17 + o.seed) * 2654435761 >>> 0) % 1000;
          if (fy3 - zb < rad / z || zt - fy3 < rad / z) continue;
          var hg3 = Math.max(5 / z, 30 + h3 % 55), wd3 = step * 0.42;
          ctx.moveTo(v.sx(ex2), v.sy(fy3 - wd3)); ctx.lineTo(v.sx(ex2 + dir2 * hg3), v.sy(fy3)); ctx.lineTo(v.sx(ex2), v.sy(fy3 + wd3));
        }
      }
      ctx.fill();
      // gust streaks
      var vy0 = Math.max(zb, v.bottom - 100), vy1 = Math.min(zt, v.top + 100);
      var CW = 520, CH = 210;
      ctx.lineCap = 'round';
      for (var row = Math.floor((vy0 - zb) / CH); zb + row * CH < vy1; row++) {
        var hs = ((row + 11) * 2654435761 >>> 0) % 1000;
        var ly = zb + row * CH + CH * 0.5 + (hs % 80) - 40;
        if (ly < zb + 40 || ly > zt - 40) continue;
        var spd = 1300 + (hs % 5) * 110, off = (v.t * spd + hs) % CW;
        for (var sx = zr - off; sx > zl; sx -= CW) {
          if (sx < v.left - 400 || sx - 300 > v.right) continue;
          var edge = Math.min(1, (sx - 300 - zl) / 300, (zr - sx) / 260, (ly - zb) / 220, (zt - ly) / 220);
          if (edge <= 0) continue;
          var thick = (row + Math.round(sx / CW)) % 3 === 0;
          ctx.strokeStyle = 'rgba(245,252,255,' + (0.9 * edge) + ')'; ctx.lineWidth = Math.max(2, (thick ? 8 : 4.5) * z);
          ctx.beginPath(); ctx.moveTo(v.sx(sx), v.sy(ly)); ctx.quadraticCurveTo(v.sx(sx - 150), v.sy(ly + 34), v.sx(sx - 310), v.sy(ly));
          if (thick) ctx.quadraticCurveTo(v.sx(sx - 380), v.sy(ly - 40), v.sx(sx - 330), v.sy(ly - 62));
          ctx.stroke();
        }
      }
      // streaming snow: flakes with motion tails, density fixed in world space
      var FR = 110, FS = 300;
      ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = Math.max(1, 3 * z);
      var flakes = [];
      for (row = Math.max(0, Math.floor((vy0 - zb) / FR)); zb + row * FR < vy1; row++) {
        var h2 = ((row + 5) * 40503 >>> 0) % 1000, fy = zb + row * FR + (h2 % 70) + 20;
        if (fy > zt - 20) continue;
        var fsp = 1500 + h2 % 500, off2 = (v.t * fsp + h2 * 3) % FS;
        for (var fx2 = zr - off2; fx2 > zl + 20; fx2 -= FS) {
          if (fx2 < v.left - 50 || fx2 > v.right + 200) continue;
          var wob = fy + Math.sin(v.t * 3 + fx2 * 0.01) * 26, tl = fsp * 0.07;
          var X2 = v.sx(fx2), Y2 = v.sy(wob);
          ctx.beginPath(); ctx.moveTo(X2, Y2); ctx.lineTo(X2 + Math.max(8, tl * z), Y2 - 2 * z); ctx.stroke();
          flakes.push(X2, Y2, Math.max(2, (5 + h2 % 4) * z));
        }
      }
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      for (var fk = 0; fk < flakes.length; fk += 3) { ctx.moveTo(flakes[fk] + flakes[fk + 2], flakes[fk + 1]); ctx.arc(flakes[fk], flakes[fk + 1], flakes[fk + 2], 0, TAU); }
      ctx.fill();
      // snowflake emblem at the east (entry) edge + Old Man Winter blowing from the west edge
      if (o.w > 900) {
        var ex = v.sx(zl + 150), eyc = v.sy(U.clamp(o.y, Math.max(zb + 150, v.bottom + 200 / z), Math.min(zt - 150, v.top - 200 / z)));
        snowflakeEmblem(ctx, ex, eyc, Math.max(16, 70 * z), v.t);
      }
      at(ctx, v, zr - 60, o.y + o.h * 0.18, 1.25 + 0.04 * Math.sin(v.t * 5));
      blit(ctx, windFaceSprite());
    },
    lane: function (ctx, v, o, w) {
      // boost lane: a glowing golden ribbon through the gifts, chevrons flowing toward the prize
      var pts = o.pts, n = pts.length, fade = 1 - (o.done || 0);
      if (!pts || fade <= 0) return;
      var z = v.z, px = w.player.x, k;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      function path(from) {
        ctx.beginPath();
        ctx.moveTo(v.sx(pts[from][0]), v.sy(pts[from][1]));
        for (var q = from + 1; q < n; q++) ctx.lineTo(v.sx(pts[q][0]), v.sy(pts[q][1]));
      }
      var first = 0;
      while (first < n - 2 && pts[first + 1][0] < px) first++;
      ctx.globalAlpha = fade;
      ctx.strokeStyle = 'rgba(255,190,40,0.3)'; ctx.lineWidth = Math.max(14, 90 * z); path(first); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,214,90,0.7)'; ctx.lineWidth = Math.max(6, 30 * z); path(first); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,250,220,0.9)'; ctx.lineWidth = Math.max(2, 7 * z); path(first); ctx.stroke();
      // flowing chevrons
      var SP = 160, off = (v.t * 700) % SP;
      ctx.fillStyle = 'rgba(255,140,0,0.9)';
      for (k = first; k < n - 1; k++) {
        var ax = pts[k][0], ay = pts[k][1], bx = pts[k + 1][0], by = pts[k + 1][1], seg = Math.hypot(bx - ax, by - ay), ang = Math.atan2(-(by - ay), bx - ax);
        for (var d = off; d < seg; d += SP) {
          var cx = ax + (bx - ax) * d / seg, cy = ay + (by - ay) * d / seg;
          if (cx < px) continue;
          var s = Math.max(5, 26 * z);
          ctx.save(); ctx.translate(v.sx(cx), v.sy(cy)); ctx.rotate(ang);
          ctx.beginPath(); ctx.moveTo(s * 0.6, 0); ctx.lineTo(-s * 0.4, -s * 0.55); ctx.lineTo(-s * 0.1, 0); ctx.lineTo(-s * 0.4, s * 0.55); ctx.closePath(); ctx.fill();
          ctx.restore();
        }
      }
      // the prize: pulsing beacon rings + a light shaft
      var R = o.rocket;
      if (R && !R.used) {
        var P = lerpPos(R, v), X = v.sx(P[0]), Y = v.sy(P[1]), pr = Math.max(26, 120 * z);
        var sg = ctx.createLinearGradient(0, Y - pr * 4, 0, Y + pr);
        sg.addColorStop(0, 'rgba(255,230,140,0)'); sg.addColorStop(0.8, 'rgba(255,230,140,0.35)'); sg.addColorStop(1, 'rgba(255,230,140,0)');
        ctx.fillStyle = sg; ctx.fillRect(X - pr * 0.35, Y - pr * 4, pr * 0.7, pr * 5);
        glowDisc(ctx, X, Y, pr * 1.3, '255,214,90', 0.5);
        for (var rg = 0; rg < 2; rg++) {
          var ph = (v.t * 1.3 + rg * 0.5) % 1;
          ctx.strokeStyle = 'rgba(255,212,59,' + (0.9 * (1 - ph)) + ')'; ctx.lineWidth = Math.max(2, 8 * z);
          ctx.beginPath(); ctx.arc(X, Y, pr * (0.7 + ph * 0.9), 0, TAU); ctx.stroke();
        }
        var fs = Math.max(12, Math.round(34 * z));
        ctx.font = '900 ' + fs + 'px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = Math.max(2, fs * 0.18); ctx.strokeStyle = '#5c3b00'; ctx.fillStyle = '#ffe066';
        var label = R.variant === 'firework' ? 'FIREWORK!' : 'ROCKET!';
        ctx.strokeText(label, X, Y - pr * 1.35); ctx.fillText(label, X, Y - pr * 1.35);
        ctx.textBaseline = 'alphabetic';
      }
      ctx.globalAlpha = 1;
    },
    hole: function (ctx, v, o) {
      var z = v.z, cx = v.sx(o.x), cy = v.sy(0) + 6 * z, rx = o.w / 2 * z, ry = 32 * z;
      // cracked ice apron
      ctx.fillStyle = '#d3eaf8'; ctx.beginPath(); ctx.ellipse(cx, cy, rx * 1.22, ry * 1.45, 0, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#94c1de'; ctx.lineWidth = Math.max(1, 3 * z);
      ctx.beginPath();
      for (var k = 0; k < 8; k++) {
        var a = k / 8 * TAU + o.seed, ex = Math.cos(a), ey = Math.sin(a);
        ctx.moveTo(cx + ex * rx, cy + ey * ry); ctx.lineTo(cx + ex * rx * 1.4, cy + ey * ry * 1.7); ctx.lineTo(cx + ex * rx * 1.55 + 8 * z, cy + ey * ry * 1.9);
      }
      ctx.stroke();
      // dark water
      var g = ctx.createRadialGradient(cx, cy + ry * 0.2, 2, cx, cy, rx);
      g.addColorStop(0, '#04131f'); g.addColorStop(0.6, '#0c3048'); g.addColorStop(1, '#1d5a7a');
      ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU); ctx.fill();
      // glints + floating ice
      ctx.strokeStyle = 'rgba(160,220,255,0.5)'; ctx.lineWidth = Math.max(1, 2 * z);
      var sh = Math.sin(v.t * 2 + o.seed) * 0.2;
      ctx.beginPath(); ctx.ellipse(cx - rx * 0.2, cy + ry * 0.1, rx * 0.35, ry * 0.25, 0, Math.PI * (1.1 + sh), Math.PI * (1.6 + sh)); ctx.stroke();
      ctx.fillStyle = '#eaf6ff';
      ctx.beginPath(); ctx.moveTo(cx + rx * 0.35, cy - ry * 0.1); ctx.lineTo(cx + rx * 0.5, cy - ry * 0.2); ctx.lineTo(cx + rx * 0.58, cy + ry * 0.05); ctx.lineTo(cx + rx * 0.4, cy + ry * 0.15); ctx.fill();
      // snow lip
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(2, 9 * z);
      ctx.beginPath(); ctx.ellipse(cx, cy - 2 * z, rx, ry, 0, Math.PI, TAU); ctx.stroke();
      // warning sign
      var px = cx - rx - 46 * z, py = v.sy(0);
      ctx.fillStyle = '#5b3a1e'; ctx.fillRect(px - 3 * z, py - 120 * z, 6 * z, 120 * z);
      ctx.save(); ctx.translate(px, py - 128 * z); ctx.rotate(Math.PI / 4 + Math.sin(v.t * 2 + o.seed) * 0.04);
      ctx.fillStyle = '#ffb703'; ctx.strokeStyle = '#212529'; ctx.lineWidth = Math.max(1, 4 * z);
      ctx.fillRect(-26 * z, -26 * z, 52 * z, 52 * z); ctx.strokeRect(-26 * z, -26 * z, 52 * z, 52 * z);
      ctx.restore();
      ctx.fillStyle = '#212529'; ctx.font = 'bold ' + Math.max(8, Math.round(38 * z)) + 'px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('!', px, py - 126 * z);
      if (z > 0.38) {
        ctx.font = 'bold ' + Math.round(17 * z) + 'px system-ui, sans-serif';
        ctx.fillStyle = 'rgba(33,37,41,0.75)'; ctx.fillText('THIN ICE', px, py - 78 * z);
      }
      ctx.textBaseline = 'alphabetic';
      // landing-path warning: pulsing red rings + flashing THIN ICE! (stronger when the dog would land in it)
      var wn = o.warn || 0;
      if (wn > 0.01) {
        var pulse = 0.5 + 0.5 * Math.sin(v.t * (o.danger ? 16 : 10)), hot = o.danger ? 1 : 0.7;
        ctx.globalAlpha = wn;
        for (var ring = 0; ring < 2; ring++) {
          var ph = (v.t * 1.8 + ring * 0.5) % 1;
          ctx.strokeStyle = 'rgba(255,40,40,' + (hot * (1 - ph)) + ')'; ctx.lineWidth = Math.max(2, 7 * z);
          ctx.beginPath(); ctx.ellipse(cx, cy, rx * (1.1 + ph * 0.6), ry * (1.4 + ph * 1.2), 0, 0, TAU); ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(255,50,50,' + (0.55 + 0.45 * pulse) * hot + ')'; ctx.lineWidth = Math.max(3, 10 * z);
        ctx.beginPath(); ctx.ellipse(cx, cy, rx * 1.18, ry * 1.55, 0, 0, TAU); ctx.stroke();
        // bobbing chevrons pointing down at the hole + the label
        var fs = Math.max(14, Math.round(36 * z)), ly = cy - Math.max(54, 150 * z) - pulse * 8 * Math.max(0.5, z);
        ctx.fillStyle = 'rgba(255,60,60,' + (0.7 + 0.3 * pulse) + ')';
        var cw = Math.max(10, 26 * z);
        ctx.beginPath(); ctx.moveTo(cx - cw, ly + fs * 0.55); ctx.lineTo(cx + cw, ly + fs * 0.55); ctx.lineTo(cx, ly + fs * 0.55 + cw * 0.9); ctx.closePath(); ctx.fill();
        ctx.font = '900 ' + fs + 'px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        var lbl = o.danger ? 'THIN ICE!' : 'THIN ICE';
        ctx.lineWidth = Math.max(3, fs * 0.2); ctx.strokeStyle = '#ffffff'; ctx.strokeText(lbl, cx, ly);
        ctx.fillStyle = o.danger && pulse > 0.5 ? '#ff1f1f' : '#c92a2a'; ctx.fillText(lbl, cx, ly);
        ctx.textBaseline = 'alphabetic'; ctx.globalAlpha = 1;
      }
    },
    crater: function (ctx, v, o) {
      var z = v.z, cx = v.sx(o.x), cy = v.sy(0) + 4 * z, rx = o.w / 2 * z;
      // scorch
      var sg = ctx.createRadialGradient(cx, cy, rx * 0.4, cx, cy, rx * 1.9);
      sg.addColorStop(0, 'rgba(50,35,30,0.55)'); sg.addColorStop(1, 'rgba(50,35,30,0)');
      ctx.fillStyle = sg; ctx.beginPath(); ctx.ellipse(cx, cy, rx * 1.9, 70 * z, 0, 0, TAU); ctx.fill();
      // bowl
      ctx.fillStyle = '#2e2220'; ctx.beginPath(); ctx.ellipse(cx, cy, rx, 42 * z, 0, 0, TAU); ctx.fill();
      // glowing magma core, cooling over time
      var heat = Math.max(0, 1 - o.t / 9);
      if (heat > 0) {
        var mg = ctx.createRadialGradient(cx, cy + 4 * z, 2, cx, cy, rx * 0.75);
        mg.addColorStop(0, 'rgba(255,240,150,' + heat + ')'); mg.addColorStop(0.4, 'rgba(255,120,20,' + heat * 0.9 + ')'); mg.addColorStop(1, 'rgba(255,60,0,0)');
        ctx.fillStyle = mg; ctx.beginPath(); ctx.ellipse(cx, cy, rx * 0.75, 30 * z, 0, 0, TAU); ctx.fill();
      }
      // back rim
      ctx.strokeStyle = '#6d5850'; ctx.lineWidth = Math.max(2, 14 * z);
      ctx.beginPath(); ctx.ellipse(cx, cy - 4 * z, rx * 1.02, 40 * z, 0, Math.PI + 0.1, TAU - 0.1); ctx.stroke();
      // smoke wisps
      var sm = Math.max(0, 1 - o.t / 14);
      if (sm > 0) {
        for (var k = 0; k < 6; k++) {
          var ph = (o.t * 0.35 + k / 6) % 1;
          var wx = o.x + (k - 2.5) * o.w * 0.12 + Math.sin(ph * 5 + k) * 40, wy = 30 + ph * 700;
          ctx.fillStyle = 'rgba(90,80,80,' + (0.35 * sm * (1 - ph)) + ')';
          ctx.beginPath(); ctx.arc(v.sx(wx), v.sy(wy), (30 + ph * 90) * z, 0, TAU); ctx.fill();
        }
      }
    },
    ufo: function (ctx, v, o) {
      // tractor beam (behind the dog)
      var P = lerpPos(o, v);
      if (o.phase === 'tow') { P[0] = v.player.x + 30; P[1] = v.player.y + 280; }
      var near = o.phase === 'approach' && U.dist2(o.x, o.y, v.player.x, v.player.y) < 900 * 900;
      if (o.phase !== 'tow' && !(near && (v.t * 4) % 1 < 0.6)) return;
      at(ctx, v, P[0], P[1]);
      var len = o.phase === 'tow' ? 360 : 300;
      var bg = ctx.createLinearGradient(0, 20, 0, len);
      bg.addColorStop(0, 'rgba(160,255,185,0.6)'); bg.addColorStop(1, 'rgba(160,255,185,0.04)');
      ctx.fillStyle = bg;
      ctx.beginPath(); ctx.moveTo(-54, 24); ctx.lineTo(54, 24); ctx.lineTo(150, len); ctx.lineTo(-150, len); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(200,255,210,0.55)'; ctx.lineWidth = 3;
      for (var k = 0; k < 4; k++) {
        var f = ((v.t * 1.6 + k / 4) % 1), yy = len - f * (len - 30), hw = U.lerp(54, 150, (yy - 24) / (len - 24));
        ctx.beginPath(); ctx.ellipse(0, yy, hw, 10 + hw * 0.06, 0, 0, TAU); ctx.stroke();
      }
    }
  };

  // things strapped to the dog: rocket / firework bundle while boosting
  function drawAttached(ctx, v, w) {
    var p = w.player;
    if (!p.boost || (p.boost.kind !== 'rocket' && p.boost.kind !== 'firework') || DL.Game.state !== 'flight') return;
    ctx.save();
    at(ctx, v, v.player.x, v.player.y, 0.62 * (DL.Dogs.heroScale ? DL.Dogs.heroScale(v) : 1)); // grows with the hero at altitude
    ctx.rotate(-v.player.angle);
    ctx.translate(-22, -26);
    ctx.rotate(Math.PI / 2);
    var fwk = p.boost.kind === 'firework';
    if (fwk) ctx.translate(-40, 46); // ride high on the dog's back so the whole striped rocket reads
    var spr = rocketSprite(fwk ? 'firework' : 'rocket');
    // exhaust flame (behind the tube); fireworks burn with a sparkly white-pink-violet jet
    ctx.globalCompositeOperation = 'lighter';
    var f0 = fwk ? FW.tubeBot + 6 : 50, fl = 70 + Math.sin(v.t * 60) * 18;
    var g = ctx.createLinearGradient(0, f0, 0, f0 + fl * 2);
    if (fwk) { g.addColorStop(0, 'rgba(255,255,240,1)'); g.addColorStop(0.3, 'rgba(255,120,210,0.9)'); g.addColorStop(1, 'rgba(150,60,255,0)'); }
    else { g.addColorStop(0, 'rgba(255,250,200,1)'); g.addColorStop(0.3, 'rgba(255,170,60,0.9)'); g.addColorStop(1, 'rgba(255,60,0,0)'); }
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(-16, f0); ctx.quadraticCurveTo(0, f0 + fl * 2.4, 16, f0); ctx.closePath(); ctx.fill();
    if (fwk) {
      for (var sk = 0; sk < 6; sk++) {
        var sa = v.t * 23 + sk * 2.1;
        ctx.fillStyle = FIREWORK_COLS[sk % FIREWORK_COLS.length];
        star4(ctx, Math.sin(sa) * 22, f0 + 30 + ((v.t * 300 + sk * 37) % 120), 5 + 4 * Math.abs(Math.sin(sa * 1.7)));
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    blit(ctx, spr);
    ctx.restore();
  }

  function drawParts(ctx, v) {
    if (!parts.length) return;
    ctx.save();
    for (var i = 0; i < parts.length; i++) {
      var q = parts[i], k = q.life / q.max, X = v.sx(q.x), Y = v.sy(q.y), s = q.size * v.z;
      if (X < -300 || X > v.w + 300 || Y < -300 || Y > v.h + 300) continue;
      switch (q.kind) {
        case 'star':
          ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = k; ctx.fillStyle = q.color;
          ctx.save(); ctx.translate(X, Y); ctx.rotate(q.rot); star4(ctx, 0, 0, s * (0.6 + k * 0.6)); ctx.restore();
          break;
        case 'shell':
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = Math.min(1, k * 1.6); ctx.fillStyle = q.color;
          ctx.beginPath(); ctx.arc(X, Y, s * (0.5 + k * 0.5), 0, TAU); ctx.fill();
          ctx.globalAlpha = k * 0.35; ctx.strokeStyle = q.color; ctx.lineWidth = s * 0.6;
          ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X - q.vx * 0.05 * v.z, Y + q.vy * 0.05 * v.z); ctx.stroke();
          break;
        case 'flash': {
          ctx.globalCompositeOperation = 'lighter';
          var g = ctx.createRadialGradient(X, Y, 0, X, Y, s);
          g.addColorStop(0, 'rgba(255,255,255,' + (0.8 * k) + ')'); g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.globalAlpha = 1; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(X, Y, s, 0, TAU); ctx.fill();
          break;
        }
        case 'ring':
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = k; ctx.strokeStyle = q.color; ctx.lineWidth = Math.max(1, 6 * v.z * k);
          ctx.beginPath(); ctx.arc(X, Y, s * (1.3 - k * 0.8), 0, TAU); ctx.stroke();
          break;
        case 'leaf':
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = Math.min(1, k * 2); ctx.fillStyle = q.color;
          ctx.save(); ctx.translate(X, Y); ctx.rotate(q.rot); ctx.beginPath(); ctx.ellipse(0, 0, s, s * 0.45, 0, 0, TAU); ctx.fill(); ctx.restore();
          break;
        case 'feather':
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = Math.min(1, k * 2); ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#e0b84f'; ctx.lineWidth = 1;
          ctx.save(); ctx.translate(X, Y); ctx.rotate(Math.sin(q.rot) * 0.8); ctx.beginPath(); ctx.ellipse(0, 0, s, s * 0.32, 0, 0, TAU); ctx.fill(); ctx.stroke(); ctx.restore();
          break;
        case 'dirt':
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = Math.min(1, k * 2.5); ctx.fillStyle = q.color;
          ctx.save(); ctx.translate(X, Y); ctx.rotate(q.rot);
          ctx.beginPath(); ctx.moveTo(-s, -s * 0.3); ctx.lineTo(-s * 0.2, -s); ctx.lineTo(s * 0.9, -s * 0.5); ctx.lineTo(s, s * 0.4); ctx.lineTo(-s * 0.1, s); ctx.closePath(); ctx.fill();
          ctx.restore();
          break;
        case 'dust':
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 0.5 * k; ctx.fillStyle = 'rgb(' + q.color + ')';
          ctx.beginPath(); ctx.arc(X, Y, s * (1.6 - k * 0.8), 0, TAU); ctx.fill();
          break;
        case 'gift':
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
          ctx.save(); ctx.translate(X, Y); ctx.scale(v.z * 0.6, v.z * 0.6); ctx.rotate(q.rot); blit(ctx, presentSprite(q.ci || 0)); ctx.restore();
          break;
      }
    }
    ctx.restore();
  }
})();
