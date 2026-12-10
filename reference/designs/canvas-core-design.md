# Sub-project B1: Canvas address mode core

Design, 2026-10-16. Branch `canvas-core`, cut from and merging into `rfc-consolidation`.

## Goal

Implement the core of RFC section 9 (`reference/designs/termpaper-rfc.md`) in Termpaper and its clients:
- canvases (`cv`) as hidden, sandboxed pages drawing into a pixel canvas;
- textures (`td`) with grids, masks, `nf`, `tn`, scaling, justification and edge modes;
- draw runs (`d`), glyph runs, and `dr`;
- releasing ids (`cx`, `tx`);
- per-cell bindings that move with their characters;
- a WebGL compositor with seamless edges and tinting;
- lifetime, freezing and limits;
- Python and C helpers for all of the above.

Sub-project B was split in two. Both halves merge into `rfc-consolidation`, which merges to `main` only after B2, C and D are done and the whole branch is tested.

| | Sub-project | Depends on |
|---|---|---|
| A | Protocol core and line feed mode | done |
| **B1** | **Canvas address mode core** (this document) | A |
| B2 | Blobs (`bl`), input to interactive textures (9.11), `drawHTML` and the rest of the page interface, and their client helpers | B1 |
| C | Canvas examples: image viewer three ways, roguelike tilemap, video player, custom-font banner | B2 |
| D | Cleanup | A, B, C |

### Decisions

| # | Decision | Rejected |
|---|---|---|
| D1 | **Vendor** xterm.js 5.5 and `@xterm/addon-webgl` 0.18 as TypeScript sources, and patch them there | patch-package; a side table beside xterm; a GitHub fork now |
| D2 | **WebGL only.** Background images move onto the WebGL renderer; the switch to the DOM renderer is removed | A second compositor for the DOM renderer; disabling canvas mode with a background image |
| D3 | `d` and `dr` take effect through **`terminal.write('', cb)` callbacks**, at their exact place in the stream | A private CSI sequence; splitting writes |
| D4 | Frames reach the compositor as **`ImageBitmap` frames** from the page's own `OffscreenCanvas` (revised: the transferred `OffscreenCanvas` was dropped, see 4.2) | A transferred `OffscreenCanvas`, with bitmaps as the fallback |
| D5 | Hidden pages stay **in the viewport, behind the screen**, so the webview does not throttle them | Native webview flags; both |
| D6 | B is split into **B1 and B2** | One B; three parts |

**Beta blocker, not an alpha blocker.** The alpha release may ship the vendored xterm; it must be replaced by a real fork of xterm.js before the beta release. Every patch is therefore a small, isolated, commented change, one concern per commit, so it can be replayed onto the fork.

### Success criteria

1. **Commands.** `cv`, `td` (including `g`), `d` (including `o`, `u`, `n`), `dr`, `cx` and `tx` behave as RFC 9.2–9.6 say. `x;v` and `e;v` work as channels for canvases. The `in` flag is parsed and stored; input delivery is B2.
2. **Bindings.** A bound character and its piece of texture stay one unit through scrolling, scroll regions, IL/DL, reflow, ICH/DCH and insert mode, and end exactly as 9.7.3 says.
3. **Drawing.** Bound cells composite as 9.7.4 says. Adjoining cells meet exactly at dpr 1, 1.25, 1.5 and 2, in every scale and edge mode (9.7.5), as checked by the GPU self-test.
4. **Live and frozen.** Live canvases update every frame while a cell drawn from them is visible. Canvases freeze, and frozen images are discarded, as 9.8 says, with the limits of section 4.4.
5. **Background images** work under the WebGL renderer, and the DOM-renderer switch is gone.
6. **Clients.** Python and C can define, update and release canvases and textures, draw runs and rectangles, and use canvas channels. Definitions are replayed on a rebuild.
7. **Tests.** `npx tsc --noEmit -p .`, the vendored type check, `npm test`, `cargo test`, `pytest` and the C tests all pass, and the GPU self-test reports pass on this machine.

