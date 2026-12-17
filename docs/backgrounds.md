# Writing a background page

A Termpaper background page is one self-contained HTML file that Termpaper shows behind a window's or a pane's terminals (Settings, **Background type** Webpage). The seventeen installed with Termpaper are in the `backgrounds` folder beside it ([what each shows](termpaper-usage.md#webpage-backgrounds)). This guide is everything needed to write one of your own: a starting page, the contract Termpaper keeps with a page, the rules a page keeps, the kit the installed pages share, how to make a page react to sound well, how to test it, and how to keep it cheap. It is installed with the pages as `README.html`.

## Start here

A background runs all the time behind the terminal, so a good one is quiet to look at, moves slowly, reacts to sound clearly but briefly, and costs little. The quickest way to one:

- Copy `backgrounds/starter.html` from Termpaper's source repository to a folder of your own (not a drive's root, your home folder, Desktop, Documents or Downloads: Termpaper refuses a page there, since it would serve everything beside it). The starter is not installed; with only an installed Termpaper, copy a small installed page from the installed `backgrounds` folder instead, such as `gradient.html` or `gyroid.html`.
- In Termpaper, open Settings, set **Background type** to **Webpage**, and pick the copy with **Browse...**.
- Edit the copy in any editor, save, and press **Load again** under the address (or pick it again) to see the change. For sound, turn on **Backgrounds may react to sound** and play some music.
- For quick looks without Termpaper, open the file in a browser: the kit runs there too, with Termpaper's settings taken from the address's query (see **Testing a page**).

The least a page must do:

- Be one HTML file that needs nothing from elsewhere: no scripts, fonts, images or textures from other files or the network (with **Background has network access** off, the default, they are refused).
- Stop drawing while its window is hidden or minimized.
- Draw each frame from its inputs alone (seed, time, settings, quality, size, sound), so every window and every visit shows the same picture at the same moment.

The kit does the second for you and makes the third easy. Every page in `backgrounds/` carries it.

## The starter page, section by section

`backgrounds/starter.html` is about 150 lines of its own after the kit: soft ribbons of light drifting over a dark field, drawn by one full-screen fragment shader. It reacts to each of the four ranges' onsets, pulses on the beat and warms with loud, dense music. Read it beside this section.

**The head.** A `<title>`, a `<meta name="description">` (what Page settings and the harness show of it), a `<style>` that sets the background color shown until the first frame, and the manifest, the page's own settings:

```html
<script type="application/termpaper-params">
[
{"id": "tint", "label": "Tint (unset, the window's own)", "type": "color", "live": true},
{"id": "glow", "label": "Glow", "type": "range", "min": 0, "max": 1, "step": 0.05, "default": 0.6, "live": true},
{"id": "sound", "label": "Sound strength", "type": "range", "min": 0, "max": 1, "step": 0.05, "default": 1, "live": true}
]
</script>
```

`tint` has no default: unset, the page picks the window's own from its seed. `sound` is Sound strength, which every installed page has; the kit reads it.

**The kit.** The first lines of the page's one `<script>` are the kit, between `// ---- Termpaper background kit` and `// ---- end of the kit ----`. In the repository `node scripts/backgrounds/sync-kit.mjs` puts the current kit there in every page of `backgrounds/`; a copy of your own keeps the kit it was copied with.

**The shader.** `FS` is the whole picture, worked out per pixel from uniforms. It takes the kit's noise and `fragPx()` (`${Kit.glsl.noise}`, `${Kit.glsl.frag}`), and:

- Lays the picture out in the scene's own units, the height 0 to 1 and the width by the aspect, never in pixels, so the layout is the same at any quality.
- Drifts by moving the noise's place round circles, `cos` and `sin` of four phases the page hands it (`uPhase`), so the motion loops without a seam and no large number reaches the GPU.
- Draws ribbons where a warped noise field crosses three levels, over a near-black field lit faintly by the tint.
- Adds one effect per range: a ring out from the middle (bass), a band rising up the picture (mid), a flush of the accent color through the ribbons (midHigh), glints at seeded places in a fixed grid (high).
- Ends with a vignette and a dither under one step of 8 bits (two `hash12` of `fragPx()`), so its dark gradients never band.

The noise's octaves are a uniform (`uOctaves`), set by the quality's tier: a low quality draws fewer pixels and does less work a pixel.

**Kit.start.** The page is run by `Kit.start({ name, fps, still, setup })`: its name (what `termpaperInfo()` says), its frame rate cap (30), and the CSS of its still picture (shown without WebGL2, or without a GPU). `setup(k)` runs once with the kit's API: it makes the program and the typed arrays the frame fills, says what the page reports of itself with `k.info`, and returns `draw()`.

**draw().** Called for each frame, at the frame's time. It reads the sound through the kit, picks the colors and the tier, and sets the uniforms:

```js
hit.fill(0);
age.fill(0);
for (const e of k.events()) {
  const i = Kit.RANGES.indexOf(e.range);
  hit[i] = e.strength * k.env.flash(e.age, 0.45, 4);
  age[i] = e.age;
}
const swell = k.beatPulse({ rise: 0.06, life: 0.6 });
const warm = k.gate('intensity', 0.45);
const push = 0.25 * k.pushes({ rise: 0.2, life: 5 });
```

`k.events()` are the onsets of the last 10 seconds, oldest first, so each range's slot ends up holding its newest. A flash is at full strength at once, so an onset shows within a frame, and is gone in 4 seconds. Then the frame: `gl.viewport(0, 0, k.width, k.height)`, the program, its uniforms, and `k.fullscreen()`.

**What to change first.** The shader's `main()` is the picture: change the field, the ribbons, the colors. Keep the shape of `draw()`: sound in through the kit, time in as phases, one full-screen pass.

## The page contract

### Which backgrounds ship

`backgrounds/ship.json` lists the backgrounds the installers ship (pages and images, by file name in this folder); `README.html` always ships. A page not listed (`starter.html`, for one) is still in development and dev-harness builds, so it can be worked on, and is left out of every installer until it is listed. A listed file that is missing fails the build. INSTALL.md, "Which backgrounds ship", has the rest.

### How Termpaper serves a page

- Termpaper serves the page itself, at an address of its own (`http://tpbg.localhost/<token>/<file>` on Windows, `tpbg://localhost/<token>/<file>` elsewhere), in a frame under the panes: sandboxed (`allow-scripts` only), never focused, never hit by the mouse, never given the keyboard.
- It serves the page's folder and the folders under it, nothing else, and no file or folder whose name starts with a dot.
- With **Background has network access** off (the default) the page reaches nothing outside: no fetches beyond its own folder, no frames, no connecting links, no WebRTC. Keep a page to one file with everything in it: an installed page has no textures, fonts or scripts from elsewhere; its images and noise are worked out in it.
- Termpaper puts its runtime first in the page, before anything of the page's own. The runtime gives the page `termpaperParams`, `termpaperClock` and `termpaperSound` (below), keeps it from selecting, dragging or showing menus, and tells the window when the page has run (until it says so, the panes are not let through to it).
- On macOS and Linux the page runs on its window's own thread: a page that is busy slows that window's terminals. On Windows it runs in a process of its own.

### The manifest: a page's own settings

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
- `live`: the page follows a change as it runs. Without it the page reads the value as it starts, and Termpaper loads it again when it changes. The installed pages mark every setting live.
- `scale: "log"` (a range): the slider is even in the logarithm of the value, through `stops` (values at even steps along it; `min` and `max` when none). A stop within half a step snaps to it; anything else is shown to three significant figures.
- `clock: true` (a range): the setting is a clock's rate (the plant's, the ant farm's growth rate). At a change, Page settings saves with it the change's real time (`<id>-t0`, milliseconds since the epoch) and the clock's time then (`<id>-c0`, in the clock's seconds), so the clock goes on from where it was at the new rate; the kit's `clock(id)` is that clock. The two anchors are as live as the rate.
- `sound`: by convention Sound strength, a range 0 to 1 (default 1). The kit reads it: 0 and the page does not listen at all.

