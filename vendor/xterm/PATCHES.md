# Vendored xterm.js

Upstream: `@xterm/xterm` 5.5.0 (`src/`, `css/`, `typings/xterm.d.ts`) and `@xterm/addon-webgl` 0.18.0 (`addon-webgl/`, `typings/addon-webgl.d.ts`), copied from their npm packages. Both are MIT licensed; see the `LICENSE` files.

**Beta blocker, not an alpha blocker.** The alpha release may ship this vendored copy; before the beta release Termpaper must replace it with a fork of xterm.js. Each patch below is one commit touching one concern, so it can be replayed onto the fork.

`npm run build:xterm` compiles this tree with `tsc` into `out/` (ignored by git). Vite and vitest alias `@xterm/xterm`, `@xterm/addon-webgl`, `common/`, `browser/` and `xterm-webgl/` to `out/` (`vite/xterm-alias.ts`).

## Patches

Each patch is told as the **situation** it arises in, the **problem** there, and the **solution** the patch makes. The code and tests cite patches by number, so keep the numbers.

### 1. Cell bindings and the draw pen

**Files:** `common/buffer/AttributeData.ts`, `common/buffer/BufferLine.ts`, `common/Types.d.ts`, `common/canvas/*`, `common/InputHandler.ts` (`print`), `common/CoreTerminal.ts`

**Situation.** A program draws a canvas by printing characters while a texture is selected: each printed cell must remember which texture it shows and which part of it (RFC 9.4, 9.7.1, 9.7.3).

**Problem.** Upstream's cells hold a character, colors and attributes, with no place for a texture. A list kept beside the buffer would lose its cells as soon as they scroll, reflow, or move with an insert or a delete.

**Solution.** Cells hold a texture handle and offsets in `ExtendedAttrs`, so a binding moves with its character. `print()` stamps them through a draw pen, which holds the selected texture and counts the offsets from the first character printed.

### 2. Pen state and `drawRect`

**Files:** `common/InputHandler.ts` (constructor, `saveCursor`, `restoreCursor`, `softReset`, `fullReset`, `drawRect`), `common/CoreTerminal.ts`, `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts`

**Situation.** Programs save and restore the cursor, reset the terminal and switch to the alternate screen in the middle of drawing, and some want to fill a whole rectangle at once (RFC 9.4, 9.5).

**Problem.** The pen of patch 1 is state upstream knows nothing of. It would stay set across a reset or a buffer switch, be lost by a cursor restore, and keep its anchor on the wrong line once the scrollback is trimmed. There was no way to draw a rectangle (`dr`).

**Solution.** DECSC and SCOSC save the pen, and their restores bring it back; RIS, DECSTR and buffer switches clear it; trimming moves its anchor. `drawRect` writes rows of spaces under the current pen.

### 3. Compositor geometry

**Files:** `addon-webgl/canvas/Geometry.ts` (new)

**Situation.** A texture is placed over a block of cells with a scale, a justification and an edge mode (tile or clamp) for each axis, at any cell size (RFC 9.7.2, 9.7.5).

**Problem.** Cells drawn as separate rectangles show seams where rounding differs between neighbors, and bilinear sampling at the border of the source rectangle takes in pixels from outside it.

**Solution.** A module of pure arithmetic works out the placement, the edge modes and the sampling taps, which stay inside the source rectangle. It groups bound cells into regions and gives each region one mesh, whose neighboring cells share vertices.

### 4. Bound-handle scan

**Files:** `common/CoreTerminal.ts`, `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts`

**Situation.** A texture definition can be released or replaced while cells already drawn from it keep showing it, in the scrollback too (spec 2.5).

**Problem.** A cell cannot report that it was overwritten, so the definitions still in use cannot be counted, and the unused ones could not be told from the rest and freed.

**Solution.** `boundHandles()` lists every handle bound in the normal and alternate buffers, scrollback included. What it does not list can go.

### 5. The texture pass

**Files:** `addon-webgl/canvas/Types.ts` (new), `addon-webgl/canvas/TextureRenderer.ts` (new), `addon-webgl/WebglRenderer.ts`, `addon-webgl/WebglAddon.ts`, `typings/addon-webgl.d.ts`

**Situation.** Bound cells show part of a canvas page, over the cell's background and under its character (RFC 9.7).

**Problem.** Upstream's WebGL renderer draws background rectangles, then glyphs, and has no step between them, nor any way to be given a texture.

**Solution.** A texture pass between the two draws the bound cells from canvas textures. `setTextureProvider` gives the renderer the textures.

### 6. Tint and hidden glyphs

**Files:** `browser/renderer/shared/TextureAtlas.ts`, `browser/renderer/shared/Types.d.ts`, `addon-webgl/WebglRenderer.ts`

**Situation.** A texture definition can hide the characters of its cells (`nf`), or paint its shape in their text color (`tn`), as an icon or a font does (RFC 9.7.4).

