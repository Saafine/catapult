# Falk Off the Roof — Architecture Contract

*Falk Off the Roof: Calgary Dog Launch.* Winter dog-launch game set in Calgary: the dogs (the newest "Falkers" on the
Falkbuilt crew) launch off the roof of the Falkbuilt factory, and when something breaks it got "falked up". Vanilla JS + Canvas 2D, classic `<script>` tags (works on `file://`),
no build, no network assets, all art procedural, all audio WebAudio-synthesized. Global namespace `window.DL`.

## Files & ownership

| File | Owner | Purpose |
|---|---|---|
| `index.html` | Core | canvas `#game` + DOM overlay `#ui`; script load order |
| `js/core.js` | Core | `DL.CFG` tuning, `DL.U` utils, `DL.RNG`, `DL.events`, `DL.Input`, `DL.Loop`, canvas/HiDPI, `DL.makeCanvas` |
| `js/game.js` | Core | `DL.Ramp` geometry, `DL.Game` state machine, physics, camera, render pipeline |
| `js/debug.js` | Core | `DL.debug` test API + autopilot + headless `simulate` |
| `tools/play.mjs` | Core | Playwright harness |
| `js/scenery.js` | Art | sky/space, parallax + haze, Calgary skyline (Tower, downtown, Saddledome), Rockies, factory + ramp art, snow, signposts |
| `js/dogs.js` | Art | dog roster (data + stat multipliers) and dog/sled/cape/wings/ice-block drawing, select portraits |
| `js/objects.js` | Gameplay | every pickup/hazard/zone: spawn, behaviour, effects, ground queries, drawing |
| `js/fx.js` | FX/Audio | particles, banners, popups, shake, slow-mo, flashes, frost/heat overlays, speed lines |
| `js/audio.js` | FX/Audio | synth SFX, loops, music |
| `js/ui.js`, `js/storage.js`, `css/style.css` | UI/Meta | DOM screens, canvas HUD, localStorage |

Load order: core, storage, audio, fx, dogs, scenery, objects, ui, game, debug. `DL.Game.init()` runs on DOMContentLoaded.
Touching a file you don't own: small surgical `Edit`s only, re-read first, update this doc if an API changes.

## Coordinates, units, time

* World units **u**: 1 u = 1 CSS px at zoom 1. **y is UP**, ground surface is `y = 0`. **x grows west** (screen right) toward the Rockies.
* Displayed distance: `km = x / 1200` (`DL.CFG.UNITS_PER_M = 1.2`). Use `DL.U.toKm / toM / fromKm / fmtKm / fmtAlt / fmtSpeed`.
* The ramp lip is at `x = 0` (distance 0). The factory spans `x ∈ [-2000, 40]`, roof at `y = 420`. Ramp: cubic Bezier from the start tower `(-1400, 1200)` to the lip `(0, 560)`, `DL.Ramp.pts` gives a dense polyline `{x,y,angle,s}`.
* Altitudes: cloud deck `CFG.CLOUD_Y = 3000`, space `CFG.SPACE_Y = 9600` (8 km, stylized). Milestones are in `CFG.MILESTONES`: HIGH FLYER 1 km, ABOVE THE CLOUDS 3 km, SPACE 8 km, ORBIT 14 km.
* Signposts: `CFG.SIGNPOSTS` `[{km, name, home?}]` (Calgary 0.6 km is `home:true`: the green WELCOME TO CALGARY sign with a "HOME OF THE FALKERS" tagline instead of a km pill, skipped by the HUD/results town tracker and by the FX/audio signpost cues (<1 km); COP, Bearspaw, Cochrane 35, Ghost Lake, Exshaw, Canmore 100, Banff 125, Lake Louise 182, Field, Golden, Revelstoke, Vancouver).
* Simulation: fixed step `CFG.STEP = 1/120 s`. The render is interpolated with `alpha`. Effective time scale = `debugTimeScale * FX.timeScale() (slow-mo) * Game.cueSlow (jump-cue slow-mo)`, and 0 while paused.
* Gameplay randomness: **only** `world.rng` or a `DL.RNG(seed)`. Cosmetic randomness: `DL.frand` / `Math.random`.

## Game states (`DL.Game.state`)

`title → select → gauge → ramp → flight → end → results`, plus `G.paused`, an overlay flag that is valid in gauge/ramp/flight/end.

