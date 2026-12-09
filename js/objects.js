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
 *   DL.Objects.extent(o)                    -> [left, right, bottom, top] world box of the object's art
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
  O.TYPES = ['present', 'rocket', 'wings', 'reindeer', 'trampoline', 'chinook', 'sleigh', 'storm', 'wind', 'hole', 'crater', 'ufo', 'helicopter', 'spaceRocket', 'ghostDog', 'truck', 'bear', 'satellite', 'hay', 'pine'];
  var nextId = 1;

  /* ------------------------------------------------------------ tuning */
  var T = (O.TUNE = {
    present: { stamina: 4, goldStamina: 18, goldCount: 5, vx: 10, fallDamp: 0.96, magnetR: 130, comboWindow: 1.4, comboBonus: 1 },
    rocket: { t: 1.2, ax: 1500, ay: 3000, minVy: 250 },
    // angel wings: low gravity + free flaps for t s, an instant forward kick and a steady forward push (ax);
    // pairs stack (DL.Game.addWings): two pairs push twice as hard
    wings: { t: 7, ax: 240, kick: 300 },
    reindeer: { vx: 650, vy: 1250, airVx: 520, airVy: 950 },
    // compact updraft pocket (storm-cloud sized): strong lift while inside, capped so it kicks you up, not to orbit
    chinook: { lift: 5200, maxVy: 2300, coldMelt: 2.5 },
    // easter egg: the ghost of an angel dog above the clouds (rolled once per run when the dog first climbs past
    // minY; `chance` of those runs). Touch = a heavenly push: spirit {t, ax, ay} + angel wings + full stamina.
    // rare Falkbuilt delivery truck on the highway, loaded with cladding panels + long horizontals sticking out the back
    // (late: a second, independent roll for a delivery deep in the mountains, so the surprises are spread over the run)
    truck: { chance: 0.22, km: [3, 60], maxY: 1900, vx: 400, late: { chance: 0.25, km: [90, 180] } },
    // rare Alberta grizzly (in a Stampede hat) on the snow: land on it and it kicks you toward space
    bear: { chance: 0.22, km: [8, 70], maxY: 1700, kickVy: 2200, kickVx: 350, launch: { t: 9, ax: 200, above: 2200 } },   // launch aims the climb at SPACE_Y + above
    // the bear's job in the Rockies: a bighorn ram (same kick + launch as the bear), its own roll
    ram: { chance: 0.3, km: [86, 200], maxY: 1700 },
    // per-biome content mix (DL.U.biome): multipliers on the storm / arctic-wind rolls (ground cell + sky cells
    // below space) and chances per ground cell of the biome's own set pieces (x perkScale for the perks): ranch hay
    // bales to bounce on, forest moose (instead of reindeer) and springy pine tops, mountain ridge
    // updrafts (a cool Chinook-style lift pocket)
    biome: {
      city: { storm: 0.8, wind: 0.7 },
      cop: { storm: 0.8, wind: 0.7 },
      ranch: { storm: 0.85, wind: 1.6, hay: 0.4 },
      forest: { storm: 1.0, wind: 0.9, moose: 1, pine: 0.34 },
      mountain: { storm: 1.25, wind: 1.15, ridge: 0.22 },
      // late biomes (pacing past Banff): Selkirks + interior valleys keep ridge lifts and moose, the coast is calmer
      valley: { storm: 1.1, wind: 1.0, moose: 1, pine: 0.25, ridge: 0.15 },
      rainforest: { storm: 1.15, wind: 0.6, pine: 0.4, ridge: 0.1 },
      ocean: { storm: 0.9, wind: 0.8, ridge: 0.2 }
    },
    hay: { vy: 1350, vx: 520, slideVy: 1050 },           // bounce off a hay bale stack (land on it or slide into it)
    pine: { vy: 1300, vx: 450 },                          // bounce off a springy pine's snow-pillow top
    moose: { vx: 480, vy: 1500 },                         // moose kick: higher, less forward than a reindeer
    ghostDog: { chance: 0.15, minY: 4300, maxY: CFG.SPACE_Y - 600, r: 150, magnetR: 420, spirit: { t: 3.0, ax: 2600, ay: 2300 }, wings: 7 },
    sleigh: { t: 2.6, vx: 2700, vy: 280, releaseVx: 200, releaseVy: 750, gifts: 3, stamina: 25 },
    storm: { vxMul: 0.62, vy: -250, stun: 0.7, cd: 2 },
    // satellites to dodge in space (chance per space cell). Hitting one = CLANK: vx *= vxMul, vy capped at
    // knockVy, a dizzy tumble (no flapping) and the satellite is knocked away. hitA/hitB: hit ellipse (along /
    // across its panels, incl. the dog). Passing within nearPad of it untouched = CLOSE CALL (+nearStamina).
    // warnT: s ahead a satellite on the dog's path gets a red warning ring.
    sat: { chance: 0.12, hitA: 215, hitB: 80,
           vxMul: 0.64, knockVy: -380, tumble: 0.8, spin: 8, cd: 1.2, nearPad: 170, nearStamina: 3, warnT: 1.6 },
    wind: { push: 260, coldRate: 1.2, freeze: 3.2 },
    // UFO: a rare easter egg in space. Every time the dog enters space (crosses SPACE_Y going up; re-armed once it
    // drops back below the helmet line, 0.84 * SPACE_Y) a seeded roll with `chance` decides whether a saucer swoops
    // in from off-screen ahead.
    ufo: { t: 4.5, vx: 4200, chance: 0.055 },
    // very rare stainless super-rocket cruising through space ('MARS EXPRESS'). Once per run, after minSpaceT s in
    // space (and a calm moment: ~75% of space runs qualify), a seeded roll with `chance` sends one in from off-screen
    // ahead (edge cue first), placed across the dog's path. Touch it = hitch a ride (tow kind 'spaceRocket'): big
    // forward/up boost, then release. ~1 in 40 space runs.
    // ang: cruise pitch (rad), speed: cruise speed as a fraction of the dog's vx (min minSpeed), len/rad: body size (u).
    spaceRocket: { chance: 0.032, minSpaceT: 0.6, ang: 0.45, speed: 0.5, minSpeed: 900, steer: 1.1, len: 1080, rad: 74, hitPad: 46, flame: 620,
                   ride: { t: 2.6, vx: 4700, vy: 1500, releaseVx: 300, releaseVy: 650 } },
    // boost lanes: around the cloud deck a line of gifts leads to a guaranteed rocket.
    // launch lane (only after a PERFECT jump) after launchKm if y >= launchMinY; then only while minY <= y <= maxY. gapKm: km between lanes (+growKm per lane);
    // climb: how fast (u/s at the dog's speed) the lane rises from its entry point, so you must flap along it to reach the prize.
    lane: { launchKm: 3, launchMinY: 1100, minY: 2700, maxY: 4800, minVy: -900, gapKm: [5, 7], growKm: 2.5, max: 3, n: 7, dx: 230, climb: 520, launchClimb: 560, riseMin: 30, riseMax: 95, magnetR: 150, rocketMagnetR: 220 },
    // spawn-rate multipliers. rocket: applied to every random rocket placement (+15% rockets per run).
    spawn: { rocket: 1.16 },
    // difficulty: perks (rockets, wings, sleighs, reindeer, trampolines, Chinooks, gift prizes) thin out with
    // distance. Spawn chance x max(min, 1 / (1 + km / halfKm)): 100 % at the start, 50 % at halfKm, floor min.
    // Plain gift lines thin out more gently (x scale^giftExp).
    difficulty: { halfKm: 80, min: 0.3, giftExp: 0.5 },
    // Falkbuilt heavy-lift helicopter (rare: `chance` per run, appears between km[0]..km[1] once the dog is below
    // maxY; gives up past deadlineKm). Touching it (body or skids) = a chopper ride (tow up and forward, released
    // with a kick). `off`: where it sits relative to the dog's predicted no-input path (u, its body centre).
    heli: { scale: 1.2, chance: 0.22, km: [4, 36], deadlineKm: 58, maxY: 2300, minY: 780, topY: 2300, vx: 260, off: [-40, 110],
            ride: { t: 2.6, vx: 2300, rise: 950, releaseVy: 650, releaseVx: 420 }, grabT: 0.45 },
    // hole warnings: holes in the landing path pulse once the dog is this low (and descending) or sliding
    holeWarn: { alt: 470, slideT: 1.3 },
    // mud patches: from fromKm on, a ground cell's hole is a
    // `hole {variant:'mud'}` with `chance` (own random stream, the layout is unchanged). Same rules as an ice hole:
    // land or slide in = stuck, the run ends (crash 'splat', cause 'mud'); HOP! over it.
    mud: { chance: 0.35, fromKm: 3 },
    // pacing past Banff: a guaranteed prize ring (8 gifts, one golden, around a rocket) at every signpost past
    // afterKm: its bottom gift on the dog's predicted path, the centre `lift` u above it, placed when the sign is
    // within `lead` u of the right screen edge
    signRing: { afterKm: 116, lead: 1400, r: 200, lift: 200, minY: 420 },
    // space levels. ORBIT: the Canadarm station, once per run, placed on the dog's path ahead the
    // first time it climbs past ORBIT_Y - `armAt`; the arm catches the dog within catchR, holds it holdT s (oxygen
    // refilled) and throws it forward. Above ORBIT: debris (small satellites, `debris` chance per cell). ALT_CAP: core.
    station: { armAt: 900, ahead: 1300, armY: 420, armL: 360, catchR: 330, holdT: 1.3, releaseVx: 1600, releaseVy: 300 },
    debris: { chance: 0.45, sc: 0.55 },
    // towns as arrival set pieces (fixed places, laid out by the ground cell that holds them; `clear` = the stretch
    // [x + clear[0], x + clear[1]] kept free of holes, trampolines and other ground pieces)
    towns: [
      { type: 'skijump', km: 23.4, name: 'COP', clear: [-1000, 1250] },
      { type: 'lake', km: 63.9, name: 'Ghost Lake', opts: { w: 3600 }, clear: [-2050, 2050] },
      { type: 'gondola', km: 115.7, name: 'Banff', clear: [-350, 3700] },
      { type: 'lake', km: 163.7, name: 'Lake Louise', opts: { w: 2600, variant: 'louise' }, clear: [-1550, 1550] },
      { type: 'icecastle', km: 163.7, name: 'Lake Louise', clear: [-500, 500] }
    ],
    // COP ski jump: the in-run runs from (x0, y0) down to the lip (x1, y1) relative to the object; land on it and
    // ride it down (accel up to maxV), the lip throws you off at (vx, vy)
    skijump: { x0: -720, x1: 80, y0: 600, y1: 150, accel: 1500, maxV: 2100, vx: 1700, vy: 1450 },
    // Ghost Lake / Lake Louise: sliding on the ice skates you up to maxV (accelerates by ax on top of cancelling
    // the slide friction)
    lake: { ax: 500, maxV: 1350 },
    // Banff gondola: cable from the base station to the summit station (len across, top high); touch a cabin to
    // ride it up at `speed`, let go at endS of the way up (just short of the summit station) with +releaseVx / +releaseVy
    gondola: { len: 3400, top: 1500, speed: 1100, grab: 110, endS: 0.9, releaseVx: 800, releaseVy: 700 },
    // Lake Louise ice castle: its roof (or sliding into its walls) bounces you, up to n times
    icecastle: { w: 760, h: 300, vy: 2000, vx: 1150, slideVy: 1500, n: 3 }
  });
  function RM() { return (T.spawn && T.spawn.rocket) || 1; }
  /** Perk spawn-chance multiplier at km (1 at the start, falling with distance: TUNE.difficulty). */
  function perkScale(km) {
    var D = T.difficulty;
    if (!D) return 1;
    return Math.max(D.min, 1 / (1 + Math.max(0, km) / D.halfKm));
  }
  O.perkScale = perkScale;

  O.reset = function (w) {
    w.objects = [];
    w.objSeq = 0;   // per-run spawn counter behind o.seed (nextId is page-global: same world.seed, same seeds)
    w.genChunk = 0;
    w.genCells = {};
    w.cold = 0;
    w.giftCombo = { n: 0, t: 0 };
    w.lanes = { n: 0, nextX: 0, hit: 0, armed: false };
    w.heli = null;
    w.srocket = null; w.ufoZ = null; w.ghost = null; w.truckZ = null; w.bearZ = null; w.satCd = 0;
    w.signRings = {}; w.stationZ = null;
    if (w.player) w.player.dirty = 0;
    parts.length = 0;
  };

  // seq: the world's spawn counter. o.seed drives gameplay (storm / sleigh / reindeer / satellite / heli drift),
  // so it must come from the run, not the page-global id, for a fixed world.seed to replay the same run
  function make(type, x, y, extra, seq) {
    var o = { id: nextId++, type: type, x: x, y: y, r: 50, w: 0, h: 0, t: 0, used: false, cd: 0, vx: 0, vy: 0, phase: 'idle', seed: (seq * 7919) % 1000 };
    if (extra) for (var k in extra) o[k] = extra[k];
    return o;
  }
  var DEFAULTS = {
    present: { r: 46 },
    rocket: { r: 52, variant: 'rocket' },
    wings: { r: 56 },
    reindeer: { r: 90, y: 0, variant: 'ground' },
    trampoline: { w: 300, y: 0 },
    chinook: { w: 600, h: 520 },
    sleigh: { r: 120, vx: 650 },
    storm: { r: 250 },
    wind: { w: 2200, h: 1400 },
    lane: { w: 2000, h: 800 },
    hole: { w: 240, y: 0 },
    crater: { w: 340, y: 0 },
    ufo: { r: 150 },
    helicopter: { r: 240, w: 640, h: 300, vx: 260, phase: 'fly' },
    spaceRocket: { r: 74, phase: 'cruise', ang: 0.45, vx: 900, vy: 430 },
    ghostDog: { r: 150, w: 360, h: 320, phase: 'drift', vx: 300, fade: 0 },
    truck: { w: 1000, h: 800, vx: 520, phase: 'drive' },
    bear: { r: 150, w: 300, h: 400, y: 0, phase: 'idle' },
    hay: { w: 240, h: 116, y: 0, n: 2 },
    pine: { w: 220, h: 560, y: 0, sway: 0 },
    skijump: { w: 2000, h: 600, y: 0 },
    lake: { w: 3600, h: 40, y: 0 },
    gondola: { w: 4200, h: 1700, y: 0 },
    icecastle: { w: 760, h: 300, y: 0, n: 0 },
    station: { w: 1300, h: 560, r: 300 },
    satellite: { r: 190, w: 460, h: 460, phase: 'orbit', ang: 0, spin: 0.3, v: 0 }
  };
  O.spawn = function (w, type, x, y, opts) {
    var d = DEFAULTS[type] || {};
    w.objSeq = (w.objSeq || 0) + 1;
    var o = make(type, x, 0, d, w.objSeq);
    o.y = y != null ? y : (d.y != null ? d.y : 0);
    if (opts) for (var k in opts) o[k] = opts[k];
    if (type === 'reindeer' && o.variant === 'flying' && (y == null || y < 200)) o.y = 900;
    if (type === 'rocket') o.variant = 'rocket'; // no firework pickups any more: a legacy {variant:'firework'} is a rocket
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
  function inTown(x, half) {
    var TW = T.towns || [];
    for (var i = 0; i < TW.length; i++) { var tx = U.fromKm(TW[i].km); if (x + half > tx + TW[i].clear[0] && x - half < tx + TW[i].clear[1]) return true; }
    return false;
  }
  O._inTown = inTown;
  Cell.prototype.freeGround = function (x, half) {
    if (inTown(x, half)) return false;   // towns: no holes / trampolines / props in the set piece's stretch
    var g = this.ground;
    for (var j = 0; j < g.length; j++) if (Math.abs(g[j][0] - x) < g[j][1] + half + 140) return false;
    // ground pieces from neighbouring cells reach across the cell edge (a gauntlet's outer hole up to x1 + 240,
    // edge-to-edge trampolines): check the holes / trampolines already in the world too, or a trampoline can
    // sit on a hole (groundContact then returns whichever comes first: SPLAT on a visible trampoline)
    var list = this.w.objects || [];
    for (var k = 0; k < list.length; k++) {
      var o = list[k];
      if ((o.type === 'hole' || o.type === 'trampoline') && Math.abs(o.x - x) < o.w / 2 + half + 140) return false;
    }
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

  // the LOGICAL view (DL.Game.simView: covers any screen shape), never the real camera: spawn decisions must not
  // depend on the window size, or the same seed would lay out a different world on a phone and on a monitor
  function viewRect(w, pad) { return DL.Game && DL.Game.simView ? DL.Game.simView(w, pad) : null; }

  // Ground cell: everything on the snow + the low sky (y < BAND).
  function genGround(w, i) {
    var r = cellRng(w, i, 0), x0 = i * CHUNK, x1 = x0 + CHUNK, km = U.toKm(x0);
    var c = new Cell(w, r, x0, x1, false);
    var TW = T.towns || [];
    for (var ti = 0; ti < TW.length; ti++) { var tx = U.fromKm(TW[ti].km); if (tx >= x0 && tx < x1) O.spawn(w, TW[ti].type, tx, 0, TW[ti].opts ? Object.assign({ town: TW[ti].name }, TW[ti].opts) : { town: TW[ti].name }); }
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
    var hole = null, BI = biomeMix(km);
    if (x0 > 4000 && r.chance(0.44 + Math.min(0.22, km / 300))) {
      var hx = r.range(x0 + 200, x1 - 200), hw = r.range(190, 330);
      if (c.freeGround(hx, hw / 2)) {
        var MU = T.mud, mudRoll = cellRng(w, i, 62).chance(MU.chance);
        hole = O.spawn(w, 'hole', hx, 0, km >= MU.fromKm && mudRoll ? { w: hw, variant: 'mud' } : { w: hw });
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
    var PK = perkScale(km), GK = Math.pow(PK, T.difficulty ? T.difficulty.giftExp : 1);
    if (r.chance(0.24 * PK)) { var tx = r.range(x0, x1); if (c.freeGround(tx, 210)) O.spawn(w, 'trampoline', tx, 0); }
    if (r.chance(0.30 * PK)) {
      var rx = r.range(x0, x1);
      // (in the foothill forest the ground kicker is a moose)
      if (c.freeGround(rx, 130)) {
        O.spawn(w, 'reindeer', rx, 0, BI.moose ? { variant: 'moose' } : null);
        if (r.chance(0.35)) c.gifts('rise', rx + 120, 420, 0.1, 4);
      }
      if (r.chance(0.25) && c.freeGround(rx + 330, 130)) O.spawn(w, 'reindeer', rx + 330, 0, BI.moose ? { seed: 3, variant: 'moose' } : { seed: 3 });
    }
    if (km > 4 && r.chance(0.16 * PK)) {
      // a pocket of warm Chinook air floating low in the sky; gifts ride up out of its top
      var chn = c.place('chinook', 520, 1700, 380);
      if (chn && r.chance(0.6)) c.gifts('rise', chn.x + 330, chn.y + 330, 0.2, 4);
    }

    // ---- low sky
    var arcs = r.int(1, 2);
    for (var k = 0; k < arcs; k++) { var ya = r.next() < 0.65 ? 200 : 1200, yb = r.next() < 0.65 ? 1300 : 2100; if (k === 0 || r.chance(GK)) c.randomGifts(ya, yb, 0.06); }
    // (the r.chance() calls that used to pick a firework variant are kept: same seed -> same world, same rocket count)
    if (r.chance(0.30 * RM() * PK)) { r.chance(0.4); c.place('rocket', 300, 2200, 120); }
    if (r.chance(0.08 * PK)) c.place('wings', 500, 2200, 120);
    if (r.chance(0.07 * PK)) c.place('sleigh', 1400, 2300, 260);
    if (km > 2 && r.chance(0.06 * PK)) c.place('reindeer', 700, 2000, 200, { variant: 'flying', vx: 260 });
    if (km > 3 && r.chance(0.18 * BI.storm)) c.place('storm', 1300, 2300, 330);
    if (km > 6 && r.chance(0.10 * BI.wind)) c.place('wind', 1000, 2200, 700);
    if (r.chance(0.07 * PK)) {
      // ring of gifts around a prize
      var ringX = r.range(x0 + 300, x1 - 300), ringY = r.range(700, 1900);
      if (c.freeAir(ringX, ringY, 260)) { c.gifts('ring', ringX, ringY, 0.25); var prize = r.chance(Math.min(0.85, 0.6 * RM())) ? 'rocket' : 'wings'; r.chance(0.5); O.spawn(w, prize, ringX, ringY); }
    }
    biomePieces(w, i, c, BI, PK);
  }

  // the biome's content mix (TUNE.biome[DL.U.biome(km)]), with defaults for any missing multiplier
  function biomeMix(km) {
    var B = (T.biome && T.biome[U.biome(km)]) || {};
    return { storm: B.storm != null ? B.storm : 1, wind: B.wind != null ? B.wind : 1, moose: !!B.moose, hay: B.hay || 0, pine: B.pine || 0, ridge: B.ridge || 0 };
  }
  // the biome's own set pieces, from their own random stream (the rest of the cell stays laid out as before)
  function biomePieces(w, i, c, BI, PK) {
    var r = cellRng(w, i, 61), x0 = i * CHUNK, x1 = x0 + CHUNK;
    if (BI.hay && r.chance(BI.hay * PK)) {
      var hx = r.range(x0 + 200, x1 - 200), n = r.chance(0.4) ? 3 : 2;
      if (c.freeGround(hx, 150)) O.spawn(w, 'hay', hx, 0, { n: n, h: n === 3 ? 214 : 116 });
    }
    if (BI.pine && r.chance(BI.pine * PK)) { var px = r.range(x0 + 200, x1 - 200); if (c.freeGround(px, 120)) O.spawn(w, 'pine', px, 0); }
    if (BI.ridge && r.chance(BI.ridge * PK)) {
      var rg = c.place('chinook', 600, 1900, 380, { variant: 'ridge' });
      if (rg && r.chance(0.5)) c.gifts('rise', rg.x + 330, rg.y + 330, 0.2, 4);
    }
  }

  // Sky cell (band b >= 1): y in [b*BAND, (b+1)*BAND).
  function genSky(w, i, b) {
    var r = cellRng(w, i, b), x0 = i * CHUNK, x1 = x0 + CHUNK, km = U.toKm(x0);
    var y0 = b * BAND, y1 = y0 + BAND;
    var c = new Cell(w, r, x0, x1, true);
    var lo = y0 + 150, hi = y1 - 150;
    var PK = perkScale(km), GK = Math.pow(PK, T.difficulty ? T.difficulty.giftExp : 1);
    if (y0 >= CFG.SPACE_Y) {
      // space: sparse, golden gifts, a rare rocket
      if (r.chance(0.4 * GK)) c.randomGifts(lo, hi, 0.35);
      if (r.chance(0.06 * RM() * PK)) c.place('rocket', lo, hi, 120);
      // space traffic to dodge (placed last: keeps the gifts/rockets of older seeds where they were)
      var SA = T.sat;
      if (r.chance(SA.chance)) c.place('satellite', lo, hi, 300, { vx: r.range(-260, 160), ang: r.range(0, TAU), spin: r.range(-0.5, 0.5), v: r.int(0, 1) });
      // space levels (own stream: the band above is laid out exactly as before)
      var rs = cellRng(w, i, 200 + b), cs = new Cell(w, rs, x0, x1, true);
      cs.air = c.air;
      if (y0 >= CFG.ORBIT_Y && rs.chance(T.debris.chance)) cs.place('satellite', lo, hi, 200, { debris: true, sc: T.debris.sc, vx: rs.range(-320, 120), ang: rs.range(0, TAU), spin: rs.range(-1.4, 1.4), v: rs.int(0, 1) });
      return;
    }
    var low = b === 1, BI = biomeMix(km);
    var arcs = r.chance((low ? 0.75 : 0.5) * GK) ? 1 : 0;
    for (var k = 0; k < arcs; k++) c.randomGifts(lo, hi, low ? 0.12 : 0.2);
    if (r.chance((low ? 0.18 : 0.10) * RM() * PK)) { r.chance(0.45); c.place('rocket', lo, hi, 120); }
    if (r.chance((low ? 0.07 : 0.05) * PK)) c.place('wings', lo, hi, 120);
    if (r.chance((low ? 0.12 : 0.06) * PK)) c.place('sleigh', lo, hi, 260);
    if (low && r.chance(0.05 * PK)) c.place('reindeer', lo, hi, 200, { variant: 'flying', vx: 260 });
    if (km > 3 && r.chance((low ? 0.38 : 0.36) * BI.storm)) c.place('storm', lo, hi, 330);
    if (km > 3 && r.chance(0.12 * BI.storm)) c.place('storm', lo, hi, 330);
    if (km > 6 && r.chance((low ? 0.2 : 0.26) * BI.wind)) c.place('wind', lo, hi, 700);
  }

  // debug / QA: generate one cell directly (b = 0 -> ground cell)
  O._genCell = function (w, i, b) { if (b) genSky(w, i, b); else genGround(w, i); };

  function generate(w) {
    var p = w.player;
    var sv = viewRect(w, 0), ahead = Math.max(p.x, sv ? (sv.l + sv.r) / 2 : 0) + AHEAD;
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
    signRingDirector(w, p);
    stationDirector(w, p);
  }

  /* ------------------------------------------------------------ the Canadarm station (once per run, at ORBIT) */
  function stationDirector(w, p) {
    var ST = T.station, z = w.stationZ || (w.stationZ = { done: false });
    if (z.done || p.tow || p.meteor || p.crashed || p.y < CFG.ORBIT_Y - ST.armAt || p.vy < -300) return;
    z.done = true;
    var view = viewRect(w, 0), x = Math.max(view ? view.r + ST.ahead : p.x + 3000, p.x + 2400);
    var y = predictPath(w, p, [x])[0];
    O.spawn(w, 'station', x, Math.max(CFG.SPACE_Y + 600, y) + ST.armY);
    E.emit('station', { phase: 'spot', x: x, y: y });
  }

  /* ------------------------------------------------------------ signpost prize rings (pacing past Banff) */
  // Every signpost past TUNE.signRing.afterKm gets a guaranteed ring of gifts around a prize (a rocket), placed just
  // beyond the right screen edge on the dog's predicted no-input path as the dog nears the town, so it is reachable.
  function signRingDirector(w, p) {
    var SR = T.signRing, posts = CFG.SIGNPOSTS, done = w.signRings || (w.signRings = {});
    if (!SR || p.tow || p.crashed) return;
    var view = viewRect(w, 0);
    for (var i = 0; i < posts.length; i++) {
      var sp = posts[i];
      if (sp.km <= SR.afterKm || done[sp.name]) continue;
      var sx = U.fromKm(sp.km), edge = view ? view.r : p.x + 2000;
      if (sx - SR.r - 120 > edge + SR.lead) continue;     // not near yet
      done[sp.name] = true;
      if (p.x > sx + 300) continue;                        // already past it (teleport / tow)
      // the bottom of the ring sits on the no-input path (free gifts), the rocket in its middle takes a flap
      var x = Math.max(sx, edge + SR.r + 220), y = Math.max(SR.minY, predictPath(w, p, [x])[0] + SR.lift);
      var c = new Cell(w, cellRng(w, 930 + i, 99), x - 400, x + 400, false);
      c.gifts('ring', x, y, 1);   // (goldChance 1: the third gift is golden)
      O.spawn(w, 'rocket', x, y, { townPrize: true });
      E.emit('signRing', { name: sp.name, x: x, y: y });
    }
  }

  /* ------------------------------------------------------------ helicopter */
  // Once per run (TUNE.heli.chance, decided from the seed) a Falkbuilt heavy-lift helicopter crosses the
  // low sky. It enters just off-screen ahead (right-edge cue first), placed so the dog's no-input path runs
  // through its body / skids (a chopper ride).
  function heliDirector(w, p) {
    var H = T.heli, hz = w.heli;
    if (!hz) {
      var r0 = cellRng(w, 911, 93);
      hz = w.heli = { armed: r0.chance(H.chance), x: U.fromKm(r0.range(H.km[0], H.km[1])), off: r0.range(H.off[0], H.off[1]), done: false };
    }
    if (!hz.armed || hz.done || p.x < hz.x) return;
    if (U.toKm(p.x) > H.deadlineKm) { hz.done = true; return; }
    if (p.tow || p.meteor || p.boost || p.crashed || p.onGround || p.vx < 600 || p.y > H.maxY || p.y < 120) return;
    var view = viewRect(w, 0);
    var x = Math.max(view ? view.r + 520 : p.x + 2500, p.x + 1600);
    var vh = Math.min(H.vx, p.vx * 0.3);
    var meet = x + vh * (x - p.x) / Math.max(300, p.vx - vh);
    var y0 = U.clamp(predictPath(w, p, [meet])[0] + hz.off, H.minY, H.topY), y = null, fallback = null;
    // keep clear of an active boost lane (its gifts / prize rocket + label) and of loose rockets/wings:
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
      // only loose pickups in the way at every height: lift/drop the off-screen ones clear of rotor and skids
      y = fallback;
      for (var j = 0; j < w.objects.length; j++) {
        var po = w.objects[j];
        if ((po.type !== 'rocket' && po.type !== 'wings') || po.used || po.lane || (view && po.x < view.r + 100)) continue;
        if (!heliLaneClash(x, y, vh, p, po.x - 90, po.x + 90, po.y - 90, po.y + 190)) continue;
        var up = y + 200 + 300, dn = y - 200 - 330;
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
  // has flown past it? Covers the rotor/body (+-380 x, +200 up, skids ~200 below).
  function heliLaneClash(hx, hy, vh, p, lx0, lx1, ly0, ly1) {
    var k = T.heli.scale / 1.2, pad = 140;
    if (hy + 200 * k + pad < ly0 || hy - 200 * k - pad > ly1) return false;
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
  // where the helicopter sits while the dog hangs from its front skid
  function heliTowPos(px, py) { var k = T.heli.scale; return [px - 80 * k, py + 105 * k + 20]; }
  // ...eased in from wherever the dog grabbed it
  function heliTowAt(o, px, py, t) {
    var P = heliTowPos(px, py), g = U.clamp(t / T.heli.grabT, 0, 1), k = 1 - g * g * (3 - 2 * g);
    return [P[0] + (o.gox || 0) * k, P[1] + (o.goy || 0) * k];
  }

  /* ------------------------------------------------------------ space super-rocket */
  // Very rare easter egg: a big stainless super-rocket ('MARS EXPRESS') cruising through space. Once per run, after
  // TUNE.spaceRocket.minSpaceT s in space, a seeded roll decides whether one comes. It enters from beyond the right
  // edge (edge cue first; emits spaceRocket {phase:'spot'}), climbing across the dog's no-input path. Touch = ride.
  function easterBusy(w, type) {
    var l = w.objects || [];
    for (var i = 0; i < l.length; i++) if (l[i].type === type && l[i].phase !== 'leave') return true;
    return false;
  }
  function spaceRocketBusy(w) { return easterBusy(w, 'spaceRocket'); }
  /* ------------------------------------------------------------ ghost angel dog (easter egg) */
  function ghostDogDirector(w, p, flying) {
    var GD = T.ghostDog, gz = w.ghost || (w.ghost = { roll: null, done: false });
    if (gz.done || !flying || p.crashed || p.tow || p.meteor || p.y < GD.minY || p.y > GD.maxY || p.vx < 500) return;
    if (gz.roll == null) gz.roll = cellRng(w, 914, 96).chance(GD.chance);
    if (!gz.roll) { gz.done = true; return; }
    if (easterBusy(w, 'ufo') || easterBusy(w, 'spaceRocket')) return;
    gz.done = true;
    gz.obj = spawnGhostAhead(w, p);
  }
  function spawnGhostAhead(w, p) {
    var view = viewRect(w, 0), x = Math.max(view ? view.r + 320 : p.x + 2200, p.x + 1500);
    var dogs = DL.Dogs && DL.Dogs.list ? DL.Dogs.list : [], others = dogs.filter(function (d) { return d.id !== w.dogId; });
    var pick = others.length ? others[(cellRng(w, 915, 97).range(0, others.length) | 0) % others.length].id : w.dogId;
    var o = O.spawn(w, 'ghostDog', x, p.y + 120, { phase: 'drift', dogId: pick, vx: Math.max(250, p.vx * 0.45) });
    E.emit('ghostDog', { phase: 'spot', x: o.x, y: o.y, obj: o });
    return o;
  }
  /* ------------------------------------------------------------ rare ground visitors: delivery truck, Alberta bear */
  // once per run each: rolled from the seed, placed at a random km in their window, spawned just beyond the right
  // screen edge while the dog is low enough to see the road / snow, never on top of a hole, trampoline or reindeer
  function groundClear(w, x, half) {
    var l = w.objects || [];
    for (var i = 0; i < l.length; i++) {
      var o = l[i];
      if ((o.type === 'hole' || o.type === 'crater' || o.type === 'trampoline' || o.type === 'reindeer' || o.type === 'bear' || o.type === 'hay' || o.type === 'pine') && o.y < 200 && Math.abs(o.x - x) < half + (o.w || 200) / 2) return false;
    }
    return true;
  }
  function visitorZone(w, key, salt, cfg) {
    var z = w[key];
    if (!z) { var r0 = cellRng(w, 916 + salt, 98 + salt); z = w[key] = { armed: r0.chance(cfg.chance), x: U.fromKm(r0.range(cfg.km[0], cfg.km[1])), done: false }; }
    return z;
  }
  function truckDirector(w, p, flying) {
    var TR = T.truck, z = visitorZone(w, 'truckZ', 0, TR);
    // the early delivery, then (own roll) a late one in the mountains
    if ((z.done || !z.armed) && TR.late) { var zl = visitorZone(w, 'truckLateZ', 3, TR.late); if (!zl.done) { z = zl; TR = { km: TR.late.km, maxY: TR.maxY, vx: TR.vx }; } }
    if (!z.armed || z.done || !flying || p.x < z.x || p.y > TR.maxY || p.crashed) return;
    if (U.toKm(p.x) > TR.km[1] + 20) { z.done = true; return; }
    var view = viewRect(w, 0);
    z.done = true;
    z.obj = O.spawn(w, 'truck', Math.max(view ? view.r + 700 : p.x + 2600, p.x + 1800), -110, { vx: TR.vx });
    E.emit('truck', { phase: 'spot', x: z.obj.x, y: 0, obj: z.obj });
  }
  function bearDirector(w, p, flying) {
    kickerDirector(w, p, flying, 'bearZ', 1, T.bear, null);
    kickerDirector(w, p, flying, 'ramZ', 2, T.ram, 'ram');   // the bear's job in the Rockies: a bighorn ram
  }
  function kickerDirector(w, p, flying, key, salt, B, variant) {
    if (!B) return;
    var z = visitorZone(w, key, salt, B);
    if (!z.armed || z.done || !flying || p.x < z.x || p.y > B.maxY || p.crashed || p.tow || p.meteor) return;
    if (U.toKm(p.x) > B.km[1] + 20) { z.done = true; return; }
    var view = viewRect(w, 0), x = Math.max(view ? view.r + 380 : p.x + 2300, p.x + 1500);
    for (var k = 0; k < 8 && !groundClear(w, x, 260); k++) x += 450;
    if (!groundClear(w, x, 260)) return; // try again next frame
    z.done = true;
    z.obj = O.spawn(w, 'bear', x, 0, variant ? { variant: variant } : null);
  }
  O.spawnTruck = function (w) { w = w || DL.Game.world; var p = w.player, view = viewRect(w, 0); return O.spawn(w, 'truck', Math.max(view ? view.r + 700 : p.x + 2600, p.x + 1800), -110, { vx: T.truck.vx }); };
  O.spawnBear = function (w, x, variant) { w = w || DL.Game.world; return O.spawn(w, 'bear', x != null ? x : w.player.x + 1200, 0, variant ? { variant: variant } : null); };
  O.spawnGhostDog = function (w) { w = w || DL.Game.world; (w.ghost || (w.ghost = {})).done = true; return spawnGhostAhead(w, w.player); };
  function spaceRocketDirector(w, p, flying) {
    var R = T.spaceRocket, sz = w.srocket || (w.srocket = { roll: null, done: false, obj: null });
    if (sz.done || !flying || p.crashed || p.tow || p.meteor || p.boost || p.vx < 700) return;
    if (p.y < CFG.SPACE_Y || (typeof p.spaceT === 'number' ? p.spaceT : 99) < R.minSpaceT) return;
    if (sz.roll == null) sz.roll = cellRng(w, 913, 95).chance(R.chance);
    if (!sz.roll) { sz.done = true; return; }
    // wait for a calm moment (not plunging out of space) so the meeting happens up here
    if (easterBusy(w, 'ufo') || p.vy < -450 || predictPath(w, p, [p.x + 3 * p.vx])[0] < CFG.SPACE_Y * 0.85) return;
    sz.done = true;
    sz.obj = spawnSpaceRocketAhead(w, p);
  }
  // geometry: o.ang = pitch (rad, from +x), body axis from the engines (-0.48 len) to the nose tip (+0.52 len)
  function srAxis(o) {
    var R = T.spaceRocket, c = Math.cos(o.ang), s = Math.sin(o.ang);
    return { c: c, s: s, tx: o.x - c * R.len * 0.48, ty: o.y - s * R.len * 0.48, nx: o.x + c * R.len * 0.52, ny: o.y + s * R.len * 0.52 };
  }
  function srTouch(o, x, y) {
    var R = T.spaceRocket, A = srAxis(o), dx = A.nx - A.tx, dy = A.ny - A.ty;
    var k = U.clamp(((x - A.tx) * dx + (y - A.ty) * dy) / (dx * dx + dy * dy), 0, 1);
    var ex = A.tx + dx * k - x, ey = A.ty + dy * k - y, rad = R.rad * (k > 0.78 ? 0.75 : 1) + R.hitPad;
    return ex * ex + ey * ey < rad * rad;
  }
  // rocket centre relative to the riding dog: the dog clings to the upper side, a little ahead of the middle
  function srRideOffset(a) {
    var R = T.spaceRocket, c = Math.cos(a), s = Math.sin(a), up = R.rad + 40, ahead = R.len * 0.12;
    return [s * up - c * ahead, -c * up - s * ahead];
  }
  function spawnSpaceRocketAhead(w, p, opts) {
    var R = T.spaceRocket, a = R.ang, view = viewRect(w, 0);
    var hv = Math.max(R.minSpeed, p.vx * R.speed), vy = hv * Math.tan(a);
    // whole thing (flame plume included) starts just beyond the right screen edge
    var back = Math.cos(a) * (R.len * 0.48 + R.flame) + 160;
    var x = Math.max(view ? view.r + back : p.x + 3200, p.x + 2000);
    var tm = (x - p.x) / Math.max(300, p.vx - hv);
    var ym = predictPath(w, p, [x + hv * tm])[0];
    var r = cellRng(w, 914, 96), y = ym - vy * tm + r.range(-140, 140);
    // ...but enter from the right edge within sight (it then steers onto the dog's path)
    if (view) y = U.clamp(y, p.y - (view.t - view.b) * 0.3, p.y + (view.t - view.b) * 0.25);
    var o = O.spawn(w, 'spaceRocket', x, y, { vx: hv, vy: vy, ang: a });
    if (opts) for (var k in opts) o[k] = opts[k];
    var e = O.extent(o); // plume included: nudge it fully past the right edge
    if (view && e[0] < view.r + 20) { o.x += view.r + 20 - e[0]; o.px = o.x; }
    return o;
  }
  /** debug / QA: send the super-rocket in now (ahead of the dog, edge cue first). */
  O.spawnSpaceRocket = function (w) { w = w || DL.Game.world; (w.srocket || (w.srocket = {})).done = true; return spawnSpaceRocketAhead(w, w.player); };

  /* ------------------------------------------------------------ boost lanes */
  // Lanes of glowing gifts that lead to a guaranteed rocket, so a skilled
  // flyer can push further on purpose. Lane 0 is a "launch lane" (offered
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
      var g = CFG.GRAVITY * DL.Game.gravityScale(y) * (p.wings > 0 ? 0.38 : 1) * (p.frozen > 0 ? 1.3 : 1) * dog.weight;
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
    // never put a lane under the Falkbuilt helicopter (rotor over the ROCKET! label): move it or wait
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
    if (!launch) r.chance(lz.n % 2 === 1 ? 0.6 : 0.35); // old firework roll, kept so lanes stay seed-identical
    var rocket = O.spawn(w, 'rocket', rx, ry, { lane: true });
    var gifts = [];
    for (k = 0; k < pts.length; k++) gifts.push(O.spawn(w, 'present', pts[k][0], pts[k][1], k === pts.length - 1 && r.chance(0.5) ? { lane: true, golden: true, r: 58 } : { lane: true }));
    pts.push([rx, ry]);
    O.spawn(w, 'lane', (x0 + rx) / 2, (y0 + y1) / 2, { w: rx - x0 + 400, h: y1 - y0 + 400, pts: pts, rocket: rocket, gifts: gifts, idx: lz.n });
    lz.n++;
    lz.nextX = rx + U.fromKm(r.range(L.gapKm[0], L.gapKm[1]) + L.growKm * (lz.n - 1));
    E.emit('boostLane', { x: x0, y: pts[0][1], rocketX: rx, rocketY: ry, kind: 'rocket', n: lz.n, launch: launch });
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
  var parts = [];
  function part(kind, x, y, vx, vy, life, size, color, opt) {
    if (parts.length > 500) return;
    var q = { kind: kind, x: x, y: y, vx: vx, vy: vy, life: life, max: life, size: size, color: color, g: 0, drag: 1.5, rot: rnd(0, TAU), spin: rnd(-6, 6) };
    if (opt) for (var k in opt) q[k] = opt[k];
    parts.push(q);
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
      if (q.ground && q.y <= 0) { q.y = 0; q.vx = q.vy = q.g = q.spin = 0; }   // mud clods settle on the snow
    }
  }

  /* ------------------------------------------------------------ satellites */
  function satCanHit(w, p, flying) {
    return flying && !p.crashed && !p.tow && !p.meteor && !p.spirit && !p.launch && !(w.satCd > 0);
  }
  // will the dog's straight-line path pass near (x, y) within the next warnT seconds?
  function satThreat(p, x, y, pad) {
    var t = (x - p.x) / Math.max(300, p.vx);
    if (t < -0.1 || t > T.sat.warnT) return false;
    t = Math.max(0, t);
    var g = CFG.GRAVITY * DL.Game.gravityScale(p.y) * (p.wings > 0 ? 0.38 : 1) * (p.frozen > 0 ? 1.3 : 1) * DL.Game.world.dog.stats.weight;
    return Math.abs(p.y + p.vy * t - 0.5 * g * t * t - y) < pad;
  }
  function satHit(w, p, o, kind) {
    var SA = T.sat;
    p.vx *= SA.vxMul; p.vy = Math.min(p.vy, SA.knockVy);
    p.tumble = Math.max(p.tumble || 0, SA.tumble); p.spin = (w.rng.next() < 0.5 ? -1 : 1) * SA.spin; // gameplay: seeded
    p.boost = null; p.slip = null;
    w.satCd = SA.cd;
    w.stats.satHits = (w.stats.satHits || 0) + 1;
    E.emit('sat', { phase: 'hit', kind: kind, x: p.x, y: p.y, obj: o });
  }
  function satNear(w, p, o, kind) {
    p.stamina = Math.min(CFG.STAMINA_MAX * w.dog.stats.stamina, p.stamina + T.sat.nearStamina);
    E.emit('sat', { phase: 'near', kind: kind, x: p.x, y: p.y, obj: o });
  }
  function satSpot(w, o, flying) {
    if (!flying || w.flags.satSpotted) return;
    var v = viewRect(w, 0), e = O.extent(o);
    if (v && e[0] < v.r - 150 && e[1] > v.l && e[2] < v.t && e[3] > v.b) {
      w.flags.satSpotted = true;
      E.emit('sat', { phase: 'spot', kind: o.type, x: o.x, y: o.y, obj: o });
    }
  }
  function updateSatellite(w, p, o, dt, flying) {
    var SA = T.sat;
    o.ang += o.spin * dt;
    if (o.phase === 'knocked') { o.x += o.vx * dt; o.y += o.vy * dt; return o.t > 6; }
    o.x += o.vx * dt; o.y += Math.sin(o.t * 0.5 + o.seed) * 14 * dt;
    satSpot(w, o, flying);
    o.warn = U.approach(o.warn || 0, flying && satThreat(p, o.x, o.y, 260) ? 1 : 0, 4, dt);
    if (!flying || p.crashed) return false;
    var dx = p.x - o.x, dy = p.y - o.y, c = Math.cos(o.ang), s = Math.sin(o.ang);
    var lx = dx * c + dy * s, ly = -dx * s + dy * c, hA = SA.hitA * (o.sc || 1), hB = SA.hitB * (o.sc || 1);
    var e = Math.sqrt((lx / hA) * (lx / hA) + (ly / hB) * (ly / hB));
    if (e < 1) {
      if (satCanHit(w, p, flying)) {
        o.phase = 'knocked'; o.t = 0; o.hit = true; o.warn = 0;
        o.vx = p.vx * 0.45 + 300; o.vy = (dy > 0 ? -1 : 1) * w.rng.range(250, 450); o.spin = (lx > 0 ? -1 : 1) * w.rng.range(4, 7);
        satHit(w, p, o, o.debris ? 'debris' : 'satellite');
        return false;
      }
      // flew straight through it while immune (towed, launched, hit grace): not a CLOSE CALL
      o.through = true;
    }
    // distance outside the hitbox, roughly in world units across the thin side
    var gap = (e - 1) * hB * 1.6;
    o.gap = Math.min(o.gap == null ? 1e9 : o.gap, gap);
    if (!o.passed && dx > hA + 60) {
      o.passed = true;
      if (!o.hit && !o.through && o.gap < SA.nearPad) satNear(w, p, o, o.debris ? 'debris' : 'satellite');
    }
    return false;
  }
  /* ------------------------------------------------------------ update */
  O.update = function (dt, w) {
    if (!w.objects) O.reset(w);
    var p = w.player, dog = w.dog.stats;
    var flying = DL.Game.state === 'flight' && !p.doomed; // a dog falling off the roof after a missed jump can't grab anything
    generate(w);

    // UFO: rare easter egg, rolled (seeded, TUNE.ufo.chance) every time the dog enters space; the helmet line
    // (0.84 * SPACE_Y) re-arms it, so bobbing around SPACE_Y doesn't re-roll. A won roll waits for a free moment
    // (no tow, no super-rocket or UFO already about) while the dog is still up there.
    var uz = w.ufoZ || (w.ufoZ = { armed: true, n: 0, pending: false });
    if (p.y < CFG.SPACE_Y * 0.84) { uz.armed = true; uz.pending = false; }
    if (flying && uz.armed && p.y >= CFG.SPACE_Y) {
      uz.armed = false;
      uz.pending = cellRng(w, 912, 94 + uz.n++).chance(T.ufo.chance);
    }
    if (uz.pending && flying && !p.tow && !p.crashed && !spaceRocketBusy(w) && !easterBusy(w, 'ufo')) {
      uz.pending = false;
      // swoop in from just beyond the right screen edge (never pops into view)
      var uv = viewRect(w, 0);
      O.spawn(w, 'ufo', Math.max(uv ? uv.r + 330 : p.x + 2400, p.x + 1800), p.y + 700, { phase: 'approach', vx: p.vx * 0.6 });
    }
    spaceRocketDirector(w, p, flying);
    ghostDogDirector(w, p, flying);
    truckDirector(w, p, flying);
    bearDirector(w, p, flying);

    if (w.satCd > 0) w.satCd -= dt;
    var gc = w.giftCombo || (w.giftCombo = { n: 0, t: 0 });
    if (gc.t > 0) { gc.t -= dt; if (gc.t <= 0) gc.n = 0; }

    // hole warnings: where would the dog touch down from here?
    var hwX0 = 0, hwX1 = -1, hwLand = null;
    if (flying && !p.crashed && !p.tow) {
      if (p.onGround) { hwX0 = p.x - 40; hwX1 = p.x + p.vx * T.holeWarn.slideT; hwLand = null; }
      else if (p.y < T.holeWarn.alt && (p.vy < 0 || p.meteor)) {
        // same gravity as game.js stepFlight, ice block (x1.3) included, or a frozen dog lands short of the warned hole
        var gW = CFG.GRAVITY * DL.Game.gravityScale(p.y) * (p.wings > 0 ? 0.38 : 1) * (p.frozen > 0 ? 1.3 : 1) * dog.weight;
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
              if (o.golden) part('ring', o.x, o.y, p.vx * 0.6, p.vy * 0.6, 0.45, 150, '#ffd43b', { drag: 3 }); // plain gifts: FX draws a small ring behind the dog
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
          // not while towed: stepFlight skips p.boost during a tow, so the rocket was used up, drawn and heard
          // firing for the whole tow, and only pushed after release
          if (!o.used && flying && !p.meteor && !p.tow && touch(p, o, 55)) {
            o.used = true;
            if (o.lane && w.lanes) w.lanes.hit++;
            var R = T.rocket;
            DL.Game.addBoost('rocket', R.t, R.ax, R.ay);   // stacks: a second rocket while one burns adds its thrust
            p.vy = Math.max(p.vy, R.minVy);
            p.onGround = false;
            if (p.frozen > 0) DL.Game.thaw(true);
            w.stats.boosts++;
            pickup(w, o, { kind: p.boost.kind, stack: p.boost.n });
            list.splice(i, 1);
          }
          break;
        case 'wings':
          if (!o.used && flying && !p.meteor && touch(p, o, 55)) {
            o.used = true;
            var wn = DL.Game.addWings(T.wings.t, T.wings.kick);
            if (p.frozen > 0) DL.Game.thaw(false);
            pickup(w, o, { stack: wn });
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
            var RK = o.variant === 'moose' ? T.moose : T.reindeer;   // a foothill moose kicks higher, less forward
            o.used = true; o.phase = 'kick'; o.t = 0;
            p.vx += RK.vx; p.vy = Math.max(p.vy, 0) + RK.vy;
            p.onGround = false;
            if (p.frozen > 0) p.frozen = Math.max(0.01, p.frozen - 1.5);
            E.emit('kick', { x: p.x, y: p.y });
            pickup(w, o, { kind: o.variant === 'moose' ? 'moose' : 'ground' });
          }
          break;
        case 'trampoline':
          if (o.phase === 'boing' && o.t > 0.9) o.phase = 'idle';
          o.near = flying && o.x - p.x < 1400 && o.x - p.x > -200 && p.y < 1500;
          break;
        case 'chinook':
          var cdx = (p.x - o.x) / (o.w / 2), cdy = (p.y - o.y) / (o.h / 2);
          if (flying && !p.meteor && !p.tow && cdx * cdx + cdy * cdy < 1) {
            inUpdraft = true;
            if (p.vy < T.chinook.maxVy) p.vy = Math.min(T.chinook.maxVy, p.vy + T.chinook.lift * (p.frozen > 0 ? 0.6 : 1) * dt);
            p.fallT = 0;
            p.cold = Math.max(0, p.cold - dt * T.chinook.coldMelt);
            if (Math.random() < dt * 30) part('leaf', p.x + rnd(-120, 120), p.y - rnd(80, 200), rnd(-60, 60), rnd(500, 800), rnd(0.6, 1), rnd(6, 10), Math.random() < 0.5 ? '#ffb86b' : '#ffe08a', { drag: 1 });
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
            p.onGround = false;
            if (p.frozen > 0) DL.Game.thaw(false);
            E.emit('tow', { kind: 'sleigh', phase: 'start', x: p.x, y: p.y });
            pickup(w, o);
          }
          break;
        case 'satellite':
          if (updateSatellite(w, p, o, dt, flying)) { list.splice(i, 1); continue; }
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
            var tp = heliTowAt(o, p.x, p.y, o.t); o.x = tp[0]; o.y = tp[1];
            if (!p.tow || p.tow.obj !== o) { o.phase = 'leave'; o.t = 0; o.vx = Math.max(900, p.vx * 0.8); }
          } else if (o.phase === 'leave') {
            o.x += o.vx * dt; o.y += 420 * dt;
            if (o.t > 6) { list.splice(i, 1); break; }
          }
          if (flying && !p.meteor && !p.tow && !p.crashed && o.phase === 'fly' && !o.used) {
            var hk = H.scale, hx = (p.x - (o.x + 50 * hk)) / (230 * hk), hy = (p.y - (o.y - 30 * hk)) / (105 * hk);
            if (hx * hx + hy * hy < 1) {
              // grab on anywhere (skids or body): a chopper ride up and forward
              var HR = H.ride, tp0 = heliTowPos(p.x, p.y);
              o.used = true; o.phase = 'tow'; o.t = 0; o.gox = o.x - tp0[0]; o.goy = o.y - tp0[1];
              p.tow = { kind: 'heli', t: HR.t, vx: Math.max(p.vx, HR.vx), vy: 0, ty: p.y + HR.rise, releaseVy: HR.releaseVy, releaseVx: HR.releaseVx, obj: o };
              p.onGround = false; p.fallT = 0;
              if (p.frozen > 0) DL.Game.thaw(false);
              E.emit('tow', { kind: 'heli', phase: 'start', x: p.x, y: p.y });
              E.emit('heliRide', { x: p.x, y: p.y, obj: o });
            }
          }
          break;
        }
        case 'truck': {
          o.x += o.vx * dt;
          if (o.x > p.x + AHEAD * 1.5) { list.splice(i, 1); break; } // a slow dog never caught up: drive off
          var tv = !o.honked && flying ? viewRect(w, 0) : null; // honk once the whole cab is on screen
          if (tv && o.x + 360 < tv.r - 80) { o.honked = true; E.emit('truck', { phase: 'honk', x: o.x, y: 0, obj: o }); }
          if (Math.random() < dt * 10) part('dust', o.x - 520 + rnd(-20, 20), -100, -o.vx * 0.2, rnd(20, 60), 0.8, rnd(18, 30), '235,240,248', { drag: 1.5 });
          break;
        }
        case 'bear': {
          var BR = T.bear;
          if (o.phase === 'kick') { if (o.t > 1.4) o.phase = 'done'; }
          else if (!o.used) o.phase = flying && o.x - p.x < 1100 && p.x < o.x + 200 && p.y < 1300 ? 'ready' : 'idle';
          // land on it (coming down onto it, or sliding into it) = KICKED toward space
          if (!o.used && flying && !p.meteor && !p.tow && p.x > o.x - 170 && p.x < o.x + 140 && p.y < 360 && p.vy < 80) {
            o.used = true; o.phase = 'kick'; o.t = 0;
            p.vy = Math.max(p.vy, 0) + BR.kickVy; p.vx += BR.kickVx;
            p.launch = { t: BR.launch.t, ax: BR.launch.ax, ty: CFG.SPACE_Y + BR.launch.above };
            p.onGround = false; p.fallT = 0;
            if (p.frozen > 0) DL.Game.thaw(false);
            for (var bk = 0; bk < 18; bk++) part('dust', o.x + rnd(-120, 120), rnd(5, 40), rnd(-200, 200), rnd(80, 300), rnd(0.7, 1.2), rnd(30, 60), '240,244,250', { drag: 1.4 });
            if (DL.FX) DL.FX.shake(0.5);
            E.emit('bearKick', { x: p.x, y: p.y, obj: o, kind: o.variant === 'ram' ? 'ram' : 'bear' });
          }
          break;
        }
        case 'hay': {
          // land on the bales (or slide into them): a soft BOING up and on
          if (o.phase === 'boing' && o.t > 0.6) o.phase = 'done';
          if (!o.used && flying && !p.meteor && !p.tow && Math.abs(p.x - o.x) < o.w / 2 + 20 && p.y < o.h + 10 && (p.vy < 0 || p.onGround)) {
            var HY = T.hay, himp = Math.max(0, -p.vy);
            o.used = true; o.phase = 'boing'; o.t = 0;
            p.vy = (p.onGround ? HY.slideVy : Math.max(HY.vy, himp * 0.7)) * dog.bounce;
            p.vx = Math.max(p.vx, HY.vx); p.onGround = false; p.squash = 0.8;
            w.stats.bounces++;
            for (var hs = 0; hs < 14; hs++) part('straw', o.x + rnd(-110, 110), o.h * rnd(0.4, 1), rnd(-260, 260), rnd(150, 520), rnd(0.6, 1.1), rnd(10, 18), Math.random() < 0.5 ? '#e8c56a' : '#c99a3e', { g: 700, drag: 1.2 });
            E.emit('propBounce', { kind: 'hay', x: p.x, y: p.y, obj: o });
          }
          break;
        }
        case 'pine': {
          // a springy spruce: coming down onto its snow-pillow top bounces you up (the trunk below is just scenery)
          o.sway *= Math.exp(-2.5 * dt);
          if (!o.used && flying && !p.meteor && !p.tow && p.vy < 0 && Math.abs(p.x - o.x) < 100 && p.y < o.h + 30 && p.y > o.h - 170) {
            var PN = T.pine;
            o.used = true; o.t = 0; o.sway = 1;
            p.vy = Math.max(PN.vy, -p.vy * 0.55) * dog.bounce; p.vx = Math.max(p.vx, PN.vx); p.squash = 0.6;
            w.stats.bounces++;
            for (var ps = 0; ps < 16; ps++) part('snow', o.x + rnd(-80, 80), o.h + rnd(-60, 20), rnd(-300, 300), rnd(-80, 360), rnd(0.6, 1.2), rnd(8, 16), '#ffffff', { g: 600, drag: 1.4 });
            E.emit('propBounce', { kind: 'pine', x: p.x, y: p.y, obj: o });
          }
          break;
        }
        case 'station': {
          // the Canadarm catches the dog (within catchR of the arm's reach below the station), refills its air and
          // throws it forward
          var ST = T.station;
          if (p.tow && p.tow.obj === o) { p.oxygen = 1; break; }
          if (!o.used && flying && !p.meteor && !p.tow && Math.abs(p.x - (o.x - 200)) < ST.catchR && Math.abs(p.y - (o.y - ST.armY)) < ST.catchR) {
            o.used = true;
            p.boost = null; p.slip = null; p.launch = null; p.tumble = 0;
            p.oxygen = 1;
            if (p.blackout) { p.blackout = false; E.emit('oxygen', { phase: 'wake', x: p.x, y: p.y }); }
            if (p.frozen > 0) DL.Game.thaw(true);
            p.tow = { kind: 'canadarm', t: ST.holdT, vx: Math.max(500, p.vx * 0.6), vy: 0, ty: o.y - ST.armY, releaseVx: ST.releaseVx, releaseVy: ST.releaseVy, obj: o };
            E.emit('tow', { kind: 'canadarm', phase: 'start', x: p.x, y: p.y });
            E.emit('station', { phase: 'catch', x: p.x, y: p.y, obj: o });
          }
          break;
        }
        case 'skijump': {
          // COP ski jump: land on the in-run, ride it down, the lip throws you off
          var SJ = T.skijump, sjx = p.x - o.x;
          if (o.ride) {
            if (!flying || p.crashed || p.tow) { o.ride = false; break; }
            var sl = (SJ.y0 - SJ.y1) / (SJ.x1 - SJ.x0);
            var sv = Math.min(SJ.maxV, Math.max(p.vx, 900) + SJ.accel * dt);
            p.vx = sv; p.vy = -sl * sv; p.y = U.lerp(SJ.y0, SJ.y1, U.clamp((sjx - SJ.x0) / (SJ.x1 - SJ.x0), 0, 1)); p.fallT = 0; p.onGround = false;
            if (Math.random() < dt * 40) part('snow', p.x - 40, p.y - 10, rnd(-300, -80), rnd(40, 220), rnd(0.4, 0.8), rnd(8, 14), '#ffffff', { g: 500, drag: 1.4 });
            if (sjx >= SJ.x1) {
              o.ride = false; o.used = true;
              p.vx = Math.max(p.vx, SJ.vx); p.vy = SJ.vy * dog.bounce; p.squash = 0.7;
              for (var sj = 0; sj < 20; sj++) part('snow', p.x + rnd(-60, 60), p.y + rnd(-20, 20), rnd(-200, 300), rnd(-100, 400), rnd(0.6, 1.1), rnd(8, 16), '#ffffff', { g: 600, drag: 1.4 });
              E.emit('townHook', { kind: 'skijump', town: o.town, x: p.x, y: p.y, obj: o });
            }
          } else if (!o.used && flying && !p.meteor && !p.tow && !p.launch && sjx > SJ.x0 && sjx < SJ.x1 - 20) {
            var iy = U.lerp(SJ.y0, SJ.y1, (sjx - SJ.x0) / (SJ.x1 - SJ.x0));
            if (p.y <= iy + 14 && p.y > iy - 140 && p.vy <= 0) { o.ride = true; p.y = iy; if (p.frozen > 0) DL.Game.thaw(true); E.emit('townHook', { kind: 'skijumpIn', town: o.town, x: p.x, y: p.y, obj: o }); }
          }
          break;
        }
        case 'lake': {
          // frozen lake: sliding on it skates you up to TUNE.lake.maxV (no holes in it: TUNE.towns clear)
          if (flying && p.onGround && !p.tow && Math.abs(p.x - o.x) < o.w / 2) {
            var LK = T.lake;
            p.vx += (p.vx < LK.maxV ? CFG.SLIDE_DECEL + LK.ax : CFG.SLIDE_DECEL) * dt;
            if (!o.hit) { o.hit = true; E.emit('townHook', { kind: 'skate', town: o.town, x: p.x, y: p.y, obj: o }); }
            if (Math.random() < dt * 25) part('snow', p.x - 50, 6, rnd(-260, -60), rnd(20, 120), rnd(0.3, 0.6), rnd(6, 10), '#e7f5ff', { g: 400, drag: 1.6 });
          }
          break;
        }
        case 'gondola': {
          // Banff gondola: touch a cabin on the way up and ride it to the summit
          var GD = T.gondola, GC = gondCable(o);
          // one haul rope: the decorative cabins idle at a third of the ride speed and speed up to it once the dog
          // is aboard, so the dog's cabin keeps its place among them (no overtaking through the others)
          o.cabV = U.approach(o.cabV == null ? 0.35 : o.cabV, o.used ? 1 : 0.35, 8, dt);
          o.cabStep = GD.speed * o.cabV * dt / GC.L; o.cab = ((o.cab || 0) + o.cabStep) % 1;
          if (o.hideK != null) o.hideT = (o.hideT || 0) + dt;
          if (p.tow && p.tow.obj === o) {
            o.rideStep = Math.min(1 - o.rideS, GD.speed * dt / GC.L); o.rideS += o.rideStep;
            var gx = o.x + GC.ax + GC.c * GC.L * o.rideS, gy = GC.ay + GC.s * GC.L * o.rideS - 110;
            p.vx = GD.speed * GC.c + (gx - p.x) * 9; p.vy = GD.speed * GC.s + (gy - p.y) * 9; p.fallT = 0;
          } else if (o.used && o.rideS < 1) {
            o.rideStep = Math.min(1 - o.rideS, GD.speed * dt / GC.L); o.rideS += o.rideStep;   // the empty cabin rolls on into the summit station
          } else if (!o.used && flying && !p.meteor && !p.tow && !p.launch) {
            var gdx = p.x - (o.x + GC.ax), gdy = p.y - (GC.ay - 110), along = gdx * GC.c + gdy * GC.s, perp = -gdx * GC.s + gdy * GC.c, gs = along / GC.L;
            if (gs > 0.03 && gs < 0.85 && Math.abs(perp) < GD.grab) {
              o.used = true; o.rideS = gs;
              // the decorative cabin closest to the grab point is the one the dog took: it fades out
              // (at once if it is right where the dog's cabin appears); one just ahead would be caught up while the
              // rope speeds up
              for (var gk2 = 0; gk2 < 3; gk2++) {
                var gd2 = ((o.cab + gk2 / 3) % 1) - gs;
                if (gd2 > -0.07 && gd2 < 0.1) { o.hideK = gk2; o.hideT = Math.abs(gd2) < 0.07 ? 1 : 0; }
              }
              if (p.frozen > 0) DL.Game.thaw(true);
              p.boost = null; p.slip = null; p.onGround = false;
              // let go just short of the summit station (TUNE.gondola.endS), so the dog is thrown clear of it
              p.tow = { kind: 'gondola', t: Math.max(0.1, GD.endS - gs) * GC.L / GD.speed, vx: GD.speed * GC.c, vy: GD.speed * GC.s, releaseVx: GD.releaseVx, releaseVy: GD.releaseVy, obj: o };
              E.emit('tow', { kind: 'gondola', phase: 'start', x: p.x, y: p.y });
              E.emit('townHook', { kind: 'gondola', town: o.town, x: p.x, y: p.y, obj: o });
            }
          }
          break;
        }
        case 'icecastle': {
          // Lake Louise ice castle: a bouncy roof (or slide into its walls), up to TUNE.icecastle.n times
          var IC = T.icecastle;
          if (o.phase === 'boing' && o.t > 0.6) o.phase = 'done';
          if (o.cd > 0) o.cd -= dt;
          if (flying && !p.meteor && !p.tow && (o.n || 0) < IC.n && !(o.cd > 0) && Math.abs(p.x - o.x) < o.w / 2 + 20 &&
            ((p.vy < 0 && p.y < o.h + 20 && p.y > o.h - 220) || (p.onGround && p.y < o.h))) {
            var cimp = Math.max(0, -p.vy);
            o.n = (o.n || 0) + 1; o.cd = 0.5; o.phase = 'boing'; o.t = 0;
            p.vy = (p.onGround ? IC.slideVy : Math.max(IC.vy, cimp * 0.8)) * dog.bounce;
            p.vx = Math.max(p.vx, IC.vx); p.onGround = false; p.squash = 0.8;
            if (p.frozen > 0) DL.Game.thaw(true);
            w.stats.bounces++;
            for (var ic = 0; ic < 18; ic++) part('snow', o.x + rnd(-200, 200), o.h + rnd(-40, 40), rnd(-300, 300), rnd(100, 500), rnd(0.6, 1.2), rnd(8, 16), Math.random() < 0.5 ? '#ffffff' : '#a5d8ff', { g: 600, drag: 1.3 });
            E.emit('townHook', { kind: 'castle', town: o.town, n: o.n, x: p.x, y: p.y, obj: o });
          }
          break;
        }
        case 'ghostDog': {
          var GD = T.ghostDog;
          if (o.phase === 'drift') {
            o.fade = Math.min(1, o.fade + dt * 1.5);
            o.x += o.vx * dt;
            // drifts toward the dog's flight path once it gets close, so the meeting can happen
            var gdx = o.x - p.x;
            if (flying && gdx > -200 && gdx < 3200) o.y = U.approach(o.y, p.y + 40, gdx < 900 ? 1.8 : 0.7, dt);
            if (flying && !p.crashed && !p.tow && !p.meteor) {
              var gd2 = U.dist2(p.x, p.y, o.x, o.y);
              if (gd2 < GD.magnetR * GD.magnetR) { var gk = Math.min(1, dt * 5); o.x += (p.x - o.x) * gk * 0.5; o.y += (p.y - o.y) * gk; }
              if (gd2 < GD.r * GD.r) {
                o.phase = 'bless'; o.t = 0; o.used = true;
                p.spirit = { t: GD.spirit.t, ax: GD.spirit.ax, ay: GD.spirit.ay };
                DL.Game.addWings(GD.wings, 0);
                p.stamina = CFG.STAMINA_MAX * dog.stamina;
                p.fallT = 0;
                if (p.frozen > 0) DL.Game.thaw(false);
                E.emit('ghostDog', { phase: 'bless', x: p.x, y: p.y, obj: o });
              }
            }
            if (gdx < -1600 || o.t > 40) { o.phase = 'leave'; o.t = 0; }
          } else {
            // blessed (rises up with the dog, then dissolves) or missed (fades away)
            if (o.phase === 'bless') { o.x = U.approach(o.x, p.x - 160, 4, dt); o.y = U.approach(o.y, p.y + 260 + o.t * 120, 4, dt); }
            else o.x += o.vx * dt;
            o.fade = Math.max(0, o.fade - dt * (o.phase === 'bless' ? 0.55 : 0.8));
            if (Math.random() < dt * 24) part('star', o.x + rnd(-120, 120), o.y + rnd(-90, 90), rnd(-60, 60), rnd(40, 160), 0.9, rnd(5, 9), '#fff3bf', { drag: 1 });
            if (o.fade <= 0) { list.splice(i, 1); break; }
          }
          break;
        }
        case 'spaceRocket': {
          var SR = T.spaceRocket;
          if (!o.spotted && flying) { o.spotted = true; E.emit('spaceRocket', { phase: 'spot', x: o.x, y: o.y, obj: o }); }
          if (o.phase === 'cruise') {
            // gently steer the climb so the body crosses the dog's height when the dog catches up (cartoon autopilot)
            if (flying && !p.crashed && !p.tow && o.x > p.x + 150 && p.vx > o.vx + 150) {
              if ((o.steerT = (o.steerT || 0) - dt) <= 0) {
                // aim for where the dog's no-input arc will be when it catches up (re-planned 10x a second)
                o.steerT = 0.1;
                var tmr = U.clamp((o.x - p.x) / (p.vx - o.vx), 0.4, 6);
                o.wantVy = U.clamp((predictPath(w, p, [o.x + o.vx * tmr])[0] - o.y) / tmr, o.vx * 0.06, o.vx * 1.2); // always climbing
              }
              o.vy = U.approach(o.vy, o.wantVy, SR.steer, dt);
            }
            o.x += o.vx * dt; o.y += o.vy * dt;
            o.ang = U.approach(o.ang, Math.atan2(o.vy, o.vx), 1.5, dt);
            if (o.t > 30) { o.phase = 'leave'; o.t = 0; }
            if (flying && !p.meteor && !p.tow && !p.crashed && srTouch(o, p.x, p.y)) {
              // hitch a ride: NEXT STOP: MARS!
              var RR = SR.ride;
              o.phase = 'ride'; o.t = 0; o.used = true;
              p.tow = { kind: 'spaceRocket', t: RR.t, vx: Math.max(p.vx, RR.vx), vy: RR.vy, releaseVx: RR.releaseVx, releaseVy: RR.releaseVy, obj: o };
              p.onGround = false; p.fallT = 0; p.boost = null; p.wings = 0;
              if (p.frozen > 0) DL.Game.thaw(false);
              w.flags.spaceRocketUsed = true;
              o.grab = [o.x - p.x, o.y - p.y];
              o.offX = o.grab[0]; o.offY = o.grab[1];
              E.emit('spaceRocket', { phase: 'ride', x: p.x, y: p.y, obj: o });
            }
          } else if (o.phase === 'ride') {
            var held = flying && !p.crashed && p.tow && p.tow.obj === o;
            if (held) {
              o.ang = U.approach(o.ang, Math.atan2(p.vy, p.vx), 2.5, dt);
              var ro = srRideOffset(o.ang), kb = U.smoothstep(0, 0.4, o.t);
              o.offX = U.lerp(o.grab[0], ro[0], kb); o.offY = U.lerp(o.grab[1], ro[1], kb);
              o.x = p.x + o.offX; o.y = p.y + o.offY;
              o.vx = p.vx; o.vy = p.vy;
            }
            // let go just before the tow timer runs out (we release here, so no generic tow-end popup)
            if (!held || p.tow.t <= 0.02) {
              if (held) { p.vx += p.tow.releaseVx || 0; p.vy += p.tow.releaseVy || 0; p.tow = null; }
              o.phase = 'leave'; o.t = 0;
              if (flying && !p.crashed) E.emit('spaceRocket', { phase: 'release', x: p.x, y: p.y, obj: o });
            }
          } else if (o.phase === 'leave') {
            // full throttle: pitches up and powers away toward Mars
            var lsp = Math.hypot(o.vx, o.vy) + 2600 * dt;
            o.ang = U.approach(o.ang, 1.0, 0.9, dt);
            o.vx = Math.cos(o.ang) * lsp; o.vy = Math.sin(o.ang) * lsp;
            o.x += o.vx * dt; o.y += o.vy * dt;
            if (o.t > 6) { list.splice(i, 1); break; }
          }
          // a few sparks shed from the plume
          if (Math.random() < dt * (o.phase === 'cruise' ? 10 : 22)) {
            var SA = srAxis(o), fl = SR.flame * rnd(0.5, 1.05);
            part('star', SA.tx - SA.c * fl + rnd(-40, 40), SA.ty - SA.s * fl + rnd(-40, 40), o.vx * 0.35 + rnd(-90, 90), o.vy * 0.35 + rnd(-90, 90), rnd(0.35, 0.7), rnd(8, 14), Math.random() < 0.5 ? '#ffd8a8' : '#fff3bf', { drag: 2 });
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
    // hard altitude cap (CFG.ALT_CAP, just above MOON SHOT): the climb eases off over the last 1500 u and stops there
    var CAP = CFG.ALT_CAP;
    if (CAP && p.y > CAP - 1500 && p.vy > 0) p.vy = Math.min(p.vy, Math.max(0, CAP - p.y) * 2.2);
    if (CAP && p.y > CAP) { p.y = CAP; if (p.vy > 0) p.vy = 0; }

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

  // lay out the ground cells ahead right at run start (not on the first flight frame), so the tutorial gifts just
  // past the lip are already there during the gauge/ramp instead of popping into view at takeoff
  E.on('runStart', function () {
    var w = DL.Game.world;
    if (!w || !w.objects || w.noSpawn) return;
    while (w.genChunk * CHUNK < AHEAD) { genGround(w, w.genChunk); w.genChunk++; }
  });

  // boost lanes: tell the player what they just earned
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
    if (e.cause === 'mud') {
      // stuck in the mud: a muddy coat (dogs.js draws player.dirty) and clods flung out of the patch
      if (w.player) w.player.dirty = 1e9;
      for (var m = 0; m < 26; m++) part('dirt', e.x + rnd(-70, 70), rnd(0, 30), rnd(-520, 520) + (e.vx || 0) * 0.15, rnd(300, 900), rnd(0.9, 1.5), rnd(7, 15), m % 3 ? '#5a3d22' : '#8a6239', { g: 1600, drag: 0.5, ground: true });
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
  var GLOW_SPR = null, SNOW_DOT_SPR = null, XTAL_SPR = null;
  function glowSprite() {
    if (!GLOW_SPR) GLOW_SPR = sprite('glowWhite', 128, 128, 64, 64, function (x) {
      var g = x.createRadialGradient(0, 0, 0, 0, 0, 62);
      g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g; x.fillRect(-64, -64, 128, 128);
    }, 1);
    return GLOW_SPR;
  }
  function snowDotSprite() {
    if (!SNOW_DOT_SPR) SNOW_DOT_SPR = sprite('snowDot', 24, 24, 12, 12, function (x) {
      x.fillStyle = '#ffffff'; x.beginPath(); x.arc(0, 0, 10, 0, TAU); x.fill();
    }, 2);
    return SNOW_DOT_SPR;
  }
  function xtalSprite() {
    if (!XTAL_SPR) XTAL_SPR = sprite('windXtal', 64, 64, 32, 32, function (x) {
      x.strokeStyle = 'rgba(240,250,255,0.95)'; x.lineWidth = 3.2; x.lineCap = 'round';
      x.beginPath();
      var r = 27;
      for (var arm = 0; arm < 6; arm++) {
        var aa = arm * Math.PI / 3, ux = Math.cos(aa), uy = Math.sin(aa), mx = ux * r * 0.55, my = uy * r * 0.55;
        x.moveTo(0, 0); x.lineTo(ux * r, uy * r);
        x.moveTo(mx, my); x.lineTo(mx + Math.cos(aa + 0.75) * r * 0.32, my + Math.sin(aa + 0.75) * r * 0.32);
        x.moveTo(mx, my); x.lineTo(mx + Math.cos(aa - 0.75) * r * 0.32, my + Math.sin(aa - 0.75) * r * 0.32);
      }
      x.stroke();
    }, 2);
    return XTAL_SPR;
  }
  function glowDisc(c, x, y, r, col, a) {
    if (c.isGL) {
      var s = glowSprite(), prevA = c.globalAlpha, prevT = c.glTint, R = r * (64 / 62);
      c.globalAlpha = prevA * a;
      c.glTint = 'rgb(' + col + ')';
      c.drawImage(s.c, x - R, y - R, R * 2, R * 2);
      c.globalAlpha = prevA;
      c.glTint = prevT;
      return;
    }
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
  function sprite(key, w, h, ax, ay, fn, scale) {
    var s = SPR[key];
    if (!s) {
      var m = DL.makeCanvas(w, h, scale || SPR_SCALE);
      m.ctx.translate(ax, ay);
      fn(m.ctx);
      s = SPR[key] = { c: m.canvas, w: w, h: h, ax: ax, ay: ay };
    }
    return s;
  }
  function blit(c, s, k) { k = k || 1; c.drawImage(s.c, -s.ax * k, -s.ay * k, s.w * k, s.h * k); }
  // DL.Warm (core.js): every sprite built ahead in idle time on the menus, the common ones first (the storm cloud
  // alone cost a ~25 ms frame on the phone when the first storm came into view)
  if (DL.Warm) DL.Warm.add(function () {
    var L = [], k;
    function one(f) { L.push(function () { return f().c; }); }
    function each(f, n) { for (var i = 0; i < n.length; i++) (function (a) { one(function () { return f(a); }); })(n[i]); }
    each(presentSprite, [0, 1, 2, 3, 4, 5]);
    one(rocketSprite);
    each(stormSprite, [false, true]);
    one(windPuffSprite); one(windFaceSprite); each(windBillowSprite, [0, 1, 2, 3]); each(leafSprite, [0, 1, 2, 3]);
    one(sleighSprite); one(pineSprite); each(haySprite, [2, 3]); one(truckSprite); one(heliSprite);
    one(ufoSprite); one(spaceRocketSprite); each(satelliteSprite, [0, 1]); each(debrisSprite, [0, 1]); one(stationSprite);
    return L;
  });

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

  /** World box [left, right, bottom, top] that holds an object's art (sprites, labels, glows, beams, plumes). */
  O.extent = function (o) {
    var x = o.x, y = o.y, k;
    switch (o.type) {
      case 'present': k = o.golden ? 1.3 : 1; return [x - 80 * k, x + 80 * k, y - 95 * k, y + 95 * k];
      case 'rocket': return [x - 160, x + 160, y - 160, y + 160];
      case 'wings': return [x - 110, x + 110, y - 110, y + 110];
      case 'reindeer': return o.variant === 'flying' ? [x - 160, x + 160, y - 130, y + 150] : [x - 300, x + 140, -20, 310];
      case 'trampoline': return [x - 240, x + 240, -20, 180];
      case 'hole': return [x - o.w / 2 * 1.55 - 100, x + o.w / 2 * 1.55 + 20, -80, 240];
      case 'crater': return [x - o.w * 0.95, x + o.w * 0.95, -80, 860];
      case 'ghostDog': return [x - 230, x + 230, y - 200, y + 230];
      case 'satellite': k = o.sc || 1; return [x - 270 * k, x + 270 * k, y - 270 * k, y + 270 * k];
      case 'station': return [x - 1100, x + 680, y - 820, y + 300];
      case 'truck': return [x - 620, x + 340, -130, 300];
      case 'bear': return o.variant === 'ram' ? [x - 180, x + 200, -10, 420] : [x - 180, x + 180, -10, 400];
      case 'hay': return [x - 150, x + 150, -20, 270];
      case 'pine': return [x - 150, x + 150, -20, 620];
      case 'skijump': return [x + T.skijump.x0 - 190, x + T.skijump.x1 + 1040, -20, T.skijump.y0 + 300];
      case 'lake': return [x - o.w / 2 - 20, x + o.w / 2 + 20, -70, 230];
      case 'gondola': return [x - 200, x + T.gondola.len + 700, -20, T.gondola.top + 240];
      case 'icecastle': return [x - o.w / 2 - 40, x + o.w / 2 + 70, -20, o.h + 380];
      case 'chinook': return [x - o.w * 0.6, x + o.w * 0.6, y - o.h * 0.5 - 70, y + o.h * 0.5 + 90];
      case 'sleigh': return [x - 150, x + 620, y - 100, y + 190];
      case 'storm': k = o.r / 250; return [x - 340 * k, x + 340 * k, y - 320 * k, y + 230 * k];
      case 'wind': return [x - o.w / 2 - 120, x + o.w / 2 + 180, y - o.h / 2 - 120, y + o.h / 2 + 200];
      case 'lane': return [x - o.w / 2, x + o.w / 2, y - o.h / 2, y + o.h / 2 + 300];
      case 'ufo': return [x - 200, x + 200, y - 380, y + 130];
      case 'helicopter': return [x - 420, x + 360, y - 200, y + 220];
      case 'spaceRocket': {
        var A = srAxis(o), fl = T.spaceRocket.flame * 1.15, ex = A.tx - A.c * fl, ey = A.ty - A.s * fl, pad = T.spaceRocket.rad + 90;
        return [Math.min(ex, A.nx) - pad, Math.max(ex, A.nx) + pad, Math.min(ey, A.ny) - pad, Math.max(ey, A.ny) + pad];
      }
    }
    return [x - 150, x + 150, y - 150, y + 150];
  };

  var EXT_DRAW = { spaceRocket: 1, skijump: 1, lake: 1, gondola: 1, icecastle: 1, station: 1 };   // culled by O.extent
  O.draw = function (ctx, v, layer) {
    var w = v.world, list = w.objects || [];
    var D = layer === 'back' ? DRAW_BACK : DRAW_FRONT;
    for (var i = 0; i < list.length; i++) {
      var o = list[i], fn = D[o.type];
      if (!fn) continue;
      if (EXT_DRAW[o.type]) { var e = O.extent(o); if (e[1] < v.left - 200 || e[0] > v.right + 200 || e[2] > v.top + 200 || e[3] < v.bottom - 200) continue; }
      else if (!visible(v, o, o.type === 'ufo' || o.type === 'sleigh' ? 1200 : 700)) continue;
      if (O._trace) O._trace(o, layer); // debug/QA hook: which objects were drawn this frame (pop-in checks)
      ctx.save();
      try { fn(ctx, v, o, w); } finally { ctx.restore(); }
    }
    if (layer === 'back') drawAttached(ctx, v, w);
    else {
      drawParts(ctx, v);
      if (v.state === 'flight') { ctx.save(); try { drawEdgeCues(ctx, v, w); } finally { ctx.restore(); } }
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
  // A cartoon space rocket (not a bottle-rocket firework): nose up, centred at the origin, y down.
  // White fuselage with a red nose cone and band, a porthole, red swept fins, a steel engine bell at y 52..66.
  var ROCKET_NOZZLE_Y = 66;
  function rocketHull(c) {
    c.beginPath();
    c.moveTo(0, -102);
    c.bezierCurveTo(16, -92, 27, -58, 27, -20);
    c.bezierCurveTo(27, 12, 24, 38, 16, 54);
    c.lineTo(-16, 54);
    c.bezierCurveTo(-24, 38, -27, 12, -27, -20);
    c.bezierCurveTo(-27, -58, -16, -92, 0, -102);
    c.closePath();
  }
  function rocketSprite() {
    return sprite('rocket2', 170, 260, 85, 130, function (c) {
      var ink = '#1d2b3a';
      glowDisc(c, 0, -10, 84, '255,200,120', 0.5);
      c.lineJoin = 'round'; c.lineCap = 'round';
      // side fins (behind the hull)
      var fg = c.createLinearGradient(-50, 0, 50, 0);
      fg.addColorStop(0, '#9b1c1c'); fg.addColorStop(0.5, '#e03131'); fg.addColorStop(1, '#8f1717');
      c.fillStyle = fg; c.strokeStyle = ink; c.lineWidth = 3.5;
      for (var sd = -1; sd <= 1; sd += 2) {
        c.beginPath(); c.moveTo(sd * 22, 4); c.quadraticCurveTo(sd * 50, 30, sd * 50, 66); c.lineTo(sd * 18, 50); c.closePath(); c.fill(); c.stroke();
      }
      // engine bell
      var ng = c.createLinearGradient(-17, 0, 17, 0);
      ng.addColorStop(0, '#495057'); ng.addColorStop(0.45, '#ced4da'); ng.addColorStop(1, '#343a40');
      c.fillStyle = ng; c.beginPath(); c.moveTo(-12, 50); c.lineTo(12, 50); c.lineTo(17, ROCKET_NOZZLE_Y); c.lineTo(-17, ROCKET_NOZZLE_Y); c.closePath(); c.fill(); c.stroke();
      // fuselage: white metal with cylindrical shading
      var bg = c.createLinearGradient(-27, 0, 27, 0);
      bg.addColorStop(0, '#aeb8c4'); bg.addColorStop(0.3, '#ffffff'); bg.addColorStop(0.62, '#eef2f6'); bg.addColorStop(1, '#8e99a6');
      rocketHull(c); c.fillStyle = bg; c.fill();
      c.save(); rocketHull(c); c.clip();
      // red nose cone + red band near the tail
      var rg = c.createLinearGradient(-27, 0, 27, 0);
      rg.addColorStop(0, '#a61e1e'); rg.addColorStop(0.32, '#ff6b6b'); rg.addColorStop(0.6, '#e03131'); rg.addColorStop(1, '#8f1717');
      c.fillStyle = rg; c.fillRect(-30, -110, 60, 50); c.fillRect(-30, 22, 60, 10);
      c.strokeStyle = 'rgba(29,43,58,0.55)'; c.lineWidth = 2.5;
      c.beginPath(); c.moveTo(-30, -60); c.lineTo(30, -60); c.moveTo(-30, 22); c.lineTo(30, 22); c.moveTo(-30, 32); c.lineTo(30, 32); c.stroke();
      // rivets
      c.fillStyle = 'rgba(80,95,110,0.55)';
      for (var rv = -18; rv <= 18; rv += 9) { c.beginPath(); c.arc(rv, -54, 1.6, 0, TAU); c.fill(); c.beginPath(); c.arc(rv, 16, 1.6, 0, TAU); c.fill(); }
      // long specular highlight
      c.fillStyle = 'rgba(255,255,255,0.55)'; rr(c, -17, -70, 6, 84, 3); c.fill();
      c.restore();
      rocketHull(c); c.strokeStyle = ink; c.lineWidth = 3.5; c.stroke();
      // porthole: steel rim, blue glass, glint
      c.fillStyle = '#868e96'; c.beginPath(); c.arc(0, -26, 14, 0, TAU); c.fill(); c.strokeStyle = ink; c.lineWidth = 2.5; c.stroke();
      var gg = c.createRadialGradient(-4, -30, 1, 0, -26, 10);
      gg.addColorStop(0, '#d0ebff'); gg.addColorStop(0.45, '#4dabf7'); gg.addColorStop(1, '#1864ab');
      c.fillStyle = gg; c.beginPath(); c.arc(0, -26, 9.5, 0, TAU); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.85)'; c.beginPath(); c.ellipse(-3.5, -30, 3.2, 2, -0.6, 0, TAU); c.fill();
      // centre fin, seen edge-on
      c.fillStyle = '#c92a2a'; c.beginPath(); c.moveTo(-3.5, 30); c.lineTo(3.5, 30); c.lineTo(4.5, 68); c.lineTo(-4.5, 68); c.closePath(); c.fill(); c.strokeStyle = ink; c.lineWidth = 2.5; c.stroke();
    });
  }
  // flickering engine flame under the nozzle (additive), length in sprite units
  function rocketFlame(ctx, t, len, seed) {
    var y0 = ROCKET_NOZZLE_Y - 2, L = len * (0.85 + 0.15 * Math.sin(t * 47 + (seed || 0)) + 0.08 * Math.sin(t * 83));
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    var g = ctx.createLinearGradient(0, y0, 0, y0 + L);
    g.addColorStop(0, 'rgba(255,255,230,1)'); g.addColorStop(0.25, 'rgba(255,212,59,0.95)'); g.addColorStop(0.6, 'rgba(255,120,30,0.7)'); g.addColorStop(1, 'rgba(255,60,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(-15, y0); ctx.quadraticCurveTo(-11, y0 + L * 0.6, 0, y0 + L); ctx.quadraticCurveTo(11, y0 + L * 0.6, 15, y0); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.beginPath(); ctx.moveTo(-7, y0); ctx.quadraticCurveTo(0, y0 + L * 0.45, 7, y0); ctx.closePath(); ctx.fill();
    ctx.restore();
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
    // o: { kick 0..1, ready, fly, red, scarf }. Cartoon style with ink outlines (matches the dogs).
    // Local frame: hooves at y = 0, facing +x, ~210 u long, antler tips ~ -330.
    var kick = o.kick || 0, gal = o.fly ? Math.sin(t * 11) : 0;
    var fur = '#a96f43', furD = '#7c4c2c', furL = '#f1e2c8', ink = '#3a2416', hoofC = '#2a1a10';
    if (!o.fly) { c.fillStyle = 'rgba(40,60,90,0.18)'; c.beginPath(); c.ellipse(0, 0, 100, 12, 0, 0, TAU); c.fill(); }
    c.save();
    c.lineJoin = 'round'; c.lineCap = 'round';
    if (kick) { c.translate(50, 0); c.rotate(0.28 * kick); c.translate(-50, 0); }
    if (o.ready && !kick) { c.translate(0, 4 + Math.sin(t * 10) * 2); }
    // two-bone leg from the hip; +angle swings back (toward -x)
    function leg(x, y, a1, l1, a2, l2, w, col) {
      // knee position, then the lower segment's direction (outline pass for both bones first, then the fur,
      // so the joint reads as one continuous limb)
      var kx = x - Math.sin(a1) * l1, ky = y + Math.cos(a1) * l1, a = a1 + a2;
      var fx = kx - Math.sin(a) * l2, fy = ky + Math.cos(a) * l2, w2 = w * 0.62;
      for (var pass = 0; pass < 2; pass++) {
        c.strokeStyle = pass ? col : ink;
        c.lineWidth = (pass ? w : w + 5); c.beginPath(); c.moveTo(x, y); c.lineTo(kx, ky); c.stroke();
        c.lineWidth = (pass ? w2 : w2 + 5); c.beginPath(); c.moveTo(kx, ky); c.lineTo(fx, fy); c.stroke();
      }
      c.save(); c.translate(fx, fy); c.rotate(a);
      c.fillStyle = furL; c.beginPath(); c.ellipse(0, -12, w2 * 0.75, 5, 0, 0, TAU); c.fill();          // pale fetlock
      c.fillStyle = hoofC; c.strokeStyle = ink; c.lineWidth = 2.5;
      c.beginPath(); c.moveTo(-w2 * 0.8, -6); c.lineTo(w2 * 1.1, -6); c.lineTo(w2 * 1.3, 3); c.lineTo(-w2 * 0.9, 3); c.closePath(); c.fill(); c.stroke();
      c.restore();
    }
    var hA, hB, fA, fB;
    if (o.fly) { hA = 0.75 + gal * 0.35; hB = -0.75; fA = -1.0 - gal * 0.3; fB = 1.1; }
    else { hA = 0.16 + kick * 1.45 + (o.ready ? 0.1 : 0); hB = -0.4 + kick * 0.25; fA = -0.06 - kick * 0.2; fB = 0.08; }
    // far legs (darker), behind the body
    leg(-40, -116, hA * 0.85 - 0.06, 52, hB, 64, 15, furD);
    leg(58, -116, fA * 0.85 + 0.05, 50, fB, 66, 14, furD);
    // near legs (drawn before the body so they emerge from under it, no hip caps on the flank)
    leg(-56, -112, hA, 50, hB, 64, 16, fur);
    leg(42, -110, fA, 46, fB, 66, 15, fur);
    // tail: white fluffy flag
    c.fillStyle = '#ffffff'; c.strokeStyle = ink; c.lineWidth = 3;
    c.save(); c.translate(-92, -142); c.rotate(-0.5 - kick * 0.6 - (o.fly ? 0.3 : 0));
    c.beginPath(); c.ellipse(-8, 0, 15, 9, 0, 0, TAU); c.fill(); c.stroke(); c.restore();
    // body: barrel with a deep chest and round haunch
    var g = c.createLinearGradient(0, -168, 0, -88);
    g.addColorStop(0, shade(fur, 0.16)); g.addColorStop(1, shade(fur, -0.2));
    function bodyPath() {
      c.beginPath();
      c.moveTo(-90, -136);
      c.bezierCurveTo(-74, -166, 10, -168, 58, -154);
      c.bezierCurveTo(84, -146, 98, -124, 86, -100);
      c.bezierCurveTo(60, -86, -20, -84, -66, -94);
      c.bezierCurveTo(-96, -102, -102, -122, -90, -136);
      c.closePath();
    }
    bodyPath(); c.fillStyle = g; c.fill();
    c.save(); c.clip();
    c.fillStyle = furL; c.beginPath(); c.ellipse(4, -88, 70, 16, 0, 0, TAU); c.fill();                    // pale belly
    c.fillStyle = 'rgba(255,255,255,0.14)'; c.beginPath(); c.ellipse(-10, -154, 70, 12, 0, 0, TAU); c.fill(); // back sheen
    c.fillStyle = 'rgba(60,30,10,0.14)'; c.beginPath(); c.ellipse(-66, -118, 30, 30, 0, 0, TAU); c.fill(); // haunch shade
    c.restore();
    bodyPath(); c.strokeStyle = ink; c.lineWidth = 4; c.stroke();
    // haunch line
    c.lineWidth = 3; c.beginPath(); c.moveTo(-40, -150); c.quadraticCurveTo(-26, -120, -44, -98); c.stroke();
    // neck
    c.beginPath();
    c.moveTo(42, -150); c.quadraticCurveTo(56, -190, 78, -214);
    c.lineTo(104, -204); c.quadraticCurveTo(96, -160, 88, -118); c.closePath();
    c.fillStyle = fur; c.fill(); c.strokeStyle = ink; c.lineWidth = 4; c.stroke();
    // fluffy white chest ruff
    c.fillStyle = furL; c.strokeStyle = ink; c.lineWidth = 2.5;
    [[90, -128, 13], [96, -146, 13], [98, -164, 12], [96, -181, 11], [86, -136, 12]].forEach(function (q) { c.beginPath(); c.arc(q[0], q[1], q[2], 0, TAU); c.fill(); });
    c.beginPath(); c.moveTo(100, -190); c.quadraticCurveTo(112, -160, 98, -122); c.stroke();
    // collar + bell
    c.strokeStyle = ink; c.lineWidth = 13; c.beginPath(); c.moveTo(60, -186); c.quadraticCurveTo(80, -170, 104, -182); c.stroke();
    c.strokeStyle = o.scarf || '#d62828'; c.lineWidth = 9; c.beginPath(); c.moveTo(60, -186); c.quadraticCurveTo(80, -170, 104, -182); c.stroke();
    c.fillStyle = '#ffd43b'; c.strokeStyle = ink; c.lineWidth = 2.5; c.beginPath(); c.arc(84, -164, 8, 0, TAU); c.fill(); c.stroke();
    c.fillStyle = ink; c.beginPath(); c.arc(84, -161, 2, 0, TAU); c.fill();
    // head
    var headA = o.ready && !kick ? -0.15 + Math.sin(t * 6) * 0.05 : o.fly ? -0.08 : 0;
    c.save(); c.translate(92, -216); c.rotate(headA);
    function antler(dx, col, w) {
      c.save(); c.translate(dx, 0);
      var P = [[[-4, -14], [-14, -48], [-34, -78], [-30, -112]], [[-16, -44], [4, -62], [6, -84]], [[-28, -72], [-52, -84], [-62, -100]], [[-31, -96], [-14, -112], [-10, -128]], [[-6, -20], [12, -30], [18, -44]]];
      for (var pass = 0; pass < 2; pass++) {
        c.strokeStyle = pass ? col : ink; c.lineWidth = pass ? w : w + 5;
        for (var k = 0; k < P.length; k++) {
          var q = P[k]; c.beginPath(); c.moveTo(q[0][0], q[0][1]);
          if (q.length === 4) c.bezierCurveTo(q[1][0], q[1][1], q[2][0], q[2][1], q[3][0], q[3][1]);
          else c.quadraticCurveTo(q[1][0], q[1][1], q[2][0], q[2][1]);
          c.stroke();
        }
      }
      c.restore();
    }
    antler(14, '#c9ad80', 7);       // far antler
    // far ear
    c.fillStyle = furD; c.strokeStyle = ink; c.lineWidth = 3;
    c.save(); c.translate(-2, -14); c.rotate(-1.1); c.beginPath(); c.ellipse(0, -14, 8, 17, 0, 0, TAU); c.fill(); c.stroke(); c.restore();
    // skull + tapering snout
    c.beginPath();
    c.moveTo(-24, -4);
    c.bezierCurveTo(-24, -26, 10, -28, 22, -12);
    c.bezierCurveTo(34, -6, 50, -4, 54, 6);
    c.bezierCurveTo(56, 18, 40, 22, 26, 20);
    c.bezierCurveTo(6, 22, -24, 18, -24, -4);
    c.closePath();
    var hg = c.createLinearGradient(0, -26, 0, 22); hg.addColorStop(0, shade(fur, 0.2)); hg.addColorStop(1, shade(fur, -0.08));
    c.fillStyle = hg; c.fill(); c.strokeStyle = ink; c.lineWidth = 4; c.stroke();
    c.fillStyle = furL; c.beginPath(); c.ellipse(38, 12, 14, 8, 0.1, 0, TAU); c.fill();                     // pale muzzle
    antler(0, '#e6d1a6', 8);        // near antler
    // near ear (with pink inside)
    c.save(); c.translate(-12, -16); c.rotate(-0.75);
    c.fillStyle = fur; c.strokeStyle = ink; c.lineWidth = 3; c.beginPath(); c.ellipse(0, -16, 9, 19, 0, 0, TAU); c.fill(); c.stroke();
    c.fillStyle = '#f2a7a0'; c.beginPath(); c.ellipse(0, -15, 4.5, 12, 0, 0, TAU); c.fill();
    c.restore();
    // big cartoon eye + brow
    c.fillStyle = '#ffffff'; c.strokeStyle = ink; c.lineWidth = 2.5;
    c.beginPath(); c.ellipse(10, -6, 8, 9.5, 0, 0, TAU); c.fill(); c.stroke();
    c.fillStyle = '#1b1b1b'; c.beginPath(); c.ellipse(12, -5, 5, 6.5, 0, 0, TAU); c.fill();
    c.fillStyle = '#ffffff'; c.beginPath(); c.arc(13.8, -7.6, 2, 0, TAU); c.fill();
    c.strokeStyle = ink; c.lineWidth = 2.5; c.beginPath(); c.moveTo(3, -18); c.quadraticCurveTo(11, -22, 18, -17); c.stroke();
    // smile
    c.beginPath(); c.moveTo(34, 18); c.quadraticCurveTo(42, 22, 48, 16); c.stroke();
    // nose: Rudolph's glows
    if (o.red) {
      glowDisc(c, 54, 5, 28, '255,60,60', 0.6 + 0.3 * Math.sin(t * 8));
      c.fillStyle = '#ff2d2d'; c.strokeStyle = ink; c.lineWidth = 2.5; c.beginPath(); c.arc(54, 5, 9.5, 0, TAU); c.fill(); c.stroke();
      c.fillStyle = 'rgba(255,255,255,0.75)'; c.beginPath(); c.arc(51, 2, 3, 0, TAU); c.fill();
    } else {
      c.fillStyle = '#2b1a0e'; c.beginPath(); c.ellipse(53, 4, 8, 6.5, 0, 0, TAU); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.5)'; c.beginPath(); c.arc(51, 2, 2, 0, TAU); c.fill();
    }
    c.restore();
    c.restore();
  }

  /* ------------------------------------------------------------ elves */
  // Trampoline crew: chibi elves in the dogs' ink-outlined cartoon style. Local frame: feet at y = 0, hat tip ~ -140.
  // side -1 = the elf left of the trampoline (it faces +x, toward it), +1 = right. mode: 'idle' (inner hand grips the
  // trampoline frame, the other arm sways), 'near' (dog coming: holds on and waves it in), 'boing' (lets go, hops and
  // cheers with both arms up). hop = lift off the ground (u).
  var ELF = { ol: '#2a2030', skin: '#ffd3b0', skinD: '#efb08a', green: '#38a852', greenD: '#24773a', red: '#e03131', redD: '#a61e1e', shoe: '#7a4a2a', gold: '#ffcf33' };
  function drawElf(c, t, mode, side, hop) {
    var E = ELF, f = -side, cheer = mode === 'boing', wave = mode === 'near';
    c.save();
    c.lineJoin = 'round'; c.lineCap = 'round';
    // shadow stays on the ground and shrinks as the elf hops
    var sk = 1 - Math.min(0.5, hop / 80);
    c.fillStyle = 'rgba(40,60,90,0.18)'; c.beginPath(); c.ellipse(0, 0, 24 * sk, 5 * sk, 0, 0, TAU); c.fill();
    c.translate(0, -hop);
    var bob = cheer ? 0 : Math.sin(t * 4 + side) * 1.2;
    function ink(w) { c.strokeStyle = E.ol; c.lineWidth = w || 3; c.stroke(); }
    function limb(x0, y0, x1, y1, w, col) { // outlined round-capped stroke
      c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.strokeStyle = E.ol; c.lineWidth = w + 5; c.stroke();
      c.strokeStyle = col; c.lineWidth = w; c.stroke();
    }
    function hand(x, y, r) { c.fillStyle = E.skin; c.beginPath(); c.arc(x, y, r || 5.5, 0, TAU); c.fill(); ink(2.5); }
    // arms: shoulder points; the far (outer) arm is drawn behind the body
    var shY = -60 + bob, inX = f * 10, outX = -f * 10;
    var outHand = cheer ? [-f * 24, -100 + Math.sin(t * 16) * 6] : wave ? [-f * 26 + Math.sin(t * 12) * 6, -92 + Math.cos(t * 12) * 4] : [-f * 17, -38 + Math.sin(t * 3 + side) * 2];
    var inHand = cheer ? [f * 22, -104 + Math.sin(t * 16 + 1.5) * 6] : [f * 33, -50];   // the trampoline frame top is ~ -52
    limb(outX, shY, outHand[0], outHand[1], 8, E.greenD); hand(outHand[0], outHand[1]);
    // legs: red-and-white striped stockings, curly bell shoes (toes point toward the trampoline)
    for (var L = -1; L <= 1; L += 2) {
      var lx = L * 6.5, kick = cheer ? L * 3 : 0;
      c.save(); c.beginPath(); rr(c, lx - 4.5 + kick, -36, 9, 30, 4.5);
      c.fillStyle = E.red; c.fill(); c.clip();
      c.fillStyle = '#fff'; for (var st = -32; st < -6; st += 8) c.fillRect(lx - 6 + kick, st, 12, 4);
      c.restore(); c.beginPath(); rr(c, lx - 4.5 + kick, -36, 9, 30, 4.5); ink(2.5);
      var sx = lx + kick;
      c.fillStyle = E.shoe; c.beginPath();
      c.moveTo(sx - 7, -2); c.quadraticCurveTo(sx - 8, -11, sx, -10); c.quadraticCurveTo(sx + f * 12, -9, sx + f * 16, -15);
      c.quadraticCurveTo(sx + f * 19, -6, sx + f * 10, -1); c.closePath(); c.fill(); ink(2.5);
      c.fillStyle = E.gold; c.beginPath(); c.arc(sx + f * 16, -16, 2.8, 0, TAU); c.fill(); ink(1.8);
    }
    // tunic: flared, zig-zag hem, darker on the back half
    c.beginPath(); c.moveTo(-11, -66 + bob); c.lineTo(11, -66 + bob); c.lineTo(19, -31);
    for (var z = 0; z < 4; z++) { var zx = 19 - (z + 0.5) * 9.5; c.lineTo(zx, -24); c.lineTo(zx - 4.75, -31); }
    c.closePath();
    c.fillStyle = E.green; c.fill();
    c.save(); c.clip(); c.fillStyle = E.greenD; c.fillRect(-f * 30 - 15, -70, 30, 50); c.fillStyle = 'rgba(255,255,255,0.18)'; c.fillRect(f * 3, -66, f * 5, 34); c.restore();
    ink(3);
    // belt + gold buckle
    c.fillStyle = '#2b2530'; c.fillRect(-16, -47 + bob * 0.5, 32, 6); c.strokeStyle = E.ol; c.lineWidth = 1.5; c.strokeRect(-16, -47 + bob * 0.5, 32, 6);
    c.fillStyle = E.gold; c.beginPath(); rr(c, f * 2 - 5, -49 + bob * 0.5, 10, 10, 2); c.fill(); ink(2);
    c.fillStyle = '#2b2530'; c.fillRect(f * 2 - 2, -46 + bob * 0.5, 4, 4);
    // collar: red points
    c.fillStyle = E.red; c.beginPath(); c.moveTo(-13, -67 + bob);
    for (var q = 0; q < 4; q++) { var qx = -13 + q * 6.5; c.lineTo(qx + 3.25, -59 + bob); c.lineTo(qx + 6.5, -67 + bob); }
    c.closePath(); c.fill(); ink(2.2);
    // near (inner) arm in front: grips the frame, or cheers
    limb(inX, shY, inHand[0], inHand[1], 8, E.green);
    c.fillStyle = '#fff'; c.beginPath(); c.arc(inX + (inHand[0] - inX) * 0.72, shY + (inHand[1] - shY) * 0.72, 4.6, 0, TAU); c.fill(); ink(1.8); // cuff
    hand(inHand[0], inHand[1]);
    // head
    var hx = f * 2, hy = -86 + bob + (cheer ? -2 : 0);
    function ear(e) { // e = +1 front (facing side), -1 back
      // long and pointing out sideways (a little up), not straight up like horns
      var ex0 = hx + e * f * 13, k = e * f;
      c.fillStyle = E.skin; c.beginPath(); c.moveTo(ex0, hy - 5); c.quadraticCurveTo(ex0 + k * 14, hy - 8, ex0 + k * 22, hy - 12);
      c.quadraticCurveTo(ex0 + k * 14, hy + 3, ex0 - k * 1, hy + 5); c.closePath(); c.fill(); ink(2.5);
      c.fillStyle = E.skinD; c.beginPath(); c.moveTo(ex0 + k * 2, hy - 2); c.quadraticCurveTo(ex0 + k * 12, hy - 5, ex0 + k * 18, hy - 9); c.quadraticCurveTo(ex0 + k * 11, hy + 1, ex0 + k * 2, hy + 2); c.fill();
    }
    ear(-1);
    c.fillStyle = E.skin; c.beginPath(); c.ellipse(hx, hy, 17, 16, 0, 0, TAU); c.fill(); ink(3);
    ear(1);
    // face (turned toward the trampoline)
    var fx = hx + f * 4;
    c.fillStyle = 'rgba(255,120,120,0.55)'; c.beginPath(); c.arc(fx - 9, hy + 5, 4, 0, TAU); c.arc(fx + 9, hy + 5, 4, 0, TAU); c.fill();
    var blink = !cheer && (Math.sin(t * 1.7 + side * 2) > 0.985);
    c.fillStyle = E.ol;
    for (var ey = -1; ey <= 1; ey += 2) {
      var ex = fx + ey * 6;
      if (blink || cheer) { c.beginPath(); c.arc(ex, hy - 1, 3, Math.PI * 1.1, Math.PI * 1.9); c.strokeStyle = E.ol; c.lineWidth = 2.2; c.stroke(); }
      else { c.beginPath(); c.ellipse(ex, hy - 2, 2.6, 3.4, 0, 0, TAU); c.fill(); c.fillStyle = '#fff'; c.beginPath(); c.arc(ex + 0.9, hy - 3.2, 1.1, 0, TAU); c.fill(); c.fillStyle = E.ol; }
    }
    c.strokeStyle = E.ol; c.lineWidth = 2; c.beginPath(); c.moveTo(fx - 9, hy - 9); c.lineTo(fx - 4, hy - 10); c.moveTo(fx + 4, hy - 10); c.lineTo(fx + 9, hy - 9); c.stroke(); // brows
    c.fillStyle = E.skinD; c.beginPath(); c.arc(fx + f * 1.5, hy + 2, 2.6, 0, TAU); c.fill();                                                  // nose
    if (cheer || wave) { c.fillStyle = '#8a2b2b'; c.beginPath(); c.moveTo(fx - 5, hy + 7); c.quadraticCurveTo(fx, hy + 15, fx + 5, hy + 7); c.closePath(); c.fill(); ink(1.8); }
    else { c.strokeStyle = E.ol; c.lineWidth = 2; c.beginPath(); c.arc(fx, hy + 5, 4.5, 0.25, Math.PI - 0.25); c.stroke(); }
    // hat: striped, floppy tip toward the back, gold bell on the end
    var flop = Math.sin(t * 5 + side) * 3 + (cheer ? 8 : 0), tipX = -f * (20 + flop), tipY = hy - 46 + (cheer ? 6 : 0);
    c.beginPath(); c.moveTo(hx - 16, hy - 9); c.quadraticCurveTo(hx - 6, hy - 44, hx + tipX, tipY); c.quadraticCurveTo(hx + 6, hy - 30, hx + 16, hy - 9); c.closePath();
    c.fillStyle = E.red; c.fill();
    c.save(); c.clip(); c.strokeStyle = '#fff'; c.lineWidth = 4;
    for (var hs = 0; hs < 3; hs++) { var hyy = hy - 20 - hs * 9; c.beginPath(); c.moveTo(hx - 24, hyy + 6); c.lineTo(hx + 24, hyy - 6); c.stroke(); }
    c.fillStyle = E.redD; c.fillRect(hx - f * 24 - 6, hy - 50, 12, 44); c.restore();
    c.beginPath(); c.moveTo(hx - 16, hy - 9); c.quadraticCurveTo(hx - 6, hy - 44, hx + tipX, tipY); c.quadraticCurveTo(hx + 6, hy - 30, hx + 16, hy - 9); ink(3);
    c.fillStyle = '#fff'; c.beginPath(); rr(c, hx - 19, hy - 14, 38, 9, 4.5); c.fill(); ink(2.5);                              // fur band
    c.fillStyle = E.gold; c.beginPath(); c.arc(hx + tipX, tipY, 4.5, 0, TAU); c.fill(); ink(2);                                  // bell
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

  /* ------------------------------------------------------------ satellites */
  function solarPanel(c, x0, x1, h, cols) {
    var g = c.createLinearGradient(0, -h, 0, h);
    g.addColorStop(0, '#3d6fd6'); g.addColorStop(0.5, '#1d3f8c'); g.addColorStop(1, '#13285e');
    c.fillStyle = g; c.fillRect(x0, -h, x1 - x0, h * 2);
    c.strokeStyle = 'rgba(160,200,255,0.55)'; c.lineWidth = 1.5; c.beginPath();
    for (var k = 1; k < cols; k++) { var gx = x0 + (x1 - x0) * k / cols; c.moveTo(gx, -h); c.lineTo(gx, h); }
    c.moveTo(x0, 0); c.lineTo(x1, 0); c.stroke();
    c.strokeStyle = '#0a1733'; c.lineWidth = 3; c.strokeRect(x0, -h, x1 - x0, h * 2);
    c.fillStyle = 'rgba(255,255,255,0.18)'; c.fillRect(x0 + 4, -h + 4, (x1 - x0) * 0.4, h * 0.5);
  }
  // v 0: gold-foil comms satellite with a dish; v 1: silver telescope-style cylinder. Centred, panels along x.
  function satelliteSprite(v) {
    return sprite('sat' + v, 470, 240, 235, 120, function (c) {
      c.strokeStyle = '#868e96'; c.lineWidth = 6; c.beginPath(); c.moveTo(-200, 0); c.lineTo(200, 0); c.stroke();
      solarPanel(c, -222, -78, 40, 4); solarPanel(c, 78, 222, 40, 4);
      if (v === 0) {
        // dish + feed on top, antenna whip below
        c.strokeStyle = '#495057'; c.lineWidth = 4; c.beginPath(); c.moveTo(0, -46); c.lineTo(0, -70); c.moveTo(22, 46); c.lineTo(38, 92); c.stroke();
        c.fillStyle = '#f1f3f5'; c.strokeStyle = '#495057'; c.lineWidth = 3;
        c.beginPath(); c.ellipse(0, -76, 46, 15, 0, Math.PI, 0); c.closePath(); c.fill(); c.stroke();
        c.beginPath(); c.moveTo(0, -76); c.lineTo(0, -104); c.stroke();
        c.fillStyle = '#ced4da'; c.beginPath(); c.arc(0, -106, 5, 0, TAU); c.fill();
        var gg = c.createLinearGradient(-56, -48, 56, 48);
        gg.addColorStop(0, '#ffe08a'); gg.addColorStop(0.45, '#e0a82e'); gg.addColorStop(1, '#8a5a0b');
        c.fillStyle = gg; rr(c, -58, -48, 116, 96, 8); c.fill();
        // crinkled foil
        c.strokeStyle = 'rgba(255,248,210,0.7)'; c.lineWidth = 2; c.beginPath();
        c.moveTo(-50, -30); c.lineTo(-20, -38); c.lineTo(6, -22); c.lineTo(40, -34);
        c.moveTo(-48, 6); c.lineTo(-14, -6); c.lineTo(18, 10); c.lineTo(50, -2);
        c.moveTo(-44, 34); c.lineTo(-6, 24); c.lineTo(30, 38); c.stroke();
        c.strokeStyle = 'rgba(110,70,5,0.6)'; c.beginPath(); c.moveTo(-30, -44); c.lineTo(-38, 40); c.moveTo(24, -44); c.lineTo(14, 42); c.stroke();
        c.strokeStyle = '#6b4a0c'; c.lineWidth = 3; rr(c, -58, -48, 116, 96, 8); c.stroke();
      } else {
        var sg = c.createLinearGradient(0, -40, 0, 40);
        sg.addColorStop(0, '#f8f9fa'); sg.addColorStop(0.5, '#ced4da'); sg.addColorStop(1, '#6c757d');
        c.fillStyle = sg; rr(c, -72, -38, 144, 76, 18); c.fill();
        c.fillStyle = '#e0a82e'; c.fillRect(-20, -38, 16, 76);
        c.fillStyle = '#212529'; c.beginPath(); c.ellipse(70, 0, 10, 34, 0, 0, TAU); c.fill();
        c.strokeStyle = '#495057'; c.lineWidth = 3; rr(c, -72, -38, 144, 76, 18); c.stroke();
        c.beginPath(); c.ellipse(70, 0, 10, 34, 0, 0, TAU); c.stroke();
        c.fillStyle = 'rgba(255,255,255,0.5)'; rr(c, -60, -30, 100, 10, 5); c.fill();
      }
    });
  }
  // pulsing red hazard ring (local units, already scaled by at())
  function satWarn(ctx, v, o, rad) {
    if (!(o.warn > 0.02)) return;
    var a = o.warn * (0.55 + 0.45 * Math.sin(v.t * 14));
    ctx.save();
    var gl = ctx.createRadialGradient(0, 0, rad * 0.5, 0, 0, rad * 1.1);
    gl.addColorStop(0, 'rgba(255,60,60,0)'); gl.addColorStop(1, 'rgba(255,60,60,0.28)');
    ctx.globalAlpha = o.warn; ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(0, 0, rad * 1.1, 0, TAU); ctx.fill();
    ctx.globalAlpha = Math.min(1, a + 0.25); ctx.strokeStyle = '#ff5252'; ctx.lineWidth = 15; ctx.setLineDash([40, 22]);
    ctx.lineDashOffset = -v.t * 60;
    ctx.beginPath(); ctx.arc(0, 0, rad, 0, TAU); ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = o.warn; ctx.fillStyle = '#ff5252'; ctx.strokeStyle = '#4a0d0d'; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.moveTo(0, -rad - 110); ctx.lineTo(52, -rad - 20); ctx.lineTo(-52, -rad - 20); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#ffffff'; ctx.font = 'bold 64px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('!', 0, -rad - 52);
    ctx.restore();
  }
  function sunGlint(ctx, v, seed, r) {
    var a = 0.35 + 0.25 * Math.sin(v.t * 2.2 + seed);
    var g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    g.addColorStop(0, 'rgba(255,255,255,' + a + ')'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fill();
  }

  /* ------------------------------------------------------------ space super-rocket art */
  // Generic two-stage stainless super-rocket, nose up (-y), engines at +y, origin = object position: nose tip y=-562,
  // ship y -330..-46 (forward + aft flaps), vented interstage -46..-20, booster -20..+456 (grid fins at the top),
  // engine bells to +518. Local -x is the world-up side when flying (lit, where a riding dog clings on).
  function steelGrad(c, R) {
    var g = c.createLinearGradient(-R, 0, R, 0);
    g.addColorStop(0, '#5c636a'); g.addColorStop(0.14, '#a7afb7'); g.addColorStop(0.28, '#f8f9fa'); g.addColorStop(0.4, '#dde2e6');
    g.addColorStop(0.6, '#aeb6bd'); g.addColorStop(0.84, '#737b83'); g.addColorStop(1, '#454b51');
    return g;
  }
  function spaceRocketSprite() {
    return sprite('srocket', 340, 1130, 170, 572, function (c) {
      var R = 74, y, sd;
      c.lineJoin = 'round'; c.lineCap = 'round';
      // engine bells
      for (var e = -1; e <= 1; e++) {
        var bx = e * 44, bg = c.createLinearGradient(bx - 22, 0, bx + 22, 0);
        bg.addColorStop(0, '#25292d'); bg.addColorStop(0.45, '#8d959d'); bg.addColorStop(1, '#1d2125');
        c.fillStyle = bg; c.beginPath(); c.moveTo(bx - 13, 466); c.lineTo(bx + 13, 466); c.lineTo(bx + 21, 518); c.lineTo(bx - 21, 518); c.closePath(); c.fill();
        c.fillStyle = '#ffc078'; c.beginPath(); c.ellipse(bx, 516, 18, 4, 0, 0, TAU); c.fill();
      }
      // booster + ship hull (one silhouette, ogive nose)
      c.fillStyle = steelGrad(c, R);
      c.beginPath();
      c.moveTo(-R, 456); c.lineTo(-R, -330); c.bezierCurveTo(-R, -446, -40, -534, 0, -562);
      c.bezierCurveTo(40, -534, R, -446, R, -330); c.lineTo(R, 456); c.closePath(); c.fill();
      c.strokeStyle = 'rgba(40,46,52,0.75)'; c.lineWidth = 3; c.stroke();
      // engine skirt
      c.fillStyle = '#3d4349'; rr(c, -R - 3, 448, R * 2 + 6, 22, 7); c.fill();
      // weld seams: slightly curved rings (it's a cylinder) + a few vertical stringers
      c.strokeStyle = 'rgba(55,61,67,0.32)'; c.lineWidth = 1.6;
      c.beginPath();
      for (y = 6; y < 446; y += 44) { c.moveTo(-R, y); c.quadraticCurveTo(0, y + 7, R, y); }
      for (y = -88; y > -330; y -= 44) { c.moveTo(-R, y); c.quadraticCurveTo(0, y + 7, R, y); }
      c.moveTo(-R * 0.55, -320); c.lineTo(-R * 0.55, 446); c.moveTo(R * 0.5, -320); c.lineTo(R * 0.5, 446);
      c.stroke();
      // long specular streak on the lit side + soft shadow side
      c.fillStyle = 'rgba(255,255,255,0.42)'; rr(c, -36, -420, 9, 860, 4); c.fill();
      c.fillStyle = 'rgba(20,26,34,0.16)'; c.fillRect(R * 0.62, -330, R * 0.38, 786);
      // vented hot-staging ring between booster and ship
      c.fillStyle = '#2f3438'; c.fillRect(-R - 2, -46, R * 2 + 4, 26);
      c.fillStyle = '#8d959d'; for (var vs = -R + 6; vs < R - 8; vs += 14) c.fillRect(vs, -41, 7, 16);
      // grid fins at the top of the booster (both sides)
      for (sd = -1; sd <= 1; sd += 2) {
        c.save(); c.scale(sd, 1);
        c.fillStyle = '#4a5056'; c.fillRect(R - 3, 2, 12, 22);
        c.strokeStyle = '#353a40'; c.lineWidth = 4; c.strokeRect(R + 9, -16, 54, 54);
        c.lineWidth = 2; c.beginPath();
        for (var gk = 1; gk < 5; gk++) { var gg = gk * 10.8; c.moveTo(R + 9 + gg, -16); c.lineTo(R + 9 + gg, 38); c.moveTo(R + 9, -16 + gg); c.lineTo(R + 63, -16 + gg); }
        c.stroke();
        c.restore();
      }
      // aft flaps (ship) and forward flaps (nose)
      for (sd = -1; sd <= 1; sd += 2) {
        c.save(); c.scale(sd, 1);
        var fg = c.createLinearGradient(R, 0, R + 54, 0);
        fg.addColorStop(0, '#7d858d'); fg.addColorStop(1, '#4a5056');
        c.fillStyle = fg; c.strokeStyle = '#353a40'; c.lineWidth = 2.5;
        c.beginPath(); c.moveTo(R - 2, -156); c.lineTo(R + 44, -130); c.lineTo(R + 52, -62); c.lineTo(R - 2, -56); c.closePath(); c.fill(); c.stroke();
        c.beginPath(); c.moveTo(R - 14, -440); c.lineTo(R + 22, -420); c.lineTo(R + 26, -366); c.lineTo(R - 4, -360); c.closePath(); c.fill(); c.stroke();
        c.restore();
      }
      // passenger portholes near the nose
      for (var w2 = 0; w2 < 3; w2++) {
        var wy = -300 + w2 * 34;
        c.fillStyle = '#1c2a3a'; c.beginPath(); c.arc(-20, wy, 9, 0, TAU); c.fill();
        c.strokeStyle = '#ced4da'; c.lineWidth = 2.5; c.stroke();
        c.fillStyle = 'rgba(160,210,255,0.8)'; c.beginPath(); c.arc(-23, wy - 3, 3, 0, TAU); c.fill();
      }
      // red maple leaf on the ship + the name down the booster (no real-world logos)
      c.save(); c.translate(14, -190); c.scale(0.62, 0.62);
      if (DL.Scenery && DL.Scenery.mapleLeaf) DL.Scenery.mapleLeaf(c, '#d62828'); else { c.fillStyle = '#d62828'; c.beginPath(); c.arc(0, 0, 18, 0, TAU); c.fill(); }
      c.restore();
      c.save(); c.translate(-6, 230); c.rotate(-Math.PI / 2);
      c.font = '900 33px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillStyle = 'rgba(30,34,40,0.85)'; c.fillText('MARS EXPRESS', 0, 0);
      c.restore();
    });
  }
  // engine plume (local coords: engines at y=+512, plume streams toward +y). power: 1 cruise, >1 riding / leaving
  function srFlame(c, t, power) {
    var L = T.spaceRocket.flame * power * (0.92 + 0.06 * Math.sin(t * 41) + 0.04 * Math.sin(t * 67)), y0 = 512;
    c.save();
    c.globalCompositeOperation = 'lighter';
    glowDisc(c, 0, y0 + 40, 230 * Math.min(1.4, power), '255,160,80', 0.32);
    var g = c.createLinearGradient(0, y0, 0, y0 + L);
    g.addColorStop(0, 'rgba(255,255,255,0.95)'); g.addColorStop(0.12, 'rgba(255,238,180,0.9)'); g.addColorStop(0.45, 'rgba(255,150,60,0.55)'); g.addColorStop(1, 'rgba(255,90,30,0)');
    c.fillStyle = g;
    c.beginPath(); c.moveTo(-66, y0); c.bezierCurveTo(-118, y0 + L * 0.35, -64, y0 + L * 0.8, 0, y0 + L); c.bezierCurveTo(64, y0 + L * 0.8, 118, y0 + L * 0.35, 66, y0); c.closePath(); c.fill();
    // three blue-white cores, one per bell
    for (var e = -1; e <= 1; e++) {
      var cg = c.createLinearGradient(0, y0, 0, y0 + L * 0.34);
      cg.addColorStop(0, 'rgba(220,240,255,0.95)'); cg.addColorStop(1, 'rgba(160,200,255,0)');
      c.fillStyle = cg; c.beginPath(); c.moveTo(e * 44 - 16, y0); c.quadraticCurveTo(e * 40, y0 + L * 0.4, e * 30, y0 + L * 0.36); c.quadraticCurveTo(e * 48, y0 + L * 0.2, e * 44 + 16, y0); c.closePath(); c.fill();
    }
    // shock diamonds
    for (var k = 0; k < 4; k++) {
      var dy = y0 + L * (0.16 + k * 0.12), dw = 20 - k * 3, dh = 30 - k * 4;
      c.fillStyle = 'rgba(255,255,230,' + (0.55 - k * 0.11) + ')';
      c.beginPath(); c.moveTo(0, dy - dh); c.lineTo(dw, dy); c.lineTo(0, dy + dh); c.lineTo(-dw, dy); c.closePath(); c.fill();
    }
    c.restore();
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
  // arctic wind art: deterministic hash, a soft icy mist puff and four lumpy frost-cloud billows (sprite-cached)
  function windHash(a, b, c) { var x = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453; return x - Math.floor(x); }
  function windPuffSprite() {
    return sprite('windpuff', 128, 128, 64, 64, function (c) {
      var g = c.createRadialGradient(0, 0, 0, 0, 0, 64);
      g.addColorStop(0, 'rgba(150,210,255,0.56)'); g.addColorStop(0.45, 'rgba(140,204,255,0.36)'); g.addColorStop(0.78, 'rgba(135,200,255,0.09)'); g.addColorStop(1, 'rgba(140,205,255,0)');
      c.fillStyle = g; c.beginPath(); c.arc(0, 0, 64, 0, TAU); c.fill();
    }, 0.5);
  }
  var mistBufs = []; // shared low-res offscreen buffers for the wind's soft mist body (slot 0) and frost rim (slot 1)
  // (on the WebGL renderer the buffer is a GPU render target drawn with ctx itself: pushed here, the caller pops
  //  it (m.gl) before drawing it; a 2D canvas would be rasterized and uploaded every frame)
  function mistBuffer(w, h, slot, ctx) {
    if (ctx && ctx.isGL) { var t = ctx.target('mist' + (slot || 0), w, h); ctx.pushTarget(t); return { c: t, ctx: ctx, gl: true }; }
    var m = mistBufs[slot || 0];
    if (!m || m.c.width !== w || m.c.height !== h) {
      var c = document.createElement('canvas'); c.width = w; c.height = h;
      m = mistBufs[slot || 0] = { c: c, ctx: c.getContext('2d') };
    }
    return m;
  }
  function windBillowSprite(k) {
    return sprite('windbillow' + k, 220, 220, 110, 110, function (c) {
      // faint steel-blue halo so the frosty rim still reads against a pale sky / white clouds
      var g = c.createRadialGradient(0, 10, 8, 0, 10, 106);
      g.addColorStop(0, 'rgba(50,120,205,0.38)'); g.addColorStop(0.6, 'rgba(70,140,220,0.17)'); g.addColorStop(1, 'rgba(75,145,220,0)');
      c.fillStyle = g; c.beginPath(); c.arc(0, 10, 106, 0, TAU); c.fill();
      for (var n = 0; n < 7; n++) {
        var a = windHash(k, n, 1) * TAU, d = 10 + windHash(k, n, 2) * 42, x = Math.cos(a) * d, y = Math.sin(a) * d * 0.7, r = 24 + windHash(k, n, 3) * 28;
        var lg = c.createRadialGradient(x - r * 0.25, y - r * 0.35, r * 0.1, x, y, r);
        lg.addColorStop(0, 'rgba(255,255,255,0.82)'); lg.addColorStop(0.55, 'rgba(220,238,255,0.52)'); lg.addColorStop(1, 'rgba(185,222,255,0)');
        c.fillStyle = lg; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
      }
    }, 0.75); // soft art drawn small on screen: a low-res cache is plenty (and cheap to scale)
  }
  // six-armed frosty snowflake medallion marking the arctic wind's entry edge (screen px)
  function snowflakeEmblem(ctx, x, y, r, t) {
    ctx.save();
    ctx.translate(x, y); ctx.rotate(t * 0.4);
    var eg = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 1.5); // soft frosty glow instead of a hard disc
    eg.addColorStop(0, 'rgba(30,95,170,0.62)'); eg.addColorStop(0.6, 'rgba(40,110,190,0.38)'); eg.addColorStop(1, 'rgba(60,130,210,0)');
    ctx.fillStyle = eg; ctx.beginPath(); ctx.arc(0, 0, r * 1.5, 0, TAU); ctx.fill();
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
      if (ty !== 'wind' && ty !== 'chinook' && ty !== 'helicopter' && ty !== 'ufo' && ty !== 'spaceRocket' && !(ty === 'ghostDog' && o.phase === 'drift') && !(ty === 'bear' && !o.used)) continue;
      if (ty === 'helicopter' && o.phase !== 'fly') continue;
      if (ty === 'ufo' && o.phase !== 'approach') continue;
      if (ty === 'spaceRocket' && o.phase !== 'cruise') continue;
      var hsk = T.heli.scale, ex = ty === 'ufo' ? O.extent(o) : null;
      if (ty === 'spaceRocket') { var A = srAxis(o); ex = [Math.min(A.tx, A.nx) - 90, 0, Math.min(A.ty, A.ny) - 90, Math.max(A.ty, A.ny) + 90]; }
      var left = ty === 'helicopter' ? o.x - 270 * hsk : ex ? ex[0] + (ty === 'ufo' ? 20 : 0) : o.x - o.w / 2;
      var d = left - v.right, inPx = -d * v.z;
      // the super-rocket may also climb in from below the bottom-right corner: off-screen below counts too
      if (ty === 'spaceRocket') { d = Math.max(d, v.bottom - ex[3]); inPx = -d * v.z; }
      var hold = ty === 'wind' || ty === 'chinook' ? 40 : 120;
      if (d > S || inPx > hold) continue;
      var yt = ty === 'wind' || ty === 'chinook' ? o.y + o.h / 2 : ex ? ex[3] : o.y + 120 * hsk;
      var yb = ty === 'wind' || ty === 'chinook' ? o.y - o.h / 2 : ex ? ex[2] : o.y - 540 * hsk;
      var st = U.clamp(v.sy(yt), 0, v.h - 70), sb = U.clamp(v.sy(yb), 70, v.h);
      if (sb - st < 70) { var mid = (st + sb) / 2; st = mid - 35; sb = mid + 35; }
      var a = d >= 0 ? 0.95 * (1 - d / S) + 0.05 : 1 - U.smoothstep(hold * 0.35, hold, inPx), wdt = 120;
      var col = ty === 'wind' ? '110,185,255' : ty === 'chinook' ? '255,150,50' : ty === 'ufo' ? '120,255,160' : ty === 'spaceRocket' ? '255,160,70' : ty === 'ghostDog' ? '230,240,255' : ty === 'bear' ? '200,120,60' : '255,212,60';
      var g = ctx.createLinearGradient(v.w, 0, v.w - wdt, 0);
      g.addColorStop(0, 'rgba(' + col + ',1)'); g.addColorStop(1, 'rgba(' + col + ',0)');
      ctx.globalAlpha = a;
      ctx.fillStyle = g; ctx.fillRect(v.w - wdt, st, wdt, sb - st);
      ctx.globalAlpha = 1;
      // little arrows pointing in from the edge
      ctx.fillStyle = 'rgba(255,255,255,' + Math.min(0.9, a * 1.3) + ')';
      var ay = U.clamp((st + sb) / 2, 90, v.h - 90), bob = Math.sin(v.t * 6) * 3;
      for (var k = 0; k < 2; k++) {
        var ax = v.w - 52 - k * 13 + bob;
        ctx.beginPath(); ctx.moveTo(ax - 8, ay); ctx.lineTo(ax, ay - 8); ctx.lineTo(ax, ay + 8); ctx.closePath(); ctx.fill();
      }
      if (ty === 'spaceRocket') {
        // tiny steel rocket with a flickering flame next to the arrows
        ctx.save(); ctx.translate(v.w - 26, ay - 34); ctx.rotate(0.6);
        ctx.globalAlpha = Math.min(1, a * 1.4);
        ctx.fillStyle = '#ffb347'; ctx.beginPath(); ctx.moveTo(-4, 13); ctx.lineTo(0, 22 + 5 * Math.abs(Math.sin(v.t * 30))); ctx.lineTo(4, 13); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#dee2e6'; rr(ctx, -5, -12, 10, 25, 3); ctx.fill();
        ctx.beginPath(); ctx.moveTo(-5, -12); ctx.quadraticCurveTo(0, -24, 5, -12); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#495057'; ctx.fillRect(-9, 7, 4, 6); ctx.fillRect(5, 7, 4, 6);
        ctx.restore();
      } else if (ty === 'ufo') {
        ctx.save(); ctx.translate(v.w - 28, ay - 30); ctx.globalAlpha = Math.min(1, a * 1.4);
        ctx.fillStyle = '#c3fae8'; ctx.beginPath(); ctx.ellipse(0, -3, 6, 5, 0, Math.PI, 0); ctx.fill();
        ctx.fillStyle = '#ced4da'; ctx.beginPath(); ctx.ellipse(0, 0, 13, 4, 0, 0, TAU); ctx.fill();
        ctx.restore();
      } else if (ty === 'helicopter') {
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
  /* ================================================================ per-type drawing */
  var DRAW_FRONT = {
    // the dog's gondola cabin, front half: drawn over the dog so it sits inside
    gondola: function (ctx, v, o, w) {
      var R = gondRider(o, v, w);
      if (!R || !R.riding) return;
      at(ctx, v, R.x, R.y, R.k);
      gondCabin(ctx, 'front');
    },
    present: function (ctx, v, o) {
      var P = lerpPos(o, v);
      // a picked-up gift shrinks away in 0.2 s (FX flies its icon to the HUD) instead of swelling to 2x over the dog
      var s = o.used ? Math.max(0.2, 1 - o.t * 3.5) : 1, a = o.used ? Math.max(0, 1 - o.t / 0.2) : 1;
      if (a <= 0) return;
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
      rocketFlame(ctx, v.t, 46, o.seed);   // idling engine, ready to go
      blit(ctx, rocketSprite());
    },
    ghostDog: function (ctx, v, o) {
      // the ghost of an angel dog: a pale, glowing, translucent pup with wings + halo, bobbing in the sky
      var P = lerpPos(o, v), t = v.t, a = o.fade == null ? 1 : o.fade;
      if (a <= 0.01) return;
      at(ctx, v, P[0], P[1] + Math.sin(t * 1.6 + o.seed) * 18);
      // heavenly glow
      ctx.globalCompositeOperation = 'lighter';
      glowDisc(ctx, 0, -10, 210, '200,225,255', 0.5 * a * (0.85 + 0.15 * Math.sin(t * 3)));
      glowDisc(ctx, 0, -10, 120, '255,245,210', 0.35 * a);
      ctx.globalCompositeOperation = 'source-over';
      // the dog itself, rendered once into a buffer so it can be tinted ghost-pale and drawn see-through
      var dog = DL.Dogs && DL.Dogs.get ? DL.Dogs.get(o.dogId) : null;
      if (dog) {
        var gb = ghostBuf(ctx), gc = gb.ctx;
        gc.setTransform(1, 0, 0, 1, 0, 0); gc.clearRect(0, 0, gb.c.width, gb.c.height);
        gc.globalCompositeOperation = 'source-over'; gc.globalAlpha = 1;
        gc.setTransform(1.5, 0, 0, 1.5, gb.c.width / 2, gb.c.height * 0.56);
        try { DL.Dogs.drawDog(gc, dog, { t: t, mode: 'fly', flap: 0.5 + 0.5 * Math.sin(t * 4), wings: true, expr: 'happy', mouth: 'grin' }); } catch (e) {}
        gc.setTransform(1, 0, 0, 1, 0, 0);
        gc.globalCompositeOperation = 'source-atop';
        var tg = gc.createLinearGradient(0, 0, 0, gb.c.height);
        tg.addColorStop(0, 'rgba(240,248,255,0.78)'); tg.addColorStop(1, 'rgba(190,215,255,0.7)');
        gc.fillStyle = tg; gc.fillRect(0, 0, gb.c.width, gb.c.height);
        gc.globalCompositeOperation = 'source-over';
        if (gb.gl) ctx.popTarget();
        ctx.globalAlpha = a * (0.62 + 0.12 * Math.sin(t * 2.3));
        ctx.drawImage(gb.c, -gb.c.width / 2, -gb.c.height * 0.56);
        ctx.globalAlpha = 1;
      }
      // wispy ghost tail trailing behind
      ctx.globalCompositeOperation = 'lighter';
      for (var k = 0; k < 5; k++) {
        var wx = -120 - k * 45, wy = 20 + Math.sin(t * 3 + k) * 14;
        glowDisc(ctx, wx, wy, 46 - k * 7, '210,230,255', 0.22 * a * (1 - k / 5));
      }
      ctx.globalCompositeOperation = 'source-over';
      if (o.phase === 'drift' && a > 0.5) {
        ctx.globalAlpha = Math.min(1, (a - 0.5) * 2);
        ctx.font = '900 26px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(30,45,90,0.7)'; ctx.strokeText('woof...?', 0, -200);
        ctx.fillStyle = '#e7f0ff'; ctx.fillText('woof...?', 0, -200);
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
      if (o.variant === 'mud') { drawMudLip(ctx, v, o); return; }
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
    satellite: function (ctx, v, o) {
      var P = lerpPos(o, v);
      at(ctx, v, P[0], P[1]);
      sunGlint(ctx, v, o.seed, 200);
      if (o.phase !== 'knocked') satWarn(ctx, v, o, 250 * (o.sc || 1));
      ctx.save(); ctx.rotate(-o.ang);
      if (o.phase === 'knocked') ctx.globalAlpha = Math.max(0, 1 - o.t / 6);
      if (o.debris) { ctx.scale(o.sc * 1.6, o.sc * 1.6); blit(ctx, debrisSprite(o.v || 0)); }
      else blit(ctx, satelliteSprite(o.v || 0));
      // blinking nav light
      if (o.phase !== 'knocked' && !o.debris && Math.sin(v.t * 5 + o.seed) > 0.4) {
        ctx.fillStyle = '#ff4d4d'; ctx.shadowColor = '#ff4d4d'; ctx.shadowBlur = 16;
        ctx.beginPath(); ctx.arc(-46, -40, 6, 0, TAU); ctx.fill();
      }
      ctx.restore();
      if (o.phase === 'knocked' && o.t < 1.2 && Math.random() < 0.5) {
        ctx.fillStyle = '#fff3bf'; ctx.beginPath(); ctx.arc(rnd(-60, 60), rnd(-40, 40), rnd(3, 8), 0, TAU); ctx.fill();
      }
    },
    truck: function (ctx, v, o) {
      // Falkbuilt flatbed on the Trans-Canada: orange cab facing east, a load of white cladding panels and long
      // aluminium horizontals strapped down, the horizontals sticking out past the tail with a red safety flag
      var P = lerpPos(o, v);
      at(ctx, v, P[0], P[1]);
      blit(ctx, truckSprite());
      var wr = v.t * o.vx / 26;
      for (var k = 0; k < 4; k++) {
        var wx = [-420, -330, -60, 210][k];
        ctx.save(); ctx.translate(wx, -26); ctx.rotate(wr);
        ctx.fillStyle = '#212529'; ctx.beginPath(); ctx.arc(0, 0, 30, 0, TAU); ctx.fill();
        ctx.fillStyle = '#adb5bd'; ctx.beginPath(); ctx.arc(0, 0, 13, 0, TAU); ctx.fill();
        ctx.strokeStyle = '#495057'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(-11, 0); ctx.lineTo(11, 0); ctx.moveTo(0, -11); ctx.lineTo(0, 11); ctx.stroke();
        ctx.restore();
      }
      // flapping flag on the overhanging horizontals
      var fl = Math.sin(v.t * 14) * 6;
      ctx.fillStyle = '#e03131'; ctx.beginPath(); ctx.moveTo(-612, -150); ctx.lineTo(-650, -148 + fl); ctx.lineTo(-646, -118 + fl * 0.6); ctx.lineTo(-612, -122); ctx.closePath(); ctx.fill();
    },
    hay: function (ctx, v, o) {
      at(ctx, v, o.x, 0);
      var b = o.phase === 'boing' ? Math.sin(o.t * 26) * Math.max(0, 1 - o.t * 1.8) : 0;
      ctx.scale(1 + b * 0.08, 1 - b * 0.16);
      blit(ctx, haySprite(o.n === 3 ? 3 : 2));
      if (o.used && o.phase !== 'boing') { ctx.globalAlpha = 0.35; ctx.fillStyle = '#e8c56a'; ctx.fillRect(-110, -8, 220, 8); }
    },
    pine: function (ctx, v, o) {
      at(ctx, v, o.x, 0);
      ctx.rotate(Math.sin(o.t * 9) * o.sway * 0.07);
      var sq = o.used ? Math.max(0, 1 - o.t * 2.5) : 0;
      ctx.scale(1 + sq * 0.05, 1 - sq * 0.06);
      blit(ctx, pineSprite());
    },
    skijump: function (ctx, v, o) { at(ctx, v, o.x, 0); drawSkiJump(ctx, v.t, o); },
    station: function (ctx, v, o, w) { at(ctx, v, o.x, o.y); drawStation(ctx, v.t, o, w); },
    lake: function (ctx, v, o) { at(ctx, v, o.x, 0); drawLake(ctx, v.t, o); },
    gondola: function (ctx, v, o, w) { at(ctx, v, o.x, 0); drawGondola(ctx, v.t, o, w, v); },
    icecastle: function (ctx, v, o) { at(ctx, v, o.x, 0); drawIceCastle(ctx, v.t, o); },
    bear: function (ctx, v, o) {
      at(ctx, v, o.x, 0);
      var kick = o.phase === 'kick' ? Math.min(1, o.t / 0.18) * Math.max(0, 1 - Math.max(0, o.t - 0.5) / 0.7) : 0;
      var ram = o.variant === 'ram';
      if (ram) drawRam(ctx, v.t + (o.seed || 0), { kick: kick, ready: o.phase === 'ready' });
      else drawBear(ctx, v.t + (o.seed || 0), { kick: kick, ready: o.phase === 'ready' });
      if (o.phase === 'ready') {
        // "land here" marker bobbing above the bear
        var by = (ram ? -330 : -470) + Math.sin(v.t * 6) * 14, lbl = ram ? 'LAND ON THE RAM!' : 'LAND ON THE BEAR!';
        ctx.fillStyle = 'rgba(255,212,59,' + (0.75 + 0.25 * Math.sin(v.t * 10)) + ')'; ctx.strokeStyle = '#5c3b14'; ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(-34, by - 40); ctx.lineTo(34, by - 40); ctx.lineTo(34, by); ctx.lineTo(58, by); ctx.lineTo(0, by + 50); ctx.lineTo(-58, by); ctx.lineTo(-34, by); ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.font = '900 30px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = 7; ctx.strokeStyle = 'rgba(60,30,5,0.85)'; ctx.strokeText(lbl, 0, by - 70);
        ctx.fillStyle = '#ffe8a3'; ctx.fillText(lbl, 0, by - 70);
      }
    },
    spaceRocket: function (ctx, v, o) {
      var P = o.phase === 'ride' ? [v.player.x + (o.offX || 0), v.player.y + (o.offY || 0)] : lerpPos(o, v);
      at(ctx, v, P[0], P[1], T.spaceRocket.len / 1080);
      ctx.rotate(Math.PI / 2 - o.ang);
      srFlame(ctx, v.t + o.seed * 0.01, o.phase === 'ride' ? 1.3 : o.phase === 'leave' ? 1.5 : 1);
      blit(ctx, spaceRocketSprite());
      // blinking nav light on the nose
      if ((v.t * 1.3 + o.seed * 0.01) % 1 < 0.14) glowDisc(ctx, 0, -500, 34, '255,80,80', 0.95);
    },
    helicopter: function (ctx, v, o) {
      var P = o.phase === 'tow' ? heliTowAt(o, v.player.x, v.player.y, o.t) : lerpPos(o, v);
      at(ctx, v, P[0], P[1], T.heli.scale);
      var tilt = o.phase === 'tow' ? 0.16 : o.phase === 'leave' ? 0.1 : 0.05 + Math.sin(v.t * 1.1 + o.seed) * 0.03;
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
      if (o.variant === 'moose') drawMoose(ctx, v.t + o.seed, { kick: kick, ready: o.phase === 'ready' });
      else drawReindeer(ctx, v.t + o.seed, { kick: kick, ready: o.phase === 'ready', red: o.seed % 4 === 3, scarf: '#d62828' });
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
      // elves either side hold the frame: wave the dog in, then let go, cheer and hop on a bounce
      var hop = boing ? Math.abs(Math.sin(bt * 9)) * 34 * Math.max(0, 1 - bt / 0.9) : 0;
      for (var e = -1; e <= 1; e += 2) {
        ctx.save(); ctx.translate(e * 190, 0);
        drawElf(ctx, v.t + o.seed + e, boing ? 'boing' : o.near ? 'near' : 'idle', e, hop * (e > 0 ? 1 : 0.85));
        ctx.restore();
      }
    },
    chinook: function (ctx, v, o) {
      // Chinook updraft: a compact pocket of warm rising air about the size of a storm cloud (not a full-height
      // column): soft orange glow, rising chevrons + swirling maple leaves inside, a small warm-lit arch cloud on top.
      // (variant 'ridge': the mountains' ridge updraft, same lift: cool blue-white with snow plumes, lenticular cap)
      var P = lerpPos(o, v), hw = o.w / 2, hh = o.h / 2, t = v.t, ridge = o.variant === 'ridge';
      at(ctx, v, P[0], P[1] + Math.sin(t * 0.9 + o.seed) * 8);
      // warm glow body
      var g = ctx.createRadialGradient(0, 20, 30, 0, 0, hw * 1.05);
      if (ridge) { g.addColorStop(0, 'rgba(120,180,255,0.4)'); g.addColorStop(0.6, 'rgba(100,160,240,0.22)'); g.addColorStop(1, 'rgba(90,150,235,0)'); }
      else { g.addColorStop(0, 'rgba(255,170,80,0.42)'); g.addColorStop(0.6, 'rgba(255,150,60,0.24)'); g.addColorStop(1, 'rgba(255,140,50,0)'); }
      ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(0, 0, hw * 1.05, hh * 1.05, 0, 0, TAU); ctx.fill();
      // inside the pocket: rising chevrons and heat shimmer (clipped to the ellipse)
      ctx.save(); ctx.beginPath(); ctx.ellipse(0, 0, hw * 0.92, hh * 0.92, 0, 0, TAU); ctx.clip();
      var sp = 150, off = (t * 330) % sp;
      ctx.fillStyle = ridge ? 'rgba(240,248,255,0.75)' : 'rgba(255,240,210,0.7)'; ctx.strokeStyle = ridge ? 'rgba(40,90,160,0.55)' : 'rgba(214,100,20,0.5)'; ctx.lineWidth = 3;
      ctx.beginPath();
      for (var col = -1; col <= 1; col++) {
        var cxw = col * hw * 0.42, stg = col === 0 ? sp / 2 : 0;
        for (var yy = hh + off + stg; yy > -hh - sp; yy -= sp) {
          var Y = yy - sp, chw = 38, chh = 24, th = 12;
          ctx.moveTo(cxw - chw, Y + chh); ctx.lineTo(cxw, Y); ctx.lineTo(cxw + chw, Y + chh); ctx.lineTo(cxw + chw, Y + chh + th); ctx.lineTo(cxw, Y + th); ctx.lineTo(cxw - chw, Y + chh + th); ctx.closePath();
        }
      }
      ctx.fill(); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,248,230,0.3)'; ctx.lineWidth = 3;
      for (var sh = 0; sh < 4; sh++) {
        var sx0 = -hw * 0.62 + sh * hw * 0.41;
        ctx.beginPath();
        for (var y3 = hh; y3 > -hh; y3 -= 30) { var X3 = sx0 + Math.sin(y3 / 45 - t * 5 + sh * 1.7) * 12; if (y3 === hh) ctx.moveTo(X3, y3); else ctx.lineTo(X3, y3); }
        ctx.stroke();
      }
      ctx.restore();
      // a small whirl of maple leaves spiralling up through the pocket (snow plumes in a ridge updraft)
      if (ridge) {
        ctx.fillStyle = '#ffffff'; ctx.strokeStyle = 'rgba(60,100,160,0.6)'; ctx.lineWidth = 2;
        for (var sn = 0; sn < 10; sn++) {
          var sph = (t * 0.6 + sn / 10) % 1, sa = sph * TAU * 1.3 + sn * 0.9;
          ctx.globalAlpha = Math.min(1, Math.sin(sph * Math.PI) * 1.6);
          ctx.beginPath(); ctx.arc(Math.cos(sa) * hw * 0.55, hh * 0.8 - sph * hh * 1.7, 7 + (sn % 3) * 3, 0, TAU); ctx.fill(); ctx.stroke();
        }
        ctx.globalAlpha = 1;
        // lenticular cloud cap (the mountain-wave cloud)
        ctx.fillStyle = '#f8fbff'; ctx.strokeStyle = 'rgba(70,110,170,0.75)'; ctx.lineWidth = 3;
        for (var lc = 0; lc < 2; lc++) { ctx.beginPath(); ctx.ellipse(lc * 30 - 15, -hh + 6 - lc * 26, hw * (0.95 - lc * 0.3), 24 - lc * 4, 0, 0, TAU); ctx.fill(); ctx.stroke(); }
        ctx.font = '900 30px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(15,40,80,0.8)'; ctx.strokeText('RIDGE LIFT ↑', 0, hh + 26);
        ctx.fillStyle = '#d0ebff'; ctx.fillText('RIDGE LIFT ↑', 0, hh + 26);
        return;
      }
      for (var ln = 0; ln < 6; ln++) {
        var ph = (t * 0.55 + ln / 6) % 1, ang = ph * TAU * 1.5 + ln * 1.1;
        ctx.save();
        ctx.translate(Math.cos(ang) * hw * 0.55 * (0.6 + 0.4 * Math.sin(ln)), hh * 0.8 - ph * hh * 1.7);
        ctx.rotate(Math.sin(t * 3 + ln) * 0.9);
        ctx.globalAlpha = Math.min(1, Math.sin(ph * Math.PI) * 1.6);
        ctx.scale(0.75, 0.75);
        blit(ctx, leafSprite(ln % 4));
        ctx.restore();
      }
      // warm arch cloud capping the pocket
      archCloud(ctx, 0, -hh + 10, o.w * 1.05, 0.75, 1, t);
      // label
      ctx.font = '900 30px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(90,35,0,0.75)'; ctx.strokeText('CHINOOK ↑', 0, hh + 26);
      ctx.fillStyle = '#ffd8a8'; ctx.fillText('CHINOOK ↑', 0, hh + 26);
    },
    wind: function (ctx, v, o) {
      // Arctic wind: an organic icy gust instead of a box. A soft icy-blue mist (overlapping puffs) whose edge is a
      // lumpy, rolling frost-cloud rim with a billowing front at the east (entry) edge, curling gust ribbons streaming
      // east against the flight, swirling snow + spinning ice crystals that thin out toward the wavy edge; snowflake
      // emblem at the entry edge, Old Man Winter blowing from the west edge. Gameplay zone = the o.w x o.h rectangle.
      var z = v.z, t = v.t, sd = o.seed % 97, zl = o.x - o.w / 2, zr = o.x + o.w / 2, zb = o.y - o.h / 2, zt = o.y + o.h / 2;
      var vl = v.left - 320, vr = v.right + 320, vb = v.bottom - 320, vt = v.top + 320;
      if (zr + 400 < v.left || zl - 400 > v.right || zt + 400 < v.bottom || zb - 400 > v.top) return;
      var fe = Math.min(340, Math.min(o.w, o.h) * 0.3);
      // soft "insideness": 0 at the wobbly zone edge -> 1 deeper than fe inside (fades snow / ribbons out at the edge)
      function inside(x, y) {
        var wob = Math.sin(x * 0.0041 + y * 0.0029 + t * 0.7 + sd) * 55 + Math.sin(y * 0.0093 - t * 0.55 + sd) * 30;
        return U.smoothstep(0, fe, Math.min(x - zl, zr - x, y - zb, zt - y) + wob - 30);
      }
      var i, j, k, q;
      // 1) icy mist body: soft puffs on a jittered grid, slowly breathing; edge puffs pulled in so the tint feathers out
      var cell = U.clamp(Math.min(o.w, o.h) / 3, 240, 480), nx = Math.max(1, Math.round(o.w / cell)), ny = Math.max(1, Math.round(o.h / cell));
      var cw = o.w / nx, ch = o.h / ny, pspr = windPuffSprite();
      // (drawn into a quarter-resolution buffer and scaled up once: the soft mist looks the same, the overdraw of
      //  dozens of big translucent puffs would otherwise eat the fill rate on software / HiDPI canvases)
      var MS = 4, mg = 420;
      var bx0 = Math.max(0, Math.floor(v.sx(zl - mg) / MS)), bx1 = Math.min(Math.ceil(v.w / MS), Math.ceil(v.sx(zr + mg) / MS));
      var by0 = Math.max(0, Math.floor(v.sy(zt + mg) / MS)), by1 = Math.min(Math.ceil(v.h / MS), Math.ceil(v.sy(zb - mg) / MS));
      if (bx1 > bx0 && by1 > by0) {
        var mb = mistBuffer(Math.ceil(v.w / MS) + 2, Math.ceil(v.h / MS) + 2, 0, ctx), mc = mb.ctx;
        mc.setTransform(1, 0, 0, 1, 0, 0); if (!mb.gl) mc.clearRect(bx0, by0, bx1 - bx0, by1 - by0);
        for (i = 0; i < nx; i++) for (j = 0; j < ny; j++) {
          var pr = Math.max(cw, ch) * (0.9 + windHash(i, j, sd + 5) * 0.35) * (1 + 0.05 * Math.sin(t * 0.9 + i + j * 2));
          var px = zl + (i + 0.5) * cw + (windHash(i, j, sd) - 0.5) * cw * 0.5 + Math.sin(t * 0.45 + i * 1.7 + j) * cw * 0.07;
          var py = zb + (j + 0.5) * ch + (windHash(j, i, sd + 3) - 0.5) * ch * 0.5 + Math.cos(t * 0.38 + j * 1.3 + i) * ch * 0.06;
          px = U.clamp(px, zl + pr * 0.42, zr - pr * 0.42); py = U.clamp(py, zb + pr * 0.36, zt - pr * 0.36);
          if (px + pr < vl || px - pr > vr || py + pr < vb || py - pr > vt) continue;
          var ks = pr * z / 64 / MS;
          mc.setTransform(ks, 0, 0, ks * 0.82, v.sx(px) / MS, v.sy(py) / MS);
          mc.drawImage(pspr.c, -pspr.ax, -pspr.ay, pspr.w, pspr.h);
        }
        mc.setTransform(1, 0, 0, 1, 0, 0);
        if (mb.gl) ctx.popTarget();
        ctx.drawImage(mb.c, bx0, by0, bx1 - bx0, by1 - by0, bx0 * MS, by0 * MS, (bx1 - bx0) * MS, (by1 - by0) * MS);
      }
      // 2) frost-cloud rim: lumpy billows walked around the edge (bigger, denser rolling front on the east/entry side,
      //    wispy gaps on top and bottom), each bobbing and rolling a little so the silhouette keeps changing
      var per = 2 * (o.w + o.h), nRim = Math.max(10, Math.round(per / 170)), bil = [], rx0 = 1e9, rx1 = -1e9, ry0 = 1e9, ry1 = -1e9;
      for (q = 0; q < nRim; q++) {
        var u = (q + 0.5) / nRim * per, bx, by, nxn, nyn, side;
        if (u < o.w) { bx = zl + u; by = zb; nxn = 0; nyn = 1; side = 0; }
        else if ((u -= o.w) < o.h) { bx = zr; by = zb + u; nxn = -1; nyn = 0; side = 1; }
        else if ((u -= o.h) < o.w) { bx = zr - u; by = zt; nxn = 0; nyn = -1; side = 2; }
        else { u -= o.w; bx = zl; by = zt - u; nxn = 1; nyn = 0; side = 3; }
        var hq = windHash(q, 7, sd), front = side === 3;
        if (!front && hq < 0.22) continue; // gaps: a broken, natural edge
        var wave = Math.sin(q * 0.9 + sd + t * 0.5) * 0.5 + 0.5;
        var br = (front ? 170 + hq * 120 : 95 + hq * 120 + wave * 50) * (1 + 0.07 * Math.sin(t * 1.3 + q * 2.3));
        var inset = br * ((front ? 0.15 : 0.35) + windHash(q, 9, sd) * 0.35) - (front ? Math.sin(t * 1.6 + q * 1.1) * 45 : 0);
        var slide = Math.sin(t * 0.7 + q * 1.9) * 40;
        bx += nxn * inset + nyn * slide; by += nyn * inset + nxn * slide;
        var BX = v.sx(bx), BY = v.sy(by), BR = br * z * 1.4;
        if (BX + BR < 0 || BX - BR > v.w || BY + BR < 0 || BY - BR > v.h) continue;
        bil.push(BX, BY, br * z / 80, q % 2 ? -1 : 1, front ? 0.92 : 0.7 + wave * 0.2, (q + sd) % 4);
        rx0 = Math.min(rx0, BX - BR); rx1 = Math.max(rx1, BX + BR); ry0 = Math.min(ry0, BY - BR); ry1 = Math.max(ry1, BY + BR);
      }
      if (bil.length) {
        // (drawn into a half-resolution buffer over just the billows' screen box, then scaled up once)
        var RS = 2;
        rx0 = Math.max(0, Math.floor(rx0 / RS)); rx1 = Math.min(Math.ceil(v.w / RS), Math.ceil(rx1 / RS));
        ry0 = Math.max(0, Math.floor(ry0 / RS)); ry1 = Math.min(Math.ceil(v.h / RS), Math.ceil(ry1 / RS));
        if (rx1 > rx0 && ry1 > ry0) {
          var rb = mistBuffer(Math.ceil(v.w / RS) + 2, Math.ceil(v.h / RS) + 2, 1, ctx), rc2 = rb.ctx;
          rc2.setTransform(1, 0, 0, 1, 0, 0); rc2.globalAlpha = 1; if (!rb.gl) rc2.clearRect(rx0, ry0, rx1 - rx0, ry1 - ry0);
          for (q = 0; q < bil.length; q += 6) {
            var bsp = windBillowSprite(bil[q + 5]), kb = bil[q + 2] / RS;
            rc2.setTransform(kb * bil[q + 3], 0, 0, kb, bil[q] / RS, bil[q + 1] / RS);
            rc2.globalAlpha = bil[q + 4];
            rc2.drawImage(bsp.c, -bsp.ax, -bsp.ay, bsp.w, bsp.h);
          }
          rc2.setTransform(1, 0, 0, 1, 0, 0); rc2.globalAlpha = 1;
          if (rb.gl) ctx.popTarget();
          ctx.drawImage(rb.c, rx0, ry0, rx1 - rx0, ry1 - ry0, rx0 * RS, ry0 * RS, (rx1 - rx0) * RS, (ry1 - ry0) * RS);
        }
      }
      // 3) curling gust ribbons: long tapered streamlines flowing east (screen left), each ending in a curl
      var RH = 230, CW = 1150, yb0 = Math.max(zb, vb), yt0 = Math.min(zt, vt);
      var WPX = DRAW_BACK._wpx || (DRAW_BACK._wpx = new Float64Array(28));
      var WPY = DRAW_BACK._wpy || (DRAW_BACK._wpy = new Float64Array(28));
      var WLX = DRAW_BACK._wlx || (DRAW_BACK._wlx = new Float64Array(28));
      var WLY = DRAW_BACK._wly || (DRAW_BACK._wly = new Float64Array(28));
      var WRX = DRAW_BACK._wrx || (DRAW_BACK._wrx = new Float64Array(28));
      var WRY = DRAW_BACK._wry || (DRAW_BACK._wry = new Float64Array(28));
      ctx.fillStyle = '#f8fcff';
      for (var row = Math.max(0, Math.floor((yb0 - zb) / RH) - 1); zb + row * RH < yt0 + RH; row++) {
        var hs = windHash(row, 3, sd), ly = zb + (row + 0.5) * RH + (hs - 0.5) * 100;
        if (ly < zb + 60 || ly > zt - 60) continue;
        var spd = 1150 + hs * 500, Lr = 480 + windHash(row, 4, sd) * 340, amp = 30 + hs * 45, lam = 230 + windHash(row, 5, sd) * 150;
        var rc = 34 + hs * 30, W = Math.max(9 + hs * 9, 2.6 / z);
        for (var hx = zl - Lr - ((t * spd + hs * CW * 5) % CW); hx < zr; hx += CW) {
          if (hx + Lr < vl || hx - 2 * rc > vr) continue;
          var N = 18, n = 28;
          for (k = 0; k <= N; k++) { var xx = hx + Lr * (1 - k / N); WPX[k] = xx; WPY[k] = ly + amp * Math.sin(xx / lam + t * 2.4 + hs * 6); }
          var hy = WPY[N], cx0 = hx, cy0 = hy + rc;
          for (k = 1; k <= 9; k++) { var th = -Math.PI / 2 - k / 9 * Math.PI * 1.45, rk = rc * (1 - 0.5 * k / 9); WPX[N + k] = cx0 + Math.cos(th) * rk; WPY[N + k] = cy0 + Math.sin(th) * rk; }
          var vis = 0;
          for (k = 0; k < n; k++) {
            var k0 = k > 0 ? k - 1 : 0, k1 = k < n - 1 ? k + 1 : n - 1;
            var dx = WPX[k1] - WPX[k0], dy = WPY[k1] - WPY[k0], dl = Math.hypot(dx, dy) || 1;
            var sK = k / (n - 1), m = inside(WPX[k], WPY[k]), wk = W * Math.pow(Math.sin(Math.PI * Math.min(1, sK * 1.08)), 0.75) * m * 0.5;
            if (m > vis) vis = m;
            var nxw = dy / dl * wk, nyw = dx / dl * wk;
            WLX[k] = v.sx(WPX[k] - nxw); WLY[k] = v.sy(WPY[k] + nyw);
            WRX[k] = v.sx(WPX[k] + nxw); WRY[k] = v.sy(WPY[k] - nyw);
          }
          if (vis < 0.05) continue;
          ctx.globalAlpha = 0.55 + 0.35 * hs;
          if (ctx.isGL) {
            ctx.fillRibbon(WLX, WLY, WRX, WRY, n);
          } else {
            ctx.beginPath(); ctx.moveTo(WLX[0], WLY[0]);
            for (k = 1; k < n; k++) ctx.lineTo(WLX[k], WLY[k]);
            for (k = n - 1; k >= 0; k--) ctx.lineTo(WRX[k], WRY[k]);
            ctx.closePath(); ctx.fill();
          }
        }
      }
      ctx.globalAlpha = 1;
      // 4) swirling snow (tiny tails along the gust) + slowly spinning six-armed ice crystals
      var FR = 115, FS = 330;
      var dots = DRAW_BACK._wdots || (DRAW_BACK._wdots = []);
      var tails = DRAW_BACK._wtails || (DRAW_BACK._wtails = []);
      var xtal = DRAW_BACK._wxtal || (DRAW_BACK._wxtal = []);
      dots.length = 0; tails.length = 0; xtal.length = 0;
      for (row = Math.max(0, Math.floor((yb0 - zb) / FR) - 1); zb + row * FR < yt0 + FR; row++) {
        var h2 = windHash(row, 11, sd), fy0 = zb + (row + h2) * FR, fsp = 1300 + h2 * 650, sh = t * fsp + h2 * FS * 7;
        for (var kf = Math.floor((sh + zl - 400) / FS); kf * FS - sh < zr + 400; kf++) {
          var fx0 = kf * FS - sh + windHash(kf, row, sd) * FS * 0.6;
          var ph = windHash(kf, row + 31, sd), sw = 30 + ph * 70, an = t * (1.6 + ph * 2.2) + ph * TAU;
          var X = fx0 + Math.cos(an) * sw, Y = fy0 + Math.sin(an) * sw * 0.8 + Math.sin(fx0 * 0.004 + t * 1.3) * 38;
          if (X < vl || X > vr || Y < vb || Y > vt) continue;
          var mm = inside(X, Y);
          if (mm < 0.04) continue;
          var SX = v.sx(X), SY = v.sy(Y);
          if (((kf % 6) + 6) % 6 === 0) xtal.push(SX, SY, Math.max(4, (13 + ph * 9) * z) * mm, t * (0.8 + ph) + ph * 9);
          else { dots.push(SX, SY, Math.max(1.4, (4 + ph * 4.5) * z) * mm); tails.push(SX, SY, Math.max(6, (90 + ph * 60) * z) * mm); }
        }
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = Math.max(1, 2.6 * z); ctx.lineCap = ctx.isGL ? 'butt' : 'round';
      ctx.beginPath();
      for (k = 0; k < tails.length; k += 3) { ctx.moveTo(tails[k], tails[k + 1]); ctx.lineTo(tails[k] + tails[k + 2], tails[k + 1] - 2); }
      ctx.stroke();
      if (ctx.isGL) {
        var sdSpr = snowDotSprite().c;
        for (k = 0; k < dots.length; k += 3) { var dr = dots[k + 2] * 1.2; ctx.drawImage(sdSpr, dots[k] - dr, dots[k + 1] - dr, dr * 2, dr * 2); }
        var xSpr = xtalSprite();
        for (k = 0; k < xtal.length; k += 4) {
          var cr2 = xtal[k + 2] / 27;
          ctx.save(); ctx.translate(xtal[k], xtal[k + 1]); ctx.rotate(xtal[k + 3]);
          ctx.drawImage(xSpr.c, -xSpr.ax * cr2, -xSpr.ay * cr2, xSpr.w * cr2, xSpr.h * cr2);
          ctx.restore();
        }
      } else {
        ctx.fillStyle = '#ffffff'; ctx.beginPath();
        for (k = 0; k < dots.length; k += 3) { ctx.moveTo(dots[k] + dots[k + 2], dots[k + 1]); ctx.arc(dots[k], dots[k + 1], dots[k + 2], 0, TAU); }
        ctx.fill();
        ctx.strokeStyle = 'rgba(240,250,255,0.95)'; ctx.lineWidth = Math.max(1, 2.2 * z); ctx.beginPath();
        for (k = 0; k < xtal.length; k += 4) {
          var cxs = xtal[k], cys = xtal[k + 1], cr = xtal[k + 2], ca = xtal[k + 3];
          for (var arm = 0; arm < 6; arm++) {
            var aa = ca + arm * Math.PI / 3, ux = Math.cos(aa), uy = Math.sin(aa), mx = cxs + ux * cr * 0.55, my = cys + uy * cr * 0.55;
            ctx.moveTo(cxs, cys); ctx.lineTo(cxs + ux * cr, cys + uy * cr);
            ctx.moveTo(mx, my); ctx.lineTo(mx + Math.cos(aa + 0.75) * cr * 0.32, my + Math.sin(aa + 0.75) * cr * 0.32);
            ctx.moveTo(mx, my); ctx.lineTo(mx + Math.cos(aa - 0.75) * cr * 0.32, my + Math.sin(aa - 0.75) * cr * 0.32);
          }
        }
        ctx.stroke();
      }
      // 5) snowflake emblem at the east (entry) edge + Old Man Winter blowing from the west edge
      if (o.w > 900) {
        var ex = v.sx(zl + 170), eyc = v.sy(U.clamp(o.y, Math.max(zb + 170, v.bottom + 200 / z), Math.min(zt - 170, v.top - 200 / z)));
        snowflakeEmblem(ctx, ex, eyc, Math.max(16, 70 * z), t);
      }
      at(ctx, v, zr - 60, o.y + o.h * 0.18, 1.25 + 0.04 * Math.sin(t * 5));
      blit(ctx, windFaceSprite());
    },
    lane: function (ctx, v, o, w) {
      // boost lane: a glowing golden ribbon through the gifts, chevrons flowing toward the prize
      var pts = o.pts, fade = 1 - (o.done || 0);
      if (!pts || !pts.length || fade <= 0) return;
      var n = pts.length;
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
        var label = 'ROCKET!'; // pickups are rockets only (no FIREWORK! label)
        ctx.strokeText(label, X, Y - pr * 1.35); ctx.fillText(label, X, Y - pr * 1.35);
        ctx.textBaseline = 'alphabetic';
      }
      ctx.globalAlpha = 1;
    },
    hole: function (ctx, v, o) {
      var z = v.z, cx = v.sx(o.x), cy = v.sy(0) + 6 * z, rx = o.w / 2 * z, ry = 32 * z;
      if (o.variant === 'mud') { drawMudPatch(ctx, v, o, z, cx, cy, rx, ry); drawHoleWarn(ctx, v, o, z, cx, cy, rx, ry, 'MUD'); return; }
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
      drawHoleWarn(ctx, v, o, z, cx, cy, rx, ry, 'THIN ICE');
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

  // things strapped to the dog: the rocket while boosting
  function drawAttached(ctx, v, w) {
    var p = w.player;
    if (!p.boost || p.boost.kind !== 'rocket' || DL.Game.state !== 'flight') return;
    ctx.save();
    at(ctx, v, v.player.x, v.player.y, 0.62 * (DL.Dogs.heroScale ? DL.Dogs.heroScale(v) : 1)); // grows with the hero at altitude
    ctx.rotate(-v.player.angle);
    ctx.translate(-22, -26);
    ctx.rotate(Math.PI / 2);
    var spr = rocketSprite();
    rocketFlame(ctx, v.t, 170, 0);   // full-thrust exhaust out of the engine bell
    blit(ctx, spr);
    ctx.restore();
  }

  // landing-path warning on a hole: pulsing red rings + a flashing label (THIN ICE! / MUD!), stronger when the dog
  // would land in it
  function drawHoleWarn(ctx, v, o, z, cx, cy, rx, ry, label) {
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
      var lbl = o.danger ? label + '!' : label;
      ctx.lineWidth = Math.max(3, fs * 0.2); ctx.strokeStyle = '#ffffff'; ctx.strokeText(lbl, cx, ly);
      ctx.fillStyle = o.danger && pulse > 0.5 ? '#ff1f1f' : '#c92a2a'; ctx.fillText(lbl, cx, ly);
      ctx.textBaseline = 'alphabetic'; ctx.globalAlpha = 1;
    }
  }
  // irregular outline of a mud patch: an ellipse with seeded lumps and bays (k scales it; a0..a1 = the arc, y down)
  function mudShape(o, a) {
    var s = (o.seed || 1) * 0.731, c = Math.cos(a);
    var lump = 0.16 * Math.sin(2 * a + s) + 0.1 * Math.sin(3 * a + s * 1.7) + 0.07 * Math.sin(5 * a + s * 2.3) + 0.04 * Math.sin(8 * a + s * 3.1);
    return 1 + lump * (1 - 0.6 * c * c);   // calmer at the left / right ends: the drawn edges stay close to the real hole
  }
  function mudPath(ctx, o, cx, cy, rx, ry, k, a0, a1, open) {
    var n = 36, full = a1 == null;
    if (full) { a0 = 0; a1 = TAU; }
    if (!open) ctx.beginPath();
    for (var i = 0; i <= n; i++) {
      var a = a0 + (a1 - a0) * i / n, m = mudShape(o, a) * k;
      var x = cx + Math.cos(a) * rx * m, y = cy + Math.sin(a) * ry * m * (0.85 + 0.15 * mudShape(o, a + 1.9));
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    if (full) ctx.closePath();
  }
  // mud patch (hole variant 'mud'): a churned, lumpy brown bog in the snow with a muddy apron, slow bubbles and
  // tyre ruts. Two visual-only easter eggs, no text: a glass wall panel in an aluminium frame sinking in the bog,
  // and a pair of T-shaped survey stakes on the far rim (dirt + TT)
  function drawMudPatch(ctx, v, o, z, cx, cy, rx, ry) {
    var t = v.t + (o.seed || 0) * 0.013;
    // splattered apron: brown flecks + slush on the snow around it
    ctx.fillStyle = 'rgba(122,88,56,0.45)'; mudPath(ctx, o, cx, cy, rx * 1.25, ry * 1.55, 1); ctx.fill();
    ctx.fillStyle = '#7a5230';
    for (var k = 0; k < 10; k++) {
      var a = k / 10 * TAU + (o.seed || 0), d = 1.18 + ((k * 7) % 5) * 0.09;
      ctx.beginPath(); ctx.ellipse(cx + Math.cos(a) * rx * d, cy + Math.sin(a) * ry * d * 1.1, (6 + (k % 3) * 4) * z, (3 + (k % 2) * 2) * z, a, 0, TAU); ctx.fill();
    }
    // a glazed interior wall panel (aluminium frame) half sunk in the bog: drawn first, the mud swallows its foot
    ctx.save(); ctx.translate(cx - rx * 0.32, cy - ry * 0.1); ctx.rotate(-0.38);
    ctx.fillStyle = 'rgba(180,220,238,0.75)'; ctx.fillRect(-22 * z, -86 * z, 44 * z, 86 * z);
    ctx.strokeStyle = '#868e96'; ctx.lineWidth = Math.max(1, 5 * z); ctx.strokeRect(-22 * z, -86 * z, 44 * z, 86 * z);
    ctx.lineWidth = Math.max(1, 3 * z); ctx.beginPath(); ctx.moveTo(-22 * z, -44 * z); ctx.lineTo(22 * z, -44 * z); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = Math.max(1, 2 * z);
    ctx.beginPath(); ctx.moveTo(-12 * z, -78 * z); ctx.lineTo(4 * z, -60 * z); ctx.stroke();
    ctx.restore();
    // the bog: dark glossy mud
    var g = ctx.createRadialGradient(cx, cy + ry * 0.2, 2, cx, cy, rx);
    g.addColorStop(0, '#2b1a0e'); g.addColorStop(0.55, '#4a3019'); g.addColorStop(1, '#6b4a2b');
    ctx.fillStyle = g; mudPath(ctx, o, cx, cy, rx, ry, 1); ctx.fill();
    // inside the bog only: ruts, sheen, bubbles
    ctx.save(); mudPath(ctx, o, cx, cy, rx, ry, 1); ctx.clip();
    // tyre ruts across it
    ctx.strokeStyle = 'rgba(30,18,8,0.55)'; ctx.lineWidth = Math.max(1, 5 * z);
    ctx.beginPath(); ctx.ellipse(cx, cy - ry * 0.25, rx * 0.92, ry * 0.18, 0, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(cx, cy + ry * 0.3, rx * 0.88, ry * 0.18, 0, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
    // glossy sheen + slow bubbles popping
    ctx.strokeStyle = 'rgba(214,180,140,0.45)'; ctx.lineWidth = Math.max(1, 2 * z);
    ctx.beginPath(); ctx.ellipse(cx - rx * 0.25, cy, rx * 0.3, ry * 0.22, 0, Math.PI * 1.15, Math.PI * 1.7); ctx.stroke();
    for (var b = 0; b < 3; b++) {
      var ph = (t * 0.6 + b * 0.37) % 1, bx = cx + (b - 1) * rx * 0.45 + Math.sin(b * 2.1) * rx * 0.1, by = cy + Math.cos(b * 1.7) * ry * 0.3;
      var br = (3 + ph * 7) * z;
      ctx.strokeStyle = 'rgba(200,160,115,' + (0.8 * (1 - ph)).toFixed(3) + ')'; ctx.lineWidth = Math.max(1, 2 * z);
      ctx.beginPath(); ctx.arc(bx, by - br * 0.4, br, Math.PI, TAU); ctx.stroke();
    }
    ctx.restore();
    // a lost hard hat half sunk in the mud
    var hx = cx + rx * 0.42, hy = cy - ry * 0.05;
    ctx.fillStyle = '#ffd43b'; ctx.strokeStyle = '#3d2a05'; ctx.lineWidth = Math.max(1, 2 * z);
    ctx.beginPath(); ctx.arc(hx, hy, 15 * z, Math.PI, TAU); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillRect(hx - 20 * z, hy - 2 * z, 40 * z, 4 * z);
    // two T-shaped survey stakes with orange flagging on the far rim
    for (var st = 0; st < 2; st++) {
      var sa = -0.55 + st * 0.3, sm = mudShape(o, sa), sx = cx + Math.cos(sa) * rx * sm * 0.98, sy = cy + Math.sin(sa) * ry * sm * 0.9, sh = (54 - st * 8) * z;
      ctx.strokeStyle = '#8d6e4f'; ctx.lineWidth = Math.max(1, 4 * z); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx, sy - sh); ctx.moveTo(sx - 11 * z, sy - sh); ctx.lineTo(sx + 11 * z, sy - sh); ctx.stroke();
      var fl = Math.sin(v.t * 5 + st * 1.3 + (o.seed || 0)) * 3 * z;
      ctx.fillStyle = '#ff6b1a';
      ctx.beginPath(); ctx.moveTo(sx + 2 * z, sy - sh + 4 * z); ctx.lineTo(sx + 16 * z, sy - sh + 8 * z + fl); ctx.lineTo(sx + 2 * z, sy - sh + 12 * z); ctx.closePath(); ctx.fill();
    }
    ctx.lineCap = 'butt';
    // dirty snow lip on the far side
    ctx.strokeStyle = '#e9dccb'; ctx.lineWidth = Math.max(2, 9 * z); ctx.lineJoin = 'round';
    mudPath(ctx, o, cx, cy - 2 * z, rx, ry, 1, Math.PI, TAU); ctx.stroke();
  }
  // front lip of a mud patch over the stuck dog: brown rim + gloopy splashes settling
  function drawMudLip(ctx, v, o) {
    var z = v.z, cx = v.sx(o.x), cy = v.sy(0) + 6 * z, rx = o.w / 2 * z, ry = 32 * z;
    var g = ctx.createLinearGradient(0, cy, 0, cy + ry);
    g.addColorStop(0, '#4a3019'); g.addColorStop(1, '#2b1a0e');
    ctx.fillStyle = g;
    mudPath(ctx, o, cx, cy, rx, ry, 1, 0, Math.PI); ctx.closePath(); ctx.fill();
    // gloop where the dog went in
    ctx.fillStyle = '#6b4a2b';
    for (var k = 0; k < 7; k++) { var fx = cx + (k - 3) * 15 * z, fy = cy + 2 * z - Math.max(0, 1 - o.t * 0.8) * (6 + (k % 3) * 5) * z; ctx.beginPath(); ctx.arc(fx, fy, (8 + (k % 3) * 3) * z, 0, TAU); ctx.fill(); }
    ctx.strokeStyle = '#e9dccb'; ctx.lineWidth = Math.max(2, 9 * z); ctx.lineJoin = 'round';
    mudPath(ctx, o, cx, cy, rx, ry, 1, 0.05, Math.PI - 0.05); ctx.stroke();
    ctx.strokeStyle = 'rgba(160,122,80,' + Math.max(0, 0.8 - o.t * 0.4) + ')'; ctx.lineWidth = Math.max(1, 3 * z);
    for (var r = 0; r < 2; r++) {
      var rk = ((o.t * 0.5 + r * 0.5) % 1);
      ctx.beginPath(); ctx.ellipse(cx, cy - 2 * z, rx * (0.2 + rk * 0.6), ry * (0.2 + rk * 0.6), 0, 0, TAU); ctx.stroke();
    }
  }

  /* ------------------------------------------------------------ Falkbuilt delivery truck */
  function truckSprite() {
    return sprite('truck', 1360, 520, 700, 470, function (c) {
      c.lineJoin = 'round'; c.lineCap = 'round';
      var ink = '#212529';
      // shadow
      c.fillStyle = 'rgba(30,40,60,0.22)'; c.beginPath(); c.ellipse(-90, 4, 560, 16, 0, 0, TAU); c.fill();
      // chassis + flatbed deck
      c.fillStyle = '#343a40'; rr(c, -500, -64, 640, 20, 4); c.fill();
      c.fillStyle = '#868e96'; rr(c, -520, -86, 640, 24, 4); c.fill(); c.strokeStyle = ink; c.lineWidth = 3; c.stroke();
      // load: stacked white cladding panels (thin layers) ...
      for (var k = 0; k < 6; k++) {
        c.fillStyle = k % 2 ? '#f1f3f5' : '#e9ecef'; rr(c, -500, -112 - k * 22, 560, 22, 3); c.fill();
        c.strokeStyle = 'rgba(73,80,87,0.6)'; c.lineWidth = 2; c.stroke();
      }
      // ...a few wood-grain cladding panels on top
      for (k = 0; k < 2; k++) {
        var wg = c.createLinearGradient(0, -246 - k * 22, 0, -224 - k * 22);
        wg.addColorStop(0, '#d9a066'); wg.addColorStop(1, '#b5793f');
        c.fillStyle = wg; rr(c, -490, -246 - k * 22, 540, 22, 3); c.fill(); c.strokeStyle = 'rgba(90,50,20,0.6)'; c.stroke();
        c.strokeStyle = 'rgba(120,70,30,0.35)'; c.lineWidth = 1.5;
        for (var g2 = -470; g2 < 40; g2 += 60) { c.beginPath(); c.moveTo(g2, -240 - k * 22); c.quadraticCurveTo(g2 + 25, -236 - k * 22, g2 + 50, -240 - k * 22); c.stroke(); }
      }
      // long aluminium horizontals, sticking out well past the tail of the deck
      for (k = 0; k < 4; k++) {
        var hy = -150 + k * 10 - (k > 1 ? 120 : 0);
        var hg = c.createLinearGradient(0, hy - 6, 0, hy + 6);
        hg.addColorStop(0, '#f8f9fa'); hg.addColorStop(0.5, '#adb5bd'); hg.addColorStop(1, '#6c757d');
        c.fillStyle = hg; rr(c, -612, hy - 6, 650, 12, 3); c.fill(); c.strokeStyle = 'rgba(33,37,41,0.7)'; c.lineWidth = 1.5; c.stroke();
      }
      // flag pole on the horizontals' ends
      c.strokeStyle = '#495057'; c.lineWidth = 3; c.beginPath(); c.moveTo(-612, -114); c.lineTo(-612, -154); c.stroke();
      // orange ratchet straps over the load
      c.strokeStyle = '#ff922b'; c.lineWidth = 6;
      [-380, -160, 20].forEach(function (sx) { c.beginPath(); c.moveTo(sx, -88); c.lineTo(sx + 6, -270); c.stroke(); });
      // cab (facing east / +x)
      var cg = c.createLinearGradient(140, -300, 320, -60);
      cg.addColorStop(0, '#ff9a3c'); cg.addColorStop(1, '#e8590c');
      c.fillStyle = cg; c.strokeStyle = ink; c.lineWidth = 4;
      c.beginPath(); c.moveTo(140, -60); c.lineTo(140, -290); c.quadraticCurveTo(140, -306, 158, -306); c.lineTo(250, -306);
      c.quadraticCurveTo(282, -306, 292, -270); c.lineTo(312, -180); c.lineTo(336, -170); c.lineTo(340, -60); c.closePath(); c.fill(); c.stroke();
      // windscreen + side window
      c.fillStyle = '#a5d8ff'; c.beginPath(); c.moveTo(262, -290); c.lineTo(280, -292); c.lineTo(302, -196); c.lineTo(262, -196); c.closePath(); c.fill(); c.strokeStyle = ink; c.lineWidth = 3; c.stroke();
      c.fillStyle = '#d0ebff'; rr(c, 168, -284, 80, 70, 8); c.fill(); c.stroke();
      c.fillStyle = 'rgba(255,255,255,0.6)'; c.beginPath(); c.moveTo(176, -278); c.lineTo(200, -278); c.lineTo(180, -230); c.closePath(); c.fill();
      // Falkbuilt door logo + grille, bumper, lights, exhaust stack
      c.fillStyle = '#ffffff'; rr(c, 160, -196, 128, 34, 6); c.fill();
      c.fillStyle = '#e8590c'; c.font = '900 22px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('FALKBUILT', 224, -178);
      c.fillStyle = '#495057'; rr(c, 316, -162, 26, 90, 4); c.fill();
      c.fillStyle = '#ced4da'; rr(c, 300, -70, 52, 16, 4); c.fill(); c.strokeStyle = ink; c.lineWidth = 2.5; c.stroke();
      c.fillStyle = '#fff3bf'; c.beginPath(); c.arc(334, -150, 9, 0, TAU); c.fill();
      c.fillStyle = '#adb5bd'; rr(c, 126, -352, 12, 160, 4); c.fill(); c.strokeStyle = ink; c.lineWidth = 2; c.stroke();
      // FALKBUILT lettering on the side of the load + "WIDE LOAD"-style sign on the tail
      c.fillStyle = '#e8590c'; c.font = '900 40px system-ui, sans-serif'; c.fillText('FALKBUILT', -220, -170);
      c.fillStyle = '#ffd43b'; rr(c, -506, -60, 120, 28, 4); c.fill(); c.strokeStyle = ink; c.lineWidth = 2; c.stroke();
      c.fillStyle = ink; c.font = '900 16px system-ui, sans-serif'; c.fillText('LONG LOAD', -446, -46);
    }, 0.6);
  }

  /* ------------------------------------------------------------ Alberta grizzly */
  // standing upright, origin at its feet (y down). o.kick 0..1 swings both front paws + a hind leg up.
  function drawBear(c, t, o) {
    var kick = o.kick || 0, rdy = o.ready && !kick ? Math.sin(t * 8) * 4 : 0;
    var fur = '#8b5a2b', dark = '#5e3a1a', light = '#c08a55', ink = '#2b1a0c';
    c.lineJoin = 'round'; c.lineCap = 'round';
    c.fillStyle = 'rgba(40,60,90,0.2)'; c.beginPath(); c.ellipse(0, 0, 130, 14, 0, 0, TAU); c.fill();
    c.save(); c.translate(0, rdy * 0.5);
    // hind legs (the right one kicks up)
    c.fillStyle = dark;
    c.save(); c.translate(-46, -92); rr(c, -26, 0, 52, 92, 22); c.fill(); c.restore();
    c.save(); c.translate(46, -92); c.rotate(-kick * 1.25); rr(c, -26, 0, 52, 92, 22); c.fill();
    c.fillStyle = '#3b2412'; c.beginPath(); c.ellipse(0, 88, 30, 13, 0, 0, TAU); c.fill(); c.restore();
    c.fillStyle = '#3b2412'; c.beginPath(); c.ellipse(-46, -6, 30, 13, 0, 0, TAU); c.fill();
    // body with the grizzly shoulder hump
    var bg = c.createLinearGradient(-90, 0, 90, 0);
    bg.addColorStop(0, dark); bg.addColorStop(0.45, fur); bg.addColorStop(1, dark);
    c.fillStyle = bg; c.strokeStyle = ink; c.lineWidth = 4;
    c.beginPath(); c.moveTo(-86, -90); c.bezierCurveTo(-110, -200, -80, -300, -20, -318); c.bezierCurveTo(30, -334, 92, -300, 96, -220); c.bezierCurveTo(100, -150, 92, -100, 80, -86); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = light; c.beginPath(); c.ellipse(4, -170, 52, 74, 0, 0, TAU); c.fill();
    // front paws (up high while kicking/swatting)
    for (var sd = -1; sd <= 1; sd += 2) {
      c.save(); c.translate(sd * 70, -270); c.rotate(sd * (0.35 - kick * 1.9) + (o.ready && !kick ? sd * Math.sin(t * 8) * 0.12 : 0));
      c.fillStyle = fur; rr(c, -22, 0, 44, 120, 20); c.fill(); c.strokeStyle = ink; c.lineWidth = 3; c.stroke();
      c.fillStyle = '#3b2412'; c.beginPath(); c.ellipse(0, 118, 26, 18, 0, 0, TAU); c.fill();
      c.strokeStyle = '#f8f0e3'; c.lineWidth = 3; for (var cl = -1; cl <= 1; cl++) { c.beginPath(); c.moveTo(cl * 9, 130); c.lineTo(cl * 11, 142); c.stroke(); }
      c.restore();
    }
    // red Stampede neckerchief
    c.fillStyle = '#e03131'; c.beginPath(); c.moveTo(-50, -300); c.quadraticCurveTo(10, -282, 66, -300); c.lineTo(8, -250); c.closePath(); c.fill();
    c.fillStyle = 'rgba(255,255,255,0.8)'; for (var dd = 0; dd < 5; dd++) { c.beginPath(); c.arc(-30 + dd * 18, -292 + (dd % 2) * 6, 3, 0, TAU); c.fill(); }
    // head
    c.save(); c.translate(6, -350);
    c.fillStyle = fur; c.strokeStyle = ink; c.lineWidth = 4;
    c.beginPath(); c.arc(-48, -40, 22, 0, TAU); c.fill(); c.stroke(); c.beginPath(); c.arc(48, -40, 22, 0, TAU); c.fill(); c.stroke();
    c.fillStyle = '#d9a066'; c.beginPath(); c.arc(-48, -40, 11, 0, TAU); c.fill(); c.beginPath(); c.arc(48, -40, 11, 0, TAU); c.fill();
    c.fillStyle = fur; c.beginPath(); c.ellipse(0, 0, 66, 58, 0, 0, TAU); c.fill(); c.stroke();
    c.fillStyle = light; c.beginPath(); c.ellipse(10, 20, 34, 26, 0, 0, TAU); c.fill();
    c.fillStyle = ink; c.beginPath(); c.ellipse(14, 8, 13, 9, 0, 0, TAU); c.fill();
    c.fillStyle = '#ffffff'; c.beginPath(); c.arc(-22, -10, 9, 0, TAU); c.fill(); c.beginPath(); c.arc(34, -12, 9, 0, TAU); c.fill();
    c.fillStyle = ink; c.beginPath(); c.arc(-20 + (kick ? 0 : 2), -9, 5, 0, TAU); c.fill(); c.beginPath(); c.arc(36, -11, 5, 0, TAU); c.fill();
    c.strokeStyle = ink; c.lineWidth = 3;
    if (kick) { c.fillStyle = '#6b1f1f'; c.beginPath(); c.ellipse(12, 34, 14, 10, 0, 0, TAU); c.fill(); }
    else { c.beginPath(); c.moveTo(0, 32); c.quadraticCurveTo(12, 40, 24, 32); c.stroke(); }
    // white Calgary Stampede cowboy hat
    c.fillStyle = '#f8f9fa'; c.strokeStyle = '#868e96'; c.lineWidth = 3;
    c.beginPath(); c.ellipse(0, -50, 86, 16, -0.05, 0, TAU); c.fill(); c.stroke();
    c.beginPath(); c.moveTo(-44, -54); c.quadraticCurveTo(-48, -112, -8, -104); c.quadraticCurveTo(4, -96, 14, -104); c.quadraticCurveTo(50, -112, 44, -54); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#c92a2a'; c.fillRect(-44, -66, 88, 10);
    c.restore();
    c.restore();
  }

  /* ---- biome set pieces (round 2): ranch hay bales, forest springy pine + moose, mountain ram */
  var INK = '#26324a';
  /* ------------------------------------------------------------ space levels: station, debris */
  function stationSprite() {
    return sprite('station', 1300, 560, 650, 280, function (c) {
      c.lineJoin = 'round';
      // truss
      c.fillStyle = '#adb5bd'; c.fillRect(-600, -18, 1200, 36);
      c.strokeStyle = '#495057'; c.lineWidth = 2; c.beginPath();
      for (var x = -600; x < 600; x += 40) { c.moveTo(x, -18); c.lineTo(x + 40, 18); c.moveTo(x, 18); c.lineTo(x + 40, -18); }
      c.stroke(); c.lineWidth = 4; c.strokeRect(-600, -18, 1200, 36);
      // solar wings (two pairs each side)
      [-560, -420, 300, 440].forEach(function (px) {
        c.save(); c.translate(px + 60, 0); c.rotate(Math.PI / 2);
        solarPanel(c, -250, -30, 56, 6); solarPanel(c, 30, 250, 56, 6);
        c.restore();
      });
      // radiators
      c.fillStyle = '#f1f3f5'; c.strokeStyle = '#495057'; c.lineWidth = 3;
      c.fillRect(-170, 22, 60, 120); c.strokeRect(-170, 22, 60, 120); c.fillRect(110, 22, 60, 120); c.strokeRect(110, 22, 60, 120);
      // modules
      var mg = c.createLinearGradient(0, -60, 0, 60); mg.addColorStop(0, '#ffffff'); mg.addColorStop(0.6, '#dee2e6'); mg.addColorStop(1, '#adb5bd');
      c.fillStyle = mg; c.strokeStyle = '#26324a'; c.lineWidth = 4;
      rr(c, -260, -56, 300, 112, 40); c.fill(); c.stroke();
      rr(c, 40, -46, 220, 92, 36); c.fill(); c.stroke();
      rr(c, -40, -150, 80, 110, 30); c.fill(); c.stroke();
      c.strokeStyle = 'rgba(73,80,87,0.45)'; c.lineWidth = 2;
      for (var r2 = -220; r2 < 30; r2 += 50) { c.beginPath(); c.moveTo(r2, -52); c.lineTo(r2, 52); c.stroke(); }
      // portholes
      c.fillStyle = '#74c0fc'; c.strokeStyle = '#26324a'; c.lineWidth = 3;
      [[-200, 0], [-140, 0], [120, 0], [0, -110]].forEach(function (q) { c.beginPath(); c.arc(q[0], q[1], 13, 0, TAU); c.fill(); c.stroke(); });
      // Canadian flag + label on the big module
      c.fillStyle = '#ffffff'; c.fillRect(-90, -30, 90, 46); c.fillStyle = '#e03131'; c.fillRect(-90, -30, 22, 46); c.fillRect(-22, -30, 22, 46);
      c.save(); c.translate(-45, -7); c.scale(0.42, 0.42); if (DL.Scenery && DL.Scenery.mapleLeaf) DL.Scenery.mapleLeaf(c, '#e03131'); else { c.beginPath(); c.arc(0, 0, 22, 0, TAU); c.fill(); } c.restore();
      c.strokeStyle = '#26324a'; c.lineWidth = 2; c.strokeRect(-90, -30, 90, 46);
      c.fillStyle = '#26324a'; c.font = '900 22px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('CANADA', -45, 34);
    });
  }
  // the arm: shoulder at (sx, sy) local, two segments of length L, end effector toward (tx, ty) (local, y down)
  function drawArm(c, sx, sy, tx, ty, L) {
    var dx = tx - sx, dy = ty - sy, d = Math.max(60, Math.min(2 * L - 2, Math.hypot(dx, dy)));
    var base = Math.atan2(dy, dx), bend = Math.acos(U.clamp(d / (2 * L), -1, 1));
    var a1 = base + bend, ex = sx + Math.cos(a1) * L, ey = sy + Math.sin(a1) * L;
    var fx = sx + Math.cos(base) * d, fy = sy + Math.sin(base) * d;
    c.lineCap = 'round';
    [[sx, sy, ex, ey], [ex, ey, fx, fy]].forEach(function (s) {
      c.strokeStyle = '#26324a'; c.lineWidth = 34; c.beginPath(); c.moveTo(s[0], s[1]); c.lineTo(s[2], s[3]); c.stroke();
      c.strokeStyle = '#f8f9fa'; c.lineWidth = 26; c.stroke();
      c.strokeStyle = 'rgba(173,181,189,0.8)'; c.lineWidth = 6; c.beginPath(); c.moveTo(s[0], s[1] + 6); c.lineTo(s[2], s[3] + 6); c.stroke();
    });
    c.fillStyle = '#868e96'; c.strokeStyle = '#26324a'; c.lineWidth = 4;
    [[sx, sy, 26], [ex, ey, 24]].forEach(function (j) { c.beginPath(); c.arc(j[0], j[1], j[2], 0, TAU); c.fill(); c.stroke(); });
    // end effector (a little grabber)
    c.save(); c.translate(fx, fy); c.rotate(base);
    c.fillStyle = '#495057'; c.fillRect(-6, -22, 36, 44); c.strokeRect(-6, -22, 36, 44);
    c.strokeStyle = '#26324a'; c.lineWidth = 8; c.beginPath(); c.moveTo(30, -18); c.lineTo(52, -26); c.moveTo(30, 18); c.lineTo(52, 26); c.stroke();
    c.restore();
    // CANADARM lettering along the upper segment
    c.save(); c.translate((sx + ex) / 2, (sy + ey) / 2); var la = Math.atan2(ey - sy, ex - sx); if (Math.cos(la) < 0) la += Math.PI; c.rotate(la);
    c.fillStyle = '#26324a'; c.font = '900 16px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('CANADARM', 0, 1);
    c.restore();
  }
  function drawStation(c, t, o, w) {
    var ST = T.station, p = w && w.player;
    c.save(); c.translate(0, Math.sin(t * 0.8) * 8); blit(c, stationSprite()); c.restore();
    // arm target: rest pose down-left; reaching for the dog when it is close; holding it while caught
    var sx = -320, sy = 60, tx = -620, ty = 420;
    if (p) {
      var dx = p.x - o.x, dy = -(p.y - o.y);
      var held = p.tow && p.tow.obj === o;
      if (held || (!o.used && Math.abs(dx) < ST.catchR * 2.2 && dy > -200 && dy < ST.armY + ST.catchR)) { tx = dx; ty = dy; }
    }
    drawArm(c, sx, sy, tx, ty, ST.armL);
    if (!o.used) {
      var ly = -230 + Math.sin(t * 4) * 8;
      c.font = '900 34px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.lineWidth = 6; c.strokeStyle = '#1b2a4a'; c.strokeText('CANADARM CATCH ZONE', 0, ly);
      c.fillStyle = '#ffffff'; c.fillText('CANADARM CATCH ZONE', 0, ly);
    }
  }
  // space junk: a bent panel, a bolt, a spanner, a lost glove (local units, centred, ~half a satellite)
  function debrisSprite(v) {
    return sprite('debris' + v, 260, 200, 130, 100, function (c) {
      c.lineJoin = 'round'; c.strokeStyle = '#26324a'; c.lineWidth = 4;
      if (v === 0) {
        c.save(); c.rotate(0.3); solarPanel(c, -90, 40, 34, 3); c.restore();
        c.strokeStyle = '#868e96'; c.lineWidth = 6; c.beginPath(); c.moveTo(40, 10); c.lineTo(96, -24); c.stroke();
        c.fillStyle = '#e0a82e'; c.beginPath(); c.moveTo(70, 20); c.lineTo(110, 30); c.lineTo(96, 60); c.lineTo(62, 48); c.closePath(); c.fill(); c.strokeStyle = '#6b4a0c'; c.lineWidth = 3; c.stroke();
      } else {
        // spanner + glove
        c.fillStyle = '#ced4da';
        c.save(); c.rotate(-0.5); rr(c, -100, -10, 140, 20, 8); c.fill(); c.stroke();
        c.beginPath(); c.arc(-104, 0, 24, 0.6, TAU - 0.6); c.lineTo(-92, 0); c.closePath(); c.fill(); c.stroke(); c.restore();
        c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(30, 40); c.lineTo(30, -10); c.quadraticCurveTo(30, -26, 44, -26); c.lineTo(44, -50); c.quadraticCurveTo(52, -62, 60, -50);
        c.lineTo(60, -30); c.lineTo(66, -58); c.quadraticCurveTo(74, -68, 80, -56); c.lineTo(78, -26); c.lineTo(88, -44); c.quadraticCurveTo(98, -50, 98, -38); c.lineTo(92, 0); c.quadraticCurveTo(90, 40, 60, 46); c.closePath(); c.fill(); c.stroke();
        c.fillStyle = '#4dabf7'; c.fillRect(28, 30, 66, 18); c.strokeRect(28, 30, 66, 18);
      }
    });
  }
  /* ------------------------------------------------------------ town set pieces (arrival landmarks) */
  function townHash(k, s) { var x = Math.sin(k * 127.1 + s * 311.7) * 43758.5453; return x - Math.floor(x); }
  // COP ski jump: steel tower + in-run on trusses down to the take-off lip, snowy landing hill (anchored at o.x, 0)
  function drawSkiJump(c, t, o) {
    var SJ = T.skijump, x0 = SJ.x0, x1 = SJ.x1, y0 = -SJ.y0, y1 = -SJ.y1, k;
    var slopeY = function (x) { return U.lerp(y0, y1, U.clamp((x - x0) / (x1 - x0), 0, 1)); };
    c.lineJoin = 'round'; c.lineCap = 'round';
    // landing hill
    c.fillStyle = '#f4f8ff';
    c.beginPath(); c.moveTo(x1 - 60, 0); c.lineTo(x1 - 60, y1 + 60); c.bezierCurveTo(x1 + 220, y1 + 70, x1 + 560, -16, x1 + 1020, 0); c.closePath(); c.fill();
    c.strokeStyle = '#b8c8dc'; c.lineWidth = 4;
    c.beginPath(); c.moveTo(x1 - 60, y1 + 60); c.bezierCurveTo(x1 + 220, y1 + 70, x1 + 560, -16, x1 + 1020, 0); c.stroke();
    c.strokeStyle = 'rgba(224,49,49,0.7)'; c.lineWidth = 3;   // K-point marks
    [0.35, 0.55].forEach(function (f) { var mx = x1 + 1020 * f; c.beginPath(); c.moveTo(mx, -6 - (1 - f) * 80); c.lineTo(mx + 30, -8 - (1 - f) * 74); c.stroke(); });
    // truss legs + braces under the in-run
    var legs = [];
    for (k = 0; k <= 6; k++) { var lx = U.lerp(x0 + 50, x1 - 30, k / 6); legs.push([lx, slopeY(lx) + 16]); }
    c.strokeStyle = '#6b7487'; c.lineWidth = 3;
    for (k = 0; k < legs.length - 1; k++) { c.beginPath(); c.moveTo(legs[k][0], legs[k][1]); c.lineTo(legs[k + 1][0], 0); c.moveTo(legs[k][0], 0); c.lineTo(legs[k + 1][0], legs[k + 1][1]); c.stroke(); }
    c.strokeStyle = INK; c.lineWidth = 9;
    for (k = 0; k < legs.length; k++) { c.beginPath(); c.moveTo(legs[k][0], legs[k][1]); c.lineTo(legs[k][0], 0); c.stroke(); }
    c.strokeStyle = '#8f9bb0'; c.lineWidth = 5;
    for (k = 0; k < legs.length; k++) { c.beginPath(); c.moveTo(legs[k][0], legs[k][1]); c.lineTo(legs[k][0], -2); c.stroke(); }
    // the tower: lattice legs, a start hut on top, the in-run starts from its deck
    var tx = x0 - 70, tw = 150, top = y0 - 30;
    c.strokeStyle = INK; c.lineWidth = 10;
    c.beginPath(); c.moveTo(tx - tw / 2 - 20, 0); c.lineTo(tx - tw / 2 + 6, top); c.moveTo(tx + tw / 2 + 20, 0); c.lineTo(tx + tw / 2 - 6, top); c.stroke();
    c.strokeStyle = '#8f9bb0'; c.lineWidth = 4;
    for (var by = 0; by > top + 40; by -= 90) { c.beginPath(); c.moveTo(tx - tw / 2 - 10, by); c.lineTo(tx + tw / 2 + 10, by - 90); c.moveTo(tx + tw / 2 + 10, by); c.lineTo(tx - tw / 2 - 10, by - 90); c.stroke(); }
    // start hut
    c.fillStyle = '#e03131'; c.strokeStyle = INK; c.lineWidth = 4;
    rr(c, tx - 90, top - 110, 180, 110, 10); c.fill(); c.stroke();
    c.fillStyle = '#cfe8ff'; rr(c, tx - 66, top - 86, 50, 40, 6); c.fill(); c.stroke(); rr(c, tx + 14, top - 86, 50, 40, 6); c.fill(); c.stroke();
    c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(tx - 104, top - 106); c.quadraticCurveTo(tx, top - 140, tx + 104, top - 106); c.lineTo(tx + 104, top - 96); c.lineTo(tx - 104, top - 96); c.closePath(); c.fill();
    // flagpole with a maple-leaf flag
    c.strokeStyle = INK; c.lineWidth = 4; c.beginPath(); c.moveTo(tx + 70, top - 120); c.lineTo(tx + 70, top - 250); c.stroke();
    var wv = Math.sin(t * 5) * 6;
    c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(tx + 72, top - 248); c.quadraticCurveTo(tx + 120, top - 252 + wv, tx + 168, top - 246); c.lineTo(tx + 168, top - 196); c.quadraticCurveTo(tx + 120, top - 202 + wv, tx + 72, top - 198); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#e03131'; c.fillRect(tx + 73, top - 247, 22, 48); c.fillRect(tx + 146, top - 245, 21, 47);
    c.save(); c.translate(tx + 120, top - 222 + wv * 0.5); c.scale(0.5, 0.5); if (DL.Scenery && DL.Scenery.mapleLeaf) DL.Scenery.mapleLeaf(c, '#e03131'); else { c.beginPath(); c.arc(0, 0, 22, 0, TAU); c.fill(); } c.restore();
    // in-run deck: ink rim, snow track, two grooves, red side rail, then the lip
    c.beginPath(); c.moveTo(x0 - 40, y0); c.lineTo(x1, y1); c.quadraticCurveTo(x1 + 50, y1 + 4, x1 + 90, y1 - 14);
    c.strokeStyle = INK; c.lineWidth = 30; c.stroke();
    c.strokeStyle = '#f4f8ff'; c.lineWidth = 20; c.stroke();
    c.strokeStyle = '#e03131'; c.lineWidth = 5;
    c.beginPath(); c.moveTo(x0 - 40, y0 + 12); c.lineTo(x1, y1 + 12); c.quadraticCurveTo(x1 + 50, y1 + 16, x1 + 90, y1 - 2); c.stroke();
    c.strokeStyle = 'rgba(120,150,190,0.7)'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(x0 - 30, y0 - 5); c.lineTo(x1, y1 - 5); c.stroke();
    // big SKI JUMP board on the tower
    c.fillStyle = '#ffffff'; c.strokeStyle = INK; c.lineWidth = 4; rr(c, tx - 100, top + 40, 200, 64, 10); c.fill(); c.stroke();
    c.fillStyle = '#e03131'; c.font = '900 34px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('SKI JUMP', tx, top + 73);
    if (!o.used && !o.ride) {
      // bobbing "land here" arrow over the middle of the in-run
      var mx2 = U.lerp(x0, x1, 0.42), my = slopeY(mx2) - 120 + Math.sin(t * 6) * 12;
      c.fillStyle = 'rgba(255,212,59,' + (0.75 + 0.25 * Math.sin(t * 10)) + ')'; c.strokeStyle = '#5c3b14'; c.lineWidth = 5;
      c.beginPath(); c.moveTo(mx2 - 30, my - 36); c.lineTo(mx2 + 30, my - 36); c.lineTo(mx2 + 30, my); c.lineTo(mx2 + 52, my); c.lineTo(mx2, my + 44); c.lineTo(mx2 - 52, my); c.lineTo(mx2 - 30, my); c.closePath(); c.fill(); c.stroke();
      c.font = '900 30px system-ui, sans-serif'; c.lineWidth = 6; c.strokeStyle = '#3d2a05'; c.strokeText('LAND ON THE IN-RUN!', mx2, my - 66);
      c.fillStyle = '#ffd43b'; c.fillText('LAND ON THE IN-RUN!', mx2, my - 66);
    }
  }
  // frozen lake: an ice sheet over the near snow (the dog slides on its far edge), skate marks, ice-fishing huts
  function drawLake(c, t, o) {
    var hw = o.w / 2, k;
    if (o.variant !== 'louise') {
      var HUT = [['#e03131', -0.34], ['#1c7ed6', 0.12], ['#f59f00', 0.36]];
      for (k = 0; k < HUT.length; k++) {
        var hx = HUT[k][1] * o.w;
        c.fillStyle = HUT[k][0]; c.strokeStyle = INK; c.lineWidth = 4;
        c.fillRect(hx - 50, -78, 100, 78); c.strokeRect(hx - 50, -78, 100, 78);
        c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(hx - 62, -74); c.lineTo(hx, -120); c.lineTo(hx + 62, -74); c.closePath(); c.fill(); c.stroke();
        c.fillStyle = '#3b2a1e'; c.fillRect(hx - 14, -48, 28, 48);
        c.strokeStyle = 'rgba(200,210,225,0.8)'; c.lineWidth = 6; c.beginPath(); c.moveTo(hx + 30, -120); c.quadraticCurveTo(hx + 40 + Math.sin(t * 2 + k) * 10, -170, hx + 26, -210); c.stroke();
      }
    }
    var g = c.createLinearGradient(0, -10, 0, 64); g.addColorStop(0, '#eef8fe'); g.addColorStop(0.5, '#c4e2f4'); g.addColorStop(1, '#94c3e2');
    c.fillStyle = g; c.strokeStyle = '#7fb0d0'; c.lineWidth = 3;
    rr(c, -hw, -10, 2 * hw, 74, 37); c.fill(); c.stroke();
    // cracks + skate swirls + glints
    c.strokeStyle = 'rgba(255,255,255,0.85)'; c.lineWidth = 2.5;
    var n = Math.floor(o.w / 260);
    for (k = 0; k < n; k++) {
      var sx = -hw + 120 + k * 260 + townHash(k, 1) * 80, sy = 8 + townHash(k, 2) * 40;
      c.beginPath(); c.moveTo(sx, sy); c.bezierCurveTo(sx + 60, sy - 18, sx + 120, sy + 22, sx + 190, sy + 4); c.stroke();
    }
    c.strokeStyle = 'rgba(70,120,160,0.35)'; c.lineWidth = 2;
    for (k = 0; k < n / 2; k++) { var cx = -hw + 260 + k * 520 + townHash(k, 3) * 160; c.beginPath(); c.moveTo(cx, 20); c.lineTo(cx + 24, 34); c.lineTo(cx + 12, 52); c.stroke(); }
    c.fillStyle = '#ffffff';
    for (k = 0; k < n; k++) { var gx = -hw + 80 + k * 260 + townHash(k, 4) * 200, tw = Math.sin(t * 3 + k * 1.9); if (tw > 0.5) { var L = (tw - 0.5) * 22; c.fillRect(gx - L, 30, L * 2, 2); c.fillRect(gx - 1, 31 - L, 2, L * 2); } }
  }
  // Banff gondola: base station, cable on a lattice tower up to the summit station on a crag, cabins going up
  function gondCable(o) {
    var GD = T.gondola, ax = 110, ay = 210, bx = GD.len - 120, by = GD.top + 120, dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    return { ax: ax, ay: ay, bx: bx, by: by, L: L, c: dx / L, s: dy / L };
  }
  // a cabin in its own frame: the grip on the cable at (0, 0), hanging down; a rider sits at (0, 110) (the ride
  // holds the dog 110 below the cable). part 'back' = grip, hanger, body, window (drawn behind the dog);
  // 'front' = the lower panel, stripe, outlines and glass glint (drawn over the dog, so it sits inside)
  function gondCabin(c, part) {
    c.strokeStyle = INK; c.lineJoin = 'round';
    if (part !== 'front') {
      c.lineWidth = 5; c.beginPath(); c.moveTo(0, 0); c.lineTo(0, 34); c.moveTo(-22, 34); c.lineTo(22, 34); c.stroke();
      c.fillStyle = '#495057'; c.lineWidth = 3; c.beginPath(); c.arc(0, 0, 8, 0, TAU); c.fill(); c.stroke();
      c.fillStyle = '#c92a2a'; rr(c, -64, 34, 128, 16, 7); c.fill(); c.stroke();
      c.fillStyle = '#e03131'; c.lineWidth = 4; rr(c, -92, 46, 184, 136, 24); c.fill(); c.stroke();
      c.fillStyle = '#a9cbe8'; rr(c, -78, 58, 156, 72, 12); c.fill();
    }
    if (part !== 'back') {
      c.fillStyle = '#e03131'; c.lineWidth = 4;
      c.beginPath(); c.moveTo(-92, 130); c.lineTo(92, 130); c.lineTo(92, 158); c.quadraticCurveTo(92, 182, 68, 182); c.lineTo(-68, 182); c.quadraticCurveTo(-92, 182, -92, 158); c.closePath(); c.fill();
      c.fillStyle = '#ffffff'; c.fillRect(-92, 148, 184, 9);
      c.beginPath(); rr(c, -92, 46, 184, 136, 24); c.stroke();
      c.lineWidth = 3; rr(c, -78, 58, 156, 72, 12); c.stroke();
      c.fillStyle = 'rgba(255,255,255,0.45)'; c.beginPath(); c.moveTo(-66, 62); c.lineTo(-48, 62); c.lineTo(-70, 126); c.lineTo(-74, 126); c.lineTo(-74, 80); c.closePath(); c.fill();
    }
  }
  // the dog's own cabin: around the dog while riding (scaled with the hero, like the rocket it carries), then
  // rolling on empty into the summit station and easing back to world size. Returns null when there is none.
  function gondRider(o, v, w) {
    var p = w && w.player;
    if (!o.used || o.rideS == null || o.rideS >= 1 || !p) return null;
    var hk = DL.Dogs.heroScale ? DL.Dogs.heroScale(v) : 1;
    if (p.tow && p.tow.obj === o) return { x: v.player.x, y: v.player.y + 110, k: hk, riding: true };
    var C2 = gondCable(o), GD = T.gondola, s = o.rideS - (1 - v.alpha) * (o.rideStep || 0), f = U.clamp((s - GD.endS) / (1 - GD.endS), 0, 1);
    return { x: o.x + C2.ax + C2.c * C2.L * s, y: C2.ay + C2.s * C2.L * s, k: U.lerp(hk, 1, f), riding: false };
  }
  function drawGondola(c, t, o, w, v) {
    var GD = T.gondola, C2 = gondCable(o), len = GD.len, top = GD.top, k;
    c.lineJoin = 'round';
    // summit crag
    c.fillStyle = '#7b8494'; c.strokeStyle = INK; c.lineWidth = 5;
    c.beginPath(); c.moveTo(len - 620, 0); c.lineTo(len - 380, -top * 0.55); c.lineTo(len - 220, -top * 0.82); c.lineTo(len - 170, -top + 6); c.lineTo(len + 190, -top + 6);
    c.lineTo(len + 280, -top * 0.7); c.lineTo(len + 460, -top * 0.38); c.lineTo(len + 680, 0); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#9aa3b3'; c.beginPath(); c.moveTo(len - 170, -top + 6); c.lineTo(len + 190, -top + 6); c.lineTo(len + 280, -top * 0.7); c.lineTo(len + 120, -top * 0.5); c.lineTo(len + 60, 0); c.lineTo(len - 140, 0); c.closePath(); c.fill();
    c.fillStyle = '#ffffff';
    [[len - 300, -top * 0.66, 70], [len + 240, -top * 0.62, 60], [len + 420, -top * 0.36, 70], [len - 460, -top * 0.3, 80]].forEach(function (s) { c.beginPath(); c.moveTo(s[0] - s[2], s[1] + 26); c.quadraticCurveTo(s[0], s[1] - 18, s[0] + s[2], s[1] + 20); c.closePath(); c.fill(); });
    // mid tower (its saddle carries the cable)
    var ms = 0.5, mx = C2.ax + C2.c * C2.L * ms, my = C2.ay + C2.s * C2.L * ms;
    c.strokeStyle = INK; c.lineWidth = 9; c.beginPath(); c.moveTo(mx - 70, 0); c.lineTo(mx - 16, -my + 14); c.moveTo(mx + 70, 0); c.lineTo(mx + 16, -my + 14); c.stroke();
    c.strokeStyle = '#8f9bb0'; c.lineWidth = 3;
    for (var hy = 0; hy > -my + 90; hy -= 110) { var f0 = -hy / my, f1 = (-hy + 110) / my, w0 = 70 - 54 * f0, w1 = 70 - 54 * Math.min(1, f1); c.beginPath(); c.moveTo(mx - w0, hy); c.lineTo(mx + w1, hy - 110); c.moveTo(mx + w0, hy); c.lineTo(mx - w1, hy - 110); c.stroke(); }
    c.strokeStyle = INK; c.lineWidth = 8; c.beginPath(); c.moveTo(mx - 60, -my + 14); c.lineTo(mx + 60, -my + 14); c.stroke();
    c.fillStyle = '#495057'; c.lineWidth = 3; c.beginPath(); c.arc(mx, -my + 4, 10, 0, TAU); c.fill(); c.stroke();
    // cable
    c.strokeStyle = INK; c.lineWidth = 4; c.beginPath(); c.moveTo(C2.ax, -C2.ay); c.lineTo(C2.bx, -C2.by); c.stroke();
    // decorative cabins on the haul rope (the one the dog took fades out), out of / into the stations
    var cs = (o.cab || 0) - (1 - v.alpha) * (o.cabStep || 0);
    for (k = 0; k < 3; k++) {
      var s = ((cs + k / 3) % 1 + 1) % 1, a = U.smoothstep(0, 0.04, s) * (1 - U.smoothstep(0.96, 1, s));
      if (o.hideK === k) a *= Math.max(0, 1 - (o.hideT || 0) / 0.2);
      if (a <= 0.01) continue;
      c.save(); c.globalAlpha = a; c.translate(C2.ax + C2.c * C2.L * s, -(C2.ay + C2.s * C2.L * s));
      gondCabin(c, 'back'); gondCabin(c, 'front'); c.restore();
    }
    // the dog's cabin, back half (the front half is drawn over the dog, in the front layer)
    var R = gondRider(o, v, w);
    if (R) {
      c.save(); c.translate(R.x - o.x, -R.y); c.scale(R.k, R.k);
      // hanger reaches the actual cable (the dog settles into place over the first moments of the ride)
      var cy = C2.ay + (R.x - o.x - C2.ax) * C2.s / C2.c, up = (cy - R.y) / R.k;
      if (up > 0) { c.strokeStyle = INK; c.lineWidth = 5; c.beginPath(); c.moveTo(0, -up); c.lineTo(0, 0); c.stroke(); }
      gondCabin(c, 'back');
      if (!R.riding) gondCabin(c, 'front');
      c.restore();
    }
    // summit station (over the cable's end: cabins roll into it)
    c.fillStyle = '#8a5a3c'; c.strokeStyle = INK; c.lineWidth = 4;
    c.fillRect(len - 170, -top - 150, 340, 156); c.strokeRect(len - 170, -top - 150, 340, 156);
    c.fillStyle = '#cfe8ff'; for (k = 0; k < 4; k++) { c.fillRect(len - 150 + k * 80, -top - 120, 60, 54); c.strokeRect(len - 150 + k * 80, -top - 120, 60, 54); }
    c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(len - 196, -top - 146); c.lineTo(len, -top - 216); c.lineTo(len + 196, -top - 146); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#ffffff'; c.strokeStyle = INK; rr(c, len - 110, -top - 44, 220, 40, 8); c.fill(); c.stroke();
    c.fillStyle = '#1c4f8a'; c.font = '900 24px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('SUMMIT', len, -top - 23);
    // base station (over the cable's start: cabins come out of it)
    c.fillStyle = '#8a5a3c'; c.strokeStyle = INK; c.lineWidth = 4;
    c.fillRect(-160, -220, 320, 220); c.strokeRect(-160, -220, 320, 220);
    c.fillStyle = '#cfe8ff'; c.fillRect(-130, -180, 260, 70); c.strokeRect(-130, -180, 260, 70);
    c.fillStyle = '#3b2a1e'; c.fillRect(-40, -90, 80, 90);
    c.fillStyle = '#ffffff'; c.beginPath(); c.moveTo(-186, -214); c.lineTo(0, -290); c.lineTo(186, -214); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#ffffff'; rr(c, -130, -262, 260, 44, 10); c.fill(); c.stroke();
    c.fillStyle = '#e03131'; c.font = '900 26px system-ui, sans-serif'; c.fillText('GONDOLA', 0, -239);
    if (!o.used) {
      var lx = C2.ax + C2.c * C2.L * 0.22, ly = -(C2.ay + C2.s * C2.L * 0.22) - 70 + Math.sin(t * 5) * 10;
      c.font = '900 30px system-ui, sans-serif'; c.lineWidth = 6; c.strokeStyle = '#3d2a05'; c.strokeText('GRAB THE GONDOLA ↗', lx, ly);
      c.fillStyle = '#ffd43b'; c.fillText('GRAB THE GONDOLA ↗', lx, ly);
    }
  }
  // Lake Louise ice castle: ice-block walls with crenellations, three towers with icy cone roofs, a bouncy roof
  function drawIceCastle(c, t, o) {
    var hw = o.w / 2, wh = o.h - 30, k;
    var b = o.phase === 'boing' ? Math.sin(o.t * 24) * Math.max(0, 1 - o.t * 1.6) : 0;
    c.scale(1 + b * 0.04, 1 - b * 0.08);
    c.lineJoin = 'round';
    function tower(x, tw, th) {
      var g = c.createLinearGradient(x - tw / 2, 0, x + tw / 2, 0); g.addColorStop(0, '#bfe4fb'); g.addColorStop(1, '#e8f6ff');
      c.fillStyle = g; c.strokeStyle = '#4a7ea8'; c.lineWidth = 4;
      c.fillRect(x - tw / 2, -th, tw, th); c.strokeRect(x - tw / 2, -th, tw, th);
      c.fillStyle = '#d0ebff'; c.beginPath(); c.moveTo(x - tw / 2 - 16, -th); c.lineTo(x, -th - tw * 1.1); c.lineTo(x + tw / 2 + 16, -th); c.closePath(); c.fill(); c.stroke();
      c.fillStyle = 'rgba(255,255,255,0.8)'; c.beginPath(); c.moveTo(x - 6, -th - tw * 1.02); c.lineTo(x - tw / 2 + 4, -th - 4); c.lineTo(x - tw / 4, -th - 4); c.closePath(); c.fill();
      c.fillStyle = '#4a7ea8'; rr(c, x - 14, -th + 30, 28, 44, 14); c.fill();
      c.strokeStyle = INK; c.lineWidth = 3; c.beginPath(); c.moveTo(x, -th - tw * 1.1); c.lineTo(x, -th - tw * 1.1 - 60); c.stroke();
      c.fillStyle = '#e03131'; c.beginPath(); c.moveTo(x, -th - tw * 1.1 - 60); c.lineTo(x + 44, -th - tw * 1.1 - 50 + Math.sin(t * 6 + x) * 4); c.lineTo(x, -th - tw * 1.1 - 38); c.closePath(); c.fill();
    }
    tower(-hw + 70, 120, wh + 110); tower(hw - 70, 120, wh + 110); tower(0, 150, wh + 170);
    // wall
    var g2 = c.createLinearGradient(0, -wh, 0, 0); g2.addColorStop(0, '#e3f6ff'); g2.addColorStop(1, '#9ccdf0');
    c.fillStyle = g2; c.strokeStyle = '#4a7ea8'; c.lineWidth = 4;
    c.beginPath(); c.moveTo(-hw, 0); c.lineTo(-hw, -wh);
    for (var cx = -hw; cx < hw - 1; cx += 76) { c.lineTo(cx, -wh - 34); c.lineTo(cx + 40, -wh - 34); c.lineTo(cx + 40, -wh); c.lineTo(Math.min(hw, cx + 76), -wh); }
    c.lineTo(hw, 0); c.closePath(); c.fill(); c.stroke();
    c.strokeStyle = 'rgba(255,255,255,0.7)'; c.lineWidth = 2;
    for (var ry = -50, row = 0; ry > -wh; ry -= 50, row++) { c.beginPath(); c.moveTo(-hw + 4, ry); c.lineTo(hw - 4, ry); c.stroke(); for (var bx = -hw + (row % 2 ? 45 : 0) + 90; bx < hw - 10; bx += 90) { c.beginPath(); c.moveTo(bx, ry); c.lineTo(bx, ry + 50); c.stroke(); } }
    // gate
    c.fillStyle = '#4f7da6'; c.strokeStyle = '#2f5a80'; c.lineWidth = 4;
    c.beginPath(); c.moveTo(-70, 0); c.lineTo(-70, -110); c.arc(0, -110, 70, Math.PI, 0); c.lineTo(70, 0); c.closePath(); c.fill(); c.stroke();
    // BOUNCY ICE CASTLE banner
    c.fillStyle = '#ffffff'; c.strokeStyle = INK; c.lineWidth = 4; rr(c, -190, -wh + 12, 380, 52, 12); c.fill(); c.stroke();
    c.fillStyle = '#1c7ed6'; c.font = '900 30px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('BOUNCY ICE CASTLE', 0, -wh + 39);
    // twinkles
    c.fillStyle = '#ffffff';
    for (k = 0; k < 7; k++) { var tw2 = Math.sin(t * 3.2 + k * 2.3); if (tw2 < 0.55) continue; var L = (tw2 - 0.55) * 34, sx = -hw + 40 + townHash(k, 7) * (o.w - 80), sy = -40 - townHash(k, 8) * (wh + 80); c.fillRect(sx - L, sy - 1, L * 2, 2); c.fillRect(sx - 1, sy - L, 2, L * 2); }
  }

  // a stack of round hay bales seen end-on (n = 2 side by side, 3 = a little pyramid), anchored at the ground
  function haySprite(n) {
    return sprite('hay' + n, 300, 280, 150, 262, function (c) {
      var R = 58, pos = n === 3 ? [[-62, -R], [62, -R], [0, -R - 98]] : [[-62, -R], [62, -R]];
      c.lineJoin = 'round';
      c.fillStyle = 'rgba(40,60,90,0.18)'; c.beginPath(); c.ellipse(0, 0, 140, 12, 0, 0, TAU); c.fill();
      pos.forEach(function (p) {
        var g = c.createRadialGradient(p[0] - 16, p[1] - 18, 6, p[0], p[1], R);
        g.addColorStop(0, '#f7df94'); g.addColorStop(1, '#c39a44');
        c.fillStyle = g; c.strokeStyle = '#5c3d14'; c.lineWidth = 4.5;
        c.beginPath(); c.arc(p[0], p[1], R, 0, TAU); c.fill(); c.stroke();
        // rolled-up spiral of straw
        c.strokeStyle = 'rgba(110,72,24,0.55)'; c.lineWidth = 2.5; c.beginPath();
        for (var a = 0.3; a < 4.5 * TAU; a += 0.18) { var rq = R * 0.92 * a / (4.5 * TAU), X = p[0] + Math.cos(a) * rq, Y = p[1] + Math.sin(a) * rq; if (a < 0.4) c.moveTo(X, Y); else c.lineTo(X, Y); }
        c.stroke();
        // stray straws
        c.strokeStyle = '#e8c56a'; c.lineWidth = 2;
        for (var s = 0; s < 6; s++) { var sa = s * 1.05 + 0.4; c.beginPath(); c.moveTo(p[0] + Math.cos(sa) * R, p[1] + Math.sin(sa) * R); c.lineTo(p[0] + Math.cos(sa + 0.1) * (R + 10), p[1] + Math.sin(sa + 0.1) * (R + 10)); c.stroke(); }
        // snow cap
        c.fillStyle = '#ffffff'; c.strokeStyle = 'rgba(110,140,185,0.7)'; c.lineWidth = 2.5;
        c.beginPath(); c.moveTo(p[0] - R * 0.9, p[1] - R * 0.42);
        c.quadraticCurveTo(p[0] - R * 0.5, p[1] - R * 1.32, p[0] + R * 0.1, p[1] - R * 1.16);
        c.quadraticCurveTo(p[0] + R * 0.8, p[1] - R * 1.1, p[0] + R * 0.92, p[1] - R * 0.4);
        c.quadraticCurveTo(p[0] + R * 0.5, p[1] - R * 0.7, p[0] + R * 0.2, p[1] - R * 0.62);
        c.quadraticCurveTo(p[0] - R * 0.3, p[1] - R * 0.86, p[0] - R * 0.9, p[1] - R * 0.42); c.fill(); c.stroke();
      });
    });
  }
  // springy pine: a tall Rockies spruce with a fat pillow of snow on top (bounce on the top), anchored at the trunk
  function pineSprite() {
    return sprite('bouncePine', 300, 620, 150, 600, function (c) {
      c.lineJoin = 'round';
      c.fillStyle = 'rgba(40,60,90,0.18)'; c.beginPath(); c.ellipse(0, 0, 110, 12, 0, 0, TAU); c.fill();
      c.fillStyle = '#5a3a22'; c.strokeStyle = INK; c.lineWidth = 4; c.fillRect(-14, -90, 28, 92); c.strokeRect(-14, -90, 28, 92);
      var tiers = 6;
      for (var i = 0; i < tiers; i++) {
        var k = i / tiers, by = -70 - k * 400, ty = by - 130 + k * 30, tw = 130 * (1 - k * 0.68);
        c.fillStyle = i % 2 ? '#2b7a55' : '#226a49'; c.strokeStyle = '#123c2b'; c.lineWidth = 4;
        c.beginPath(); c.moveTo(0, ty); c.quadraticCurveTo(-tw * 0.4, ty + (by - ty) * 0.6, -tw, by);
        for (var j = 1; j <= 4; j++) { var px = -tw + 2 * tw * j / 4; c.quadraticCurveTo(px - tw / 4, by + 16, px, by); }
        c.quadraticCurveTo(tw * 0.4, ty + (by - ty) * 0.6, 0, ty); c.closePath(); c.fill(); c.stroke();
        c.fillStyle = 'rgba(255,255,255,0.92)';
        c.beginPath(); c.moveTo(-tw * 0.62, by - (by - ty) * 0.34); c.quadraticCurveTo(-tw * 0.2, by - (by - ty) * 0.62, tw * 0.5, by - (by - ty) * 0.36);
        c.quadraticCurveTo(0, by - (by - ty) * 0.48, -tw * 0.62, by - (by - ty) * 0.34); c.fill();
      }
      // the bouncy snow pillow on the top
      var top = -540;
      c.fillStyle = '#ffffff'; c.strokeStyle = 'rgba(90,125,175,0.9)'; c.lineWidth = 4;
      c.beginPath(); c.moveTo(-70, top + 34); c.bezierCurveTo(-84, top - 16, -40, top - 46, -4, top - 40); c.bezierCurveTo(40, top - 56, 86, top - 18, 70, top + 32);
      c.quadraticCurveTo(0, top + 52, -70, top + 34); c.closePath(); c.fill(); c.stroke();
      c.fillStyle = 'rgba(190,215,245,0.8)'; c.beginPath(); c.ellipse(10, top + 26, 50, 10, 0, 0, TAU); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.95)'; c.beginPath(); c.ellipse(-22, top - 22, 16, 7, -0.4, 0, TAU); c.fill();
    });
  }
  // Alberta moose in a red-and-white toque (forest ground kicker, the reindeer's job in the foothills), anchored at
  // the hooves, facing +x; kick 0..1 swings the hind leg back
  function drawMoose(c, t, o) {
    var kick = o.kick || 0, rdy = o.ready && !kick ? Math.sin(t * 7) * 3 : 0;
    var fur = '#5b3f2a', dark = '#3a2819', leg = '#3f2c1e', ink = '#1f140c';
    c.lineJoin = 'round'; c.lineCap = 'round';
    c.fillStyle = 'rgba(40,60,90,0.2)'; c.beginPath(); c.ellipse(0, 0, 150, 13, 0, 0, TAU); c.fill();
    c.save(); c.translate(0, rdy); c.scale(0.9, 0.9);
    function limb(x, y, ang, len, w) {
      c.save(); c.translate(x, y); c.rotate(ang);
      c.fillStyle = leg; c.strokeStyle = ink; c.lineWidth = 3.5; rr(c, -w / 2, 0, w, len, w / 2); c.fill(); c.stroke();
      c.fillStyle = '#18100a'; c.beginPath(); c.ellipse(0, len, w * 0.7, 8, 0, 0, TAU); c.fill();
      c.restore();
    }
    limb(-62, -156, 0.04, 148, 24); limb(56, -156, -0.03, 148, 24);
    limb(-88, -162, 0.12 + kick * 1.5, 154, 26); limb(80, -162, -0.08, 154, 26);
    c.translate(0, 34);   // body + head sit on the (shortened) legs
    // body with the shoulder hump
    var bg = c.createLinearGradient(0, -330, 0, -170);
    bg.addColorStop(0, '#6e4e35'); bg.addColorStop(1, dark);
    c.fillStyle = bg; c.strokeStyle = ink; c.lineWidth = 4;
    c.beginPath(); c.moveTo(-122, -232); c.bezierCurveTo(-130, -300, -70, -312, -10, -312);
    c.bezierCurveTo(40, -350, 112, -344, 118, -280); c.bezierCurveTo(124, -214, 96, -182, 40, -180);
    c.lineTo(-90, -180); c.bezierCurveTo(-118, -184, -124, -206, -122, -232); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = 'rgba(255,255,255,0.9)'; c.beginPath(); c.ellipse(20, -326, 70, 12, -0.18, Math.PI, TAU); c.fill();
    // neck, long head, bell (dewlap)
    c.save(); c.translate(116, -300); c.rotate(o.ready && !kick ? Math.sin(t * 7) * 0.06 : 0);
    c.fillStyle = fur; c.strokeStyle = ink; c.lineWidth = 4;
    c.beginPath(); c.moveTo(-14, -10); c.bezierCurveTo(30, -34, 92, -18, 108, 26); c.bezierCurveTo(114, 46, 92, 54, 78, 46);
    c.bezierCurveTo(56, 36, 30, 40, 8, 54); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#2a1c12'; c.beginPath(); c.ellipse(100, 30, 14, 12, 0, 0, TAU); c.fill();
    c.fillStyle = dark; c.beginPath(); c.moveTo(30, 44); c.quadraticCurveTo(26, 92, 42, 96); c.quadraticCurveTo(50, 70, 48, 42); c.fill();
    c.fillStyle = '#ffffff'; c.beginPath(); c.arc(52, 0, 8, 0, TAU); c.fill();
    c.fillStyle = ink; c.beginPath(); c.arc(54 + (kick ? -2 : 1), 1, 4.2, 0, TAU); c.fill();
    if (kick) { c.strokeStyle = ink; c.lineWidth = 3; c.beginPath(); c.moveTo(44, -10); c.lineTo(62, -6); c.stroke(); }
    // palmate antlers
    c.fillStyle = '#e3cf9f'; c.strokeStyle = '#7a6236'; c.lineWidth = 3;
    for (var s = -1; s <= 1; s += 2) {
      c.save(); c.translate(18 + s * 6, -18); c.scale(s < 0 ? 1 : 0.8, 1);
      c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(-40 * s, -10, -70 * s, -36);
      for (var k2 = 0; k2 < 5; k2++) { var tx = -70 * s + k2 * 22 * s, ty2 = -64 - (k2 % 2) * 10; c.lineTo(tx, ty2); c.lineTo(tx + 9 * s, -44); }
      c.quadraticCurveTo(30 * s, -30, 10 * s, 4); c.closePath(); c.fill(); c.stroke();
      c.restore();
    }
    // red-and-white toque with a pom-pom
    c.fillStyle = '#e03131'; c.strokeStyle = ink; c.lineWidth = 3;
    c.beginPath(); c.moveTo(8, -12); c.quadraticCurveTo(28, -58, 58, -14); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#ffffff'; rr(c, 4, -20, 58, 12, 6); c.fill(); c.stroke();
    c.beginPath(); c.arc(32, -54, 9, 0, TAU); c.fill(); c.stroke();
    c.restore();
    c.restore();
  }
  // bighorn ram (mountain kicker, the bear's job in the Rockies): stocky, white rump, huge curled horns, anchored at
  // the hooves, facing +x; kick 0..1 bucks the hind legs
  function drawRam(c, t, o) {
    var kick = o.kick || 0, rdy = o.ready && !kick ? Math.sin(t * 8) * 3 : 0;
    var fur = '#a77d52', dark = '#6e5036', ink = '#2a1e12';
    c.lineJoin = 'round'; c.lineCap = 'round';
    c.fillStyle = 'rgba(40,60,90,0.2)'; c.beginPath(); c.ellipse(0, 0, 130, 13, 0, 0, TAU); c.fill();
    c.save(); c.translate(0, rdy); c.scale(1.35, 1.35);
    function limb(x, y, ang, len, w) {
      c.save(); c.translate(x, y); c.rotate(ang);
      c.fillStyle = dark; c.strokeStyle = ink; c.lineWidth = 3; rr(c, -w / 2, 0, w, len, w / 2); c.fill(); c.stroke();
      c.fillStyle = '#231910'; c.beginPath(); c.ellipse(0, len, w * 0.75, 6, 0, 0, TAU); c.fill();
      c.restore();
    }
    limb(-44, -76, 0.05 + kick * 1.6, 72, 15); limb(-26, -76, 0.02 + kick * 1.1, 72, 15); limb(34, -76, -0.04, 72, 16); limb(52, -76, -0.02, 72, 16);
    c.translate(0, 20);
    c.fillStyle = '#f3ede2'; c.strokeStyle = ink; c.lineWidth = 3.5; c.beginPath(); c.ellipse(-62, -122, 14, 22, 0.2, 0, TAU); c.fill(); c.stroke();
    var bg = c.createLinearGradient(0, -150, 0, -86); bg.addColorStop(0, '#b88c5e'); bg.addColorStop(1, dark);
    c.fillStyle = bg; c.strokeStyle = ink; c.lineWidth = 3.5;
    c.beginPath(); c.moveTo(-70, -110); c.bezierCurveTo(-74, -150, -30, -162, 10, -158); c.bezierCurveTo(50, -160, 76, -140, 72, -112);
    c.bezierCurveTo(70, -88, 40, -84, 0, -84); c.bezierCurveTo(-40, -84, -68, -88, -70, -110); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#f3ede2'; c.beginPath(); c.ellipse(-56, -114, 9, 18, 0.15, -1.2, 1.9); c.fill();
    c.fillStyle = 'rgba(255,255,255,0.92)'; c.beginPath(); c.ellipse(-4, -156, 50, 9, 0, Math.PI, TAU); c.fill();
    // neck + head
    c.fillStyle = fur; c.strokeStyle = ink;
    c.beginPath(); c.moveTo(38, -140); c.quadraticCurveTo(64, -178, 90, -176); c.lineTo(100, -146); c.quadraticCurveTo(72, -126, 56, -100); c.closePath(); c.fill(); c.stroke();
    c.beginPath(); c.ellipse(98, -164, 26, 17, 0.35, 0, TAU); c.fill(); c.stroke();
    c.fillStyle = '#f3ede2'; c.beginPath(); c.ellipse(116, -154, 10, 8, 0.3, 0, TAU); c.fill();
    c.fillStyle = '#fff'; c.beginPath(); c.arc(98, -170, 5, 0, TAU); c.fill();
    c.fillStyle = ink; c.beginPath(); c.arc(99, -170, 3, 0, TAU); c.fill();
    // big curled horn
    c.strokeStyle = '#8a7346'; c.lineWidth = 17; c.beginPath(); c.arc(80, -172, 21, -2.7, 1.9); c.stroke();
    c.strokeStyle = '#d9c393'; c.lineWidth = 11; c.beginPath(); c.arc(80, -172, 21, -2.7, 1.9); c.stroke();
    c.strokeStyle = 'rgba(120,96,52,0.8)'; c.lineWidth = 2;
    for (var k = 0; k < 7; k++) { var a = -2.5 + k * 0.62; c.beginPath(); c.moveTo(80 + Math.cos(a) * 15, -172 + Math.sin(a) * 15); c.lineTo(80 + Math.cos(a) * 27, -172 + Math.sin(a) * 27); c.stroke(); }
    // little red scarf
    c.fillStyle = '#e03131'; c.strokeStyle = ink; c.lineWidth = 2.5;
    c.beginPath(); c.moveTo(48, -148); c.quadraticCurveTo(66, -132, 84, -142); c.lineTo(80, -128); c.quadraticCurveTo(64, -120, 50, -134); c.closePath(); c.fill(); c.stroke();
    c.beginPath(); c.moveTo(56, -132); c.lineTo(48, -104); c.lineTo(60, -108); c.closePath(); c.fill(); c.stroke();
    c.restore();
  }
  var ghostB = null;
  function ghostBuf(ctx) {   // (WebGL: a pushed GPU render target, see mistBuffer)
    if (ctx && ctx.isGL) { var t = ctx.target('ghost', 460, 380, true); ctx.pushTarget(t); return { c: t, ctx: ctx, gl: true }; }
    if (!ghostB) { var c = document.createElement('canvas'); c.width = 460; c.height = 380; ghostB = { c: c, ctx: c.getContext('2d') }; }
    return ghostB;
  }

  function drawParts(ctx, v) {
    if (!parts.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    var hasAdd = false, i, q, k, X, Y, s;
    for (i = 0; i < parts.length; i++) {
      q = parts[i];
      if (q.kind === 'star' || q.kind === 'flash') { hasAdd = true; continue; }
      k = q.life / q.max; X = v.sx(q.x); Y = v.sy(q.y); s = q.size * v.z;
      if (X < -300 || X > v.w + 300 || Y < -300 || Y > v.h + 300) continue;
      switch (q.kind) {
        case 'shell':
          ctx.globalAlpha = Math.min(1, k * 1.6); ctx.fillStyle = q.color;
          ctx.beginPath(); ctx.arc(X, Y, s * (0.5 + k * 0.5), 0, TAU); ctx.fill();
          ctx.globalAlpha = k * 0.35; ctx.strokeStyle = q.color; ctx.lineWidth = s * 0.6;
          ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X - q.vx * 0.05 * v.z, Y + q.vy * 0.05 * v.z); ctx.stroke();
          break;
        case 'ring':
          ctx.globalAlpha = k; ctx.strokeStyle = q.color; ctx.lineWidth = Math.max(1, 6 * v.z * k);
          ctx.beginPath(); ctx.arc(X, Y, s * (1.3 - k * 0.8), 0, TAU); ctx.stroke();
          break;
        case 'leaf':
          ctx.globalAlpha = Math.min(1, k * 2); ctx.fillStyle = q.color;
          ctx.save(); ctx.translate(X, Y); ctx.rotate(q.rot); ctx.beginPath(); ctx.ellipse(0, 0, s, s * 0.45, 0, 0, TAU); ctx.fill(); ctx.restore();
          break;
        case 'feather':
          ctx.globalAlpha = Math.min(1, k * 2); ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#e0b84f'; ctx.lineWidth = 1;
          ctx.save(); ctx.translate(X, Y); ctx.rotate(Math.sin(q.rot) * 0.8); ctx.beginPath(); ctx.ellipse(0, 0, s, s * 0.32, 0, 0, TAU); ctx.fill(); ctx.stroke(); ctx.restore();
          break;
        case 'dirt':
          ctx.globalAlpha = Math.min(1, k * 2.5); ctx.fillStyle = q.color;
          ctx.save(); ctx.translate(X, Y); ctx.rotate(q.rot);
          ctx.beginPath(); ctx.moveTo(-s, -s * 0.3); ctx.lineTo(-s * 0.2, -s); ctx.lineTo(s * 0.9, -s * 0.5); ctx.lineTo(s, s * 0.4); ctx.lineTo(-s * 0.1, s); ctx.closePath(); ctx.fill();
          ctx.restore();
          break;
        case 'dust':
          ctx.globalAlpha = 0.5 * k; ctx.fillStyle = 'rgb(' + q.color + ')';
          ctx.beginPath(); ctx.arc(X, Y, s * (1.6 - k * 0.8), 0, TAU); ctx.fill();
          break;
        case 'straw':
          ctx.globalAlpha = Math.min(1, k * 2); ctx.strokeStyle = q.color; ctx.lineWidth = Math.max(1, s * 0.22);
          ctx.beginPath(); ctx.moveTo(X - Math.cos(q.rot) * s, Y - Math.sin(q.rot) * s); ctx.lineTo(X + Math.cos(q.rot) * s, Y + Math.sin(q.rot) * s); ctx.stroke();
          break;
        case 'snow':
          ctx.globalAlpha = Math.min(1, k * 2); ctx.fillStyle = q.color;
          ctx.beginPath(); ctx.arc(X, Y, s * 0.5, 0, TAU); ctx.fill();
          break;
        case 'gift':
          ctx.globalAlpha = 1;
          ctx.save(); ctx.translate(X, Y); ctx.scale(v.z * 0.6, v.z * 0.6); ctx.rotate(q.rot); blit(ctx, presentSprite(q.ci || 0)); ctx.restore();
          break;
      }
    }
    if (hasAdd) {
      ctx.globalCompositeOperation = 'lighter';
      for (i = 0; i < parts.length; i++) {
        q = parts[i];
        if (q.kind !== 'star' && q.kind !== 'flash') continue;
        k = q.life / q.max; X = v.sx(q.x); Y = v.sy(q.y); s = q.size * v.z;
        if (X < -300 || X > v.w + 300 || Y < -300 || Y > v.h + 300) continue;
        if (q.kind === 'star') {
          ctx.globalAlpha = k; ctx.fillStyle = q.color;
          ctx.save(); ctx.translate(X, Y); ctx.rotate(q.rot); star4(ctx, 0, 0, s * (0.6 + k * 0.6)); ctx.restore();
        } else {
          ctx.globalAlpha = 1;
          glowDisc(ctx, X, Y, s, '255,255,255', 0.8 * k);
        }
      }
    }
    ctx.restore();
  }
})();