**Problem.** Upstream always draws a cell's glyph, and keeps the color it drew it in to itself, so the character would show over the texture and a tint could not match the text beside it.

**Solution.** `nf` and `tn` hide the glyph and keep its decorations, such as underlines. `tn` paints the texture's alpha in the cell's glyph color, which the texture atlas now gives.

### 7. Transparent default background

**Files:** `addon-webgl/RectangleRenderer.ts`, `addon-webgl/WebglRenderer.ts`, `addon-webgl/WebglAddon.ts`, `typings/addon-webgl.d.ts`

**Situation.** Termpaper can show a picture behind the terminal (spec 3.6).

**Problem.** The WebGL renderer paints the default background opaque, which covers the picture. Termpaper had to fall back to the DOM renderer for it, which cannot draw canvas textures.

**Solution.** `setTransparentBackground` draws the default background transparent; backgrounds a program sets stay opaque.

### 8. Cached wrap count

**Files:** `common/canvas/DrawPen.ts`

**Situation.** A texture's column is counted along the logical line, across soft wraps (RFC 9.7.3).

**Problem.** The pen scanned back over all the wrapped rows for every character it printed, so a long logical line cost time that grew with the square of its length. Wrapped rows trimmed from the top of the scrollback also dropped out of the count.

**Solution.** The pen caches the number of soft wraps before the line it last bound. A long line costs one step per row, and trimmed rows still count.

### 9. Scroll regions move the pen's lines

**Files:** `common/canvas/DrawPen.ts`, `common/InputHandler.ts` (`print`, `lineFeed`, `index`, `reverseIndex`)

**Situation.** A program can set a scroll region (DECSTBM), in which a line feed at the bottom margin moves the region's lines instead of the cursor (RFC 9.7.3).

**Problem.** The pen takes the texture's row from the cursor's line in the buffer. With a top margin the lines shift in place and that line does not change, so every row drawn after such a scroll repeated the same row of the texture.

**Solution.** LF, IND, NEL and wraps at the bottom margin of a region with a top margin, and RI at the top margin, shift the pen's anchor lines with the region's lines, so each counts as a line move.

### 10. Clamped texel reads

**Files:** `addon-webgl/canvas/TextureRenderer.ts`

**Situation.** A canvas page can resize its canvas at any time, or send a frame of another size (RFC 9.7.5).

**Problem.** The source rectangle in the texture definition can then reach past the texture uploaded, and what `texelFetch` returns outside a texture is undefined.

**Solution.** Texel reads clamp to the uploaded texture.

### 11. Transparent default cell backgrounds

**Files:** `addon-webgl/RectangleRenderer.ts`, `addon-webgl/WebglRenderer.ts`

**Situation.** With a background picture set, patch 7 draws the default background transparent (spec 3.6).

**Problem.** A cell with extended attributes, as every bound cell is, gets a background rectangle of its own even on the default background. That one was still opaque, so a texture's transparent pixels showed the terminal's background color instead of the picture.

**Solution.** Those rectangles are transparent too while the default background is, so textures blend over the picture.

### 12. Texture alpha over a transparent background

**Files:** `addon-webgl/canvas/TextureRenderer.ts`

**Situation.** Textures have half-transparent pixels, and the canvas itself can be transparent over a background picture (spec 3.6).

**Problem.** Upstream's blend function multiplies the alpha by itself, so over a transparent background a pixel of alpha a ended at a², and half-transparent texture pixels looked washed out.

**Solution.** The texture pass blends alpha as `ONE, ONE_MINUS_SRC_ALPHA`, so a pixel keeps its own alpha. Tinted textures keep the glyph renderer's blend function, so they match the glyphs (RFC 9.7.4). The pass puts the renderer's function back afterwards.

### 13. Overlays over textures

**Files:** `addon-webgl/WebglRenderer.ts`, `addon-webgl/RectangleRenderer.ts`

**Situation.** Cells drawn from a texture can be selected, highlighted, or be under the cursor (RFC 9.7.4 step 4).

**Problem.** Upstream folds the selection, the block cursor and highlight decorations into the cell's background. The texture pass then covers them, and `nf` hid the character under the cursor as well.

**Solution.** On bound cells these draw over the texture, after the texture pass: the selection in its translucent color, the block cursor opaque, highlights in their own color. Under the block cursor an `nf` or `tn` cell keeps its glyph.

### 14. Cell under a point

**Files:** `browser/canvas/CellAt.ts` (new), `browser/Terminal.ts` (`cellAt`), `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts`

**Situation.** An interactive texture gets the pointer's events, at the pixel of the canvas page under the pointer (RFC 9.11).

**Problem.** Upstream has no public way to ask which cell is at a point on the screen, let alone where in the cell the point is.

**Solution.** `cellAt(clientX, clientY)` gives the buffer line and column under a viewport point, the point's place in the cell, and the cell size.

