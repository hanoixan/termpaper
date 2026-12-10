# Sub-project B2: Canvas pages: blobs, input and drawHTML

Design, 2026-10-18. Branch `canvas-pages`, cut from and merging into `rfc-consolidation`.

## Goal

Finish RFC section 9 (`reference/designs/termpaper-rfc.md`) in Termpaper and its clients, on top of B1 (`reference/designs/canvas-core-design.md`):
- blobs (`bl`, 9.9), with a content-addressed cache so that rebuilds resend only what the terminal lacks;
- input to interactive textures (`in`, 9.11): pointer, wheel and keyboard;
- the rest of the canvas page interface (RFC 9.10, appendix B.3): blob access, `drawHTML`, frame errors, sound;
- Python and C helpers for all of it.

After B2, a terminal that answers `mq` supports the whole protocol (RFC 5.3), and sub-project C's examples (image viewer, roguelike tilemap, video player, custom-font banner) can be built.

| | Sub-project | Depends on |
|---|---|---|
| A | Protocol core and line feed mode | done |
| B1 | Canvas address mode core | done |
| **B2** | **Canvas pages: blobs, input and drawHTML** (this document) | B1 |
| C | Canvas examples | B2 |
| D | Cleanup | A, B, C |

### Decisions

| # | Decision | Rejected |
|---|---|---|
| E1 | **Blobs are cached by content hash.** Each `bl` carries a SHA-256 `h`; the terminal keeps blobs per pane, under a program-chosen cache token, across scopes; a rebuild sends references for what the terminal still holds | Resending every blob on every rebuild (RFC 9.9 as written) |
| E2 | **The cache is private to a token** (`bc`, random 128-bit, kept by the client for the life of its process) | A pane-wide cache any program can probe; keying by the scope key, which changes on every rebuild (RFC 6.2) |
| E3 | **Clients keep a file path or bytes** for each blob, and read or hash a file only when the terminal lacks it | Always keeping bytes; making programs resend in `on_rebuild` |
| E4 | **Pages receive a `Blob`, not a URL.** Images go through `createImageBitmap(blob)`; video through a `blob:` URL the page makes (both keep frames origin-clean, measured) | Handing pages a `blob:` URL (RFC 9.9 as written), which would invite drawing SVG from it, and SVG from a page-made `blob:` URL taints the canvas |
| E5 | **Input is delivered as real DOM events.** The terminal maps the pointer to a canvas pixel with B1's `Geometry` functions, and the page runtime dispatches `PointerEvent` and `WheelEvent` on the page's `window` | A `termpaper.on('pointer')` message API (adds nothing a page needs); moving the frame under the pointer (cannot express tiles, clamps, `fit` gaps or several textures per canvas) |
| E6 | **Keys reach a page through real focus** on its hidden frame. Escape, a freeze, or a press elsewhere returns focus to the terminal | Forwarding keys as synthetic events (no IME, much mapping code) |
| E7 | **Shift starts a text selection** over interactive cells | Alt (used for navigation), Ctrl (links) |
| E8 | **`drawHTML` draws through an SVG `<foreignObject>` image from a `data:` URL** built by the runtime. A static snapshot: no script; fonts and images inlined as `data:` URLs | Chromium's HTML-in-Canvas API (behind an experimental flag, cannot draw into an `OffscreenCanvas`, renamed once already); a JavaScript HTML renderer |
| E9 | **Every page, canvas or line feed, is silent until the user unlocks it** by clicking a 🔊 icon on that page, whose click lands in the page itself; windows can be muted, and start muted by default (section 4.4) | Leaving sound to the webview's default (measured: WebView2's default already refuses sandboxed frames, but Termpaper sets the policy explicitly so it does not depend on that); always silent; a script-level per-page mute (bypassable) |
| E10 | **Frame errors are reported** to the program as `frame-error`, not dropped silently | The B1 runtime's silent `catch` |

### Success criteria

