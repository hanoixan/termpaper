# Sub-project D backlog (from B2)

Items the B2 reviews deferred to the cleanup sub-project, each judged not worth fixing inside B2 (rare, needs a design decision, or churn in vendored code). Recorded 2026-10-19 when `canvas-pages` merged into `rfc-consolidation`.

## Needs a decision
- **`be` has no `v`.** Two canvases holding the same name and hash, both refused, are both given up on the second refusal (Python and C). Protocol-level: add `v` to `be`, or accept.
- **`pressed` is cleared only by `pointerdown`** (`src/canvas/input.ts`): after a press on a page, a keyboard-invoked context menu or synthesized click is swallowed until the next press. Decide what ends it.
- **`focusReleased` is gated on `focused`** (`src/canvas/input.ts`): if focus state is cleared while the frame keeps the keyboard, Escape in the page stops returning it.
- **`WindowAudio.start()` rejecting** leaves "Mute Window Audio" disabled for the page's life; an open menu doesn't refresh when `start()` settles. Needs a retry design.
- **Possible ~8 fps throttle while a page's 🔊 icon is armed** in an unmuted window (unmeasured; only until the user clicks). If confirmed, call `wakeLayer` after arming (`src/canvas/page.ts`).

## Decided
- **Narrowing a pane past long lines in one step** put the next command a row or two off from ConPTY (`windowShrinkThenType`). Decided: keep xterm's reflow and have ConPTY's own view win after a resize, accepting a repaint on each. Found while doing it: the bundled ConPTY (1.25) never repaints on a resize (no output for a change of either dimension, a one-row bounce, with or without `PSEUDOCONSOLE_RESIZE_QUIRK`), and it does rewrap its lines as xterm does. The row was off because the scene typed in the 50 ms between the pane's new size and the pty's (`RESIZE_DEBOUNCE_MS`): ConPTY echoed the command laid out for the old size, on rows xterm had already rewrapped. Fixed without a repaint: on Windows a pane holds its input until its new size has reached ConPTY (`INPUT_HOLD_MAX_MS`, 500 ms, at most). `windowShrinkThenType` runs by default. Left: output a running program prints in those 50 ms is still laid out for the old size (a full-screen program redraws at the new size; a shell's next output follows ConPTY's cursor, which it resyncs by asking the terminal after a resize).
- **Text the terminal hides still takes rows in ConPTY** (after `type` of a file holding `^A1338;` and 200 characters with no `^G`, the next command's echo can land a row off; `catUnterminated` notes it). Decided: accept it, with no redraw after a hidden message. Recorded as a known limit in the RFC, 2.6 ("Known limit on Windows"), which `catUnterminated`'s note points to.

- **Pre-load page queue** (`src/canvas/page.ts`), from "Needs a decision". Decided: nothing is dropped. Past 1024 messages or 16 MiB (`_blob` never counted) the pane's stream waits until the page loads, which holds its output acknowledgements; a page not loaded 10 s after its `cv` ends with `e` (RFC 3.8).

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
- The Rust browser-arguments check in `audio.rs` tests is literal text only.
- Tests: no shadow-DOM audio test; the trusted-click audio tests use jsdom internals.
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

## From C
- **Client signals and raw mode (C, Python)**: C's `termpaper_close` gives the signal handlers back before it restores the terminal (a tiny raw window); only `SA_RESTART` of the program's flags is carried over; a close inside `termpaper_run` reinstalls `on_fatal` (benign: it chains); the Windows console-control handler reads the saved mode unsynchronized; the SIGTTOU (background job) branch is untested. Python: a stale `_exit_previous` window (record the previous handler before installing, iterate a copy at give-back); the heartbeat may reapply raw mode during a long program signal handler; the exit handlers are never installed if the first reader starts off the main thread; on Windows a stopped (parked) reader's waiting read still takes the next key, so after `on_input(None)` or a refused handshake the program's first line loses its first character. (POSIX no longer does: the reader waits with `select`, looks at its stop flag again before it reads, and reads a terminal, or a pipe on Linux, through its own non-blocking descriptor. A pipe off Linux, or a terminal whose name cannot be opened, is still read through stdin's shared descriptor, where a program reading at the same moment can leave the reader's read waiting for the next byte.)
- **Python POSIX reader (after the C fix wave)**: one read takes everything available, so a paste that arrives with a key that makes the program call `on_input(None)` is swallowed (read one byte at a time in the text state, chunks only inside frames); a stale descriptor can be reused in one restart window (close it inside the locked stop branch, or keep it thread-local); `select` raises `ValueError` for descriptors at or above 1024 (use `select.poll`); with `errors="strict"` one invalid byte ends the reader thread, so no further replies are read (catch it and fall back to "replace"); `metadata()` starts a reader after `close()` (it is parked again afterwards).
- **A lone 0x01 swallows the next key** in both clients' readers (same behaviour; now reachable from every `on_input` program, so Ctrl+A then a key loses the key).
- **Kill paths restore termios only**: on SIGTERM, SIGHUP or SIGQUIT both clients give back the tty modes and die by the default action, with no `\x1b[0m`, no `terminal_modes` off string (mouse reporting stays on) and no `sc;…;x`. Not a regression; the terminal ends the scope when the process dies.
- **Scope key**: the fresh-key loop spins up to 1 s if the random source failed (POSIX `time()` fallback); the C test checks `tp->key`, not the `sc` message; the key carries only 10 random bits (widening it is a protocol change).
- **C blob stream and Ctrl+C**: C streams the whole file before stopping (Python stops mid-stream); needs a client-level interrupt check in `termpaper_blob_file`/`tp__blob_send` (pre-existing B2 code; the player exposes it only on a first send).
- **Examples, behaviour**: the pages pass keys on without their modifiers (`tiles.html`, `player.html`): while a page has the keyboard, Ctrl+Q quits and Ctrl+C does nothing until Escape (skip keys with `ctrlKey`/`altKey`/`metaKey`; add a README line "after a click, press Escape before Ctrl+C"). Small panes: rogue never makes the map smaller than 20x10 plus two status lines (under 21 columns the rows wrap; under 14 rows the in-place redraw stacks), and a viewer picture taller than the pane breaks the in-place redraw after a lapse (clamp, or state a minimum pane size). The narrow status line below 35 columns is by design.
- **Examples, C twins**: the metadata-wait Ctrl+C exits up to 2 s later than Python (same bytes); lone-surrogate file names cannot be opened on Windows; `CommandLineToArgvW` quoting differs slightly from Python's; the inbox caps at 256 items (unreachable in these loops); player width clamp checked late; `file_size` opens the file twice; `%.17g` of inf is invalid JSON (unreachable); `ex_json_number`/`ex_json_bool` on JSON `true` untested; comment the static `ex_item` and the connect/play Ctrl+C race.
- **Examples, small**: status width counted in code points (U+25B6 drawn 2 wide would wrap by one); banner's KEPT set includes a few unassigned Greek code points.
- **Tests**: the real-pages test expects unmapped `PAGE_` names; `Inbox.wait(timeout=0)` never checks the queue (no caller uses 0); the FONT regex hard-codes 570 digits; an un-stopped writer thread in one pipe-terminal test; two lines over 120 characters; the `short_waits` lambda substitutes 1.0 for any timeout; scenario `#` naming looks like a `\u` test but is not.
- **Self-test**: the main window is built after asset setup (no effect with embedded assets); skipped scenes report `passed: true` (marked `skipped`); the player's `drawn` check is weak (covered by "frames changed").

## From the security audit
- **Page attribution UI** (RFC 11.3 SHOULD): nothing on screen says which program or output a page came from, so a page from a `cat`'d file and one from the program the user started look alike. Attribute each line feed item and canvas page to its scope and the process that opened it (pane bar, a tooltip on the content's hover controls, or a frame on focus), and reveal it on demand. Needs a design: what to show for output-only scopes and for output with no reader (the PTY's foreground process at `sc` time is the best guess), and where it fits without covering content.

- **Which input target has the keyboard** (RFC 11.3 SHOULD): line feed content with the keyboard is outlined (`termpaper-iframe-focused`), but a canvas page with it shows nothing, and nothing marks pages apart from printed text. Show both (an outline on the focused canvas's cells; a way to reveal what is a page).

## From the sessions audit
- If `openCarriedTab` throws after a claimed payload parsed, nothing ends the claimed sessions (they run without a pane until the window closes).
- POSIX `kill_unwatched`: when the SIGHUP signal can't be sent (no pid), the child is never waited on and may stay a zombie.
- The window close after 3 renderer exits in 60 s has not been tried against real crashes (one crash and its reload are: the app suite's rendererCrash).
- Live check for the user: tear off panes that then exit 0 or 2. (The rest of this list is the app suite's now: tearOff3Pane, tabOntoWindow, tabOntoOverlap, tearOffDuringOutput, closeNonLastWindow, restoreMissingShell.)

## From the freezes audit
- Two Esc or cancel gates in quick succession run their steps concurrently, so Rust can get two cancel calls (harmless today).
- No test covers the log's poisoned-lock path.
- WebView2 never reported `document.hidden` while minimized, so the hidden-window early ack is covered only by unit tests.

## From the rendering and hostile-output audits
- Python on a Windows console: while a lone SOH is held (up to 100 ms), a key-down with no character (arrows, Home/End, PgUp/PgDn, Ins/Del, F1–F12) is consumed and lost where the console turns it into an escape sequence only at read time (classic conhost, win32-input-mode). Count those key codes as readable instead of draining them.
- "Nothing after the exit" holds only within the 2 s drain limit (pty.rs DRAIN_LIMIT); RFC 2.6 says held bytes are shown before the exit without that bound.
- `clients/python/tests/conpty.py` never calls `DeleteProcThreadAttributeList`, and leaks handles if its constructor fails partway.
- A pane on the DOM renderer shows canvas fallback text, not the canvas's last still. Focusing a waiting pane when more than 12 are visible evicts another visible pane to DOM. Canvas pages using WebGL themselves are not counted against the window's 12.
- Live checks for the user: sleep/resume and docking with panes and canvas pages open; a GPU reset or driver update; a title-bar minimize (the app suite minimizes without activation only); a 7 MB and an 8 MB file dragged from Explorer onto drop_demo (the app suite drops them at the renderer, as WebView2 does now that Tauri's drop handler is off; the real drag is untested).

## Release blockers carried
- Build and run `clients/c/tests/build.sh` on a POSIX host, and the C header under MSVC (only MinGW was compiled).
- Replace the vendored xterm.js with a real fork (vendor/xterm/PATCHES.md lists every patch).
- Replace the 16x16 placeholder `src-tauri/icons/icon.png` (made from `icon.ico` so the crate compiles on macOS).
- macOS capture uses private WebKit selectors (`macos-private-api`): the Mac App Store is excluded.

## From the app self-test (sub-project D harness)
- **Input already on its way when a pane resizes is echoed at the old width.** The hold starts at the pane's resize, so bytes already sent to Rust (in flight, or in its input backlog, e.g. the rest of a paste) can reach ConPTY before the new size and be echoed laid out for the old one, on rows xterm has rewrapped. During a continuous divider drag the hold re-arms every `INPUT_HOLD_MAX_MS`, so input typed mid-drag goes at the size ConPTY has then. Not fixed; rare.
- **Frames carry Tauri's IPC script.** On Windows wry adds every initialization script to every frame, so a program's page has `__TAURI_INTERNALS__`, the invoke key with it. Its calls go nowhere today (the frame's policy blocks the IPC protocol, and WebView2 delivers no message from a frame), as `frameCannotInvoke` checks; an app ACL manifest with local-only capabilities would refuse them in Rust as well.
- **Typing while another pane floods**: 150-345 ms a key at the median and 190-880 ms at worst over 15 runs (nothing running: under 10 ms); the scene fails over 1000 ms median or 2500 ms worst (a stall, not a busy moment). Whether 0.3 s a key while another pane floods is good enough is a question of its own.
- **What DevTools input cannot show**: it enters inside the renderer, past WebView2's own shortcut handling, so the app suite proves the engine's settings are off and that keys reach the terminal, but not that a real F5, Ctrl+F, Ctrl+P or Ctrl+wheel does nothing: one pass with a real keyboard. Keys sent to the window go to the frame Chromium counts as focused, which in an inactive window is not always the frame the app focused, so the scenes type into a page through the frame's own session.
- **No browser surface on macOS and Linux**: Tauri and wry expose none of WKWebView's or WebKitGTK's equivalents of the WebView2 settings (`src-tauri/src/engine.rs`). The app's documents prevent the engine's menu, shortcuts outside the terminal, autoscroll, history buttons and drags. Still to check by hand there: the engine's menu inside a page (the page runtime prevents it), Cmd+R / Cmd+F / Cmd+P / zoom keys and pinch, the link status bubble, autofill, error pages, the web inspector in release builds, swipe navigation.
- **DPI**: tear-off and cross-window drops ran at 100% scaling only (one 3840x2160 monitor at scale 1).

## From the resource-limits audit
- **Clients and `le`.** The Python and C clients ignore `le` (RFC 3.8), as they ignore any unknown reply, and it spends no `be` retry (`fixtures/1338/canvas.json` `blobs.le`, tested in both); neither surfaces it to the program (an event such as `limit`, naming the refused command and id), so a program does not know to send a refused blob again later. Their input-direction assemblers still give `bl` no timeout; the terminal never sends `bl`, so nothing differs on the wire.
- **Ranking cost.** Where each live page's lowest line is takes a scan of the whole buffer (`boundLines`); it is kept until the buffer changes (`PaneLivePages.cachePlaces`). A program that writes between every `cv` past its limit still pays one scan per `cv`, and past the window's total every pane with live pages is scanned. Bound it further (scan only the lines that changed, or rank by the age alone past some rate) if it shows.
- **Holds are pane-wide** (RFC 6.6). Time a pane's output is held postpones every handshake scope in the pane, so another program's `x` flood, or output-only content filling a slow page's queue, keeps a dead program's scope (its live pages, pinned blobs) alive while it lasts; on Windows nothing else ends it. And nothing caps the total time held: each `cv` whose page loads slowly can stall all of the pane's text, shell output included, for up to 10 s. Bounded by the other output; options are a cap on postponement (a scope with no `hb` handled for 10 × `LAPSE_MS` of wall time lapses even if held) or a pane-level cap on page-load holds.
- **A decompressed blob is inflated before its room is reserved.** `bl;z` reserves its compressed bytes while it arrives and its decoded bytes once gunzipped; between the two, one inflated blob (up to 256 MiB) per pane exists unreserved. The stream is held while each is checked, so there is never more than one.
- **A replacement page** (`cv` on a live id, RFC 9.2) has no load timeout, and what it holds before loading (the canvas's blobs) is not counted against the pre-load queue.
- **No app or canvas self-test scene** exercises the live-page order (pages scrolled off ending before pages on screen) or the `x` backpressure in the real app; both are unit-tested only.
- **Test flake (pre-existing):** `frame-focus.ts`'s focus-check interval can fire after `tests/segment-manager.test.ts` tears its environment down ("HTMLIFrameElement is not defined"), as an unhandled error about one run in four; every test still passes.

## From the UI layer audit (branch `ui-layer`)
- **`ViewLeaf` is still wide** (one disposables list replaced four fields). Next candidates: the placeholder's `failed` and `keptScrollback` as one optional field; the shell's `tabTitle`, `windowTitle` and `cwd` as one object (`titles.ts` already takes them so). Both touch tear-off, the tab manager and the test harness.
- **`createLeaf` is about 230 lines**, much of it comments and the startup order (focus tracking, the initial command timer, the startup writes); a `PaneBuilder` could take the rest if it keeps growing.
- **`SplitViewTree` still mixes `_x`/`__x` private names** (focused leaf and item setters); only `tab-manager.ts` was given one convention here.
- **`uiSnapshots` depends on the main window's size and the machine.** Baselines hold for one machine, scale and window size (`MAIN_BOUNDS`, 1100 x 720 logical) and the cmd.exe banner of its Windows build; a run elsewhere starts with a new baseline. The activity glyphs are pinned (they show a checksum of the output), and animations, transitions and the caret are off while it shoots.
- **Pane menu Copy with a selection of blank cells** copies nothing, where Ctrl+C copies an empty string and clears the selection (kept as it was; `clipboard.ts`).
