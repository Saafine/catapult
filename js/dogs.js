/* =====================================================================
 * dogs.js  (owner: Art)
 * Dog roster (data + gameplay stat multipliers) and a procedural cartoon
 * rig for drawing them: outlined body, two-bone legs (doggy-paddle while
 * flapping), breed-specific heads/ears/tails/markings, ear & tongue that
 * stream in the wind, expressions, goggles, scarf, flowing cape, sled,
 * and every visual state: glide, flap, slide, sit, tumble, towed
 * (UFO / Santa's sleigh), angel wings + halo, cold shiver, frozen in an
 * ice block, zapped (skeleton flash), heating up, fireball, splat, crater,
 * astronaut bubble helmet high in space (pops on/off with hysteresis, emits
 * helmetOn / helmetOff) and a muddy coat + falling crumbs while player.dirty > 0.
 *
 * API:
 *   DL.Dogs.list                      -> [dog]
 *   DL.Dogs.get(id)                   -> dog (falls back to list[0])
 *   DL.Dogs.init()
 *   DL.Dogs.draw(ctx, view, p, world) -> draws player p at view.player (interpolated)
 *   DL.Dogs.drawSled(ctx, view, sled) -> loose sled after takeoff (view.sled = interpolated pos)
 *   DL.Dogs.drawPortrait(canvas, id, opts) -> dog into a DOM canvas (select screen / HUD)
 *   DL.Dogs.drawDog(ctx, dog, pose)   -> raw dog in local coords (faces +x, y down, ~110u long)
 *   DL.Dogs.shade(hex, amt)           -> lighten (amt>0) / darken (amt<0)
 * pose: { t, speed, mode:'fly'|'sled'|'slide'|'stopped'|'sit'|'curl'|'ufo'|'sleigh'|'tumble'|'splat',
 *         flap 0..1, wings, heat 0..1, dizzy, expr, tint:{c:[r,g,b],a}, skeleton, frazzle, goggles:'on'|'up' }
 * ===================================================================== */