1. **Commands.** `bl` with data and by reference, the `bc` key on `sc`, the `bh` key on `sr`, and the `be` reply behave as RFC 6.2, 6.3 and 9.9 say once amended (section 1).
2. **Rebuilds.** After a lapse, a hash mismatch or consent turning `y`, a program whose blobs the terminal still holds sends no blob data.
3. **Input.** Pointer, wheel and keyboard input on interactive cells reaches the right page at the right canvas pixel, for every scaling, justification and edge mode, with capture across cells, as RFC 9.11 says. Shift-drag selects text over interactive cells. Frozen canvases take no input.
4. **Pages.** `termpaper.blob(name)` gives the page the blob; `drawHTML` draws a static snapshot; a page plays video from a blob; frame errors reach the program.
5. **Sound.** No page makes sound until the user clicks its 🔊 icon; the icon appears, fades and hides as section 4.4 says; "Mute at window start" and "Mute Window Audio" work per window.
6. **Clients.** Python and C send blobs from a path or bytes, replay by reference, and answer `be`.
7. **Conformance.** RFC appendix B.1 lists none of the differences B2 was meant to remove (blobs, input, the page interface); `mq` is truthful. Rows that B1 recorded on purpose remain: prompt marks in shells Termpaper does not configure (9.4) and the `dr` size limit (9.5).
8. **Tests.** `npx tsc --noEmit -p .`, the vendored type check, `npm test`, `cargo test`, `pytest` and the C tests pass; the GPU self-test passes on this machine, including the new scenes.

### Out of scope

- Saving blobs across a session restore, or sharing a cache between panes.
- Touch and pen beyond what `PointerEvent` carries.
- Chromium's HTML-in-Canvas API. Revisit when it ships without a flag.
- Linux and macOS builds.

---

## 1. Protocol changes

These amend the RFC. Each is recorded in the RFC itself, not as a difference in appendix B.

### 1.1 The cache token: `bc` on `sc` (RFC 6.2)

```
E]1338;sc;k=<key>;h;bc=<token> ST
```

- `bc` is 22 Base64url characters (128 bits), chosen at random by the client once per process and reused across rebuilds.
- It is allowed only with `h`. On an output-only `sc` it is ignored.
- The token names the program's blob cache in this pane. Holding the token is what grants access to it; the terminal never lists one token's blobs to a scope opened with another.

### 1.2 What the terminal holds: `bh` on `sr` (RFC 6.3)

```
SOH 1338;sr;k=<key>;s=<short id>;cs=<…>;bh=<hash>,<hash>,… BEL
```

- Present when the `sc` carried `bc` and the terminal holds at least one blob under that token.
- Each hash is the blob's `h` (section 1.3). The list is unordered and has no duplicates. A terminal MAY leave hashes out (for instance to keep the reply short), but a listed hash MUST be held when the reply is sent.

### 1.3 Blobs: `bl` (RFC 9.9)

```
E]1338;bl;k=<short id>;v=<canvas>;n=<name>;h=<hash>[;t=<mime>][;z][;p]:<base64> ST    with data
E]1338;bl;k=<short id>;v=<canvas>;n=<name>;h=<hash>[;t=<mime>] ST                       by reference
```

- `h` is the first 16 bytes of the SHA-256 of the blob's bytes (after `z` decompression), in Base64url without padding: 22 characters. It is required.
- **With data.** As RFC 9.9 today, multipart and matched by `k`, `v` and `n`. When the final part arrives, the terminal computes the hash. If it equals `h`, the blob is delivered to canvas `v`'s page under `name` and stored under the scope's token. If not, the blob is dropped and the terminal sends `be` (section 1.4).
- **By reference.** No payload. If the terminal holds `h` under the scope's token, it delivers that blob under `name`, typed `t` if given or as it was stored. Otherwise it sends `be`.
- **Delivery.** The page receives the blob as a `Blob` (section 4.1), not a URL. Sending the same name again replaces it.
- **Rebuilds.** A rebuild sends every blob again, by reference for each hash the `sr` listed and with data for the rest.
- Unchanged: up to 256 MiB, no timeout while the scope is alive, handshake scopes only.

### 1.4 Missing or wrong: `be` (new)

```
SOH 1338;be;k=<short id>;n=<name>;h=<hash> BEL
```

Sent when a reference names a hash the terminal does not hold (for instance, evicted after the `sr`), or when data does not match its `h`. The client answers by sending the blob with data, after hashing its source again. A client answers at most one `be` for a given name and hash: if the data it sent with that hash is refused again, it gives up on that blob and reports the failure to the program, so a client and terminal that disagree about a hash cannot loop. `be` is an input-direction reply, so it follows RFC 2.5's rules for writing to stdin: only to a live handshake scope.

### 1.5 The cache (RFC 9.9, terminal requirements)

- Per pane, keyed by token, then hash. Lost when the pane closes; never saved with the session.
- Budget: 512 MiB of blob bytes per pane. A blob delivered to a live page is pinned until the name is given another blob, the canvas is released (`cx`), or the canvas freezes. Over budget, unpinned blobs are evicted least recently used first. A blob larger than the budget's free space after eviction is delivered but not stored.
- A terminal without a cache still conforms: it lists nothing in `bh` and answers every reference with `be`.