* **gauge**: the needle `gauge.value = (1-cos(t*GAUGE_SPEED*π))/2`. SPACE/tap locks it, and the sweet spot is `[SWEET_MIN, SWEET_MAX]` (×1.12 push). The `lockT` wind-up lasts 0.55 s before the ride starts.
* **ramp**: the sled rides `DL.Ramp`. When the time to the lip `ttl < JUMP_CUE_TIME` (0.95 game s), the cue is shown, the `jumpCue` event fires, and a gentle slow-mo ×`CUE_SLOWMO` (0.6) starts (~1.4 s real). A press is **perfect** if `JUMP_LATE_TIME (0.03) ≤ ttl ≤ JUMP_PERFECT_TIME (0.078)` (≈80 ms real), **good** if `ttl ≤ JUMP_GOOD_TIME (0.42)` or a hair late (`ttl < JUMP_LATE_TIME`, ≈50 ms real, `jump.late = true`), and **early** otherwise. `G.jumpPerfectMid()` = centre of the perfect band (autopilot / debug jumps aim there). With no press, the dog falls off the lip (missed: ×0.55 speed, tumble). `tools/qa_jump.mjs` measures the real-ms windows and the perfect-rate for random timing (random press over the whole cue ≈ 6–9 % perfect, over the last 600 ms ≈ 16 %; was 16 % / 47 %).
* **flight**: SPACE / left click / tap / ↑ / W flap (costs stamina). When descending below `STOMP_ZONE` (300 u), SPACE (and click/tap) becomes STOMP, **except** when the stomp itself would land in a hole: then SPACE flaps (a stomp that touches down on solid ground, even just before a hole, is allowed: its big bounce carries the dog over or gives a whole bounce to react to the HOP! cue). `p.holeRisk` (HUD prompt HOP! instead of STOMP!) = the current stomp would land in a hole, or the plain fall would touch down in / just short of one (normal bounce or slide carries the dog in), or the stomp zone's SPACE would be a flap, or the dog is sliding on the ground toward a hole within ~0.7 s (SPACE hops out). `G.holeInPath()` returns the hole of either check. ↑ / W are always a pure flap (never auto-stomp). ↓ / S / **right mouse button** always stomp (holes included: explicit is explicit). A flap pressed during a stomp heading into a hole cancels it with a small rescue hop (`HOP_VY` 560, costs up to half a flap of whatever stamina is left; emits `stompCancel` + `flap{hop:true}`). A stomp slams down and then gives a big bounce. Frozen: mashing SPACE/↓ chips 0.18 s off the ice per press and thaws (shatter) at 0; `p.frozen` is never left negative (it used to stay slightly negative after mashing free, which silently disabled the stomp zone for the rest of the run). Ground contact behaves as follows:
  * a hole gives SPLAT
  * a trampoline gives a super bounce
  * a meteor impact gives KABOOM + crater
  * a stomp gives a stomp bounce
  * an ice block bounces and loses frozen time
  * otherwise the dog bounces (restitution 0.52, friction 0.84), slides once `vy < SLIDE_MIN_VY`, and stops below `STOP_SPEED`, which gives `landed`.
* Meteor: free fall with `vy < METEOR_FALL_VY` and no flap/boost/tow accumulates `p.fallT`. `p.heat` (0..1) warns from `METEOR_WARN_TIME`. When `fallT > METEOR_TIME`, `p.meteor = true` (fireball, no control) until impact.
* **end**: the run is over (`world.result` is set). After `CFG.END_DELAY` real seconds, results are saved to storage and the `results` event fires.

Public Game API: `G.toTitle() toSelect() startRun(dogId, {seed}) playAgain() setPaused(b) togglePause() quitToTitle() lockGauge(v) flap() stomp() holeInPath()->hole|null stompRescue() jumpPerfectMid() crash('splat'|'kaboom') endRun(ending) freeze(dur) thaw(shatter) gravityScale(y) updateCamera(dt, snap) step(dt) makeView(alpha)`, plus `G.hooks.preStep/postStep` (arrays of `fn(dt, world)`).

## World & player model (`DL.Game.world`)

