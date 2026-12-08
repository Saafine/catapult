/* =====================================================================
 * core.js  (owner: Core/Architect)
 * Namespace, tuning constants (DL.CFG), math utils, seeded RNG,
 * event bus, input, fixed-timestep main loop.
 * ===================================================================== */
(function () {
  'use strict';
  var DL = (window.DL = window.DL || {});
  DL.VERSION = '0.2.0';

  /* ------------------------------------------------------------------
   * TUNING CONSTANTS. World units ("u"): 1 u == 1 CSS pixel at zoom 1.
   * World y is UP (ground surface at y = 0). x grows to the WEST
   * (screen right) toward the Rockies. Displayed metres = u / UNITS_PER_M.
   * ------------------------------------------------------------------ */
  DL.CFG = {
    STEP: 1 / 120,               // fixed simulation step (s)
    MAX_STEPS_PER_FRAME: 64,
    UNITS_PER_M: 1.2,            // 1200 u == 1 displayed km
    SPEED_DISPLAY_K: 0.06,       // u/s -> shown km/h: a cartoon speedometer (~100 km/h off the lip), not the distance scale

    GRAVITY: 900,                // u/s^2
    AIR_DRAG_LIN: 0.010,         // 1/s, horizontal linear drag
    AIR_DRAG_QUAD: 0.000022,     // quadratic drag coefficient (per u)
    VERT_DRAG_QUAD: 0.00016,     // extra quadratic drag on falling (terminal ~2400 u/s)

    // power gauge
    GAUGE_SPEED: 1.9,            // oscillation rad/s multiplier
    GAUGE_INPUT_GUARD: 0.3,      // s after the gauge opens during which presses are ignored (a mash carried over from
                                 // the last run's crash / results card used to lock it at ~2-7 % power)
    SWEET_MIN: 0.80, SWEET_MAX: 0.92,
    PUSH_MIN: 250, PUSH_MAX: 1150, SWEET_BONUS: 1.12,

    // ramp / jump
    RAMP_FRICTION: 0.035,
    RAMP_PUSH_TIME: 0.55,        // s over which the gauge push is applied (sled starts at 0 km/h)
    RAMP_PUSH_GAIN: 0.89,        // push accel = push * GAIN / TIME (tuned so the lip speed matches the old instant push)
    // Jump timing is judged on r.ttl (game s to the lip). Real ms = game s / CUE_SLOWMO.
    // Measured (tools/qa_jump.mjs): PERFECT ~80 ms real (was ~245 ms), GOOD ~560 ms + ~50 ms late grace.
    JUMP_CUE_TIME: 0.95,         // s (game time) before the lip the cue appears (~1.4 s real)
    JUMP_PERFECT_TIME: 0.078,    // PERFECT if JUMP_LATE_TIME <= ttl <= this (was 0.11 @ 0.45 slow-mo)
    JUMP_LATE_TIME: 0.03,        // ttl below this = a hair late: counts as GOOD (jump event late:true), not a miss
    JUMP_GOOD_TIME: 0.42,        // s before lip counts as GOOD (else EARLY)
    CUE_SLOWMO: 0.6,             // gentle slow-mo while the cue is visible (was 0.45, which made PERFECT trivial)
    ASSIST_PERFECT_K: 1.6,       // jump assist 'wide': PERFECT band x this (early presses are held as with FORGIVE_JUMPS)
    ASSIST_AUTO_TTL: 0.23,       // jump assist 'auto': jumps by itself this many s before the lip (a GOOD jump, ~55%)
    FORGIVE_JUMPS: 2,            // a player's first N jumps ever: an EARLY press is held and becomes a WEAK jump, not a crash
    // first-run tutorial (player runs until settings.tutorial is set): time stops twice and waits for a tap
    TUTORIAL_FLAP_Y: 800,        // flap stop: the first time the dog falls below this after the jump (apex ~1100-1270)
    TUTORIAL_GUARD: 0.35,        // real s after a stop opens during which presses are dropped (no mashed-through stop)
    // PERFECT = a real speed advantage: more takeoff speed, a flatter (forward) kick and a short slipstream
    // push after takeoff (was 1.22 / 780 kick, which spent the bonus going UP: less vx than GOOD, ~9% more distance)
    JUMP_MULT: { perfect: 1.45, good: 1.06, early: 0.94, missed: 0.55 },
    JUMP_KICK: { perfect: 560, good: 480, early: 260, missed: 0 },
    // a GOOD jump is graded by timing accuracy acc 0..1 (1 = touching the PERFECT band, 0 = the very start of
    // the GOOD window; late presses 0.95 -> 0.55 at the lip): speed mult and kick scale with it, and from
    // acc > JUMP_SLIP_FROM it also gets a share of PERFECT_SLIP. Tiers: GREAT >= 0.7, GOOD >= 0.35, else WEAK.
    JUMP_GOOD_MULT: [0.9, 1.32],
    JUMP_GOOD_KICK: [360, 540],
    JUMP_SLIP_FROM: 0.6,
    PERFECT_SLIP: { t: 1.5, ax: 750 },   // forward push (u/s^2) for t s after a PERFECT jump (player.slip)

    // flight
    STAMINA_MAX: 100,
    FLAP_COST: 11,
    FLAP_VY: 640,                // vy set (at least) to this on flap
    FLAP_VX: 15,
    FLAP_COOLDOWN: 0.16,
    STAMINA_REGEN: 2.0,          // stamina back per tick in flight (a visible tick every STAMINA_TICK_T s; was a smooth 1.0/s, ~11 s per flap)
    STAMINA_TICK_T: 1.0,         // s between regen ticks (HUD bar pulses on each tick: player.regenAt)
    LOW_ZONE: 300,               // altitude below which a falling dog gets hole checks (HUD "HOP!" = flap now)
    MIN_AIR_VX: 150,             // objects (arctic wind, storms) can't slow an airborne dog below this: never blown backwards

    // ground
    BOUNCE_REST: 0.52,
    BOUNCE_FRICTION: 0.84,
    SLIDE_MIN_VY: 240,           // below this bounce vy we start sliding
    SLIDE_DECEL: 420,
    STOP_SPEED: 70,
    TRAMPOLINE_VY: 3050,         // min trampoline launch (u/s up), more on harder landings. 3050 = ~3x the old 1700's apex (~4500 u vs ~1500)

    // meteor (re-entry): only a dog coming back down from space can burn up
    METEOR_FALL_VY: 0,           // any fall (vy below this) counts as free fall
    METEOR_TIME: 5,              // s of uninterrupted free fall (no flap / boost / tow) after space -> fireball
    METEOR_WARN_TIME: 3,
    METEOR_MIN_ALT: 900,
    METEOR_FLAPS: 3,             // flaps (each a normal flap's stamina) that put a meteor out
    METEOR_FLAP_BRAKE: 0.45,     // each meteor flap keeps this share of the fall speed

    // altitude
    SPACE_Y: 9600,               // "space": shown as 100 km on the stylised altimeter (U.altM)
    MILESTONES: [
      { id: 'highflyer', label: 'HIGH FLYER', y: 1200 },
      { id: 'clouds', label: 'ABOVE THE CLOUDS', y: 3600 },
      { id: 'space', label: 'SPACE', y: 9600 },
      { id: 'orbit', label: 'ORBIT', y: 16800 },
      { id: 'moon', label: 'MOON SHOT', y: 30000 }   // shown as 384,400 km (the Moon's distance); ALT_CAP just above
    ],
    ALT_CAP: 31000,              // hard ceiling (u): the climb eases off from ALT_CAP - 1500 and stops here
    CLOUD_Y: 3000,               // cloud deck altitude for scenery
    // altimeter display: [world u, shown metres] knots (U.altM): true scale to 3 km, then SPACE = 100 km, ORBIT = 400 km,
    // MOON SHOT = 384,400 km; it stops counting there
    ALT_DISPLAY: [[3600, 3000], [9600, 100000], [16800, 400000], [30000, 384400000]],

    // oxygen: the helmet's air tank (helmet on at SPACE_Y, off below 0.84 * SPACE_Y). Drains in space;
    // empty = the dog blacks out (no flaps / dashes) and drops until it is back in breathable air.
    OXYGEN_TIME: 8,              // s of air in a full tank
    OXYGEN_REFILL: 0.5,          // tank fraction refilled per s once the helmet is off
    OXYGEN_LOW: 0.3,             // warning below this fraction
    OXYGEN_RESCUE: 0.25,         // tank share topped up when a meteor wakes the dog / is put out (no instant re-blackout)

    // results timing
    END_DELAY: 1.7,              // real seconds between run end and results card
    // (no run time limit: a flight lasts until the dog crashes or slides to a stop)

    // signposts: straight-line km (as the dog flies) from the Falkbuilt plant, 4100 106 Ave SE, Calgary
    // (~50.960 N, 113.960 W), great-circle to each town centre
    SIGNPOSTS: [
      { km: 0.6, name: 'Calgary', home: true },   // "Welcome to Calgary": you start here, so no km pill and not a HUD target
      { km: 22, name: 'Canada Olympic Park' },
      { km: 33, name: 'Bearspaw' },
      { km: 44, name: 'Cochrane' },
      { km: 63, name: 'Ghost Lake' },
      { km: 85, name: 'Exshaw' },
      { km: 99, name: 'Canmore' },
      { km: 115, name: 'Banff' },
      // past Banff: closer goals (the long empty stretches made the late run feel flat), each with a guaranteed
      // prize ring (objects.js signRing)
      { km: 141, name: 'Castle Mountain' },
      { km: 163, name: 'Lake Louise' },
      { km: 171, name: 'British Columbia', border: true },   // Continental Divide, Kicking Horse Pass
      { km: 183, name: 'Field, BC' },
      { km: 213, name: 'Golden' },
      { km: 251, name: 'Rogers Pass' },                      // snow sheds over the highway
      { km: 297, name: 'Revelstoke' },
      { km: 374, name: 'Salmon Arm' },
      { km: 448, name: 'Kamloops' },
      { km: 491, name: 'Merritt' },
      { km: 561, name: 'Hope' },
      { km: 632, name: 'Abbotsford' },
      { km: 679, name: 'Vancouver' }
    ],
    // ground biomes along the route: each runs up to `to` km. Scenery props + colour script and the per-biome
    // content mix in objects.js (TUNE.biome) key off DL.U.biome(km)
    BIOMES: [
      { id: 'city', to: 20 },        // SE Calgary to the west edge of the city
      { id: 'cop', to: 25 },         // Canada Olympic Park, 22 km
      { id: 'ranch', to: 60 },       // Bearspaw / Cochrane ranchland
      { id: 'forest', to: 84 },      // Ghost Lake foothills
      { id: 'mountain', to: 205 },   // the Rockies from Exshaw to the Continental Divide and Field
      { id: 'valley', to: 525 },     // Columbia / Shuswap / Thompson valleys: Golden, Rogers Pass, Revelstoke, Kamloops
      { id: 'rainforest', to: 676 }, // coastal rainforest from the Coquihalla to the Fraser Valley
      { id: 'ocean', to: 1e9 }       // Vancouver and the Pacific
    ]
  };

  // ORBIT milestone altitude (u), for code that keys off it (UFO, Earth view, altimeter)
  DL.CFG.ORBIT_Y = DL.CFG.MILESTONES.filter(function (m) { return m.id === 'orbit'; })[0].y;

  /* ------------------------------------------------------------------ utils */
  var U = (DL.U = {
    clamp: function (v, a, b) { return v < a ? a : v > b ? b : v; },
    lerp: function (a, b, t) { return a + (b - a) * t; },
    invLerp: function (a, b, v) { return (v - a) / (b - a); },
    smoothstep: function (a, b, v) { var t = U.clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); },
    approach: function (v, target, rate, dt) { return target + (v - target) * Math.exp(-rate * dt); },
    // shortest way round; JS % keeps the dividend's sign, so wrap with a floored modulo (a tumble winds
    // p.angle up far past 2*PI, and the old ((d + 3PI) % 2PI) - PI went the long way round from there)
    angLerp: function (a, b, t) { var T = Math.PI * 2, d = b - a + Math.PI; d = d - Math.floor(d / T) * T - Math.PI; return a + d * t; },
    dist2: function (ax, ay, bx, by) { var dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; },
    easeOutBack: function (t) { var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
    easeOutCubic: function (t) { return 1 - Math.pow(1 - t, 3); },
    easeInOut: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },
    toKm: function (u) { return u / DL.CFG.UNITS_PER_M / 1000; },
    toM: function (u) { return u / DL.CFG.UNITS_PER_M; },
    fromKm: function (km) { return km * 1000 * DL.CFG.UNITS_PER_M; },
    fmtKm: function (u) { var km = U.toKm(Math.max(0, u)); return (km < 100 ? km.toFixed(2) : km.toFixed(1)) + ' km'; },
    // Displayed altitude (m). The world is squashed vertically, so the altimeter is stylised: true scale up to
    // the cloud milestone (3 km), then geometric so SPACE_Y reads 100 km (Karman line), ORBIT 400 km (ISS
    // height) and MOON SHOT 384,400 km, where it stops counting. Gameplay always uses raw u.
    altM: function (u) {
      var C = DL.CFG, A = C.ALT_DISPLAY, y = Math.max(0, u);
      if (y <= A[0][0]) return y / C.UNITS_PER_M;
      if (y >= A[A.length - 1][0]) return A[A.length - 1][1];
      for (var i = 1; i < A.length; i++) {
        var a = A[i - 1], b = A[i];
        if (y <= b[0] || i === A.length - 1) return a[1] * Math.pow(b[1] / a[1], (y - a[0]) / (b[0] - a[0]));
      }
      return y / C.UNITS_PER_M;
    },
    fmtAlt: function (u) { var m = U.altM(u); return m >= 100000 ? String(Math.round(m / 1000)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' km' : m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 1 : 2) + ' km' : Math.round(m) + ' m'; },
    // stylised speedometer (CFG.SPEED_DISPLAY_K), not the distance scale: see ui.js SPEED_K
    fmtSpeed: function (uPerS) { return Math.round(Math.max(0, uPerS) * DL.CFG.SPEED_DISPLAY_K) + ' km/h'; },
    /** ground biome id at km (DL.CFG.BIOMES) */
    biome: function (km) { var B = DL.CFG.BIOMES; for (var i = 0; i < B.length - 1; i++) if (km < B[i].to) return B[i].id; return B[B.length - 1].id; },
    todayKey: function (d) {
      d = d || new Date();
      var m = d.getMonth() + 1, day = d.getDate();
      return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
    },
    hash: function (str) { var h = 2166136261; for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  });

  /* ------------------------------------------------------------- seeded rng */
  // mulberry32. DL.RNG(seed) -> rng with .next() .range(a,b) .int(a,b) .pick(arr) .chance(p)
  DL.RNG = function (seed) {
    var s = (seed >>> 0) || 1;
    var r = {
      seed: s,
      next: function () {
        s = (s + 0x6D2B79F5) >>> 0;
        var t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      },
      range: function (a, b) { return a + (b - a) * r.next(); },
      int: function (a, b) { return Math.floor(a + (b - a + 1) * r.next()); },
      pick: function (arr) { return arr[Math.floor(r.next() * arr.length)]; },
      chance: function (p) { return r.next() < p; }
    };
    return r;
  };
  // cosmetic (non-simulation) randomness, e.g. particles. Never use for gameplay.
  DL.frand = function (a, b) { return a + (b - a) * Math.random(); };

  /* -------------------------------------------------------------- event bus */
  var handlers = {};
  DL.events = {
    on: function (name, fn) { (handlers[name] = handlers[name] || []).push(fn); return fn; },
    off: function (name, fn) { var l = handlers[name]; if (!l) return; var i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
    once: function (name, fn) { var w = function (p) { DL.events.off(name, w); fn(p); }; return DL.events.on(name, w); },
    emit: function (name, payload) {
      var l = handlers[name];
      if (DL.debug && DL.debug.logEvents) DL.debug.eventLog.push({ name: name, t: performance.now() });
      if (!l) return;
      l = l.slice();
      for (var i = 0; i < l.length; i++) {
        try { l[i](payload || {}); } catch (e) { console.error('[DL.events] handler for "' + name + '" threw:', e); }
      }
    }
  };

  /* ------------------------------------------------------------------ input */
  // One-button game: 'action' (Space / ArrowUp / W / left click / tap) pushes, jumps and flaps. During a run
  // (gauge / ramp / flight, not paused) ANY key and ANY mouse button is 'action' too ("press any button"), except
  // the keys with their own job: Esc / P pause, M mute, - / = volume, and browser keys (F1-F12, Tab, modifiers,
  // Ctrl/Alt/Meta combos).
  // Menus also use 'down' (ArrowDown / S), 'left'/'right', 'confirm' (Enter), 'pause' (Esc / P), 'mute' (M),
  // 'fullscreen' (F).
  // ArrowUp / W also set the silent 'up' flag alongside 'action' (menus: previous item).
  var KEYMAP = {
    Space: 'action', ArrowUp: 'action', KeyW: 'action',
    ArrowDown: 'down', KeyS: 'down',
    Escape: 'pause', KeyP: 'pause',
    ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
    Enter: 'confirm', NumpadEnter: 'confirm', KeyM: 'mute', KeyQ: 'quality', KeyF: 'fullscreen'
  };
  var down = {}, pending = {};
  var RESERVED = /^(Escape|KeyP|KeyM|KeyQ|KeyF|Minus|Equal|NumpadSubtract|NumpadAdd|Tab|CapsLock|NumLock|ScrollLock|PrintScreen|Pause|ContextMenu|Shift(Left|Right)|Control(Left|Right)|Alt(Left|Right)|Meta(Left|Right)|OS(Left|Right)|F\d+|Audio.*|Media.*|Browser.*|Launch.*|Volume.*|Power|Sleep|WakeUp|Unidentified|)$/;
  function inRun() { var G = DL.Game; return !!(G && !G.paused && (G.state === 'gauge' || G.state === 'ramp' || G.state === 'flight')); }
  function typingIn(t) { return !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)); }
  /** true when this key press counts as the one button: mapped to 'action', or any other non-reserved key mid-run */
  function anyKeyAction(e) { return inRun() && !e.ctrlKey && !e.altKey && !e.metaKey && !RESERVED.test(e.code || '') && !typingIn(e.target); }
  var Input = (DL.Input = {
    isDown: function (b) { return !!down[b]; },
    // edge-triggered, consumed by the simulation
    consume: function (b) { if (pending[b]) { pending[b] = 0; return true; } return false; },
    peek: function (b) { return !!pending[b]; },
    // synthetic (debug/autopilot/UI). up: the press came from ↑ / W (menus treat it as "previous item", not "activate")
    press: function (b, up) { pending[b] = 1; DL.events.emit('input', { button: b, up: !!up }); },
    clear: function () { pending = {}; },
    pointerActive: false
  });
  window.addEventListener('keydown', function (e) {
    var b = KEYMAP[e.code];
    if (b !== 'action' && b !== 'pause' && b !== 'mute' && b !== 'quality' && b !== 'fullscreen' && anyKeyAction(e)) b = 'action';
    if (!b) return;
    if (b === 'quality') { if (!e.repeat && !typingIn(e.target) && !e.ctrlKey && !e.altKey && !e.metaKey) Render.cycleQuality(); return; }
    // F: fullscreen, toggled right here inside the key event (browsers only allow it from a user gesture)
    if (b === 'fullscreen') { if (!e.repeat && !typingIn(e.target) && !e.ctrlKey && !e.altKey && !e.metaKey && DL.UI && DL.UI.fullscreen) DL.UI.fullscreen.toggle(); return; }
    if (b === 'action' || b === 'down' || b === 'left' || b === 'right') e.preventDefault();
    if (e.repeat) return;
    down[b] = true;
    var isUp = e.code === 'ArrowUp' || e.code === 'KeyW';
    if (isUp) pending.up = 1;
    Input.press(b, isUp);
    if (DL.Audio && DL.Audio.unlock) DL.Audio.unlock();
  }, { passive: false });
  window.addEventListener('keyup', function (e) { var b = KEYMAP[e.code]; if (b) down[b] = false; else down.action = false; });
  DL.Input.anyKeyAction = anyKeyAction;
  // Gamepad API (polled once per frame by DL.Loop): during a run ANY button flaps (Start / Back = pause); in menus
  // A = action, B = back (pause), the d-pad / left stick move (up = previous item). Input.gamepad = false turns it
  // off (settings). Presses emit the usual `input` event with pad: true.
  Input.gamepad = true;
  var padPrev = {}, PAD_MENU = { 0: 'action', 1: 'pause', 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
  function padPress(b) {
    if (b === 'up') { pending.up = 1; pending.action = 1; DL.events.emit('input', { button: 'action', up: true, pad: true }); }
    else { pending[b] = 1; DL.events.emit('input', { button: b, up: false, pad: true }); }
    if (DL.Audio && DL.Audio.unlock) DL.Audio.unlock();
  }
  Input.pollPads = function () {
    if (!Input.gamepad || !navigator.getGamepads) return;
    var pads; try { pads = navigator.getGamepads(); } catch (e) { return; }
    for (var i = 0; pads && i < pads.length; i++) {
      var p = pads[i]; if (!p || !p.connected) continue;
      for (var j = 0; j < p.buttons.length; j++) {
        var bt = p.buttons[j], on = !!(bt && (bt.pressed || bt.value > 0.5)), key = p.index + ':' + j;
        if (on && !padPrev[key]) {
          if (j === 8 || j === 9) padPress('pause');
          else if (inRun()) padPress('action');
          else if (PAD_MENU[j]) padPress(PAD_MENU[j]);
        }
        padPrev[key] = on;
      }
      // left stick as a d-pad in menus (edge-triggered past 0.6)
      var ax = p.axes || [], dirs = [[0, -1, 'left'], [0, 1, 'right'], [1, -1, 'up'], [1, 1, 'down']];
      for (var d = 0; d < dirs.length; d++) {
        var a = ax[dirs[d][0]] || 0, onA = a * dirs[d][1] > 0.6, k2 = p.index + ':a' + d;
        if (onA && !padPrev[k2] && !inRun()) padPress(dirs[d][2]);
        padPrev[k2] = onA;
      }
    }
  };
  window.addEventListener('blur', function () { down = {}; if (DL.Game && DL.Game.autoPause) DL.Game.autoPause(); });
  DL.bindPointer = function (el) {
    // left button / touch / pen = action; right and middle mouse buttons too during a run (any button), else nothing
    el.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      if (DL.Audio && DL.Audio.unlock) DL.Audio.unlock();
      if (e.pointerType === 'mouse' && e.button !== 0 && !inRun()) return;
      down.action = true;
      Input.pointerActive = true;
      Input.press('action');
    }, { passive: false });
    var up = function (e) {
      down.action = false;
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', function () { down.action = false; });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  };
  // no browser context menu anywhere on the game stage (the DOM HUD/menus sit over the canvas);
  // text fields (pilot name) keep theirs for paste
  window.addEventListener('contextmenu', function (e) {
    var t = e.target, stage = document.getElementById('stage');
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    if (!stage || stage.contains(t)) e.preventDefault();
  });

  /* -------------------------------------------------------- render quality */
  // DL.Render: the render scale (canvas backing px per CSS px, may go BELOW 1: the canvas is then upscaled by
  // CSS) and the detail tier. quality setting (persisted in settings.quality):
  //   'auto' (default): adapts to the frame rate along a ladder: full device DPR -> ... -> 1x (high tier) ->
  //                     1x low tier -> 0.85x -> 0.72x -> 0.6x (low tier). Steps down after 1.5 s under 55 fps
  //                     (in play only, not on the menus), kept only if it made the frame rate clearly better;
  //                     back up after 10 s at >= 56 fps; an up-step that has to step down again within 20 s
  //                     blocks that level for 30 s, doubling each time (max 8 min): no oscillation.
  //   'high': full device DPR (max 2.5), high tier, no adaptation.
  //   'low':  low tier at <= 1x, adapting between 1x and 0.5x.
  // Low tier (DL.Render.low): sky + background drawn into a half-resolution buffer and upscaled once
  // (game.js), FX particle caps x0.4 and half the ambient snow (fx.js), no blurred glow stamp on the dog's
  // contrast rim (dogs.js). Purely cosmetic: the simulation never reads any of this.
  var RQ = ['auto', 'high', 'low'];
  var Render = (DL.Render = {
    quality: 'auto', tier: 'high', low: false, level: 0, levels: [],
    QUALITIES: RQ,
    getQuality: function () { return Render.quality; },
    /** set + persist the quality ('auto' | 'high' | 'low'); emits 'renderQuality' */
    setQuality: function (q, noSave) {
      if (RQ.indexOf(q) < 0) q = 'auto';
      Render.quality = q;
      if (!noSave && DL.Storage && DL.Storage.getSettings) { var s = DL.Storage.getSettings(); s.quality = q; DL.Storage.setSettings(s); }
      Render.rebuild();
      DL.events.emit('renderQuality', Render.info());
      return q;
    },
    /** cycle auto -> high -> low (the Q key) */
    cycleQuality: function () {
      var q = Render.setQuality(RQ[(RQ.indexOf(Render.quality) + 1) % RQ.length]);
      if (DL.FX && DL.FX.toast) DL.FX.toast('QUALITY: ' + q.toUpperCase() + (q === 'auto' ? ' (adapts to the frame rate)' : q === 'low' ? ' (faster)' : ' (sharpest)'));
      return q;
    },
    info: function () { return { quality: Render.quality, tier: Render.tier, gpu: Render.gpu, gl: !!(Render.gl && !Render.gl.lost && Render.glLayers > 0), dpr: DL.screen.dpr, deviceDpr: deviceDpr(), level: Render.level, levels: Render.levels.length, changes: ad.changes || 0 }; },
    deviceDpr: function () { return deviceDpr(); },
    /** rebuild the ladder for the current quality / device DPR and jump to its top */
    rebuild: function () {
      var base = Render.base = deviceDpr(), L = [], d;
      if (Render.quality === 'high') L.push({ dpr: base, low: false });
      else if (Render.quality === 'low') { d = Math.min(1, base); L.push({ dpr: d, low: true }); [0.85, 0.72, 0.6, 0.5].forEach(function (x) { if (x < d - 0.01) L.push({ dpr: x, low: true }); }); }
      else {
        for (d = base; d > 1.1; d *= 0.8) L.push({ dpr: d, low: false });
        d = Math.min(1, base); L.push({ dpr: d, low: false }); L.push({ dpr: d, low: true });
        [0.85, 0.72, 0.6].forEach(function (x) { if (x < d - 0.01) L.push({ dpr: x, low: true }); });
      }
      Render.levels = L; ad.blocked = {}; ad.fails = 0; ad.low = 0; ad.high = 0; ad.lowSum = 0; ad.c30 = 0; ad.capped = false; ad.verify = null; ad.floor = null;
      // auto starts at <= 2x: above that the extra pixels are barely visible on a phone but cost GPU fill
      // (Pixel, 2.625x screen: 2.5x ran 51 fps where 2x held 60); it steps up after 10 s of a clean 60
      var start = 0;
      // Auto starts at <= 2x on a 2D canvas, at full resolution with the WebGL renderer (holds 60 there on a Pixel)
      var maxStart = Render.gl ? Infinity : AUTO_START_DPR;
      if (Render.quality === 'auto') while (start < L.length - 1 && L[start].dpr > maxStart + 0.01) start++;
      Render.setLevel(start);
    },
    setLevel: function (i) {
      var L = Render.levels; i = Math.max(0, Math.min(L.length - 1, i));
      Render.level = i; Render.low = L[i].low; Render.tier = Render.low ? 'low' : 'high';
      var S = DL.screen;
      if (S.resize && (Math.abs(S.dpr - L[i].dpr) > 0.001 || !S.sized)) S.resize(); else S.dpr = L[i].dpr;
    }
  });
  function deviceDpr() { return Math.min(window.devicePixelRatio || 1, 2.5); }
  // DL.Render.gpu: is the 2D canvas GPU-rasterized? No API says so; a WebGL renderer that is a real GPU (not
  // SwiftShader / llvmpipe / a software adapter) means Chrome / Safari / Firefox also accelerate 2D canvas.
  // What is cheap differs: on a GPU, gradients and blending are nearly free but every offscreen canvas that is
  // redrawn and then drawn in the same frame costs a raster pass + flush; on software it's the other way round.
  // ?gpu=0 / ?gpu=1 overrides (tests, bench).
  function detectGpu() {
    var q = /[?&]gpu=([01])/.exec(location.search);
    if (q) return q[1] === '1';
    try {
      var c = document.createElement('canvas'), gl = c.getContext('webgl', { failIfMajorPerformanceCaveat: true });
      if (!gl) return false;
      var ext = gl.getExtension('WEBGL_debug_renderer_info');
      var r = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      var lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
      return !/swiftshader|llvmpipe|softpipe|software|basic render/i.test(r);
    } catch (e) { return false; }
  }
  Render.gpu = detectGpu();
  // DL.Render.gl: the WebGL renderer (DL.GLCanvas, glcanvas.js), on by default on a real GPU (Render.gpu): it
  // draws the frame on a WebGL canvas behind the 2D one. On phones the 2D canvas is limited by Chrome's raster
  // thread (draw-call bound); the same drawing code through WebGL costs ~1/3 of the GPU-process time (PERF.md).
  // Render.glLayers: how many of the render layers (game.js LAYERS: sky, background, ground, ..., hud) it draws,
  // from the back; the 2D canvas (then with alpha) draws the rest, and is made invisible when it has none.
  // 99 = all. ?gl=0 turns it off, ?gl=N draws the first N layers with it (forced, also without a GPU: tests).
  // Changeable at run time (A/B). If WebGL is unavailable or its context is lost, the 2D canvas draws everything.
  var glq = /[?&]gl=(\d+)/.exec(location.search);
  Render.glLayers = glq ? +glq[1] : Render.gpu ? 99 : 0;
  Render.gl = null;
  var AUTO_START_DPR = 2;
  // adaptive state: half-second fps samples below / above the thresholds, blocked (failed) levels
  var ad = { low: 0, high: 0, blocked: {}, fails: 0, upAt: -1e9, upFrom: -1, c30: 0, from30: -1, capped: false };
  var FPS_BAD = 55, FPS_GOOD = 56;
  var MENU_STATES = { title: 1, select: 1, results: 1, scores: 1 };
  function near30(fps) { return fps > 28.5 && fps < 31.5; }
  Render._adapt = function (fps, now) {
    var L = Render.levels;
    if (ad.t0 == null) ad.t0 = now;
    // (not while the tab is hidden, nor in the first 3 s after load: script parsing and sprite caches make
    //  the first frames slow on every machine)
    if (L.length < 2 || document.hidden || now - ad.t0 < 3) { ad.low = ad.high = 0; return; }
    // nor while paused or the settings card is up: a full-screen blurred overlay (backdrop-filter) sits over the
    // canvas, which says nothing about play. On an iPhone the pause card cost enough to step the level down every
    // 1.5 s, all the way to the bottom, and climbing back takes 10 s of a clean 60 per step.
    var G = DL.Game;
    if ((G && G.paused) || (DL.UI && DL.UI.modalOpen && DL.UI.modalOpen())) { ad.low = ad.high = 0; return; }
    ad.changes = ad.changes || 0;
    // A step down that changed nothing is undone (below), and the rate it stalled at becomes a floor: lower
    // samples count as missed only when clearly under it. It goes once the rate is good again or well above it.
    if (ad.floor != null && (fps >= FPS_GOOD || fps > ad.floor + 10)) ad.floor = null;
    // a step down is checked: 0.75 s to settle, then 1 s of samples has to be clearly faster than before the
    // step. If not, the resolution wasn't what held the frame rate back (an overheated, throttled phone: an
    // iPhone in BrowserStack ran 35-39 fps with nothing drawn at all; a busy main thread; a DOM screen) and
    // the step only blurred the picture: the level goes back and the rate becomes the floor
    var vf = ad.verify;
    if (vf) {
      if (now - vf.at < 0.75) return;
      vf.sum += fps; vf.n++;
      if (vf.n < 2) return;
      ad.verify = null; ad.low = ad.high = 0;
      var after = vf.sum / vf.n;
      if (after < vf.fps + Math.max(3, vf.fps * 0.08)) { ad.floor = Math.max(vf.fps, after); ad.changes++; Render.setLevel(vf.from); }
      return;
    }
    // On the menus (title, dog select, results, top 10) the level only steps up: what costs frames there is
    // building a DOM screen and the warm-up (DL.Warm: sprites, banner letters, texture uploads, on purpose in
    // idle time), not the canvas resolution. A step down there also restarted the warm-up (a resize), so on an
    // iPhone (no requestIdleCallback) the quality fell to the bottom on the title / results and stayed there.
    var menu = !!(G && MENU_STATES[G.state]);
    // A display throttled to 30 Hz (battery saver) reads a steady 30, but so does a GPU-bound frame on a 60 Hz
    // display (every other vsync): on a phone the frame rate snaps to 60 / 30 / 20. So a steady 30 is treated as
    // overload first; only when two step-downs taken at ~30 change nothing is it a cap: the level goes back to
    // where the ~30 began and ~30 samples are ignored until the rate is clearly above it again.
    if (ad.capped) { if (fps > 45) ad.capped = false; else if (near30(fps)) { ad.low = ad.high = 0; return; } }
    if (!near30(fps)) ad.c30 = 0;
    var bad = fps < FPS_BAD && (ad.floor == null || fps < ad.floor - 6);
    // (a sample between bad and good, or under the bad line but on the floor, holds both counts: a phone that
    //  reads 55-57 with the odd dropped frame still climbs back; a missed sample resets the climb)
    if (bad && !menu) { ad.low++; ad.lowSum = (ad.lowSum || 0) + fps; ad.high = 0; }
    else if (fps >= FPS_GOOD) { ad.high++; ad.low = 0; ad.lowSum = 0; }
    else if (fps < FPS_BAD && ad.floor == null) { ad.high = 0; ad.low = 0; ad.lowSum = 0; }
    // step down after 1.5 s of missed frames (two steps when far off), up after 10 s at >= 56
    if (ad.low >= 3 && Render.level < L.length - 1) {
      var avgLow = ad.lowSum / ad.low;
      if (near30(fps)) {
        if (ad.c30 === 0) ad.from30 = Render.level;
        if (++ad.c30 > 2) {
          ad.capped = true; ad.c30 = 0; ad.low = ad.high = 0; ad.lowSum = 0; ad.changes++;
          Render.setLevel(ad.from30);
          return;
        }
      }
      // an up-step that didn't hold: block that level for a while (30 s, 60 s, ... max 8 min)
      if (Render.level === ad.upTo && now - ad.upAt < 20) { ad.fails++; ad.blocked[Render.level] = now + Math.min(480, 30 * Math.pow(2, ad.fails - 1)); }
      ad.low = 0; ad.high = 0; ad.lowSum = 0; ad.changes++;
      var from = Render.level;
      Render.setLevel(Render.level + (fps < 40 && !near30(fps) ? 2 : 1));
      // (a step at ~30 is judged by the 30-cap rule above, not checked)
      if (!near30(fps)) ad.verify = { at: now, from: from, fps: avgLow, sum: 0, n: 0 };
    } else if (ad.high >= 20 && Render.level > 0) {
      ad.high = 0;
      if ((ad.blocked[Render.level - 1] || 0) > now) return;
      ad.upAt = now; ad.upTo = Render.level - 1; ad.changes++;
      Render.setLevel(Render.level - 1);
    }
  };

  /* -------------------------------------------------------- canvas & viewport */
  DL.screen = { w: 960, h: 540, dpr: 1, canvas: null, ctx: null };
  DL.initCanvas = function (canvas) {
    var S = DL.screen;
    S.canvas = canvas;
    if (Render.glLayers > 0 && DL.GLCanvas) {
      var gc = document.createElement('canvas');
      gc.id = 'gl'; gc.setAttribute('aria-hidden', 'true');
      gc.style.cssText = 'position:absolute;inset:0;display:block;pointer-events:none';
      canvas.parentNode.insertBefore(gc, canvas);
      try { Render.gl = new DL.GLCanvas(gc); Render.gpu = true; }
      catch (e) { console.warn('[render] WebGL layer unavailable:', e); gc.remove(); Render.gl = null; Render.glLayers = 0; }
    }
    S.ctx = canvas.getContext('2d', { alpha: !!Render.gl });
    function resize() {
      if (Render.levels.length && Math.abs(deviceDpr() - Render.base) > 0.01) { Render.rebuild(); return; } // moved to another screen / zoomed
      var lv = Render.levels[Render.level];
      S.dpr = lv ? lv.dpr : deviceDpr(); S.sized = true;
      S.w = Math.max(320, window.innerWidth);
      S.h = Math.max(240, window.innerHeight);
      canvas.width = Math.round(S.w * S.dpr);
      canvas.height = Math.round(S.h * S.dpr);
      canvas.style.width = S.w + 'px';
      canvas.style.height = S.h + 'px';
      if (Render.gl) {
        var gc = Render.gl.canvas;
        gc.width = canvas.width; gc.height = canvas.height;
        gc.style.width = S.w + 'px'; gc.style.height = S.h + 'px';
      }
      DL.events.emit('resize', { w: S.w, h: S.h, dpr: S.dpr });
    }
    window.addEventListener('resize', resize);
    S.resize = resize;
    var q0 = DL.Storage && DL.Storage.getSettings ? DL.Storage.getSettings().quality : 'auto';
    Render.setQuality(q0, true); // builds the ladder and sizes the canvas
    return S;
  };

  // Offscreen canvas helper for sprite caching (HiDPI aware).
  DL.makeCanvas = function (w, h, scale) {
    scale = scale || 1;
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w * scale));
    c.height = Math.max(1, Math.ceil(h * scale));
    var x = c.getContext('2d');
    x.scale(scale, scale);
    return { canvas: c, ctx: x, w: w, h: h, scale: scale };
  };

  /* ------------------------------------------------------------- main loop */
  // DL.Loop.start({ step(dt), render(alpha, realDt), timeScale() })
  DL.Loop = {
    running: false,
    fps: 60,
    simTime: 0,
    start: function (opts) {
      var acc = 0, last = performance.now(), STEP = DL.CFG.STEP, fpsAcc = 0, fpsN = 0;
      DL.Loop.running = true;
      function frame(now) {
        if (!DL.Loop.running) return;
        var real = Math.min(0.1, Math.max(0, (now - last) / 1000));
        last = now;
        fpsAcc += real; fpsN++;
        if (fpsAcc > 0.5) {
          DL.Loop.fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0;
          // adaptive render scale / detail tier (DL.Render, quality 'auto' / 'low')
          Render._adapt(DL.Loop.fps, now / 1000);
        }
        if (Input.pollPads) Input.pollPads();
        var ts = opts.timeScale ? opts.timeScale() : 1;
        acc += real * ts;
        var n = 0;
        while (acc >= STEP && n < DL.CFG.MAX_STEPS_PER_FRAME) {
          try { opts.step(STEP); } catch (e) { console.error('[DL.Loop] step error', e); DL.Loop.lastError = e; }
          DL.Loop.simTime += STEP;
          acc -= STEP; n++;
        }
        if (n >= DL.CFG.MAX_STEPS_PER_FRAME) acc = 0;
        try { opts.render(acc / STEP, real); } catch (e2) { console.error('[DL.Loop] render error', e2); DL.Loop.lastError = e2; }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }
  };
})();

