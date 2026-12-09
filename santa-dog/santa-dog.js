/* =====================================================================
 * santa-dog.js — a tiny Easter egg for the back-office homepage.
 *
 * Biscuit the corgi from Falkbuilt Flight, in his Santa hat, cape, scarf and goggles.
 * The dog is drawn by a trimmed copy of the game's own procedural rig (js/dogs.js),
 * and the effects reuse the game's sparkle / confetti / present art, so it looks
 * exactly like the game. No dependency on the game's files: no images, fonts or
 * other requests. Everything is in this one file.
 *
 * Embed (anywhere in <body>):
 *   <script src="santa-dog.js" defer
 *           data-href="https://…/the-game/"   where the 3rd click goes
 *           data-chance="0.1"                 0..1 chance the dog shows on a page load (default 0.1)
 *           data-side="right"                 left | right corner (default right)
 *           data-delay="2500"                 ms before it flies in (default 2500)
 *           data-sound="on"></script>         on | off  (tiny synthesized jingle on click)
 *
 * In a host page's iframe (data-frame="on", see frame.html): the host makes the iframe full-screen and click-through,
 * puts its own button over the dog and talks to it with postMessage, so the dog never runs in the host page:
 *   host -> dog: {santaDog:'click'}  a click on the host's button     {santaDog:'leave'}  fly away
 *   dog -> host: {santaDog:'shown', hit:{right,bottom,width,height}}  where to put the button (px from the bottom-right)
 *                {santaDog:'go'}     the 3rd click: the host opens the game itself   {santaDog:'gone'}  flown away
 *
 * Testing: add ?santadog to the page URL to always show it.
 * JS API:   SantaDog.show()   — show it now (ignores the chance roll)
 *           SantaDog.hide()   — remove it (e.g. when a single-page app leaves the page it was on)
 *           SantaDog.leave()  — fly away and then remove it (waits for a trick to end; not after the 3rd click)
 * ===================================================================== */