### 15. Delete lines above the cursor

**Files:** `common/CoreTerminal.ts` (`deleteLines`), `browser/Terminal.ts`, `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts`

**Situation.** Content in the terminal's output can end, and the rows it took collapse (RFC 8.1).

**Problem.** Those rows can be anywhere above the cursor, in the scrollback too. The escape sequences that delete lines reach only the screen, and change what the program sees of it; upstream has no call for the rest.

**Solution.** `deleteLines(start, count)` deletes main-buffer lines anywhere above the cursor. The scrollback shrinks first, and blank lines fill the bottom. The cursor, the saved cursor, the viewport, markers and the next line's wrapped flag follow; the selection is cleared, and a scroll event fires when the viewport moves.

### 16. Erase bound cells and lines

**Files:** `common/CoreTerminal.ts` (`eraseBound`, `eraseLines`), `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts`

**Situation.** Some canvases and content items are to vanish when they end (`l=r`), leaving blank cells (RFC 8, 9.8).

**Problem.** Their cells can be anywhere in both buffers and the scrollback, where no escape sequence reaches. A row blanked but still flagged as wrapped also counts as part of the line above, which never collapses.

**Solution.** `eraseBound` makes a canvas's bound cells blank, with default attributes, in both buffers and the scrollback; `eraseLines` does the same for an item's rows. A row left blank loses its wrapped flag. `eraseBound` lists the normal-buffer lines it changed, for collapsing, and never matches handle 0, which means unbound.

### 17. Free the context on dispose

**Files:** `addon-webgl/WebglRenderer.ts`

**Situation.** A webview allows about 16 live WebGL contexts. Termpaper releases the panes of hidden tabs and remakes addons after a loss, so it drops contexts often.

**Problem.** A dropped context counts against the limit until it is garbage collected. Past the limit the oldest live context is lost, and that one belongs to another pane.

**Solution.** A disposed renderer loses its own context at once (`WEBGL_lose_context`) and clears its restoration wait.

### 18. Bound lines

**Files:** `common/CoreTerminal.ts` (`boundLines`, `boundRowsBack`), `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts`

**Situation.** The number of live pages is limited, and past the limit the one furthest back in the scrollback, and longest off the screen, ends first (RFC 3.8).

**Problem.** `boundHandles()` (patch 4) says that a canvas is in use, not where, so canvases could not be ranked, nor those on the screen told from the rest.

**Solution.** `boundLines(start, end)` gives, for each texture handle bound in a range of the active buffer's lines, the last line holding it. `boundRowsBack()` gives each handle's rows from the bottom of the buffer holding it: the normal buffer always, the alternate one while shown.

### 19. Dispose the pixel ratio monitor

**Files:** `browser/services/CoreBrowserService.ts`

**Situation.** Each terminal watches the window's device pixel ratio with a `ScreenDprMonitor`.

**Problem.** Upstream 5.5 never disposes it: every terminal closed leaves a window `resize` listener and a `matchMedia` listener behind, and they hold the terminal in memory.

**Solution.** The monitor is registered with its service, so the listeners go with the terminal (tests/listener-leaks.test.ts).

### 20. Cell size

**Files:** `browser/Terminal.ts` (`cellSize`), `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts`

**Situation.** Termpaper needs the size of a cell for layout (content rows, pointer input, stills) and for drawing.

**Problem.** Upstream has no public call for it. Termpaper read it through `_core._renderService`, which a fork may move.

**Solution.** `cellSize()` gives the cell size in CSS pixels, for layout, and in device pixels, which the WebGL canvas is drawn in, copied from the render service's dimensions. It is undefined before the terminal is opened.

### 21. A clamped scroll is not the user's

**Files:** `browser/Viewport.ts` (`_innerRefresh`)

**Situation.** A pane widened while a program prints reflows its lines into fewer rows, which makes the scroll area shorter.

**Problem.** The browser engine then clamps the viewport's scrollTop, and xterm took the scroll event that follows as the user's: the buffer was scrolled back (`isUserScrolling`) to the clamped place, and output held it there, up to the top of a full scrollback. The next key used to end that, but Termpaper's mini split keeps a scrolled-back view where it is while the user types.

**Solution.** That event is ignored, as the one from Viewport's own scrollTop sync is.

### 22. The alternate screen keeps the normal buffer's scroll-back

**Files:** `common/services/BufferService.ts` (`scrollLines`)

**Situation.** The user scrolls back, then starts a full-screen program, which runs on the alternate screen. Termpaper's mini split comes back over the scrolled-back view when the program ends.