### 1.6 Input and the page interface

- RFC 9.11 is implemented as written. Termpaper's own choices are recorded in appendix B.3: Escape returns focus; Shift starts a text selection over interactive cells.
- RFC 9.10 gains: a page receives blobs as `Blob` objects; a terminal SHOULD keep pages silent until the user interacts with them.
- Appendix B.3 records `termpaper.blob`, `termpaper.drawHTML`, `frame-error`, the sound rule, the speaker icon, and the line feed content policy's new `media-src data: blob:`.

---

## 2. Terminal parts and data flow

| Part | Job |
|---|---|
| `src/canvas/blob-cache.ts` (new) | Per-pane cache: token → hash → `{blob, type, bytes, pins, lastUsed}`. SHA-256 with WebCrypto. Budget, LRU eviction, pinning |
| `src/protocol/pane-protocol.ts` | Reads `bc` on `sc` and records it on the scope; adds `bh` to `sr`; sends `be` |
| `src/protocol/handlers/canvas.ts` | Handles `bl`: verify, cache, deliver; references; `be` |
| `src/protocol/multipart.ts` | Unchanged: `bl` parts are already matched by `v` and `n` and have no timeout |
| `src/canvas/host.ts` | `deliverBlob(record, name, blob, type)`; releases a page's pins when it freezes; passes `frame-error` up |
| `src/protocol/page-runtime.ts` (`CANVAS_RUNTIME`) | `termpaper.blob`, `termpaper.drawHTML`, input dispatch, focus release, frame-error reporting, the sound rule |
| `src/canvas/input.ts` (new) | One input router per pane (section 3) |
| `vendor/xterm` | One patch: `Terminal.cellAt(clientX, clientY)` returns the buffer line and column under a point, or `undefined` |
| `src/canvas/attach.ts`, `src/split-view.ts` | Create the router with each pane and dispose it with the pane |
| `src/audio/` (new) | Speaker icons per page, unlock-DIV arming, the window mute menu item; `src/settings.ts` and the settings panel gain "Mute at window start" |
| `src-tauri/src/audio.rs` (new) | Window mute and the `IsDocumentPlayingAudioChanged` event, through `WebviewWindow::with_webview` → `controller()` → `CoreWebView2()` → `cast::<ICoreWebView2_8>()` (crates `webview2-com` and `windows`). `with_webview` runs on the main thread, so the commands are async and return over a channel. The autoplay browser argument goes in the shared browser-arguments constant |

**Blob flow.** `bl` parts → multipart assembler → canvas handler. With data: hash, compare, `blob-cache.put`, `host.deliverBlob`. By reference: `blob-cache.get` → `host.deliverBlob`, or `be`. The host posts `{name: '_blob', data: {name, blob, type}}` to the page; a `Blob` is cloned across the frame boundary without copying its bytes (measured across the out-of-process sandboxed frame).

---

## 3. Input to interactive textures

### 3.1 Finding the target

The router listens for `pointerdown`, `pointermove`, `pointerup`, `pointercancel`, `wheel`, `pointerenter` and `pointerleave` on the terminal's screen element, in the capture phase, so it runs before xterm's own handlers. For each event:
1. If Shift is held, or no press is captured and the point is not over an interactive cell, the event is left to xterm.
2. `cellAt` gives the line and column; `getCellBinding` gives the handle, row and column offsets; the registry gives the texture.
3. The texture must have `in`, and its canvas must be live (not frozen or discarded).
4. The point is mapped to a canvas pixel: its position inside the cell plus the cell's offset gives a point in the texture's rectangle; `Geometry.placement`, `sourcePoint` and `wrapAxis` (the functions the shader mirrors) give the source pixel. A point in a `fit` gap gives none, and is not delivered.

### 3.2 Delivery

The router posts `{name: '_input', data: {type, x, y, button, buttons, ctrlKey, altKey, metaKey, deltaX, deltaY, deltaMode, pointerId, pointerType}}` to the page and calls `preventDefault` and `stopPropagation`, so xterm neither selects nor reports the event to the program. The runtime dispatches a new `PointerEvent` or `WheelEvent` with those fields on the page's `window`, with `clientX`, `clientY`, `offsetX` and `offsetY` all set to the canvas pixel.