```
world = { seed, rng, time, runTime, dogId, dog, player, sled, cam{x,y,zoom}, gauge{value,locked,sweet,power},
          ramp{s,v,ttl,cue,jumped,quality}, stats{maxAlt,maxSpeed,airTime,bounces,presents,flaps,stomps,jumpQuality,boosts,sweet,power},
          flags{milestones{}, signposts{}, ufoUsed, inSpace}, objects[], result, noSpawn }
player = { x,y,vx,vy, angle, mode:'sled'|'fly'|'slide'|'splat'|'crater'|'stopped', onGround, stamina, flapCd, flapT (s since flap),
           stomping, inStompZone, fallT, heat 0..1, meteor, cold 0..1, frozen (s left), wings (s left), stun (s), tumble (s), spin,
           boost {kind,t,ax,ay} | null, tow {kind:'ufo'|'sleigh', t, vx, vy, ty?, releaseVx, releaseVy, obj} | null, updraft 0/1, squash 0..1, crashed,
           chain (consecutive stomp landings), chainMult (stomp-chain speed multiplier), chainVx }
world.result = { ending:'landed'|'splat'|'kaboom'|'timeout', dist, dogId, dogName, maxAlt, maxSpeed, airTime, presents, bounces, flaps, stomps,
                 jumpQuality, sweet, runTime, milestones[], +after save: rank, isBest, prevBest, best, next{dist,rank}|null, todayFlights }
```

Objects affect the player by mutating these fields: `boost`, `tow`, `wings`, `stun`, `cold`, `vx/vy`, `stamina`. They call `G.freeze()` / `G.thaw()`. Game physics respects them: tow overrides velocity, boost accelerates, wings make gravity ×0.38 and flaps free, frozen means no flap (mash to shorten), ×1.3 gravity, and ice bounces.

Dog stats (`dog.stats`, multipliers with 1 = baseline): `ramp jump flap flapCost stamina bounce drag weight stomp freezeRes`. `dog.ratings` holds 1..5 values for the UI.

## Camera & view

`world.cam {x,y,zoom}` is the world point at the screen centre. Render functions receive a **view**:

```
view = { w, h, dpr, x, y, z, left, right, top, bottom, t, alpha, world, state, shakeX, shakeY, shakeA,
         sx(wx)->screenX, sy(wy)->screenY, wx(sx), wy(sy), player{x,y,angle} (interpolated), sled{x,y} }
```

The ctx is in CSS-pixel space (dpr is already applied). To draw a world sprite: `ctx.translate(view.sx(x), view.sy(y)); ctx.scale(view.z, view.z);` then draw in local coordinates where **y points down** (so world-up is −y and the world angle is `ctx.rotate(-angle)`). Base zoom is `min(h/1000, w/1250)` (`w/820` on portrait screens where `h > 1.2w`). Flight zoom-out depends on altitude and speed, clamped to `[G.MIN_FLIGHT_ZOOM (0.58), 1.1] × base` (`G.baseZoom()`). Below 0.82× base the hero is drawn bigger by `DL.Dogs.heroScale(view)` (≥1, ≤1.8); anything strapped to / sized around the dog should multiply by it. Gauge/ramp framing keeps the factory roof + lit rooftop FALKBUILT sign in shot, and the gauge opens with a ~1.5 s establishing pan from a wide factory shot.

Render order (game.js): `Scenery.drawSky → drawBackground → drawGround → Objects.draw('back') → Scenery.drawFactory → FX.draw('back') → Dogs.drawSled (loose) → Dogs.draw → Objects.draw('front') → FX.draw('front') → Scenery.drawForeground → FX.drawScreen → UI.drawHUD`. Each call is try/caught, and errors are counted in `G.renderErrors`.

## Module APIs