**Problem.** `isUserScrolling` belongs to the normal buffer, as the alternate one has no scrollback. A scroll on the alternate screen (its viewport's scroll event, when its scroll area shrinks to the screen) cleared it all the same, so the first output after the program ended moved the view to the bottom.

**Solution.** On the alternate screen `scrollLines` leaves the flag as it is.

### 23. Held rendering

**Files:** `browser/services/RenderService.ts` (`hold`), `browser/services/Services.ts`, `browser/Terminal.ts` (`holdRendering`), `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts`

**Situation.** Termpaper's mini split keeps a scrolled-back pane's view on the screen while a full-screen program started from the strip has the pane's terminal on its alternate screen.

**Problem.** Upstream draws whatever the terminal holds, so the alternate screen would replace that view. Several calls draw at once as well, outside the render queue: focus, blur, selection, cursor move and clear, for which the DOM renderer redraws or empties every row.

**Solution.** `holdRendering(on)` holds the terminal's rendering, as a hidden terminal's is paused:

- The screen keeps the last frame drawn. A refresh queued before the hold draws nothing either, and the clear for a buffer switch waits for the next real render, so a hold set in the same parse keeps the screen.
- The focus, blur, selection, cursor-move and clear calls wait while it is held.
- At the release, what changed is drawn in full, the selection with it; a resize deferred while hidden is applied first, and the renderer is given the last focus change.

### 24. A wheel before the row is measured

**Files:** `browser/Viewport.ts` (`getLinesScrolled`), `browser/Terminal.ts` (the wheel listener)

**Situation.** A terminal without scrollback (the alternate screen) turns the wheel into arrow keys, as many as the wheel's pixels over the row height.

**Problem.** Before the viewport's first refresh, in a terminal just opened, the row height is 0 and the count infinite. The listener's loop then built keys until the engine's string limit: 12 s and 3.4 GB in WebView2, far more in WebKit. Termpaper's mini split opened such a terminal under the pointer while the wheel was still turning.

**Solution.** The count is 0 until a row is measured, and a count that is not finite sends nothing. One event sends at most three screens of keys, built with `repeat`, which also covers a huge delta from a driver or a tool and a row measured tiny.

### 25. Color transform

**Files:** `browser/services/ThemeService.ts` (`setColorTransform`, `transformRgb`, `baseColors`, `programColors`), `browser/services/Services.ts`, `browser/renderer/shared/CellColorResolver.ts`, `browser/renderer/dom/DomRendererRowFactory.ts`, `addon-webgl/WebglRenderer.ts` (`_overlayColor`), `browser/Terminal.ts` (`setColorTransform`, `programColors`, the OSC reports), `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts`

**Situation.** Termpaper's color overrides (Settings) change how every color in a pane looks. Programs choose colors in three ways: the theme's 16, the 256-color palette and true color. They can also change the palette and the default colors (OSC 4, 10, 11 and 12).

**Problem.** The overrides were applied to the theme's 16 colors and text color only, so 256-color and true color text (Claude Code's) never followed them. Each change also set a new theme, which put back the palette a program had set.

**Solution.** `setColorTransform(fn)` puts every color drawn through `fn` (0xRRGGBB in and out):

- **Theme colors.** The theme service keeps the theme's colors, with the program's OSC changes, as they were set (`baseColors`, which OSC queries report), and shows them through `fn` (`colors`: the 256-color palette, foreground, background, cursor, cursor accent, selection).
- **Cell colors.** The cell color resolver (WebGL), the DOM row factory and the canvas overlay put true color cells (SGR 38;2, 48;2, 58;2) and decoration colors through it, before inverse and selection.
- **Cost.** Each transform's results are kept in one direct-mapped table of 65,536 slots, shared by every terminal given the same function (no cliff, nothing allocated on a hit). A new transform fires the color change, so atlases and rows are made again.
- **A second terminal.** `programColors()` lists the slots a program set and still has, as set, so that Termpaper's mini split can be given them: the serializer that fills it writes no OSC.

A theme change still puts back the program's colors, as upstream.

### 26. Forced selection: Shift on the Mac, never the right button

**Files:** `browser/services/SelectionService.ts` (`shouldForceSelection`)

**Situation.** While a program reads the mouse, a modifier lets the user select text anyway. Termpaper also has a setting, "Shift+right-click goes to the program"; without it, its pane menu takes that click before xterm.

**Problem.** Upstream's modifier is Shift on Windows and Linux, but on the Mac only Option, and only with `macOptionClickForcesSelection`. It also kept a Shift+right press from the program, so the setting could not work.

**Solution.** Shift+drag selects on the Mac as elsewhere. Option+drag does too, as Termpaper sets that option. The right button is never forced, so the program gets it.

### 27. A paste carries no control characters

**Files:** `browser/Clipboard.ts` (`prepareTextForTerminal`)

**Situation.** A program that asks for bracketed paste gets pasted text between two markers, so that it does not run it as typed. A program can also set the clipboard, with OSC 52.

**Problem.** Text with `ESC [201~` in it ends the paste early, and what follows runs as if typed. With OSC 52, terminal output alone could put such text on the clipboard.