- **Capture.** A press captures the pointer to that page (`setPointerCapture` on the screen element). Moves and the release go to it, mapped through the pressed texture's geometry even outside its cells, clamped to the canvas. The capture ends on release, cancel, or the canvas freezing.
- **Enter and leave.** The router remembers the page under the pointer and sends `pointerleave` to the old page and `pointerenter` to the new one when it changes.
- **Several textures, one canvas.** All deliver to the same page; the canvas pixel tells them apart.

### 3.3 Keyboard focus

A press on an interactive cell calls `focus()` on that page's frame. Keys then arrive in the page as the browser's own `KeyboardEvent`s, with IME and composition. The canvas-pages layer stays focusable (it is transparent, not hidden). Focus returns to the terminal when:
- the page receives Escape and `trapEscape` is on (the default), through the existing `_focus_release` message;
- the canvas freezes;
- the user presses a cell that is not interactive, or another pane.

While a page has focus the pane shows a thin focus outline, so typed keys visibly go somewhere.

### 3.4 Selection

Shift with a press starts xterm's normal text selection, over interactive cells too. Copy copies text, as RFC 10 says.

---

## 4. The page interface

### 4.1 Blobs

```js
const blob = await termpaper.blob('movie');      // waits until delivered
termpaper.on('blob', ({name, blob}) => …);       // every delivery, replacements included
```

- `blob(name)` resolves with the current `Blob` for `name`, or waits for its first delivery. It rejects if the canvas freezes first.
- Images: `createImageBitmap(blob)`. Video: `video.src = URL.createObjectURL(blob)`; MP4/H.264 and WebM/VP9 were measured at 60 fps through the canvas, origin-clean. Media Source Extensions and WebCodecs also work.
- A page MUST NOT draw an SVG image from a `blob:` URL: it taints the canvas, and the frame is lost (reported as `frame-error`). Use `drawHTML`, which uses a `data:` URL.

### 4.2 `drawHTML`

```js
await termpaper.drawHTML(html, {x: 0, y: 0, width, height, css});
```

The runtime wraps `html` (and optional `css`) in an SVG `<foreignObject>` of the given size, loads it as an `Image` from a `data:` URL, and draws it onto the page's canvas at `x`, `y`. The returned Promise resolves after the draw and the next frame is sent. Limits, documented in B.3: a static snapshot; scripts in the HTML do not run; fonts, images and stylesheets must be inline (`data:` URLs). Measured origin-clean through the host and the WebGL upload.

### 4.3 Frame errors

When the runtime cannot send a frame (for instance, a tainted canvas makes the `ImageBitmap` uncloneable), it posts `_frame_error` with the error's name and message. The terminal relays it to the program as `frame-error` on the canvas's channel (`x;v`), once per distinct error per canvas, so a broken page does not flood the program.

### 4.4 Sound

Today Termpaper's webview applies no autoplay rule: any page, canvas or line feed, can play sound with no interaction. B2 makes every page silent until the user unlocks it, and gives the user window-level and per-page control. This applies to canvas pages and line feed content alike.

**What the browser enforces (measured).**
- The window's browser arguments gain `--autoplay-policy=document-user-activation-required` (keeping wry's defaults `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection` in the same string, since setting the arguments replaces them; every `WebviewWindow` uses one shared constant).
- Every canvas and line feed frame gets `allow="autoplay 'none'"`.
- Line feed content's policy gains `media-src data: blob:` (canvas pages already have it). Without it, line feed content cannot play `<video>` or `<audio>` at all, only Web Audio.
- A frame then cannot make sound (media `play()` rejects with `NotAllowedError`, `AudioContext` stays `suspended`, speech is refused) until a **trusted** input event lands inside that frame. Muted video still plays. Frames a page nests cannot lift the rule, and activation in one frame (or in Termpaper itself) unlocks no other frame. Script-dispatched events never count.

**Window mute.**
- Settings gains **"Mute at window start"** (`windowAudioStartsMuted`, boolean, default on), now in the Startup group.
- The pane right-click menu gains a section of its own, above "Pane Settings…", with one item: **"Mute Window Audio"**, a checkbox. A new window starts with it set from the setting; toggling it mutes or unmutes that window's webview (`ICoreWebView2_8::SetIsMuted`). WebView2 fires no event when mute changes, so Termpaper keeps the mute state itself and reads it back with `IsMuted` when a window starts. Mute is per window: all tabs and panes of a window share one webview, and each window has its own.

