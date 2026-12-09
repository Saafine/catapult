/* =====================================================================
 * fx.js  (owner: FX/Audio)
 * Particles (sprite-cached, additive glow), world popups, per-letter
 * animated screen banners (PERFECT JUMP!, SPLAT!, KABOOM!...), trauma
 * camera shake + directional kick spring, hit-stop, slow motion with
 * cinematic letterbox, screen flashes, frost / heat vignettes, ice cracks,
 * lens splats, speed lines, motion trails, depth-layered ambient snow,
 * lightning, fireworks. Driven entirely by DL.events + player state.
 *
 * API:
 *   DL.FX.init() / reset()
 *   DL.FX.update(dt, world)      game time (slow-mo affects particles)
 *   DL.FX.realUpdate(realDt)     real time (banners, shake, slow-mo timers)
 *   DL.FX.draw(ctx, view, layer) world-space ('back' behind dog, 'front' in front)
 *   DL.FX.drawScreen(ctx, view)  screen-space overlays
 *   DL.FX.burst(kind, x, y, opts)   kinds: snow, sparkle, confetti, fire, smoke, ice, spark, ring, puff,
 *                                   water, debris, stars, feathers, firework, embers, flakes, wisps, glint
 *   DL.FX.banner(text, opts)        opts {color, stroke, sub, dur, size, slot:'main'|'sub', style:'pop'|'slam'|'drop', rays, delay, tape}
 *                                   (tape: comic hazard-tape plate: FALK OFF THE ROOF! on a missed jump and the
 *                                   rotating Falker mishap sub banner OOPS, FALKER! / FALK-TASTROPHE! / ...)
 *   DL.FX.popup(text, x, y, opts)   world-space floating text {color, size, dur}
 *   DL.FX.shake(trauma)             0..1 additive
 *   DL.FX.kick(dx, dy)              directional camera punch (screen px)
 *   DL.FX.hitstop(sec)              freeze game time briefly (real seconds)
 *   DL.FX.slowmo(scale, dur)        e.g. (0.2, 1.5) real seconds
 *   DL.FX.flash(color, alpha)
 *   DL.FX.toast(text)               small screen notice (volume / mute)
 *   DL.FX.timeScale() -> current hit-stop * slow-mo factor (game multiplies sim dt)
 *   DL.FX.shakeOffset() -> {x, y, a}
 *   DL.FX.stats() -> {parts, banners, ...} (debug)
 *   DL.FX.warp() -> {level 0..9, k, red, th}  speed easter egg (emits 'warp' {level, enter}); warp streaks,
 *                                   ENGAGE! / BEAM ME UP, FALKER! / MAXIMUM WARP! / RED ALERT! lines, red-alert pulse
 *   'falkedUp' {reason} -> Falker mishap sub banner, rotating FX.MISHAP_LINES (FX emits it after crash/zap/freeze/
 *                                   missedJump if nobody did; a missed jump shows FALK OFF THE ROOF! instead)
 *   'spaceRocket' {phase:'spot'|'ride'|'release'} -> SUPER ROCKET AHEAD! cue / NEXT STOP: MARS! banner + rumble
 *   'oxygen' {phase:'low'|'out'|'wake'} -> LOW OXYGEN! popup / OUT OF AIR! banner / GASP! AIR! popup
 *   World popups avoid DL.UI.hudZones() (HUD keep-out rects) and the banners.
 * ===================================================================== */