**Solution.** Every paste (xterm's own paste event and `paste()`) loses its control characters but tab, CR and LF: C0, DEL and C1, ESC among them. kitty, iTerm2 and Windows Terminal filter pastes the same way.

### 28. Cursor blink interval

**Files:** `common/services/OptionsService.ts`, `common/services/Services.ts`, `browser/renderer/shared/CursorBlinkStateManager.ts`, `addon-webgl/WebglRenderer.ts` (`_updateCursorBlink`), `browser/renderer/dom/DomRenderer.ts` (the blink animations), `browser/services/RenderService.ts`, `typings/xterm.d.ts`

**Situation.** Termpaper's blinking cursors (Settings > Focused Cursor > Blinking Vertical Line and Blinking Horizontal Line) blink 500 ms on, 500 ms off.

**Problem.** Upstream's blink interval is fixed: 600 ms in the WebGL renderer, and a period of 1 s in the DOM renderer's animations.

**Solution.** `cursorBlinkInterval` is how long a blinking cursor is shown, then hidden, in ms (a whole number, at least 1; 600 by default). The WebGL renderer's blink timer takes it, its blink manager made again at each option change, as upstream; the DOM renderer's animations last twice it, which makes their default period 1.2 s. A change of it refreshes the cursor's row.

### 29. Faint bar and underline cursors

**Files:** `common/Types.d.ts` (`CursorInactiveStyle`), `browser/renderer/shared/Constants.ts` (`FAINT_CURSOR_OPACITY`), `addon-webgl/RectangleRenderer.ts` (`updateCursor`, `renderCursor`), `browser/renderer/dom/DomRendererRowFactory.ts`, `browser/renderer/dom/DomRenderer.ts`, `browser/services/RenderService.ts`, `typings/xterm.d.ts`

**Situation.** Termpaper marks the cursor of a pane without the focus with a faint line (Settings > Unfocused Cursor > Faint Vertical Line, or Faint Horizontal Line, which is the default). Its Block outline, Invisible, Vertical Line and Horizontal Line are upstream's `outline`, `none`, `bar` and `underline`.

**Problem.** Upstream has no faint style. Its WebGL cursor pass would also get a faint cursor's alpha wrong over a transparent background, and a change of the inactive style showed only at the next change on the cursor's row.

**Solution.** Two values of `cursorInactiveStyle` draw in the cursor's color at 35% opacity: `'faintBar'` is the bar, `cursorWidth` wide; `'faintUnderline'` is the underline as upstream draws `underline` (a device pixel at the cell's foot in WebGL, a 1 px bottom border in the DOM renderer). The cursor pass blends as the overlay pass does (`ONE, ONE_MINUS_SRC_ALPHA` for alpha), so a faint cursor's alpha is its own; an opaque cursor draws as before. A change of the inactive style refreshes the cursor's row. Patch 28's interval times the underline's blink as the bar's: the WebGL blink timer is the same for every style, and the DOM renderer's underline animation has the same period.

### 30. The DOM renderer's cells on the WebGL renderer's grid

**Files:** `browser/renderer/dom/DomRenderer.ts` (`_updateDimensions`)

**Situation.** A pane can change between the DOM and WebGL renderers: its tab is hidden and the pane released, or a tab viewed on hover is drawn by the DOM renderer before its WebGL.

