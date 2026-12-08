# Harness coverage

The owner's request (NEXT.md): harness passes for every feature no check covers yet, starting from the
feature-flag candidates (feature-flags.md "Recommendations"), run on all four platforms, so their results can
stand as stability evidence when the owner picks which features to gate as experimental.

"Covered" below means a harness check (harness/checks/*.json) drives the feature in the real app and checks what
it does. The app's self-test scenes (src/app-test/scenes, scripts/self-test.ps1) and the unit tests (tests/,
cargo test) are named where they are the only coverage, but they are not harness passes: the self-test runs on
Windows alone, and unit tests do not run the app.

## The feature-flag candidates

| Feature (flag id) | Existing check / steps (a = auto, m = manual) | Gap | Steps added |
|---|---|---|---|
| `tn` tinted content (`tintedContent`) | None. line-feed-placement places `nf` and masks, never `tn`; the canvas self-test draws no `tn` | Everything: the tint drawn, the snapshot loop, the frame hidden, the freeze | line-feed-placement `tint` (a): a `tn` page in reserved rows (assets/tint_collapse.py): its cells drawn as its tint, the glyphs hidden, its frame transparent, snapshots taken again as its document changes (more than four in 3 s), frozen at the end with its tint gone. `tint-look` (m): examples/tinted.py by eye |
| macOS Open With and URL handlers (`openWith`) | None (open_with.rs's unit tests only) | The handler RunEvent::Opened calls, end to end; the system's side | New check `open-with` (macOS): an executable script by its path, a plain one by /bin/sh, both in the home folder; `x-man-page://1/ls`; `ssh://127.0.0.1:1` (-p and `--`); a host taken for an option, a manual page with a `;`, and an http URL refused, no window. Through a new harness method, `app.opened`, which hands URLs to the same handler (the harness build is no .app, so the system cannot open anything with it). `by-hand-finder` (m, release): Finder's Open With and `open -a` with an installed app |
| Screen-space backgrounds (`screenSpace`) | screen-space: 8 a (image and page in screen space, moved, dragged, two windows, minimise), 2 m; pane-overrides `torn-off-screen` (a); gpu-backgrounds `seeds`, `screen-plans` (a) | Covered | None |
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
| Colour overrides (saturation and the rest) | colours |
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
| Show pane bar only on hover | `bar-on-hover`: the bar laid over the pane and hidden, shown with the mouse over the pane through the system's input path, hidden again off it |
| Equal pane sizes on split/close | `equal-panes`: off, a split pane is halved; on, three panes in a row a third each, two halves after a close (pane.layout's new `shares`) |
| Show tab activity | `tab-activity`: the glyphs hidden and back |

Rows still not reached by any check, left for later (each is small, and most have a self-test scene or unit
tests): Window opacity (by-hand-blend looks at it), Background colour, Default text colour, Font family, Pane bar
text size (the settings and split-wheel self-test scenes), Scroll bar (the scroll-bar scene), Window chrome colour
(the chrome scene), Spawn behaviour, Detailed log, Check for updates, Mute audio at window start, Focus mode's
minimum width and height.

## Harness changes

- `ui.query` takes `styles` (CSS property names): each element's computed values, under `style`.
- `pane.placement` adds `tints` (each tinted item's cells drawn as its tint, and its snapshots so far), `stills`
  (each still empty or not, and its share of drawn pixels) and `freezes` (the window's freezes by method).
- `pane.layout` takes `shares`: each split's shares of its room, in percent.
- `app.opened` (Rust, dev_harness.rs): URLs given to open_with.rs's handler, as macOS's RunEvent::Opened gives
  them; elsewhere only what each would run.

## Results

(Filled in from the runs: see the next section.)

## Bugs

(Filled in from the runs.)