### Out of scope (B2 or later)

- `bl` blobs (9.9), input to interactive textures (9.11), `termpaper.drawHTML`, and blob access from pages.
- Saving bindings across a session restore, or carrying them when a tab moves to another window. RFC 10 allows this: restored cells show their text and colors, which is the fallback.
- The Linux and macOS builds. The design uses only web APIs available on all three webviews (section 6.3), but only Windows is built and checked here.

**Detecting support.** RFC 5.3 says a terminal that answers `mq` supports the whole protocol. Between B1 and B2, `rfc-consolidation` answers `mq` without `bl` or input. That is acceptable only because nothing merges to `main` before B2.

---

## 1. Parts and data flow

| Part | Where | Job |
|---|---|---|
| Vendored xterm | `vendor/xterm/` | xterm.js 5.5 `src/browser`, `src/common`, `css`, and addon-webgl 0.18 `src`, with their licenses, plus `vendor/xterm/PATCHES.md` listing every patch |
| Binding patch | `vendor/xterm/src/common/` | Bindings in `ExtendedAttrs`; the draw pen in `InputHandler` (section 2) |
| Compositor patch | `vendor/xterm/addon-webgl/` | A texture pass, and a transparent default background for background images (section 3) |
| Geometry | `vendor/xterm/addon-webgl/canvas/Geometry.ts` | The reference arithmetic for edges, regions, edge modes, scaling and sampling bounds. The shader mirrors it |
| Registry | `src/canvas/registry.ts` | Per pane: scopes' canvas and texture ids, pane-wide handles, definitions, grids, orphans |
| Canvas handler | `src/protocol/handlers/canvas.ts` | `cv`, `td`, `d`, `dr`, `cx`, `tx`, `x;v`, `e;v`. Implements `Handler` from sub-project A |
| Canvas host | `src/canvas/host.ts` | One hidden iframe per canvas, frame transport, freezing, limits |
| Page runtime | `src/protocol/page-runtime.ts` | `termpaper.canvas`, `termpaper.invalidate()`, frame signals |
| Self-test | `src/canvas/self-test/`, `--self-test canvas --report <path>` | GPU and throttling checks with pixel readback |
| Clients | `clients/python/src/termpaper/`, `clients/c/termpaper.h` | Helpers (section 5) |

**Flow.** PTY bytes go to `PaneProtocol`, which hands canvas commands to the canvas handler. The handler updates the registry and sets the pen in xterm through write callbacks. Pages push frames to the canvas host. Each frame, the compositor reads the bindings of visible cells from the buffer, looks their handles up in the registry, and samples the canvases' current frames.

### 1.1 Vendoring

- **Layout.** `vendor/xterm/src/{browser,common}`, `vendor/xterm/css/xterm.css`, `vendor/xterm/addon-webgl/`, both `LICENSE` files, and `PATCHES.md`, which records the upstream versions and, for each patch, its files, purpose and commit.
- **The first commit is the upstream sources unchanged.** Patches follow as separate commits, so `git diff <vendor commit>..` is exactly the patch set.
- **Bundling.** `npm run build:xterm` compiles the vendored tree to `vendor/xterm/out/`. Vite and vitest alias (`vite/xterm-alias.ts`) into that build:
  - `@xterm/xterm` to `out/src/browser/public/Terminal.js`;
  - `@xterm/addon-webgl` to `out/addon-webgl/WebglAddon.js`;
  - the bare prefixes `common/`, `browser/` and `xterm-webgl/`, which the sources import by, to `out/src/common/`, `out/src/browser/` and `out/addon-webgl/`.
  The other addons (fit, serialize, web-links) stay on npm; they use only the public API.
