# Sub-project C: Canvas examples

Design, 2026-10-19. Branch `canvas-examples`, cut from and merging into `rfc-consolidation`.

> Status: built. The set later grew to twelve curated programs, each in Python and C (viewer, rogue, player, banner, echo, drop, resume, sysmon, cube, calc, lantern, edit), with their pages in `examples/pages/`; [examples/README.md](../../examples/README.md) is current. `examples/c/parity.py` checks the two languages against each other.

## Goal

Four example programs that show what Termpaper's protocol can do and serve as readable reference code for client authors: an image viewer that shows three ways to put a picture in the terminal, a small roguelike drawn with a tile atlas, a video player with controls, and a banner in a tinted custom font. Each exists in Python and in C.

| | Sub-project | Depends on |
|---|---|---|
| A | Protocol core and line feed mode | done |
| B1 | Canvas address mode core | done |
| B2 | Canvas pages: blobs, input and drawHTML | done |
| B3 | Page lifetime: freeze or disappear | done |
| **C** | **Canvas examples** (this document) | B3 |
| D | Cleanup (`reference/designs/sub-project-d-backlog.md`) | C |

### Decisions

Made with the user while brainstorming:
- **Purpose:** showcase and reference. Each program is polished enough to demo (README screenshots or GIFs) and short enough to read in one sitting, and each exercises a distinct part of the protocol.
- **Languages:** all four in Python (using `clients/python`) and in C (using `clients/c/termpaper.h`).
- **Shared pages:** each example's canvas page (HTML and JavaScript) is written once, in `examples/pages/`, and used by both languages. Program logic is written per language.
- **Viewer:** one program with a mode switch: line feed content, a cached blob canvas, and a masked draw run.
- **Roguelike:** a small playable demo, one generated level.
- **Player:** controls (pause, seek, volume, mute), a status line, click to pause.
- **Banner:** a built-in tinted font, so big text takes the current colors and stays real text.

Assumptions (stated in brainstorming, not contradicted):
- No asset files: tiles and fonts are drawn procedurally by the pages; tests generate their own media.
- `examples/imgview.py` is removed, replaced by the viewer. `examples/canvas/` (per-feature check scripts) stays.

### Success criteria

1. Each example runs in Python and C on Windows (PowerShell, WSL bash) with the behavior below.
2. Each example degrades to plain text when the terminal lacks the protocol or consent is denied.
3. Each example survives Ctrl+Z and `fg` in bash (redraw at the cursor, B3) and ends by its lifetime.
4. The Python and C versions send the same protocol byte stream for the same inputs (checked by tests).
5. Every suite and GPU self-test scene passes; the user has run the live checklist (7.4).

### Out of scope

- Font files, playlists, multiple dungeon levels, inventory or combat beyond bumping.
- Recording the README GIFs (slots are left for the user).

## 1. Layout

```
examples/
  pages/                       shared canvas pages (HTML + JS, no assets)
    viewer.html  tiles.html  player.html  banner.html
  viewer.py  rogue.py  player.py  banner.py        Python
  c/
    viewer.c  rogue.c  player.c  banner.c          C
    build.bat  build.sh                            build all four, embedding the pages
    gen_pages.py                                   writes pages.h from pages/*.html
  README.md
```

- Python reads `examples/pages/<name>.html` at run time, relative to the script.
- C embeds the pages at build time: `gen_pages.py` writes `pages.h` (each page as a C string), so the binaries run from any folder. `pages.h` is generated, not committed.
- Every program: `--help`; exits 0 on success, 1 on a usage or file error with a one-line message on stderr; restores the terminal on every exit path (the clients already do).
- Lifetimes: viewer, player and banner `l=f` (freeze); roguelike `l=r` (disappear).

## 2. Viewer (`viewer.py`, `viewer.exe`)

```
viewer [--mode text|canvas|mask] [--rows N] <image>      default mode: canvas
```

- The image is read as bytes and decoded by the page, so any format WebView2 shows works (PNG, JPEG, GIF, WebP, SVG, AVIF); no image library is needed. The page reports the decoded size, or a decode error, as a page event.
- Rows default to the picture's aspect ratio at the pane's width, from the terminal's reported cell size; `--rows` overrides.
- **`text`** (RFC 8, line feed content): one `c` item whose HTML is an `<img>` of the bytes as a `data:` URL, then its row line feeds. No handshake; output-only scope.
- **`canvas`** (RFC 9.2, 9.3, 9.5, 9.9): a handshake scope; the image as a blob (cached by hash, so a rebuild resends it by reference); a canvas whose page draws the blob scaled to fit; one texture; one `dr`.
- **`mask`** (RFC 9.4, 9.7.1, A.3): the same canvas and texture with `m` set to a background color, drawn with a `d` run over cells printed as spaces on that color. Inside the picture's area the program prints a caption box and a border in ordinary text, which shows text and image sharing cells.
- After the picture, one text line: file name, pixel size, mode.

## 3. Roguelike (`rogue.py`, `rogue.exe`)

