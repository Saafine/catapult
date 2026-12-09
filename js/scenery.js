/* =====================================================================
 * scenery.js  (owner: Art)
 * Everything in the world that is not the dog, a gameplay object or FX:
 *   - sky (winter afternoon -> stratosphere -> space), sun, moon, aurora,
 *     starfield + Milky Way, Earth limb with atmosphere at extreme altitude
 *   - layered parallax with atmospheric haze that follows the sky colour:
 *     main Rockies range, front ranges (grow as you fly west, Three Sisters
 *     at Canmore, Mt Rundle at Banff), Calgary skyline (Saddledome, Calgary
 *     Tower, downtown core, Bow River), foothills, forest band
 *   - cloud sea when above the deck, world-space clouds you fly through
 *   - snowy ground with the Trans-Canada highway, biome props (houses with
 *     Christmas lights, ranches, forests, cabins), km posts, road signs
 *   - Falkbuilt factory + steel ski-jump in-run on the roof (cached)
 *   - foreground snowfall + vignette
 *
 * API (called by game.js render, ctx in CSS-pixel space):
 *   DL.Scenery.init()
 *   DL.Scenery.drawSky(ctx, view)
 *   DL.Scenery.drawBackground(ctx, view)
 *   DL.Scenery.drawGround(ctx, view)
 *   DL.Scenery.drawFactory(ctx, view)
 *   DL.Scenery.drawForeground(ctx, view)
 *   DL.Scenery.spaceFactor(y) -> 0..1 (how "space" the sky is at altitude y)
 * Heavy static art is cached to offscreen canvases (sprites); mountains are
 * vector (crisp at every scale, infinite and non-repeating via hashing).
 * ===================================================================== */