(function () {
  'use strict';
  var DL = window.DL, U = DL.U;
  var TAU = Math.PI * 2, clamp = U.clamp, lerp = U.lerp;

  // stats: multipliers used by game.js physics (1 = baseline)
  //   ramp (push/ramp speed), jump (lip kick), flap (flap strength), flapCost, stamina (max),
  //   bounce (restitution), drag, weight (gravity), freezeRes (cold resistance)
  var list = [
    {
      id: 'maple', name: 'Maple', breed: 'Siberian Husky',
      blurb: 'Born for the cold. Shrugs off Arctic winds.',
      look: { fur: '#5f6e84', fur2: '#3b4555', light: '#f4f6fa', eye: '#4fc3ff', len: 62, dep: 30, leg: 24, legW: 9, head: 20, snL: 17, snH: 9.5,
        ear: 'pointy', tail: 'curl', marks: 'husky' },
      cape: '#d7263d', scarf: '#1f9bb0',
      stats: { ramp: 1, jump: 1, flap: 1, flapCost: 1, stamina: 1, bounce: 1, drag: 1, weight: 1, freezeRes: 1.6 }
    },
    {
      id: 'biscuit', name: 'Biscuit', breed: 'Corgi',
      blurb: 'Low rider, high bouncer. Boing boing.',
      look: { fur: '#e58f35', fur2: '#c9721c', light: '#fff5e6', eye: '#3a2416', len: 64, dep: 31, leg: 13, legW: 9.5, head: 21, snL: 14, snH: 9,
        ear: 'big', tail: 'fluff', marks: 'corgi', fluff: true },
      cape: '#2a6fdb', scarf: '#e63946',
      stats: { ramp: 0.98, jump: 1, flap: 0.97, flapCost: 1.05, stamina: 1, bounce: 1.16, drag: 1.04, weight: 0.97, freezeRes: 1 }
    },
    {
      // Coco (id stays 'dash' so saved scores / last-dog picks carry over): sable corgi mix, tan coat with a
      // dark saddle and face mask, big upright ears, white chest / legs / muzzle, long white-tipped tail,
      // blue collar (scarf) and orange harness (cape)
      id: 'dash', name: 'Coco', breed: 'Corgi mix',
      blurb: 'Long, low and sable. Fastest down the ramp.',
      look: { fur: '#b8844f', fur2: '#5c3d25', light: '#f6f1ea', eye: '#2b1a0e', len: 76, dep: 29, leg: 13, legW: 9, head: 20, snL: 17, snH: 8.5,
        ear: 'big', tail: 'brush', marks: 'coco' },
      cape: '#f26b1d', scarf: '#2f86d6',
      stats: { ramp: 1.08, jump: 1.02, flap: 0.98, flapCost: 1, stamina: 0.88, bounce: 0.95, drag: 0.82, weight: 1, freezeRes: 0.8 }
    },
    {
      id: 'bruno', name: 'Bruno', breed: 'Saint Bernard',
      blurb: 'Big lungs, bigger heart. Carries cocoa.',
      look: { fur: '#fbf4e8', fur2: '#ad5527', light: '#fffaf2', eye: '#3a2416', len: 72, dep: 38, leg: 22, legW: 12, head: 25, snL: 15, snH: 12,
        ear: 'flop', tail: 'bushy', marks: 'saint', jowl: true, keg: true },
      cape: '#2b9348', scarf: '#d00000',
      stats: { ramp: 1.04, jump: 0.97, flap: 0.95, flapCost: 1.1, stamina: 1.25, bounce: 0.94, drag: 1.06, weight: 1.07, freezeRes: 1.3 }
    },
    {
      id: 'pixel', name: 'Pixel', breed: 'Pomeranian',
      blurb: 'Tiny floof, mighty flaps. Featherweight.',
      look: { fur: '#f4a24c', fur2: '#df8730', light: '#ffe0b8', eye: '#2b1a0e', len: 46, dep: 34, leg: 11, legW: 8, head: 22, snL: 9, snH: 7,
        ear: 'tiny', tail: 'plume', marks: 'pom', fluff: true, mane: true },
      cape: '#c77dff', scarf: '#06d6a0',
      stats: { ramp: 0.94, jump: 1.05, flap: 1.12, flapCost: 0.8, stamina: 1.05, bounce: 1.04, drag: 1.08, weight: 0.9, freezeRes: 0.8 }
    }
  ];

  // 1..5 display ratings for the select screen
  list.forEach(function (d) {
    var s = d.stats;
    d.ratings = {
      speed: clamp(Math.round((s.ramp * 1.2 + (2 - s.drag)) * 1.6 - 1.2), 1, 5),
      flight: clamp(Math.round((s.flap / s.flapCost) * 3.4 - 0.4), 1, 5),
      bounce: clamp(Math.round(s.bounce * 6 - 3), 1, 5),
      stamina: clamp(Math.round(s.stamina * 6.5 - 3.3), 1, 5)
    };
    d.color = d.cape;
  });

  var Dogs = (DL.Dogs = {
    list: list,
    get: function (id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return list[0]; },
    init: function () {
      // helmet visibility is decided in the simulation (postStep) so helmetOn/helmetOff fire even headless
      if (hooked || !DL.Game || !DL.Game.hooks) return;
      hooked = true;
      DL.Game.hooks.postStep.push(helmetUpdate);
      DL.Game.hooks.postStep.push(hatUpdate);
      DL.events.on('runStart', resetHelmet);
      // the Santa hat flies off at takeoff (jump or missed jump) and tumbles down onto the roof / snow
      DL.events.on('takeoff', function (e) {
        var w = DL.Game.world; if (!w) return;
        w.santaHat = { x: e.x + 18, y: e.y + 62, vx: (e.vx || 0) * 0.3, vy: Math.max(0, (e.vy || 0) * 0.25) + 420, ang: 0, spin: -5.5, landed: false, t: 0 };
        DL.events.emit('hatOff', { x: w.santaHat.x, y: w.santaHat.y });
      });
    }
  });
  var hooked = false;

  /* ================================================================ Santa hat (sim side) */
  function hatUpdate(dt, w) {
    var h = w && w.santaHat;
    if (!h || h.landed) return;
    h.t += dt;
    h.vy -= DL.CFG.GRAVITY * 0.75 * dt;
    h.vx *= Math.exp(-0.6 * dt);
    h.x += h.vx * dt; h.y += h.vy * dt; h.ang += h.spin * dt;
    var F = DL.Ramp && DL.Ramp.factory, floor = F && h.x > F.x0 && h.x < F.x1 ? F.roofY : 0;
    if (h.y <= floor + 8 && h.vy < 0) {
      h.y = floor + 8;
      if (h.vy < -260) { h.vy *= -0.25; h.vx *= 0.5; h.spin *= 0.4; }
      else { h.landed = true; h.vy = 0; h.ang = 0.35; }
    }
  }

  /* ================================================================ astronaut helmet state */
  // On at/above the SPACE milestone, off again once back below 84% of it (hysteresis so it doesn't flicker).
  var HELMET_ON_Y = DL.CFG.SPACE_Y, HELMET_OFF_Y = DL.CFG.SPACE_Y * 0.84, HELMET_POP = 0.42, HELMET_LIFT = 0.5;
  var helm = { on: false, onAt: -99, offAt: -99, spT: 0, shv: 0, told: false };
  function resetHelmet() { helm.on = false; helm.onAt = helm.offAt = -99; helm.spT = 0; helm.shv = 0; helm.told = false; }
  // (the dog no longer shivers in space: helm.shv stays 0; the helmet's air tank is player.oxygen, game.js)
  function helmetUpdate(dt, w) {
    var st = DL.Game.state, p = w && w.player;
    if (!p || (st !== 'flight' && st !== 'end')) { if (helm.on || helm.offAt > -99) resetHelmet(); return; }
    if (!helm.on && p.y >= HELMET_ON_Y && !p.crashed) {
      helm.on = true; helm.onAt = w.time;
      DL.events.emit('helmetOn', { x: p.x, y: p.y });
    } else if (helm.on && p.y < HELMET_OFF_Y) {
      helm.on = false; helm.offAt = w.time;
      DL.events.emit('helmetOff', { x: p.x, y: p.y });
    }
  }
  // -> null | { k: 0..1 put-on progress, off: 0..1 lift-off progress }
  function helmetPose(t) {
    if (helm.on) return { k: clamp((t - helm.onAt) / HELMET_POP, 0, 1), off: 0 };
    if (t - helm.offAt >= 0 && t - helm.offAt < HELMET_LIFT) return { k: 1, off: (t - helm.offAt) / HELMET_LIFT };
    return null;
  }
  Dogs.helmet = function () { return { on: helm.on, onAt: helm.onAt, offAt: helm.offAt, shiver: helm.shv }; };   // (debug / tests)

  /* ================================================================ colour */
  function parseHex(h) {
    if (h.length === 4) return [parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), parseInt(h[3] + h[3], 16)];
    var c = parseInt(h.slice(1, 7), 16);
    return [(c >> 16) & 255, (c >> 8) & 255, c & 255];
  }
  function shade(hex, amt) {
    var c = parseHex(hex), f = amt < 0 ? 0 : 255, p = Math.abs(amt);
    return '#' + c.map(function (v) { var n = Math.round((f - v) * p + v); return (n < 16 ? '0' : '') + n.toString(16); }).join('');
  }
  Dogs.shade = shade;
  var tintC = null, tintA = 0, tintKey = '', tcache = {};
  var tintKeep = false; // tint.keep: eyes, teeth and goggles stay untinted (the face still reads inside a fireball)
  function setTint(t) {
    tintKeep = !!(t && t.keep);
    if (!t || !(t.a > 0.02)) { tintC = null; return; }
    tintC = t.c; tintA = Math.round(t.a * 20) / 20; tintKey = tintC.join(',') + ':' + tintA;
  }
  function TK(hex) { return tintKeep ? hex : T(hex); }
  // every colour of the dog passes through T() so states can tint the whole dog
  function T(hex) {
    if (!tintC) return hex;
    var k = hex + '|' + tintKey, v = tcache[k];
    if (v) return v;
    var c = parseHex(hex);
    v = 'rgb(' + Math.round(lerp(c[0], tintC[0], tintA)) + ',' + Math.round(lerp(c[1], tintC[1], tintA)) + ',' + Math.round(lerp(c[2], tintC[2], tintA)) + ')';
    tcache[k] = v;
    return v;
  }
  var OL = '#2a2030';       // outline ink
  var LW = 2.4;             // outline width

  /* ================================================================ primitives */
  function fillStroke(ctx, fill, lw) {
    ctx.fillStyle = fill; ctx.fill();
    ctx.lineWidth = lw || LW; ctx.strokeStyle = T(OL); ctx.stroke();
  }
  function ell(ctx, x, y, rx, ry, rot) { ctx.beginPath(); ctx.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), rot || 0, 0, TAU); }
  // two-bone limb: a1 = angle from straight down (+ = forward/+x), a2 = bend at the knee (relative)
  function limb(ctx, x, y, a1, l1, a2, l2, w, col, paw) {
    var kx = x + Math.sin(a1) * l1, ky = y + Math.cos(a1) * l1;
    var dx = Math.sin(a1 + a2), dy = Math.cos(a1 + a2);
    var ex = kx + dx * l2, ey = ky + dy * l2;
    var pa = -(a1 + a2), px = ex + dx * 1.5, py = ey + dy * 1.5;
    var w1 = w * 1.3, w2 = w * 0.86;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // outline pass
    ctx.strokeStyle = T(OL);
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(kx, ky); ctx.lineWidth = w1 + LW * 2; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(kx, ky); ctx.lineTo(ex, ey); ctx.lineWidth = w2 + LW * 2; ctx.stroke();
    ell(ctx, px, py, w * 0.74 + LW, w * 0.52 + LW, pa); ctx.fillStyle = T(OL); ctx.fill();
    // fill pass
    ctx.strokeStyle = T(col);
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(kx, ky); ctx.lineWidth = w1; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(kx, ky); ctx.lineTo(ex, ey); ctx.lineWidth = w2; ctx.stroke();
    ell(ctx, px, py, w * 0.74, w * 0.52, pa); ctx.fillStyle = T(paw); ctx.fill();
    // toes
    ctx.save(); ctx.translate(px, py); ctx.rotate(pa);
    ctx.strokeStyle = T(OL); ctx.lineWidth = 1.1; ctx.globalAlpha = 0.6;
    ctx.beginPath(); ctx.moveTo(-w * 0.22, w * 0.18); ctx.lineTo(-w * 0.22, w * 0.5); ctx.moveTo(w * 0.18, w * 0.18); ctx.lineTo(w * 0.18, w * 0.5); ctx.stroke();
    ctx.restore();
  }
  function maple(ctx, s) {
    var P = [[0, -22], [5, -12], [11, -15], [9, -4], [19, -10], [16, -2], [22, 2], [12, 6], [13, 12], [3, 9], [2, 20], [-2, 20], [-3, 9], [-13, 12], [-12, 6], [-22, 2], [-16, -2], [-19, -10], [-9, -4], [-11, -15], [-5, -12]];
    ctx.beginPath();
    for (var i = 0; i < P.length; i++) { if (i) ctx.lineTo(P[i][0] * s, P[i][1] * s); else ctx.moveTo(P[i][0] * s, P[i][1] * s); }
    ctx.closePath();
  }

  /* ================================================================ parts */
  function bodyPath(ctx, L, D) {
    ctx.beginPath();
    ctx.moveTo(-L, -D * 0.15);
    ctx.bezierCurveTo(-L * 0.98, -D * 1.05, L * 0.1, -D * 1.12, L * 0.68, -D * 0.98);
    ctx.bezierCurveTo(L * 1.12, -D * 0.85, L * 1.12, D * 0.62, L * 0.62, D * 0.88);
    ctx.bezierCurveTo(L * 0.15, D * 1.08, -L * 0.5, D * 1.02, -L * 0.86, D * 0.72);
    ctx.bezierCurveTo(-L * 1.08, D * 0.45, -L * 1.06, D * 0.05, -L, -D * 0.15);
    ctx.closePath();
  }

  function drawCape(ctx, dog, P, L, D) {
    var t = P.t, sp = clamp((P.speed || 0) / 2200, 0, 1), flap = P.flap || 0;
    var len = (34 + 30 * sp) * (P.capeLen || 1), N = 14;
    var ax = L * 0.6, span = L * 1.6 + len;
    var fr = 9 + sp * 9, top = [], bot = [];
    var hang = P.capeHang || 0;
    for (var i = 0; i <= N; i++) {
      var u = i / N, x = ax - u * span, back = clamp((L * 0.6 - x) / span, 0, 1);
      var tail = clamp((-L * 0.8 - x) / (len + L * 0.2), 0, 1);       // 0 over the body, 1 at the free end
      var amp = (2 + 10 * (1 - sp * 0.4)) * tail;
      var w1 = Math.sin(t * fr - u * 6.2) * amp, w2 = Math.sin(t * fr - u * 6.2 - 0.8) * amp * 1.15;
      var droop = ((1 - sp) * 34 + hang) * tail * tail, lift = -flap * 22 * tail * tail;
      var yt = -D * 1.04 - 3 * back - 6 * tail, yb = lerp(-D * 0.05, -D * 0.3, clamp(back * 2.2, 0, 1)) + 30 * Math.pow(tail, 1.3);
      top.push([x, yt + w1 + droop + lift]);
      bot.push([x - tail * 6, yb + w2 + droop + lift]);
    }
    ctx.beginPath();
    ctx.moveTo(top[0][0], top[0][1]);
    for (i = 1; i <= N; i++) ctx.lineTo(top[i][0], top[i][1]);
    // scalloped trailing edge
    var e0 = top[N], e1 = bot[N];
    ctx.quadraticCurveTo(e0[0] - 7, (e0[1] * 2 + e1[1]) / 3, (e0[0] + e1[0]) / 2 - 2, (e0[1] + e1[1]) / 2);
    ctx.quadraticCurveTo(e1[0] - 7, (e0[1] + e1[1] * 2) / 3, e1[0], e1[1]);
    for (i = N - 1; i >= 0; i--) ctx.lineTo(bot[i][0], bot[i][1]);
    ctx.closePath();
    var g = ctx.createLinearGradient(0, -D * 1.1, 0, D * 0.6 + 20);
    g.addColorStop(0, T(shade(dog.cape, 0.12))); g.addColorStop(1, T(shade(dog.cape, -0.3)));
    fillStroke(ctx, g);
    // folds
    ctx.strokeStyle = T(shade(dog.cape, -0.42)); ctx.lineWidth = 1.6; ctx.lineCap = 'round';
    ctx.beginPath();
    for (var f = 0; f < 2; f++) {
      var fk = 0.38 + f * 0.24;
      for (i = 2; i <= N - 1; i++) {
        var a = top[i], b = bot[i], m = [lerp(a[0], b[0], fk), lerp(a[1], b[1], fk) + Math.sin(t * fr - i * 0.6 + f) * 1.5];
        if (i === 2) ctx.moveTo(m[0], m[1]); else ctx.lineTo(m[0], m[1]);
      }
    }
    ctx.globalAlpha = 0.55; ctx.stroke(); ctx.globalAlpha = 1;
    // highlight along the top hem
    ctx.strokeStyle = T(shade(dog.cape, 0.35)); ctx.lineWidth = 1.8;
    ctx.beginPath(); ctx.moveTo(top[1][0], top[1][1] + 2); for (i = 2; i < N; i++) ctx.lineTo(top[i][0], top[i][1] + 2); ctx.stroke();
    // maple leaf emblem
    var mi = 9, mt = top[mi], mb = bot[mi];
    ctx.save();
    ctx.translate((mt[0] + mb[0]) / 2, (mt[1] + mb[1]) / 2);
    ctx.rotate(Math.atan2(top[mi + 1][1] - top[mi - 1][1], top[mi + 1][0] - top[mi - 1][0]) + Math.PI);
    maple(ctx, 0.46); ctx.fillStyle = T('#ffffff'); ctx.fill();
    ctx.restore();
  }

  function drawScarfTails(ctx, dog, P, L, D) {
    var t = P.t, sp = clamp((P.speed || 0) / 2000, 0.1, 1), fr = 12 + sp * 10;
    var x0 = L * 0.62, y0 = -D * 0.55;
    for (var k = 0; k < 2; k++) {
      var len = 16 + k * 6, N = 5, pts = [];
      for (var i = 0; i <= N; i++) {
        var u = i / N;
        pts.push([x0 - u * len - k * 3, y0 + k * 5 + Math.sin(t * fr - u * 5 + k) * 4 * u + (1 - sp) * 16 * u * u]);
      }
      ctx.beginPath();
      for (i = 0; i <= N; i++) ctx.lineTo(pts[i][0], pts[i][1] - 3.5 * (1 - i / N * 0.3));
      for (i = N; i >= 0; i--) ctx.lineTo(pts[i][0], pts[i][1] + 3.5 * (1 - i / N * 0.3));
      ctx.closePath();
      fillStroke(ctx, T(k ? shade(dog.scarf, -0.15) : dog.scarf), 2);
    }
  }

  function drawTail(ctx, L, D, lk, P) {
    var t = P.t, wag = Math.sin(t * (P.wagF || 14)) * (P.wag == null ? 0.25 : P.wag);
    var stream = clamp((P.speed || 0) / 2200, 0, 1);
    ctx.save();
    ctx.translate(-L * 0.92, -D * 0.4);
    ctx.lineCap = 'round';
    function thick(path, w, col) {
      path(); ctx.strokeStyle = T(OL); ctx.lineWidth = w + LW * 2; ctx.stroke();
      path(); ctx.strokeStyle = T(col); ctx.lineWidth = w; ctx.stroke();
    }
    switch (lk.tail) {
      case 'curl':
        ctx.rotate(wag * 0.6);
        thick(function () { ctx.beginPath(); ctx.moveTo(0, 0); ctx.bezierCurveTo(-14, -6, -18, -26, -2, -30); ctx.quadraticCurveTo(8, -30, 8, -22); }, 11, lk.fur);
        ctx.beginPath(); ctx.moveTo(-10, -12); ctx.bezierCurveTo(-14, -22, -8, -28, -2, -28); ctx.strokeStyle = T(lk.light); ctx.lineWidth = 4; ctx.stroke();
        break;
      case 'fluff':
        ctx.rotate(wag);
        ell(ctx, -3, 0, 10, 9); fillStroke(ctx, T(lk.fur));
        ell(ctx, -6, 3, 6, 5); ctx.fillStyle = T(lk.light); ctx.fill();
        break;
      case 'thin':
        var a = lerp(0.25, -0.05, stream) + wag * 0.8;
        thick(function () { ctx.beginPath(); ctx.moveTo(0, 0); ctx.quadraticCurveTo(-20, 4 + a * 30, -38, -4 + a * 40); }, 5, lk.fur);
        break;
      case 'brush': {
        // long low-hung brush tail with a white tip; lifts out behind in the wind
        var b = lerp(0.55, 0.0, stream) + wag * 0.7;
        ctx.rotate(b);
        ctx.beginPath(); ctx.moveTo(2, -6); ctx.quadraticCurveTo(-20, -9, -40, 2); ctx.quadraticCurveTo(-42, 8, -36, 9);
        ctx.quadraticCurveTo(-18, 9, 2, 6); ctx.closePath();
        fillStroke(ctx, T(lk.fur));
        ctx.beginPath(); ctx.moveTo(0, -5); ctx.quadraticCurveTo(-18, -8, -34, -2); ctx.quadraticCurveTo(-18, -3, 0, -1); ctx.closePath();
        ctx.fillStyle = T(lk.fur2); ctx.globalAlpha = 0.6; ctx.fill(); ctx.globalAlpha = 1;
        ctx.beginPath(); ctx.moveTo(-31, -1); ctx.quadraticCurveTo(-38, -1, -40, 2); ctx.quadraticCurveTo(-42, 8, -36, 9); ctx.quadraticCurveTo(-32, 7, -31, -1); ctx.closePath();
        ctx.fillStyle = T(lk.light); ctx.fill();
        break;
      }
      case 'bushy':
        ctx.rotate(lerp(0.5, 0.05, stream) + wag);
        ctx.beginPath(); ctx.moveTo(2, -6); ctx.quadraticCurveTo(-22, -10, -38, 4); ctx.quadraticCurveTo(-30, 12, -20, 9); ctx.quadraticCurveTo(-8, 10, 2, 6); ctx.closePath();
        fillStroke(ctx, T(lk.fur2));
        ctx.beginPath(); ctx.moveTo(-26, 2); ctx.quadraticCurveTo(-34, 4, -36, 3); ctx.lineTo(-30, 9); ctx.closePath(); ctx.fillStyle = T('#ffffff'); ctx.fill();
        break;
      case 'plume':
        ctx.rotate(wag * 0.5);
        ctx.beginPath(); ctx.moveTo(4, 2); ctx.bezierCurveTo(-10, -30, 20, -36, 32, -24); ctx.bezierCurveTo(26, -14, 14, -8, 8, 4); ctx.closePath();
        fillStroke(ctx, T(lk.light));
        for (var k = 0; k < 4; k++) { ell(ctx, 6 + k * 6, -18 - Math.sin(k) * 4, 7, 6); ctx.fillStyle = T(lk.light); ctx.fill(); }
        break;
    }
    ctx.restore();
  }

  function drawMarkings(ctx, lk, L, D) {
    ctx.save();
    bodyPath(ctx, L, D); ctx.clip();
    switch (lk.marks) {
      case 'husky':
        ell(ctx, -L * 0.1, -D * 0.75, L * 1.0, D * 0.55); ctx.fillStyle = T(lk.fur2); ctx.fill();
        ell(ctx, L * 0.15, D * 0.75, L * 0.85, D * 0.5); ctx.fillStyle = T(lk.light); ctx.fill();
        break;
      case 'corgi':
        ell(ctx, L * 0.35, D * 0.65, L * 0.75, D * 0.55); ctx.fillStyle = T(lk.light); ctx.fill();
        ell(ctx, L * 0.85, 0, L * 0.3, D * 0.8); ctx.fillStyle = T(lk.light); ctx.fill();
        break;
      case 'dox':
        ell(ctx, L * 0.55, D * 0.6, L * 0.4, D * 0.45); ctx.fillStyle = T(lk.light); ctx.fill();
        ell(ctx, 0, -D * 0.9, L * 1.1, D * 0.45); ctx.fillStyle = T(lk.fur2); ctx.globalAlpha = 0.5; ctx.fill(); ctx.globalAlpha = 1;
        break;
      case 'coco':
        // dark sable saddle, white chest bib + belly
        ell(ctx, -L * 0.15, -D * 0.92, L * 1.0, D * 0.55); ctx.fillStyle = T(lk.fur2); ctx.globalAlpha = 0.85; ctx.fill(); ctx.globalAlpha = 1;
        ell(ctx, L * 0.82, D * 0.2, L * 0.3, D * 0.78); ctx.fillStyle = T(lk.light); ctx.fill();
        ell(ctx, L * 0.3, D * 0.95, L * 0.6, D * 0.32); ctx.fill();
        break;
      case 'saint':
        ctx.beginPath(); ctx.moveTo(-L * 1.1, -D * 1.1); ctx.lineTo(L * 0.45, -D * 1.1);
        ctx.bezierCurveTo(L * 0.55, -D * 0.2, L * 0.1, D * 0.05, -L * 0.2, -D * 0.1);
        ctx.bezierCurveTo(-L * 0.5, D * 0.2, -L * 0.8, D * 0.5, -L * 1.1, D * 0.2); ctx.closePath();
        ctx.fillStyle = T(lk.fur2); ctx.fill();
        break;
      case 'pom':
        ell(ctx, L * 0.6, D * 0.3, L * 0.55, D * 0.75); ctx.fillStyle = T(lk.light); ctx.fill();
        break;
    }
    // soft top light / belly shade
    var g = ctx.createLinearGradient(0, -D, 0, D);
    g.addColorStop(0, 'rgba(255,255,255,0.16)'); g.addColorStop(0.5, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(20,10,40,0.14)');
    ctx.fillStyle = g; ctx.fillRect(-L * 1.2, -D * 1.2, L * 2.4, D * 2.4);
    ctx.restore();
  }

  function drawFluffBack(ctx, lk, L, D) {
    // fur tufts along the back / chest mane
    ctx.fillStyle = T(lk.fur);
    var n = lk.mane ? 6 : 4;
    for (var i = 0; i < n; i++) {
      var u = i / (n - 1), x = lerp(-L * 0.8, L * 0.5, u), y = -D * (0.9 + Math.sin(u * Math.PI) * 0.12);
      ell(ctx, x, y, 7, 5.5, -0.3); ctx.fill();
    }
    if (lk.mane) {
      ctx.fillStyle = T(lk.light);
      for (i = 0; i < 4; i++) { ell(ctx, L * 0.78 + Math.sin(i) * 3, -D * 0.3 + i * 8, 8, 7); ctx.fill(); }
    }
  }

  /* ---------------------------------------------------------- head */
  function drawEar(ctx, lk, R, P, far) {
    var t = P.t, sp = clamp((P.speed || 0) / 2200, 0, 1), lift = P.earLift || 0;
    var zg = P.zeroG || 0;          // inside the space helmet: no wind, ears squash a little and float
    var eb = P.earBack || 0;        // shivering: ears pinned back, trembling
    if (zg) { sp *= 1 - zg; lift *= 1 - zg; }
    ctx.save();
    var base = far ? 0.85 : 1;
    var furC = far ? shade(lk.fur2, -0.15) : (lk.marks === 'saint' ? lk.fur2 : lk.marks === 'husky' ? lk.fur2 : lk.fur);
    switch (lk.ear) {
      case 'pointy': case 'big': case 'tiny': {
        var eh = lk.ear === 'big' ? 1.35 : lk.ear === 'tiny' ? 0.62 : 1.1, ew = lk.ear === 'big' ? 0.62 : lk.ear === 'tiny' ? 0.4 : 0.5;
        ctx.translate(far ? -R * 0.5 : -R * 0.18, -R * 0.72);
        ctx.rotate(-0.25 - sp * 0.55 + lift * 0.3 + Math.sin(t * 9) * 0.05 * (P.flap || 0) - zg * (0.2 + Math.sin(t * 1.7 + (far ? 1 : 0)) * 0.08)
          - eb * (0.62 + Math.sin(t * 47 + (far ? 1 : 0)) * 0.07));
        ctx.scale(base, base * (1 - zg * (lk.ear === 'big' ? 0.3 : 0.18)));
        ctx.beginPath(); ctx.moveTo(-R * ew, R * 0.25); ctx.quadraticCurveTo(-R * ew * 0.6, -R * eh * 0.6, -R * 0.05, -R * eh);
        ctx.quadraticCurveTo(R * ew * 0.5, -R * eh * 0.5, R * ew * 0.9, R * 0.2); ctx.closePath();
        fillStroke(ctx, T(furC));
        if (!far) {
          ctx.beginPath(); ctx.moveTo(-R * ew * 0.45, R * 0.12); ctx.quadraticCurveTo(-R * ew * 0.3, -R * eh * 0.45, -R * 0.05, -R * eh * 0.72);
          ctx.quadraticCurveTo(R * ew * 0.25, -R * eh * 0.35, R * ew * 0.45, R * 0.12); ctx.closePath();
          ctx.fillStyle = T('#f4a8b8'); ctx.fill();
        }
        break;
      }
      case 'flop': case 'long': {
        var lng = lk.ear === 'long' ? 1.55 : 1.15, wd = lk.ear === 'long' ? 0.5 : 0.62;
        ctx.translate(far ? -R * 0.45 : -R * 0.2, -R * 0.45);
        var swing = 0.15 + sp * 1.05 + lift + Math.sin(t * (6 + sp * 10)) * (0.1 + sp * 0.12);
        if (zg) swing = lerp(swing, 2.6 + Math.sin(t * 1.6 + (far ? 1.2 : 0)) * 0.14, zg);   // zero-g: ears drift up
        if (eb) swing = lerp(swing, 1.5 + Math.sin(t * 47 + (far ? 1.2 : 0)) * 0.08, eb * 0.85);   // pressed back along the neck
        ctx.rotate(swing);
        ctx.scale(base * (1 - zg * 0.12), base * (1 - zg * 0.3));
        ctx.beginPath(); ctx.moveTo(-R * wd * 0.5, 0);
        ctx.bezierCurveTo(-R * wd * 1.1, R * lng * 0.5, -R * wd * 0.6, R * lng, 0, R * lng);
        ctx.bezierCurveTo(R * wd * 0.7, R * lng, R * wd * 0.8, R * lng * 0.4, R * wd * 0.5, 0);
        ctx.closePath();
        fillStroke(ctx, T(far ? shade(lk.fur2, -0.2) : lk.fur2));
        break;
      }
    }
    ctx.restore();
  }

  function drawEye(ctx, lk, R, P) {
    var ex = R * 0.36, ey = -R * 0.2, er = R * 0.27, ex2 = P.expr || 'open';
    if (ex2 === 'open' && P.blink) ex2 = 'blink';
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = T(OL); ctx.lineWidth = 2.6;
    switch (ex2) {
      case 'happy':
        ctx.beginPath(); ctx.arc(ex, ey + er * 0.35, er * 0.75, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke(); break;
      case 'blink':
        ctx.beginPath(); ctx.moveTo(ex - er * 0.8, ey + er * 0.1); ctx.quadraticCurveTo(ex, ey + er * 0.5, ex + er * 0.8, ey + er * 0.1); ctx.stroke(); break;
      case 'sleep':
        // peacefully closed: a relaxed lid curve with two little lashes
        ctx.beginPath(); ctx.moveTo(ex - er * 0.85, ey + er * 0.05); ctx.quadraticCurveTo(ex, ey + er * 0.75, ex + er * 0.85, ey + er * 0.05); ctx.stroke();
        ctx.lineWidth = 1.8; ctx.beginPath();
        ctx.moveTo(ex - er * 0.25, ey + er * 0.55); ctx.lineTo(ex - er * 0.38, ey + er * 0.85);
        ctx.moveTo(ex + er * 0.3, ey + er * 0.52); ctx.lineTo(ex + er * 0.42, ey + er * 0.82); ctx.stroke(); break;
      case 'squeeze':
        ctx.beginPath(); ctx.moveTo(ex - er * 0.7, ey - er * 0.6); ctx.lineTo(ex + er * 0.5, ey); ctx.lineTo(ex - er * 0.7, ey + er * 0.6); ctx.stroke(); break;
      case 'x':
        ctx.beginPath(); ctx.moveTo(ex - er * 0.6, ey - er * 0.6); ctx.lineTo(ex + er * 0.6, ey + er * 0.6); ctx.moveTo(ex + er * 0.6, ey - er * 0.6); ctx.lineTo(ex - er * 0.6, ey + er * 0.6); ctx.stroke(); break;
      case 'dizzy': {
        ctx.beginPath();
        var sp0 = (P.t || 0) * 8;
        for (var a = 0; a < 12; a += 0.4) { var r = er * a / 12; ctx.lineTo(ex + Math.cos(a + sp0) * r, ey + Math.sin(a + sp0) * r); }
        ctx.lineWidth = 2; ctx.stroke(); break;
      }
      default: {
        var big = ex2 === 'wide' ? 1.25 : 1, pupil = ex2 === 'wide' ? 0.36 : 0.62;
        ell(ctx, ex, ey, er * 0.85 * big, er * big); fillStroke(ctx, TK('#ffffff'), 2);
        var look = P.look || 0;
        var irisCol = lk.eye || '#3a2416';
        ell(ctx, ex + er * 0.25 + look, ey + er * 0.05, er * 0.55 * pupil / 0.62, er * 0.68 * pupil / 0.62);
        ctx.fillStyle = TK(irisCol); ctx.fill();
        if (lk.eye && lk.eye !== '#3a2416' && lk.eye !== '#2b1a0e') { ell(ctx, ex + er * 0.3 + look, ey + er * 0.08, er * 0.28 * pupil / 0.62, er * 0.36 * pupil / 0.62); ctx.fillStyle = T('#14181f'); ctx.fill(); }
        ell(ctx, ex + er * 0.05 + look, ey - er * 0.35, er * 0.22, er * 0.22); ctx.fillStyle = '#ffffff'; ctx.fill();
        if (ex2 === 'squint') {
          // determined lid
          ctx.beginPath(); ctx.moveTo(ex - er * 1.1, ey - er * 1.1); ctx.lineTo(ex + er * 1.1, ey - er * 0.35); ctx.lineTo(ex + er * 1.1, ey - er * 1.4); ctx.lineTo(ex - er * 1.1, ey - er * 1.4); ctx.closePath();
          ctx.fillStyle = T(lk.marks === 'saint' ? lk.fur2 : lk.marks === 'husky' ? lk.light : lk.fur); ctx.fill();
          ctx.beginPath(); ctx.moveTo(ex - er * 1.0, ey - er * 1.05); ctx.lineTo(ex + er * 1.0, ey - er * 0.4); ctx.stroke();
        }
      }
    }
    // eyebrow
    var brow = P.brow || 0;
    ctx.strokeStyle = T(OL); ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(ex - er * 0.8, ey - er * 1.35 - brow * er * 0.3); ctx.lineTo(ex + er * 0.7, ey - er * 1.35 + brow * er * 0.5); ctx.stroke();
  }

  function drawMouth(ctx, lk, R, P, mx, my, rx, ry) {
    var m = P.mouth || 'smile', t = P.t || 0, sp = clamp((P.speed || 0) / 2200, 0, 1);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (m === 'grin' || m === 'pant') {
      // open mouth with tongue (streams back in the wind)
      ctx.beginPath();
      ctx.moveTo(mx - rx * 0.1, my + ry * 0.55);
      ctx.quadraticCurveTo(mx + rx * 0.45, my + ry * 0.75, mx + rx * 0.8, my + ry * 0.45);
      ctx.quadraticCurveTo(mx + rx * 0.4, my + ry * 1.9, mx - rx * 0.1, my + ry * 0.55);
      fillStroke(ctx, T('#6b1f2e'), 2);
      var flutter = Math.sin(t * (m === 'pant' ? 14 : 24)) * (m === 'pant' ? 1.5 : 3 * sp);
      var tl = m === 'pant' ? 1.0 : lerp(0.9, 1.5, sp);
      var ta = lerp(0.35, 1.25, m === 'pant' ? 0.1 : sp);
      ctx.save(); ctx.translate(mx + rx * 0.15, my + ry * 1.05); ctx.rotate(ta);
      ctx.beginPath(); ctx.moveTo(-ry * 0.35, -ry * 0.2); ctx.quadraticCurveTo(-ry * 0.5, ry * tl, 0, ry * tl * 1.1 + flutter); ctx.quadraticCurveTo(ry * 0.5, ry * tl, ry * 0.35, -ry * 0.2); ctx.closePath();
      fillStroke(ctx, T('#ff7a93'), 1.8);
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, ry * tl * 0.7); ctx.strokeStyle = T('#d94f6c'); ctx.lineWidth = 1.2; ctx.stroke();
      ctx.restore();
    } else if (m === 'o') {
      ell(ctx, mx + rx * 0.3, my + ry * 1.05, ry * 0.32, ry * 0.42); fillStroke(ctx, T('#4a1622'), 2);
    } else if (m === 'chatter') {
      // chattering teeth: the lower row snaps up and down fast
      var jaw = Math.abs(Math.sin(t * 38)) * ry * 0.34 * (P.chatK || 1);
      var x0 = mx - rx * 0.08, x1 = mx + rx * 0.72, yt = my + ry * 0.55, th = ry * 0.24;
      ctx.beginPath(); ctx.moveTo(x0, yt); ctx.lineTo(x1, yt - ry * 0.06); ctx.lineTo(x1 - rx * 0.04, yt + th * 2 + jaw); ctx.lineTo(x0 + rx * 0.04, yt + th * 2 + jaw); ctx.closePath();
      fillStroke(ctx, T('#4a1622'), 2);
      ctx.fillStyle = T('#ffffff'); ctx.strokeStyle = T(OL); ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(x0, yt); ctx.lineTo(x1, yt - ry * 0.06); ctx.lineTo(x1, yt - ry * 0.06 + th); ctx.lineTo(x0, yt + th); ctx.closePath(); ctx.fill(); ctx.stroke();
      var yl = yt + th + jaw;
      ctx.beginPath(); ctx.moveTo(x0 + rx * 0.04, yl); ctx.lineTo(x1 - rx * 0.04, yl - ry * 0.04); ctx.lineTo(x1 - rx * 0.04, yl + th - ry * 0.04); ctx.lineTo(x0 + rx * 0.04, yl + th); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath();
      for (var q = 1; q < 4; q++) { var qx = lerp(x0, x1, q / 4); ctx.moveTo(qx, yt - ry * 0.02 * q); ctx.lineTo(qx, yt + th - ry * 0.02 * q); ctx.moveTo(qx, yl - ry * 0.01 * q); ctx.lineTo(qx, yl + th - ry * 0.01 * q); }
      ctx.stroke();
    } else if (m === 'grit') {
      ctx.beginPath(); ctx.moveTo(mx - rx * 0.1, my + ry * 0.62); ctx.lineTo(mx + rx * 0.75, my + ry * 0.55); ctx.lineTo(mx + rx * 0.7, my + ry * 1.05); ctx.lineTo(mx - rx * 0.05, my + ry * 1.05); ctx.closePath();
      fillStroke(ctx, TK('#ffffff'), 2);
      ctx.beginPath(); for (var k = 1; k < 4; k++) { var xx = lerp(mx - rx * 0.05, mx + rx * 0.72, k / 4); ctx.moveTo(xx, my + ry * 0.6); ctx.lineTo(xx, my + ry * 1.03); } ctx.strokeStyle = T(OL); ctx.lineWidth = 1.2; ctx.stroke();
    } else {
      ctx.beginPath(); ctx.moveTo(mx - rx * 0.05, my + ry * 0.6); ctx.quadraticCurveTo(mx + rx * 0.35, my + ry * 1.0, mx + rx * 0.72, my + ry * 0.5);
      ctx.strokeStyle = T(OL); ctx.lineWidth = 2; ctx.stroke();
    }
  }

  function drawSantaHat(ctx, R, sway) {
    var tipX = -R * 1.25 + sway * R * 0.18, tipY = -R * 1.42 + Math.abs(sway) * R * 0.08;
    ctx.beginPath();
    ctx.moveTo(-R * 0.86, -R * 0.74);
    ctx.quadraticCurveTo(-R * 0.95, -R * 1.25, tipX, tipY);
    ctx.quadraticCurveTo(R * 0.25, -R * 2.25, R * 0.72, -R * 0.84);
    ctx.closePath();
    var g = ctx.createLinearGradient(0, -R * 2, 0, -R * 0.7);
    g.addColorStop(0, T('#f03e3e')); g.addColorStop(1, T('#b0151c'));
    fillStroke(ctx, g, 2.2);
    ell(ctx, -R * 0.06, -R * 0.8, R * 0.98, R * 0.27, -0.06); fillStroke(ctx, T('#ffffff'), 2.2);
    ctx.fillStyle = T('#e3eaf3'); ell(ctx, -R * 0.06, -R * 0.72, R * 0.86, R * 0.1, -0.06); ctx.fill();
    ell(ctx, tipX, tipY, R * 0.3, R * 0.3); fillStroke(ctx, T('#ffffff'), 2.2);
  }
  Dogs._drawSantaHat = drawSantaHat;

  function drawHead(ctx, dog, P) {
    var lk = dog.look, R = lk.head, sn = lk.snL, sh = lk.snH;
    // far ear
    drawEar(ctx, lk, R, P, true);
    // skull
    var skullC = lk.marks === 'saint' ? lk.fur : lk.marks === 'husky' ? lk.fur2 : lk.fur;
    ell(ctx, 0, 0, R * 1.02, R * 0.95);
    var hg = ctx.createRadialGradient(-R * 0.3, -R * 0.45, R * 0.1, 0, 0, R * 1.1);
    hg.addColorStop(0, T(shade(skullC, 0.14))); hg.addColorStop(1, T(skullC));
    fillStroke(ctx, hg);
    // cheek fluff
    if (lk.fluff || lk.mane) {
      ctx.fillStyle = T(lk.marks === 'corgi' ? lk.light : lk.fur);
      for (var i = 0; i < 4; i++) { ell(ctx, -R * 0.55 + i * R * 0.18, R * 0.62 + Math.sin(i * 2) * 2, R * 0.28, R * 0.24); ctx.fill(); }
    }
    // head markings
    ctx.save(); ell(ctx, 0, 0, R * 1.02, R * 0.95); ctx.clip();
    if (lk.marks === 'husky') {
      ctx.fillStyle = T(lk.light);
      ctx.beginPath(); ctx.moveTo(R * 1.1, -R * 0.55); ctx.quadraticCurveTo(R * 0.2, -R * 0.6, R * 0.05, -R * 0.05);
      ctx.quadraticCurveTo(-R * 0.2, R * 0.5, -R * 0.7, R * 0.6); ctx.lineTo(-R * 0.3, R * 1.2); ctx.lineTo(R * 1.2, R * 1.2); ctx.closePath(); ctx.fill();
      ell(ctx, R * 0.25, -R * 0.62, R * 0.16, R * 0.1); ctx.fill();
    } else if (lk.marks === 'corgi') {
      ctx.fillStyle = T(lk.light);
      ctx.beginPath(); ctx.moveTo(R * 0.55, -R * 1.1); ctx.quadraticCurveTo(R * 0.3, -R * 0.3, R * 0.7, R * 0.05); ctx.lineTo(R * 1.2, R * 1.2); ctx.lineTo(-R * 0.1, R * 1.2);
      ctx.quadraticCurveTo(R * 0.1, R * 0.3, R * 0.25, -R * 1.1); ctx.closePath(); ctx.fill();
    } else if (lk.marks === 'saint') {
      ctx.fillStyle = T(lk.fur2);
      ell(ctx, -R * 0.35, -R * 0.35, R * 0.75, R * 0.62); ctx.fill();
      ctx.fillStyle = T(lk.fur);
      ctx.beginPath(); ctx.moveTo(R * 0.15, -R * 1.1); ctx.quadraticCurveTo(R * 0.05, -R * 0.4, R * 0.15, 0); ctx.lineTo(R * 0.5, 0); ctx.quadraticCurveTo(R * 0.4, -R * 0.5, R * 0.45, -R * 1.1); ctx.closePath(); ctx.fill();
      // dark eye mask
      ell(ctx, R * 0.36, -R * 0.2, R * 0.42, R * 0.36); ctx.fillStyle = T('#4a2414'); ctx.globalAlpha = 0.85; ctx.fill(); ctx.globalAlpha = 1;
    } else if (lk.marks === 'pom') {
      ell(ctx, R * 0.55, R * 0.35, R * 0.55, R * 0.45); ctx.fillStyle = T(lk.light); ctx.fill();
    } else if (lk.marks === 'coco') {
      // dark crown + mask around the eye, white chin / throat
      ell(ctx, -R * 0.15, -R * 0.75, R * 0.85, R * 0.45, 0.15); ctx.fillStyle = T(lk.fur2); ctx.globalAlpha = 0.7; ctx.fill();
      ell(ctx, R * 0.38, -R * 0.22, R * 0.42, R * 0.34, -0.2); ctx.globalAlpha = 0.85; ctx.fill(); ctx.globalAlpha = 1;
      ell(ctx, R * 0.55, R * 0.7, R * 0.6, R * 0.32); ctx.fillStyle = T(lk.light); ctx.fill();
    } else if (lk.marks === 'dox') {
      ell(ctx, R * 0.5, R * 0.45, R * 0.6, R * 0.35); ctx.fillStyle = T(lk.light); ctx.fill();
      ell(ctx, R * 0.45, -R * 0.5, R * 0.1, R * 0.08); ctx.fill();
    }
    if (P.dirt > 0.02) drawMud(ctx, HEAD_MUD, R, R, R, P.dirt, -R * 1.1, -R * 1.1, R * 2.2, R * 2.2);
    ctx.restore();
    // muzzle
    var mx = R * 0.62 + sn * 0.45, my = R * 0.3, rx = sn * 0.62 + R * 0.2, ry = sh;
    var muzC = lk.marks === 'dox' ? lk.light : lk.marks === 'saint' || lk.marks === 'husky' || lk.marks === 'corgi' ? lk.light : lk.light;
    if (lk.jowl) { ell(ctx, mx - rx * 0.1, my + ry * 0.75, rx * 0.72, ry * 0.75); fillStroke(ctx, T(muzC)); }
    ell(ctx, mx, my, rx, ry, 0.05); fillStroke(ctx, T(muzC));
    // cover the muzzle/skull seam
    ell(ctx, mx - rx * 0.62, my - ry * 0.1, ry * 0.9, ry * 0.85); ctx.fillStyle = T(muzC); ctx.fill();
    if (P.dirt > 0.02) { mudBlob(ctx, mx - rx * 0.25, my - ry * 0.3, ry * 0.42, 1); ctx.fillStyle = 'rgba(96,64,36,' + (0.7 * P.dirt).toFixed(3) + ')'; ctx.fill(); }
    drawMouth(ctx, lk, R, P, mx, my, rx, ry);
    // nose
    ctx.beginPath();
    var nx = mx + rx * 0.88, ny = my - ry * 0.42;
    ctx.moveTo(nx - 5.5, ny - 2.5); ctx.quadraticCurveTo(nx + 2, ny - 6, nx + 6, ny - 1); ctx.quadraticCurveTo(nx + 4, ny + 5, nx - 1, ny + 4); ctx.quadraticCurveTo(nx - 7, ny + 2, nx - 5.5, ny - 2.5);
    ctx.fillStyle = T('#1d1820'); ctx.fill();
    ell(ctx, nx - 0.5, ny - 2.2, 2.2, 1.2, -0.3); ctx.fillStyle = 'rgba(255,255,255,0.75)'; ctx.fill();
    if ((P.shiver || 0) > 0.3) drawNoseIcicle(ctx, nx, ny, R, (P.shiver - 0.3) / 0.7);
    // whisker dots
    ctx.fillStyle = T(shade(muzC, -0.35));
    for (i = 0; i < 3; i++) { ell(ctx, mx + rx * (0.05 + i * 0.18), my + ry * 0.05 - i * 1.2, 0.9, 0.9); ctx.fill(); }
    // blush
    ell(ctx, R * 0.15, R * 0.38, R * 0.2, R * 0.12); ctx.fillStyle = 'rgba(255,120,150,0.28)'; ctx.fill();
    // eye + goggles
    var gog = P.goggles || 'on';
    drawEye(ctx, lk, R, P);
    if (gog !== 'none') drawGoggles(ctx, dog, R, gog);
    // near ear on top
    drawEar(ctx, lk, R, P, false);
    if ((P.bubble || 0) > 0.02) drawSnoreBubble(ctx, nx, ny, R, P.bubble);
  }
  // sleeping (out of air): a snot bubble swelling off the nose (head coords), k 0..1
  function drawSnoreBubble(ctx, nx, ny, R, k) {
    var r = R * (0.08 + 0.34 * k), bx = nx + r * 0.75, by = ny + r * 0.55;
    ctx.save();
    ell(ctx, bx, by, r, r * 0.94);
    var g = ctx.createRadialGradient(bx - r * 0.35, by - r * 0.4, r * 0.05, bx, by, r);
    g.addColorStop(0, 'rgba(255,255,255,0.75)'); g.addColorStop(0.55, 'rgba(190,230,255,0.3)'); g.addColorStop(1, 'rgba(150,210,255,0.55)');
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(90,150,200,0.85)'; ctx.lineWidth = 1.3; ctx.stroke();
    ctx.beginPath(); ctx.arc(bx - r * 0.3, by - r * 0.32, r * 0.3, Math.PI * 1.05, Math.PI * 1.6); ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.restore();
  }

  function drawGoggles(ctx, dog, R, mode) {
    var up = mode === 'up';
    var gx = up ? R * 0.05 : R * 0.36, gy = up ? -R * 0.82 : -R * 0.2, gr = R * (up ? 0.3 : 0.4);
    // strap
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (up) { ctx.moveTo(-R * 0.95, -R * 0.35); ctx.quadraticCurveTo(-R * 0.6, -R * 0.95, gx - gr, gy); }
    else { ctx.moveTo(-R * 0.98, -R * 0.05); ctx.quadraticCurveTo(-R * 0.3, -R * 0.42, gx - gr, gy - gr * 0.1); }
    ctx.strokeStyle = TK(OL); ctx.lineWidth = 7.5; ctx.stroke();
    ctx.strokeStyle = TK(shade(dog.scarf, -0.1)); ctx.lineWidth = 4.5; ctx.stroke();
    // lens
    ell(ctx, gx, gy, gr, gr * 1.02);
    ctx.fillStyle = up ? TK('#8fd0ff') : 'rgba(150,215,255,0.28)'; ctx.fill();
    ctx.lineWidth = R * 0.13; ctx.strokeStyle = TK('#3b4252'); ctx.stroke();
    ctx.lineWidth = 1.6; ctx.strokeStyle = TK(OL); ell(ctx, gx, gy, gr + R * 0.07, gr * 1.02 + R * 0.07); ctx.stroke();
    ctx.beginPath(); ctx.arc(gx, gy, gr * 0.7, -2.6, -1.6); ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 2; ctx.stroke();
  }

  /* ---------------------------------------------------------- space shiver bits */
  function noseXY(lk) {
    var R = lk.head, sn = lk.snL, sh = lk.snH, mx = R * 0.62 + sn * 0.45, rx = sn * 0.62 + R * 0.2;
    return [mx + rx * 0.88, R * 0.3 - sh * 0.42];
  }
  // a little frozen drip hanging off the nose (head coords), grows with k 0..1
  function drawNoseIcicle(ctx, nx, ny, R, k) {
    var len = 3 + k * R * 0.3, w = 2.2 + k * 1.2, bx = nx - 0.5, by = ny + 3.6;
    ctx.beginPath(); ctx.moveTo(bx - w, by - 0.5); ctx.lineTo(bx + w, by - 0.2); ctx.quadraticCurveTo(bx + 0.6, by + len * 0.6, bx + 0.2, by + len); ctx.quadraticCurveTo(bx - 0.6, by + len * 0.5, bx - w, by - 0.5);
    var ig = ctx.createLinearGradient(bx, by, bx, by + len);
    ig.addColorStop(0, 'rgba(225,245,255,0.98)'); ig.addColorStop(1, 'rgba(160,215,255,0.9)');
    ctx.fillStyle = ig; ctx.fill();
    ctx.strokeStyle = 'rgba(70,120,170,0.85)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(bx - w * 0.3, by + 1); ctx.lineTo(bx - 0.2, by + len * 0.6); ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = 0.9; ctx.stroke();
  }
  // breath fog inside the dome (head coords): puffs rise from the nose and a misty patch blooms on the glass
  function drawBreath(ctx, lk, P, g) {
    var k = P.shiver || 0, hl = helmetLook(P);
    if (k < 0.03 || hl.al < 0.05 || P.noGlow) return;
    var t = P.t || 0, n = noseXY(lk), nx = n[0], ny = n[1], R = lk.head, r = g.r * hl.sc;
    ctx.save();
    ell(ctx, g.cx, g.cy, r - 1.5, r - 1.5); ctx.clip();
    ctx.globalAlpha = hl.al;
    var PER = 1.25, cyc = t / PER, f = cyc - Math.floor(cyc);
    // misty patch on the glass in front of the snout: blooms on each exhale, then clears
    var ang = Math.atan2(ny - 2 - g.cy, nx - g.cx), gx = g.cx + Math.cos(ang) * r * 0.86, gy = g.cy + Math.sin(ang) * r * 0.86;
    var bloom = (f < 0.25 ? f / 0.25 : 1 - (f - 0.25) / 0.75) * 0.55 + 0.25;
    var mg = ctx.createRadialGradient(gx, gy, 0, gx, gy, R * 0.75);
    mg.addColorStop(0, 'rgba(240,248,255,' + (0.55 * k * bloom).toFixed(3) + ')'); mg.addColorStop(1, 'rgba(240,248,255,0)');
    ctx.fillStyle = mg; ctx.fillRect(gx - R, gy - R, R * 2, R * 2);
    // two staggered puffs per breath, curling up the inside of the glass
    for (var i = 0; i < 2; i++) {
      var fi = f - i * 0.16; if (fi < 0 || fi > 0.75) continue;
      var u = fi / 0.75, px = nx + 3 + u * R * 0.22 - u * u * R * 0.3, py = ny - 2 - u * R * 0.75, pr = 2.4 + u * R * 0.3;
      ctx.fillStyle = 'rgba(245,250,255,' + ((1 - u * 0.8) * 0.72 * k).toFixed(3) + ')';
      ell(ctx, px, py, pr, pr * 0.8); ctx.fill();
      ell(ctx, px + pr * 0.7, py + pr * 0.2, pr * 0.65, pr * 0.55); ctx.fill();
      ell(ctx, px - pr * 0.6, py + pr * 0.3, pr * 0.55, pr * 0.45); ctx.fill();
    }
    ctx.restore();
  }
  // frost creeping in from the rim of the glass (dome coords, radius r)
  var FROST = (function () {
    var a = [], seed = 7;
    function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    for (var i = 0; i < 16; i++) a.push({ a: i / 16 * TAU + rnd() * 0.3, l: 0.12 + rnd() * 0.16, b: 0.35 + rnd() * 0.3, on: rnd() * 0.55 });
    return a;
  })();
  function drawFrost(ctx, P, r, nAng) {
    var k = P.shiver || 0;
    if (k < 0.03 || P.noGlow) return;
    var rg = ctx.createRadialGradient(0, 0, r * (0.98 - 0.3 * k), 0, 0, r);
    rg.addColorStop(0, 'rgba(232,246,255,0)'); rg.addColorStop(1, 'rgba(232,246,255,' + (0.6 * k).toFixed(3) + ')');
    ell(ctx, 0, 0, r, r); ctx.fillStyle = rg; ctx.fill();
    ctx.lineCap = 'round';
    for (var i = 0; i < FROST.length; i++) {
      var f = FROST[i], v = clamp((k - f.on) / 0.35, 0, 1);
      if (v <= 0) continue;
      var da = Math.abs(Math.atan2(Math.sin(f.a - nAng), Math.cos(f.a - nAng)));
      if (da < 0.45) continue;                                     // the collar sits there
      var L = r * f.l * (0.4 + 0.6 * v), c = Math.cos(f.a), s = Math.sin(f.a);
      var x0 = c * r * 0.97, y0 = s * r * 0.97, x1 = c * (r * 0.97 - L), y1 = s * (r * 0.97 - L);
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1);
      for (var b = 1; b <= 2; b++) {        // fern side branches
        var m = b / 3, bx = lerp(x0, x1, m), by = lerp(y0, y1, m), bl = L * f.b * (1 - m * 0.5);
        var a1 = f.a + Math.PI + 0.75, a2 = f.a + Math.PI - 0.75;
        ctx.moveTo(bx, by); ctx.lineTo(bx + Math.cos(a1) * bl, by + Math.sin(a1) * bl);
        ctx.moveTo(bx, by); ctx.lineTo(bx + Math.cos(a2) * bl, by + Math.sin(a2) * bl);
      }
      ctx.strokeStyle = 'rgba(70,120,180,' + (0.35 * v).toFixed(3) + ')'; ctx.lineWidth = 2.4; ctx.stroke();
      ctx.strokeStyle = 'rgba(245,252,255,' + (0.9 * v).toFixed(3) + ')'; ctx.lineWidth = 1.2; ctx.stroke();
    }
  }

  /* ---------------------------------------------------------- astronaut bubble helmet */
  // Dome fitted per breed (head-local coords): wide enough for the muzzle tip and the back of the skull,
  // tall enough for the (squashed, floating) ears.
  var geoCache = {};
  function helmetGeo(lk) {
    var key = lk.head + ':' + lk.snL, g = geoCache[key];
    if (g) return g;
    var R = lk.head, sn = lk.snL;
    var mx = R * 0.62 + sn * 0.45, rx = sn * 0.62 + R * 0.2;
    var front = mx + rx + 6, back = -R * 1.1;
    g = { cx: (front + back) / 2, cy: -R * 0.2, r: Math.max((front - back) / 2, R * 1.4) + 3 };
    return (geoCache[key] = g);
  }
  // angle (head-local) from the dome centre toward the neck, where the collar ring sits
  function neckAngle(hx, hy, hr, g, nx, ny) {
    var bx = nx - hx, by = ny - hy, c = Math.cos(-hr), s = Math.sin(-hr);
    return Math.atan2(bx * s + by * c - g.cy, bx * c - by * s - g.cx);
  }
  function helmetLook(P) {
    var H = P.helmet, k = H.k, off = H.off || 0;
    return { sc: (k < 1 ? U.easeOutBack(k) : 1) * (1 + off * 0.25), al: clamp(k * 2.2, 0, 1) * (1 - off), off: off, k: k };
  }
  function drawHelmet(ctx, P, g, nAng) {
    var hl = helmetLook(P), t = P.t || 0, r = g.r;
    if (hl.al < 0.01 || hl.sc < 0.02) return;
    ctx.save();
    ctx.translate(g.cx + hl.off * 8, g.cy - hl.off * 38);     // lifts off up and away when descending
    ctx.rotate(hl.off * 0.6);
    ctx.scale(hl.sc, hl.sc);
    ctx.globalAlpha = hl.al;
    // glass: faint tint, denser toward the edge
    var gg = ctx.createRadialGradient(-r * 0.3, -r * 0.35, r * 0.1, 0, 0, r);
    gg.addColorStop(0, 'rgba(215,238,255,0.05)'); gg.addColorStop(0.72, 'rgba(165,210,255,0.13)'); gg.addColorStop(1, 'rgba(120,180,255,0.36)');
    ell(ctx, 0, 0, r, r); ctx.fillStyle = gg; ctx.fill();
    ctx.lineWidth = 3.4; ctx.strokeStyle = 'rgba(22,32,66,0.6)'; ctx.stroke();      // ink edge: reads on bright cloud tops
    ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(228,244,255,0.95)'; ctx.stroke();   // pale glass edge: reads against space
    drawFrost(ctx, P, r, nAng);
    // collar ring where the neck goes in (in front of the glass edge)
    ctx.save();
    ctx.rotate(nAng);
    ctx.translate(r * 0.98, 0);
    ell(ctx, 0, 0, r * 0.13, r * 0.46);
    var cg = ctx.createLinearGradient(0, -r * 0.46, 0, r * 0.46);
    cg.addColorStop(0, '#f2f5fa'); cg.addColorStop(0.45, '#b3bdcc'); cg.addColorStop(1, '#6c778a');
    fillStroke(ctx, cg, 2);
    ctx.fillStyle = '#4a5363';
    for (var b = -1; b <= 1; b++) { ell(ctx, r * 0.02, b * r * 0.26, 1.2, 1.2); ctx.fill(); }
    ctx.restore();
    // reflections: big window glint, a dot, and the blue Earth glow along the lower edge
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(0, 0, r * 0.8, -2.8, -1.98); ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = r * 0.11; ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, r * 0.8, -1.8, -1.62); ctx.stroke();
    ell(ctx, -r * 0.52, -r * 0.08, r * 0.055, r * 0.055); ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.fill();
    ctx.beginPath(); ctx.arc(0, 0, r * 0.86, 0.3, 1.1); ctx.strokeStyle = 'rgba(120,200,255,0.5)'; ctx.lineWidth = r * 0.07; ctx.stroke();
    // antenna with a blinking tip
    var aa = -1.2, ax = Math.cos(aa) * r, ay = Math.sin(aa) * r, ad = aa - 0.3;
    var tx = ax + Math.cos(ad) * 13, ty = ay + Math.sin(ad) * 13, on = (t * 2.2) % 1 < 0.5;
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(tx, ty);
    ctx.strokeStyle = T(OL); ctx.lineWidth = 3.4; ctx.stroke(); ctx.strokeStyle = '#c3ccd9'; ctx.lineWidth = 1.6; ctx.stroke();
    if ((P.shiver || 0) > 0.45) {           // tiny icicle under the antenna rod
      var ik = (P.shiver - 0.45) / 0.55, ix = (ax + tx) / 2, iy = (ay + ty) / 2 + 1, il = 2.5 + ik * 6;
      ctx.beginPath(); ctx.moveTo(ix - 2, iy); ctx.lineTo(ix + 2, iy); ctx.lineTo(ix + 0.2, iy + il); ctx.closePath();
      ctx.fillStyle = 'rgba(215,240,255,0.95)'; ctx.fill(); ctx.strokeStyle = 'rgba(70,120,170,0.8)'; ctx.lineWidth = 0.8; ctx.stroke();
    }
    if (on && !P.noGlow) {
      var ag = ctx.createRadialGradient(tx, ty, 0, tx, ty, 9);
      ag.addColorStop(0, 'rgba(255,80,80,0.7)'); ag.addColorStop(1, 'rgba(255,80,80,0)');
      ctx.fillStyle = ag; ctx.fillRect(tx - 9, ty - 9, 18, 18);
    }
    ell(ctx, tx, ty, 3, 3); fillStroke(ctx, on ? '#ff4040' : '#8a1f1f', 1.4);
    // "pop" ring as it snaps on
    if (hl.k < 1 && !P.noGlow) {
      ctx.globalAlpha = (1 - hl.k) * 0.85;
      ell(ctx, 0, 0, r * (1 + hl.k * 0.55), r * (1 + hl.k * 0.55));
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 0.5 + 3 * (1 - hl.k); ctx.stroke();
    }
    ctx.restore();
  }
  // little oxygen tank on the back + corrugated hose up to the collar (body coords)
  function drawO2Tank(ctx, P, L, D, hx, hy, hr, g, nAng) {
    var hl = helmetLook(P);
    if (hl.off > 0 || hl.al < 0.05) return;
    var cr = g.r * 0.98 * hl.sc, lx = g.cx + Math.cos(nAng) * cr, ly = g.cy + Math.sin(nAng) * cr;
    var cx = hx + lx * Math.cos(hr) - ly * Math.sin(hr), cy = hy + lx * Math.sin(hr) + ly * Math.cos(hr);
    var tx = -L * 0.12, ty = -D * 1.08;
    ctx.save();
    ctx.globalAlpha = hl.al;
    // strap
    ctx.beginPath(); ctx.moveTo(tx + 2, ty); ctx.lineTo(tx + 6, D * 0.7);
    ctx.strokeStyle = T(OL); ctx.lineWidth = 4.6; ctx.lineCap = 'round'; ctx.stroke();
    ctx.strokeStyle = T('#3b4252'); ctx.lineWidth = 2.6; ctx.stroke();
    // hose
    ctx.beginPath(); ctx.moveTo(tx + 13, ty - 1); ctx.quadraticCurveTo((tx + cx) / 2 + 4, Math.min(ty, cy) - 14, cx, cy);
    ctx.strokeStyle = T(OL); ctx.lineWidth = 5.6; ctx.stroke();
    ctx.strokeStyle = T('#d9dee6'); ctx.lineWidth = 3.2; ctx.stroke();
    ctx.setLineDash([1.6, 2.4]); ctx.strokeStyle = T('#8892a3'); ctx.lineWidth = 3.2; ctx.stroke(); ctx.setLineDash([]);
    // tank
    rrPath(ctx, tx - 13, ty - 6, 26, 12, 6);
    var tg = ctx.createLinearGradient(0, ty - 6, 0, ty + 6);
    tg.addColorStop(0, T('#f4f6fa')); tg.addColorStop(0.5, T('#b9c3d2')); tg.addColorStop(1, T('#7b8699'));
    fillStroke(ctx, tg, 2);
    ctx.fillStyle = T('#d7263d'); ctx.fillRect(tx + 9, ty - 6, 4, 12);
    ctx.fillStyle = T(OL); ctx.fillRect(tx + 13, ty - 2.5, 3, 5);
    ctx.save(); ctx.translate(tx - 3, ty); maple(ctx, 0.17); ctx.fillStyle = T('#d7263d'); ctx.fill(); ctx.restore();
    ctx.restore();
  }
  function rrPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  /* ---------------------------------------------------------- dirt (helicopter dump) */
  // [u * L, v * D, radius * L]
  var BODY_MUD = [[-0.72, -0.5, 0.17], [-0.34, 0.36, 0.21], [0.06, -0.74, 0.15], [0.32, 0.22, 0.22], [0.62, -0.36, 0.15],
    [-0.88, 0.28, 0.13], [0.08, 0.78, 0.17], [-0.2, -0.18, 0.11], [0.75, 0.5, 0.12]];
  var HEAD_MUD = [[-0.42, -0.5, 0.24], [0.18, 0.4, 0.17], [-0.62, 0.32, 0.15], [0.3, -0.75, 0.12]];
  // a mud splat: lobed blob + flung droplets
  function mudBlob(ctx, x, y, r, i) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.moveTo(x + r * 1.2, y + r * 0.3); ctx.arc(x + r * 0.6, y + r * 0.3, r * 0.6, 0, TAU);
    ctx.moveTo(x - r * 0.05, y + r * (i % 2 ? -0.5 : 0.45)); ctx.arc(x - r * 0.55, y + r * (i % 2 ? -0.5 : 0.45), r * 0.5, 0, TAU);
    for (var k = 0; k < 5; k++) {
      var a = i * 1.7 + k * 1.31, d = r * (1.35 + ((i * 3 + k * 7) % 5) * 0.17), q = r * (0.14 + ((i + k) % 3) * 0.08);
      var px = x + Math.cos(a) * d, py = y + Math.sin(a) * d;
      ctx.moveTo(px + q, py); ctx.arc(px, py, q, 0, TAU);
    }
  }
  function drawMud(ctx, spots, sx, sy, sr, dirt, x0, y0, w, h) {
    // dusty film, heavier on top (it was dumped from above)
    var fg = ctx.createLinearGradient(0, y0, 0, y0 + h);
    fg.addColorStop(0, 'rgba(104,72,42,' + (0.5 * dirt).toFixed(3) + ')'); fg.addColorStop(0.55, 'rgba(132,96,60,' + (0.3 * dirt).toFixed(3) + ')'); fg.addColorStop(1, 'rgba(150,114,76,' + (0.14 * dirt).toFixed(3) + ')');
    ctx.fillStyle = fg; ctx.fillRect(x0, y0, w, h);
    for (var i = 0; i < spots.length; i++) {
      var m = spots[i];
      mudBlob(ctx, m[0] * sx, m[1] * sy, m[2] * sr, i);
      ctx.fillStyle = 'rgba(78,50,26,' + (0.88 * dirt).toFixed(3) + ')'; ctx.fill();
      ell(ctx, m[0] * sx - m[2] * sr * 0.25, m[1] * sy - m[2] * sr * 0.3, m[2] * sr * 0.38, m[2] * sr * 0.2, -0.3);
      ctx.fillStyle = 'rgba(160,122,80,' + (0.55 * dirt).toFixed(3) + ')'; ctx.fill();
    }
    // dry dust specks
    ctx.fillStyle = 'rgba(214,186,146,' + (0.6 * dirt).toFixed(3) + ')';
    for (var j = 0; j < 10; j++) ctx.fillRect(x0 + w * (((j * 0.618) % 1) * 0.8 + 0.1), y0 + h * (((j * 0.37) % 1) * 0.7 + 0.12), 1.6, 1.6);
  }
  function drawBodyDirt(ctx, L, D, dirt) {
    ctx.save();
    bodyPath(ctx, L, D); ctx.clip();
    drawMud(ctx, BODY_MUD, L, D, L, dirt, -L * 1.2, -D * 1.2, L * 2.4, D * 2.4);
    ctx.restore();
    // drips hanging off the belly
    ctx.fillStyle = 'rgba(92,60,32,' + (0.85 * dirt).toFixed(3) + ')';
    for (var i = 0; i < 3; i++) {
      var dx = L * (-0.45 + i * 0.42), dy = D * (0.95 - Math.abs(i - 1) * 0.08);
      ctx.beginPath(); ctx.moveTo(dx - 3, dy - 2); ctx.quadraticCurveTo(dx, dy + 9 + i * 2, dx + 3, dy - 2); ctx.fill();
    }
  }
  function drawCrumbs(ctx, SX, SY, zk, t, dirt) {
    ctx.save();
    for (var j = 0; j < 3; j++) {
      var q = (t * 0.9 + j / 3) % 1;
      ctx.globalAlpha = dirt * 0.2 * (1 - q);
      ctx.fillStyle = '#9b7a55';
      ctx.beginPath(); ctx.arc(SX - (40 + q * 80) * zk, SY + (q * 30 - 4) * zk, (10 + q * 24) * zk, 0, TAU); ctx.fill();
    }
    for (var i = 0; i < 14; i++) {
      var ph = (t * 1.25 + i * 0.383) % 1, hx = (((Math.sin(i * 12.9898) * 43758.5453) % 1) + 1) % 1 - 0.5;
      var x = SX + (hx * 90 - ph * 50) * zk, y = SY + (10 + ph * ph * 90) * zk, s = (1.8 + (i % 4) * 0.8) * zk;
      ctx.globalAlpha = dirt * (1 - ph);
      ctx.fillStyle = i % 3 ? '#5b3d22' : '#86603a';
      ctx.fillRect(x - s / 2, y - s / 2, s, s * 0.85);
    }
    ctx.restore();
  }

  /* ---------------------------------------------------------- wings */
  function drawWing(ctx, P, far, L, D) {
    var t = P.t, beat = (Math.sin(t * 8) + 1) / 2;
    ctx.save();
    ctx.translate(L * 0.2 - (far ? 8 : 0), -D * 0.8 - (far ? 3 : 0));
    ctx.rotate(lerp(-1.0, 0.25, beat) - (far ? 0.18 : 0));
    var k = far ? 0.85 : 1;
    ctx.scale(k, k);
    ctx.beginPath();
    ctx.moveTo(10, 2);
    ctx.bezierCurveTo(16, -36, -6, -76, -44, -84);
    var n = 5, tipX = -44, tipY = -84, endX = -22, endY = 4;
    for (var i = 1; i <= n; i++) {
      var u = i / n, px = lerp(tipX, endX, u), py = lerp(tipY, endY, u);
      var pu = (i - 0.5) / n, cx = lerp(tipX, endX, pu) - 16 + u * 6, cy = lerp(tipY, endY, pu) + 4;
      ctx.quadraticCurveTo(cx, cy, px, py);
    }
    ctx.closePath();
    var g = ctx.createLinearGradient(0, -84, 0, 4);
    g.addColorStop(0, far ? '#dfe7f8' : '#ffffff'); g.addColorStop(1, far ? '#c4d1ec' : '#fff1c2');
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = far ? '#b39a52' : '#c9a43a'; ctx.lineWidth = 2.2; ctx.lineJoin = 'round'; ctx.stroke();
    ctx.strokeStyle = 'rgba(190,160,80,0.55)'; ctx.lineWidth = 1.3;
    ctx.beginPath();
    for (i = 1; i < n; i++) { var u2 = i / n; ctx.moveTo(lerp(tipX, endX, u2) + 2, lerp(tipY, endY, u2)); ctx.quadraticCurveTo(-4, -20, 4, -2); }
    ctx.stroke();
    ctx.restore();
  }
  function drawHalo(ctx, P, hx, hy) {
    ctx.save();
    ctx.translate(hx, hy);
    if (!P.noGlow) {   // (skipped in the rim-silhouette pass, where the additive glow would print as a dark disc)
      ctx.globalCompositeOperation = 'lighter';
      var g = ctx.createRadialGradient(0, 0, 2, 0, 0, 26);
      g.addColorStop(0, 'rgba(255,230,140,0.6)'); g.addColorStop(1, 'rgba(255,230,140,0)');
      ctx.fillStyle = g; ctx.fillRect(-26, -26, 52, 52);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.strokeStyle = '#ffd34d'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.ellipse(0, 0, 15, 5, -0.15, 0, TAU); ctx.stroke();
    ctx.strokeStyle = '#fff6c9'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.restore();
  }

  /* ---------------------------------------------------------- skeleton (zap gag) */
  function drawSkeleton(ctx, dog, P, L, D, legs) {
    var lk = dog.look;
    bodyPath(ctx, L, D); ctx.fillStyle = '#1b2a6b'; ctx.fill();
    ctx.strokeStyle = '#ffffff'; ctx.lineCap = 'round'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-L * 0.95, -D * 0.2); ctx.quadraticCurveTo(0, -D * 0.6, L * 0.8, -D * 0.4); ctx.stroke();
    ctx.lineWidth = 2;
    for (var i = 0; i < 6; i++) { var x = lerp(-L * 0.2, L * 0.55, i / 5); ctx.beginPath(); ctx.moveTo(x, -D * 0.45); ctx.quadraticCurveTo(x - 5, D * 0.2, x - 2, D * 0.55); ctx.stroke(); }
    ctx.lineWidth = 3;
    legs.forEach(function (g) {
      var kx = g[0] + Math.sin(g[2]) * g[3], ky = g[1] + Math.cos(g[2]) * g[3];
      ctx.beginPath(); ctx.moveTo(g[0], g[1]); ctx.lineTo(kx, ky); ctx.lineTo(kx + Math.sin(g[2] + g[4]) * g[5], ky + Math.cos(g[2] + g[4]) * g[5]); ctx.stroke();
    });
    ctx.save();
    ctx.translate(L * 0.72 + lk.head * 0.5, -D * 0.6 - lk.head * 0.3);
    var R = lk.head;
    ell(ctx, 0, 0, R, R * 0.9); ctx.fillStyle = '#1b2a6b'; ctx.fill();
    ell(ctx, R * 0.1, -R * 0.1, R * 0.75, R * 0.62); ctx.fillStyle = '#ffffff'; ctx.fill();
    ell(ctx, R * 0.8, R * 0.25, R * 0.5, R * 0.28); ctx.fill();
    ell(ctx, R * 0.3, -R * 0.15, R * 0.2, R * 0.22); ctx.fillStyle = '#1b2a6b'; ctx.fill();
    ctx.restore();
  }

  /* ================================================================ the dog */
  var GLIDE = { fa: 1.3, fk: 0.25, ba: -1.25, bk: -0.25 };
  Dogs.drawDog = function (ctx, dog, P) {
    P = P || {};
    var lk = dog.look, t = P.t || 0, mode = P.mode || 'fly';
    var L = lk.len / 2, D = lk.dep / 2, lg = lk.leg, l1 = lg * 0.52, l2 = lg * 0.55, lw = lk.legW;
    setTint(P.tint);
    var flap = P.flap || 0;
    // ---- leg angles by mode
    var fa, fk, ba, bk, fa2, fk2, ba2, bk2, ph = t * 21;
    switch (mode) {
      case 'sled': fa = 1.0; fk = -0.9; ba = 1.35; bk = -2.4; break;
      case 'slide': fa = 1.55; fk = 0.05; ba = -1.5; bk = -0.05; break;
      case 'sit': case 'stopped': fa = 0.05 + Math.sin(t * 3) * 0.03; fk = 0; ba = 1.25; bk = -2.5; break;
      case 'curl': fa = 2.2; fk = -2.6; ba = 1.6; bk = -2.4; break;
      case 'ufo': fa = 0.15 + Math.sin(t * 2.2) * 0.25; fk = 0.15; ba = -0.15 + Math.sin(t * 2.2 + 1) * 0.25; bk = -0.1; break;
      case 'sleigh': fa = 2.35; fk = 0.25; ba = -1.35; bk = -0.2; break;
      case 'tumble': fa = Math.sin(t * 15) * 1.6; fk = Math.sin(t * 13) * 0.8; ba = Math.sin(t * 17 + 2) * 1.6; bk = Math.sin(t * 11) * 0.8; break;
      default: // glide <-> doggy paddle
        fa = lerp(GLIDE.fa, 1.05 + Math.sin(ph) * 0.75, flap); fk = lerp(GLIDE.fk, -0.6 + Math.sin(ph + 1.3) * 0.7, flap);
        ba = lerp(GLIDE.ba, -0.85 + Math.sin(ph + Math.PI) * 0.55, flap); bk = lerp(GLIDE.bk, 0.6 + Math.sin(ph + Math.PI + 1.3) * 0.5, flap);
    }
    fa2 = fa - 0.25; fk2 = fk; ba2 = ba + 0.2; bk2 = bk;
    if (mode === 'fly' && flap > 0.05) { fa2 = lerp(GLIDE.fa - 0.2, 1.05 + Math.sin(ph + Math.PI) * 0.75, flap); fk2 = lerp(GLIDE.fk, -0.6 + Math.sin(ph + Math.PI + 1.3) * 0.7, flap); ba2 = lerp(GLIDE.ba + 0.2, -0.85 + Math.sin(ph) * 0.55, flap); }
    var hipF = [L * 0.55, D * 0.35], hipB = [-L * 0.62, D * 0.3];
    var legCol = lk.marks === 'husky' || lk.marks === 'saint' || lk.marks === 'corgi' || lk.marks === 'coco' ? lk.light : lk.fur;
    var farLeg = shade(legCol, -0.18), paw = lk.marks === 'dox' ? lk.light : lk.light;

    if (P.skeleton) {
      drawSkeleton(ctx, dog, P, L, D, [[hipF[0], hipF[1], fa, l1, fk, l2], [hipB[0], hipB[1], ba, l1, bk, l2]]);
      if (P.helmet) {
        var sg = helmetGeo(lk), shx = L * 0.72 + lk.head * 0.5, shy = -D * 0.6 - lk.head * 0.3;
        ctx.save(); ctx.translate(shx, shy); drawHelmet(ctx, P, sg, neckAngle(shx, shy, 0, sg, L * 0.74, -D * 0.45)); ctx.restore();
      }
      setTint(null);
      return;
    }
    if (P.wings) drawWing(ctx, P, true, L, D);
    // legs (behind the body so the hips tuck in cleanly)
    limb(ctx, hipF[0] - 5, hipF[1] - 2, fa2, l1, fk2, l2, lw * 0.92, farLeg, shade(paw, -0.15));
    limb(ctx, hipB[0] - 3, hipB[1] - 2, ba2, l1, bk2, l2, lw, farLeg, shade(paw, -0.15));
    limb(ctx, hipF[0], hipF[1], fa, l1, fk, l2, lw, legCol, paw);
    limb(ctx, hipB[0], hipB[1], ba, l1, bk, l2, lw * 1.08, legCol, paw);
    drawTail(ctx, L, D, lk, P);
    // body
    bodyPath(ctx, L, D);
    fillStroke(ctx, T(lk.fur));
    drawMarkings(ctx, lk, L, D);
    if (lk.fluff) drawFluffBack(ctx, lk, L, D);
    if (P.dirt > 0.02) drawBodyDirt(ctx, L, D, P.dirt);
    // haunch + shoulder contour lines
    ctx.strokeStyle = T(OL); ctx.lineWidth = 1.6; ctx.globalAlpha = 0.45; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(hipB[0] + 4, hipB[1] - 4, D * 0.62, -2.5, -0.9); ctx.stroke();
    ctx.beginPath(); ctx.arc(hipF[0] - 2, hipF[1] - 2, D * 0.5, -2.2, -1.1); ctx.stroke();
    ctx.globalAlpha = 1;
    if (mode !== 'splat' && P.cape !== false) drawCape(ctx, dog, P, L, D);
    if (P.frazzle) {
      ctx.strokeStyle = T(OL); ctx.lineWidth = 2; ctx.beginPath();
      for (var z = 0; z < 9; z++) { var zx = lerp(-L * 0.9, L * 0.7, z / 8), zy = -D * 0.95; ctx.moveTo(zx, zy); ctx.lineTo(zx + Math.sin(z * 3) * 4, zy - 8 - (z % 2) * 4); }
      ctx.stroke();
    }
    if (P.wings) drawWing(ctx, P, false, L, D);
    // scarf
    drawScarfTails(ctx, dog, P, L, D);
    ctx.save();
    ctx.translate(L * 0.74, -D * 0.45); ctx.rotate(0.45);
    ctx.beginPath(); ctx.moveTo(-6, -D * 0.6); ctx.quadraticCurveTo(-9, 0, -6, D * 0.65); ctx.lineTo(7, D * 0.6); ctx.quadraticCurveTo(10, 0, 7, -D * 0.6); ctx.closePath();
    fillStroke(ctx, T(dog.scarf), 2);
    ctx.strokeStyle = T('#ffffff'); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(-6, -D * 0.2); ctx.lineTo(7, -D * 0.22); ctx.moveTo(-6, D * 0.2); ctx.lineTo(7, D * 0.18); ctx.stroke();
    ctx.restore();
    if (lk.keg) {
      ctx.save(); ctx.translate(L * 0.88, D * 0.15); ctx.rotate(0.2 + Math.sin(t * 6) * 0.15);
      ctx.beginPath(); ctx.moveTo(0, -6); ctx.lineTo(0, 0); ctx.strokeStyle = T(OL); ctx.lineWidth = 2; ctx.stroke();
      ell(ctx, 0, 8, 7, 9); fillStroke(ctx, T('#9b6a3c'), 2);
      ctx.fillStyle = T('#5b3b20'); ctx.fillRect(-7, 3, 14, 2); ctx.fillRect(-7, 11, 14, 2);
      ctx.restore();
    }
    // head (+ astronaut helmet: O2 tank on the back, dome over the head)
    var R = lk.head;
    var hx = L * 0.72 + R * 0.5, hy = -D * 0.62 - R * 0.32;
    if (mode === 'curl') { hx = L * 0.55; hy = D * 0.1; }
    var hr = P.headRot || 0;
    if (mode === 'sit' || mode === 'stopped') hr += Math.sin(t * 2.5) * 0.08 + 0.15;
    if (mode === 'curl') hr += 0.9;
    var hg = P.helmet ? helmetGeo(lk) : null, nAng = 0;
    if (hg) { nAng = neckAngle(hx, hy, hr, hg, L * 0.74, -D * 0.45); drawO2Tank(ctx, P, L, D, hx, hy, hr, hg, nAng); }
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(hr);
    drawHead(ctx, dog, P);
    if (P.santa && !hg) drawSantaHat(ctx, R, Math.sin(t * 3.1) * 0.6 + (P.speed ? Math.min(1, P.speed / 1500) * -0.5 : 0));
    if (hg) { drawBreath(ctx, lk, P, hg); drawHelmet(ctx, P, hg, nAng); }
    ctx.restore();
    if (P.wings) drawHalo(ctx, P, hx + 2, hg ? hy + hg.cy - hg.r * helmetLook(P).sc - 8 : hy - R * 1.45);
    // heat glow overlay (warming up before the meteor)
    var heat = P.heat || 0;
    if (heat > 0.05) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      var hg = ctx.createRadialGradient(4, -6, 4, 4, -6, 70);
      hg.addColorStop(0, 'rgba(255,' + Math.round(150 - heat * 90) + ',40,' + (heat * 0.55) + ')');
      hg.addColorStop(1, 'rgba(255,60,0,0)');
      ctx.fillStyle = hg; ctx.fillRect(-70, -76, 148, 148);
      ctx.restore();
      if (heat < 0.95 && mode !== 'curl') {
        // sweat drops
        ctx.fillStyle = '#bfe8ff';
        for (var s = 0; s < 2; s++) {
          var sy = ((t * 1.6 + s * 0.5) % 1);
          ctx.globalAlpha = 1 - sy;
          ctx.beginPath(); var dx = hx - R * 0.6 - s * 8, dy = hy - R * 0.9 + sy * 14;
          ctx.moveTo(dx, dy - 5); ctx.quadraticCurveTo(dx + 4, dy + 1, dx, dy + 3); ctx.quadraticCurveTo(dx - 4, dy + 1, dx, dy - 5); ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }
    setTint(null);
  };

  /* ================================================================ sled */
  // local coords: runner bottom at y = +12 (sits exactly on the deck snow)
  function drawSledShape(ctx) {
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    // runners
    ctx.beginPath(); ctx.moveTo(-58, 10); ctx.lineTo(38, 10); ctx.quadraticCurveTo(62, 10, 62, -6);
    ctx.strokeStyle = OL; ctx.lineWidth = 7; ctx.stroke();
    ctx.strokeStyle = '#c1121f'; ctx.lineWidth = 4; ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(-50, 9); ctx.lineTo(30, 9); ctx.stroke();
    // struts
    ctx.strokeStyle = OL; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(-38, 2); ctx.lineTo(-38, 10); ctx.moveTo(-6, 2); ctx.lineTo(-6, 10); ctx.moveTo(26, 2); ctx.lineTo(26, 10); ctx.stroke();
    ctx.strokeStyle = '#8f9bb0'; ctx.lineWidth = 2.5; ctx.stroke();
    // deck with curled front
    ctx.beginPath();
    ctx.moveTo(-54, -5); ctx.lineTo(38, -5);
    ctx.bezierCurveTo(60, -5, 66, -30, 50, -33);
    ctx.bezierCurveTo(40, -34, 40, -20, 49, -19);
    ctx.lineTo(44, 3); ctx.lineTo(-54, 3); ctx.closePath();
    var g = ctx.createLinearGradient(0, -34, 0, 4);
    g.addColorStop(0, '#d98b45'); g.addColorStop(1, '#a35a22');
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = OL; ctx.lineWidth = 2.4; ctx.stroke();
    ctx.strokeStyle = 'rgba(90,40,10,0.55)'; ctx.lineWidth = 1.4;
    ctx.beginPath(); for (var i = -44; i < 36; i += 13) { ctx.moveTo(i, -4); ctx.lineTo(i, 2); } ctx.stroke();
    ctx.strokeStyle = 'rgba(255,220,170,0.6)'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(-52, -3.5); ctx.lineTo(38, -3.5); ctx.stroke();
    // rope handle
    ctx.strokeStyle = '#f2e2b8'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(50, -26); ctx.quadraticCurveTo(30, -8, 12, -6); ctx.stroke();
    // race number plate
    ctx.fillStyle = '#ffffff'; ctx.fillRect(-34, -4, 16, 7);
    ctx.fillStyle = '#c1121f'; ctx.font = '900 6px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('7', -26, 0);
  }

  var DS = 1.1;   // world draw scale of the dog
  function begin(ctx, view, x, y, angle, scale) {
    ctx.save();
    ctx.translate(view.sx(x), view.sy(y));
    ctx.scale(view.z * (scale || 1), view.z * (scale || 1));
    ctx.rotate(-angle);
  }

  /* ---------------------------------------------------------- hero readability at altitude */
  // When the flight camera zooms out, draw the dog (and its state visuals) bigger so it never drops below
  // ~HERO_MIN_Z × base zoom on screen (≈ 70 px nose-to-tail at 720p). 1 at normal zooms.
  var HERO_MIN_Z = 0.82;
  Dogs.heroScale = function (view) {
    var G = DL.Game, st = view && view.state;
    if (!view || !(st === 'flight' || st === 'end') || !G || !G.baseZoom) return 1;
    return Math.max(1, Math.min(1.8, HERO_MIN_Z * G.baseZoom() / (view.z || 1)));
  };
  // contrast need: 0 low in the sky, → 1 over the bright cloud deck and in space
  function contrastNeed(y) { var a = (y - 1700) / 1100; a = a < 0 ? 0 : a > 1 ? 1 : a; return a * a * (3 - 2 * a); }
  // ...and in the pale-hazard states at any altitude: frozen in the ice block, inside an arctic wind or a storm
  // cloud (pale blue-white behind a pale dog). Eased (rimK) so the rim fades in/out instead of popping. Read-only:
  // rendering never writes to the simulation.
  var rimK = 0, rimT = null;
  function hazardNeed(p, world) {
    if (p.frozen > 0 || world.inWind) return 1;
    var L = world.objects || [];
    for (var i = 0; i < L.length; i++) {
      var o = L[i];
      if (o.type !== 'storm') continue;
      var ex = (p.x - o.x) / (o.r * 1.25 + 60), ey = (p.y - o.y) / (o.r * 0.8 + 60);
      if (ex * ex + ey * ey < 1) return 1;
    }
    return 0;
  }
  function stateRim(p, world) {
    var t = performance.now() / 1000, dt = rimT == null ? 1 : clamp(t - rimT, 0, 0.1); rimT = t; // real time: eases through hit-stop / slow-mo too
    var target = hazardNeed(p, world);
    rimK = target + (rimK - target) * Math.exp(-(target > rimK ? 10 : 4) * dt);
    return rimK < 0.01 ? 0 : rimK;
  }
  Dogs.rimNeed = function () { return rimK; }; // (tests)
  var sil = null;
  function silCanvas(n) {
    if (!sil) { sil = document.createElement('canvas'); sil.ctx = sil.getContext('2d'); }
    if (sil.width < n || sil.height < n) { sil.width = sil.height = Math.max(n, sil.width); }
    return sil;
  }

  Dogs.drawSled = function (ctx, view, sled) {
    begin(ctx, view, view.sled.x, view.sled.y, sled.angle);
    drawSledShape(ctx);
    ctx.restore();
  };

  /* ---------------------------------------------------------- state -> pose */
  var frozenAt = 0, wasFrozen = false, stunMax = 0;
  function blinkAt(t) { var c = t % 3.7; return c > 3.55; }

  Dogs.draw = function (ctx, view, p, world) {
    var dog = world.dog, x = view.player.x, y = view.player.y, a = view.player.angle, t = world.time;
    // the Santa hat that flew off at takeoff
    var sh = world.santaHat;
    if (sh) {
      ctx.save(); ctx.translate(view.sx(sh.x), view.sy(sh.y)); ctx.scale(view.z * DS, view.z * DS); ctx.rotate(-sh.ang);
      var hr0 = dog.look.head; ctx.translate(0, hr0 * 1.1);
      drawSantaHat(ctx, hr0, 0);
      ctx.restore();
    }
    var speed = Math.hypot(p.vx, p.vy);
    var P = { t: t, speed: speed, mode: 'fly', flap: clamp(1 - p.flapT / 0.45, 0, 1), wings: p.wings > 0, heat: p.heat || 0,
      expr: 'open', mouth: 'grin', brow: 0, blink: blinkAt(t), goggles: 'on', earLift: 0,
      dirt: p.dirty > 0 ? clamp(p.dirty / 1.5, 0, 1) : 0 };   // mud fades out over the last 1.5 s
    var hp = p.mode === 'sled' ? null : helmetPose(t);
    if (hp) { P.helmet = hp; P.zeroG = hp.off ? 1 - hp.off : clamp((hp.k - 0.3) / 0.5, 0, 1); }

    // ---- sled on the ramp
    if (p.mode === 'sled') {
      begin(ctx, view, x, y, a, 1);
      drawSledShape(ctx);
      var cue = world.ramp && world.ramp.cue;
      P.mode = 'sled'; P.santa = true; P.expr = cue ? 'wide' : 'squint'; P.mouth = cue ? 'o' : 'grin'; P.brow = cue ? -0.6 : 0.8; P.capeHang = 6;
      P.headRot = -0.12 + Math.sin(t * 3) * 0.04;
      ctx.translate(-8, -26 - dog.look.leg * 0.35);
      ctx.rotate(-0.06);
      ctx.scale(DS * 0.95, DS * 0.95);
      Dogs.drawDog(ctx, dog, P);
      ctx.restore();
      return;
    }
    // ---- splat: face-first in the snow, back legs kicking
    if (p.mode === 'splat') {
      var gx = view.sx(x), gy = view.sy(0), z = view.z;
      ctx.save();
      ctx.beginPath(); ctx.rect(gx - 200 * z, gy - 300 * z, 400 * z, 300 * z + 6 * z); ctx.clip();
      ctx.translate(gx, gy + 4 * z); ctx.scale(z * DS, z * DS);
      ctx.rotate(Math.PI / 2 - 0.25 + Math.sin(t * 3) * 0.06);
      ctx.translate(-dog.look.len * 0.12, 0);
      P.mode = 'tumble'; P.t = t * 1.4; P.expr = 'x'; P.cape = true; P.capeHang = 30; P.speed = 0;
      Dogs.drawDog(ctx, dog, P);
      ctx.restore();
      // snow rim thrown up around the hole
      ctx.save(); ctx.translate(gx, gy); ctx.scale(z, z);
      ctx.fillStyle = '#ffffff'; ctx.strokeStyle = 'rgba(140,170,210,0.8)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(-70, 8);
      ctx.quadraticCurveTo(-60, -22, -36, -12); ctx.quadraticCurveTo(-24, -30, -6, -14); ctx.quadraticCurveTo(10, -28, 26, -12);
      ctx.quadraticCurveTo(48, -24, 62, -4); ctx.quadraticCurveTo(70, 6, 60, 10); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#dbe8f6'; ctx.beginPath(); ctx.ellipse(0, 4, 60, 7, 0, 0, TAU); ctx.fill();
      for (var c = 0; c < 5; c++) { ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(-50 + c * 25, -24 - (c % 2) * 10 + Math.sin(t * 4 + c) * 2, 5 + (c % 3), 0, TAU); ctx.fill(); }
      ctx.restore();
      return;
    }

    var frozen = p.frozen > 0;
    if (frozen && !wasFrozen) frozenAt = t;
    wasFrozen = frozen;
    if (p.stun > stunMax || p.stun <= 0) stunMax = Math.max(0, p.stun);

    var angle = a, lift = 0, squash = p.squash || 0;
    if (p.meteor) {
      P.mode = 'curl'; P.expr = 'squeeze'; P.mouth = 'grit'; P.tint = { c: [70, 20, 10], a: 0.25, keep: true }; P.cape = true; P.capeLen = 0.7; P.goggles = 'on';
    } else if (p.mode === 'crater') {
      P.mode = 'sit'; P.expr = 'dizzy'; P.mouth = 'o'; P.tint = { c: [40, 34, 34], a: 0.62 }; P.frazzle = true; P.goggles = 'up'; P.capeHang = 0; P.capeLen = 0.5; P.speed = 0;
      angle = 0.55; lift = dog.look.dep * 0.5 + 8;
    } else if (p.mode === 'stopped') {
      P.mode = 'sit'; P.expr = 'happy'; P.mouth = 'pant'; P.goggles = 'up'; P.wag = 0.5; P.wagF = 18; P.capeHang = 0; P.capeLen = 0.5; P.speed = 0;
      angle = 0.5; lift = dog.look.dep * 0.5 + 6;
    } else if (p.mode === 'slide') {
      P.mode = 'slide'; P.expr = 'happy'; P.mouth = 'grin'; P.speed = Math.max(400, speed);
      angle = 0; lift = dog.look.dep * 0.45 + 3;
    } else if (p.tow && p.tow.kind === 'ufo') {
      P.mode = 'ufo'; P.expr = 'wide'; P.mouth = 'o'; P.brow = -0.8; P.speed = 500; P.earLift = -0.6;
      angle = Math.sin(t * 1.5) * 0.35;
    } else if (p.tow && (p.tow.kind === 'heli' || p.tow.kind === 'canadarm')) {
      P.mode = 'ufo'; P.expr = 'happy'; P.mouth = 'grin'; P.speed = 700;      // dangling from the skids, loving it
      angle = Math.sin(t * 2.2) * 0.2;
    } else if (p.tow && p.tow.kind === 'gondola') {
      // sitting in the cabin (objects.js gondRider): the cabin grows with the hero around its grip on the cable,
      // 110 above the dog, so the dog drops with it to stay in its seat
      P.mode = 'sleigh'; P.expr = 'happy'; P.mouth = 'grin'; P.capeHang = 0; P.capeLen = 0.5;
      lift = -110 * (Dogs.heroScale(view) - 1);
    } else if (p.tow && p.tow.kind === 'sleigh') {
      P.mode = 'sleigh'; P.expr = 'happy'; P.mouth = 'grin';
    } else if (p.tumble > 0) {
      P.mode = 'tumble'; P.expr = 'dizzy'; P.mouth = 'o';
    } else {
      // gliding / flapping
      if (p.wings > 0) { P.expr = 'happy'; P.mouth = 'smile'; }
      else if (P.flap > 0.3) { P.expr = 'open'; P.mouth = 'grin'; P.earLift = -0.5 * P.flap; }
      if (p.vy < -900) { P.earLift -= 0.6; P.expr = P.heat > 0.15 ? 'wide' : 'open'; }
      if (P.heat > 0.2) { P.mouth = 'o'; P.brow = -0.8; P.expr = 'wide'; }
    }
    // cold shiver & frost tint
    var cold = Math.max(p.cold || 0, frozen ? 1 : 0);
    if (cold > 0.05 && !p.meteor) {
      P.tint = { c: [150, 205, 255], a: 0.18 + cold * 0.4 };
      if (!frozen && cold > 0.4) { P.mouth = 'grit'; P.expr = 'wide'; }
    }
    // helmet air running low: worried brow; out of air: fast asleep (eyes peacefully shut, head lolling,
    // snoring mouth, a snot bubble that swells and pops every few seconds, limp ears, a faint dreamy blue tint)
    if (hp && !p.meteor && p.blackout) {
      P.expr = 'sleep'; P.mouth = 'o'; P.brow = 0.25; P.flap = 0; P.earBack = 0.8; P.blink = false; P.goggles = 'up';
      P.headRot = (P.headRot || 0) + 0.3 + Math.sin(t * 1.6) * 0.07;
      var bc = (t % 2.6) / 2.6; P.bubble = bc < 0.88 ? bc / 0.88 : 0;
      if (!P.tint) P.tint = { c: [130, 150, 235], a: 0.18 };
    } else if (hp && !p.meteor && p.oxygen != null && p.oxygen < DL.CFG.OXYGEN_LOW) {
      P.brow = Math.min(P.brow, -0.7);
      if (P.expr === 'happy') P.expr = 'open';
    }
    if (frozen) { P.t = frozenAt; P.expr = 'wide'; P.mouth = 'o'; P.flap = 0; P.blink = false; }
    if (P.dirt > 0.02 && !P.tint) P.tint = { c: [112, 80, 48], a: 0.2 * P.dirt };
    // zapped: skeleton flash, then frazzled + dizzy
    if (p.stun > 0) {
      var since = stunMax - p.stun;
      if (since < 0.32 && Math.floor(since * 22) % 2 === 0) P.skeleton = true;
      P.frazzle = true; P.expr = 'dizzy'; P.mouth = 'o'; P.tint = { c: [40, 40, 50], a: 0.25 };
    }

    // ---- draw
    var hk = Dogs.heroScale(view), zk = view.z * hk;
    var shiver = cold > 0.4 && !frozen ? Math.sin(t * 60) * 1.5 * cold : 0;
    var sk = P.shiver && !frozen ? P.shiver * (0.65 + 0.35 * Math.sin(t * 3.1)) : 0;   // shivers come in waves
    var sjx = sk ? (Math.sin(t * 71) * 2.2 + Math.sin(t * 113) * 1.1) * sk : 0, sjy = sk ? Math.sin(t * 89) * 1.2 * sk : 0, sjr = sk ? Math.sin(t * 67) * 0.035 * sk : 0;
    function xf(c) {
      c.scale(zk, zk);
      if (squash > 0.01) c.scale(1 + squash * 0.25, 1 - squash * 0.25);
      if (shiver) c.translate(shiver, 0);
      if (sk) { c.translate(sjx, sjy); c.rotate(sjr); }
      c.rotate(-angle);
    }
    var SX = view.sx(x), SY = view.sy(y + lift);
    // contrast rim + glow over the cloud deck / in space (dark ink over bright clouds, pale glow against space)
    var sr = view.state === 'flight' || view.state === 'end' ? stateRim(p, world) : (rimK = 0);
    var need = (view.state === 'flight' || view.state === 'end') && !p.meteor ? Math.max(contrastNeed(y), sr) : 0;
    var rimDrawn = need > 0.02 && drawRim(ctx, view, dog, P, xf, SX, SY, zk, need);
    ctx.save();
    ctx.translate(SX, SY);
    xf(ctx);
    if (p.meteor) {
      // smoky dark backing so the additive fireball doesn't wash out to white over the cloud deck
      var nm = 1 - (DL.Scenery && DL.Scenery.spaceFactor ? DL.Scenery.spaceFactor(y) : 0);
      if (nm > 0.02) {
        var mg = ctx.createRadialGradient(-10, 0, 20, -10, 0, 135);
        mg.addColorStop(0, 'rgba(70,20,8,' + (0.6 * nm).toFixed(3) + ')'); mg.addColorStop(0.6, 'rgba(60,24,14,' + (0.3 * nm).toFixed(3) + ')'); mg.addColorStop(1, 'rgba(50,30,30,0)');
        ctx.fillStyle = mg; ctx.fillRect(-145, -135, 270, 270);
      }
      drawFireShell(ctx, t, speed);
    }
    if (!rimDrawn) {
      ctx.save();
      ctx.scale(DS, DS);
      Dogs.drawDog(ctx, dog, P);
      ctx.restore();
    }
    if (p.meteor) drawFireFront(ctx, t);
    if (frozen) drawIceBlock(ctx, p.frozen, t);
    if (p.mode === 'crater') drawSmoke(ctx, t);
    ctx.restore();
    if (P.dirt > 0.02 && !frozen) drawCrumbs(ctx, SX, SY, zk, t, P.dirt);
  };

  // silhouette of the dog rendered offscreen, then stamped round the dog as a thin rim + soft glow
  function drawRim(ctx, view, dog, P, xf, SX, SY, zk, need) {
    var dpr = view.dpr || 1, R = Math.ceil(170 * zk * DS) + 10, n = Math.ceil(2 * R * dpr);
    if (n < 8 || n > 2048) return false;
    if (ctx.isGL) return drawRimGL(ctx, view, dog, P, xf, SX, SY, zk, need, dpr, R, n);
    var c = silCanvas(n), cc = c.ctx;
    cc.setTransform(1, 0, 0, 1, 0, 0); cc.globalCompositeOperation = 'source-over'; cc.globalAlpha = 1;
    cc.clearRect(0, 0, n + 2, n + 2);
    cc.setTransform(dpr, 0, 0, dpr, 0, 0);
    cc.translate(R, R); xf(cc); cc.scale(DS, DS);
    var Ps = {}; for (var k in P) Ps[k] = P[k];
    Ps.heat = 0; Ps.tint = null; Ps.noGlow = true;
    Dogs.drawDog(cc, dog, Ps);
    var sp = DL.Scenery && DL.Scenery.spaceFactor ? DL.Scenery.spaceFactor(view.player.y) : 0;
    var r = Math.round(lerp(14, 225, sp)), g = Math.round(lerp(26, 240, sp)), b = Math.round(lerp(60, 255, sp));
    cc.setTransform(1, 0, 0, 1, 0, 0);
    cc.globalCompositeOperation = 'source-in';
    cc.fillStyle = 'rgb(' + r + ',' + g + ',' + b + ')'; cc.fillRect(0, 0, n, n);
    cc.globalCompositeOperation = 'source-over';
    ctx.save();
    // whole device pixels and a 1:1 size keep the stamps on the fast copy path
    var X = Math.round((SX - R) * dpr) / dpr, Y = Math.round((SY - R) * dpr) / dpr, W = n / dpr;
    // soft glow (one blurred stamp; skipped in the low render tier: shadowBlur is costly on software canvases)
    if (!(DL.Render && DL.Render.low)) {
    ctx.shadowColor = 'rgba(' + r + ',' + g + ',' + b + ',' + (lerp(0.55, 0.9, sp) * need).toFixed(3) + ')';
    ctx.shadowBlur = lerp(10, 18, sp) * dpr;
    ctx.globalAlpha = 0.35 * need;
    ctx.drawImage(c, 0, 0, n, n, X, Y, W, W);
    ctx.shadowColor = 'rgba(0,0,0,0)'; ctx.shadowBlur = 0;
    }
    // crisp rim: 8 offset stamps
    ctx.globalAlpha = lerp(0.78, 0.85, sp) * need;
    var o = Math.max(1.5, Math.min(2.6, 2.4 * zk / 0.6));
    for (var i = 0; i < 8; i++) {
      var a = i * Math.PI / 4;
      ctx.drawImage(c, 0, 0, n, n, X + Math.round(Math.cos(a) * o * dpr) / dpr, Y + Math.round(Math.sin(a) * o * dpr) / dpr, W, W);
    }
    ctx.restore();
    return false;
  }

  // the same rim on the WebGL layer (DL.GLCanvas): the dog is drawn into an MSAA GPU render target instead of
  // a 2D canvas, stamped with glTint for the rim + soft glow (shrunk 4x in two halvings), and composited directly
  // onto the main canvas when no glow-only overlays differ so the dog is only tessellated once per frame
  function drawRimGL(ctx, view, dog, P, xf, SX, SY, zk, need, dpr, R, n) {
    var reuse = !(P.heat > 0.05) && !P.wings && !((P.shiver || 0) >= 0.03) && !(P.helmet && P.helmet.k < 1);
    var X = Math.floor((SX - R) * dpr) / dpr, Y = Math.floor((SY - R) * dpr) / dpr, W = n / dpr;
    var t = ctx.target('dogRim', n, n, true);
    ctx.pushTarget(t);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.translate(SX - X, SY - Y); xf(ctx); ctx.scale(DS, DS);
    if (reuse) {
      Dogs.drawDog(ctx, dog, P);
    } else {
      var Ps = {}; for (var k in P) Ps[k] = P[k];
      Ps.heat = 0; Ps.tint = null; Ps.noGlow = true;
      Dogs.drawDog(ctx, dog, Ps);
    }
    ctx.popTarget();
    var sp = DL.Scenery && DL.Scenery.spaceFactor ? DL.Scenery.spaceFactor(view.player.y) : 0;
    var col = 'rgb(' + Math.round(lerp(14, 225, sp)) + ',' + Math.round(lerp(26, 240, sp)) + ',' + Math.round(lerp(60, 255, sp)) + ')';
    ctx.save();
    if (!(DL.Render && DL.Render.low)) {
      var src = t, m = n;
      for (var i = 1; i <= 2; i++) {
        var m2 = Math.max(1, Math.ceil(m / 2)), d = ctx.target('dogRim' + i, m2, m2);
        ctx.pushTarget(d);
        ctx.drawImage(src, 0, 0, m, m, 0, 0, m2, m2);
        ctx.popTarget();
        src = d; m = m2;
      }
      ctx.glTint = col;
      ctx.globalAlpha = Math.min(1, 0.35 * need * lerp(0.55, 0.9, sp) * need * 2.5);
      var g = W * 0.04;
      ctx.drawImage(src, 0, 0, m, m, X - g, Y - g, W + g * 2, W + g * 2);
      ctx.globalAlpha = 0.35 * need;
      ctx.drawImage(t, 0, 0, n, n, X, Y, W, W);
    }
    ctx.glTint = col;
    ctx.globalAlpha = lerp(0.78, 0.85, sp) * need;
    var o = Math.max(1.5, Math.min(2.6, 2.4 * zk / 0.6));
    for (var j = 0; j < 8; j++) {
      var a = j * Math.PI / 4;
      ctx.drawImage(t, 0, 0, n, n, X + Math.cos(a) * o, Y + Math.sin(a) * o, W, W);
    }
    if (reuse) {
      ctx.glTint = null;
      ctx.globalAlpha = 1;
      ctx.drawImage(t, 0, 0, n, n, X, Y, W, W);
    }
    ctx.restore();
    return reuse;
  }

  function drawFireShell(ctx, t, speed) {
    // flame tongues trailing behind (local -x = against the velocity), stretched ~2.5x into a comet tail, + core.
    // Normal blending with saturated, ink-edged colours: the old additive shell washed out to a pale smudge on
    // a bright sky.
    ctx.save();
    var cols = ['#c2260c', '#ff7417', '#ffcf3a'], st = 2 + 0.4 * clamp(speed / 2500, 0, 1);
    for (var layer = 0; layer < 3; layer++) {
      var s = 1 - layer * 0.28;
      ctx.fillStyle = cols[layer];
      ctx.beginPath();
      var n = 9;
      for (var i = 0; i <= n; i++) {
        var a = -Math.PI / 2 + (i / n) * Math.PI;      // front half circle
        var r = 64 * s * (1 + Math.sin(t * 30 + i * 2 + layer) * 0.06);
        ctx.lineTo(8 + Math.cos(a) * r * 0.85, Math.sin(a) * r * 0.85);
      }
      // tongues behind
      for (var k = 4; k >= 0; k--) {
        var yy = lerp(52, -52, k / 4) * s, len = (120 + Math.sin(t * 24 + k * 1.7 + layer) * 30) * s * (k === 2 ? 1.3 : 1) * (k === 0 || k === 4 ? st * 0.75 : st);
        ctx.quadraticCurveTo(-30 * s, yy + 10 * s, -len, yy * 0.4);
        ctx.quadraticCurveTo(-30 * s, yy - 4 * s, -10 * s, yy - 10 * s);
      }
      ctx.closePath();
      if (layer === 0) { ctx.lineJoin = 'round'; ctx.lineWidth = 6; ctx.strokeStyle = '#3a0d06'; ctx.stroke(); }
      ctx.fill();
    }
    ctx.restore();
  }
  function drawFireFront(ctx, t) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    var g = ctx.createRadialGradient(30, 0, 4, 20, 0, 70);
    g.addColorStop(0, 'rgba(255,240,180,0.28)'); g.addColorStop(0.5, 'rgba(255,150,40,0.14)'); g.addColorStop(1, 'rgba(255,80,0,0)'); // light: the face stays readable
    ctx.fillStyle = g; ctx.fillRect(-50, -70, 140, 140);
    ctx.restore();
  }
  function drawIceBlock(ctx, left, t) {
    var w = 150, h = 112, x0 = -78, y0 = -66, d = 16;
    ctx.save();
    // back/top/right faces for a chunky 3D cube
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + d, y0 - d); ctx.lineTo(x0 + w + d, y0 - d); ctx.lineTo(x0 + w, y0); ctx.closePath();
    ctx.fillStyle = 'rgba(176,222,250,0.82)'; ctx.fill();
    ctx.beginPath(); ctx.moveTo(x0 + w, y0); ctx.lineTo(x0 + w + d, y0 - d); ctx.lineTo(x0 + w + d, y0 + h - d); ctx.lineTo(x0 + w, y0 + h); ctx.closePath();
    ctx.fillStyle = 'rgba(40,92,160,0.78)'; ctx.fill();
    // front face: a darker blue core (the dog shows through as a deep-blue silhouette instead of washing out to
    // white), lighter toward the edges; a hazard is the darkest, most saturated thing on screen
    var g = ctx.createLinearGradient(x0, y0, x0 + w, y0 + h);
    g.addColorStop(0, 'rgba(150,205,245,0.5)'); g.addColorStop(0.45, 'rgba(48,104,178,0.34)'); g.addColorStop(1, 'rgba(26,70,140,0.55)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.rect(x0, y0, w, h); ctx.fill();
    // navy ink contour so the block reads against pale sky / the cloud deck / an arctic wind
    ctx.strokeStyle = '#10234a'; ctx.lineWidth = 9; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(x0, y0 + h); ctx.lineTo(x0, y0); ctx.lineTo(x0 + d, y0 - d); ctx.lineTo(x0 + w + d, y0 - d); ctx.lineTo(x0 + w + d, y0 + h - d); ctx.lineTo(x0 + w, y0 + h); ctx.closePath(); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = 3; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.rect(x0, y0, w, h); ctx.moveTo(x0, y0); ctx.lineTo(x0 + d, y0 - d); ctx.lineTo(x0 + w + d, y0 - d); ctx.lineTo(x0 + w + d, y0 + h - d); ctx.lineTo(x0 + w, y0 + h); ctx.moveTo(x0 + w, y0); ctx.lineTo(x0 + w + d, y0 - d); ctx.stroke();
    ctx.strokeStyle = 'rgba(16,35,74,0.7)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.rect(x0, y0, w, h); ctx.stroke();
    // shine streaks
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.beginPath(); ctx.moveTo(x0 + 12, y0 + 8); ctx.lineTo(x0 + 34, y0 + 8); ctx.lineTo(x0 + 12, y0 + 40); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x0 + 44, y0 + 8); ctx.lineTo(x0 + 52, y0 + 8); ctx.lineTo(x0 + 16, y0 + 60); ctx.lineTo(x0 + 12, y0 + 56); ctx.closePath(); ctx.fill();
    // cracks grow as the ice weakens
    var crack = clamp(1 - left / 2.2, 0, 1);
    if (crack > 0.05) {
      ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.8;
      ctx.beginPath();
      var cx = x0 + w * 0.62, cy = y0 + h * 0.45;
      for (var k = 0; k < 5; k++) {
        var a = k * 1.3 + 0.4, L = (20 + k * 9) * crack;
        ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * L * 0.5 + 4, cy + Math.sin(a) * L * 0.5 - 3); ctx.lineTo(cx + Math.cos(a) * L, cy + Math.sin(a) * L);
      }
      ctx.stroke();
    }
    // icicles + frost rim
    ctx.fillStyle = 'rgba(225,245,255,0.95)';
    for (var i = 0; i < 6; i++) { var ix = x0 + 10 + i * 25, il = 8 + (i * 7) % 11; ctx.beginPath(); ctx.moveTo(ix, y0 + h); ctx.lineTo(ix + 4, y0 + h + il); ctx.lineTo(ix + 9, y0 + h); ctx.fill(); }
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    for (i = 0; i < 9; i++) { ctx.beginPath(); ctx.arc(x0 + d * 0.5 + i * (w / 8), y0 - d * 0.5 - 2, 4 + (i % 3), 0, TAU); ctx.fill(); }
    // twinkle
    var tw = (t * 1.3) % 1;
    ctx.save(); ctx.translate(x0 + w - 18, y0 + 16); ctx.rotate(tw * 2); ctx.globalAlpha = Math.sin(tw * Math.PI);
    ctx.fillRect(-8, -1, 16, 2); ctx.fillRect(-1, -8, 2, 16); ctx.restore();
    ctx.restore();
  }
  function drawSmoke(ctx, t) {
    for (var i = 0; i < 4; i++) {
      var ph = (t * 0.5 + i / 4) % 1;
      ctx.globalAlpha = 0.5 * (1 - ph);
      ctx.fillStyle = '#5b5560';
      ctx.beginPath(); ctx.arc(30 + Math.sin(t * 2 + i) * 8 - ph * 10, -60 - ph * 90, 10 + ph * 22, 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = 1;
    // dizzy stars orbiting the head
    for (var s = 0; s < 3; s++) {
      var a = t * 4 + s * TAU / 3, sx = 40 + Math.cos(a) * 26, sy = -58 + Math.sin(a) * 8;
      ctx.fillStyle = '#ffd34d';
      ctx.beginPath();
      for (var k = 0; k < 10; k++) { var r = k % 2 ? 2.5 : 6, b = -Math.PI / 2 + k * Math.PI / 5; ctx.lineTo(sx + Math.cos(b) * r, sy + Math.sin(b) * r); }
      ctx.closePath(); ctx.fill();
    }
  }

  /* ---------------------------------------------------------- portrait */
  Dogs.drawPortrait = function (canvas, id, opts) {
    opts = opts || {};
    var dog = Dogs.get(id), ctx = canvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    var w = canvas.clientWidth || canvas.width, h = canvas.clientHeight || canvas.height;
    var W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    var s = Math.min(w / 190, h / 120);
    ctx.translate(w * 0.56, h * 0.56);
    ctx.scale(s, s);
    var t = opts.t || 0, flap = opts.flap || 0;
    ctx.translate(0, Math.sin(t * 2.2) * 3);
    ctx.rotate(-0.06 + Math.sin(t * 1.7) * 0.04);
    Dogs.drawDog(ctx, dog, { t: t, mode: opts.mode || 'fly', speed: 1500, flap: flap, expr: flap > 0.6 ? 'happy' : 'open', mouth: 'grin', blink: blinkAt(t + 1.3 * dog.id.length), goggles: 'on', santa: opts.santa !== false });
    ctx.restore();
  };
})();