Each setting is also a query parameter of the page's address (`sky-through-the-screen.html?lat=51.5&lon=0`): a value saved in Page settings wins over the address's, and the address's over the page's default.

### The runtime

- `termpaperParams.get()`: `{ quality, seed, values }`, the quality (0 to 1), the seed (a whole number) and the settings' values. `termpaperParams.onChange(f)` calls `f` with them at each change (it returns a function that stops it), and a `termpaperparams` event says the same.
- `termpaperClock.now()`: the exact local time, in milliseconds since the epoch plus the local offset. A page's frame is drawn for a time, never counted from frames.
- `termpaperSound.listen(f)`: while Settings' **Backgrounds may react to sound** is on and the window shows, `f` gets a frame of the system's sound 30 times a second, worked out once by Termpaper for every window. The function returned stops listening. The frame is below.
- `window.termpaperInfo()` (the page's own, optional): what the page says of itself; Termpaper's harness reads it. The kit defines it.
- Messages from the window (`termpaperBackground`): `hide` and `show` (the window minimized and shown again: stop drawing), `params` (handled by the runtime: the change above), `part` (screen space, below), `sound` (handled by the runtime).

### The sound frame

`termpaperSound.listen(f)` hands `f` frames of `{ at, level, spectrum, ranges, onsets, beat, brightness, intensity }`:

- `at`: when it was heard (milliseconds since the epoch, UTC, one clock for every window). `level`: the whole loudness, 0 to 1, after Termpaper's automatic gain (about 0.4 for music at its usual loudness).
- `ranges`: `bass` (30 to 150 Hz), `mid` (to 1.5 kHz), `midHigh` (to 5 kHz) and `high` (to 16 kHz), each `{ level, rel, presence, flux }`: its loudness, that against its own recent norm, how steadily it sounds, and its rise this frame.
- `onsets`: the hits found in each range, `{ t, range, strength }`, at their exact time: a sudden rise in dB against the range's own recent spread. Steady or gliding sound, noise or a held chord, gives none. A kick drum is a bass onset, a snare or a voice a mid one, a hi-hat a high one.
- `beat`: `{ bpm, confidence, phase, count, last }`: the tempo (60 to 200 BPM, by autocorrelation), how sure it is (0 to 1), the phase within the beat (0 on the beat), the beats so far and the time of the last. It keeps counting through a short break.
- `brightness` (0 to 1): where the sound's weight sits, low to high. `intensity` (0 to 1): its loudness and how dense its hits are, over seconds.
- `spectrum`: 32 bands (0 to 1, low to high) made for drawing only: each holds its peak 250 ms and falls over 0.35 s, is smeared with its neighbours, rounded to steps of 1/24 and tilted up 3 dB an octave, so speech or music cannot be got back from it.

Never samples: nothing a page hears could be played back. Every listening page is given the same frames with the same stamps, and a page that starts listening late is first handed the last 21 seconds of them, so every window has the same onsets and the same beat at the same moments.

### Seeds and screen space

- **The seed** is the window's: a hash of its label, the same for that window each time. A pane's own page mixes the pane's id into its window's. Everything a page scatters or chooses (layouts, paths, kinds, colors, the starting points of its motions, its shaders' hashes) comes from the seed, so two windows show different pictures at the same moment, and the same window the same picture each time.
- **In screen space** every window's seed is 413, and each window is told the part of the desktop-sized scene it shows (`{ termpaperBackground: 'part', part: { x, y, w, h } }`, CSS pixels, or null for the whole page). The page lays its scene out at the whole desktop's size and draws only that part, so the parts line up across windows. The kit does this: a page draws its whole scene (`k.width`, `k.height`) and the kit shifts the viewport so only the window's part, with a margin of 24 px, is drawn. In a shader, `fragPx()` is the pixel's place in the whole scene, for pixel patterns such as a dither.

### Pausing

A page draws nothing while the window is hidden or minimized (`hide`, or the document hidden), and its timers stop too. The kit stops its frame loop and restarts it at `show`; a page using the kit needs to do nothing more unless it starts timers or workers of its own.

## The rules

A background's frame is a function of its inputs alone: its seed, the exact local time, its settings, its quality, its size, and what was heard of the sound in the last 10 seconds. The installed pages keep these rules, the tests check the plain ones (`tests/gpu-backgrounds.test.ts`), and the harness checks the rest by drawing pages twice and comparing.

- **No `Math.random`, no seeding from the clock.** Randomness is `rand(seed, ...keys)`, the same number for the same keys. Why: two windows with the same seed, or the same window on its next visit, must draw the same picture; and a window's picture must differ from its neighbour's by its seed alone.
- **No counting frames, no time added up frame by frame, no state carried from one frame to the next.** Everything moves in closed form from the seed and the time: a bird's place is a function of the time, never last frame's place plus a step. Why: frames are not evenly spaced (a slow frame, a skipped one, a paused window, a window opened later), and only a closed form draws the same moment the same way in every window, however long the page has run.
- **A costly plan is worked out from its start, and kept only as a memo.** A plant's life, a colony's history, a game's round: planned from the seed and the start, so any moment can be worked out afresh, and the plan kept only so it need not be. A game may step on from its last answer, but an earlier moment is played afresh. The installed pages show how far this goes: the aquarium's feedings come on a seeded schedule and each fish's way to its flake is worked out from the seed and the time; the city's traffic follows its signals' phases; the storm's trees bend by the exact response of each bone, a damped oscillator, to the seeded wind and to each onset's knock, so no simulation is stepped; a phosphor's afterglow is the last few moments drawn again, fading, not a picture kept.
- **Time reaches shaders as phases.** `loop(period)` and `phase(period)`, never the time in seconds (a shader's float holds about 7 digits: the time since the epoch, or even a day's seconds, steps visibly). A page's own `uTime` uniform fails the tests.
- **Sound only through the kit.** Its onsets (each a passing envelope over at most 10 seconds), its beat and its slow gates. Why: the kit's record is the same in every window, so every window reacts the same; and a page reading `termpaperSound` itself would keep state from frame to frame.
- **Loudness alone brightens nothing.** Sound sets off events and pushes motion on; kept-up loudness may only open a gate. Why: a picture that brightens with the level flickers with every syllable and looks the same for every song; onsets and the beat look like the music.
- **Stars never twinkle by a sine or a loop.** Each star belongs to one of four seeded groups (`stars()`): steady without sound, lit in turn by onsets with it.
- **Every page has Quality and Sound strength**, and its own settings, all live.

## The kit API

The kit (`scripts/backgrounds/kit.js`) is copied into each page between its first line (`// ---- Termpaper background kit`) and its end line (`// ---- end of the kit ----`) by `node scripts/backgrounds/sync-kit.mjs`, so each page stays one file. It runs one WebGL2 context at a capped frame rate, follows the quality, the size, screen space and pausing, shows a still picture where WebGL2 is missing or lost, or drawn in software (its renderer named as SwiftShader, llvmpipe, softpipe, lavapipe or WARP's Microsoft Basic Render Driver; on Linux, where WebKitGTK names every renderer "Apple GPU", Termpaper says so as `softwareGl` in the page's params when Mesa is told to draw in software or there is no GPU device) unless Termpaper's **Animate without a GPU** is on (`software` in its params, or the `software=1` query parameter), hears the sound and turns it into onsets and gates, and answers the harness's readings.

### Kit.start

`Kit.start({ name, fps, lines, pixelated, slicePixels, depth, still, setup })`:

- `name`: the page's name (its file name without `.html`); `fps`: its frame rate cap (30 at most for an installed page); `still`: the CSS of its still picture.
- `lines` with `pixelated`: a fixed grid this many pixels tall, scaled up without smoothing (pixel art; the quality then does not set the size).
- `depth`: a depth buffer.
- `slicePixels`: for a costly page, the pixels it draws within one display frame. A target larger than that is drawn progressively, a band of rows at a time (up to 16), into a kept picture shown whole each frame.
- `setup(k)` runs once and returns `{ draw(t), resize?(w, h) }`: `draw` each frame (`t` the frame's time in local seconds; prefer `k.now()`, `k.loop`, `k.phase`), `resize` when the whole scene's size changes. If `setup` throws, the page shows its still picture and says why (`termpaperInfo().error`).

```js
Kit.start({ name: 'mine', fps: 30, still: '#05070d', setup(k) {
  const prog = k.program(Kit.glsl.screen, FS);
  return { draw() { k.gl.viewport(0, 0, k.width, k.height); k.gl.useProgram(prog); k.fullscreen(); } };
} });
```

### Time and seed

- `k.now()`: the frame's time, local ms. `const ms = k.now();`
- `k.loop(period)`: the time within a cycle of `period` seconds, 0 to 1, starting at a point of the seed's own. `const x = k.loop(60);`
- `k.phase(period)`: the same as an angle, 0 to 2 pi. `gl.uniform1f(u, k.phase(90));`
- `k.lap(period)`: how many cycles have begun; it steps exactly as `loop` goes back to 0. `const round = k.lap(300);`
- `k.clock(id, rate, at)`: a clock running at a `clock` setting's rate, kept across its changes (`at`: another moment, local ms). `const age = k.clock('rate', 60);`
- `k.opened()`: when the page opened (the `opened` parameter, else the forced time, else Termpaper's, shared by every window in screen space, else its own first look at the clock).
- `k.seed`: the seed. `k.rand(seed, ...keys)`: 0 to 1, the same for the same keys. `const x = k.rand(k.seed, 'bird', i, 'x');`
- `k.stream(seed)`: a seeded sequence, for a plan worked out from its start. `const next = k.stream(k.seed); next();`
- `k.path(seed, key, time, { size, period, parts })`: a point on a smooth closed path, a sum of slow sines. `const [x, y] = k.path(k.seed, 'flock', k.now() / 1000, { size: [1, 0.5] });`

### Settings and quality

- `k.num(id, default, lo, hi)`: a number setting, clamped. `const speed = k.num('speed', 1, 0.2, 3);`
- `k.param(id, default)`, `k.flag(id, default)` (a switch), `k.color(id, default)` (`[r, g, b]`, 0 to 1), `k.has(id)` (set, not left to the page). `const tint = k.has('tint') ? k.color('tint') : own;`
- `k.query`: the address's query (a `URLSearchParams`).
- `k.quality`: 0 to 1. `k.tier`: 0 to 3 (under 30%, to 55%, to 80%, above). `k.tiered(a, b, c, d)`: the value for the tier. `const steps = k.tiered(50, 80, 110, 150);`

### Drawing

- `k.gl`, `k.canvas`; `k.width`, `k.height`: the whole scene's size in target pixels (the canvas may hold only a part of it).
- `k.program(vs, fs)`: a program, `#version 300 es` and high precision put first; its uniforms as `prog.u.name`. `gl.uniform1f(prog.u.uGlow, 0.6);`
- `k.buffer(data, usage)`, `k.mesh(prog, parts)`: a buffer, and a vertex array from buffers and their layouts.
- `k.fullscreen()`: draws the full-screen triangle (`Kit.glsl.screen`, which gives the fragment shader `vUv`, 0 to 1 over the whole scene).
- `k.slice()`, `k.unslice()`: a page's own whole-scene passes cut to the frame's band while drawing progressively; nothing otherwise.
- `k.m4`: 4 x 4 matrices (perspective, look-at, multiply).
- `Kit.glsl.frag`: `fragPx()`, the pixel's place in the whole scene. `Kit.glsl.noise`: `hash11`, `hash12`, `hash13`, `hash22`, `hash33`, `noise2`, `noise3`, `fbm2`, `fbm3`, `noise3v` and `curl`. Its hashes are integer hashes of their coordinates (each counted to 1/256), shifted by the seed (`kSeed`, set by the kit as each program is used): a float hash (a fract of products) can come out differently where its coordinates are large if a shader is compiled another way, and an integer one cannot.

### Sound

- `k.events()`: the onsets of the last 10 s, oldest first, each `{ t, range, strength, age }` (range `bass`, `mid`, `midHigh` or `high`; strength 0 to 1; below full Sound strength the weaker hits are left out and the rest scaled; age in seconds). `for (const e of k.events()) glow += e.strength * k.env.flash(e.age);`
- `k.env.push(age, { rise, life, rock })`: up over about `rise` s, back to 0 by `life` (at most 10), or with `rock` swinging back past 0 that many times. `k.env.flash(age, half, life)`: at once, then halving every `half` s, 0 by `life`. `k.env.ripple(age, speed, half, life)`: `{ radius, strength }`.
- `k.pushes(shape, pick)`: the sum of pushes of the events `pick` keeps, each by its strength, bounded (one onset's push as it is, a run of them never past 1.5). `const nudge = k.pushes({ rise: 0.2, life: 5 }, (e) => e.range === 'bass');`
- `k.bounded(x)`: the same bound, for a page's own sums of envelopes.
- `k.beat()`: `{ bpm, confidence, phase, count }`, carried on at its tempo between frames; all 0 without a beat. `k.beatPulse(shape)`: a push from the last beat, by its confidence and Sound strength. `const swell = k.beatPulse({ rise: 0.06, life: 0.6 });`
- `k.gate(name, over)`: a slow gate, 0 to 1, on a range's loudness, `all` (the level) or `intensity`, kept up over a second and held about two; it opens gradually 0.08 either side of `over`. `const storm = k.gate('intensity', 0.45);`
- `k.heard(ago)`: the sound steadied, `{ spectrum, level, ranges, brightness, intensity }`; the spectrum's bands smoothed with a quick attack and a gentle release and measured against the loudest of the last seconds. For drawing the spectrum itself (the oscilloscope); silence under the harness's made-up sound.
- `k.frames(ms)`: the raw frames of the last `ms`.
- `k.strength`: how much the sound moves the page, 0 to 1: Sound strength taken in equal ratios (each 0.1 of the setting is 3 dB, so 0.5 is clearly fainter than 1).
- `k.stars()`: the four star groups' brightness, each 0.42 to 0.72 at rest by the seed, lifted toward about 1.2 by onsets in turn. `Kit.RANGES`: `['bass', 'mid', 'midHigh', 'high']`.

### Reporting

- `k.info(f)`: what `termpaperInfo()` adds of the page's own (`extra`). Keep it small; return one object the frame fills.
- `k.ready(on)`: whether the page has its scene yet (a page planning in a worker says not, and until it does the readings of its picture wait).
- `termpaperInfo()` also says, among others: `page`, `fps`, `gl`, `error`, `drawn`, `paused`, `quality`, `tier`, `width`, `height`, `full`, `ratio`, `remakes`, `slices`, `events` (the onsets counted by range), `probe` (with `probe=1`), and `held`: the longest wait between two frames (wall time) from a second after the page first had its scene, and whether it is under 200 ms.

## Making it react to sound well

### Which signal for what

| What you want | Use |
| --- | --- |
| A hit: a flash, a ring, a burst | `events()` with `env.flash` or `env.ripple`, one effect per range |
| Motion pushed on, then easing back | `pushes(shape)`, added to a phase or a path's time |
| A pulse in time with the music | `beatPulse(shape)` |
| A section of the music: a build, a drop | `gate('intensity', over)`, or a range's gate |
| Something extra while a range is kept up | `gate('bass', over)` and its kin |
| The spectrum itself, drawn | `heard().spectrum`, for drawing only |

### Mapping ranges to the picture

Give each range its own place, size and speed, so a listener can see the drum kit in the picture: bass broad, slow and low (a ring, a swell from below, the largest shapes); mid in the middle (a band, a twist); midHigh quicker and smaller (a flush of color, a short glint); high fine and fast (sparkles, the top of the picture). The installed pages all do this: the gyroid's ripples start from below for bass and from the top for high; the gradient's waves start from four places along its stops; the brick breaker flashes the left columns for bass and the right for high.

### Envelopes and decay

- An effect is a function of the event's age alone, and over within 10 seconds (`events()` drops older ones, and the harness checks the picture is back to its no-sound look after 10.5 s).
- Use a flash (at once, then fading) when the hit itself should show: an onset then shows within a frame. A push rises over `rise` seconds: good for motion, slow for a hit.
- Bound sums: several onsets close together should not add up without end. `pushes` and `bounded` stop a run of them at 1.5 times one.
- Quick, small effects for the high ranges (flash halves of 0.1 to 0.3 s), slower, larger ones for bass (0.4 to 1 s).

### Keep it alive without sound

Most of the time nothing plays, or sound is off. The picture must look finished then: its own slow motion from phases, its colors from the seed, nothing waiting for sound. Sound adds to a page; it never completes it. Check the page with Sound strength at 0.

### Sound strength

The kit applies Sound strength for you, so a page need not: below full strength `events()` leaves out the weaker hits (those under 0.7 × (1 − setting) as Termpaper found them: 0.35 at half) and scales the rest, and `gate`, `beatPulse` and `k.strength` are scaled too. At 0 the page does not listen. Do not scale by it again: a lower setting already answers fewer hits, more faintly, which shows at a glance.

## Testing a page

### Query parameters

Every page using the kit takes these on its address, in Termpaper or in a browser:

- `t`: a forced moment (an ISO date, or milliseconds since the epoch), held still. `starter.html?t=2026-12-21T23:00:00Z`
- `seed`: the seed (413 by default outside Termpaper). `quality`: 0 to 1 (0.5 by default). `fps`: a lower frame rate than the page's own. `scale`: 0.1 to 1, fewer pixels again.
- `software=1`: animate even where WebGL is drawn in software (a browser without a GPU, a VM).
- `events`: made-up onsets, `range:secondsAgo:strength`, comma separated. `events=bass:0.5:1,high:0.1:0.6` is a bass onset half a second ago at full strength and a high one a tenth of a second ago.
- `gates`: made-up gates, `name:value`. `gates=intensity:1` holds the intensity gate wide open.
- `beat`: a made-up steady beat, `bpm:phase` (its phase at local time 0). `beat=120:0`
- `probe=1`: the page measures itself once: its picture with no sound, with an onset of each range 50 ms old, and with all four 10.5 s old; `termpaperInfo().probe.reacts.bass` (and the others) say whether each changed the picture, `probe.settles` whether the old ones left the no-sound picture.
- `pixelhash=1`: hashes and signatures of the whole scene, again every half second. `continuity=1`: whether any frame of 4 s jumps. `gputime=1`: the GPU's time a frame, where the engine can tell it. `slicepixels`: a smaller progressive band, to see the bands at any size.

With `t` and `events` together a moment and its sound are both fixed, so a page can be compared by eye or by hash. The plant, the ant farm and civilization take a few of their own (`age`, `agefrom`, `year` and more), listed in their pages.

### Checks

- In the repository, `npx vitest run --config vite/vitest.config.ts tests/gpu-backgrounds.test.ts` checks every page in `backgrounds/` for the plain rules: one self-contained file, the kit as it is, one WebGL2 context, a frame rate cap of 30 or less, a still picture, a description, Sound strength, every setting live, no `Math.random`, `Date.now()`, `performance.now()` or `uTime` outside the kit, and the still picture without WebGL2.
- The dev harness's background check (`harness/checks/gpu-backgrounds.json`) loads each installed page through **Browse...** and reads `termpaperInfo()`: WebGL2, its frame rate held at its cap (at least 80% of it, never over), its render target the window's size by the device's pixels and the quality, each range's probe reacting and settling, nothing drawn while hidden, and the same picture for the same seed and moment; and the costliest pages' CPU. A page of your own can be checked the same way: add a `page-<name>` step like the gradient's.

## Keeping it cheap

A background runs all the time behind the terminal, so it must cost little, and never the terminal's speed. These are what the installed pages do; each says where it is enforced or measured.

- **Cap the frame rate as low as the look allows.** The kit schedules frames at the cap and draws no faster: 30 for most installed pages; 15 for the fractal flight, 10 for the sky, 12 for the paper flight. Slow motion at 30 looks as smooth as at 60, at half the cost. (Enforced: the tests allow 30 at most; the harness measures each page at its cap and not over.)
- **Draw at the quality, not the screen.** The kit sizes the canvas at the window's CSS size times the device pixel ratio times the quality, and the browser scales it up: at the default 0.5 a page draws a quarter of the device's pixels. Never size a canvas yourself. (Measured: the harness's quality and per-page steps check the target.)
- **Prefer full-screen shaders, and scale their work by the tier.** A fragment shader's cost is its work a pixel times the pixels, and the quality sets both: fewer pixels, and with `tiered` fewer march steps, octaves, samples or shadow taps a pixel. The gyroid marches `tiered(50, 80, 110, 150)` steps; the starter sums 3 to 6 octaves.
- **Remake targets only once a resize has ended.** The kit waits for 300 ms without a resize, stretching the last target meanwhile. A page's own framebuffers should be remade in `resize`, never in `draw`. (Measured: the harness's resize step.)
- **Draw a costly page progressively.** Say how many pixels it draws within a display frame (`slicePixels`): at a high quality on a large screen it then draws a band at a time, the display keeping its rate, and its own whole-scene passes are cut to the band (`slice`). (Measured: the harness's progressive step.)
- **Pause.** The kit stops its frame loop while the window is hidden or minimized; stop your own timers and workers too. (Measured: the harness reads no frames drawn while hidden, and on Windows the CPU while minimized, under 5%.)
- **Keep per-frame JavaScript small.** On macOS and Linux a page's JavaScript runs on the window's own thread: every millisecond of it a frame is a millisecond the terminal waits. Make programs, buffers and typed arrays in `setup`, and fill them in `draw` (the starter's `hit` and `age`); put per-element work in shaders. (Measured: `termpaperInfo().held`, the longest wait between frames, must stay under 200 ms; work longer than that goes to a worker or is spread over frames.)
- **Work a plan out once.** A costly plan (a plant's life, a colony's history) is worked out once from the seed and its start, in a worker where it is long, and kept as a memo; a frame only reads it.
- **Read pixels back rarely.** `readPixels` waits for the GPU to finish; the kit does it only for the harness's readings (`probe`, `pixelhash`, `continuity`).
- **Ask for little.** The kit's context has no alpha, no antialiasing, no stencil, a depth buffer only when asked, no preserved drawing buffer, and asks for the low-power GPU. Antialias in the shader where it matters, or let the upscale soften edges.
- **Keep shaders quick to compile.** Direct3D (Windows' WebGL) inlines every function call and unrolls loops with constant bounds: a scene's distance function called many times (march, normals, occlusion), or nested constant loops, can take tens of seconds to compile and time out the GPU process, as some installed pages found. Call a big function once, take normals from the part that was hit, bound loops by uniforms (the starter's `fbm` loops to `uOctaves`), and read heavy noise from a small texture the page makes itself.
- **Keep time precise.** Give shaders phases (`loop`, `phase`) or small differences, never the time itself. A phase multiplied by a fraction steps at its wrap: use `phase(period / k)` instead. Count cycles with `lap`, which steps as its loop wraps.
- **Hash with integers** (the kit's `glsl.noise`), so a picture is the same however its shader is compiled.
- **No GPU, no animation.** Where WebGL is drawn in software the kit shows the still picture, which costs nothing, unless **Animate without a GPU** is on. Make the still picture (`still`) look like the page.

The harness's cost step reads Termpaper's CPU with each of the costliest pages drawing (under 60% of a core on Windows, at the default quality); with a light page, such as the starter or the gradient, it is far less.

## Quality

The quality is Termpaper's, not the page's: 0 to 1, 0.5 until set, saved per page address in Page settings (a pane's own over its window's), and told to the page as it runs (the kit remakes its target at once).

- **What it scales.** The render target against the window's device pixels: at 1 one to one, at 0.5 half each way (a quarter of the pixels), at 0 a twentieth each way (the kit's floor is 0.05). The browser scales the target up to the window. A page on a fixed grid (`lines` with `pixelated`) keeps its grid.
- **The tier.** The kit also turns it into a tier of work, 0 to 3 (under 30%, to 55%, to 80%, above): the default 0.5 is tier 1.
- **The default.** A page cannot choose its own default quality: most users never change it, so make the page look right at 0.5, tier 1. Soft, low-frequency pictures (gradients, glows, fog, bokeh) look the same at half resolution; fine lines and text-like detail do not, so draw those thicker or keep them out.
- **How to degrade.** By the tier, in how finely things are drawn: fewer march steps, noise octaves, depth-of-field and bokeh samples, smaller shadow maps, no multisampling. Choose what the eye misses least at the window's size.
- **What it must never change.** The layout, and what the page shows: a tier changes how finely things are drawn, never which things exist or where they are. Lay the scene out in its own units (the height 0 to 1), never in pixels, and take the things a page has (birds, fish, cars, buildings) from the seed and the time, not the tier. The harness's screen-plans step checks that each page's plan of its movers is the same at 50% and at 100%. A page's picture at one quality is the same for the same seed and moment in every window.

## Before you ship a page

- It is one file: no `src` or `href`, no `http://` or `https://`, no `fetch`, `XMLHttpRequest`, `WebSocket`, `localStorage` or `import()`.
- It has a `<title>`, a `<meta name="description">` saying what it shows and what each range does, a background color in its `<style>`, and a `still` picture like it.
- Its manifest has Sound strength (`sound`) and every setting is `live`.
- It carries the current kit (`node scripts/backgrounds/sync-kit.mjs`), and makes one WebGL2 context (the kit's).
- Its frame rate cap is 30 or less, as low as its look allows.
- No `Math.random`, `Date.now()`, `performance.now()`, `new Date()` or frame counting of its own; shaders get phases, not `uTime`.
- Everything it scatters or picks comes from the seed; two seeds look clearly different, and one seed the same each visit.
- It looks right at quality 0.5, and at 0 and 1; its layout does not move between them.
- With `probe=1`, `termpaperInfo().probe.reacts` is true for all four ranges, and `probe.settles` is true.
- It looks finished with Sound strength 0.
- `termpaperInfo().held.ok` stays true while it runs.
- It draws nothing while its window is minimized.
- To install it with Termpaper: add it to `backgrounds/ship.json`, a row to the usage doc's table of installed pages and its sound table, and a `page-<name>` step to `harness/checks/gpu-backgrounds.json`.