- **Type checking.**
  - Termpaper's own `tsc` keeps resolving `@xterm/xterm` and `@xterm/addon-webgl` to the npm typings, and adds the patched API (the pen and the binding accessors) through `src/canvas/xterm-patch.d.ts`. Its `paths` reach into the vendored tree only for a few modules (`Geometry`, `CellAt`, `AddonManager`).
  - The vendored tree is type-checked separately under xterm's own compiler settings, `vendor/xterm/tsconfig.json`, by `npm run build:xterm` (which `npm run typecheck`, `build`, `dev` and `test` all run first).
- **The npm packages** `@xterm/xterm` and `@xterm/addon-webgl` stay installed for their typings. `@xterm/headless` is still a dev dependency.

---

## 2. Bindings, handles and the registry

### 2.1 Handles

- **Cells hold handles, not ids.** Each texture definition gets a **handle**: a pane-wide integer from a counter that is never reused (wrapping is not a practical concern: it would take 2^31 definitions in one pane).
- **The registry maps** (scope, `t`) to a handle, and each handle to its **definition**:
  - the canvas it holds (a canvas record, not the id: 9.3.1);
  - the source rectangle, rows, columns, mask, `nf`, `tn`, `in`, scaling, justification, edge modes;
  - its grid: the grid's first id, its cut, and its position in it.
- **Updates.** A `td` on an existing id changes the definition in place, so every cell drawn from it follows. A changed `m` applies only to later prints, because the mask is tested at print (9.7.1).
- **Releasing.** `tx` removes the id's mapping; the handle becomes an **orphan** (section 2.5). `cx` freezes the canvas (section 4) and removes the canvas id.
- **New scopes** get new handles for the same ids, so cells from another scope, or from an earlier run of the same program, keep their own pictures.

### 2.2 What a cell stores

The binding patch adds three fields to `ExtendedAttrs` (`vendor/xterm/src/common/buffer/AttributeData.ts`):
- `texHandle` (0 = unbound);
- `texRow`, `texCol`: the signed offsets `(dr, dc)` from 9.7.2–9.7.3.

They take part in `ExtendedAttrs`' equality and `clone()`. Because xterm already copies extended attributes through scrolling, reflow, ICH/DCH, insert mode and erase, bindings move with their characters by construction. Cells without a binding cost nothing: xterm creates the extended-attributes object only when one is needed, as it does for underline color.

The patched public API, declared in `src/canvas/xterm-patch.d.ts`:

```ts
interface IDrawPen {
  handle: number;               // texture handle; for a glyph run, the grid's first texture
  mask: Mask;                   // 9.7.1
  offset: [number, number];     // o=<row>,<col>; [0, 0] by default
  glyph?: { base: number; count?: number; handles: number[] };  // u, n, and the grid's handles in id order
}
type Mask = { kind: 'any' } | { kind: 'default' } | { kind: 'palette'; index: number } | { kind: 'rgb'; rgb: number };

interface Terminal {
  setDrawPen(pen: IDrawPen | null): void;
  readonly drawPen: IDrawPen | null;
  // Read the binding of a cell in the active buffer: [handle, row, col], or undefined.
  getCellBinding(line: number, col: number): readonly [number, number, number] | undefined;
}
```

### 2.3 The pen

The pen is cursor state held by the patched `InputHandler` (`vendor/xterm/src/common/InputHandler.ts`).

- **The anchor** is the cell of the next character printed after the pen is set, not the cursor when the pen is set (9.4). The anchor records its buffer line and its **logical column**.
- **Logical columns (9.7.3).** A cell's logical column is `col + cols · k`, where `k` counts soft wraps since the logical line began. A character's offset is:
  - `dc = logicalCol − anchorLogicalCol + offset[1]`;
  - `dr = (hard line moves since the anchor) + offset[0]`, where the row counter follows LF, IND, NEL, CUD, CUU, CUP and VPA, and does not change on a soft wrap.