**Detecting a page that wants sound.** The page runtime (both runtimes) watches its own page, cooperatively:
- **attempt blocked:** a media element's `play()` rejecting with `NotAllowedError`, or an `AudioContext` that stays `suspended` after `resume()`;
- **playing:** a media `playing` event, or an `AudioContext` in `running`.

It posts `_audio` `{state: 'blocked' | 'playing' | 'stopped'}` to the terminal. The terminal also listens to the window's own, page-independent signal, `IsDocumentPlayingAudioChanged`.

**The speaker icon.**
- When a page reports `blocked`, a 🔊 icon appears on that page's own area. Its position is taken from the intersection of the page's bounding box with the pane's viewport: at the intersection's right edge, at its vertical midpoint.
  - Line feed content: the bounding box is the content frame's rectangle.
  - A canvas page: the bounding box of the cells bound to its canvas.
  - As the area scrolls partly out of view, the icon moves to the midpoint of the part still visible. When no part is in the viewport, the icon is not shown; it reappears when part of the area scrolls back in. It is recomputed on scroll, resize, zoom and reflow.
- Each page has its own icon. It is fully opaque for 5 seconds, then fades to 50% opacity, and returns to full opacity on each new blocked attempt.
- It hides when it is clicked, when that page reports that it is unlocked or playing, or when the window is muted. A muted window shows no icons. (The window's own `IsDocumentPlayingAudio` signal is per window, so it cannot tell which page is playing; hiding every icon on it would leave other pages impossible to unlock while one plays.)

**Unlocking: the click lands in the page.** A click on Termpaper cannot unlock a page, so the user's click on the icon must land inside the page's frame:
- Each page's runtime keeps a hidden **unlock DIV**: transparent, inert until the terminal arms it.
- When an icon is shown, the terminal arms the DIV and puts it under the icon:
  - Line feed content: the terminal tells the runtime where the icon is, in the frame's coordinates, and the runtime positions the DIV there, under the icon; it moves when the icon moves. It swallows the click, so the page's own content under it does not receive it.
  - A canvas page: the terminal restyles the page's invisible frame (fixed position, the icon's size, `pointer-events: auto`, still transparent, stacked above the terminal at that point) so that it sits exactly under the icon, without moving it in the DOM (which would reload it). The runtime fills the frame with the DIV. Measured: no reload, frames steady at 60 fps during and after. The page does see `resize` events (to the icon's size and back), so the runtime documents that a canvas page should size itself from its canvas, not from `innerWidth`.
- The DIV calls `preventDefault` on `mousedown`, so the click does not move keyboard focus into the page; the terminal keeps focus.
- The icon itself is drawn by Termpaper with `pointer-events: none`, so the user's real click passes through it to the DIV. The trusted click unlocks the frame's sound; the runtime then retries the page's blocked `play()` calls and resumes its suspended `AudioContext`s, and tells the terminal, which hides the icon, disarms the DIV and restores the frame's style.
- Termpaper never clicks the DIV itself.
- Unlocking lasts for the page's life. A press on an interactive cell does not unlock sound (it is forwarded by script), and nor does giving a page keyboard focus; a real key press in a focused page does, as the browser defines it.

**Not enforced, by design.** Per-page muting or volume while a page plays is not offered: no browser API exists for it, and a script-level mute could be bypassed. Freezing a canvas stops its page, and its sound, for certain.

---

## 5. Client helpers

### 5.1 Python

```python
tp.blob(v, name, source, mime=None)    # source: a file path (str or Path) or bytes
```

- The client generates its token once per process and sends `bc` on every handshake `sc`.
- For a path, it streams the file through SHA-256 when first sent and remembers path, hash, size and mtime; it reads the file again only to send data. If the file changed (size or mtime), the hash is recomputed and the blob resent with data.
- For bytes, it keeps the bytes.
- On a rebuild it sends each cached blob by reference if its hash is in `bh`, and with data otherwise, after the scope's `cv` and before textures and drawing.
- On `be` it hashes the source again and sends that blob with data, once per name and hash (section 1.4); a second refusal raises an error event to the program (`on('blob-error', …)`).
- `release_canvas` forgets the canvas's blobs.

### 5.2 C

```c
void termpaper_blob_file(termpaper_t *tp, int v, const char *name, const char *path, const char *mime);
void termpaper_blob_bytes(termpaper_t *tp, int v, const char *name, const void *data, size_t len, const char *mime);
```

Same behavior. SHA-256 is implemented in the header (public-domain-style compact implementation, tested against the RFC 6234 vectors). `termpaper_blob_bytes` copies the bytes.

### 5.3 Conformance vectors

`fixtures/1338/canvas.json` gains cases for `bl` with data and by reference, `bc` on `sc`, `bh` parsing, and `be`. Python and C run them.

---

## 6. Testing

### 6.1 Automated, every run

- **Blob cache** (vitest): hashing; budget and LRU order; pinning and release on freeze; token isolation (a scope with another token sees nothing in `bh` and gets `be` for a reference); oversize blobs delivered but not stored.
- **Protocol**: `bc` parsed and recorded; `bh` on `sr`; `bl` with data (match, mismatch → `be`), by reference (held, missing → `be`); `be` only to a live handshake scope.
- **Input router**: hit test through `cellAt` and bindings; inverse geometry for every scale, justification and edge mode and offsets, checked against `Geometry`; `fit` gaps not delivered; capture across cells and outside them; enter and leave; Shift bypass; frozen canvas falls back; focus hand-over and its three ways back.
- **Page runtime**: real `PointerEvent` and `WheelEvent` with canvas coordinates; `blob()` waiting, resolving, replacing, rejecting on freeze; `drawHTML` building a valid SVG `data:` URL; `frame-error` reported once.
- **Clients** (pytest, C): path and bytes; replay over a partial `bh`; `be` answered; the file reread only when needed; changed files rehashed.

### 6.2 The GPU self-test

New scenes: `drawHtml` (pixel of a colored div), `blobImage` (an image sent as a blob, drawn), `blobVideo` (a short generated video; frames change and are origin-clean), `pointerInput` (synthetic pointer events through the real router reach a page that paints the pixel under the pointer, read back on screen, for `fit` and tiled textures; its Escape is a real keystroke into the page's frame, which must return the keyboard to the terminal), `audioBlocked` (a page's unmuted `play()` is refused with no interaction, and its icon appears at its area's right edge, midpoint), `audioUnlock` (a trusted click delivered at the icon reaches the armed DIV, the page plays, the window reports audio, the icon hides; the canvas frame did not reload).

### 6.3 Live checklist (release build, by hand)

Scripts in `examples/canvas/`:
- a paint canvas: draw with the mouse; Shift-drag selects the text under it; type into it (including an IME, if available); Escape returns focus; with a program that has mouse reporting on (e.g. vim with `mouse=a`) in the same pane, presses on interactive cells still go to the page;
- a blob image that survives a rebuild (Ctrl+Z, wait, `fg` in WSL) without resending its data;
- a short video from a file;
- `drawHTML` of styled text;
- sound: a canvas video and a line feed video with audio are silent, each shows its 🔊 icon at the right edge of its visible part; scrolling moves the icon and hides it when the page leaves the viewport; clicking an icon plays that page only, audibly; "Mute Window Audio" silences the window and hides icons; a new window starts muted per the setting; unlocking still works with the Termpaper window partly covered.

---

## 7. Build order

1. Vendored `cellAt` patch.
2. Blob cache.
3. Protocol: `bc`, `bh`, `be`; canvas handler `bl`.
4. Host and runtime: blob delivery, `blob()`, frame errors.
5. Input router and runtime dispatch; focus; Shift selection.
6. `drawHTML`.
7. Sound: autoplay argument and frame `allow`; detection in both runtimes; window mute and the setting; icons; unlock DIV.
8. Python helpers; C helpers; vectors.
9. GPU scenes; RFC and docs; live-check scripts.

---

## 8. Risks

1. **Focus on a frame in a transparent layer.** Measured in the audio spike: after `focus()` on an opacity-0 frame, a real key press arrives in it as a trusted `keydown`. IME and composition in such a frame are unmeasured, and are on the live checklist.
2. **Pointer capture on the screen element** may interact with xterm's own mouse handling (mouse reporting to programs, link hover). Tests cover the bypass; the live checklist covers a program with mouse reporting on.
3. **Blob memory.** Up to 256 MiB per blob and 512 MiB per pane cache, plus what pages hold. The budget bounds the cache, not pages' own copies.
4. **Unlock click.** Measured in the release build with real `SendInput` clicks: the click lands in the armed DIV as trusted input and unlocks sound, for canvas and line feed pages, with no reload. Unmeasured, so on the live checklist: a click while Termpaper is not the foreground window or is partly covered (one spike run lost the click and throttled frames to 1 fps while another window was in front); hearing the sound; mute silencing it.
5. **SVG `foreignObject` fidelity.** Rendering of `drawHTML` follows Chromium's SVG-image rules (no external resources, no script); documented as a static snapshot.