(function () {
  'use strict';
  if (window.SantaDog) return;
  var me = document.currentScript || {}, ds = me.dataset || {};
  var CFG = {
    href: ds.href || '/game/',
    chance: ds.chance != null ? +ds.chance : 0.1,
    side: ds.side === 'left' ? 'left' : 'right',
    delay: ds.delay != null ? +ds.delay : 2500,
    sound: ds.sound !== 'off',
    frame: ds.frame === 'on'
  };
  var RM = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var TAU = Math.PI * 2;
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function R(a, b) { return a + Math.random() * (b - a); }

  /* ==================================================================== the game's dog rig (trimmed port of js/dogs.js)
   * Local coords: faces +x, y down, ~110 units nose to tail. */
  var DOG = {
    look: { fur: '#e58f35', fur2: '#c9721c', light: '#fff5e6', eye: '#3a2416', len: 64, dep: 31, leg: 13, legW: 9.5, head: 21, snL: 14, snH: 9 },
    cape: '#2a6fdb', scarf: '#e63946'
  };
  var OL = '#2a2030', LW = 2.4;
  var GLIDE = { fa: 1.3, fk: 0.25, ba: -1.25, bk: -0.25 };

  function parseHex(h) {
    if (h.length === 4) return [parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), parseInt(h[3] + h[3], 16)];
    var c = parseInt(h.slice(1, 7), 16);
    return [(c >> 16) & 255, (c >> 8) & 255, c & 255];
  }
  function shade(hex, amt) {
    var c = parseHex(hex), f = amt < 0 ? 0 : 255, p = Math.abs(amt);
    return '#' + c.map(function (v) { var n = Math.round((f - v) * p + v); return (n < 16 ? '0' : '') + n.toString(16); }).join('');
  }
  function fillStroke(ctx, fill, lw) {
    ctx.fillStyle = fill; ctx.fill();
    ctx.lineWidth = lw || LW; ctx.strokeStyle = OL; ctx.stroke();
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
    ctx.strokeStyle = OL;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(kx, ky); ctx.lineWidth = w1 + LW * 2; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(kx, ky); ctx.lineTo(ex, ey); ctx.lineWidth = w2 + LW * 2; ctx.stroke();
    ell(ctx, px, py, w * 0.74 + LW, w * 0.52 + LW, pa); ctx.fillStyle = OL; ctx.fill();
    ctx.strokeStyle = col;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(kx, ky); ctx.lineWidth = w1; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(kx, ky); ctx.lineTo(ex, ey); ctx.lineWidth = w2; ctx.stroke();
    ell(ctx, px, py, w * 0.74, w * 0.52, pa); ctx.fillStyle = paw; ctx.fill();
    ctx.save(); ctx.translate(px, py); ctx.rotate(pa);
    ctx.strokeStyle = OL; ctx.lineWidth = 1.1; ctx.globalAlpha = 0.6;
    ctx.beginPath(); ctx.moveTo(-w * 0.22, w * 0.18); ctx.lineTo(-w * 0.22, w * 0.5); ctx.moveTo(w * 0.18, w * 0.18); ctx.lineTo(w * 0.18, w * 0.5); ctx.stroke();
    ctx.restore();
  }
  function maple(ctx, s) {
    var M = [[0, -22], [5, -12], [11, -15], [9, -4], [19, -10], [16, -2], [22, 2], [12, 6], [13, 12], [3, 9], [2, 20], [-2, 20], [-3, 9], [-13, 12], [-12, 6], [-22, 2], [-16, -2], [-19, -10], [-9, -4], [-11, -15], [-5, -12]];
    ctx.beginPath();
    for (var i = 0; i < M.length; i++) { if (i) ctx.lineTo(M[i][0] * s, M[i][1] * s); else ctx.moveTo(M[i][0] * s, M[i][1] * s); }
    ctx.closePath();
  }
  function bodyPath(ctx, L, D) {
    ctx.beginPath();
    ctx.moveTo(-L, -D * 0.15);
    ctx.bezierCurveTo(-L * 0.98, -D * 1.05, L * 0.1, -D * 1.12, L * 0.68, -D * 0.98);
    ctx.bezierCurveTo(L * 1.12, -D * 0.85, L * 1.12, D * 0.62, L * 0.62, D * 0.88);
    ctx.bezierCurveTo(L * 0.15, D * 1.08, -L * 0.5, D * 1.02, -L * 0.86, D * 0.72);
    ctx.bezierCurveTo(-L * 1.08, D * 0.45, -L * 1.06, D * 0.05, -L, -D * 0.15);
    ctx.closePath();
  }
  function drawCape(ctx, P, L, D) {
    var t = P.t, sp = clamp((P.speed || 0) / 2200, 0, 1), flap = P.flap || 0;
    var len = (34 + 30 * sp) * (P.capeLen || 1), N = 14;
    var ax = L * 0.6, span = L * 1.6 + len;
    var fr = 9 + sp * 9, top = [], bot = [], hang = P.capeHang || 0, i;
    for (i = 0; i <= N; i++) {
      var u = i / N, x = ax - u * span, back = clamp((L * 0.6 - x) / span, 0, 1);
      var tail = clamp((-L * 0.8 - x) / (len + L * 0.2), 0, 1);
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
    var e0 = top[N], e1 = bot[N];
    ctx.quadraticCurveTo(e0[0] - 7, (e0[1] * 2 + e1[1]) / 3, (e0[0] + e1[0]) / 2 - 2, (e0[1] + e1[1]) / 2);
    ctx.quadraticCurveTo(e1[0] - 7, (e0[1] + e1[1] * 2) / 3, e1[0], e1[1]);
    for (i = N - 1; i >= 0; i--) ctx.lineTo(bot[i][0], bot[i][1]);
    ctx.closePath();
    var g = ctx.createLinearGradient(0, -D * 1.1, 0, D * 0.6 + 20);
    g.addColorStop(0, shade(DOG.cape, 0.12)); g.addColorStop(1, shade(DOG.cape, -0.3));
    fillStroke(ctx, g);
    ctx.strokeStyle = shade(DOG.cape, -0.42); ctx.lineWidth = 1.6; ctx.lineCap = 'round';
    ctx.beginPath();
    for (var f = 0; f < 2; f++) {
      var fk = 0.38 + f * 0.24;
      for (i = 2; i <= N - 1; i++) {
        var a = top[i], b = bot[i], m = [lerp(a[0], b[0], fk), lerp(a[1], b[1], fk) + Math.sin(t * fr - i * 0.6 + f) * 1.5];
        if (i === 2) ctx.moveTo(m[0], m[1]); else ctx.lineTo(m[0], m[1]);
      }
    }
    ctx.globalAlpha = 0.55; ctx.stroke(); ctx.globalAlpha = 1;
    ctx.strokeStyle = shade(DOG.cape, 0.35); ctx.lineWidth = 1.8;
    ctx.beginPath(); ctx.moveTo(top[1][0], top[1][1] + 2); for (i = 2; i < N; i++) ctx.lineTo(top[i][0], top[i][1] + 2); ctx.stroke();
    var mi = 9, mt = top[mi], mb = bot[mi];
    ctx.save();
    ctx.translate((mt[0] + mb[0]) / 2, (mt[1] + mb[1]) / 2);
    ctx.rotate(Math.atan2(top[mi + 1][1] - top[mi - 1][1], top[mi + 1][0] - top[mi - 1][0]) + Math.PI);
    maple(ctx, 0.46); ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.restore();
  }
  function drawScarfTails(ctx, P, L, D) {
    var t = P.t, sp = clamp((P.speed || 0) / 2000, 0.1, 1), fr = 12 + sp * 10;
    var x0 = L * 0.62, y0 = -D * 0.55;
    for (var k = 0; k < 2; k++) {
      var len = 16 + k * 6, N = 5, pts = [], i;
      for (i = 0; i <= N; i++) {
        var u = i / N;
        pts.push([x0 - u * len - k * 3, y0 + k * 5 + Math.sin(t * fr - u * 5 + k) * 4 * u + (1 - sp) * 16 * u * u]);
      }
      ctx.beginPath();
      for (i = 0; i <= N; i++) ctx.lineTo(pts[i][0], pts[i][1] - 3.5 * (1 - i / N * 0.3));
      for (i = N; i >= 0; i--) ctx.lineTo(pts[i][0], pts[i][1] + 3.5 * (1 - i / N * 0.3));
      ctx.closePath();
      fillStroke(ctx, k ? shade(DOG.scarf, -0.15) : DOG.scarf, 2);
    }
  }
  function drawTail(ctx, L, D, lk, P) {   // corgi: fluff
    var wag = Math.sin(P.t * (P.wagF || 14)) * (P.wag == null ? 0.25 : P.wag);
    ctx.save();
    ctx.translate(-L * 0.92, -D * 0.4);
    ctx.rotate(wag);
    ell(ctx, -3, 0, 10, 9); fillStroke(ctx, lk.fur);
    ell(ctx, -6, 3, 6, 5); ctx.fillStyle = lk.light; ctx.fill();
    ctx.restore();
  }
  function drawMarkings(ctx, lk, L, D) {
    ctx.save();
    bodyPath(ctx, L, D); ctx.clip();
    ell(ctx, L * 0.35, D * 0.65, L * 0.75, D * 0.55); ctx.fillStyle = lk.light; ctx.fill();
    ell(ctx, L * 0.85, 0, L * 0.3, D * 0.8); ctx.fillStyle = lk.light; ctx.fill();
    var g = ctx.createLinearGradient(0, -D, 0, D);
    g.addColorStop(0, 'rgba(255,255,255,0.16)'); g.addColorStop(0.5, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(20,10,40,0.14)');
    ctx.fillStyle = g; ctx.fillRect(-L * 1.2, -D * 1.2, L * 2.4, D * 2.4);
    ctx.restore();
  }
  function drawFluffBack(ctx, lk, L, D) {
    ctx.fillStyle = lk.fur;
    for (var i = 0; i < 4; i++) {
      var u = i / 3, x = lerp(-L * 0.8, L * 0.5, u), y = -D * (0.9 + Math.sin(u * Math.PI) * 0.12);
      ell(ctx, x, y, 7, 5.5, -0.3); ctx.fill();
    }
  }
  function drawEar(ctx, lk, R, P, far) {   // corgi: big pointy
    var t = P.t, sp = clamp((P.speed || 0) / 2200, 0, 1), lift = P.earLift || 0;
    var base = far ? 0.85 : 1, furC = far ? shade(lk.fur2, -0.15) : lk.fur, eh = 1.35, ew = 0.62;
    ctx.save();
    ctx.translate(far ? -R * 0.5 : -R * 0.18, -R * 0.72);
    ctx.rotate(-0.25 - sp * 0.55 + lift * 0.3 + Math.sin(t * 9) * 0.05 * (P.flap || 0));
    ctx.scale(base, base);
    ctx.beginPath(); ctx.moveTo(-R * ew, R * 0.25); ctx.quadraticCurveTo(-R * ew * 0.6, -R * eh * 0.6, -R * 0.05, -R * eh);
    ctx.quadraticCurveTo(R * ew * 0.5, -R * eh * 0.5, R * ew * 0.9, R * 0.2); ctx.closePath();
    fillStroke(ctx, furC);
    if (!far) {
      ctx.beginPath(); ctx.moveTo(-R * ew * 0.45, R * 0.12); ctx.quadraticCurveTo(-R * ew * 0.3, -R * eh * 0.45, -R * 0.05, -R * eh * 0.72);
      ctx.quadraticCurveTo(R * ew * 0.25, -R * eh * 0.35, R * ew * 0.45, R * 0.12); ctx.closePath();
      ctx.fillStyle = '#f4a8b8'; ctx.fill();
    }
    ctx.restore();
  }
  function drawEye(ctx, lk, R, P) {
    var ex = R * 0.36, ey = -R * 0.2, er = R * 0.27, e = P.expr || 'open';
    if (e === 'open' && P.blink) e = 'blink';
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = OL; ctx.lineWidth = 2.6;
    if (e === 'happy') {
      ctx.beginPath(); ctx.arc(ex, ey + er * 0.35, er * 0.75, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
    } else if (e === 'blink') {
      ctx.beginPath(); ctx.moveTo(ex - er * 0.8, ey + er * 0.1); ctx.quadraticCurveTo(ex, ey + er * 0.5, ex + er * 0.8, ey + er * 0.1); ctx.stroke();
    } else {
      var big = e === 'wide' ? 1.25 : 1, pupil = e === 'wide' ? 0.36 : 0.62;
      ell(ctx, ex, ey, er * 0.85 * big, er * big); fillStroke(ctx, '#ffffff', 2);
      ell(ctx, ex + er * 0.25, ey + er * 0.05, er * 0.55 * pupil / 0.62, er * 0.68 * pupil / 0.62);
      ctx.fillStyle = lk.eye; ctx.fill();
      ell(ctx, ex + er * 0.05, ey - er * 0.35, er * 0.22, er * 0.22); ctx.fillStyle = '#ffffff'; ctx.fill();
      if (e === 'squint') {
        ctx.beginPath(); ctx.moveTo(ex - er * 1.1, ey - er * 1.1); ctx.lineTo(ex + er * 1.1, ey - er * 0.35); ctx.lineTo(ex + er * 1.1, ey - er * 1.4); ctx.lineTo(ex - er * 1.1, ey - er * 1.4); ctx.closePath();
        ctx.fillStyle = lk.fur; ctx.fill();
        ctx.beginPath(); ctx.moveTo(ex - er * 1.0, ey - er * 1.05); ctx.lineTo(ex + er * 1.0, ey - er * 0.4); ctx.stroke();
      }
    }
    var brow = P.brow || 0;
    ctx.strokeStyle = OL; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(ex - er * 0.8, ey - er * 1.35 - brow * er * 0.3); ctx.lineTo(ex + er * 0.7, ey - er * 1.35 + brow * er * 0.5); ctx.stroke();
  }
  function drawMouth(ctx, R, P, mx, my, rx, ry) {
    var m = P.mouth || 'smile', t = P.t || 0, sp = clamp((P.speed || 0) / 2200, 0, 1);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (m === 'grin' || m === 'pant') {
      ctx.beginPath();
      ctx.moveTo(mx - rx * 0.1, my + ry * 0.55);
      ctx.quadraticCurveTo(mx + rx * 0.45, my + ry * 0.75, mx + rx * 0.8, my + ry * 0.45);
      ctx.quadraticCurveTo(mx + rx * 0.4, my + ry * 1.9, mx - rx * 0.1, my + ry * 0.55);
      fillStroke(ctx, '#6b1f2e', 2);
      var flutter = Math.sin(t * (m === 'pant' ? 14 : 24)) * (m === 'pant' ? 1.5 : 3 * sp);
      var tl = m === 'pant' ? 1.0 : lerp(0.9, 1.5, sp), ta = lerp(0.35, 1.25, m === 'pant' ? 0.1 : sp);
      ctx.save(); ctx.translate(mx + rx * 0.15, my + ry * 1.05); ctx.rotate(ta);
      ctx.beginPath(); ctx.moveTo(-ry * 0.35, -ry * 0.2); ctx.quadraticCurveTo(-ry * 0.5, ry * tl, 0, ry * tl * 1.1 + flutter); ctx.quadraticCurveTo(ry * 0.5, ry * tl, ry * 0.35, -ry * 0.2); ctx.closePath();
      fillStroke(ctx, '#ff7a93', 1.8);
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, ry * tl * 0.7); ctx.strokeStyle = '#d94f6c'; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.restore();
    } else if (m === 'o') {
      ell(ctx, mx + rx * 0.3, my + ry * 1.05, ry * 0.32, ry * 0.42); fillStroke(ctx, '#4a1622', 2);
    } else {
      ctx.beginPath(); ctx.moveTo(mx - rx * 0.05, my + ry * 0.6); ctx.quadraticCurveTo(mx + rx * 0.35, my + ry * 1.0, mx + rx * 0.72, my + ry * 0.5);
      ctx.strokeStyle = OL; ctx.lineWidth = 2; ctx.stroke();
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
    g.addColorStop(0, '#f03e3e'); g.addColorStop(1, '#b0151c');
    fillStroke(ctx, g, 2.2);
    ell(ctx, -R * 0.06, -R * 0.8, R * 0.98, R * 0.27, -0.06); fillStroke(ctx, '#ffffff', 2.2);
    ctx.fillStyle = '#e3eaf3'; ell(ctx, -R * 0.06, -R * 0.72, R * 0.86, R * 0.1, -0.06); ctx.fill();
    ell(ctx, tipX, tipY, R * 0.3, R * 0.3); fillStroke(ctx, '#ffffff', 2.2);
  }
  function drawGoggles(ctx, R, up) {
    var gx = up ? R * 0.05 : R * 0.36, gy = up ? -R * 0.82 : -R * 0.2, gr = R * (up ? 0.3 : 0.4);
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (up) { ctx.moveTo(-R * 0.95, -R * 0.35); ctx.quadraticCurveTo(-R * 0.6, -R * 0.95, gx - gr, gy); }
    else { ctx.moveTo(-R * 0.98, -R * 0.05); ctx.quadraticCurveTo(-R * 0.3, -R * 0.42, gx - gr, gy - gr * 0.1); }
    ctx.strokeStyle = OL; ctx.lineWidth = 7.5; ctx.stroke();
    ctx.strokeStyle = shade(DOG.scarf, -0.1); ctx.lineWidth = 4.5; ctx.stroke();
    ell(ctx, gx, gy, gr, gr * 1.02);
    ctx.fillStyle = up ? '#8fd0ff' : 'rgba(150,215,255,0.28)'; ctx.fill();
    ctx.lineWidth = R * 0.13; ctx.strokeStyle = '#3b4252'; ctx.stroke();
    ctx.lineWidth = 1.6; ctx.strokeStyle = OL; ell(ctx, gx, gy, gr + R * 0.07, gr * 1.02 + R * 0.07); ctx.stroke();
    ctx.beginPath(); ctx.arc(gx, gy, gr * 0.7, -2.6, -1.6); ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 2; ctx.stroke();
  }
  function drawHead(ctx, P) {
    var lk = DOG.look, R = lk.head, sn = lk.snL, sh = lk.snH, i;
    drawEar(ctx, lk, R, P, true);
    ell(ctx, 0, 0, R * 1.02, R * 0.95);
    var hg = ctx.createRadialGradient(-R * 0.3, -R * 0.45, R * 0.1, 0, 0, R * 1.1);
    hg.addColorStop(0, shade(lk.fur, 0.14)); hg.addColorStop(1, lk.fur);
    fillStroke(ctx, hg);
    ctx.fillStyle = lk.light;   // cheek fluff
    for (i = 0; i < 4; i++) { ell(ctx, -R * 0.55 + i * R * 0.18, R * 0.62 + Math.sin(i * 2) * 2, R * 0.28, R * 0.24); ctx.fill(); }
    ctx.save(); ell(ctx, 0, 0, R * 1.02, R * 0.95); ctx.clip();   // corgi blaze
    ctx.fillStyle = lk.light;
    ctx.beginPath(); ctx.moveTo(R * 0.55, -R * 1.1); ctx.quadraticCurveTo(R * 0.3, -R * 0.3, R * 0.7, R * 0.05); ctx.lineTo(R * 1.2, R * 1.2); ctx.lineTo(-R * 0.1, R * 1.2);
    ctx.quadraticCurveTo(R * 0.1, R * 0.3, R * 0.25, -R * 1.1); ctx.closePath(); ctx.fill();
    ctx.restore();
    var mx = R * 0.62 + sn * 0.45, my = R * 0.3, rx = sn * 0.62 + R * 0.2, ry = sh;
    ell(ctx, mx, my, rx, ry, 0.05); fillStroke(ctx, lk.light);
    ell(ctx, mx - rx * 0.62, my - ry * 0.1, ry * 0.9, ry * 0.85); ctx.fillStyle = lk.light; ctx.fill();
    drawMouth(ctx, R, P, mx, my, rx, ry);
    ctx.beginPath();
    var nx = mx + rx * 0.88, ny = my - ry * 0.42;
    ctx.moveTo(nx - 5.5, ny - 2.5); ctx.quadraticCurveTo(nx + 2, ny - 6, nx + 6, ny - 1); ctx.quadraticCurveTo(nx + 4, ny + 5, nx - 1, ny + 4); ctx.quadraticCurveTo(nx - 7, ny + 2, nx - 5.5, ny - 2.5);
    ctx.fillStyle = '#1d1820'; ctx.fill();
    ell(ctx, nx - 0.5, ny - 2.2, 2.2, 1.2, -0.3); ctx.fillStyle = 'rgba(255,255,255,0.75)'; ctx.fill();
    ctx.fillStyle = shade(lk.light, -0.35);
    for (i = 0; i < 3; i++) { ell(ctx, mx + rx * (0.05 + i * 0.18), my + ry * 0.05 - i * 1.2, 0.9, 0.9); ctx.fill(); }
    ell(ctx, R * 0.15, R * 0.38, R * 0.2, R * 0.12); ctx.fillStyle = 'rgba(255,120,150,0.28)'; ctx.fill();
    drawEye(ctx, lk, R, P);
    if (P.goggles !== 'none') drawGoggles(ctx, R, P.goggles === 'up');
    drawEar(ctx, lk, R, P, false);
  }
  // pose: { t, mode:'fly'|'sit', speed, flap 0..1, expr, mouth, brow, blink, goggles:'on'|'up'|'none', santa, wag, wagF, capeHang, capeLen, earLift, headRot }
  function drawDog(ctx, P) {
    var lk = DOG.look, t = P.t || 0, mode = P.mode || 'fly';
    var L = lk.len / 2, D = lk.dep / 2, l1 = lk.leg * 0.52, l2 = lk.leg * 0.55, lw = lk.legW;
    var flap = P.flap || 0, fa, fk, ba, bk, fa2, fk2, ba2, bk2, ph = t * 21;
    if (mode === 'sit') { fa = 0.05 + Math.sin(t * 3) * 0.03; fk = 0; ba = 1.25; bk = -2.5; }
    else {
      fa = lerp(GLIDE.fa, 1.05 + Math.sin(ph) * 0.75, flap); fk = lerp(GLIDE.fk, -0.6 + Math.sin(ph + 1.3) * 0.7, flap);
      ba = lerp(GLIDE.ba, -0.85 + Math.sin(ph + Math.PI) * 0.55, flap); bk = lerp(GLIDE.bk, 0.6 + Math.sin(ph + Math.PI + 1.3) * 0.5, flap);
    }
    fa2 = fa - 0.25; fk2 = fk; ba2 = ba + 0.2; bk2 = bk;
    if (mode === 'fly' && flap > 0.05) { fa2 = lerp(GLIDE.fa - 0.2, 1.05 + Math.sin(ph + Math.PI) * 0.75, flap); fk2 = lerp(GLIDE.fk, -0.6 + Math.sin(ph + Math.PI + 1.3) * 0.7, flap); ba2 = lerp(GLIDE.ba + 0.2, -0.85 + Math.sin(ph) * 0.55, flap); }
    var hipF = [L * 0.55, D * 0.35], hipB = [-L * 0.62, D * 0.3];
    var legCol = lk.light, farLeg = shade(legCol, -0.18), paw = lk.light;
    limb(ctx, hipF[0] - 5, hipF[1] - 2, fa2, l1, fk2, l2, lw * 0.92, farLeg, shade(paw, -0.15));
    limb(ctx, hipB[0] - 3, hipB[1] - 2, ba2, l1, bk2, l2, lw, farLeg, shade(paw, -0.15));
    limb(ctx, hipF[0], hipF[1], fa, l1, fk, l2, lw, legCol, paw);
    limb(ctx, hipB[0], hipB[1], ba, l1, bk, l2, lw * 1.08, legCol, paw);
    drawTail(ctx, L, D, lk, P);
    bodyPath(ctx, L, D);
    fillStroke(ctx, lk.fur);
    drawMarkings(ctx, lk, L, D);
    drawFluffBack(ctx, lk, L, D);
    ctx.strokeStyle = OL; ctx.lineWidth = 1.6; ctx.globalAlpha = 0.45; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(hipB[0] + 4, hipB[1] - 4, D * 0.62, -2.5, -0.9); ctx.stroke();
    ctx.beginPath(); ctx.arc(hipF[0] - 2, hipF[1] - 2, D * 0.5, -2.2, -1.1); ctx.stroke();
    ctx.globalAlpha = 1;
    drawCape(ctx, P, L, D);
    drawScarfTails(ctx, P, L, D);
    ctx.save();
    ctx.translate(L * 0.74, -D * 0.45); ctx.rotate(0.45);
    ctx.beginPath(); ctx.moveTo(-6, -D * 0.6); ctx.quadraticCurveTo(-9, 0, -6, D * 0.65); ctx.lineTo(7, D * 0.6); ctx.quadraticCurveTo(10, 0, 7, -D * 0.6); ctx.closePath();
    fillStroke(ctx, DOG.scarf, 2);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(-6, -D * 0.2); ctx.lineTo(7, -D * 0.22); ctx.moveTo(-6, D * 0.2); ctx.lineTo(7, D * 0.18); ctx.stroke();
    ctx.restore();
    var R = lk.head, hx = L * 0.72 + R * 0.5, hy = -D * 0.62 - R * 0.32, hr = P.headRot || 0;
    if (mode === 'sit') hr += Math.sin(t * 2.5) * 0.08 + 0.15;
    ctx.save();
    ctx.translate(hx, hy); ctx.rotate(hr);
    drawHead(ctx, P);
    if (P.santa) drawSantaHat(ctx, R, Math.sin(t * 3.1) * 0.6 + (P.speed ? Math.min(1, P.speed / 1500) * -0.5 : 0));
    ctx.restore();
  }
  function blinkAt(t) { return t % 3.7 > 3.55; }

  /* ==================================================================== the game's particle art (js/fx.js, js/objects.js) */
  function cv(w, h) { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  var sprCache = {};
  function rgba(hex, a) { var c = parseHex(hex); return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }
  function starSpr(col) {   // 4-point twinkle with glow (fx.js starSpr)
    return sprCache['s' + col] || (sprCache['s' + col] = (function () {
      var c = cv(64, 64), x = c.getContext('2d');
      var g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, rgba(col, 0.85)); g.addColorStop(0.28, rgba(col, 0.3)); g.addColorStop(1, rgba(col, 0));
      x.fillStyle = g; x.fillRect(0, 0, 64, 64);
      x.fillStyle = col; x.beginPath();
      x.moveTo(32, 1); x.quadraticCurveTo(35, 29, 63, 32); x.quadraticCurveTo(35, 35, 32, 63); x.quadraticCurveTo(29, 35, 1, 32); x.quadraticCurveTo(29, 29, 32, 1);
      x.fill();
      x.fillStyle = '#ffffff'; x.beginPath(); x.arc(32, 32, 4.5, 0, TAU); x.fill();
      return c;
    })());
  }
  function dotSpr() {   // soft snow dot
    return sprCache.d || (sprCache.d = (function () {
      var c = cv(32, 32), x = c.getContext('2d'), g = x.createRadialGradient(16, 16, 0, 16, 16, 16);
      g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.45, 'rgba(255,255,255,0.85)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g; x.fillRect(0, 0, 32, 32); return c;
    })());
  }
  var PRESENT_COLS = [['#e63946', '#ffd43b'], ['#2a9d8f', '#ffffff'], ['#3a86ff', '#ffd43b'], ['#9d4edd', '#ffd6ff'], ['#f77f00', '#fff3bf']];
  function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
  function presentSpr(ci) {   // objects.js presentSprite: box, ribbons, lid, bow
    return sprCache['p' + ci] || (sprCache['p' + ci] = (function () {
      var cnv = cv(150, 160), c = cnv.getContext('2d'), base = PRESENT_COLS[ci][0], rib = PRESENT_COLS[ci][1];
      c.translate(75, 85);
      var gd = c.createRadialGradient(0, -4, 0, 0, -4, 62);
      gd.addColorStop(0, 'rgba(255,255,255,0.5)'); gd.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = gd; c.beginPath(); c.arc(0, -4, 62, 0, TAU); c.fill();
      var bg = c.createLinearGradient(-28, -20, 30, 30);
      bg.addColorStop(0, shade(base, 0.22)); bg.addColorStop(1, shade(base, -0.32));
      c.fillStyle = bg; rr(c, -28, -20, 56, 48, 6); c.fill();
      c.strokeStyle = shade(base, -0.55); c.lineWidth = 2.5; c.stroke();
      c.fillStyle = 'rgba(0,0,0,0.12)'; c.fillRect(-26, 12, 52, 14);
      c.fillStyle = rib; c.fillRect(-6, -20, 12, 48); c.fillRect(-28, -2, 56, 9);
      var lg = c.createLinearGradient(0, -33, 0, -17);
      lg.addColorStop(0, shade(base, 0.38)); lg.addColorStop(1, shade(base, -0.12));
      c.fillStyle = lg; rr(c, -33, -33, 66, 15, 5); c.fill(); c.stroke();
      c.fillStyle = rib; c.fillRect(-6, -33, 12, 15);
      c.fillStyle = 'rgba(255,255,255,0.4)'; c.fillRect(-6, -33, 3.5, 61);
      c.fillStyle = rib; c.strokeStyle = shade(rib, -0.4); c.lineWidth = 2;
      for (var s = -1; s <= 1; s += 2) {
        c.beginPath(); c.moveTo(0, -34);
        c.bezierCurveTo(s * 8, -58, s * 36, -56, s * 27, -38); c.bezierCurveTo(s * 20, -31, s * 8, -33, 0, -34);
        c.fill(); c.stroke();
        c.beginPath(); c.moveTo(0, -33); c.lineTo(s * 14, -18); c.lineTo(s * 9, -16); c.closePath(); c.fill(); c.stroke();
      }
      c.beginPath(); c.ellipse(0, -35, 7, 6, 0, 0, TAU); c.fill(); c.stroke();
      c.fillStyle = 'rgba(255,255,255,0.3)'; rr(c, -24, -15, 8, 26, 4); c.fill();
      return cnv;
    })());
  }
  var CONFETTI_COLS = ['#e63946', '#ffb703', '#2a9d8f', '#3a86ff', '#ff006e', '#ffffff', '#8338ec', '#06d6a0'];

  /* ==================================================================== effects layer (full-page canvas, only while something is on it) */
  var fx = null, parts = [], keepFx = false;
  function fxCanvas() {
    if (fx) return fx;
    var c = document.createElement('canvas');
    c.className = 'sdog-fx';
    document.body.appendChild(c);
    fx = { c: c, ctx: c.getContext('2d') };
    sizeFx();
    return fx;
  }
  function sizeFx() {
    if (!fx) return;
    var d = Math.min(2, window.devicePixelRatio || 1);
    fx.d = d; fx.c.width = Math.round(innerWidth * d); fx.c.height = Math.round(innerHeight * d);
  }
  function part(kind, x, y, vx, vy, life, size, o) {
    if (RM) return;
    fxCanvas();
    var p = { k: kind, x: x, y: y, vx: vx, vy: vy, life: life, age: 0, s: size, rot: R(0, TAU), vr: R(-6, 6), g: 0, drag: 0 };
    for (var key in o) p[key] = o[key];
    parts.push(p);
  }
  function sparkle(x, y, n, sp, col) {
    for (var i = 0; i < n; i++) {
      var a = R(0, TAU), s = R(0.15, 1) * sp;
      part('spark', x, y, Math.cos(a) * s, Math.sin(a) * s, R(0.45, 1.1), R(10, 20), { spr: starSpr(col || (Math.random() < 0.6 ? '#ffc300' : '#ffe066')), drag: 2.6 });
    }
  }
  function confetti(x, y, n, sp) {
    for (var i = 0; i < n; i++) {
      var a = R(-Math.PI * 0.95, -Math.PI * 0.05), s = R(0.3, 1) * sp, col = CONFETTI_COLS[i % CONFETTI_COLS.length];
      part('conf', x, y, Math.cos(a) * s, Math.sin(a) * s, R(1.0, 1.9), R(7, 11), { col: col, col2: shade(col, -0.3), g: 520, drag: 2.2, vr: R(-10, 10), ph: R(0, TAU) });
    }
  }
  function snow(x, y, n, sp) {
    for (var i = 0; i < n; i++) {
      var a = R(-Math.PI + 0.12, -0.12), s = R(0.25, 1) * sp;
      part('snow', x + R(-20, 20), y, Math.cos(a) * s, Math.sin(a) * s, R(0.5, 1.1), R(4, 10), { g: 900, drag: 1.2 });
    }
  }
  function stepFx(dt) {
    if (!fx) return;
    var c = fx.ctx, d = fx.d;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, fx.c.width, fx.c.height);
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.age += dt;
      if (p.age >= p.life) { parts.splice(i, 1); continue; }
      var dr = Math.exp(-p.drag * dt);
      p.vx *= dr; p.vy = p.vy * dr + p.g * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
      var k = p.age / p.life;
      c.globalAlpha = k > 0.7 ? (1 - k) / 0.3 : 1;
      c.setTransform(d, 0, 0, d, p.x * d, p.y * d);
      c.rotate(p.rot);
      if (p.k === 'spark') {
        var s = p.s * (1 - k * 0.5);
        c.drawImage(p.spr, -s, -s, s * 2, s * 2);
      } else if (p.k === 'conf') {
        var fl = Math.cos(p.rot * 1.7 + p.ph);
        c.fillStyle = fl > 0 ? p.col : p.col2;
        c.fillRect(-p.s / 2, -p.s * 0.28 * Math.abs(fl) - 0.5, p.s, p.s * 0.56 * Math.abs(fl) + 1);
      } else if (p.k === 'snow') {
        c.drawImage(dotSpr(), -p.s, -p.s, p.s * 2, p.s * 2);
      } else if (p.k === 'gift') {
        var q = p.s / 150; c.scale(q, q);
        c.drawImage(p.spr, -75, -85);
      } else if (p.k === 'hat') {
        c.scale(p.sx * p.s, p.s); c.translate(0, 23); drawSantaHat(c, 21, 0);
      }
    }
    c.globalAlpha = 1;
    if (!parts.length && !keepFx) { fx.c.parentNode.removeChild(fx.c); fx = null; }
  }

  /* ==================================================================== sound: tiny sleigh-bell jingles */
  var ac;
  function jingle(notes) {
    if (!CFG.sound) return;
    try {
      ac = ac || new (window.AudioContext || window.webkitAudioContext)();
      var t0 = ac.currentTime + 0.01;
      notes.forEach(function (f, i) {
        [1, 2.76, 5.4].forEach(function (h, k) {
          var o = ac.createOscillator(), g = ac.createGain(), t = t0 + i * 0.075;
          o.type = 'sine'; o.frequency.value = f * h;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime([0.06, 0.025, 0.012][k], t + 0.005);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45 / (k + 1));
          o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + 0.5);
        });
      });
    } catch (e) { /* no audio: fine */ }
  }

  /* ==================================================================== UI */
  var CSS = [
    '.sdog-w{position:fixed;bottom:0;~side:0;width:200px;height:170px;z-index:2147483000;pointer-events:none;font-family:ui-rounded,"SF Pro Rounded","Nunito",system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}',
    '.sdog-w canvas{position:absolute;inset:0;width:100%;height:100%}',
    '.sdog-w canvas.sdog-dog{inset:auto;bottom:-90px;left:-80px;width:360px;height:370px}',
    '.sdog-w .sdog-drift{opacity:0;transform:translateY(14px);transition:opacity .5s,transform .6s cubic-bezier(.34,1.56,.64,1)}',
    '.sdog-w.sdog-in .sdog-drift{opacity:1;transform:none}',
    '.sdog-hit{position:absolute;~side:38px;bottom:10px;width:124px;height:124px;padding:0;margin:0;border:0;background:none;border-radius:50%;cursor:pointer;pointer-events:auto;-webkit-tap-highlight-color:transparent}',
    '.sdog-hit:focus-visible{outline:3px solid #ffd60a;outline-offset:2px}',
    '.sdog-fx{position:fixed;inset:0;width:100%;height:100%;z-index:2147482999;pointer-events:none}'
  ].join('').replace(/~side/g, CFG.side);

  /* ==================================================================== the Easter egg */
  var wrap, cnv, ctx, hit, W = 200, H = 170, CW = 360, CH = 370, CB = 90, S = 1.05;   // CB: dog canvas extends this far below the screen edge   // S: dog units -> CSS px
  var dir = CFG.side === 'right' ? -1 : 1;    // faces into the page
  var st = { act: 'enter', at: 0 }, clicks = 0, T0 = 0, last = 0, now = 0, hatOn = true;
  var rafId = 0, styled = false, leaving = false;
  function raf(cb) { rafId = window.requestAnimationFrame(cb); }

  function build() {
    if (!styled) { var s = document.createElement('style'); s.textContent = CSS; document.head.appendChild(s); styled = true; }
    wrap = document.createElement('div');
    wrap.className = 'sdog-w';
    wrap.innerHTML = '<canvas class="sdog-dog"></canvas><canvas class="sdog-drift"></canvas><button type="button" class="sdog-hit" data-testid="Santa-Dog" aria-label="Santa dog. Pet him!"></button>';
    document.body.appendChild(wrap);
    var cs = wrap.querySelectorAll('canvas');
    cnv = cs[0]; ctx = cnv.getContext('2d');
    hit = wrap.querySelector('.sdog-hit');
    var d = Math.min(2, window.devicePixelRatio || 1);
    cnv.width = CW * d; cnv.height = CH * d; cnv.d = d;
    drawDrift(cs[1], d);
    setTimeout(function () { wrap.classList.add('sdog-in'); }, RM ? 0 : 500);
    hit.addEventListener('click', onClick);
    addEventListener('resize', sizeFx);
  }

  // little snow drift for the dog to sit in (game's snow style: white, blue-grey rim, soft shade)
  function drawDrift(c, d) {
    c.width = W * d; c.height = H * d;
    var x = c.getContext('2d'), gy = H - 36, cx = W / 2 + 4 * dir;
    x.setTransform(d, 0, 0, d, cx * d, 0);
    x.beginPath(); x.moveTo(-92, H + 2);
    x.quadraticCurveTo(-84, gy + 18, -62, gy + 12); x.quadraticCurveTo(-50, gy - 2, -30, gy + 4);
    x.quadraticCurveTo(-12, gy - 6, 8, gy + 2); x.quadraticCurveTo(30, gy - 8, 50, gy + 5);
    x.quadraticCurveTo(70, gy + 2, 80, gy + 16); x.quadraticCurveTo(94, gy + 24, 96, H + 2); x.closePath();
    var g = x.createLinearGradient(0, gy - 8, 0, H);
    g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#dbe8f6');
    x.fillStyle = g; x.fill();
    x.strokeStyle = 'rgba(140,170,210,0.8)'; x.lineWidth = 2; x.stroke();
    x.fillStyle = '#dbe8f6'; x.beginPath(); x.ellipse(4, gy + 14, 60, 5, 0, 0, TAU); x.fill();
    x.fillStyle = '#ffffff';
    [[-70, 8, 4], [-40, 1, 5], [-6, -1, 4], [36, 0, 5], [66, 9, 3]].forEach(function (b) { x.beginPath(); x.arc(b[0], gy + b[1], b[2], 0, TAU); x.fill(); });
  }

  // where the dog is on screen (px), for effects
  function dogXY() {
    var r = cnv.getBoundingClientRect();
    return [r.left + CW / 2, r.top + CH - CB - 84];
  }
  function set(act) { st = { act: act, at: now }; }

  function onClick() {
    if (!wrap) return;
    if (RM) return rmClick();
    if (st.act !== 'idle') return;
    clicks++;
    var c = dogXY();
    if (clicks === 1) {
      jingle([1318, 1568]);
      set('hop');
      sparkle(c[0], c[1], 18, 380);
    } else if (clicks === 2) {
      jingle([1175, 1318, 1568, 1760]);
      set('flip');
      confetti(c[0], c[1] - 20, 46, 620);
      for (var i = 0; i < 4; i++) part('gift', c[0], c[1] - 30, R(-160, 160), R(-520, -380), 1.6, R(34, 44), { spr: presentSpr(i % PRESENT_COLS.length), g: 900, vr: R(-4, 4) });
    } else {
      jingle([1047, 1318, 1568, 2093, 2637]);
      set('launch');
      keepFx = true;
    }
  }
  // no-motion version: the dog stays put and just looks happy (one still frame per click); the third click goes to the game
  function rmClick() {
    if (clicks >= 3) return;
    clicks++;
    jingle(clicks < 3 ? [1318, 1568] : [1047, 1318, 1568, 2093]);
    raf(frame);
    if (clicks === 3) setTimeout(go, 500);
  }

  // per-frame: pose for the current action, draw the dog, move the wrapper
  function frame(ts) {
    now = ts / 1000;
    var dt = Math.min(0.05, last ? now - last : 0.016); last = now;
    if (leaving && st.act === 'idle') set('leave');
    var t = now - T0, a = now - st.at;
    // sitting = the game's 'stopped' pose: body tilted nose-up, goggles pushed up, panting, tail going
    var P = { t: t, mode: 'sit', speed: 0, flap: 0, expr: 'open', mouth: 'pant', blink: blinkAt(t), goggles: 'up', santa: hatOn, wag: 0.5, wagF: 18, capeHang: -24, capeLen: 0.5 };
    var ang = 0.5, lift = DOG.look.dep * 0.5 + 6, rot = 0, sq = 1, ox = 0, oy = 0;
    if (RM && clicks) { P.expr = 'happy'; P.mouth = 'grin'; }

    if (st.act === 'enter') {
      // fly in from off-screen, paddling, and land in the corner
      var k = clamp(a / 1.2, 0, 1), e = 1 - Math.pow(1 - k, 2);
      ox = -dir * (1 - e) * 280; oy = -Math.sin(k * Math.PI) * 60 - (1 - e) * 120;
      P.mode = 'fly'; P.flap = 1; P.speed = 700; P.expr = 'happy'; P.mouth = 'grin'; P.goggles = 'on'; P.capeLen = 1; P.capeHang = 0; P.wag = 0.25; P.wagF = 14;
      ang = lerp(0.25, 0.1, k); lift = lerp(30, lift, k);
      if (k >= 1) { set('idle'); var c0 = dogXY(); snow(c0[0], c0[1] + 50, 18, 260); }
    } else if (st.act === 'hop') {
      var k1 = clamp(a / 0.75, 0, 1);
      oy = -Math.sin(k1 * Math.PI) * 46;
      sq = k1 < 0.12 ? 1 - k1 * 1.2 : 1;
      P.mode = 'fly'; P.flap = 1 - k1; P.expr = 'happy'; P.mouth = 'grin'; P.earLift = 0.6; P.wag = 0.7; P.wagF = 26;
      ang = lerp(0.5, 0.2, Math.sin(k1 * Math.PI));
      if (k1 >= 1) set('idle');
    } else if (st.act === 'flip') {
      var k2 = clamp(a / 1.0, 0, 1), e2 = k2 < 0.5 ? 2 * k2 * k2 : 1 - Math.pow(-2 * k2 + 2, 2) / 2;
      oy = -Math.sin(k2 * Math.PI) * 80;
      rot = -e2 * TAU;                         // backflip
      P.mode = k2 > 0.1 && k2 < 0.9 ? 'fly' : 'sit'; P.flap = 0.6; P.expr = 'happy'; P.mouth = 'grin'; P.wag = 0.9; P.wagF = 30; P.speed = 600;
      if (k2 >= 1) set('idle');
    } else if (st.act === 'launch') {
      // crouch, goggles down, hat flies off (like takeoff in the game), then rocket up and across the page
      P.goggles = 'on'; P.expr = 'squint'; P.mouth = 'grin'; P.brow = 0.8;
      if (a < 0.45) {
        sq = 1 - Math.sin(clamp(a / 0.45, 0, 1) * Math.PI / 2) * 0.18;
        P.wag = 0.9; P.wagF = 30;
      } else {
        var f = a - 0.45, c = dogXY();
        if (hatOn) {
          hatOn = false;
          part('hat', c[0] + dir * 6, c[1] - 40, -dir * 90, -380, 2.2, S, { sx: dir, g: 800, vr: -dir * 5.5, rot: 0 });
          snow(c[0], c[1] + 50, 26, 420);
        }
        ox = dir * (f * f * 900 + f * 120); oy = -(f * f * 1100 + f * 260);
        P.mode = 'fly'; P.speed = 2200; P.flap = f < 0.5 ? 1 : 0.3; P.capeLen = 1; P.wag = 0.25; P.wagF = 14;
        ang = lerp(0.5, 0.85, clamp(f * 3, 0, 1));
        if (Math.random() < 0.55) sparkle(c[0] - dir * 30, c[1], 1, 120);
        if (Math.random() < 0.4) snow(c[0] - dir * 20, c[1] + 10, 1, 160);
        var r = cnv.getBoundingClientRect();
        if (r.bottom < -20 || r.right < -20 || r.left > innerWidth + 20) {
          set('gone'); wrap.style.visibility = 'hidden';
          setTimeout(go, 500);
        }
      }
    } else if (st.act === 'leave') {
      // a small happy crouch, then an unhurried climb up and across the page, paddling, hat kept on
      P.goggles = 'on'; P.expr = 'happy'; P.mouth = 'grin';
      if (a < 0.35) {
        sq = 1 - Math.sin(clamp(a / 0.35, 0, 1) * Math.PI / 2) * 0.1;
        P.wag = 0.8; P.wagF = 26;
      } else {
        var lv = a - 0.35, c3 = dogXY();
        if (!st.puffed) { st.puffed = true; snow(c3[0], c3[1] + 50, 16, 240); wrap.classList.remove('sdog-in'); }
        ox = dir * (lv * lv * 140 + lv * 160); oy = -(lv * lv * 120 + lv * 140) + Math.sin(lv * 5) * 6;
        P.mode = 'fly'; P.speed = 900; P.flap = 1; P.capeLen = 1; P.capeHang = 0; P.wag = 0.3; P.wagF = 14;
        ang = lerp(0.5, 0.65, clamp(lv * 2, 0, 1));
        if (Math.random() < 0.25) sparkle(c3[0] - dir * 30, c3[1], 1, 90);
        var r3 = cnv.getBoundingClientRect();
        if (r3.bottom < -20 || r3.right < -20 || r3.left > innerWidth + 20) { hide(); return; }
      }
    } else if (st.act === 'gone') {
      stepFx(dt);
      raf(frame);
      return;
    }

    cnv.style.transform = 'translate(' + ox.toFixed(1) + 'px,' + oy.toFixed(1) + 'px)';
    var d = cnv.d;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cnv.width, cnv.height);
    // ground anchor at the bottom centre; mirrored so the dog faces into the page
    ctx.setTransform(d, 0, 0, d, (CW / 2 + 4 * dir) * d, (CH - CB - 27) * d);
    ctx.scale(dir * S, S * sq);
    ctx.translate(0, -lift);
    if (rot) { ctx.translate(0, -10); ctx.rotate(rot); ctx.translate(0, 10); }
    ctx.rotate(-ang);
    drawDog(ctx, P);
    stepFx(dt);
    if (!RM) raf(frame);   // reduced motion: one still frame, no loop
  }
  function tellHost(msg) { if (CFG.frame && window.parent !== window) window.parent.postMessage(msg, '*'); }
  function go() {
    if (CFG.frame) tellHost({ santaDog: 'go' });
    else location.href = CFG.href;
  }
  function reportHit() {
    var r = hit.getBoundingClientRect();
    tellHost({ santaDog: 'shown', hit: { right: innerWidth - r.right, bottom: innerHeight - r.bottom, width: r.width, height: r.height } });
  }

  function show() {
    if (wrap) return;
    build();
    reportHit();
    if (RM) st = { act: 'idle', at: 0 };
    raf(function (ts) { T0 = ts / 1000; st.at = T0; frame(ts); });
  }

  function hide() {
    if (!wrap) return;
    window.cancelAnimationFrame(rafId);
    removeEventListener('resize', sizeFx);
    wrap.parentNode.removeChild(wrap);
    wrap = null;
    if (fx) { fx.c.parentNode.removeChild(fx.c); fx = null; }
    parts = []; keepFx = false; clicks = 0; hatOn = true; last = 0; leaving = false;
    st = { act: 'enter', at: 0 };
    tellHost({ santaDog: 'gone' });
  }

  // reduced motion: no flight, it just goes
  function leave() {
    if (!wrap || leaving) return;
    if (RM) return hide();
    leaving = true;
  }

  window.SantaDog = { show: show, hide: hide, leave: leave, config: CFG };
  if (CFG.frame) {
    addEventListener('message', function (e) {
      if (e.source !== window.parent || !e.data) return;
      if (e.data.santaDog === 'click') onClick();
      else if (e.data.santaDog === 'leave') leave();
    });
  }
  var forced = /[?&#]santadog\b/.test(location.search + location.hash);
  if (forced || Math.random() < CFG.chance) {
    var start = function () { setTimeout(show, forced ? 300 : CFG.delay); };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
  }
})();