- **`print()`.** For each cell a character occupies:
  1. If the pen is set, test the mask against the cell's **stored** background attribute (SGR 7 ignored). If it fails, clear any binding the cell had.
  2. If it passes, stamp `texHandle` and the offsets. A wide character's second cell gets `dc + 1`.
  3. If the pen is not set, clear any binding the cell had (9.7.3: overwriting outside a run).
- **Glyph runs.** With `glyph`, a character `cp` binds only when `cp ≥ base`, `cp < base + count` (when given), and `cp − base` is an index into `handles`. It then binds to `handles[cp − base]` at offset `(0, 0)`; a wide glyph's second cell gets `(0, 1)`. Any other character prints unbound. `offset` is ignored.
- **Combining marks** join their base cell, which keeps its binding.
- **Blank cells** (erased, inserted, scrolled in) are never bound: xterm fills them with the erase attributes, which carry no binding.
- **Save and restore.** DECSC/DECRC and SCOSC/SCORC save and restore the pen, with its anchor, alongside the other cursor attributes.
- **Clearing.** RIS, DECSTR, and switching between the main and alternate buffers clear the pen.

### 2.4 Setting the pen in stream order

The canvas handler receives `d` and `dr` from `PaneProtocol` in stream order. It sets the pen by calling `terminal.write('', cb)`. The callback runs after xterm has parsed everything written before it, and before anything written after it, so it lands at the message's exact position. This is the same mechanism sub-project A's content anchor uses.

- **`d;k;t[;o]`**: a callback that sets the pen (`t` undefined in the scope: clears it).
- **`d;k;t;u[;n]`**: a callback that sets a glyph pen.
- **`d;k`**: a callback that clears the pen, if the pen's scope is `k`.
- **`dr;k;t[;o]`**: in one write sequence:
  1. a callback that sets the pen (or none, for an undefined `t`);
  2. a write of the equivalent text from RFC 9.5: `c` spaces; for each remaining row, CR, LF, a move back to the starting column, `c` spaces; then CR, LF and the move back. The starting column is read inside the first callback, so it is the cursor's column at that point in the stream. The moves use CHA (`CSI <n> G`);
  3. a callback that clears the pen.
- **Scope end and lapse** clear the pen if it belongs to the scope, through a callback.

### 2.5 Orphans and the memory budget

A cell cannot report being overwritten, so handles are not reference-counted.
- A released or replaced definition becomes an orphan. Cells already drawn from it keep showing it (9.6).
- **The sweep.** When the frozen images held only by orphans exceed the budget (section 4.4), the registry scans the buffer, scrollback included, for handles still in use, and drops orphans no cell uses. A dropped canvas image that is still referenced by a visible cell can only happen past the budget; those cells fall back to their text (9.8, "discarded").

### 2.6 Grids

