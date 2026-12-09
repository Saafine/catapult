/* =====================================================================
 * ui.js  (owner: UI/Meta)
 * DOM screens in #ui (title, dog select, results card, top-10 board,
 * pause menu, persistent mute/pause chrome) and the canvas HUD
 * (power gauge, jump cue, flight HUD, power-up timers, altimeter,
 * milestone toasts, prompts).
 *
 * API:
 *   DL.UI.init(game)
 *   DL.UI.show(screen, data)   'title' | 'select' | 'results' | 'scores' | 'hud'
 *   DL.UI.update(realDt, world, game)
 *   DL.UI.drawHUD(ctx, view, world, game)
 *   DL.UI.drawKeyCap(ctx, x, y, label, scale, pressed)
 *   DL.UI.drawIcon(ctx, name, x, y, size)      procedural HUD icons
 *   DL.UI.fmtSpeed(uPerS)                      display speed (stylised km/h, not the distance scale)
 *   DL.UI.isTouch()                            true when the last input was touch
 * ===================================================================== */
(function () {
  'use strict';
  var DL = window.DL, U = DL.U, CFG = DL.CFG, E = DL.events;
  var UI = (DL.UI = {});
  var FONT = 'ui-rounded, "SF Pro Rounded", "Nunito", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  // u/s -> displayed km/h: a stylised "cartoon speedometer", NOT the distance scale (1200 u = 1 km would read
  // ~5000 km/h at takeoff). ~100 km/h off the lip on a GOOD jump (~1700 u/s), ~140 PERFECT, ~200 typical top
  // speed, ~360 at WARP 9. Distance, signposts and physics are unchanged, so speed x time != distance on purpose.
  var SPEED_K = CFG.SPEED_DISPLAY_K;

  var root, layer, overlay, chrome, G;
  var shownT = 0, current = 'none', selIndex = 0, lastResult = null, scoresFrom = 'title', uiT = 0, hudBest = 0;
  var portraits = [];        // {canvas, id, i, kind}
  var menu = null;           // {items:[btn], idx}
  var pauseMenu = null;
  var resAnim = null;        // results count-up
  var titleDog = null;       // flying dog canvas on the title
  var touchMode = false;
  var lastPointerType = 'mouse';
  var hud = { toasts: [], timerMax: {}, tutFlapUntil: -1, gaugeTrail: [], lockFlash: 0, beatFlash: 0, beatShown: false, msPulse: {}, fade: {}, fadeAt: {} };

  // Input hints follow what the player actually uses: before any input they say TAP (a TAP target on a touch-only
  // device; during a run any key / mouse button is the one button); after that, the last way the player pressed
  // it decides: a keyboard key -> TAP key-cap hints, a
  // left mouse click -> CLICK hints, a tap -> TAP hints. So the hints match how the run was started. Mouse moves,
  // right/middle clicks and non-play keys (M mute, Esc / P pause, - / = volume) don't switch it.
  var inputMode = 'keys';
  var PLAY_KEYS = { Space: 1, ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1, KeyW: 1, KeyA: 1, KeyS: 1, KeyD: 1, Enter: 1, NumpadEnter: 1 };
  function mq(q) { try { return !!(window.matchMedia && window.matchMedia(q).matches); } catch (e) { return false; } }
  function setMode(m) { inputMode = m; touchMode = m === 'touch'; }
  setMode(!mq('(any-pointer: fine)') && mq('(any-pointer: coarse)') ? 'touch' : 'keys');
  window.addEventListener('pointerdown', function (e) {
    lastPointerType = e.pointerType || 'mouse';
    if (e.pointerType === 'touch' || e.pointerType === 'pen') setMode('touch');
    else if (e.button === 0 || (DL.Game && !DL.Game.paused && /^(gauge|ramp|flight)$/.test(DL.Game.state))) setMode('mouse');
  }, true);
  window.addEventListener('keydown', function (e) {
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return; // typing the pilot name
    if (PLAY_KEYS[e.code] || (DL.Input.anyKeyAction && DL.Input.anyKeyAction(e))) setMode('keys');
  }, true);
  UI.isTouch = function () { return touchMode; };
  /** 'mouse' | 'touch' | 'keys': which controls the on-screen hints show. */
  UI.inputMode = function () { return inputMode; };
  /** the main action word for banners etc.: CLICK / TAP (touch and keyboard) / A (pad) */
  UI.actionWord = function () { return inputMode === 'touch' ? 'TAP' : inputMode === 'keys' ? 'TAP' : inputMode === 'pad' ? 'A' : 'CLICK'; };

  UI.fmtSpeed = function (u) { return Math.round(Math.max(0, u) * SPEED_K) + ' km/h'; };
  function fmtGap(u) { var m = U.toM(Math.max(0, u)); return m < 1000 ? Math.max(1, Math.round(m)) + ' m' : (m / 1000).toFixed(m < 100000 ? 1 : 0) + ' km'; }
  function fmtKmNum(u) { var km = U.toKm(Math.max(0, u)); return km < 100 ? km.toFixed(2) : km.toFixed(1); }
  function fmtDate(key) {
    if (!key) return '';
    var p = String(key).split('-'); if (p.length < 3) return key;
    var M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var lbl = M[(+p[1] - 1) % 12] + ' ' + (+p[2]);
    return key === U.todayKey() ? 'Today' : lbl;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function sfx(n) { try { if (DL.Audio) DL.Audio.play(n); } catch (e) {} }
  function unlock() { try { if (DL.Audio) DL.Audio.unlock(); } catch (e) {} }

  /* ------------------------------------------------------------ DOM helpers */
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function btn(label, cls, fn, aria) {
    var b = el('button', 'btn ' + (cls || ''), label);
    b.type = 'button';
    b.tabIndex = -1;
    if (aria) b.setAttribute('aria-label', aria);
    b.addEventListener('click', function (e) { e.stopPropagation(); unlock(); sfx('click'); fn(e); b.blur(); });
    return b;
  }
  function setMenu(items, idx) {
    var m = { items: items, idx: idx || 0 };
    paintMenu(m);
    items.forEach(function (b, i) { b.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse') { m.idx = i; paintMenu(m); } }); });
    return m;
  }
  function paintMenu(m) { if (!m) return; m.items.forEach(function (b, i) { b.classList.toggle('focus', i === m.idx); }); }
  function menuMove(m, d) { if (!m || !m.items.length) return; m.idx = (m.idx + d + m.items.length) % m.items.length; paintMenu(m); sfx('tick'); }
  function menuActivate(m) { if (m && m.items[m.idx]) m.items[m.idx].click(); }

  /* ------------------------------------------------------------ comfort & accessibility settings */
  // DL.Storage.prefs(): reduceMotion (FX flashes / shake + CSS animations), uiScale (HUD layout scale + DOM zoom),
  // bigText (HUD text >= MIN_TEXT px, larger DOM hints / labels), jumpAssist (game.js), gamepad (core.js Input).
  var prefs = DL.Storage.prefs(), MIN_TEXT = 13;
  function applyPrefs() {
    prefs = DL.Storage.prefs();
    var de = document.documentElement;
    de.classList.toggle('reduce-motion', prefs.reduceMotion);
    de.classList.toggle('big-text', prefs.bigText);
    de.style.setProperty('--ui-scale', String(prefs.uiScale));
    DL.Input.gamepad = prefs.gamepad;
  }
  E.on('settings', applyPrefs);
  var SETTINGS = [
    { k: 'reduceMotion', label: 'Reduce flashes &amp; shake', opts: [[false, 'OFF'], [true, 'ON']] },
    { k: 'uiScale', label: 'UI size', opts: [[0.85, 'S'], [1, 'M'], [1.15, 'L'], [1.3, 'XL']] },
    { k: 'bigText', label: 'Larger text', opts: [[false, 'OFF'], [true, 'ON']] },
    { k: 'jumpAssist', label: 'Jump timing assist', opts: [['off', 'OFF'], ['wide', 'WIDER'], ['auto', 'AUTO']], note: { wide: 'early presses wait for the lip, bigger PERFECT zone', auto: 'the dog jumps by itself (a GOOD jump) if you don\u2019t' } },
    { k: 'gamepad', label: 'Gamepad', opts: [[false, 'OFF'], [true, 'ON']], note: { 'true': 'any button flaps \u00b7 Start pauses' } },
    // render quality lives in DL.Render (core.js, settings.quality), not in prefs(); Q cycles it too
    { k: 'quality', label: 'Graphics quality', opts: [['auto', 'AUTO'], ['high', 'HIGH'], ['low', 'LOW']],
      get: function () { return DL.Render.getQuality(); }, set: function (v) { DL.Render.setQuality(v); },
      note: { auto: 'lowers the resolution on slow devices', low: 'for slow devices: half-res sky, fewer particles' } }
  ];
  function prefVal(it) { return it.get ? it.get() : prefs[it.k]; }
  var settingsUI = null; // {from, idx, rows}
  /** true while a modal card (settings) sits on top: the game ignores Esc / P pause toggles meanwhile */
  UI.modalOpen = function () { return !!settingsUI; };
  /** Open the comfort & accessibility settings card (from 'title' or 'pause'). */
  UI.showSettings = function (from) {
    settingsUI = { from: from || (G.paused ? 'pause' : 'title'), idx: 0 };
    document.documentElement.classList.add('modal-open'); // hides the mute / pause chrome under the card
    buildSettings();
  };
  function closeSettings() {
    var from = settingsUI && settingsUI.from;
    settingsUI = null;
    document.documentElement.classList.remove('modal-open');
    overlay.innerHTML = '';
    if (from === 'pause' && G.paused) togglePauseOverlay(true, 3);
    else if (current === 'title') UI.show('title');
  }
  function buildSettings() {
    overlay.innerHTML = '';
    var s = el('div', 'screen settings');
    var card = el('div', 'card settings-card');
    card.appendChild(el('div', 'snowcap'));
    card.appendChild(el('h2', 'h', '<span class="flake">' + SVG.gear + '</span>Settings'));
    var list = el('div', 'set-list'), rows = [];
    SETTINGS.forEach(function (it, i) {
      var row = el('div', 'set-row' + (i === settingsUI.idx ? ' focus' : ''));
      var cur = prefVal(it);
      row.appendChild(el('div', 'set-label', it.label + (it.note && it.note[String(cur)] ? '<small>' + it.note[String(cur)] + '</small>' : '')));
      var seg = el('div', 'seg');
      it.opts.forEach(function (o) {
        var b = btn(o[1], 'segbtn' + (o[0] === cur ? ' on' : ''), function () { settingsUI.idx = i; setPrefUI(it, o[0]); }, it.label.replace(/&amp;/g, '&') + ': ' + o[1]);
        b.setAttribute('aria-pressed', o[0] === cur ? 'true' : 'false');
        seg.appendChild(b);
      });
      row.appendChild(seg);
      // pointermove, not pointerenter: a rebuilt card under a still mouse must not steal the keyboard focus
      row.addEventListener('pointermove', function (e) { if (e.pointerType === 'mouse' && settingsUI && settingsUI.idx !== i) { settingsUI.idx = i; paintSettings(); } });
      list.appendChild(row); rows.push(row);
    });
    card.appendChild(list);
    var done = btn('DONE', 'primary', function () { closeSettings(); }, 'Close settings');
    var r = el('div', 'row'); r.appendChild(done); card.appendChild(r);
    rows.push(done);
    settingsUI.rows = rows;
    card.appendChild(el('div', 'hint', inputMode === 'keys' ? '<span class="kbd">&uarr;</span> <span class="kbd">&darr;</span> choose &middot; <span class="kbd">&larr;</span> <span class="kbd">&rarr;</span> change &middot; <span class="kbd">ESC</span> done' : inputMode === 'pad' ? 'D-pad: choose &amp; change &middot; B: done' : 'Saved on this device'));
    s.appendChild(card);
    s.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    overlay.appendChild(s);
    paintSettings();
  }
  function paintSettings() {
    if (!settingsUI || !settingsUI.rows) return;
    settingsUI.rows.forEach(function (r, i) { r.classList.toggle('focus', i === settingsUI.idx); });
  }
  function setPrefUI(it, val) { if (it.set) it.set(val); else DL.Storage.setPref(it.k, val); buildSettings(); }
  E.on('renderQuality', function () { if (settingsUI) buildSettings(); }); // Q pressed while the card is up
  function settingsInput(b, up) {
    var n = SETTINGS.length + 1, i = settingsUI.idx;
    if (b === 'pause') { closeSettings(); return; }
    if ((b === 'action' && up) || b === 'up') { settingsUI.idx = (i + n - 1) % n; paintSettings(); sfx('tick'); return; }
    if (b === 'down') { settingsUI.idx = (i + 1) % n; paintSettings(); sfx('tick'); return; }
    if (i === n - 1) { if (b === 'action' || b === 'confirm') { sfx('click'); closeSettings(); } return; }
    var it = SETTINGS[i], k = 0;
    it.opts.forEach(function (o, j) { if (o[0] === prefVal(it)) k = j; });
    if (b === 'left') k = Math.max(0, k - 1);
    else if (b === 'right') k = Math.min(it.opts.length - 1, k + 1);
    else if (b === 'action' || b === 'confirm') k = (k + 1) % it.opts.length;
    else return;
    sfx('tick');
    setPrefUI(it, it.opts[k][0]);
  }

  var SVG = {
    sound: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 9.2h3.8L12.5 5v14l-5.2-4.2H3.5z" fill="currentColor"/><path d="M15.6 8.6a4.8 4.8 0 0 1 0 6.8M18.3 6a8.6 8.6 0 0 1 0 12" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round"/></svg>',
    muted: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 9.2h3.8L12.5 5v14l-5.2-4.2H3.5z" fill="currentColor"/><path d="M16 9.2l5.4 5.6M21.4 9.2L16 14.8" stroke="currentColor" stroke-width="2.4" fill="none" stroke-linecap="round"/></svg>',
    fullscreen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    exitFullscreen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4.2" height="14" rx="1.4" fill="currentColor"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.4" fill="currentColor"/></svg>',
    alt: '<svg viewBox="0 0 24 24"><path d="M1.5 20.5 9 7l4 6 2.5-3.5 7 11z" fill="#8fb3e8"/><path d="M9 7l-2.7 4.9 1.7-.9 1.4 1.3 1.3-1.2L13 13z" fill="#fff"/></svg>',
    speed: '<svg viewBox="0 0 24 24"><path d="M3 6l6 6-6 6M10 6l6 6-6 6M17 6l6 6-6 6" stroke="#74c0fc" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8.5" fill="none" stroke="#b2f2bb" stroke-width="2.4"/><path d="M12 8.5V13l3 2" stroke="#b2f2bb" stroke-width="2.4" fill="none" stroke-linecap="round"/><path d="M9.5 2.8h5" stroke="#b2f2bb" stroke-width="2.4" stroke-linecap="round"/></svg>',
    gift: '<svg viewBox="0 0 24 24"><rect x="3.5" y="10" width="17" height="11" rx="1.5" fill="#e63946"/><rect x="2.5" y="7" width="19" height="4.5" rx="1.2" fill="#c1121f"/><rect x="10.6" y="7" width="2.8" height="14" fill="#ffd60a"/><ellipse cx="9" cy="5.6" rx="3" ry="2" fill="none" stroke="#ffd60a" stroke-width="2"/><ellipse cx="15" cy="5.6" rx="3" ry="2" fill="none" stroke="#ffd60a" stroke-width="2"/></svg>',
    ski: '<svg viewBox="0 0 24 24"><path d="M2 6c6 0 10 4 13 11h7" stroke="#ffd60a" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M14 4l1.5 3 3.2.4-2.4 2.2.7 3.2L14 11.2l-3 1.6.6-3.2L9.3 7.4l3.2-.4z" fill="#ffd60a"/></svg>',
    bounce: '<svg viewBox="0 0 24 24"><path d="M2 20h20" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity=".6"/><path d="M3 19c1.5-9 3.5-9 5 0 1.2-6 2.8-6 4 0 1-4 2-4 3 0 .8-2.4 1.6-2.4 2.4 0" stroke="#ffc078" stroke-width="2.2" fill="none" stroke-linecap="round"/><circle cx="21" cy="17.5" r="1.8" fill="#ffc078"/></svg>',
    paw: '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="16" rx="5.2" ry="4.4" fill="currentColor"/><ellipse cx="5.4" cy="10.4" rx="2.2" ry="2.8" fill="currentColor"/><ellipse cx="9.4" cy="6.4" rx="2.2" ry="2.9" fill="currentColor"/><ellipse cx="14.6" cy="6.4" rx="2.2" ry="2.9" fill="currentColor"/><ellipse cx="18.6" cy="10.4" rx="2.2" ry="2.8" fill="currentColor"/></svg>',
    trophy: '<svg viewBox="0 0 24 24"><path d="M7 3h10v6a5 5 0 0 1-10 0z" fill="#ffd60a"/><path d="M7 5H3.5a3.5 3.5 0 0 0 3.8 4.4M17 5h3.5a3.5 3.5 0 0 1-3.8 4.4" stroke="#ffd60a" stroke-width="1.8" fill="none"/><rect x="10.8" y="13" width="2.4" height="4" fill="#e0b400"/><rect x="7.5" y="17" width="9" height="3.2" rx="1" fill="#e0b400"/></svg>',
    hardhat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 16.5a8.5 8.5 0 0 1 17 0z" fill="#ffd60a"/><path d="M10 8.3h4v8.2h-4z" fill="#f0b400"/><rect x="1.6" y="15.6" width="20.8" height="3.4" rx="1.6" fill="#ffc300"/><path d="M6 16a6.5 6.5 0 0 1 3-5.6" stroke="#fff6b0" stroke-width="1.4" fill="none" stroke-linecap="round"/></svg>',
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10.3 2h3.4l.5 2.6a8 8 0 0 1 2 .8l2.2-1.5 2.4 2.4-1.5 2.2a8 8 0 0 1 .8 2l2.6.5v3.4l-2.6.5a8 8 0 0 1-.8 2l1.5 2.2-2.4 2.4-2.2-1.5a8 8 0 0 1-2 .8l-.5 2.6h-3.4l-.5-2.6a8 8 0 0 1-2-.8l-2.2 1.5-2.4-2.4 1.5-2.2a8 8 0 0 1-.8-2L2 13.7v-3.4l2.6-.5a8 8 0 0 1 .8-2L3.9 5.6l2.4-2.4 2.2 1.5a8 8 0 0 1 2-.8zM12 8.4a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2z"/></svg>',
    snow: '<svg viewBox="0 0 24 24"><g stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7"/><path d="M9.5 3.8 12 6l2.5-2.2M9.5 20.2 12 18l2.5 2.2M4 10.3l3.2-.3-1-3M20 13.7l-3.2.3 1 3M4 13.7l3.2.3-1 3M20 10.3l-3.2-.3 1-3"/></g></svg>'
  };
  var ENDING_ICON = { landed: '✔', splat: '✖', kaboom: '✹', timeout: '⏱' };

  /* ------------------------------------------------------------ init */
  UI.init = function (game) {
    G = game;
    applyPrefs();
    root = document.getElementById('ui');
    root.innerHTML = '';
    layer = el('div', 'ui-layer'); root.appendChild(layer);
    overlay = el('div', 'ui-overlay'); root.appendChild(overlay);
    chrome = el('div', 'chrome'); root.appendChild(chrome);
    buildChrome();
    try { var ld = DL.Storage.getLastDog(); DL.Dogs.list.forEach(function (d, i) { if (d.id === ld) selIndex = i; }); } catch (e) {}

    E.on('state', function (e) {
      if (e.to === 'title') UI.show('title');
      else if (e.to === 'select') UI.show('select');
      else if (e.to === 'gauge' || e.to === 'ramp' || e.to === 'flight' || e.to === 'end') { if (current !== 'hud') UI.show('hud'); }
    });
    E.on('results', function (r) { lastResult = r; UI.show('results', r); });
    E.on('pause', function (e) { togglePauseOverlay(e.paused); });
    E.on('input', onInput);
    // rebuild the pause card for the new SOUND label, keeping the focused item (it used to jump back to RESUME)
    document.addEventListener('fullscreenchange', buildChrome);
    document.addEventListener('webkitfullscreenchange', buildChrome);
    E.on('mute', function () { buildChrome(); if (G.paused && !settingsUI) togglePauseOverlay(true, pauseMenu ? pauseMenu.idx : 0); });
    E.on('runStart', function (e) {
      hudBest = DL.Storage.getBest();
      hud.scores = DL.Storage.getScores();
      hud.todayN = DL.Storage.getTodayFlights(e.dogId);
      hud.dogBest = DL.Storage.getDogBest(e.dogId);
      hud.toasts.length = 0; hud.timerMax = {}; hud.tutFlapUntil = -1; hud.gaugeTrail.length = 0; hud.msPulse = {}; hud.fade = {};
      hud.beatShown = false; hud.beatFlash = 0; hud.lockFlash = 0;
      hud.warpShow = 0; hud.warpLvl = 0; hud.warpLast = 0; hud.warpPop = 0;
      DL.Dogs.list.forEach(function (d, i) { if (d.id === e.dogId) selIndex = i; });
      try { DL.Storage.setLastDog(e.dogId); } catch (err) {}
    });
    // FLAP! hint after takeoff (not in a tutorial run: its flap stop teaches it)
    E.on('takeoff', function () { var w = G.world; hud.tutFlapUntil = G.tutorialActive && G.tutorialActive() ? -1 : (w ? w.runTime : 0) + 2.8; });
    E.on('flap', function () { hud.tutFlapUntil = -1; });
    // first-run tutorial: an early press shows WAIT FOR IT; after the flap stop, KEEP FLAPPING for a few seconds
    E.on('tutorial', function (e) {
      if (e.phase === 'wait') hud.tutWaitAt = uiT;
      if (e.phase === 'stop') hud.tutStopAt = uiT;
      if (e.phase === 'go' && e.kind === 'flap') hud.tutKeepUntil = uiT + 3.4;
    });
    E.on('runStart', function () { hud.tutWaitAt = -9; hud.tutKeepUntil = -1; });
    E.on('gaugeLock', function () { hud.lockFlash = 1; });
    // milestone channels: every milestone pulses its altimeter tick; the small ones (HIGH FLYER, ABOVE THE CLOUDS)
    // also get a HUD toast, SPACE / ORBIT / MOON SHOT get FX's big main banner instead (no toast on top of it)
    E.on('milestone', function (m) {
      hud.msPulse[m.id] = uiT;
      if (m.id === 'space' || m.id === 'orbit' || m.id === 'moon') return;
      // one toast at a time: a new milestone toast replaces the old one (it slides out) instead of stacking
      hud.toasts.forEach(function (o) { if (!o.out) o.out = uiT; });
      hud.toasts.push({ kind: 'milestone', label: m.label, sub: U.fmtAlt(m.alt) + ' altitude', t0: uiT, id: m.id }); if (hud.toasts.length > 3) hud.toasts.shift();
    });
    window.addEventListener('resize', function () { if (current === 'select') centerSelected(false); });
  };

  // fullscreen (top-right button, F key): the whole page, so the DOM menus come along. Hidden where the browser
  // has no fullscreen API for pages (iPhone Safari).
  var FS = {
    supported: function () { var d = document; return !!(d.fullscreenEnabled || d.webkitFullscreenEnabled); },
    active: function () { var d = document; return !!(d.fullscreenElement || d.webkitFullscreenElement); },
    toggle: function () {
      var d = document, de = d.documentElement;
      try {
        var pr = null;
        if (FS.active()) pr = d.exitFullscreen ? d.exitFullscreen() : d.webkitExitFullscreen && d.webkitExitFullscreen();
        else if (de.requestFullscreen) pr = de.requestFullscreen({ navigationUI: 'hide' });
        else if (de.webkitRequestFullscreen) de.webkitRequestFullscreen();
        if (pr && pr.catch) pr.catch(function () {});
      } catch (e) { /* refused (no user gesture / not allowed): nothing to do */ }
    }
  };
  UI.fullscreen = FS;
  function buildChrome() {
    if (!chrome) return;
    chrome.innerHTML = '';
    if (FS.supported()) {
      var fon = FS.active();
      var f = btn(fon ? SVG.exitFullscreen : SVG.fullscreen, 'icon-btn fs-btn', function () { FS.toggle(); }, fon ? 'Exit fullscreen (F)' : 'Fullscreen (F)');
      f.title = fon ? 'Exit fullscreen (F)' : 'Fullscreen (F)';
      chrome.appendChild(f);
    }
    var muted = DL.Audio && DL.Audio.isMuted();
    var m = btn(muted ? SVG.muted : SVG.sound, 'icon-btn' + (muted ? ' off' : ''), function () { DL.Audio.toggleMute(); }, muted ? 'Unmute sound (M)' : 'Mute sound (M)');
    m.title = muted ? 'Unmute (M)' : 'Mute (M)';
    chrome.appendChild(m);
    if (current === 'hud') {
      var p = btn(SVG.pause, 'icon-btn', function () { G.togglePause(); }, 'Pause (Esc)');
      p.title = 'Pause (Esc)';
      chrome.appendChild(p);
    }
  }

  function onInput(e) {
    var b = e.button;
    if (e.pad) setMode('pad');
    if (settingsUI) { settingsInput(b, e.up); return; }
    // ↑ / W share the 'action' button with SPACE (they flap in flight); in menus they move to the
    // previous item instead of activating the focused one (e.up)
    if (G.paused) {
      if (b === 'left' || (b === 'action' && e.up)) menuMove(pauseMenu, -1);
      else if (b === 'right' || b === 'down') menuMove(pauseMenu, 1);
      else if (b === 'action' || b === 'confirm') menuActivate(pauseMenu);
      return;
    }
    switch (current) {
      case 'title':
        if (b === 'left' || (b === 'action' && e.up)) menuMove(menu, -1);
        else if (b === 'right' || b === 'down') menuMove(menu, 1);
        else if (b === 'action' || b === 'confirm') menuActivate(menu);
        break;
      case 'select':
        if (b === 'left') moveSel(-1);
        else if (b === 'right') moveSel(1);
        else if (b === 'action' || b === 'confirm') launchSelected();
        else if (b === 'pause') G.toTitle();
        break;
      case 'results':
        if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
        if (uiT - shownT < 0.75) return; // don't let a flap mashed at touchdown skip the card (QA)
        if (b === 'action' || b === 'confirm') { sfx('click'); G.playAgain(); }
        else if (b === 'left') { sfx('click'); G.toSelect(); }
        else if (b === 'right') { sfx('click'); UI.show('scores', { from: 'results' }); }
        break;
      case 'scores':
        if (b === 'action' || b === 'confirm' || b === 'pause' || b === 'left') backFromScores();
        break;
    }
  }

  UI.show = function (name, data) {
    // a new screen (e.g. a run started from code) closes a settings card opened on the title
    if (settingsUI && settingsUI.from === 'title') { settingsUI = null; document.documentElement.classList.remove('modal-open'); overlay.innerHTML = ''; }
    var prev = current;
    current = name;
    shownT = uiT;
    layer.innerHTML = '';
    portraits = [];
    menu = null;
    resAnim = null;
    titleDog = null;
    root.className = 'screen-' + name;
    if (prev === 'hud' || name === 'hud' || !chrome.firstChild) buildChrome();
    if (name === 'title') buildTitle();
    else if (name === 'select') buildSelect();
    else if (name === 'results') buildResults(data || lastResult);
    else if (name === 'scores') buildScores(data);
    E.emit('uiScreen', { screen: name });
  };

  /* ------------------------------------------------------------ title */
  // logo contrail: a take-off swoosh (double vapour trail with puffs) climbing to a little red jet, with
  // festive fairy-light sparkles twinkling along it (the dogs fly off the Falkbuilt roof)
  function contrailSVG() {
    var cols = ['#ff4d6d', '#ffd60a', '#4cc9f0', '#80ed99', '#c77dff'];
    var P0 = [40, 150], P1 = [560, 150], P2 = [905, 34];
    function B(t, o) {
      var a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
      var x = a * P0[0] + b * P1[0] + c * P2[0], y = a * P0[1] + b * P1[1] + c * P2[1];
      var dx = 2 * (1 - t) * (P1[0] - P0[0]) + 2 * t * (P2[0] - P1[0]), dy = 2 * (1 - t) * (P1[1] - P0[1]) + 2 * t * (P2[1] - P1[1]);
      var l = Math.hypot(dx, dy) || 1;
      return [x - dy / l * (o || 0), y + dx / l * (o || 0), Math.atan2(dy, dx)];
    }
    function path(o, t1) {
      var d = '', i;
      for (i = 0; i <= 40; i++) { var q = B(i / 40 * t1, o); d += (i ? ' L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1); }
      return d;
    }
    var s = '<svg viewBox="0 0 1000 175" preserveAspectRatio="xMidYMid meet">' +
      '<defs><linearGradient id="ctg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.35" stop-color="#fff" stop-opacity="0.75"/><stop offset="1" stop-color="#fff" stop-opacity="1"/></linearGradient></defs>' +
      '<g class="trail" fill="none" stroke="url(#ctg)" stroke-linecap="round">' +
      '<path d="' + path(-11, 0.93) + '" stroke-width="13"/><path d="' + path(11, 0.93) + '" stroke-width="13"/></g><g class="puffs">';
    var i, q;
    for (i = 0; i < 13; i++) { // vapour puffs: bigger + softer toward the old end of the trail
      var k = i / 12; q = B(0.06 + k * 0.84, (i % 2 ? 1 : -1) * 6);
      s += '<circle cx="' + q[0].toFixed(1) + '" cy="' + q[1].toFixed(1) + '" r="' + (19 - k * 9).toFixed(1) + '" fill="#fff" opacity="' + (0.3 + k * 0.55).toFixed(2) + '"/>';
    }
    s += '</g>';
    for (i = 0; i < 11; i++) { // fairy-light sparkles strung along the trail
      q = B(0.1 + i * 0.075, i % 2 ? 22 : -22);
      var r = i % 3 === 0 ? 11 : 8;
      s += '<g class="bulb" style="animation-delay:' + (-(i * 0.41) % 1.6).toFixed(2) + 's"><path transform="translate(' + q[0].toFixed(1) + ' ' + q[1].toFixed(1) + ')" d="M0 ' + (-r * 1.6) + ' L' + (r * 0.4) + ' ' + (-r * 0.4) + ' L' + (r * 1.6) + ' 0 L' + (r * 0.4) + ' ' + (r * 0.4) + ' L0 ' + (r * 1.6) + ' L' + (-r * 0.4) + ' ' + (r * 0.4) + ' L' + (-r * 1.6) + ' 0 L' + (-r * 0.4) + ' ' + (-r * 0.4) + ' Z" fill="' + cols[i % cols.length] + '"/></g>';
    }
    // the little jet at the head of the contrail (red, white maple leaf on the tail)
    q = B(1, 0);
    s += '<g class="jet" transform="translate(' + q[0].toFixed(1) + ' ' + q[1].toFixed(1) + ') rotate(' + (q[2] * 180 / Math.PI).toFixed(1) + ')">' +
      '<path d="M-58 -2 L-74 -30 L-60 -30 L-36 -6 Z" fill="#c1121f" stroke="#13203f" stroke-width="5" stroke-linejoin="round"/>' +
      '<path d="M-14 2 L-40 34 L-22 34 L18 4 Z" fill="#9d1c27" stroke="#13203f" stroke-width="5" stroke-linejoin="round"/>' +
      '<path d="M-66 -9 Q-20 -15 34 -9 Q58 -6 62 0 Q58 6 34 9 Q-20 15 -66 8 Z" fill="#ef4655" stroke="#13203f" stroke-width="5" stroke-linejoin="round"/>' +
      '<path d="M22 -7 Q44 -6 52 -1 L22 -1 Z" fill="#bde4ff"/>' +
      '<path d="M-60 -2 L-30 -3" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity="0.7"/>' +
      '<path d="M-16 -4 L18 -32 L32 -32 L8 -2 Z" fill="#ef4655" stroke="#13203f" stroke-width="5" stroke-linejoin="round"/>' +
      '<path transform="translate(-62 -19) scale(0.28)" d="M0 -26 L5 -14 L12 -18 L10 -4 L20 -8 L16 2 L24 6 L6 12 L8 22 L0 16 L-8 22 L-6 12 L-24 6 L-16 2 L-20 -8 L-10 -4 L-12 -18 L-5 -14 Z" fill="#fff"/>' +
      '</g>';
    return s + '</svg>';
  }
  // pilot wings flanking FLIGHT (aviator badge): a fan of gold primary feathers under a shoulder covert;
  // the left one is mirrored inside the SVG so CSS can pivot both at the root
  function wingSVG(side) {
    var s = '<svg class="wing ' + side + '" viewBox="0 0 220 110" aria-hidden="true"><g' + (side === 'left' ? ' transform="translate(220 0) scale(-1 1)"' : '') + '>' +
      '<defs><linearGradient id="wg' + side + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff6c2"/><stop offset="0.45" stop-color="#ffd60a"/><stop offset="1" stop-color="#d69e00"/></linearGradient></defs>' +
      '<g stroke="#13203f" stroke-width="5.5" stroke-linejoin="round" fill="url(#wg' + side + ')">';
    for (var i = 6; i >= 0; i--) { // bottom (short) feathers first, the long top one overlaps
      var ang = -15 + i * 6.2, len = 208 - i * 17, hw = 10;
      s += '<path transform="translate(14 62) rotate(' + ang.toFixed(1) + ')" d="M0 ' + (-hw) + ' L' + (len - 30) + ' ' + (-hw) + ' Q' + len + ' ' + (-hw + 1) + ' ' + len + ' 2 Q' + (len - 12) + ' ' + hw + ' ' + (len - 34) + ' ' + hw + ' L0 ' + hw + ' Z"/>';
    }
    s += '<path d="M6 44 Q50 30 104 40 Q86 58 54 70 Q22 80 6 74 Q-2 60 6 44 Z"/></g>' +
      '<path d="M18 50 Q52 40 88 44" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity="0.8"/>' +
      '<path d="M30 46 l7 0 M48 44 l7 0" stroke="rgba(120,80,0,0.4)" stroke-width="3" stroke-linecap="round"/>' +
      '</g></svg>';
    return s;
  }
  function keyHint(label) { return touchMode ? '<span class="kbd tap">TAP</span>' : inputMode === 'mouse' ? mouseHint('left') : inputMode === 'pad' ? '<span class="kbd">A</span>' : '<span class="kbd">' + label + '</span>'; }
  // a little mouse with the left button lit + CLICK
  function mouseHint() {
    var l = true, on = '#ffc300', off = '#ffffff';
    return '<span class="kbd mouse"><svg viewBox="0 0 14 20" width="10" height="14" aria-hidden="true">' +
      '<path d="M7 1 H5 A4 4 0 0 0 1 5 V8 H7 Z" fill="' + (l ? on : off) + '"/><path d="M7 1 H9 A4 4 0 0 1 13 5 V8 H7 Z" fill="' + (l ? off : on) + '"/>' +
      '<rect x="1" y="1" width="12" height="18" rx="6" fill="none" stroke="currentColor" stroke-width="1.6"/>' +
      '<path d="M1 8 H13 M7 1 V8" stroke="currentColor" stroke-width="1.4"/></svg>' + 'CLICK</span>';
  }

  function buildTitle() {
    var s = el('div', 'screen title');
    s.appendChild(el('div', 'title-vignette'));
    var hero = el('div', 'hero');
    var logo = el('h1', 'logo');
    logo.setAttribute('aria-label', 'Falkbuilt Flight');
    var html = '<span class="contrail" aria-hidden="true">' + contrailSVG() + '</span><span class="l1">', n = 0;
    'FALKBUILT'.split('').forEach(function (c) { html += '<span class="ch w1" style="--i:' + (n++) + '">' + c + '</span>'; });
    html += '</span><span class="l2">' + wingSVG('left');
    'FLIGHT'.split('').forEach(function (c) { html += '<span class="ch w2" style="--i:' + (n++) + '">' + c + '</span>'; });
    logo.innerHTML = html + wingSVG('right') + '</span>';
    hero.appendChild(logo);
    hero.appendChild(el('div', 'ribbon', '<span>A Calgary Dog Launch</span>'));
    hero.appendChild(el('div', 'tagline', 'The newest Falkers on the crew are launching off the Falkbuilt factory roof. <b>How far can your pup fly?</b>'));
    s.appendChild(hero);

    var how = el('div', 'howto');
    [['1', 'PUSH', keyHint('TAP') + ' in the gold zone'], ['2', 'JUMP', keyHint('TAP') + ' at the ramp lip'], ['3', 'FLY', keyHint('TAP') + ' to flap']].forEach(function (h) {
      how.appendChild(el('div', 'step', '<b class="num">' + h[0] + '</b><div><div class="st">' + h[1] + '</div><div class="sd">' + h[2] + '</div></div>'));
    });
    s.appendChild(how);

    var row = el('div', 'row');
    var play = btn('<span>PLAY</span>', 'primary big', function () { G.toSelect(); }, 'Play');
    var top = btn('<span class="ico">' + SVG.trophy + '</span><span>TOP 10</span>', 'ghost', function () { UI.show('scores', { from: 'title' }); }, 'Top 10 scoreboard');
    // replay the first-run tutorial: clear the saved flag and go pick a dog (the next run stops time twice again)
    var tut = btn('<span class="ico">' + SVG.hardhat + '</span><span>TUTORIAL</span>', 'ghost', function () {
      try { DL.Storage.set('tutorial', 0); } catch (e) {}
      G.toSelect();
    }, 'Replay the tutorial on your next flight');
    var set = btn('<span class="ico">' + SVG.gear + '</span><span>SETTINGS</span>', 'ghost', function () { UI.showSettings('title'); }, 'Comfort and accessibility settings');
    row.appendChild(play); row.appendChild(top); row.appendChild(tut); row.appendChild(set);
    s.appendChild(row);
    menu = setMenu([play, top, tut, set], 0);

    var info = el('div', 'chips');
    var best = DL.Storage.getBest(), today = DL.Storage.getTodayTotal();
    info.appendChild(el('div', 'chip gold', '<span class="ico">' + SVG.trophy + '</span>' + (best > 0 ? 'Best <b>' + U.fmtKm(best) + '</b>' : 'No record yet')));
    info.appendChild(el('div', 'chip', '<span class="ico paw">' + SVG.paw + '</span><b>' + today + '</b>&nbsp;flight' + (today === 1 ? '' : 's') + ' today'));
    s.appendChild(info);
    s.appendChild(el('div', 'hint', touchMode ? 'Tap PLAY to start' : inputMode === 'mouse' ? 'Click PLAY to start &middot; <span class="kbd">M</span> mute &middot; <span class="kbd">ESC</span> pause &middot; a Falkbuilt crew production' : '<span class="kbd">SPACE</span> start &middot; <span class="kbd">M</span> mute &middot; <span class="kbd">ESC</span> pause &middot; a Falkbuilt crew production'));
    // the build id (<meta name="build">, tools/stamp.mjs): which version this is, e.g. after a push
    var build = DL.Update && DL.Update.build;
    s.appendChild(el('div', 'credit', 'Music: <i>Ride of the Valkyries</i> (Wagner), performed under Philip Milman &middot; CC BY 3.0' +
      (build ? ' &middot; <span class="build">v ' + build + '</span>' : '')));

    // a dog that loops across the sky
    var dc = el('canvas', 'title-dog');
    s.appendChild(dc);
    titleDog = { canvas: dc, t: 0 };

    s.addEventListener('click', function (e) {
      if (e.target === s || e.target.classList.contains('title-vignette') || e.target.closest('.hero')) { unlock(); sfx('click'); G.toSelect(); }
    });
    layer.appendChild(s);
  }

  /* ------------------------------------------------------------ select */
  var STAT_NAMES = { speed: 'Speed', flight: 'Flight', bounce: 'Bounce', stamina: 'Stamina' };
  function buildSelect() {
    var s = el('div', 'screen select');
    var head = el('div', 'sel-head');
    head.appendChild(el('h2', 'h', 'Pick your Falker'));
    head.appendChild(el('div', 'sub', 'Meet the newest Falkers on the crew &mdash; every pup flies a little differently'));
    s.appendChild(head);
    var wrap = el('div', 'dog-wrap');
    var grid = el('div', 'dog-grid');
    grid.setAttribute('role', 'listbox');
    DL.Dogs.list.forEach(function (d, i) {
      var c = el('div', 'dog-card' + (i === selIndex ? ' sel' : ''));
      c.setAttribute('role', 'option');
      c.style.setProperty('--cape', d.cape);
      var pw = el('div', 'pwrap');
      var cv = el('canvas', 'portrait');
      pw.appendChild(cv);
      pw.appendChild(el('div', 'go-tag', 'LAUNCH &#9654;'));
      c.appendChild(pw);
      c.appendChild(el('div', 'dname', esc(d.name)));
      c.appendChild(el('div', 'breed', esc(d.breed)));
      c.appendChild(el('div', 'dblurb', esc(d.blurb)));
      var st = el('div', 'stats');
      ['speed', 'flight', 'bounce', 'stamina'].forEach(function (k) {
        var r = d.ratings[k] || 1, bar = '';
        for (var j = 0; j < 5; j++) bar += '<i class="' + (j < r ? 'on' : '') + '"></i>';
        st.appendChild(el('div', 'stat', '<span class="sl">' + STAT_NAMES[k] + '</span><span class="bar">' + bar + '</span>'));
      });
      c.appendChild(st);
      var n = DL.Storage.getTodayFlights(d.id), best = DL.Storage.getDogBest(d.id);
      var foot = el('div', 'card-foot');
      foot.appendChild(el('div', 'today', '<span class="ico paw">' + SVG.paw + '</span><b>' + n + '</b>&nbsp;flight' + (n === 1 ? '' : 's') + ' today'));
      foot.appendChild(el('div', 'dbest', best > 0 ? 'Best <b>' + U.fmtKm(best) + '</b>' : 'No record yet'));
      c.appendChild(foot);
      c.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse' && selIndex !== i) { selIndex = i; moveSel(0, true); } });
      c.addEventListener('click', function (e) {
        e.stopPropagation(); unlock();
        if (lastPointerType !== 'mouse' && i !== selIndex) { selIndex = i; moveSel(0); return; }
        selIndex = i; launchSelected();
      });
      grid.appendChild(c);
      portraits.push({ canvas: cv, id: d.id, i: i, kind: 'card' });
    });
    wrap.appendChild(grid);
    s.appendChild(wrap);
    var dots = el('div', 'dots');
    DL.Dogs.list.forEach(function (d, i) { var dt = el('i', i === selIndex ? 'on' : ''); dt.addEventListener('click', function (e) { e.stopPropagation(); selIndex = i; moveSel(0); }); dots.appendChild(dt); });
    s.appendChild(dots);
    var row = el('div', 'row');
    row.appendChild(btn('&#9664; BACK', 'ghost', function () { G.toTitle(); }, 'Back to title'));
    var go = btn('', 'primary big launch', function () { launchSelected(); }, 'Launch selected dog');
    row.appendChild(go);
    s.appendChild(row);
    s.appendChild(el('div', 'hint', touchMode ? 'Swipe to browse &middot; tap a dog to pick' : inputMode === 'mouse' ? 'Click a dog to launch' : '<span class="kbd">&larr;</span> <span class="kbd">&rarr;</span> choose &middot; <span class="kbd">SPACE</span> launch &middot; <span class="kbd">ESC</span> back'));
    layer.appendChild(s);
    var scrollT = null;
    grid.addEventListener('scroll', function () {
      if (!isCarousel()) return;
      clearTimeout(scrollT);
      scrollT = setTimeout(function () {
        // the select screen may be gone (a dog was launched mid-scroll): a detached grid measures 0 and
        // would snap the selection back to dog 0
        if (current !== 'select' || !grid.isConnected) return;
        var cards = grid.querySelectorAll('.dog-card'), mid = grid.scrollLeft + grid.clientWidth / 2, bi = selIndex, bd = 1e9;
        for (var i = 0; i < cards.length; i++) { var c = cards[i], cm = c.offsetLeft + c.offsetWidth / 2, dd = Math.abs(cm - mid); if (dd < bd) { bd = dd; bi = i; } }
        if (bi !== selIndex) { selIndex = bi; moveSel(0, true, true); }
      }, 90);
    }, { passive: true });
    moveSel(0, true);
    drawPortraits(0, true);
    setTimeout(function () { centerSelected(false); }, 0);
  }
  function isCarousel() { var g = layer.querySelector('.dog-grid'); return !!g && g.scrollWidth > g.clientWidth + 4; }
  function centerSelected(smooth) {
    var g = layer.querySelector('.dog-grid'); if (!g) return;
    var c = g.querySelectorAll('.dog-card')[selIndex]; if (!c) return;
    if (g.scrollWidth > g.clientWidth + 4) {
      var target = c.offsetLeft + c.offsetWidth / 2 - g.clientWidth / 2;
      try { g.scrollTo({ left: target, behavior: smooth ? 'smooth' : 'auto' }); } catch (e) { g.scrollLeft = target; }
    }
  }
  function moveSel(d, silent, noScroll) {
    var n = DL.Dogs.list.length;
    selIndex = (selIndex + d + n) % n;
    if (!silent) sfx('select');
    var cards = layer.querySelectorAll('.dog-card');
    for (var i = 0; i < cards.length; i++) { cards[i].classList.toggle('sel', i === selIndex); cards[i].setAttribute('aria-selected', i === selIndex ? 'true' : 'false'); }
    var dots = layer.querySelectorAll('.dots i');
    for (var j = 0; j < dots.length; j++) dots[j].classList.toggle('on', j === selIndex);
    var go = layer.querySelector('.btn.launch');
    if (go) go.innerHTML = 'LAUNCH ' + esc(DL.Dogs.list[selIndex].name.toUpperCase()) + ' &#9654;';
    if (!noScroll) centerSelected(true);
  }
  function launchSelected() {
    var d = DL.Dogs.list[selIndex];
    sfx('select');
    G.startRun(d.id, { player: true });
  }
  function drawPortraits(t, all) {
    for (var i = 0; i < portraits.length; i++) {
      var p = portraits[i];
      var active = p.kind !== 'card' || p.i === selIndex;
      if (!all && !active && (Math.floor(t * 60) + i) % 4) continue;
      try {
        DL.Dogs.drawPortrait(p.canvas, p.id, { t: t + i * 0.7, flap: active ? 0.5 + 0.5 * Math.sin(t * 7 + i) : 0.15, mode: p.mode });
      } catch (e) { if (!p.err) { p.err = 1; console.error(e); } }
    }
  }

  /* ------------------------------------------------------------ results */
  var ENDINGS = {
    landed: ['TOUCHDOWN!', 'Safe landing in the snow'],
    splat: ['SPLAT!', 'Face-first into a snow hole'],
    roof: ['SPLAT!', 'Missed the jump: straight off the roof'],
    roofEarly: ['SPLAT!', 'Jumped too early: straight off the roof'],
    mud: ['STUCK!', 'Bogged down in the mud'],
    kaboom: ['KABOOM!', 'Meteor impact crater'],
    timeout: ['STILL FLYING!', 'Out of time']
  };
  // Falker rank (Falkbuilt employees are "Falkers") by distance, plus a crew quip per ending
  var FALKER_RANKS = [[0, 'Falker Intern'], [12, 'Apprentice Falker'], [30, 'Journeyman Falker'], [60, 'Senior Falker'], [110, 'Falker Legend'], [182, 'Chief Falker of the Rockies']];
  function falkerRank(dist) {
    var km = U.toKm(dist || 0), i = 0;
    while (i + 1 < FALKER_RANKS.length && km >= FALKER_RANKS[i + 1][0]) i++;
    return { title: FALKER_RANKS[i][1], level: i, next: FALKER_RANKS[i + 1] || null, km: km };
  }
  UI.falkerRank = falkerRank;
  var QUIPS = {
    landed: ['Stuck the landing. Nothing went sideways today &mdash; the crew is suspicious.', 'Clean touchdown. The Falkers on the roof want that on the safety poster.', 'Smooth landing. Somebody check the dog for a hard-hat sticker.'],
    roof: ['No jump, no flight. The roof crew is already drawing a chalk outline in the snow.', 'Gravity: 1, Falker: 0. Hit the jump next time!', 'That was a drop, not a launch. Time the jump at the lip!'],
    splat: ['Ice hole 1, Falker 0. Back to the drawing board!', 'Face-first, tail up. A classic Falker move.', 'Splash! Maintenance says the hole was there before the dog. Probably.'],
    mud: ['Stuck in the mud. The crew is fetching a very long rope.', 'Mud from ears to tail. Hose the dog down before it gets in the truck.', 'Bogged down. Somebody call a tow truck for the dog.'],
    kaboom: ['That is not a landing, that is a renovation. A true Falk-tastrophe.', 'The crater has been added to the site plan.', 'Meteor-grade arrival. The incident report needs a second page.'],
    timeout: ['Still flying! Someone tell HR this dog is technically still on the clock.', 'Out of time, not out of altitude. Falkers never really land.']
  };
  function quipFor(r) {
    var list = (r.cause === 'roof' && QUIPS.roof) || (r.cause === 'mud' && QUIPS.mud) || QUIPS[r.ending] || QUIPS.landed, h = Math.floor((r.dist || 0) * 7 + (r.presents || 0) * 13 + (r.runTime || 0) * 31);
    return list[Math.abs(h) % list.length];
  }
  // "What happened -> Try this": one specific line about why the run ended (result.why from game.js) + one tip
  function whyFor(r) {
    var y = r.why || {}, n = y.flapsLeft || 0, aw = UI.actionWord().toLowerCase();
    if (r.cause === 'roof') {
      if (r.jumpQuality === 'early') return ['Jumped ' + (y.earlyMs > 0 ? '~' + y.earlyMs + ' ms ' : '') + 'too early: no lift-off, straight off the roof.', 'Wait for the ring to close on the key: press in the green band (gold = PERFECT).'];
      if (y.lateMs != null && y.lateMs < 1500) return ['Pressed ' + y.lateMs + ' ms after the lip: the dog had already dropped off.', 'Press a moment sooner, as the ring closes on the key.'];
      return ['No jump pressed: the dog rode straight off the lip.', 'Press ' + aw + ' when JUMP! shows and the ring closes on the key.'];
    }
    if (r.ending === 'splat') {
      var mud = r.cause === 'mud', spot = mud ? 'a mud patch' : 'an ice hole';
      var what = y.slide ? 'Slid along the snow into ' + spot + '.' : 'Came down right in ' + spot + '.';
      if (n < 1) return [what + ' No stamina left to hop.', 'Grab gifts to refill stamina and keep a flap for the landing.'];
      return [what, 'Flap when HOP! shows: one flap hops over the ' + (mud ? 'mud.' : 'hole.')];
    }
    if (r.ending === 'kaboom') {
      var f = y.meteorFlaps || 0;
      return ['Burned up on re-entry' + (f ? ' after ' + f + ' of ' + CFG.METEOR_FLAPS + ' cooling flaps.' : '.'),
        n < 1 ? 'Save ' + CFG.METEOR_FLAPS + ' flaps of stamina for the way down from space.' : 'Flap ' + CFG.METEOR_FLAPS + '\u00d7 as soon as METEOR! shows, or flap while falling to stay cool.'];
    }
    if (r.ending === 'timeout') return ['Still flying when time ran out (old score).', 'There is no time limit any more: fly as far as you can!'];
    if (y.blackouts) return ['Ran out of air in space and dozed off.', 'The helmet tank lasts ' + CFG.OXYGEN_TIME + ' s: head back down before the AIR bar runs out.'];
    if (n < 1) return ['Out of stamina: glided down and slid to a stop.', 'Grab gifts for stamina, and flap before you touch the snow.'];
    return ['Slid to a stop with ' + n + ' flap' + (n === 1 ? '' : 's') + ' still left.', 'Flap on the way down: every flap buys more air time.'];
  }
  UI.whyFor = whyFor;
  function townTrack(dist) {
    var km = U.toKm(dist), P = CFG.SIGNPOSTS, prev = { km: 0, name: 'Falkbuilt' }, next = null;
    for (var i = 0; i < P.length; i++) { if (P[i].home) continue; if (P[i].km <= km) prev = P[i]; else { next = P[i]; break; } }
    return { prev: prev, next: next, km: km, k: next ? U.clamp((km - prev.km) / (next.km - prev.km), 0, 1) : 1 };
  }
  function buildResults(r) {
    if (!r) return;
    var s = el('div', 'screen results');
    var card = el('div', 'card result-card end-' + r.ending);
    card.appendChild(el('div', 'snowcap'));
    card.appendChild(el('div', 'brand-tag', 'FALKBUILT FLIGHT'));
    var head = el('div', 'rc-head');
    var pc = el('canvas', 'rc-dog');
    head.appendChild(pc);
    portraits.push({ canvas: pc, id: r.dogId, i: 0, kind: 'result' });
    var end = (r.cause === 'roof' && (r.jumpQuality === 'early' ? ENDINGS.roofEarly : ENDINGS.roof)) || (r.cause === 'mud' && ENDINGS.mud) || ENDINGS[r.ending] || ENDINGS.landed;
    var roof = r.cause === 'roof', why = whyFor(r);
    head.appendChild(el('div', 'rc-title', '<div class="ending ' + r.ending + '"><span class="eico">' + (ENDING_ICON[r.ending] || '') + '</span>' + end[0] + '</div><div class="ending-sub">' + esc(r.dogName) + ' &middot; ' + esc(why[0]) + '</div>'));
    card.appendChild(head);
    card.appendChild(el('div', 'why', '<span class="try">Try this</span>' + esc(why[1])));

    var dist = el('div', 'dist', '<span class="num">0.00</span><span class="unit">km</span>');
    dist.setAttribute('aria-label', U.fmtKm(r.dist));
    card.appendChild(dist);
    var badges = el('div', 'badges');
    if (roof) badges.appendChild(el('div', 'rankpill muted stamp', 'No take-off yet &mdash; make the jump!'));
    else if (r.isBest) badges.appendChild(el('div', 'newbest stamp', '&#9733; NEW BEST! &#9733;'));
    else if (r.rank) badges.appendChild(el('div', 'rankpill stamp', 'Rank <b>#' + r.rank + '</b> in your Top 10'));
    else badges.appendChild(el('div', 'rankpill muted stamp', 'Not in the Top 10 yet'));
    var fr = falkerRank(r.dist);
    badges.appendChild(el('div', 'falker-rank stamp lv' + fr.level, '<span class="hh">' + SVG.hardhat + '</span><span><small>Falker rank</small><b>' + fr.title + '</b></span>'));
    card.appendChild(badges);
    card.appendChild(el('div', 'quip', '&ldquo;' + quipFor(r) + '&rdquo;'));

    var tt = townTrack(r.dist);
    var town = el('div', 'town-track');
    town.innerHTML = '<div class="tt-labels"><span>' + esc(tt.prev.name) + '</span><span>' + (tt.next ? esc(tt.next.name) : 'The Pacific!') + '</span></div>' +
      '<div class="tt-bar"><i style="width:' + (tt.k * 100).toFixed(1) + '%"></i><b style="left:' + (tt.k * 100).toFixed(1) + '%"></b></div>' +
      '<div class="tt-sub">' + (tt.next ? (tt.next.km - tt.km).toFixed(1) + ' km short of ' + esc(tt.next.name) : 'Past ' + esc(tt.prev.name)) + '</div>';
    card.appendChild(town);

    var g = el('div', 'grid');
    function cell(icon, k, v) { g.appendChild(el('div', 'cell', '<i class="ci">' + icon + '</i><div><span>' + k + '</span><b>' + v + '</b></div>')); }
    cell(SVG.alt, 'Max altitude', U.fmtAlt(r.maxAlt));
    cell(SVG.speed, 'Top speed', UI.fmtSpeed(r.maxSpeed));
    cell(SVG.clock, 'Air time', (r.airTime || 0).toFixed(1) + ' s');
    cell(SVG.gift, 'Presents', r.presents || 0);
    var jq = (r.jumpQuality || 'none'), jt = r.jumpTier || jq;
    var jpct = jq === 'good' && r.jumpAcc != null ? ' <small>' + Math.round(r.jumpAcc * 100) + '%</small>' : '';
    cell(SVG.ski, 'Jump', '<em class="jq ' + jq + ' ' + jt + '">' + jt.toUpperCase() + '</em>' + jpct + (r.sweet ? ' <em class="jq sweet">+SWEET</em>' : '') + (r.assist ? ' <small class="assist">' + (r.assist === 'forgiven' ? 'held' : 'assist') + '</small>' : ''));
    cell(SVG.bounce, 'Bounces', (r.bounces || 0) + '');
    card.appendChild(g);

    var ms = el('div', 'milestones');
    var got = r.milestones || [];
    CFG.MILESTONES.forEach(function (m) { ms.appendChild(el('span', 'ms' + (got.indexOf(m.id) >= 0 ? ' on' : ''), '&#9733; ' + m.label)); });
    card.appendChild(ms);

    var nt;
    // no celebratory copy for a run that never left the roof (a first-ever 0.85 km roof miss is technically a record)
    if (roof) nt = r.best > r.dist ? 'Your best flight: <b>' + U.fmtKm(r.best) + '</b>. Jump at the lip to beat it!' : 'Make the jump at the lip to really fly!';
    else if (r.isBest) nt = 'New record! ' + (r.prevBest > 0 ? 'You beat your old best by <b>' + fmtGap(r.dist - r.prevBest) + '</b>.' : 'The board is yours.');
    else if (r.next) nt = '<b>' + fmtGap(r.next.dist - r.dist) + '</b> to beat <b>#' + r.next.rank + '</b> (' + U.fmtKm(r.next.dist) + ')';
    else nt = 'Top spot: <b>' + U.fmtKm(r.best) + '</b>';
    card.appendChild(el('div', 'next', '<span class="tgt">&#9678;</span> ' + nt));

    var meta = el('div', 'meta');
    if (r.rank) {
      var nb = el('div', 'namebox');
      var cur = DL.Storage.getPlayerName();
      nb.innerHTML = '<label for="pilotName">Sign the board</label>';
      var inp = el('input', 'name-in');
      inp.id = 'pilotName'; inp.type = 'text'; inp.maxLength = 12; inp.placeholder = 'Your name'; inp.value = cur; inp.autocomplete = 'off'; inp.spellcheck = false;
      inp.setAttribute('enterkeyhint', 'done');
      var ok = el('span', 'saved', cur ? '&#10003;' : '');
      function save() {
        var n = DL.Storage.setPlayerName(inp.value);
        DL.Storage.renameScore(DL.Storage.lastEntryTs, n);
        ok.innerHTML = n ? '&#10003; saved' : '';
        ok.classList.remove('flash'); void ok.offsetWidth; ok.classList.add('flash');
      }
      inp.addEventListener('keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); save(); inp.blur(); }
      });
      inp.addEventListener('keyup', function (e) { e.stopPropagation(); });
      inp.addEventListener('change', save);
      inp.addEventListener('blur', save);
      inp.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
      nb.appendChild(inp); nb.appendChild(ok);
      meta.appendChild(nb);
    }
    card.appendChild(meta);
    meta.appendChild(el('div', 'today', '<span class="ico paw">' + SVG.paw + '</span>' + esc(r.dogName) + ' has flown <b>' + (r.todayFlights || 0) + '</b> time' + (r.todayFlights === 1 ? '' : 's') + ' today'));
    var row = el('div', 'row actions');
    row.appendChild(btn('FLY AGAIN', 'primary', function () { G.playAgain(); }, 'Fly again'));
    row.appendChild(btn('CHANGE DOG', '', function () { G.toSelect(); }, 'Change dog'));
    row.appendChild(btn('<span class="ico">' + SVG.trophy + '</span>TOP 10', '', function () { UI.show('scores', { from: 'results' }); }, 'Top 10'));
    card.appendChild(row);
    row.appendChild(el('div', 'hint', inputMode === 'touch' ? 'Tap outside the card to fly again' : inputMode === 'mouse' ? 'Click outside the card to fly again' : '<span class="kbd">SPACE</span> fly again &middot; <span class="kbd">&larr;</span> change dog &middot; <span class="kbd">&rarr;</span> top 10'));
    // tap / click anywhere outside the card = FLY AGAIN (after the same 0.75 s guard as the hotkeys)
    s.addEventListener('click', function (e) {
      if (e.target !== s || current !== 'results' || uiT - shownT < 0.75) return;
      unlock(); sfx('click'); G.playAgain();
    });
    if (r.isBest && !roof) {
      var cf = el('div', 'confetti');
      var cols = ['#ffd60a', '#ff4d6d', '#4cc9f0', '#80ed99', '#ffffff', '#c77dff'];
      for (var i = 0; i < 46; i++) {
        var p = el('i');
        p.style.cssText = 'left:' + (Math.random() * 100).toFixed(1) + '%;background:' + cols[i % cols.length] + ';animation-delay:' + (1.05 + Math.random() * 0.9).toFixed(2) + 's;animation-duration:' + (1.8 + Math.random() * 1.6).toFixed(2) + 's;--dx:' + Math.round(Math.random() * 120 - 60) + 'px;--rot:' + Math.round(Math.random() * 720 - 360) + 'deg';
        cf.appendChild(p);
      }
      card.appendChild(cf);
    }
    s.appendChild(card);
    layer.appendChild(s);
    resAnim = { t: 0, dur: U.clamp(0.6 + U.toKm(r.dist) / 80, 0.7, 1.4), target: r.dist, el: dist.querySelector('.num'), lastTick: 0, done: false };
    drawPortraits(0, true);
  }

  /* ------------------------------------------------------------ scores */
  function backFromScores() { UI.show(scoresFrom === 'results' && lastResult ? 'results' : 'title', lastResult); }
  function buildScores(data) {
    scoresFrom = (data && data.from) || 'title';
    var s = el('div', 'screen scores');
    var card = el('div', 'card score-card');
    card.appendChild(el('div', 'snowcap'));
    card.appendChild(el('h2', 'h', '<span class="ico big">' + SVG.trophy + '</span>Top 10 Flights'));
    var scores = DL.Storage.getScores();
    var t = el('table', 'board');
    var thead = '<thead><tr><th class="c-rank">#</th><th>Falker</th><th>Dog</th><th class="c-num">Distance</th><th class="c-num c-alt">Altitude</th><th class="c-end">End</th><th class="c-date">Date</th></tr></thead>';
    var body = '<tbody>';
    if (!scores.length) body += '<tr><td colspan="7" class="empty">No flights yet &mdash; go launch a dog!</td></tr>';
    scores.forEach(function (sc, i) {
      var mine = DL.Storage.lastEntryTs && sc.ts === DL.Storage.lastEntryTs;
      var dog = DL.Dogs.get(sc.dogId);
      var medal = i < 3 ? '<span class="medal m' + (i + 1) + '">' + (i + 1) + '</span>' : (i + 1);
      body += '<tr class="' + (mine ? 'mine' : '') + '" style="--d:' + (i * 0.04).toFixed(2) + 's"><td class="c-rank">' + medal + '</td><td class="c-name">' + (sc.name ? esc(sc.name) : '<span class="anon">Falker</span>') + '</td><td class="c-dog"><span class="dot" style="background:' + (dog.cape || '#fff') + '"></span>' + esc(sc.dogName || dog.name) + '</td><td class="c-num"><b>' + U.fmtKm(sc.dist) + '</b></td><td class="c-num c-alt">' + U.fmtAlt(sc.alt || 0) + '</td><td class="c-end"><span class="end-tag ' + esc(sc.ending || 'landed') + '" title="' + esc(sc.ending || '') + '">' + (ENDING_ICON[sc.ending] || '') + '</span></td><td class="c-date">' + fmtDate(sc.date) + '</td></tr>';
    });
    t.innerHTML = thead + body + '</tbody>';
    var tw = el('div', 'board-wrap'); tw.appendChild(t);
    card.appendChild(tw);

    // today's flights per dog
    card.appendChild(el('div', 'sec', 'Today’s flights'));
    var strip = el('div', 'today-strip');
    DL.Dogs.list.forEach(function (d, i) {
      var n = DL.Storage.getTodayFlights(d.id);
      var c = el('div', 'tf' + (n ? '' : ' zero'));
      var cv = el('canvas', 'tf-dog');
      c.appendChild(cv);
      c.appendChild(el('div', 'tf-n', '<b>' + n + '</b>'));
      c.appendChild(el('div', 'tf-name', esc(d.name)));
      strip.appendChild(c);
      portraits.push({ canvas: cv, id: d.id, i: i, kind: 'mini' });
    });
    card.appendChild(strip);

    var row = el('div', 'row');
    var back = btn('&#9664; BACK', 'primary', function () { backFromScores(); }, 'Back');
    row.appendChild(back);
    if (scores.length) {
      var armed = false, rb;
      rb = btn('RESET', 'danger small', function () {
        if (!armed) { armed = true; rb.innerHTML = 'SURE? TAP AGAIN'; setTimeout(function () { if (armed && rb.isConnected) { armed = false; rb.innerHTML = 'RESET'; } }, 2600); return; }
        DL.Storage.clearScores(); UI.show('scores', { from: scoresFrom });
      }, 'Reset scoreboard');
      row.appendChild(rb);
    }
    card.appendChild(row);
    card.appendChild(el('div', 'hint', inputMode !== 'keys' ? '' : '<span class="kbd">SPACE</span> / <span class="kbd">ESC</span> back'));
    s.appendChild(card);
    layer.appendChild(s);
    drawPortraits(0, true);
  }

  /* ------------------------------------------------------------ pause */
  function togglePauseOverlay(on, focusIdx) {
    if (settingsUI && settingsUI.from === 'pause') { if (on) return; settingsUI = null; document.documentElement.classList.remove('modal-open'); }
    overlay.innerHTML = '';
    pauseMenu = null;
    if (!on) return;
    var s = el('div', 'screen pause');
    var card = el('div', 'card pause-card');
    card.appendChild(el('div', 'snowcap'));
    card.appendChild(el('div', 'pause-brand', 'Falkbuilt Flight &middot; A Calgary Dog Launch'));
    card.appendChild(el('h2', 'h', '<span class="flake">' + SVG.snow + '</span>Paused'));
    var w = G.world;
    if (w && (G.state === 'flight' || G.state === 'end')) card.appendChild(el('div', 'pause-run', esc(w.dog.name) + ' &middot; <b>' + U.fmtKm(Math.max(0, w.player.x)) + '</b> &middot; ' + U.fmtAlt(w.player.y) + ' up'));
    var col = el('div', 'col');
    var muted = DL.Audio.isMuted();
    var items = [
      btn('&#9654; RESUME', 'primary', function () { G.setPaused(false); }, 'Resume'),
      btn('&#8635; RESTART', '', function () { G.setPaused(false); G.playAgain(); }, 'Restart run'),
      btn((muted ? SVG.muted : SVG.sound) + (muted ? ' SOUND OFF' : ' SOUND ON'), 'iconlabel', function () { DL.Audio.toggleMute(); }, 'Toggle sound'),
      btn(SVG.gear + ' SETTINGS', 'iconlabel', function () { UI.showSettings('pause'); }, 'Comfort and accessibility settings'),
      btn('QUIT TO TITLE', 'ghost', function () { G.quitToTitle(); }, 'Quit to title')
    ];
    items.forEach(function (b) { col.appendChild(b); });
    card.appendChild(col);
    pauseMenu = setMenu(items, focusIdx || 0);
    var ctl = el('div', 'controls');
    ctl.innerHTML = touchMode ? '<div><span class="kbd tap">TAP</span> push &middot; jump &middot; flap</div>'
      : inputMode === 'pad' ? '<div><span class="kbd">A</span> push &middot; jump &middot; flap</div><div><span class="kbd">START</span> resume &middot; <span class="kbd">B</span> back</div>'
      : inputMode === 'mouse' ? '<div>' + mouseHint() + ' push &middot; jump &middot; flap</div><div><span class="kbd">M</span> mute &middot; <span class="kbd">ESC</span> resume</div>'
      : '<div><span class="kbd">TAP</span> push &middot; jump &middot; flap</div><div><span class="kbd">M</span> mute &middot; <span class="kbd">ESC</span> resume</div>';
    card.appendChild(ctl);
    s.appendChild(card);
    s.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    overlay.appendChild(s);
  }

  /* ------------------------------------------------------------ per-frame */
  UI.update = function (dt, w, game) {
    uiT += dt;
    if (current === 'select' || current === 'results' || current === 'scores') drawPortraits(uiT);
    if (current === 'title' && titleDog) animTitleDog(dt);
    if (resAnim && !resAnim.done) {
      resAnim.t += dt;
      var k = U.clamp(resAnim.t / resAnim.dur, 0, 1), e = U.easeOutCubic(k);
      if (resAnim.el) resAnim.el.textContent = fmtKmNum(resAnim.target * e);
      if (k < 1 && resAnim.t - resAnim.lastTick > 0.07) { resAnim.lastTick = resAnim.t; sfx('tick'); }
      if (k >= 1) { resAnim.done = true; if (resAnim.el) resAnim.el.parentNode.classList.add('landed'); }
    }
  };
  function animTitleDog(dt) {
    var td = titleDog, c = td.canvas;
    td.t += dt;
    var W = window.innerWidth, H = window.innerHeight;
    var period = 9, ph = (td.t % period) / period;
    var cw = Math.max(110, Math.min(200, W * 0.16)), ch = cw * 0.7;
    if (!td.sized || td.cw !== cw) { c.style.width = cw + 'px'; c.style.height = ch + 'px'; td.cw = cw; td.sized = true; }
    var x = -cw + (W + cw * 2) * ph;
    var y = H * 0.13 + Math.sin(ph * Math.PI * 4) * H * 0.035 + (1 - Math.sin(ph * Math.PI)) * H * 0.06;
    var ang = Math.cos(ph * Math.PI * 4) * -0.18;
    c.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) rotate(' + ang.toFixed(3) + 'rad)';
    try { DL.Dogs.drawPortrait(c, DL.Dogs.list[selIndex].id, { t: td.t, flap: 0.5 + 0.5 * Math.sin(td.t * 9), mode: 'fly' }); } catch (e) { titleDog = null; }
  }

  /* ==================================================================
   * CANVAS HUD
   * ================================================================== */
  function rr(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function font(size, weight) { return (weight || 800) + ' ' + Math.round(prefs.bigText ? Math.max(MIN_TEXT, size) : size) + 'px ' + FONT; }
  function text(ctx, s, x, y, size, color, align, weight, outline) {
    ctx.font = font(size, weight);
    ctx.textAlign = align || 'left'; ctx.textBaseline = 'middle';
    if (outline !== false) {
      ctx.lineWidth = size < 18 ? Math.max(2.2, size * 0.2) : Math.max(3, size * 0.2); ctx.strokeStyle = outline || 'rgba(12,22,48,0.9)'; ctx.lineJoin = 'round';
      ctx.strokeText(s, x, y);
    }
    ctx.fillStyle = color || '#fff'; ctx.fillText(s, x, y);
  }
  function plain(ctx, s, x, y, size, color, align, weight) {
    ctx.font = font(size, weight);
    ctx.textAlign = align || 'left'; ctx.textBaseline = 'middle';
    ctx.fillStyle = color || '#fff'; ctx.fillText(s, x, y);
  }
  // HUD keep-out zones (screen rects of every HUD element drawn this frame): FX nudges world popups out of them.
  // tag: 'top' = the top HUD strip (stats / distance / best panels, narrow chips, WARP pill) that banners sit below;
  // 'side' = a tall vertical strip (altitude meter) that popups dodge sideways; 'toast' / 'timers' / 'bottom' others.
  var zones = [], zoneOn = false, zoneTag = null;
  function zone(x, y, w, h, tag) { if (zoneOn) zones.push({ x0: x, y0: y, x1: x + w, y1: y + h, tag: tag || zoneTag || 'hud' }); }
  UI.hudZones = function () { return zones; };
  var PANEL_BG = 'rgba(10,22,50,0.64)'; // was .72: the HUD covered ~18% of the screen with near-opaque navy

  // Bottom HUD panels (stamina, power-up timers, the DOM mute / pause buttons) fade to FADE_LO while a ground hazard
  // or bounce pad (hole, trampoline, bear, ground reindeer) or the dog itself is under them, so the ground lane stays
  // readable. hud.fade[key] eases toward the target (real time).
  var FADE_LO = 0.3, FADE_TYPES = { hole: 1, trampoline: 1, bear: 1, reindeer: 1 };
  function coveredBy(v, w, x0, y0, x1, y1) {
    var O = DL.Objects, list = w.objects, pad = 26, i;
    if (v.player) {
      var hr = 70 * v.z * (DL.Dogs && DL.Dogs.heroScale ? DL.Dogs.heroScale(v) : 1), dx = v.sx(v.player.x), dy = v.sy(v.player.y);
      if (dx + hr > x0 && dx - hr < x1 && dy + hr > y0 && dy - hr < y1) return true;
    }
    if (!O || !O.extent || !list) return false;
    for (i = 0; i < list.length; i++) {
      var o = list[i];
      if (!FADE_TYPES[o.type] || (o.type === 'reindeer' && o.variant === 'flying')) continue;
      var e = O.extent(o), sx0 = v.sx(e[0]), sx1 = v.sx(e[1]), sy0 = v.sy(e[3]), sy1 = v.sy(e[2]);
      if (sx1 > x0 - pad && sx0 < x1 + pad && sy1 > y0 - pad && sy0 < y1 + pad) return true;
    }
    return false;
  }
  /** eased opacity of a bottom HUD group whose screen rect is (x0, y0)-(x1, y1) */
  function fadeFor(key, v, w, x0, y0, x1, y1) {
    var on = G.state === 'flight' && coveredBy(v, w, x0, y0, x1, y1), cur = hud.fade[key] == null ? 1 : hud.fade[key];
    var dt = U.clamp(uiT - (hud.fadeAt[key] || uiT), 0, 0.1);
    hud.fadeAt[key] = uiT;
    cur = U.approach(cur, on ? FADE_LO : 1, on ? 10 : 4, dt);
    hud.fade[key] = cur;
    return cur;
  }
  /** Screen rect of the DOM fullscreen / mute / pause buttons (css .chrome): a row top-right, a column on narrow
   *  screens. n = how many buttons the HUD shows (fullscreen only where the browser supports it). */
  function chromeBox(v) {
    var k = prefs.uiScale, n = 2 + (FS.supported() ? 1 : 0);
    if (v.w <= 680) return { x0: v.w - (10 + 44) * k, y0: 10 * k, x1: v.w - 10 * k, y1: (10 + 44 * n + 10 * (n - 1)) * k };
    return { x0: v.w - (12 + 48 * n + 10 * (n - 1)) * k, y0: 12 * k, x1: v.w - 12 * k, y1: (12 + 48) * k };
  }
  /** debug / QA: current bottom-HUD opacities {stamina, timers} and the toast labels on screen */
  UI.hudInfo = function () { return { fade: JSON.parse(JSON.stringify(hud.fade)), toasts: hud.toasts.map(function (t) { return t.label; }), pulse: Object.keys(hud.msPulse) }; };
  function panel(ctx, x, y, w, h, r, tint) {
    zone(x, y, w, h);
    ctx.save();
    rr(ctx, x, y, w, h, r);
    ctx.fillStyle = tint || PANEL_BG;
    ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.stroke();
    // top sheen (the clamped gradient hits alpha 0 at y + 0.6*h, so filling the same rr path avoids a stencil clip)
    var g = ctx.createLinearGradient(0, y, 0, y + h * 0.6);
    g.addColorStop(0, 'rgba(255,255,255,0.12)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fill();
    ctx.restore();
  }
  function bar(ctx, x, y, w, h, k, color, back) {
    rr(ctx, x, y, w, h, h / 2); ctx.fillStyle = back || 'rgba(255,255,255,0.14)'; ctx.fill();
    if (k > 0.005) { rr(ctx, x, y, Math.max(h, w * U.clamp(k, 0, 1)), h, h / 2); ctx.fillStyle = color; ctx.fill(); }
  }

  UI.drawKeyCap = function (ctx, x, y, label, scale, pressed) {
    scale = scale || 1;
    var w = (label.length > 2 ? 34 + label.length * 13 : 52) * scale, h = 46 * scale, d = (pressed ? 2 : 7) * scale;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; rr(ctx, x - w / 2 + 2 * scale, y - h / 2 + 10 * scale, w, h, 10 * scale); ctx.fill();
    ctx.fillStyle = '#8d98ad'; rr(ctx, x - w / 2, y - h / 2 + 7 * scale, w, h, 10 * scale); ctx.fill();
    var g = ctx.createLinearGradient(0, y - h / 2 + 7 * scale - d, 0, y + h / 2 + 7 * scale - d);
    g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#dfe5ef');
    ctx.fillStyle = g; rr(ctx, x - w / 2, y - h / 2 + 7 * scale - d, w, h, 10 * scale); ctx.fill();
    ctx.strokeStyle = '#2a3349'; ctx.lineWidth = 2.2 * scale; ctx.stroke();
    ctx.fillStyle = '#1d2333'; ctx.font = font(18 * scale, 900);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y + 7 * scale - d);
    ctx.restore();
    return w;
  };
  // touch equivalent of the key cap: a finger-tap target with ripples
  function drawTap(ctx, x, y, scale, t, pressed) {
    var r = 26 * scale;
    ctx.save();
    for (var i = 0; i < 2; i++) {
      var k = ((t * 1.4 + i * 0.5) % 1);
      ctx.strokeStyle = 'rgba(255,255,255,' + (0.6 * (1 - k)).toFixed(3) + ')'; ctx.lineWidth = 3 * scale;
      ctx.beginPath(); ctx.arc(x, y, r * (1 + k * 0.9), 0, Math.PI * 2); ctx.stroke();
    }
    var pr = pressed ? 0.9 : 1;
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.beginPath(); ctx.arc(x + 2 * scale, y + 4 * scale, r * pr, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, r * pr, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#2a3349'; ctx.lineWidth = 2.2 * scale; ctx.stroke();
    ctx.fillStyle = '#1d2333'; ctx.font = font(15 * scale, 900); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('TAP', x, y + 1);
    ctx.restore();
    return r * 2;
  }
  // mouse with the left (or right) button lit and clicking: the main control prompt on a computer
  function drawMouse(ctx, x, y, scale, t, pressed, side) {
    var w = 34 * scale, h = 50 * scale, r = w / 2, x0 = x - w / 2, y0 = y - h / 2, split = y0 + h * 0.42, right = side === 'right';
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 2.4 * scale; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x, y0); ctx.bezierCurveTo(x, y0 - 8 * scale, x + 8 * scale, y0 - 10 * scale, x + 10 * scale, y0 - 16 * scale); ctx.stroke();
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; rr(ctx, x0 + 2 * scale, y0 + 4 * scale, w, h, r); ctx.fill();
    var g = ctx.createLinearGradient(0, y0, 0, y0 + h);
    g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#dfe5ef');
    ctx.fillStyle = g; rr(ctx, x0, y0, w, h, r); ctx.fill();
    // lit button
    ctx.save(); rr(ctx, x0, y0, w, h, r); ctx.clip();
    ctx.fillStyle = pressed ? '#f08c00' : '#ffc300';
    ctx.fillRect(right ? x : x0, y0, w / 2, split - y0);
    ctx.restore();
    ctx.strokeStyle = '#2a3349'; ctx.lineWidth = 2.2 * scale;
    rr(ctx, x0, y0, w, h, r); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x0, split); ctx.lineTo(x0 + w, split); ctx.moveTo(x, y0); ctx.lineTo(x, split); ctx.stroke();
    // click ripples off the lit button
    var bx = right ? x + w * 0.36 : x - w * 0.36, by = y0 + 4 * scale;
    for (var i = 0; i < 2; i++) {
      var k = ((t * 1.4 + i * 0.5) % 1);
      ctx.strokeStyle = 'rgba(255,214,10,' + (0.8 * (1 - k)).toFixed(3) + ')'; ctx.lineWidth = 2.4 * scale;
      ctx.beginPath(); ctx.arc(bx, by, (8 + k * 16) * scale, -Math.PI * 0.95, -Math.PI * 0.05); ctx.stroke();
    }
    ctx.restore();
    return w;
  }
  // primary action prompt: TAP key cap (keyboard), a clicking mouse (left click), TAP target (touch). Returns its width.
  function actionCap(ctx, x, y, scale, t, pressed, side) {
    if (touchMode) return drawTap(ctx, x, y, scale, t, pressed);
    if (inputMode === 'mouse') return drawMouse(ctx, x, y, scale, t, pressed, side);
    return UI.drawKeyCap(ctx, x, y, side === 'right' ? '\u2193' : inputMode === 'pad' ? 'A' : 'TAP', scale, pressed);
  }
  function capWidth(scale, side) { return touchMode ? 52 * scale : inputMode === 'mouse' ? 34 * scale : side === 'right' || inputMode === 'pad' ? 52 * scale : (34 + 3 * 13) * scale; }

  /* ---------------------------------------------------------- icons */
  UI.drawIcon = function (ctx, name, x, y, size) {
    var k = size / 24;
    ctx.save();
    ctx.translate(x, y); ctx.scale(k, k);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    switch (name) {
      case 'gift':
        ctx.fillStyle = '#e63946'; rr(ctx, -8.5, -2, 17, 12, 1.5); ctx.fill();
        ctx.fillStyle = '#c1121f'; rr(ctx, -9.5, -5.5, 19, 5, 1.2); ctx.fill();
        ctx.fillStyle = '#ffd60a'; ctx.fillRect(-1.4, -5.5, 2.8, 15.5);
        ctx.strokeStyle = '#ffd60a'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.ellipse(-3.2, -7.5, 3, 2, -0.3, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.ellipse(3.2, -7.5, 3, 2, 0.3, 0, Math.PI * 2); ctx.stroke();
        break;
      case 'alt':
        ctx.fillStyle = '#8fb3e8'; ctx.beginPath(); ctx.moveTo(-11, 9); ctx.lineTo(-2, -8); ctx.lineTo(3, 0); ctx.lineTo(6, -4); ctx.lineTo(12, 9); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(-2, -8); ctx.lineTo(-5, -2.5); ctx.lineTo(-3, -3.5); ctx.lineTo(-1, -2); ctx.lineTo(1, -3.5); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#ffd60a'; ctx.lineWidth = 2.2; ctx.beginPath(); ctx.moveTo(8, -6); ctx.lineTo(8, -11); ctx.moveTo(5.5, -8.5); ctx.lineTo(8, -11); ctx.lineTo(10.5, -8.5); ctx.stroke();
        break;
      case 'speed':
        ctx.strokeStyle = '#74c0fc'; ctx.lineWidth = 3;
        for (var i = 0; i < 3; i++) { ctx.beginPath(); ctx.moveTo(-10 + i * 7, -7); ctx.lineTo(-4 + i * 7, 0); ctx.lineTo(-10 + i * 7, 7); ctx.stroke(); }
        break;
      case 'rocket':
        ctx.fillStyle = '#ff922b'; ctx.beginPath(); ctx.moveTo(-10, 3); ctx.lineTo(-4, 0); ctx.lineTo(-4, 6); ctx.closePath(); ctx.fill();
        ctx.beginPath(); ctx.moveTo(-14, 3); ctx.quadraticCurveTo(-9, -1, -6, 3); ctx.quadraticCurveTo(-9, 7, -14, 3); ctx.fillStyle = '#ffd166'; ctx.fill();
        ctx.fillStyle = '#e9ecef'; ctx.beginPath(); ctx.moveTo(-6, -1); ctx.lineTo(6, -5); ctx.quadraticCurveTo(13, -4, 11, 1); ctx.lineTo(-1, 7); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#e63946'; ctx.beginPath(); ctx.moveTo(6, -5); ctx.quadraticCurveTo(13, -4, 11, 1); ctx.lineTo(8, 2); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#4cc9f0'; ctx.beginPath(); ctx.arc(3, 0, 2, 0, Math.PI * 2); ctx.fill();
        break;
      case 'wings':
        ctx.fillStyle = '#fff';
        for (var s = -1; s <= 1; s += 2) {
          ctx.beginPath(); ctx.moveTo(0, 2); ctx.quadraticCurveTo(s * 6, -10, s * 12, -8); ctx.quadraticCurveTo(s * 10, -3, s * 11, -1); ctx.quadraticCurveTo(s * 8, 1, s * 9, 4); ctx.quadraticCurveTo(s * 5, 5, 0, 4); ctx.closePath(); ctx.fill();
        }
        ctx.strokeStyle = '#ffd60a'; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.ellipse(0, -9, 5, 1.8, 0, 0, Math.PI * 2); ctx.stroke();
        break;
      case 'sleigh':
        ctx.fillStyle = '#d00000'; ctx.beginPath(); ctx.moveTo(-10, -5); ctx.lineTo(4, -5); ctx.quadraticCurveTo(10, -5, 9, 3); ctx.lineTo(-8, 3); ctx.quadraticCurveTo(-11, 0, -10, -5); ctx.fill();
        ctx.strokeStyle = '#ffd60a'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(-11, 7); ctx.lineTo(8, 7); ctx.quadraticCurveTo(13, 7, 12, 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-6, 3); ctx.lineTo(-6, 7); ctx.moveTo(4, 3); ctx.lineTo(4, 7); ctx.stroke();
        break;
      case 'ufo':
        ctx.fillStyle = '#8ce99a'; ctx.beginPath(); ctx.ellipse(0, -2, 5.5, 5, 0, Math.PI, 0); ctx.fill();
        ctx.fillStyle = '#adb5bd'; ctx.beginPath(); ctx.ellipse(0, 1, 12, 4, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ffd60a'; [-7, 0, 7].forEach(function (xx) { ctx.beginPath(); ctx.arc(xx, 1.5, 1.4, 0, Math.PI * 2); ctx.fill(); });
        ctx.fillStyle = 'rgba(140,233,154,0.45)'; ctx.beginPath(); ctx.moveTo(-4, 5); ctx.lineTo(4, 5); ctx.lineTo(8, 12); ctx.lineTo(-8, 12); ctx.closePath(); ctx.fill();
        break;
      case 'bolt':
        ctx.fillStyle = '#ffe066'; ctx.beginPath(); ctx.moveTo(3, -12); ctx.lineTo(-7, 2); ctx.lineTo(-1, 2); ctx.lineTo(-4, 12); ctx.lineTo(7, -3); ctx.lineTo(1, -3); ctx.closePath(); ctx.fill();
        break;
      case 'snow':
        ctx.strokeStyle = '#a5d8ff'; ctx.lineWidth = 2.2;
        for (var a = 0; a < 3; a++) {
          ctx.save(); ctx.rotate(a * Math.PI / 3);
          ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(0, 10); ctx.moveTo(-3, -7.5); ctx.lineTo(0, -5); ctx.lineTo(3, -7.5); ctx.moveTo(-3, 7.5); ctx.lineTo(0, 5); ctx.lineTo(3, 7.5); ctx.stroke();
          ctx.restore();
        }
        break;
      case 'flame':
        ctx.fillStyle = '#ff6b35'; ctx.beginPath(); ctx.moveTo(0, -12); ctx.quadraticCurveTo(10, -1, 7, 6); ctx.quadraticCurveTo(4, 11, 0, 11); ctx.quadraticCurveTo(-4, 11, -7, 6); ctx.quadraticCurveTo(-9, 0, -3, -5); ctx.quadraticCurveTo(-1, -1, 0, -12); ctx.fill();
        ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.moveTo(0, -2); ctx.quadraticCurveTo(5, 4, 3, 8); ctx.quadraticCurveTo(0, 10, -3, 8); ctx.quadraticCurveTo(-4, 4, 0, -2); ctx.fill();
        break;
      case 'updraft':
        ctx.strokeStyle = '#ffc078'; ctx.lineWidth = 2.4;
        [-6, 0, 6].forEach(function (xx, j) {
          ctx.beginPath(); ctx.moveTo(xx, 11 - j % 2 * 2); ctx.bezierCurveTo(xx - 3, 5, xx + 3, 0, xx, -7); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(xx - 3, -4); ctx.lineTo(xx, -8); ctx.lineTo(xx + 3, -4); ctx.stroke();
        });
        break;
      case 'star':
        ctx.fillStyle = '#ffd60a'; ctx.beginPath();
        for (var q = 0; q < 10; q++) { var rr2 = q % 2 ? 4.6 : 11, aa = -Math.PI / 2 + q * Math.PI / 5; ctx.lineTo(Math.cos(aa) * rr2, Math.sin(aa) * rr2); }
        ctx.closePath(); ctx.fill();
        break;
      case 'medal':
        ctx.fillStyle = '#e63946'; ctx.beginPath(); ctx.moveTo(-7, -12); ctx.lineTo(-1, -12); ctx.lineTo(3, -2); ctx.lineTo(-3, -2); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#4361ee'; ctx.beginPath(); ctx.moveTo(7, -12); ctx.lineTo(1, -12); ctx.lineTo(-3, -2); ctx.lineTo(3, -2); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#ffd60a'; ctx.beginPath(); ctx.arc(0, 4, 8, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#e0a800'; ctx.lineWidth = 1.6; ctx.stroke();
        ctx.fillStyle = '#fff3bf'; ctx.beginPath();
        for (var m = 0; m < 10; m++) { var r3 = m % 2 ? 2 : 4.6, a3 = -Math.PI / 2 + m * Math.PI / 5; ctx.lineTo(Math.cos(a3) * r3, 4 + Math.sin(a3) * r3); }
        ctx.closePath(); ctx.fill();
        break;
      case 'flag':
        ctx.fillStyle = '#5c3b1e'; ctx.fillRect(-1.2, -6, 2.4, 18);
        ctx.fillStyle = '#2b8a3e'; rr(ctx, -10, -12, 20, 9, 2); ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4; rr(ctx, -9, -11, 18, 7, 1.5); ctx.stroke();
        break;
      case 'trophy':
        ctx.fillStyle = '#ffd60a'; ctx.beginPath(); ctx.moveTo(-7, -10); ctx.lineTo(7, -10); ctx.lineTo(7, -4); ctx.quadraticCurveTo(7, 3, 0, 4); ctx.quadraticCurveTo(-7, 3, -7, -4); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#ffd60a'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(-8, -5, 3.5, Math.PI * 0.5, Math.PI * 1.5); ctx.stroke(); ctx.beginPath(); ctx.arc(8, -5, 3.5, -Math.PI * 0.5, Math.PI * 0.5); ctx.stroke();
        ctx.fillStyle = '#e0a800'; ctx.fillRect(-1.5, 4, 3, 4); rr(ctx, -6, 8, 12, 3.5, 1); ctx.fill();
        break;
      case 'o2':
        // oxygen tank: a teal cylinder with a valve and an "O2" stripe
        ctx.fillStyle = '#63e6be'; rr(ctx, -6, -6, 12, 17, 5); ctx.fill();
        ctx.fillStyle = '#adb5bd'; ctx.fillRect(-2, -10, 4, 4); ctx.fillRect(-5, -11, 10, 2.2);
        ctx.fillStyle = '#0b3d33'; ctx.fillRect(-6, 0, 12, 4);
        ctx.fillStyle = '#e6fcf5'; ctx.beginPath(); ctx.arc(-2.5, -2, 1.6, 0, Math.PI * 2); ctx.fill();
        break;
      case 'target':
        ctx.strokeStyle = '#ff6b6b'; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.arc(0, 0, 9.5, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(0, 0, 5, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#ff6b6b'; ctx.beginPath(); ctx.arc(0, 0, 1.8, 0, Math.PI * 2); ctx.fill();
        break;
    }
    ctx.restore();
  };
  var icon = UI.drawIcon;

  /* ---------------------------------------------------------- layout */
  function layout(v) {
    var narrow = v.w < 680;
    var S = (narrow ? U.clamp(v.w / 520, 0.66, 1) : U.clamp(Math.min(v.w / 1200, v.h / 720), 0.72, 1.3)) * prefs.uiScale;
    var pad = Math.max(10, 16 * S);
    return { S: S, narrow: narrow, pad: pad };
  }

  UI.drawHUD = function (ctx, v, w, game) {
    var st = game.state, L = layout(v), ts = game.tutStop;
    zones.length = 0; zoneOn = true;
    ctx.save();
    if (ts) drawTutorialDim(ctx, v, ts);   // under the HUD: the jump cue's meter (marker in the gold band) stays bright
    if (st === 'gauge') drawGauge(ctx, v, w, L);
    else if (st === 'ramp') drawRampHud(ctx, v, w, L);
    else if (st === 'flight' || st === 'end') drawFlightHud(ctx, v, w, L, st);
    if (ts) drawTutorialStop(ctx, v, w, L, ts);
    ctx.restore();
    zoneOn = false;
    // DOM mute / pause buttons: top-right during the HUD too (out of the thumb zone where taps flap)
    if (current === 'hud') { var cb = chromeBox(v); zones.push({ x0: cb.x0 - 6, y0: 0, x1: v.w, y1: cb.y1 + 6, tag: 'top' }); }
  };

  /* ---------------------------------------------------------- dog badge (gauge/ramp) */
  function drawDogBadge(ctx, v, w, L) {
    var S = L.S, x = L.pad, y = L.pad, bw = 232 * S, bh = 64 * S;
    panel(ctx, x, y, bw, bh, 16 * S);
    ctx.save();
    rr(ctx, x + 6 * S, y + 6 * S, bh - 12 * S, bh - 12 * S, 12 * S); ctx.fillStyle = 'rgba(120,170,255,0.2)'; ctx.fill(); ctx.clip();
    ctx.translate(x + bh / 2, y + bh / 2 + 2 * S); ctx.scale(0.36 * S, 0.36 * S);
    try { DL.Dogs.drawDog(ctx, w.dog, { t: v.t, mode: 'fly', speed: 600, flap: 0.3 }); } catch (e) {}
    ctx.restore();
    var n = (hud.todayN || 0) + 1;
    plain(ctx, w.dog.name.toUpperCase(), x + bh + 2 * S, y + 22 * S, 19 * S, '#fff', 'left', 900);
    plain(ctx, 'Flight #' + n + ' today', x + bh + 2 * S, y + 44 * S, 13 * S, '#b2f2bb', 'left', 700);
    var best = hud.dogBest || 0;
    if (best > 0 && !L.narrow) { plain(ctx, 'BEST', x + bw - 12 * S, y + 22 * S, 11 * S, '#ffd60a', 'right', 800); plain(ctx, fmtKmNum(best) + ' km', x + bw - 12 * S, y + 42 * S, 13 * S, '#fff', 'right', 800); }
  }

  /* ---------------------------------------------------------- power gauge */
  function gaugeColor(t, a) {
    // teal -> yellow -> red
    var h = t < 0.6 ? U.lerp(185, 50, t / 0.6) : U.lerp(50, 0, (t - 0.6) / 0.4);
    return 'hsla(' + h.toFixed(0) + ',90%,' + (a === undefined ? 58 : 58) + '%,' + (a === undefined ? 1 : a) + ')';
  }
  function drawGauge(ctx, v, w, L) {
    var g = w.gauge, S = L.S, p = v.player, t = uiT;
    drawDogBadge(ctx, v, w, L);
    var R = 118 * S;
    var cx, cy;
    if (L.narrow || v.h > v.w) { cx = v.w / 2; cy = v.h * 0.64; }
    else { cx = U.clamp(v.sx(p.x) + 340 * S, R + 60 * S, v.w - R - 60 * S); cy = U.clamp(v.sy(p.y) + 40 * S, R + 110 * S, v.h - 190 * S); }
    var lk = g.locked ? U.clamp(g.lockT / 0.55, 0, 1) : 0;
    var pop = g.locked ? 1 + 0.12 * Math.exp(-g.lockT * 9) * Math.cos(g.lockT * 30) : 1;
    // needle trail
    hud.gaugeTrail.unshift(g.value); if (hud.gaugeTrail.length > 6) hud.gaugeTrail.length = 6;

    ctx.save();
    ctx.translate(cx, cy); ctx.scale(pop, pop);
    // backing plate
    var PR = R + 30 * S;
    ctx.beginPath(); ctx.arc(0, 0, PR, Math.PI, 0); ctx.lineTo(PR, 34 * S); ctx.arcTo(PR, 62 * S, PR - 28 * S, 62 * S, 28 * S); ctx.lineTo(-PR + 28 * S, 62 * S); ctx.arcTo(-PR, 62 * S, -PR, 34 * S, 28 * S); ctx.closePath();
    ctx.fillStyle = 'rgba(10,22,50,0.78)'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.stroke();
    // candy-cane rim
    ctx.lineWidth = 7 * S; ctx.lineCap = 'butt';
    ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.arc(0, 0, R + 19 * S, Math.PI, 0); ctx.stroke();
    ctx.setLineDash([9 * S, 9 * S]); ctx.lineDashOffset = -t * 30 * S;
    ctx.strokeStyle = '#e63946'; ctx.beginPath(); ctx.arc(0, 0, R + 19 * S, Math.PI, 0); ctx.stroke();
    ctx.setLineDash([]);
    // sweet-spot glow band (just inside the rim) + gold segments
    var a0 = Math.PI + CFG.SWEET_MIN * Math.PI, a1 = Math.PI + CFG.SWEET_MAX * Math.PI;
    var pulse = 0.55 + 0.45 * Math.sin(t * 8);
    ctx.save();
    ctx.shadowColor = 'rgba(255,214,10,0.95)'; ctx.shadowBlur = (8 + 12 * pulse) * S;
    ctx.strokeStyle = '#ffd60a'; ctx.lineWidth = 7 * S; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(0, 0, R + 6 * S, a0, a1); ctx.stroke();
    ctx.restore();
    var N = 30, segGap = 0.012;
    for (var i = 0; i < N; i++) {
      var s0 = i / N, s1 = (i + 1) / N, mid = (s0 + s1) / 2;
      var lit = mid <= g.value, sw = mid >= CFG.SWEET_MIN && mid <= CFG.SWEET_MAX;
      ctx.strokeStyle = sw ? (lit ? '#ffe45c' : 'rgba(255,214,10,' + (0.25 + 0.2 * pulse).toFixed(3) + ')') : gaugeColor(mid, lit ? 1 : 0.16);
      ctx.lineWidth = (sw ? 26 : 20) * S;
      ctx.beginPath(); ctx.arc(0, 0, R - 14 * S, Math.PI + (s0 + segGap) * Math.PI, Math.PI + (s1 - segGap) * Math.PI); ctx.stroke();
    }
    // ticks
    ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 2 * S;
    for (var q = 0; q <= 10; q++) {
      var aq = Math.PI + q / 10 * Math.PI, r0 = R - 32 * S, r1 = R - (q % 5 ? 38 : 44) * S;
      ctx.beginPath(); ctx.moveTo(Math.cos(aq) * r0, Math.sin(aq) * r0); ctx.lineTo(Math.cos(aq) * r1, Math.sin(aq) * r1); ctx.stroke();
    }
    // sweet star + label
    var am = (a0 + a1) / 2;
    icon(ctx, 'star', Math.cos(am) * (R + 44 * S), Math.sin(am) * (R + 44 * S), 22 * S * (0.9 + 0.15 * pulse));
    text(ctx, 'SWEET', Math.cos(am) * (R + 44 * S) + 16 * S, Math.sin(am) * (R + 44 * S) - 16 * S, 13 * S, '#ffd60a', 'left', 900);
    // ghost trail
    for (var j = hud.gaugeTrail.length - 1; j >= 1; j--) {
      var at = Math.PI + hud.gaugeTrail[j] * Math.PI;
      ctx.strokeStyle = 'rgba(255,255,255,' + (0.12 * (1 - j / 6)).toFixed(3) + ')'; ctx.lineWidth = 5 * S;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(at) * (R - 22 * S), Math.sin(at) * (R - 22 * S)); ctx.stroke();
    }
    // needle
    var an = Math.PI + g.value * Math.PI;
    ctx.save();
    ctx.rotate(an);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath(); ctx.moveTo(-12 * S, -6 * S + 3); ctx.lineTo(R - 8 * S, 3); ctx.lineTo(-12 * S, 6 * S + 3); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#1d2333'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-12 * S, -6 * S); ctx.lineTo(R - 8 * S, 0); ctx.lineTo(-12 * S, 6 * S); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
    ctx.fillStyle = '#e63946'; ctx.beginPath(); ctx.arc(0, 0, 13 * S, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * S; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(0, 0, 4 * S, 0, Math.PI * 2); ctx.fill();
    // readout
    var pct = Math.round(g.value * 100);
    var inSweet = g.value >= CFG.SWEET_MIN && g.value <= CFG.SWEET_MAX;
    var col = g.locked ? (g.sweet ? '#ffd60a' : '#fff') : (inSweet ? '#ffd60a' : '#fff');
    plain(ctx, pct + '%', 0, 34 * S, 30 * S, col, 'center', 900);
    var lbl = 'POWER';
    if (g.locked) lbl = g.sweet ? 'SWEET SPOT!' : g.value > CFG.SWEET_MAX ? 'FULL POWER' : g.value >= 0.55 ? 'GOOD PUSH' : 'WEAK PUSH';
    plain(ctx, lbl, 0, 54 * S, 12 * S, g.locked ? col : '#9fb4d8', 'center', 900);
    // lock flash ring
    if (g.locked && lk < 1) {
      ctx.strokeStyle = (g.sweet ? 'rgba(255,214,10,' : 'rgba(255,255,255,') + (1 - lk).toFixed(3) + ')';
      ctx.lineWidth = 6 * S * (1 - lk);
      ctx.beginPath(); ctx.arc(0, 0, PR + 30 * S * lk, Math.PI, 0); ctx.stroke();
    }
    ctx.restore();

    // prompt
    if (!g.locked) {
      var py = cy + 110 * S, bob = Math.sin(t * 6) * 3 * S;
      var cw = capWidth(1.05 * S);
      var label = 'PUSH!';
      ctx.font = font(36 * S, 900);
      var tw = ctx.measureText(label).width, gap = 16 * S, tot = cw + gap + tw;
      actionCap(ctx, cx - tot / 2 + cw / 2, py + bob, 1.05 * S, t, Math.sin(t * 6) > 0.55);
      text(ctx, label, cx - tot / 2 + cw + gap, py + 4 * S + bob, 36 * S, '#ffd60a', 'left', 900);
      text(ctx, 'Stop the needle in the gold zone', cx, py + 46 * S, 15 * S, '#e9f1ff', 'center', 700);
    }
  }

  /* ---------------------------------------------------------- ramp / jump cue */
  function drawRampHud(ctx, v, w, L) {
    var r = w.ramp, p = v.player, S = L.S, t = uiT;
    drawDogBadge(ctx, v, w, L);
    // speed chip
    var sx = L.pad, sy = L.pad + 72 * S;
    panel(ctx, sx, sy, 150 * S, 36 * S, 12 * S);
    icon(ctx, 'speed', sx + 20 * S, sy + 18 * S, 20 * S);
    plain(ctx, UI.fmtSpeed(r.v), sx + 38 * S, sy + 19 * S, 18 * S, '#fff', 'left', 900);
    // ramp progress (top centre)
    if (!L.narrow) {
      var bw = 300 * S, bx = v.w / 2 - bw / 2, by = L.pad + 18 * S;
      var k = U.clamp(r.s / DL.Ramp.length, 0, 1);
      panel(ctx, bx - 14 * S, by - 14 * S, bw + 28 * S, 46 * S, 14 * S);
      plain(ctx, 'TOWER', bx, by - 2 * S, 10 * S, '#9fb4d8', 'left', 900);
      plain(ctx, 'LIP', bx + bw, by - 2 * S, 10 * S, '#ffd60a', 'right', 900);
      bar(ctx, bx, by + 8 * S, bw, 8 * S, k, '#74c0fc');
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(bx + bw * k, by + 12 * S, 7 * S, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#1d2333'; ctx.lineWidth = 2; ctx.stroke();
    }
    if (!(r.cue && !r.jumped && !r.early)) return;
    // ---- jump cue
    var CUE = CFG.JUMP_CUE_TIME, PT = CFG.JUMP_PERFECT_TIME, GT = CFG.JUMP_GOOD_TIME, LT = CFG.JUMP_LATE_TIME || 0;
    var kk = U.clamp(1 - r.ttl / CUE, 0, 1);
    var x = U.clamp(v.sx(p.x) + 20 * S, 170 * S, v.w - 170 * S), y = U.clamp(v.sy(p.y) - 175 * S, 150 * S, v.h - 140 * S);
    var zone = r.ttl <= PT && r.ttl >= LT ? 'perfect' : r.ttl <= GT ? 'good' : 'early';
    var zc = zone === 'perfect' ? '#ffd60a' : zone === 'good' ? '#8ce99a' : '#ffffff';
    var sc = S * (1 + kk * 0.22);
    var cw = capWidth(1.15 * sc), label = 'JUMP!';
    // first-run tutorial: time stops at the right moment, so until then the cue says wait
    if (w.assist && w.assist.tutorial && !w.tut.jump) {
      var nope = uiT - (hud.tutWaitAt || -9) < 0.7;
      label = nope ? 'NOT YET!' : 'GET READY…'; zc = nope ? '#ffa94d' : '#ffffff';
    }
    ctx.font = font(52 * sc, 900);
    var tw = ctx.measureText(label).width, gap = 18 * sc, tot = cw + gap + tw;
    var capX = x - tot / 2 + cw / 2;
    // backing glow
    ctx.save();
    var rg = ctx.createRadialGradient(x, y, 10, x, y, tot * 0.75);
    rg.addColorStop(0, zone === 'early' ? 'rgba(20,40,90,0.45)' : zone === 'good' ? 'rgba(40,120,70,0.45)' : 'rgba(150,110,0,0.5)');
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg; ctx.fillRect(x - tot, y - tot * 0.6, tot * 2, tot * 1.2);
    ctx.restore();
    var pressed = (t * 8 % 1) < 0.35;
    actionCap(ctx, capX, y, 1.15 * sc, t, pressed);
    // approach ring: closes onto the key cap at the perfect moment
    var ttlC = Math.max(0, r.ttl - (PT + LT) * 0.5); // closes at the centre of the (narrow) PERFECT band
    var ring = 1 + 2.2 * U.clamp(ttlC / CUE, 0, 1);
    ctx.save();
    ctx.strokeStyle = zc; ctx.globalAlpha = 0.35 + 0.65 * kk; ctx.lineWidth = 4 * S;
    var rw = Math.min(cw * 0.5 * ring + 8 * S, capX - 6 * S), rh = 30 * sc * ring; // keep the ring on screen on phones (QA)
    rr(ctx, capX - rw, y + 4 * sc - rh, rw * 2, rh * 2, 14 * sc * ring); ctx.stroke();
    ctx.restore();
    text(ctx, label, capX + cw / 2 + gap, y + 4 * sc, 52 * sc, zc, 'left', 900);
    // timing meter
    var mw = 300 * S, mx = x - mw / 2, my = y + 58 * S, mh = 14 * S;
    panel(ctx, mx - 10 * S, my - 22 * S, mw + 20 * S, mh + 32 * S, 12 * S, 'rgba(10,22,50,0.72)');
    var gx = mx + mw * (1 - GT / CUE), px0 = mx + mw * (1 - PT / CUE);
    rr(ctx, mx, my, mw, mh, mh / 2); ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fill();
    ctx.save(); rr(ctx, mx, my, mw, mh, mh / 2); ctx.clip();
    ctx.fillStyle = '#5ab869'; ctx.fillRect(gx, my, px0 - gx, mh);
    var px1 = mx + mw * (1 - LT / CUE); // PERFECT band ends just before the lip; a late press is GOOD
    ctx.fillStyle = '#ffd60a'; ctx.fillRect(px0, my, px1 - px0, mh);
    ctx.fillStyle = '#5ab869'; ctx.fillRect(px1, my, mx + mw - px1, mh);
    ctx.restore();
    plain(ctx, 'EARLY', mx + 4 * S, my - 10 * S, 10 * S, '#9fb4d8', 'left', 900);
    plain(ctx, 'GOOD', (gx + px0) / 2, my - 10 * S, 10 * S, '#8ce99a', 'center', 900);
    plain(ctx, 'PERFECT', mx + mw, my - 10 * S, 10 * S, '#ffd60a', 'right', 900);
    var mk = mx + mw * kk;
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#1d2333'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(mk, my + mh + 2 * S); ctx.lineTo(mk - 7 * S, my + mh + 11 * S); ctx.lineTo(mk + 7 * S, my + mh + 11 * S); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillRect(mk - 1.5 * S, my - 3 * S, 3 * S, mh + 6 * S);
  }

  /* ---------------------------------------------------------- flight HUD */
  function signInfo(dist) {
    var P = CFG.SIGNPOSTS, prev = { km: 0, name: 'Falkbuilt' }, next = null, km = U.toKm(dist);
    for (var i = 0; i < P.length; i++) { if (P[i].home) continue; if (P[i].km <= km) prev = P[i]; else { next = P[i]; break; } }
    return { prev: prev, next: next, km: km, k: next ? U.clamp((km - prev.km) / (next.km - prev.km), 0, 1) : 1 };
  }

  function drawDistance(ctx, v, L, dist, cx, y) {
    var S = L.S;
    var num = fmtKmNum(dist), big = (L.narrow ? 46 : 52) * S, small = big * 0.42;
    ctx.font = font(big, 900); var nw = ctx.measureText(num).width;
    ctx.font = font(small, 900); var uw = ctx.measureText('km').width;
    var tot = nw + 6 * S + uw, x0 = cx - tot / 2;
    text(ctx, num, x0, y, big, '#ffffff', 'left', 900);
    text(ctx, 'km', x0 + nw + 6 * S, y + big * 0.18, small, '#cfe3ff', 'left', 900);
    return big;
  }

  function drawSignBar(ctx, L, dist, cx, y, bw) {
    var S = L.S, si = signInfo(dist);
    if (!si.next) { text(ctx, 'Beyond ' + si.prev.name + '!', cx, y + 6 * S, 14 * S, '#b2f2bb', 'center', 800); return; }
    var bx = cx - bw / 2;
    icon(ctx, 'flag', bx + 8 * S, y + 1 * S, 16 * S);
    plain(ctx, si.next.name, bx + 22 * S, y, 13 * S, '#e9f1ff', 'left', 800);
    plain(ctx, (si.next.km - si.km).toFixed(1) + ' km', bx + bw, y, 13 * S, '#b2f2bb', 'right', 900);
    bar(ctx, bx, y + 11 * S, bw, 6 * S, si.k, '#69db7c', 'rgba(255,255,255,0.16)');
  }

  function targetInfo(dist) {
    var best = hudBest;
    if (best <= 0) return { kind: 'first' };
    if (dist > best) return { kind: 'beat', over: dist - best };
    var sc = hud.scores || [], tgt = null, prev = 0;
    for (var i = sc.length - 1; i >= 0; i--) if (sc[i].dist > dist) { tgt = { dist: sc[i].dist, rank: i + 1 }; break; }
    if (!tgt) return { kind: 'first' };
    for (var j = 0; j < sc.length; j++) if (sc[j].dist <= dist) { prev = sc[j].dist; break; }
    return { kind: 'next', rank: tgt.rank, dist: tgt.dist, gap: tgt.dist - dist, k: U.clamp((dist - prev) / Math.max(1, tgt.dist - prev), 0, 1) };
  }

  function drawFlightHud(ctx, v, w, L, st) {
    var p = w.player, S = L.S, pad = L.pad, t = uiT;
    var dist = Math.max(0, v.player.x);
    var speed = Math.hypot(p.vx, p.vy);
    var ti = targetInfo(dist);
    if (ti.kind === 'beat' && !hud.beatShown) { hud.beatShown = true; hud.beatFlash = 1; }
    hud.beatFlash = Math.max(0, hud.beatFlash - 0.012);
    var toastY;

    zoneTag = 'top';
    if (!L.narrow) {
      // ---- top centre: distance + next signpost
      var cw = 330 * S, cx = v.w / 2, top = pad;
      panel(ctx, cx - cw / 2, top, cw, 96 * S, 18 * S);
      drawDistance(ctx, v, L, dist, cx, top + 34 * S);
      drawSignBar(ctx, L, dist, cx, top + 68 * S, cw - 40 * S);
      // ---- top left: ALT / SPEED / GIFTS as one compact strip (survival info - stamina, air - lives bottom-left)
      var sw = 330 * S, sh = 40 * S, lh;
      if (sw <= cx - cw / 2 - pad - 10 * S) {
        lh = sh;
        panel(ctx, pad, pad, sw, sh, 14 * S);
        var cx0 = pad, cws = [0.34, 0.40, 0.26];
        [['alt', U.fmtAlt(v.player.y), '#fff'], ['speed', UI.fmtSpeed(speed), '#fff'], ['gift', String(w.stats.presents), '#ffd60a']].forEach(function (c, i) {
          var cwd = sw * cws[i];
          if (i) { ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fillRect(cx0, pad + 8 * S, 1.5, sh - 16 * S); }
          hudIcon(ctx, c[0], cx0 + 18 * S, pad + sh / 2, 20 * S);
          plain(ctx, c[1], cx0 + cwd - 10 * S, pad + sh / 2 + 1, 17 * S, c[2], 'right', 900);
          cx0 += cwd;
        });
      } else {
        // not enough room left of the distance panel: a slim 3-row column
        var lw = 170 * S; lh = 88 * S;
        panel(ctx, pad, pad, lw, lh, 14 * S);
        statRow(ctx, 'alt', U.fmtAlt(v.player.y), 'ALT', pad + 10 * S, pad + 16 * S, S, lw, null, 15);
        statRow(ctx, 'speed', UI.fmtSpeed(speed), 'SPEED', pad + 10 * S, pad + 44 * S, S, lw, null, 15);
        statRow(ctx, 'gift', String(w.stats.presents), 'GIFTS', pad + 10 * S, pad + 72 * S, S, lw, '#ffd60a', 15);
        sw = lw;
      }
      toastY = pad + lh + 10 * S;
      drawWarpCallout(ctx, v, L, pad + sw + 10 * S, pad + Math.min(lh, sh) / 2, 'left', t);
      // ---- top right: best / next target
      // (left of the mute / pause buttons, or under them when the top row is too tight)
      var rw = 220 * S, rh = 74 * S, cbx = chromeBox(v), rx = cbx.x0 - 10 - rw, ry = pad;
      if (rx < cx + cw / 2 + 10) { rx = v.w - pad - rw; ry = cbx.y1 + 8; }
      panel(ctx, rx, ry, rw, rh, 16 * S, ti.kind === 'beat' ? 'rgba(90,70,0,0.7)' : null);
      drawTarget(ctx, ti, rx + 14 * S, ry, rw - 28 * S, rh, S, t);
      drawAltimeter(ctx, v, w, L, v.w - pad - 12 * S, Math.max(ry + rh, cbx.y1) + 30 * S, v.h - 92 * S, true);
    } else {
      // ---- narrow / portrait: stacked plate + chip row
      // the plate leaves the top-right corner to the mute / pause button column
      var cbn = chromeBox(v), nw = cbn.x0 - 8 - pad, ph = 118 * S, ncx = pad + nw / 2;
      panel(ctx, pad, pad, nw, ph, 18 * S);
      drawDistance(ctx, v, L, dist, ncx, pad + 28 * S);
      drawSignBar(ctx, L, dist, ncx, pad + 62 * S, nw - 32 * S);
      drawTarget(ctx, ti, pad + 16 * S, pad + 78 * S, nw - 32 * S, 40 * S, S, t, true);
      nw = v.w - pad * 2;
      var cy = Math.max(pad + ph + 8 * S, cbn.y1 + 8), chw = (nw - 16 * S) / 3, chh = 34 * S;
      chip(ctx, 'alt', U.fmtAlt(v.player.y), pad, cy, chw, chh, S);
      chip(ctx, 'speed', UI.fmtSpeed(speed), pad + chw + 8 * S, cy, chw, chh, S);
      chip(ctx, 'gift', String(w.stats.presents), pad + (chw + 8 * S) * 2, cy, chw, chh, S, '#ffd60a');
      drawWarpCallout(ctx, v, L, v.w / 2, cy + chh + 22 * S, 'center', t);
      toastY = v.h - 250 * S; // narrow: newest toast sits above the FLAP hint / stamina bar, older ones stack upward
      drawAltimeter(ctx, v, w, L, v.w - pad - 6 * S, cy + chh + 40 * S, v.h - 110 * S, false);
    }
    zoneTag = null;

    drawToasts(ctx, v, L, toastY, t);
    var stamTop = drawStamina(ctx, v, w, L, t);
    if (st === 'flight') drawTimers(ctx, v, w, L, stamTop - 12 * S, t);
    if (st !== 'flight') return;
    drawPrompts(ctx, v, w, L, t);
  }

  // Warm-up (DL.Warm, menus only): with the WebGL renderer every glyph is rasterized into the glyph atlas the first
  // time it is drawn at a size. The run HUD's text (gauge, ramp, flight: ~150 glyphs) first appeared all at once at
  // the first takeoff of a session, a 60-125 ms frame (tools/soak.mjs, every browser). Here the HUDs are drawn once
  // into a tiny offscreen target: everything is clipped away, but the glyphs land in the atlas. Besides the real
  // start-of-run values, a few made-up distances / altitudes / speeds / gift counts put every digit in each number
  // style. The HUD's own state is put back afterwards (runStart resets most of it anyway).
  function warmHud(v, st, fake) {
    var gl = DL.Render && DL.Render.gl, w = G.world;
    if (!gl || gl.lost || !w || !w.player || !v || !v.w || !v.player) return;
    var keep = {}, k;
    for (k in hud) keep[k] = Array.isArray(hud[k]) ? hud[k].slice() : hud[k] && typeof hud[k] === 'object' ? Object.assign({}, hud[k]) : hud[k];
    var keepZones = zones.slice(), keepOn = zoneOn, keepTag = zoneTag, keepBest = hudBest;
    var fw = w, fv = v;
    if (fake) {
      fw = Object.create(w);
      fw.player = Object.assign(Object.create(w.player), { x: U.fromKm(fake.km), y: fake.y, vx: fake.vx, vy: 0, onGround: false });
      fw.stats = Object.assign({}, w.stats, { presents: fake.gifts });
      fv = Object.create(v);
      fv.player = { x: fw.player.x, y: fw.player.y };
    }
    hudBest = DL.Storage.getBest(); hud.scores = DL.Storage.getScores();   // (what runStart will set)
    if (st === 'flight') hud.tutFlapUntil = (fw.runTime || 0) + 1;           // the FLAP! hint after takeoff
    var L = layout(fv), S = DL.screen;
    gl.pushTarget(gl.target('warm-hud', 64, 64));
    gl.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    zoneOn = false;
    try {
      if (st === 'gauge') drawGauge(gl, fv, fw, L);
      else if (st === 'ramp') drawRampHud(gl, fv, fw, L);
      else drawFlightHud(gl, fv, fw, L, 'flight');
    } catch (e) { /* a made-up state the HUD doesn't expect: skip, it is only a warm-up */ }
    gl.popTarget();
    for (k in hud) if (!(k in keep)) delete hud[k];
    Object.assign(hud, keep);
    zones.length = 0; Array.prototype.push.apply(zones, keepZones); zoneOn = keepOn; zoneTag = keepTag; hudBest = keepBest;
  }
  if (DL.Warm) DL.Warm.add(function (v) {
    var fakes = [{ km: 12.34, y: 5678, vx: 1530, gifts: 90 }, { km: 56.78, y: 1290, vx: 2470, gifts: 34 }, { km: 90.15, y: 340, vx: 3680, gifts: 127 }];
    return [function () { warmHud(v, 'gauge'); }, function () { warmHud(v, 'ramp'); }, function () { warmHud(v, 'flight'); }]
      .concat(fakes.map(function (f) { return function () { warmHud(v, 'flight', f); }; }));
  });

  // WARP n callout (speed easter egg, FX decides the level): a glowing pill next to the speed readout
  function drawWarpCallout(ctx, v, L, x, y, align, t) {
    var wp = DL.FX && DL.FX.warp ? DL.FX.warp() : null, lvl = wp ? wp.level : 0, S = L.S;
    if (lvl > 0) { if (lvl > (hud.warpLvl || 0)) hud.warpPop = 1; hud.warpLvl = lvl; hud.warpShow = Math.min(1, (hud.warpShow || 0) + 0.2); }
    else { hud.warpLvl = 0; hud.warpShow = Math.max(0, (hud.warpShow || 0) - 0.05); }
    hud.warpPop = Math.max(0, (hud.warpPop || 0) - 0.045);
    if (hud.warpShow <= 0.01) return;
    var show = hud.warpLvl || hud.warpLast || 1;
    if (lvl) hud.warpLast = lvl;
    var red = show >= 9, label = 'WARP ' + show;
    var h = 32 * S, fs = 17 * S;
    ctx.font = font(fs, 900);
    var tw = ctx.measureText(label).width, w = tw + 54 * S;
    var x0 = align === 'center' ? x - w / 2 : x, y0 = y - h / 2;
    var sc = 1 + 0.35 * hud.warpPop * hud.warpPop;
    zone(x0 + w / 2 - w * sc / 2 - 4, y - h * sc / 2 - 4, w * sc + 8, h * sc + 8, 'top');
    zoneOn = false; // the pill's own panel() call is covered by the zone above
    ctx.save();
    ctx.globalAlpha = hud.warpShow;
    ctx.translate(x0 + w / 2, y); ctx.scale(sc, sc); ctx.translate(-(x0 + w / 2), -y);
    var pulse = 0.5 + 0.5 * Math.sin(t * (red ? 14 : 6));
    ctx.shadowColor = red ? 'rgba(255,60,60,0.9)' : 'rgba(120,190,255,0.9)'; ctx.shadowBlur = (10 + 10 * pulse) * S;
    panel(ctx, x0, y0, w, h, h / 2, red ? 'rgba(120,10,20,0.82)' : 'rgba(14,40,96,0.82)');
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2; ctx.strokeStyle = red ? 'rgba(255,120,120,' + (0.5 + 0.5 * pulse) + ')' : 'rgba(165,216,255,' + (0.45 + 0.4 * pulse) + ')';
    rr(ctx, x0, y0, w, h, h / 2); ctx.stroke();
    // animated chevrons (speed)
    for (var i = 0; i < 3; i++) {
      var ph = ((t * 3 + i / 3) % 1), cxv = x0 + 12 * S + i * 7 * S;
      ctx.globalAlpha = hud.warpShow * (0.35 + 0.65 * (1 - ph));
      ctx.strokeStyle = red ? '#ffb3b3' : '#cfe6ff'; ctx.lineWidth = 2.4 * S; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(cxv, y - 6 * S); ctx.lineTo(cxv + 5 * S, y); ctx.lineTo(cxv, y + 6 * S); ctx.stroke();
    }
    ctx.globalAlpha = hud.warpShow;
    plain(ctx, label, x0 + 38 * S, y + 1, fs, red ? '#ffe3e3' : '#ffffff', 'left', 900);
    ctx.restore();
    zoneOn = true;
  }

  // the HUD gift icon is where FX flies a picked-up gift to (UI.giftAnchor) and pops when it lands (FX.giftPulse)
  function hudIcon(ctx, ic, x, y, size) {
    if (ic !== 'gift') return icon(ctx, ic, x, y, size);
    hud.giftAt = { x: x, y: y, size: size, t: uiT };
    icon(ctx, ic, x, y, size * (1 + 0.45 * (DL.FX && DL.FX.giftPulse ? DL.FX.giftPulse() : 0)));
  }
  UI.giftAnchor = function () { return hud.giftAt && uiT - hud.giftAt.t < 0.25 ? hud.giftAt : null; };
  function statRow(ctx, ic, val, lbl, x, y, S, lw, col, fs) {
    hudIcon(ctx, ic, x + 10 * S, y, 20 * S);
    plain(ctx, lbl, x + 28 * S, y, 10 * S, '#9fb4d8', 'left', 900);
    plain(ctx, val, x + lw - 24 * S, y + 1, (fs || 19) * S, col || '#fff', 'right', 900);
  }
  function chip(ctx, ic, val, x, y, w, h, S, col) {
    panel(ctx, x, y, w, h, h / 2);
    hudIcon(ctx, ic, x + h * 0.55, y + h / 2, 18 * S);
    plain(ctx, val, x + w - 12 * S, y + h / 2 + 1, 16 * S, col || '#fff', 'right', 900);
  }

  function drawTarget(ctx, ti, x, y, w, h, S, t, compact) {
    var cy = y + (compact ? 14 * S : 24 * S);
    if (ti.kind === 'first') {
      icon(ctx, 'trophy', x + 10 * S, cy, 20 * S);
      plain(ctx, compact ? 'FIRST FLIGHT — set a record!' : 'FIRST FLIGHT!', x + 26 * S, cy, (compact ? 13 : 17) * S, '#ffd60a', 'left', 900);
      if (!compact) plain(ctx, 'Set the record to beat', x + 26 * S, cy + 26 * S, 12 * S, '#cfe3ff', 'left', 700);
      return;
    }
    if (ti.kind === 'beat') {
      var pulse = 1 + 0.08 * Math.sin(t * 10) + hud.beatFlash * 0.3;
      ctx.save(); ctx.translate(x + 10 * S, cy); ctx.scale(pulse, pulse); icon(ctx, 'star', 0, 0, 22 * S); ctx.restore();
      text(ctx, 'NEW BEST!', x + 26 * S, cy, (compact ? 15 : 20) * S * pulse, '#ffd60a', 'left', 900);
      plain(ctx, '+' + fmtGap(ti.over), x + w, cy + (compact ? 0 : 26 * S), (compact ? 13 : 14) * S, '#fff3bf', 'right', 900);
      return;
    }
    icon(ctx, 'target', x + 10 * S, cy, 20 * S);
    if (compact) {
      plain(ctx, 'NEXT #' + ti.rank + '  ' + U.fmtKm(ti.dist), x + 26 * S, cy, 13 * S, '#fff', 'left', 900);
      plain(ctx, fmtGap(ti.gap) + ' to go', x + w, cy, 13 * S, '#ffc9c9', 'right', 900);
      bar(ctx, x, cy + 13 * S, w, 5 * S, ti.k, '#ff6b6b');
    } else {
      plain(ctx, 'NEXT #' + ti.rank, x + 26 * S, cy, 15 * S, '#fff', 'left', 900);
      plain(ctx, U.fmtKm(ti.dist), x + w, cy, 15 * S, '#cfe3ff', 'right', 800);
      bar(ctx, x, cy + 17 * S, w, 7 * S, ti.k, '#ff6b6b');
      plain(ctx, fmtGap(ti.gap) + ' to beat', x + w, cy + 36 * S, 12 * S, '#ffc9c9', 'right', 800);
      plain(ctx, 'BEST ' + fmtKmNum(hudBest), x, cy + 36 * S, 12 * S, '#ffd60a', 'left', 800);
    }
  }

  var altLblFont = '', altLblW = 0;
  function drawAltimeter(ctx, v, w, L, x, top, bot, labels) {
    var S = L.S;
    if (bot - top < 80) return;
    var maxA = CFG.MILESTONES[CFG.MILESTONES.length - 1].y * 1.12;
    function ay(alt) { return bot - (bot - top) * Math.sqrt(U.clamp(alt, 0, maxA) / maxA); }
    var tw = 8 * S, lblW = 0;
    if (labels) {
      var af = font(11 * S, 800);
      if (af !== altLblFont) {
        altLblFont = af; altLblW = 0; ctx.font = af;
        CFG.MILESTONES.forEach(function (m) { altLblW = Math.max(altLblW, ctx.measureText(m.label).width + 4 * S); });
      }
      lblW = altLblW;
    }
    zone(x - 16 * S - lblW - 4, top - 12 * S, 16 * S + lblW + 4 + 26 * S, bot - top + 34 * S, 'side');
    var g = ctx.createLinearGradient(0, bot, 0, top);
    g.addColorStop(0, 'rgba(220,235,255,0.55)');
    g.addColorStop(Math.sqrt(CFG.CLOUD_Y / maxA), 'rgba(116,192,252,0.55)');
    g.addColorStop(Math.sqrt(CFG.SPACE_Y / maxA), 'rgba(60,40,140,0.7)');
    g.addColorStop(1, 'rgba(10,10,40,0.85)');
    rr(ctx, x - tw / 2 - 2, top - 2, tw + 4, bot - top + 4, tw); ctx.fillStyle = 'rgba(10,22,50,0.55)'; ctx.fill();
    rr(ctx, x - tw / 2, top, tw, bot - top, tw / 2); ctx.fillStyle = g; ctx.fill();
    // max altitude reached
    var my = ay(w.stats.maxAlt);
    ctx.fillStyle = 'rgba(255,214,10,0.8)'; ctx.fillRect(x - tw, my - 1, tw * 2, 2);
    CFG.MILESTONES.forEach(function (m) {
      var yy = ay(m.y), got = !!w.flags.milestones[m.id];
      ctx.fillStyle = got ? '#ffd60a' : 'rgba(255,255,255,0.7)';
      rr(ctx, x - 11 * S, yy - 1.5 * S, 22 * S, 3 * S, 1.5 * S); ctx.fill();
      var pa = hud.msPulse[m.id] != null ? uiT - hud.msPulse[m.id] : 9;
      if (pa < 1.6) {
        // just reached: the tick pulses (expanding gold rings + a bigger star) instead of a burst on the dog
        for (var pr = 0; pr < 2; pr++) {
          var pk = (pa * 1.4 + pr * 0.35) % 1, fade = (1 - pk) * U.clamp((1.6 - pa) / 0.4, 0, 1);
          ctx.strokeStyle = 'rgba(255,214,10,' + (0.85 * fade).toFixed(3) + ')'; ctx.lineWidth = 3 * S;
          ctx.beginPath(); ctx.arc(x, yy, (10 + 26 * pk) * S, 0, Math.PI * 2); ctx.stroke();
        }
      }
      var ss = pa < 1.6 ? 1 + 0.8 * Math.max(0, Math.sin(Math.min(1, pa / 1.6) * Math.PI)) : 1;
      if (got) icon(ctx, 'star', x + 16 * S, yy, 12 * S * ss);
      if (labels) text(ctx, m.label, x - 16 * S, yy, 11 * S, got ? '#ffd60a' : '#e9f1ff', 'right', 800);
    });
    // player marker
    var py = ay(v.player.y);
    ctx.save();
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#1d2333'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, py, 8 * S, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = w.dog.cape || '#e63946'; ctx.beginPath(); ctx.arc(x, py, 4.5 * S, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    text(ctx, 'ALT', x, bot + 14 * S, 10 * S, '#9fb4d8', 'center', 900);
  }

  function drawToasts(ctx, v, L, y0, t) {
    var S = L.S, list = hud.toasts, y = y0;
    for (var i = list.length - 1; i >= 0; i--) {
      var to = list[i], age = t - to.t0, life = 3.4;
      if (age > life || (to.out && t - to.out > 0.25)) { list.splice(i, 1); continue; }
    }
    // one toast slot: a replaced toast slides out (0.25 s) under the new one sliding in
    for (var j = 0; j < list.length; j++) {
      var tt = list[j], a = t - tt.t0;
      var inK = U.easeOutBack(U.clamp(a / 0.35, 0, 1)), outK = U.clamp((3.4 - a) / 0.4, 0, 1);
      var tw2 = 230 * S, th = 50 * S;
      if (tt.out) outK = Math.min(outK, 1 - U.clamp((t - tt.out) / 0.25, 0, 1));
      y = y0;
      var x = L.narrow ? (v.w - tw2) / 2 : L.pad;
      var dx = (1 - inK) * -(tw2 + 40) - (tt.out ? (1 - outK) * (tw2 + 40) : 0);
      zone(x + Math.min(0, dx) - 4, y - 4, tw2 + 8, th + 8, 'toast');
      ctx.save();
      ctx.globalAlpha = outK;
      ctx.translate(dx, 0);
      zoneOn = false; // recorded above (incl. the slide-in offset)
      panel(ctx, x, y, tw2, th, 14 * S, 'rgba(30,40,100,0.82)');
      zoneOn = true;
      ctx.strokeStyle = 'rgba(255,214,10,0.8)'; ctx.lineWidth = 2; rr(ctx, x, y, tw2, th, 14 * S); ctx.stroke();
      var sp = 1 + 0.12 * Math.sin(a * 8) * Math.max(0, 1 - a);
      ctx.save(); ctx.translate(x + 26 * S, y + th / 2 + 1); ctx.scale(sp, sp); icon(ctx, 'medal', 0, 0, 28 * S); ctx.restore();
      plain(ctx, 'MILESTONE', x + 48 * S, y + 15 * S, 10 * S, '#ffd60a', 'left', 900);
      plain(ctx, tt.label, x + 48 * S, y + 33 * S, 16 * S, '#fff', 'left', 900);
      ctx.restore();
    }
  }

  function drawStamina(ctx, v, w, L, t) {
    var p = w.player, S = L.S;
    var bw = (L.narrow ? Math.min(230, v.w * 0.55) : 270) * (L.narrow ? 1 : S), bh = 18 * S;
    // survival group: the helmet air tank is a labelled bar under the stamina bar (it used to be a small ring in the
    // power-up timers row); below CFG.OXYGEN_LOW it grows and pulses red
    var o2 = p.oxygen != null ? p.oxygen : 1, o2show = (p.helmet || o2 < 0.999) && !p.crashed, o2low = o2show && ((p.helmet && o2 < CFG.OXYGEN_LOW) || p.blackout); // refilling below the helmet line: calm
    var o2h = o2show ? (o2low ? 40 : 30) * S : 0;
    var x = L.pad, panelH = 54 * S + o2h, y = v.h - L.pad - panelH;
    hud.stamBox = { x: x, y: y, w: bw + 28 * S, h: panelH }; // the tutorial flap stop points at it
    var max = CFG.STAMINA_MAX * w.dog.stats.stamina, k = U.clamp(p.stamina / max, 0, 1);
    var cost = CFG.FLAP_COST * w.dog.stats.flapCost;
    var wings = p.wings > 0, low = k * max < cost * 1.5 && !wings && G.state === 'flight';
    ctx.save();
    ctx.globalAlpha = fadeFor('stamina', v, w, x, y, x + bw + 28 * S, y + panelH);
    panel(ctx, x, y, bw + 28 * S, panelH, 14 * S, low && Math.sin(t * 12) > 0 ? 'rgba(110,20,30,0.7)' : null);
    icon(ctx, 'wings', x + 18 * S, y + 17 * S, 20 * S);
    plain(ctx, wings ? 'FREE FLAPS!' : 'FLAP STAMINA', x + 32 * S, y + 16 * S, 11 * S, wings ? '#fff3bf' : '#cfe3ff', 'left', 900);
    var flaps = Math.floor(p.stamina / cost);
    plain(ctx, wings ? '∞' : '×' + flaps, x + bw + 14 * S, y + 16 * S, (wings ? 18 : 13) * S, wings ? '#fff3bf' : low ? '#ff8787' : '#fff', 'right', 900);
    var bx = x + 14 * S, by = y + 28 * S;
    var col = wings ? '#fff3bf' : k < 0.15 ? '#ff6b6b' : k < 0.4 ? '#ffd166' : '#4cc9f0';
    rr(ctx, bx, by, bw, bh, bh / 2); ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fill();
    var fk = wings ? 1 : k;
    if (fk > 0.01) {
      var gr = ctx.createLinearGradient(0, by, 0, by + bh);
      gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.25, col); gr.addColorStop(1, col);
      rr(ctx, bx, by, bw * fk, bh, bh / 2);
      ctx.fillStyle = gr; ctx.fill();
      if (wings) {
        ctx.save(); ctx.clip();
        ctx.fillStyle = 'rgba(255,255,255,0.5)';
        for (var sx = (t * 120) % 30 - 30; sx < bw; sx += 30) ctx.fillRect(bx + sx, by, 10, bh);
        ctx.restore();
      }
    }
    // regen tick: a bright pulse at the end of the fill + a small '+' rising from it
    var ra = w.time - (p.regenAt == null ? -9 : p.regenAt);
    if (!wings && ra >= 0 && ra < 0.5 && G.state === 'flight') {
      var pa = 1 - ra / 0.5, ex = bx + bw * fk, prevA = ctx.globalAlpha;
      ctx.globalAlpha = prevA * pa;
      var pg = ctx.createRadialGradient(ex, by + bh / 2, 0, ex, by + bh / 2, 34 * S);
      pg.addColorStop(0, 'rgba(255,255,255,0.9)'); pg.addColorStop(1, 'rgba(255,255,255,0)');
      rr(ctx, bx, by, bw, bh, bh / 2); ctx.fillStyle = pg; ctx.fill();
      plain(ctx, '+', ex, by - 4 * S - (1 - pa) * 12 * S, 15 * S, '#b8f2ff', 'center', 900);
      ctx.globalAlpha = prevA;
    }
    if (!wings) {
      var ck = cost / max;
      ctx.fillStyle = 'rgba(10,22,50,0.55)';
      for (var tt = ck; tt < 1 - ck * 0.3; tt += ck) ctx.fillRect(bx + bw * tt - 1, by + 3, 2, bh - 6);
    }
    if (o2show) {
      var oy = y + 54 * S + (o2low ? 6 : 2) * S, ob = (o2low ? 14 : 9) * S, pulse = o2low ? 0.5 + 0.5 * Math.sin(t * 10) : 0;
      var ocol = p.blackout ? '#ff6b6b' : o2low ? (pulse > 0.5 ? '#ff8787' : '#ffd8a8') : '#63e6be';
      var secs = Math.ceil(o2 * CFG.OXYGEN_TIME);
      icon(ctx, 'o2', x + 18 * S, oy + ob / 2, (o2low ? 22 : 18) * S);
      plain(ctx, p.blackout ? 'NO AIR' : o2low ? 'LOW AIR!' : 'AIR', x + 32 * S, oy + ob / 2, (o2low ? 13 : 11) * S, ocol, 'left', 900);
      var obx = x + 32 * S + (o2low ? 78 : 40) * S, obw = bx + bw - 30 * S - obx;
      bar(ctx, obx, oy, obw, ob, o2, ocol, 'rgba(0,0,0,0.35)');
      plain(ctx, p.helmet ? secs + 's' : '+', bx + bw, oy + ob / 2 + 1, (o2low ? 14 : 12) * S, ocol, 'right', 900);
      if (o2low && !p.blackout) { ctx.strokeStyle = 'rgba(255,107,107,' + (0.35 + 0.5 * pulse).toFixed(3) + ')'; ctx.lineWidth = 2.5 * S; rr(ctx, x, y, bw + 28 * S, panelH, 14 * S); ctx.stroke(); }
    }
    ctx.restore();
    return y;
  }
  // tow kinds -> HUD timer icon / colours / labels (ufo, heli, sleigh, and the rare space rocket ride)
  function towInfo(kind) {
    if (kind === 'ufo') return { ic: 'ufo', col: '#8ce99a', light: '#8ce99a', short: 'UFO', long: 'UFO TOW' };
    if (kind === 'heli') return { ic: 'updraft', col: '#ff922b', light: '#ffc078', short: 'CHOPPER', long: 'CHOPPER RIDE' };
    if (kind === 'canadarm') return { ic: 'updraft', col: '#e9ecef', light: '#f8f9fa', short: 'CANADARM', long: 'CANADARM' };
    if (kind === 'gondola') return { ic: 'updraft', col: '#ff6b6b', light: '#ffc9c9', short: 'GONDOLA', long: 'GONDOLA RIDE' };
    if (/rocket/i.test(kind || '')) return { ic: 'rocket', col: '#ced4da', light: '#e9ecef', short: 'MARS', long: 'MARS RIDE' };
    return { ic: 'sleigh', col: '#ff6b6b', light: '#ffc9c9', short: 'SLEIGH', long: 'SLEIGH RIDE' };
  }
  function drawTimers(ctx, v, w, L, bottom, t) {
    var p = w.player, S = L.S, items = [];
    function add(id, ic, val, col, label, isFrac) {
      if (val == null || val <= 0) { delete hud.timerMax[id]; return; }
      var mx = hud.timerMax[id];
      if (isFrac) mx = 1; else if (!mx || val > mx) mx = hud.timerMax[id] = val;
      items.push({ id: id, ic: ic, k: U.clamp(val / mx, 0, 1), col: col, label: label, val: isFrac ? null : val });
    }
    if (p.boost) add('boost', 'rocket', p.boost.t, '#ff922b', p.boost.n > 1 ? 'ROCKET x' + p.boost.n : 'ROCKET');
    else add('boost', 'rocket', 0);
    add('wings', 'wings', p.wings, '#fff3bf', p.wingsN > 1 ? 'WINGS x' + p.wingsN : 'WINGS');
    // (the helmet air tank is a labelled bar in the stamina panel: drawStamina)
    add('spirit', 'wings', p.spirit ? p.spirit.t : 0, '#e7f0ff', 'ANGEL BOOST');
    add('launch', 'alt', p.launch ? p.launch.t : 0, '#d9a066', 'BEAR KICK');
    if (p.tow) { var ti = towInfo(p.tow.kind); add('tow', ti.ic, p.tow.t, ti.col, ti.short); }
    else add('tow', 'sleigh', 0);
    add('updraft', 'updraft', p.updraft ? 1 : 0, '#ffc078', 'CHINOOK', true);
    add('stun', 'bolt', p.stun, '#ffe066', 'ZAPPED');
    if (p.frozen > 0) add('frozen', 'snow', p.frozen, '#a5d8ff', 'FROZEN');
    else { delete hud.timerMax.frozen; add('cold', 'snow', p.cold > 0.04 && !(p.heat > 0.3) && !p.meteor ? p.cold : 0, '#74c0fc', 'COLD', true); }
    if (!items.length) return;
    var r = 22 * S, x = L.pad + r + 2, y = bottom - r - 14 * S;
    var tzw = items.length * (r * 2 + 12 * S) + 8, tzh = r * 2 + 22 * S;
    zone(L.pad - 4, y - r - 6 * S, tzw, tzh, 'timers');
    ctx.save();
    ctx.globalAlpha = fadeFor('timers', v, w, L.pad - 4, y - r - 6 * S, L.pad - 4 + tzw, y - r - 6 * S + tzh);
    items.forEach(function (it) {
      ctx.save();
      ctx.fillStyle = 'rgba(10,22,50,0.72)'; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.15)'; ctx.lineWidth = 4 * S; ctx.beginPath(); ctx.arc(x, y, r - 3 * S, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = it.col; ctx.lineWidth = 4 * S; ctx.lineCap = 'round';
      var warn = it.val != null && it.val < 1 && Math.sin(t * 20) > 0;
      if (!warn) { ctx.beginPath(); ctx.arc(x, y, r - 3 * S, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * it.k); ctx.stroke(); }
      icon(ctx, it.ic, x, y, 24 * S);
      ctx.restore();
      plain(ctx, it.label, x, y + r + 9 * S, 9 * S, it.col, 'center', 900);
      if (it.val != null) text(ctx, it.val.toFixed(1), x + r * 0.75, y - r * 0.75, 10 * S, '#fff', 'center', 900);
      x += r * 2 + 12 * S;
    });
    ctx.restore();
  }

  // Riding the space super-rocket: the near-dog 'MARS RIDE 1.5s' label must not sit on the rocket hull (and its
  // own lettering). Sample spots below / ahead of the dog and take the nearest one clear of the hull capsule
  // (screen space, fins included). Eased so it never jumps between candidates.
  function rocketLabelPos(ctx, v, o, label, px, y0, S) {
    var RT = DL.Objects && DL.Objects.TUNE && DL.Objects.TUNE.spaceRocket;
    if (!RT || o.ang == null) return null;
    var cxw = v.player.x + (o.offX || 0), cyw = v.player.y + (o.offY || 0), c = Math.cos(o.ang), s = Math.sin(o.ang);
    var ax = v.sx(cxw - c * RT.len * 0.48), ay = v.sy(cyw - s * RT.len * 0.48);
    var bx = v.sx(cxw + c * RT.len * 0.52), by = v.sy(cyw + s * RT.len * 0.52);
    var rr = (RT.rad + 62) * v.z + 6 * S, dx = bx - ax, dy = by - ay, dd = dx * dx + dy * dy || 1;
    ctx.font = font(17 * S, 900);
    var hw = ctx.measureText(label).width / 2 + 4 * S, hh = 11 * S;
    function clear(x, y) {
      for (var i = 0; i <= 4; i++) for (var j = 0; j <= 2; j++) {
        var qx = x - hw + hw * i / 2, qy = y - hh + hh * j;
        var k = U.clamp(((qx - ax) * dx + (qy - ay) * dy) / dd, 0, 1), ex = ax + dx * k - qx, ey = ay + dy * k - qy;
        if (ex * ex + ey * ey < rr * rr) return false;
      }
      return true;
    }
    var best = null, bc = 1e9, xMin = 150 * S, xMax = v.w - 150 * S, yMax = v.h - 120 * S;
    for (var oy = 0; oy <= 260 * S; oy += 20 * S) for (var ox = -120 * S; ox <= 260 * S; ox += 20 * S) {
      var x = U.clamp(px + ox, xMin, xMax), y = Math.min(y0 + oy, yMax), cost = oy + Math.abs(ox) * (ox < 0 ? 1.6 : 0.8);
      if (cost < bc && clear(x, y)) { bc = cost; best = [x, y]; }
    }
    if (!best) return null;
    var sm = hud.srLbl, now = performance.now();
    if (!sm || now - sm.at > 400) sm = hud.srLbl = { x: best[0], y: best[1], at: now };
    var k2 = Math.min(1, (now - sm.at) / 1000 * 10);
    sm.x += (best[0] - sm.x) * k2; sm.y += (best[1] - sm.y) * k2; sm.at = now;
    sm.hw = hw; sm.hh = hh; sm.clear = clear(sm.x, sm.y);
    return [sm.x, sm.y];
  }
  /** debug / QA: last placement of the super-rocket ride label ({x, y, hw, hh, clear: off the hull}) or null. */
  UI.towLabelInfo = function () { var s = hud.srLbl; return s && performance.now() - s.at < 400 ? { x: s.x, y: s.y, hw: s.hw, hh: s.hh, clear: s.clear } : null; };

  /* ---------------------------------------------------------- first-run tutorial stops */
  // time stopped (G.tutStop): the scene dims except a spotlight on the dog...
  function drawTutorialDim(ctx, v, ts) {
    var a = U.clamp(ts.t / 0.18, 0, 1), px = v.sx(v.player.x), py = v.sy(v.player.y), R = Math.max(v.w, v.h) * 0.8;
    var g = ctx.createRadialGradient(px, py, 0, px, py, R);
    g.addColorStop(0, 'rgba(6,14,36,0)'); g.addColorStop(0.16, 'rgba(6,14,36,0)'); g.addColorStop(0.5, 'rgba(6,14,36,' + (0.5 * a).toFixed(3) + ')');
    g.addColorStop(1, 'rgba(6,14,36,' + (0.68 * a).toFixed(3) + ')');
    ctx.fillStyle = g; ctx.fillRect(0, 0, v.w, v.h);
  }
  // ...and a card says what to press and why (on the far side of the screen from the dog), with a ring on the dog
  function drawTutorialStop(ctx, v, w, L, ts) {
    var S = L.S, t = uiT, a = U.clamp(ts.t / 0.18, 0, 1), jump = ts.kind === 'jump';
    var px = v.sx(v.player.x), py = v.sy(v.player.y), ready = ts.t >= CFG.TUTORIAL_GUARD;
    ctx.save();
    ctx.globalAlpha = a;
    // pulsing ring on the dog
    var rk = (t * 1.3) % 1;
    ctx.strokeStyle = 'rgba(255,214,10,' + (0.9 * (1 - rk)).toFixed(3) + ')'; ctx.lineWidth = 4 * S;
    ctx.beginPath(); ctx.arc(px, py, (70 + 50 * rk) * S, 0, Math.PI * 2); ctx.stroke();
    if (!jump) {
      // point at the stamina panel: flaps cost stamina
      var sb = hud.stamBox;
      if (sb) {
        ctx.strokeStyle = Math.sin(t * 8) > 0 ? '#ffd60a' : 'rgba(255,214,10,0.45)'; ctx.lineWidth = 3 * S;
        rr(ctx, sb.x - 5 * S, sb.y - 5 * S, sb.w + 10 * S, sb.h + 10 * S, 17 * S); ctx.stroke();
        text(ctx, 'each flap uses stamina ↓', sb.x + 4 * S, sb.y - 20 * S, 14 * S, '#ffd60a', 'left', 900);
      }
    }
    // the card
    var aw = UI.actionWord(), verb = jump ? 'JUMP' : 'FLAP';
    var head = (aw === 'A' ? 'PRESS A' : aw) + ' TO ' + verb + '!';
    var sub = jump ? 'Jump right at the edge for a PERFECT launch!' : 'Flapping keeps you flying — tap before you land!';
    var hs = (L.narrow ? 30 : 40) * S, ss = (L.narrow ? 13 : 16) * S, sc = (L.narrow ? 0.85 : 1) * S;
    ctx.font = font(hs, 900); var hw = ctx.measureText(head).width;
    ctx.font = font(ss, 700); var sw = ctx.measureText(sub).width;
    var cw = capWidth(sc), gap = 14 * S, rowW = cw + gap + hw;
    var cardW = Math.min(v.w - 2 * L.pad, Math.max(rowW, sw) + 48 * S), cardH = (L.narrow ? 112 : 128) * S;
    if (sw > cardW - 28 * S) ss *= (cardW - 28 * S) / sw; // narrow phones: shrink the line to fit the card
    var cx = v.w / 2, cy;
    // jump: below the sled (the cue + timing meter, its marker in the gold band, sit above it); flap: away from the dog
    if (jump) cy = Math.min(py + 110 * S + cardH / 2, v.h - cardH / 2 - 20 * S);
    else cy = U.clamp(py > v.h * 0.5 ? v.h * 0.3 : v.h * 0.7, cardH / 2 + 150 * S, v.h - cardH / 2 - 130 * S);
    var bob = Math.sin(t * 4) * 3 * S;
    panel(ctx, cx - cardW / 2, cy - cardH / 2 + bob, cardW, cardH, 20 * S, 'rgba(10,22,50,0.86)');
    ctx.strokeStyle = 'rgba(255,214,10,0.8)'; ctx.lineWidth = 2.5 * S;
    rr(ctx, cx - cardW / 2, cy - cardH / 2 + bob, cardW, cardH, 20 * S); ctx.stroke();
    // TUTORIAL 1/2 tab
    var tab = 'TUTORIAL ' + (jump ? '1' : '2') + '/2  ·  TIME STOPPED', tbs = 11 * S;
    ctx.font = font(tbs, 900); var tbw = ctx.measureText(tab).width + 24 * S, tby = cy - cardH / 2 + bob;
    rr(ctx, cx - tbw / 2, tby - 11 * S, tbw, 22 * S, 11 * S); ctx.fillStyle = '#ffd60a'; ctx.fill();
    plain(ctx, tab, cx, tby + 1, tbs, '#1d2333', 'center', 900);
    var ry = cy - 10 * S + bob, x0 = cx - rowW / 2;
    actionCap(ctx, x0 + cw / 2, ry, sc, t, ready && Math.sin(t * 7) > 0.3);
    text(ctx, head, x0 + cw + gap, ry + 3 * S, hs, '#ffd60a', 'left', 900);
    text(ctx, sub, cx, cy + cardH / 2 - 24 * S + bob, ss, '#e9f1ff', 'center', 700);
    ctx.restore();
  }

  function drawPrompts(ctx, v, w, L, t) {
    var p = w.player, S = L.S;
    if (p.doomed) return; // missed jump: falling off the roof, nothing to press
    var px = U.clamp(v.sx(v.player.x), 150 * S, v.w - 150 * S), py = U.clamp(v.sy(v.player.y), 170 * S, v.h - 170 * S);
    function prompt(label, col, yy, size, mash, side) {
      size = size || 30;
      var sc = 0.85 * S, cw = capWidth(sc, side);
      ctx.font = font(size * S, 900);
      var tw = ctx.measureText(label).width, gap = 12 * S, tot = cw + gap + tw;
      var pressed = mash ? (t * 14 % 1) < 0.5 : Math.sin(t * 22) > 0;
      actionCap(ctx, px - tot / 2 + cw / 2, yy, sc, t, pressed, side);
      text(ctx, label, px - tot / 2 + cw + gap, yy + 3 * S, size * S, col, 'left', 900);
    }
    // all near-dog prompts stack BELOW the dog so they never collide with FX banners (which sit above)
    var cy = py + 78 * S, maxY = v.h - 120 * S;
    function next(hgt) { var y = Math.min(cy, maxY); cy += hgt; return y; }
    if (p.frozen > 0) {
      var fy0 = next(62 * S);
      prompt('MASH!', '#a5d8ff', fy0, 32, true);
      var fw = 150 * S, fk = U.clamp(p.frozen / (hud.timerMax.frozen || 3.2), 0, 1);
      bar(ctx, px - fw / 2, fy0 + 30 * S, fw, 9 * S, fk, '#a5d8ff', 'rgba(10,22,50,0.7)');
    }
    if (p.meteor) {
      // fireball: CFG.METEOR_FLAPS flaps put it out; pips show the progress
      var need = CFG.METEOR_FLAPS, done = p.meteorFlaps || 0, my = next(70 * S);
      prompt('FLAP ' + (need - done) + '\u00d7 TO COOL OFF!', '#ffa94d', my, 26, true);
      for (var mi = 0; mi < need; mi++) {
        ctx.beginPath(); ctx.arc(px + (mi - (need - 1) / 2) * 26 * S, my + 32 * S, 8 * S, 0, Math.PI * 2);
        ctx.fillStyle = mi < done ? '#a5d8ff' : 'rgba(10,22,50,0.7)'; ctx.fill();
        ctx.lineWidth = 2 * S; ctx.strokeStyle = '#ff922b'; ctx.stroke();
      }
    }
    if (p.heat > 0.05 && !p.meteor && !(p.frozen > 0) && !p.blackout) { // frozen: MASH only; asleep: can't flap
      var hy = next(56 * S), shake = p.heat * 3 * Math.sin(t * 50);
      icon(ctx, 'flame', px - 118 * S + shake, hy, 26 * S);
      text(ctx, 'OVERHEATING \u2014 FLAP!', px + shake, hy, 22 * S, '#ff922b', 'center', 900);
      bar(ctx, px - 90 * S, hy + 20 * S, 180 * S, 10 * S, p.heat, p.heat > 0.7 ? '#ff4d4d' : '#ff922b', 'rgba(10,22,50,0.7)');
    }
    if (p.holeRisk && p.stamina >= CFG.FLAP_COST * w.dog.stats.flapCost) prompt('HOP!', '#ffa8a8', next(56 * S), 32); // hole below: flap over it
    if (p.tow) {
      var tI = towInfo(p.tow.kind), tLbl = tI.long + ' ' + Math.max(0, p.tow.t).toFixed(1) + 's';
      var tPos = p.tow.kind === 'spaceRocket' && p.tow.obj ? rocketLabelPos(ctx, v, p.tow.obj, tLbl, px, Math.min(cy, maxY), S) : null;
      if (tPos) text(ctx, tLbl, tPos[0], tPos[1], 17 * S, tI.light, 'center', 900);
      else text(ctx, tLbl, px, next(30 * S), 17 * S, tI.light, 'center', 900);
    }
    if (hud.tutFlapUntil > 0 && w.runTime < hud.tutFlapUntil && w.stats.flaps === 0 && !p.frozen) {
      var a = U.clamp((hud.tutFlapUntil - w.runTime) / 0.4, 0, 1);
      ctx.save(); ctx.globalAlpha = a;
      var sc2 = 0.95 * S, cw2 = capWidth(sc2);
      ctx.font = font(30 * S, 900);
      var lbl2 = 'FLAP!', tw2 = ctx.measureText(lbl2).width, tot2 = cw2 + 14 * S + tw2;
      var bx = v.w / 2, by = v.h - (L.narrow ? 140 : 96) * S + Math.sin(t * 6) * 4 * S;
      actionCap(ctx, bx - tot2 / 2 + cw2 / 2, by, sc2, t, Math.sin(t * 8) > 0);
      text(ctx, lbl2, bx - tot2 / 2 + cw2 + 14 * S, by + 3 * S, 30 * S, '#fff', 'left', 900);
      text(ctx, touchMode ? 'tap anywhere to flap  ·  flaps use stamina' : inputMode === 'mouse' ? 'click to flap  ·  flaps use stamina' : 'tap to flap  ·  flaps use stamina', bx, by + 38 * S, 13 * S, '#cfe3ff', 'center', 700);
      ctx.restore();
    }
    // tutorial, after the flap stop: keep it going for a few seconds (real time), gone once sliding
    if (hud.tutKeepUntil > uiT && !p.onGround && !p.frozen) {
      var ka = U.clamp((hud.tutKeepUntil - uiT) / 0.4, 0, 1) * U.clamp((uiT - hud.tutKeepUntil + 3.4) / 0.25, 0, 1);
      ctx.save(); ctx.globalAlpha = ka;
      var sc3 = 0.95 * S, cw3 = capWidth(sc3), aw3 = UI.actionWord();
      ctx.font = font(30 * S, 900);
      var lbl3 = 'KEEP FLAPPING!', tw3 = ctx.measureText(lbl3).width, tot3 = cw3 + 14 * S + tw3;
      var kx = v.w / 2, ky = v.h - (L.narrow ? 140 : 96) * S + Math.sin(t * 6) * 4 * S;
      actionCap(ctx, kx - tot3 / 2 + cw3 / 2, ky, sc3, t, Math.sin(t * 8) > 0);
      text(ctx, lbl3, kx - tot3 / 2 + cw3 + 14 * S, ky + 3 * S, 30 * S, '#ffd60a', 'left', 900);
      text(ctx, (aw3 === 'A' ? 'press A' : aw3.toLowerCase()) + ' again and again to stay up  ·  grab gifts for stamina', kx, ky + 38 * S, 13 * S, '#cfe3ff', 'center', 700);
      ctx.restore();
    }
  }
})();
