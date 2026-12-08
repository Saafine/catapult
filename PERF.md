# Measuring performance

`tools/bench.mjs` measures how much work one frame of the game costs, in a way that can be
repeated and compared: it tells you whether a change made the game faster, and by how much.

## Quick use

```sh
npm run bench                         # measure the working tree (about 3 min)
npm run bench -- --breakdown          # ...and show which layer costs what
npm run bench:compare                 # last commit (A) vs your uncommitted changes (B)  (about 6 min)
node tools/bench.mjs --base <ref> --head <ref>   # any two commits / branches
```

Typical workflow for an optimization:

1. Find where the time goes:
   * `--breakdown`: cost per draw layer (sky, background, objects, dog, HUD, ...).
   * `--sites`: cost of every individual canvas draw call, by source line and caller. This is the
     most useful one. Add `--frames 120 --runs 1 --scenes city` for speed.
   * `--profile`: Chrome CPU profile of the measured frames (top functions by self time).
2. Make the change; don't commit yet.
3. Check it still looks the same: `node tools/bench.mjs --base HEAD --runs 1 --shots /some/dir`
   saves the last frame of every scene for A and B (same frame, so they can be diffed pixel by pixel).
4. `npm run bench:compare` and read the **mean change** column and the verdict.
5. Commit and quote the overall number in the commit message, e.g. `space -21% [-23%, -19%]`.

## What is measured

The bench replays 8 fixed scenes: title, launch (ramp and jump), city, clouds, stratosphere
(~7 km: aurora, cloud sea, Earth fading in), space, mountains, and results. Each scene runs 20 warm-up frames, then 240 measured frames.

| number | meaning |
|---|---|
| **total** | ms to produce one frame: `js + raster`. The headline number. 16.7 ms = the 60 fps budget. |
| js | the game's JavaScript: simulation step plus canvas draw commands |
| raster | turning those draw commands into pixels |

The js/raster split is only indicative. Chrome sometimes finishes a frame's queued drawing at
the first canvas call of the next frame instead of at the readback. That moves time from
"raster" into "js" without changing the total. Always compare **total**.
| p95 / p99 | slow frames (stutter); 95% / 99% of frames are faster than this |
| >16.7ms | share of frames over the 60 fps budget, on this machine |
| run-to-run | how much the scene's mean varied between runs (noise) |

`--breakdown` attributes js + raster to each draw layer (sky, background, objects, dog, HUD, ...).
It flushes the canvas between layers, so the layer sum is a little higher than `total`. Use it to
see *where* to optimize, and use the plain run to see *how much* it helped.

## Why the numbers are trustworthy

* **Same work every time.** The bench takes over `requestAnimationFrame` and drives the game loop
  itself, with a virtual clock that advances exactly 1/60 s per frame. Every frame is therefore one
  simulation step plus one render. `Math.random` is replaced with a seeded generator, the game sees
  only the virtual clock, and the run seed is fixed. Two builds replay the identical frame
  sequence, so any difference comes from the code, not from where the dog happened to fly.
  If a change alters gameplay (different positions or object counts), the comparison prints
  `workload differs`.
* **Not capped by the display.** Timing a normal browser session only tells you "60 fps" until the
  game gets too slow. The bench times the frame work directly, so a 3 ms improvement on a 10 ms
  frame shows up even though both versions would show 60 fps on screen.
* **Pixels are counted.** Canvas drawing is deferred: JavaScript only records commands. The bench
  forces each frame to finish by reading back one pixel. In headless Chrome the canvas is
  software-rendered (no GPU), so this measures the real pixel cost. Most of this game's frame time
  is raster, not JavaScript, so a JS-only stopwatch would miss most of it.
* **Comparisons cancel drift.** `--base` runs A and B in alternating pairs (A B, B A, A B, ...), each
  in a fresh browser tab, after a discarded warm-up run. It reports each scene's change with a 95%
  confidence interval from the paired runs. The verdict is FASTER or SLOWER only when the whole
  interval is on one side of zero.