- A grid is a run of consecutive ids `t … t + cols·rows − 1` sharing one cut of one source rectangle. A texture without `g` is a grid of one.
- **One member** updated without `g` changes only that definition, which stays in its grid.
- **Re-cutting** (`g` on the grid's first id) follows 9.3.2: ids leaving the grid are released (orphaned); ids joining it replace any texture they had, with new handles.
- **Glyph pens** capture the grid's handle list when `d` arrives. A later re-cut affects only later runs.

---

## 3. The compositor

### 3.1 Where it draws

The patched WebGL renderer (`vendor/xterm/addon-webgl/WebglRenderer.ts`) gains a **texture pass**, `canvas/TextureRenderer.ts`, drawn after the background rectangles (`RectangleRenderer`) and before the glyphs (`GlyphRenderer`). The glyph pass skips the glyphs of cells whose texture has `nf` or `tn` (9.7.4). Decorations, selection and the cursor draw as usual, over the texture.

### 3.2 Edges and regions

- **Cell edges.** Every cell edge is computed once from its integer index and xterm's device-pixel cell size: `X(j) = j · cellW`, `Y(i) = i · cellH`. These are the same values xterm's background rectangles use, so bound cells line up with them bit for bit (9.7.5).
- **Regions.** Each frame, the visible bound cells are grouped into **regions**: 4-connected cells with the same handle whose offsets continue one another (the right neighbor has `dc + 1`, the lower neighbor `dr + 1`). An isolated cell is a 1×1 region.
- **Meshes.** Each region is one indexed grid mesh. Neighboring cells share vertices, and each vertex carries:
  - its screen position `(X(j), Y(i))`;
  - its position in the texture's **unwrapped rectangle**, `(dc · cw, dr · ch)` for its cell's corner, in cell units scaled by the cell size.
  Shared edges are therefore identical by construction: no gaps, overlaps or cracks.
- **Caching.** Meshes are cached per region and rebuilt only when the rows they cover change, not on canvas frames.

### 3.3 The shader

Per fragment, with the per-handle uniforms below:
1. **Edge mode, per axis** (9.7.2): tile is a floor modulo by the rectangle's size; clamp clamps into the rectangle.
2. **Scaling and justification**: `fit`, `fill` or `stretch`, then `j`, map the rectangle position to image coordinates.
3. **Outside the image** (the gaps `fit` leaves): discard, so the background drawn before shows.
4. **Sampling**: manual bilinear filtering whose four taps wrap (tile) or clamp inside the **source rectangle**, so it filters across tile boundaries and never reads outside the rectangle (9.7.5).
5. **Blending**: the canvas's alpha blends over the background.

Per-handle uniforms (a uniform buffer indexed by handle): source rectangle, canvas size, rows and columns, scaling, justification, edge modes, `tn`. A `td` update therefore costs no mesh rebuild.

`vendor/xterm/addon-webgl/canvas/Geometry.ts` implements the same steps in TypeScript, as the reference the shader is checked against (section 6).

### 3.4 Tint (`tn`)

- Each region holds a small RGBA color texture, one texel per cell: the cell's effective foreground color as xterm's own glyph would use it (bold-as-bright, dim, inverse, minimum contrast ratio), and an invisible flag for SGR 8. It is taken from xterm's `CellColorResolver`, so it matches xterm's glyph color exactly.
- The shader reads it with `texelFetch` at the cell index, and draws `mix(background, foreground, a)`, where `a` is the sampled alpha. The background is already drawn, so this is the foreground color at alpha `a`, blended as xterm blends its glyphs.
- The color texture is refreshed when the region's rows are dirty, which includes SGR changes, theme changes and changes to the minimum contrast ratio. Untinted textures skip the lookup.

### 3.5 Canvas textures and redraws

- One `WebGLTexture` per canvas record.
  - **Live:** re-uploaded from the canvas's frame source (section 4.2) once per display frame, only when its frame counter changed and one of its cells is visible.
  - **Frozen:** uploaded once from its `ImageBitmap`.
- **Redraws.** Rows holding a binding to a live canvas are tracked. When a canvas posts a new frame, those rows are marked dirty, which drives xterm's own render loop.
- **Context loss.** On WebGL context loss and restore, every canvas texture is uploaded again.
- **Cell size changes** (zoom, font) rescale every texture at the next frame, since everything is in cell units (9.7.2).

### 3.6 Background images under WebGL

When a background image is set, the patched renderer draws the default background color transparent, so the image shows through, while explicit backgrounds still draw. `src/terminal.ts` stops switching to the DOM renderer for background images. If WebGL is unavailable, xterm falls back to its DOM renderer as before, and bound cells show only their text: the fallback.

---

## 4. Canvas pages, lifetime and limits

### 4.1 The page frame

- **`cv`** creates an `<iframe sandbox="allow-scripts">` whose `srcdoc` is:
  - the content policy of line feed content, plus `media-src data: blob:` and `worker-src blob:` (RFC 11; B.1 row 17);
  - the page runtime;
  - the payload as the body.
- **Placement (D5).** The iframe is inside the pane, full pane size, behind the xterm screen, at `opacity: 0`, with `pointer-events: none`. It is never `display: none`, `visibility: hidden` or off-screen, which is what webviews throttle.

### 4.2 Frames

- **Bitmap frames (D4).** The host posts the size `w × h` to the page; the runtime creates its own `OffscreenCanvas` of that size, exposes it as `termpaper.canvas`, and after each frame posts an `ImageBitmap` of it, as a transfer. The host copies each bitmap into a `<canvas>` of its own, never attached to the document, which is the compositor's frame source: WebGL ignores `UNPACK_PREMULTIPLY_ALPHA_WEBGL` for an `ImageBitmap`, and Chromium's are premultiplied, so uploading the bitmap itself would darken half-transparent pixels.
- **No transfer (D4 note).** The transferred `OffscreenCanvas` was dropped: WebView2 now runs sandboxed iframes out of process (`IsolateSandboxedIframes`), and posting a transferred `OffscreenCanvas` into one makes the browser kill the page's renderer. Disabling that feature would weaken the isolation of untrusted pages, so bitmap frames are the only path.
- **Frame signals.** The runtime wraps `requestAnimationFrame` and posts `_frame` after each callback, and on `termpaper.invalidate()` (for pages that draw outside rAF). Each `_frame` bumps the canvas's frame counter.
- **Replacing a page.** A `cv` on an existing id creates a new page and canvas; cells keep sampling the old frame until the new page's first `_frame`, then the old page is destroyed (9.2). `w`/`h` keep their old values when left out, and source rectangles outside a smaller new size are clipped.

### 4.3 Channels and freezing

- **Channels.** `x;k;v` from the program is posted to the page as `{name, data}`; `termpaper.send` from the page is relayed as `x;k;v`, only while the scope is live (sub-project A's stdin gate). The terminal sends `e;k;v` when it freezes a canvas whose channel was open. Termpaper sends `loaded` when the page loads, as for content.
- **Freezing** (9.8):
  - in any scope: `cx`; the scope ending (`sc;…;x`) or its key reopening; the process exiting; the live-canvas limit;
  - in a handshake scope, also: `e` from either side; the scope lapsing.
- **Freezing does:** `createImageBitmap(frame source)`; the bitmap becomes the frame source; the iframe is destroyed; the channel ends. A frozen canvas takes no messages.
- **Ending a run.** A scope's pen is cleared when the scope ends or lapses (section 2.4).

### 4.4 Limits

| Limit | Value | Past it |
|---|---|---|
| Live canvases per pane | 8 (RFC minimum) | The oldest live canvas freezes |
| Texture definitions per pane, all scopes | 4096 (RFC minimum) | The `td` is ignored, and a warning is logged |
| Frozen images per pane | 256 MiB, counted as `w · h · 4` | The orphan sweep runs (2.5); if still over, the oldest frozen images are discarded and their cells show their text |
| Canvas size | 1–4096 pixels per side (RFC 9.2) | The `cv` is ignored |

---

## 5. Client helpers

Definitions are cached in the client's ordered replay cache, alongside content, so a rebuild sends canvases before the textures that name them. Draw runs are text: the program's `on_rebuild` redraws them. Without Termpaper every helper is a no-op, and the text the program prints is the fallback.

### 5.1 Python (`Termpaper`)

| Method | Sends | Cache |
|---|---|---|
| `canvas(v, html, w=None, h=None)` | `cv` (multipart, gzip as for `c`) | by `v` |
| `texture(t, v=None, *, x=None, y=None, w=None, h=None, rows=None, cols=None, grid=None, mask=None, no_fg=None, tint=None, interactive=None, scale=None, justify=None, edges=None)` | `td` with the keys given | by `t`; an update merges its keys into the cached ones |
| `release_canvas(v, n=1)`, `release_texture(t, n=1)` | `cx`, `tx` | removed |
| `pen(t, offset=None)`, `glyphs(t, first, count=None)`, `pen_end()` | `d` | no |
| `drawing(t, offset=None)` (context manager) | `d` on entry, `d;k` on exit | no |
| `draw_rect(t, offset=None)` | `dr` | no |
| `send(i, name, data, canvas=False)`; `on(name, cb, *, item=None, canvas=False)` | `x;v` when `canvas` | no |

`grid` is a `(cols, rows)` tuple; `mask` is `"*"`, `"d"`, an int (palette) or `"#rrggbb"`; `justify` and `edges` are the RFC's letter codes.

Pen messages go through the client's writer, under its lock, so they are hashed like all output (RFC 6.5) and keep their order with the program's own writes to the same `sys.stdout`.

### 5.2 C (`termpaper.h`)

```c
void termpaper_canvas(termpaper_t *tp, int v, const char *html, int w, int h);  /* w, h <= 0: keep */
void termpaper_texture(termpaper_t *tp, int t, int v, const char *keys);        /* v < 0: keep; keys like "r=10;c=40;m=4" */
void termpaper_release_canvas(termpaper_t *tp, int v, int n);
void termpaper_release_texture(termpaper_t *tp, int t, int n);
void termpaper_pen(termpaper_t *tp, int t, const char *keys);                   /* keys: "o=1,2" or "u=32;n=95", may be NULL */
void termpaper_pen_end(termpaper_t *tp);
void termpaper_draw_rect(termpaper_t *tp, int t, const char *keys);
void termpaper_send_canvas(termpaper_t *tp, int v, const char *name, const char *json);
void termpaper_on_canvas(termpaper_t *tp, int v, const char *name, termpaper_event_cb cb, void *ctx);
```

`termpaper_texture` merges `keys` into the cached definition by key, as Python does.

### 5.3 Conformance vectors

`fixtures/1338/canvas.json` holds:
- the exact bytes of every canvas command the clients produce, for given arguments (Python and C check them);
- `td` defaults and grid expansion: input messages and the resulting definitions (TypeScript checks them);
- glyph-run selection: `(t, u, n, grid, cp)` and the bound texture or none (TypeScript checks them).

---

## 6. Testing

### 6.1 Automated, every run

| Suite | What it covers |
|---|---|
| Geometry (vitest) | Edge positions: `X(j+1)` of one cell equals `X(j)` of the next, bit for bit, at fractional and integer cell sizes; regions and offset continuity; tile (floor modulo, negative offsets) and clamp per axis, with one and two `ed` letters; fit, fill, stretch and every justification; sampling never leaves the source rectangle |
| Binding patch (vitest, vendored `CoreTerminal`, no renderer) | Pen and anchor; offsets through soft wraps and hard moves; reflow (narrow then widen gives identical offsets); ICH/DCH and insert mode; scroll regions, IL/DL; erase, insert and scroll-in leave cells unbound; overwrite inside and outside a run; DECSC/DECRC and SCOSC/SCORC; RIS, DECSTR, buffer switch; wide characters; glyph runs (`u`, `n`, grid membership, released ids); combining marks; the mask against the stored background, ignoring SGR 7 |
| Registry and handler (vitest) | Every command's keys and defaults; grids and re-cuts; handles per scope; updates in place (`m` only for later prints); `tx`/`cx` ranges; orphans and the sweep; limits; pen set at its stream position, using the queued mock terminal from sub-project A; scope end and lapse clearing the pen and freezing |
| Canvas host (vitest, jsdom) | Freezing triggers, the live-canvas limit, the memory budget, page replacement keeping the old frame until the first `_frame`, channel relay through the stdin gate |
| Vendored type check | `npm run build:xterm` (`npm run typecheck` runs it too) |
| Clients | Python and C helpers against `canvas.json`; replay order on rebuild |

### 6.2 The GPU self-test

`termpaper --self-test canvas --report <path>` starts the app in a test mode. It runs these scenes in a real pane, reads the pixels back with `gl.readPixels`, writes a pass/fail report as JSON to `<path>`, and exits with status 0 if every scene passed and 1 otherwise:
- **Seams:** a continuous gradient and a 1-pixel checkerboard across a 3×3 and a 40×10 region; inside the rectangle, tiled past it and clamped past it, each axis separately; at dpr 1, 1.25, 1.5 and 2 (by zoom), and at a fractional cell width. No column or row of cell-edge pixels may differ from its interpolated neighbors.
- **Glyph grids:** no bleeding from neighboring glyphs.
- **Tint:** tinted glyphs under SGR 30–37, 90–97, 256-color and true color, with bold, dim, inverse and invisible, and the minimum contrast ratio on and off, compared with xterm's own glyph color in the same cell.
- **Frame and throttling probe:** a hidden canvas page's `requestAnimationFrame` rate (expected ≥ 50 per second) through bitmap frames, the only path canvas pages use (4.2), and the pixel it drew.

The probe runs first in the build order. It first measured a transferred canvas too; transfer later failed on WebView2 (4.2) and was dropped.

### 6.3 Live checklist (release build, by hand)

- RFC A.3 (a masked image in a draw run) and A.4 (a custom font with several ranges), in example scripts under `examples/canvas/` (`image_mask.py`, `custom_font.py`).
- A live, animating canvas; its freeze on `cx`, on scope end, and on Ctrl+C of the program.
- The 8-canvas limit.
- Zoom with Ctrl+wheel, and font size changes: textures rescale with no seams.
- A background image with the WebGL renderer: text, content and canvas cells all correct.
- Selection over bound cells copies the text (RFC 10).

---

## 7. Build order

Each step leaves the app working and the suites green:
1. **Vendor** xterm and the WebGL addon unchanged; aliases; `build:xterm`. Every suite still passes.
2. **Self-test harness**, with the frame and throttling probe first.
3. **Registry, canvas handler and `canvas.json`**, with no drawing.
4. **Binding patch and pen.**
5. **Geometry module.**
6. **Compositor pass**, still frames first, and the seam self-test.
7. **Canvas host**: live frames, freezing, limits.
8. **Tint and `nf`.**
9. **Background images under WebGL**; remove the DOM-renderer switch.
10. **`dr` and glyph runs.**
11. **Python and C helpers.**
12. **Docs**: README, `docs/termpaper-usage.md`, RFC appendix B (rows 15 and 17 partly resolved, B2 rows remain; B.3 page interface), and `vendor/xterm/PATCHES.md` with the fork as a beta blocker (the alpha ships vendored).

---

## 8. Risks

| Risk | Effect | Response |
|---|---|---|
| WebView2 throttles the hidden pages anyway | Frozen-looking animations | The probe runs first; if needed, move pages on-screen at 1×1 px opacity 0, or add WebView2 flags as a second guard |
| `transferControlToOffscreen` fails for a cross-origin sandboxed frame | No zero-copy path | Happened (out-of-process sandboxed iframes, 4.2): `ImageBitmap` frames are the only path, measured by the probe |
| xterm's reflow or attribute handling drops `ExtendedAttrs` somewhere | Bindings lost in some edit | The binding patch tests cover every listed operation against the real core |
| Per-cell foreground colors differ from xterm's glyph colors | Tinted glyphs mismatch neighbors | Colors come from xterm's own `CellColorResolver`; the tint self-test compares pixels |
| The vendored code drifts from upstream fixes | Missed bug fixes | `PATCHES.md` and one-concern commits; the fork before the beta release |
| Large regions with many live canvases cost GPU time | Dropped frames | Upload only changed, visible canvases; cache meshes; measure in the self-test |
