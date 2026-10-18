# Vendored xterm.js

Upstream: `@xterm/xterm` 5.5.0 (`src/`, `css/`, `typings/xterm.d.ts`) and `@xterm/addon-webgl` 0.18.0 (`addon-webgl/`, `typings/addon-webgl.d.ts`), copied from their npm packages. Both are MIT licensed; see the `LICENSE` files.

**Release blocker.** Termpaper must replace this vendored copy with a fork of xterm.js before release. Each patch below is one commit touching one concern, so it can be replayed onto the fork.

`npm run build:xterm` compiles this tree with `tsc` into `out/` (ignored by git). Vite and vitest alias `@xterm/xterm`, `@xterm/addon-webgl`, `common/`, `browser/` and `xterm-webgl/` to `out/` (`vite/xterm-alias.ts`).

| # | Patch | Files | Purpose |
|---|---|---|---|
| 1 | Cell bindings and the draw pen | `common/buffer/AttributeData.ts`, `common/buffer/BufferLine.ts`, `common/Types.d.ts`, `common/canvas/*`, `common/InputHandler.ts` (`print`), `common/CoreTerminal.ts` | RFC 9.4, 9.7.1, 9.7.3: cells hold a texture handle and offsets in `ExtendedAttrs`; `print()` stamps them through the pen |
| 2 | Pen state and `drawRect` | `common/InputHandler.ts` (constructor, `saveCursor`, `restoreCursor`, `softReset`, `fullReset`, `drawRect`), `common/CoreTerminal.ts`, `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts` | RFC 9.4, 9.5: DECSC/SCOSC save the pen; RIS, DECSTR and buffer switches clear it; trimming moves its anchor; `dr` |
| 3 | Compositor geometry | `addon-webgl/canvas/Geometry.ts` (new) | RFC 9.7.2, 9.7.5: placement, edge modes, sampling taps, regions and shared-vertex meshes |
| 4 | Bound-handle scan | `common/CoreTerminal.ts`, `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts` | Spec 2.5: `boundHandles()` lists every handle bound in the normal and alternate buffers, scrollback included |
| 5 | The texture pass | `addon-webgl/canvas/Types.ts` (new), `addon-webgl/canvas/TextureRenderer.ts` (new), `addon-webgl/WebglRenderer.ts`, `addon-webgl/WebglAddon.ts`, `typings/addon-webgl.d.ts` | RFC 9.7: bound cells drawn from canvas textures between backgrounds and glyphs; `setTextureProvider` |
| 6 | Tint and hidden glyphs | `browser/renderer/shared/TextureAtlas.ts`, `browser/renderer/shared/Types.d.ts`, `addon-webgl/WebglRenderer.ts` | RFC 9.7.4: `nf`/`tn` hide the glyph, keeping decorations; `tn` paints texture alpha in the cell's glyph colour |
| 7 | Transparent default background | `addon-webgl/RectangleRenderer.ts`, `addon-webgl/WebglRenderer.ts`, `addon-webgl/WebglAddon.ts`, `typings/addon-webgl.d.ts` | Background images under the WebGL renderer (spec 3.6) |
| 8 | Cached wrap count | `common/canvas/DrawPen.ts` | RFC 9.7.3: the pen caches the soft wraps before the line it last bound, so a long logical line costs one step per line, not a scan per character, and trimmed wrapped lines still count |
| 9 | Scroll regions move the pen's lines | `common/canvas/DrawPen.ts`, `common/InputHandler.ts` (`print`, `lineFeed`, `index`, `reverseIndex`) | RFC 9.7.3: LF, IND, NEL and wraps at the bottom margin of a region with a top margin, and RI at the top margin, shift lines in place; the pen's anchor lines shift with them, so each counts as a line move |
| 10 | Clamped texel reads | `addon-webgl/canvas/TextureRenderer.ts` | RFC 9.7.5: texel reads clamp to the uploaded texture, which a page can make smaller than the source rectangle |
| 11 | Transparent default cell backgrounds | `addon-webgl/RectangleRenderer.ts`, `addon-webgl/WebglRenderer.ts` | Spec 3.6: with a background image, a cell's own default-background rectangle (drawn for cells with extended attributes, such as bound cells) is transparent too, so textures blend over the image |
| 12 | Texture alpha over a transparent background | `addon-webgl/canvas/TextureRenderer.ts` | Spec 3.6: the texture pass blends alpha as `ONE, ONE_MINUS_SRC_ALPHA`, so a semi-transparent texture pixel over a background image keeps its own alpha; tinted textures keep the glyph renderer's blend function, as glyphs (RFC 9.7.4); the pass restores it afterwards |
| 13 | Overlays over textures | `addon-webgl/WebglRenderer.ts`, `addon-webgl/RectangleRenderer.ts` | RFC 9.7.4 step 4: on bound cells, the selection (in its translucent colour), the block cursor (opaque) and highlight decorations draw over the texture, after the texture pass; under the block cursor an `nf`/`tn` cell keeps its glyph |
| 14 | Cell under a point | `browser/canvas/CellAt.ts` (new), `browser/Terminal.ts` (`cellAt`), `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts` | RFC 9.11: `cellAt(clientX, clientY)` gives the buffer line and column under a viewport point, the point's place in the cell and the cell size, for input to interactive textures |