* **Works on old commits.** The bench needs no hooks in the game code. It extracts any git ref
  with `git archive` (into the OS temp dir) and benchmarks it as-is.

### Validation (Dec 2026, this VM, 8 cores)

* Noise: run-to-run variation of a scene's mean is about 0.1–2%.
* **Same-code test (A/A).** Comparing the last commit with a working tree that has identical game
  code should show no change. Result: overall **−0.7% [−1.6%, +0.2%]**, and every scene
  reads "no clear change" (per-scene intervals about ±1–3.5%).
* **Sensitivity test.** Injecting 0.5 ms of busy work per frame into B (`--inject-ms 0.5`, about 3%
  of a frame) must be detected. Result: overall **+3.2% [+2.7%, +3.7%]** (expected about +3%), and 6 of 7 scenes read SLOWER.
* So one `--base` comparison (5 pairs, about 6 min) resolves about **1% overall** and **about 3% per scene**.
  For smaller effects, use `--runs 10`.

### Baseline (commit 5f666a2, 1280×720 @1x, this VM)

| scene | total ms | p95 | js | raster |
|---|---|---|---|---|
| title | 14.6 | 15.4 | 1.1 | 13.4 |
| launch | 17.1 | 23.2 | 1.5 | 15.6 |
| city | 15.3 | 18.5 | 1.2 | 14.1 |
| clouds | 15.5 | 20.6 | 1.4 | 14.1 |
| space | 23.0 | 33.0 | 2.4 | 20.6 |
| mountains | 15.3 | 17.9 | 1.1 | 14.2 |
| results | 16.7 | 20.7 | 1.5 | 15.2 |

Raster is about 90% of the frame. By layer (`--breakdown`), the sky (about 4.7 ms, 11.7 ms in space)
and the background (about 4.4 ms) are the biggest costs in every scene. They are the first places to look.

### After the first optimization round (A = 475b5d5, B = this change, 5 pairs)

| scene | before ms | after ms | change [95% CI] | p95 change |
|---|---|---|---|---|
| title | 14.8 | 8.2 | −43% [−47, −39] | −41% |
| launch | 16.9 | 10.6 | −35% [−39, −31] | −24% |
| city | 15.3 | 9.2 | −39% [−41, −38] | −27% |
| clouds | 15.1 | 8.7 | −42% [−45, −39] | −23% |
| stratosphere | 22.7 | 15.7 | −30% [−32, −28] | −15% |
| space | 22.9 | 16.2 | −30% [−30, −29] | −20% |
| mountains | 15.1 | 8.9 | −42% [−44, −40] | −23% |
| results | 16.8 | 10.5 | −38% [−39, −37] | −25% |
| **overall** | | | **−37.6% [−39.1, −36.0]** | |

At 2× pixel density (`--dpr 2`), the same change measured −41% overall. Screenshot diffs of
every scene against the old build: mean difference under 1 colour level. The only larger
differences are stars snapped to whole pixels and the title/results page animations, which run
on a real clock.

## What is cheap and what is slow (software canvas, measured)

Full-screen operations, 1280×720:

| operation | ms |
|---|---|
| solid fillRect (opaque / transparent) | 0.03 / 0.10 |
| image copied 1:1 at whole pixels | 0.07 |
| 1-pixel-wide column stretched across the screen | 0.05 |
| linear gradient fillRect | 1.0 (horizontal: 1.4) |
| radial gradient fillRect | 1.3 |
| any image scaled up (bilinear) | 1.3 |
| anything drawn while the view is rotated (screen shake) | about 1.4 |
| 'lighter' blending instead of normal | about 4× normal |

Per sprite (about 70 px): 1:1 at whole pixels 2 µs, scaled 15 µs, rotated 35 µs.

