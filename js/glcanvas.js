/* =====================================================================
 * glcanvas.js
 * DL.GLCanvas: the part of the CanvasRenderingContext2D API the game draws with, rendered by WebGL.
 *
 * Why: on phones Chrome rasterizes a 2D canvas on one CPU thread of its GPU process (Skia), and that thread
 * is the frame-rate limit (draw-call and path bound, not pixel bound; PERF.md). Here the same drawing code
 * runs unchanged, but the context turns every call into triangles in one vertex buffer, and the GPU gets a
 * handful of draws per frame instead of hundreds of raster ops.
 *
 *  - paths (lines, curves, arcs, ellipses, rects) are flattened on the CPU in device space and filled by
 *    triangulation (convex: a fan; otherwise earcut, js/vendor/earcut.js, with holes found by nesting)
 *  - strokes are expanded into triangles (butt / round / square caps, miter / round / bevel joins, dashes)
 *  - colours, linear and radial gradients (stops baked into rows of a ramp texture) and images (every
 *    canvas / image is a texture, re-uploaded when it was drawn into since: see markDirty) all go through
 *    one shader, so consecutive draws batch until the blend mode or the texture slots change
 *  - clip() uses the stencil buffer; text is drawn from a glyph atlas (no kerning)
 *  - not drawn: shadows, filter. Known differences from a 2D canvas: overlapping subpaths of one
 *    translucent fill blend twice; radial gradients use the end circle's centre for both circles
 * Use: c = new DL.GLCanvas(canvasEl); per frame c.begin(); ...draw like a 2D context...; c.end().
 * ===================================================================== */