(function () {
  'use strict';
  var DL = window.DL, U = DL.U, E = DL.events, R = DL.frand, CFG = DL.CFG;
  var FX = (DL.FX = {});
  var TAU = Math.PI * 2, clamp = U.clamp, lerp = U.lerp;
  var FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Arial Black", sans-serif';
  var MAX = 1700, SMAX = 700;

  var parts = [], sparts = [], pool = [], popups = [], banners = [], bolts = [], emitters = [], lens = [], cracks = [], shells = [];
  var trail = [], trailAcc = 0;
  var trauma = 0, shakeT = 0, kick = { x: 0, y: 0, vx: 0, vy: 0 };
  var flashC = '#ffffff', flashA = 0, flashDecay = 2.2;
  var slow = { scale: 1, t: 0, dur: 0 }, hit = 0, bars = 0;
  var frameDt = 0, frameDtB = 0, realT = 0, toastO = null, acc = {};
  var flakesFar = [], flakesNear = [], lastCam = null;
  var speedSlots = [];
  var cueRing = 0;

  function W() { return DL.Game && DL.Game.world; }
  function P() { var w = W(); return w && w.player; }
  function rate(key, perSec, dt) { var a = (acc[key] || 0) + perSec * dt; var n = Math.floor(a); acc[key] = a - n; return n; }
  function pick(a) { return a[(Math.random() * a.length) | 0]; }

  /* ------------------------------------------------------------ colour utils */
  function hexRgb(h) {
    if (typeof h !== 'string' || h[0] !== '#') return [255, 255, 255];
    if (h.length === 4) h = '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
    var n = parseInt(h.slice(1, 7), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgba(h, a) { var c = hexRgb(h); return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }
  function mixHex(a, b, k) {
    var x = hexRgb(a), y = hexRgb(b);
    return 'rgb(' + Math.round(lerp(x[0], y[0], k)) + ',' + Math.round(lerp(x[1], y[1], k)) + ',' + Math.round(lerp(x[2], y[2], k)) + ')';
  }
  var FIREWORK_COLS = ['#ff4d6d', '#ffd60a', '#7bf1a8', '#4cc9f0', '#f72585', '#ffffff', '#b8f2e6', '#ff9e00'];
  var CONFETTI_COLS = ['#e63946', '#ffb703', '#2a9d8f', '#3a86ff', '#ff006e', '#ffffff', '#8338ec', '#06d6a0'];

  /* ------------------------------------------------------------ sprite cache */
  var SPR = {}, cache = {}, FIRE_N = null;
  function cv(w, h) { var c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return c; }
  function cached(key, fn) { return cache[key] || (cache[key] = fn()); }
  function radial(size, stops) {
    var c = cv(size, size), x = c.getContext('2d'), r = size / 2, g = x.createRadialGradient(r, r, 0, r, r, r);
    for (var i = 0; i < stops.length; i++) g.addColorStop(stops[i][0], stops[i][1]);
    x.fillStyle = g; x.fillRect(0, 0, size, size);
    return c;
  }
  function tint(base, color, key) {
    return cached('t' + key + color, function () {
      var c = cv(base.width, base.height), x = c.getContext('2d');
      x.drawImage(base, 0, 0);
      x.globalCompositeOperation = 'source-in'; x.fillStyle = color; x.fillRect(0, 0, c.width, c.height);
      return c;
    });
  }
  function glowSpr(col) {
    return cached('g' + col, function () { return radial(64, [[0, 'rgba(255,255,255,1)'], [0.14, rgba(col, 1)], [0.42, rgba(col, 0.42)], [1, rgba(col, 0)]]); });
  }
  function dotSpr(col) {
    return cached('d' + col, function () { return radial(32, [[0, rgba(col, 1)], [0.55, rgba(col, 0.95)], [1, rgba(col, 0)]]); });
  }
  function starSpr(col) {
    return cached('s' + col, function () {
      var c = cv(64, 64), x = c.getContext('2d');
      var g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, rgba(col, 0.85)); g.addColorStop(0.28, rgba(col, 0.3)); g.addColorStop(1, rgba(col, 0));
      x.fillStyle = g; x.fillRect(0, 0, 64, 64);
      x.fillStyle = col; x.beginPath();
      x.moveTo(32, 1); x.quadraticCurveTo(35, 29, 63, 32); x.quadraticCurveTo(35, 35, 32, 63); x.quadraticCurveTo(29, 35, 1, 32); x.quadraticCurveTo(29, 29, 32, 1);
      x.fill();
      x.fillStyle = '#ffffff'; x.beginPath(); x.arc(32, 32, 4.5, 0, TAU); x.fill();
      return c;
    });
  }
  function initSprites() {
    if (SPR.ready) return;
    SPR.fire = [
      radial(64, [[0, 'rgba(255,255,235,1)'], [0.22, 'rgba(255,244,160,0.95)'], [0.55, 'rgba(255,170,50,0.5)'], [1, 'rgba(255,120,20,0)']]),
      radial(64, [[0, 'rgba(255,232,140,1)'], [0.3, 'rgba(255,160,40,0.85)'], [0.62, 'rgba(240,90,20,0.38)'], [1, 'rgba(200,50,10,0)']]),
      radial(64, [[0, 'rgba(255,140,50,0.85)'], [0.35, 'rgba(225,75,20,0.55)'], [0.7, 'rgba(150,30,10,0.22)'], [1, 'rgba(100,20,10,0)']]),
      radial(64, [[0, 'rgba(160,50,25,0.55)'], [0.5, 'rgba(90,25,15,0.25)'], [1, 'rgba(40,10,10,0)']])
    ];
    FIRE_N = [
      radial(64, [[0, 'rgba(255,246,190,1)'], [0.3, 'rgba(255,196,70,0.95)'], [0.65, 'rgba(255,120,30,0.5)'], [1, 'rgba(240,80,20,0)']]),
      radial(64, [[0, 'rgba(255,190,60,1)'], [0.35, 'rgba(255,120,30,0.9)'], [0.7, 'rgba(220,60,20,0.4)'], [1, 'rgba(180,40,10,0)']]),
      radial(64, [[0, 'rgba(240,100,30,0.9)'], [0.4, 'rgba(190,50,20,0.65)'], [0.75, 'rgba(110,30,20,0.3)'], [1, 'rgba(70,20,15,0)']]),
      radial(64, [[0, 'rgba(90,40,35,0.7)'], [0.5, 'rgba(60,35,35,0.4)'], [1, 'rgba(40,30,30,0)']])
    ];
    SPR.shadow = radial(64, [[0, 'rgba(8,14,34,0.55)'], [0.55, 'rgba(8,14,34,0.3)'], [1, 'rgba(8,14,34,0)']]);
    SPR.snow = radial(32, [[0, 'rgba(255,255,255,1)'], [0.45, 'rgba(255,255,255,0.85)'], [1, 'rgba(255,255,255,0)']]);
    // fluffy smoke puff
    var c = cv(96, 96), x = c.getContext('2d');
    for (var i = 0; i < 7; i++) {
      var a = i / 7 * TAU + R(-0.3, 0.3), d = i === 0 ? 0 : R(10, 20), px = 48 + Math.cos(a) * d, py = 48 + Math.sin(a) * d, r = R(22, 30);
      var g = x.createRadialGradient(px, py, 0, px, py, r);
      g.addColorStop(0, 'rgba(255,255,255,0.55)'); g.addColorStop(0.6, 'rgba(255,255,255,0.3)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g; x.beginPath(); x.arc(px, py, r, 0, TAU); x.fill();
    }
    SPR.smoke = c;
    // snowflake crystal
    c = cv(64, 64); x = c.getContext('2d');
    x.translate(32, 32); x.strokeStyle = '#ffffff'; x.lineCap = 'round'; x.lineWidth = 3.2;
    for (i = 0; i < 6; i++) {
      x.save(); x.rotate(i * TAU / 6);
      x.beginPath(); x.moveTo(0, 0); x.lineTo(0, -27); x.stroke();
      x.lineWidth = 2.4;
      x.beginPath(); x.moveTo(0, -12); x.lineTo(-7, -19); x.moveTo(0, -12); x.lineTo(7, -19); x.moveTo(0, -19); x.lineTo(-5, -25); x.moveTo(0, -19); x.lineTo(5, -25); x.stroke();
      x.lineWidth = 3.2; x.restore();
    }
    x.fillStyle = '#ffffff'; x.beginPath(); x.arc(0, 0, 4, 0, TAU); x.fill();
    SPR.flake = c;
    // feather
    c = cv(64, 32); x = c.getContext('2d');
    x.fillStyle = '#ffffff';
    x.beginPath(); x.moveTo(4, 16); x.quadraticCurveTo(26, 1, 62, 14); x.quadraticCurveTo(30, 31, 4, 16); x.fill();
    x.strokeStyle = 'rgba(190,200,220,0.9)'; x.lineWidth = 1.4;
    x.beginPath(); x.moveTo(2, 16.5); x.quadraticCurveTo(32, 15, 62, 14); x.stroke();
    x.strokeStyle = 'rgba(210,218,235,0.8)'; x.lineWidth = 0.8;
    for (i = 0; i < 7; i++) { var fx = 14 + i * 6.5; x.beginPath(); x.moveTo(fx, 15.5); x.lineTo(fx + 5, 7 + i * 0.4); x.moveTo(fx, 16); x.lineTo(fx + 4, 24 - i * 0.6); x.stroke(); }
    SPR.feather = c;
    // sunburst rays
    c = cv(256, 256); x = c.getContext('2d');
    x.translate(128, 128);
    var rg = x.createRadialGradient(0, 0, 10, 0, 0, 128);
    rg.addColorStop(0, 'rgba(255,255,255,0.95)'); rg.addColorStop(0.5, 'rgba(255,255,255,0.45)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = rg;
    for (i = 0; i < 16; i++) {
      var a0 = i / 16 * TAU, a1 = a0 + TAU / 40;
      x.beginPath(); x.moveTo(0, 0); x.arc(0, 0, 128, a0, a1); x.closePath(); x.fill();
    }
    SPR.rays = c;
    // slush splats on the lens: irregular core + radial spatter
    SPR.blobs = [];
    for (var b = 0; b < 3; b++) {
      c = cv(160, 160); x = c.getContext('2d');
      var spots = [];
      spots.push([80, 80, R(30, 38)]);
      for (var k = 0; k < 7; k++) { var an0 = R(0, TAU), d0 = R(12, 24); spots.push([80 + Math.cos(an0) * d0, 80 + Math.sin(an0) * d0, R(14, 22)]); }
      for (k = 0; k < 14; k++) { var an1 = R(0, TAU), d1 = R(44, 72); spots.push([80 + Math.cos(an1) * d1, 80 + Math.sin(an1) * d1, R(2.5, 8)]); }
      var streaks = [];
      for (k = 0; k < 5; k++) { var an2 = R(0, TAU); streaks.push([an2, R(46, 70), R(4, 7)]); }
      var paint = function (ox, oy, col) {
        x.fillStyle = col;
        for (var q = 0; q < spots.length; q++) { x.beginPath(); x.arc(spots[q][0] + ox, spots[q][1] + oy, spots[q][2], 0, TAU); x.fill(); }
        for (q = 0; q < streaks.length; q++) {
          var st = streaks[q];
          x.save(); x.translate(80 + ox, 80 + oy); x.rotate(st[0]);
          x.beginPath(); x.moveTo(20, -st[2]); x.quadraticCurveTo(st[1] * 0.8, 0, st[1], 0); x.quadraticCurveTo(st[1] * 0.8, 0, 20, st[2]); x.fill();
          x.beginPath(); x.arc(st[1], 0, st[2] * 0.7, 0, TAU); x.fill();
          x.restore();
        }
      };
      paint(3, 4, 'rgba(70,100,140,0.3)');
      paint(0, 0, 'rgba(238,246,255,0.9)');
      var hg = x.createRadialGradient(70, 68, 2, 70, 68, 30); hg.addColorStop(0, 'rgba(255,255,255,0.95)'); hg.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = hg; x.beginPath(); x.arc(70, 68, 30, 0, TAU); x.fill();
      x.fillStyle = 'rgba(150,185,220,0.3)'; x.beginPath(); x.arc(90, 92, 18, 0, TAU); x.fill();
      SPR.blobs.push(c);
    }
    SPR.ready = true;
  }

  /* ------------------------------------------------------------ matrix helper */
  var BM = [1, 0, 0, 1, 0, 0];
  function baseM(ctx) {
    if (ctx.isGL) { var gm = ctx.m; BM[0] = gm[0]; BM[1] = gm[1]; BM[2] = gm[2]; BM[3] = gm[3]; BM[4] = gm[4]; BM[5] = gm[5]; return; }
    var m = ctx.getTransform(); BM[0] = m.a; BM[1] = m.b; BM[2] = m.c; BM[3] = m.d; BM[4] = m.e; BM[5] = m.f;
  }
  function setRT(ctx, x, y, rot, sx, sy) {
    var c = Math.cos(rot), s = Math.sin(rot), a = BM[0], b = BM[1], cc = BM[2], d = BM[3];
    ctx.setTransform((a * c + cc * s) * sx, (b * c + d * s) * sx, (-a * s + cc * c) * sy, (-b * s + d * c) * sy, a * x + cc * y + BM[4], b * x + d * y + BM[5]);
  }
  function resetM(ctx) { ctx.setTransform(BM[0], BM[1], BM[2], BM[3], BM[4], BM[5]); }

  /* ------------------------------------------------------------ easing */
  function backOut(t, s) { t -= 1; return 1 + (s + 1) * t * t * t + s * t * t; }
  function bounceOut(t) {
    var n1 = 7.5625, d1 = 2.75;
    if (t < 1 / d1) return n1 * t * t;
    if (t < 2 / d1) { t -= 1.5 / d1; return n1 * t * t + 0.75; }
    if (t < 2.5 / d1) { t -= 2.25 / d1; return n1 * t * t + 0.9375; }
    t -= 2.625 / d1; return n1 * t * t + 0.984375;
  }
  function easeOutCubic(t) { t = 1 - t; return 1 - t * t * t; }

  /* ------------------------------------------------------------ particles */
  // type: spr | fire | streak | conf | shard | debris | ring | drop
  function spawn(list, type, x, y, vx, vy, life, s0, s1, o) {
    var cap = list === sparts ? SMAX : MAX;
    if (DL.Render && DL.Render.low) cap = (cap * 0.4) | 0; // low render tier: fewer particles
    if (list.length >= cap) return null;
    var p = pool.pop() || {};
    p.type = type; p.x = x; p.y = y; p.vx = vx; p.vy = vy; p.life = life; p.max = life;
    p.s0 = s0; p.s1 = s1 == null ? s0 : s1;
    p.g = 0; p.drag = 1.5; p.rot = R(0, TAU); p.vr = 0; p.spr = null; p.col = '#ffffff'; p.col2 = null;
    p.layer = 'front'; p.add = false; p.a0 = 1; p.ground = false; p.wob = 0; p.wf = 3; p.ph = R(0, TAU);
    p.fadeIn = 0; p.fo = 0.5; p.flat = 0.45; p.lw = 12; p.len = 0.03; p.rotate = false; p.aspect = 1;
    if (o) for (var k in o) p[k] = o[k];
    list.push(p);
    return p;
  }
  function part(type, x, y, vx, vy, life, s0, s1, o) { return spawn(parts, type, x, y, vx, vy, life, s0, s1, o); }
  function spart(type, x, y, vx, vy, life, s0, s1, o) { return spawn(sparts, type, x, y, vx, vy, life, s0, s1, o); }

  // world y is up; screen-space particles (sparts) use y down, so gravity sign flips
  function stepParts(list, dt, screen) {
    for (var i = list.length - 1; i >= 0; i--) {
      var p = list[i];
      p.life -= dt;
      if (p.life <= 0) { list[i] = list[list.length - 1]; list.pop(); pool.push(p); continue; }
      if (screen) p.vy += p.g * dt; else p.vy -= p.g * dt;
      if (p.drag) { var d = Math.exp(-p.drag * dt); p.vx *= d; p.vy *= d; }
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.wob) p.x += Math.sin(p.ph + (p.max - p.life) * p.wf) * p.wob * dt;
      p.rot += p.vr * dt;
      if (p.ground && !screen && p.y < 0) { p.y = 0; p.vy *= -0.25; p.vx *= 0.5; p.vr *= 0.5; }
    }
  }

  function drawParts(ctx, v, list, layer, screen) {
    if (!list.length) return;
    var z = screen ? 1 : v.z, W2 = v.w, H2 = v.h;
    baseM(ctx);
    for (var pass = 0; pass < 2; pass++) {
      var additive = pass === 1;
      ctx.globalCompositeOperation = additive ? 'lighter' : 'source-over';
      for (var i = 0; i < list.length; i++) {
        var p = list[i];
        if (!screen && p.layer !== layer) continue;
        var isAdd = p.add;
        if (p.type === 'fire') { if (additive && (1 - p.life / p.max) > 0.35) continue; }
        else if (isAdd !== additive) continue;
        var x = screen ? p.x : v.sx(p.x), y = screen ? p.y : v.sy(p.y);
        var k = 1 - p.life / p.max;
        var s = (p.s0 + (p.s1 - p.s0) * k) * z;
        if (x < -s - 120 || x > W2 + s + 120 || y < -s - 120 || y > H2 + s + 120) continue;
        var lf = p.life / p.max;
        var a = p.a0 * (lf < p.fo ? lf / p.fo : 1);
        if (p.fadeIn && k < p.fadeIn) a *= k / p.fadeIn;
        if (a <= 0.004 || s < 0.3) continue;
        ctx.globalAlpha = a > 1 ? 1 : a;
        switch (p.type) {
          case 'spr':
            if (p.rotate || p.aspect !== 1) {
              setRT(ctx, x, y, p.rot, s / p.spr.width, s * p.aspect / p.spr.width);
              ctx.drawImage(p.spr, -p.spr.width / 2, -p.spr.height / 2);
              resetM(ctx);
            } else ctx.drawImage(p.spr, x - s / 2, y - s / 2, s, s);
            break;
          case 'fire':
            if (additive) { ctx.globalAlpha = a * (1 - k / 0.35) * 0.9; ctx.drawImage(SPR.fire[0], x - s * 0.4, y - s * 0.4, s * 0.8, s * 0.8); }
            else { ctx.globalAlpha = Math.min(1, a * 0.95); ctx.drawImage(FIRE_N[k < 0.2 ? 0 : k < 0.45 ? 1 : k < 0.72 ? 2 : 3], x - s / 2, y - s / 2, s, s); }
            break;
          case 'streak':
            ctx.strokeStyle = p.col; ctx.lineWidth = Math.max(0.8, s); ctx.lineCap = 'round';
            var lx = p.vx * p.len * z, ly = (screen ? p.vy : -p.vy) * p.len * z;
            ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - lx, y - ly); ctx.stroke();
            break;
          case 'drop':
            ctx.strokeStyle = p.col; ctx.lineWidth = Math.max(1, s); ctx.lineCap = 'round';
            var dx = p.vx * 0.018 * z, dy = (screen ? p.vy : -p.vy) * 0.018 * z;
            ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - dx, y - dy); ctx.stroke();
            break;
          case 'conf':
            var fl = Math.cos(p.rot * 1.7 + p.ph);
            setRT(ctx, x, y, p.rot, 1, 1);
            ctx.fillStyle = fl > 0 ? p.col : (p.col2 || p.col);
            ctx.fillRect(-s / 2, -s * 0.28 * Math.abs(fl) - 0.5, s, s * 0.56 * Math.abs(fl) + 1);
            resetM(ctx);
            break;
          case 'shard':
            setRT(ctx, x, y, p.rot, 1, 1);
            ctx.fillStyle = p.col; ctx.beginPath(); ctx.moveTo(0, -s * 0.6); ctx.lineTo(s * 0.42, s * 0.4); ctx.lineTo(-s * 0.35, s * 0.28); ctx.closePath(); ctx.fill();
            ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = Math.max(0.8, s * 0.08); ctx.beginPath(); ctx.moveTo(0, -s * 0.6); ctx.lineTo(-s * 0.35, s * 0.28); ctx.stroke();
            resetM(ctx);
            break;
          case 'debris':
            setRT(ctx, x, y, p.rot, 1, 1);
            ctx.fillStyle = p.col; ctx.beginPath();
            ctx.moveTo(-s * 0.5, -s * 0.2); ctx.lineTo(-s * 0.1, -s * 0.5); ctx.lineTo(s * 0.45, -s * 0.3); ctx.lineTo(s * 0.5, s * 0.25); ctx.lineTo(0, s * 0.5); ctx.lineTo(-s * 0.45, s * 0.3);
            ctx.closePath(); ctx.fill();
            if (p.col2) { ctx.fillStyle = p.col2; ctx.beginPath(); ctx.moveTo(-s * 0.1, -s * 0.5); ctx.lineTo(s * 0.45, -s * 0.3); ctx.lineTo(s * 0.1, 0); ctx.closePath(); ctx.fill(); }
            resetM(ctx);
            break;
          case 'ring':
            var rk = easeOutCubic(k), r = p.s0 * rk * z;
            ctx.globalAlpha = Math.min(1, p.a0 * Math.pow(1 - k, 1.4) * (p.fadeIn && k < p.fadeIn ? k / p.fadeIn : 1));
            ctx.strokeStyle = p.col; ctx.lineWidth = Math.max(1, p.lw * (1.6 - k) * z);
            ctx.beginPath(); ctx.ellipse(x, y, Math.max(0.5, r), Math.max(0.5, r * p.flat), 0, 0, TAU); ctx.stroke();
            break;
        }
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  /* ------------------------------------------------------------ bursts */
  FX.burst = function (kind, x, y, o) {
    initSprites();
    o = o || {};
    var n = o.n == null ? 20 : o.n, sp = o.speed || 600, i, a, s, ovx = o.vx || 0, ovy = o.vy || 0;
    switch (kind) {
      case 'snow': // chunky snow spray (upward half-plane)
        for (i = 0; i < n; i++) {
          a = R(0.12, Math.PI - 0.12); s = R(0.25, 1) * sp;
          part('spr', x + R(-30, 30), y + 5, Math.cos(a) * s + ovx * 0.3, Math.sin(a) * s, R(0.5, 1.2), R(6, 16), R(2, 6), { spr: dotSpr(Math.random() < 0.6 ? '#ffffff' : '#dbe9f7'), g: 1400, drag: 1.2, ground: true, layer: o.layer || 'front' });
        }
        for (i = 0; i < Math.ceil(n / 4); i++) part('spr', x + R(-50, 50), y + R(0, 30), R(-1, 1) * sp * 0.3 + ovx * 0.15, R(40, 200), R(0.7, 1.4), R(40, 70), R(110, 180), { spr: SPR.smoke, a0: 0.75, drag: 2.5, layer: 'back' });
        break;
      case 'puff':
        for (i = 0; i < n; i++) { a = R(0, TAU); s = R(0.2, 1) * sp; part('spr', x, y, Math.cos(a) * s + ovx, Math.sin(a) * s + ovy, R(0.35, 0.75), R(20, 34), R(50, 80), { spr: o.color ? tint(SPR.smoke, o.color, 'smk') : SPR.smoke, a0: 0.9, drag: 4, layer: o.layer || 'back' }); }
        break;
      case 'sparkle':
        for (i = 0; i < n; i++) {
          a = R(0, TAU); s = R(0.15, 1) * sp;
          part('spr', x, y, Math.cos(a) * s + ovx, Math.sin(a) * s + ovy, R(0.45, 1.1), R(16, 34), 2, { spr: starSpr(o.color || (Math.random() < 0.55 ? '#fff3a0' : '#ffffff')), add: true, drag: 2.6, rotate: true, vr: R(-5, 5), layer: o.layer || 'front' });
        }
        break;
      case 'glint':
        for (i = 0; i < n; i++) part('spr', x + R(-o.r || -40, o.r || 40), y + R(-(o.r || 40), o.r || 40), ovx, ovy, R(0.35, 0.7), R(18, 34), 0, { spr: starSpr(o.color || '#ffffff'), add: true, drag: 0, rotate: true, vr: R(-3, 3), fadeIn: 0.3, fo: 0.6 });
        break;
      case 'confetti':
        for (i = 0; i < n; i++) {
          a = R(0, TAU); s = R(0.3, 1) * sp; var col = CONFETTI_COLS[i % CONFETTI_COLS.length];
          part('conf', x, y, Math.cos(a) * s + ovx, Math.sin(a) * s + 250 + ovy, R(1.0, 1.9), R(9, 15), null, { col: col, col2: mixHex(col, '#000000', 0.3), g: 650, drag: 2.2, vr: R(-10, 10), wob: R(40, 120), wf: R(4, 9), layer: o.layer || 'front' });
        }
        break;
      case 'fire':
        for (i = 0; i < n; i++) { a = R(0, TAU); s = R(0.1, 1) * sp; part('fire', x + R(-20, 20), y + R(-20, 20), Math.cos(a) * s + ovx, Math.sin(a) * s + ovy, R(0.3, 0.75), R(30, 64), R(10, 30), { drag: 3, layer: o.layer || 'back' }); }
        break;
      case 'embers':
        for (i = 0; i < n; i++) { a = R(0.2, Math.PI - 0.2); s = R(0.3, 1) * sp; part('streak', x + R(-30, 30), y + R(0, 30), Math.cos(a) * s + ovx, Math.sin(a) * s + ovy, R(0.6, 1.6), R(2.5, 5), 1, { col: pick(['#ffd166', '#ff9f1c', '#ff6b35']), add: true, g: 700, drag: 1.2, len: 0.025, ground: true }); }
        break;
      case 'smoke':
        for (i = 0; i < n; i++) { a = R(0, TAU); s = R(0.1, 1) * sp; part('spr', x + R(-30, 30), y + R(-20, 20), Math.cos(a) * s + ovx, Math.sin(a) * s + 90 + ovy, R(1.0, 2.4), R(50, 90), R(160, 280), { spr: tint(SPR.smoke, o.color || '#3d3438', 'smk'), a0: o.alpha || 0.8, drag: 1.6, layer: 'back', fadeIn: 0.08 }); }
        break;
      case 'ice':
        for (i = 0; i < n; i++) { a = R(0, TAU); s = R(0.3, 1) * sp; part('shard', x + R(-30, 30), y + R(-30, 30), Math.cos(a) * s + ovx, Math.sin(a) * s + 200 + ovy, R(0.6, 1.4), R(10, 24), null, { col: Math.random() < 0.5 ? 'rgba(224,247,255,0.95)' : 'rgba(150,210,255,0.9)', g: 1300, drag: 0.8, vr: R(-14, 14), ground: true }); }
        FX.burst('glint', x, y, { n: Math.ceil(n / 5), color: '#c5f6ff', r: 60 });
        break;
      case 'flakes':
        for (i = 0; i < n; i++) { a = R(0, TAU); s = R(0.2, 1) * sp; part('spr', x + R(-40, 40), y + R(-40, 40), Math.cos(a) * s + ovx, Math.sin(a) * s + ovy, R(0.6, 1.3), R(10, 22), R(4, 10), { spr: SPR.flake, rotate: true, vr: R(-4, 4), drag: 2.2, a0: 0.95 }); }
        break;
      case 'spark':
        for (i = 0; i < n; i++) { a = R(0, TAU); s = R(0.4, 1) * sp; part('streak', x, y, Math.cos(a) * s + ovx, Math.sin(a) * s + ovy, R(0.2, 0.55), R(2.5, 5), 1, { col: o.color || '#fff59d', add: true, drag: 3.2, len: 0.035, g: o.g || 0 }); }
        break;
      case 'water':
        for (i = 0; i < n; i++) { a = R(0.35, Math.PI - 0.35); s = R(0.3, 1) * sp; part('drop', x + R(-50, 50), y, Math.cos(a) * s + ovx, Math.sin(a) * s, R(0.6, 1.3), R(5, 13), R(3, 6), { col: pick(['#5aa9e6', '#9fd3ff', '#e7f5ff', '#7fb8e8']), g: 1600, drag: 0.6, ground: true }); }
        break;
      case 'debris':
        for (i = 0; i < n; i++) { a = R(0.18, Math.PI - 0.18); s = R(0.3, 1) * sp; part('debris', x + R(-40, 40), y, Math.cos(a) * s + ovx, Math.sin(a) * s, R(1.0, 2.2), R(10, 30), null, { col: pick(['#5b4636', '#3a2f2a', '#6e5a48', '#2b2523']), col2: 'rgba(255,255,255,0.18)', g: 1700, drag: 0.5, vr: R(-10, 10), ground: true }); }
        break;
      case 'ring':
        part('ring', x, y, o.vx || 0, o.vy || 0, o.life || 0.6, o.size || 300, null, { col: o.color || 'rgba(255,255,255,0.9)', drag: 0, flat: o.flat == null ? 0.45 : o.flat, lw: o.lw || 14, layer: o.layer || 'front', add: !!o.add });
        break;
      case 'stars':
        for (i = 0; i < n; i++) { a = (i / n) * TAU; part('spr', x, y, Math.cos(a) * sp + ovx, Math.sin(a) * sp + ovy, R(0.7, 1.0), 30, 6, { spr: starSpr(o.color || '#ffd60a'), add: true, drag: 2.2, rotate: true, vr: R(-6, 6) }); }
        break;
      case 'feathers':
        for (i = 0; i < n; i++) { a = R(0, TAU); s = R(0.2, 1) * sp; part('spr', x + R(-30, 30), y + R(-20, 20), Math.cos(a) * s + ovx, Math.sin(a) * s + ovy, R(1.2, 2.2), R(26, 40), null, { spr: SPR.feather, rotate: true, vr: R(-3, 3), g: 140, drag: 2.4, wob: R(60, 140), wf: R(2, 4), aspect: 0.5 }); }
        break;
      case 'firework': {
        var cols = o.colors || [pick(FIREWORK_COLS), pick(FIREWORK_COLS)];
        part('spr', x, y, ovx, ovy, 0.3, 150, 60, { spr: glowSpr(cols[0]), add: true, drag: 1, a0: 0.7 });
        for (i = 0; i < n; i++) {
          a = (i / n) * TAU + R(-0.1, 0.1); s = sp * R(0.75, 1);
          part('streak', x, y, Math.cos(a) * s + ovx, Math.sin(a) * s + ovy, R(0.7, 1.1), R(3, 5), 1.5, { col: cols[i % cols.length], add: true, g: 260, drag: 2.0, len: 0.05 });
          if (i % 2 === 0) part('spr', x, y, Math.cos(a) * s * 0.85 + ovx, Math.sin(a) * s * 0.85 + ovy, R(0.8, 1.2), 22, 4, { spr: starSpr(cols[i % cols.length]), add: true, g: 260, drag: 2.0, rotate: true, vr: R(-5, 5) });
        }
        break;
      }
      case 'wisps':
        for (i = 0; i < n; i++) part('streak', x + R(-160, 160), y + R(-160, 40), ovx + R(-40, 40), R(500, 900) + ovy, R(0.4, 0.8), R(3, 6), 1, { col: o.color || 'rgba(255,200,140,0.7)', drag: 0.5, len: 0.08 });
        break;
    }
  };

  /* ------------------------------------------------------------ popups / banners */
  // Popups: once a crash starts no new popups appear (o.force overrides) and live ones fade out fast (real time).
  // o.key merges repeats into ONE popup that updates in place (e.g. 'gift': GIFT x25 -> GIFT x26 bumps the same label).
  var SAFE = 64; // screen margin (CSS px) every popup / banner stays inside
  var bannerRects = [];
  FX.popup = function (text, x, y, o) {
    o = o || {};
    var pl = P();
    if (pl && pl.crashed && !o.force) return null;
    if (o.key) {
      for (var i = popups.length - 1; i >= 0; i--) {
        var q = popups[i];
        if (q.key === o.key && !q.kill && q.t < q.dur * 0.82) {
          q.text = text; q.color = o.color || q.color; q.size = o.size || q.size; q.dur = o.dur || q.dur;
          q.tx = x; q.ty = y; q.follow = o.follow || null; q.t = Math.min(q.t, 0.22); q.rise *= 0.5; q.bump = 1;
          if (!q.follow || !q.follow.trail) q._fdx = q._fdy = null;
          return q;
        }
      }
    }
    var pu = { text: text, x: x, y: y, tx: x, ty: y, rise: 0, t: 0, dur: o.dur || 1.15, color: o.color || '#ffffff', size: o.size || 30, rot: R(-0.12, 0.12), key: o.key || null, bump: 0, kill: 0,
      follow: o.follow || null }; // follow {dx,dy}: stays pinned to the dog (world offset) instead of a fixed world spot
    popups.push(pu);
    if (popups.length > 8) popups.shift();
    return pu;
  };
  function killPopups() { for (var i = 0; i < popups.length; i++) if (!popups[i].kill) popups[i].kill = 1; }

  var mctx = cv(4, 4).getContext('2d');
  // Banner queue: one banner per slot at a time. A newcomer waits until the banner showing in its slot has been up
  // for BANNER_MIN_SHOW s (instead of cross-fading it out at once), then replaces it; queued banners expire after
  // BANNER_MAX_WAIT s and a repeat of a queued / showing text is dropped. A big main banner (size >= 86: SPLAT /
  // KABOOM) skips the queue and clears both queues.
  var BANNER_MIN_SHOW = 0.9, BANNER_MAX_WAIT = 2.2, bqueue = [];
  FX.BANNER_MIN_SHOW = BANNER_MIN_SHOW;
  function slotBusy(slot, text) {
    var busy = null;
    for (var i = 0; i < banners.length; i++) {
      var b = banners[i];
      if (b.slot !== slot || b.fading) continue;
      if (b.text === text) return 'same';
      if (b.t < BANNER_MIN_SHOW && b.t < b.dur - 0.1) busy = 'busy';
    }
    return busy;
  }
  FX.banner = function (text, o) {
    o = o || {};
    text = String(text);
    noteSeen(text, o);
    var slot = o.slot || 'main';
    if (slot === 'main' && (o.size || 64) >= 86) bqueue.length = 0;
    else {
      var busy = slotBusy(slot, text), waiting = bqueue.some(function (q) { return q.slot === slot; });
      if (busy === 'same' && waiting) return null; // already up: a repeat doesn't queue a second copy
      if (busy === 'busy' || waiting) {
        for (var k = bqueue.length - 1; k >= 0; k--) if (bqueue[k].text === text) bqueue.splice(k, 1);
        bqueue.push({ text: text, o: o, slot: slot, at: realT });
        if (bqueue.length > 4) bqueue.shift();
        return null;
      }
    }
    return makeBanner(text, o);
  };
  function pumpBanners() {
    for (var i = 0; i < bqueue.length; i++) {
      var q = bqueue[i];
      if (realT - q.at > BANNER_MAX_WAIT) { bqueue.splice(i--, 1); continue; }
      if (slotBusy(q.slot, q.text) === 'busy') continue;
      // the first waiting banner of each slot goes up (later ones of the same slot keep waiting)
      var first = true;
      for (var j = 0; j < i; j++) if (bqueue[j].slot === q.slot) first = false;
      if (!first) continue;
      bqueue.splice(i--, 1);
      makeBanner(q.text, q.o);
    }
  }
  /** debug: texts waiting in the banner queue */
  FX.bannerQueue = function () { return bqueue.map(function (q) { return q.text; }); };
  function makeBanner(text, o) {
    var slot = o.slot || 'main', replacing = false;
    // at most ONE main + ONE sub banner: a newcomer cross-fades the previous one of its slot out in ~0.15 s
    // (no dimmed ghost left behind); a big main (size >= 86: SPLAT/KABOOM) also clears the sub slot.
    for (var i = banners.length - 1; i >= 0; i--) {
      var b = banners[i];
      if (b.slot !== slot) {
        if (slot === 'main' && (o.size || 64) >= 86) { if (b.t < 0 || b._held) banners.splice(i, 1); else fadeOut(b); }
        continue;
      }
      if (b.t < 0 || b._held || b.text === text) { banners.splice(i, 1); continue; } // never shown yet / same text: just replace
      if (!b.fading && b.t < b.dur - 0.1) replacing = true;
      fadeOut(b);
    }
    var bn = newBanner(text, o, replacing);
    banners.push(bn);
    if (banners.length > 6) banners.shift();
    return bn;
  }
  // a banner object (not shown: makeBanner adds it; the warm-up only bakes it)
  function newBanner(text, o, replacing) {
    var slot = o.slot || 'main', i;
    var style = o.style || (slot === 'sub' ? 'drop' : 'pop');
    mctx.font = '900 100px ' + FONT;
    var bn = {
      text: text, sub: o.sub || '', t: -Math.max(o.delay || 0, replacing ? 0.09 : 0), dur: o.dur || 1.6, color: o.color || '#ffffff', stroke: o.stroke || '#1b2a4a',
      size: o.size || 64, slot: slot, style: style, rays: !!o.rays, rayColor: o.rayColor || o.color || '#ffffff', tape: !!o.tape,
      tilt: o.tilt != null ? o.tilt : R(-0.045, 0.045), px: 0, dpr: 0, rows: 1, letters: null, jit: [],
      w100: mctx.measureText(text).width * 1.06 + 30 + (o.tape ? 95 : 0), w100b: 0, split: -1,
      stagger: o.stagger || (style === 'slam' ? 0.012 : style === 'drop' ? 0.02 : 0.022),
      inDur: style === 'slam' ? 0.12 : style === 'drop' ? 0.42 : 0.3
    };
    // best 2-line split (narrow / portrait screens)
    var best = 1e9;
    for (i = 1; i < text.length - 1; i++) {
      if (text[i] !== ' ') continue;
      var wa = mctx.measureText(text.slice(0, i)).width, wb = mctx.measureText(text.slice(i + 1)).width, wm = Math.max(wa, wb);
      if (wm < best) { best = wm; bn.split = i; }
    }
    if (bn.split > 0) bn.w100b = best * 1.06 + 30 + (o.tape ? 95 : 0);
    if (bn.sub) { mctx.font = '800 100px ' + FONT; bn.sw100 = mctx.measureText(bn.sub).width + 60; }
    for (i = 0; i < text.length; i++) bn.jit.push(R(-0.07, 0.07));
    return bn;
  }
  function fadeOut(b, dur) { if (b.fading) return; b.fading = true; b.fadeStart = Math.max(0, b.t); b.fadeDur = dur || 0.15; }

  // Baked letters and sub lines are shared by all banners (least recently used dropped first): the same banners
  // come back every run (GOOD JUMP! at every takeoff), and baking one costs a canvas raster (on WebGL also a
  // texture upload) in the frame it first shows: a visible hitch at the jump. Banner px is the same for the
  // same text on the same screen, so repeats hit. Bounded by pixel memory (32 MB; a phone session's banners take
  // ~3 MB, a letter is ~30-350 KB by banner size); the jump banners, pinned by the warm-up, are never dropped.
  var BAKED = new Map(), BAKED_BYTES = 32 << 20, bakedBytes = 0, bakePin = false;
  function bakedLetterCache(key, make) {
    var v = BAKED.get(key);
    if (v) { BAKED.delete(key); BAKED.set(key, v); if (bakePin) v.pin = true; return v; }
    v = make(); v.c.__glKeep = true;   // (WebGL keeps its texture between runs: released on eviction)
    v.bytes = v.c.width * v.c.height * 4; v.pin = bakePin;
    BAKED.set(key, v); bakedBytes += v.bytes;
    if (bakedBytes > BAKED_BYTES) {
      var drop = [];
      BAKED.forEach(function (e, k) { if (bakedBytes > BAKED_BYTES && !e.pin && e !== v) { drop.push(k); bakedBytes -= e.bytes; } });
      for (var i = 0; i < drop.length; i++) {
        var old = BAKED.get(drop[i]); BAKED.delete(drop[i]);
        old.c.__glKeep = false;   // (a banner still showing it re-uploads it as an ordinary, swept texture)
        var gl = DL.Render && DL.Render.gl; if (gl && gl.release) gl.release(old.c);
      }
    }
    return v;
  }
  FX._bakedCount = function () { return BAKED.size; };
  FX._bakedBytes = function () { return bakedBytes; };
  function letterOf(ch, px, dpr, st) {   // (st.c0 / c2 derive from c1, shadow is fixed)
    var L = bakedLetterCache('L|' + ch + '|' + px + '|' + dpr + '|' + st.c1 + '|' + st.stroke, function () { return bakeLetter(ch, px, dpr, st); });
    return { c: L.c, w: L.w, cw: L.cw, chh: L.chh, cy: L.cy, x: 0 };   // (bake() sets row / x on its own copy)
  }
  function bakeLetter(ch, px, dpr, st) {
    var font = '900 ' + px + 'px ' + FONT;
    mctx.font = font;
    var w = mctx.measureText(ch).width;
    var pad = Math.ceil(px * 0.26), cw = w + pad * 2, chh = px * 1.3 + pad * 2;
    var c = cv(cw * dpr, chh * dpr), x = c.getContext('2d');
    x.scale(dpr, dpr);
    x.font = font; x.textAlign = 'center'; x.textBaseline = 'alphabetic'; x.lineJoin = 'round'; x.miterLimit = 2;
    var bx = cw / 2, by = pad + px * 0.95;
    x.fillStyle = st.shadow; x.strokeStyle = st.shadow; x.lineWidth = px * 0.22;
    x.strokeText(ch, bx, by + px * 0.085); x.fillText(ch, bx, by + px * 0.085);
    x.strokeStyle = st.stroke; x.lineWidth = px * 0.21; x.strokeText(ch, bx, by);
    var g = x.createLinearGradient(0, by - px * 0.74, 0, by + px * 0.02);
    g.addColorStop(0, st.c0); g.addColorStop(0.52, st.c1); g.addColorStop(1, st.c2);
    x.fillStyle = g; x.fillText(ch, bx, by);
    x.save(); x.beginPath(); x.rect(0, 0, cw, by - px * 0.42); x.clip();
    x.fillStyle = 'rgba(255,255,255,0.28)'; x.fillText(ch, bx, by); x.restore();
    return { c: c, w: w, cw: cw, chh: chh, cy: by - px * 0.36, x: 0 };
  }
  function bakeText(text, px, dpr, color, stroke) {
    var font = '800 ' + px + 'px ' + FONT;
    mctx.font = font;
    var w = mctx.measureText(text).width, pad = Math.ceil(px * 0.3), cw = w + pad * 2, chh = px * 1.4 + pad * 2;
    var c = cv(cw * dpr, chh * dpr), x = c.getContext('2d');
    x.scale(dpr, dpr);
    x.font = font; x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineJoin = 'round';
    x.strokeStyle = 'rgba(8,14,34,0.4)'; x.lineWidth = px * 0.3; x.strokeText(text, cw / 2, chh / 2 + px * 0.08);
    x.strokeStyle = stroke; x.lineWidth = px * 0.24; x.strokeText(text, cw / 2, chh / 2);
    x.fillStyle = color; x.fillText(text, cw / 2, chh / 2);
    return { c: c, cw: cw, chh: chh };
  }
  function bake(bn, px, dpr) {
    var rows = bn._rows || 1;
    if (bn.px === px && bn.dpr === dpr && bn.rows === rows && bn.letters) return;
    bn.px = px; bn.dpr = dpr; bn.rows = rows;
    var st = { c0: mixHex(bn.color, '#ffffff', 0.6), c1: bn.color, c2: mixHex(bn.color, '#000000', 0.24), stroke: bn.stroke, shadow: 'rgba(8,14,34,0.45)' };
    bn.letters = [];
    var track = px * 0.015, i, L, row = 0, rowW = [0, 0];
    for (i = 0; i < bn.text.length; i++) {
      var ch = bn.text[i];
      if (rows === 2 && i === bn.split) { bn.letters.push({ space: true, skip: true, w: 0, row: 0, x: 0 }); row = 1; continue; }
      if (ch === ' ') L = { space: true, w: px * 0.28 };
      else L = letterOf(ch, px, dpr, st);
      L.row = row;
      bn.letters.push(L); rowW[row] += L.w + track;
    }
    var xs = [-(rowW[0] - track) / 2, -(rowW[1] - track) / 2];
    for (i = 0; i < bn.letters.length; i++) { L = bn.letters[i]; if (L.skip) continue; L.x = xs[L.row] + L.w / 2; xs[L.row] += L.w + track; }
    bn.width = Math.max(rowW[0], rowW[1]) - track;
    var spx = Math.max(11, Math.round(px * 0.34));
    bn.subC = bn.sub ? bakedLetterCache('T|' + bn.sub + '|' + spx + '|' + dpr + '|' + bn.stroke, function () { return bakeText(bn.sub, spx, dpr, '#ffffff', bn.stroke); }) : null;
    bn.tapeC = bn.tape ? bakeTape(bn.width + px * 0.95, px * 1.08 + (rows - 1) * px * 1.12, dpr, px * 0.216) : null; // 2 rows: taller plate, same stripes
  }
  // ---- warm-up (DL.Warm, core.js): banner letters and the screen overlays baked ahead in idle time on the menus.
  // Which banners: the jump banners (one at every takeoff) and the ones this player has seen most (counted here,
  // saved at the end of each run: DL.Storage seen banners), so whatever shows up in their runs is ready from the
  // next visit on. A baked banner's letters land in the shared letter cache, keyed by the same size and colours
  // a real banner on this screen looks up.
  var seen = null, seenDirty = false;
  function seenMap() {
    if (seen) return seen;
    seen = {};
    var l = DL.Storage && DL.Storage.getSeenBanners ? DL.Storage.getSeenBanners() : [];
    for (var i = 0; i < l.length; i++) seen[l[i].t + '|' + JSON.stringify(l[i].o)] = { t: l[i].t, o: l[i].o, n: +l[i].n || 1 };
    return seen;
  }
  function noteSeen(text, o) {
    var m = seenMap(), k = text + '|' + JSON.stringify(o), e = m[k];
    if (e) e.n++; else m[k] = { t: text, o: JSON.parse(JSON.stringify(o)), n: 1 };
    seenDirty = true;
  }
  function seenTop(n) {
    var m = seenMap(), l = [];
    for (var k in m) l.push(m[k]);
    return l.sort(function (a, b) { return b.n - a.n; }).slice(0, n);
  }
  E.on('results', function () {
    if (seenDirty && DL.Storage && DL.Storage.setSeenBanners) { DL.Storage.setSeenBanners(seenTop(30)); seenDirty = false; }
  });
  function warmBanner(text, o, v, pin) {
    var bn = newBanner(String(text), o || {}, false), out = [];
    bakePin = !!pin;
    try { bake(bn, bannerPx(bn, v), Math.min(2.5, v.dpr || 1)); } finally { bakePin = false; }
    for (var i = 0; i < bn.letters.length; i++) if (bn.letters[i].c) out.push(bn.letters[i].c);
    if (bn.subC) out.push(bn.subC.c);   // (not the hazard-tape plate: it is per banner, not cached)
    return out;
  }
  if (DL.Warm) DL.Warm.add(function (v) {
    var L = [], k, i;
    var jump = [['perfect'], ['good', 'timing 72%'], ['great', 'timing 93% \u00b7 almost perfect!'], ['weak', 'timing 41% \u00b7 jump closer to the lip!'], ['early']];
    L.push(function () { BAKED.forEach(function (e) { e.pin = false; }); });   // (pins of an old screen size go)
    for (i = 0; i < jump.length; i++) (function (j) { L.push(function () { return warmBanner(JB[j[0]][0], jbOpts(j[0], j[1]), v, true); }); })(jump[i]);
    var top = seenTop(30);
    for (i = 0; i < top.length; i++) (function (b) { L.push(function () { return warmBanner(b.t, b.o, v); }); })(top[i]);
    // screen overlays at this screen size (frost, heat vignette, dark vignette)
    L.push(function () { k = v.w + 'x' + v.h; if (frostKey !== k) { frostC = buildFrost(Math.round(v.w), Math.round(v.h)); frostKey = k; } return frostC; });
    L.push(function () { k = v.w + 'x' + v.h; if (heatKey !== k) { heatC = buildHeatVignette(v.w, v.h); heatKey = k; } return heatC; });
    L.push(function () { k = v.w + 'x' + v.h; if (vignKey !== k) { vignC = buildVignette(v.w, v.h); vignKey = k; } return vignC; });
    return L;
  });
  // comic hazard-tape plate (FALK OFF THE ROOF! / Falker mishap lines): dark band with yellow/black caution stripes top + bottom, torn ends
  function bakeTape(w, h, dpr, stripe) {
    var pad = 6, c = cv((w + pad * 2) * dpr, (h + pad * 2) * dpr), x = c.getContext('2d');
    x.scale(dpr, dpr); x.translate(pad, pad);
    function shape() {
      x.beginPath(); x.moveTo(0, 0); x.lineTo(w, 0);
      var n = 7, i;
      for (i = 1; i <= n; i++) x.lineTo(w - (i % 2 ? 7 : 0), h * i / n); // torn right end
      x.lineTo(0, h);
      for (i = n - 1; i >= 0; i--) x.lineTo(i % 2 ? 7 : 0, h * i / n); // torn left end
      x.closePath();
    }
    x.save(); x.translate(3, 5); shape(); x.fillStyle = 'rgba(8,10,20,0.45)'; x.fill(); x.restore();
    shape(); x.fillStyle = '#16171d'; x.fill();
    x.save(); shape(); x.clip();
    var sh = stripe || h * 0.2, st = sh * 1.8;
    [0, h - sh].forEach(function (y0) {
      x.fillStyle = '#ffd60a'; x.fillRect(0, y0, w, sh);
      x.fillStyle = '#16171d';
      for (var sx = -sh * 2; sx < w + sh; sx += st * 2) { x.beginPath(); x.moveTo(sx, y0 + sh); x.lineTo(sx + st, y0 + sh); x.lineTo(sx + st + sh, y0); x.lineTo(sx + sh, y0); x.closePath(); x.fill(); }
    });
    var g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, 'rgba(255,255,255,0.16)'); g.addColorStop(0.5, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, w, h);
    x.restore();
    x.lineWidth = 2; x.strokeStyle = '#0b0c10'; shape(); x.stroke();
    return { c: c, w: w + pad * 2, h: h + pad * 2 };
  }

  // Size so the banner (incl. slam overshoot and its sub line) fits inside the SAFE screen margin; on narrow
  // screens a two-word banner wraps onto 2 rows rather than shrinking to an unreadable size.
  // text scale for the screen: width AND height, so a short landscape phone (915x412) gets text as big relative
  // to its screen as a 1280x720 desktop does (was width only: banners covered a quarter of a phone's screen)
  function screenK(v, lo, hi) { return clamp(Math.min(v.w / 1150, v.h / 686), lo, hi); }
  FX.screenK = function (v) { return screenK(v, 0.5, 1.05); };
  function bannerPx(bn, v) {
    var avail = Math.max(120, v.w - 2 * SAFE);
    var cap = Math.min(bn.size * screenK(v, 0.5, 1.05), v.h * 0.15);
    if (bn.sw100) cap = Math.min(cap, avail / (bn.sw100 / 100 * 0.34));
    var one = Math.min(cap, avail / (bn.w100 / 100 * 1.12)), px = one, rows = 1;
    if (bn.w100b && one < cap * 0.75) {
      var two = Math.min(cap, avail / (bn.w100b / 100 * 1.12));
      if (two > one * 1.2) { px = two; rows = 2; }
    }
    bn._rows = rows;
    return Math.round(Math.max(12, px));
  }
  function rowsH(bn, P) { return ((bn._rows || 1) - 1) * P * (bn.tape ? 0.56 : 0.51); } // tape: the 2-row plate is taller
  function bAbove(bn, P) { return (bn.tape ? P * 0.62 : bn.slot === 'sub' ? P * 0.52 : P * 0.62) + rowsH(bn, P); }
  function bBelow(bn, P) { return (bn.slot === 'sub' ? (bn.sub ? P * 1.06 : bn.tape ? P * 0.62 : P * 0.5) : (bn.sub ? P * 1.08 : P * 0.55)) + rowsH(bn, P); }
  var HUD_TOP = 112;
  // lowest edge of the top HUD strip (UI.hudZones tag 'top': stats / distance / best panels, narrow chips, WARP pill)
  // under a banner of half-width hw: banners never start above it
  function hudTopUnder(v, base, hw) {
    var zs = DL.UI && DL.UI.hudZones ? DL.UI.hudZones() : null, t = base;
    if (zs) for (var i = 0; i < zs.length; i++) {
      var z = zs[i];
      if (z.tag !== 'top' || z.x1 < v.w / 2 - hw - 8 || z.x0 > v.w / 2 + hw + 8) continue;
      t = Math.max(t, z.y1 + 6);
    }
    return t;
  }
  function bannerHW(bn, P) { return ((bn._rows === 2 ? bn.w100b : bn.w100) / 100) * P * 0.5; }
  function layoutBanners(v) {
    var top0 = v.h > v.w ? 150 : HUD_TOP, top, mainTop = 1e9, mainBot = -1e9, i, bn, P, f, cyF, bA, bB;
    bannerRects.length = 0;
    // keep main banners off the dog (and the UFO towing it): lift them above, shrinking up to 30% if needed
    var dogY = (v.player && (v.state === 'flight' || v.state === 'end')) ? v.sy(v.player.y) : null, dogR = 75 * (v.z || 1) * (DL.Dogs && DL.Dogs.heroScale ? DL.Dogs.heroScale(v) : 1) + 12;
    var pw = v.world && v.world.player, ufoR = pw && pw.tow && pw.tow.kind === 'ufo' ? 330 * (v.z || 1) : 0;
    var hudS = v.w < 680 ? clamp(v.w / 520, 0.66, 1) : clamp(Math.min(v.w / 1200, v.h / 720), 0.72, 1.3); // = ui.js layout scale
    var belowTop = dogY == null ? 0 : Math.max(dogY + dogR + 8, Math.max(dogY, 170 * hudS) + 96 * hudS); // below the near-dog prompts (UFO TOW n.ns)
    for (i = 0; i < banners.length; i++) {
      bn = banners[i]; bn._px = bannerPx(bn, v); bn._dim = 1; bn._fit = 1;
      if (bn.slot === 'sub') continue;
      P = bn._px; top = hudTopUnder(v, top0, bannerHW(bn, P));
      var cy0 = Math.max(v.h * 0.31, top + 90 + P * 0.5), placed = dogY == null;
      bn._cy = cy0;
      for (var pass = 0; !placed && pass < (ufoR ? 3 : 1); pass++) {
        var upR = dogR + (pass === 0 ? ufoR : 0);
        for (f = 1; f > 0.6; f -= 0.15) {
          bA = bAbove(bn, P * f); bB = bBelow(bn, P * f);
          if (pass === 1) {
            // towed near the top of the screen: no room above the UFO, so sit BELOW the dog (clear of the
            // near-dog tow prompt) instead of covering the saucer
            cyF = belowTop + bA;
            if (cyF + bB <= v.h - (v.h > v.w ? 210 : 118)) { bn._cy = cyF; bn._fit = f; placed = true; break; }
            continue;
          }
          cyF = cy0;
          if (dogY + dogR > cy0 - bA && dogY - upR < cy0 + bB) cyF = dogY - upR - bB;
          if (cyF - bA >= top + 4) { bn._cy = cyF; bn._fit = f; placed = true; break; }
        }
      }
      if (!placed) { bn._fit = 0.7; bn._cy = top + 4 + bAbove(bn, P * 0.7); bn._dim = 0.75; } // dog sits very high: rare
      if (bn.t >= 0 && !bn.fading) { mainTop = Math.min(mainTop, bn._cy - bAbove(bn, P * bn._fit)); mainBot = Math.max(mainBot, bn._cy + bBelow(bn, P * bn._fit)); }
    }
    var bandBot = v.h - (v.h > v.w ? 210 : 118);
    for (i = 0; i < banners.length; i++) {
      bn = banners[i];
      if (bn.slot !== 'sub') continue;
      P = bn._px; bA = bAbove(bn, P); bB = bBelow(bn, P); top = hudTopUnder(v, top0, bannerHW(bn, P));
      var minCy = top + bA + (bn.tape ? 10 : 0), cy = Math.max(v.h * 0.2, minCy); // tape: tilted plate corners clear the HUD
      if (cy + bB > mainTop - 6) cy = mainTop - 6 - bB;
      if (cy < minCy) {
        // no room above the main banner: wait for it (not shown yet) or get out of the way fast — never a dimmed ghost
        cy = minCy;
        if (bn.t < 0.1 && !bn.fading) bn._held = true; else { bn._held = false; fadeOut(bn); }
      } else bn._held = false;
      // towed by the UFO: a sub banner must not sit on the saucer either -> drop it below the dog / main banner
      if (ufoR && dogY != null && !bn._held && cy - bA < dogY + dogR && cy + bB > dogY - dogR - ufoR) {
        var cy2 = Math.max(belowTop, mainBot > -1e8 && mainBot > dogY ? mainBot + 6 : 0) + bA;
        if (cy2 + bB <= bandBot) cy = cy2;
        else if (bn.t < 0.1 && !bn.fading) bn._held = true; else fadeOut(bn);
      }
      bn._cy = cy;
    }
    for (i = 0; i < banners.length; i++) {
      bn = banners[i];
      if (bn.t < 0 || bn._held) continue;
      P = bn._px * bn._fit;
      var hw = bannerHW(bn, P);
      bannerRects.push({ x0: v.w / 2 - hw, x1: v.w / 2 + hw, y0: bn._cy - bAbove(bn, P), y1: bn._cy + bBelow(bn, P), main: bn.slot !== 'sub', text: bn.text, fading: !!bn.fading });
    }
  }
  // The legibility shadow is a 64 px sprite stretched to ~1000x250: pre-stretch it once per banner size
  // and copy it 1:1 at whole device pixels (a big scaled blend is slow on software canvases and costs
  // fill-rate on GPUs). The banner's size settles within a few frames, so the cache nearly always hits.
  // (The WebGL renderer scales the sprite for free, and a fresh canvas per size would cost a raster + upload.)
  function bannerShadow(ctx, bn, cx, cy, w, h) {
    if (ctx.isGL || BM[1] || BM[2] || BM[0] !== BM[3]) { // WebGL, or a rotated/skewed base: plain scaled draw
      setRT(ctx, cx, cy, 0, w / 64, h / 64); ctx.drawImage(SPR.shadow, -32, -32); resetM(ctx); return;
    }
    var dpr = BM[0], W = Math.max(1, Math.round(w * dpr)), H = Math.max(1, Math.round(h * dpr)), s = bn._sh;
    if (!s || s.W !== W || s.H !== H) {
      var c = document.createElement('canvas'); c.width = W; c.height = H;
      c.getContext('2d').drawImage(SPR.shadow, 0, 0, W, H);
      s = bn._sh = { c: c, W: W, H: H };
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(s.c, Math.round(cx * dpr + BM[4] - W / 2), Math.round(cy * dpr + BM[5] - H / 2));
    resetM(ctx);
  }
  function drawBanner(ctx, v, bn) {
    if (bn.t < 0 || bn._held) return;
    var px = bn._px || bannerPx(bn, v);
    bake(bn, px, Math.min(2.5, v.dpr || 1));
    if (bn._fitS == null) bn._fitS = bn._fit || 1;
    bn._fitS += ((bn._fit || 1) - bn._fitS) * Math.min(1, frameDtB * 12);
    var k = bn._fitS, P = px * k;
    var t = bn.t, natural = !bn.fading;
    // replaced / cleared banners just fade (0.15 s, no growth) so the newcomer never reads as double text
    var kOut = bn.fading ? clamp((t - bn.fadeStart) / bn.fadeDur, 0, 1) : clamp((t - (bn.dur - 0.3)) / 0.3, 0, 1);
    var aOut = (natural ? 1 - kOut : (1 - kOut) * (1 - kOut)) * (bn._dim == null ? 1 : bn._dim);
    var cx = v.w / 2, cy = bn._cy || v.h * 0.31;
    if (bn._cyS == null || Math.abs(bn._cyS - cy) > v.h * 0.3) bn._cyS = cy;
    bn._cyS += (cy - bn._cyS) * Math.min(1, frameDtB * 14);
    cy = bn._cyS;
    cy -= kOut * P * (natural ? 0.4 : 0.15);
    var rowOff = (bn.rows - 1) * 0.5, rowStep = P * 1.02;
    // small impact jitter for slams
    var postSlam = t - bn.inDur - bn.letters.length * bn.stagger;
    if (bn.style === 'slam' && postSlam > -0.05 && postSlam < 0.4) cx += Math.sin(t * 70) * P * 0.022 * Math.exp(-Math.max(0, postSlam) * 10);

    // legibility shadow + rays behind
    var intro = clamp(t / 0.25, 0, 1);
    var hw = bn.width * k / 2 + P;
    ctx.globalAlpha = 0.55 * intro * aOut;
    bannerShadow(ctx, bn, cx, cy, hw * 2.2, P * 2.4 + (bn.rows - 1) * rowStep);
    if (bn.rays) {
      ctx.globalCompositeOperation = 'lighter';
      var rs = (P * 4.6 + bn.width * k * 0.35) / 256 * (0.7 + 0.3 * easeOutCubic(intro));
      ctx.globalAlpha = 0.2 * intro * aOut;
      setRT(ctx, cx, cy, t * 0.45, rs, rs);
      ctx.drawImage(tint(SPR.rays, bn.rayColor, 'ray'), -128, -128);
      setRT(ctx, cx, cy, -t * 0.3 + 0.3, rs * 0.7, rs * 0.7);
      ctx.drawImage(tint(SPR.rays, bn.rayColor, 'ray'), -128, -128);
      resetM(ctx);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (bn.tapeC) { // hazard tape unrolls from the centre, then the letters slam onto it
      var tu = easeOutCubic(clamp(t / 0.16, 0, 1)), tc = bn.tapeC;
      ctx.globalAlpha = aOut * Math.min(1, t / 0.06);
      setRT(ctx, cx, cy, bn.tilt, Math.max(0.02, tu) * k / bn.dpr, k / bn.dpr);
      ctx.drawImage(tc.c, -tc.w / 2 * bn.dpr, -tc.h / 2 * bn.dpr);
      resetM(ctx);
    }
    var ct = Math.cos(bn.tilt), stl = Math.sin(bn.tilt);
    for (var i = 0; i < bn.letters.length; i++) {
      var L = bn.letters[i];
      if (L.space) continue;
      var ti = i * bn.stagger, u = clamp((t - ti) / bn.inDur, 0, 1);
      if (u <= 0) continue;
      var sc = 1, rot = bn.jit[i] * 0.5 + bn.tilt, dy = 0, al = Math.min(1, u * 3.5);
      if (bn.style === 'slam') {
        // short, mostly-opaque slam (was 3.2x -> unreadable smear when letters overlapped)
        if (u < 1) { var e = 1 - u; sc = 1 + 0.85 * e * e; al = Math.min(1, u * 5); }
        else { var ps = t - ti - bn.inDur; sc = 1 + 0.1 * Math.exp(-ps * 8) * Math.cos(ps * 30); }
        rot = bn.jit[i] * 0.6 + bn.tilt;
      } else if (bn.style === 'drop') {
        dy = -(1 - bounceOut(u)) * P * 1.1;
      } else {
        sc = backOut(u, 2.8);
        rot += (1 - u) * (i % 2 ? 0.35 : -0.35);
        dy = (1 - easeOutCubic(u)) * P * 0.55;
      }
      if (u >= 1) dy += Math.sin(t * 5.2 + i * 0.55) * P * 0.035;
      if (natural) sc *= 1 + 0.15 * kOut;
      var ry = (L.row - rowOff) * rowStep, lx0 = L.x * k;
      var lx = lx0 * ct - ry * stl, ly = lx0 * stl + ry * ct + dy;
      ctx.globalAlpha = al * aOut;
      setRT(ctx, cx + lx, cy + ly, rot, sc * k / bn.dpr, sc * k / bn.dpr);
      ctx.drawImage(L.c, -L.cw / 2 * bn.dpr, -L.cy * bn.dpr);
    }
    resetM(ctx);
    if (bn.subC) {
      var su = clamp((t - 0.18) / 0.3, 0, 1);
      if (su > 0) {
        var sub = bn.subC;
        ctx.globalAlpha = su * aOut;
        var subP = Math.max(11, Math.round(px * 0.34)) * k; // small banners: keep the min-size sub line clear of the letters
        var sy = cy + Math.max(P * (bn.slot === 'sub' ? 0.7 : 0.78), P * 0.58 + subP * 0.62) + (bn.tape ? P * 0.16 : 0) + (bn.rows - 1) * P * 0.51 + (1 - easeOutCubic(su)) * P * 0.4;
        setRT(ctx, cx, sy, bn.tilt * 0.5, k / bn.dpr, k / bn.dpr);
        ctx.drawImage(sub.c, -sub.cw / 2 * bn.dpr, -sub.chh / 2 * bn.dpr);
        resetM(ctx);
      }
    }
    ctx.globalAlpha = 1;
  }

  // Comfort setting "reduce flashes & shake" (settings.reduceMotion, default = prefers-reduced-motion): full-screen
  // flashes are capped at CALM_FLASH alpha and fade 2x faster, shake / kick are scaled by CALM_SHAKE, the WARP 9
  // red alert stops pulsing and the super-rocket rumble is a light tremor. FX.calm() tells.
  var calm = false, CALM_FLASH = 0.12, CALM_SHAKE = 0.2;
  function readCalm() { try { calm = !!DL.Storage.prefs().reduceMotion; } catch (e) { calm = false; } }
  readCalm();
  E.on('settings', readCalm);
  FX.calm = function () { return calm; };
  FX.shake = function (amt) { trauma = Math.min(1, trauma + amt * (calm ? CALM_SHAKE : 1)); };
  FX.kick = function (dx, dy) { var k = calm ? CALM_SHAKE : 1; kick.vx += dx * 14 * k; kick.vy += dy * 14 * k; };
  FX.hitstop = function (sec) { hit = Math.max(hit, sec); };
  FX.flash = function (color, alpha, decay) {
    alpha = alpha == null ? 0.6 : alpha; decay = decay || 2.2;
    if (calm) { alpha = Math.min(alpha * 0.4, CALM_FLASH); decay *= 2; }
    flashC = color || '#ffffff'; flashA = Math.max(flashA, alpha); flashDecay = decay;
  };
  FX.slowmo = function (scale, dur) { slow.scale = scale; slow.dur = dur; slow.t = 0; };
  FX.toast = function (text) { toastO = { text: text, t: 0 }; };
  // gift pickup -> a small gift icon flies from the dog to the HUD GIFTS counter (DL.UI.giftAnchor()), which pops
  // when it lands: FX.giftPulse() 0..1 (the HUD scales its gift icon by it)
  var gflies = [], giftPulseK = 0, GFLY_T = 0.55;
  var impact = null, scorches = [], scorchC = null; // KABOOM impact frame (real time) + scorch decals on the snow
  function giftFly(e) { if (gflies.length >= 6) gflies.shift(); gflies.push({ wx: e.x, wy: e.y, t: 0, sx: null, sy: null, golden: !!e.golden, bend: R(0.15, 0.35) }); }
  FX.giftPulse = function () { return giftPulseK; };
  function slowScale() {
    if (slow.dur <= 0) return 1;
    var k = slow.t / slow.dur;
    if (k >= 1) return 1;
    if (slow.t < 0.06) return lerp(1, slow.scale, slow.t / 0.06);
    return k < 0.68 ? slow.scale : lerp(slow.scale, 1, U.easeInOut((k - 0.68) / 0.32));
  }
  FX.timeScale = function () { return slowScale() * (hit > 0 ? 0.04 : 1); };
  function noise(t, s) { return Math.sin(t + s * 13.17) * 0.5 + Math.sin(t * 2.231 + s * 7.73) * 0.3 + Math.sin(t * 4.713 + s * 3.31) * 0.2; }
  FX.shakeOffset = function () {
    var s = trauma * trauma, sc = Math.min(DL.screen.w, DL.screen.h) / 720;
    sc = clamp(sc, 0.6, 1.6);
    if (s < 0.0005 && Math.abs(kick.x) + Math.abs(kick.y) < 0.05) return { x: 0, y: 0, a: 0 };
    var f = shakeT * 22;
    // (backstop: the view offset feeds every parallax layer's visible range, and loops walk that range: a
    //  runaway kick must never reach them. A kick is a few tens of px)
    if (!(Math.abs(kick.x) < 400 && Math.abs(kick.y) < 400)) kick.x = kick.y = kick.vx = kick.vy = 0;
    return { x: 30 * sc * s * noise(f, 1) + kick.x, y: 26 * sc * s * noise(f * 1.07, 2) + kick.y, a: 0.035 * s * noise(f * 0.8, 3) };
  };
  // debug: last drawn screen rects of visible banners/popups (QA: overlap + safe-margin checks)
  FX.layoutInfo = function () {
    return {
      safe: SAFE,
      zones: DL.UI && DL.UI.hudZones ? DL.UI.hudZones() : [],
      warp: warp.level,
      banners: bannerRects.map(function (r) { return { text: r.text, main: r.main, fading: r.fading, x0: Math.round(r.x0), x1: Math.round(r.x1), y0: Math.round(r.y0), y1: Math.round(r.y1) }; }),
      popups: popups.filter(function (p) { return p._sx != null && p._a > 0.05; }).map(function (p) { return { text: p.text, x0: Math.round(p._sx - p._hw), x1: Math.round(p._sx + p._hw), y0: Math.round(p._sy - p._hh), y1: Math.round(p._sy + p._hh), a: +p._a.toFixed(2) }; })
    };
  };
  FX.stats = function () { return { parts: parts.length, sparts: sparts.length, banners: banners.length, popups: popups.length, trauma: trauma, hit: hit, slow: slowScale(), emitters: emitters.length }; };

  FX.init = function () { initSprites(); };
  FX.reset = function () {
    while (parts.length) pool.push(parts.pop());
    popups.length = 0; banners.length = 0; bolts.length = 0; emitters.length = 0; lens.length = 0; cracks.length = 0; trail.length = 0; shells.length = 0;
    trauma = 0; flashA = 0; slow.scale = 1; slow.t = 0; slow.dur = 0; hit = 0; kick.x = kick.y = kick.vx = kick.vy = 0;
    resetWarp(); falk.pending = null; bqueue.length = 0;
  };

  /* ------------------------------------------------------------ real-time update */
  FX.realUpdate = function (dt) {
    frameDt = dt; frameDtB = dt; realT += dt;
    shakeT += dt;
    trauma = Math.max(0, trauma - dt * 1.5);
    // kick spring (underdamped), integrated in steps of at most 1/120 s. One step per frame is unstable for this
    // stiffness above ~72 ms (at the 0.1 s the loop passes after a hitch, each frame multiplied the kick by ~-2.9):
    // at a steady 10-15 fps (2D canvas without a GPU, an overloaded phone) the shake grew to ~1e18 px within
    // seconds and froze the tab (scenery.js drawRiver looped over the parallax layer's astronomically wide range)
    var k = 300, c = 17, n = Math.max(1, Math.ceil(dt * 120)), h = dt / n;
    for (var si = 0; si < n; si++) {
      kick.vx += (-k * kick.x - c * kick.vx) * h; kick.vy += (-k * kick.y - c * kick.vy) * h;
      kick.x += kick.vx * h; kick.y += kick.vy * h;
    }
    flashA = Math.max(0, flashA - dt * flashDecay);
    if (hit > 0) hit -= dt;
    if (slow.dur > 0) { slow.t += dt; if (slow.t >= slow.dur) slow.dur = 0; }
    var barTarget = slow.dur > 0 && slow.scale < 0.5 ? 1 : 0;
    bars = U.approach(bars, barTarget, barTarget ? 9 : 4, dt);
    for (var i = banners.length - 1; i >= 0; i--) {
      var b = banners[i];
      if (b._held) { b._heldT = (b._heldT || 0) + dt; if (b._heldT > 3.5) banners.splice(i, 1); continue; } // a sub banner waiting for the main one to clear
      b.t += dt;
      if (b.t > b.dur || (b.fading && b.t - b.fadeStart > b.fadeDur)) banners.splice(i, 1);
    }
    for (i = popups.length - 1; i >= 0; i--) { var pq = popups[i]; if (pq.kill) { pq.kill -= dt / 0.15; if (pq.kill <= 0) popups.splice(i, 1); } }
    for (i = lens.length - 1; i >= 0; i--) { var l = lens[i]; l.t += dt; l.y += l.vy * dt * U.smoothstep(0.4, 1.5, l.t); if (l.t > l.dur) lens.splice(i, 1); }
    if (toastO) { toastO.t += dt; if (toastO.t > 1.6) toastO = null; }
    giftPulseK = Math.max(0, giftPulseK - dt / 0.32);
    if (impact) { impact.t += dt; if (impact.t >= impact.dur) { impact = null; FX.flash('#ffe2b8', 0.65, 1.5); } }
    for (i = gflies.length - 1; i >= 0; i--) { var gf = gflies[i]; gf.t += dt; if (gf.t >= GFLY_T) { gflies.splice(i, 1); giftPulseK = 1; } }
    cueRing += dt;
    pumpBanners();
    flushFalked();
    stepWarpStars(dt);
    // screen fireworks shells
    for (i = shells.length - 1; i >= 0; i--) {
      var sh = shells[i]; sh.t -= dt;
      if (sh.t > 0) continue;
      if (!sh.launched) {
        sh.launched = true; sh.t = sh.fuse;
        spart('streak', sh.x, sh.y, R(-40, 40), -sh.v, sh.fuse, 4, 3, { col: '#ffe8a3', add: true, g: 300, drag: 0.4, len: 0.04 });
        continue;
      }
      var ex = sh.x, ey = sh.y - sh.v * sh.fuse + 150 * sh.fuse * sh.fuse * 0.5 * 0.3;
      var cols = [pick(FIREWORK_COLS), pick(FIREWORK_COLS)], n = 46;
      spart('spr', ex, ey, 0, 0, 0.4, sh.sz * 3, sh.sz * 1.4, { spr: glowSpr(cols[0]), add: true, drag: 0 });
      for (var j = 0; j < n; j++) {
        var an = j / n * TAU + R(-0.05, 0.05), sp = sh.sz * R(3.2, 4.2);
        spart('streak', ex, ey, Math.cos(an) * sp, Math.sin(an) * sp, R(0.9, 1.4), R(2.5, 4), 1, { col: cols[j % 2], add: true, g: 120, drag: 1.6, len: 0.06 });
        if (j % 3 === 0) spart('spr', ex, ey, Math.cos(an) * sp * 0.9, Math.sin(an) * sp * 0.9, R(1.0, 1.6), 14, 3, { spr: starSpr(cols[j % 2]), add: true, g: 120, drag: 1.6, rotate: true, vr: R(-4, 4) });
      }
      shells.splice(i, 1);
    }
    stepParts(sparts, dt, true);
  };

  /* ------------------------------------------------------------ game-time update */
  FX.update = function (dt, w) {
    initSprites();
    stepParts(parts, dt, false);
    for (var i = popups.length - 1; i >= 0; i--) {
      var pu = popups[i], pk2 = Math.min(1, dt * 14);
      pu.t += dt; pu.rise += 110 * dt * (1 - pu.t / pu.dur);
      pu.x += (pu.tx - pu.x) * pk2; pu.y += (pu.ty - pu.y) * pk2;
      if (pu.bump > 0) pu.bump = Math.max(0, pu.bump - dt * 6);
      if (pu.t > pu.dur) popups.splice(i, 1);
    }
    for (i = bolts.length - 1; i >= 0; i--) {
      var bo = bolts[i]; bo.t -= dt;
      if (!bo.re && bo.t < bo.max * 0.55) { bo.re = true; buildBolt(bo); }
      if (bo.t <= 0) bolts.splice(i, 1);
    }
    for (i = emitters.length - 1; i >= 0; i--) { var em = emitters[i]; em.t += dt; em.fn(em, dt); if (em.t >= em.dur) emitters.splice(i, 1); }

    flushFalked();
    if (!w || !w.player) return;
    srkUpdate(dt, w);
    var pl = w.player, st = DL.Game.state;
    updateWarp(dt, pl, st);
    stepZzz(dt, pl, st);
    // trail sampling (~60 Hz)
    trailAcc += dt;
    if (st === 'flight' && !pl.onGround && !pl.crashed) {
      if (trailAcc >= 1 / 60) {
        trailAcc = 0;
        var last = trail[trail.length - 1];
        if (last && Math.abs(last.x - pl.x) + Math.abs(last.y - pl.y) > 2500) trail.length = 0;
        trail.push({ x: pl.x, y: pl.y });
        if (trail.length > 28) trail.shift();
      }
    } else if (trail.length) { if (trailAcc >= 1 / 60) { trailAcc = 0; trail.shift(); } }

    if (st !== 'flight' && st !== 'ramp' && st !== 'gauge') return;
    var speed = Math.hypot(pl.vx, pl.vy), n, k;
    var dirx = speed > 1 ? pl.vx / speed : 1, diry = speed > 1 ? pl.vy / speed : 0;

    // ---- ramp: sled rooster-tail spray
    if (st === 'ramp' && speed > 60) {
      var sl = w.sled || pl, ang = pl.angle || 0, ca = Math.cos(ang), sa = Math.sin(ang);
      var rx = (sl.x != null ? sl.x : pl.x) - ca * 42 + sa * 18, ry = (sl.y != null ? sl.y : pl.y) - sa * 42 - ca * 18;
      n = rate('ramp', 40 + speed * 0.07, dt);
      for (i = 0; i < n; i++) {
        var up = R(140, 520), back = R(0.05, 0.3) * speed;
        part('spr', rx + R(-10, 10), ry + R(-4, 6), -ca * back - sa * up + pl.vx * 0.5, -sa * back + ca * up + pl.vy * 0.5, R(0.4, 0.9), R(8, 17), R(3, 6), { spr: dotSpr(Math.random() < 0.7 ? '#ffffff' : '#d6e8fa'), g: 1300, drag: 1.4, layer: 'back' });
      }
      n = rate('rampMist', 10 + speed * 0.012, dt);
      for (i = 0; i < n; i++) part('spr', rx, ry + 10, pl.vx * 0.3 + R(-40, 40), pl.vy * 0.3 + R(30, 120), R(0.5, 0.9), R(30, 50), R(90, 140), { spr: SPR.smoke, a0: 0.55, drag: 2.5, layer: 'back' });
      if (rate('rampGlint', 3, dt)) FX.burst('glint', rx, ry + 15, { n: 1, r: 30 });
    }
    if (st !== 'flight') return;

    // ---- ground slide spray
    if (pl.onGround && pl.vx > 90) {
      n = rate('slide', Math.min(170, 20 + pl.vx * 0.12), dt);
      for (i = 0; i < n; i++) part('spr', pl.x - 25 + R(-15, 15), 6, pl.vx * R(0.2, 0.6), R(200, 560) * clamp(pl.vx / 800, 0.4, 1.2), R(0.4, 0.8), R(6, 13), R(2, 5), { spr: dotSpr('#ffffff'), g: 1400, drag: 1, ground: true, layer: 'back' });
      if (rate('slideMist', 8, dt)) part('spr', pl.x - 40, 20, pl.vx * 0.4, R(40, 120), R(0.6, 1.0), 40, 120, { spr: SPR.smoke, a0: 0.6, drag: 2.5, layer: 'back' });
    }
    // ---- heat (meteor warning) and fireball
    if (pl.meteor || (pl.heat > 0.05 && !(pl.frozen > 0))) {
      var hk = pl.meteor ? 1 : pl.heat;
      n = rate('fire', pl.meteor ? 260 : 90 * hk, dt);
      for (i = 0; i < n; i++) {
        var ba = R(0, TAU), bs = R(0, 160);
        part('fire', pl.x + R(-26, 26) + dirx * 30, pl.y + R(-26, 26) + diry * 30, -pl.vx * R(0.05, 0.35) + Math.cos(ba) * bs, -pl.vy * R(0.05, 0.35) + Math.sin(ba) * bs, R(0.22, 0.5), R(46, 80) * (pl.meteor ? 1.3 : 0.7), R(14, 26), { drag: 2, layer: 'back' });
      }
      n = rate('embers', pl.meteor ? 40 : 14 * hk, dt);
      for (i = 0; i < n; i++) part('streak', pl.x + R(-30, 30), pl.y + R(-30, 30), -pl.vx * R(0.2, 0.5) + R(-300, 300), -pl.vy * R(0.2, 0.5) + R(-300, 300), R(0.4, 0.9), R(3, 5), 1, { col: pick(['#ffd166', '#ffad33', '#ff7b25']), add: true, g: 300, drag: 1.2, len: 0.02 });
      if (pl.meteor) {
        n = rate('msmoke', 32, dt);
        for (i = 0; i < n; i++) part('spr', pl.x - dirx * 80 + R(-30, 30), pl.y - diry * 80 + R(-30, 30), -pl.vx * 0.06 + R(-40, 40), -pl.vy * 0.06 + R(-40, 40), R(1.2, 2.0), R(50, 80), R(170, 260), { spr: tint(SPR.smoke, '#3a3133', 'smk'), a0: 0.6, drag: 1.4, layer: 'back', fadeIn: 0.1 });
      }
    }
    // ---- PERFECT jump slipstream: golden speed streaks peeling off the dog
    if (pl.slip && pl.slip.t > 0) {
      var sl = Math.hypot(pl.vx, pl.vy) || 1, sdx = pl.vx / sl, sdy = pl.vy / sl;
      n = rate('slip', 70, dt);
      for (i = 0; i < n; i++) part('streak', pl.x - sdx * R(20, 60) + R(-10, 10), pl.y - sdy * R(20, 60) + R(-34, 34), pl.vx * 0.25 - sdx * R(300, 700), pl.vy * 0.25 - sdy * R(300, 700), R(0.25, 0.45), R(2.5, 4.5), 1, { col: pick(['#ffd60a', '#fff3b0', '#ffffff']), add: true, drag: 2.5, len: 0.035 });
    }
    // ---- bear kick: snow spray + speed streaks shooting upward
    if (pl.launch && pl.launch.t > 0) {
      n = rate('launch', 50, dt);
      for (i = 0; i < n; i++) part('streak', pl.x + R(-40, 40), pl.y - R(30, 90), pl.vx * 0.3 + R(-60, 60), pl.vy * 0.2 - R(400, 800), R(0.25, 0.45), R(2.5, 4.5), 1, { col: pick(['#ffd8a8', '#ffffff', '#ffc078']), add: true, drag: 2.5, len: 0.035 });
    }
    // ---- ghost angel dog blessing: a heavenly trail of glowing motes + feathers
    if (pl.spirit && pl.spirit.t > 0) {
      n = rate('spirit', 60, dt);
      for (i = 0; i < n; i++) part('spr', pl.x + R(-50, 30), pl.y + R(-40, 40), pl.vx * 0.3 + R(-80, 80), pl.vy * 0.3 + R(-80, 80), R(0.5, 1.0), R(12, 24), 2, { spr: starSpr(Math.random() < 0.6 ? '#ffffff' : '#fff1b8'), add: true, drag: 1.6, rotate: true, vr: R(-4, 4) });
      if (rate('spiritFeather', 5, dt)) FX.burst('feathers', pl.x, pl.y, { n: 1, speed: 160, vx: pl.vx * 0.4, vy: pl.vy * 0.3 });
    }
    // ---- rocket boost
    if (pl.boost) {
      var bl = Math.hypot(pl.boost.ax || 0, pl.boost.ay || 0) || 1;
      var bx = (pl.boost.ax || 0) / bl, by = (pl.boost.ay || 1) / bl;
      var exX = pl.x - bx * 55, exY = pl.y - by * 55;
      n = rate('thrust', 170, dt);
      for (i = 0; i < n; i++) part('fire', exX + R(-8, 8), exY + R(-8, 8), pl.vx * 0.55 - bx * R(500, 1000) + R(-90, 90), pl.vy * 0.55 - by * R(500, 1000) + R(-90, 90), R(0.12, 0.3), R(36, 58), R(8, 16), { drag: 3, layer: 'back' });
      n = rate('rsmoke', 45, dt);
      for (i = 0; i < n; i++) part('spr', exX - bx * 40, exY - by * 40, pl.vx * 0.08 + R(-60, 60), pl.vy * 0.08 + R(-60, 60), R(1.0, 1.8), R(36, 56), R(140, 220), { spr: tint(SPR.smoke, '#e4e7ee', 'smk'), a0: 0.7, drag: 1.6, layer: 'back', fadeIn: 0.06 });
      n = rate('rspark', 40, dt);
      for (i = 0; i < n; i++) part('streak', exX, exY, pl.vx * 0.4 - bx * R(400, 900) + R(-250, 250), pl.vy * 0.4 - by * R(400, 900) + R(-250, 250), R(0.25, 0.5), R(2.5, 4), 1, { col: pick(['#fff3b0', '#ffd166', '#ffffff']), add: true, g: 500, drag: 2, len: 0.02 });
      if (rate('shockRing', 7, dt)) part('ring', exX - bx * 30, exY - by * 30, pl.vx * 0.6 - bx * 300, pl.vy * 0.6 - by * 300, 0.35, 70, null, { col: 'rgba(255,214,150,0.7)', drag: 1.5, flat: 0.4, lw: 6, add: true, layer: 'back' });
    }
    // ---- angel wings
    if (pl.wings > 0) {
      if (rate('wingGlint', 14, dt)) part('spr', pl.x - dirx * 40 + R(-40, 40), pl.y + R(-30, 40), pl.vx * 0.6 + R(-60, 60), pl.vy * 0.6 + R(-60, 30), R(0.5, 0.9), R(14, 26), 2, { spr: starSpr('#fff1b8'), add: true, drag: 1.5, rotate: true, vr: R(-4, 4) });
      if (rate('feather', 1.6, dt)) FX.burst('feathers', pl.x, pl.y + 10, { n: 1, speed: 120, vx: pl.vx * 0.5, vy: pl.vy * 0.3 });
    }
    // ---- arctic cold / frozen
    if (pl.frozen > 0) {
      if (rate('iceGlint', 5, dt)) FX.burst('glint', pl.x, pl.y, { n: 1, color: '#d0f4ff', r: 70, vx: pl.vx * 0.9, vy: pl.vy * 0.9 });
      n = rate('iceMist', 10, dt);
      for (i = 0; i < n; i++) part('spr', pl.x + R(-60, 60), pl.y - 50, pl.vx * 0.7, pl.vy * 0.7 - R(40, 120), R(0.5, 0.9), 30, 80, { spr: tint(SPR.smoke, '#e8f7ff', 'smk'), a0: 0.45, drag: 2, layer: 'back' });
    } else if (pl.cold > 0.15 && !(pl.heat > 0.3) && !pl.meteor) {
      n = rate('cold', 30 * pl.cold, dt);
      for (i = 0; i < n; i++) part('spr', pl.x + R(-60, 60), pl.y + R(-45, 45), pl.vx * 0.85 + R(-50, 50), pl.vy * 0.85 + R(-50, 50), R(0.4, 0.9), R(8, 16), 3, { spr: SPR.flake, rotate: true, vr: R(-3, 3), drag: 2, a0: 0.9 });
    }
    // ---- stunned (zap)
    if (pl.stun > 0 && rate('stunSpark', 30, dt)) FX.burst('spark', pl.x + R(-40, 40), pl.y + R(-40, 40), { n: 2, speed: 400, color: '#fff9c4', vx: pl.vx * 0.8, vy: pl.vy * 0.8 });
    // ---- chinook updraft
    if (pl.updraft) {
      n = rate('updraft', 22, dt);
      for (i = 0; i < n; i++) part('streak', pl.x + R(-260, 260), pl.y - R(80, 260), pl.vx * 0.85 + R(-30, 30), pl.vy + R(500, 900), R(0.35, 0.7), R(3, 6), 1, { col: pick(['rgba(255,196,130,0.75)', 'rgba(255,225,170,0.7)', 'rgba(255,170,110,0.6)']), drag: 0.3, len: 0.07 });
    }
    // ---- arctic wind gusts
    if (w.inWind) {
      n = rate('wind', 26, dt);
      for (i = 0; i < n; i++) part('streak', pl.x + R(200, 900), pl.y + R(-380, 380), pl.vx * 0.3 - R(1300, 2000), R(-60, 60), R(0.3, 0.6), R(2, 4), 1, { col: 'rgba(230,246,255,0.8)', drag: 0, len: 0.07 });
      if (rate('windFlake', 10, dt)) part('spr', pl.x + R(100, 700), pl.y + R(-300, 300), pl.vx * 0.3 - R(900, 1400), R(-120, 120), R(0.5, 0.9), R(10, 18), 6, { spr: SPR.flake, rotate: true, vr: R(-8, 8), drag: 0 });
    }
    // ---- tows
    if (pl.tow) {
      if (pl.tow.kind === 'ufo') {
        if (rate('beamRing', 9, dt)) part('ring', pl.x + 30, pl.y - 80, pl.vx, 380, 0.55, 150, null, { col: 'rgba(150,255,180,0.75)', drag: 0, flat: 0.32, lw: 8, add: true, fadeIn: 0.25 });
        if (rate('beamMote', 30, dt)) part('spr', pl.x + R(-90, 120), pl.y + R(-120, 60), pl.vx, R(200, 500), R(0.5, 0.9), R(10, 20), 2, { spr: glowSpr('#9cffb8'), add: true, drag: 0 });
      } else if (pl.tow.kind === 'sleigh') {
        n = rate('sleighDust', 50, dt);
        for (i = 0; i < n; i++) part('spr', pl.x + R(-60, 260), pl.y + R(-20, 80), pl.vx * R(0.2, 0.6), pl.vy * 0.4 + R(-80, 40), R(0.6, 1.2), R(12, 26), 2, { spr: starSpr(Math.random() < 0.7 ? '#ffe58a' : '#ffffff'), add: true, g: 150, drag: 1.4, rotate: true, vr: R(-5, 5) });
      }
    }
    // ---- high speed: wind wisps peeling off the dog
    if (!pl.onGround && speed > 2000 && !pl.meteor) {
      k = U.smoothstep(2000, 4000, speed);
      n = rate('wisp', 30 * k, dt);
      for (i = 0; i < n; i++) part('streak', pl.x + R(-40, 40), pl.y + R(-40, 40), pl.vx * R(0.55, 0.8), pl.vy * R(0.55, 0.8), R(0.2, 0.4), R(1.5, 3), 0.5, { col: 'rgba(255,255,255,0.8)', drag: 0, len: 0.05 });
    }
    // ---- gift twinkles on nearby presents
    if (rate('giftTw', 8, dt) && w.objects) {
      for (var oi = 0; oi < w.objects.length; oi++) {
        var ob = w.objects[oi];
        if (ob.type === 'present' && !ob.used && Math.abs(ob.x - pl.x) < 2600 && Math.random() < 0.35) {
          part('spr', ob.x + R(-46, 46), ob.y + R(-40, 46), 0, R(10, 40), R(0.45, 0.8), R(18, 30), 0, { spr: starSpr(Math.random() < 0.6 ? '#fff3a0' : '#ffffff'), add: true, drag: 0, rotate: true, vr: R(-3, 3), fadeIn: 0.35, fo: 0.6 });
        }
      }
    }
  };

  /* ------------------------------------------------------------ warp easter egg */
  // Speed thresholds (u/s) for WARP 1..9, picked from the measured airborne speed distribution (60 autopilot runs,
  // seed 4321): p90 = 3021, p95 = 4003, UFO tow plateau ~4200, p98 = 4253, p99 = 4753, p99.5 = 5304, p99.9 = 6092;
  // per-run top speed: median 3443, 75th pct 4282. WARP 1 sits just above the UFO-tow plateau (~p98.5) so it stays a
  // treat: re-measured over 2 x 60 runs it is reached in 17-20 % of runs (big rocket boosts / long dives; was 78 %),
  // warp covers ~1.3 % of airborne time, and WARP 9 (red alert) shows up in about 1 run in 40.
  var WARP_TH = [4300, 4500, 4700, 4900, 5100, 5300, 5550, 5800, 6050];
  var warp = { level: 0, k: 0, lines: {}, flashT: -99, redT: 0, vp: null, stars: [] };
  function resetWarp() { warp.level = 0; warp.k = 0; warp.lines = {}; warp.redT = 0; warp.vp = null; }
  FX.warp = function () { return { level: warp.level, k: warp.k, red: warp.redT > 0, th: WARP_TH }; };
  function updateWarp(dt, pl, st) {
    var sp = Math.hypot(pl.vx, pl.vy);
    var ok = st === 'flight' && !pl.onGround && !pl.crashed && !pl.meteor;
    var lvl = ok ? warp.level : 0, prev = warp.level;
    if (ok) {
      while (lvl < 9 && sp >= WARP_TH[lvl]) lvl++;
      while (lvl > 0 && sp < WARP_TH[lvl - 1] * 0.9) lvl--; // hysteresis: no flicker around a threshold
    }
    warp.level = lvl;
    if (lvl > prev) E.emit('warp', { level: lvl, enter: prev === 0, x: pl.x, y: pl.y, speed: sp });
    var tk = lvl ? 0.38 + 0.62 * (lvl - 1) / 8 : 0;
    warp.k += (tk - warp.k) * Math.min(1, dt * (tk > warp.k ? 5 : 2.4));
    if (warp.k < 0.004 && !lvl) warp.k = 0;
  }
  function stepWarpStars(dt) {
    if (warp.redT > 0) warp.redT = Math.max(0, warp.redT - dt);
    if (warp.k <= 0) return;
    if (!warp.stars.length) for (var i = 0; i < 140; i++) warp.stars.push({ a: R(0, TAU), r: R(0.02, 1.1), sp: R(0.6, 1.5), w: R(0.5, 1.4), c: (Math.random() * 4) | 0 });
    var ts = FX.timeScale() * (DL.Game && DL.Game.cueSlow ? DL.Game.cueSlow : 1), v = (0.3 + 2.1 * warp.k) * dt * ts;
    for (i = 0; i < warp.stars.length; i++) {
      var s = warp.stars[i];
      s.r += v * (0.12 + s.r) * s.sp;
      if (s.r > 1.15) { s.r = R(0.03, 0.2); s.a = R(0, TAU); s.sp = R(0.6, 1.5); }
    }
  }
  var WARP_COLS = ['255,255,255', '205,228,255', '170,205,255', '226,214,255'];
  var warpBuckets = { list: [] };
  function drawWarp(ctx, v, p) {
    var k = warp.k;
    if (k <= 0.01 || !warp.stars.length) return;
    var space = DL.Scenery && DL.Scenery.spaceFactor ? DL.Scenery.spaceFactor(p.y) : 0;
    // vanishing point: ahead of the dog along its flight direction (streaks rush back past it)
    var sp = Math.hypot(p.vx, p.vy) || 1, ahead = Math.min(v.w, v.h) * 0.34;
    var tx = clamp(v.sx(v.player.x) + p.vx / sp * ahead, v.w * 0.22, v.w * 0.82), ty = clamp(v.sy(v.player.y) - p.vy / sp * ahead, v.h * 0.2, v.h * 0.8);
    if (!warp.vp) warp.vp = { x: tx, y: ty };
    warp.vp.x += (tx - warp.vp.x) * 0.08; warp.vp.y += (ty - warp.vp.y) * 0.08;
    var cx = warp.vp.x, cy = warp.vp.y, RR = Math.hypot(v.w, v.h) * 0.62;
    var n = Math.round(warp.stars.length * (0.4 + 0.6 * k) * (0.7 + 0.3 * space));
    var aMul = (0.75 + 0.2 * space) * k, sky = space < 0.4;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.globalCompositeOperation = space > 0.4 ? 'lighter' : 'source-over';
    // faint core glow at the vanishing point (deep space only)
    if (space > 0.2) {
      var cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, RR * 0.22);
      cg.addColorStop(0, 'rgba(170,210,255,' + (0.16 * k * space).toFixed(3) + ')'); cg.addColorStop(1, 'rgba(170,210,255,0)');
      ctx.fillStyle = cg; ctx.fillRect(cx - RR * 0.22, cy - RR * 0.22, RR * 0.44, RR * 0.44);
    }
    // batched: streaks are bucketed by colour x alpha step x width step and each bucket is ONE path (was 2 strokes
    // per star); the wide soft halo (pass 0) is only drawn under the thicker streaks
    var WB = [1.0, 2.0, 3.4], bk = warpBuckets, nb = 0, i, j;
    for (i = 0; i < n; i++) {
      var s = warp.stars[i], r0 = s.r * RR;
      if (r0 < RR * 0.07) continue;
      var aN = U.smoothstep(0.05, 0.3, s.r);
      if (aMul * aN < 0.01) continue;
      var len = RR * (0.03 + 0.26 * k) * (0.25 + s.r) * s.sp, r1 = r0 + len;
      var ca = Math.cos(s.a), sa = Math.sin(s.a);
      var lw0 = 0.7 + s.w * s.r * 2.4, wb = lw0 < 1.5 ? 0 : lw0 < 2.7 ? 1 : 2, ab = Math.max(1, Math.ceil(aN * 4)) - 1;
      var key = (s.c * 4 + ab) * 3 + wb, B = bk[key];
      if (!B) B = bk[key] = { c: s.c, ab: ab, wb: wb, pts: [], n: 0, used: false };
      if (!B.used) { B.used = true; B.n = 0; bk.list[nb++] = B; }
      B.pts[B.n++] = cx + ca * r0; B.pts[B.n++] = cy + sa * r0; B.pts[B.n++] = cx + ca * r1; B.pts[B.n++] = cy + sa * r1;
    }
    var kw = 0.8 + 0.6 * k;
    for (var pass = 0; pass < 2; pass++) {
      // bright daytime sky: a deep-blue halo under a pale core keeps the streaks readable on white snow-light
      for (j = 0; j < nb; j++) {
        var Bk = bk.list[j], al = aMul * (Bk.ab + 1) / 4, lw = WB[Bk.wb] * kw;
        if (pass === 0) {
          if (Bk.wb === 0 && !sky) continue;
          ctx.strokeStyle = sky ? 'rgb(28,70,160)' : 'rgb(' + WARP_COLS[Bk.c] + ')'; ctx.globalAlpha = al * (sky ? 0.3 : 0.22); ctx.lineWidth = lw * (sky ? 3 : 4.2);
        } else { ctx.strokeStyle = 'rgb(' + (sky ? WARP_COLS[1 + Bk.c % 2] : WARP_COLS[Bk.c]) + ')'; ctx.globalAlpha = Math.min(1, al); ctx.lineWidth = lw; }
        ctx.beginPath();
        for (i = 0; i < Bk.n; i += 4) { ctx.moveTo(Bk.pts[i], Bk.pts[i + 1]); ctx.lineTo(Bk.pts[i + 2], Bk.pts[i + 3]); }
        ctx.stroke();
      }
    }
    for (j = 0; j < nb; j++) bk.list[j].used = false;
    ctx.restore();
  }
  function drawRedAlert(ctx, v) {
    if (warp.redT <= 0) return;
    var pulse = calm ? 0.3 : 0.5 + 0.5 * Math.sin(realT * TAU * 2.2), fade = Math.min(1, warp.redT / 0.5);
    var a = (0.18 + 0.32 * pulse) * fade;
    var g = ctx.createRadialGradient(v.w / 2, v.h / 2, Math.min(v.w, v.h) * 0.35, v.w / 2, v.h / 2, Math.hypot(v.w, v.h) * 0.6);
    g.addColorStop(0, 'rgba(255,30,40,0)'); g.addColorStop(1, 'rgba(255,30,40,' + a.toFixed(3) + ')');
    ctx.fillStyle = g; ctx.fillRect(0, 0, v.w, v.h);
    ctx.globalAlpha = a; ctx.fillStyle = '#ff2a36';
    ctx.fillRect(0, 0, v.w, 5); ctx.fillRect(0, v.h - 5, v.w, 5);
    ctx.globalAlpha = 1;
  }

  /* ------------------------------------------------------------ Falker mishap banner (Falkbuilt crew humour) */
  // The banner is driven by the 'falkedUp' {reason} event (internal name kept for compatibility). Game/object code
  // may emit it; for the classic mishaps (crash / zap / freeze / missed jump) FX emits it itself one step
  // later unless someone already did. Lines rotate (family-friendly); a missed jump gets its own big
  // FALK OFF THE ROOF! main banner instead, so it shows no mishap sub banner.
  FX.MISHAP_LINES = ['OOPS, FALKER!', 'FALK-TASTROPHE!', 'BACK TO THE DRAWING BOARD!', 'FALKER DOWN!'];
  var mishapIx = (Math.random() * FX.MISHAP_LINES.length) | 0;
  var falk = { pending: null, seen: -1e9, last: -99 };
  function nowMs() { return window.performance && performance.now ? performance.now() : Date.now(); }
  function queueFalked(reason) { if (nowMs() - falk.seen > 400) falk.pending = reason; }
  function flushFalked() {
    if (!falk.pending) return;
    var r = falk.pending; falk.pending = null;
    if (nowMs() - falk.seen > 400) E.emit('falkedUp', { reason: r });
  }
  function showFalked(reason) {
    if (reason === 'missedJump') return; // FALK OFF THE ROOF! already says it
    var big = reason === 'splat' || reason === 'kaboom' || reason === 'mud';
    if (realT - falk.last < (big ? 0.6 : 4)) return; // one per mishap, never a stream of them
    falk.last = realT;
    var line = FX.MISHAP_LINES[mishapIx++ % FX.MISHAP_LINES.length];
    FX.banner(line, { slot: 'sub', tape: true, color: '#ffd60a', stroke: '#101116', size: big ? 46 : 44, style: 'slam', dur: big ? 2.3 : 1.7, delay: big ? 0.55 : 0.28, tilt: -0.04 });
  }

  /* ------------------------------------------------------------ lightning */
  function jag(x0, y0, x1, y1, disp, out, depth) {
    if (depth <= 0) { out.push([x1, y1]); return; }
    var mx = (x0 + x1) / 2 + R(-disp, disp), my = (y0 + y1) / 2 + R(-disp, disp) * 0.6;
    jag(x0, y0, mx, my, disp / 2, out, depth - 1);
    jag(mx, my, x1, y1, disp / 2, out, depth - 1);
  }
  function buildBolt(bo) {
    var main = [[bo.x0, bo.y0]];
    var len = Math.hypot(bo.x1 - bo.x0, bo.y1 - bo.y0);
    jag(bo.x0, bo.y0, bo.x1, bo.y1, len * 0.22, main, 5);
    bo.paths = [main];
    for (var b = 0; b < 3; b++) {
      var si = 4 + ((Math.random() * (main.length - 10)) | 0), s = main[Math.min(main.length - 1, si)];
      var ang = Math.atan2(bo.y1 - bo.y0, bo.x1 - bo.x0) + R(-0.9, 0.9), bl = len * R(0.15, 0.35);
      var br = [[s[0], s[1]]];
      jag(s[0], s[1], s[0] + Math.cos(ang) * bl, s[1] + Math.sin(ang) * bl, bl * 0.25, br, 3);
      bo.paths.push(br);
    }
  }
  function bolt(x0, y0, x1, y1) {
    var bo = { x0: x0, y0: y0, x1: x1, y1: y1, t: 0.42, max: 0.42, re: false };
    buildBolt(bo);
    bolts.push(bo);
  }
  function strokePaths(ctx, v, paths, lw) {
    for (var p = 0; p < paths.length; p++) {
      var pts = paths[p];
      ctx.lineWidth = lw * (p === 0 ? 1 : 0.55);
      ctx.beginPath();
      for (var j = 0; j < pts.length; j++) { var q = pts[j]; if (j === 0) ctx.moveTo(v.sx(q[0]), v.sy(q[1])); else ctx.lineTo(v.sx(q[0]), v.sy(q[1])); }
      ctx.stroke();
    }
  }

  /* ------------------------------------------------------------ world drawing */
  function drawTrail(ctx, v) {
    var w = v.world, p = w && w.player;
    if (!p || trail.length < 3 || v.state !== 'flight') return;
    var speed = Math.hypot(p.vx, p.vy);
    var col, wd, a, add = false;
    if (p.meteor) { col = '#ff9a3c'; wd = 70; a = 0.55; add = true; }
    else if (p.wings > 0) { col = '#ffe8a3'; wd = 26; a = 0.55; add = true; }
    else if (p.frozen > 0 || p.cold > 0.4) { col = '#c8ecff'; wd = 22; a = 0.5; }
    else if (p.tow && p.tow.kind === 'ufo') { col = '#a8ffc4'; wd = 24; a = 0.5; add = true; }
    else { col = '#ffffff'; wd = 16; a = 0.42 * U.smoothstep(900, 2400, speed); }
    if (a < 0.02) return;
    ctx.save();
    if (add) ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = col; ctx.lineCap = 'round';
    var n = trail.length, hx = v.player.x, hy = v.player.y;
    var px0 = v.sx(trail[0].x), py0 = v.sy(trail[0].y);
    for (var i = 1; i <= n; i++) {
      var q = i === n ? { x: hx, y: hy } : trail[i];
      var px1 = v.sx(q.x), py1 = v.sy(q.y), k = i / n;
      ctx.globalAlpha = a * k * k;
      ctx.lineWidth = Math.max(1, wd * k * v.z);
      ctx.beginPath(); ctx.moveTo(px0, py0); ctx.lineTo(px1, py1); ctx.stroke();
      px0 = px1; py0 = py1;
    }
    ctx.restore();
  }

  // out of air (p.blackout): the dog dozes off. Z letters float up off its helmet (screen space, following the
  // dog so space speeds don't leave them behind) and a slow, breathing night-blue vignette dims the screen edges.
  var zzz = { list: [], cd: 0, n: 0, k: 0 };
  function stepZzz(dt, p, st) {
    var asleep = !!(p && p.blackout && !p.crashed && !p.meteor && st === 'flight');
    zzz.k = clamp(zzz.k + (asleep ? dt / 0.8 : -dt / 0.5), 0, 1);
    if (asleep) {
      zzz.cd -= dt;
      if (zzz.cd <= 0) { zzz.cd = 0.75; zzz.list.push({ t: 0, dur: 2.4, big: 0.75 + (zzz.n % 3) * 0.22, ph: Math.random() * TAU, ch: zzz.n % 3 === 2 ? 'Z' : 'z' }); zzz.n++; }
    } else zzz.cd = 0.2;
    for (var i = zzz.list.length - 1; i >= 0; i--) { zzz.list[i].t += dt; if (zzz.list[i].t > zzz.list[i].dur) zzz.list.splice(i, 1); }
  }
  function drawZzz(ctx, v, x, y) {
    if (!zzz.list.length) return;
    var hk = (DL.Dogs && DL.Dogs.heroScale ? DL.Dogs.heroScale(v) : 1) * v.z, s0 = clamp(hk * 1.3, 1, 1.8);
    ctx.save();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    for (var i = 0; i < zzz.list.length; i++) {
      var q = zzz.list[i], k = q.t / q.dur;
      var a = Math.min(1, q.t / 0.25) * (k > 0.7 ? (1 - k) / 0.3 : 1);
      var zx = x + (30 + q.t * 40 + Math.sin(q.t * 2.6 + q.ph) * 12) * s0, zy = y - (50 + q.t * 55) * s0;
      var size = (20 + 26 * k) * q.big * s0;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.translate(zx, zy); ctx.rotate(-0.25 + Math.sin(q.t * 2 + q.ph) * 0.18);
      ctx.font = '900 ' + Math.round(size) + 'px ' + FONT;
      ctx.lineWidth = Math.max(2, size * 0.16); ctx.strokeStyle = '#1b2350'; ctx.strokeText(q.ch, 0, 0);
      ctx.fillStyle = '#e7ecff'; ctx.fillText(q.ch, 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }
  // heat / meteor glow BEHIND the dog (back layer)
  function drawHeatGlow(ctx, v) {
    var w = v.world, p = w && w.player, st = v.state;
    if (!p || !v.player || !(st === 'flight' || st === 'end') || p.crashed || !(p.meteor || (p.heat > 0.15 && !(p.frozen > 0)))) return;
    var hk = p.meteor ? 1 : p.heat, z = v.z * (DL.Dogs && DL.Dogs.heroScale ? DL.Dogs.heroScale(v) : 1);
    var x = v.sx(v.player.x), y = v.sy(v.player.y), gs = (p.meteor ? 300 : 170 * hk) * z * (0.85 + Math.random() * 0.15);
    ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.6 * hk;
    ctx.drawImage(glowSpr('#ff8a2a'), x - gs / 2, y - gs / 2, gs, gs);
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  }
  function drawPlayerFx(ctx, v) {
    var w = v.world, p = w && w.player;
    if (!p) return;
    var x = v.sx(v.player.x), y = v.sy(v.player.y), z = v.z;
    var st = v.state;
    drawZzz(ctx, v, x, y);
    if ((st === 'flight' || st === 'end') && p.meteor && !p.crashed) {
      // bow shock in front of the fireball (normal blend: an additive glow over the dog used to bleach it white;
      // the heat glow is drawn behind the dog now, drawHeatGlow)
      var ang = Math.atan2(-p.vy, p.vx);
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255,120,40,0.55)'; ctx.lineWidth = 22 * z;
      ctx.beginPath(); ctx.arc(x - Math.cos(ang) * 30 * z, y - Math.sin(ang) * 30 * z, 92 * z, ang - 0.9, ang + 0.9); ctx.stroke();
      ctx.strokeStyle = '#ffd66b'; ctx.lineWidth = 8 * z;
      ctx.beginPath(); ctx.arc(x - Math.cos(ang) * 20 * z, y - Math.sin(ang) * 20 * z, 78 * z, ang - 1.05, ang + 1.05); ctx.stroke();
    }
    if (p.stun > 0 && st === 'flight') {
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (var a = 0; a < 3; a++) {
        var a0 = R(0, TAU), r0 = R(40, 75) * z, pts = [];
        for (var j = 0; j < 6; j++) { var an = a0 + j * 0.35; pts.push([x + Math.cos(an) * (r0 + R(-14, 14) * z), y + Math.sin(an) * (r0 + R(-14, 14) * z)]); }
        for (var pass = 0; pass < 2; pass++) {
          ctx.strokeStyle = pass ? '#ffffff' : 'rgba(255,240,120,0.5)'; ctx.lineWidth = (pass ? 2 : 8) * Math.max(0.6, z);
          ctx.globalAlpha = Math.min(1, p.stun * 2.5);
          ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (j = 1; j < pts.length; j++) ctx.lineTo(pts[j][0], pts[j][1]); ctx.stroke();
        }
      }
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    }
    if (st === 'ramp' && w.ramp && w.ramp.cue && !w.ramp.jumped && !w.ramp.early) {
      var ttl = w.ramp.ttl, perfect = ttl < CFG.JUMP_PERFECT_TIME * 1.6;
      var k = clamp(1 - ttl / CFG.JUMP_CUE_TIME, 0, 1);
      var pr = (cueRing * 2.2) % 1;
      ctx.strokeStyle = perfect ? '#ffd60a' : '#ffffff';
      ctx.globalAlpha = (1 - pr) * (0.5 + k * 0.5);
      ctx.lineWidth = (perfect ? 7 : 4) * Math.max(0.7, z);
      ctx.beginPath(); ctx.arc(x, y, (60 + pr * 110) * z, 0, TAU); ctx.stroke();
      ctx.globalAlpha = 0.25 + 0.5 * k;
      ctx.lineWidth = 3 * Math.max(0.7, z);
      ctx.beginPath(); ctx.arc(x, y, lerp(170, 64, k) * z, 0, TAU); ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  FX.draw = function (ctx, v, layer) {
    initSprites();
    if (layer === 'back') {
      if (scorches.length) drawScorches(ctx, v);
      drawSnow(ctx, v, flakesFar, 'far');
      drawTrail(ctx, v);
      drawHeatGlow(ctx, v);
    }
    drawParts(ctx, v, parts, layer, false);
    if (layer !== 'front') return;
    drawPlayerFx(ctx, v);
    // lightning
    if (bolts.length) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (var i = 0; i < bolts.length; i++) {
        var bo = bolts[i], fa = clamp(bo.t / bo.max * 1.6, 0, 1) * (Math.random() < 0.25 ? 0.45 : 1);
        ctx.globalAlpha = fa * 0.35; ctx.strokeStyle = '#ffe680'; strokePaths(ctx, v, bo.paths, Math.max(6, 26 * v.z));
        ctx.globalAlpha = fa * 0.8; ctx.strokeStyle = '#fff6c4'; strokePaths(ctx, v, bo.paths, Math.max(2.5, 9 * v.z));
        ctx.globalAlpha = fa; ctx.strokeStyle = '#ffffff'; strokePaths(ctx, v, bo.paths, Math.max(1.2, 3 * v.z));
      }
      ctx.restore();
    }
    // popups
    if (popups.length) {
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
      baseM(ctx);
      var zs = clamp(v.z * 1.4, 0.7 * screenK(v, 0.6, 1), 1.3); // floor follows the screen size (phones)
      var zones = DL.UI && DL.UI.hudZones ? DL.UI.hudZones(v.state) : null;
      for (i = 0; i < popups.length; i++) {
        var pu = popups[i], pk = pu.t / pu.dur;
        var sc = pk < 0.18 ? backOut(pk / 0.18, 3) : 1 + Math.sin(pu.t * 9) * 0.02;
        if (pu.bump > 0) sc *= 1 + 0.22 * Math.sin(pu.bump * Math.PI);
        var a = (pk > 0.7 ? 1 - (pk - 0.7) / 0.3 : 1) * (pu.kill ? Math.max(0, pu.kill) : 1);
        var size = Math.round(pu.size * zs);
        ctx.font = '900 ' + size + 'px ' + FONT;
        // keep the whole label inside the SAFE screen margin (shrink if it can't fit) and out of the banners
        var hwp = (ctx.measureText(pu.text).width + Math.max(4, size * 0.2)) / 2, hhp = size * 0.62;
        var fitS = Math.min(1, (v.w - 2 * SAFE) / (2 * hwp * 1.1)), smax = Math.max(sc, 1.1) * fitS;
        sc *= fitS;
        if (pu.follow && pu.follow.trail && v.player && v.world) {
          // behind/above the velocity vector at a fixed screen offset, so the label never sits on the dog or
          // where it is about to fly (eased, so a turn swings it round instead of snapping)
          var pw = v.world.player, psp = Math.hypot(pw.vx, pw.vy) || 1, ux = pw.vx / psp, uy = pw.vy / psp;
          var nx = -uy, ny = ux; if (ny < 0) { nx = -nx; ny = -ny; }
          var dR = 75 * v.z * (DL.Dogs && DL.Dogs.heroScale ? DL.Dogs.heroScale(v) : 1) + 45;
          var tdx = (-ux * 0.9 + nx * 1.25) * dR / v.z, tdy = (-uy * 0.9 + ny * 1.25) * dR / v.z;
          if (pu._fdx == null) { pu._fdx = tdx; pu._fdy = tdy; }
          var fe = Math.min(1, frameDtB * 6); pu._fdx += (tdx - pu._fdx) * fe; pu._fdy += (tdy - pu._fdy) * fe;
          pu.x = pu.tx = v.player.x + pu._fdx; pu.y = pu.ty = v.player.y + pu._fdy;
        } else if (pu.follow && v.player) { pu.x = pu.tx = v.player.x + pu.follow.dx; pu.y = pu.ty = v.player.y + pu.follow.dy; }
        var sxp = v.sx(pu.x), syp = v.sy(pu.y + pu.rise) - (pu.follow && pu.follow.trail ? 0 : 50 * zs);
        sxp = clamp(sxp, SAFE + hwp * smax, v.w - SAFE - hwp * smax);
        var yMin = SAFE + hhp * smax, yMax = v.h - Math.max(SAFE, v.h > v.w ? 200 : 110) - hhp * smax; // bottom HUD band
        // HUD keep-out zones (stats / distance / best panels, stamina bar, buttons): nudge below a top panel or
        // above a bottom one (offset eased so it never teleports); anything still under a panel fades out
        syp = clamp(syp, yMin, yMax);
        var baseY = syp, hwz = hwp * smax + 6, hhz = hhp * smax + 6;
        var baseX = sxp;
        if (zones) for (var zi = 0; zi < 2; zi++) for (var zj = 0; zj < zones.length; zj++) {
          var zr = zones[zj];
          if (sxp + hwz < zr.x0 || sxp - hwz > zr.x1 || syp + hhz < zr.y0 || syp - hhz > zr.y1) continue;
          if (zr.tag === 'side') sxp = zr.x0 + zr.x1 > v.w ? zr.x0 - hwz : zr.x1 + hwz; // tall altitude meter: step aside
          else syp = zr.y0 + zr.y1 < v.h ? zr.y1 + hhz : zr.y0 - hhz;
        }
        sxp = clamp(sxp, SAFE + hwp * smax, v.w - SAFE - hwp * smax);
        var offX = sxp - baseX;
        pu._offx = pu._offx == null ? offX : pu._offx + (offX - pu._offx) * Math.min(1, frameDtB * 16);
        sxp = clamp(baseX + pu._offx, SAFE + hwp * smax, v.w - SAFE - hwp * smax);
        var preBX = sxp;
        for (var bi = 0; bi < bannerRects.length; bi++) { // ... and out of the banners
          var br = bannerRects[bi];
          if (br.fading || sxp + hwp * smax < br.x0 || sxp - hwp * smax > br.x1) continue;
          if (!(syp + hhp * smax > br.y0 && syp - hhp * smax < br.y1)) continue;
          // a popup trailing the dog steps back past the banner's end (below it would land on the dog)
          if (pu.follow && pu.follow.trail && br.x0 - hwp * smax - 6 >= SAFE + hwp * smax) sxp = br.x0 - hwp * smax - 6;
          else syp = br.y1 + hhp * smax + 6;
        }
        var offB = sxp - preBX; // eased like the vertical offset below
        pu._offb = pu._offb == null ? offB : pu._offb + (offB - pu._offb) * Math.min(1, frameDtB * 16);
        sxp = preBX + pu._offb;
        syp = clamp(syp, yMin, yMax);
        var offT = syp - baseY;
        pu._off = pu._off == null ? offT : pu._off + (offT - pu._off) * Math.min(1, frameDtB * 16);
        syp = clamp(baseY + pu._off, yMin, yMax);
        if (zones) for (zj = 0; zj < zones.length; zj++) {
          zr = zones[zj];
          if (!(sxp + hwz - 6 < zr.x0 || sxp - hwz + 6 > zr.x1 || syp + hhz - 6 < zr.y0 || syp - hhz + 6 > zr.y1)) { a *= 0.25; break; }
        }
        pu._sx = sxp; pu._sy = syp; pu._hw = hwp * smax; pu._hh = hhp * smax; pu._a = a;
        ctx.globalAlpha = Math.max(0, a);
        setRT(ctx, sxp, syp, pu.rot * (1 - Math.min(1, pk * 3)) + pu.rot * 0.3, sc, sc);
        ctx.lineWidth = Math.max(4, size * 0.2); ctx.strokeStyle = 'rgba(14,22,48,0.9)';
        ctx.strokeText(pu.text, 0, size * 0.06); ctx.strokeText(pu.text, 0, 0);
        ctx.fillStyle = pu.color; ctx.fillText(pu.text, 0, 0);
      }
      resetM(ctx);
      ctx.globalAlpha = 1;
    }
  };

  /* ------------------------------------------------------------ ambient snow (screen-space, depth layered) */
  function makeFlakes(arr, n, near) {
    var S = DL.screen;
    arr.length = 0;
    for (var i = 0; i < n; i++) arr.push({ x: R(0, S.w), y: R(0, S.h), d: near ? R(0.9, 1.4) : R(0.25, 0.6), s: near ? R(2.6, 5) : R(1, 2.2), ph: R(0, TAU), mx: 0, my: 0 });
  }
  // Flakes move by the real per-frame camera delta (parallax stays exact), but their look (dot vs streak, streak
  // length, alpha) comes from a smoothed camera velocity in px/s, measured over a nominal 60 fps frame. It used to
  // use the raw per-frame motion: every dropped frame (33 ms) doubled every streak for one frame and flakes
  // snapped between a soft dot and a hard streak at a fixed threshold -> visible flicker, worse on slow machines.
  var snowCamDx = 0, snowCamDy = 0, snowK = 1, snowDt = 0, snowTs = 1, snowVx = 0, snowVy = 0;
  var SNOW_M = 110;                 // wrap margin (px): a flake wraps only once it and its streak are off screen
  var STREAK_MAX = 90;              // px, longest streak
  function updateSnowFrame(v) {
    var areaK = clamp(v.w * v.h / (1280 * 720), 0.45, 1.6);
    var nf = Math.round(46 * areaK), nn = Math.round(14 * areaK);
    if (flakesFar.length !== nf) makeFlakes(flakesFar, nf, false);
    if (flakesNear.length !== nn) makeFlakes(flakesNear, nn, true);
    snowCamDx = 0; snowCamDy = 0;
    if (lastCam) { snowCamDx = (v.x - lastCam.x) * v.z; snowCamDy = (v.y - lastCam.y) * v.z; }
    if (!lastCam) lastCam = {};
    lastCam.x = v.x; lastCam.y = v.y;
    var cut = Math.abs(snowCamDx) > v.w * 0.4 || Math.abs(snowCamDy) > v.h * 0.4; // camera cut / snap
    if (cut) { snowCamDx = 0; snowCamDy = 0; }
    snowK = 1 - U.smoothstep(CFG.CLOUD_Y * 0.85, CFG.CLOUD_Y * 1.35, v.y);
    snowTs = FX.timeScale() * (DL.Game && DL.Game.cueSlow ? DL.Game.cueSlow : 1);
    snowDt = frameDt * snowTs;
    if (cut) { snowVx = 0; snowVy = 0; }
    else if (frameDt > 0) {
      var k = 1 - Math.exp(-frameDt / 0.12);
      snowVx += (snowCamDx / frameDt - snowVx) * k; snowVy += (snowCamDy / frameDt - snowVy) * k;
    }
    frameDt = 0;
  }
  function stepFlakes(arr, v) {
    var W2 = v.w + SNOW_M * 2, H2 = v.h + SNOW_M * 2;
    for (var i = 0; i < arr.length; i++) {
      var f = arr[i];
      var wob = (Math.sin(realT * 1.1 + f.ph) * 22 - 18) * f.d, fall = 70 * f.d;
      f.x += -snowCamDx * f.d + wob * snowDt;
      f.y += snowCamDy * f.d + fall * snowDt;
      f.x = ((f.x + SNOW_M) % W2 + W2) % W2 - SNOW_M;
      f.y = ((f.y + SNOW_M) % H2 + H2) % H2 - SNOW_M;
      // smoothed screen velocity, as px per nominal 60 fps frame (drives the look only)
      f.mx = (-snowVx * f.d + wob * snowTs) / 60;
      f.my = (snowVy * f.d + fall * snowTs) / 60;
    }
  }
  function drawSnow(ctx, v, arr, which) {
    if (which === 'far') { updateSnowFrame(v); stepFlakes(flakesFar, v); stepFlakes(flakesNear, v); }
    if (snowK < 0.02) return;
    ctx.save();
    ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
    ctx.strokeStyle = '#ffffff'; ctx.lineCap = ctx.isGL ? 'butt' : 'round';
    var baseA = which === 'far' ? 0.55 : 0.85, sstep = DL.Render && DL.Render.low ? 2 : 1; // low tier: half the flakes
    for (var i = 0; i < arr.length; i += sstep) {
      var f = arr[i], m = Math.abs(f.mx) + Math.abs(f.my);
      var ws = U.smoothstep(2.5, 5, m);          // dot -> streak crossfade (no hard switch)
      if (ws < 0.999) {
        ctx.globalAlpha = snowK * baseA * (1 - ws);
        ctx.drawImage(SPR.snow, f.x - f.s, f.y - f.s, f.s * 2, f.s * 2);
      }
      if (ws > 0.001) {
        var lx = f.mx * 1.6, ly = f.my * 1.6, L = Math.hypot(lx, ly);
        if (L > STREAK_MAX) { lx *= STREAK_MAX / L; ly *= STREAK_MAX / L; }
        ctx.globalAlpha = snowK * baseA * ws * clamp(6 / m, 0.35, 1);
        ctx.lineWidth = f.s * 0.9;
        ctx.beginPath(); ctx.moveTo(f.x, f.y); ctx.lineTo(f.x - lx, f.y - ly); ctx.stroke();
      }
    }
    ctx.restore();
  }

  /* ------------------------------------------------------------ screen overlays */
  var frostC = null, frostKey = '', vignC = null, vignKey = '';
  function buildFrost(w, h) {
    var c = cv(w, h), x = c.getContext('2d');
    var g = x.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.28, w / 2, h / 2, Math.hypot(w, h) * 0.56);
    g.addColorStop(0, 'rgba(215,238,255,0)'); g.addColorStop(0.55, 'rgba(205,232,255,0.22)'); g.addColorStop(1, 'rgba(238,250,255,0.9)');
    x.fillStyle = g; x.fillRect(0, 0, w, h);
    x.lineCap = 'round';
    var unit = Math.min(w, h) / 700 + 0.35;
    function branch(px, py, ang, len, depth, lw) {
      var ex = px + Math.cos(ang) * len, ey = py + Math.sin(ang) * len;
      x.lineWidth = lw; x.beginPath(); x.moveTo(px, py); x.lineTo(ex, ey); x.stroke();
      if (depth <= 0) return;
      for (var k = 1; k <= 2; k++) {
        var t = k / 3, bx = lerp(px, ex, t), by = lerp(py, ey, t), sl = len * 0.42 * (1 - t * 0.4);
        branch(bx, by, ang + 1.0, sl, depth - 1, lw * 0.62);
        branch(bx, by, ang - 1.0, sl, depth - 1, lw * 0.62);
      }
      branch(ex, ey, ang + R(-0.3, 0.3), len * 0.5, depth - 1, lw * 0.7);
    }
    var n = Math.round((w + h) / 22);
    for (var i = 0; i < n; i++) {
      var side = (Math.random() * 4) | 0, px, py;
      if (side === 0) { px = R(0, w); py = R(-10, 10); } else if (side === 1) { px = R(0, w); py = h + R(-10, 10); }
      else if (side === 2) { px = R(-10, 10); py = R(0, h); } else { px = w + R(-10, 10); py = R(0, h); }
      var ang = Math.atan2(h / 2 - py, w / 2 - px) + R(-0.7, 0.7);
      x.strokeStyle = 'rgba(255,255,255,' + R(0.3, 0.6) + ')';
      branch(px, py, ang, R(40, 115) * unit, 2, R(1.4, 2.4));
    }
    for (i = 0; i < 160; i++) {
      var sx = R(0, w), sy = R(0, h), dc = Math.hypot(sx - w / 2, sy - h / 2) / Math.hypot(w / 2, h / 2);
      if (dc < 0.55) continue;
      x.fillStyle = 'rgba(255,255,255,' + R(0.4, 0.9) + ')'; x.beginPath(); x.arc(sx, sy, R(0.8, 2.2), 0, TAU); x.fill();
    }
    return c;
  }
  var heatC = null, heatKey = '';
  function buildHeatVignette(w, h) {
    var c = cv(w / 2, h / 2), x = c.getContext('2d');
    var g = x.createRadialGradient(w / 4, h / 4, Math.min(w, h) * 0.14, w / 4, h / 4, Math.hypot(w, h) * 0.28);
    g.addColorStop(0, 'rgba(120,24,4,0)'); g.addColorStop(0.55, 'rgba(140,30,6,0.28)'); g.addColorStop(1, 'rgba(48,6,2,0.82)');
    x.fillStyle = g; x.fillRect(0, 0, w / 2, h / 2);
    return c;
  }
  function buildVignette(w, h) {
    var c = cv(w / 2, h / 2), x = c.getContext('2d');
    var g = x.createRadialGradient(w / 4, h / 4, Math.min(w, h) * 0.16, w / 4, h / 4, Math.hypot(w, h) * 0.3);
    g.addColorStop(0, 'rgba(5,10,30,0)'); g.addColorStop(1, 'rgba(5,10,30,0.85)');
    x.fillStyle = g; x.fillRect(0, 0, w / 2, h / 2);
    return c;
  }

  function drawSpeedLines(ctx, v, p) {
    var speed = Math.hypot(p.vx, p.vy);
    var I = U.smoothstep(2000, 4300, speed);
    if (p.boost) I += 0.55;
    if (p.tow) I += 0.6;
    if (p.meteor) I += 0.5;
    I = Math.min(1, I);
    if (I < 0.02) return;
    if (!speedSlots.length) for (var s = 0; s < 34; s++) speedSlots.push({ off: R(-1, 1), ph: R(0, 1), sp: R(0.9, 1.7), len: R(0.25, 0.6), w: R(1, 3) });
    var dx = p.vx / (speed || 1), dy = -p.vy / (speed || 1);
    if (speed < 50) { dx = 1; dy = 0; }
    var nx = -dy, ny = dx, Hd = Math.hypot(v.w, v.h) / 2, cx = v.w / 2, cy = v.h / 2;
    var col = p.meteor ? '255,200,140' : (p.tow && p.tow.kind === 'ufo') ? '190,255,210' : p.boost ? '255,236,190' : '255,255,255';
    ctx.lineCap = 'round';
    for (var i = 0; i < speedSlots.length; i++) {
      var L = speedSlots[i];
      var along = Hd - (((L.ph + v.t * L.sp * 1.6) % 1) * 2 * Hd);
      var ox = cx + nx * L.off * Hd + dx * along, oy = cy + ny * L.off * Hd + dy * along;
      var ln = L.len * Hd * (0.5 + I * 0.8);
      var ef = U.smoothstep(0.22, 0.6, Math.abs(L.off));
      if (ef <= 0) continue;
      ctx.globalAlpha = 0.45 * I * ef;
      ctx.strokeStyle = 'rgba(' + col + ',1)'; ctx.lineWidth = L.w;
      ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox - dx * ln, oy - dy * ln); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  FX.drawScreen = function (ctx, v) {
    initSprites();
    var w = v.world, p = w && w.player, st = v.state, i;
    baseM(ctx);
    if (p && st === 'flight') { drawSpeedLines(ctx, v, p); drawWarp(ctx, v, p); }

    // jump-cue focus vignette
    var vk = 0;
    if (st === 'ramp' && w.ramp && w.ramp.cue && !w.ramp.jumped && !w.ramp.early) vk = 0.55 * clamp(1 - w.ramp.ttl / CFG.JUMP_CUE_TIME, 0.3, 1);
    if (p && p.meteor) vk = Math.max(vk, 0.3);
    if (bars > 0.02) vk = Math.max(vk, 0.5 * bars);
    if (vk > 0.01) {
      var key = v.w + 'x' + v.h;
      if (vignKey !== key) { vignC = buildVignette(v.w, v.h); vignKey = key; }
      ctx.globalAlpha = vk; ctx.drawImage(vignC, 0, 0, v.w, v.h); ctx.globalAlpha = 1;
    }

    if (zzz.k > 0.01) {
      // asleep: slow breathing night-blue vignette
      var br = zzz.k * (0.8 + 0.2 * Math.sin(realT * 2.4));
      var g3 = ctx.createRadialGradient(v.w / 2, v.h / 2, Math.min(v.w, v.h) * 0.3, v.w / 2, v.h / 2, Math.max(v.w, v.h) * 0.75);
      g3.addColorStop(0, 'rgba(20,24,70,0)'); g3.addColorStop(0.65, 'rgba(24,26,80,' + (0.25 * br).toFixed(3) + ')'); g3.addColorStop(1, 'rgba(10,10,40,' + (0.6 * br).toFixed(3) + ')');
      ctx.fillStyle = g3; ctx.fillRect(0, 0, v.w, v.h);
    }
    if (p) {
      // heat / meteor vignette (never together with frost: frozen hides heat, heat > 0.3 hides frost)
      if (p.meteor || (p.heat > 0.08 && !(p.frozen > 0))) {
        // heat-graded screen: the whole frame darkens + reddens with the heat (a solid wash) and a cached dark
        // ember vignette closes in, so the fireball is the brightest thing on screen (no per-frame gradient)
        var h = p.meteor ? 1 : p.heat, pulse = 0.88 + 0.12 * Math.sin(realT * (p.meteor ? 14 : 8));
        ctx.fillStyle = 'rgba(70,14,4,' + (0.2 * h).toFixed(3) + ')'; ctx.fillRect(0, 0, v.w, v.h);
        var hk = v.w + 'x' + v.h;
        if (heatKey !== hk) { heatC = buildHeatVignette(v.w, v.h); heatKey = hk; }
        ctx.globalAlpha = Math.min(1, h * pulse); ctx.drawImage(heatC, 0, 0, v.w, v.h); ctx.globalAlpha = 1;
        if (p.meteor && st === 'flight' && Math.random() < 0.7) spart('streak', R(0, v.w), v.h + 10, R(-80, 80), -R(300, 700), R(0.6, 1.2), R(2, 4), 1, { col: pick(['#ffd166', '#ff9f1c', '#ff6b35']), add: true, drag: 0.3, len: 0.03 });
      }
      // frost
      var cold = p.meteor ? 0 : p.frozen > 0 ? 1 : (p.cold || 0) * (1 - U.smoothstep(0.2, 0.3, p.heat || 0));
      if (cold > 0.04 && (st === 'flight' || st === 'end')) {
        var fk = v.w + 'x' + v.h;
        if (frostKey !== fk) { frostC = buildFrost(Math.round(v.w), Math.round(v.h)); frostKey = fk; }
        var sc = 1 + (1 - cold) * 0.28;
        ctx.globalAlpha = Math.min(1, cold * 1.15);
        ctx.drawImage(frostC, v.w / 2 - v.w * sc / 2, v.h / 2 - v.h * sc / 2, v.w * sc, v.h * sc);
        ctx.globalAlpha = 1;
        if (p.frozen > 0) {
          ctx.fillStyle = 'rgba(170,215,255,0.14)'; ctx.fillRect(0, 0, v.w, v.h);
          // cracks from struggling
          ctx.lineCap = 'round'; ctx.lineJoin = 'round';
          for (i = 0; i < cracks.length; i++) {
            var cr = cracks[i];
            for (var pass = 0; pass < 2; pass++) {
              ctx.strokeStyle = pass ? 'rgba(255,255,255,0.95)' : 'rgba(40,80,130,0.35)';
              ctx.lineWidth = pass ? 1.6 : 4;
              ctx.beginPath();
              for (var j = 0; j < cr.length; j++) { var q = cr[j]; if (j === 0) ctx.moveTo(q[0] * v.w, q[1] * v.h); else ctx.lineTo(q[0] * v.w, q[1] * v.h); }
              ctx.stroke();
            }
          }
        }
      }
    }
    // slush splats on the lens
    for (i = 0; i < lens.length; i++) {
      var l = lens[i], lp = clamp(l.t / 0.12, 0, 1), la = l.t > l.dur - 0.8 ? (l.dur - l.t) / 0.8 : 1;
      var ls = l.s * backOut(lp, 2) * Math.min(v.w, v.h) / 720;
      ctx.globalAlpha = Math.max(0, la);
      setRT(ctx, l.x * v.w, l.y * v.h, l.rot, ls / 160, ls / 160 * (1 + U.smoothstep(0.4, 2.5, l.t) * 0.25));
      ctx.drawImage(SPR.blobs[l.k], -80, -80);
      resetM(ctx);
    }
    ctx.globalAlpha = 1;
    // near snow (in front of everything)
    drawSnow(ctx, v, flakesNear, 'near');
    // cinematic letterbox during heavy slow-mo
    if (bars > 0.01) {
      var bh = bars * v.h * 0.075;
      ctx.fillStyle = '#05070d';
      ctx.fillRect(0, 0, v.w, bh); ctx.fillRect(0, v.h - bh, v.w, bh);
    }
    drawRedAlert(ctx, v);
    if (impact) drawImpactFrame(ctx, v);
    // flash
    if (flashA > 0.01) { ctx.globalAlpha = Math.min(1, flashA); ctx.fillStyle = flashC; ctx.fillRect(0, 0, v.w, v.h); ctx.globalAlpha = 1; }
    // banners
    layoutBanners(v);
    for (i = 0; i < banners.length; i++) {
      try { drawBanner(ctx, v, banners[i]); } catch (e) { banners.splice(i, 1); i--; resetM(ctx); throw e; }
    }
    // screen-space particles (fireworks, embers, shards)
    drawParts(ctx, v, sparts, null, true);
    if (gflies.length) drawGiftFlies(ctx, v);
    // toast
    if (toastO) {
      var ta = toastO.t < 0.15 ? toastO.t / 0.15 : toastO.t > 1.2 ? (1.6 - toastO.t) / 0.4 : 1;
      ctx.globalAlpha = Math.max(0, ta);
      ctx.font = '800 16px ' + FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      var tw = ctx.measureText(toastO.text).width;
      ctx.fillStyle = 'rgba(15,25,50,0.82)';
      var tx = v.w / 2, ty = (v.h > v.w ? 150 : HUD_TOP) + 22;
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(tx - tw / 2 - 16, ty - 16, tw + 32, 32, 10); else ctx.rect(tx - tw / 2 - 16, ty - 16, tw + 32, 32); ctx.fill();
      ctx.fillStyle = '#ffffff'; ctx.fillText(toastO.text, tx, ty);
      ctx.globalAlpha = 1;
    }
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  };

  function drawImpactFrame(ctx, v) {
    ctx.globalAlpha = 1; ctx.fillStyle = 'rgba(52,6,4,0.86)'; ctx.fillRect(0, 0, v.w, v.h);
    var r = Math.max(120, 260 * v.z), g = glowSpr('#ffd27a');
    ctx.globalAlpha = 0.95; ctx.drawImage(g, v.sx(impact.x) - r, v.sy(impact.y) - r, r * 2, r * 2);
    ctx.globalAlpha = 1;
  }
  // scorch decal: a flat sooty ring on the snow around the crater (the crater itself shows through the hole)
  function scorchSprite() {
    if (scorchC) return scorchC;
    var c = cv(512, 128), x = c.getContext('2d');
    x.translate(256, 64); x.scale(1, 0.25);
    var g = x.createRadialGradient(0, 0, 70, 0, 0, 256);
    g.addColorStop(0, 'rgba(34,24,22,0)'); g.addColorStop(0.08, 'rgba(34,24,22,0.75)'); g.addColorStop(0.45, 'rgba(46,34,30,0.5)'); g.addColorStop(1, 'rgba(60,46,40,0)');
    x.fillStyle = g; x.beginPath(); x.arc(0, 0, 256, 0, TAU); x.fill();
    x.strokeStyle = 'rgba(30,20,18,0.32)'; x.lineCap = 'round';
    for (var i = 0; i < 22; i++) {
      var a = i / 22 * TAU + Math.sin(i * 7.3) * 0.12, r0 = 80, r1 = 150 + (Math.sin(i * 3.7) * 0.5 + 0.5) * 90;
      x.lineWidth = 6 + (i % 3) * 3; x.beginPath(); x.moveTo(Math.cos(a) * r0, Math.sin(a) * r0); x.lineTo(Math.cos(a) * r1, Math.sin(a) * r1); x.stroke();
    }
    return (scorchC = c);
  }
  function drawScorches(ctx, v) {
    var s = scorchSprite(), gy = v.sy(0) + 4 * v.z;
    for (var i = 0; i < scorches.length; i++) {
      var rx = 540 * v.z, cx = v.sx(scorches[i].x);
      if (cx + rx < 0 || cx - rx > v.w || gy - rx * 0.25 > v.h || gy + rx * 0.25 < 0) continue;
      ctx.drawImage(s, cx - rx, gy - rx * 0.25, rx * 2, rx * 0.5);
    }
  }

  function drawGiftFlies(ctx, v) {
    var an = DL.UI && DL.UI.giftAnchor ? DL.UI.giftAnchor() : null;
    var tx = an ? an.x : 48, ty = an ? an.y : 110, isz = an ? an.size : 22;
    for (var i = 0; i < gflies.length; i++) {
      var g = gflies[i];
      if (g.sx == null) { g.sx = v.sx(g.wx); g.sy = v.sy(g.wy); }
      if (!(v.state === 'flight' || v.state === 'end') || !DL.UI || !DL.UI.drawIcon) continue;
      var k = clamp(g.t / GFLY_T, 0, 1), e = k * k * (3 - 2 * k);
      // a gentle arc (control point pulled up toward the top of the screen)
      var cx = lerp(g.sx, tx, 0.5) - (tx - g.sx) * g.bend, cy = Math.min(g.sy, ty) - 60;
      var x = (1 - e) * (1 - e) * g.sx + 2 * (1 - e) * e * cx + e * e * tx, y = (1 - e) * (1 - e) * g.sy + 2 * (1 - e) * e * cy + e * e * ty;
      var sz = lerp(g.golden ? 34 : 28, isz, e) * (k < 0.12 ? backOut(k / 0.12, 2) : 1);
      ctx.globalAlpha = k > 0.8 ? (1 - k) / 0.2 : 1;
      DL.UI.drawIcon(ctx, g.golden ? 'star' : 'gift', x, y, sz);
    }
    ctx.globalAlpha = 1;
  }

  /* ------------------------------------------------------------ helpers for events */
  function screenFireworks(dur, count) {
    var S = DL.screen;
    for (var i = 0; i < count; i++) shells.push({ t: R(0, dur), launched: false, x: Math.random() < 0.5 ? R(S.w * 0.04, S.w * 0.24) : R(S.w * 0.76, S.w * 0.96), y: S.h + 10, v: R(S.h * 0.9, S.h * 1.3), fuse: R(0.6, 0.85), sz: R(40, 70) * clamp(S.h / 720, 0.6, 1.4) });
  }
  function lensSplat(n) {
    for (var i = 0; i < n; i++) {
      var edge = Math.random() < 0.7;
      lens.push({ x: edge ? (Math.random() < 0.5 ? R(0.04, 0.3) : R(0.7, 0.96)) : R(0.3, 0.7), y: R(0.12, 0.8), s: R(110, 220), rot: R(-0.6, 0.6), t: -R(0, 0.12), dur: R(2.4, 3.4), vy: R(0.01, 0.04), k: (Math.random() * 3) | 0 });
    }
  }
  function addCrack() {
    var cx = R(0.2, 0.8), cy = R(0.2, 0.8), pts = [[cx, cy]], ang = R(0, TAU);
    for (var i = 0; i < 6; i++) { ang += R(-0.7, 0.7); cx += Math.cos(ang) * R(0.03, 0.08); cy += Math.sin(ang) * R(0.03, 0.08); pts.push([cx, cy]); }
    cracks.push(pts);
    if (cracks.length > 10) cracks.shift();
  }
  function emitter(dur, fn, o) { var e = o || {}; e.t = 0; e.dur = dur; e.fn = fn; emitters.push(e); return e; }

  /* ------------------------------------------------------------ event hooks */
  E.on('state', function (e) {
    if (e.to === 'title' || e.to === 'select' || e.to === 'gauge') { trail.length = 0; cracks.length = 0; }
    if (e.to === 'title' || e.to === 'select') { while (parts.length) pool.push(parts.pop()); shells.length = 0; sparts.length = 0; banners.length = 0; bqueue.length = 0; popups.length = 0; lens.length = 0; bars = 0; slow.dur = 0; hit = 0; resetWarp(); falk.pending = null; }
  });
  E.on('runStart', function () { trail.length = 0; cracks.length = 0; lens.length = 0; shells.length = 0; sparts.length = 0; gflies.length = 0; giftPulseK = 0; impact = null; scorches.length = 0; });
  E.on('gaugeLock', function (e) {
    var p = P(); if (!p) return;
    if (e.sweet) {
      FX.banner('SWEET SPOT!', { color: '#ffd60a', size: 52, dur: 1.1, slot: 'sub', style: 'pop', rays: true });
      FX.burst('sparkle', p.x, p.y + 30, { n: 26, speed: 520 });
      FX.burst('ring', p.x, p.y + 20, { size: 260, color: 'rgba(255,214,10,0.95)', flat: 1, lw: 10, add: true });
      FX.flash('#fff6c0', 0.25);
    } else {
      FX.popup(Math.round((e.power || 0) * 100) + '% POWER', p.x, p.y + 80, { color: '#ffffff', size: 26 });
    }
    FX.burst('puff', p.x - 60, p.y - 10, { n: 10, speed: 220 });
    FX.shake(0.15); FX.kick(-6, 0);
  });
  E.on('launch', function (e) {
    var p = P(); if (!p) return;
    FX.burst('snow', p.x - 30, p.y - 25, { n: 22, speed: 420 });
    FX.burst('puff', p.x - 70, p.y - 10, { n: 8, speed: 260 });
    FX.shake(0.22 + (e.sweet ? 0.15 : 0)); FX.kick(-10, 0);
  });
  E.on('jumpCue', function (e) {
    cueRing = 0;
  });
  // the jump banners (one shows at every takeoff, so the warm-up pre-bakes them; see warmList)
  var JB = {
    perfect: ['PERFECT JUMP!', { color: '#ffd60a', size: 80, dur: 1.9, rays: true, style: 'pop', sub: 'SPEED BOOST!' }],
    great: ['GREAT JUMP!', { color: '#b2f2bb', stroke: '#0f3d22', size: 70, style: 'pop', rays: true, rayColor: '#8ce99a' }],
    weak: ['WEAK JUMP', { color: '#ffc078', stroke: '#4a2405', size: 56, style: 'drop' }],
    good: ['GOOD JUMP!', { color: '#8ce99a', stroke: '#14432a', size: 62, style: 'pop' }],
    early: ['EARLY JUMP', { color: '#ffa94d', stroke: '#4a2405', size: 54, style: 'drop' }]
  };
  function jbOpts(k, sub) { var o = {}, b = JB[k][1]; for (var n in b) o[n] = b[n]; if (sub != null) o.sub = sub; return o; }
  function jumpBanner(k, sub) { FX.banner(JB[k][0], jbOpts(k, sub)); }
  E.on('jump', function (e) {
    if (e.quality === 'perfect') {
      FX.hitstop(0.09);
      jumpBanner('perfect');
      FX.flash('#ffffff', 0.55); FX.shake(0.5); FX.kick(0, -14);
      FX.burst('sparkle', e.x, e.y, { n: 46, speed: 950 });
      FX.burst('ring', e.x, e.y, { size: 420, color: 'rgba(255,214,10,0.95)', flat: 1, lw: 16, add: true });
      FX.burst('ring', e.x, e.y, { size: 260, color: 'rgba(255,255,255,0.9)', flat: 1, lw: 10, life: 0.45 });
      FX.burst('confetti', e.x, e.y, { n: 36, speed: 750 });
      FX.burst('stars', e.x, e.y, { n: 12, speed: 620 });
    } else if (e.quality === 'good') {
      // graded by timing: GREAT (near-perfect) / GOOD / WEAK, with the timing % so players see how close they were
      var pct = 'timing ' + Math.round((e.acc != null ? e.acc : 0.5) * 100) + '%';
      if (e.tier === 'great') {
        jumpBanner('great', pct + ' \u00b7 almost perfect!');
        FX.shake(0.36); FX.kick(0, -11); FX.flash('#ffffff', 0.25);
        FX.burst('sparkle', e.x, e.y, { n: 32, speed: 800 });
        FX.burst('ring', e.x, e.y, { size: 340, color: 'rgba(178,242,187,0.95)', flat: 1, lw: 13, add: true });
      } else if (e.tier === 'weak') {
        // forgiven: a first-ever jump pressed too early was held and turned into a weak jump instead of a crash
        jumpBanner('weak', e.forgiven ? 'too early! the crew held you back this time' : pct + ' \u00b7 jump closer to the lip!');
        FX.shake(0.16);
        FX.burst('sparkle', e.x, e.y, { n: 8, speed: 400 });
      } else {
        jumpBanner('good', pct);
        FX.shake(0.28); FX.kick(0, -8);
        FX.burst('sparkle', e.x, e.y, { n: 20, speed: 600 });
        FX.burst('ring', e.x, e.y, { size: 260, color: 'rgba(140,233,154,0.9)', flat: 1, lw: 10 });
      }
    } else {
      jumpBanner('early');
      FX.shake(0.12);
    }
    FX.burst('snow', e.x, e.y - 20, { n: 28, speed: 650, vx: e.vx });
  });
  E.on('earlyJump', function (e) {
    // pressed before the GOOD window: the jump is wasted and the dog is going over the lip anyway
    FX.banner('TOO EARLY!', { color: '#ff8787', stroke: '#3a0a10', size: 64, style: 'drop', dur: 1.2 });
    FX.shake(0.15);
    FX.burst('snow', e.x, e.y - 10, { n: 14, speed: 300 });
  });
  E.on('missedJump', function (e) {
    // the one and only place the game says FALK OFF THE ROOF!: big comic hazard-tape slam
    FX.banner('FALK OFF THE ROOF!', { tape: true, color: '#ffd60a', stroke: '#101116', size: 84, sub: e.early ? 'jumped too early!' : 'missed the jump!', style: 'slam', dur: 2.2, tilt: -0.05, delay: 0.06 }); // delay: lay out against the flight HUD, not the ramp one
    FX.shake(0.3); FX.kick(0, 8);
    FX.burst('snow', e.x, e.y - 10, { n: 30, speed: 380 });
    FX.burst('ice', e.x, e.y - 20, { n: 6, speed: 250 });
    queueFalked('missedJump');
  });
  E.on('flap', function (e) {
    var p = P();
    var vx = p ? p.vx * 0.85 : 0, vy = p ? p.vy * 0.3 : 0;
    FX.burst('ring', e.x - 10, e.y - 30, { size: 90, color: 'rgba(255,255,255,0.75)', flat: 0.35, lw: 7, life: 0.35, vx: vx, vy: vy - 300 });
    FX.burst('puff', e.x - 20, e.y - 35, { n: 4, speed: 140, vx: vx, vy: vy - 200 });
    if (e.wings) FX.burst('feathers', e.x - 10, e.y - 10, { n: 3, speed: 260, vx: vx * 0.7, vy: vy });
    else if (p) FX.burst('spark', e.x - 30, e.y - 20, { n: 3, speed: 260, color: 'rgba(255,255,255,0.85)', vx: vx, vy: vy - 300 });
  });
  E.on('flapFail', function (e) {
    if (e.blackout) { FX.popup('NO AIR!', e.x, e.y + 60, { color: '#ff8787', size: 26, key: 'o2', follow: { dx: 130, dy: 110 } }); return; }
    FX.popup('TIRED!', e.x, e.y + 60, { color: '#ff8787', size: 26 });
    var p = P();
    for (var i = 0; i < 4; i++) part('spr', e.x + R(-30, 30), e.y + 40, (p ? p.vx * 0.9 : 0) + R(-120, 120), (p ? p.vy * 0.5 : 0) + R(150, 320), 0.6, R(9, 13), 5, { spr: dotSpr('#74c0fc'), g: 900, drag: 1 });
  });
  E.on('bounce', function (e) {
    if (e.kind === 'trampoline') return;
    var s = e.strength || 0;
    FX.burst('snow', e.x, 0, { n: Math.round(10 + s * 34), speed: 300 + s * 800, vx: e.vx });
    if (s > 0.25) FX.burst('ring', e.x, 4, { size: 180 + s * 260, color: 'rgba(255,255,255,0.85)', lw: 10 });
    FX.shake(s * 0.38); FX.kick(0, 6 + s * 14);
    if (s > 0.55) FX.hitstop(0.035);
    if (e.kind === 'ice') { FX.burst('ice', e.x, 20, { n: 14, speed: 560 }); FX.popup('CLONK!', e.x, 60, { color: '#a5d8ff', size: 28 }); }
  });
  E.on('land', function (e) { FX.burst('snow', e.x, 0, { n: 16, speed: 380, vx: e.vx }); });
  E.on('stop', function (e) { FX.burst('puff', e.x, 20, { n: 8, speed: 160 }); });
  // biome bounce pads (objects.js): hay bales, springy pine tops
  E.on('propBounce', function (e) {
    if (!e) return;
    var L = { hay: ['HAY BOUNCE!', '#ffd43b'], pine: ['PINE BOING!', '#8ce99a'] }[e.kind] || ['BOING!', '#ffd60a'];
    FX.popup(L[0], e.x, e.y + 120, { color: L[1], size: 36 });
    FX.burst('puff', e.x, e.y, { n: 8, speed: 300 });
    FX.shake(0.2); FX.kick(0, -8);
  });
  // space levels (objects.js): Canadarm station
  E.on('station', function (e) {
    if (!e) return;
    if (e.phase === 'catch') { FX.banner('CANADARM CATCH!', { color: '#ffffff', stroke: '#c92a2a', size: 62, sub: 'air tank refilled', style: 'pop', rays: true, rayColor: '#ffc9c9', dur: 1.8 }); FX.shake(0.25); }
  });
  // towns as set pieces (objects.js townHook)
  E.on('townHook', function (e) {
    if (!e) return;
    if (e.kind === 'skijump') { FX.banner('SKI JUMP!', { color: '#ffffff', stroke: '#c92a2a', size: 64, sub: 'Canada Olympic Park', style: 'slam', rays: true, rayColor: '#ffc9c9', dur: 1.6 }); FX.shake(0.3); FX.kick(0, -12); }
    else if (e.kind === 'skijumpIn') FX.popup('ON THE IN-RUN!', e.x, e.y + 120, { color: '#ffffff', size: 30 });
    else if (e.kind === 'skate') FX.popup('ICE SKATING!', e.x, e.y + 130, { color: '#a5d8ff', size: 36 });
    else if (e.kind === 'gondola') { FX.banner('GONDOLA RIDE!', { color: '#ffc9c9', stroke: '#5c0d0d', size: 58, sub: 'up to the summit', style: 'pop', dur: 1.6 }); FX.kick(0, -8); }
    else if (e.kind === 'castle') { FX.popup(e.n > 1 ? 'BOING x' + e.n + '!' : 'CASTLE BOUNCE!', e.x, e.y + 120, { color: '#a5d8ff', size: 38 }); FX.burst('ring', e.x, e.y, { size: 300, color: 'rgba(165,216,255,0.9)', lw: 12 }); FX.shake(0.25); FX.kick(0, -10); }
  });
  E.on('trampoline', function (e) {
    FX.popup('BOING!', e.x, 220, { color: '#ffd60a', size: 46 });
    FX.burst('confetti', e.x, 90, { n: 40, speed: 760 });
    FX.burst('ring', e.x, 30, { size: 340, color: 'rgba(255,214,10,0.9)', lw: 14 });
    FX.burst('stars', e.x, 120, { n: 10, speed: 520 });
    FX.shake(0.32); FX.kick(0, -14); FX.hitstop(0.05);
  });
  E.on('pickup', function (e) {
    var p = P(), pvx = p ? p.vx * 0.6 : 0, pvy = p ? p.vy * 0.4 : 0;
    switch (e.type) {
      case 'present':
        // keep the hero visible: a small normal-blend ring + confetti/sparkles BEHIND the dog (they used to be a
        // 150 u additive ring + 20 confetti drawn over it), the counter rides behind/above the flight path and a
        // gift icon flies up to the HUD GIFTS counter, which pops (FX.giftPulse)
        FX.burst('confetti', e.x, e.y, { n: 12, speed: 480, vx: pvx, layer: 'back' });
        FX.burst('sparkle', e.x, e.y, { n: 8, speed: 400, vx: pvx, vy: pvy, layer: 'back' });
        FX.burst('ring', e.x, e.y, { size: 80, color: 'rgba(255,214,10,0.9)', flat: 1, lw: 6, life: 0.35, vx: pvx, layer: 'back' });
        // one gift counter that updates in place (no stack of GIFT x25 / GIFT x26 popups)
        FX.popup(e.golden ? 'GOLDEN +' + (e.value || 5) + '!' : e.combo >= 3 ? 'COMBO x' + e.combo + '!' : e.count > 1 ? 'GIFT x' + e.count + '!' : '+1 GIFT', e.x, e.y, { color: '#ffd60a', size: 26 + Math.min(14, (e.count || 1) * 1.5), key: 'gift', follow: { trail: true } });
        giftFly(e);
        FX.kick(0, -3);
        break;
      case 'rocket':
        FX.banner(e.stack > 1 ? 'ROCKET BOOST x' + e.stack + '!' : 'ROCKET BOOST!', { color: '#ff922b', stroke: '#4a1a05', size: 62, dur: 1.2, style: 'slam', sub: e.stack > 1 ? 'boosts stack!' : undefined });
        FX.burst('spark', e.x, e.y, { n: 34, speed: 950, color: '#ffd166' });
        FX.burst('spark', e.x, e.y, { n: 18, speed: 700, color: '#ffffff', vx: pvx, vy: pvy });
        FX.burst('ring', e.x, e.y, { size: 260, color: 'rgba(255,170,80,0.95)', flat: 1, lw: 12, add: true, life: 0.45, vx: pvx, vy: pvy });
        FX.burst('puff', e.x - 40, e.y - 20, { n: 10, speed: 300, color: '#e4e7ee' });
        FX.flash('#ffd8a8', 0.3); FX.shake(0.42); FX.kick(-16, 0); FX.hitstop(0.05);
        break;
      case 'wings':
        FX.banner(e.stack > 1 ? 'ANGEL WINGS x' + e.stack + '!' : 'ANGEL WINGS!', { color: '#fff3bf', stroke: '#5c4a12', size: 60, sub: e.stack > 1 ? 'even faster!' : 'speed boost + low gravity', rays: true, rayColor: '#fff3bf', dur: 1.4 });
        FX.burst('feathers', e.x, e.y, { n: 18, speed: 520, vx: pvx * 0.6 });
        FX.burst('sparkle', e.x, e.y, { n: 30, speed: 600, color: '#fff3bf' });
        FX.burst('ring', e.x, e.y, { size: 320, color: 'rgba(255,243,191,0.95)', flat: 1, lw: 12, add: true });
        FX.flash('#fffbe6', 0.35);
        break;
      case 'reindeer':
        FX.hitstop(0.07);
        FX.banner(e.kind === 'moose' ? 'MOOSE KICK!' : 'REINDEER KICK!', { color: '#ffa94d', stroke: '#3d1d06', size: 62, dur: 1.3, style: 'slam' });
        FX.burst('stars', e.x, 140, { n: 12, speed: 520 });
        FX.burst('snow', e.x, 0, { n: 34, speed: 900 });
        FX.burst('ring', e.x, 120, { size: 300, color: 'rgba(255,169,77,0.95)', flat: 1, lw: 14 });
        FX.shake(0.55); FX.kick(-22, -14);
        break;
      case 'sleigh':
        FX.banner("SANTA'S SLEIGH!", { color: '#ff6b6b', stroke: '#4a0d14', size: 60, sub: 'ho ho hold on!', rays: true, rayColor: '#ffe066' });
        FX.burst('sparkle', e.x, e.y, { n: 40, speed: 760, color: '#ffe58a' });
        FX.burst('confetti', e.x, e.y, { n: 24, speed: 600 });
        FX.shake(0.3); FX.kick(-12, 0);
        break;
    }
  });
  E.on('kick', function (e) { FX.burst('spark', e.x, e.y, { n: 16, speed: 700, color: '#ffffff' }); FX.flash('#ffffff', 0.25); });
  E.on('zap', function (e) {
    FX.hitstop(0.11);
    FX.banner('ZAP!', { color: '#fff3bf', stroke: '#2b2a5a', size: 78, dur: 1.1, style: 'slam' });
    FX.flash('#fff8c0', 0.75, 4); FX.shake(0.68); FX.kick(R(-12, 12), 16);
    FX.burst('spark', e.x, e.y, { n: 40, speed: 1000, color: '#fff59d' });
    FX.burst('smoke', e.x, e.y, { n: 6, speed: 120, color: '#4a4550', alpha: 0.55 });
    FX.burst('ring', e.x, e.y, { size: 240, color: 'rgba(255,245,157,0.95)', flat: 1, lw: 10, add: true });
    bolt(e.cloudX, e.cloudY, e.x, e.y);
    queueFalked('zap');
  });
  E.on('freeze', function (e) {
    cracks.length = 0;
    FX.banner('FROZEN!', { color: '#a5d8ff', stroke: '#0b2a4a', size: 70, sub: 'mash ' + (DL.UI && DL.UI.actionWord ? DL.UI.actionWord() : 'CLICK') + ' to break free', style: 'slam' });
    FX.burst('ice', e.x, e.y, { n: 26, speed: 520 });
    FX.burst('flakes', e.x, e.y, { n: 16, speed: 500 });
    FX.burst('ring', e.x, e.y, { size: 300, color: 'rgba(200,240,255,0.95)', flat: 1, lw: 12 });
    FX.flash('#d0f0ff', 0.45); FX.shake(0.3); FX.hitstop(0.06);
    queueFalked('freeze');
  });
  E.on('iceStruggle', function (e) {
    FX.burst('ice', e.x, e.y, { n: 4, speed: 320 });
    FX.shake(0.14); FX.kick(R(-6, 6), R(-6, 6));
    addCrack();
  });
  E.on('thaw', function (e) {
    var S = DL.screen;
    FX.burst('ice', e.x, e.y, { n: e.shatter ? 40 : 16, speed: 760 });
    if (e.shatter) {
      FX.popup('SHATTER!', e.x, e.y, { color: '#a5d8ff', size: 34 });
      FX.flash('#e6f7ff', 0.4); FX.shake(0.4);
      if (cracks.length || P() && P().frozen <= 0) {
        for (var i = 0; i < 26; i++) {
          var a = R(0, TAU), sp = R(500, 1300);
          spart('shard', S.w / 2 + Math.cos(a) * R(0, S.w * 0.3), S.h / 2 + Math.sin(a) * R(0, S.h * 0.3), Math.cos(a) * sp, Math.sin(a) * sp - 300, R(0.6, 1.1), R(24, 70), null, { col: Math.random() < 0.5 ? 'rgba(220,245,255,0.8)' : 'rgba(170,220,255,0.7)', g: 1800, drag: 0.4, vr: R(-8, 8) });
        }
      }
    }
    cracks.length = 0;
  });
  E.on('updraft', function (e) {
    if (e.phase !== 'enter') return;
    FX.popup('CHINOOK!', e.x, e.y + 90, { color: '#ffc078', size: 34, dur: 1.4 });
    var p = P();
    FX.burst('wisps', e.x, e.y, { n: 18, color: 'rgba(255,200,140,0.8)', vx: p ? p.vx * 0.85 : 0 });
    FX.flash('#ffd8a8', 0.12);
  });
  E.on('wind', function (e) {
    if (e.phase !== 'enter') return;
    FX.popup('ARCTIC WIND!', e.x, e.y + 90, { color: '#a5d8ff', size: 32, dur: 1.4 });
    FX.burst('flakes', e.x + 200, e.y, { n: 12, speed: 500, vx: -600 });
  });
  E.on('tow', function (e) {
    if (e.kind === 'ufo' && e.phase === 'start') {
      FX.banner('UFO TOW!', { color: '#8ce99a', stroke: '#0d3320', size: 66, sub: 'take me to Banff', rays: true, dur: 1.5 });
      FX.flash('#b2f2bb', 0.4); FX.shake(0.25);
      FX.burst('ring', e.x, e.y + 150, { size: 380, color: 'rgba(150,255,180,0.9)', flat: 0.35, lw: 12, add: true });
    }
    if (e.phase === 'end') {
      FX.burst('sparkle', e.x, e.y, { n: 18, speed: 500, color: e.kind === 'ufo' ? '#b2f2bb' : '#ffe58a' });
      FX.popup(e.kind === 'ufo' ? 'BEAMED!' : e.kind === 'heli' ? 'THANKS, FALKER!' : e.kind === 'gondola' ? 'SUMMIT!' : e.kind === 'canadarm' ? 'THROWN FORWARD!' : 'THANKS SANTA!', e.x, e.y + 60, { color: e.kind === 'ufo' ? '#b2f2bb' : '#ffd8a8', size: 28 });
      FX.kick(-8, 0);
    }
  });
  E.on('boostEnd', function (e) { var p = P(); if (p) FX.burst('puff', p.x - 50, p.y, { n: 6, speed: 180, color: '#d9dde6', vx: p.vx * 0.3 }); });
  E.on('meteorWarn', function (e) {
    var pm = P(); if (pm && (pm.frozen > 0 || pm.blackout)) return; // frozen: no mixed hot/cold signals; asleep: can't flap
    FX.popup('TOO HOT! FLAP!', e.x, e.y + 110, { color: '#ffa94d', size: 32, dur: 1.5 });
    FX.flash('#ff8a3c', 0.15);
  });
  E.on('meteor', function (e) {
    FX.banner('METEOR!', { color: '#ff922b', stroke: '#3d1206', size: 78, sub: 'flap ' + CFG.METEOR_FLAPS + ' times to put it out!', style: 'slam', rays: true, rayColor: '#ff6b35' });
    FX.flash('#ffb347', 0.5); FX.shake(0.5); FX.hitstop(0.06);
    FX.burst('fire', e.x, e.y, { n: 30, speed: 500, layer: 'front' });
    FX.burst('ring', e.x, e.y, { size: 320, color: 'rgba(255,170,80,0.95)', flat: 1, lw: 14, add: true });
  });
  E.on('meteorFlap', function (e) {
    var left = e.need - e.n;
    FX.popup(left + ' MORE!', e.x, e.y + 110, { color: '#ffd8a8', size: 30, dur: 0.8 });
    FX.burst('puff', e.x, e.y, { n: 10, speed: 320, color: '#e9ecef' });
    FX.shake(0.15);
  });
  E.on('meteorOut', function (e) {
    FX.banner('COOLED OFF!', { color: '#a5d8ff', stroke: '#0b2545', size: 70, sub: 'meteor put out', style: 'pop', dur: 1.6 });
    FX.flash('#d0ebff', 0.3); FX.shake(0.25);
    FX.burst('puff', e.x, e.y, { n: 26, speed: 520, color: '#f1f3f5' });
    FX.burst('ring', e.x, e.y, { size: 300, color: 'rgba(165,216,255,0.9)', flat: 1, lw: 12 });
  });
  E.on('crash', function (e) {
    killPopups(); // gift counters etc. get out of the way of SPLAT / KABOOM
    queueFalked(e.cause === 'mud' ? 'mud' : e.kind === 'splat' ? 'splat' : 'kaboom');
    if (e.kind === 'splat' && e.cause === 'roof') {
      // missed the jump: face-first into the snow below the roof (no ice hole, no water)
      FX.hitstop(0.12);
      FX.slowmo(0.2, 1.6);
      FX.banner('SPLAT!', { color: '#ff6b6b', stroke: '#3a0a10', size: 104, dur: 2.5, style: 'slam', sub: 'no jump, no flight!' });
      FX.shake(0.7); FX.kick(0, 24); FX.flash('#ffffff', 0.4);
      FX.burst('snow', e.x, 0, { n: 70, speed: 1000 });
      FX.burst('puff', e.x, 30, { n: 14, speed: 420, color: '#f1f3f5' });
      FX.burst('ring', e.x, 4, { size: 420, color: 'rgba(255,255,255,0.95)', lw: 16 });
      lensSplat(5);
    } else if (e.kind === 'splat' && e.cause === 'mud') {
      // stuck in a mud patch: a heavy brown SPLORCH, no water, no ice
      FX.hitstop(0.12);
      FX.slowmo(0.2, 1.8);
      FX.banner('STUCK!', { color: '#d9a066', stroke: '#2b1a0e', size: 104, dur: 2.5, style: 'slam', sub: 'bogged down in the mud!' });
      FX.shake(0.7); FX.kick(0, 22); FX.flash('#f3e3cf', 0.35);
      FX.burst('debris', e.x, 0, { n: 40, speed: 1000 });
      FX.burst('puff', e.x, 30, { n: 14, speed: 380, color: '#8a6239' });
      FX.burst('snow', e.x, 0, { n: 24, speed: 700 });
      FX.burst('ring', e.x, 4, { size: 460, color: 'rgba(138,98,57,0.9)', lw: 16 });
      emitter(1.2, function (em, dt) {
        var n = rate('splatMist', 22, dt);
        for (var i = 0; i < n; i++) part('drop', em.x + R(-60, 60), 10, R(-220, 220), R(400, 1000) * (1 - em.t / em.dur), R(0.5, 0.9), R(5, 10), 3, { col: pick(['#5a3d22', '#8a6239', '#6b4a2b']), g: 1600, drag: 0.6, ground: true });
      }, { x: e.x });
    } else if (e.kind === 'splat') {
      FX.hitstop(0.12);
      FX.slowmo(0.2, 1.8);
      FX.banner('SPLAT!', { color: '#ff6b6b', stroke: '#3a0a10', size: 104, dur: 2.5, style: 'slam', sub: 'into the ice hole!' });
      FX.shake(0.8); FX.kick(0, 26); FX.flash('#e7f5ff', 0.45);
      FX.burst('water', e.x, 0, { n: 70, speed: 1300 });
      FX.burst('snow', e.x, 0, { n: 50, speed: 900 });
      FX.burst('ice', e.x, 10, { n: 16, speed: 800 });
      FX.burst('ring', e.x, 4, { size: 520, color: 'rgba(255,255,255,0.95)', lw: 18 });
      FX.burst('ring', e.x, 4, { size: 320, color: 'rgba(90,169,230,0.9)', lw: 12, life: 0.5 });
      emitter(1.2, function (em, dt) {
        var n = rate('splatMist', 26, dt);
        for (var i = 0; i < n; i++) part('drop', em.x + R(-60, 60), 10, R(-200, 200), R(500, 1100) * (1 - em.t / em.dur), R(0.5, 0.9), R(4, 9), 3, { col: pick(['#9fd3ff', '#e7f5ff']), g: 1600, drag: 0.6, ground: true });
      }, { x: e.x });
      lensSplat(7);
    } else {
      FX.hitstop(0.14);
      FX.slowmo(0.22, 1.7);
      FX.banner('KABOOM!', { color: '#ffa94d', stroke: '#3d1206', size: 112, dur: 2.5, style: 'slam', rays: true, rayColor: '#ff6b35', sub: 'meteor impact!' });
      // a ~3-frame dark-red impact frame (scene as a silhouette, bright core at the impact) THEN one warm flash
      // (0.65, was a 0.95 near-white wash-out); a single flash, no strobing
      impact = { t: 0, dur: 0.055, x: e.x, y: 40 };
      FX.shake(1); FX.kick(0, 34);
      scorches.push({ x: e.x }); if (scorches.length > 3) scorches.shift();
      FX.burst('fire', e.x, 60, { n: 80, speed: 1000, layer: 'front' });
      FX.burst('debris', e.x, 10, { n: 46, speed: 1450 });
      FX.burst('snow', e.x, 0, { n: 50, speed: 1200 });
      FX.burst('embers', e.x, 30, { n: 50, speed: 1300 });
      FX.burst('smoke', e.x, 80, { n: 22, speed: 340 });
      FX.burst('ring', e.x, 20, { size: 1000, color: 'rgba(255,200,120,0.95)', life: 0.9, lw: 26 });
      FX.burst('ring', e.x, 20, { size: 620, color: 'rgba(255,255,255,0.9)', life: 0.55, lw: 16 });
      FX.burst('ring', e.x, 200, { size: 700, color: 'rgba(255,150,60,0.8)', life: 0.7, lw: 20, flat: 1, add: true });
      // lingering smoke column: a slow dark plume that keeps rising from the crater behind the results card
      emitter(8, function (em, dt) {
        var k = 1 - em.t / em.dur, n = rate('smokeColumn', 7 * k + 2, dt), i;
        for (i = 0; i < n; i++) part('spr', em.x + R(-50, 50), R(60, 140), R(-20, 30), R(260, 380), R(3.2, 4.6), R(70, 110), R(300, 460), { spr: tint(SPR.smoke, Math.random() < 0.6 ? '#2e2729' : '#4a403e', 'smk'), a0: 0.6 * (0.45 + 0.55 * k), drag: 0.25, layer: 'back', fadeIn: 0.12, wob: R(20, 50), wf: R(0.6, 1.2) });
      }, { x: e.x });
      emitter(3.2, function (em, dt) {
        var k = 1 - em.t / em.dur, n = rate('craterSmoke', 22 * k + 4, dt), i;
        for (i = 0; i < n; i++) part('spr', em.x + R(-70, 70), R(20, 80), R(-40, 40), R(220, 420) * (0.5 + k), R(1.6, 2.6), R(60, 100), R(220, 360), { spr: tint(SPR.smoke, Math.random() < 0.5 ? '#3a3133' : '#5a4e4c', 'smk'), a0: 0.65 * (0.4 + k), drag: 0.9, layer: 'back', fadeIn: 0.1 });
        n = rate('craterFire', 50 * k, dt);
        for (i = 0; i < n; i++) part('fire', em.x + R(-90, 90), R(0, 50), R(-60, 60), R(150, 520), R(0.3, 0.6), R(40, 80), 10, { drag: 1.5, layer: 'front' });
        if (rate('craterEmber', 18 * k, dt)) FX.burst('embers', em.x, 30, { n: 2, speed: 700 });
      }, { x: e.x });
    }
  });
  // Milestone channels (less clutter): the small ones (HIGH FLYER, ABOVE THE CLOUDS) are only a HUD toast + an
  // altimeter pulse (ui.js); SPACE / ORBIT keep the big main banner. No star / ring burst on the dog any more.
  E.on('milestone', function (e) {
    if (e.id !== 'space' && e.id !== 'orbit' && e.id !== 'moon') return;
    var col = { space: '#b197fc', orbit: '#ffd43b', moon: '#fff3bf' }[e.id];
    FX.banner(e.label, { color: col, stroke: '#1a0f3d', size: 76, sub: DL.U.fmtAlt(e.alt) + ' up!', slot: 'main', dur: 2.3, rays: true, rayColor: col, style: 'pop' });
    FX.flash(col, 0.3);
  });
  E.on('space', function (e) {
    if (!e.entered) return;
    FX.flash('#c5d5ff', 0.3);
    FX.burst('sparkle', e.x, e.y, { n: 30, speed: 900, color: '#d0bfff' });
  });
  E.on('signpost', function (e) {
    if (e.km < 1) return;
    if (e.border) { FX.banner('WELCOME TO B.C.!', { color: '#a5d8ff', stroke: '#0b2547', size: 46, sub: 'Continental Divide · ' + e.km + ' km from Calgary', dur: 2.4, slot: 'sub', style: 'drop' }); return; }
    FX.banner(e.name.toUpperCase(), { color: '#b2f2bb', stroke: '#0f4a2a', size: 42, sub: e.km + ' km from Calgary', dur: 2.1, slot: 'sub', style: 'drop' });
  });
  E.on('results', function (e) {
    bqueue.length = 0;
    for (var i = 0; i < banners.length; i++) { if (banners[i].t < 0 || banners[i]._held) { banners.splice(i, 1); i--; } else fadeOut(banners[i], 0.3); } // no ghost text behind the card
    if (e && e.cause === 'roof') return; // never left the roof: nothing to celebrate
    if (e && e.isBest) screenFireworks(4.5, 14);
    else if (e && e.rank && e.rank <= 10) screenFireworks(2.5, 5);
  });
  E.on('falkedUp', function (e) { falk.seen = nowMs(); falk.pending = null; showFalked(e && e.reason); });
  E.on('warp', function (e) {
    var p = P();
    if (e.enter && realT - warp.flashT > 6) { // blue-white flash on dropping into warp
      warp.flashT = realT;
      FX.flash('#d8ecff', 0.34, 3.2);
      if (p) FX.burst('ring', p.x, p.y, { size: 520, color: 'rgba(170,210,255,0.85)', flat: 1, lw: 10, add: true, life: 0.5, vx: p.vx, vy: p.vy });
    }
    if (p && e.level > 1) FX.burst('ring', p.x, p.y, { size: 260 + e.level * 22, color: 'rgba(200,225,255,0.6)', flat: 1, lw: 6, add: true, life: 0.35, vx: p.vx, vy: p.vy });
    // one playful line per level band, each at most once per run (through the normal banner slots)
    var L = warp.lines;
    if (e.level >= 9) {
      warp.redT = Math.max(warp.redT, L.red ? 1.2 : 2.6);
      if (!L.red) { L.red = 1; FX.banner('RED ALERT!', { color: '#ff5a5f', stroke: '#3a0508', size: 70, sub: 'the dog can\'t take much more, Captain!', style: 'slam', dur: 2.3, rays: true, rayColor: '#ff6b6b' }); }
    } else if (e.enter && !L.engage) { L.engage = 1; FX.banner('ENGAGE!', { color: '#a5d8ff', stroke: '#0b2547', size: 54, slot: 'sub', style: 'pop', dur: 1.4, delay: 0.3, rays: true, rayColor: '#cfe6ff' }); }
    else if (e.level >= 6 && !L.max) { L.max = 1; FX.banner('MAXIMUM WARP!', { color: '#d0bfff', stroke: '#1d0f4a', size: 52, slot: 'sub', style: 'pop', dur: 1.6, rays: true, rayColor: '#b197fc' }); }
    else if (e.level >= 3 && !L.beam) { L.beam = 1; FX.banner('BEAM ME UP, FALKER!', { color: '#ffe066', stroke: '#3d2a05', size: 48, slot: 'sub', style: 'drop', dur: 1.8 }); }
  });
  // helicopter / helmet (objects.js + dogs.js emit these; payloads are empty, so read the player)
  E.on('heliRide', function () {
    var p = P(); if (!p) return;
    FX.banner('CHOPPER RIDE!', { color: '#ffd43b', stroke: '#3d2a05', size: 60, sub: 'hold on to your hard hat!', style: 'slam', dur: 1.4 });
    FX.burst('puff', p.x, p.y + 120, { n: 10, speed: 360, color: '#d8c3a5' });
    FX.burst('spark', p.x, p.y + 60, { n: 12, speed: 500, color: '#ffe066' });
    FX.shake(0.25); FX.kick(-10, -6);
  });
  E.on('bearKick', function (e) {
    if (!e) return;
    FX.banner(e.kind === 'ram' ? 'RAM KICK!' : 'BEAR KICK!', { color: '#ffc078', stroke: '#3b1d06', size: 76, sub: 'next stop: SPACE!', style: 'slam', dur: 2.0, rays: true, rayColor: '#ffd8a8' });
    FX.flash('#fff4e6', 0.35); FX.hitstop(0.08); FX.kick(0, -18);
    FX.burst('puff', e.x, 40, { n: 16, speed: 520, color: '#f1f3f5' });
    FX.burst('stars', e.x, e.y, { n: 14, speed: 700 });
    FX.burst('ring', e.x, e.y, { size: 360, color: 'rgba(255,192,120,0.95)', flat: 1, lw: 14, add: true });
  });
  // space traffic: CLANK on a hit, CLOSE CALL on a near miss, a one-time tip when the first one shows up
  E.on('sat', function (e) {
    if (!e) return;
    if (e.phase === 'spot') FX.popup(e.obj && e.obj.debris ? 'SPACE JUNK AHEAD! dodge it!' : 'SATELLITE AHEAD! dodge it!', e.x - 200, e.y + 330, { color: '#ffa8a8', size: 28 });
    else if (e.phase === 'near') FX.popup('CLOSE CALL! +stamina', e.x, e.y + 180, { color: '#8ce99a', size: 28 });
    else if (e.phase === 'hit') {
      FX.hitstop(0.09);
      FX.banner('CLANK!', { color: '#d0ebff', stroke: '#1b2a4a', size: 78, dur: 1.2, style: 'slam', sub: 'watch out for satellites!' });
      FX.flash('#e7f5ff', 0.45); FX.shake(0.55); FX.kick(R(-12, 12), 14);
      FX.burst('spark', e.x, e.y, { n: 36, speed: 900, color: '#ffe066' });
      FX.burst('stars', e.x, e.y, { n: 10, speed: 500 });
      FX.burst('ring', e.x, e.y, { size: 260, color: 'rgba(208,235,255,0.95)', flat: 1, lw: 10, add: true });
      queueFalked('sat');
    }
  });
  E.on('truck', function (e) {
    if (e && e.phase === 'honk') FX.popup('HONK HONK! Falkbuilt delivery!', e.x - 200, 420, { color: '#ffc078', size: 24 });
  });
  E.on('ghostDog', function (e) {
    if (!e) return;
    if (e.phase === 'spot') FX.popup('a ghostly woof...', e.x - 300, e.y + 200, { color: '#e7f0ff', size: 26 });
    else if (e.phase === 'bless') {
      FX.banner('GUARDIAN ANGEL PUP!', { color: '#ffffff', stroke: '#2b3a6b', size: 66, sub: 'heavenly boost!', style: 'pop', dur: 2.2, rays: true, rayColor: '#e7f0ff' });
      FX.flash('#ffffff', 0.5); FX.shake(0.35); FX.hitstop(0.06);
      FX.burst('feathers', e.x, e.y, { n: 24, speed: 600 });
      FX.burst('sparkle', e.x, e.y, { n: 40, speed: 800, color: '#ffffff' });
      FX.burst('ring', e.x, e.y, { size: 380, color: 'rgba(231,240,255,0.95)', flat: 1, lw: 14, add: true });
    }
  });
  var helmetPopped = false;
  E.on('runStart', function () { helmetPopped = false; falk.last = -99; falk.pending = null; srk.ride = false; });
  E.on('helmetOn', function () {
    var p = P(); if (!p) return;
    FX.burst('glint', p.x, p.y + 20, { n: 3, color: '#e7f5ff', r: 50, vx: p.vx, vy: p.vy });
    FX.burst('ring', p.x, p.y + 10, { size: 180, color: 'rgba(200,230,255,0.8)', flat: 1, lw: 5, add: true, life: 0.35, vx: p.vx, vy: p.vy });
    if (!helmetPopped) { helmetPopped = true; FX.popup('HELMET ON!', p.x, p.y + 130, { color: '#d0ebff', size: 26, dur: 1.2 }); }
  });
  // very rare stainless super-rocket in space (objects.js): spot cue, ride banner + rumble, release puff
  var srk = { ride: false, t: 0 };
  FX.spaceRocketRide = function () { return srk.ride; };
  E.on('spaceRocket', function (e) {
    var p = P(), ph = e && e.phase, ex = e && e.x != null ? e.x : p && p.x, ey = e && e.y != null ? e.y : p && p.y;
    if (ph === 'spot') {
      FX.banner('SUPER ROCKET AHEAD!', { color: '#e9ecef', stroke: '#1b2a4a', size: 42, slot: 'sub', style: 'drop', dur: 2, rays: true, rayColor: '#dee2e6' });
      if (ex != null) FX.burst('glint', ex, ey, { n: 3, color: '#ffffff', r: 90 });
    } else if (ph === 'ride') {
      srk.ride = true; srk.t = 0;
      FX.hitstop(0.06);
      FX.banner('NEXT STOP: MARS!', { color: '#ffa36c', stroke: '#3d1206', size: 72, sub: 'super rocket ride!', style: 'slam', dur: 2.2, rays: true, rayColor: '#ffa94d' });
      FX.flash('#ffe1c2', 0.45); FX.shake(0.55); FX.kick(-10, 18);
      if (p) {
        FX.burst('ring', p.x, p.y, { size: 420, color: 'rgba(255,190,120,0.9)', flat: 1, lw: 14, add: true, vx: p.vx * 0.8, vy: p.vy * 0.8 });
        FX.burst('spark', p.x, p.y - 80, { n: 30, speed: 900, color: '#ffd8a8', vx: p.vx * 0.6, vy: p.vy * 0.6 });
        FX.burst('smoke', p.x, p.y - 160, { n: 10, speed: 260, color: '#e9ecef', alpha: 0.7 });
      }
    } else if (ph === 'release') {
      srk.ride = false;
      if (p) {
        FX.popup('STAGE SEPARATION!', p.x + p.vx * 0.4, p.y + p.vy * 0.4 + 80, { color: '#ffd8a8', size: 28, dur: 1.4 }); // led: the dog is fast up here
        FX.burst('puff', p.x, p.y - 40, { n: 10, speed: 320, color: '#e9ecef', vx: p.vx * 0.4, vy: p.vy * 0.4 });
        FX.burst('spark', p.x, p.y, { n: 16, speed: 600, color: '#fff3bf', vx: p.vx * 0.5, vy: p.vy * 0.5 });
      }
      FX.kick(-8, 0);
    }
  });
  function srkUpdate(dt, w) { // engine rumble while riding (light, continuous camera shake)
    if (!srk.ride) return;
    srk.t += dt;
    var p = w && w.player;
    if (!p || DL.Game.state !== 'flight' || p.crashed || srk.t > 20) { srk.ride = false; return; }
    var cap = calm ? 0.26 * CALM_SHAKE : 0.26;
    if (trauma < cap) trauma = Math.min(cap, trauma + dt * 2.6);
  }
  // helmet air tank (game.js stepOxygen): low warning, blackout, waking up in breathable air.
  // Popups follow the dog (space speeds would leave a world-anchored popup far behind).
  E.on('oxygen', function (e) {
    var p = P(); if (!p || p.crashed) return;
    if (e.phase === 'low') {
      FX.popup('LOW OXYGEN!', p.x, p.y, { color: '#ff8787', size: 28, dur: 1.6, key: 'o2', follow: { dx: 130, dy: 110 } });
      FX.flash('#ff8787', 0.12);
    } else if (e.phase === 'out') {
      FX.banner('OUT OF AIR!', { color: '#b4c2ff', stroke: '#141a46', size: 66, sub: 'zzz... the pup dozed off, drifting back to Earth', style: 'slam', dur: 2.2 });
      FX.flash('#1a0f3d', 0.45); FX.shake(0.12);
    } else if (e.phase === 'wake') {
      FX.popup('GASP! AIR!', p.x, p.y, { color: '#96f2d7', size: 28, dur: 1.3, key: 'o2', follow: { dx: 130, dy: 110 } });
      FX.burst('spark', p.x, p.y + 60, { n: 10, speed: 380, color: '#96f2d7', vx: p.vx, vy: p.vy });
    }
  });
  E.on('mute', function (e) { FX.toast(e.muted ? 'SOUND OFF  (M)' : 'SOUND ON  (M)'); });
  E.on('volume', function (e) { FX.toast('VOLUME ' + Math.round((e.volume || 0) * 100) + '%'); });
})();