* **Scenery**: `init() drawSky(ctx,v) drawBackground(ctx,v) drawGround(ctx,v) drawFactory(ctx,v) drawForeground(ctx,v) spaceFactor(y) mapleLeaf(ctx,color)` (leaf path ~44u wide, centred at origin). Mountains are vector + hashed (infinite); skyline, props, clouds, signs, Earth and the factory/ramp are cached offscreen canvases built in `init()`. Ground props skip holes/craters/trampolines in `world.objects`. The factory cache is split into 512 px tiles (1 px bleed, transparent tiles dropped, off-screen tiles skipped, edges snapped to device pixels): ~0.1-0.3 ms/frame instead of 11-43 ms at DPR 2. The roof carries a hand-painted "DAYS SINCE WE FALKED UP: 0" board (x≈-684) and a FALKERS ONLY plate on the start tower (both baked), plus a live Falker crew of 4 hard-hat workers (x -584…-292) that idle (coffee, clipboard, shovel, radio), wave on `launch`, cheer/clap/shrug on `jump` (perfect/good/early) and facepalm on `missedJump`, with a short speech bubble; `crewMood()` returns the current reaction (tests).
* **Dogs**: `list get(id) init() draw(ctx,v,player,world) drawSled(ctx,v,sled) drawPortrait(canvas,id,{t,flap,mode}) drawDog(ctx,dog,pose) shade(hex,amt) heroScale(view)`. Roster: maple (Husky), biscuit (Corgi), dash (Dachshund), bruno (Saint Bernard), pixel (Pomeranian); `dog.look` drives the rig, `dog.cape/scarf/color` are accent colours. The sled's runner bottom is 12u below the player point (DECK_OFFSET 26 puts it on the deck snow at +14). `Dogs.draw` derives the pose from player fields (meteor, tow, stomping, tumble, wings, cold/frozen, stun, heat, mode, dirty). `p.dirty > 0` draws a mud-splattered coat + brown dust tint + falling crumbs, fading over the last 1.5 s. Astronaut helmet: `Dogs.init()` registers a `postStep` hook; at `p.y >= SPACE_Y` the dog pops on a glass bubble helmet (per-breed fitted dome, collar, antenna, O2 tank + hose, ears float in zero-g) and emits `helmetOn`; below `0.84 × SPACE_Y` it lifts off (`helmetOff`). Reset on `runStart`/leaving flight. Combines with fireball, ice block, wings/halo (halo moves above the dome), UFO/heli tow and the zap skeleton. `Dogs.helmet()` -> `{on,onAt,offAt}` (tests).
* **Objects**: `TYPES reset(world) update(dt,world) groundContact(world,x)->{type:'hole'|'trampoline',obj}|null addCrater(world,x) spawn(world,type,x,y,opts) draw(ctx,v,'back'|'front')`
  Types: `present rocket wings reindeer trampoline chinook sleigh storm wind hole crater ufo helicopter`. Variants: `present {golden:true}` (worth 5 gifts, more stamina), `rocket {variant:'rocket'|'firework'}` (firework = a striped magenta/gold firework rocket on a stick, more vertical, sets `p.boost.kind='firework'` and pops firework shells), `reindeer {variant:'ground'|'flying'}`. All strengths and rates live in `DL.Objects.TUNE` (`TUNE.spawn.rocket` = multiplier on every random rocket/firework placement, 1.14 → +15 % rockets per run).
  Helicopter (`heliDirector`, `TUNE.heli`): once per run with `chance` 0.22 (seeded; ~1 in 5 runs) a Falkbuilt heavy-lift helicopter enters just off-screen ahead below the clouds (km 4–18, right-edge amber cue first) with a dirt bucket on a swinging cable. Skids/body = ride: `p.tow = {kind:'heli', ...}` (short tow up/forward), emits `tow` + `heliRide`. Bucket = dirt dump: `p.dirty = 4` s, vx ×0.86 + a small drag while dirty (objects.js decrements `p.dirty` and applies the drag; dogs.js only draws it), emits `dirtDump` and `falkedUp {reason:'dirt'}`. `DL.debug.spawn('helicopter', x, y, {vx:0})` places one; set `TUNE.heli.chance = 1` to force the director. Hole warnings (`TUNE.holeWarn`): holes in the predicted landing path (dog below 470 u and descending, or sliding) get `o.warn` 0..1 / `o.danger` and draw pulsing red rings + a flashing THIN ICE! label.
  Boost lanes (`laneDirector`, `TUNE.lane`): above the cloud deck (or after a PERFECT jump past 3 km) a rising line of `{lane:true}` gifts leads to a guaranteed `{lane:true}` rocket/firework every few km (max 3 per run); a `lane` object draws the golden ribbon + prize beacon. Stomp chains (`TUNE.chain`, applied in game.js `groundContact`): each consecutive stomp landing adds +0.08 to a horizontal speed multiplier (cap ×1.40) and to the bounce height; any plain/ice landing resets it. Arctic wind = icy-blue frost-edged band with streaming snow; Chinook = warm-orange column with rising leaves, heat shimmer and the arch cloud (pinned to the screen top as a beacon while its top is above the view); both glow on the right screen edge just before they come into view.
  Generation: ground cells (one per `CHUNK = 2400 u` of x) hold ground set-pieces (holes, elf trampolines, reindeer, Chinook columns, hole+trampoline "gauntlets" after 25 km) plus the low sky (y < `BAND = 2400`). Sky cells `(chunk, band b>=1)` cover `y ∈ [b*BAND, (b+1)*BAND)` and are generated lazily (flight state only) within ±5200 u of the player; content per band: clouds band = more storms/sleighs/winds, high band = storms/winds/golden gifts, space (≥ SPACE_Y) = sparse golden gifts. Every cell is seeded from `(world.seed, chunk, band)`; a sky cell generated while on screen skips objects inside the view (no pop-in). The UFO spawns once when `p.y > 0.97*SPACE_Y`.
  Objects draw their own art (sprite-cached) and a small cosmetic particle layer (gift sparkles, firework shells, Chinook leaves, wing feathers). A splatted hole (`obj.splat`) draws its front lip over the dog; craters draw a front rim. While `p.boost` is a rocket/firework, a rocket is drawn strapped to the dog (back layer). Interactions: a storm zap shatters an ice block (thaws) but still slows/stuns; Chinook melts `p.cold`; a reindeer kick shortens a freeze; wings/sleigh/UFO thaw; a sliding dog can still be kicked by a ground reindeer or launched by a trampoline.
