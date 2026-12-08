/* =====================================================================
 * storage.js  (owner: UI/Meta)
 * localStorage persistence: top-10 scoreboard, per-dog daily flight
 * counts (keyed by LOCAL date YYYY-MM-DD), settings (mute, pilot name).
 * Every access is guarded: private mode / blocked storage falls back
 * to an in-memory copy so the game still works for the session.
 * ===================================================================== */
(function () {
  'use strict';
  var DL = window.DL;
  var K_SCORES = 'woofwest.scores.v1';
  var K_FLIGHTS = 'woofwest.flights.v1';
  var K_SETTINGS = 'woofwest.settings.v1';
  var K_BANNERS = 'woofwest.banners.v1';
  var mem = {};     // fallback when localStorage is unavailable
  var memOnly = {}; // keys whose last write failed (quota full, Safari private mode): mem holds the newest copy

  function read(key, def) {
    // a failed write leaves localStorage stale (or empty) while reads still work: serve the in-memory copy
    if (memOnly[key]) return JSON.parse(JSON.stringify(mem[key]));
    try {
      var s = window.localStorage.getItem(key);
      return s ? JSON.parse(s) : def;
    } catch (e) { return mem[key] !== undefined ? JSON.parse(JSON.stringify(mem[key])) : def; }
  }
  function write(key, val) {
    mem[key] = val;
    try { window.localStorage.setItem(key, JSON.stringify(val)); memOnly[key] = false; }
    catch (e) { memOnly[key] = true; /* private mode, quota etc. */ }
  }
  function cleanName(n) {
    return String(n == null ? '' : n).replace(/[<>&"'`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 12);
  }

  var Storage = (DL.Storage = {
    MAX_SCORES: 10,
    /** the banners this player has seen most, [{t: text, o: options, n: count}] (FX: pre-baked at start-up) */
    getSeenBanners: function () {
      var s = read(K_BANNERS, []);
      return Array.isArray(s) ? s.filter(function (e) { return e && typeof e.t === 'string' && e.t.length < 80 && e.o && typeof e.o === 'object'; }).slice(0, 30) : [];
    },
    setSeenBanners: function (list) { write(K_BANNERS, (list || []).slice(0, 30)); },
    /** ts of the most recently added score entry (used to highlight / rename it) */
    lastEntryTs: 0,

    /** @returns {Array<{dist, dogId, dogName, name, alt, presents, ending, date, ts}>} sorted desc by dist (world units) */
    getScores: function () {
      var s = read(K_SCORES, []);
      return Array.isArray(s) ? s.filter(function (e) { return e && typeof e.dist === 'number' && isFinite(e.dist); }) : [];
    },
    /** Adds a score; returns {rank (1-based or 0 if not in top 10), isBest, prevBest, scores}.
     *  entry.name defaults to the saved pilot name. */
    addScore: function (entry) {
      var scores = Storage.getScores();
      var prevBest = scores.length ? scores[0].dist : 0;
      entry.ts = entry.ts || Date.now();
      // keep ts unique so it can be used as an id
      // (repeat until no clash: one pass over the dist-sorted list could bump into an entry already checked)
      var clash = function (e) { return e.ts === entry.ts; };
      while (scores.some(clash)) entry.ts++;
      entry.date = entry.date || DL.U.todayKey();
      if (entry.name == null) entry.name = Storage.getPlayerName();
      entry.name = cleanName(entry.name);
      scores.push(entry);
      scores.sort(function (a, b) { return b.dist - a.dist; });
      var rank = scores.indexOf(entry) + 1;
      scores = scores.slice(0, Storage.MAX_SCORES);
      if (rank > Storage.MAX_SCORES) rank = 0;
      write(K_SCORES, scores);
      Storage.lastEntryTs = entry.ts;
      return { rank: rank, isBest: rank === 1 && entry.dist > prevBest, prevBest: prevBest, scores: scores };
    },
    /** Renames a stored entry (by ts). Returns true if found. */
    renameScore: function (ts, name) {
      var s = Storage.getScores(), found = false;
      for (var i = 0; i < s.length; i++) if (s[i].ts === ts) { s[i].name = cleanName(name); found = true; }
      if (found) write(K_SCORES, s);
      return found;
    },
    getBest: function () { var s = Storage.getScores(); return s.length ? s[0].dist : 0; },
    /** best top-10 distance for one dog (0 if none) */
    getDogBest: function (dogId) {
      var s = Storage.getScores();
      for (var i = 0; i < s.length; i++) if (s[i].dogId === dogId) return s[i].dist;
      return 0;
    },
    /** smallest top-10 distance strictly greater than dist (or null) -> {dist, rank} */
    nextTarget: function (dist) {
      var s = Storage.getScores(), t = null;
      for (var i = 0; i < s.length; i++) if (s[i].dist > dist && (t === null || s[i].dist < t.dist)) t = { dist: s[i].dist, rank: i + 1 };
      return t;
    },
    clearScores: function () { write(K_SCORES, []); Storage.lastEntryTs = 0; },

    /* ---- per dog flights today ---- */
    getTodayFlights: function (dogId) {
      var f = read(K_FLIGHTS, {}), d = (f && f[DL.U.todayKey()]) || {};
      return dogId ? (d[dogId] || 0) : d;
    },
    getTodayTotal: function () {
      var d = Storage.getTodayFlights(), n = 0;
      for (var k in d) n += d[k] || 0;
      return n;
    },
    incTodayFlights: function (dogId) {
      var f = read(K_FLIGHTS, {}), key = DL.U.todayKey();
      if (!f || typeof f !== 'object') f = {};
      // keep only the last 7 days: today + the 6 most recent others (today is never pruned, even if the
      // clock went back; pruning to 7 before adding today used to leave 8)
      var keys = Object.keys(f).filter(function (k) { return k !== key; }).sort();
      while (keys.length > 6) delete f[keys.shift()];
      f[key] = f[key] || {};
      f[key][dogId] = (f[key][dogId] || 0) + 1;
      write(K_FLIGHTS, f);
      return f[key][dogId];
    },

    /* ---- settings ---- */
    getSettings: function () {
      var s = read(K_SETTINGS, null);
      if (!s || typeof s !== 'object') s = {};
      if (s.jumps === undefined) s.jumps = 0;   // jumps the player has made (first-jump forgiveness)
      if (s.muted === undefined) s.muted = false;
      if (s.volume === undefined) s.volume = 0.8;
      if (s.music === undefined) s.music = true;
      if (s.quality !== 'high' && s.quality !== 'low') s.quality = 'auto'; // render quality (DL.Render)
      return s;
    },
    setSettings: function (s) { write(K_SETTINGS, s); },
    /** one settings field (def if unset) / set one settings field */
    get: function (k, def) { var v = Storage.getSettings()[k]; return v === undefined ? def : v; },
    set: function (k, v) { var s = Storage.getSettings(); s[k] = v; Storage.setSettings(s); return v; },
    /** Comfort & accessibility settings, resolved: {reduceMotion, uiScale, bigText, jumpAssist, gamepad}.
     *  reduceMotion defaults to the OS prefers-reduced-motion until the player sets it. */
    prefs: function () {
      var s = Storage.getSettings(), rm = false;
      try { rm = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}
      var sc = +s.uiScale;
      return {
        reduceMotion: s.reduceMotion === undefined ? rm : !!s.reduceMotion,
        uiScale: sc >= 0.8 && sc <= 1.4 ? sc : 1,
        bigText: !!s.bigText,
        jumpAssist: s.jumpAssist === 'wide' || s.jumpAssist === 'auto' ? s.jumpAssist : 'off',
        gamepad: s.gamepad !== false
      };
    },
    /** set one pref and emit `settings` {key, value, prefs} */
    setPref: function (k, v) { Storage.set(k, v); var p = Storage.prefs(); if (DL.events) DL.events.emit('settings', { key: k, value: v, prefs: p }); return p; },
    getPlayerName: function () { return cleanName(Storage.getSettings().name || ''); },
    setPlayerName: function (n) { var s = Storage.getSettings(); s.name = cleanName(n); Storage.setSettings(s); return s.name; },
    getLastDog: function () { return Storage.getSettings().lastDog || null; },
    setLastDog: function (id) { var s = Storage.getSettings(); s.lastDog = id; Storage.setSettings(s); }
  });
})();