**Problem.** Upstream's DOM cells are the font's exact width (8.2 px where WebGL's are 8). Termpaper's hovered tab drew its letters spaced wider, then moved them as WebGL took over.

**Solution.** The DOM renderer's character width is floored to device pixels, as the WebGL renderer's is. Both have the same cell size, so a fit makes the same columns and a change of renderer moves no letter. The cost: each character keeps its cell on the whole-pixel grid, so a DOM-drawn pane, like a WebGL one, draws no ligatures (a font's joined pairs, as `=>` or `!=`), which upstream's DOM renderer could draw where the font's advance fit the cells.

### 31. The window's focus

**Files:** `browser/Terminal.ts` (the window's `focus` and `blur`), `browser/services/CoreBrowserService.ts` (`handleWindowFocus`), `browser/services/Services.ts`

**Situation.** A terminal shows a focused, blinking cursor while its textarea has the keyboard and the window has the focus.

**Problem.** WebView2 and WebKitGTK give the textarea no focus event when the window gets the focus with it already focused: focused while the window had none, or kept through a switch to another window. Upstream's blink timer, when made while the window had no focus (a pane's first options, a renderer made for a tab shown, any option change), started only at that event. The cursor was drawn focused and never blinked until an option changed: Termpaper's first shell, made from the launch window, showed a still line where Settings said Blinking Vertical Line.

**Solution.** At the window's focus, a terminal whose textarea is the page's focused element is focused as at the textarea's own event: its focus flag set, the cursor shown, the renderer told, its blink timer started. At the window's blur, the renderer is told. A focus report (DECSET 1004) is still sent at the textarea's own events alone.

### 32. Stop a program's reports

**Files:** `browser/Terminal.ts` (`resetReportModes`), `browser/Types.d.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts`

**Situation.** A program asks for mouse and focus reports, and is to turn them off when it ends.

**Problem.** One that is killed, crashes, or loses its ssh connection does not. Every mouse move then sent `ESC [ < 35 ; x ; y M` to the shell, which showed it as text. A reset written to the terminal would land behind output still queued, and could undo a mode asked for after it.

**Solution.** `resetReportModes()` stops the mouse and focus reports (as DECRST 9, 1000-1003 and 1004 would) and puts the mouse encoding (1005, 1006, 1015) back to the default, at once, without writing to the terminal. Termpaper calls it when the shell has the keyboard again and when the pane's process exits (`src/split-view.ts`).

### 33. Alternate scroll (DECSET 1007), declined with the mouse

**Files:** `common/Types.d.ts` (`IDecPrivateModes.alternateScroll`, `mouseDeclined`), `common/services/CoreService.ts`, `common/InputHandler.ts` (`setModePrivate`, `resetModePrivate`, `requestMode`), `browser/input/AlternateScroll.ts` (new), `browser/Terminal.ts` (the wheel listener)

**Situation.** Upstream makes the wheel over a buffer with no scrollback (the alternate screen) into arrow keys whenever the program takes no mouse reports, so that a pager scrolls by the wheel. DECSET 1007 (alternate scroll) is how a program turns that on or off.

**Problem.** Upstream knows no DECSET 1007. tmux with its default `mouse off` takes no mouse reports either, and hands every key on to its pane: the wheel walked the history of a shell at its prompt, and a command reading the terminal line by line (a build, `sleep`, `cat`) had the keys echoed as `^[[A` (`^[OA` in keypad mode).

**Solution.** 1007 is honored (set, reset, DECRQM), and on by default, as in Windows Terminal, VTE, kitty, Alacritty and Ghostty. A program that turns mouse reporting off (DECRST 9, 1000, 1002, 1003) on the alternate screen, as tmux does at its start, gets no arrow keys from the wheel until it leaves the alternate screen or sets 1007. A pager that says nothing of the mouse (less, man) still scrolls by the wheel (tests/alternate-scroll.test.ts).

### 34. Line feed content under and over the text

**Files:** `addon-webgl/WebglRenderer.ts` (`setContentLayers`, `_updateModel`), `addon-webgl/RectangleRenderer.ts` (`updateBackgrounds`), `addon-webgl/canvas/Types.ts` (`IContentCover`, `IContentLayers`), `addon-webgl/WebglAddon.ts`, `typings/addon-webgl.d.ts`

**Situation.** Content placed in the terminal's output can lie under or over the text in its rows (RFC 8.4).

**Problem.** The content is a frame under the terminal's canvas, where the cells' backgrounds hide it. The renderer did not know which cells content covers, nor which of their backgrounds the content is to replace.

**Solution.** `setContentLayers(layers)` gives the renderer the content over the viewport's cells. It is asked at each render (`cover()`, versioned, so a changed cover rebuilds every row) and told of changes between renders (`onChange`).

- **Background.** Under the text, a cell whose stored background matches the topmost item's mask (9.7.1's test, `maskMatches`, inverse ignored) is a hole: it gets no background rectangle, so the content shows. The selection, the block cursor and highlights are drawn there as overlays, as over a texture (patch 13). Any other covered cell draws its background over the content as an opaque rectangle, the default one included.
- **Glyph.** A covering item's `nf` hides the glyph (a space keeps decorations), but not under the block cursor.

With no cover nothing changes. Termpaper's pane draws its default background transparent while such content shows (`setTransparentBackground`, patches 7 and 11); the content's frame lies under the canvas (src/styles/panes.css).

### 35. Tinted line feed content

**Files:** `addon-webgl/WebglRenderer.ts` (`_captureBinding`, `_boundTexture`, `_texturesNow`), `addon-webgl/canvas/Types.ts` (`IContentCover.tint`, `textures`)

**Situation.** Content in the output can ask to be painted in the text's color (RFC 8.4 `tn`), as a tinted texture is.

**Problem.** Content is a page under the canvas, not a texture bound to cells, so the texture pass, which does the tinting, had nothing to draw for it.

**Solution.** The content cover gives each cell under a tinted item a virtual binding (a negative handle, the row and column offset in its rectangle) and the handle's texture (the page's last snapshot, stretched over the rectangle's cells, `tint` and `noFg`). A cell no texture binds takes it, and the texture pass draws it as a bound tinted cell (9.7.4): the snapshot's alpha in the cell's foreground color. Negative handles are looked up in the cover, the others in the canvas provider, so real bindings win.

### 36. The underline cursors under the font's underbar

**Files:** `addon-webgl/UnderbarCursor.ts` (new: `underbarInk`, `underbarTop`), `addon-webgl/RectangleRenderer.ts` (`updateCursor`)

**Situation.** The `underline` and `faintUnderline` cursors draw a line under the character.

**Problem.** Upstream draws it at the cell's foot, which a font with a deep descent (WSL's fallback monospace) puts well below the text.