* **FX**: `init reset update(dt,world) realUpdate(realDt) draw(ctx,v,layer) drawScreen(ctx,v) burst(kind,x,y,o) banner(text,{color,stroke,sub,dur,size,slot:'main'|'sub',style:'pop'|'slam'|'drop',rays,rayColor,delay}) popup(text,x,y,o) shake(0..1) kick(dx,dy) hitstop(sec) slowmo(scale,dur) flash(color,a,decay) toast(text) timeScale() shakeOffset() stats()`. `timeScale()` = hit-stop (×0.04 while active) × slow-mo. Burst kinds: snow puff sparkle glint confetti fire embers smoke ice flakes spark water debris ring stars feathers firework wisps. At most 1 main + 1 sub banner: a new banner cross-fades the previous one of its slot out in 0.15 s, and a main banner of size ≥ 86 clears the sub slot. Main banners sit at ~31% of screen height (in flight they lift above the dog, and above the UFO while towed, shrinking to 70% if needed). Sub banners sit just below the HUD; main and sub banners never start above the bottom of the top HUD strip (`DL.UI.hudZones()` rects tagged `'top'`: stats / distance / best panels, narrow chips, the WARP pill) under their width; a sub banner that would overlap the main one waits, or fades out if it is already showing. Banners and popups stay ≥ 64 px from the screen edges, and on narrow screens two-word banners wrap onto 2 rows. `popup(..., {key})` merges repeats into one in-place counter (gifts use `key:'gift'`). Popups also avoid the HUD keep-out zones from `DL.UI.hudZones()` (`{x0,y0,x1,y1,tag}`, tag `'top'|'side'|'toast'|'timers'|'bottom'|'hud'`: every HUD panel, WARP pill, milestone toasts, altitude meter, timers row, DOM buttons): nudged below a top panel / above a bottom one / sideways off the altitude meter (`'side'`) (eased), faded if still covered. `banner(..., {tape:true})` draws the comic hazard-tape plate (FALKED UP!). While the UFO tows the dog, main and sub banners that cannot fit above the saucer drop below the dog instead of covering it. `FX.warp()` -> `{level, k, red, th}`: speed easter egg (radial warp streaks from a vanishing point ahead of the dog, brighter in space, blue-white flash on entering, ENGAGE! / BEAM ME UP, FALKER! / MAXIMUM WARP! / RED ALERT! lines once per run, red-alert pulse at WARP 9). No popups appear once `p.crashed`, and a crash fades out the live ones. Frost and heat never show together: frozen hides heat, and heat > 0.3 hides frost. `layoutInfo()` (debug) returns the drawn banner/popup rects (`tools/qa_banners.mjs`). FX also draws depth-layered ambient snow (screen space, reacts to camera motion), motion trails, speed lines, frost/heat vignettes, a cinematic letterbox during heavy slow-mo, lens splats (SPLAT) and screen fireworks on results.
* **Audio**: `init unlock play(name,opts) loop(name,on) music(on) setMuted/toggleMute/isMuted setVolume(0..1)/getVolume names()` (+ debug `_measure(names,secs)` offline level check, `_state()`). `unlock` runs on the first key/pointer press. M toggles mute, `-`/`=` change volume (persisted in settings as `muted`, `volume`; emits `mute`/`volume`). Continuous loops (sled, air rush, fire, thrust, UFO beam, arctic howl, chinook, positional helicopter rotor) and the adaptive music (layers per state: menu/run/flight/space/end/results) are driven by a 50 ms poll of `DL.Game` state, so no module needs to call Audio directly.
* **UI**: `init(game) show('title'|'select'|'results'|'scores'|'hud', data) update(realDt,world,game) drawHUD(ctx,v,world,game) drawKeyCap(ctx,x,y,label,scale,pressed)` `drawIcon(ctx,name,x,y,size)` (gift alt speed rocket wings sleigh ufo bolt snow flame updraft star medal flag trophy target) `hudZones()` (screen rects of the HUD drawn last frame, for FX popups) `falkerRank(dist)` -> `{title, level}` (Falker Intern … Chief Falker of the Rockies; results card also shows a crew quip per ending) `fmtSpeed(u)` (stylised km/h = u/s × 0.075; use this for any displayed speed, not `U.fmtSpeed`) `isTouch()` (last input was touch → show TAP prompts instead of SPACE). DOM: `#ui > .ui-layer` (screens), `.ui-overlay` (pause), `.chrome` (mute + pause buttons; top-right on menus, bottom-right during the HUD). Menus are keyboard-navigable via `input` events (←/→ move, SPACE/Enter activate); results keep hotkeys SPACE=fly again, ←=change dog, →=top 10 (ignored for the first 0.75 s so a flap mashed at touchdown can't skip the card). Near-dog HUD prompts (MASH/OVERHEAT/STOMP/tow) are drawn **below** the dog so FX banners (above) never collide.
* **Storage**: `getScores() addScore(entry)->{rank,isBest,prevBest,scores} getBest() getDogBest(dogId) nextTarget(dist) clearScores() renameScore(ts,name) lastEntryTs getTodayFlights(dogId?) getTodayTotal() incTodayFlights(dogId) getSettings() setSettings() getPlayerName() setPlayerName(n) getLastDog() setLastDog(id)`. Score entries also carry `name` (pilot name, defaults to the saved one; editable on the results card) and a unique `ts`. Keys (kept from the game's old working title so existing scores / daily counts survive the rename): `woofwest.scores.v1` (top 10), `woofwest.flights.v1` (`{YYYY-MM-DD: {dogId: n}}`, local date), `woofwest.settings.v1`.
* **Input**: logical buttons are `action` (Space/↑/W/left click/tap), `down` (↓/S; right click while flying and unpaused — elsewhere right click does nothing), `pause` (Esc/P), `left`, `right`, `confirm` (Enter), `mute` (M). Sim code uses `Input.consume(b)`, an edge-triggered read. Every press also emits the `input` event `{button}`, which menus and pause use. `Input.press(b)` makes a synthetic press. `Input.clear()` runs on every state change. ↑/W also set a silent edge flag `up` (no `input` event) that flight reads as "pure flap". The browser context menu is suppressed on `#stage` (except text inputs); Space/arrows `preventDefault` (no page scroll). Chorded right clicks (left held) are caught via `pointermove`.

## Events (`DL.events.on(name, fn)` / `emit(name, payload)`)

| Event | Payload |
|---|---|
| `ready`, `state` | `{from,to,data}` |
| `input` | `{button}` |
| `pause` | `{paused}` |
| `uiScreen` | `{screen}` |
| `mute` | `{muted}` |
| `volume` | `{volume}` (0..1) |
| `runStart` | `{dogId,seed}` |
| `gaugeStart` | |
| `gaugeLock` | `{power,sweet}` |
| `launch` | `{power,sweet,speed,dogId}` (the ride starts, today's flight is counted) |
| `jumpCue` | `{ttl,x,y}` |
| `jump` | `{quality:'perfect'|'good'|'early',late,x,y,speed,vx,vy}` (`late`: a good jump pressed a hair after the perfect band) |
| `perfectJump` | `{x,y,speed}` |
| `missedJump` | `{x,y,speed}` |
| `takeoff` | `{quality,x,y,vx,vy}` (quality includes `'missed'`) |
| `flap` | `{x,y,stamina,wings,hop?}` (`hop:true` = rescue hop that cancelled a stomp over a hole) |
| `stompCancel` | `{x,y,hole}` (a flap cancelled a stomp heading into a hole) |
| `flapFail` | `{x,y}` |
| `stomp` | `{x,y}` |
| `stompLand` | `{x,y,vy,impact,chain,mult}` |
| `bounce` | `{x,y,vx,vy(impact),strength 0..1,kind:'normal'|'stomp'|'ice'|'trampoline'}` |
| `land` | `{x,y,vx}` (sliding starts) |
| `stop` | `{x}` |
| `trampoline` | `{x,y,vy,obj}` |
| `pickup` | `{type:'present'|'rocket'|'wings'|'reindeer'|'sleigh',x,y,obj,count?}`; present adds `combo` (chain within 1.4 s), `golden`, `value` (gifts added), `santa:true` when Santa tosses gifts on sleigh release; rocket adds `kind:'rocket'|'firework'`; reindeer adds `kind:'ground'|'flying'`, `super` (stomped into it) |
| `kick` | `{x,y}` |
| `zap` | `{x,y,cloudX,cloudY}` |
| `freeze` | `{x,y}` |
| `thaw` | `{x,y,shatter}` |
| `iceStruggle` | `{x,y}` |
| `updraft` | `{phase:'enter'|'exit',x,y}` |
| `wind` | `{phase,x,y}` |
| `tow` | `{kind:'ufo'|'sleigh',phase:'start'|'end',x,y}` |
| `ufo` | `{x,y}` |
| `boostLane` | `{x,y,rocketX,rocketY,kind,n,launch}` (a boost lane spawned ahead) |
| `boostEnd` | `{kind}` |
| `meteorWarn` | `{x,y}` |
| `meteor` | `{x,y,vx,vy}` |
| `crash` | `{kind:'splat'|'kaboom',x,y,vx,vy}` |
| `milestone` | `{id,label,alt,x,y}` |
| `space` | `{entered,x,y}` |
| `signpost` | `{name,km,x}` |
| `runEnd` | `world.result` |
| `results` | `result` (with rank/isBest/next) |
| `resize` | `{w,h,dpr}` |
| `warp` | `{level 1..9, enter, x, y, speed}`: emitted by FX (`FX.update`) each time the airborne speed climbs past a WARP threshold (`FX.warp().th`, hysteresis ×0.9 on the way down; WARP 1 sits just above the UFO-tow speed, reached in roughly 1 run in 5, WARP 9 in about 1 in 40); `enter` = came from no warp |
| `falkedUp` | `{reason:'splat'|'kaboom'|'zap'|'freeze'|'dirt'|'missedJump'}`: shows the hazard-tape FALKED UP! sub banner. Any module may emit it; FX emits it itself one step after `crash`/`zap`/`freeze`/`missedJump`/`dirtDump` unless one was already emitted within 0.4 s |
| `heliRide`, `dirtDump` | `{x,y,obj}` (objects.js helicopter: skids ride / bucket dump) |
| `helmetOn`, `helmetOff` | `{x,y}` (dogs.js, astronaut helmet above the SPACE milestone, with hysteresis) |

## Tuning

All core physics and timing constants are in `DL.CFG` (`js/core.js`). Object strengths (rocket `ay`, tow speeds, Chinook lift, wind freeze rate, present stamina) are in `DL.Objects.TUNE`; spawn chances are in `genGround`/`genSky` in `js/objects.js`. Current balance, from 300 autopilot runs (round 2: hole-safe SPACE, more rockets, helicopter): median about 45 km in about 55 s, range ~15–385 km (25th/75th/90th percentile ~31/85/142 km), about 25 % reach SPACE and get a UFO tow (5 % ORBIT), about 7–9 % splat, ~2 % kaboom, <1 % timeout. Per dog median: bruno ~34, dash ~43, maple ~45, biscuit ~54, pixel ~65 km. The autopilot follows the same hole-safe SPACE logic as a player (it presses on `p.holeRisk`, i.e. the HUD HOP! cue); `tools/qa_autosplat.mjs [n] [seed]` prints its ending mix over fixed seeds and the context of every SPLAT (160 runs, seed 1000: 24 % splat before this, 9 % after; seed 5000: 7 %). 30-run samples vary a lot (space 3–30 %, median 45–65 km). With no input, a run is about 7 km in 7.5 s. Presents: ~22 collected per run at +4 stamina each (+1 at combo ≥ 5). Re-check after any tuning change with `node tools/play.mjs balance --verbose`.

## Testing

`node tools/play.mjs [scenario ...|all] [--dpr=2] [--mobile] [--headed] [--verbose]` runs system Chrome (`channel:'chrome'`) on file:// and saves screenshots to `tools/shots/<scenario>.png`. It exits 1 on any console error, page error, render error or failed check. Scenarios: `title select gauge ramp cue missed flight objects pickups freeze chinook sleigh storm space ufo orbit meteor hole holehop stomp controls jumpwin signpost results scoreboard storage pause loop touch balance full perf`. `pickups` checks every pickup/interactable event (present, golden present, rocket, firework, wings + low gravity, ground and flying reindeer, elf trampoline, Chinook, Santa's sleigh + gift toss); `storage` checks today's flights per dog, top-10 cap/sort/persistence and reload; `loop` checks repeated runs, pause → restart/quit, frozen sim while paused and the results-card input guard; `touch` plays a run on a touch phone (tap menus, tap to push/jump/flap); `hole`/`stomp` also assert crash slow-mo and camera shake; `controls` checks right click = stomp + no context menu, ↑ = pure flap (also in the stomp zone, no page scroll), left click = flap, right click ignored on menus; `holehop` checks SPACE flaps (not stomps) over a hole, flap-cancels-stomp hop clears it, explicit ↓ still splats, SPACE still stomps onto solid ground just before a hole (bounce clears it), and a slide toward a hole shows HOP! and SPACE hops out; `jumpwin` checks the perfect/good/late/early bands. The `full` scenario plays a real keyboard-only run through to results. Extra QA scripts: `tools/qa_play.mjs [runs]` (consecutive real keyboard runs, storage + frame timing), `tools/qa_balance.mjs [n]` (autopilot distribution per dog), `tools/qa_perf.mjs [w h dpr]` (per-module draw cost), `tools/qa_resize.mjs`, `tools/qa_long.mjs`, `tools/qa_kb.mjs [runs] [kb|aim]` (real keyboard runs, prints endings share; the kb policy follows the HUD's HOP! prompt. SPLAT share of endings: 40 % → 13 % over 30 runs after the hole-safe SPACE + flap-cancels-stomp + negative-freeze fixes; 9 % (2/23) after round 2's stomp-only-checks-its-own-touchdown + ground-slide HOP!; run it without other heavy jobs, CPU contention adds input latency and inflates SPLATs), `tools/qa_autosplat.mjs [n] [seed]` (autopilot endings over fixed seeds + every SPLAT's context), `tools/qa_stompsafe.mjs` (sweeps dog × speed × hole offset × width: how often a SPACE stomp the game allows next to a hole is followed, with no further input, by a SPLAT), `tools/qa_jump.mjs [trials] [--window=cue|late]` (jump timing windows in real ms + perfect-rate for random timing).

Headless Chrome renders with SwiftShader (software), so HiDPI fill-rate is ~3x slower than on a real GPU. `DL.Loop` has **adaptive resolution**: after ~2 s below 42 fps (ignoring a steady 30 Hz) it scales `DL.screen.dprScale` by 0.72 and resizes the canvas, never below 1x. Always run the harness and **look at the PNGs**.

`DL.debug` (always present; `?debug=1` adds an overlay): `teleport` marks signposts behind the target as passed (no stale banners). `setSeed startRun({dog,power,jumpQuality,seed,autopilot}) skipTo(state,{dog,power,jumpQuality,t}) fastForward(s) teleport({x,y,vx,vy}) spawn(type,x,y,opts) clearObjects() setPlayer({...}) setTimeScale autopilot(on) getSnapshot() forceEnd(kind) finishNow() simulate(n,{seed,dog,policy}) clearStorage() eventLog`.