So vertical gradients are drawn as stretched columns (`vgrad` in scenery.js), big static glows
are cached as screen-sized images (`cachedImage`), and screen-wide smooth layers skip the
shake rotation (`unrotated`). Caches that would rebuild every frame (anything tied to the
camera zoom, which changes in 20–35% of flight frames) are not worth it. They also cost texture
uploads on GPU canvases.

## Phones (GPU canvas): measured on a Pixel 11, Chrome 158, Dec 2026

The bench measures a software canvas. On a phone the 2D canvas is rasterized by the GPU process, and the costs
are different, so check phone work on a phone:

* `adb reverse tcp:8765 tcp:8765` + a local static server, `adb forward tcp:9222 localabstract:chrome_devtools_remote`,
  then drive the page over the DevTools protocol. `?fps` shows the frame rate and render level.
* The limit is the GPU process main thread (`CrGpuMain`, `RasterDecoderImpl::DoRasterCHROMIUM` + `DoEndRasterCHROMIUM::Flush`
  in a trace), not the page's JavaScript (about 3 ms per frame). A browser-level trace (the `/json/version` socket) still
  works when the page is busy. Divide CrGpuMain raster time by game frames to get a cost per frame that
  isn't hidden by vsync snapping (60 / 30 / 20 fps) and alternate A / B, because the phone heats up within minutes and
  gets slower: the same scene went from 59 fps to 45 fps at the same resolution after about 90 s.
* What was slow: every offscreen canvas redrawn and then drawn in the same frame is a separate raster pass + flush.
  The 1-px gradient columns (about 10 per frame) were about a third of the GPU work; plain gradients are nearly free there
  (`DL.Render.gpu`). Then cost scales with the number of draw calls and path points, not with pixels: at 0.6x
  the cloud-altitude scenes were still under 50 fps while the phone was hot. Per layer (1.0x, after the gradient fix):
  background about 20% (mountain ranges: 5 path fills per peak), dog about 15% (the contrast rim redraws the dog offscreen
  every frame), objects about 13%, sky about 25% in the stratosphere (46 twinkling stars, aurora). `shadowBlur` on one stamp is not measurable.
* Fill (pixel count) matters at 2.5x on the 2D canvas: 51 fps where 2x held 60. Auto therefore starts at 2x there.
* Second round (mountains scene, 2x): range strips 15.1 -> 12.4 ms/frame of GPU-process work; snowfall as dot stamps
  cut the foreground from ~3.8 to ~1.4 ms. What's left: the background at 2x is mostly fill (1.4 ms at 1x, 3.9 ms at 2x:
  overlapping translucent hills / haze / plains), the rest (~7 ms) is draw calls. In the stratosphere the sky (stars,
  aurora, sun glow) and the dog's contrast rim (redraws the dog offscreen + 9 stamps) are the biggest pieces.
* Measuring tip: the phone warms up within minutes and the same A/B then drifts by 20-30%; trust only interleaved pairs
  and re-run when the base column moves.
* Audio is real CPU on a phone: the live graph costs about 1/3 of a big core (a third each for the reverb + bus, the
  Valkyries `<audio>`, the synth music) and runs while muted or hidden unless suspended (now it is).

### WebGL renderer (Dec 2026)

The 2D canvas stays bound by Skia's per-draw / per-path work in the GPU process however the game draws, so with a
real GPU every layer is now drawn with WebGL (`DL.GLCanvas`, CONTRACT.md "Render quality"): paths are flattened and
triangulated in JS, gradients and images are textures, and a frame is ~40-50 draw calls.

* GPU-process busy time per frame (all threads of the GPU process main loop, interleaved pairs, same build):

  | Scene | 2D canvas | WebGL |
  |---|---|---|
  | clouds, 2x | 9.5 ms | 3.7 ms |
  | stratosphere, 2x | 10.2 ms | 3.6 ms |
  | mountains, 2.5x | 13.8 ms | 5.3 ms |

  The page's JS stayed about the same (4.5-5 ms): the tessellation costs about what the Canvas2D calls cost.