**Solution.** The WebGL renderer draws their top just under the ink of `_`, measured once per font and size from a canvas, on the baseline the atlas draws glyphs on: a whole device pixel, kept within the cell. With no canvas to measure, it is the cell's foot, as upstream. The outline's bottom edge stays at the foot, and the DOM renderer (a tab viewed on hover before its WebGL) still draws its underline as a bottom border.

### 37. The cursor kept by a drawing of other rows

**Files:** `addon-webgl/WebglRenderer.ts` (`_updateModel`, upstream's body now `_updateModelRows`)

**Situation.** A renderer often draws only some rows: for a link's underline, or for Termpaper's follow-up drawing of row 0 under WSLg (`src/late-frames.ts`), where a drawing shows only once the next is drawn.

**Problem.** Upstream cleared the model's cursor at each update and set it again only from its own row, so a drawing of other rows alone drew no cursor until its row was drawn again. Under WSLg, that follow-up was the drawing a pane's click brought to the screen: the faint cursor went, and the focused one came only at a second click.

**Solution.** A model update of rows that do not hold the cursor updates the cursor's row too, when it is in the viewport, in the style and visibility of the moment (tests/xterm-cursor.test.ts). The DOM renderer keeps each row's own elements, and so its cursor.

### 38. Glyph alpha blended as coverage

**Files:** `addon-webgl/GlyphRenderer.ts` (constructor), `addon-webgl/RectangleRenderer.ts` (`renderCursor`)

**Situation.** Glyphs are drawn with soft edges, and Termpaper's canvas is transparent where a picture or a page shows behind it.

**Problem.** Upstream's `blendFunc(SRC_ALPHA, ONE_MINUS_SRC_ALPHA)` left a glyph edge of coverage a at alpha a² over a transparent default background, its color premultiplied by a. Over a light page behind the canvas, dark text looked thin, while a cell with its own opaque background looked right.

**Solution.** The standing blend state is `blendFuncSeparate(SRC_ALPHA, ONE_MINUS_SRC_ALPHA, ONE, ONE_MINUS_SRC_ALPHA)`, so an edge's alpha is its coverage. The cursor no longer puts the old state back.

### 39. A resize draws at once

**Files:** `browser/services/RenderService.ts` (`handleResize`)

**Situation.** A window resized every frame: a drag of its edge, or a window animated to a new size.

**Problem.** The WebGL renderer's resize sets its canvas's size, which clears it, and upstream drew the screen again only at the next animation frame. The resize comes from a ResizeObserver, after that frame's drawing and before its paint, so while the columns changed from frame to frame every frame was painted cleared: the text was gone until the resizing stopped.

**Solution.** The render service draws the whole screen as soon as the renderer has resized (unless the rendering is held, patch 23), and still asks for the usual refresh after (tests/xterm-resize-draw.test.ts).

### 40. Folded rows

**Files:** `common/buffer/Fold.ts` (new), `common/buffer/Buffer.ts` (`addFold`, `clearFolds`, `checkFolds`, the row maps, `resize`, `isCursorInViewport`), `common/buffer/Types.d.ts`, `common/buffer/BufferSet.ts` (`reset`), `common/CoreTerminal.ts` (`registerFold`, `onFoldsChanged`, `deleteLines`, `scrollToTop`, `scrollToBottom`, `scrollToLine`), `common/services/BufferService.ts` (`scrollLines`), `common/InputHandler.ts` (the dirty rows' refresh), `browser/Terminal.ts` (constructor, `cellAt`), `browser/Viewport.ts`, `browser/renderer/dom/DomRenderer.ts`, `browser/renderer/shared/SelectionRenderModel.ts`, `browser/services/SelectionService.ts`, `browser/Linkifier.ts`, `browser/AccessibilityManager.ts`, `browser/decorations/BufferDecorationRenderer.ts`, `browser/public/Terminal.ts`, `typings/xterm.d.ts` (`IFold`, `registerFold`, `onFoldsChanged`), `addon-webgl/WebglRenderer.ts` (`_updateModel`, `_updateModelRows`)

**Situation.** Command blocks fold a finished command's output to its command line, and unfold it again.

**Problem.** Upstream shows every buffer row from `ydisp` down: rows can only be hidden by removing them, and the buffer must keep them (`getLine`, serialization and search still read them).

**Solution.** `terminal.registerFold(marker, count)` hides `count` rows from `marker.line` from the display and returns an `IFold` (`marker`, `count`, `isDisposed`, `onDispose`); `dispose()` unfolds, and `onFoldsChanged` fires either way. Only rows of the normal buffer's scrollback fold (every row below `ybase`), so the screen, its cursor and its mouse reports never move: it is undefined on the alternate buffer, for a count below 1, for a row at or below `ybase`, or over another fold. `ydisp` stays a buffer row (off any fold); the buffer maps display rows to buffer rows (`displayRow`, `bufferRow`, `viewportLine`, `viewportY`, `displayLength`), and every place a viewport row became `ydisp + y` goes through it: scrolling and the scroll area's height count display rows, and both renderers, the selection, links, the cell under a point, decorations and the accessibility rows show or hit the rows the viewport shows. A fold disposes itself with its marker (its first row trimmed, or a clear), when a line is inserted into or deleted from its rows, on a reset, on a reflow (any change of columns), and when a resize or `deleteLines` leaves a row of it at or below `ybase`. A selection across a fold copies the folded rows too (tests/xterm-folds.test.ts).

### 41. The scrollback store's hooks

**Files:** `common/CircularList.ts` (`onWillTrim`), `common/buffer/BufferLine.ts` (`toScrollbackRecord`, `fromScrollbackRecord`), `common/buffer/Buffer.ts` (`prepended`, `prependScrollback`, `releaseScrollback`, `clearScrollback`, the trims told, `clear`, `resize`, the reflow's trim), `common/buffer/Types.d.ts`, `common/buffer/BufferSet.ts` (`reset`), `common/services/Services.ts` (`IScrollbackSink`), `common/services/BufferService.ts` (`scrollbackSink`), `common/InputHandler.ts` (ED 3), `common/CoreTerminal.ts` (`onScrollbackTrim`, `onScrollbackClear`, `onScrollbackPrepended`, `prependScrollback`, `releaseScrollback`, `prependedScrollback`), `browser/Terminal.ts` (the refresh), `browser/services/SelectionService.ts` (rows put back move the selection), `browser/public/Terminal.ts`, `typings/xterm.d.ts`

**Situation.** Termpaper keeps a pane's newest scrollback rows in the buffer and the older ones in a file on disk, read back when the user scrolls up into them, so an unlimited scrollback does not grow memory.

**Problem.** Upstream drops a row from the top with no word of it, and `onTrim` fires after the row is gone: a full buffer recycles the oldest row's object for the new one, so its cells are already overwritten. Nothing puts rows back above the top either, and a clear of the scrollback is not told.

**Solution.** The circular list fires `onWillTrim` before rows leave its start, while they are still the rows that go; the normal buffer turns them into scrollback records (JSON: the text, the wrap, the cells as base64, combined characters and underline styles; a link id and a texture binding are left out, as their registries free them with the row) and tells them through `onScrollbackTrim`. `prependScrollback(records)` puts records back at the top, the buffer growing by them, `ybase` and the view moved down by as many so the view shows the rows it did, markers and folds shifted by the insert and a selection moved with it; they are counted in `prependedScrollback`, trimmed first and untold when output fills the buffer, and dropped untold by `releaseScrollback()` or a resize. ED 3, a reset and a clear of the buffer fire `onScrollbackClear`. Undefined on the alternate buffer: nothing is put back while it is active (tests/xterm-scrollback-store.test.ts).

### 42. Unicode 11 widths

**Files:** `common/input/UnicodeV11.ts` (new, from `@xterm/addon-unicode11` 0.8.0), `common/services/UnicodeService.ts` (constructor)

**Situation.** Programs measure text with their C library's `wcwidth`, whose tables follow Unicode 9 or later, and full-screen programs place the cursor by those widths.

**Problem.** Upstream's default width table is Unicode 6, under which most emoji (📁, 📄, 🙂) are one column. A program counting them as two drew the rest of the line a column to the left, and its idea of the screen stopped matching the terminal's (issue #24). The addon that fixes it goes through `terminal.unicode`, which is proposed API, and would have to be loaded into every terminal (a pane's and its mini split's).

**Solution.** The unicode service registers the addon's Unicode 11 provider and makes it the active one; Unicode 6 stays registered, so `activeVersion = '6'` still works (tests/xterm-unicode-widths.test.ts).

## Not patched: the keyboard modes

xterm 5.5 knows neither win32-input-mode (DECSET 9001, which ConPTY asks for), nor the kitty keyboard protocol, nor modifyOtherKeys: Enter is CR whatever the modifiers (`common/input/Keyboard.ts`), so Ctrl+Enter and Shift+Enter reached a program as Enter. Termpaper reads the modes and encodes the keys itself (`src/keys/`), through the public parser hooks and the custom key handler, because a pane's keys come from two terminals (its own and its mini split's) and must go through its key page first (RFC 7.4). Nothing here changed for it, but Termpaper imports one internal module, `common/input/Keyboard` (`evaluateKeyboardEvent`, for a key's legacy bytes): a fork must keep it, or the fork can take the encoders in and give them a public API.
