# Background pages: the API, and keeping them efficient

A Termpaper background page is one self-contained HTML file that Termpaper shows behind a window's or a pane's terminals (Settings, **Background type** Webpage). The seventeen installed with Termpaper are in the `backgrounds` folder beside it ([what each shows](termpaper-usage.md#webpage-backgrounds)); this is what a page must follow, the kit they share, and how they stay cheap. A page of your own can follow it too: copy one to a folder of your own and change it.

## Which backgrounds ship

`backgrounds/ship.json` lists the backgrounds the installers ship (pages and images, by file name in this folder); `README.html` always ships. A page not listed is still in development and dev-harness builds, so it can be worked on, and is left out of every installer until it is listed. A listed file that is missing fails the build. INSTALL.md, "Which backgrounds ship", has the rest.

## How Termpaper serves a page

- Termpaper serves the page itself, at an address of its own (`http://tpbg.localhost/<token>/<file>` on Windows, `tpbg://localhost/<token>/<file>` elsewhere), in a frame under the panes: sandboxed (`allow-scripts` only), never focused, never hit by the mouse, never given the keyboard.
- With **Background has network access** off (the default) it reaches nothing outside: no fetches beyond its own folder, no frames, no connecting links, no WebRTC. Keep a page to one file with everything in it: no textures, fonts or scripts from elsewhere (an installed page has none at all: its images and noise are worked out in it).
- Termpaper puts its runtime first in the page, before anything of the page's own. The runtime gives the page `termpaperParams`, `termpaperClock` and `termpaperSound` (below), keeps it from selecting, dragging or showing menus, and tells the window when the page has run (until it says so, the panes are not let through to it).

## The manifest: a page's own settings

A page declares its settings in a script block Termpaper reads without running the page:

```html
<script type="application/termpaper-params">
[
{"id": "speed", "label": "Speed", "type": "range", "min": 0.2, "max": 3, "step": 0.05, "default": 1, "live": true},
{"id": "kind", "label": "Kind", "type": "choice", "options": [{"value": "a", "label": "First"}, "b"], "default": "a", "live": true},
{"id": "tint", "label": "Tint", "type": "color", "default": "#8cd9f2", "live": true},
{"id": "stars", "label": "Stars", "type": "switch", "default": true, "live": true},
{"id": "rate", "label": "Rate", "type": "range", "min": 1, "max": 100000, "scale": "log", "stops": [1, 10, 60, 300, 1000, 10000, 100000], "default": 60, "live": true, "clock": true}
]
</script>
```

Settings' **Page settings** (and Pane Settings') shows each under the page's address, saved per address; the page's quality is there too.

- `id`: a letter, then letters, digits, `_` or `-` (40 at most); `label`: what Page settings shows. At most 32 settings.
- `type`: `range` (`min`, `max`, `step`), `choice` (`options`: values, or `{value, label}`), `color` (`#rrggbb`), `switch` (true or false).
- `default`: the value until one is set. Without one the page decides (Page settings shows the range's middle); the sky's place, for one, is guessed from the time zone.
- `live`: the page follows a change as it runs. Without it the page reads the value as it starts, and Termpaper loads it again when it changes.
- `scale: "log"` (a range): the slider is even in the logarithm of the value, through `stops` (values at even steps along it; `min` and `max` when none). A stop within half a step snaps to it; anything else is shown to three significant figures.
- `clock: true` (a range): the setting is a clock's rate (the plant's, the ant farm's growth rate). At a change, Page settings saves with it the change's real time (`<id>-t0`, milliseconds since the epoch) and the clock's time then (`<id>-c0`, in the clock's seconds), so the clock goes on from where it was at the new rate; the kit's `clock(id)` is that clock. The two anchors are as live as the rate.

Each setting is also a query parameter of the page's address (`sky-through-the-screen.html?lat=51.5&lon=0`): a value saved in Page settings wins over the address's, and the address's over the page's default.

## The runtime

- `termpaperParams.get()`: `{ quality, seed, values }`, the quality (0 to 1), the seed (a whole number) and the settings' values. `termpaperParams.onChange(f)` calls `f` with them at each change (it returns a function that stops it), and a `termpaperparams` event says the same.
- `termpaperClock.now()`: the exact local time, in milliseconds since the epoch plus the local offset. A page's frame is drawn for a time, never counted from frames.
- `termpaperSound.listen(f)`: while Settings' **Backgrounds may react to sound** is on and the window shows, `f` gets a frame of the system's sound 30 times a second, worked out once by Termpaper for every window: `{ at, level, spectrum, ranges, onsets, beat, brightness, intensity }`. `at` is when it was heard (one clock for every window) and `level` the whole loudness (0 to 1). `ranges` holds `bass` (30 to 150 Hz), `mid` (to 1.5 kHz), `midHigh` (to 5 kHz) and `high` (to 16 kHz), each `{ level, rel, presence, flux }`: its loudness, that against its own recent norm, how steadily it sounds, and its rise this frame. `onsets` are the hits found in each range, `{ t, range, strength }`, at their exact time (a sudden rise in dB against the range's own recent spread; steady or gliding sound, noise or a held chord, gives none). `beat` is `{ bpm, confidence, phase, count, last }`: the tempo (60 to 200 BPM, by autocorrelation), how sure it is, the phase within the beat (0 on the beat), the beats so far and the time of the last; it keeps counting through a short break. `brightness` (0 to 1) is where the sound's weight sits, low to high; `intensity` (0 to 1) its loudness and how dense its hits are, over seconds. `spectrum` is 32 bands (0 to 1, low to high) made for drawing only: each holds its peak 250 ms and falls over 0.35 s, is smeared with its neighbours, rounded to steps of 1/24 and tilted up 3 dB an octave, so speech or music cannot be got back from it. Never samples: nothing a page hears could be played back. The function returned stops listening. Every listening page is given the same frames with the same stamps, a page that starts listening late first the last 21 seconds of them, so every window has the same onsets and the same beat at the same moments.
- `window.termpaperInfo()` (the page's own, optional): what the page says of itself; Termpaper's harness reads it.
- Messages from the window (`termpaperBackground`): `hide` and `show` (the window minimized and shown again: stop drawing), `params` (handled by the runtime: the change above), `part` (screen space, below), `sound` (handled by the runtime).

## Seeds and screen space

- **The seed** is the window's: a hash of its label, the same for that window each time. A pane's own page mixes the pane's id into its window's. Everything a page scatters or chooses (layouts, paths, kinds, routes, the starting points of its motions, its shaders' hashes) comes from the seed, so two windows show different pictures at the same moment, and the same window the same picture each time.
- **In screen space** every window's seed is 413, and each window is told the part of the desktop-sized scene it shows (`{ termpaperBackground: 'part', part: { x, y, w, h } }`, CSS pixels, or null for the whole page). The page lays its scene out at the whole desktop's size and draws only that part, so the parts line up across windows. The kit does this for its pages.

## Quality and render targets

The quality (0 to 1, 0.5 by default) scales the page's render target against the window's own device pixels: at 1 one to one, at 0.5 half each way (a quarter of the pixels), the browser scaling it up. A page draws its whole scene in the scene's own size and lets the target follow the window's shape, remaking it only once a resize has ended (300 ms without one: during a drag the last one is stretched). Pixel-art pages draw on a fixed grid of their own instead.

The quality also picks a **tier of work** (0 under 30%, 1 to 55%, 2 to 80%, 3 above): fewer march steps, samples, particles or shadow taps at a low tier.

## Pausing

A page draws nothing while the window is hidden or minimized (`hide`, or the document hidden), and its timers stop too. The kit's pages stop their frame loop and restart it at `show`.

## The rules: determinism and sound

A background's frame is a function of its inputs alone: its seed, the exact local time, its settings, its quality, its size, and what was heard of the sound in the last 10 seconds. No `Math.random`, no counting frames, no time added up frame by frame, no state carried from one frame to the next: everything moves in closed form from the seed and the time, and a costly plan (a plant's life, a colony's history, a game's round) is worked out once from its start and kept only as a memo. Sound shapes a page only through onsets (each a passing envelope over at most 10 seconds), the beat and slow gates; loudness alone brightens nothing. The full rules and what each page does with sound are in the usage doc's [Webpage backgrounds](termpaper-usage.md#webpage-backgrounds).

## The kit

The installed pages share a kit (`scripts/backgrounds/kit.js`), copied into each page between its first line (`// ---- Termpaper background kit`) and its end line (`// ---- end of the kit ----`) by `node scripts/backgrounds/sync-kit.mjs`, so each page stays one file. It runs one WebGL2 context at a capped frame rate, follows the quality, the size, screen space and pausing, shows a still picture where WebGL2 is missing or lost, or drawn in software (its renderer named as SwiftShader, llvmpipe, softpipe, lavapipe or WARP's Microsoft Basic Render Driver; on Linux, where WebKitGTK names every renderer "Apple GPU", Termpaper says so as `softwareGl` in the page's params when Mesa is told to draw in software or there is no GPU device) unless Termpaper's **Animate without a GPU** is on (`software` in its params, or the `software=1` query parameter), hears the sound and turns it into onsets and gates, and answers the harness's readings.

`Kit.start({ name, fps, lines, pixelated, slicePixels, depth, still, setup })`:

- `name`: the page's name; `fps`: its frame rate cap; `lines` with `pixelated`: a fixed grid this many pixels tall; `depth`: a depth buffer; `still`: the CSS of its still picture.
- `slicePixels`: for a costly page, the pixels it draws within one display frame. A target larger than that is drawn progressively, a band of rows at a time (up to 16), into a kept picture shown whole each frame.
- `setup(k)` returns `{ draw(t), resize?(w, h) }`; `k` is the kit's API:

| | |
| --- | --- |
| Settings | `num(id, default, lo, hi)`, `param(id, default)`, `flag(id, default)`, `color(id, default)` (as `[r, g, b]`), `has(id)`, `query`, `quality`, `tier`, `tiered(a, b, c, d)`, `seed` |
| Randomness | `rand(seed, ...keys)` (0 to 1, the same for the same keys), `stream(seed)` (a seeded sequence, for a plan worked out from its start), `path(seed, key, time, { size, period, parts })` (a smooth closed path to ride) |
| Time | `now()` (the frame's time), `loop(period)` and `phase(period)` (the time as a fraction or an angle within a cycle, each starting at a point of the seed's own), `lap(period)` (how many cycles have begun: it steps exactly as `loop` goes back to 0), `clock(id, rate, at)` (a clock running at a `clock` setting's rate, kept across its changes; at `at`, local ms, another moment), `opened()` (when the page opened: the `opened` parameter, else the forced time, else Termpaper's (in screen space one opening every window's page shares), else its own first look at the clock) |
| Sound | `events()` (the onsets of the last 10 s: `{ t, range, strength, age }`, range `bass`, `mid`, `midHigh` or `high`; strength 0 to 1, by Sound strength), `gate(name, over)` (a slow gate, 0 to 1, on a range's loudness, `all` or `intensity`, opening gradually 0.08 either side of `over`), `pushes(shape, pick)` (bounded: itself up to 1, then easing toward 1.5), `bounded(x)` (the same bound, for a page's own sums of envelopes), `heard(ago)` (the sound steadied: `{ spectrum, level, ranges, brightness, intensity }`, the spectrum's bands smoothed with a quick attack and a gentle release and measured against the loudest of the last seconds), `beat()` (`{ bpm, confidence, phase, count }`, carried on at its tempo between frames; all 0 without a beat), `beatPulse(shape)` (a push from the last beat, by its confidence and Sound strength), `frames(ms)` (the raw frames), `strength`, `env.push`, `env.flash`, `env.ripple` (envelopes from an event's age), `stars()` (four star groups lit in turn by onsets), `Kit.RANGES` (the four ranges' names, lowest first) |
| Drawing | `gl`, `canvas`, `width`, `height` (the whole scene's size), `program(vs, fs)` (its uniforms as `program.u.name`), `buffer`, `mesh`, `fullscreen()`, `slice()` and `unslice()` (a page's own whole-scene passes cut to the frame's band), `m4` (matrices), `glsl.screen` (a full-screen triangle), `glsl.frag` (`fragPx()`, the pixel's place in the whole scene), `glsl.noise` |
| Reporting | `info(f)`: what `termpaperInfo` adds of the page's own; `ready(on)`: whether the page has its scene yet (a page working out a costly plan in a worker says not, and until it does the readings of its picture wait); `termpaperInfo().held`: the longest wait between two frames (wall time) from a second after the page first had its scene, and whether it is under 200 ms (work that would hold the page's thread longer goes to a worker or is spread over frames) |

`glsl.noise` gives shaders `hash11`, `hash12`, `hash13`, `hash22`, `hash33`, `noise2`, `noise3`, `fbm2`, `fbm3`, `noise3v` and `curl`. Its hashes are integer hashes of their coordinates (each counted to 1/256), shifted by the seed (`kSeed`, set by the kit as each program is used): a float hash (a fract of products) can come out differently where its coordinates are large if a shader is compiled another way, and an integer one cannot.

The kit also takes query parameters for testing: `t` (a forced moment, held still), `seed`, `fps`, `quality`, `scale`, `slicepixels`, `events`, `gates` and `beat` (made-up sound: `events=bass:0.5:1` is a bass onset half a second ago, full strength, as range:secondsAgo:strength, comma separated; `gates=high:1` a gate wide open, by a range, `all` or `intensity`; `beat=120:0.25` a steady beat at 120 BPM, its phase 0.25 at local time 0), `probe=1` (whether each range's onset changes the picture and the picture settles), `pixelhash=1` (hashes and signatures of the whole scene), `continuity=1` (whether any frame jumps), `gputime=1` (the GPU's time a frame). The plant takes `age`, `agefrom`, `opened` (as the kit takes it), `jumps=1`, `intersections=1`, `normals=1`, `falls=1`, `petals=1`, `strategies=1`, `forms=1`, `dofread=1`, `syncplan=1` (its life planned on the page, not in a worker) and `closeup=flower`, `bud`, `first`, `fruit` or `leaf` (the camera on one, for a look) as well.

## Keeping a page efficient

A background runs all the time behind the terminal, so it must cost little, and never the terminal's speed.

- **Render at the quality, not the screen.** Size the target by the quality against the device's pixels (the kit does); at the default 0.5 a page draws a quarter of the pixels. Remake targets only once a resize has ended.
- **Work in tiers.** Pick march steps, samples, particles, shadow-map sizes and multisampling by the tier (`tiered`), so a low quality costs little.
- **Draw a costly page progressively.** Say how many pixels it draws within a display frame (`slicePixels`): at a high quality on a large screen it then draws a band at a time, the display keeping its rate, and its own whole-scene passes cut to the band (`slice`).
- **Cap the frame rate as low as the look allows.** 30 for most; 15 for the fractal flight, 10 for the sky, 8 for the paper flight. Nothing is drawn faster than the cap.
- **Pause.** Draw nothing while hidden; stop your own timers and animations too.
- **Keep per-frame JavaScript small.** Under WebKitGTK (Linux, and WSLg) a page's JavaScript runs on the window's own thread: every millisecond of it a frame is a millisecond the terminal waits. Work a plan out once (from the seed and its start) and keep it as a memo; reuse typed arrays rather than make new ones each frame; put per-element work in shaders, where it is cheap.
- **Keep no state from frame to frame.** Everything from the seed and the time, so a frame never depends on the ones before it (a slow frame, a skipped one or a paused window changes nothing).
- **Keep time precise.** Give shaders phases (`loop`, `phase`) or small differences, never the time itself as a large float. A phase multiplied by a fraction steps at its wrap: use `phase(period / k)` instead. Count cycles with `lap`, which steps as its loop wraps.
- **Keep shaders quick to compile.** Direct3D (Windows' WebGL) inlines every function call and unrolls loops with constant bounds: a scene's distance function called many times (march, normals, occlusion), or nested constant loops, can take tens of seconds to compile and time out the GPU process. Call a big function once, take normals from the part that was hit, bound nested loops by uniforms, and read heavy noise from a small texture the page makes itself.
- **Hash with integers** (the kit's `glsl.noise`), so a picture is the same however its shader is compiled.
- **Read pixels back rarely.** `readPixels` stalls the GPU; the kit does it only for the harness's readings.
