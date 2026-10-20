# Sub-project D backlog (from B2)

Items the B2 reviews deferred to the cleanup sub-project, each judged not worth fixing inside B2 (rare, needs a design decision, or churn in vendored code). Recorded 2026-10-19 when `canvas-pages` merged into `rfc-consolidation`.

## Needs a decision
- **`be` has no `v`.** Two canvases holding the same name and hash, both refused, are both given up on the second refusal (Python and C). Protocol-level: add `v` to `be`, or accept.
- **Pre-load page queue is unbounded** (`src/canvas/page.ts`): a program flooding `x` before a page loads grows it. Needs a drop policy that never drops `_blob`.
- **`pressed` is cleared only by `pointerdown`** (`src/canvas/input.ts`): after a press on a page, a keyboard-invoked context menu or synthesized click is swallowed until the next press. Decide what ends it.
- **`focusReleased` is gated on `focused`** (`src/canvas/input.ts`): if focus state is cleared while the frame keeps the keyboard, Escape in the page stops returning it.
- **`WindowAudio.start()` rejecting** leaves "Mute Window Audio" disabled for the page's life; an open menu doesn't refresh when `start()` settles. Needs a retry design.
- **Possible ~8 fps throttle while a page's 🔊 icon is armed** in an unmuted window (unmeasured; only until the user clicks). If confirmed, call `wakeLayer` after arming (`src/canvas/page.ts`).

## Behaviour to revisit
- Audio detection: the autoplay scan runs once at load (misses later and shadow-DOM media; media started from native controls isn't seen); unlocking replays every blocked `play()` at once; the `blocked` throttle is global (ignores intervening state changes); `sounding` doesn't recheck `muted` or forget media removed mid-play.
- Input capture geometry is taken at press time; a zoom or resize mid-drag maps later moves through stale geometry.
- A timed-out self-test scene's pane isn't disposed by `runScenes`.
- `CanvasHandler.owners` is never pruned (predates B2).
- The C client detects file changes by size and whole-second mtime (Python uses nanoseconds); a same-size rewrite within a second is caught only by the `be` path.
- The C client: a `blob-error` listener that adds a blob while one is being given up can make the loop skip an entry.

## Code quality
- `BlobCache.put` copies and filters the entry map on every put (O(n)).
- `Terminal.cellAt` returns NaN fields for NaN input (unreachable from pointer events).
- `click` and `press_escape` (real-input self-test commands) live in `src-tauri/src/audio.rs`; a `self_test_input` module would read better.
- The Rust browser-arguments check in `audio.rs` tests is literal text only.
- Tests: no shadow-DOM audio test; the trusted-click audio tests use jsdom internals; no break run for the real-Escape check.
- Test output noise: jsdom "getContext not implemented" traces from `@xterm/addon-serialize` (pre-existing).

## From B3
- **A wedged content frame keeps its renderer looping** after the frame is destroyed, and later pages placed in that process can hang until restart (pre-existing; needs a process-level fix: WebView2 process info, or terminating a frame-only renderer).
- **Tear-off and the storage quota**: stills travel as PNG data URLs through localStorage; the tab keeps its content but the stills become empty boxes past the quota. The tear-off mechanism should carry them another way.
- **Capture**: a never-called snapshot callback holds the window's capture lock for its life (add a log line); a frame that fits its pane while the pane exceeds the window stays paused; a hung `capture_region` delays later batches by 2 s each; a window made without `withBrowserArgs` breaks DevTools on every window (guard or test).
- **Collapse and lifetimes**: `eraseBound` leaves an already-blank wrapped row alone; `_rows_owed` can go stale; `content(i)` sent during a replay can be overwritten by the replay's older copy; an `l=r` canvas's texture ids stay live after `cx` (release them in `vanished()`); old sessions saved with bare `bash.exe` show a duplicate picker entry.
- **Page render and stills**: `sizeOf` width 0 if the cell metrics are null before the first render; video box from integer sizes (fractional resample); `object-position` `calc()` reads as centred; no GPU coverage for upscaled video.
- **Platform gating**: `pty.rs` Windows-only tests are not gated (still true: on Linux `powershell_gets_an_encoded_prompt_wrapper` fails; the `shell.rs` tests pass and are gated); unused-code warnings off Windows.
- **Tests**: jsdom `getContext` stderr noise; no test for the `attach.ts` vacated-to-mark wiring or for split-view's freeze closure forwarding the setting; the mid-capture visibility poll is timing-based (can fail falsely, never pass falsely); the C client's `test_real_stop` may kill a reused pid when already failing.
- **Notes**: use an absolute `CARGO_TARGET_DIR`; a relative one resolves against the crate (`src-tauri/`), not the repo root, and made `src-tauri/src-tauri/`. The Linux and macOS app paths have not run live (the Linux check script has, in WSL).

## Release blockers carried
- Build and run `clients/c/tests/build.sh` on a POSIX host, and the C header under MSVC (only MinGW was compiled).
- Replace the vendored xterm.js with a real fork (vendor/xterm/PATCHES.md lists every patch).
- Replace the 16x16 placeholder `src-tauri/icons/icon.png` (made from `icon.ico` so the crate compiles on macOS).
- macOS capture uses private WebKit selectors (`macos-private-api`): the Mac App Store is excluded.