* With that headroom Auto starts at full device DPR (2.5x). A 4-minute autopilot session on the default URL
  held 2.5x throughout: mean 59.3 fps, 92% of samples at 57 or above. 5 of the 6 samples under 57 (55-56.7 fps) are
  flight launches, where single frames spend 24-30 ms in JS: the next thing to smooth.
* Measure WebGL with total busy time on `CrGpuMain` (merged trace intervals), not RasterDecoder events: WebGL work shows as
  `CommandBufferService:PutChanged`.
* Keep offscreen 2D canvases out of per-frame drawing: a 2D canvas that is drawn into and then used as an image costs a
  Skia raster + a texture upload every frame. Use `ctx.target()` render targets instead (`stats.uploads` should be 0 in
  steady play; the `webgl` play scenario and `?gl=N` (first N layers on WebGL) help A/B).
* Launch hitch (Dec 2026): every takeoff dropped ~9-11 frames on the phone (one ~115 ms gap). Three causes:
  the jump banner baked its letters into new canvases on every run (now a shared least-recently-used cache,
  `fx.js` `bakedLetterCache`); the ramp's jump cue animates its font size, so each frame added new glyphs and the
  atlas filled and was rebuilt around takeoff (glyphs are now keyed by on-screen size in ~12% steps); and Chrome
  rastered each new offscreen canvas / glyph on the GPU in its own pass (offscreen canvases now get CPU raster with
  WebGL). Phone, launch .. takeoff + 1.5 s: dropped frames 9 -> 0 (first launch after load 11-13 -> 0), longest gap
  117 -> 23 ms, takeoff-frame JS 18 -> 5 ms, texture uploads ~850 -> ~20. A 3-minute autopilot session: mean 59.6 fps,
  every sample >= 57. To find such hitches: `?fps` keeps `min N FPS / M ms` since load.
* First-time hitches and the warm-up (Dec 2026): measured over full autopilot runs on the phone (every frame over
  budget, with what it created / uploaded). In every run the first ~20 s of flight dropped a frame every ~0.5 s: the
  sun-glow screen image (1028x2297 at 2.5x) was rebuilt and re-uploaded whenever its colour key changed, ~30 ms each
  (with WebGL it is now drawn directly). The rest were first sights: the storm sprite (25 ms), wind sprites (16 ms),
  the frost overlay (14 ms), each new banner (13-20 ms). `DL.Warm` builds those on the title screen (~0.3-1 s on
  the phone, a few dropped frames on a static menu). Dropped frames per run: ~100 -> 18 (sun glow) -> 2-4 (warm-up);
  what remains is glyph-atlas refills (~12-16 ms, mostly no drop) and banners a player sees for the first time.
* A `bufferSubData` into a preallocated vertex buffer stalled the pipeline on the phone (51 vs 60 fps): the renderer
  re-specifies the buffer with `bufferData` every flush.

## Caveats

* Absolute ms depend on the machine. Compare runs from the same machine, ideally in one
  `--base` session. `--compare a.json b.json` compares saved files, but only fairly if they were
  made under the same conditions.
* Close heavy programs while benchmarking; the bench warns when the machine is busy.
* This measures CPU (software) rendering. On a player's machine with GPU canvas, raster is
  cheaper and partly runs in parallel, so the speed-up players see from raster work will be
  smaller than measured here. The direction of the change is the same. JS improvements carry
  over roughly 1:1. Run headed (`--headed`) to try the real GPU path, if the machine has one.
* `--cpu 4` throttles the CPU 4× (Chrome DevTools emulation) to approximate a slow laptop or phone.
* `--quality auto|high|low` sets the saved render-quality setting (`DL.Render`, see CONTRACT.md). The bench
  drives a virtual 60 fps clock, so Auto never adapts during a bench: use `--quality low` to measure the low tier.
* `--size 1920x1080 --dpr 2` measures a HiDPI screen. Raster cost grows with pixel count.
* Audio is muted and not measured. It runs on its own thread.