/* ------------------------------------------------------------ warm-up */
// DL.Warm: first-use work done ahead, in idle time on the menus, so the first storm / jump / freeze of a session
// doesn't stutter (each first sight cost a 15-25 ms frame on the phone: building a sprite, baking banner letters,
// uploading a texture). Modules register list makers: DL.Warm.add(fn), fn(view) -> array of tasks; a task builds
// one thing and may return image sources (canvases) whose textures are then uploaded too (WebGL). Runs only on the
// title / select / results / scores screens, never during a run, one task at a time in idle slices (a single big
// sprite may still take one frame there: harmless on a menu). Starts once the title is up and again after a
// resize or a render-level change (banner letters and screen overlays depend on the screen); cached work makes a
// repeat nearly free. DL.Warm.info() -> {done, total} (tests).
(function () {
  'use strict';
  var DL = window.DL;
  var Warm = DL.Warm = { makers: [], queue: [], done: 0, total: 0, MENUS: { title: 1, select: 1, results: 1, scores: 1 } };
  var pending = false, restartT = 0;
  Warm.add = function (fn) { Warm.makers.push(fn); };
  Warm.info = function () { return { done: Warm.done, total: Warm.total, left: Warm.queue.length }; };
  Warm.start = function () {
    var v = DL.Game && DL.Game.view;
    if (!v || !v.w) { setTimeout(Warm.start, 300); return; }
    var q = [];
    for (var i = 0; i < Warm.makers.length; i++) {
      try { q = q.concat(Warm.makers[i](v) || []); } catch (e) { console.error('[DL.Warm] list', e); }
    }
    Warm.queue = q; Warm.total = q.length; Warm.done = 0;
    schedule();
  };
  function schedule() {
    if (pending || !Warm.queue.length) return;
    pending = true;
    if (window.requestIdleCallback) requestIdleCallback(slice, { timeout: 400 }); else setTimeout(slice, 50);
  }
  function slice(dl) {
    pending = false;
    var st = DL.Game && DL.Game.state;
    if (!Warm.MENUS[st] || document.hidden) { setTimeout(schedule, 400); return; }
    var t0 = performance.now(), gl = DL.Render && DL.Render.gl;
    do {
      var task = Warm.queue.shift(), out = null;
      try { out = task(); } catch (e) { console.error('[DL.Warm] task', e); }
      if (out && gl && !gl.lost) {
        out = [].concat(out);
        for (var k = 0; k < out.length; k++) if (out[k]) gl.preload(out[k], true);
      }
      Warm.done++;
    } while (Warm.queue.length && (dl && dl.timeRemaining ? dl.timeRemaining() > 6 : performance.now() - t0 < 6));
    schedule();
  }
  function restart() { clearTimeout(restartT); restartT = setTimeout(Warm.start, 500); }
  DL.events.on('ready', function () { setTimeout(Warm.start, 800); });
  DL.events.on('resize', restart);
  DL.events.on('renderQuality', restart);
})();

