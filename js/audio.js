/* =====================================================================
 * audio.js  (owner: FX/Audio)
 * Fully synthesized WebAudio SFX + adaptive procedural festive music.
 * No files. The AudioContext is created lazily on the first user gesture
 * (DL.Audio.unlock() is called by core input handlers / UI buttons).
 *
 * Graph:  voices -> sfxBus ----------------------\
 *                    \-> reverb send -> convolver -> compressor -> master -> out
 *         music  -> musicBus -> musicFilter ------/
 * Continuous loops (sled scrape, air rush, fire roar, rocket thrust, UFO beam,
 * arctic howl, chinook) are driven every 50 ms from the game state and are
 * pitched down by slow motion. Music layers (pad, bass, glockenspiel melody,
 * arps, sleigh shaker, drums) cross-fade by game state (menu / run / flight /
 * space / end / results); pause and crash slow-mo close a low-pass on music.
 *
 * API:
 *   DL.Audio.init()                 read settings, subscribe (no context yet)
 *   DL.Audio.unlock()               create/resume context (user gesture)
 *   DL.Audio.play(name, opts)       named SFX (see SFX table)
 *   DL.Audio.setMuted(bool) / toggleMute() / isMuted()      (M key)
 *   DL.Audio.setVolume(0..1) / getVolume()                  (- / = keys) emits 'volume'
 *   DL.Audio.music(on)              enable/disable background music (synth tune on menus, Valkyries track during a run)
 *   DL.Audio.loop(name, on)         force a sustained loop: sled air fire thrust beam arctic updraft rotor srocket
 *   DL.Audio.names()                list of SFX names
 * ===================================================================== */