(function () {
  'use strict';
  var DL = (window.DL = window.DL || {});
  var TAU = Math.PI * 2;
  var TOL = 0.75;                     // curve flattening tolerance, device px (~0.3-0.38 CSS px on phones)
  var MAXV = 32768, MAXI = 98304;     // batch size (vertices, indices)
  var FL = 9;                         // floats per vertex: x y u w col mode row r0 r1
  var RAMP_W = 256, RAMP_H = 256;     // gradient ramp texture: one gradient per row

  /* ------------------------------------------------------------ colours */
  var CC = new Map(), pctx = null;
  function cl01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function chan(v) { return v.charAt(v.length - 1) === '%' ? parseFloat(v) * 2.55 : parseFloat(v); }
  function hx(h, i, n) { return n === 1 ? parseInt(h.charAt(i) + h.charAt(i), 16) : parseInt(h.substr(i, 2), 16); }
  var RGBA_RE = /^rgba?\(\s*([-\d.e]+%?)[\s,]+([-\d.e]+%?)[\s,]+([-\d.e]+%?)(?:[\s,\/]+([-\d.e]+%?))?\s*\)$/i;
  function parseRaw(s, depth) {
    s = String(s).trim();
    var m;
    if (s.charAt(0) === '#') {
      var h = s.slice(1), n = h.length;
      if (n === 3 || n === 4) return [hx(h, 0, 1) / 255, hx(h, 1, 1) / 255, hx(h, 2, 1) / 255, n === 4 ? hx(h, 3, 1) / 255 : 1];
      if (n === 6 || n === 8) return [hx(h, 0, 2) / 255, hx(h, 2, 2) / 255, hx(h, 4, 2) / 255, n === 8 ? hx(h, 6, 2) / 255 : 1];
    }
    if ((m = RGBA_RE.exec(s))) {
      var a = m[4] == null ? 1 : m[4].charAt(m[4].length - 1) === '%' ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      return [cl01(chan(m[1]) / 255), cl01(chan(m[2]) / 255), cl01(chan(m[3]) / 255), cl01(a)];
    }
    if (s === 'transparent') return [0, 0, 0, 0];
    // names, hsl(), ...: a 2D context normalizes them to #rrggbb / rgba()
    if (!pctx) pctx = document.createElement('canvas').getContext('2d');
    pctx.fillStyle = '#000'; pctx.fillStyle = s;
    var n2 = pctx.fillStyle;
    return n2 === s || depth ? [0, 0, 0, 1] : parseRaw(n2, 1);
  }
  function parseColor(s) {
    var c = CC.get(s);
    if (!c) { if (CC.size > 4000) CC.clear(); c = parseRaw(s, 0); CC.set(s, c); }
    return c;
  }
  // premultiplied rgba -> one little-endian uint32 (the vertex colour attribute is 4 normalized bytes)
  function pack(r, g, b, a) {
    return (((a * 255 + 0.5) | 0) << 24 | ((b * 255 + 0.5) | 0) << 16 | ((g * 255 + 0.5) | 0) << 8 | ((r * 255 + 0.5) | 0)) >>> 0;
  }

  /* ------------------------------------------------------------ gradients */
  function Grad(kind, a) { this.kind = kind; this.a = a; this.s = []; this.key = null; }
  Grad.prototype.addColorStop = function (o, c) { this.s.push(cl01(+o), String(c)); this.key = null; };

  /* ------------------------------------------------------------ dirty tracking for source canvases */
  // a canvas used as an image is uploaded once and re-uploaded only after something drew into it: every
  // drawing method of the 2D context marks its canvas (installed once, when the first GLCanvas is made)
  var marked = false;
  function markDirty() {
    if (marked) return; marked = true;
    var P = window.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype;
    if (!P) return;
    ['fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect', 'drawImage', 'fillText', 'strokeText', 'putImageData', 'reset'].forEach(function (n) {
      var f = P[n];
      if (typeof f !== 'function') return;
      P[n] = function () { this.canvas.__gld = 1; return f.apply(this, arguments); };
    });
    // resizing clears a canvas
    var d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width'), e = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'height');
    if (d && d.set) Object.defineProperty(HTMLCanvasElement.prototype, 'width', { get: d.get, set: function (v) { this.__gld = 1; d.set.call(this, v); }, configurable: true, enumerable: d.enumerable });
    if (e && e.set) Object.defineProperty(HTMLCanvasElement.prototype, 'height', { get: e.get, set: function (v) { this.__gld = 1; e.set.call(this, v); }, configurable: true, enumerable: e.enumerable });
    // Offscreen 2D canvases (sprites, baked banner letters) are drawn on the CPU: with WebGL drawing the frame
    // they only exist to be uploaded as textures. Chrome on Android would otherwise raster each one on the GPU
    // in its own pass, give it a GPU buffer and copy that into the texture: ~100 of them at the first takeoff
    // (glyphs, banner letters) kept the GPU process busy for ~120 ms, a visible freeze. On-page canvases and
    // explicit context options are left alone.
    var gc = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, opts) {
      if (type === '2d' && !this.isConnected && !(opts && 'willReadFrequently' in opts)) {
        var o = { willReadFrequently: true };
        if (opts) for (var k in opts) o[k] = opts[k];
        opts = o;
      }
      return gc.call(this, type, opts);
    };
  }

  /* ------------------------------------------------------------ recordable Path2D */
  // the game builds some shapes as Path2D objects; a native Path2D can't be read back, so (once a GLCanvas
  // exists) Path2D is replaced by a subclass that also records its commands, still usable by 2D contexts
  var OP_ARGS = [2, 2, 4, 6, 6, 8, 5, 4, 0, 5];   // moveTo lineTo quad bezier arc ellipse arcTo rect close roundRect
  var RecPath = null;
  function installPath2D() {
    var NP = window.Path2D;
    if (!NP || RecPath) return;
    RecPath = function (src) {
      var p = Reflect.construct(NP, src == null ? [] : [src], new.target || RecPath);
      p._c = src && src._c ? src._c.slice() : [];
      if (typeof src === 'string') p._svg = true;
      return p;
    };
    RecPath.prototype = Object.create(NP.prototype);
    RecPath.prototype.constructor = RecPath;
    Object.setPrototypeOf(RecPath, NP);
    function rec(name, op) {
      var f = NP.prototype[name];
      if (typeof f !== 'function') return;
      RecPath.prototype[name] = function () {
        var c = this._c, n = OP_ARGS[op];
        c.push(op);
        for (var i = 0; i < n; i++) {
          var a = arguments[i];
          c.push(op === 9 && i === 4 ? radius0(a) : typeof a === 'boolean' ? (a ? 1 : 0) : +a || 0);
        }
        return f.apply(this, arguments);
      };
    }
    rec('moveTo', 0); rec('lineTo', 1); rec('quadraticCurveTo', 2); rec('bezierCurveTo', 3); rec('arc', 4);
    rec('ellipse', 5); rec('arcTo', 6); rec('rect', 7); rec('closePath', 8); rec('roundRect', 9);
    var addPath = NP.prototype.addPath;
    RecPath.prototype.addPath = function (p) { if (p && p._c) Array.prototype.push.apply(this._c, p._c); return addPath.apply(this, arguments); };
    window.Path2D = RecPath;
  }
  function radius0(r) {
    if (typeof r === 'number') return r;
    if (r && r.length) { var a = r[0]; return typeof a === 'number' ? a : a && a.x != null ? +a.x : 0; }
    if (r && r.x != null) return +r.x;
    return 0;
  }

  /* ------------------------------------------------------------ path builder (device space) */
  function PathB() { this.sp = []; this.n = 0; this.cur = null; this.ux = 0; this.uy = 0; this.sx = 0; this.sy = 0; }
  PathB.prototype.reset = function () { this.n = 0; this.cur = null; };
  PathB.prototype._new = function () {
    var s = this.sp[this.n] || (this.sp[this.n] = { p: [], closed: false });
    this.n++; s.p.length = 0; s.closed = false; this.cur = s;
    return s;
  };
  PathB.prototype.moveTo = function (m, x, y) {
    var s = this._new();
    s.p.push(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
    this.ux = this.sx = x; this.uy = this.sy = y;
  };
  PathB.prototype._ensure = function (m) {
    // after closePath the next segment starts a new subpath at the closed subpath's start
    if (this.cur && this.cur.closed) this.moveTo(m, this.sx, this.sy);
  };
  PathB.prototype.lineTo = function (m, x, y) {
    if (!this.cur) return this.moveTo(m, x, y);
    this._ensure(m);
    this.cur.p.push(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
    this.ux = x; this.uy = y;
  };
  PathB.prototype.quadTo = function (m, cx, cy, x, y) {
    if (!this.cur) this.moveTo(m, cx, cy);
    this._ensure(m);
    var p = this.cur.p, x0 = p[p.length - 2], y0 = p[p.length - 1];
    var x1 = m[0] * cx + m[2] * cy + m[4], y1 = m[1] * cx + m[3] * cy + m[5];
    var x2 = m[0] * x + m[2] * y + m[4], y2 = m[1] * x + m[3] * y + m[5];
    var dd = Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2);
    var n = Math.max(1, Math.min(100, Math.ceil(Math.sqrt(dd / (4 * TOL)))));
    for (var i = 1; i <= n; i++) {
      var t = i / n, mt = 1 - t;
      p.push(mt * mt * x0 + 2 * mt * t * x1 + t * t * x2, mt * mt * y0 + 2 * mt * t * y1 + t * t * y2);
    }
    this.ux = x; this.uy = y;
  };
  PathB.prototype.bezierTo = function (m, c1x, c1y, c2x, c2y, x, y) {
    if (!this.cur) this.moveTo(m, c1x, c1y);
    this._ensure(m);
    var p = this.cur.p, x0 = p[p.length - 2], y0 = p[p.length - 1];
    var x1 = m[0] * c1x + m[2] * c1y + m[4], y1 = m[1] * c1x + m[3] * c1y + m[5];
    var x2 = m[0] * c2x + m[2] * c2y + m[4], y2 = m[1] * c2x + m[3] * c2y + m[5];
    var x3 = m[0] * x + m[2] * y + m[4], y3 = m[1] * x + m[3] * y + m[5];
    var dd = Math.max(Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3));
    var n = Math.max(1, Math.min(100, Math.ceil(Math.sqrt(0.75 * dd / TOL))));
    for (var i = 1; i <= n; i++) {
      var t = i / n, mt = 1 - t, a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
      p.push(a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3);
    }
    this.ux = x; this.uy = y;
  };
  function sweepOf(a0, a1, ccw) {
    var s = a1 - a0;
    if (!ccw) { if (s >= TAU) return TAU; s %= TAU; if (s < 0) s += TAU; }
    else { if (-s >= TAU) return -TAU; s %= TAU; if (s > 0) s -= TAU; }
    return s;
  }
  function segsFor(sweep, rdev) {
    var da = rdev > TOL ? 2 * Math.acos(1 - TOL / rdev) : Math.PI / 2;
    return Math.max(1, Math.min(256, Math.ceil(Math.abs(sweep) / da)));
  }
  function mscale(m) { return Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3])); }
  PathB.prototype.ellipse = function (m, cx, cy, rx, ry, rot, a0, a1, ccw) {
    rx = Math.abs(rx); ry = Math.abs(ry);
    var sw = sweepOf(a0, a1, ccw), n = segsFor(sw, Math.max(rx, ry) * mscale(m));
    var cr = Math.cos(rot), sr = Math.sin(rot), c = Math.cos(a0), s = Math.sin(a0), dc = Math.cos(sw / n), ds = Math.sin(sw / n);
    for (var i = 0; i <= n; i++) {
      if (i) { var c2 = c * dc - s * ds; s = s * dc + c * ds; c = c2; }
      var ex = rx * c, ey = ry * s;
      var x = cx + ex * cr - ey * sr, y = cy + ex * sr + ey * cr;
      if (i === 0) { if (this.cur) this.lineTo(m, x, y); else this.moveTo(m, x, y); }   // a line from the current point
      else { this.cur.p.push(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]); this.ux = x; this.uy = y; }
    }
  };
  PathB.prototype.arc = function (m, cx, cy, r, a0, a1, ccw) { this.ellipse(m, cx, cy, r, r, 0, a0, a1, ccw); };
  PathB.prototype.arcTo = function (m, x1, y1, x2, y2, r) {
    if (!this.cur) this.moveTo(m, x1, y1);
    this._ensure(m);
    var x0 = this.ux, y0 = this.uy;
    var d0x = x0 - x1, d0y = y0 - y1, d1x = x2 - x1, d1y = y2 - y1, l0 = Math.hypot(d0x, d0y), l1 = Math.hypot(d1x, d1y);
    var cr = d0x * d1y - d0y * d1x;
    if (r <= 0 || l0 < 1e-9 || l1 < 1e-9 || Math.abs(cr) < 1e-9 * l0 * l1) return this.lineTo(m, x1, y1);
    d0x /= l0; d0y /= l0; d1x /= l1; d1y /= l1;
    var ang = Math.acos(Math.max(-1, Math.min(1, d0x * d1x + d0y * d1y))), dist = r / Math.tan(ang / 2);
    var bx = d0x + d1x, by = d0y + d1y, bl = Math.hypot(bx, by), h = r / Math.sin(ang / 2);
    var cx = x1 + bx / bl * h, cy = y1 + by / bl * h;
    var t0x = x1 + d0x * dist, t0y = y1 + d0y * dist, t1x = x1 + d1x * dist, t1y = y1 + d1y * dist;
    var turn = (x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1);
    this.arc(m, cx, cy, r, Math.atan2(t0y - cy, t0x - cx), Math.atan2(t1y - cy, t1x - cx), turn < 0);
  };
  PathB.prototype.rect = function (m, x, y, w, h) {
    this.moveTo(m, x, y); this.lineTo(m, x + w, y); this.lineTo(m, x + w, y + h); this.lineTo(m, x, y + h); this.close();
  };
  PathB.prototype.roundRect = function (m, x, y, w, h, r) {
    r = Math.max(0, Math.min(Math.abs(radius0(r)), Math.abs(w) / 2, Math.abs(h) / 2));
    if (!r) return this.rect(m, x, y, w, h);
    var H = Math.PI / 2;
    this.moveTo(m, x + r, y);
    this.arc(m, x + w - r, y + r, r, -H, 0, false);
    this.arc(m, x + w - r, y + h - r, r, 0, H, false);
    this.arc(m, x + r, y + h - r, r, H, Math.PI, false);
    this.arc(m, x + r, y + r, r, Math.PI, Math.PI + H, false);
    this.close();
  };
  PathB.prototype.close = function () { if (this.cur) { this.cur.closed = true; this.ux = this.sx; this.uy = this.sy; } };
  PathB.prototype.replay = function (m, c) {
    for (var i = 0; i < c.length;) {
      var op = c[i++];
      switch (op) {
        case 0: this.moveTo(m, c[i], c[i + 1]); break;
        case 1: this.lineTo(m, c[i], c[i + 1]); break;
        case 2: this.quadTo(m, c[i], c[i + 1], c[i + 2], c[i + 3]); break;
        case 3: this.bezierTo(m, c[i], c[i + 1], c[i + 2], c[i + 3], c[i + 4], c[i + 5]); break;
        case 4: this.arc(m, c[i], c[i + 1], c[i + 2], c[i + 3], c[i + 4], !!c[i + 5]); break;
        case 5: this.ellipse(m, c[i], c[i + 1], c[i + 2], c[i + 3], c[i + 4], c[i + 5], c[i + 6], !!c[i + 7]); break;
        case 6: this.arcTo(m, c[i], c[i + 1], c[i + 2], c[i + 3], c[i + 4]); break;
        case 7: this.rect(m, c[i], c[i + 1], c[i + 2], c[i + 3]); break;
        case 8: this.close(); break;
        case 9: this.roundRect(m, c[i], c[i + 1], c[i + 2], c[i + 3], c[i + 4]); break;
      }
      i += OP_ARGS[op];
    }
  };

  /* ------------------------------------------------------------ geometry helpers */
  function area(p) {
    var a = 0, n = p.length;
    for (var i = 0, j = n - 2; i < n; j = i, i += 2) a += (p[j] - p[i]) * (p[j + 1] + p[i + 1]);
    return a / 2;
  }
  function convex(p) {
    var n = p.length / 2, sign = 0;
    if (n < 4) return true;
    for (var i = 0; i < n; i++) {
      var a = i * 2, b = ((i + 1) % n) * 2, c = ((i + 2) % n) * 2;
      var cr = (p[b] - p[a]) * (p[c + 1] - p[b + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[b]);
      if (cr > 1e-9) { if (sign < 0) return false; sign = 1; }
      else if (cr < -1e-9) { if (sign > 0) return false; sign = -1; }
    }
    return true;
  }
  function inside(p, x, y) {
    var c = false, n = p.length;
    for (var i = 0, j = n - 2; i < n; j = i, i += 2) {
      var yi = p[i + 1], yj = p[j + 1];
      if ((yi > y) !== (yj > y) && x < (p[j] - p[i]) * (y - yi) / (yj - yi) + p[i]) c = !c;
    }
    return c;
  }
  function bbox(p) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (var i = 0; i < p.length; i += 2) {
      var x = p[i], y = p[i + 1];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    return [x0, y0, x1, y1];
  }

  /* ------------------------------------------------------------ shaders */
  var VS = [
    'attribute vec2 a_p; attribute vec2 a_t; attribute vec4 a_c; attribute vec4 a_e;',
    'uniform vec2 u_res;',
    'varying vec2 v_t; varying vec4 v_c; varying vec4 v_e;',
    'void main() { v_t = a_t; v_c = a_c; v_e = a_e;',
    '  gl_Position = vec4(a_p.x / u_res.x * 2.0 - 1.0, 1.0 - a_p.y / u_res.y * 2.0, 0.0, 1.0); }'
  ].join('\n');
  function fragSrc(slots) {
    var s = ['#ifdef GL_FRAGMENT_PRECISION_HIGH', 'precision highp float;', '#else', 'precision mediump float;', '#endif',
      'uniform sampler2D u_ramp;'];
    for (var i = 1; i <= slots; i++) s.push('uniform sampler2D u_s' + i + ';');
    s.push('varying vec2 v_t; varying vec4 v_c; varying vec4 v_e;',
      'void main() {',
      '  float m = v_e.x; vec4 c; bool sil = m > 999.5;',
      '  if (sil) m -= 1000.0;',
      '  if (m < 0.5) c = vec4(1.0);',
      '  else if (m > 99.5) {',
      '    float t = m > 100.5 ? (length(v_t) - v_e.z) / (v_e.w - v_e.z) : v_t.x;',
      '    c = texture2D(u_ramp, vec2(clamp(t, 0.0, 1.0) * ' + ((RAMP_W - 1) / RAMP_W).toFixed(6) + ' + ' + (0.5 / RAMP_W).toFixed(6) + ', v_e.y));',
      '  }');
    for (i = 1; i <= slots; i++) s.push('  else if (m < ' + (i + 0.5) + ') c = texture2D(u_s' + i + ', v_t);');
    s.push('  else c = vec4(1.0, 0.0, 1.0, 1.0);', '  if (sil) c = vec4(c.a);', '  gl_FragColor = c * v_c;', '}');
    return s.join('\n');
  }
  function compile(gl, type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('GLCanvas shader: ' + gl.getShaderInfoLog(sh));
    return sh;
  }

  // premultiplied-alpha blend factors per globalCompositeOperation
  var BLEND = {
    'source-over': ['ONE', 'ONE_MINUS_SRC_ALPHA'],
    'lighter': ['ONE', 'ONE'],
    'destination-out': ['ZERO', 'ONE_MINUS_SRC_ALPHA'],
    'source-atop': ['DST_ALPHA', 'ONE_MINUS_SRC_ALPHA'],
    'source-in': ['DST_ALPHA', 'ZERO'],
    'destination-over': ['ONE_MINUS_DST_ALPHA', 'ONE'],
    'screen': ['ONE', 'ONE_MINUS_SRC_COLOR'],
    'multiply': ['DST_COLOR', 'ONE_MINUS_SRC_ALPHA'],
    'copy': ['ONE', 'ZERO']
  };

  /* ------------------------------------------------------------ the context */
  var STATE_KEYS = ['globalAlpha', 'globalCompositeOperation', 'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin',
    'miterLimit', 'font', 'textAlign', 'textBaseline', 'lineDashOffset', 'shadowBlur', 'shadowColor', 'shadowOffsetX',
    'shadowOffsetY', 'filter', 'imageSmoothingEnabled', 'imageSmoothingQuality', 'direction', 'letterSpacing', 'glTint'];

  var EMPTY_DASH = [];

  function GLCanvas(canvas, opts) {
    opts = opts || {};
    this.canvas = canvas;
    markDirty();
    installPath2D();
    this.lost = false;
    this.gen = 0;
    this.stats = { draws: 0, verts: 0, uploads: 0, flushes: 0 };
    this._sDraws = 0; this._sVerts = 0; this._sUploads = 0;
    var self = this;
    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); self.lost = true; }, false);
    canvas.addEventListener('webglcontextrestored', function () { self._init(); self.lost = false; }, false);
    this._attrs = { alpha: false, antialias: opts.antialias !== false, stencil: true, depth: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' };
    this._init();
    // vertex / index storage
    var ab = new ArrayBuffer(MAXV * FL * 4);
    this.F = new Float32Array(ab); this.U = new Uint32Array(ab);
    this.I = new Uint16Array(MAXI);
    this.nv = 0; this.ni = 0;
    // temp mesh (device-space xy + indices) built by fill / stroke / clip
    this._tv = new Float64Array(8192); this._tvn = 0;
    this._ti = new Uint32Array(16384); this._tin = 0;
    this._pb = new PathB(); this._tpb = new PathB();
    this._P = new Float64Array(6);
    this.m = new Float64Array([1, 0, 0, 1, 0, 0]);
    this._stack = []; this._sn = 0;
    this._clips = []; this._fbs = [];
    this._polys = []; this._dq = []; this._sdx = []; this._sdy = []; this._gs = [];
    this._mctx = document.createElement('canvas').getContext('2d');
    this._reset();
  }
  DL.GLCanvas = GLCanvas;
  GLCanvas.setTolerance = function (t) { TOL = t; };   // curve flattening, device px (A/B tests)
  GLCanvas.Grad = Grad;
  var G = GLCanvas.prototype;

  G._init = function () {
    var gl = this.gl = this.canvas.getContext('webgl2', this._attrs) || this.canvas.getContext('webgl', this._attrs);
    if (!gl) throw new Error('GLCanvas: no WebGL');
    this.gen++;
    this.gl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    this.samples = this.gl2 ? Math.min(4, gl.getParameter(gl.MAX_SAMPLES) || 0) : 0;
    var units = Math.min(16, gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS));
    this.slots = units - 1;                       // unit 0 holds the gradient ramp
    var pr = gl.createProgram();
    gl.attachShader(pr, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(pr, compile(gl, gl.FRAGMENT_SHADER, fragSrc(this.slots)));
    gl.bindAttribLocation(pr, 0, 'a_p'); gl.bindAttribLocation(pr, 1, 'a_t'); gl.bindAttribLocation(pr, 2, 'a_c'); gl.bindAttribLocation(pr, 3, 'a_e');
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error('GLCanvas link: ' + gl.getProgramInfoLog(pr));
    gl.useProgram(pr);
    this.prog = pr;
    this.uRes = gl.getUniformLocation(pr, 'u_res');
    gl.uniform1i(gl.getUniformLocation(pr, 'u_ramp'), 0);
    for (var i = 1; i <= this.slots; i++) gl.uniform1i(gl.getUniformLocation(pr, 'u_s' + i), i);
    this.vbo = gl.createBuffer(); this.ibo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    var st = FL * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, st, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, st, 8);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, st, 16);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, st, 20);
    gl.enable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    // gradient ramp texture
    this.ramp = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.ramp);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, RAMP_W, RAMP_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    texParams(gl);
    this.rampMap = new Map(); this.rampKey = new Array(RAMP_H); this.rampUse = new Int32Array(RAMP_H).fill(-1); this.rampBatch = new Int32Array(RAMP_H).fill(-1);
    this.rampRow = new Uint8Array(RAMP_W * 4);
    this.texList = []; this.texMap = new WeakMap();
    this.slotTex = []; this.nSlots = 0;
    this._boundTex = new Array(this.slots + 1).fill(null);
    this.batch = 1; this.frame = 0;
    this._bb = 'source-over'; this._glBlend = null;
    this._clips = [];
  };
  function texParams(gl) {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  G._reset = function () {
    var m = this.m; m[0] = 1; m[1] = 0; m[2] = 0; m[3] = 1; m[4] = 0; m[5] = 0;
    this.globalAlpha = 1; this.globalCompositeOperation = 'source-over';
    this.fillStyle = '#000000'; this.strokeStyle = '#000000';
    this.lineWidth = 1; this.lineCap = 'butt'; this.lineJoin = 'miter'; this.miterLimit = 10;
    this.font = '10px sans-serif'; this.textAlign = 'start'; this.textBaseline = 'alphabetic';
    this.lineDashOffset = 0; this._dash = EMPTY_DASH;
    this.shadowBlur = 0; this.shadowColor = 'rgba(0,0,0,0)'; this.shadowOffsetX = 0; this.shadowOffsetY = 0;
    this.filter = 'none'; this.imageSmoothingEnabled = true; this.imageSmoothingQuality = 'low';
    this.direction = 'inherit'; this.letterSpacing = '0px';
    this.glTint = null;   // GL only: a colour -> drawImage draws the image's alpha in that colour (a silhouette)
    this._sn = 0;
    this._pb.reset();
  };

  /* ---------------- frame */
  G.resize = function () { /* the canvas element's size is the drawing buffer; read per frame */ };
  G.begin = function () {
    var gl = this.gl;
    this.frame++;
    this._reset();
    this._clips.length = 0;
    this._fbs.length = 0;
    this._bindTarget(null);
    gl.disable(gl.STENCIL_TEST);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 1); gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    this._sDraws = 0; this._sVerts = 0; this._sUploads = 0;
  };
  G.end = function () {
    while (this._fbs && this._fbs.length) this.popTarget();
    this.flush();
    var s = this.stats; s.draws = this._sDraws; s.verts = this._sVerts; s.uploads = this._sUploads;
    if (this.frame % 300 === 0) this._sweep();
  };
  // free textures of images not drawn for ~10 s (canvases that were replaced or are no longer used); a source
  // flagged __glKeep (a cache that is drawn now and then, e.g. FX banner letters) keeps its texture until release()
  G._sweep = function () {
    var gl = this.gl, L = this.texList, keep = [];
    for (var i = 0; i < L.length; i++) {
      var e = L[i];
      if (!e.tex) continue;
      if (!e.keep && this.frame - e.used > 600) { gl.deleteTexture(e.tex); e.tex = null; } else keep.push(e);
    }
    this.texList = keep;
  };
  // free the texture of an image source now (its owner dropped it)
  G.release = function (src) {
    var e = this.texMap.get(src);
    if (!e || !e.tex) return;
    if (e.batch === this.batch) this.flush();
    if (e.gen === this.gen) this.gl.deleteTexture(e.tex);
    e.tex = null; this.texMap.delete(src);
  };

  /* ---------------- batching */
  G.flush = function () {
    if (!this.ni) { this.nv = 0; this.nSlots = 0; this.batch++; return; }
    var gl = this.gl, bt = this._boundTex;
    for (var k = 0; k < this.nSlots; k++) {
      var tx = this.slotTex[k];
      if (bt[1 + k] !== tx) { gl.activeTexture(gl.TEXTURE1 + k); gl.bindTexture(gl.TEXTURE_2D, tx); bt[1 + k] = tx; }
    }
    if (this._glBlend !== this._bb) {
      var b = BLEND[this._bb] || BLEND['source-over'];
      gl.blendFunc(gl[b[0]], gl[b[1]]);
      this._glBlend = this._bb;
    }
    // fresh storage per flush (orphaning): rewriting one preallocated buffer stalls on the phone (51 vs 60 fps)
    gl.bufferData(gl.ARRAY_BUFFER, this.F.subarray(0, this.nv * FL), gl.STREAM_DRAW);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.I.subarray(0, this.ni), gl.STREAM_DRAW);
    gl.drawElements(gl.TRIANGLES, this.ni, gl.UNSIGNED_SHORT, 0);
    this._sDraws++; this._sVerts += this.nv;
    this.nv = 0; this.ni = 0; this.nSlots = 0; this.batch++;
  };
  // room for nv vertices / ni indices in the current batch, with the current blend mode
  G._room = function (nv, ni) {
    var b = this.globalCompositeOperation;
    if (this.ni && b !== this._bb) this.flush();
    this._bb = b;
    if (this.nv + nv > MAXV || this.ni + ni > MAXI) this.flush();
    return nv <= MAXV && ni <= MAXI;
  };
  // the texture of an image source, uploaded if new or drawn into since, bound to a slot of this batch
  G._tex = function (src) {
    if (src.__glTarget || src.__glTex) {
      var te = src.e;
      te.used = this.frame;
      if (te.batch !== this.batch) {
        if (this.nSlots >= this.slots) this.flush();
        te.slot = 1 + this.nSlots; this.slotTex[this.nSlots++] = te.tex; te.batch = this.batch;
      }
      return te;
    }
    var e = this._texEntry(src);
    if (!e) return null;
    e.used = this.frame;
    if (e.batch !== this.batch) {
      if (this.nSlots >= this.slots) this.flush();
      e.slot = 1 + this.nSlots; this.slotTex[this.nSlots++] = e.tex; e.batch = this.batch;
    }
    return e;
  };
  // upload an image source's texture now, without drawing it (DL.Warm: first-use work done in idle time);
  // keep: the source is a permanent cache (a sprite), so its texture is not swept while it waits to be drawn
  G.preload = function (src, keep) {
    if (!src || src.__glTarget || src.__glTex || this.lost || !src.width || !src.height) return;
    if (keep) src.__glKeep = true;
    var e = this._texEntry(src);
    if (e) { e.used = this.frame; if (keep) e.keep = true; }
  };
  // the texture entry of an image source, created / (re)uploaded when new or drawn into since
  G._texEntry = function (src) {
    var gl = this.gl, e = this.texMap.get(src), up = false;
    if (!e || !e.tex || e.gen !== this.gen) {
      e = { tex: gl.createTexture(), gen: this.gen, batch: -1, slot: 0, used: 0, keep: !!src.__glKeep };
      this.texMap.set(src, e); this.texList.push(e);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, e.tex); this._boundTex[1] = e.tex; texParams(gl);
      up = true;
    } else if (src.__gld) {
      if (e.batch === this.batch) this.flush();
      up = true;
    }
    if (up) {
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, e.tex); this._boundTex[1] = e.tex;
      try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src); } catch (err) { return null; }
      src.__gld = 0; this._sUploads++;   // (unit 1 is rebound to its batch texture at flush)
    }
    return e;
  };
  // ramp row of a gradient (built and uploaded on first use; least recently used row is replaced)
  G._rampRow = function (g) {
    var key = g.key || (g.key = g.s.join('|'));
    var r = this.rampMap.get(key);
    if (r == null) {
      var U = this.rampUse, best = 0;
      for (var i = 1; i < RAMP_H; i++) if (U[i] < U[best]) best = i;
      r = best;
      if (this.rampBatch[r] === this.batch) this.flush();
      if (this.rampKey[r] != null) this.rampMap.delete(this.rampKey[r]);
      this.rampKey[r] = key; this.rampMap.set(key, r);
      this._buildRamp(g.s);
      var gl = this.gl;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.ramp);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r, RAMP_W, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.rampRow);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    }
    this.rampUse[r] = this.frame; this.rampBatch[r] = this.batch;
    return r;
  };
  G._buildRamp = function (s) {
    var n = s.length / 2, st = [];
    for (var i = 0; i < n; i++) st.push({ o: s[i * 2], c: parseColor(s[i * 2 + 1]), i: i });
    if (n > 1) st.sort(function (a, b) { return a.o - b.o || a.i - b.i; });
    var out = this.rampRow, k = 0;
    for (var x = 0; x < RAMP_W; x++) {
      var t = x / (RAMP_W - 1), r, g, b, a;
      if (!n) { r = g = b = a = 0; }
      else if (t <= st[0].o) { var c0 = st[0].c; r = c0[0]; g = c0[1]; b = c0[2]; a = c0[3]; }
      else if (t >= st[n - 1].o) { var cn = st[n - 1].c; r = cn[0]; g = cn[1]; b = cn[2]; a = cn[3]; }
      else {
        while (k < n - 2 && st[k + 1].o < t) k++;
        var A = st[k], B = st[k + 1], f = B.o > A.o ? (t - A.o) / (B.o - A.o) : 1;
        var ca = A.c, cb = B.c;
        r = ca[0] + (cb[0] - ca[0]) * f; g = ca[1] + (cb[1] - ca[1]) * f;
        b = ca[2] + (cb[2] - ca[2]) * f; a = ca[3] + (cb[3] - ca[3]) * f;
      }
      var o = x * 4, a255 = a * 255;
      out[o] = r * a255 + 0.5; out[o + 1] = g * a255 + 0.5; out[o + 2] = b * a255 + 0.5; out[o + 3] = a255 + 0.5;
    }
  };
  // set up the paint for the next vertices: _pm mode, _pc colour, _prow / _pr0 / _pr1 / _P gradient mapping
  G._paint = function (style, amul) {
    var ga = this.globalAlpha * amul;
    if (!(ga > 0)) return false;
    if (typeof style === 'string') {
      var c = parseColor(style), a = c[3] * ga;
      if (a <= 0) return false;
      this._pm = 0; this._pc = pack(c[0] * a, c[1] * a, c[2] * a, a);
      this._prow = 0; this._pr0 = 0; this._pr1 = 1;
      return true;
    }
    if (style instanceof Grad) {
      var m = this.m, det = m[0] * m[3] - m[1] * m[2];
      if (!det) return false;
      var ia = m[3] / det, ib = -m[1] / det, ic = -m[2] / det, id = m[0] / det, ie = (m[2] * m[5] - m[3] * m[4]) / det, iff = (m[1] * m[4] - m[0] * m[5]) / det;
      var A = style.a, P = this._P;
      if (style.kind === 100) {
        var dx = A[2] - A[0], dy = A[3] - A[1], L2 = dx * dx + dy * dy;
        if (!L2) return false;
        P[0] = (dx * ia + dy * ib) / L2; P[1] = (dx * ic + dy * id) / L2; P[2] = (dx * ie + dy * iff - A[0] * dx - A[1] * dy) / L2;
        P[3] = 0; P[4] = 0; P[5] = 0;
        this._pr0 = 0; this._pr1 = 1;
      } else {
        P[0] = ia; P[1] = ic; P[2] = ie - A[3]; P[3] = ib; P[4] = id; P[5] = iff - A[4];
        this._pr0 = A[2]; this._pr1 = A[5] === A[2] ? A[2] + 1e-6 : A[5];
      }
      this._pm = style.kind;
      this._prow = (this._rampRow(style) + 0.5) / RAMP_H;
      this._pc = pack(ga, ga, ga, ga);
      return true;
    }
    return false; // patterns: not supported
  };
  // write the temp mesh (this._tv / _ti) with the current paint
  G._emit = function (style, amul) {
    var nv = this._tvn, ni = this._tin;
    if (!ni || !this._room(nv, ni)) return;
    if (!this._paint(style, amul)) return;
    var F = this.F, U = this.U, I = this.I, tv = this._tv, ti = this._ti, base = this.nv, o = base * FL;
    var pm = this._pm, pc = this._pc, pr = this._prow, r0 = this._pr0, r1 = this._pr1, P = this._P, grad = pm >= 100;
    for (var i = 0; i < nv; i++) {
      var x = tv[i * 2], y = tv[i * 2 + 1];
      F[o] = x; F[o + 1] = y;
      if (grad) { F[o + 2] = P[0] * x + P[1] * y + P[2]; F[o + 3] = P[3] * x + P[4] * y + P[5]; } else { F[o + 2] = 0; F[o + 3] = 0; }
      U[o + 4] = pc; F[o + 5] = pm; F[o + 6] = pr; F[o + 7] = r0; F[o + 8] = r1;
      o += FL;
    }
    var ii = this.ni;
    for (i = 0; i < ni; i++) I[ii + i] = base + ti[i];
    this.nv += nv; this.ni += ni;
  };

  /* ---------------- temp mesh */
  G._mreset = function () { this._tvn = 0; this._tin = 0; };
  G._v = function (x, y) {
    var n = this._tvn;
    if ((n + 1) * 2 > this._tv.length) { var t = new Float64Array(this._tv.length * 2); t.set(this._tv); this._tv = t; }
    this._tv[n * 2] = x; this._tv[n * 2 + 1] = y; this._tvn = n + 1;
    return n;
  };
  G._t = function (a, b, c) {
    var n = this._tin;
    if (n + 3 > this._ti.length) { var t = new Uint32Array(this._ti.length * 2); t.set(this._ti); this._ti = t; }
    this._ti[n] = a; this._ti[n + 1] = b; this._ti[n + 2] = c; this._tin = n + 3;
  };

  /* ---------------- fills: triangulate the subpaths of a path builder into the temp mesh */
  G._tessFill = function (pb, rule) {
    this._mreset();
    var polys = this._polys;
    polys.length = 0;
    for (var k = 0; k < pb.n; k++) { var p = pb.sp[k].p; if (p.length >= 6) polys.push(p); }
    if (!polys.length) return;
    if (polys.length === 1) return this._tessPoly(polys[0], null);
    // nesting: a subpath inside a bigger one is a hole of it (even-odd, or nonzero with opposite winding)
    var info = polys.map(function (p) { var a = area(p); return { p: p, a: a, abs: Math.abs(a), bb: bbox(p), holes: null, hole: false }; });
    info.sort(function (a, b) { return b.abs - a.abs; });
    for (var i = 1; i < info.length; i++) {
      var q = info[i], par = null;
      for (var j = 0; j < i; j++) {
        var o = info[j];
        if (o.hole) continue;
        if (q.bb[0] < o.bb[0] || q.bb[1] < o.bb[1] || q.bb[2] > o.bb[2] || q.bb[3] > o.bb[3]) continue;
        if (inside(o.p, q.p[0], q.p[1])) par = o;
      }
      if (par && (rule === 'evenodd' || (q.a > 0) !== (par.a > 0))) { q.hole = true; (par.holes || (par.holes = [])).push(q.p); }
    }
    for (i = 0; i < info.length; i++) if (!info[i].hole) this._tessPoly(info[i].p, info[i].holes);
  };
  G._tessPoly = function (p, holes) {
    var base = this._tvn, i;
    if (!holes && convex(p)) {
      var n = p.length / 2;
      for (i = 0; i < n; i++) this._v(p[i * 2], p[i * 2 + 1]);
      for (i = 1; i < n - 1; i++) this._t(base, base + i, base + i + 1);
      return;
    }
    var data = p, hi = null;
    if (holes) {
      data = p.slice(); hi = [];
      for (i = 0; i < holes.length; i++) { hi.push(data.length / 2); Array.prototype.push.apply(data, holes[i]); }
    }
    var tri = DL.earcut(data, hi, 2);
    for (i = 0; i < data.length; i += 2) this._v(data[i], data[i + 1]);
    for (i = 0; i < tri.length; i += 3) this._t(base + tri[i], base + tri[i + 1], base + tri[i + 2]);
  };

  /* ---------------- strokes: expand the subpaths into triangles in the temp mesh */
  G._tessStroke = function (pb, hw) {
    this._mreset();
    var dash = this._dash, sc = mscale(this.m);
    for (var k = 0; k < pb.n; k++) {
      var s = pb.sp[k], q = dedupe(s.p, s.closed, this._dq);
      if (q.length < 4) {
        // a zero-length segment still shows its cap
        if (s.p.length >= 4 && this.lineCap !== 'butt') this._dot(s.p[0], s.p[1], hw, this.lineCap === 'square');
        continue;
      }
      if (dash.length) {
        var parts = dashSplit(q, s.closed, dash, this.lineDashOffset, sc);
        for (var j = 0; j < parts.length; j++) if (parts[j].length >= 4) this._strokePoly(parts[j], false, hw);
      } else this._strokePoly(q, s.closed, hw);
    }
  };
  function dedupe(p, closed, q) {
    q.length = 0;
    if (p.length < 2) return q;
    var lx = p[0], ly = p[1];
    q.push(lx, ly);
    for (var i = 2; i < p.length; i += 2) {
      var x = p[i], y = p[i + 1];
      if (Math.abs(x - lx) > 1e-4 || Math.abs(y - ly) > 1e-4) { q.push(x, y); lx = x; ly = y; }
    }
    if (closed && q.length >= 4 && Math.abs(q[0] - lx) < 1e-4 && Math.abs(q[1] - ly) < 1e-4) q.length -= 2;
    return q;
  }
  function dashSplit(q, closed, dash, off, sc) {
    var pat = dash.length % 2 ? dash.concat(dash) : dash, total = 0, i;
    for (i = 0; i < pat.length; i++) total += pat[i] * sc;
    if (!(total > 0)) return [q];
    var pts = closed ? q.concat([q[0], q[1]]) : q, out = [], cur = null;
    var pos = ((off * sc) % total + total) % total, di = 0;
    while (pos >= pat[di] * sc) { pos -= pat[di] * sc; di = (di + 1) % pat.length; }
    var left = pat[di] * sc - pos, on = di % 2 === 0;
    if (on) cur = [pts[0], pts[1]];
    for (i = 2; i < pts.length; i += 2) {
      var x0 = pts[i - 2], y0 = pts[i - 1], x1 = pts[i], y1 = pts[i + 1], L = Math.hypot(x1 - x0, y1 - y0), t = 0;
      while (L - t > left) {
        t += left;
        var x = x0 + (x1 - x0) * t / L, y = y0 + (y1 - y0) * t / L;
        if (on) { cur.push(x, y); out.push(cur); cur = null; } else cur = [x, y];
        on = !on; di = (di + 1) % pat.length; left = pat[di] * sc;
      }
      left -= L - t;
      if (on) cur.push(x1, y1);
    }
    if (on && cur && cur.length >= 4) out.push(cur);
    return out;
  }
  G._dot = function (x, y, hw, square) {
    if (square) { var a = this._v(x - hw, y - hw), b = this._v(x + hw, y - hw), c = this._v(x + hw, y + hw), d = this._v(x - hw, y + hw); this._t(a, b, c); this._t(a, c, d); return; }
    var n = segsFor(TAU, hw), base = this._v(x, y);
    for (var i = 0; i <= n; i++) this._v(x + Math.cos(TAU * i / n) * hw, y + Math.sin(TAU * i / n) * hw);
    for (i = 0; i < n; i++) this._t(base, base + 1 + i, base + 2 + i);
  };
  // round join: arc around (cx, cy) from A to B (the short way), the radius vector rotated step by step
  G._fan = function (cx, cy, ax, ay, bx, by, hw) {
    var ux = ax - cx, uy = ay - cy, vx = bx - cx, vy = by - cy;
    var d = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy), n = segsFor(d, hw);
    var cs = Math.cos(d / n), sn = Math.sin(d / n), c = this._v(cx, cy), prev = this._v(ax, ay);
    for (var i = 1; i <= n; i++) {
      var rx = ux * cs - uy * sn; uy = ux * sn + uy * cs; ux = rx;
      var cur = i === n ? this._v(bx, by) : this._v(cx + ux, cy + uy);
      this._t(c, prev, cur); prev = cur;
    }
  };
  G._strokePoly = function (q, closed, hw) {
    var n = q.length / 2, segs = closed ? n : n - 1, i;
    var join = this.lineJoin, cap = this.lineCap, ml = this.miterLimit;
    var rj = hw > TOL ? Math.cos(2 * Math.acos(1 - TOL / hw)) : -1;   // round joins flatter than this: a bevel
    var dx = this._sdx, dy = this._sdy;
    for (i = 0; i < segs; i++) {
      var a = i * 2, b = ((i + 1) % n) * 2, ex = q[b] - q[a], ey = q[b + 1] - q[a + 1], L = Math.hypot(ex, ey);
      dx[i] = ex / L; dy[i] = ey / L;
    }
    // segment bodies (square caps lengthen the first / last one)
    for (i = 0; i < segs; i++) {
      var ia = i * 2, ib = ((i + 1) % n) * 2, nx = -dy[i] * hw, ny = dx[i] * hw;
      var x0 = q[ia], y0 = q[ia + 1], x1 = q[ib], y1 = q[ib + 1];
      if (!closed && cap === 'square') {
        if (i === 0) { x0 -= dx[i] * hw; y0 -= dy[i] * hw; }
        if (i === segs - 1) { x1 += dx[i] * hw; y1 += dy[i] * hw; }
      }
      var v0 = this._v(x0 + nx, y0 + ny), v1 = this._v(x0 - nx, y0 - ny), v2 = this._v(x1 + nx, y1 + ny), v3 = this._v(x1 - nx, y1 - ny);
      this._t(v0, v1, v2); this._t(v1, v3, v2);
    }
    // joins
    var j0 = closed ? 0 : 1, j1 = closed ? n : n - 1;
    for (i = j0; i < j1; i++) {
      var sp = (i - 1 + segs) % segs, sn = i % segs;
      var d0x = dx[sp], d0y = dy[sp], d1x = dx[sn], d1y = dy[sn];
      var cr = d0x * d1y - d0y * d1x, dt = d0x * d1x + d0y * d1y;
      if (Math.abs(cr) < 1e-6 && dt > 0) continue;
      var px = q[i * 2], py = q[i * 2 + 1], side = cr > 0 ? -1 : 1;
      var ax = px - d0y * hw * side, ay = py + d0x * hw * side, bx = px - d1y * hw * side, by = py + d1x * hw * side;
      if (join === 'round' && dt < rj) { this._fan(px, py, ax, ay, bx, by, hw); continue; }
      var c = this._v(px, py), va = this._v(ax, ay), vb = this._v(bx, by);
      if (join === 'miter' && dt > -0.999) {   // (round joins within tolerance fall through to the bevel)
        var cosH = Math.sqrt((1 + dt) / 2);
        if (1 / cosH <= ml) {
          var mx = (ax + bx) / 2 - px, my = (ay + by) / 2 - py, mlen = Math.hypot(mx, my);
          if (mlen > 1e-9) {
            var k = hw / cosH / mlen, vm = this._v(px + mx * k, py + my * k);
            this._t(c, va, vm); this._t(c, vm, vb);
            continue;
          }
        }
      }
      this._t(c, va, vb);
    }
    // round caps
    if (!closed && cap === 'round') {
      var sx = q[0], sy = q[1], ex2 = q[(n - 1) * 2], ey2 = q[(n - 1) * 2 + 1], h0x = -dy[0] * hw, h0y = dx[0] * hw, h1x = -dy[segs - 1] * hw, h1y = dx[segs - 1] * hw;
      this._capRound(sx, sy, h0x, h0y, -dx[0], -dy[0], hw);
      this._capRound(ex2, ey2, -h1x, -h1y, dx[segs - 1], dy[segs - 1], hw);
    }
  };
  // half disc at (x, y) from +n round through the direction (ox, oy) to -n
  G._capRound = function (x, y, nx, ny, ox, oy, hw) {
    var sweep = nx * oy - ny * ox > 0 ? Math.PI : -Math.PI, n = segsFor(sweep, hw);
    var cs = Math.cos(sweep / n), sn = Math.sin(sweep / n), c = this._v(x, y), prev = this._v(x + nx, y + ny);
    for (var i = 1; i <= n; i++) {
      var rx = nx * cs - ny * sn; ny = nx * sn + ny * cs; nx = rx;
      var cur = this._v(x + nx, y + ny);
      this._t(c, prev, cur); prev = cur;
    }
  };

  /* ---------------- Canvas 2D API: state */
  G.save = function () {
    var s = this._stack[this._sn] || (this._stack[this._sn] = { m: new Float64Array(6) });
    s.m.set(this.m);
    for (var i = 0; i < STATE_KEYS.length; i++) s[STATE_KEYS[i]] = this[STATE_KEYS[i]];
    s.dash = this._dash; s.clipN = this._clips.length;
    this._sn++;
  };
  G.restore = function () {
    if (!this._sn) return;
    var s = this._stack[--this._sn];
    this.m.set(s.m);
    for (var i = 0; i < STATE_KEYS.length; i++) this[STATE_KEYS[i]] = s[STATE_KEYS[i]];
    this._dash = s.dash;
    if (this._clips.length > s.clipN) this._popClips(s.clipN);
  };
  G.reset = function () { this._reset(); if (this._clips.length) this._popClips(0); };
  G.setTransform = function (a, b, c, d, e, f) {
    if (a && typeof a === 'object') { var o = a; a = o.a; b = o.b; c = o.c; d = o.d; e = o.e; f = o.f; }
    else if (a === undefined) { a = 1; b = 0; c = 0; d = 1; e = 0; f = 0; }
    var m = this.m; m[0] = a; m[1] = b; m[2] = c; m[3] = d; m[4] = e; m[5] = f;
  };
  G.resetTransform = function () { this.setTransform(1, 0, 0, 1, 0, 0); };
  G.getTransform = function () { var m = this.m; return new DOMMatrix([m[0], m[1], m[2], m[3], m[4], m[5]]); };
  G.copyTransform = function (out) { var m = this.m; out.a = m[0]; out.b = m[1]; out.c = m[2]; out.d = m[3]; out.e = m[4]; out.f = m[5]; return out; };
  G.transform = function (a, b, c, d, e, f) {
    var m = this.m, m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3];
    m[0] = m0 * a + m2 * b; m[1] = m1 * a + m3 * b;
    m[2] = m0 * c + m2 * d; m[3] = m1 * c + m3 * d;
    m[4] += m0 * e + m2 * f; m[5] += m1 * e + m3 * f;
  };
  G.translate = function (x, y) { var m = this.m; m[4] += m[0] * x + m[2] * y; m[5] += m[1] * x + m[3] * y; };
  G.scale = function (x, y) { var m = this.m; m[0] *= x; m[1] *= x; m[2] *= y; m[3] *= y; };
  G.rotate = function (a) { var c = Math.cos(a), s = Math.sin(a); this.transform(c, s, -s, c, 0, 0); };
  G.setLineDash = function (d) { this._dash = d && d.length ? d.filter(function (x) { return isFinite(x) && x >= 0; }).map(Number) : EMPTY_DASH; };
  G.getLineDash = function () { return this._dash.slice(); };
  G.createLinearGradient = function (x0, y0, x1, y1) { return new Grad(100, [x0, y0, x1, y1]); };
  G.createRadialGradient = function (x0, y0, r0, x1, y1, r1) { return new Grad(101, [x0, y0, r0, x1, y1, r1]); };
  G.createPattern = function () { return null; };
  G.isPointInPath = function () { return false; };

  /* ---------------- paths */
  G.beginPath = function () { this._pb.reset(); };
  G.moveTo = function (x, y) { this._pb.moveTo(this.m, x, y); };
  G.lineTo = function (x, y) { this._pb.lineTo(this.m, x, y); };
  G.quadraticCurveTo = function (cx, cy, x, y) { this._pb.quadTo(this.m, cx, cy, x, y); };
  G.bezierCurveTo = function (a, b, c, d, x, y) { this._pb.bezierTo(this.m, a, b, c, d, x, y); };
  G.arc = function (x, y, r, a0, a1, ccw) { this._pb.arc(this.m, x, y, r, a0, a1, !!ccw); };
  G.ellipse = function (x, y, rx, ry, rot, a0, a1, ccw) { this._pb.ellipse(this.m, x, y, rx, ry, rot, a0, a1, !!ccw); };
  G.arcTo = function (x1, y1, x2, y2, r) { this._pb.arcTo(this.m, x1, y1, x2, y2, r); };
  G.rect = function (x, y, w, h) { this._pb.rect(this.m, x, y, w, h); };
  G.roundRect = function (x, y, w, h, r) { this._pb.roundRect(this.m, x, y, w, h, r); };
  G.closePath = function () { this._pb.close(); };
  // the path to fill / stroke / clip: the current one, or a recorded Path2D in the current transform
  G._path = function (p) {
    if (!p || typeof p !== 'object') return this._pb;
    var tb = this._tpb;
    tb.reset();
    if (p._c) tb.replay(this.m, p._c);
    else if (!this._warnedPath) { this._warnedPath = true; console.warn('GLCanvas: Path2D without recorded commands (created before GLCanvas?)'); }
    return tb;
  };
  G.fill = function (a, b) {
    if (!(this.globalAlpha > 0)) return;
    var pb = this._path(a), rule = typeof a === 'string' ? a : b || 'nonzero';
    this._tessFill(pb, rule);
    this._emit(this.fillStyle, 1);
  };
  G.stroke = function (p) {
    if (!(this.globalAlpha > 0) || !(this.lineWidth > 0)) return;
    var lw = this.lineWidth * Math.sqrt(Math.abs(this.m[0] * this.m[3] - this.m[1] * this.m[2])), amul = 1;
    if (!(lw > 0)) return;
    if (lw < 1) { amul = lw; lw = 1; }   // hairlines: 1 px wide, fainter
    this._tessStroke(this._path(p), lw / 2);
    this._emit(this.strokeStyle, amul);
  };
  G.fillRect = function (x, y, w, h) {
    if (!(this.globalAlpha > 0) || !w || !h) return;
    var m = this.m;
    this._mreset();
    this._v(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
    this._v(m[0] * (x + w) + m[2] * y + m[4], m[1] * (x + w) + m[3] * y + m[5]);
    this._v(m[0] * (x + w) + m[2] * (y + h) + m[4], m[1] * (x + w) + m[3] * (y + h) + m[5]);
    this._v(m[0] * x + m[2] * (y + h) + m[4], m[1] * x + m[3] * (y + h) + m[5]);
    this._t(0, 1, 2); this._t(0, 2, 3);
    this._emit(this.fillStyle, 1);
  };
  // fast fill for a vertical/monotone strip (hills, treeline, aurora ribbons): bypasses Path2D + earcut
  G.fillStrip = function (xs, y0s, y1s, n) {
    if (n < 2 || !(this.globalAlpha > 0)) return;
    var nv = n * 2, ni = (n - 1) * 6;
    if (nv * 2 > this._tv.length) this._tv = new Float64Array(nv * 2);
    if (ni > this._ti.length) this._ti = new Uint32Array(ni);
    var tv = this._tv, ti = this._ti, m = this.m, m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4], m5 = m[5];
    var constY1 = typeof y1s === 'number', y1c = constY1 ? y1s : 0;
    for (var i = 0; i < n; i++) {
      var x = xs[i], y0 = y0s[i], y1 = constY1 ? y1c : y1s[i], o = i * 4;
      tv[o] = m0 * x + m2 * y0 + m4; tv[o + 1] = m1 * x + m3 * y0 + m5;
      tv[o + 2] = m0 * x + m2 * y1 + m4; tv[o + 3] = m1 * x + m3 * y1 + m5;
    }
    var k = 0;
    for (i = 0; i < n - 1; i++) {
      var b = i * 2;
      ti[k++] = b; ti[k++] = b + 1; ti[k++] = b + 2;
      ti[k++] = b + 1; ti[k++] = b + 3; ti[k++] = b + 2;
    }
    this._tvn = nv; this._tin = ni;
    this._emit(this.fillStyle, 1);
  };
  // fast fill for a general tapered ribbon (left/right edge coordinate arrays): bypasses earcut
  G.fillRibbon = function (x0s, y0s, x1s, y1s, n) {
    if (n < 2 || !(this.globalAlpha > 0)) return;
    var nv = n * 2, ni = (n - 1) * 6;
    if (nv * 2 > this._tv.length) this._tv = new Float64Array(nv * 2);
    if (ni > this._ti.length) this._ti = new Uint32Array(ni);
    var tv = this._tv, ti = this._ti, m = this.m, m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4], m5 = m[5];
    for (var i = 0; i < n; i++) {
      var lx = x0s[i], ly = y0s[i], rx = x1s[i], ry = y1s[i], o = i * 4;
      tv[o] = m0 * lx + m2 * ly + m4; tv[o + 1] = m1 * lx + m3 * ly + m5;
      tv[o + 2] = m0 * rx + m2 * ry + m4; tv[o + 3] = m1 * rx + m3 * ry + m5;
    }
    var k = 0;
    for (i = 0; i < n - 1; i++) {
      var b = i * 2;
      ti[k++] = b; ti[k++] = b + 1; ti[k++] = b + 2;
      ti[k++] = b + 1; ti[k++] = b + 3; ti[k++] = b + 2;
    }
    this._tvn = nv; this._tin = ni;
    this._emit(this.fillStyle, 1);
  };
  G.strokeRect = function (x, y, w, h) {
    var tb = this._tpb; tb.reset(); tb.rect(this.m, x, y, w, h);
    if (!(this.globalAlpha > 0)) return;
    var lw = this.lineWidth * Math.sqrt(Math.abs(this.m[0] * this.m[3] - this.m[1] * this.m[2])), amul = 1;
    if (!(lw > 0)) return;
    if (lw < 1) { amul = lw; lw = 1; }
    this._tessStroke(tb, lw / 2);
    this._emit(this.strokeStyle, amul);
  };
  G.clearRect = function (x, y, w, h) {
    var g = this.globalCompositeOperation, a = this.globalAlpha, f = this.fillStyle;
    this.globalCompositeOperation = 'copy'; this.globalAlpha = 1; this.fillStyle = 'rgba(0,0,0,0)';
    // _paint skips zero alpha; write the quad directly
    var m = this.m;
    this._mreset();
    this._v(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
    this._v(m[0] * (x + w) + m[2] * y + m[4], m[1] * (x + w) + m[3] * y + m[5]);
    this._v(m[0] * (x + w) + m[2] * (y + h) + m[4], m[1] * (x + w) + m[3] * (y + h) + m[5]);
    this._v(m[0] * x + m[2] * (y + h) + m[4], m[1] * x + m[3] * (y + h) + m[5]);
    this._t(0, 1, 2); this._t(0, 2, 3);
    if (this._room(4, 6)) {
      this._pm = 0; this._pc = 0; this._prow = 0; this._pr0 = 0; this._pr1 = 1;
      this._emitRaw();
    }
    this.globalCompositeOperation = g; this.globalAlpha = a; this.fillStyle = f;
  };
  G._emitRaw = function () {
    var F = this.F, U = this.U, I = this.I, tv = this._tv, ti = this._ti, base = this.nv, o = base * FL;
    for (var i = 0; i < this._tvn; i++) {
      F[o] = tv[i * 2]; F[o + 1] = tv[i * 2 + 1]; F[o + 2] = 0; F[o + 3] = 0; U[o + 4] = this._pc; F[o + 5] = this._pm; F[o + 6] = 0; F[o + 7] = 0; F[o + 8] = 1;
      o += FL;
    }
    for (i = 0; i < this._tin; i++) I[this.ni + i] = base + ti[i];
    this.nv += this._tvn; this.ni += this._tin;
  };

  /* ---------------- clipping (stencil: each clip level increments the stencil inside its shape) */
  G.clip = function (a, b) {
    var pb = this._path(a), rule = typeof a === 'string' ? a : b || 'nonzero';
    this._tessFill(pb, rule);
    var mesh = { v: this._tv.slice(0, this._tvn * 2), n: this._tvn, i: this._ti.slice(0, this._tin), ni: this._tin };
    this._clips.push(mesh);
    this._stencil(mesh, this._clips.length - 1, this.gl.INCR);
  };
  G._popClips = function (n) {
    while (this._clips.length > n) {
      var mesh = this._clips[this._clips.length - 1];
      this._stencil(mesh, this._clips.length, this.gl.DECR);
      this._clips.pop();
    }
    this._applyClip();
  };
  G._stencil = function (mesh, ref, op) {
    var gl = this.gl;
    this.flush();
    gl.enable(gl.STENCIL_TEST);
    gl.colorMask(false, false, false, false);
    gl.stencilFunc(gl.EQUAL, ref, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, op);
    // the mesh's triangles don't overlap, and the EQUAL test keeps a pixel from changing twice anyway
    this._tvn = mesh.n; this._tin = mesh.ni;
    if (this._tv.length < mesh.v.length) this._tv = new Float64Array(mesh.v.length * 2);
    this._tv.set(mesh.v);
    if (this._ti.length < mesh.i.length) this._ti = new Uint32Array(mesh.i.length * 2);
    this._ti.set(mesh.i);
    if (this._tin && mesh.n <= MAXV && mesh.ni <= MAXI) {
      this._pm = 0; this._pc = 0;
      this._emitRaw();
      this.flush();
    }
    gl.colorMask(true, true, true, true);
    this._applyClip();
  };
  G._applyClip = function () {
    var gl = this.gl, n = this._clips.length;
    if (!n) { gl.disable(gl.STENCIL_TEST); return; }
    gl.enable(gl.STENCIL_TEST);
    gl.stencilFunc(gl.EQUAL, n, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
  };

  /* ---------------- render targets: draw into a texture, then use it as an image (drawImage source) */
  G.isGL = true;
  // a named target of at least w x h device px (grown in 64 px steps, kept between frames), with a stencil
  // for clips. Its content is undefined until drawn (pushTarget clears it). msaa: antialiased edges (WebGL2:
  // drawn into a multisampled buffer, resolved into the texture by popTarget; plain elsewhere)
  G.target = function (name, w, h, msaa) {
    var gl = this.gl, T = this._targets || (this._targets = {}), t = T[name];
    w = Math.max(1, Math.ceil(w)); h = Math.max(1, Math.ceil(h));
    if (t && t.gen === this.gen && t.width >= w && t.height >= h) return t;
    if (t && t.gen === this.gen) {
      gl.deleteTexture(t.e.tex); gl.deleteFramebuffer(t.fb); gl.deleteRenderbuffer(t.rb);
      if (t.msFb) { gl.deleteFramebuffer(t.msFb); gl.deleteRenderbuffer(t.msC); gl.deleteRenderbuffer(t.msD); }
    }
    var W = Math.ceil(Math.max(w, t ? t.width : 0) / 64) * 64, H = Math.ceil(Math.max(h, t ? t.height : 0) / 64) * 64;
    var tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex); this._boundTex[1] = tex; texParams(gl);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    var rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_STENCIL, W, H);
    var fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, rb);
    t = T[name] = { __glTarget: true, width: W, height: H, fb: fb, rb: rb, gen: this.gen, e: { tex: tex, gen: this.gen, batch: -1, slot: 0, used: 0 } };
    if (msaa && this.samples > 1) {
      t.msC = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, t.msC);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.RGBA8, W, H);
      t.msD = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, t.msD);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.DEPTH24_STENCIL8, W, H);
      t.msFb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, t.msFb);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, t.msC);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, t.msD);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo ? this._fbo.msFb || this._fbo.fb : null);
    return t;
  };
  // draw into t (cleared to transparent, identity transform) until popTarget; nests
  G.pushTarget = function (t) {
    this.flush();
    var fs = this._fbs || (this._fbs = []);
    fs.push({ t: this._fbo, clips: this._clips });
    this.save();
    this._bindTarget(t);
    this._clips = [];
    this._applyClip();
    var gl = this.gl;
    gl.clearColor(0, 0, 0, 0); gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    this.setTransform(1, 0, 0, 1, 0, 0);
    this.globalAlpha = 1; this.globalCompositeOperation = 'source-over'; this.glTint = null;
  };
  G.popTarget = function () {
    var f = this._fbs && this._fbs.pop();
    if (!f) return;
    this.flush();
    var cur = this._fbo, gl = this.gl;
    if (cur && cur.msFb) {   // resolve the multisampled drawing into the texture
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, cur.msFb); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, cur.fb);
      gl.blitFramebuffer(0, 0, cur.width, cur.height, 0, 0, cur.width, cur.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    this._bindTarget(f.t);
    this._clips = f.clips;
    this.restore();
    this._applyClip();
  };
  G._bindTarget = function (t) {
    var gl = this.gl, W = t ? t.width : this.canvas.width, H = t ? t.height : this.canvas.height;
    this._fbo = t || null;
    // a texture left bound on a unit by an earlier batch (or by target() creating it) may be this target's own:
    // the shader's samplers then read the texture being drawn into, a feedback loop that WebKit / Safari reject
    // (INVALID_OPERATION: the draw is dropped). flush() rebinds the units each batch uses, so clear bound units here
    if (t) {
      var bt = this._boundTex;
      for (var k = 1; k <= this.slots; k++) {
        if (bt[k] !== null) { gl.activeTexture(gl.TEXTURE0 + k); gl.bindTexture(gl.TEXTURE_2D, null); bt[k] = null; }
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.msFb || t.fb : null);
    gl.viewport(0, 0, W, H);
    gl.uniform2f(this.uRes, W, H);
  };

  /* ---------------- images */
  G.drawImage = function (img, a, b, c, d, e, f, g, h) {
    if (!img || !(this.globalAlpha > 0)) return;
    var W = img.naturalWidth || img.videoWidth || img.width, H = img.naturalHeight || img.videoHeight || img.height;
    if (!W || !H) return;
    var sx = 0, sy = 0, sw = W, sh = H, dx, dy, dw, dh, n = arguments.length;
    if (n >= 9) { sx = a; sy = b; sw = c; sh = d; dx = e; dy = f; dw = g; dh = h; }
    else if (n >= 5) { dx = a; dy = b; dw = c; dh = d; }
    else { dx = a; dy = b; dw = W; dh = H; }
    if (!dw || !dh || !sw || !sh) return;
    if (!this._room(4, 6)) return;
    var t = this._tex(img);
    if (!t) return;
    var m = this.m, ga = this.globalAlpha, col, mode = t.slot;
    if (this.glTint) { var tc = parseColor(this.glTint), ta = tc[3] * ga; col = pack(tc[0] * ta, tc[1] * ta, tc[2] * ta, ta); mode += 1000; }
    else col = pack(ga, ga, ga, ga);
    var u0 = sx / W, v0 = sy / H, u1 = (sx + sw) / W, v1 = (sy + sh) / H;
    if (img.__glTarget) { v0 = 1 - v0; v1 = 1 - v1; }   // render targets are stored bottom-up
    var x1 = dx + dw, y1 = dy + dh, F = this.F, U = this.U, base = this.nv, o = base * FL;
    var m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4], m5 = m[5];
    F[o] = m0 * dx + m2 * dy + m4; F[o + 1] = m1 * dx + m3 * dy + m5; F[o + 2] = u0; F[o + 3] = v0; U[o + 4] = col; F[o + 5] = mode; F[o + 6] = 0; F[o + 7] = 0; F[o + 8] = 1; o += FL;
    F[o] = m0 * x1 + m2 * dy + m4; F[o + 1] = m1 * x1 + m3 * dy + m5; F[o + 2] = u1; F[o + 3] = v0; U[o + 4] = col; F[o + 5] = mode; F[o + 6] = 0; F[o + 7] = 0; F[o + 8] = 1; o += FL;
    F[o] = m0 * x1 + m2 * y1 + m4; F[o + 1] = m1 * x1 + m3 * y1 + m5; F[o + 2] = u1; F[o + 3] = v1; U[o + 4] = col; F[o + 5] = mode; F[o + 6] = 0; F[o + 7] = 0; F[o + 8] = 1; o += FL;
    F[o] = m0 * dx + m2 * y1 + m4; F[o + 1] = m1 * dx + m3 * y1 + m5; F[o + 2] = u0; F[o + 3] = v1; U[o + 4] = col; F[o + 5] = mode; F[o + 6] = 0; F[o + 7] = 0; F[o + 8] = 1;
    var I = this.I, ii = this.ni;
    I[ii] = base; I[ii + 1] = base + 1; I[ii + 2] = base + 2; I[ii + 3] = base; I[ii + 4] = base + 2; I[ii + 5] = base + 3;
    this.nv += 4; this.ni += 6;
  };

  /* ---------------- text: each glyph is rasterized once, in white, into an atlas texture, and drawn as a
     quad coloured by the vertex colour (so changing numbers and colours cost nothing). Kerning is not applied. */
  var ATLAS = 2048;
  G.measureText = function (t) { this._mctx.font = this.font; return this._mctx.measureText(t); };
  G.fillText = function (t, x, y, maxW) { this._text(t, x, y, maxW, false); };
  G.strokeText = function (t, x, y, maxW) { this._text(t, x, y, maxW, true); };
  // The atlas has two pages (the second is only created when the first fills up). When the current page is full,
  // drawing moves on to the other page, which is cleared first (its glyphs are forgotten). Glyphs still in use that
  // live on the previous page are copied to the current one as they are drawn, at most GLYPH_MOVES per frame, and
  // are drawn from the previous page until then. It used to be one page that was wiped when full: every glyph on
  // screen was then re-rasterized in the same frame (at iPhone resolution that happened every ~2 runs, mid-flight:
  // 130-160 glyphs, a 150-470 ms freeze in the soak test, tools/soak.mjs).
  var GLYPH_MOVES = 12;
  G._atlas = function () {
    var A = this._atl;
    if (A && A.gen === this.gen) return A;
    A = this._atl = { gen: this.gen, pages: [this._atlasPage(0)], cur: 0, map: new Map(), swaps: 0, moveFrame: -1, moves: 0 };
    return A;
  };
  G._atlasPage = function (id) {
    var gl = this.gl, tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex); this._boundTex[1] = tex; texParams(gl);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ATLAS, ATLAS, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return { __glTex: true, id: id, width: ATLAS, height: ATLAS, e: { tex: tex, gen: this.gen, batch: -1, slot: 0, used: 0 }, keys: [], x: 0, y: 0, rowH: 0 };
  };
  // room for a pw x ph glyph on the current page (switching pages when it is full); null if it can never fit
  G._atlasRoom = function (A, pw, ph) {
    if (pw > ATLAS || ph > ATLAS) return null;
    var P = A.pages[A.cur];
    if (P.x + pw > ATLAS) { P.y += P.rowH + 1; P.x = 0; P.rowH = 0; }
    if (P.y + ph <= ATLAS) return P;
    // full: move to the other page and clear it (flush draws that still use its glyphs first)
    var next = 1 - A.cur, Q = A.pages[next];
    if (!Q) Q = A.pages[next] = this._atlasPage(next);
    else {
      if (Q.e.batch === this.batch) this.flush();
      for (var i = 0; i < Q.keys.length; i++) { var k = Q.keys[i], g = A.map.get(k); if (g && g.page === Q) A.map.delete(k); }
      Q.keys = []; Q.x = 0; Q.y = 0; Q.rowH = 0;
    }
    A.cur = next; A.swaps++;
    return Q;
  };
  G._glyph = function (ch, font, sc, base, lw, join) {
    var A = this._atlas(), key = font + '\u0001' + sc + '\u0001' + base + '\u0001' + lw + join + '\u0001' + ch;
    var g = A.map.get(key), P = A.pages[A.cur];
    if (g && (g.page === P || !g.w)) return g;
    if (g) {   // on the previous page: copy it to the current one, a few per frame
      if (A.moveFrame !== this.frame) { A.moveFrame = this.frame; A.moves = 0; }
      if (A.moves >= GLYPH_MOVES) return g;
      A.moves++;
    }
    var mc = this._mctx;
    mc.font = font; mc.textAlign = 'left'; mc.textBaseline = base;
    var mt = mc.measureText(ch), pad = Math.ceil(2 + lw);
    var bl = Math.ceil(mt.actualBoundingBoxLeft || 0), br = Math.ceil(mt.actualBoundingBoxRight || 0);
    var ba = Math.ceil(mt.actualBoundingBoxAscent || 0), bd = Math.ceil(mt.actualBoundingBoxDescent || 0);
    var ng = { adv: mt.width, w: 0, h: 0, x0: 0, y0: 0, u0: 0, v0: 0, u1: 0, v1: 0, page: null };
    if (bl + br > 0 && ba + bd > 0) {
      var w = bl + br + pad * 2, h = ba + bd + pad * 2, pw = Math.ceil(w * sc), ph = Math.ceil(h * sc);
      P = this._atlasRoom(A, pw, ph);
      if (!P) return ng;
      // (one CPU staging canvas, only ever grown; just the glyph's pixels are uploaded)
      var c = this._gcv || (this._gcv = document.createElement('canvas'));
      if (c.width < pw || c.height < ph) { c.width = Math.max(c.width, pw, 256); c.height = Math.max(c.height, ph, 128); }
      var x = this._gcx || (this._gcx = c.getContext('2d', { willReadFrequently: true }));
      x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, pw, ph);
      x.scale(sc, sc); x.font = font; x.textAlign = 'left'; x.textBaseline = base;
      if (lw) { x.strokeStyle = '#fff'; x.lineWidth = lw; x.lineJoin = join; x.strokeText(ch, pad + bl, pad + ba); }
      else { x.fillStyle = '#fff'; x.fillText(ch, pad + bl, pad + ba); }
      var gl = this.gl;
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, P.e.tex); this._boundTex[1] = P.e.tex;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, P.x, P.y, gl.RGBA, gl.UNSIGNED_BYTE, x.getImageData(0, 0, pw, ph));
      this._sUploads++;
      ng.w = w; ng.h = h; ng.x0 = -(bl + pad); ng.y0 = -(ba + pad); ng.page = P;
      ng.u0 = P.x / ATLAS; ng.v0 = P.y / ATLAS; ng.u1 = (P.x + pw) / ATLAS; ng.v1 = (P.y + ph) / ATLAS;
      P.x += pw + 1; if (ph > P.rowH) P.rowH = ph;
      P.keys.push(key);
    }
    A.map.set(key, ng);
    return ng;
  };
  G._text = function (t, x, y, maxW, stroke) {
    t = String(t);
    if (!t || !(this.globalAlpha > 0)) return;
    var style = stroke ? this.strokeStyle : this.fillStyle;
    if (typeof style !== 'string') style = style && style.s && style.s.length ? style.s[1] : '#000';
    var c = parseColor(style), a = c[3] * this.globalAlpha;
    if (a <= 0) return;
    // Glyphs are keyed by their size on screen (font px x transform scale) in steps of 2^(1/6) (~12%, rounded up,
    // so they are only ever drawn slightly reduced) and rasterized at that size, with the stroke width scaled to
    // match: text that animates its font size or scale (the jump cue, popups) reuses a few glyph sets instead of
    // adding new glyphs every frame, which filled the atlas within a run and re-rasterized all text at once.
    var font = this.font, base = this.textBaseline, ms = mscale(this.m), fp = this._fontParts(font);
    var lw = stroke ? this.lineWidth : 0, join = stroke ? this.lineJoin : '', gfont = font, sc, glw = lw, f = 1;
    if (fp) {
      var Db = Math.pow(2, Math.ceil(Math.log2(Math.max(2, fp[1] * ms)) * 6 - 1e-6) / 6);
      f = fp[1] / Db; sc = 1;
      gfont = fp[0] + (Math.round(Db * 100) / 100) + 'px' + fp[2];
      var lq = Math.max(0.25, Db / 48); glw = lw ? Math.round(lw / f / lq) * lq : 0;   // (outline width in ~2% steps)
    } else sc = Math.pow(2, Math.ceil(Math.log2(Math.max(0.25, ms)) * 3 - 1e-6) / 3);   // (no px size in the font)
    var hasSur = false, i;
    for (i = 0; i < t.length; i++) { var cc = t.charCodeAt(i); if (cc >= 0xd800 && cc <= 0xdfff) { hasSur = true; break; } }
    var chars = hasSur ? Array.from(t) : null, len = chars ? chars.length : t.length;
    var gs = this._gs, total, A = this._atlas(), tries = 0, sw;
    // (a page switch while collecting may clear the page of glyphs collected before it: collect again)
    do {
      sw = A.swaps; gs.length = 0; total = 0;
      for (i = 0; i < len; i++) { var g = this._glyph(chars ? chars[i] : t[i], gfont, sc, base, glw, join); gs.push(g); total += g.adv * f; }
    } while (A.swaps !== sw && ++tries < 3);
    var k = maxW != null && total > maxW && total > 0 ? maxW / total : 1, al = this.textAlign;
    var pen = x - (al === 'center' ? total * k / 2 : al === 'right' || al === 'end' ? total * k : 0);
    var n = 0;
    for (i = 0; i < gs.length; i++) if (gs[i].w) n++;
    if (!n || !this._room(n * 4, n * 6)) return;
    // the glyphs may come from both pages: each one's slot in this batch (binding the second may flush the
    // batch, which drops the first's slot: bind again)
    var P0 = A.pages[0], P1 = A.pages[1], use0 = false, use1 = false;
    for (i = 0; i < gs.length; i++) if (gs[i].w) { if (gs[i].page === P0) use0 = true; else use1 = true; }
    for (tries = 0; tries < 3; tries++) {
      if (use0) this._tex(P0);
      if (use1) this._tex(P1);
      if ((!use0 || P0.e.batch === this.batch) && (!use1 || P1.e.batch === this.batch)) break;
    }
    var col = pack(c[0] * a, c[1] * a, c[2] * a, a), mode;
    var m = this.m, m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4], m5 = m[5], F = this.F, U = this.U, I = this.I;
    for (i = 0; i < gs.length; i++) {
      var q = gs[i];
      if (q.w) {
        mode = q.page.e.slot;
        var x0 = pen + q.x0 * f * k, y0 = y + q.y0 * f, x1 = x0 + q.w * f * k, y1 = y0 + q.h * f, base0 = this.nv, o = base0 * FL;
        var u0 = q.u0, v0 = q.v0, u1 = q.u1, v1 = q.v1;
        F[o] = m0 * x0 + m2 * y0 + m4; F[o + 1] = m1 * x0 + m3 * y0 + m5; F[o + 2] = u0; F[o + 3] = v0; U[o + 4] = col; F[o + 5] = mode; F[o + 6] = 0; F[o + 7] = 0; F[o + 8] = 1; o += FL;
        F[o] = m0 * x1 + m2 * y0 + m4; F[o + 1] = m1 * x1 + m3 * y0 + m5; F[o + 2] = u1; F[o + 3] = v0; U[o + 4] = col; F[o + 5] = mode; F[o + 6] = 0; F[o + 7] = 0; F[o + 8] = 1; o += FL;
        F[o] = m0 * x1 + m2 * y1 + m4; F[o + 1] = m1 * x1 + m3 * y1 + m5; F[o + 2] = u1; F[o + 3] = v1; U[o + 4] = col; F[o + 5] = mode; F[o + 6] = 0; F[o + 7] = 0; F[o + 8] = 1; o += FL;
        F[o] = m0 * x0 + m2 * y1 + m4; F[o + 1] = m1 * x0 + m3 * y1 + m5; F[o + 2] = u0; F[o + 3] = v1; U[o + 4] = col; F[o + 5] = mode; F[o + 6] = 0; F[o + 7] = 0; F[o + 8] = 1;
        var ii = this.ni;
        I[ii] = base0; I[ii + 1] = base0 + 1; I[ii + 2] = base0 + 2; I[ii + 3] = base0; I[ii + 4] = base0 + 2; I[ii + 5] = base0 + 3;
        this.nv += 4; this.ni += 6;
      }
      pen += q.adv * f * k;
    }
  };
  // a CSS font string split around its px size ([before, px, after]), or null; the last one is remembered
  G._fontParts = function (font) {
    if (font === this._fpK) return this._fpV;
    var m = /^(.*?)(\d+(?:\.\d+)?)px(.*)$/.exec(font);
    this._fpK = font; this._fpV = m ? [m[1], +m[2], m[3]] : null;
    return this._fpV;
  };
})();