/* ------------------------------------------------------------ update check */
// DL.Update: GitHub Pages caches files for 10 min and a phone tab can stay open for days. index.html carries
// <meta name="build"> and ?v=<hash> on every script (tools/stamp.mjs, run by the pre-commit hook), so loading
// the current index.html always gets current scripts. Here an open page re-fetches index.html (revalidating:
// a cheap 304 when nothing changed) shortly after start and whenever the tab comes back to the front; on a newer
// build it reloads, but only on the title screen with no settings card open (never mid-run or on the results),
// and at most once per build per tab session (sessionStorage), so a lagging CDN can't cause a reload loop.
// Off on file:// (tests).
(function () {
  'use strict';
  var DL = window.DL;
  function buildOf(html) { var m = /<meta name="build" content="([0-9a-f]+)"/.exec(html || ''); return m ? m[1] : null; }
  var meta = document.querySelector('meta[name="build"]');
  var U = DL.Update = { build: meta ? meta.content : null, latest: null, pending: false, buildOf: buildOf };
  U.isNewer = function (html) { var b = buildOf(html); return !!(b && U.build && b !== U.build); };
  function canReload() {
    var G = DL.Game;
    return !!(G && G.state === 'title' && !(DL.UI && DL.UI.modalOpen && DL.UI.modalOpen()));
  }
  U.tryReload = function () {
    if (!U.pending || !canReload()) return false;
    try {
      if (sessionStorage.getItem('dl-reloaded-for') === U.latest) return false;
      sessionStorage.setItem('dl-reloaded-for', U.latest);
    } catch (e) { return false; }
    location.reload();
    return true;
  };
  var lastCheck = 0;
  U.check = function () {
    if (!/^https?:$/.test(location.protocol) || !U.build || !window.fetch) return;
    lastCheck = Date.now();
    fetch(location.pathname, { cache: 'no-cache' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (t) {
      if (!U.isNewer(t)) return;
      U.latest = buildOf(t); U.pending = true;
      U.tryReload();
    }).catch(function () { /* offline: keep playing */ });
  };
  window.addEventListener('load', function () { setTimeout(U.check, 1500); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck > 60000) U.check();
  });
  setInterval(function () { if (U.pending) U.tryReload(); }, 1000);
})();