(function () {
  'use strict';
  var DL = window.DL, E = DL.events;
  var A = (DL.Audio = {});
  var ctx = null, master = null, comp = null, sfxBus = null, musicBus = null, musicFilter = null, musicRev = null, revIn = null, noiseBuf = null, shaper = null;
  var muted = false, volume = 0.8, musicWanted = true, tickTimer = null, musicTimer = null, tickErr = false;
  var voiceEnds = [], MAX_VOICES = 120, lastPlay = {};
  var loops = {}, forced = {};
  var MUSIC_VOL = 0.36;
  // Background track during a run (gauge -> flight -> landing): Wagner's "Ride of the Valkyries", a 2022 orchestral
  // recording conducted by Philip Milman (CC BY 3.0, credited on the title screen; see assets/music/CREDITS.md). Plain HTMLAudioElement so it also works from file://.
  // The procedural festive tune keeps the menus and the results card; the two crossfade.
  var BGM_SRC = 'assets/music/valkyries-milman-2022.ogg', BGM_VOL = 0.42;
  var bgm = null, bgmVol = 0, bgmErr = false, bgmPlaying = false, bgmPrimed = false, bgmBlocked = false, bgmGain = null;

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function R(a, b) { return a + (b - a) * Math.random(); }
  function mtof(m) { return 440 * Math.pow(2, (m - 69) / 12); }
  function smooth(a, b, v) { var t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  /* ------------------------------------------------------------ settings */
  function getS() { try { return (DL.Storage && DL.Storage.getSettings()) || {}; } catch (e) { return {}; } }
  function saveS(patch) { try { var s = getS(); for (var k in patch) s[k] = patch[k]; DL.Storage.setSettings(s); } catch (e) { /* storage unavailable */ } }

  A.init = function () {
    var s = getS();
    muted = !!s.muted;
    if (typeof s.volume === 'number' && isFinite(s.volume)) volume = clamp(s.volume, 0, 1);
  };
  A.isMuted = function () { return muted; };
  A.getVolume = function () { return volume; };
  function applyMaster() { if (master) master.gain.setTargetAtTime(muted ? 0 : volume * 0.9, ctx.currentTime, 0.04); }
  // The context runs only while it can be heard: suspended in a hidden tab and while muted. A running graph costs
  // a CPU core's worth of real-time audio thread on phones (~35% of a big core on a Pixel in flight) even when
  // silent, and a forgotten background tab kept a core at 100% (heat -> thermal throttling -> lower frame rate).
  var syncT = null;
  function syncRunning() {
    if (!ctx || !ctx.suspend) return;
    var want = !muted && !document.hidden;
    if (want && ctx.state !== 'running') { var pr = ctx.resume(); if (pr && pr.catch) pr.catch(function () {}); }
    else if (!want && ctx.state === 'running') { var ps = ctx.suspend(); if (ps && ps.catch) ps.catch(function () {}); }
  }
  // iPhone / iPad: Safari plays Web Audio as 'ambient' sound, which the silent mode (a switch, or on an iPad only
  // a Control Center toggle) mutes, while videos still play: "no sound on the iPad". navigator.audioSession
  // (Safari 17+) makes the page a 'playback' app while the game's sound is on, so it plays like a video does;
  // muted, it goes back to 'auto' (another app's music may play on). Elsewhere it doesn't exist: no-op.
  function syncSession() {
    try {
      var s = navigator.audioSession, want = muted ? 'auto' : 'playback';
      if (s && s.type !== want) s.type = want;
    } catch (e) {}
  }
  // muting: let the 40 ms master fade finish before the context stops (no click)
  function syncSoon() { clearTimeout(syncT); syncT = setTimeout(syncRunning, muted ? 250 : 0); }
  A.setMuted = function (m) {
    muted = !!m; applyMaster(); saveS({ muted: muted });
    if (ctx) syncSession();
    if (ctx) { if (muted) syncSoon(); else syncRunning(); } // resume inside the click / key handler (user gesture)
    E.emit('mute', { muted: muted });
  };
  A.toggleMute = function () { A.setMuted(!muted); };
  A.setVolume = function (v) {
    var louder = v > volume;
    volume = clamp(Math.round(v * 20) / 20, 0, 1);
    applyMaster(); saveS({ volume: volume });
    E.emit('volume', { volume: volume });
    // turning the volume UP while muted unmutes, through setMuted so 'mute' fires (mute button, pause card's
    // SOUND label); turning it down while muted stays muted
    if (muted && louder && volume > 0) A.setMuted(false);
  };

  /* ------------------------------------------------------------ context + graph */
  function makeIR(c, sec, decay, chs) {
    chs = chs || 1;
    var len = Math.floor(c.sampleRate * sec), buf = c.createBuffer(chs, len, c.sampleRate);
    for (var ch = 0; ch < chs; ch++) {
      var d = buf.getChannelData(ch);
      for (var i = 0; i < len; i++) { var k = i / len; d[i] = (Math.random() * 2 - 1) * Math.pow(1 - k, decay) * (i < 200 ? i / 200 : 1); }
    }
    return buf;
  }
  function makeNoise(c) {
    var b = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), d = b.getChannelData(0);
    for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }
  function makeCurve(k) {
    var n = 1024, c = new Float32Array(n);
    for (var i = 0; i < n; i++) { var x = i * 2 / n - 1; c[i] = Math.tanh(x * k) / Math.tanh(k); }
    return c;
  }
  function buildGraph(c, dest) {
    var g = {};
    g.master = c.createGain(); g.master.gain.value = 1; g.master.connect(dest);
    g.comp = c.createDynamicsCompressor();
    g.comp.threshold.value = -14; g.comp.knee.value = 10; g.comp.ratio.value = 5; g.comp.attack.value = 0.003; g.comp.release.value = 0.2;
    g.comp.connect(g.master);
    g.sfxBus = c.createGain(); g.sfxBus.gain.value = 0.85; g.sfxBus.connect(g.comp);
    g.musicFilter = c.createBiquadFilter(); g.musicFilter.type = 'lowpass'; g.musicFilter.frequency.value = 18000; g.musicFilter.Q.value = 0.7;
    g.musicFilter.connect(g.comp);
    g.musicBus = c.createGain(); g.musicBus.gain.value = 0; g.musicBus.connect(g.musicFilter);
    // 1.1 s mono IR (ConvolverNode upmixes mono IR to stereo): ~80% less audio-thread CPU on phones than 2.6 s stereo
    var conv = c.createConvolver(); conv.buffer = makeIR(c, 1.1, 2.6, 1);
    g.revIn = c.createGain(); g.revIn.gain.value = 1; g.revIn.connect(conv);
    var revOut = c.createGain(); revOut.gain.value = 0.38; conv.connect(revOut); revOut.connect(g.comp);
    g.musicRev = c.createGain(); g.musicRev.gain.value = 0.22; g.musicBus.connect(g.musicRev); g.musicRev.connect(g.revIn);
    g.noiseBuf = makeNoise(c);
    g.shaper = c.createWaveShaper(); g.shaper.curve = makeCurve(3);
    return g;
  }
  function useGraph(c, g) {
    ctx = c; master = g.master; comp = g.comp; sfxBus = g.sfxBus; musicBus = g.musicBus; musicFilter = g.musicFilter;
    musicRev = g.musicRev; revIn = g.revIn; noiseBuf = g.noiseBuf; shaper = g.shaper;
  }

  A.unlock = function () {
    syncSession();
    if (ctx) { syncRunning(); gestureBgm(); return; }
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      var c = new AC();
      var g = buildGraph(c, c.destination);
      useGraph(c, g);
      master.gain.value = muted ? 0 : volume * 0.9;
      buildLoops();
      musicBus.gain.setValueAtTime(0, ctx.currentTime);
      musicBus.gain.linearRampToValueAtTime(musicWanted ? MUSIC_VOL : 0, ctx.currentTime + 1.5);
      music.next = ctx.currentTime + 0.15;
      if (!musicTimer) musicTimer = setInterval(musicPump, 25);
      if (!tickTimer) tickTimer = setInterval(audioTick, 50);
      syncRunning(); // unlocked while muted: build the graph, but keep it stopped
    } catch (e) { ctx = null; console.warn('[audio] init failed', e); }
    initBgm();
    gestureBgm();
  };

  /* ------------------------------------------------------------ background track (Valkyries) */
  function initBgm() {
    if (bgm || bgmErr || typeof Audio === 'undefined') return;
    try {
      bgm = new Audio();
      if (bgm.canPlayType && !bgm.canPlayType('audio/ogg; codecs="vorbis"')) { bgm = null; bgmErr = true; return; } // e.g. old Safari: keep the synth tune
      bgm.src = BGM_SRC; bgm.loop = true; bgm.preload = 'auto'; bgm.volume = 0;
      bgm.addEventListener('error', function () { bgmErr = true; bgm = null; bgmPlaying = false; });
    } catch (e) { bgm = null; bgmErr = true; }
  }
  // iOS: an <audio> element may start playing only from a user gesture (or once it has played in one), and the
  // track is started from the 50 ms tick, so there play() was refused: no Valkyries, and the synth tune had
  // stepped aside for them, so a run was silent. Every unlock (a tap / key) until then: route the element through
  // Web Audio (once) and prime it (play muted + pause, inside the gesture). A refused play() marks it blocked:
  // the synth tune plays instead, and the next gesture primes it again.
  function gestureBgm() {
    if (!bgm) return;
    routeBgm();
    if (bgmBlocked) { bgmBlocked = false; bgmPrimed = false; }
    if (bgmPrimed || bgmPlaying) return;
    bgmPrimed = true;
    try {
      bgm.muted = true;
      var pr = bgm.play();
      var done = function () { if (!bgmPlaying) bgm.pause(); bgm.muted = false; };
      if (pr && pr.then) pr.then(done, function () { bgm.muted = false; bgmPrimed = false; }); else done();
    } catch (e) { bgm.muted = false; bgmPrimed = false; }
  }
  // iOS also ignores <audio>.volume (always 1: no fades, the track ~2.5x too loud for the mix). Served over
  // http(s) the element plays through a Web Audio gain instead (MediaElementSource -> gain -> destination, the
  // same level as the element volume was). Not on file://: there the element's output would be silenced (CORS).
  function routeBgm() {
    if (bgmGain || !bgm || !ctx || !ctx.createMediaElementSource || !/^https?:$/.test(location.protocol)) return;
    try {
      var src = ctx.createMediaElementSource(bgm), gn = ctx.createGain();
      gn.gain.value = bgmVol; src.connect(gn); gn.connect(ctx.destination);
      bgmGain = gn; bgm.volume = 1;
    } catch (e) { bgmGain = null; }
  }
  function bgmWanted(st) { return st === 'gauge' || st === 'ramp' || st === 'flight' || st === 'end'; }
  // called from the 50 ms tick: ease the volume toward the target, start/stop the element at the ends of the fade
  function bgmTick(target) {
    if (!bgm) return false;
    var k = target > bgmVol ? 0.06 : 0.09; // ~0.8 s fade in, ~0.55 s fade out
    bgmVol = Math.abs(target - bgmVol) < k ? target : bgmVol + (target > bgmVol ? k : -k);
    if (bgmVol > 0 && !bgmPlaying) {
      bgmPlaying = true;
      bgm.muted = false;
      var pr = bgm.play();
      if (pr && pr.catch) pr.catch(function () { bgmPlaying = false; bgmBlocked = true; bgmVol = 0; });
    } else if (bgmVol <= 0 && bgmPlaying) { bgm.pause(); bgmPlaying = false; }
    if (bgmGain) bgmGain.gain.setTargetAtTime(clamp(bgmVol, 0, 1), ctx.currentTime, 0.02);
    else { try { bgm.volume = clamp(bgmVol, 0, 1); } catch (e) {} }
    return bgmVol > 0.02;
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && bgm && bgmPlaying) { bgm.pause(); bgmPlaying = false; bgmVol = 0; }
    syncRunning();
  });

  /* ------------------------------------------------------------ primitives */
  function T0(t) { return t == null ? ctx.currentTime + 0.005 : t; }
  function out(node, o) {
    var last = node;
    if (o && o.pan && ctx.createStereoPanner) { var p = ctx.createStereoPanner(); p.pan.value = clamp(o.pan, -1, 1); node.connect(p); last = p; }
    last.connect((o && o.bus) || sfxBus);
    var rv = o && o.rev != null ? o.rev : 0.12;
    if (rv > 0 && revIn) { var s = ctx.createGain(); s.gain.value = rv; last.connect(s); s.connect(revIn); }
  }
  // time-based voice accounting (robust even if onended never fires)
  function track(src, t, dur) {
    voiceEnds.push(t + dur + 0.06);
    src.start(t); src.stop(t + dur + 0.06);
  }
  function activeVoices() {
    var now = ctx.currentTime, j = 0;
    for (var i = 0; i < voiceEnds.length; i++) if (voiceEnds[i] > now) voiceEnds[j++] = voiceEnds[i];
    voiceEnds.length = j;
    return j;
  }
  function env(g, t, a, peak, dur) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(a + 0.01, dur));
  }
  function biquad(type, f, q) { var b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q == null ? 0.8 : q; return b; }

  // tone(type, f0, f1, dur, vol, t, {a, glide, lin, vib, vibDepth, detune, filter, ff, ff1, q, pan, rev, bus, drive})
  function tone(type, f0, f1, dur, vol, t, o) {
    o = o || {}; t = T0(t);
    var osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = type; osc.frequency.setValueAtTime(f0, t);
    if (f1 && f1 !== f0) {
      if (o.lin) osc.frequency.linearRampToValueAtTime(f1, t + (o.glide || dur));
      else osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + (o.glide || dur));
    }
    if (o.detune) osc.detune.value = o.detune;
    if (o.vib) {
      var l = ctx.createOscillator(), lg = ctx.createGain();
      l.frequency.value = o.vib; lg.gain.value = o.vibDepth || f0 * 0.03;
      l.connect(lg); lg.connect(osc.frequency); l.start(t); l.stop(t + dur + 0.06);
    }
    env(g, t, o.a != null ? o.a : Math.min(0.008, dur * 0.2), vol, dur);
    var node = osc;
    if (o.drive) { var sh = ctx.createWaveShaper(); sh.curve = shaper.curve; node.connect(sh); node = sh; }
    if (o.filter) {
      var f = biquad(o.filter, o.ff || 2000, o.q);
      if (o.ff1) f.frequency.exponentialRampToValueAtTime(Math.max(30, o.ff1), t + dur);
      node.connect(f); node = f;
    }
    node.connect(g); out(g, o);
    track(osc, t, dur);
    return osc;
  }
  // noise(dur, vol, filterType, f0, f1, t, q, {a, pan, rev, bus, rate})
  function noise(dur, vol, type, f0, f1, t, q, o) {
    o = o || {}; t = T0(t);
    var s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
    if (o.rate) s.playbackRate.value = o.rate;
    var f = biquad(type || 'lowpass', f0 || 1000, q);
    if (f1) f.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
    var g = ctx.createGain();
    env(g, t, o.a != null ? o.a : 0.004, vol, dur);
    s.connect(f); f.connect(g); out(g, o);
    voiceEnds.push(t + dur + 0.06);
    s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.06);
  }
  // FM bell / glockenspiel / music box
  function bell(f, dur, vol, t, o) {
    o = o || {}; t = T0(t);
    var car = ctx.createOscillator(), mod = ctx.createOscillator(), mg = ctx.createGain(), g = ctx.createGain();
    car.type = 'sine'; mod.type = 'sine';
    car.frequency.value = f; mod.frequency.value = f * (o.ratio || 3.5);
    var idx = f * (o.index == null ? 2 : o.index);
    mg.gain.setValueAtTime(idx, t); mg.gain.exponentialRampToValueAtTime(Math.max(1, idx * 0.04), t + dur * 0.7);
    mod.connect(mg); mg.connect(car.frequency);
    env(g, t, o.a || 0.002, vol, dur);
    car.connect(g); out(g, o);
    mod.start(t); mod.stop(t + dur + 0.06);
    track(car, t, dur);
  }
  // brassy fanfare voice
  function brass(f, dur, vol, t, o) {
    o = o || {}; t = T0(t);
    var g = ctx.createGain(), lp = biquad('lowpass', f * 1.5, 2.2);
    lp.frequency.setValueAtTime(f * 1.2, t);
    lp.frequency.linearRampToValueAtTime(f * 7, t + 0.06);
    lp.frequency.exponentialRampToValueAtTime(f * 2.4, t + dur);
    for (var i = 0; i < 2; i++) {
      var osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = f; osc.detune.value = i ? 8 : -8;
      osc.connect(lp); track(osc, t, dur);
    }
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.035);
    g.gain.linearRampToValueAtTime(vol * 0.7, t + Math.max(0.06, dur * 0.6));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    lp.connect(g); out(g, o);
  }
  // soft pad note (music)
  function pad(f, dur, vol, t, o) {
    o = o || {}; t = T0(t);
    var g = ctx.createGain(), lp = biquad('lowpass', o.ff || 1400, 0.5);
    for (var i = 0; i < 2; i++) {
      var osc = ctx.createOscillator(); osc.type = 'triangle'; osc.frequency.value = f; osc.detune.value = i ? 7 : -7;
      osc.connect(lp); track(osc, t, dur + 0.4);
    }
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + Math.min(0.35, dur * 0.3));
    g.gain.setValueAtTime(vol, t + dur * 0.75);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.4);
    lp.connect(g); out(g, o);
  }
  function pluck(f, dur, vol, t, o) {
    o = o || {}; t = T0(t);
    var g = ctx.createGain(), lp = biquad('lowpass', f * 5, 1.5);
    lp.frequency.setValueAtTime(f * 8, t); lp.frequency.exponentialRampToValueAtTime(f * 1.5, t + dur);
    var o1 = ctx.createOscillator(); o1.type = 'triangle'; o1.frequency.value = f;
    var o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = f / 2;
    o1.connect(lp); o2.connect(lp);
    env(g, t, 0.006, vol, dur);
    lp.connect(g); out(g, o);
    track(o1, t, dur); track(o2, t, dur);
  }
  // dog voice: formant-filtered sawtooth "ruff"
  function bark(t, pitch, vol) {
    t = T0(t); pitch = pitch || 1; vol = vol || 0.45;
    var osc = ctx.createOscillator(); osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(330 * pitch, t);
    osc.frequency.linearRampToValueAtTime(520 * pitch, t + 0.035);
    osc.frequency.exponentialRampToValueAtTime(230 * pitch, t + 0.17);
    var f1 = biquad('bandpass', 750 * pitch, 3.5), f2 = biquad('bandpass', 1650 * pitch, 5), g2 = ctx.createGain(), g = ctx.createGain();
    g2.gain.value = 0.7;
    osc.connect(f1); osc.connect(f2); f2.connect(g2);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.016);
    g.gain.linearRampToValueAtTime(vol * 0.55, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    f1.connect(g); g2.connect(g); out(g, { rev: 0.1 });
    track(osc, t, 0.2);
    noise(0.05, vol * 0.5, 'bandpass', 1300 * pitch, null, t, 1.2, { rev: 0 });
  }
  function yelp(t, pitch) {
    t = T0(t); pitch = pitch || 1;
    tone('sawtooth', 900 * pitch, 1350 * pitch, 0.07, 0.18, t, { filter: 'bandpass', ff: 1600 * pitch, q: 3 });
    tone('sawtooth', 1350 * pitch, 600 * pitch, 0.32, 0.22, t + 0.07, { filter: 'bandpass', ff: 1400 * pitch, q: 3, vib: 9, vibDepth: 40 });
  }
  function hoho(t) {
    t = T0(t);
    for (var i = 0; i < 3; i++) {
      var st = t + i * 0.27, f0 = i === 2 ? 112 : 124, f1 = i === 2 ? 84 : 104;
      var osc = ctx.createOscillator(); osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f0, st); osc.frequency.exponentialRampToValueAtTime(f1, st + 0.22);
      var g = ctx.createGain();
      var fa = biquad('bandpass', 470, 6), fb = biquad('bandpass', 820, 8), fc = biquad('bandpass', 2600, 10), gb = ctx.createGain(), gc = ctx.createGain();
      gb.gain.value = 0.6; gc.gain.value = 0.15;
      osc.connect(fa); osc.connect(fb); osc.connect(fc); fb.connect(gb); fc.connect(gc);
      fa.connect(g); gb.connect(g); gc.connect(g);
      g.gain.setValueAtTime(0.0001, st);
      g.gain.linearRampToValueAtTime(0.9, st + 0.035);
      g.gain.exponentialRampToValueAtTime(0.0001, st + (i === 2 ? 0.34 : 0.22));
      out(g, { rev: 0.25 });
      track(osc, st, 0.36);
      noise(0.06, 0.12, 'bandpass', 1100, null, st - 0.02, 1.5, { rev: 0 });
    }
  }
  function giggle(t) {
    t = T0(t);
    for (var i = 0; i < 5; i++) tone('square', 1250 + (i % 2) * 220 - i * 30, 1000, 0.065, 0.05, t + i * 0.075, { filter: 'bandpass', ff: 2300, q: 3, rev: 0.15 });
  }
  function jingle(t, vol) {
    t = T0(t); vol = vol || 0.05;
    for (var i = 0; i < 3; i++) bell(R(3200, 4600), 0.14, vol, t + i * R(0.008, 0.025), { ratio: 1.41, index: 2.5, rev: 0.15, pan: R(-0.4, 0.4) });
    noise(0.06, vol * 0.8, 'highpass', 7000, null, t, 0.7, { rev: 0.05 });
  }
  function crackle(t, n, span, vol) {
    t = T0(t);
    for (var i = 0; i < n; i++) noise(0.012 + Math.random() * 0.02, (vol || 0.2) * R(0.4, 1), 'highpass', R(1500, 4000), null, t + Math.random() * span, 0.8, { rev: 0.05, pan: R(-0.5, 0.5) });
  }
  function firepop(t, vol) {
    t = T0(t); vol = vol || 0.35;
    noise(0.16, vol, 'bandpass', 1400, 300, t, 1.2, { rev: 0.3, pan: R(-0.6, 0.6) });
    tone('sine', 180, 60, 0.12, vol * 0.6, t);
    crackle(t + 0.12, 10, 0.45, vol * 0.45);
  }
  function whoosh(dur, vol, f0, f1, t, q) { noise(dur, vol, 'bandpass', f0, f1, t, q || 1.2, { a: dur * 0.35, rev: 0.1 }); }
  function thump(f, vol, t) { tone('sine', f, f * 0.3, 0.3, vol, t); noise(0.12, vol * 0.6, 'lowpass', 1800, 150, t, 0.7); }

  /* ------------------------------------------------------------ SFX table */
  var PENTA = [72, 74, 76, 79, 81, 84, 86, 88, 91, 93, 96];
  var SFX = {
    click: function () { tone('square', 1500, 900, 0.035, 0.06, null, { filter: 'lowpass', ff: 4000, rev: 0.02 }); tone('sine', 760, null, 0.06, 0.12); },
    select: function () { bell(1046.5, 0.25, 0.12); bell(1568, 0.3, 0.09, ctx.currentTime + 0.06); },
    back: function () { bell(784, 0.2, 0.1); bell(523, 0.25, 0.08, ctx.currentTime + 0.06); },
    tick: function (o) { var v = (o && o.v) || 0; tone('triangle', 500 + v * 900, null, 0.035, 0.1 + v * 0.06, null, { rev: 0 }); },
    tickSweet: function (o) { var v = (o && o.v) || 0.85; bell(1400 + v * 700, 0.12, 0.12, null, { ratio: 2, index: 1, rev: 0.05 }); },
    gaugeStart: function () { tone('triangle', 400, 800, 0.18, 0.08); },
    push: function () {
      var t = ctx.currentTime;
      thump(160, 0.6, t);
      whoosh(0.5, 0.4, 300, 2400, t + 0.02);
      noise(0.25, 0.25, 'highpass', 3000, 6000, t + 0.05, 0.8);
    },
    sweet: function () { var t = ctx.currentTime; [1318.5, 1760, 2093, 2637].forEach(function (f, i) { bell(f, 0.5, 0.1, t + 0.05 + i * 0.055, { rev: 0.3 }); }); },
    launch: function () { var t = ctx.currentTime; whoosh(0.7, 0.35, 250, 1800, t, 0.9); noise(0.9, 0.15, 'bandpass', 900, 1600, t + 0.1, 0.8, { a: 0.3 }); },
    woof: function (o) { var p = (o && o.pitch) || 1, t = ctx.currentTime; bark(t, p, 0.42); bark(t + 0.21, p * 0.96, 0.36); },
    cue: function () {
      var t = ctx.currentTime;
      whoosh(1.7, 0.16, 400, 2800, t, 2);
      tone('sine', 220, 440, 1.7, 0.08, t, { lin: true, a: 0.3, vib: 6, vibDepth: 6 });
      bell(1568, 0.3, 0.1, t); bell(2093, 0.4, 0.09, t + 0.12);
    },
    jump: function () { var t = ctx.currentTime; whoosh(0.4, 0.4, 500, 3500, t, 1); tone('triangle', 300, 900, 0.22, 0.25, t); noise(0.12, 0.25, 'highpass', 4000, null, t, 0.8); },
    perfect: function () {
      var t = ctx.currentTime;
      thump(110, 0.7, t);
      [1046.5, 1318.5, 1568, 2093, 2637].forEach(function (f, i) { bell(f, 0.7, 0.11, t + 0.04 + i * 0.055, { rev: 0.4 }); });
      brass(523.25, 0.5, 0.1, t + 0.04); brass(659.25, 0.5, 0.08, t + 0.04); brass(783.99, 0.6, 0.08, t + 0.04);
      noise(1.0, 0.12, 'highpass', 6000, 9000, t + 0.1, 0.7, { a: 0.1, rev: 0.4 });
    },
    good: function () { var t = ctx.currentTime; bell(1046.5, 0.4, 0.11, t + 0.03); bell(1568, 0.5, 0.1, t + 0.1); },
    early: function () { tone('triangle', 520, 440, 0.25, 0.22); noise(0.2, 0.15, 'bandpass', 1500, 600, null, 1); },
    missed: function () {
      var t = ctx.currentTime;
      tone('sine', 1300, 260, 0.75, 0.16, t, { vib: 7, vibDepth: 30 });
      tone('sawtooth', 220, 110, 0.5, 0.12, t + 0.55, { filter: 'lowpass', ff: 700 });
      tone('sawtooth', 207, 98, 0.7, 0.12, t + 0.95, { filter: 'lowpass', ff: 600 });
    },
    flap: function () {
      var t = ctx.currentTime, p = R(0.88, 1.12);
      noise(0.18, 1.6, 'bandpass', 850 * p, 260 * p, t, 1.4, { a: 0.02, rev: 0.05 });
      noise(0.1, 0.25, 'lowpass', 500 * p, 150, t, 0.8, { rev: 0 });
      tone('sine', 240 * p, 420 * p, 0.09, 0.08, t, { rev: 0 });
    },
    flapWings: function () {
      SFX.flap();
      var t = ctx.currentTime;
      bell(mtof(PENTA[(Math.random() * 6 | 0) + 3]), 0.6, 0.06, t + 0.03, { ratio: 2, index: 0.8, rev: 0.5 });
    },
    tired: function () { var t = ctx.currentTime; tone('square', 330, 290, 0.1, 0.07, t, { filter: 'lowpass', ff: 1500 }); tone('square', 260, 210, 0.16, 0.07, t + 0.12, { filter: 'lowpass', ff: 1200 }); },
    bounce: function (o) {
      var s = (o && o.strength) || 0.4, t = ctx.currentTime;
      tone('sine', 120 + s * 60, 48, 0.2 + s * 0.12, 0.3 + s * 0.45, t);
      noise(0.16 + s * 0.12, 0.2 + s * 0.35, 'lowpass', 1600 + s * 1400, 200, t, 0.7);
      noise(0.08, 0.1 + s * 0.15, 'bandpass', 2500, 1200, t, 1.5);
    },
    iceBounce: function (o) {
      SFX.bounce(o);
      var t = ctx.currentTime;
      for (var i = 0; i < 4; i++) bell(R(2200, 3800), 0.25, 0.06, t + i * 0.025, { ratio: 2.76, index: 1.5, rev: 0.3 });
    },
    land: function () { noise(0.55, 0.22, 'lowpass', 1500, 250, null, 0.7); },
    stop: function () { noise(0.3, 0.12, 'lowpass', 900, 200, null, 0.7); },
    boing: function () {
      var t = ctx.currentTime;
      tone('sine', 140, 640, 0.11, 0.45, t);
      tone('sine', 640, 210, 0.55, 0.38, t + 0.1, { vib: 16, vibDepth: 55 });
      tone('triangle', 320, 160, 0.4, 0.12, t + 0.1, { vib: 16, vibDepth: 30 });
      giggle(t + 0.3);
      jingle(t + 0.05, 0.04);
    },
    present: function (o) {
      var c = Math.max(1, (o && o.count) || 1), t = ctx.currentTime;
      var m = PENTA[Math.min(PENTA.length - 1, (c - 1) % 8)];
      bell(mtof(m), 0.45, 0.13, t, { rev: 0.3, pan: R(-0.2, 0.2) });
      bell(mtof(m + 7), 0.5, 0.08, t + 0.06, { rev: 0.35 });
      bell(mtof(m + 12), 0.6, 0.05, t + 0.12, { rev: 0.4 });
      noise(0.25, 0.06, 'highpass', 7000, null, t, 0.7);
    },
    rocket: function () {
      var t = ctx.currentTime;
      noise(0.12, 0.6, 'lowpass', 2500, 400, t, 0.7);
      whoosh(1.2, 0.5, 200, 4500, t, 1.1);
      tone('sawtooth', 90, 420, 1.1, 0.09, t, { filter: 'lowpass', ff: 900 });
      crackle(t + 0.05, 16, 1.1, 0.22);
      thump(68, 0.4, t + 0.01);                                                   // ignition kick (a rocket, not a firework)
      noise(0.9, 0.16, 'lowpass', 600, 140, t + 0.1, 0.8, { a: 0.15, rev: 0.25 }); // engine roar tail
    },
    wings: function () {
      var t = ctx.currentTime;
      [880, 1108.7, 1318.5, 1661.2].forEach(function (f) { tone('sine', f, null, 1.5, 0.05, t, { a: 0.25, vib: 5, vibDepth: 5, rev: 0.6 }); tone('triangle', f / 2, null, 1.5, 0.035, t, { a: 0.3, rev: 0.6 }); });
      for (var i = 0; i < 8; i++) bell(mtof(PENTA[i + 2] + 2), 0.6, 0.06, t + i * 0.045, { ratio: 2, index: 0.8, rev: 0.5 });
    },
    kick: function () {
      var t = ctx.currentTime;
      tone('sine', 190, 55, 0.18, 0.8, t, { drive: true });
      noise(0.06, 0.5, 'bandpass', 2200, null, t, 1.2);
      whoosh(0.5, 0.35, 400, 3000, t + 0.04);
      jingle(t + 0.05, 0.06);
      tone('triangle', 500, 1400, 0.25, 0.12, t + 0.08);
    },
    sleigh: function () {
      var t = ctx.currentTime;
      for (var i = 0; i < 10; i++) jingle(t + i * 0.11 + R(0, 0.03), 0.05);
      hoho(t + 0.15);
      whoosh(1.0, 0.25, 300, 2200, t);
    },
    zap: function () {
      var t = ctx.currentTime;
      tone('sawtooth', 2200, 70, 0.35, 0.22, t, { filter: 'bandpass', ff: 1800, q: 1.5, drive: true });
      tone('square', 58, 62, 0.45, 0.18, t, { vib: 31, vibDepth: 25, filter: 'lowpass', ff: 1200 });
      noise(0.45, 0.5, 'highpass', 3500, 900, t, 0.8);
      crackle(t, 14, 0.45, 0.3);
      noise(2.2, 0.55, 'lowpass', 420, 50, t + 0.18, 0.8, { a: 0.12, rev: 0.5 });
      noise(1.6, 0.35, 'lowpass', 160, 40, t + 0.35, 0.8, { a: 0.2, rev: 0.4 });
    },
    freeze: function () {
      var t = ctx.currentTime;
      [2637, 3136, 3520, 4186, 4699].forEach(function (f, i) { bell(f, 0.5, 0.06, t + i * 0.045, { ratio: 2.76, index: 1.6, rev: 0.45 }); });
      noise(0.8, 0.25, 'highpass', 5000, 9000, t, 0.8, { a: 0.2, rev: 0.3 });
      crackle(t, 18, 0.5, 0.18);
      tone('sine', 1200, 300, 0.6, 0.06, t, { rev: 0.4 });
    },
    crack: function () {
      var t = ctx.currentTime;
      noise(0.05, 0.45, 'highpass', R(1800, 3200), null, t, 1);
      bell(R(1800, 3200), 0.12, 0.05, t, { ratio: 2.76, index: 1.2, rev: 0.2 });
    },
    fizz: function () { var t = ctx.currentTime; noise(0.3, 0.28, 'highpass', 2600, 1200, t, 0.8); tone('sine', 520, 700, 0.12, 0.05, t, { rev: 0.2 }); },
    cooled: function () { var t = ctx.currentTime; noise(0.8, 0.32, 'highpass', 3200, 700, t, 0.8); whoosh(0.5, 0.25, 400, 2200, t + 0.05); tone('triangle', 440, 880, 0.3, 0.12, t + 0.1, { rev: 0.4 }); bell(1319, 0.5, 0.07, t + 0.3, { rev: 0.4 }); },
    thaw: function () { var t = ctx.currentTime; noise(0.45, 0.3, 'highpass', 3000, 900, t, 0.8); for (var i = 0; i < 5; i++) bell(R(2000, 4000), 0.2, 0.04, t + i * 0.05, { ratio: 2.76, index: 1.2 }); },
    shatter: function () {
      var t = ctx.currentTime;
      thump(140, 0.45, t);
      noise(0.5, 0.6, 'highpass', 2500, 7000, t, 0.7);
      for (var i = 0; i < 16; i++) bell(R(2200, 6500), R(0.12, 0.4), R(0.03, 0.07), t + R(0, 0.45), { ratio: 2.76, index: R(1, 2.5), rev: 0.3, pan: R(-0.7, 0.7) });
    },
    updraft: function () { var t = ctx.currentTime; whoosh(1.4, 0.32, 180, 1100, t, 0.8); tone('sine', 196, 392, 1.2, 0.05, t, { a: 0.3, rev: 0.5 }); tone('sine', 247, 494, 1.2, 0.04, t, { a: 0.3, rev: 0.5 }); },
    satClank: function () {
      var t = ctx.currentTime;
      [523, 1187, 1730, 2611].forEach(function (f, i) { bell(f, 0.9 - i * 0.15, 0.08, t, { ratio: 2.41, index: 2.2, rev: 0.35 }); });
      noise(0.2, 0.5, 'bandpass', 3200, 1200, t, 0.8);
      tone('square', 150, 55, 0.28, 0.1, t, { filter: 'lowpass', ff: 900 });
    },
    nearMiss: function () { var t = ctx.currentTime; whoosh(0.45, 0.28, 700, 2600, t); tone('sine', 880, 1320, 0.18, 0.05, t + 0.12, { rev: 0.3 }); },
    truckHorn: function () {
      var t = ctx.currentTime;
      for (var h = 0; h < 2; h++) {
        tone('sawtooth', 311, 305, 0.34, 0.05, t + h * 0.45, { a: 0.02, filter: 'lowpass', ff: 1800, rev: 0.25 });
        tone('sawtooth', 392, 386, 0.34, 0.04, t + h * 0.45, { a: 0.02, filter: 'lowpass', ff: 1800, rev: 0.25 });
      }
    },
    bearKick: function () {
      var t = ctx.currentTime;
      tone('sawtooth', 120, 60, 0.6, 0.12, t, { a: 0.01, filter: 'lowpass', ff: 700, rev: 0.3 });  // ROAR
      noise(0.5, 0.25, 'bandpass', 500, 300, t, 1.5, { a: 0.02 });
      thump(90, 0.5, t + 0.05);
      whoosh(1.2, 0.35, 300, 2400, t + 0.1, 0.9);
    },
    windIn: function () { var t = ctx.currentTime; noise(1.6, 0.3, 'bandpass', 700, 1500, t, 6, { a: 0.4, rev: 0.4 }); tone('sine', 520, 760, 1.4, 0.05, t, { a: 0.4, vib: 5, vibDepth: 20, rev: 0.5 }); },
    ufo: function () {
      var t = ctx.currentTime;
      tone('sine', 400, 1100, 0.6, 0.14, t, { vib: 8, vibDepth: 60, rev: 0.5 });
      tone('sine', 1100, 650, 0.7, 0.14, t + 0.6, { vib: 8, vibDepth: 60, rev: 0.5 });
      tone('triangle', 200, 300, 1.3, 0.06, t, { vib: 4, vibDepth: 15, rev: 0.5 });
      whoosh(1.0, 0.18, 600, 2400, t + 0.2, 3);
    },
    release: function () { var t = ctx.currentTime; whoosh(0.5, 0.3, 2400, 400, t); bell(1568, 0.4, 0.06, t, { rev: 0.4 }); },
    sputter: function () { var t = ctx.currentTime; for (var i = 0; i < 4; i++) noise(0.05, 0.2 - i * 0.04, 'lowpass', 900, 300, t + i * 0.07, 1); },
    meteorWarn: function () { var t = ctx.currentTime; for (var i = 0; i < 3; i++) { tone('square', 990, null, 0.08, 0.07, t + i * 0.16, { filter: 'lowpass', ff: 3000, rev: 0.05 }); tone('square', 740, null, 0.08, 0.07, t + i * 0.16 + 0.08, { filter: 'lowpass', ff: 3000, rev: 0.05 }); } },
    meteor: function () {
      var t = ctx.currentTime;
      noise(1.5, 0.7, 'lowpass', 250, 3000, t, 0.9, { a: 0.4 });
      tone('sawtooth', 70, 160, 1.3, 0.14, t, { filter: 'lowpass', ff: 500, drive: true });
      crackle(t + 0.2, 20, 1.2, 0.2);
    },
    splat: function () {
      var t = ctx.currentTime;
      noise(0.45, 1.0, 'bandpass', 1000, 160, t, 0.9);
      noise(0.6, 0.6, 'lowpass', 2200, 120, t, 0.7, { rev: 0.3 });
      tone('sine', 280, 45, 0.45, 0.95, t, { drive: true });
      tone('sawtooth', 420, 110, 0.3, 0.14, t + 0.08, { filter: 'lowpass', ff: 900, q: 4 });
      for (var i = 0; i < 9; i++) tone('sine', R(900, 2200), R(1500, 3200), 0.05, 0.07, t + 0.12 + Math.random() * 0.6, { rev: 0.25, pan: R(-0.6, 0.6) });
      yelp(t + 0.18, 1);
    },
    kaboom: function () {
      var t = ctx.currentTime;
      tone('sine', 85, 22, 2.2, 1.0, t, { drive: true, a: 0.005, rev: 0.3 });
      tone('sawtooth', 55, 28, 1.2, 0.22, t, { filter: 'lowpass', ff: 300, drive: true });
      noise(2.6, 1.0, 'lowpass', 5000, 45, t, 0.7, { rev: 0.5 });
      noise(0.25, 0.6, 'highpass', 2000, 600, t, 0.7);
      crackle(t + 0.15, 30, 2.2, 0.28);
      noise(3.0, 0.35, 'lowpass', 200, 40, t + 0.4, 0.8, { a: 0.4, rev: 0.6 });
    },
    milestone: function () {
      var t = ctx.currentTime;
      [392, 523.25, 659.25].forEach(function (f, i) { brass(f, 0.16, 0.12, t + i * 0.1); });
      brass(783.99, 0.7, 0.13, t + 0.3); brass(523.25, 0.7, 0.08, t + 0.3); brass(659.25, 0.7, 0.07, t + 0.3);
      bell(2093, 0.8, 0.06, t + 0.3, { rev: 0.5 });
    },
    fanfareBig: function () {
      var t = ctx.currentTime;
      [392, 392, 523.25, 659.25].forEach(function (f, i) { brass(f, 0.14, 0.12, t + i * 0.11); });
      [523.25, 659.25, 783.99, 1046.5].forEach(function (f) { brass(f, 1.2, 0.08, t + 0.45); });
      tone('sine', 65.4, 65.4, 1.4, 0.4, t + 0.45);
      for (var i = 0; i < 6; i++) bell(mtof(84 + [0, 4, 7, 12, 16, 19][i]), 0.9, 0.05, t + 0.45 + i * 0.06, { rev: 0.6 });
    },
    signpost: function () { var t = ctx.currentTime; bell(1568, 0.5, 0.1, t, { ratio: 1.4, index: 1.5, rev: 0.3 }); bell(2093, 0.7, 0.09, t + 0.13, { ratio: 1.4, index: 1.5, rev: 0.3 }); },
    space: function () {
      var t = ctx.currentTime;
      [220, 329.6, 440, 554.4, 659.3].forEach(function (f, i) { tone('sine', f, null, 2.8, 0.05, t + i * 0.12, { a: 0.8, vib: 4, vibDepth: 3, rev: 0.8 }); });
      noise(2.5, 0.12, 'bandpass', 300, 3000, t, 4, { a: 1.2, rev: 0.7 });
    },
    results: function () {
      var t = ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) { bell(f, 0.6, 0.1, t + i * 0.1, { rev: 0.35 }); });
      pluck(130.8, 0.6, 0.3, t + 0.4);
    },
    newBest: function () {
      var t = ctx.currentTime;
      SFX.fanfareBig();
      for (var i = 0; i < 6; i++) jingle(t + 0.6 + i * 0.12, 0.05);
      firepop(t + 0.9, 0.25); firepop(t + 1.4, 0.22); firepop(t + 1.9, 0.2);
    },
    // ---- warp easter egg (original synth design: no borrowed themes)
    warpEngage: function () {
      var t = ctx.currentTime;
      // rising 3-note "engage" chime over a deep spool-up, then the whoosh into warp
      [659.25, 987.77, 1318.5].forEach(function (f, i) { bell(f, 0.55, 0.09, t + i * 0.07, { ratio: 2.01, index: 0.9, rev: 0.5 }); });
      tone('sine', 70, 220, 0.7, 0.22, t, { a: 0.25, rev: 0.3 });
      tone('sawtooth', 110, 880, 0.75, 0.05, t + 0.05, { filter: 'lowpass', ff: 900, ff1: 5000, a: 0.3, rev: 0.4 });
      whoosh(1.0, 0.42, 300, 5200, t + 0.2, 1.4);
      noise(0.6, 0.12, 'highpass', 5000, 11000, t + 0.45, 0.7, { a: 0.05, rev: 0.6 });
    },
    warpUp: function (o) {
      var lv = (o && o.level) || 2, t = ctx.currentTime, f = 300 + lv * 110;
      whoosh(0.55, 0.3, f, f * 6, t, 1.6);
      tone('sine', f * 0.5, f * 1.4, 0.35, 0.07, t, { a: 0.08, rev: 0.4 });
      bell(880 * Math.pow(2, (lv - 1) / 12), 0.35, 0.05, t + 0.1, { ratio: 2.01, index: 0.7, rev: 0.5 });
    },
    redAlert: function () {
      var t = ctx.currentTime;
      // klaxon: two-tone swept whoop, three times
      for (var i = 0; i < 3; i++) {
        var st = t + i * 0.62;
        tone('sawtooth', 420, 760, 0.46, 0.16, st, { filter: 'bandpass', ff: 1100, q: 1.2, a: 0.03, rev: 0.25, lin: true });
        tone('square', 210, 380, 0.46, 0.06, st, { filter: 'lowpass', ff: 1400, a: 0.03, rev: 0.2, lin: true });
      }
    },
    // ---- Falker crew: a reversing-truck beeper on a mishap (OOPS, FALKER! / FALK-TASTROPHE! ...)
    falked: function () {
      var t = ctx.currentTime;
      for (var i = 0; i < 3; i++) tone('square', 1046, null, 0.13, 0.07, t + i * 0.24, { filter: 'lowpass', ff: 2600, a: 0.004, rev: 0.12 });
    },
    // ---- helicopter / helmet
    heliRide: function () {
      var t = ctx.currentTime;
      tone('sine', 300, 120, 0.12, 0.35, t, { drive: true });               // clank of grabbing the skid
      bell(1800, 0.25, 0.05, t, { ratio: 2.76, index: 2, rev: 0.2 });
      for (var i = 0; i < 10; i++) noise(0.07, 0.3 * (1 - i / 12), 'lowpass', 650, 300, t + 0.05 + i * 0.075, 0.9, { rev: 0.05 }); // rotor swell
      whoosh(0.9, 0.25, 300, 1800, t + 0.05);
    },
    helmetOn: function () {
      var t = ctx.currentTime;
      tone('square', 2200, 1400, 0.03, 0.08, t, { filter: 'bandpass', ff: 2400, q: 2, rev: 0.05 }); // click
      tone('sine', 900, 600, 0.05, 0.12, t + 0.035, { rev: 0.05 });
      noise(0.55, 0.22, 'highpass', 2600, 6500, t + 0.06, 0.8, { a: 0.04, rev: 0.25 });          // seal hiss
      bell(1568, 0.4, 0.04, t + 0.25, { ratio: 2, index: 0.8, rev: 0.5 });
    },
    helmetOff: function () {
      var t = ctx.currentTime;
      noise(0.35, 0.15, 'highpass', 6000, 2500, t, 0.8, { a: 0.02, rev: 0.2 });
      tone('square', 1400, 2000, 0.03, 0.06, t + 0.3, { filter: 'bandpass', ff: 2200, q: 2, rev: 0.05 });
    },
    // ---- rare space super-rocket (objects.js 'spaceRocket'): radar ping when spotted, ignition rumble on ride
    spaceRocketSpot: function () {
      var t = ctx.currentTime;
      bell(1318.5, 0.6, 0.08, t, { ratio: 2.01, index: 0.6, rev: 0.6 });
      bell(1318.5, 0.6, 0.05, t + 0.32, { ratio: 2.01, index: 0.6, rev: 0.6 });
      tone('sine', 60, 48, 1.4, 0.16, t + 0.05, { a: 0.4, rev: 0.3 });            // distant engine rumble
      noise(1.3, 0.1, 'lowpass', 260, 120, t + 0.05, 0.8, { a: 0.5, rev: 0.4 });
    },
    spaceRocketRide: function () {
      var t = ctx.currentTime;
      tone('sine', 120, 34, 2.2, 0.75, t, { drive: true, a: 0.02, rev: 0.35 });   // the big low ignition
      tone('sawtooth', 46, 38, 2.0, 0.16, t, { filter: 'lowpass', ff: 260, drive: true, a: 0.1 });
      noise(2.4, 0.7, 'lowpass', 1400, 90, t, 0.8, { a: 0.03, rev: 0.45 });       // roar
      noise(0.3, 0.35, 'highpass', 2600, 900, t, 0.7);                            // clamp release hiss
      crackle(t + 0.1, 24, 1.8, 0.2);
      [392, 523.25, 783.99].forEach(function (f, i) { brass(f, 0.5, 0.06, t + 0.25 + i * 0.12, { rev: 0.4 }); }); // "next stop" fanfare
    },
    // ---- shiver in space: chattering teeth + a little lip "brrr"
    shiver: function () {
      var t = ctx.currentTime, p = dogPitch();
      for (var i = 0; i < 16; i++) {
        var ct = t + i * 0.042 + Math.random() * 0.01;
        noise(0.018, 0.22 * (1 - i / 22), 'bandpass', 3000 * p + Math.random() * 900, null, ct, 3.5, { a: 0.001, rev: 0.05 });
        tone('square', 1700 * p, 1100 * p, 0.012, 0.025, ct, { filter: 'bandpass', ff: 2200, q: 2, rev: 0 });
      }
      tone('sawtooth', 150 * p, 120 * p, 0.6, 0.06, t + 0.05, { filter: 'lowpass', ff: 700, a: 0.03, vib: 26, vibDepth: 30 * p, rev: 0.1 });
    },
    // stuck in a mud patch: a wet, sucking SPLORCH + a few gloopy bubbles
    mudSplat: function () {
      var t = ctx.currentTime;
      noise(0.55, 1.0, 'lowpass', 700, 120, t, 1.2);
      tone('sine', 190, 40, 0.5, 0.95, t, { drive: true });
      tone('sawtooth', 160, 60, 0.35, 0.16, t + 0.05, { filter: 'lowpass', ff: 500, q: 6 });
      for (var i = 0; i < 6; i++) tone('sine', R(160, 320), R(380, 700), 0.07, 0.12, t + 0.25 + i * 0.13 + Math.random() * 0.05, { rev: 0.15, pan: R(-0.5, 0.5) });
      yelp(t + 0.2, 1);
    },
    pause: function () { var t = ctx.currentTime; bell(784, 0.2, 0.08, t); bell(523.25, 0.3, 0.07, t + 0.07); },
    unpause: function () { var t = ctx.currentTime; bell(523.25, 0.2, 0.07, t); bell(784, 0.3, 0.08, t + 0.07); }
  };
  A.names = function () { return Object.keys(SFX); };

  var MIN_GAP = { tick: 0.025, tickSweet: 0.03, flap: 0.05, flapWings: 0.05, bounce: 0.06, iceBounce: 0.06, present: 0.03, crack: 0.04, click: 0.03, land: 0.2,
    warpEngage: 4, warpUp: 0.3, redAlert: 5, falked: 2.5, helmetOn: 1.5, helmetOff: 1.5, heliRide: 0.8,
    spaceRocketSpot: 3, spaceRocketRide: 2, shiver: 1.5, release: 0.3 };
  A.play = function (name, opts) {
    if (!ctx || muted) return;
    var f = SFX[name];
    if (!f) return;
    if (activeVoices() > MAX_VOICES) return;
    var now = ctx.currentTime, gap = MIN_GAP[name] || 0.015;
    if (lastPlay[name] != null && now - lastPlay[name] < gap) return;
    lastPlay[name] = now;
    try { f(opts || {}); } catch (e) { /* ignore audio glitches */ }
  };

  /* ------------------------------------------------------------ continuous loops */
  // Continuous loops are built once and keep running, but a loop's output gain g is only connected (to l.outs)
  // while it is audible: the audio thread only computes nodes it pulls toward the destination, so a parked loop
  // (sources, filters, LFOs) costs nothing. Every loop starts parked; audioTick parks one ~0.8 s after its target
  // drops to 0 (the 0.12 s release has faded it out by then) and unparks it as soon as the target rises.
  function noiseLoop(type, freq, q) {
    var s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
    var f = biquad(type, freq, q), g = ctx.createGain(); g.gain.value = 0;
    s.connect(f); f.connect(g);
    s.start(0, Math.random() * 1.5);
    return { srcs: [s], f: f, g: g, oscs: [], outs: [sfxBus], live: false, zeroAt: 0 };
  }
  function parkLoop(l, live) {
    if (l.live === live) return;
    l.live = live;
    if (live) for (var i = 0; i < l.outs.length; i++) l.g.connect(l.outs[i]);
    else l.g.disconnect();
  }
  function buildLoops() {
    loops.sled = noiseLoop('bandpass', 900, 0.8);
    var rumble = noiseLoop('lowpass', 160, 0.7); loops.rumble = rumble;
    loops.air = noiseLoop('bandpass', 400, 0.6);
    loops.fire = noiseLoop('lowpass', 650, 0.6);
    loops.thrust = noiseLoop('bandpass', 700, 0.9);
    var to = ctx.createOscillator(); to.type = 'sawtooth'; to.frequency.value = 55;
    var tl = biquad('lowpass', 320, 1), tg = ctx.createGain(); tg.gain.value = 0.5;
    to.connect(tl); tl.connect(tg); tg.connect(loops.thrust.g); to.start();
    loops.thrust.oscs.push({ o: to, base: 55 });
    // UFO beam: warbling theremin pair
    var bg = ctx.createGain(); bg.gain.value = 0;
    var bs = ctx.createGain(); bs.gain.value = 0.35; bs.connect(revIn);
    loops.beam = { srcs: [], g: bg, oscs: [], outs: [sfxBus, bs], live: false, zeroAt: 0 };
    [[310, 'sine', 45], [465, 'triangle', 30]].forEach(function (d) {
      var o = ctx.createOscillator(); o.type = d[1]; o.frequency.value = d[0];
      var l = ctx.createOscillator(), lg = ctx.createGain(); l.frequency.value = 6.5; lg.gain.value = d[2];
      l.connect(lg); lg.connect(o.frequency); o.connect(bg); o.start(); l.start();
      loops.beam.oscs.push({ o: o, base: d[0] });
    });
    // Arctic howl: resonant noise with slow wandering filter
    loops.arctic = noiseLoop('bandpass', 900, 9);
    var al = ctx.createOscillator(), alg = ctx.createGain(); al.frequency.value = 0.27; alg.gain.value = 350;
    al.connect(alg); alg.connect(loops.arctic.f.frequency); al.start();
    loops.updraft = noiseLoop('lowpass', 480, 0.6);
    // helicopter rotor: noise chopped at the blade-pass rate (~13 Hz), low-passed, panned to the chopper
    var rs = ctx.createBufferSource(); rs.buffer = noiseBuf; rs.loop = true;
    var chop = ctx.createGain(); chop.gain.value = 0.5;
    var lfo = ctx.createOscillator(); lfo.type = 'square'; lfo.frequency.value = 13;
    var lfoG = ctx.createGain(); lfoG.gain.value = 0.48; lfo.connect(lfoG); lfoG.connect(chop.gain);
    var rf = biquad('lowpass', 520, 1.1), rg = ctx.createGain(); rg.gain.value = 0;
    var rp = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    rs.connect(chop); chop.connect(rf); rf.connect(rg);
    if (rp) rp.connect(sfxBus);
    var whine = ctx.createOscillator(); whine.type = 'triangle'; whine.frequency.value = 1180;
    var wg = ctx.createGain(); wg.gain.value = 0.035; whine.connect(wg); wg.connect(rg);
    rs.start(0, Math.random() * 1.5); lfo.start(); whine.start();
    loops.rotor = { srcs: [rs], f: rf, g: rg, pan: rp, oscs: [{ o: lfo, base: 13 }, { o: whine, base: 1180 }], outs: [rp || sfxBus], live: false, zeroAt: 0 };
    // space super-rocket engine: deep roar (low noise + detuned saws through a slow-wobbling low-pass)
    loops.srocket = noiseLoop('lowpass', 210, 0.9);
    [[36, 0], [36.6, 7], [72, -5]].forEach(function (d, i) {
      var o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = d[0]; o.detune.value = d[1];
      var og = ctx.createGain(); og.gain.value = i < 2 ? 0.35 : 0.15;
      o.connect(og); og.connect(loops.srocket.f); o.start();
      loops.srocket.oscs.push({ o: o, base: d[0] });
    });
    var sl = ctx.createOscillator(), slg = ctx.createGain(); sl.frequency.value = 5.5; slg.gain.value = 70;
    sl.connect(slg); slg.connect(loops.srocket.f.frequency); sl.start();
  }
  A.loop = function (name, on) { forced[name] = !!on; };

  /* ------------------------------------------------------------ music */
  // Original festive tune, C major, 16 bars (A: 8, B: 8). 8th-note grid; -1 = hold, 0 = rest.
  var BPM = 126, STEP = 60 / BPM / 2;
  var CH = { C: [48, [60, 64, 67]], Am: [45, [57, 60, 64]], F: [41, [53, 57, 60]], G: [43, [55, 59, 62]], Em: [40, [52, 55, 59]], Dm: [38, [50, 53, 57]] };
  var PROG = ['C', 'Am', 'F', 'G', 'C', 'Em', 'F', 'G', 'F', 'G', 'Em', 'Am', 'Dm', 'G', 'C', 'C'];
  var MEL = [
    [76, -1, 79, -1, 84, -1, 83, 81], [81, -1, 76, -1, 72, -1, 0, 76], [77, -1, 81, -1, 84, -1, 81, 77], [79, -1, -1, -1, 74, 76, 77, 79],
    [84, -1, 83, 81, 79, -1, 76, -1], [79, -1, 76, -1, 71, -1, 74, 76], [77, -1, 76, 77, 81, -1, 79, 77], [76, -1, 74, -1, 72, -1, -1, 0],
    [81, 81, -1, 79, 77, -1, 72, -1], [79, 79, -1, 77, 74, -1, 71, -1], [76, 79, 83, -1, 81, 79, 76, -1], [81, -1, 84, -1, 83, -1, 81, -1],
    [77, -1, 81, -1, 86, -1, 84, 81], [83, -1, 79, -1, 74, -1, 77, 76], [76, -1, 79, -1, 84, -1, 88, -1], [84, -1, -1, -1, 0, 0, 0, 0]
  ];
  var LAYERS = {
    menu:    { pad: 0.6, bass: 0.55, mel: 0.8, arp: 0.0, shaker: 0.4, kick: 0, snare: 0, bells: 0.5 },
    run:     { pad: 0.45, bass: 0.8, mel: 0.5, arp: 0.35, shaker: 0.75, kick: 0.55, snare: 0, bells: 0.35 },
    flight:  { pad: 0.4, bass: 0.85, mel: 0.85, arp: 0.5, shaker: 0.8, kick: 0.8, snare: 0.65, bells: 0.4 },
    space:   { pad: 0.9, bass: 0.25, mel: 0.35, arp: 0.8, shaker: 0, kick: 0, snare: 0, bells: 0.6 },
    end:     { pad: 0.6, bass: 0.25, mel: 0, arp: 0.15, shaker: 0, kick: 0, snare: 0, bells: 0.2 },
    results: { pad: 0.55, bass: 0.55, mel: 0.75, arp: 0.25, shaker: 0.4, kick: 0.3, snare: 0, bells: 0.45 }
  };
  var music = { next: 0, step: 0, mode: 'menu', cur: {} };
  (function () { for (var k in LAYERS.menu) music.cur[k] = LAYERS.menu[k]; })();
  var MB = null; // music bus override for offline rendering

  function scheduleStep(i, t) {
    var L = music.cur, tgt = LAYERS[music.mode] || LAYERS.menu;
    for (var k in tgt) L[k] += (tgt[k] - L[k]) * 0.18;
    var bus = MB || musicBus, o = { bus: bus, rev: 0 };
    var bar = Math.floor(i / 8) % 16, s = i % 8, ch = CH[PROG[bar]], root = ch[0], notes = ch[1];
    // pad
    if (s === 0 && L.pad > 0.02) for (var n = 0; n < 3; n++) pad(mtof(notes[n]), STEP * 8, 0.045 * L.pad, t, o);
    // bass
    if (L.bass > 0.02) {
      var bn = s === 0 || s === 4 ? root : s === 3 || s === 6 ? root + 7 : s === 7 ? root + 12 : 0;
      if (bn) pluck(mtof(bn), s === 0 || s === 4 ? STEP * 1.6 : STEP * 0.9, 0.2 * L.bass, t, o);
    }
    // melody (music-box bell)
    var m = MEL[bar][s];
    if (m > 0 && L.mel > 0.02) {
      var len = 1; while (s + len < 8 && MEL[bar][s + len] === -1) len++;
      bell(mtof(m), STEP * len + 0.35, 0.085 * L.mel, t, { ratio: 2, index: 1.3, bus: bus, rev: 0 });
      bell(mtof(m + 12), STEP * len * 0.6 + 0.2, 0.018 * L.mel, t, { ratio: 3.5, index: 1, bus: bus, rev: 0 });
    }
    // arpeggio
    if (L.arp > 0.02) bell(mtof(notes[[0, 1, 2, 1, 2, 0, 1, 2][s]] + 24), 0.3, 0.03 * L.arp, t, { ratio: 3.5, index: 0.9, bus: bus, rev: 0 });
    // sleigh shaker + bells
    if (L.shaker > 0.02) noise(0.04, (s % 2 ? 0.022 : 0.035) * L.shaker, 'highpass', 7500, null, t, 0.7, o);
    if (L.bells > 0.02 && (s === 2 || s === 6)) for (var j = 0; j < 2; j++) bell(R(3300, 4300), 0.12, 0.018 * L.bells, t + j * 0.012, { ratio: 1.41, index: 2.4, bus: bus, rev: 0 });
    // drums
    if (L.kick > 0.02 && (s === 0 || s === 4)) tone('sine', 150, 42, 0.22, 0.42 * L.kick, t, { a: 0.003, bus: bus, rev: 0 });
    if (L.snare > 0.02 && (s === 2 || s === 6 || (bar % 8 === 7 && s === 7))) {
      noise(0.13, 0.13 * L.snare, 'bandpass', 1900, 1200, t, 0.8, o);
      tone('triangle', 230, 160, 0.06, 0.06 * L.snare, t, o);
    }
  }
  var musicSilenced = false, musicConnected = true, musicSilentAt = 0;
  function parkMusic(live) {
    if (!musicBus || musicConnected === live) return;
    musicConnected = live;
    if (live) { musicBus.connect(musicFilter); musicBus.connect(musicRev); }
    else musicBus.disconnect();
  }
  function musicPump() {
    if (!ctx) return;
    try {
      var now = ctx.currentTime;
      if (muted || !musicWanted || musicSilenced || document.hidden) { music.next = now + 0.05; return; }
      if (music.next < now - 0.25) music.next = now + 0.05; // tab was asleep
      while (music.next < now + 0.14) {
        scheduleStep(music.step, music.next);
        music.next += STEP; music.step++;
      }
    } catch (e) { if (!tickErr) { tickErr = true; console.warn('[audio] music', e); } }
  }
  A.music = function (on) {
    musicWanted = !!on;
    if (ctx) {
      if (on && !musicSilenced) parkMusic(true);
      musicBus.gain.setTargetAtTime(on && !musicSilenced ? MUSIC_VOL : 0, ctx.currentTime, 0.3);
    }
  };

  /* ------------------------------------------------------------ per-tick game-state driver */
  var lastBucket = -1;
  function setG(node, v, tc) { node.gain.setTargetAtTime(v, ctx.currentTime, tc || 0.07); }
  function audioTick() {
    if (!ctx) return;
    try {
      var G = DL.Game, w = G && G.world, p = w && w.player, st = G && G.state, now = ctx.currentTime;
      var paused = !!(G && (G.paused || G.tutStop)); // a tutorial time stop sounds like pause: loops off, music muffled
      var ts = DL.FX && DL.FX.timeScale ? DL.FX.timeScale() : 1;
      if (G && G.cueSlow) ts *= G.cueSlow;
      if (G && G.debugTimeScale != null && G.debugTimeScale < 0.05) ts = 0.3;
      var rate = clamp(0.35 + 0.65 * ts, 0.35, 1);
      var T = { sled: 0, rumble: 0, air: 0, fire: 0, thrust: 0, beam: 0, arctic: 0, updraft: 0, rotor: 0, srocket: 0 };
      var rotorPan = 0;
      var sledF = 900, airF = 400;
      if (p && !paused) {
        var speed = Math.hypot(p.vx || 0, p.vy || 0);
        if (st === 'ramp') { T.sled = 0.1 + clamp(speed / 1800, 0, 1) * 0.3; T.rumble = T.sled * 0.9; sledF = 500 + speed * 0.5; }
        if (st === 'flight') {
          if (p.onGround && p.vx > 60) { T.sled = clamp(p.vx / 1400, 0.05, 0.4); T.rumble = T.sled; sledF = 380 + p.vx * 0.35; }
          if (!p.onGround) {
            var spaceK = DL.Scenery && DL.Scenery.spaceFactor ? DL.Scenery.spaceFactor(p.y) : 0;
            T.air = smooth(300, 4200, speed) * 0.32 * (0.2 + 0.8 * (1 - spaceK));
            airF = 250 + Math.min(speed, 5000) * 0.28;
          }
          T.fire = p.meteor ? 0.6 : (p.heat || 0) * 0.35;
          T.thrust = p.boost ? 0.42 : 0;
          T.beam = p.tow && p.tow.kind === 'ufo' ? 0.13 : 0;
          T.arctic = w.inWind ? 0.25 : (p.frozen > 0 ? 0.07 : 0);
          T.updraft = p.updraft ? 0.22 : 0;
          if (p.tow && p.tow.kind === 'sleigh' && Math.random() < 0.55) jingle(now + Math.random() * 0.04, 0.035);
          // nearest helicopter: positional rotor loop (louder as it closes in, panned left/right)
          var objs = w.objects || [], best = 1e9, bdx = 0;
          for (var oi = 0; oi < objs.length; oi++) {
            var ob = objs[oi];
            if (!ob || !/^(heli|helicopter|chopper)$/.test(ob.type)) continue;
            var dd = Math.hypot(ob.x - p.x, (ob.y || 0) - p.y);
            if (dd < best) { best = dd; bdx = ob.x - p.x; }
          }
          if (p.tow && /heli|chopper/.test(p.tow.kind || '')) { best = 0; bdx = 0; }
          if (best < 4200) { T.rotor = 0.42 * (1 - smooth(500, 4200, best)); rotorPan = clamp(bdx / 1800, -0.85, 0.85); }
          // space super-rocket: full roar while riding, a distant rumble when one is near
          if (srocketRide || (p.tow && /rocket/i.test(p.tow.kind || '')) || (p.boost && /space/i.test(p.boost.kind || ''))) T.srocket = 0.5;
          else {
            var sb = 1e9;
            for (oi = 0; oi < objs.length; oi++) { var so = objs[oi]; if (so && so.type === 'spaceRocket') sb = Math.min(sb, Math.hypot(so.x - p.x, (so.y || 0) - p.y)); }
            if (sb < 5000) T.srocket = 0.28 * (1 - smooth(600, 5000, sb));
          }
          if (T.fire > 0.1 && Math.random() < T.fire) crackle(now, 2, 0.05, 0.12);
        }
      }
      for (var k in T) {
        var l = loops[k]; if (!l) continue;
        var tv = forced[k] ? Math.max(T[k], 0.25) : T[k];
        if (tv > 0) { l.zeroAt = 0; parkLoop(l, true); }
        else if (l.live) { if (!l.zeroAt) l.zeroAt = now; else if (now - l.zeroAt > 0.8) parkLoop(l, false); }
        setG(l.g, tv, tv > 0 ? 0.05 : 0.12);
        for (var s = 0; s < l.srcs.length; s++) l.srcs[s].playbackRate.setTargetAtTime(rate, now, 0.05);
        for (s = 0; s < l.oscs.length; s++) l.oscs[s].o.frequency.setTargetAtTime(l.oscs[s].base * rate, now, 0.05);
      }
      if (loops.sled) loops.sled.f.frequency.setTargetAtTime(sledF * rate, now, 0.08);
      if (loops.air) loops.air.f.frequency.setTargetAtTime(airF * rate, now, 0.1);
      if (loops.rotor && loops.rotor.pan) loops.rotor.pan.pan.setTargetAtTime(rotorPan, now, 0.1);
      // gauge needle ticks (rising pitch, sparkly in the sweet spot)
      if (st === 'gauge' && w && w.gauge && !w.gauge.locked && !paused) {
        var gv = w.gauge.value, b = Math.floor(gv * 16);
        if (b !== lastBucket) {
          lastBucket = b;
          var sweet = gv >= DL.CFG.SWEET_MIN && gv <= DL.CFG.SWEET_MAX;
          A.play(sweet ? 'tickSweet' : 'tick', { v: gv });
        }
      } else lastBucket = -1;
      // music arrangement + slow-mo / pause filtering
      var mode = 'menu';
      if (st === 'gauge' || st === 'ramp') mode = 'run';
      else if (st === 'flight') mode = p && p.y > DL.CFG.SPACE_Y * 0.92 ? 'space' : 'flight';
      else if (st === 'end') mode = 'end';
      else if (st === 'results') mode = 'results';
      music.mode = mode;
      var mf = paused ? 650 : ts < 0.7 ? 350 + ts * 2500 : 18000;
      musicFilter.frequency.setTargetAtTime(mf, now, paused ? 0.1 : 0.06);
      musicRev.gain.setTargetAtTime(mode === 'space' ? 0.7 : 0.22, now, 0.5);
      // the Valkyries ride during the run (quieter when paused, in slow-mo, in space and on the end screen)
      var bgOn = !!bgm && !bgmBlocked && musicWanted && !muted && !document.hidden && bgmWanted(st);
      var bgT = bgOn ? volume * BGM_VOL * (paused ? 0.35 : ts < 0.7 ? 0.6 : mode === 'space' ? 0.75 : st === 'end' ? 0.6 : 1) : 0;
      var bgLive = bgmTick(bgT);
      var mv = bgOn || bgLive ? 0 : 1; // synth tune steps aside while the track plays
      if (mv > 0 && musicWanted) {
        musicSilenced = false; musicSilentAt = 0; parkMusic(true);
      } else {
        if (!musicSilentAt) musicSilentAt = now;
        else if (now - musicSilentAt > 0.75) { musicSilenced = true; parkMusic(false); }
      }
      if (musicWanted) musicBus.gain.setTargetAtTime(mv * (paused ? MUSIC_VOL * 0.6 : ts < 0.7 ? MUSIC_VOL * 0.7 : MUSIC_VOL), now, bgOn ? 0.25 : 0.4);
    } catch (e) { if (!tickErr) { tickErr = true; console.warn('[audio] tick', e); } }
  }

  /* ------------------------------------------------------------ offline QA helper */
  // DL.Audio._measure(['kaboom','flap'], secs) -> Promise<[{name, peak, rms}]>  (renders each SFX offline)
  A._measure = function (names, secs) {
    secs = secs || 2.5;
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) return Promise.resolve([]);
    var saved = { ctx: ctx, master: master, comp: comp, sfxBus: sfxBus, musicBus: musicBus, musicFilter: musicFilter, musicRev: musicRev, revIn: revIn, noiseBuf: noiseBuf, shaper: shaper, muted: muted };
    var jobs = names.map(function (name) {
      var oc = new OAC(2, Math.floor(44100 * secs), 44100);
      var g = buildGraph(oc, oc.destination);
      g.musicBus.gain.value = MUSIC_VOL;
      useGraph(oc, g);
      try {
        if (name === 'music:flight' || name === 'music:menu' || name === 'music:space') {
          var md = music.mode, cur = JSON.parse(JSON.stringify(music.cur));
          music.mode = name.split(':')[1]; for (var k in LAYERS[music.mode]) music.cur[k] = LAYERS[music.mode][k];
          MB = g.musicBus;
          for (var i = 0; i < Math.floor(secs / STEP) - 2; i++) scheduleStep(i, 0.05 + i * STEP);
          MB = null; music.mode = md; music.cur = cur;
        } else SFX[name]({ strength: 0.8, count: 3, pitch: 1 });
      } catch (e) { console.warn('[audio] measure', name, e); }
      return oc.startRendering().then(function (buf) {
        var peak = 0, sum = 0, n = 0;
        for (var c = 0; c < buf.numberOfChannels; c++) { var d = buf.getChannelData(c); for (var j = 0; j < d.length; j++) { var a = Math.abs(d[j]); if (a > peak) peak = a; sum += d[j] * d[j]; n++; } }
        return { name: name, peak: +peak.toFixed(3), rms: +Math.sqrt(sum / n).toFixed(4) };
      });
    });
    // restore live graph synchronously (all offline nodes are already created)
    ctx = saved.ctx; master = saved.master; comp = saved.comp; sfxBus = saved.sfxBus; musicBus = saved.musicBus; musicFilter = saved.musicFilter;
    musicRev = saved.musicRev; revIn = saved.revIn; noiseBuf = saved.noiseBuf; shaper = saved.shaper;
    return Promise.all(jobs);
  };
  A._state = function () { return { ctx: !!ctx, state: ctx && ctx.state, voices: ctx ? activeVoices() : 0, muted: muted, volume: volume, mode: music.mode, bgm: bgm ? { playing: bgmPlaying && !bgm.paused, routed: !!bgmGain, blocked: bgmBlocked, vol: +bgmVol.toFixed(3), t: +bgm.currentTime.toFixed(2), ready: bgm.readyState } : null, rotor: loops.rotor ? +loops.rotor.g.gain.value.toFixed(3) : 0, liveLoops: Object.keys(loops).filter(function (k) { return loops[k].live; }) }; };

  /* ------------------------------------------------------------ event hooks */
  var on = function (ev, fn) { E.on(ev, fn); };
  function dogPitch() {
    try {
      var d = DL.Game.world.dog, wgt = (d && d.stats && d.stats.weight) || 1;
      return clamp(1.25 - (wgt - 1) * 1.2, 0.75, 1.5);
    } catch (e) { return 1; }
  }
  function typing() { var a = document.activeElement; return !!(a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)); }
  on('input', function (e) { if (e.button === 'mute' && !typing()) A.toggleMute(); });
  window.addEventListener('keydown', function (e) {
    if (e.repeat || typing()) return;
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') { A.unlock(); A.setVolume(volume - 0.1); }
    else if (e.code === 'Equal' || e.code === 'NumpadAdd') { A.unlock(); A.setVolume(volume + 0.1); }
  });
  on('pause', function (e) { A.play(e.paused ? 'pause' : 'unpause'); });
  on('tutorial', function (e) { if (e.phase === 'stop') A.play('pause'); }); // first-run tutorial: time stops
  on('gaugeStart', function () { A.play('gaugeStart'); });
  on('gaugeLock', function (e) { A.play('push'); if (e.sweet) A.play('sweet'); });
  on('launch', function () { A.play('launch'); A.play('woof', { pitch: dogPitch() }); });
  on('jumpCue', function () { A.play('cue'); });
  on('jump', function (e) {
    A.play('jump');
    if (e.quality === 'perfect') { A.play('perfect'); if (ctx && !muted) bark(ctx.currentTime + 0.25, dogPitch() * 1.08, 0.38); }
    else if (e.quality === 'good') A.play('good');
    else A.play('early');
  });
  on('earlyJump', function () { A.play('tired'); });
  on('missedJump', function () { A.play('missed'); });
  on('flap', function (e) { A.play(e.wings ? 'flapWings' : 'flap'); });
  on('flapFail', function () { A.play('tired'); });
  on('bounce', function (e) { if (e.kind === 'ice') A.play('iceBounce', e); else if (e.kind !== 'trampoline') A.play('bounce', e); });
  on('trampoline', function () { A.play('boing'); });
  on('propBounce', function () { A.play('boing'); });
  on('townHook', function (e) { if (e.kind === 'skijump') A.play('launch'); else if (e.kind === 'castle') A.play('boing'); else if (e.kind === 'gondola') A.play('updraft'); else if (e.kind === 'skate') A.play('iceBounce'); });
  on('land', function () { A.play('land'); });
  on('stop', function () { A.play('stop'); });
  on('pickup', function (e) {
    var m = { present: 'present', rocket: 'rocket', wings: 'wings', reindeer: 'kick', sleigh: 'sleigh' }[e.type];
    if (m) A.play(m, e);
  });
  on('zap', function () { A.play('zap'); });
  on('freeze', function () { A.play('freeze'); });
  on('iceStruggle', function () { A.play('crack'); });
  on('thaw', function (e) { A.play(e.shatter ? 'shatter' : 'thaw'); });
  on('updraft', function (e) { if (e.phase === 'enter') A.play('updraft'); });
  on('wind', function (e) { if (e.phase === 'enter') A.play('windIn'); });
  on('tow', function (e) { if (e.phase === 'start' && e.kind === 'ufo') A.play('ufo'); if (e.phase === 'end') A.play('release'); });
  on('boostEnd', function () { A.play('sputter'); });
  on('meteorWarn', function () { A.play('meteorWarn'); });
  on('meteor', function () { A.play('meteor'); });
  on('meteorFlap', function () { A.play('fizz'); });
  on('meteorOut', function () { A.play('cooled'); });
  on('crash', function (e) { A.play(e.cause === 'mud' ? 'mudSplat' : e.kind === 'splat' ? 'splat' : 'kaboom'); });
  on('milestone', function (e) { A.play(e.id === 'space' || e.id === 'orbit' || e.id === 'moon' ? 'fanfareBig' : 'milestone'); });
  on('station', function (e) { if (e.phase === 'catch') A.play('satClank'); });
  on('signpost', function (e) { if (e.km >= 1) A.play('signpost'); });
  on('space', function (e) { if (e.entered) A.play('space'); });
  on('results', function (e) { A.play(e && e.isBest ? 'newBest' : 'results'); });
  on('warp', function (e) { if (e.level >= 9) A.play('redAlert'); if (e.enter) A.play('warpEngage'); else A.play('warpUp', e); });
  on('falkedUp', function (e) { if (e && e.reason !== 'missedJump') setTimeout(function () { A.play('falked'); }, 450); });
  on('heliRide', function () { A.play('heliRide'); });
  on('helmetOn', function () { A.play('helmetOn'); });
  on('helmetOff', function () { A.play('helmetOff'); });
  var srocketRide = false;
  on('spaceRocket', function (e) {
    var ph = e && e.phase;
    if (ph === 'spot') A.play('spaceRocketSpot');
    else if (ph === 'ride') { srocketRide = true; A.play('spaceRocketRide'); }
    else if (ph === 'release') { srocketRide = false; A.play('release'); }
  });
  on('runStart', function () { srocketRide = false; });
  on('state', function (e) { if (e && e.to !== 'flight') srocketRide = false; });
  on('oxygen', function (e) { if (e.phase === 'low') A.play('meteorWarn'); else if (e.phase === 'out') A.play('sputter'); else if (e.phase === 'wake') A.play('helmetOff'); });
  on('truck', function (e) { if (e && e.phase === 'honk') A.play('truckHorn'); });
  on('sat', function (e) { if (e && e.phase === 'hit') A.play('satClank'); else if (e && e.phase === 'near') A.play('nearMiss'); });
  on('bearKick', function () { A.play('bearKick'); A.play('fanfareBig'); });
  on('ghostDog', function (e) { if (e && e.phase === 'bless') { A.play('wings'); A.play('fanfareBig'); } });
})();
