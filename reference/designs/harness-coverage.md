# Harness coverage

The owner's request: harness passes for every feature no check covers yet, starting from the
feature-flag candidates (feature-flags.md "Recommendations"), run on all four platforms, so their results can
stand as stability evidence when the owner picks which features to gate as experimental.

Status: the owner has since decided that no MVP feature is gated (feature-flags.md, "Decision (2026-12-08)"); the flag ids below name the candidates only, and no flag ships.

"Covered" below means a harness check (harness/checks/*.json) drives the feature in the real app and checks what
it does. The app's self-test scenes (src/app-test/scenes, scripts/self-test.ps1) and the unit tests (tests/,
cargo test) are named where they are the only coverage, but they are not harness passes: the self-test runs on
Windows alone, and unit tests do not run the app.

## The feature-flag candidates

| Feature (flag id) | Existing check / steps (a = auto, m = manual) | Gap | Steps added |
|---|---|---|---|
| `tn` tinted content (`tintedContent`) | None. line-feed-placement places `nf` and masks, never `tn`; the canvas self-test draws no `tn` | Everything: the tint drawn, the snapshot loop, the frame hidden, the freeze | line-feed-placement `tint` (a): a `tn` page in reserved rows (assets/tint_collapse.py): its cells drawn as its tint, the glyphs hidden, its frame transparent, snapshots taken again as its document changes (more than four in 3 s), frozen at the end with its tint gone. `tint-look` (m): examples/tinted.py by eye |
| macOS Open With and URL handlers (`openWith`) | None (open_with.rs's unit tests only) | The handler RunEvent::Opened calls, end to end; the system's side | New check `open-with` (macOS): an executable script by its path, a plain one by /bin/sh, both in the home folder; `x-man-page://1/ls`; `ssh://127.0.0.1:1` (-p and `--`); a host taken for an option, a manual page with a `;`, and an http URL refused, no window. Through a new harness method, `app.opened`, which hands URLs to the same handler (the harness build is no .app, so the system cannot open anything with it). `by-hand-finder` (m, release): Finder's Open With and `open -a` with an installed app |
| Screen-space backgrounds (`screenSpace`) | screen-space: 8 a (image and page in screen space, moved, dragged, two windows, minimize), 2 m; pane-overrides `torn-off-screen` (a); gpu-backgrounds `seeds`, `screen-plans` (a) | Covered | None |
| Background sound (`backgroundSound`) | gpu-backgrounds: `sound-off`, `sound-on`, `sound-shared`, `sound-hidden`, `noise`, `sound-gain`, `system-sound`, `system-sound-heard` (a), `by-hand-sound`, `by-hand-mac-permission` (m). All through settings.set | The Settings row itself: off by default, shown for a webpage alone, ticked and unticked by its control; an image background with the setting on captures nothing | background-page `sound-row` (a), with the made-up sound (no permission is asked) |
| Pane drag (`paneDrag`) | pane-drag: 9 a (within a tab, tab into pane, to the strip, to another tab, to a new window, across windows, the window left empty), 1 m (`real-drag`); tab-rejoin | Covered | None |
| Content under the text (`contentUnderText`) | line-feed-placement `placed`, `resize`, `ended` (a: under or over, reserved rows, masks, `nf`, transparent background, stills), `look` (m); the canvas self-test's content scenes (pixels); focus (the shield's first-focus and modal input) | Covered | None |
| Webpage backgrounds (`webpageBackgrounds`) | background-page (20 a, 3 m), gpu-backgrounds (58 a, 5 m), bg-arrows, software-webgl, pane-overrides, update-restore | Covered | (`sound-row` above) |
| Frozen Content Capture: Screen capture (`screenCaptureFreeze`) | None: every freeze in a check was Page render, the default; tests/freeze unit tests the policy | The Settings choice, and screen capture making the stills on each platform | line-feed-placement `screen-capture` (a): Screen capture chosen in Settings, the probe's three items frozen each by a screen capture (none falling back), each still a picture. pane.placement now says how many freezes each method made (`freezes`, from src/freeze/index.ts `freezesMade`) and how much of each still is drawn (`stills`) |
| Row collapse (`rowCollapse`) | None: tests/collapse unit tests only | Collapse at the shell's next prompt mark on each platform, PowerShell's rows kept, the shell in step after | line-feed-placement `collapse` (a): an l=r item's three rows deleted at the prompt on Linux and macOS, kept under PowerShell on Windows; a command typed after runs on the line under it |
| Administrator mode | None | Needs an elevated start, which shows UAC's prompt (takes the desktop) | None: listed below |
| Allow Page Content | page-content (5 a, 1 m) | Covered | None |
| Canvas mode | The canvas self-test suite (scripts/self-test.ps1 -Suite canvas), focus `canvas` | Covered by the self-test, Windows only | None |
| Alternate scroll | pane-gear `wheel-arrows` (a) | Covered | None |
| Audio (unlock, Mute Window Audio, mute at start) | pane-gear `items` lists Mute Window Audio | What muting does to a page's sound | None: listed below |
| `termpaper -e`, `--`, `--silent` | The `spawn` self-test scene (`-W` on Windows); unit tests | No check runs the CLI | None: listed below |

## Other features: the survey

Every Settings row, the pane menu, the Mac's menus, the protocol's commands and the CLI were looked for in the
check lists. What a check already reaches:

| Feature | Check(s) |
|---|---|
| Background image, opacity, the arrows | bg-arrows, restore `background-bottom`, pane-overrides |
| Webpage, network access, page settings, Animate without a GPU | background-page, gpu-backgrounds, software-webgl |
| Color overrides (saturation and the rest) | colors |
| Cursor styles, tab sizes, View tab on hover, Settings' search and contents | ui-design |
| Allow Page Content | page-content |
| Key bindings, Settings and Pane Settings from the keyboard | keyboard, keys, font-keys, shift-enter |
| Window frame, Mica, Hide bar when maximized | restore `frame-system`, maximize-buttons, full-screen |
| Copy, paste, OSC 52, multi-line paste warning, Shift+right-click to the program | copy-paste, paste |
| Remember previous commands | command-history |
| Shells file, default shell, launch window, window sets, Restore Last State | shells-file, restore |
| Mini split rows, pane edge handles, activity glyph and change time | restore |
| Links (Ctrl+click, OSC 8, file links) | links |
| Pane menu, gear, Pane Settings | pane-gear, pane-overrides |
| Tab tear-off and rejoin | tab-rejoin, pane-drag |
| Page recycling, updates | recycle, recycle-busy, update-restore |
| Pages' focus (first focus, modal) | focus |
| System input path | os-input |

Settings rows no check reached, and what was added (new check `settings-effects`, all automatic):

| Row | Steps added |
|---|---|
| Terminal padding | `padding`: the slider moved, the terminal's padding follows |
| Show pane bar only on hover | `bar-on-hover`: the bar laid over the pane (taking no rows) and hidden with the mouse off it; back in the flow when unticked. `bar-on-hover-look` (m): shown under the real mouse |
| Equal pane sizes on split/close | `equal-panes`: off, a split pane is halved; on, three panes in a row a third each, two halves after a close (pane.layout's new `shares`) |
| Show tab activity | `tab-activity`: the glyphs hidden and back |

Rows still not reached by any check, left for later (each is small, and most have a self-test scene or unit
tests): Window opacity (by-hand-blend looks at it), Background color, Default text color, Font family, Pane bar
text size (the settings and split-wheel self-test scenes), Scroll bar (the scroll-bar scene), Window chrome color
(the chrome scene), Spawn behavior, Detailed log, Check for updates, Mute audio at window start, Focus mode's
minimum width and height.

## Harness changes

- `ui.query` takes `styles` (CSS property names): each element's computed values, under `style`.
- `pane.placement` adds `tints` (each tinted item's cells drawn as its tint, and its snapshots so far), `stills`
  (each still empty or not, and its share of drawn pixels) and `freezes` (the window's freezes by method).
- `pane.layout` takes `shares`: each split's shares of its room, in percent.
- `app.opened` (Rust, dev_harness.rs): URLs given to open_with.rs's handler, as macOS's RunEvent::Opened gives
  them; elsewhere only what each would run.

## Results

Automatic steps only (`-AutoOnly` / `--auto-only`), at 9928cfc0 (67e13e53 for the first runs; the checks' own
fixes between are named). Stamps are UTC; a run's folder is `harness-results/<platform>/<check>/<stamp>`, in this
worktree for Windows and WSL, in `~/termpaper-harness` on the Linux test machine and the Mac.

| Check | Windows | WSL | Linux test machine (KDE Wayland) | macOS (the Mac test machine) |
|---|---|---|---|---|
| line-feed-placement (7 auto) | 7/7 155829Z, 161913Z, 162231Z | 7/7 160828Z, 162113Z; 6/7 162432Z (`placed`, an existing step: the probe's placed line not yet printed) | 7/7 161000Z, 161624Z, 161743Z | 7/7 161003Z, 161627Z, 161745Z |
| settings-effects (5 auto) | 5/5 160605Z | 5/5 161016Z | 5/5 161226Z, 162303Z | 5/5 161423Z, 162306Z |
| background-page (20 or 21 auto) | 20/21 160300Z (`settings-page`, an existing step) | 20/20 161051Z | 20/20 161339Z | 20/20 161457Z |
| open-with (6 auto, macOS) | not on this platform | not on this platform | not on this platform | 6/6 161341Z, 162219Z |

Fixed in the checks on the way (harness side): the probes now end with markers of their own
(`probe-done-<mode>`), as a second run in the same pane matched the first one's `probe-done`; a frozen `tn`
item keeps showing its last tint (by design: its still is hidden under it), so `tint` expects that;
`background.sound`'s synthetic is `"music"`; man's window closes itself when `q` ends it. A move of the mouse
through the system's input path does not make the page's `:hover` on Windows (WebView2 hears the pointer
leave at once, the real pointer being elsewhere), so the bar shown under the mouse is the step by hand
`bar-on-hover-look`.

### Manual steps added

| Check | Step | What to look at |
|---|---|---|
| line-feed-placement | `tint-look` | examples/tinted.py: the shapes in each row's color, no # inside them |
| settings-effects | `bar-on-hover-look` | Show pane bar only on hover: the bar fades in over the pane under the real mouse, the text not moving |
| open-with | `by-hand-finder` (macOS, release only) | Finder's Open With lists Termpaper and runs the script; `open -a Termpaper x-man-page://ls` |

### Stability evidence for the candidates

| Candidate | What these runs saw |
|---|---|
| `tn` tint | `tint` passed in every run on all four platforms (10 runs): 8 to 28 snapshots taken in the first 4 s, the glyphs hidden, the frame transparent |
| Row collapse | `collapse` passed everywhere (10 runs): collapsed on WSL, the Linux test machine and the Mac, kept under PowerShell on Windows, the shell in step after |
| Screen capture freeze | `screen-capture` passed everywhere (10 runs): all three stills made by screen capture, none falling back, on every platform |
| Background sound | `sound-row` passed on all four (5 runs); gpu-backgrounds' history (regression index): Mac 6 of 8 runs pass `quality`, `page-settings` and the rate steps, the sound steps steady |
| Open With | 6/6 twice on the Mac through the handler; the system's side (Info.plist, Finder) is unrun until the release step |
| Pane drag, screen space, content under the text, webpage backgrounds | No steps added. From the regression index: pane-drag fails now and then on WSL (`across-windows` 7/8, `nothing` 8/9, `pane-to-new-window` 7/8, `pane-to-other-tab` 7/8, `window-left-empty` 5/8) and the Linux test machine (`across-windows` 5/6, `window-left-empty` 5/6), steady on Windows (4) and the Mac (3); line-feed-placement's own steps failed once each on the Mac (2 runs) and once here on WSL (`placed`); background-page's `settings-page` failed both runs on Windows here |

## Bugs

No product bug was found by the new steps. Open, for a later look:

- background-page `settings-page` (an existing step) failed both runs on Windows from this worktree: the address
  typed through the system (os.type took 18 s for 107 characters) and Enter did not clear the error under the
  field. It passes on WSL, the Linux test machine and the Mac.
- line-feed-placement `placed` (an existing step) once on WSL: the probe's `placed#1` line was not in the pane
  when read, 0.5 s after probe-ready.
- Not reached by any check (above): Administrator mode (needs UAC's prompt), what Mute Window Audio does to a
  page's sound, and the CLI (`-e`, `--`, `--silent`) outside the Windows self-test's `-W` scene.
