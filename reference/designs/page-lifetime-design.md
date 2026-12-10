# Sub-project B3: Page lifetime: freeze or disappear

Design, 2026-10-19. Branch `page-lifetime`, cut from and merging into `rfc-consolidation`.

## Goal

No page stays live once its program is suspended or has ended. Each page (a canvas page or line feed content) says what happens to it then:
- **freeze** (the default): it stops and stays in the buffer as a still picture;
- **disappear**: Termpaper removes every sign of it, and at the next prompt deletes the blank rows it left, so the prompt moves up.

After Ctrl+Z, `fg` draws the program's pages again at the cursor, never over the old position.

| | Sub-project | Depends on |
|---|---|---|
| A | Protocol core and line feed mode | done |
| B1 | Canvas address mode core | done |
| B2 | Canvas pages: blobs, input and drawHTML | done |
| **B3** | **Page lifetime: freeze or disappear** (this document) | B2 |
| C | Canvas examples | B3 |
| D | Cleanup (`reference/designs/sub-project-d-backlog.md`) | C |

### Decisions

Made with the user while brainstorming:
- Two lifetimes only, freeze and disappear. Nothing is live after its program ends or is suspended, including line feed content (which RFC 8's `lt=inf` kept live until now).
- The key is `l=f|r` on `cv` and `c`, default `f`. It replaces `lt`.
- Disappear removes the page at once; its blank rows are deleted when the shell next reports a prompt.
- Ctrl+Z follows the lifetime. On `fg` the program draws again at the cursor (no reattaching, no returning to the old position). A disappear page therefore vanishes on Ctrl+Z and comes back under the new prompt on `fg`.
- Frozen line feed content keeps its own transparency.
- Two capture methods, chosen by a global setting: **page render** (the default on every platform) and **screen capture**. Each falls back to the other.

Rulings made while writing this spec (open to the user's review):
- **No new suspend message.** On SIGTSTP the client sends `sc;…;x` (ending its scope formally) before it stops, and opens a new scope on SIGCONT. That needs no protocol change; the RFC 6.6 lapse still covers Windows, where there is no SIGTSTP.
- **Output-only scopes end at the next prompt.** An output-only program cannot be seen to end (RFC 9.8 keeps its canvases live until it redraws or exits formally). A prompt mark means the foreground program is done, so it ends every output-only scope opened in the pane since the previous prompt mark, and their pages freeze or disappear. In a shell without prompt marks, today's rules still apply.

### Success criteria

1. Killing, exiting or suspending any example leaves nothing animating or playing.
2. A freeze page leaves a still picture; frozen line feed content keeps its transparency and matches the live look closely (spike: at most 0.7% of pixels differ by more than 24 in any channel).
3. A disappear page leaves no trace once the next prompt appears, in shells that send prompt marks (subject to 3.4).
4. After Ctrl+Z and `fg`, the program's pages come back below the new prompt, and nothing is drawn over the old picture.
5. Freezing never blinks or stalls the terminal with the default method (spike: 2–86 ms, at most 1 dropped frame).
6. The RFC describes all of it, and every automated suite and GPU self-test scene passes.

### Out of scope

- Reattaching a lapsed scope's pages to a resumed program.
- Freezing to anything but a still (for example a paused but scrollable page).
- A live Tauri build on Linux or macOS. Their capture paths get check scripts (6.3), not a full app.

## 1. Protocol changes

### 1.1 `l`: lifetime, on `cv` and `c`

```
E]1338;cv;k=<scope>;v=<id>[;w=<px>;h=<px>][;l=<f|r>][;z][;p]:<base64 html> ST
E]1338;c;k=<scope>;i=<content>;h=<rows>[;l=<f|r>][;z][;p]:<base64 html> ST
```

| Key | Req | Value | Meaning |
|---|---|---|---|
| `l` | no | `f` or `r` | What happens when the item ends. `f`: it freezes to a still. `r`: it is removed. Default `f`; any other value is `f` |

- `lt` is removed from RFC 8. A `c` that carries it is read as if it had none.
- For `cv`, `l` is taken from the message that defines the canvas id; a later `cv` for the same id (replacing the page) may change it.

### 1.2 When an item ends

An item ends when any of these happens, and then follows its `l`:
- its scope ends: `sc;…;x`, the same key opening a scope again, a lapse (6.6), the pane's process exiting, or (new) a prompt mark ending an output-only scope (1.3);
- its channel ends (`e`, either side);
- for a canvas: `cx`, or a terminal limit (RFC 9.8);
- for content: it is replaced (`c` with the same `i`).

Removal for other reasons is unchanged: erased rows, an anchor leaving the scrollback, or the user dismissing it remove the item without a still, whatever its `l`.

### 1.3 Output-only scopes end at a prompt

A prompt mark (OSC 133;A, OSC 9;9 or OSC 7, as Termpaper already recognizes) ends every output-only scope opened in the pane since the previous prompt mark. Handshake scopes are not affected: they end by their own rules.

### 1.4 Suspending (client behavior, no wire change)

On SIGTSTP a client ends its scope with `sc;…;x` before stopping, then on SIGCONT opens a new one and rebuilds. On Windows, or for a client without the handler, the lapse (RFC 6.6) ends the scope instead, within about 6 seconds.

### 1.5 RFC edits

- **8:** replace `lt` with `l`; "Removing content" loses the `lt=con` bullet; add "Ending content": an ended content item freezes (a still at its rows, the frame destroyed) or is removed, by `l`.
- **9.8:** freezing takes `l` into account: `l=r` removes the canvas instead (its bound cells are erased). The output-only paragraph gains the prompt-mark rule (1.3).
- **6.6:** a note that a suspending client may end its scope itself (1.4).
- **New 8.x "Collapsing rows":** a terminal MAY delete the blank rows that removed items leave, at the next prompt mark, under the rules in 3.
- **Appendix B:** Termpaper's capture setting and its limits.

## 2. Freezing

### 2.1 Canvases

Unchanged: a frozen canvas shows its last frame (RFC 9.8). With `l=r` the canvas is removed and every cell bound to it is erased to blank, which marks those rows for collapse (3).

### 2.2 Line feed content

When content with `l=f` ends:
1. Termpaper captures a still by the method the setting picks (2.3).
2. It replaces the live frame with an `<img>` of the still, at the same rows and size, then destroys the frame.
3. Until the still is ready the frame stays in place, but nothing more is sent to or from it (its scope has ended).

With `l=r` the frame is removed at once, its rows are erased, and they are marked for collapse (3).

### 2.3 Capture methods

**Page render** (default on every platform). The host asks the frame's runtime to render itself:
- The runtime serializes its document to an SVG `foreignObject` image (the technique `drawHTML` uses), with computed styles of animated elements inlined, each canvas copied in as an image, each `<video>` as its current frame, and form values kept.
- It rasterizes that into a bitmap with alpha and posts it to the host as an `ImageBitmap`.
- To keep idle WebGL canvases, the runtime makes every WebGL context it creates keep its drawing buffer (`preserveDrawingBuffer: true`).
- Known limits: external or cross-origin images and fonts (mostly blocked by the content policy already), shadow DOM, nested frames, inner scroll positions, `:hover`/`:focus` state.

**Screen capture.** Rust captures the frame from the webview with alpha:
- **Windows (WebView2):** DevTools `Emulation.setDefaultBackgroundColorOverride{a:0}` + `Page.captureScreenshot{clip, fromSurface:true}`, clipped to the frame, with the terminal hidden behind it during the call. A frame that is off screen (Termpaper hides scrolled-out frames and inactive tabs with `display:none`) cannot be captured, so it is paused instead (2.4) and captured when it next comes into view. All items ending at once share one capture.
- **macOS (WKWebView):** in one run-loop turn, hide the terminal, `takeSnapshot` (with the private `_usesTransparentBackground`, and `_usesContentsRect` for frames below the viewport, both through `respondsToSelector`), restore. No visible blink. A scrolled-out frame is laid out without being displayed for the snapshot.
- **Linux (WebKitGTK):** `webkit_web_view_get_snapshot` with `TRANSPARENT_BACKGROUND` (`FULL_DOCUMENT` for frames below the viewport), hiding the terminal the same way.

Spike results behind these choices: `reference/designs/page-lifetime-spikes.md` (summarized in 7).

### 2.4 The Windows pause (screen capture only)

For a frame that must freeze while off screen, Termpaper pauses it through DevTools until it can be captured:
1. Map the iframe to its frame id (`DOM.getDocument` → `DOM.querySelector` → `DOM.describeNode`).
2. Find its session: the out-of-process target with that id (`Target.setAutoAttach{flatten:true}`), else the top session with the frame's default execution context.
3. `Runtime.queryObjects` for `HTMLMediaElement.prototype` (pause each instance) and `BaseAudioContext.prototype` (close each).
4. In the frame: add a style that pauses all animations and disables transitions, pause `document.getAnimations()`, and clear every pending timeout and animation frame.
5. Release the object group. When the frame is next shown, capture it and destroy it.

Termpaper sets `--enable-features=IsolateSandboxedIframes` explicitly, so frames run out of process on every launch and the pause cannot stall the terminal.

### 2.5 Fallbacks and limits

- Page render falls back to screen capture when the frame's runtime does not answer within 2 s.
- Screen capture falls back to page render when it fails, times out (2 s; a hidden WebView2 controller never answers), or the platform lacks it (a macOS without the private selectors).
- If both fail, the content becomes an empty box of its size. It never stays live.
- Each item freezes on its own, in parallel; none waits on another.
- A still costs width × height × 4 bytes and is released with its rows (scrollback, pane close). There is no other cap.

### 2.6 The setting

"Frozen Content Capture" (`frozenContentCapture`), in the panel's content group: **Page render** (default) or **Screen capture**. It applies to line feed content only.

## 3. Collapsing rows

### 3.1 Marking

When an item is removed under `l=r`, the rows it covered are marked: the content's `h` rows, or each row that had a cell bound to the canvas. Marks are xterm markers, so they follow scrolling, reflow and resizes.

### 3.2 Collapsing

At the next prompt mark in the pane, Termpaper deletes each marked row that:
- is entirely blank (no character other than a space, default attributes) and is not a wrapped continuation;
- lies above the cursor's row.

Everything below moves up. Rows written to since they were marked are kept, and their marks dropped.

### 3.3 When nothing collapses

- On the alternate screen.
- In a shell without prompt marks: marks expire after 60 s.
- Marks also expire after the first prompt mark, whether or not their rows were deleted.

### 3.4 ConPTY

ConPTY keeps its own copy of the screen, and PSReadLine tracks absolute cursor positions. A spike (5, step 1) decides whether deleting rows keeps them in step. If it does not, collapse is off for panes whose shell runs directly on ConPTY (PowerShell, cmd, Git Bash) and stays on where the line editor runs on the far side (WSL, SSH), if the spike shows that holds. The removed page still vanishes; only its blank rows remain.

### 3.5 The xterm patch

A new vendored xterm patch adds `Terminal.deleteLines(start, count)` for the main buffer: rows anywhere above the cursor, with the cursor, markers, scrollback and wrapped-line flags adjusted. It gets a row in `vendor/xterm/PATCHES.md`.

## 4. Terminal parts and data flow

- `src/protocol/scopes.ts`, `src/protocol/pane-protocol.ts`: parse `l`; drop `lt`; end output-only scopes at a prompt mark.
- `src/protocol/handlers/line-feed.ts`: on an item's end, freeze (2.2) or remove and mark (3.1).
- `src/protocol/handlers/canvas.ts`, `src/canvas/host.ts`: `l=r` removes the canvas, erases its cells and marks rows.
- `src/freeze/`: `freezeContent(frame, size, method, capturers?): Promise<Still | null>` in `index.ts`, with `still.ts`, `page-render.ts`, `screen-capture.ts` and `policy.ts` (setting, fallback order, timeouts, empty box).
- `src/protocol/page-runtime.ts`: the self-render routine; `preserveDrawingBuffer` for WebGL.
- `src/collapse.ts`: marks, the prompt-mark hook (`src/cwd.ts` and `src/titles.ts` see the marks today), the deletion rules.
- `src/settings.ts`, `src/settings-panel.ts`: the setting.
- `src-tauri/src/capture.rs`: the three platform captures and the Windows pause; the explicit `IsolateSandboxedIframes` flag.

Data flow when a handshake program exits:
1. The scope ends (`sc;…;x`, a lapse, or the process exiting).
2. Each content item: `l=f` → still, `<img>`, frame destroyed; `l=r` → removed, rows erased and marked.
3. Each canvas: `l=f` → frozen to its last frame; `l=r` → removed, cells erased, rows marked.
4. The shell's next prompt mark collapses the marked rows still blank.

## 5. Clients

- **Python and C:** `l` on canvas and content creation (Python: `lifetime="r"`/`"f"` arguments; C: a field in the options struct); `lt` removed.
- **Python:** the SIGTSTP handler (already safe against splitting a frame) ends the scope with `sc;…;x`; SIGCONT reopens and rebuilds. The redraw-on-rebuild helper draws at the cursor after a resume instead of moving up.
- **C:** the same, where the C client handles job control (POSIX).
- **Examples:** a disappear demo (a transient progress page that vanishes at exit), and the checklist steps in 6.4.

## 6. Testing

### 6.1 Order of work

1. **ConPTY collapse spike** (throwaway): delete blank rows after a prompt in PowerShell with PSReadLine, cmd, WSL bash and an SSH session; then type, recall history, edit across a wrap, resize, clear; check nothing draws in the wrong place. Its result settles 3.4 before the plan's collapse tasks.
2. Protocol and clients; freezing; collapse; examples and docs.

### 6.2 Automated, every run

- vitest and pytest, test-first: `l` parsing and `lt` removal; the end fan-out per lifetime; output-only scopes ending at a prompt; the freeze policy (setting, fallback order, timeouts, empty box); collapse bookkeeping (blank only, above the cursor, rows written since, markers after reflow, expiry, alternate screen); the clients' `l`, the SIGTSTP `sc;…;x` and SIGCONT reopen, the redraw at the cursor after a resume.
- The xterm patch: deleting rows mid-buffer with the cursor, markers, scrollback and wrapped lines.

### 6.3 GPU self-test and platform checks

- Scenes with fixed names: page render of small and heavy content (with idle WebGL); Windows screen capture on screen and off screen through the pause; fallback when the frame's script is wedged; a disappearing canvas and content item; collapse at a prompt. Each compares the still with the live frame within the spike's tolerance.
- Check scripts for macOS (over SSH to the user's Mac) and Linux (WSL) that run the capture paths and report alpha and timings.

### 6.4 Live checklist (release build, by hand)

- Ctrl+Z then `fg` with `blob_image.py`, `video.py` and the disappear demo, in bash and PowerShell: freeze pages stay as stills and the redraw lands below; disappear pages vanish and come back below.
- Kill each script: nothing keeps playing; freeze leaves a still; disappear leaves no trace after the next prompt.
- Switch "Frozen Content Capture" to Screen capture and compare stills.

## 7. Spike evidence

All on this machine (WebView2 155, 57 Hz), the user's Mac (macOS 26.2, arm64) and WSL (Ubuntu 22.04, WebKitGTK 2.42).
- **Windows screen capture:** exact alpha; 95–216 ms of terminal hidden per capture (6–11 frames), one shared capture for 5 items 95–170 ms; off screen impossible without the pause.
- **Windows page render:** 2–86 ms, no blink, at most 1 dropped frame, no long tasks; at most 0.7% of pixels differ; idle WebGL transparent without `preserveDrawingBuffer`.
- **Windows pause:** stops rAF, timers, CSS animations, video, `<audio>`, Web Audio; 33–101 ms; message and event listeners keep working, so the frame is destroyed as soon as it is captured.
- **macOS:** queued hide, snapshot, restore: 2–9 ms, no visible blink, exact alpha, every content kind including WebGL and video; needs two private selectors.
- **Linux:** exact alpha, 1–7 ms, below-viewport capture works; hide and restore about 25 ms.

## 8. Risks

- **ConPTY collapse** may not be possible for native Windows shells (3.4).
- **Page render fidelity** varies with content; the setting offers screen capture.
- **Private macOS selectors** can change between releases and may concern App Store review; the fallback is page render.
- **Ending output-only scopes at a prompt** changes behavior for programs that print a page and expect it to stay interactive after they exit; they now freeze.