- **Screen:** a map of up to 60×20 cells (smaller panes get a smaller map), and two text status lines under it (HP, depth, messages). The program redraws in place each turn.
- **Tiles:** `tiles.html` draws a procedural pixel-art atlas once: floor, wall, door, stairs, water, player, three monsters, three items, each 16×16 at device scale. One `td` with `g` defines the atlas as a grid of textures. The map is printed as ASCII (`#`, `.`, `+`, `>`, `~`, `@`, `g`, `o`, `r`, `!`, `$`, `?`) inside a glyph run (`d` with `u=`, RFC 9.4), which maps each character to its tile. Copying the map gives the ASCII; a terminal without the protocol shows the ASCII.
- **Field of view:** remembered cells out of sight use SGR faint, which the tile drawing respects; unexplored cells are blank.
- **Game:** one generated level of rooms and corridors; arrow keys or `hjkl` move, `.` waits, `q` quits; bumping a monster attacks it; three to five wandering monsters; two or three items picked up by walking over them; the stairs end the game with a score. About 300–400 lines per language.
- **Input:** keys from stdin in raw mode (the clients' reader). The map's texture has `in`; a click on a tile arrives as a page event, and the status line says what is there ("You see: a goblin"). Clicks never move the player.
- **Lifetime:** `l=r`: it disappears on exit, and its rows collapse at the next prompt where the shell allows it. On Ctrl+Z the map vanishes; on `fg` it is drawn below the prompt.
- **Fallback:** without the protocol it plays in ASCII with SGR colors.

## 4. Player (`player.py`, `player.exe`)

```
player [--rows N] [--loop] <video file>
```

- **Delivery:** the file as a blob of type `video/mp4` or `video/webm` (by extension), cached by hash, streamed in parts with heartbeats between them (B2). `player.html` plays it into its canvas, letterboxed. The canvas is the pane's width at the video's aspect ratio, capped at two thirds of the pane's height, shown with one `dr`.
- **Controls:** space pauses and plays; ←/→ seek 5 s; ↑/↓ change the volume; `m` mutes; `q` quits. The program sends each as an `x` message. The texture has `in`, so a click on the picture toggles pause.
- **Status line:** one text line under the picture, redrawn in place, for example `▶ 0:42 / 2:13  vol 80%  muted`. The page sends `time` events about four times a second and `ended` at the end. With `--loop` it loops; otherwise it stops on the last frame and the program exits.
- **Sound:** Termpaper's window audio rules apply. When the page reports it is blocked by a muted window, the status line says `window muted`.
- **Lifetime:** `l=f`: freezes on the last frame shown. After Ctrl+Z and `fg`, a new copy is drawn at the cursor, the blob is resent by reference, and playback resumes at the time it had reached.
- **Errors:** an unsupported codec makes the page send an `error` event; the program prints the reason and exits 1.

## 5. Banner (`banner.py`, `banner.exe`)

```
banner [--height 3|4|6] [--style block|outline|shadow] [--color C1[,C2]] [--rainbow] <text>
```

- **Font:** `banner.html` draws a procedural font for printable ASCII (32–126) into a glyph atlas, in three styles: `block` (a chunky pixel face), `outline` (its edges), `shadow` (with a drop shadow). Each letter is two to four columns wide and `--height` rows tall.
- **Tint:** the glyph textures have `tn`: the atlas alpha is coverage, painted in the cell's foreground color. The banner therefore follows the terminal's colors and theme, and the program's SGR colors: `--color` one color or a top-to-bottom gradient of two; `--rainbow` per letter. Bold and inverse apply.
- **Real text:** each letter's first cell holds the character itself and its other cells hold spaces; each letter is drawn by a `d` run over its block of cells, from a texture per glyph defined once and reused. Copying the top row gives the text, spaced; search finds the letters.
- **Wrapping:** long text wraps at word boundaries to the pane's width.
- **Lifetime:** `l=f`; banners are output that stays. Later banners in the same process reuse the atlas.
- **Fallback:** without the protocol it prints the same font in block characters (`█`, `▀`, `▄`).

## 6. Pages

Each page uses only the page interface from B2 (`termpaper.on`, `termpaper.send`, `termpaper.blob`, canvas drawing, `drawHTML` where useful) and the events above. Pages are deterministic: the same inputs draw the same pixels, so tests can check them.

## 7. Testing

### 7.1 Python

A dry-run test per program against the client's fake terminal: the exact messages for each mode and lifetime; the redraw at the cursor after a resume; input handling (a key reaches the game, a click event reaches the inspect line, a control key reaches the player page); the fallback output; error exits.

### 7.2 C

`examples/c/build.bat` and `build.sh` build all four (now all twelve). A harness runs each against a fake terminal and compares its byte stream with the Python version's for the same scripted inputs, so the two languages stay in step. Run on Windows (MinGW) and in WSL (gcc).

### 7.3 GPU self-test

A scene per page in the real app: the tile atlas has distinct opaque tiles; the glyph atlas has coverage where letters are and none elsewhere; the player page shows a frame of a generated test clip; the viewer page shows the decoded pixels of a generated image. Fixed scene names.

### 7.4 Live checklist (user, release build)

Each example in WSL bash and PowerShell: its controls; Ctrl+Z and `fg` in bash; ending (freeze or disappear); the fallback, by running each in a terminal without the protocol (for example Windows Terminal) and in Termpaper with consent denied (Deny on the consent bar).

### 7.5 Docs

`examples/README.md`: a section per example (what it shows, how to run it in each language, the RFC sections it uses), with a slot for a screenshot or GIF.

## 8. Risks

- **Byte-for-byte parity** between Python and C may be brittle (key order, Base64 line breaks, timing of heartbeats). The comparison normalizes heartbeats and compares message sequences, not timing.
- **Keyboard input on Windows** goes through ConPTY with VT input (fixed after B2); arrow keys arrive as VT sequences in both clients.
- **Video codecs** depend on WebView2's codecs; tests use a generated WebM (VP8) clip, which WebView2 always plays.