(function () {
  'use strict';
  var DL = window.DL, U = DL.U, CFG = DL.CFG;
  var Sc = (DL.Scenery = {});
  var TAU = Math.PI * 2, KM = U.fromKm(1);
  var ss = U.smoothstep, lerp = U.lerp, clamp = U.clamp;

  /* ================================================================ helpers */
  function hash(i, s) {
    var h = Math.imul(i | 0, 374761393) ^ Math.imul((s | 0) + 1013, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function rgb(c, a) {
    return a == null ? 'rgb(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ')'
      : 'rgba(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ',' + (+a).toFixed(3) + ')';
  }
  function mixc(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
  function sprite(w, h, ax, ay, scale, fn) {
    var c = DL.makeCanvas(w, h, scale);
    c.ctx.translate(ax, ay);
    fn(c.ctx, c);
    c.ax = ax; c.ay = ay;
    return c;
  }
  // draw a cached sprite so that its anchor lands on screen (sx, sy), k = units -> px
  function blit(ctx, s, sx, sy, k, flip) {
    if (flip) {
      ctx.save(); ctx.translate(sx, sy); ctx.scale(-1, 1);
      ctx.drawImage(s.canvas, -s.ax * k, -s.ay * k, s.w * k, s.h * k);
      ctx.restore();
    } else ctx.drawImage(s.canvas, sx - s.ax * k, sy - s.ay * k, s.w * k, s.h * k);
  }
  function rr(x, px, py, w, h, r) {
    x.beginPath();
    x.moveTo(px + r, py); x.arcTo(px + w, py, px + w, py + h, r); x.arcTo(px + w, py + h, px, py + h, r);
    x.arcTo(px, py + h, px, py, r); x.arcTo(px, py, px + w, py, r); x.closePath();
  }
  var BULBS = ['#ff4d4d', '#ffd34d', '#4dff88', '#4db8ff', '#ff7ae0'];

  Sc.spaceFactor = function (y) { return ss(CFG.CLOUD_Y * 1.2, CFG.SPACE_Y, y); };

  /* ================================================================ state */
  var C = {};                  // cached canvases
  var ready = false;
  var SKY = { top: [62, 118, 190], mid: [140, 184, 228], hor: [250, 214, 182], sp: 0 };

  Sc.init = function () {
    if (ready) return;
    ready = true;
    buildStars(); buildEarth(); buildMoon(); buildClouds();
    buildTrees(); buildProps(); buildSkyline(); buildCloudRow();
    try { buildFactory(); } catch (e) { console.error('[scenery] factory cache', e); C.factoryTiles = null; }
  };

  /* ================================================================ SKY */
  // altitude -> [top, mid, horizon]
  var PAL = [
    [0, [58, 112, 188], [136, 182, 228], [252, 216, 186]],
    [1800, [44, 98, 182], [112, 166, 226], [218, 228, 242]],
    [CFG.CLOUD_Y * 1.3, [26, 62, 146], [70, 124, 204], [170, 202, 238]],
    [CFG.SPACE_Y * 0.72, [9, 18, 60], [22, 46, 116], [72, 120, 204]],
    [CFG.SPACE_Y, [2, 3, 12], [5, 9, 28], [16, 30, 70]]
  ];
  function skyAt(y) {
    if (y <= PAL[0][0]) return PAL[0];
    for (var i = 0; i < PAL.length - 1; i++) {
      var a = PAL[i], b = PAL[i + 1];
      if (y < b[0]) {
        var t = ss(a[0], b[0], y);
        return [0, mixc(a[1], b[1], t), mixc(a[2], b[2], t), mixc(a[3], b[3], t)];
      }
    }
    return PAL[PAL.length - 1];
  }
  function haze(a) { return rgb(SKY.hor, a); }

  /* ---- colour script by DISTANCE (km), on top of the altitude palette: each stretch of the trip has its own
   * light. City: crisp cyan. Ranch: warm gold with tan shadows. Foothill forest: teal-green shadows. Rockies:
   * alpenglow pink-orange with a lower, warmer sun in the west. The ground-level sky colours (top/mid/hor) are
   * applied as a delta to the altitude palette that fades out on the way to space; glow = sun glow colour,
   * drop = how much lower the sun sits (share of screen height), hill/hsh = foothill colour + shadow,
   * snow = ground snow shadow, peak = extra snow tint on the far range (alpenglow). */
  var DPAL = [
    { km: 0, top: [50, 118, 198], mid: [126, 190, 234], hor: [224, 238, 246], glow: [255, 246, 226], sun: [255, 248, 228], drop: 0,
      hill: [226, 236, 248], hsh: [168, 198, 230], snow: [198, 216, 236], peak: [214, 232, 250], pa: 0.1 },
    { km: 17, top: [50, 118, 198], mid: [126, 190, 234], hor: [224, 238, 246], glow: [255, 246, 226], sun: [255, 248, 228], drop: 0,
      hill: [226, 236, 248], hsh: [168, 198, 230], snow: [198, 216, 236], peak: [214, 232, 250], pa: 0.1 },
    { km: 30, top: [66, 116, 186], mid: [158, 186, 216], hor: [255, 222, 176], glow: [255, 210, 146], sun: [255, 236, 196], drop: 0.03,
      hill: [242, 238, 232], hsh: [208, 198, 184], snow: [212, 210, 210], peak: [255, 222, 176], pa: 0.18 },
    { km: 56, top: [66, 116, 186], mid: [158, 186, 216], hor: [255, 222, 176], glow: [255, 210, 146], sun: [255, 236, 196], drop: 0.03,
      hill: [242, 238, 232], hsh: [208, 198, 184], snow: [212, 210, 210], peak: [255, 222, 176], pa: 0.18 },
    { km: 66, top: [46, 104, 168], mid: [116, 174, 198], hor: [216, 234, 216], glow: [238, 240, 204], sun: [250, 250, 232], drop: 0.02,
      hill: [224, 236, 238], hsh: [150, 190, 188], snow: [186, 210, 212], peak: [208, 236, 226], pa: 0.12 },
    { km: 80, top: [46, 104, 168], mid: [116, 174, 198], hor: [216, 234, 216], glow: [238, 240, 204], sun: [250, 250, 232], drop: 0.02,
      hill: [224, 236, 238], hsh: [150, 190, 188], snow: [186, 210, 212], peak: [208, 236, 226], pa: 0.12 },
    { km: 96, top: [60, 90, 166], mid: [178, 166, 214], hor: [255, 184, 160], glow: [255, 168, 128], sun: [255, 214, 170], drop: 0.11,
      hill: [240, 232, 238], hsh: [186, 174, 208], snow: [206, 200, 224], peak: [255, 178, 160], pa: 0.34 },
    { km: 200, top: [60, 90, 166], mid: [178, 166, 214], hor: [255, 184, 160], glow: [255, 168, 128], sun: [255, 214, 170], drop: 0.11,
      hill: [240, 232, 238], hsh: [186, 174, 208], snow: [206, 200, 224], peak: [255, 178, 160], pa: 0.34 },
    // Columbia / Thompson valleys: soft golden hour
    { km: 222, top: [56, 98, 172], mid: [156, 176, 212], hor: [250, 210, 180], glow: [255, 196, 150], sun: [255, 228, 192], drop: 0.06,
      hill: [236, 236, 242], hsh: [172, 180, 208], snow: [202, 208, 224], peak: [255, 208, 180], pa: 0.22 },
    { km: 505, top: [56, 98, 172], mid: [156, 176, 212], hor: [250, 210, 180], glow: [255, 196, 150], sun: [255, 228, 192], drop: 0.06,
      hill: [236, 236, 242], hsh: [172, 180, 208], snow: [202, 208, 224], peak: [255, 208, 180], pa: 0.22 },
    // coastal rainforest: misty grey-green
    { km: 540, top: [86, 112, 146], mid: [160, 178, 190], hor: [214, 224, 222], glow: [236, 238, 226], sun: [246, 246, 236], drop: 0.1,
      hill: [218, 228, 226], hsh: [138, 166, 158], snow: [180, 198, 196], peak: [222, 232, 232], pa: 0.08 },
    { km: 662, top: [86, 112, 146], mid: [160, 178, 190], hor: [214, 224, 222], glow: [236, 238, 226], sun: [246, 246, 236], drop: 0.1,
      hill: [218, 228, 226], hsh: [138, 166, 158], snow: [180, 198, 196], peak: [222, 232, 232], pa: 0.08 },
    // the Pacific at Vancouver: sunset over the ocean
    { km: 684, top: [52, 74, 152], mid: [196, 152, 188], hor: [255, 174, 124], glow: [255, 152, 98], sun: [255, 204, 152], drop: 0.12,
      hill: [242, 228, 228], hsh: [178, 154, 188], snow: [218, 204, 208], peak: [255, 172, 142], pa: 0.3 },
    { km: 1e9, top: [52, 74, 152], mid: [196, 152, 188], hor: [255, 174, 124], glow: [255, 152, 98], sun: [255, 204, 152], drop: 0.12,
      hill: [242, 228, 228], hsh: [178, 154, 188], snow: [218, 204, 208], peak: [255, 172, 142], pa: 0.3 }
  ];
  var DKEYS = ['top', 'mid', 'hor', 'glow', 'sun', 'hill', 'hsh', 'snow', 'peak'];
  // the distance palette at km (cached per 0.25 km step: it only changes across the transition zones)
  var dCache = { q: null, d: null };
  function distPal(km) {
    var q = Math.round(Math.max(0, km) * 4) / 4;
    if (dCache.q === q) return dCache.d;
    var i = 0;
    while (i < DPAL.length - 2 && q >= DPAL[i + 1].km) i++;
    var a = DPAL[i], b = DPAL[i + 1], t = ss(a.km, b.km, q), d = { km: q };
    for (var k = 0; k < DKEYS.length; k++) d[DKEYS[k]] = mixc(a[DKEYS[k]], b[DKEYS[k]], t);
    d.drop = lerp(a.drop, b.drop, t); d.pa = lerp(a.pa, b.pa, t);
    d.snowStr = rgb(d.snow);
    dCache.q = q; dCache.d = d;
    return d;
  }
  Sc._distPal = distPal;   // (QA)
  var DP = distPal(0);     // the distance palette of the frame being drawn (set in drawSky)
  // apply a ground-level colour delta (distance palette minus the base palette) faded by altitude weight wa
  function shiftc(c, base, d, wa) {
    return [clamp(c[0] + (d[0] - base[0]) * wa, 0, 255), clamp(c[1] + (d[1] - base[1]) * wa, 0, 255), clamp(c[2] + (d[2] - base[2]) * wa, 0, 255)];
  }

  /* ---- fast fills (see PERF.md). In Chrome's software canvas a full-screen gradient costs ~1 ms
   * and a scaled image ~1.3 ms, but a 1-pixel-wide column stretched sideways costs ~0.05 ms and
   * an image copied 1:1 ~0.08 ms. So: vertical gradients become a stretched column, and big glows
   * are cached as screen-sized images and redrawn only when they change. */
  // A pool of column canvases, one per vgrad call within a frame: redrawing a canvas the screen has
  // just drawn from would force the screen's queued drawing to rasterize early (copy-on-write).
  var COLS = [], colN = 0, colFrame = -1;
  // fill [x0,x1] x [top,bot] with a vertical gradient whose stop 0 is at y=g0 and stop 1 at y=g1
  function vgrad(ctx, v, top, bot, g0, g1, stops, x0, x1) {
    var dpr = v.dpr || 1;
    top = Math.floor(Math.max(top, -2) * dpr) / dpr; bot = Math.min(bot, v.h + 2);
    var n = Math.ceil((bot - top) * dpr);
    if (n < 1) return;
    x0 = x0 == null ? 0 : x0; x1 = x1 == null ? v.w : x1;
    // GPU canvas (phones, most desktops): a gradient fill is nearly free there, while every column canvas
    // rewritten and drawn in the same frame costs its own raster pass + flush in the GPU process (Pixel: ~10
    // per frame, a third of the frame). The column trick is for software canvases (~20x cheaper there).
    // (screen shake rotates the view, which loses the stretched-copy path anyway)
    if (DL.Render.gpu || v.shakeA) {
      var gg = ctx.createLinearGradient(0, g0, 0, g1);
      for (var si = 0; si < stops.length; si += 2) gg.addColorStop(stops[si], stops[si + 1]);
      ctx.fillStyle = gg; ctx.fillRect(x0, top, x1 - x0, bot - top);
      return;
    }
    // keyed by the render frame, not the game clock: while paused (or in hit-stop / slow-mo, or on a
    // >120 Hz screen) the clock repeats across frames and the pool would grow by a canvas per call
    var fid = v.frame != null ? v.frame : v.t;
    if (colFrame !== fid) { colFrame = fid; colN = 0; }
    var CO = COLS[colN] || (COLS[colN] = { c: null, x: null });
    colN++;
    if (!CO.c || CO.c.height < n) { CO.c = document.createElement('canvas'); CO.c.width = 1; CO.c.height = Math.ceil((v.h + 8) * dpr); CO.x = CO.c.getContext('2d'); }
    var COL = CO.c, COLX = CO.x;
    COLX.clearRect(0, 0, 1, n);
    var g = COLX.createLinearGradient(0, (g0 - top) * dpr, 0, (g1 - top) * dpr);
    for (var i = 0; i < stops.length; i += 2) g.addColorStop(stops[i], stops[i + 1]);
    COLX.fillStyle = g; COLX.fillRect(0, 0, 1, n);
    ctx.drawImage(COL, 0, 0, 1, n, x0, top, x1 - x0, n / dpr);
  }
  // fill a path with a vertical gradient: clip + stretched column (~2x cheaper than a gradient fill)
  function fillPathVGrad(ctx, v, path, top, bot, g0, g1, stops) {
    if (DL.Render.gpu) { // GPU: fill the path with the gradient directly (no clip, no column canvas)
      var gg = ctx.createLinearGradient(0, g0, 0, g1);
      for (var i = 0; i < stops.length; i += 2) gg.addColorStop(stops[i], stops[i + 1]);
      ctx.fillStyle = gg; ctx.fill(path);
      return;
    }
    ctx.save(); ctx.clip(path);
    vgrad(ctx, v, top, bot, g0, g1, stops);
    ctx.restore();
  }
  // run fn with the screen-shake rotation removed (for screen-wide smooth layers: sky, glow,
  // vignette; a <2 degree tilt is invisible on them and the unrotated copy stays on the fast path)
  function unrotated(ctx, v, fn) {
    if (!v.shakeA) return fn();
    var dpr = v.dpr || 1, sa = v.shakeA;
    ctx.save(); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); v.shakeA = 0;
    try { fn(); } finally { v.shakeA = sa; ctx.restore(); }
  }
  Sc._vgrad = vgrad;
  // screen-sized cached image, rebuilt (by draw(x, w, h)) only when key or screen size changes
  var IMG = {};
  function cachedImage(name, v, extraH, key, draw) {
    var dpr = v.dpr || 1, W = Math.ceil(v.w * dpr), H = Math.ceil((v.h + extraH) * dpr), c = IMG[name];
    if (!c || c.W !== W || c.H !== H) {
      var cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      c = IMG[name] = { c: cv, x: cv.getContext('2d'), W: W, H: H, key: null };
    }
    if (c.key !== key) {
      c.x.setTransform(1, 0, 0, 1, 0, 0); c.x.clearRect(0, 0, W, H);
      c.x.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(c.x, v.w, v.h + extraH);
      c.key = key;
    }
    return c;
  }
  // draw a cached image 1:1 at device-pixel-aligned y (keeps the fast copy path)
  function blitCached(ctx, v, c, y) {
    var dpr = v.dpr || 1;
    ctx.drawImage(c.c, 0, Math.round((y || 0) * dpr) / dpr, c.W / dpr, c.H / dpr);
  }
  // a screen-sized soft layer drawn by draw(x, w, h) (gradient fills only) at y: on the 2D canvas the cached image
  // above; with WebGL drawn directly, where a gradient fill is cheap and rebuilding the image meant re-uploading
  // ~9 MB (~30 ms on the phone, every ~0.5 s while the sun glow changes colour during the climb)
  function screenImage(ctx, v, name, extraH, key, draw, y) {
    if (ctx.isGL) { ctx.save(); ctx.translate(0, y || 0); draw(ctx, v.w, v.h + extraH); ctx.restore(); return; }
    blitCached(ctx, v, cachedImage(name, v, extraH, key, draw), y);
  }

  Sc.drawSky = function (ctx, v) {
    if (!ready) Sc.init();
    var alt = Math.max(0, v.y), sp = Sc.spaceFactor(alt), pal = skyAt(alt);
    // colour script by distance: shift the ground-level sky toward this stretch's palette (fades out with altitude)
    DP = distPal(U.toKm(v.x));
    var wa = 1 - ss(0, CFG.SPACE_Y * 0.72, alt), P0 = PAL[0];
    if (wa > 0.001) pal = [0, shiftc(pal[1], P0[1], DP.top, wa), shiftc(pal[2], P0[2], DP.mid, wa), shiftc(pal[3], P0[3], DP.hor, wa)];
    SKY.top = pal[1]; SKY.mid = pal[2]; SKY.hor = pal[3]; SKY.sp = sp;
    unrotated(ctx, v, function () {
      vgrad(ctx, v, 0, v.h, 0, v.h, [0, rgb(pal[1]), 0.5, rgb(pal[2]), 0.82, rgb(pal[3]), 1, rgb(pal[3])]);
    });

    // starfield + Milky Way
    var sa = ss(0.12, 0.8, sp);
    if (sa > 0.01) drawStars(ctx, v, sa);
    // aurora in the dark upper atmosphere
    var au = ss(CFG.CLOUD_Y * 1.1, CFG.SPACE_Y * 0.75, alt) * (1 - ss(CFG.SPACE_Y * 1.15, CFG.SPACE_Y * 1.7, alt));
    if (au > 0.02) drawAurora(ctx, v, au);
    // moon
    var mk = Math.min(v.w, v.h) / 720, mg = ss(CFG.ORBIT_Y, CFG.MILESTONES[CFG.MILESTONES.length - 1].y, alt);   // MOON SHOT: it looms
    var mx = v.w * lerp(0.16, 0.3, mg), my = v.h * lerp(0.2 - 0.06 * sp, 0.3, mg);
    ctx.globalAlpha = lerp(0.55, 1, sp);
    var ms = mk * lerp(0.55, 0.8, sp) * (1 + 3.5 * mg);
    ctx.drawImage(C.moon.canvas, mx - 60 * ms, my - 60 * ms, 120 * ms, 120 * ms);
    ctx.globalAlpha = 1;
    // sun: low winter sun to the west. Its glow goes over the stars, aurora and moon (washes them out
    // near the sun), as before the fast-fill rework
    unrotated(ctx, v, function () { drawSunGlow(ctx, v, sp, alt); });
    drawSun(ctx, v, sp, alt);
    // far wispy clouds over the horizon
    if (sp < 0.9) drawSkyClouds(ctx, v, 1 - sp);
    // Earth's curvature at extreme altitude
    if (sp > 0.25) drawEarth(ctx, v, sp, alt);
  };

  var SUN_DROP_MAX = 0.12;   // the lowest the distance palette puts the sun (share of screen height)
  function sunPos(v, alt) {
    var k = Math.min(v.w, v.h) / 720;
    return { k: k, x: v.w * 0.8, y: v.h * (0.3 - 0.08 * ss(0, CFG.SPACE_Y, alt) + Math.min(SUN_DROP_MAX, DP.drop) * (1 - ss(0, CFG.SPACE_Y * 0.8, alt))) };
  }
  // the glow image is drawn for the lowest sun position (0.3 h + SUN_DROP_MAX) with spare height below; the sun
  // only rises from there (by up to 0.08 h with altitude, + the distance drop), so shifting the image up keeps
  // the screen covered
  function drawSunGlow(ctx, v, sp, alt) {
    // sp is quantized (25 steps) and the distance tint to 8-step colours: the glow is soft, and rebuilding it
    // costs ~1 ms (+ a texture upload on GPU), so it only rebuilds while crossing a colour-script transition
    var P = sunPos(v, alt), sy0 = v.h * (0.3 + SUN_DROP_MAX), m = v.h * (0.1 + SUN_DROP_MAX);
    sp = Math.round(sp * 25) / 25;
    var gc = DP.glow, q = function (n) { return Math.round(n / 8) * 8; };
    var gr = q(gc[0]), gg = q(gc[1]), gb = q(gc[2]);
    screenImage(ctx, v, 'sunGlow', m, sp + '|' + gr + ',' + gg + ',' + gb, function (x, w, h) {
      var sx = w * 0.8, sy = sy0;
      var R = Math.max(w, v.h) * lerp(0.55, 0.3, sp);
      var g = x.createRadialGradient(sx, sy, 0, sx, sy, R);
      if (sp < 0.6) {
        // core stays near-white, the halo takes this stretch's light (cyan-white city, gold ranch, alpenglow)
        var mid = [Math.min(255, gr), Math.min(255, gg + 12), Math.min(255, gb + 14)], out = [gr, Math.max(0, gg - 14), Math.max(0, gb - 8)];
        g.addColorStop(0, 'rgba(255,246,220,' + (0.75 - sp * 0.4) + ')');
        g.addColorStop(0.08, 'rgba(' + mid.join(',') + ',' + (0.45 - sp * 0.2) + ')');
        g.addColorStop(0.35, 'rgba(' + out.join(',') + ',' + (0.16 * (1 - sp)) + ')');
        g.addColorStop(1, 'rgba(' + out.join(',') + ',0)');
      } else {
        g.addColorStop(0, 'rgba(255,255,255,0.9)');
        g.addColorStop(0.05, 'rgba(255,250,235,0.35)');
        g.addColorStop(0.25, 'rgba(200,220,255,0.06)');
        g.addColorStop(1, 'rgba(200,220,255,0)');
      }
      x.fillStyle = g; x.fillRect(0, 0, w, h);
    }, P.y - sy0);
  }
  function drawSun(ctx, v, sp, alt) {
    var P = sunPos(v, alt), k = P.k, sx = P.x, sy = P.y;
    ctx.fillStyle = sp < 0.6 ? rgb(DP.sun) : '#ffffff';
    ctx.beginPath(); ctx.arc(sx, sy, 20 * k * lerp(1, 0.7, sp), 0, TAU); ctx.fill();
    if (sp > 0.45) {
      // starburst in vacuum
      ctx.save(); ctx.translate(sx, sy); ctx.globalAlpha = ss(0.45, 1, sp) * 0.7;
      ctx.fillStyle = '#ffffff';
      for (var i = 0; i < 4; i++) {
        ctx.rotate(Math.PI / 4);
        var L = (i % 2 ? 70 : 130) * k;
        ctx.beginPath(); ctx.moveTo(-L, 0); ctx.lineTo(0, -1.6 * k); ctx.lineTo(L, 0); ctx.lineTo(0, 1.6 * k); ctx.closePath(); ctx.fill();
      }
      ctx.restore();
    }
  }

  function buildStars() {
    var W = 1024, H = 1024, c = DL.makeCanvas(W, H, 1), x = c.ctx, r = DL.RNG(4711);
    // Milky Way: soft band (seamless horizontally)
    for (var i = 0; i < 90; i++) {
      var px = r.range(0, W), py = H * 0.42 + Math.sin(px / W * TAU) * 90 + r.range(-70, 70), rad = r.range(40, 120);
      for (var o = -1; o <= 1; o++) {
        var gg = x.createRadialGradient(px + o * W, py, 0, px + o * W, py, rad);
        var col = r.chance(0.5) ? '150,130,220' : '120,170,255';
        gg.addColorStop(0, 'rgba(' + col + ',0.07)'); gg.addColorStop(1, 'rgba(' + col + ',0)');
        x.fillStyle = gg; x.fillRect(px + o * W - rad, py - rad, rad * 2, rad * 2);
      }
    }
    for (i = 0; i < 2600; i++) {
      px = r.range(0, W); py = H * 0.42 + Math.sin(px / W * TAU) * 90 + (r.next() + r.next() + r.next() - 1.5) * 110;
      x.fillStyle = 'rgba(235,240,255,' + r.range(0.15, 0.6).toFixed(2) + ')';
      x.fillRect(px, py, 1, 1);
    }
    // dark dust lane
    x.strokeStyle = 'rgba(4,6,20,0.25)'; x.lineWidth = 16;
    x.beginPath();
    for (px = 0; px <= W; px += 16) { py = H * 0.43 + Math.sin(px / W * TAU) * 90 + Math.sin(px * 0.03) * 10; if (px === 0) x.moveTo(px, py); else x.lineTo(px, py); }
    x.stroke();
    // stars
    for (i = 0; i < 900; i++) {
      var s = Math.pow(r.next(), 3) * 2.2 + 0.5;
      x.fillStyle = r.pick(['#ffffff', '#dfe9ff', '#fff3d6', '#cfe0ff', '#ffe0e0']);
      x.globalAlpha = r.range(0.4, 1);
      x.beginPath(); x.arc(r.range(0, W), r.range(0, H), s * 0.6, 0, TAU); x.fill();
    }
    x.globalAlpha = 1;
    C.stars = c;
    var tw = [];
    for (i = 0; i < 46; i++) tw.push({ x: r.next(), y: r.next() * 0.8, s: r.range(1.2, 2.6), p: r.range(0, TAU), f: r.range(1.5, 4) });
    C.twinkle = tw;
  }
  // white disc (radius 16 at 4x) stamped for small round things that move every frame (star cores, snowflakes):
  // image stamps batch on a GPU canvas, while a path of many arcs is re-tessellated on the CPU every frame
  var DOT = null;
  function dot() { return DOT || (DOT = sprite(32, 32, 16, 16, 4, function (x) { x.fillStyle = '#ffffff'; x.beginPath(); x.arc(0, 0, 16, 0, TAU); x.fill(); })); }
  function drawStars(ctx, v, a) {
    var DOT = dot();
    var T = C.stars.canvas, W = 1024;
    var ox = Math.round(-((v.x * 0.0025) % W + W) % W), oy = Math.round(((v.y * 0.01 - 200) % W + W) % W - W); // whole px: fast copy
    ctx.globalAlpha = a;
    for (var y = oy; y < v.h; y += W) for (var x = ox; x < v.w; x += W) ctx.drawImage(T, x, y);
    // twinkling bright stars
    ctx.fillStyle = '#ffffff';
    for (var i = 0; i < C.twinkle.length; i++) {
      var s = C.twinkle[i], tw = 0.5 + 0.5 * Math.sin(v.t * s.f + s.p);
      var px = ((s.x * v.w * 1.3 - v.x * 0.004) % (v.w * 1.3) + v.w * 1.3) % (v.w * 1.3) - v.w * 0.15, py = s.y * v.h;
      ctx.globalAlpha = a * (0.35 + 0.65 * tw);
      var L = s.s * (1.5 + tw * 2.5);
      ctx.fillRect(px - L, py - 0.6, L * 2, 1.2); ctx.fillRect(px - 0.6, py - L, 1.2, L * 2);
      // the dot: a stamped sprite (one batched image draw) rather than an arc path fill
      var rd = s.s * 0.7;
      ctx.drawImage(DOT.canvas, px - rd, py - rd, rd * 2, rd * 2);
    }
    ctx.globalAlpha = 1;
  }

  var AURORA_STOPS = [0, 'rgba(180,90,255,0)', 0.45, 'rgba(110,120,255,0.10)', 0.85, 'rgba(70,255,170,0.34)', 1, 'rgba(70,255,170,0)'];
  var AUR_X = new Float64Array(41), AUR_YT = new Float64Array(41), AUR_YB = new Float64Array(41);
  function drawAurora(ctx, v, a) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = a;
    var t = v.t, baseY = v.h * 0.46;
    for (var k = 0; k < 3; k++) {
      var hgt = v.h * (0.32 + k * 0.06), off = k * 1.7, step = v.w / 40;
      var px0 = -v.x * 0.003 * (k + 1);
      if (ctx.isGL) {
        for (var i = 0; i <= 40; i++) {
          var x = i * step, ph = (x + px0) * 0.006 + off;
          var wv = Math.sin(ph + t * 0.35) * 40 - k * 30;
          AUR_X[i] = x;
          AUR_YB[i] = baseY + wv + Math.sin(ph * 2.3 - t * 0.5) * 18;
          AUR_YT[i] = baseY - hgt * (0.75 + 0.25 * Math.sin(ph * 1.7 + t * 0.3)) + wv;
        }
        var gg = ctx.createLinearGradient(0, baseY - hgt, 0, baseY + 30);
        for (var si = 0; si < AURORA_STOPS.length; si += 2) gg.addColorStop(AURORA_STOPS[si], AURORA_STOPS[si + 1]);
        ctx.fillStyle = gg;
        ctx.fillStrip(AUR_X, AUR_YT, AUR_YB, 41);
      } else {
        var ap = new Path2D(), y0 = v.h, y1 = 0;
        for (var i2 = 0; i2 <= 40; i2++) {
          var x2 = i2 * step, ph2 = (x2 + px0) * 0.006 + off;
          var yb = baseY + Math.sin(ph2 + t * 0.35) * 40 + Math.sin(ph2 * 2.3 - t * 0.5) * 18 - k * 30;
          if (i2 === 0) ap.moveTo(x2, yb); else ap.lineTo(x2, yb);
          if (yb > y1) y1 = yb;
        }
        for (i2 = 40; i2 >= 0; i2--) {
          x2 = i2 * step; ph2 = (x2 + px0) * 0.006 + off;
          var yt = baseY - hgt * (0.75 + 0.25 * Math.sin(ph2 * 1.7 + t * 0.3)) + Math.sin(ph2 + t * 0.35) * 40 - k * 30;
          ap.lineTo(x2, yt);
          if (yt < y0) y0 = yt;
        }
        ap.closePath();
        fillPathVGrad(ctx, v, ap, y0 - 1, y1 + 1, baseY - hgt, baseY + 30, AURORA_STOPS);
      }
    }
    // vertical rays
    ctx.fillStyle = 'rgba(120,255,190,0.05)';
    for (var j = 0; j < 36; j++) {
      var rx = ((hash(j, 5) * v.w * 1.2 - v.x * 0.004 + Math.sin(t * 0.3 + j) * 20) % (v.w * 1.2) + v.w * 1.2) % (v.w * 1.2) - v.w * 0.1;
      ctx.fillRect(rx, baseY - v.h * 0.36, 2 + hash(j, 6) * 5, v.h * 0.36);
    }
    ctx.restore();
  }

  function buildMoon() {
    C.moon = sprite(120, 120, 60, 60, 4, function (x) {
      var g = x.createRadialGradient(-14, -14, 4, 0, 0, 44);
      g.addColorStop(0, '#fbfbf6'); g.addColorStop(0.7, '#dcdcd2'); g.addColorStop(1, '#b8bab4');
      x.fillStyle = g; x.beginPath(); x.arc(0, 0, 42, 0, TAU); x.fill();
      var r = DL.RNG(31);
      for (var i = 0; i < 12; i++) {
        var a = r.range(0, TAU), d = r.range(0, 32), cr = r.range(2, 8);
        x.fillStyle = 'rgba(140,140,135,0.35)';
        x.beginPath(); x.arc(Math.cos(a) * d, Math.sin(a) * d, cr, 0, TAU); x.fill();
      }
      x.fillStyle = 'rgba(150,150,145,0.25)';
      x.beginPath(); x.ellipse(8, 6, 16, 10, 0.4, 0, TAU); x.fill();
    });
  }

  /* ---------------------------------------------------------- Earth */
  function buildEarth() {
    var W = 1600, H = 360, c = DL.makeCanvas(W, H, 1), x = c.ctx, r = DL.RNG(77);
    var g = x.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#4f6f9a'); g.addColorStop(1, '#3b5677');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    function blob(px, py, rx, ry, col) {
      for (var o = -1; o <= 1; o++) { x.fillStyle = col; x.beginPath(); x.ellipse(px + o * W, py, rx, ry, 0, 0, TAU); x.fill(); }
    }
    // land masses: forest, prairie (snowy), mountains (white)
    for (var i = 0; i < 260; i++) blob(r.range(0, W), r.range(0, H), r.range(20, 120), r.range(6, 40), r.pick(['rgba(70,96,84,0.55)', 'rgba(120,118,98,0.45)', 'rgba(220,228,238,0.55)', 'rgba(90,110,96,0.5)']));
    // snow-capped range streaks
    for (i = 0; i < 120; i++) blob(r.range(0, W), r.range(H * 0.2, H), r.range(30, 90), r.range(2, 6), 'rgba(245,248,255,0.6)');
    // lakes
    for (i = 0; i < 20; i++) blob(r.range(0, W), r.range(0, H), r.range(6, 22), r.range(2, 7), 'rgba(40,80,140,0.8)');
    // cloud systems
    for (i = 0; i < 180; i++) {
      var px = r.range(0, W), py = r.range(0, H), rad = r.range(12, 70);
      for (var o = -1; o <= 1; o++) {
        var cg = x.createRadialGradient(px + o * W, py, 0, px + o * W, py, rad);
        cg.addColorStop(0, 'rgba(255,255,255,0.85)'); cg.addColorStop(1, 'rgba(255,255,255,0)');
        x.fillStyle = cg; x.beginPath(); x.ellipse(px + o * W, py, rad * 2.2, rad * 0.7, 0, 0, TAU); x.fill();
      }
    }
    // spiral storm
    x.strokeStyle = 'rgba(255,255,255,0.5)'; x.lineWidth = 6;
    for (var k = 0; k < 3; k++) { x.beginPath(); for (var a = 0; a < 9; a += 0.2) { var rr2 = 4 + a * 7; x.lineTo(1100 + Math.cos(a + k * 2.1) * rr2 * 1.8, 150 + Math.sin(a + k * 2.1) * rr2 * 0.6); } x.stroke(); }
    C.earth = c;
  }
  function drawEarth(ctx, v, sp, alt) {
    var e = ss(0.25, 0.85, sp), orbit = ss(CFG.SPACE_Y, CFG.ORBIT_Y, alt);   // the full Earth view lands with the ORBIT milestone
    var R = v.w * lerp(3.4, 1.25, orbit) + v.h * 0.5;
    var capTop = v.h * lerp(1.04, 0.74, e) - v.h * 0.1 * orbit;
    var cx = v.w * 0.5, cy = capTop + R;
    ctx.save();
    ctx.globalAlpha = e;
    // atmosphere glow outside the limb
    var ag = ctx.createRadialGradient(cx, cy, R - 2, cx, cy, R + v.h * 0.12);
    ag.addColorStop(0, 'rgba(150,215,255,0.95)'); ag.addColorStop(0.08, 'rgba(90,170,255,0.55)');
    ag.addColorStop(0.35, 'rgba(50,100,230,0.18)'); ag.addColorStop(1, 'rgba(30,60,200,0)');
    // once the disc is opaque it hides the glow below its lowest visible limb point (the screen edges)
    var glowBot = e > 0.99 ? Math.min(v.h, cy - Math.sqrt(R * R - cx * cx) + 3) : v.h;
    ctx.fillStyle = ag; ctx.fillRect(0, capTop - v.h * 0.13, v.w, glowBot - capTop + v.h * 0.13);
    // planet disc with texture
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip();
    var T = C.earth, th = Math.max(40, v.h - capTop + 4), tw = T.w * (th / T.h) * 1.6;
    var ox = -(((v.x * 0.004 + v.t * 2) * (tw / T.w)) % tw + tw) % tw;
    for (var x = ox; x < v.w; x += tw) ctx.drawImage(T.canvas, x, capTop - 2, tw, th);
    // limb haze (inside the edge) and night-side shading
    var lg = ctx.createRadialGradient(cx, cy, R - Math.max(30, th * 0.9), cx, cy, R);
    lg.addColorStop(0, 'rgba(120,180,255,0)'); lg.addColorStop(0.7, 'rgba(140,200,255,0.25)'); lg.addColorStop(1, 'rgba(190,230,255,0.9)');
    ctx.fillStyle = lg; ctx.fillRect(0, capTop - 2, v.w, th + 4);
    // night side: a fixed horizontal gradient, cached as a screen image (horizontal gradients are slow)
    screenImage(ctx, v, 'earthNight', 0, 1, function (x, w, h) {
      var ng = x.createLinearGradient(0, 0, w, 0);
      ng.addColorStop(0, 'rgba(4,8,24,0.55)'); ng.addColorStop(0.45, 'rgba(4,8,24,0)'); ng.addColorStop(1, 'rgba(255,220,180,0.08)');
      x.fillStyle = ng; x.fillRect(0, 0, w, h);
    }, 0);
    ctx.restore();
    // bright rim line
    ctx.save(); ctx.globalAlpha = e;
    ctx.strokeStyle = 'rgba(210,240,255,0.9)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, R, -Math.PI / 2 - 0.9, -Math.PI / 2 + 0.9); ctx.stroke();
    ctx.restore();
  }

  /* ---------------------------------------------------------- clouds */
  function makeCloud(seed, W, H) {
    var c = DL.makeCanvas(W, H, 1), x = c.ctx, r = DL.RNG(seed), puffs = [];
    var n = 16 + (seed % 6);
    for (var i = 0; i < n; i++) {
      var t = r.next(), env = Math.sin(t * Math.PI);
      var rad = H * (0.16 + 0.22 * env * r.range(0.6, 1.1));
      puffs.push([W * (0.12 + t * 0.76), H * 0.74 - rad * 0.55 - env * H * 0.12 * r.range(0.3, 1), rad]);
    }
    x.save();
    x.beginPath(); x.rect(0, 0, W, H * 0.8); x.clip();
    x.fillStyle = '#c3d2e6';
    for (i = 0; i < n; i++) { x.beginPath(); x.arc(puffs[i][0], puffs[i][1], puffs[i][2], 0, TAU); x.fill(); }
    for (i = 0; i < n; i++) {
      var p = puffs[i], g = x.createRadialGradient(p[0] + p[2] * 0.25, p[1] - p[2] * 0.4, p[2] * 0.1, p[0], p[1], p[2] * 1.05);
      g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.55, 'rgba(250,252,255,0.9)'); g.addColorStop(1, 'rgba(236,242,252,0)');
      x.fillStyle = g; x.beginPath(); x.arc(p[0], p[1] - p[2] * 0.08, p[2], 0, TAU); x.fill();
    }
    // warm rim light from the low sun
    x.globalCompositeOperation = 'source-atop';
    var rg = x.createLinearGradient(W, 0, W * 0.5, H);
    rg.addColorStop(0, 'rgba(255,214,170,0.35)'); rg.addColorStop(1, 'rgba(255,214,170,0)');
    x.fillStyle = rg; x.fillRect(0, 0, W, H);
    var sg = x.createLinearGradient(0, H * 0.45, 0, H * 0.8);
    sg.addColorStop(0, 'rgba(150,170,205,0)'); sg.addColorStop(1, 'rgba(150,170,205,0.55)');
    x.fillStyle = sg; x.fillRect(0, 0, W, H);
    x.restore();
    return c;
  }
  function buildClouds() {
    C.clouds = [makeCloud(3, 560, 240), makeCloud(8, 640, 220), makeCloud(13, 480, 230), makeCloud(21, 700, 260)];
  }
  function buildCloudRow() {
    // tileable strip of cloud tops for the cloud sea
    var W = 1024, H = 200, c = DL.makeCanvas(W, H, 1), x = c.ctx, r = DL.RNG(5150);
    var puffs = [];
    for (var i = 0; i < 26; i++) puffs.push([i * W / 26 + r.range(-10, 10), H * 0.55 + r.range(-20, 20), r.range(40, 80)]);
    function pass(fill) {
      for (var o = -1; o <= 1; o++) for (var j = 0; j < puffs.length; j++) {
        var p = puffs[j];
        if (fill) x.fillStyle = fill(p[0] + o * W, p[1], p[2]);
        x.beginPath(); x.arc(p[0] + o * W, p[1], p[2], 0, TAU); x.fill();
      }
    }
    x.fillStyle = '#d4e0f0'; pass();
    x.fillRect(0, H * 0.55, W, H * 0.45);
    pass(function (px, py, rad) {
      var g = x.createRadialGradient(px + rad * 0.3, py - rad * 0.45, rad * 0.1, px, py, rad);
      g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)'); return g;
    });
    C.cloudRow = c;
  }
  function drawSkyClouds(ctx, v, a) {
    var L = layer(v, 0.012, 0.04, 0.5, 40);
    var span = 3600;
    var i0 = Math.floor((L.lx0 - 700) / span * 3), i1 = Math.ceil((L.lx1 + 200) / span * 3);
    ctx.globalAlpha = 0.5 * a;
    for (var i = i0; i <= i1; i++) {
      var lx = i * span / 3 + hash(i, 61) * 600 + v.t * 4, ly = 520 + hash(i, 62) * 380;
      var cl = C.clouds[(hash(i, 63) * 4) | 0], k = L.sc * (0.7 + hash(i, 64) * 0.6);
      ctx.drawImage(cl.canvas, L.X(lx), L.Y(ly), cl.w * k * 1.4, cl.h * k * 0.6);
    }
    ctx.globalAlpha = 1;
  }

  /* ================================================================ PARALLAX */
  // A parallax layer: px horizontal factor, py vertical factor, k size; off raises the horizon (layer units)
  function layer(v, px, py, k, off) {
    var sc = k * Math.sqrt(v.z * v.h / 1000);
    var base = v.h * 0.5 + v.y * v.z * py + v.shakeY * py - (off || 0) * sc;
    var cx = v.x * px - v.shakeX * px / sc;
    return {
      sc: sc, base: base, cx: cx,
      lx0: cx - v.w * 0.5 / sc, lx1: cx + v.w * 0.5 / sc,
      X: function (lx) { return v.w * 0.5 + (lx - cx) * sc; },
      Y: function (ly) { return base - ly * sc; }
    };
  }
  function scaleLayer(L, v, g) {
    var sc = L.sc * g, cx = L.cx, base = L.base;
    L.sc = sc; L.lx0 = cx - v.w * 0.5 / sc; L.lx1 = cx + v.w * 0.5 / sc;
    L.X = function (lx) { return v.w * 0.5 + (lx - cx) * sc; };
    L.Y = function (ly) { return base - ly * sc; };
    return L;
  }
  function plain(ctx, v, L, a) {
    if (L.base >= v.h) return;
    vgrad(ctx, v, L.base - 1, v.h, L.base, v.h, [0, rgb(mixc([226, 234, 246], SKY.hor, a)), 1, rgb(mixc([238, 243, 250], SKY.hor, a * 0.5))]);
  }
  function hazeBand(ctx, v, L, topLy, aTop, aBase, aBelow) {
    var yt = Math.max(-10, L.Y(topLy)), yb = L.base;
    if (yt > v.h) return;
    if (yb > yt) vgrad(ctx, v, yt, Math.min(v.h, yb), yt, Math.max(yt + 1, yb), [0, haze(aTop), 1, haze(aBase)]);
    if (yb < v.h) { ctx.fillStyle = haze(aBelow == null ? aBase : aBelow); ctx.fillRect(0, yb, v.w, v.h - yb); }
  }

  /* ---------------------------------------------------------- mountains */
  var MT = {
    far: { id: 11, S: 360, hmin: 330, hmax: 700, big: 0.2, snow: 0.5,
      lit: [168, 182, 212], shd: [112, 126, 168], sn: [255, 250, 244], sns: [184, 200, 232] },
    mid: { id: 23, S: 300, hmin: 190, hmax: 470, big: 0.14, snow: 0.38,
      lit: [150, 150, 164], shd: [84, 90, 118], sn: [255, 251, 246], sns: [170, 188, 222] }
  };
  var peakCache = {};
  // landmarks on the mid layer (front ranges) at real distances
  var MID_PX = 0.05;
  function landmark(L, i) {
    if (L !== MT.mid) return null;
    var three = Math.round(U.fromKm(95) * MID_PX / L.S), rundle = Math.round(U.fromKm(107) * MID_PX / L.S);
    if (i >= three - 1 && i <= three + 1) return { kind: 'sister', n: i - three };
    if (i === rundle) return { kind: 'rundle' };
    if (i === rundle + 1 || i === three + 2) return { kind: 'gap' };
    return null;
  }
  function peak(L, i) {
    var key = L.id * 1000003 + i, c = peakCache[key];
    if (c) return c;
    var rn = function (n) { return hash(i * 31 + n, L.id); };
    var h = L.hmin + (L.hmax - L.hmin) * Math.pow(rn(1), 1.2);
    if (rn(2) < L.big) h *= 1.28;
    var cx = i * L.S + (rn(3) - 0.5) * L.S * 0.7;
    var wl = h * (0.9 + rn(4) * 0.8), wr = h * (0.8 + rn(5) * 0.7), jag = 1;
    var lm = landmark(L, i);
    if (lm) {
      if (lm.kind === 'sister') { h = L.hmax * (1.06 + lm.n * 0.07); cx = i * L.S; wl = h * 0.62; wr = h * 0.5; jag = 0.6; }
      else if (lm.kind === 'rundle') { h = L.hmax * 1.12; cx = i * L.S + L.S * 0.5; wl = h * 2.6; wr = h * 0.42; jag = 0.4; }
      else if (lm.kind === 'gap') { h *= 0.55; }
    }
    var pts = [], nL = 6, nR = 6, k, t;
    for (k = 0; k <= nL; k++) {
      t = k / nL;
      var px = cx - wl * (1 - t), py = h * Math.pow(t, 1.35);
      if (k > 0 && k < nL) { px += (rn(10 + k) - 0.5) * wl * 0.16 * jag; py += (rn(20 + k) - 0.5) * h * 0.12 * jag; }
      pts.push([px, py]);
    }
    for (k = 1; k <= nR; k++) {
      t = k / nR;
      px = cx + wr * t; py = h * Math.pow(1 - t, 1.35);
      if (k < nR) { px += (rn(30 + k) - 0.5) * wr * 0.16 * jag; py += (rn(40 + k) - 0.5) * h * 0.12 * jag; }
      pts.push([px, py]);
    }
    // spine (shadow/lit divide) from apex to base
    var apex = pts[nL], sb = cx + wr * 0.14, spine = [];
    for (k = 1; k < 4; k++) { t = k / 4; spine.push([lerp(apex[0], sb, t) + (rn(50 + k) - 0.5) * h * 0.08, h * (1 - t)]); }
    // snow cap
    var snowY = h * (1 - L.snow - rn(60) * 0.16);
    if (lm && lm.kind === 'rundle') snowY = h * 0.72;
    var cap = [], capS = [], li = -1, ri = -1;
    for (k = 0; k < nL; k++) if (pts[k][1] <= snowY && pts[k + 1][1] > snowY) li = k;
    for (k = nL; k < pts.length - 1; k++) if (pts[k][1] > snowY && pts[k + 1][1] <= snowY) ri = k;
    if (li >= 0 && ri >= 0) {
      var ip = function (a, b) { var f = (snowY - a[1]) / (b[1] - a[1]); return [lerp(a[0], b[0], f), snowY]; };
      var pl = ip(pts[li], pts[li + 1]), pr = ip(pts[ri], pts[ri + 1]);
      for (k = li + 1; k <= ri; k++) cap.push(pts[k]);
      cap.push(pr);
      var zz = [], nz = 7;
      for (k = 1; k < nz; k++) {
        t = k / nz;
        var zx = lerp(pr[0], pl[0], t), dip = k % 2 ? (0.05 + rn(70 + k) * 0.16) : rn(80 + k) * 0.03;
        zz.push([zx, snowY - dip * h]);
      }
      for (k = 0; k < zz.length; k++) cap.push(zz[k]);
      cap.push(pl);
      // snow in shadow: apex, left ridge points, pl, zigzag points left of the spine, spine point
      capS.push(apex);
      for (k = nL - 1; k > li; k--) capS.push(pts[k]);
      capS.push(pl);
      for (k = zz.length - 1; k >= 0; k--) {
        var spx = lerp(sb, apex[0], zz[k][1] / h);
        if (zz[k][0] < spx) capS.push(zz[k]); else { capS.push([spx, zz[k][1]]); break; }
      }
    }
    c = { h: h, cx: cx, wl: wl, wr: wr, pts: pts, spine: spine, sb: sb, nL: nL, cap: cap, capS: capS, i: i };
    peakCache[key] = c;
    return c;
  }
  function polyPath(ctx, L, arr) {
    ctx.beginPath();
    for (var k = 0; k < arr.length; k++) { var X = L.X(arr[k][0]), Y = L.Y(arr[k][1]); if (k) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); }
    ctx.closePath();
  }
  function rangeColors(M, tint) {
    var lit = mixc(M.lit, tint.c, tint.a), shd = mixc(M.shd, tint.c, tint.a), sn = mixc(M.sn, tint.c, tint.a * 0.6), sns = mixc(M.sns, tint.c, tint.a * 0.6);
    // colour script: the snow catches this stretch's light (alpenglow in the Rockies), the sunlit side most
    if (tint.pk) { sn = mixc(sn, tint.pk, tint.pa); sns = mixc(sns, tint.pk, tint.pa * 0.45); }
    return { lit: rgb(lit), shd: rgb(shd), sn: rgb(sn), sns: rgb(sns), crease: rgb(shd, 0.5), n: lit.concat(shd, sn, sns) };
  }
  function drawRange(ctx, v, L, M, tint, cols) {
    var maxW = M.hmax * 1.4 * 2.7;
    var i0 = Math.floor((L.lx0 - maxW) / M.S), i1 = Math.ceil((L.lx1 + maxW) / M.S);
    var list = [];
    for (var i = i0; i <= i1; i++) {
      var p = peak(M, i);
      if (p.cx + p.wr < L.lx0 || p.cx - p.wl > L.lx1) continue;
      list.push(p);
    }
    list.sort(function (a, b) { return b.h - a.h; });
    cols = cols || rangeColors(M, tint);
    var lit = cols.lit, shd = cols.shd, sn = cols.sn, sns = cols.sns, crease = cols.crease;
    for (var j = 0; j < list.length; j++) {
      p = list[j];
      // body
      polyPath(ctx, L, p.pts); ctx.fillStyle = lit; ctx.fill();
      // shadow face
      ctx.beginPath();
      ctx.moveTo(L.X(p.pts[p.nL][0]), L.Y(p.pts[p.nL][1]));
      for (var k = p.nL - 1; k >= 0; k--) ctx.lineTo(L.X(p.pts[k][0]), L.Y(p.pts[k][1]));
      ctx.lineTo(L.X(p.sb), L.Y(0));
      for (k = p.spine.length - 1; k >= 0; k--) ctx.lineTo(L.X(p.spine[k][0]), L.Y(p.spine[k][1]));
      ctx.closePath(); ctx.fillStyle = shd; ctx.fill();
      // gully creases on the lit face
      ctx.strokeStyle = crease; ctx.lineWidth = Math.max(1, 3 * L.sc);
      ctx.beginPath();
      for (k = 1; k < 3; k++) {
        var q = p.pts[p.nL + k];
        ctx.moveTo(L.X(q[0]), L.Y(q[1]));
        ctx.lineTo(L.X(q[0] - p.wr * 0.12), L.Y(q[1] * 0.45));
      }
      ctx.stroke();
      // snow
      if (p.cap.length > 2) {
        polyPath(ctx, L, p.cap); ctx.fillStyle = sn; ctx.fill();
        if (p.capS.length > 2) { polyPath(ctx, L, p.capS); ctx.fillStyle = sns; ctx.fill(); }
      }
    }
  }
  // GPU canvas: each range is cached as one wide strip (the visible stretch + a margin each side, rendered at
  // up to 1.25x the drawn scale) and drawn as a single image, instead of ~5 path fills per peak every frame
  // (~130 draw calls for the two ranges; draw calls, not pixels, are what limit a phone). The strip is redrawn
  // when the view scrolls past the margin, the scale leaves [0.8, 1] of the strip's, or a colour moves by > 2/255.
  // Software canvases keep drawing the paths (a scaled image copy is the slow path there).
  var RC = {}, RANGE_PAD = 2;
  Sc.rangeCache = true;   // (A/B switch for measurements)
  function rangeLayer(ctx, v, L, M, tint) {
    var cols = rangeColors(M, tint);
    // (not on the WebGL renderer: its paths are cheap and antialiased, while a strip rebuild would rasterize and
    //  upload up to 4096 px in one frame (a hitch whenever the view scrolls past the margin), and an antialiased
    //  GPU strip needs ~50 MB of multisample buffers)
    if (!(DL.Render.gpu && Sc.rangeCache) || ctx.isGL) return drawRange(ctx, v, L, M, tint, cols);
    var dpr = v.dpr || 1, c = RC[M.id] || (RC[M.id] = { cv: null }), Hmax = M.hmax * 1.32;
    var fresh = c.cv && c.dpr === dpr && L.sc <= c.sc && L.sc >= c.sc * 0.8 && L.lx0 >= c.lx0 && L.lx1 <= c.lx1;
    if (fresh) for (var i = 0; i < cols.n.length; i++) if (Math.abs(cols.n[i] - c.n[i]) > 2) { fresh = false; break; }
    if (!fresh) {
      var sc = L.sc * 1.12, span = (L.lx1 - L.lx0), mg = span * 0.5;
      var W = Math.ceil((span + 2 * mg) * sc * dpr), H = Math.ceil((Hmax * sc + 2 * RANGE_PAD) * dpr);
      if (W > 4096) { mg = Math.max(0, (4096 / (sc * dpr) - span) / 2); W = Math.ceil((span + 2 * mg) * sc * dpr); }
      if (W > 4096 || H > 4096 || W < 1 || H < 1) return drawRange(ctx, v, L, M, tint, cols);
      if (!c.cv) { c.cv = document.createElement('canvas'); c.x = c.cv.getContext('2d'); }
      if (c.cv.width !== W || c.cv.height !== H) { c.cv.width = W; c.cv.height = H; } else { c.x.setTransform(1, 0, 0, 1, 0, 0); c.x.clearRect(0, 0, W, H); }
      c.dpr = dpr; c.sc = sc; c.lx0 = L.lx0 - mg; c.lx1 = L.lx1 + mg; c.n = cols.n; c.W = W; c.H = H; c.builds = (c.builds || 0) + 1;
      var lx0 = c.lx0, Lc = {
        sc: sc, lx0: c.lx0, lx1: c.lx1,
        X: function (lx) { return (lx - lx0) * sc; },
        Y: function (ly) { return RANGE_PAD + (Hmax - ly) * sc; }
      };
      c.x.setTransform(dpr, 0, 0, dpr, 0, 0); c.x.globalAlpha = 1; c.x.globalCompositeOperation = 'source-over';
      drawRange(c.x, v, Lc, M, tint, cols);
    }
    var r = L.sc / c.sc;
    ctx.drawImage(c.cv, 0, 0, c.W, c.H, L.X(c.lx0), L.Y(Hmax) - RANGE_PAD * r, c.W / dpr * r, c.H / dpr * r);
  }
  Sc._rangeCache = function () { var o = {}; for (var k in RC) o[k] = { builds: RC[k].builds, w: RC[k].W, h: RC[k].H }; return o; };
  var STRIP_X = new Float64Array(512), STRIP_Y = new Float64Array(512);
  function ensureStrip(n) {
    if (STRIP_X.length < n) { var m = Math.max(n, STRIP_X.length * 2); STRIP_X = new Float64Array(m); STRIP_Y = new Float64Array(m); }
  }
  function drawTreeline(ctx, v, L, hgt, col, seed) {
    var step = 9, n = Math.ceil(v.w / step) + 2, yb = Math.min(v.h + 2, L.base + 4 * L.sc);
    if (ctx.isGL) {
      var cnt = (n + 1) * 2;
      ensureStrip(cnt);
      var k = 0;
      for (var i = -1; i < n; i++) {
        var sx = i * step, lx = L.cx + (sx - v.w * 0.5) / L.sc, li = Math.floor(lx / 14);
        var th = hgt * (0.55 + 0.45 * Math.sin(lx * 0.004 + seed) * Math.sin(lx * 0.0017 + seed * 2)) + hash(li, seed) * hgt * 0.35;
        STRIP_X[k] = sx; STRIP_Y[k++] = L.Y(th * 0.7);
        STRIP_X[k] = sx + step * 0.5; STRIP_Y[k++] = L.Y(th);
      }
      ctx.fillStyle = col;
      ctx.fillStrip(STRIP_X, STRIP_Y, yb, k);
      return;
    }
    ctx.beginPath(); ctx.moveTo(-step, yb);
    for (var i2 = -1; i2 < n; i2++) {
      var sx2 = i2 * step, lx2 = L.cx + (sx2 - v.w * 0.5) / L.sc, li2 = Math.floor(lx2 / 14);
      var th2 = hgt * (0.55 + 0.45 * Math.sin(lx2 * 0.004 + seed) * Math.sin(lx2 * 0.0017 + seed * 2)) + hash(li2, seed) * hgt * 0.35;
      ctx.lineTo(sx2, L.Y(th2 * 0.7)); ctx.lineTo(sx2 + step * 0.5, L.Y(th2));
    }
    ctx.lineTo(v.w + step, yb); ctx.closePath();
    ctx.fillStyle = col; ctx.fill();
  }

  /* ---------------------------------------------------------- skyline */
  var SKY_ANCHOR = 40;    // layer x of the skyline canvas' left edge (px 0.2)
  // the frozen Bow River runs alongside our flight path all the way to Banff
  function drawRiver(ctx, v, L, sea) {
    var y0 = L.base, k = L.sc;
    if (y0 > v.h) return;
    ctx.fillStyle = rgb(mixc([240, 245, 252], SKY.hor, 0.12)); ctx.fillRect(0, y0 - 1, v.w, 26 * k + 1);
    var ry0 = y0 + 26 * k, ry1 = y0 + 74 * k;
    var g = ctx.createLinearGradient(0, ry0, 0, ry1);
    g.addColorStop(0, '#9cb5d2'); g.addColorStop(1, '#cfdcec');
    ctx.fillStyle = g; ctx.fillRect(0, ry0, v.w, ry1 - ry0);
    ctx.fillStyle = 'rgba(52,84,128,0.45)'; ctx.fillRect(0, ry0 + 16 * k, v.w, Math.max(1, 5 * k));
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    var cell = 90, i0 = Math.floor(L.lx0 / cell), i1 = Math.ceil(L.lx1 / cell);
    for (var i = i0; i <= i1; i++) {
      if (hash(i, 777) < 0.4) continue;
      ctx.fillRect(L.X(i * cell + hash(i, 778) * 60), ry0 + (24 + hash(i, 779) * 22) * k, (20 + hash(i, 780) * 50) * k, Math.max(1, 2 * k));
    }
    ctx.fillStyle = rgb(mixc([236, 242, 250], SKY.hor, 0.12)); ctx.fillRect(0, ry1, v.w, v.h - ry1);
    if (sea > 0.01) {
      // past Vancouver: open Pacific water from the horizon down to the shore, catching the sunset
      ctx.globalAlpha = sea;
      var sy1 = y0 + 130 * k;
      vgrad(ctx, v, y0 - 1, sy1, y0, sy1, [0, rgb(mixc([92, 128, 178], SKY.hor, 0.25)), 1, rgb(mixc([44, 82, 140], SKY.hor, 0.1))]);
      ctx.fillStyle = rgb(mixc([255, 236, 210], SKY.hor, 0.4), 0.7);
      for (var wv = i0; wv <= i1; wv++) {
        if (hash(wv, 781) < 0.5) continue;
        ctx.fillRect(L.X(wv * cell + hash(wv, 782) * 60), y0 + (8 + hash(wv, 783) * 110) * k, (24 + hash(wv, 784) * 60) * k, Math.max(1, 2 * k));
      }
      ctx.fillStyle = rgb(mixc([236, 226, 206], SKY.hor, 0.15)); ctx.fillRect(0, sy1, v.w, 8 * k);
      ctx.globalAlpha = 1;
    }
  }
  function buildSkyline() {
    var W = 2900, H = 1000, BASE = 880, SC = 1;
    var c = DL.makeCanvas(W, H, SC), x = c.ctx, r = DL.RNG(2026);
    c.ax = 0; c.ay = BASE;
    function glassTower(bx, bw, bh, col, opts) {
      opts = opts || {};
      var top = BASE - bh;
      var g = x.createLinearGradient(bx, 0, bx + bw, 0);
      g.addColorStop(0, rgb(mixc(col, [20, 30, 50], 0.25))); g.addColorStop(0.6, rgb(col)); g.addColorStop(1, rgb(mixc(col, [255, 230, 200], 0.25)));
      x.fillStyle = g;
      if (opts.slope) { x.beginPath(); x.moveTo(bx, BASE); x.lineTo(bx, top + (opts.slope > 0 ? 0 : -opts.slope)); x.lineTo(bx + bw, top + (opts.slope > 0 ? opts.slope : 0)); x.lineTo(bx + bw, BASE); x.fill(); }
      else x.fillRect(bx, top, bw, bh);
      // floors / mullions
      x.fillStyle = 'rgba(10,20,40,0.18)';
      var fh = opts.floor || 12;
      for (var fy = top + 18; fy < BASE - 4; fy += fh) x.fillRect(bx + 2, fy, bw - 4, 1.4);
      if (opts.mull !== false) for (var fx = bx + 6; fx < bx + bw - 3; fx += opts.mull || 9) x.fillRect(fx, top + 10, 1, bh - 12);
      // lit windows
      x.fillStyle = 'rgba(255,214,140,0.85)';
      for (fy = top + 22; fy < BASE - 10; fy += fh) for (fx = bx + 4; fx < bx + bw - 7; fx += 9) if (r.chance(opts.lit || 0.16)) x.fillRect(fx, fy, 6, fh * 0.5);
      // snow on roof
      x.fillStyle = 'rgba(255,255,255,0.9)';
      if (!opts.slope && !opts.noSnow) x.fillRect(bx - 1, top - 3, bw + 2, 4);
      // sky reflection streak
      var rg = x.createLinearGradient(0, top, 0, BASE);
      rg.addColorStop(0, 'rgba(255,240,220,0.18)'); rg.addColorStop(1, 'rgba(255,240,220,0)');
      x.fillStyle = rg; x.fillRect(bx + bw * 0.62, top, bw * 0.12, bh);
    }
    function stoneBlock(bx, bw, bh, col) {
      var top = BASE - bh;
      x.fillStyle = rgb(col); x.fillRect(bx, top, bw, bh);
      x.fillStyle = 'rgba(0,0,0,0.12)'; x.fillRect(bx, top, bw * 0.3, bh);
      for (var fy = top + 10; fy < BASE - 8; fy += 13) for (var fx = bx + 5; fx < bx + bw - 6; fx += 10) {
        x.fillStyle = r.chance(0.3) ? 'rgba(255,210,140,0.9)' : 'rgba(30,40,60,0.55)';
        x.fillRect(fx, fy, 5, 7);
      }
      x.fillStyle = '#fff'; x.fillRect(bx - 2, top - 4, bw + 4, 5);
    }
    // --- far hazy back row
    for (var bx = 700; bx < 2100; bx += r.range(30, 70)) {
      var bh = r.range(200, 520) * (1 - Math.abs(bx - 1350) / 1200);
      x.fillStyle = 'rgba(150,170,200,0.9)'; x.fillRect(bx, BASE - bh, r.range(40, 80), bh);
    }
    // --- generic downtown towers
    var spots = [];
    for (bx = 760; bx < 1980; bx += r.range(46, 90)) spots.push(bx);
    spots.forEach(function (sx) {
      var center = 1 - Math.abs(sx - 1300) / 800;
      var hh = r.range(180, 380) * (0.6 + center * 0.7), ww = r.range(50, 95);
      if (r.chance(0.35)) stoneBlock(sx, ww, hh * 0.7, r.pick([[176, 160, 140], [150, 138, 128], [196, 186, 170]]));
      else glassTower(sx, ww, hh, r.pick([[86, 112, 150], [104, 132, 168], [70, 92, 124], [122, 146, 176]]), { lit: 0.2 });
    });
    // --- signature towers (stylised silhouettes)
    // Bankers Hall twins with peaked "cowboy hat" roofs
    [[830, 560], [925, 560]].forEach(function (b) {
      glassTower(b[0], 72, b[1], [150, 130, 112], { mull: 12, noSnow: true });
      x.fillStyle = '#6fa58f';
      x.beginPath(); x.moveTo(b[0] - 6, BASE - b[1]); x.lineTo(b[0] + 36, BASE - b[1] - 46); x.lineTo(b[0] + 78, BASE - b[1]); x.fill();
      x.fillStyle = '#fff'; x.beginPath(); x.moveTo(b[0] + 18, BASE - b[1] - 22); x.lineTo(b[0] + 36, BASE - b[1] - 46); x.lineTo(b[0] + 54, BASE - b[1] - 22); x.fill();
    });
    // Suncor Energy Centre: red granite twins with slanted crystal tops
    glassTower(1030, 104, 690, [150, 84, 74], { slope: -70, mull: 13 });
    glassTower(1140, 86, 520, [140, 78, 70], { slope: -56, mull: 13 });
    x.fillStyle = 'rgba(190,225,255,0.7)';
    x.beginPath(); x.moveTo(1030, BASE - 690 + 70); x.lineTo(1134, BASE - 690); x.lineTo(1134, BASE - 690 + 26); x.lineTo(1030, BASE - 690 + 96); x.fill();
    // Brookfield Place: tallest, slender, stepped crown
    glassTower(1250, 112, 840, [92, 120, 158], { mull: 7 });
    x.fillStyle = '#5c7ea8'; x.fillRect(1266, BASE - 870, 80, 32);
    x.fillStyle = '#fff'; x.fillRect(1264, BASE - 873, 84, 4); x.fillRect(1248, BASE - 843, 116, 4);
    // The Bow: diagrid crescent
    var bwx = 1385, bww = 150, bwh = 780;
    glassTower(bwx, bww, bwh, [132, 156, 186], { mull: false, floor: 10 });
    x.strokeStyle = 'rgba(235,242,255,0.55)'; x.lineWidth = 2.2;
    for (var d = -bww; d < bwh + bww; d += 66) {
      x.beginPath(); x.moveTo(bwx, BASE - d); x.lineTo(bwx + bww, BASE - d - bww * 0.9); x.stroke();
      x.beginPath(); x.moveTo(bwx, BASE - d - bww * 0.9); x.lineTo(bwx + bww, BASE - d); x.stroke();
    }
    x.fillStyle = '#fff'; x.fillRect(bwx - 2, BASE - bwh - 4, bww + 4, 5);
    x.fillStyle = rgb([60, 66, 84]); x.fillRect(bwx, BASE - bwh, bww, 10);
    // TELUS Sky: pixel-stepped crown
    var tsx = 1560, tsw = 96, tsh = 620;
    glassTower(tsx, tsw, tsh, [110, 130, 160], { mull: 8, noSnow: true });
    for (var s = 0; s < 9; s++) {
      var off = Math.sin(s * 0.7) * 14;
      x.fillStyle = s % 2 ? '#7c95bb' : '#6a84ab';
      x.fillRect(tsx + off - 4, BASE - tsh - (s + 1) * 13, tsw + 8 - Math.abs(off), 13);
      x.fillStyle = 'rgba(255,214,140,0.8)'; x.fillRect(tsx + off + 6, BASE - tsh - (s + 1) * 13 + 4, tsw - 20, 3);
    }
    x.fillStyle = '#fff'; x.fillRect(tsx + Math.sin(8 * 0.7) * 14 - 6, BASE - tsh - 9 * 13 - 3, tsw, 4);
    // more mid-rise in front
    for (bx = 1700; bx < 2000; bx += 60) glassTower(bx, 54, r.range(160, 300), [96, 118, 150], { lit: 0.25 });

    // --- Calgary Tower (accurate silhouette, exaggerated height)
    var tx = 640, T = function (h) { return BASE - h; };
    var sg = x.createLinearGradient(tx - 26, 0, tx + 26, 0);
    sg.addColorStop(0, '#a9a294'); sg.addColorStop(0.55, '#e4ddcf'); sg.addColorStop(1, '#c8c0b0');
    x.fillStyle = sg;
    x.beginPath();
    x.moveTo(tx - 30, T(0)); x.quadraticCurveTo(tx - 15, T(260), tx - 15, T(520)); x.lineTo(tx + 15, T(520));
    x.quadraticCurveTo(tx + 15, T(260), tx + 30, T(0)); x.fill();
    x.fillStyle = 'rgba(80,70,60,0.25)'; x.fillRect(tx - 2, T(515), 4, 510);
    // base podium
    x.fillStyle = '#8f8b84'; x.fillRect(tx - 70, T(46), 140, 46);
    x.fillStyle = 'rgba(255,214,140,0.85)'; for (var wx = tx - 62; wx < tx + 60; wx += 12) x.fillRect(wx, T(36), 7, 14);
    // underside cone
    x.fillStyle = '#b9b2a4'; x.beginPath(); x.moveTo(tx - 15, T(520)); x.lineTo(tx - 66, T(560)); x.lineTo(tx + 66, T(560)); x.lineTo(tx + 15, T(520)); x.fill();
    x.fillStyle = 'rgba(0,0,0,0.15)'; x.beginPath(); x.moveTo(tx - 15, T(520)); x.lineTo(tx - 66, T(560)); x.lineTo(tx, T(560)); x.fill();
    // observation deck glass
    x.fillStyle = '#28354d'; x.fillRect(tx - 68, T(588), 136, 28);
    x.fillStyle = 'rgba(255,214,140,0.9)'; for (wx = tx - 62; wx < tx + 62; wx += 9) x.fillRect(wx, T(583), 5, 18);
    x.fillStyle = 'rgba(160,200,240,0.35)'; x.fillRect(tx + 20, T(588), 40, 28);
    // red crown band
    x.fillStyle = '#c8322a'; x.fillRect(tx - 70, T(604), 140, 16);
    x.fillStyle = '#e04a3c'; x.fillRect(tx - 70, T(604), 140, 4);
    x.fillStyle = '#d8d0c0'; x.fillRect(tx - 52, T(622), 104, 18);
    x.fillStyle = '#3a3f4a'; x.fillRect(tx - 34, T(630), 68, 8);
    x.fillStyle = '#fff'; x.fillRect(tx - 72, T(606), 144, 3); x.fillRect(tx - 54, T(624), 108, 3);
    // mast + Olympic cauldron
    x.fillStyle = '#4a4f5c'; x.fillRect(tx - 5, T(700), 10, 70);
    x.fillStyle = '#6a707e'; x.beginPath(); x.moveTo(tx - 12, T(700)); x.lineTo(tx + 12, T(700)); x.lineTo(tx + 6, T(690)); x.lineTo(tx - 6, T(690)); x.fill();

    // --- Scotiabank Saddledome (saddle roof)
    var dx = 300;
    x.fillStyle = '#9aa2ad'; x.fillRect(dx - 190, T(90), 380, 90);
    x.fillStyle = 'rgba(0,0,0,0.08)'; for (wx = dx - 186; wx < dx + 186; wx += 14) x.fillRect(wx, T(88), 3, 86);
    x.fillStyle = '#c8102e'; x.fillRect(dx - 190, T(64), 380, 12);
    x.fillStyle = '#f2c400'; x.fillRect(dx - 190, T(52), 380, 3);
    x.fillStyle = 'rgba(255,214,140,0.85)'; for (wx = dx - 180; wx < dx + 180; wx += 16) x.fillRect(wx, T(36), 9, 10);
    var rg2 = x.createLinearGradient(0, T(170), 0, T(80));
    rg2.addColorStop(0, '#e8edf3'); rg2.addColorStop(1, '#aab4c2');
    x.fillStyle = rg2;
    x.beginPath(); x.moveTo(dx - 215, T(165)); x.quadraticCurveTo(dx, T(40), dx + 215, T(165));
    x.lineTo(dx + 200, T(88)); x.quadraticCurveTo(dx, T(70), dx - 200, T(88)); x.closePath(); x.fill();
    x.strokeStyle = '#ffffff'; x.lineWidth = 4;
    x.beginPath(); x.moveTo(dx - 215, T(165)); x.quadraticCurveTo(dx, T(40), dx + 215, T(165)); x.stroke();
    x.strokeStyle = 'rgba(80,90,110,0.35)'; x.lineWidth = 1.5;
    for (var k = 1; k < 10; k++) { var fx2 = dx - 205 + k * 41; x.beginPath(); x.moveTo(fx2, T(160 - Math.abs(k - 5) * 0 - (1 - Math.pow((k - 5) / 5, 2)) * 60)); x.lineTo(fx2, T(86)); x.stroke(); }

    // --- residential / inner city to the west and east
    function house(hx, hw, hh, col) {
      x.fillStyle = col; x.fillRect(hx, T(hh), hw, hh);
      x.fillStyle = '#f4f8ff'; x.beginPath(); x.moveTo(hx - 5, T(hh)); x.lineTo(hx + hw / 2, T(hh + hw * 0.45)); x.lineTo(hx + hw + 5, T(hh)); x.fill();
      x.fillStyle = 'rgba(255,210,140,0.9)'; x.fillRect(hx + hw * 0.3, T(hh * 0.7), hw * 0.2, hh * 0.3);
      for (var b = 0; b < 5; b++) { x.fillStyle = BULBS[(b + (hx | 0)) % 5]; x.fillRect(hx + b * hw / 5 + 2, T(hh) + 1, 3, 3); }
    }
    for (bx = 2020; bx < 2860; bx += r.range(50, 80)) {
      if (r.chance(0.25)) { glassTower(bx, 50, r.range(120, 200), [120, 130, 150], { lit: 0.3 }); continue; }
      house(bx, r.range(36, 52), r.range(30, 46), r.pick(['#a5574a', '#5b7896', '#c7a96a', '#6f8a6b', '#d8d2c6']));
    }
    for (bx = 20; bx < 640; bx += r.range(40, 70)) {
      if (Math.abs(bx - dx) < 220) continue;
      house(bx, r.range(36, 50), r.range(28, 40), r.pick(['#a5574a', '#5b7896', '#c7a96a', '#6f8a6b']));
    }
    // bare street trees
    x.strokeStyle = 'rgba(90,80,80,0.7)'; x.lineWidth = 2;
    for (bx = 30; bx < W - 20; bx += r.range(26, 60)) {
      var th = r.range(24, 44);
      x.beginPath(); x.moveTo(bx, BASE); x.lineTo(bx, T(th)); x.moveTo(bx, T(th * 0.6)); x.lineTo(bx - 8, T(th)); x.moveTo(bx, T(th * 0.7)); x.lineTo(bx + 9, T(th * 1.05)); x.stroke();
    }
    // snowy street level
    x.fillStyle = '#eef3fa'; x.fillRect(0, BASE - 2, W, 14);
    // soft fade on both ends
    x.globalCompositeOperation = 'destination-out';
    var fg = x.createLinearGradient(0, 0, 140, 0); fg.addColorStop(0, 'rgba(0,0,0,1)'); fg.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = fg; x.fillRect(0, 0, 140, H);
    fg = x.createLinearGradient(W - 180, 0, W, 0); fg.addColorStop(0, 'rgba(0,0,0,0)'); fg.addColorStop(1, 'rgba(0,0,0,1)');
    x.fillStyle = fg; x.fillRect(W - 180, 0, 180, H);
    x.globalCompositeOperation = 'source-over';
    C.skyline = c;
  }

  /* ---------------------------------------------------------- trees & props */
  function drawPine(x, H, seed, opts) {
    opts = opts || {};
    var r = DL.RNG(seed), W = H * (opts.wide || 0.4);
    x.fillStyle = '#4a3326'; x.fillRect(-H * 0.035, -H * 0.13, H * 0.07, H * 0.14);
    var tiers = opts.tiers || 5;
    var dark = opts.dark || '#1d4638', light = opts.light || '#2f6a52';
    for (var i = 0; i < tiers; i++) {
      var k = i / tiers;
      var by = -H * (0.08 + k * 0.74), ty = i === tiers - 1 ? -H : by - H * (0.34 - k * 0.07);
      var tw = W * (1 - k * 0.72) * r.range(0.92, 1.08), th = by - ty;
      var g = x.createLinearGradient(-tw, 0, tw, 0);
      g.addColorStop(0, dark); g.addColorStop(0.55, light); g.addColorStop(1, dark);
      x.fillStyle = g;
      x.beginPath(); x.moveTo(0, ty);
      x.quadraticCurveTo(-tw * 0.3, ty + th * 0.55, -tw, by);
      var n = 4;
      for (var j = 1; j <= n; j++) { var px = -tw + 2 * tw * j / n; x.quadraticCurveTo(px - tw / n, by + H * 0.035, px, by); }
      x.quadraticCurveTo(tw * 0.3, ty + th * 0.55, 0, ty);
      x.fill();
      // snow load on the tier
      var sg = x.createLinearGradient(-tw, 0, tw, 0);
      sg.addColorStop(0, '#c9d8ec'); sg.addColorStop(0.6, '#ffffff'); sg.addColorStop(1, '#eef4ff');
      x.fillStyle = sg;
      x.beginPath(); x.moveTo(0, ty - 1);
      x.quadraticCurveTo(-tw * 0.22, ty + th * 0.35, -tw * 0.58, ty + th * 0.62);
      x.quadraticCurveTo(-tw * 0.4, ty + th * 0.48, -tw * 0.22, ty + th * 0.58);
      x.quadraticCurveTo(-tw * 0.02, ty + th * 0.4, tw * 0.18, ty + th * 0.52);
      x.quadraticCurveTo(tw * 0.34, ty + th * 0.4, tw * 0.52, ty + th * 0.54);
      x.quadraticCurveTo(tw * 0.22, ty + th * 0.3, 0, ty - 1);
      x.fill();
    }
  }
  function drawBareTree(x, H, seed) {
    var r = DL.RNG(seed);
    x.lineCap = 'round';
    function br(px, py, ang, len, w, d) {
      var ex = px + Math.cos(ang) * len, ey = py + Math.sin(ang) * len;
      x.strokeStyle = d < 2 ? '#d9d4cc' : '#8b8178'; x.lineWidth = w;
      x.beginPath(); x.moveTo(px, py); x.lineTo(ex, ey); x.stroke();
      if (d < 2) { x.strokeStyle = 'rgba(60,50,50,0.5)'; x.lineWidth = w * 0.25; x.beginPath(); x.moveTo(px - w * 0.2, py - len * 0.3); x.lineTo(px - w * 0.2, py - len * 0.34); x.stroke(); }
      if (d >= 5 || len < 6) return;
      var n = d < 1 ? 3 : 2;
      for (var i = 0; i < n; i++) br(ex, ey, ang + r.range(-0.7, 0.7), len * r.range(0.6, 0.78), w * 0.68, d + 1);
    }
    br(0, 0, -Math.PI / 2, H * 0.34, H * 0.05, 0);
  }
  function buildTrees() {
    C.pines = [];
    var sizes = [300, 240, 340, 200, 280, 260];
    for (var i = 0; i < sizes.length; i++) {
      (function (H, seed) {
        C.pines.push(sprite(H * 0.95, H * 1.08, H * 0.475, H * 1.04, 1.25, function (x) { drawPine(x, H, seed); }));
      })(sizes[i], 100 + i);
    }
    C.bare = [];
    for (i = 0; i < 3; i++) (function (H, seed) { C.bare.push(sprite(H * 0.9, H * 1.02, H * 0.45, H * 1.0, 1.25, function (x) { drawBareTree(x, H, seed); })); })(230 + i * 30, 300 + i);
    // small dark pines for distant layers (one sprite, tinted by haze)
    C.farPine = sprite(60, 130, 30, 128, 1, function (x) { drawPine(x, 124, 9, { dark: '#20423a', light: '#2c5848', tiers: 4 }); });
  }

  function buildProps() {
    var S = 1.25;
    C.house = [];
    [['#b44a3a', '#7c2f25'], ['#3f6c8f', '#294a64'], ['#d8b464', '#a7843f'], ['#5f8a6a', '#3e5f47'], ['#e6ded0', '#b3a891']].forEach(function (col, idx) {
      C.house.push(sprite(330, 300, 165, 280, S, function (x) {
        var W = 230, Hh = 120;
        // chimney
        x.fillStyle = '#7a4a3a'; x.fillRect(50, -Hh - 110, 30, 70);
        x.fillStyle = '#fff'; rr(x, 46, -Hh - 118, 38, 12, 6); x.fill();
        // walls
        x.fillStyle = col[0]; x.fillRect(-W / 2, -Hh, W, Hh);
        x.fillStyle = 'rgba(0,0,0,0.12)'; for (var y = -Hh + 10; y < 0; y += 10) x.fillRect(-W / 2, y, W, 1.5);
        x.fillStyle = 'rgba(0,0,0,0.18)'; x.fillRect(-W / 2, -Hh, 20, Hh);
        // roof
        x.fillStyle = col[1];
        x.beginPath(); x.moveTo(-W / 2 - 18, -Hh + 4); x.lineTo(0, -Hh - 92); x.lineTo(W / 2 + 18, -Hh + 4); x.fill();
        var sg = x.createLinearGradient(0, -Hh - 100, 0, -Hh + 10);
        sg.addColorStop(0, '#ffffff'); sg.addColorStop(1, '#dbe6f4');
        x.fillStyle = sg;
        x.beginPath(); x.moveTo(-W / 2 - 22, -Hh + 2); x.lineTo(0, -Hh - 100); x.lineTo(W / 2 + 22, -Hh + 2);
        x.quadraticCurveTo(W / 2 + 4, -Hh - 4, W / 2 - 10, -Hh + 6); x.lineTo(-W / 2 + 10, -Hh + 6); x.quadraticCurveTo(-W / 2 - 4, -Hh - 4, -W / 2 - 22, -Hh + 2); x.fill();
        // icicles
        x.fillStyle = 'rgba(220,240,255,0.9)';
        for (var ix = -W / 2; ix < W / 2; ix += 14) { var L = 6 + ((ix * 7) & 7) * 1.6; x.beginPath(); x.moveTo(ix, -Hh + 6); x.lineTo(ix + 3, -Hh + 6 + L); x.lineTo(ix + 6, -Hh + 6); x.fill(); }
        // windows
        function win(wx, wy, ww, wh) {
          x.fillStyle = '#fff'; x.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);
          var wg = x.createLinearGradient(0, wy, 0, wy + wh); wg.addColorStop(0, '#ffe7a8'); wg.addColorStop(1, '#f4a948');
          x.fillStyle = wg; x.fillRect(wx, wy, ww, wh);
          x.fillStyle = '#fff'; x.fillRect(wx + ww / 2 - 1.5, wy, 3, wh); x.fillRect(wx, wy + wh / 2 - 1.5, ww, 3);
          x.fillStyle = '#fff'; x.fillRect(wx - 6, wy + wh + 2, ww + 12, 5);
        }
        win(-W / 2 + 24, -Hh + 30, 46, 40); win(W / 2 - 70, -Hh + 30, 46, 40);
        // door + wreath
        x.fillStyle = '#5a3424'; x.fillRect(-18, -72, 36, 72);
        x.fillStyle = '#ffd76a'; x.beginPath(); x.arc(10, -36, 3, 0, TAU); x.fill();
        x.strokeStyle = '#2e7d4f'; x.lineWidth = 7; x.beginPath(); x.arc(0, -52, 10, 0, TAU); x.stroke();
        x.fillStyle = '#d62828'; x.beginPath(); x.arc(0, -42, 4, 0, TAU); x.fill();
        // attic window
        x.fillStyle = '#ffd98a'; x.beginPath(); x.arc(0, -Hh - 34, 12, 0, TAU); x.fill();
        x.strokeStyle = '#fff'; x.lineWidth = 3; x.stroke();
        // string lights along eaves (baked glow)
        for (var b = 0; b < 15; b++) {
          var t = b / 14, lx = lerp(-W / 2 - 14, W / 2 + 14, t), ly = -Hh + 8 + Math.sin(t * Math.PI * 7) * 3;
          var c = BULBS[(b + idx) % 5];
          var gg = x.createRadialGradient(lx, ly, 0, lx, ly, 9); gg.addColorStop(0, c); gg.addColorStop(1, 'rgba(255,255,255,0)');
          x.globalAlpha = 0.5; x.fillStyle = gg; x.fillRect(lx - 9, ly - 9, 18, 18); x.globalAlpha = 1;
          x.fillStyle = c; x.beginPath(); x.arc(lx, ly, 3.2, 0, TAU); x.fill();
        }
        // snow drift
        x.fillStyle = '#f4f8ff';
        x.beginPath(); x.moveTo(-W / 2 - 30, 4); x.quadraticCurveTo(-W / 2, -26, -W / 2 + 40, -6); x.quadraticCurveTo(0, -2, W / 2 - 30, -10); x.quadraticCurveTo(W / 2 + 10, -24, W / 2 + 34, 4); x.fill();
      }));
    });
    C.barn = sprite(360, 320, 180, 300, S, function (x) {
      var W = 260, Hh = 150;
      x.fillStyle = '#a8322a'; x.fillRect(-W / 2, -Hh, W, Hh);
      x.fillStyle = 'rgba(0,0,0,0.14)'; for (var px = -W / 2; px < W / 2; px += 13) x.fillRect(px, -Hh, 2, Hh);
      x.fillStyle = '#7a221d';
      x.beginPath(); x.moveTo(-W / 2 - 14, -Hh); x.lineTo(-W / 2 + 30, -Hh - 70); x.lineTo(0, -Hh - 110); x.lineTo(W / 2 - 30, -Hh - 70); x.lineTo(W / 2 + 14, -Hh); x.fill();
      x.fillStyle = '#ffffff';
      x.beginPath(); x.moveTo(-W / 2 - 18, -Hh + 2); x.lineTo(-W / 2 + 28, -Hh - 74); x.lineTo(0, -Hh - 116); x.lineTo(W / 2 - 28, -Hh - 74); x.lineTo(W / 2 + 18, -Hh + 2); x.lineTo(W / 2 - 4, -Hh + 4); x.lineTo(-W / 2 + 4, -Hh + 4); x.fill();
      x.strokeStyle = '#f2ece2'; x.lineWidth = 6;
      x.strokeRect(-50, -100, 100, 100);
      x.beginPath(); x.moveTo(-50, -100); x.lineTo(50, 0); x.moveTo(50, -100); x.lineTo(-50, 0); x.stroke();
      x.fillStyle = '#ffd98a'; x.fillRect(-20, -Hh - 46, 40, 30); x.strokeRect(-20, -Hh - 46, 40, 30);
      x.fillStyle = '#f4f8ff'; x.beginPath(); x.moveTo(-W / 2 - 30, 4); x.quadraticCurveTo(-W / 2, -20, -60, -6); x.lineTo(60, -6); x.quadraticCurveTo(W / 2, -22, W / 2 + 30, 4); x.fill();
    });
    C.hay = sprite(260, 120, 130, 110, S, function (x) {
      [[-60, 0], [50, 0]].forEach(function (p, i) {
        var R = 46 - i * 4;
        var g = x.createRadialGradient(p[0] - 10, p[1] - R - 10, 4, p[0], p[1] - R, R);
        g.addColorStop(0, '#f1d488'); g.addColorStop(1, '#b98d3a');
        x.fillStyle = g; x.beginPath(); x.arc(p[0], p[1] - R, R, 0, TAU); x.fill();
        x.strokeStyle = 'rgba(120,80,30,0.5)'; x.lineWidth = 2;
        for (var k = 1; k < 4; k++) { x.beginPath(); x.arc(p[0], p[1] - R, R * k / 4, 0, TAU); x.stroke(); }
        x.fillStyle = '#ffffff'; x.beginPath(); x.ellipse(p[0], p[1] - R * 1.75, R * 0.8, R * 0.32, 0, Math.PI, TAU); x.fill();
      });
    });
    C.fence = sprite(480, 110, 0, 100, S, function (x) {
      for (var i = 0; i < 5; i++) {
        var px = 20 + i * 110;
        x.fillStyle = '#6b4a33'; x.fillRect(px - 6, -86, 12, 88);
        x.fillStyle = '#fff'; rr(x, px - 8, -92, 16, 8, 4); x.fill();
      }
      x.fillStyle = '#7b5a40'; x.fillRect(14, -70, 452, 8); x.fillRect(14, -38, 452, 8);
      x.fillStyle = 'rgba(255,255,255,0.95)'; x.fillRect(14, -73, 452, 4); x.fillRect(14, -41, 452, 4);
      x.fillStyle = '#f4f8ff'; x.beginPath(); x.moveTo(0, 4); x.quadraticCurveTo(240, -24, 480, 4); x.fill();
    });
    // ---- Alberta wildlife (decoration only), all facing +x, anchored at the hooves
    function leg(x, x0, top, x1, len, w, col, hoof) {
      x.strokeStyle = col; x.lineWidth = w; x.lineCap = 'round';
      x.beginPath(); x.moveTo(x0, top); x.quadraticCurveTo(x0 + (x1 - x0) * 0.3, top + len * 0.55, x1, -6); x.stroke();
      x.fillStyle = hoof; x.beginPath(); x.ellipse(x1 + 2, -4, w * 0.7, 4, 0, 0, TAU); x.fill();
    }
    function snowCap(x, cx, cy, rx) { x.fillStyle = 'rgba(255,255,255,0.92)'; x.beginPath(); x.ellipse(cx, cy, rx, rx * 0.22, 0, Math.PI, TAU); x.fill(); }
    // plains bison: huge shaggy hump, low head, short horns, beard (ranchland)
    C.bison = sprite(300, 220, 140, 210, S, function (x) {
      leg(x, -70, -70, -74, 64, 15, '#3b2616', '#1c120a'); leg(x, -40, -70, -36, 64, 15, '#3b2616', '#1c120a');
      leg(x, 46, -70, 50, 64, 17, '#2f1d10', '#1c120a'); leg(x, 72, -70, 78, 64, 17, '#2f1d10', '#1c120a');
      // hindquarters (lighter, short-haired)
      var g = x.createLinearGradient(0, -150, 0, -50); g.addColorStop(0, '#7a5232'); g.addColorStop(1, '#4e331f');
      x.fillStyle = g; x.beginPath(); x.ellipse(-40, -100, 72, 46, 0.05, 0, TAU); x.fill();
      x.strokeStyle = '#3b2616'; x.lineWidth = 6; x.beginPath(); x.moveTo(-108, -112); x.quadraticCurveTo(-124, -88, -116, -64); x.stroke();
      // shaggy hump + shoulders
      var h = x.createRadialGradient(30, -150, 10, 40, -120, 95); h.addColorStop(0, '#6b4426'); h.addColorStop(1, '#2e1c0f');
      x.fillStyle = h; x.beginPath();
      x.moveTo(-20, -70); x.quadraticCurveTo(-18, -150, 26, -178); x.quadraticCurveTo(80, -186, 104, -130);
      x.quadraticCurveTo(122, -96, 112, -60); x.quadraticCurveTo(60, -50, -20, -70); x.fill();
      x.strokeStyle = 'rgba(150,105,60,0.55)'; x.lineWidth = 2;
      for (var k = 0; k < 9; k++) { var hx = -6 + k * 13; x.beginPath(); x.moveTo(hx, -150 + Math.abs(k - 4) * 6); x.lineTo(hx + 5, -126 + Math.abs(k - 4) * 4); x.stroke(); }
      // head (low), beard, horns, eye
      x.fillStyle = '#24160c'; x.beginPath(); x.ellipse(122, -84, 30, 34, 0.25, 0, TAU); x.fill();
      x.beginPath(); x.moveTo(104, -64); x.quadraticCurveTo(116, -20, 132, -40); x.quadraticCurveTo(140, -58, 130, -70); x.fill();
      x.fillStyle = '#4a3020'; x.beginPath(); x.ellipse(144, -70, 10, 12, 0.2, 0, TAU); x.fill();
      x.strokeStyle = '#e9e1cf'; x.lineWidth = 5; x.lineCap = 'round';
      x.beginPath(); x.moveTo(112, -110); x.quadraticCurveTo(100, -128, 112, -134); x.stroke();
      x.beginPath(); x.moveTo(132, -112); x.quadraticCurveTo(144, -128, 136, -136); x.stroke();
      x.fillStyle = '#000'; x.beginPath(); x.arc(134, -92, 3.2, 0, TAU); x.fill();
      x.fillStyle = 'rgba(255,255,255,0.8)'; x.beginPath(); x.arc(135, -93, 1, 0, TAU); x.fill();
      snowCap(x, 46, -172, 50); snowCap(x, -48, -142, 44);
      x.fillStyle = '#f4f8ff'; x.beginPath(); x.moveTo(-130, 4); x.quadraticCurveTo(0, -16, 150, 4); x.fill();
    });
    // moose: long legs, shoulder hump, bulbous nose, dewlap, palmate antlers (foothill forest)
    C.moose = sprite(330, 340, 150, 330, S, function (x) {
      leg(x, -62, -112, -68, 108, 17, '#2d2118', '#14100c'); leg(x, -36, -112, -30, 108, 17, '#3a2b20', '#14100c');
      leg(x, 46, -112, 52, 108, 18, '#2d2118', '#14100c'); leg(x, 68, -112, 76, 108, 18, '#3a2b20', '#14100c');
      x.save(); x.translate(0, 36); // body sits lower on sturdier legs
      var g = x.createLinearGradient(0, -240, 0, -140); g.addColorStop(0, '#5a4130'); g.addColorStop(1, '#2f2219');
      x.fillStyle = g; x.beginPath();
      x.moveTo(-96, -176); x.quadraticCurveTo(-100, -222, -50, -224); x.quadraticCurveTo(10, -232, 40, -248);
      x.quadraticCurveTo(80, -258, 96, -222); x.quadraticCurveTo(104, -170, 74, -148); x.quadraticCurveTo(0, -136, -80, -146);
      x.quadraticCurveTo(-98, -152, -96, -176); x.fill();
      // neck + long head
      x.fillStyle = '#3d2c20'; x.beginPath(); x.moveTo(78, -238); x.quadraticCurveTo(110, -246, 126, -222); x.lineTo(104, -186); x.quadraticCurveTo(90, -196, 78, -238); x.fill();
      x.fillStyle = '#4a3527'; x.beginPath(); x.moveTo(108, -236); x.quadraticCurveTo(150, -232, 162, -204);
      x.quadraticCurveTo(168, -186, 150, -184); x.quadraticCurveTo(128, -186, 110, -200); x.closePath(); x.fill();
      x.fillStyle = '#2a1e16'; x.beginPath(); x.ellipse(156, -196, 10, 9, 0, 0, TAU); x.fill();
      x.fillStyle = '#000'; x.beginPath(); x.arc(162, -194, 2, 0, TAU); x.fill();
      // dewlap ("bell")
      x.fillStyle = '#2f2219'; x.beginPath(); x.moveTo(112, -196); x.quadraticCurveTo(108, -160, 118, -156); x.quadraticCurveTo(124, -176, 122, -192); x.fill();
      // ear + eye
      x.fillStyle = '#3d2c20'; x.beginPath(); x.ellipse(104, -244, 6, 14, -0.7, 0, TAU); x.fill();
      x.fillStyle = '#000'; x.beginPath(); x.arc(124, -224, 3, 0, TAU); x.fill();
      // palmate antlers
      x.fillStyle = '#d8c7a4'; x.strokeStyle = '#a8946c'; x.lineWidth = 2;
      [[-1, 0], [1, 1]].forEach(function (s) {
        var bx = 112 + s[1] * 6, by = -246;
        x.beginPath(); x.moveTo(bx, by);
        x.quadraticCurveTo(bx - 30 * (s[0] < 0 ? 1.1 : 0.6), by - 22, bx - 62 * (s[0] < 0 ? 1 : 0.5), by - 30);
        for (var k = 0; k < 5; k++) { var tx = bx - 62 * (s[0] < 0 ? 1 : 0.5) + k * 16, ty = by - 30 - 26 - (k % 2) * 6; x.lineTo(tx, ty); x.lineTo(tx + 8, by - 42); }
        x.quadraticCurveTo(bx + 30, by - 24, bx + 4, by); x.closePath(); x.fill(); x.stroke();
      });
      snowCap(x, -10, -230, 70);
      x.restore();
      x.fillStyle = '#f4f8ff'; x.beginPath(); x.moveTo(-120, 4); x.quadraticCurveTo(0, -16, 140, 4); x.fill();
    });
    // bighorn sheep ram: compact tan body, white rump + muzzle, big curled horns (mountains)
    C.bighorn = sprite(200, 170, 90, 160, S, function (x) {
      leg(x, -40, -60, -44, 56, 7, '#6b5038', '#2a2018'); leg(x, -22, -60, -18, 56, 7, '#7c5e43', '#2a2018');
      leg(x, 26, -60, 30, 56, 8, '#6b5038', '#2a2018'); leg(x, 42, -60, 48, 56, 8, '#7c5e43', '#2a2018');
      var g = x.createLinearGradient(0, -110, 0, -50); g.addColorStop(0, '#a07a52'); g.addColorStop(1, '#6e5038');
      x.fillStyle = g; x.beginPath(); x.ellipse(0, -80, 56, 30, 0, 0, TAU); x.fill();
      x.fillStyle = '#f3ede2'; x.beginPath(); x.ellipse(-46, -80, 14, 22, 0, 0, TAU); x.fill();          // white rump
      x.fillStyle = '#f3ede2'; x.beginPath(); x.ellipse(6, -56, 36, 7, 0, 0, Math.PI); x.fill();          // pale belly line
      x.fillStyle = '#4b3a2c'; x.beginPath(); x.ellipse(-56, -84, 5, 9, 0.3, 0, TAU); x.fill();           // tail
      // neck + head
      x.fillStyle = '#8c6a48'; x.beginPath(); x.moveTo(36, -100); x.quadraticCurveTo(56, -128, 72, -126); x.lineTo(78, -104); x.quadraticCurveTo(58, -88, 44, -70); x.fill();
      x.fillStyle = '#93704c'; x.beginPath(); x.ellipse(80, -116, 20, 13, 0.35, 0, TAU); x.fill();
      x.fillStyle = '#f3ede2'; x.beginPath(); x.ellipse(94, -108, 8, 7, 0.3, 0, TAU); x.fill();            // white muzzle
      x.fillStyle = '#000'; x.beginPath(); x.arc(80, -122, 2.4, 0, TAU); x.fill();
      // massive curled horn
      x.strokeStyle = '#c9b48a'; x.lineCap = 'round'; x.lineWidth = 11;
      x.beginPath(); x.arc(66, -118, 17, -2.6, 1.9); x.stroke();
      x.strokeStyle = '#a8946c'; x.lineWidth = 2;
      for (var k = 0; k < 6; k++) { var a = -2.4 + k * 0.7; x.beginPath(); x.moveTo(66 + Math.cos(a) * 12, -118 + Math.sin(a) * 12); x.lineTo(66 + Math.cos(a) * 22, -118 + Math.sin(a) * 22); x.stroke(); }
      snowCap(x, -6, -108, 40);
      x.fillStyle = '#f4f8ff'; x.beginPath(); x.moveTo(-80, 4); x.quadraticCurveTo(0, -12, 100, 4); x.fill();
    });
    C.snowman = sprite(160, 220, 80, 210, S, function (x) {
      function ball(cy, R) {
        var g = x.createRadialGradient(10, cy - R * 0.3, 2, 0, cy, R);
        g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#c8d8ec');
        x.fillStyle = g; x.beginPath(); x.arc(0, cy, R, 0, TAU); x.fill();
      }
      x.strokeStyle = '#5a3a26'; x.lineWidth = 4; x.lineCap = 'round';
      x.beginPath(); x.moveTo(-26, -100); x.lineTo(-62, -128); x.moveTo(-50, -119); x.lineTo(-58, -138); x.moveTo(26, -100); x.lineTo(64, -122); x.stroke();
      ball(-38, 40); ball(-104, 30); ball(-152, 22);
      x.fillStyle = '#222'; x.fillRect(-20, -182, 40, 8); x.fillRect(-14, -210, 28, 30);
      x.fillStyle = '#c1121f'; x.fillRect(-14, -186, 28, 5);
      x.fillStyle = '#222'; x.beginPath(); x.arc(-7, -158, 3, 0, TAU); x.arc(9, -158, 3, 0, TAU); x.fill();
      x.fillStyle = '#ff8c1a'; x.beginPath(); x.moveTo(2, -150); x.lineTo(30, -146); x.lineTo(2, -144); x.fill();
      x.fillStyle = '#d62828'; x.fillRect(-26, -132, 52, 9); x.fillRect(10, -128, 10, 28);
      x.fillStyle = '#222'; for (var k = 0; k < 3; k++) { x.beginPath(); x.arc(0, -114 + k * 14, 3, 0, TAU); x.fill(); }
    });
    C.lamp = sprite(140, 330, 70, 320, S, function (x) {
      var g = x.createRadialGradient(24, -262, 2, 24, -262, 60);
      g.addColorStop(0, 'rgba(255,220,150,0.65)'); g.addColorStop(1, 'rgba(255,220,150,0)');
      x.fillStyle = g; x.fillRect(-36, -322, 120, 120);
      x.fillStyle = '#2d3442'; x.fillRect(-5, -270, 10, 270); x.fillRect(-12, -10, 24, 10);
      x.beginPath(); x.moveTo(0, -270); x.quadraticCurveTo(0, -290, 24, -284); x.lineTo(24, -278); x.quadraticCurveTo(6, -282, 5, -266); x.fill();
      x.fillStyle = '#2d3442'; x.fillRect(12, -284, 26, 10);
      x.fillStyle = '#ffe7a8'; x.fillRect(15, -274, 20, 6);
      // wreath banner
      x.fillStyle = '#2e7d4f'; x.beginPath(); x.arc(0, -200, 16, 0, TAU); x.fill();
      x.fillStyle = '#d62828'; x.beginPath(); x.arc(0, -186, 5, 0, TAU); x.fill();
      x.fillStyle = '#fff'; x.fillRect(-7, -290, 14, 6);
    });
    C.rock = sprite(260, 140, 130, 130, S, function (x) {
      x.fillStyle = '#6f7787';
      x.beginPath(); x.moveTo(-110, 0); x.lineTo(-90, -60); x.lineTo(-40, -100); x.lineTo(20, -92); x.lineTo(70, -60); x.lineTo(110, 0); x.fill();
      x.fillStyle = '#525a6a'; x.beginPath(); x.moveTo(-110, 0); x.lineTo(-90, -60); x.lineTo(-40, -100); x.lineTo(-20, -40); x.lineTo(-30, 0); x.fill();
      x.fillStyle = '#ffffff'; x.beginPath(); x.moveTo(-92, -56); x.lineTo(-40, -102); x.lineTo(20, -94); x.lineTo(68, -60); x.quadraticCurveTo(30, -66, 10, -70); x.quadraticCurveTo(-30, -60, -92, -56); x.fill();
      x.fillStyle = '#f4f8ff'; x.beginPath(); x.moveTo(-124, 4); x.quadraticCurveTo(0, -30, 124, 4); x.fill();
    });
    C.cabin = sprite(340, 300, 170, 280, S, function (x) {
      var W = 220, Hh = 110;
      x.fillStyle = '#6e4a2f'; x.fillRect(-W / 2, -Hh, W, Hh);
      for (var y = -Hh + 8; y < 0; y += 15) { x.fillStyle = '#835a3a'; rr(x, -W / 2 - 6, y, W + 12, 12, 6); x.fill(); x.fillStyle = 'rgba(0,0,0,0.2)'; x.fillRect(-W / 2, y + 11, W, 2); }
      x.fillStyle = '#ffd98a'; x.fillRect(-70, -76, 44, 36); x.fillRect(30, -76, 44, 36);
      x.fillStyle = '#5a3a26'; x.fillRect(-49, -76, 3, 36); x.fillRect(51, -76, 3, 36);
      x.fillStyle = '#5a3a26'; x.fillRect(-12, -70, 26, 70);
      x.fillStyle = '#7a6a60'; x.fillRect(60, -Hh - 80, 26, 70);
      x.fillStyle = '#4a3020'; x.beginPath(); x.moveTo(-W / 2 - 24, -Hh + 6); x.lineTo(0, -Hh - 80); x.lineTo(W / 2 + 24, -Hh + 6); x.fill();
      x.fillStyle = '#ffffff'; x.beginPath(); x.moveTo(-W / 2 - 28, -Hh + 4); x.lineTo(0, -Hh - 88); x.lineTo(W / 2 + 28, -Hh + 4); x.quadraticCurveTo(0, -Hh - 10, -W / 2 - 28, -Hh + 4); x.fill();
      x.fillStyle = '#fff'; rr(x, 56, -Hh - 88, 34, 10, 5); x.fill();
      x.fillStyle = '#f4f8ff'; x.beginPath(); x.moveTo(-W / 2 - 30, 4); x.quadraticCurveTo(-W / 2 + 10, -26, -W / 2 + 60, -4); x.lineTo(W / 2 - 40, -4); x.quadraticCurveTo(W / 2 + 4, -20, W / 2 + 32, 4); x.fill();
    });
    // ---- late-route props (pacing past Banff): coastal rainforest cedar, Pacific driftwood, a lighthouse
    // western red cedar: tall, dark, drooping layered boughs, reddish fluted trunk
    C.cedar = sprite(380, 660, 190, 640, S, function (x) {
      x.lineJoin = 'round';
      x.fillStyle = '#7a3e26'; x.beginPath(); x.moveTo(-26, 0); x.lineTo(-12, -260); x.lineTo(12, -260); x.lineTo(26, 0); x.closePath(); x.fill();
      x.strokeStyle = 'rgba(60,24,12,0.6)'; x.lineWidth = 3; x.beginPath(); x.moveTo(-8, -4); x.lineTo(-4, -240); x.moveTo(8, -4); x.lineTo(5, -240); x.stroke();
      for (var i = 0; i < 9; i++) {
        var k = i / 9, by = -150 - k * 450, tw = 170 * (1 - k * 0.8) + 18, th = 120 - k * 40;
        x.fillStyle = i % 2 ? '#1f4a3c' : '#28594a'; x.strokeStyle = '#10291f'; x.lineWidth = 3;
        x.beginPath(); x.moveTo(-tw, by + 22);
        x.quadraticCurveTo(-tw * 0.55, by - th * 0.55, 0, by - th);
        x.quadraticCurveTo(tw * 0.55, by - th * 0.55, tw, by + 22);
        // drooping bough tips
        for (var j = 4; j >= 0; j--) { var px = -tw + 2 * tw * j / 4; x.quadraticCurveTo(px + tw / 4, by + 2, px, by + 22 - (j % 2) * 8); }
        x.closePath(); x.fill(); x.stroke();
        x.fillStyle = 'rgba(232,242,250,0.85)';
        x.beginPath(); x.ellipse(-tw * 0.2, by - th * 0.62, tw * 0.38, 7, -0.25, 0, TAU); x.fill();
      }
      x.fillStyle = '#f4f8ff'; x.beginPath(); x.moveTo(-90, 4); x.quadraticCurveTo(0, -22, 90, 4); x.fill();
    });
    // bleached driftwood log with a root ball, half in the snow on the beach
    C.drift = sprite(380, 120, 190, 100, S, function (x) {
      x.lineJoin = 'round'; x.lineCap = 'round';
      x.fillStyle = '#cdbfa9'; x.strokeStyle = '#6f5f4a'; x.lineWidth = 4;
      x.beginPath(); x.moveTo(-150, -14); x.quadraticCurveTo(-40, -44, 110, -36); x.lineTo(118, -8); x.quadraticCurveTo(-40, -2, -150, 4); x.closePath(); x.fill(); x.stroke();
      x.strokeStyle = 'rgba(111,95,74,0.6)'; x.lineWidth = 2;
      for (var g = 0; g < 4; g++) { x.beginPath(); x.moveTo(-120 + g * 60, -18 - g * 2); x.lineTo(-70 + g * 60, -24 - g * 2); x.stroke(); }
      x.strokeStyle = '#8c7a62'; x.lineWidth = 7;
      [[-0.9, 40], [-0.3, 54], [0.3, 50], [0.9, 38], [1.5, 30]].forEach(function (r) { x.beginPath(); x.moveTo(116, -22); x.quadraticCurveTo(116 + Math.cos(r[0]) * r[1] * 0.6, -22 + Math.sin(r[0]) * r[1] * 0.4, 116 + Math.cos(r[0]) * r[1], -22 + Math.sin(r[0]) * r[1] * 0.8); x.stroke(); });
      x.fillStyle = 'rgba(255,255,255,0.9)'; x.beginPath(); x.ellipse(-30, -32, 70, 6, -0.08, Math.PI, TAU); x.fill();
      x.fillStyle = '#f2ead8'; x.beginPath(); x.moveTo(-180, 6); x.quadraticCurveTo(0, -18, 180, 6); x.fill();
    });
    // red-and-white lighthouse on the rocks
    C.lighthouse = sprite(240, 560, 120, 540, S, function (x) {
      x.lineJoin = 'round';
      x.fillStyle = '#6f7787'; x.beginPath(); x.moveTo(-110, 0); x.lineTo(-80, -40); x.lineTo(-20, -56); x.lineTo(60, -48); x.lineTo(110, 0); x.closePath(); x.fill();
      var bands = 5;
      for (var b = 0; b < bands; b++) {
        var y0 = -50 - b * 70, y1 = y0 - 70, w0 = 46 - b * 4, w1 = 46 - (b + 1) * 4;
        x.fillStyle = b % 2 ? '#d62828' : '#ffffff'; x.strokeStyle = '#26324a'; x.lineWidth = 4;
        x.beginPath(); x.moveTo(-w0, y0); x.lineTo(-w1, y1); x.lineTo(w1, y1); x.lineTo(w0, y0); x.closePath(); x.fill(); x.stroke();
      }
      var top = -400;
      x.fillStyle = '#26324a'; x.fillRect(-40, top - 8, 80, 10);
      var g = x.createRadialGradient(0, top - 34, 4, 0, top - 34, 90); g.addColorStop(0, 'rgba(255,240,170,0.9)'); g.addColorStop(1, 'rgba(255,240,170,0)');
      x.fillStyle = g; x.fillRect(-90, top - 124, 180, 180);
      x.fillStyle = '#ffe98a'; x.strokeStyle = '#26324a'; x.lineWidth = 4; x.fillRect(-24, top - 56, 48, 48); x.strokeRect(-24, top - 56, 48, 48);
      x.fillStyle = '#d62828'; x.beginPath(); x.moveTo(-34, top - 56); x.lineTo(0, top - 96); x.lineTo(34, top - 56); x.closePath(); x.fill(); x.stroke();
      x.fillStyle = '#ffffff'; x.beginPath(); x.moveTo(-34, top - 58); x.lineTo(0, top - 98); x.lineTo(16, top - 80); x.closePath(); x.fill();
      x.fillStyle = '#f4f8ff'; x.beginPath(); x.moveTo(-120, 4); x.quadraticCurveTo(0, -30, 120, 4); x.fill();
    });
    // highway road sign blank for kilometre posts
    C.kmPost = sprite(40, 120, 20, 116, S, function (x) {
      x.fillStyle = '#e9eef5'; x.fillRect(-4, -100, 8, 100);
      x.fillStyle = '#d62828'; x.fillRect(-4, -100, 8, 14);
      x.fillStyle = '#ffd34d'; x.fillRect(-3, -84, 6, 6);
    });
  }

  /* ================================================================ BACKGROUND */
  // terrain by distance: prox = main range size/closeness, front = front-range scale, mtn = foothill amplitude.
  // The Rockies grow toward Banff (as before), the interior plateau around Kamloops is lower and rolling, the Coast
  // Mountains rise again by Hope, and past Vancouver the land gives way to the Pacific.
  function bump(km, a, b, c, d) { return ss(a, b, km) * (1 - ss(c, d, km)); }
  function terrainAt(km) {
    var plateau = bump(km, 330, 400, 500, 545), sea = ss(668, 700, km);
    return {
      prox: ss(0, 130, km) * (1 - 0.65 * plateau) * (1 - 0.75 * sea),
      front: (0.5 + 2.0 * ss(4, 118, km)) * (1 - 0.6 * plateau) * (1 - 0.7 * sea),
      mtn: ss(70, 125, km) * (1 - 0.65 * plateau) * (1 - 0.92 * sea),
      sea: sea
    };
  }
  Sc._terrain = terrainAt;   // (QA)
  Sc.drawBackground = function (ctx, v) {
    if (!ready) Sc.init();
    var km = Math.max(0, U.toKm(v.x)), alt = Math.max(0, v.y);
    var sp = SKY.sp;
    var landA = 1 - ss(CFG.CLOUD_Y * 1.25, CFG.SPACE_Y * 0.96, alt);
    if (landA > 0.01) {
      ctx.globalAlpha = landA;
      var hiHaze = ss(400, CFG.CLOUD_Y * 1.2, alt);
      // --- main Rockies range: grows as we approach (then the interior, the Coast Mountains, the sea: terrainAt)
      var TR = terrainAt(km), prox = TR.prox;
      var Lf = scaleLayer(layer(v, 0.016, 0.05, 0.5, 40), v, 1 + 1.0 * prox);
      var gA = 1 - hiHaze * 0.6;   // distance light on the peaks, washed out by altitude haze
      rangeLayer(ctx, v, Lf, MT.far, { c: SKY.hor, a: 0.18 + 0.1 * hiHaze, pk: DP.peak, pa: DP.pa * gA });
      plain(ctx, v, Lf, 0.3);
      hazeBand(ctx, v, Lf, MT.far.hmax * 1.2, 0.06, lerp(0.55, 0.35, prox), 0.2);
      // --- front ranges: small near Calgary, towering by Canmore/Banff
      var gm = TR.front;
      var Lm = scaleLayer(layer(v, MID_PX, 0.09, 0.56, 10), v, gm);
      rangeLayer(ctx, v, Lm, MT.mid, { c: SKY.hor, a: lerp(0.32, 0.04, prox), pk: DP.peak, pa: DP.pa * 0.45 * gA });
      plain(ctx, v, Lm, 0.2);
      drawTreeline(ctx, v, Lm, 70, rgb(mixc([34, 60, 54], SKY.hor, lerp(0.45, 0.15, prox))), 3);
      hazeBand(ctx, v, Lm, MT.mid.hmax * 1.2, 0.02, lerp(0.42, 0.18, prox) + hiHaze * 0.2, 0.12 + hiHaze * 0.2);
      // --- Calgary skyline (east, recedes behind us as we fly west)
      var Ls = layer(v, 0.2, 0.16, 0.56, -10);
      drawRiver(ctx, v, Ls, TR.sea);
      var sk = C.skyline, sx = Ls.X(SKY_ANCHOR);
      if (sx < v.w && sx + sk.w * Ls.sc > 0) ctx.drawImage(sk.canvas, sx, Ls.base - sk.ay * Ls.sc, sk.w * Ls.sc, sk.h * Ls.sc);
      hazeBand(ctx, v, Ls, 900, 0.02, 0.14 + hiHaze * 0.3, 0.08 + hiHaze * 0.3);
      // --- foothills (rolling, grow into mountain slopes later)
      drawHills(ctx, v, km, hiHaze, TR.mtn, TR.sea);
    }
    ctx.globalAlpha = 1;
    // altitude haze
    var hz = ss(250, CFG.CLOUD_Y, alt) * 0.5 * landA;
    if (hz > 0.01) { ctx.fillStyle = haze(hz); ctx.fillRect(0, 0, v.w, v.h); }
    // cloud sea when above the deck
    drawCloudSea(ctx, v, alt, sp);
    // world clouds (behind the dog)
    drawWorldClouds(ctx, v, false);
  };

  function hillH(lx, amp, seed) {
    return amp * (0.55 + 0.25 * Math.sin(lx * 0.0021 + seed) + 0.14 * Math.sin(lx * 0.0057 + seed * 3) + 0.06 * Math.sin(lx * 0.013 + seed));
  }
  function drawHills(ctx, v, km, hiHaze, mtn, sea) {
    var defs = [
      { px: 0.22, py: 0.28, k: 0.78, off: -40, amp: lerp(110, 300, mtn), seed: 1.3, col: [226, 234, 246], sh: [178, 196, 224], tree: 0.35, tA: lerp(0.5, 0.3, mtn), hz: 0.2 },
      { px: 0.42, py: 0.5, k: 0.9, off: -70, amp: lerp(70, 220, mtn), seed: 4.1, col: [238, 244, 252], sh: [190, 206, 230], tree: 0.6, tA: 0.42, hz: 0.38 }
    ];
    for (var d = 0; d < defs.length; d++) {
      var D = defs[d], L = layer(v, D.px, D.py, D.k, D.off);
      // past Vancouver the far hill gives way to the open Pacific (drawRiver) and the near one flattens to a shore
      if (sea > 0.01) { if (d === 0) { if (sea > 0.97) continue; ctx.globalAlpha = 1 - sea; } else D.amp *= 1 - 0.9 * sea; }
      // skip only when even the tallest hill (1.0 x amp) plus its tallest tree/house (~130 layer units) is below the screen
      if (L.Y(D.amp + 150) > v.h + 2) continue;
      var step = 10, n = Math.ceil(v.w / step) + 1;
      var hk = d ? 0.75 : 1, path = null;
      if (ctx.isGL) {
        ensureStrip(n + 1);
        for (var i = 0; i <= n; i++) {
          var sx = i * step, lx = L.cx + (sx - v.w * 0.5) / L.sc;
          STRIP_X[i] = sx; STRIP_Y[i] = L.Y(hillH(lx, D.amp, D.seed));
        }
        var gg = ctx.createLinearGradient(0, L.Y(D.amp), 0, L.base + 40 * L.sc);
        gg.addColorStop(0, rgb(mixc(D.col, DP.hill, hk))); gg.addColorStop(1, rgb(mixc(D.sh, DP.hsh, hk)));
        ctx.fillStyle = gg;
        ctx.fillStrip(STRIP_X, STRIP_Y, v.h + 2, n + 1);
      } else {
        path = new Path2D();
        var topY = v.h;
        path.moveTo(0, v.h + 2);
        for (var i2 = 0; i2 <= n; i2++) {
          var sx2 = i2 * step, lx2 = L.cx + (sx2 - v.w * 0.5) / L.sc, hy2 = L.Y(hillH(lx2, D.amp, D.seed));
          if (hy2 < topY) topY = hy2;
          path.lineTo(sx2, hy2);
        }
        path.lineTo(v.w, v.h + 2); path.closePath();
        // colour script: the hill light and shadow follow the stretch (crisp blue city, tan ranch, teal forest,
        // lavender alpenglow shadows in the Rockies); the near hill gets a bit less of it than the far one
        fillPathVGrad(ctx, v, path, topY - 1, v.h + 2, L.Y(D.amp), L.base + 40 * L.sc, [0, rgb(mixc(D.col, DP.hill, hk)), 1, rgb(mixc(D.sh, DP.hsh, hk))]);
      }
      // trees / houses along the hills
      var slot = d ? 70 : 55, i0 = Math.floor(L.lx0 / slot) - 2, i1 = Math.ceil(L.lx1 / slot) + 2;
      var skm = function (lx) { return lx / D.px / KM; };
      for (var j = i0; j <= i1; j++) {
        var hv = hash(j, 900 + d), lxj = j * slot + hash(j, 910 + d) * slot * 0.8, kmj = skm(lxj);
        var dens = kmj < 20 ? 0.25 : kmj < 60 ? 0.3 : 0.75;
        dens = lerp(dens, 0.9, mtn) * D.tree * 1.6;
        if (hv > dens) continue;
        var hy = hillH(lxj, D.amp, D.seed) - 4;
        var X = L.X(lxj), Y = L.Y(hy), k = L.sc * (d ? 0.5 : 0.42) * (0.7 + hash(j, 920 + d) * 0.6);  // near-hill props kept small + hazy so they read as distant, not the playable ground
        if (X < -60 || X > v.w + 60) continue;
        if (kmj > 0.5 && kmj < 20 && hash(j, 930) < 0.35) blit(ctx, C.house[(hash(j, 940) * 5) | 0], X, Y + 4 * L.sc, k * 0.5);
        else if (kmj < 55 && kmj > 0.5 && hash(j, 950) < 0.12) blit(ctx, C.barn, X, Y + 4 * L.sc, k * 0.45);
        else blit(ctx, C.farPine, X, Y + 2, k * (d ? 1.5 : 1.4));
      }
      // atmospheric haze over the hill and its trees
      ctx.fillStyle = haze(D.tA * 0.35 + hiHaze * 0.25 + D.hz * 0.2);
      if (ctx.isGL) ctx.fillStrip(STRIP_X, STRIP_Y, v.h + 2, n + 1);
      else ctx.fill(path);
      ctx.globalAlpha = 1;
    }
  }

  function drawCloudSea(ctx, v, alt, sp) {
    var a = ss(CFG.CLOUD_Y * 0.9, CFG.CLOUD_Y * 1.5, alt) * (1 - ss(CFG.SPACE_Y * 0.85, CFG.SPACE_Y * 1.15, alt));
    if (a < 0.01) return;
    var above = alt - CFG.CLOUD_Y;
    var top = v.h * 0.5 + above * v.z * 0.06 + v.h * 0.06;
    if (top > v.h) return;
    ctx.save(); ctx.globalAlpha = a;
    vgrad(ctx, v, top, v.h, top, v.h, [0, rgb(mixc([226, 236, 250], SKY.hor, 0.35)), 1, rgb(mixc([246, 249, 255], SKY.mid, 0.12))]);
    var T = C.cloudRow;
    for (var r = 0; r < 4; r++) {
      var k = (0.18 + r * r * 0.22) * Math.sqrt(v.z * v.h / 1000) * 1.4, ry = top + (r * r * 18 + r * 10) * (v.h / 720) - T.h * k * 0.5;
      var tw = T.w * k, ox = -(((v.x * (0.01 + r * 0.03)) * k) % tw + tw) % tw;
      ctx.globalAlpha = a * (0.65 + r * 0.1);
      if (tw > 2) for (var x = ox - tw; x < v.w; x += tw - 1) ctx.drawImage(T.canvas, x, ry, tw, T.h * k);   // (tiles overlap by 1 px; a tile under 1 px would step backwards forever)
    }
    ctx.restore();
  }

  // world-space clouds: a broken deck around CLOUD_Y and scattered clouds below it
  var CLOUD_CELL = 1100;
  function cloudAt(i, band) {
    var s = band * 97;
    if (band === 0) { if (hash(i, 400 + s) > 0.78) return null; return { x: i * CLOUD_CELL + hash(i, 401 + s) * 500, y: CFG.CLOUD_Y + (hash(i, 402 + s) - 0.5) * 520, w: 1000 + hash(i, 403 + s) * 900, spr: (hash(i, 404 + s) * 4) | 0, front: hash(i, 405 + s) < 0.32 }; }
    if (hash(i, 410 + s) > 0.32) return null;
    return { x: i * CLOUD_CELL + hash(i, 411 + s) * 600, y: 1300 + hash(i, 412 + s) * 1100, w: 520 + hash(i, 413 + s) * 500, spr: (hash(i, 414 + s) * 4) | 0, front: false };
  }
  function drawWorldClouds(ctx, v, front) {
    if (v.bottom > CFG.CLOUD_Y + 700 || v.top < 1100) return;
    var i0 = Math.floor((v.left - 2000) / CLOUD_CELL), i1 = Math.ceil(v.right / CLOUD_CELL);
    for (var band = 0; band < 2; band++) {
      for (var i = i0; i <= i1; i++) {
        var c = cloudAt(i, band);
        if (!c || c.front !== front) continue;
        var spr = C.clouds[c.spr], k = c.w / spr.w, hgt = spr.h * k;
        if (c.y + hgt < v.bottom || c.y - hgt > v.top) continue;
        var sx = v.sx(c.x), sy = v.sy(c.y);
        var W = c.w * v.z, Hh = hgt * v.z;
        if (sx > v.w || sx + W < 0) continue;
        ctx.globalAlpha = front ? 0.6 : 0.95;
        ctx.drawImage(spr.canvas, sx, sy - Hh * 0.7, W, Hh);
      }
    }
    ctx.globalAlpha = 1;
  }

  /* ================================================================ GROUND */
  var ROAD_Y0 = -70, ROAD_Y1 = -122;
  function biome(km) { return U.biome(km); }   // city / cop / ranch / forest / mountain (CFG.BIOMES)
  var PROP_SLOT = 430, GROUND_REACH = 560;
  function propAt(j) {
    var x = j * PROP_SLOT + hash(j, 501) * PROP_SLOT * 0.6;
    if (x < 750) return null;
    var km = x / KM, b = biome(km), r = hash(j, 502), q = hash(j, 503);
    var p = { x: x, flip: hash(j, 504) < 0.5, s: 0.85 + hash(j, 505) * 0.35 };
    if (b === 'city') {
      if (r > 0.82) return null;
      p.spr = q < 0.5 ? C.house[(hash(j, 506) * 5) | 0] : q < 0.62 ? C.lamp : q < 0.72 ? C.snowman : q < 0.85 ? C.bare[(hash(j, 507) * 3) | 0] : C.pines[(hash(j, 508) * 6) | 0];
      if (p.spr === C.lamp || p.spr === C.snowman) p.s = 1;
    } else if (b === 'cop' || b === 'ranch') {
      if (r > 0.7) return null;
      p.spr = q < 0.32 ? C.fence : q < 0.46 ? C.hay : q < 0.54 ? C.barn : (q < 0.64 && b === 'ranch') ? C.bison : q < 0.8 ? C.bare[(hash(j, 507) * 3) | 0] : C.pines[(hash(j, 508) * 6) | 0];
      if (p.spr === C.fence) p.flip = false;
      if (p.spr === C.bison) p.s = 0.9 + hash(j, 505) * 0.2;
    } else if (b === 'forest') {
      if (r > 0.85) return null;
      p.spr = q < 0.7 ? C.pines[(hash(j, 508) * 6) | 0] : q < 0.8 ? C.moose : q < 0.9 ? C.rock : q < 0.96 ? C.cabin : C.snowman;
      p.s = p.spr === C.moose ? 0.95 + hash(j, 505) * 0.15 : p.s * 1.1;
    } else if (b === 'valley') {
      // Columbia / Thompson valleys: pines, bare cottonwoods, cabins and the odd barn, moose by the river
      if (r > 0.82) return null;
      p.spr = q < 0.46 ? C.pines[(hash(j, 508) * 6) | 0] : q < 0.64 ? C.bare[(hash(j, 507) * 3) | 0] : q < 0.74 ? C.cabin : q < 0.8 ? C.barn : q < 0.9 ? C.rock : C.moose;
      p.s = p.spr === C.moose ? 0.95 + hash(j, 505) * 0.15 : p.s * 1.1;
    } else if (b === 'rainforest') {
      // coastal rainforest: towering cedars
      if (r > 0.9) return null;
      p.spr = q < 0.58 ? C.cedar : q < 0.74 ? C.pines[(hash(j, 508) * 6) | 0] : q < 0.88 ? C.rock : C.cabin;
      p.s = p.spr === C.cedar ? 0.85 + hash(j, 505) * 0.3 : p.s * 1.15;
    } else if (b === 'ocean') {
      // the Pacific shore: driftwood, rocks, a lighthouse now and then, a few cedars
      if (r > 0.75) return null;
      p.spr = q < 0.45 ? C.drift : q < 0.7 ? C.rock : q < 0.8 ? C.lighthouse : C.cedar;
      p.s = p.spr === C.lighthouse ? 1 : p.s;
    } else {
      if (r > 0.88) return null;
      p.spr = q < 0.62 ? C.pines[(hash(j, 508) * 6) | 0] : q < 0.74 ? C.bighorn : q < 0.88 ? C.rock : C.cabin;
      p.s = p.spr === C.bighorn ? 0.95 + hash(j, 505) * 0.15 : p.s * 1.2;
    }
    return p;
  }
  // ground gameplay pieces the decorative props keep clear of
  var CLEAR_TYPES = { hole: 1, crater: 1, trampoline: 1, hay: 1, pine: 1, skijump: 1, icecastle: 1 };
  function nearHole(world, x, half) {
    var o = world && world.objects;
    if (!o) return false;
    for (var i = 0; i < o.length; i++) {
      var ob = o[i];
      if (CLEAR_TYPES[ob.type] && Math.abs(ob.x - x) < (ob.w || 300) / 2 + half) return true;
    }
    return false;
  }

  Sc.drawGround = function (ctx, v) {
    var gy = v.sy(0), z = v.z;
    // keep drawing while the ground line is below the screen but the tallest props (pines up to ~510 u with
    // their size jitter, signposts 460 u) still reach into view; cutting at the ground line made them blink
    if (gy - GROUND_REACH * z > v.h) return;
    // snow field
    var g = ctx.createLinearGradient(0, gy, 0, Math.max(gy + 1, v.h));
    g.addColorStop(0, '#fbfdff'); g.addColorStop(0.18, '#e4eef8'); g.addColorStop(1, DP.snowStr);   // snow shadow: colour script
    ctx.fillStyle = g; ctx.fillRect(0, gy, v.w, v.h - gy + 2);
    // soft contact shadow under the horizon line
    var sg = ctx.createLinearGradient(0, gy, 0, gy + 14 * z);
    sg.addColorStop(0, 'rgba(150,175,210,0.35)'); sg.addColorStop(1, 'rgba(150,175,210,0)');
    ctx.fillStyle = sg; ctx.fillRect(0, gy, v.w, 14 * z);

    // ground props (behind the action line)
    var w = v.world, j0 = Math.floor((v.left - 400) / PROP_SLOT), j1 = Math.ceil((v.right + 200) / PROP_SLOT);
    for (var j = j0; j <= j1; j++) {
      var p = propAt(j);
      if (!p) continue;
      if (nearHole(w, p.x, 160)) continue;
      blit(ctx, p.spr, v.sx(p.x), gy + 3 * z, z * p.s, p.flip);
    }

    // snow drifts
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    var step = 700, x0 = Math.floor(v.left / step) * step;
    ctx.beginPath();
    for (var x = x0; x < v.right + step; x += step) {
      var hx = x + hash(x / step | 0, 71) * 300, hw = 200 + hash(x / step | 0, 72) * 260;
      ctx.moveTo(v.sx(hx - hw), v.sy(-26)); ctx.quadraticCurveTo(v.sx(hx), v.sy(-4), v.sx(hx + hw), v.sy(-26));
      ctx.quadraticCurveTo(v.sx(hx), v.sy(-18), v.sx(hx - hw), v.sy(-26));
    }
    ctx.fill();

    // the Trans-Canada highway
    var r0 = v.sy(ROAD_Y0), r1 = v.sy(ROAD_Y1);
    if (r0 < v.h) {
      var rg = ctx.createLinearGradient(0, r0, 0, r1);
      rg.addColorStop(0, '#8b97a8'); rg.addColorStop(1, '#737f92');
      ctx.fillStyle = rg; ctx.fillRect(0, r0, v.w, r1 - r0);
      ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(0, r0, v.w, Math.max(1, 3 * z)); ctx.fillRect(0, r1 - 3 * z, v.w, Math.max(1, 3 * z));
      ctx.fillStyle = 'rgba(255,214,80,0.8)';
      var dash = 160, d0 = Math.floor(v.left / dash) * dash, my = v.sy((ROAD_Y0 + ROAD_Y1) / 2) - 1.5 * z;
      for (x = d0; x < v.right; x += dash) ctx.fillRect(v.sx(x), my, 80 * z, Math.max(1, 3 * z));
      // slush streaks
      ctx.fillStyle = 'rgba(230,238,248,0.35)';
      for (x = Math.floor(v.left / 230) * 230; x < v.right; x += 230) ctx.fillRect(v.sx(x + hash(x / 230 | 0, 81) * 100), v.sy(ROAD_Y0 - 10 - hash(x / 230 | 0, 82) * 30), (60 + hash(x / 230 | 0, 83) * 120) * z, Math.max(1, 2 * z));
      // snowbank on the near side
      ctx.fillStyle = '#f2f7fd';
      ctx.beginPath(); ctx.moveTo(0, r1 + 2 * z);
      var sb = 260, s0 = Math.floor(v.left / sb) * sb;
      for (x = s0; x < v.right + sb; x += sb) ctx.quadraticCurveTo(v.sx(x + sb / 2), r1 - (5 + hash(x / sb | 0, 91) * 8) * z, v.sx(x + sb), r1 + 2 * z);
      ctx.lineTo(v.w, v.h); ctx.lineTo(0, v.h); ctx.closePath(); ctx.fill();
    }

    // km posts every km at the road shoulder
    var kmU = KM, k0 = Math.max(1, Math.floor(v.left / kmU));
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (var k = k0; k * kmU < v.right + 200; k++) {
      var mx = v.sx(k * kmU), my2 = v.sy(ROAD_Y0 + 6);
      blit(ctx, C.kmPost, mx, my2, z);
      if (z > 0.3) {
        ctx.font = '800 ' + Math.round(20 * z) + 'px system-ui, sans-serif';
        ctx.fillStyle = 'rgba(30,45,70,0.75)'; ctx.fillText(k, mx, my2 - 126 * z);
      }
    }
    // snow glints
    ctx.fillStyle = '#ffffff';
    var gs = 170, gi0 = Math.floor(v.left / gs);
    for (var gi = gi0; gi * gs < v.right; gi++) {
      var tw = Math.sin(v.t * 3 + gi * 1.7);
      if (tw < 0.6) continue;
      var gx = v.sx(gi * gs + hash(gi, 33) * gs), gyy = v.sy(-10 - hash(gi, 34) * 50), L = (tw - 0.6) * 10 * Math.max(0.5, z);
      ctx.fillRect(gx - L, gyy - 0.5, L * 2, 1); ctx.fillRect(gx - 0.5, gyy - L, 1, L * 2);
    }
    // Rogers Pass: concrete snow sheds (avalanche galleries) over the highway
    drawSnowSheds(ctx, v);
    // destination signs
    var posts = CFG.SIGNPOSTS;
    for (var i = 0; i < posts.length; i++) {
      var wx = U.fromKm(posts[i].km);
      if (wx < v.left - 700 || wx > v.right + 700) continue;
      drawSignpost(ctx, v, wx, posts[i]);
    }
  };

  // Rogers Pass snow sheds: a row of concrete galleries over the Trans-Canada around the Rogers Pass signpost
  var SHED_KM = [249.4, 252.8], SHED_LEN = 760, SHED_GAP = 240;
  function drawSnowSheds(ctx, v) {
    var a = U.fromKm(SHED_KM[0]), b = U.fromKm(SHED_KM[1]), z = v.z;
    if (v.right < a - 200 || v.left > b + 200) return;
    // a low gallery over the road strip in front of the snow (stays below the ground line the dog lands on)
    var y0 = v.sy(ROAD_Y1 - 6), yTop = v.sy(-46), yRoof = v.sy(-30);
    if (y0 < -20 || yRoof > v.h + 20) return;
    var step = SHED_LEN + SHED_GAP;
    for (var x = a; x < b; x += step) {
      var X0 = v.sx(x), X1 = v.sx(x + SHED_LEN);
      if (X1 < -40 || X0 > v.w + 40) continue;
      // dark gallery interior + columns facing the valley
      ctx.fillStyle = '#4d5666'; ctx.fillRect(X0, yTop, X1 - X0, y0 - yTop);
      ctx.fillStyle = '#b9bec8';
      for (var cx = x; cx <= x + SHED_LEN + 1; cx += 95) ctx.fillRect(v.sx(cx) - 7 * z, yTop, 14 * z, y0 - yTop);
      ctx.fillStyle = 'rgba(20,24,34,0.35)'; ctx.fillRect(X0, yTop, X1 - X0, 16 * z);
      // roof slab + a heavy load of snow (the sheds carry the avalanches over the road)
      ctx.fillStyle = '#9aa1ad'; ctx.fillRect(X0 - 10 * z, yRoof, X1 - X0 + 20 * z, yTop - yRoof);
      ctx.strokeStyle = '#26324a'; ctx.lineWidth = Math.max(1, 3 * z); ctx.strokeRect(X0 - 10 * z, yRoof, X1 - X0 + 20 * z, y0 - yRoof);
      ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.moveTo(X0 - 16 * z, yRoof + 4 * z);
      for (var k = 0; k <= 6; k++) { var bx = X0 + (X1 - X0) * k / 6; ctx.quadraticCurveTo(bx - (X1 - X0) / 12, yRoof - (14 + hash(k + (x / step | 0), 601) * 16) * z, bx, yRoof - 4 * z); }
      ctx.lineTo(X1 + 16 * z, yRoof + 4 * z); ctx.closePath(); ctx.fill();
    }
  }
  var signCache = {};
  function signSprite(post) {
    if (signCache[post.name]) return signCache[post.name];
    var label = post.name.toUpperCase(), tmp = DL.makeCanvas(4, 4, 1).ctx;
    tmp.font = '900 64px system-ui, sans-serif';
    var tw = Math.max(320, tmp.measureText(label).width + 110), Hs = 210, top = -440;
    var s = sprite(tw + 60, 480, (tw + 60) / 2, 460, 1.25, function (x) {
      // posts
      var pg = x.createLinearGradient(0, 0, 10, 0); pg.addColorStop(0, '#8e98a6'); pg.addColorStop(1, '#c9d2de');
      x.fillStyle = pg; x.fillRect(-tw * 0.3 - 7, top + Hs - 10, 14, -top - Hs + 10); x.fillRect(tw * 0.3 - 7, top + Hs - 10, 14, -top - Hs + 10);
      // panel
      x.fillStyle = 'rgba(0,0,0,0.25)'; rr(x, -tw / 2 + 6, top + 8, tw, Hs, 22); x.fill();
      // the BC border sign at the Continental Divide is blue
      var g = x.createLinearGradient(0, top, 0, top + Hs);
      if (post.border) { g.addColorStop(0, '#2b6cb0'); g.addColorStop(1, '#1c4f8a'); } else { g.addColorStop(0, '#1f8a52'); g.addColorStop(1, '#126b3d'); }
      x.fillStyle = g; rr(x, -tw / 2, top, tw, Hs, 22); x.fill();
      x.strokeStyle = '#ffffff'; x.lineWidth = 7; rr(x, -tw / 2 + 10, top + 10, tw - 20, Hs - 20, 14); x.stroke();
      x.fillStyle = '#ffffff'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.font = '800 30px system-ui, sans-serif'; x.fillText('WELCOME TO', 0, top + 44);
      x.font = '900 64px system-ui, sans-serif'; x.fillText(label, 0, top + 98);
      // distance pill
      // the home sign gets a tagline instead (a distance makes no sense where you start)
      var pill = post.home ? 'HOME OF THE FALKERS' : post.border ? 'CONTINENTAL DIVIDE · ' + post.km + ' km' : post.km + ' km';
      x.font = post.home || post.border ? '900 26px system-ui, sans-serif' : '900 34px system-ui, sans-serif';
      var pw = x.measureText(pill).width + 40;
      x.fillStyle = '#ffffff'; rr(x, -pw / 2, top + 140, pw, 46, 23); x.fill();
      x.fillStyle = post.border ? '#1c4f8a' : '#126b3d'; x.fillText(pill, 0, top + 164);
      // maple leaf badge
      x.save(); x.translate(-tw / 2 + 40, top + 44); x.scale(0.9, 0.9); mapleLeaf(x, '#e63946'); x.restore();
      // snow on top of the panel
      x.fillStyle = '#ffffff';
      x.beginPath(); x.moveTo(-tw / 2 - 4, top + 14);
      for (var i = 0; i <= 8; i++) x.quadraticCurveTo(-tw / 2 + (i - 0.5) * tw / 8, top - 16 - (i % 3) * 3, -tw / 2 + i * tw / 8, top + 4);
      x.lineTo(tw / 2 + 4, top + 14); x.closePath(); x.fill();
      x.fillStyle = 'rgba(190,210,235,0.9)'; x.fillRect(-tw / 2 + 8, top + 6, tw - 16, 3);
      // base drift
      x.fillStyle = '#f4f8ff'; x.beginPath(); x.moveTo(-tw / 2, 4); x.quadraticCurveTo(0, -40, tw / 2, 4); x.fill();
    });
    s.label = label;
    signCache[post.name] = s;
    return s;
  }
  // white Stetson (Calgary's hat), centred on the origin, ~100u wide
  function stetson(x, col, band) {
    x.fillStyle = col;
    x.beginPath();
    x.moveTo(-50, 6); x.quadraticCurveTo(-46, -8, -30, 2); x.quadraticCurveTo(0, 12, 30, 2); x.quadraticCurveTo(46, -8, 50, 6);
    x.quadraticCurveTo(40, 22, 0, 22); x.quadraticCurveTo(-40, 22, -50, 6); x.closePath(); x.fill();
    x.beginPath();
    x.moveTo(-26, 6); x.quadraticCurveTo(-30, -24, -16, -30); x.quadraticCurveTo(-6, -24, 0, -30); x.quadraticCurveTo(6, -24, 16, -30);
    x.quadraticCurveTo(30, -24, 26, 6); x.quadraticCurveTo(0, 12, -26, 6); x.closePath(); x.fill();
    x.fillStyle = band; x.beginPath(); x.moveTo(-27, -2); x.quadraticCurveTo(0, 5, 27, -2); x.lineTo(26, 5); x.quadraticCurveTo(0, 12, -26, 5); x.closePath(); x.fill();
  }
  function mapleLeaf(x, col) {
    x.fillStyle = col;
    x.beginPath();
    var P = [[0, -22], [5, -12], [11, -15], [9, -4], [19, -10], [16, -2], [22, 2], [12, 6], [13, 12], [3, 9], [2, 20], [-2, 20], [-3, 9], [-13, 12], [-12, 6], [-22, 2], [-16, -2], [-19, -10], [-9, -4], [-11, -15], [-5, -12]];
    for (var i = 0; i < P.length; i++) { if (i) x.lineTo(P[i][0], P[i][1]); else x.moveTo(P[i][0], P[i][1]); }
    x.closePath(); x.fill();
  }
  Sc.mapleLeaf = mapleLeaf;
  function drawSignpost(ctx, v, wx, post) {
    var s = signSprite(post);
    blit(ctx, s, v.sx(wx), v.sy(-30), v.z * 0.85);
  }

  /* ================================================================ FACTORY */
  var FX0 = -2180, FX1 = 220, FY1 = 1600, FY0 = -20;   // cached world bounds
  function deckAt(x) {
    var P = DL.Ramp.pts;
    if (x <= P[0].x) return P[0];
    for (var i = 1; i < P.length; i++) if (P[i].x >= x) {
      var a = P[i - 1], b = P[i], k = (x - a.x) / (b.x - a.x || 1);
      return { x: x, y: lerp(a.y, b.y, k), angle: lerp(a.angle, b.angle, k) };
    }
    return P[P.length - 1];
  }
  function offsetLine(x, off, step) {
    var P = DL.Ramp.pts;
    x.beginPath();
    for (var i = 0; i < P.length; i += step || 2) {
      var p = P[i], nx = -Math.sin(p.angle), ny = Math.cos(p.angle);
      var px = p.x + nx * off, py = -(p.y + ny * off);
      if (i) x.lineTo(px, py); else x.moveTo(px, py);
    }
    var L = P[P.length - 1];
    x.lineTo(L.x - Math.sin(L.angle) * off, -(L.y + Math.cos(L.angle) * off));
  }
  function deckBand(x, o0, o1) {
    var P = DL.Ramp.pts, i, p;
    x.beginPath();
    for (i = 0; i < P.length; i += 2) { p = P[i]; x.lineTo(p.x - Math.sin(p.angle) * o1, -(p.y + Math.cos(p.angle) * o1)); }
    p = P[P.length - 1]; x.lineTo(p.x - Math.sin(p.angle) * o1, -(p.y + Math.cos(p.angle) * o1));
    x.lineTo(p.x - Math.sin(p.angle) * o0, -(p.y + Math.cos(p.angle) * o0));
    for (i = P.length - 1; i >= 0; i -= 2) { p = P[i]; x.lineTo(p.x - Math.sin(p.angle) * o0, -(p.y + Math.cos(p.angle) * o0)); }
    x.closePath();
  }

  function buildFactory() {
    var R = DL.Ramp, F = R.factory;
    var dpr = (DL.screen && DL.screen.dpr) || window.devicePixelRatio || 1;
    var S = dpr >= 1.5 ? 1.25 : 1;
    var c = DL.makeCanvas(FX1 - FX0, FY1 - FY0, S), x = c.ctx;
    x.translate(-FX0, FY1);      // local coords = (worldX, -worldY)
    var x0 = F.x0, x1 = F.x1, roof = F.roofY;
    var steel = '#5d6b82', steelD = '#3f4a5e', steelL = '#8796ad';

    /* ---- building */
    // back silhouette of a second, taller bay for depth
    x.fillStyle = '#3a4456'; x.fillRect(x0 + 60, -roof - 60, 520, 60);
    x.fillStyle = '#fff'; x.fillRect(x0 + 56, -roof - 70, 528, 12);
    var wg = x.createLinearGradient(0, -roof, 0, 0);
    wg.addColorStop(0, '#46536a'); wg.addColorStop(1, '#2f3949');
    x.fillStyle = wg; x.fillRect(x0, -roof, x1 - x0, roof);
    // ribbed cladding
    for (var px = x0 + 8; px < x1; px += 22) {
      x.fillStyle = 'rgba(255,255,255,0.05)'; x.fillRect(px, -roof, 5, roof);
      x.fillStyle = 'rgba(0,0,0,0.10)'; x.fillRect(px + 5, -roof, 2, roof);
    }
    for (px = x0 + 240; px < x1; px += 240) { x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(px, -roof, 4, roof); }
    // plinth
    x.fillStyle = '#7d8696'; x.fillRect(x0, -44, x1 - x0, 44);
    x.fillStyle = 'rgba(0,0,0,0.15)'; for (px = x0; px < x1; px += 80) x.fillRect(px, -44, 2, 44);
    // clerestory window band
    var cg = x.createLinearGradient(0, -386, 0, -322);
    cg.addColorStop(0, '#ffe2a6'); cg.addColorStop(1, '#f0a24a');
    x.fillStyle = '#1e2532'; x.fillRect(x0 + 40, -392, x1 - x0 - 380, 76);
    x.fillStyle = cg; x.fillRect(x0 + 46, -386, x1 - x0 - 392, 64);
    x.fillStyle = 'rgba(40,40,60,0.35)';
    for (px = x0 + 80; px < x1 - 340; px += 150) { x.fillRect(px, -350, 40, 28); x.fillRect(px + 60, -340, 24, 18); }
    x.fillStyle = '#1e2532'; for (px = x0 + 46; px < x1 - 346; px += 46) x.fillRect(px, -386, 4, 64);
    // loading docks
    for (var d = 0; d < 3; d++) {
      var dx = x0 + 70 + d * 200;
      x.fillStyle = '#20262f'; x.fillRect(dx - 8, -210, 176, 210);
      var dg = x.createLinearGradient(0, -200, 0, -44); dg.addColorStop(0, '#9aa5b4'); dg.addColorStop(1, '#7a8596');
      x.fillStyle = dg; x.fillRect(dx, -200, 160, 156);
      x.fillStyle = 'rgba(0,0,0,0.18)'; for (var ry = -196; ry < -44; ry += 12) x.fillRect(dx, ry, 160, 2);
      x.fillStyle = '#ffe7a8'; x.fillRect(dx + 60, -226, 40, 8);
      x.fillStyle = '#1b1f27'; x.fillRect(dx - 4, -44, 14, 30); x.fillRect(dx + 150, -44, 14, 30);
      x.fillStyle = '#f2c400'; x.fillRect(dx - 24, -70, 12, 70); x.fillRect(dx + 172, -70, 12, 70);
      x.fillStyle = '#20262f'; for (var st = 0; st < 4; st++) { x.fillRect(dx - 24, -66 + st * 18, 12, 6); x.fillRect(dx + 172, -66 + st * 18, 12, 6); }
      // wreath on each door
      x.strokeStyle = '#2e7d4f'; x.lineWidth = 12; x.beginPath(); x.arc(dx + 80, -150, 20, 0, TAU); x.stroke();
      x.fillStyle = '#d62828'; x.beginPath(); x.moveTo(dx + 80, -130); x.lineTo(dx + 68, -112); x.lineTo(dx + 80, -120); x.lineTo(dx + 92, -112); x.fill();
    }
    // office windows row
    for (px = x0 + 700; px < x1 - 380; px += 92) {
      x.fillStyle = '#1e2532'; x.fillRect(px - 4, -164, 68, 84);
      var og = x.createLinearGradient(0, -160, 0, -84); og.addColorStop(0, '#ffe6ae'); og.addColorStop(1, '#f2b05a');
      x.fillStyle = og; x.fillRect(px, -160, 60, 76);
      x.fillStyle = '#1e2532'; x.fillRect(px + 28, -160, 4, 76);
      x.fillStyle = 'rgba(255,255,255,0.9)'; x.fillRect(px - 6, -82, 72, 6);
    }
    // glass entrance pavilion at the west end
    var ex0 = x1 - 330, ex1 = x1 - 10;
    var gg = x.createLinearGradient(0, -330, 0, -44);
    gg.addColorStop(0, '#9cc0e4'); gg.addColorStop(0.5, '#ffd9a0'); gg.addColorStop(1, '#f3a65a');
    x.fillStyle = '#1e2532'; x.fillRect(ex0 - 8, -338, ex1 - ex0 + 16, 296);
    x.fillStyle = gg; x.fillRect(ex0, -330, ex1 - ex0, 286);
    x.fillStyle = 'rgba(255,255,255,0.25)';
    x.beginPath(); x.moveTo(ex0 + 30, -330); x.lineTo(ex0 + 110, -330); x.lineTo(ex0 + 20, -44); x.lineTo(ex0 - 60 < ex0 ? ex0 : ex0 - 60, -44); x.fill();
    x.fillStyle = '#1e2532';
    for (px = ex0; px <= ex1; px += 64) x.fillRect(px - 2, -330, 4, 286);
    for (ry = -330; ry < -44; ry += 72) x.fillRect(ex0, ry - 2, ex1 - ex0, 4);
    // interior Christmas tree visible through the glass
    x.save(); x.translate(ex0 + 230, -48); drawPine(x, 230, 77, { dark: '#1d5a3c', light: '#2f8a58', tiers: 5 }); x.restore();
    // canopy + door
    x.fillStyle = '#2a3140'; x.fillRect(ex0 + 30, -132, 170, 12);
    x.fillStyle = '#ffffff'; rr(x, ex0 + 26, -144, 178, 14, 7); x.fill();
    x.fillStyle = '#1e2532'; x.fillRect(ex0 + 70, -120, 90, 76);
    x.fillStyle = 'rgba(255,220,160,0.9)'; x.fillRect(ex0 + 74, -116, 40, 72); x.fillRect(ex0 + 116, -116, 40, 72);

    // FALKBUILT sign: lit channel letters on a dark band
    var sx = -930, sy = -262;
    x.fillStyle = '#1b2029'; rr(x, sx - 380, sy - 64, 760, 128, 10); x.fill();
    x.strokeStyle = '#55627a'; x.lineWidth = 4; rr(x, sx - 380, sy - 64, 760, 128, 10); x.stroke();
    x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = '900 104px system-ui, "Segoe UI", Arial, sans-serif';
    x.save(); x.shadowColor = 'rgba(160,210,255,0.9)'; x.shadowBlur = 24;
    x.fillStyle = '#ffffff'; x.fillText(F.name, sx, sy + 6);
    x.restore();
    x.fillStyle = '#ffffff'; x.fillText(F.name, sx, sy + 6);
    // garland under the sign
    x.strokeStyle = '#2e7d4f'; x.lineWidth = 10;
    x.beginPath(); for (var gx2 = sx - 380; gx2 <= sx + 380; gx2 += 95) { if (gx2 === sx - 380) x.moveTo(gx2, sy + 70); else x.quadraticCurveTo(gx2 - 47, sy + 96, gx2, sy + 70); } x.stroke();
    for (gx2 = sx - 380; gx2 <= sx + 380; gx2 += 95) { x.fillStyle = '#d62828'; x.beginPath(); x.arc(gx2, sy + 72, 9, 0, TAU); x.fill(); }

    // parapet + roof snow + icicles
    x.fillStyle = '#232a35'; x.fillRect(x0 - 12, -roof - 2, x1 - x0 + 24, 18);
    var rsg = x.createLinearGradient(0, -roof - 16, 0, -roof);
    rsg.addColorStop(0, '#ffffff'); rsg.addColorStop(1, '#d8e4f2');
    x.fillStyle = rsg;
    x.beginPath(); x.moveTo(x0 - 16, -roof);
    for (px = x0 - 16; px <= x1 + 16; px += 60) x.quadraticCurveTo(px + 30, -roof - 18 - ((px * 13) & 7), px + 60, -roof - 10);
    x.lineTo(x1 + 16, -roof + 2); x.lineTo(x0 - 16, -roof + 2); x.fill();
    x.fillStyle = 'rgba(225,242,255,0.95)';
    for (px = x0 - 6; px < x1 + 6; px += 17) {
      var L = 8 + ((px * 7919) & 15) * 1.7;
      x.beginPath(); x.moveTo(px, -roof + 14); x.lineTo(px + 4, -roof + 14 + L); x.lineTo(px + 8, -roof + 14); x.fill();
    }
    // rooftop HVAC units + vent
    function hvac(hx, hw, hh) {
      x.fillStyle = '#8a95a6'; x.fillRect(hx, -roof - hh, hw, hh);
      x.fillStyle = 'rgba(0,0,0,0.25)'; for (var k = 6; k < hw - 4; k += 8) x.fillRect(hx + k, -roof - hh + 12, 3, hh - 20);
      x.fillStyle = '#ffffff'; rr(x, hx - 4, -roof - hh - 10, hw + 8, 14, 7); x.fill();
    }
    hvac(x0 + 90, 120, 70); hvac(x0 + 240, 80, 50);
    x.fillStyle = '#6d7787'; x.fillRect(x0 + 380, -roof - 110, 26, 110);
    x.fillStyle = '#fff'; rr(x, x0 + 374, -roof - 118, 38, 12, 6); x.fill();
    // decorated tree on the roof
    x.save(); x.translate(x0 + 470, -roof - 10); drawPine(x, 190, 55, { dark: '#1d5a3c', light: '#2f8a58' }); x.restore();
    x.fillStyle = '#ffd34d'; x.save(); x.translate(x0 + 470, -roof - 204); starPath(x, 5, 16, 7); x.fill(); x.restore();

    /* ---- ski-jump in-run */
    var P = R.pts, start = R.start;
    // start tower (lattice)
    var tx0 = start.x - 150, tx1 = start.x + 20, ttop = start.y - 20, sl;
    x.fillStyle = 'rgba(30,36,48,0.35)'; x.fillRect(tx0 + 10, -ttop, tx1 - tx0 - 20, ttop - roof);
    x.strokeStyle = steelD; x.lineWidth = 12;
    x.beginPath(); x.moveTo(tx0, -roof); x.lineTo(tx0 + 14, -ttop); x.moveTo(tx1, -roof); x.lineTo(tx1 - 14, -ttop); x.stroke();
    x.strokeStyle = steel; x.lineWidth = 5;
    for (var ty = roof; ty < ttop - 10; ty += 100) {
      var t0 = (ty - roof) / (ttop - roof), t1 = Math.min(1, (ty + 100 - roof) / (ttop - roof));
      var la = tx0 + 14 * t0, ra = tx1 - 14 * t0, lb = tx0 + 14 * t1, rb = tx1 - 14 * t1;
      x.beginPath(); x.moveTo(la, -ty); x.lineTo(rb, -Math.min(ty + 100, ttop)); x.moveTo(ra, -ty); x.lineTo(lb, -Math.min(ty + 100, ttop));
      x.moveTo(la, -ty); x.lineTo(ra, -ty); x.stroke();
    }
    // stairs zigzag on the tower side
    x.strokeStyle = '#a7b2c4'; x.lineWidth = 3;
    x.beginPath();
    for (ty = roof, sl = 0; ty < ttop - 60; ty += 60, sl ^= 1) { x.moveTo(tx0 - (sl ? 4 : 34), -ty); x.lineTo(tx0 - (sl ? 34 : 4), -ty - 60); }
    x.stroke();
    x.strokeStyle = steelD; x.lineWidth = 4; x.beginPath(); x.moveTo(tx0 - 36, -roof); x.lineTo(tx0 - 36, -ttop + 30); x.stroke();
    // start platform & hut
    x.fillStyle = steelD; x.fillRect(tx0 - 60, -ttop - 14, tx1 - tx0 + 70, 18);
    x.fillStyle = '#fff'; rr(x, tx0 - 64, -ttop - 24, tx1 - tx0 + 78, 12, 6); x.fill();
    var hx0 = tx0 - 50, hx1 = tx0 + 70, hy = ttop + 4;
    x.fillStyle = '#c1121f'; x.fillRect(hx0, -hy - 110, hx1 - hx0, 110);
    x.fillStyle = 'rgba(0,0,0,0.15)'; for (px = hx0; px < hx1; px += 12) x.fillRect(px, -hy - 110, 2, 110);
    x.fillStyle = '#ffe2a6'; x.fillRect(hx0 + 18, -hy - 84, 44, 36); x.strokeStyle = '#fff'; x.lineWidth = 4; x.strokeRect(hx0 + 18, -hy - 84, 44, 36);
    x.fillStyle = '#20262f'; x.beginPath(); x.moveTo(hx0 - 16, -hy - 106); x.lineTo((hx0 + hx1) / 2, -hy - 150); x.lineTo(hx1 + 16, -hy - 106); x.fill();
    x.fillStyle = '#fff'; x.beginPath(); x.moveTo(hx0 - 20, -hy - 104); x.lineTo((hx0 + hx1) / 2, -hy - 156); x.lineTo(hx1 + 20, -hy - 104); x.quadraticCurveTo((hx0 + hx1) / 2, -hy - 128, hx0 - 20, -hy - 104); x.fill();
    x.fillStyle = '#ffffff'; rr(x, hx0 + 4, -hy - 30, 100, 22, 4); x.fill();
    x.fillStyle = '#c1121f'; x.font = '900 18px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('START', hx0 + 54, -hy - 19);
    // flag pole (flag drawn live)
    x.fillStyle = '#c9d2de'; x.fillRect(hx0 - 40, -hy - 280, 6, 280 - 0);
    x.fillStyle = '#ffd34d'; x.beginPath(); x.arc(hx0 - 37, -hy - 282, 6, 0, TAU); x.fill();

    // truss under the in-run: girder + columns + bracing down to the roof
    x.lineCap = 'round';
    x.strokeStyle = steelD; x.lineWidth = 6;
    offsetLine(x, -58, 2); x.stroke();
    // web zigzag between deck and girder
    x.strokeStyle = steel; x.lineWidth = 4;
    x.beginPath();
    var flip = 0;
    for (var wx = start.x + 30; wx < -10; wx += 46) {
      var a = deckAt(wx), b = deckAt(wx + 46);
      var na = [-Math.sin(a.angle), Math.cos(a.angle)], nb = [-Math.sin(b.angle), Math.cos(b.angle)];
      if (flip) { x.moveTo(a.x - na[0] * 14, -(a.y - na[1] * 14)); x.lineTo(b.x - nb[0] * 58, -(b.y - nb[1] * 58)); }
      else { x.moveTo(a.x - na[0] * 58, -(a.y - na[1] * 58)); x.lineTo(b.x - nb[0] * 14, -(b.y - nb[1] * 14)); }
      flip ^= 1;
    }
    x.stroke();
    // columns + X bracing panels
    var cols = [];
    for (wx = start.x + 120; wx < -40; wx += 130) cols.push(wx);
    cols.push(-30);
    for (var ci = 0; ci < cols.length; ci++) {
      var cx = cols[ci], dk = deckAt(cx), topY = dk.y - 58 / Math.max(0.5, Math.cos(dk.angle));
      x.strokeStyle = steelD; x.lineWidth = 12;
      x.beginPath(); x.moveTo(cx, -roof - 2); x.lineTo(cx, -topY); x.stroke();
      x.strokeStyle = steelL; x.lineWidth = 3;
      x.beginPath(); x.moveTo(cx + 3, -roof - 2); x.lineTo(cx + 3, -topY); x.stroke();
      x.fillStyle = steelD; x.fillRect(cx - 14, -roof - 8, 28, 8);
      if (ci < cols.length - 1) {
        var dk2 = deckAt(cols[ci + 1]), cx2 = cols[ci + 1], top2 = dk2.y - 58 / Math.max(0.5, Math.cos(dk2.angle));
        var lowTop = Math.min(topY, top2);
        x.strokeStyle = steel; x.lineWidth = 4;
        x.beginPath();
        for (var py = roof; py < lowTop - 20; py += 140) {
          var py2 = Math.min(py + 140, lowTop);
          x.moveTo(cx, -py); x.lineTo(cx2, -py2); x.moveTo(cx2, -py); x.lineTo(cx, -py2);
          x.moveTo(cx, -py2); x.lineTo(cx2, -py2);
        }
        x.stroke();
      }
    }
    drawRoofSign(x, roof, F.name);
    // far guard rail (behind the deck)
    x.strokeStyle = '#c8d0dc'; x.lineWidth = 3;
    offsetLine(x, 56, 2); x.stroke();
    x.strokeStyle = '#97a3b5'; x.lineWidth = 3;
    x.beginPath();
    for (var pi = 0; pi < P.length; pi += 9) {
      var pp = P[pi], n0 = -Math.sin(pp.angle), n1 = Math.cos(pp.angle);
      x.moveTo(pp.x + n0 * 12, -(pp.y + n1 * 12)); x.lineTo(pp.x + n0 * 56, -(pp.y + n1 * 56));
    }
    x.stroke();
    // deck: steel box beam, wood planks edge, snow surface with ski tracks
    deckBand(x, -16, 4); x.fillStyle = '#2b3342'; x.fill();
    deckBand(x, -16, -10); x.fillStyle = '#4b566a'; x.fill();
    deckBand(x, 1, 6); x.fillStyle = '#8b5a2b'; x.fill();
    deckBand(x, 5, 14);
    var dsg = x.createLinearGradient(0, -1200, 0, -500); dsg.addColorStop(0, '#ffffff'); dsg.addColorStop(1, '#eef5ff');
    x.fillStyle = dsg; x.fill();
    x.strokeStyle = 'rgba(120,150,190,0.55)'; x.lineWidth = 1.5;
    offsetLine(x, 9, 2); x.stroke();
    offsetLine(x, 12, 2); x.stroke();
    // take-off table markings near the lip
    var lip = R.lip;
    for (var mi = 0; mi < 3; mi++) {
      var mp = R.at(R.length - 26 - mi * 34), nn = [-Math.sin(mp.angle), Math.cos(mp.angle)];
      x.strokeStyle = mi === 0 ? '#e63946' : '#2a6fdb'; x.lineWidth = 6;
      x.beginPath(); x.moveTo(mp.x + nn[0] * 5, -(mp.y + nn[1] * 5)); x.lineTo(mp.x + nn[0] * 14, -(mp.y + nn[1] * 14)); x.stroke();
    }
    // lip post with jump marker
    x.fillStyle = '#20262f'; x.fillRect(lip.x - 6, -lip.y + 14, 12, lip.y - roof - 14);
    x.fillStyle = '#ffd60a'; x.fillRect(lip.x - 4, -lip.y - 70, 8, 72);
    x.fillStyle = '#e63946';
    x.beginPath(); x.moveTo(lip.x + 4, -lip.y - 70); x.lineTo(lip.x + 44, -lip.y - 58); x.lineTo(lip.x + 4, -lip.y - 46); x.fill();
    drawFalkerProps(x, roof, start);

    C.factoryS = S;
    C.factoryTiles = tileCanvas(c, S);
    c.canvas.width = c.canvas.height = 1;     // release the big backing store
  }
  // Split a big cached canvas into small tiles. One ~3000x2000 px canvas costs 11-40 ms per draw on HiDPI
  // (too big to stay GPU-resident, so it is re-uploaded every frame); 512 px tiles stay resident, off-screen
  // tiles are skipped and fully transparent ones are dropped. Each tile carries a 1 px bleed from its
  // neighbours so bilinear sampling at the seams never pulls in transparent pixels.
  var TILE_PX = 512;
  function tileCanvas(c, S) {
    var src = c.canvas, W = src.width, H = src.height, tiles = [], sx = src.getContext('2d');
    for (var ty = 0; ty < H; ty += TILE_PX) for (var tx = 0; tx < W; tx += TILE_PX) {
      var tw = Math.min(TILE_PX, W - tx), th = Math.min(TILE_PX, H - ty), empty = true;
      try {
        var d = sx.getImageData(tx, ty, tw, th).data;
        for (var i = 3; i < d.length; i += 4) if (d[i]) { empty = false; break; }
      } catch (e) { empty = false; }
      if (empty) continue;
      var cv = document.createElement('canvas');
      cv.width = tw + 2; cv.height = th + 2;
      cv.getContext('2d').drawImage(src, tx - 1, ty - 1, tw + 2, th + 2, 0, 0, tw + 2, th + 2);
      tiles.push({ c: cv, px: tw, py: th, x: tx / S, y: ty / S, x1: (tx + tw) / S, y1: (ty + th) / S });
    }
    return tiles;
  }
  /* ---------------------------------------------------------- Falker props (baked into the factory cache) */
  // A hand-painted plywood FLIGHT SCHOOL board on the roof and a FALKERS ONLY plate on the start tower.
  // Local coords = (worldX, -worldY).
  var BOARD = { cx: -684, w: 150, y0: 24, y1: 124 };   // y above the roof
  var HAND_FONT = '"Comic Sans MS", "Chalkboard SE", "Marker Felt", "Trebuchet MS", system-ui, sans-serif';
  function handText(x, str, px, py, size, col, rot) {
    x.save(); x.translate(px, py); x.rotate(rot || 0);
    x.font = '900 ' + size + 'px ' + HAND_FONT;
    x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = col; x.fillText(str, 0, 0);
    x.restore();
  }
  function fitFont(x, str, weight, size, maxW, fam) {
    x.font = weight + ' ' + size + 'px ' + fam;
    var w = x.measureText(str).width;
    if (w > maxW) { size = Math.floor(size * maxW / w); x.font = weight + ' ' + size + 'px ' + fam; }
    return size;
  }
  function drawFalkerProps(x, roof, start) {
    var B = BOARD, l = B.cx - B.w / 2, r = B.cx + B.w / 2, top = -(roof + B.y1), bot = -(roof + B.y0);
    // 2x4 legs + a sandbag
    x.fillStyle = '#8a6239';
    x.fillRect(l + 18, bot - 6, 9, B.y0 + 4); x.fillRect(r - 27, bot - 6, 9, B.y0 + 4);
    x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(l + 24, bot - 6, 3, B.y0 + 4); x.fillRect(r - 21, bot - 6, 3, B.y0 + 4);
    x.fillStyle = '#a88a5a'; rr(x, r - 44, -roof - 22, 36, 15, 7); x.fill();
    x.strokeStyle = 'rgba(60,40,20,0.5)'; x.lineWidth = 1.5; x.beginPath(); x.moveTo(r - 26, -roof - 21); x.lineTo(r - 26, -roof - 8); x.stroke();
    // plywood panel, a little crooked
    x.save(); x.translate(B.cx, (top + bot) / 2); x.rotate(-0.025);
    var hw = B.w / 2, hh = (bot - top) / 2;
    x.fillStyle = 'rgba(0,0,0,0.3)'; x.fillRect(-hw + 4, -hh + 5, B.w, hh * 2);
    var pg = x.createLinearGradient(0, -hh, 0, hh); pg.addColorStop(0, '#ecd09b'); pg.addColorStop(1, '#cfa767');
    x.fillStyle = pg; x.fillRect(-hw, -hh, B.w, hh * 2);
    x.strokeStyle = 'rgba(140,96,48,0.32)'; x.lineWidth = 1.2;
    for (var g = 0; g < 7; g++) { var gy = -hh + 8 + g * 13; x.beginPath(); x.moveTo(-hw + 3, gy); x.bezierCurveTo(-hw * 0.3, gy - 4, hw * 0.2, gy + 5, hw - 3, gy + (g % 3) - 1); x.stroke(); }
    x.strokeStyle = '#7a5530'; x.lineWidth = 3; x.strokeRect(-hw, -hh, B.w, hh * 2);
    x.fillStyle = '#5d6470';
    [[-hw + 6, -hh + 6], [hw - 6, -hh + 6], [-hw + 6, hh - 6], [hw - 6, hh - 6]].forEach(function (n) { x.beginPath(); x.arc(n[0], n[1], 2, 0, TAU); x.fill(); });
    // FALKBUILT FLIGHT SCHOOL: tally of good dogs today + a painted paw print
    handText(x, 'FALKBUILT', 0, -hh + 14, 14, '#2a2a33', 0.02);
    x.save(); x.translate(0, -hh + 32); x.rotate(-0.03);
    fitFont(x, 'FLIGHT SCHOOL', 900, 21, B.w - 16, HAND_FONT);
    x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#c1121f'; x.fillText('FLIGHT SCHOOL', 0, 0);
    x.restore();
    x.fillStyle = '#c1121f'; x.fillRect(-38, -hh + 41, 2, 6); x.fillRect(27, -hh + 41, 2, 4);   // paint drips
    handText(x, 'GOOD DOGS:', -30, 6, 11, '#3a3a44', 0.03);
    x.strokeStyle = '#2a2a33'; x.lineWidth = 2.6; x.lineCap = 'round';
    for (var tg = 0; tg < 2; tg++) {   // two hand-drawn tally gates (5 + 5)
      var gx0 = -60 + tg * 30;
      x.beginPath();
      for (var tb = 0; tb < 4; tb++) { var bx = gx0 + tb * 5.5 + (tb % 2) * 0.6; x.moveTo(bx, 16 + (tb % 2)); x.lineTo(bx + 0.8, 36); }
      x.moveTo(gx0 - 3, 33); x.lineTo(gx0 + 20, 18);
      x.stroke();
    }
    x.fillStyle = '#fffdf6'; rr(x, 6, 2, 50, 42, 5); x.fill();
    x.strokeStyle = '#2a2a33'; x.lineWidth = 2; rr(x, 6, 2, 50, 42, 5); x.stroke();
    x.save(); x.translate(31, 25); x.rotate(0.12); x.fillStyle = '#c1121f';   // paw print
    x.beginPath(); x.ellipse(0, 5, 9.5, 8, 0, 0, TAU); x.fill();
    [[-10, -5, 3.6, 4.6, -0.4], [-3.6, -11, 3.8, 5, -0.12], [3.8, -11, 3.8, 5, 0.12], [10, -5, 3.6, 4.6, 0.4]].forEach(function (q) {
      x.beginPath(); x.ellipse(q[0], q[1], q[2], q[3], q[4], 0, TAU); x.fill();
    });
    x.restore();
    // snow cap
    x.fillStyle = '#ffffff'; x.beginPath(); x.moveTo(-hw - 3, -hh + 3);
    for (var k = -hw - 3; k < hw + 3; k += 25) x.quadraticCurveTo(k + 12, -hh - 9 - ((k * 3) & 3), k + 25, -hh + 1);
    x.lineTo(hw + 3, -hh + 4); x.lineTo(-hw - 3, -hh + 4); x.fill();
    x.restore();

    // FALKERS ONLY plate wired to the start tower lattice
    var px = start.x - 66, py = -(roof + 70), pw = 136, ph = 52;
    x.save(); x.translate(px, py); x.rotate(0.03);
    x.strokeStyle = '#2b3342'; x.lineWidth = 3;
    x.beginPath(); x.moveTo(-pw / 2 + 14, -ph / 2); x.lineTo(-pw / 2 + 26, -ph / 2 - 16); x.moveTo(pw / 2 - 14, -ph / 2); x.lineTo(pw / 2 - 26, -ph / 2 - 16); x.stroke();
    x.fillStyle = 'rgba(0,0,0,0.3)'; rr(x, -pw / 2 + 3, -ph / 2 + 4, pw, ph, 6); x.fill();
    x.fillStyle = '#111317'; rr(x, -pw / 2, -ph / 2, pw, ph, 6); x.fill();
    x.save(); rr(x, -pw / 2 + 3, -ph / 2 + 3, pw - 6, ph - 6, 4); x.clip();
    x.fillStyle = '#ffd60a'; x.fillRect(-pw / 2, -ph / 2, pw, ph);
    x.fillStyle = '#111317';
    for (var hs = -pw; hs < pw; hs += 16) { x.beginPath(); x.moveTo(hs, -ph / 2); x.lineTo(hs + 8, -ph / 2); x.lineTo(hs + 8 + ph, ph / 2); x.lineTo(hs + ph, ph / 2); x.fill(); }
    x.restore();
    x.fillStyle = '#ffd60a'; rr(x, -pw / 2 + 9, -ph / 2 + 9, pw - 18, ph - 18, 3); x.fill();
    x.fillStyle = '#111317'; x.textAlign = 'center'; x.textBaseline = 'middle';
    fitFont(x, 'FALKERS ONLY', 900, 16, pw - 28, 'system-ui, sans-serif'); x.fillText('FALKERS ONLY', 0, -3);
    fitFont(x, 'HARD HATS PAST THIS POINT', 800, 8, pw - 30, 'system-ui, sans-serif'); x.fillText('HARD HATS PAST THIS POINT', 0, 10);
    x.restore();
  }

  /* ---------------------------------------------------------- Falker crew (live) */
  // Hard-hat Falkbuilt workers ("Falkers") on the roof by the lip. They idle (coffee, clipboard, shovel, radio),
  // wave the launch off, cheer a PERFECT jump and facepalm / shrug when the jump goes wrong.
  var CREW = [
    { x: -584, s: 1.05, skin: '#f1c7a1', hair: '#6b4426', vest: '#d4ff2a', hat: '#ffffff', prop: 'clipboard', ph: 0.3 },
    { x: -482, s: 0.97, skin: '#8d5a3b', hair: '#1f1a17', vest: '#ff7a1a', hat: '#ffd60a', prop: 'coffee', beard: true, ph: 1.9 },
    { x: -388, s: 1.0, skin: '#e8b48c', hair: '#c9a15a', vest: '#d4ff2a', hat: '#ff7a1a', prop: 'shovel', ph: 3.1 },
    { x: -292, s: 0.93, skin: '#c98e62', hair: '#3b2a20', vest: '#ff7a1a', hat: '#ffffff', prop: 'radio', ph: 4.4 }
  ];
  var CREW_X0 = -640, CREW_X1 = -250, INK = '#1d2230';
  var crewMood = { kind: 'idle', t0: -99, until: -99, line: '', who: 0 };
  // game clock (same as the workers' animation, v.t): reactions hold while paused and stretch in slow-mo
  function nowS() { var G = DL.Game; return G && G.world ? G.world.time : 0; }
  var LINES = {
    launch: ['Send it!', 'Go go go!', 'Hold my coffee!'],
    perfect: ['NAILED IT!', 'Way to go!', 'Textbook, Falker!'],
    good: ['Nice one!', 'Not bad, bud!'],
    early: ['Bit early, eh?', 'Close enough!'],
    missed: ['Ope.', 'Welp... next time!', 'Who greased the lip?', 'Classic Falker.']
  };
  function crewReact(kind, dur, key, who) {
    var n = nowS(), a = LINES[key];
    crewMood = { kind: kind, t0: n, until: n + dur, line: a ? a[(Math.random() * a.length) | 0] : '', who: who || 0 };
  }
  /** debug / QA: ground props in [km0, km1] as {x, kind} for the wildlife sprites (bison / moose / bighorn). */
  Sc._wildlife = function (km0, km1) {
    var out = [], j0 = Math.floor(km0 * KM / PROP_SLOT), j1 = Math.ceil(km1 * KM / PROP_SLOT);
    for (var j = j0; j <= j1; j++) { var p = propAt(j); if (p && (p.spr === C.bison || p.spr === C.moose || p.spr === C.bighorn)) out.push({ x: p.x, kind: p.spr === C.bison ? 'bison' : p.spr === C.moose ? 'moose' : 'bighorn' }); }
    return out;
  };
  Sc.crewMood = function () { return crewMood.until > nowS() ? crewMood.kind : 'idle'; };   // (debug / tests)
  DL.events.on('launch', function () { crewReact('wave', 2.4, 'launch', 2); });
  DL.events.on('jump', function (e) {
    var q = e && e.quality;
    if (q === 'perfect') crewReact('cheer', 3.2, 'perfect', 0);
    else if (q === 'good' && e.tier === 'great') crewReact('cheer', 2.8, 'perfect', 0);
    else if (q === 'good' && e.tier !== 'weak') crewReact('clap', 2.4, 'good', 1);
    else crewReact('shrug', 2.4, 'early', 3);
  });
  DL.events.on('missedJump', function () { crewReact('facepalm', 3.4, 'missed', 1); });
  DL.events.on('state', function (e) { if (e && (e.to === 'title' || e.to === 'gauge')) crewMood.until = -99; });

  function crewEll(ctx, x, y, rx, ry) { ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, TAU); }
  // two-bone arm; a1 = shoulder angle from straight down (+ = outward), a2 = elbow bend. Returns the hand.
  function crewArm(ctx, sx, sy, side, a1, a2) {
    var ex = sx + side * Math.sin(a1) * 10.5, ey = sy + Math.cos(a1) * 10.5;
    var hx = ex + side * Math.sin(a1 + a2) * 10, hy = ey + Math.cos(a1 + a2) * 10;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.lineTo(hx, hy);
    ctx.strokeStyle = INK; ctx.lineWidth = 8.4; ctx.stroke();
    ctx.strokeStyle = '#33415e'; ctx.lineWidth = 5.6; ctx.stroke();
    crewEll(ctx, hx, hy, 3.7, 3.7); ctx.fillStyle = INK; ctx.fill();
    crewEll(ctx, hx, hy, 2.6, 2.6); ctx.fillStyle = '#e9c46a'; ctx.fill();
    return [hx, hy];
  }
  function drawWorker(ctx, w, pose, tt, look) {
    var ph = w.ph, hop = 0, tilt = 0, headDy = 0, shUp = 0, mouth = 'smile', eyes = 'open';
    var sw = Math.sin(tt * 1.3 + ph) * 0.04;
    var R = [0.14 + sw, -0.12], L = [0.14 - sw, -0.12];
    if (w.prop === 'clipboard') L = [0.4, -1.7];
    else if (w.prop === 'coffee') R = [0.35, -1.9];
    else if (w.prop === 'shovel') R = [0.55, -0.35];
    else if (w.prop === 'radio' && pose === 'idle' && Math.sin(tt * 0.6 + ph) > 0.6) { R = [2.35, 1.95]; tilt = 0.1; }
    switch (pose) {
      case 'wave': R = [2.5, 0.35 + Math.sin(tt * 11 + ph) * 0.45]; mouth = 'open'; break;
      case 'cheer':
        R = [2.72 + Math.sin(tt * 9 + ph) * 0.12, 0.15]; L = [2.72 + Math.sin(tt * 9 + ph + 1) * 0.12, 0.15];
        hop = Math.abs(Math.sin(tt * 7 + ph)) * 9; mouth = 'open'; eyes = 'happy'; break;
      case 'clap': var cl = (Math.sin(tt * 16 + ph) * 0.5 + 0.5) * 0.35; R = [0.55, -2.6 - cl]; L = [0.55, -2.6 - cl]; mouth = 'open'; eyes = 'happy'; break;
      case 'facepalm':
        if (w.prop === 'coffee') L = [2.35, 1.95]; else { R = [2.35, 1.95]; L = [0.95, -2.05]; }   // (keeps the mug off the face)
        tilt = w.prop === 'coffee' ? -0.2 : 0.2; headDy = 1.5; mouth = 'flat'; eyes = 'shut'; break;
      case 'shrug': R = [0.45, 1.35]; L = [0.45, 1.35]; shUp = 2.5; tilt = 0.12 + Math.sin(tt * 2 + ph) * 0.1; mouth = 'flat'; break;
    }
    // shadow on the roof snow
    crewEll(ctx, 0, 0, 13 - hop * 0.4, 3); ctx.fillStyle = 'rgba(30,40,70,0.22)'; ctx.fill();
    ctx.save();
    ctx.translate(0, -hop);
    // planted shovel (stays in the snow whatever the pose)
    if (w.prop === 'shovel') {
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(18, -6); ctx.lineTo(15, -42); ctx.strokeStyle = INK; ctx.lineWidth = 4.4; ctx.stroke();
      ctx.strokeStyle = '#c08a4a'; ctx.lineWidth = 2.4; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(11, -43); ctx.lineTo(19, -43); ctx.strokeStyle = INK; ctx.lineWidth = 4; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(12, -8); ctx.lineTo(24, -8); ctx.lineTo(23, hop + 1); ctx.lineTo(13, hop + 1); ctx.closePath();
      ctx.fillStyle = '#9aa7b8'; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 1.4; ctx.stroke();
    }
    // legs + boots
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-4.5, -25); ctx.lineTo(-5.5, -5); ctx.moveTo(4.5, -25); ctx.lineTo(5.5, -5);
    ctx.strokeStyle = INK; ctx.lineWidth = 9.4; ctx.stroke(); ctx.strokeStyle = '#2b3552'; ctx.lineWidth = 6.8; ctx.stroke();
    for (var sd = -1; sd <= 1; sd += 2) { crewEll(ctx, sd * 7, -2.6, 6, 3.6); ctx.fillStyle = INK; ctx.fill(); crewEll(ctx, sd * 7, -2.9, 4.7, 2.4); ctx.fillStyle = '#7a4f26'; ctx.fill(); }
    // torso: navy jacket under a hi-vis vest with reflective stripes
    var sy = -44 - shUp, top = sy - 3.5;
    rr(ctx, -11, top, 22, -22 - top, 6);
    ctx.fillStyle = '#33415e'; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.save(); rr(ctx, -11, top, 22, -22 - top, 6); ctx.clip();
    ctx.fillStyle = w.vest; ctx.fillRect(-12, top, 9.6, 30); ctx.fillRect(2.4, top, 9.6, 30);
    ctx.fillStyle = '#eef3f7'; ctx.fillRect(-12, -35, 9.6, 2.6); ctx.fillRect(2.4, -35, 9.6, 2.6); ctx.fillRect(-12, -29.5, 9.6, 2.6); ctx.fillRect(2.4, -29.5, 9.6, 2.6);
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(-11, top, 22, 3);
    ctx.restore();
    // head
    ctx.save();
    ctx.translate(0, sy - 11 + headDy); ctx.rotate(tilt);
    crewEll(ctx, 0, 0, 8, 8.6); ctx.fillStyle = w.skin; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.fillStyle = w.hair; ctx.fillRect(-7.8, -4, 2.4, 4.5); ctx.fillRect(5.4, -4, 2.4, 4.5);
    if (w.beard) { ctx.beginPath(); ctx.moveTo(-7.4, 1); ctx.quadraticCurveTo(-6, 9.5, 0, 9.4); ctx.quadraticCurveTo(6, 9.5, 7.4, 1); ctx.quadraticCurveTo(0, 5.5, -7.4, 1); ctx.fillStyle = w.hair; ctx.fill(); }
    var lx = clamp(look, -1, 1) * 1.5;
    ctx.fillStyle = INK; ctx.strokeStyle = INK; ctx.lineWidth = 1.2; ctx.lineCap = 'round';
    if (eyes === 'open') { crewEll(ctx, -2.8 + lx, -0.6, 1.2, 1.4); ctx.fill(); crewEll(ctx, 2.8 + lx, -0.6, 1.2, 1.4); ctx.fill(); }
    else if (eyes === 'happy') { ctx.beginPath(); ctx.arc(-2.8, 0.2, 1.6, Math.PI * 1.1, Math.PI * 1.9); ctx.moveTo(4.4, 0.2); ctx.arc(2.8, 0.2, 1.6, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke(); }
    else { ctx.beginPath(); ctx.moveTo(-4.2, 0); ctx.lineTo(-1.6, 0.4); ctx.moveTo(1.6, 0.4); ctx.lineTo(4.2, 0); ctx.stroke(); }
    if (mouth === 'open') { crewEll(ctx, lx * 0.5, 4.2, 2.2, 1.9); ctx.fillStyle = '#5a1e24'; ctx.fill(); }
    else if (mouth === 'flat') { ctx.beginPath(); ctx.moveTo(-2.2, 4.6); ctx.lineTo(2.2, 4.2); ctx.stroke(); }
    else { ctx.beginPath(); ctx.arc(lx * 0.5, 2.6, 2.6, 0.35, Math.PI - 0.35); ctx.stroke(); }
    crewEll(ctx, -4.6, 2.6, 1.6, 1); crewEll(ctx, 4.6, 2.6, 1.6, 1); ctx.fillStyle = 'rgba(255,110,110,0.3)'; ctx.fill();
    // hard hat with a little F badge
    if (!w.hat2) w.hat2 = DL.Dogs && DL.Dogs.shade ? DL.Dogs.shade(w.hat, -0.18) : w.hat;
    ctx.beginPath(); ctx.moveTo(-9.6, -3); ctx.bezierCurveTo(-9.8, -14, 9.8, -14, 9.6, -3); ctx.closePath();
    ctx.fillStyle = w.hat; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.fillRect(-1.3, -11.6, 2.6, 8.4);
    crewEll(ctx, 0, -3, 12.6, 2.5); ctx.fillStyle = w.hat2; ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.arc(-3.5, -8, 3.2, Math.PI * 1.05, Math.PI * 1.45); ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.lineWidth = 1.3; ctx.stroke();
    ctx.fillStyle = '#c1121f'; ctx.font = '900 5px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('F', 4.4, -6.6);
    ctx.restore();
    // arms (after the head so a facepalm lands on the face)
    var hR = crewArm(ctx, 8.5, sy, 1, R[0], R[1]);
    var hL = crewArm(ctx, -8.5, sy, -1, L[0], L[1]);
    if (w.prop === 'clipboard') {
      ctx.save(); ctx.translate(hL[0] - 1, hL[1] - 2); ctx.rotate(pose === 'cheer' ? 0.5 : -0.15);
      rr(ctx, -6, -8, 12, 15, 1.5); ctx.fillStyle = '#9b6a3c'; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.fillStyle = '#ffffff'; ctx.fillRect(-4.5, -5.5, 9, 11);
      ctx.fillStyle = '#9aa7b8'; ctx.fillRect(-2.5, -9.5, 5, 3);
      ctx.fillStyle = 'rgba(40,50,70,0.6)'; for (var li = 0; li < 4; li++) ctx.fillRect(-3.5, -3.5 + li * 2.4, li === 3 ? 4 : 7, 0.9);
      ctx.restore();
    } else if (w.prop === 'coffee') {
      var mx = hR[0], my = hR[1] - 3;
      rr(ctx, mx - 3.2, my - 4, 6.4, 7.5, 1.4); ctx.fillStyle = '#ffffff'; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.fillStyle = '#c1121f'; ctx.fillRect(mx - 3.2, my - 1, 6.4, 2);
      ctx.beginPath(); ctx.arc(mx + 4, my, 2, -1.3, 1.3); ctx.stroke();
      if (pose === 'idle') {
        ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1.2;
        for (var st = 0; st < 2; st++) {
          var sp = (tt * 0.8 + st * 0.5) % 1;
          ctx.globalAlpha = 1 - sp;
          ctx.beginPath(); ctx.moveTo(mx - 1 + st * 2, my - 5 - sp * 10); ctx.quadraticCurveTo(mx + 2 + st * 2, my - 8 - sp * 10, mx - 1 + st * 2, my - 11 - sp * 10); ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
    } else if (w.prop === 'radio') {
      rr(ctx, hR[0] - 2.4, hR[1] - 5, 4.8, 8, 1); ctx.fillStyle = '#2a2f3a'; ctx.fill(); ctx.strokeStyle = INK; ctx.lineWidth = 1; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(hR[0] + 1, hR[1] - 5); ctx.lineTo(hR[0] + 1.5, hR[1] - 10); ctx.stroke();
      ctx.fillStyle = (tt * 2 | 0) % 2 ? '#ff4d4d' : '#5a1e24'; ctx.fillRect(hR[0] - 1.2, hR[1] - 3.6, 2, 1.4);
    }
    ctx.restore();
  }
  function drawCrew(ctx, v) {
    var roof = DL.Ramp.factory.roofY, z = v.z;
    var gy = v.sy(roof + 8);
    if (v.sx(CREW_X1) < -40 || v.sx(CREW_X0) > v.w + 40 || gy < -10 || gy - 90 * z > v.h) return;
    var tt = v.t, n = nowS(), active = crewMood.until > n, st = v.state;
    var px = v.player ? v.player.x : 0;
    for (var i = 0; i < CREW.length; i++) {
      var w = CREW[i], pose = 'idle';
      if (active && n > crewMood.t0 + Math.abs(i - crewMood.who) * 0.08) pose = crewMood.kind;
      else if (st === 'title' || st === 'select') { var cyc = tt % 5; if (((tt / 5) | 0) % CREW.length === i && cyc < 1.8) pose = 'wave'; }
      ctx.save();
      ctx.translate(v.sx(w.x), gy);
      ctx.scale(z * w.s, z * w.s);
      drawWorker(ctx, w, pose, tt, (px - w.x) / 260);
      ctx.restore();
    }
    // speech bubble over whoever reacts first
    if (active && crewMood.line) {
      var age = n - crewMood.t0, left = crewMood.until - n;
      var a = clamp(Math.min((age - 0.12) / 0.15, left / 0.35), 0, 1);
      if (a > 0.01) {
        var wk = CREW[crewMood.who] || CREW[0];
        var fs = clamp(14 * Math.sqrt(z / 0.7), 11, 17);
        ctx.save();
        ctx.font = '900 ' + fs.toFixed(1) + 'px system-ui, "Segoe UI", sans-serif';
        var tw = ctx.measureText(crewMood.line).width, bw = tw + fs * 1.3, bh = fs * 1.75;
        var hx = v.sx(wk.x), hy = gy - 82 * z * wk.s;
        var pop = U.easeOutBack(clamp((age - 0.12) / 0.25, 0, 1));
        var bx = clamp(hx - bw * 0.3, 8, v.w - bw - 8), by = hy - bh - 10 - (1 - pop) * 6;
        ctx.globalAlpha = a;
        ctx.fillStyle = '#ffffff'; ctx.strokeStyle = INK; ctx.lineWidth = 2;
        rr(ctx, bx, by, bw, bh, bh * 0.45); ctx.fill(); ctx.stroke();
        var tx = clamp(hx, bx + 12, bx + bw - 12);
        ctx.beginPath(); ctx.moveTo(tx - 6, by + bh - 1); ctx.lineTo(hx, hy - 2); ctx.lineTo(tx + 6, by + bh - 1); ctx.closePath(); ctx.fill();
        ctx.beginPath(); ctx.moveTo(tx - 6, by + bh); ctx.lineTo(hx, hy - 2); ctx.lineTo(tx + 6, by + bh); ctx.stroke();
        ctx.fillStyle = crewMood.kind === 'facepalm' || crewMood.kind === 'shrug' ? '#c1121f' : '#1d2230';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(crewMood.line, bx + bw / 2, by + bh / 2 + 0.5);
        ctx.restore();
      }
    }
  }

  // lit FALKBUILT rooftop sign on a steel frame, standing on the roof under the in-run (local coords = (worldX, -worldY))
  var RSIGN = { cx: -1060, w: 560, y0: 92, y1: 222 };   // y relative to the roof
  function drawRoofSign(x, roof, name) {
    var R = RSIGN, l = R.cx - R.w / 2, r = R.cx + R.w / 2, bot = -(roof + R.y0), top = -(roof + R.y1);
    // legs + diagonal bracing down to the roof
    x.strokeStyle = '#2b3342'; x.lineWidth = 10; x.lineCap = 'butt';
    x.beginPath();
    [l + 40, R.cx, r - 40].forEach(function (lx) { x.moveTo(lx, -roof - 2); x.lineTo(lx, bot); });
    x.stroke();
    x.strokeStyle = '#4b566a'; x.lineWidth = 4;
    x.beginPath();
    x.moveTo(l + 40, -roof - 2); x.lineTo(R.cx, bot); x.moveTo(R.cx, -roof - 2); x.lineTo(l + 40, bot);
    x.moveTo(R.cx, -roof - 2); x.lineTo(r - 40, bot); x.moveTo(r - 40, -roof - 2); x.lineTo(R.cx, bot);
    x.stroke();
    // catwalk under the letters
    x.fillStyle = '#20262f'; x.fillRect(l - 14, bot - 4, R.w + 28, 12);
    x.strokeStyle = '#8796ad'; x.lineWidth = 2;
    x.beginPath(); for (var k = l - 10; k <= r + 10; k += 20) { x.moveTo(k, bot - 4); x.lineTo(k, bot - 22); } x.moveTo(l - 12, bot - 22); x.lineTo(r + 12, bot - 22); x.stroke();
    // backing panel
    x.fillStyle = '#151a23'; rr(x, l, top, R.w, bot - top - 8, 12); x.fill();
    x.strokeStyle = '#55627a'; x.lineWidth = 4; rr(x, l, top, R.w, bot - top - 8, 12); x.stroke();
    // channel letters, fitted to the panel, with a baked glow
    var fs = 96;
    x.font = '900 ' + fs + 'px system-ui, "Segoe UI", Arial, sans-serif';
    var tw = x.measureText(name).width;
    if (tw > R.w - 70) { fs = Math.floor(fs * (R.w - 70) / tw); x.font = '900 ' + fs + 'px system-ui, "Segoe UI", Arial, sans-serif'; }
    x.textAlign = 'center'; x.textBaseline = 'middle';
    var ty = (top + bot - 8) / 2 + 4;
    x.save(); x.shadowColor = 'rgba(255,214,120,0.95)'; x.shadowBlur = 30;
    x.fillStyle = '#fff6dc'; x.fillText(name, R.cx, ty); x.fillText(name, R.cx, ty);
    x.restore();
    x.fillStyle = '#ffffff'; x.fillText(name, R.cx, ty);
    // snow cap on the panel
    x.fillStyle = '#ffffff';
    x.beginPath(); x.moveTo(l - 4, top + 4);
    for (k = l - 4; k < r + 4; k += 40) x.quadraticCurveTo(k + 20, top - 12 - ((k * 7) & 5), k + 40, top + 2);
    x.lineTo(r + 4, top + 6); x.lineTo(l - 4, top + 6); x.fill();
  }
  function starPath(x, n, r1, r2) {
    x.beginPath();
    for (var i = 0; i < n * 2; i++) { var rr2 = i % 2 ? r2 : r1, a = -Math.PI / 2 + i * Math.PI / n; x.lineTo(Math.cos(a) * rr2, Math.sin(a) * rr2); }
    x.closePath();
  }

  Sc.drawFactory = function (ctx, v) {
    if (!ready) Sc.init();
    var R = DL.Ramp, F = R.factory;
    if (v.right < FX0 || v.left > FX1 || v.bottom > FY1) return;
    var z = v.z;
    if (C.factoryTiles) {
      // visible tiles only, at sub-pixel positions. Not snapped to device pixels: per-tile snapping made the factory
      // tick (0.5-1.7 px jumps, each tile on its own frame) against the slow title-camera drift while the lights /
      // ground glided. Neighbouring tiles share the exact same float edge and Chrome draws axis-aligned drawImage
      // without edge AA, so there are no seams (measured); the 1 px bleed covers bilinear sampling.
      var TL = C.factoryTiles, dx = v.sx(FX0), dy = v.sy(FY1);
      for (var ti = 0; ti < TL.length; ti++) {
        var tl = TL[ti];
        var X0 = dx + tl.x * z, X1 = dx + tl.x1 * z, Y0 = dy + tl.y * z, Y1 = dy + tl.y1 * z;
        if (X1 < 0 || X0 > v.w || Y1 < 0 || Y0 > v.h) continue;
        ctx.drawImage(tl.c, 1, 1, tl.px, tl.py, X0, Y0, X1 - X0, Y1 - Y0);
      }
    }
    var t = v.t;
    // Canada flag on the start hut
    var fpx = R.start.x - 150 - 50 - 37, fpy = R.start.y - 20 + 4 + 270;
    drawFlag(ctx, v, fpx, fpy, t);
    // twinkling Christmas lights along the parapet
    var roof = F.roofY;
    ctx.save();
    var bulbR = Math.max(1.6, 6 * z), bulbD = bulbR * 2, dc = ctx.isGL ? dot().canvas : null;
    for (var lx = F.x0, i = 0; lx < F.x1; lx += 44, i++) {
      var seg = (lx - F.x0) % 176 / 176, sag = Math.sin(seg * Math.PI) * 14;
      var ph = Math.sin(t * 2.6 + i * 1.3);
      var col = BULBS[(i + ((t * 1.5) | 0)) % 5];
      var X = v.sx(lx), Y = v.sy(roof - 22 - sag);
      if (X < -10 || X > v.w + 10) continue;
      ctx.globalAlpha = 0.55 + 0.45 * ph;
      if (dc) { ctx.glTint = col; ctx.drawImage(dc, X - bulbR, Y - bulbR, bulbD, bulbD); }
      else { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(X, Y, bulbR, 0, TAU); ctx.fill(); }
    }
    // lights along the ramp guard rail
    var P = R.pts, rBulb = bulbR * 0.8, rBulbD = rBulb * 2;
    for (var k = 4, n = 0; k < P.length; k += 7, n++) {
      var p = P[k], nx = -Math.sin(p.angle), ny = Math.cos(p.angle);
      var X2 = v.sx(p.x + nx * 56), Y2 = v.sy(p.y + ny * 56);
      if (X2 < -10 || X2 > v.w + 10 || Y2 < -10 || Y2 > v.h + 10) continue;
      ctx.globalAlpha = 0.6 + 0.4 * Math.sin(t * 3 + n * 0.9);
      var col2 = BULBS[(n + ((t * 2) | 0)) % 5];
      if (dc) { ctx.glTint = col2; ctx.drawImage(dc, X2 - rBulb, Y2 - rBulb, rBulbD, rBulbD); }
      else { ctx.fillStyle = col2; ctx.beginPath(); ctx.arc(X2, Y2, rBulb, 0, TAU); ctx.fill(); }
    }
    if (dc) ctx.glTint = null;
    ctx.globalAlpha = 1;
    // glow of the lit windows and lights (cheap additive halo)
    ctx.globalCompositeOperation = 'lighter';
    var gx = v.sx(-930), gy = v.sy(262), gr = 520 * z;
    var gg = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
    gg.addColorStop(0, 'rgba(120,170,255,0.16)'); gg.addColorStop(1, 'rgba(120,170,255,0)');
    ctx.fillStyle = gg; ctx.fillRect(gx - gr, gy - gr, gr * 2, gr * 2);
    // rooftop FALKBUILT sign: warm pulsing halo + chasing marquee bulbs round the panel
    var RS = RSIGN, rsl = RS.cx - RS.w / 2, rsr = RS.cx + RS.w / 2, rsb = roof + RS.y0 + 8, rst = roof + RS.y1;
    var rgx = v.sx(RS.cx), rgy = v.sy((rsb + rst) / 2), rgr = 380 * z;
    if (rgx > -rgr && rgx < v.w + rgr && rgy > -rgr && rgy < v.h + rgr) {
      var rg = ctx.createRadialGradient(rgx, rgy, 20 * z, rgx, rgy, rgr);
      var pu = 0.85 + 0.15 * Math.sin(t * 2.2);
      rg.addColorStop(0, 'rgba(255,200,110,0.30)'); rg.addColorStop(0.45, 'rgba(255,170,80,0.10)'); rg.addColorStop(1, 'rgba(255,150,60,0)');
      ctx.globalAlpha = pu;
      ctx.fillStyle = rg; ctx.fillRect(rgx - rgr, rgy - rgr, rgr * 2, rgr * 2);
      ctx.globalCompositeOperation = 'source-over';
      var mb = Math.max(1.4, 5 * z), mbD = mb * 2, q;
      var per = C.marqueePer;
      if (!per) {
        per = C.marqueePer = [];
        for (q = rsl + 10; q <= rsr - 10; q += 28) per.push(q, rst + 6);
        for (q = rst - 22; q >= rsb + 14; q -= 28) per.push(rsr + 6, q);
        for (q = rsr - 10; q >= rsl + 10; q -= 28) per.push(q, rsb - 6);
        for (q = rsb + 14; q <= rst - 22; q += 28) per.push(rsl - 6, q);
      }
      var chase = (t * 9) | 0;
      for (q = 0; q < per.length; q += 2) {
        var on = ((q >> 1) + chase) % 3 === 0, mcol = on ? '#fff3c4' : '#ffb347';
        ctx.globalAlpha = on ? 1 : 0.45;
        var mx = v.sx(per[q]), my = v.sy(per[q + 1]);
        if (dc) { ctx.glTint = mcol; ctx.drawImage(dc, mx - mb, my - mb, mbD, mbD); }
        else { ctx.fillStyle = mcol; ctx.beginPath(); ctx.arc(mx, my, mb, 0, TAU); ctx.fill(); }
      }
      if (dc) ctx.glTint = null;
      ctx.globalAlpha = 1;
    }
    ctx.globalCompositeOperation = 'source-over';
    // steam from the roof vent
    var vx = v.sx(F.x0 + 393), vy = v.sy(roof + 118);
    for (var s = 0; s < 4; s++) {
      var ph2 = (t * 0.35 + s / 4) % 1;
      ctx.globalAlpha = 0.45 * (1 - ph2);
      ctx.fillStyle = '#f4f7fb';
      ctx.beginPath(); ctx.arc(vx + ph2 * 120 * z + Math.sin(t + s) * 8 * z, vy - ph2 * 220 * z, (16 + ph2 * 50) * z, 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = 1;
    // tree star twinkle
    var stx = v.sx(F.x0 + 470), sty = v.sy(roof + 204);
    var tw = 0.5 + 0.5 * Math.sin(t * 4);
    var sgl = ctx.createRadialGradient(stx, sty, 0, stx, sty, 40 * z);
    sgl.addColorStop(0, 'rgba(255,230,120,1)'); sgl.addColorStop(1, 'rgba(255,230,120,0)');
    ctx.globalAlpha = 0.5 + tw * 0.4;
    ctx.fillStyle = sgl; ctx.fillRect(stx - 40 * z, sty - 40 * z, 80 * z, 80 * z);
    ctx.restore();
    drawCrew(ctx, v);
  };

  function drawFlag(ctx, v, x, y, t) {
    var z = v.z, W = 120, H = 60, n = 12;
    ctx.save();
    ctx.translate(v.sx(x), v.sy(y)); ctx.scale(z, z);
    function wave(u) { return Math.sin(t * 6 - u * 5) * 6 * u; }
    function col(u0, u1, c) {
      ctx.fillStyle = c; ctx.beginPath();
      for (var i = 0; i <= n; i++) { var u = lerp(u0, u1, i / n); ctx.lineTo(u * W, wave(u)); }
      for (i = n; i >= 0; i--) { u = lerp(u0, u1, i / n); ctx.lineTo(u * W, H + wave(u)); }
      ctx.closePath(); ctx.fill();
    }
    col(0, 0.25, '#d52b1e'); col(0.25, 0.75, '#ffffff'); col(0.75, 1, '#d52b1e');
    ctx.save(); ctx.translate(W * 0.5, H * 0.5 + wave(0.5)); ctx.scale(0.95, 0.95); mapleLeaf(ctx, '#d52b1e'); ctx.restore();
    // shading folds
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    for (var f = 0; f < 3; f++) { var u = 0.2 + f * 0.3 + ((t * 0.95) % 0.3); ctx.fillRect(u * W, wave(u), 6, H); }
    ctx.restore();
  }

  /* ================================================================ FOREGROUND */
  var flakes = [];
  (function () {
    for (var i = 0; i < 110; i++) {
      var d = i < 70 ? 0 : i < 100 ? 1 : 2;
      flakes.push({ x: Math.random(), y: Math.random(), d: d, s: [1.2, 2.4, 4.5][d] * (0.7 + Math.random() * 0.6), sp: [0.35, 0.7, 1.2][d] * (0.8 + Math.random() * 0.4), ph: Math.random() * TAU });
    }
  })();
  Sc.drawForeground = function (ctx, v) {
    var alt = Math.max(0, v.y), sp = SKY.sp;
    // clouds in front of the dog when flying through the deck
    drawWorldClouds(ctx, v, true);
    // snowfall: only below the cloud deck
    var snow = 1 - ss(CFG.CLOUD_Y * 0.7, CFG.CLOUD_Y * 1.05, alt);
    if (snow > 0.02) {
      var W = v.w + 40, H = v.h + 40, gpu = DL.Render.gpu, D = gpu ? dot().canvas : null;
      for (var d = 0; d < 3; d++) {
        var fa = d === 2 ? 0.35 * snow : (d ? 0.85 : 0.7) * snow;
        if (gpu) ctx.globalAlpha = fa; else { ctx.fillStyle = 'rgba(255,255,255,' + fa + ')'; ctx.beginPath(); }
        for (var i = 0; i < flakes.length; i++) {
          var f = flakes[i];
          if (f.d !== d) continue;
          var par = [0.12, 0.35, 0.8][d];
          var x = ((f.x * W - v.x * v.z * par + Math.sin(v.t * 0.9 + f.ph) * 14) % W + W) % W - 20;
          var y = ((f.y * H + v.t * 46 * f.sp + v.y * v.z * par) % H + H) % H - 20;
          if (gpu) ctx.drawImage(D, x - f.s, y - f.s, f.s * 2, f.s * 2);
          else { ctx.moveTo(x + f.s, y); ctx.arc(x, y, f.s, 0, TAU); }
        }
        if (!gpu) ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    // vignette
    // built once at full strength; the altitude-dependent strength is applied as globalAlpha (no rebuilds)
    var va = lerp(0.22, 0.4, sp);
    var vig = function (x, w, h) {
      var g = x.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.42, w / 2, h / 2, Math.max(w, h) * 0.78);
      g.addColorStop(0, 'rgba(6,10,30,0)'); g.addColorStop(1, 'rgba(6,10,30,1)');
      x.fillStyle = g; x.fillRect(0, 0, w, h);
    };
    ctx.globalAlpha = va;
    unrotated(ctx, v, function () { screenImage(ctx, v, 'vignette', 0, 1, vig, 0); });
    ctx.globalAlpha = 1;
  };
})();
