# Examples

Twelve programs that show what Termpaper's protocol can do, each in Python and in C, and each short enough to read in one sitting. Their pages are written once, in `examples/pages/`, and both versions send them. For the same input the two versions send the same bytes: `examples/c/parity.py` checks that.

| Example | What it shows | RFC |
|---|---|---|
| [viewer](#viewer) | A picture three ways: line feed content, a blob drawn by a canvas page, a masked draw run | 8, 9.2-9.5, 9.7.1, 9.9 |
| [rogue](#rogue) | A roguelike drawn from a tile atlas, as ASCII that copies as text | 9.3.2, 9.4, 9.8, 9.11 |
| [player](#player) | A video player with controls and a status line | 7.2, 9.9-9.11 |
| [banner](#banner) | Big letters in a tinted font that stay real text | 9.3, 9.4, 9.7.4 |
| [echo](#echo) | Keys typed into a page go to the program and back | 7.2, 7.4, 8 |
| [drop](#drop) | Files dropped on a page reach the program; pictures and videos show | 7.2, 7.2.1, 7.5, 8 |
| [resume](#resume) | A page rebuilt from the program's state after its scope lapses | 6.5, 6.6, 7.2, 8.5 |
| [calc](#calc) | A calculator page that sends each answer to the program | 7.2, 7.4, 8 |
| [cube](#cube) | A WebGL cube that turns by itself and freezes as a still | 8, 8.5 |
| [sysmon](#sysmon) | CPU and memory charts whose history the program owns | 5.4, 7.2, 8, 8.5 |
| [lantern](#lantern) | A maze game drawn from a tile atlas whose page claims its keys without a click | 7.2, 7.4, 9.3.2, 9.4, 9.8 |
| [edit](#edit) | A text editor: the page edits, the program owns and saves the file | 7.2, 7.3, 7.4, 8 |

**Python.** Install the client once (`pip install -e clients/python`; WSL needs it too, in its own Python), then run `python examples/<name>.py` (in WSL, `python3`).

**C.** `examples\c\build.bat` (Windows, MinGW gcc) or `sh examples/c/build.sh` (WSL or Linux, `cc`) generates the pages header, builds them all into `examples/c/out/` with the pages built in, then runs the parity check (`examples/c/parity.py`), which runs every scenario against both versions and fails if they send different bytes. The programs then run from any folder: `examples/c/out/<name>` (`.exe` on Windows).

Every program takes `--help`, exits 0 when it is done, and exits 1 with one line on stderr (`name: message`) when its arguments or its file are wrong. Outside Termpaper, or when content is denied, each prints plain text instead.

**Consent.** Settings' *Allow Page Content* decides whether a pane shows content. Under Always, every example shows its content at once. Under Ask First, the default, the consent bar asks once each time a program runs: rogue, lantern, the player, echo, drop, resume, calc, cube, sysmon, edit and the viewer in `canvas` and `mask` modes wait for you to click **Allow** (Deny prints the plain text); the banner and the viewer in `--mode text` open an output-only scope, which cannot hear the answer, so they send their content anyway and the pane holds it, unshown, until you answer: Allow shows it, and Deny shows only their text (the banner's letters as plain characters, or the file's name and size), the rows left blank going at the next prompt where the shell allows it (see the usage guide's *When a program ends*). Under Ignore, every example prints its plain text.

The other programs in this folder place line feed content one feature at a time ([below](#placing-line-feed-content)); `glamify.py` runs other programs in a terminal of its own and hands their Termpaper messages on (`on_foreign`); `hello-world.tans` is a raw capture you can `cat` (or `type`) into a pane. [`canvas/`](canvas/README.md) holds the per-feature visual checks for canvas address mode.

## viewer

Usage: `viewer [--mode text|canvas|mask] [--rows N] <image>`. Shows a picture three ways, chosen with `--mode` (default `canvas`):
- **text**: line feed content (RFC 8). One `c` item whose HTML is an `<img>` of the file as a `data:` URL, then its rows. No handshake: an output-only scope.
- **canvas**: the file goes to a canvas page as a blob (RFC 9.9); the page decodes it and draws it scaled to fit (9.2), and one texture (9.3) and one `dr` (9.5) show it.
- **mask**: the same canvas and texture with `m=4` (9.7.1), drawn by a `d` run (9.4) over cells printed as blue spaces. The border and the caption box inside the picture are ordinary text on the default background: text and picture share the area.

The page decodes the file, so anything WebView2 shows works: PNG, JPEG, GIF, WebP, SVG, AVIF, BMP. Canvas and mask modes first ask a 1 x 1 canvas whose page only decodes the picture for its size (the blob stays with the terminal, so the real canvas gets it by reference); text mode reads the size from the PNG, GIF or JPEG header and uses 12 rows for other types. The picture takes the pane's width at its aspect ratio; `--rows N` (1 to 1000) sets its height instead. After the picture, one line says `NAME  WIDTHxHEIGHT  MODE`. The canvas freezes when the program ends (`l=f`, 9.8), so the picture stays in the scrollback. It finishes in under a second, so there is little time to suspend it. A file whose type it does not know, or that it cannot read or the terminal cannot decode, ends with one line on stderr and status 1. Without the protocol it prints `NAME  N bytes  (this terminal cannot show pictures)`.

```
python examples/viewer.py photo.png
python examples/viewer.py --mode mask --rows 12 photo.jpg
examples/c/out/viewer --mode text photo.webp
```

*(GIF to come: the three modes, one after another.)*

## rogue

Usage: `rogue [--seed N]` (`N` up to 9 digits). A small roguelike on one generated level: walk to the stairs (`>`), picking up potions (`!`), gold (`$`) and scrolls (`?`), and fight goblins (`g`), orcs (`o`) and rats (`r`) by walking into them. Arrow keys or `h` `j` `k` `l` move, `.` waits, `q` quits; `--seed N` plays the same level again. The game ends with a line such as `You take the stairs down. Score N.`, `You die. Score N.` or `You leave the dungeon. Score N.`

The tiles are pixel art a canvas page draws (no image files), one grid of textures (`td` with `g`, RFC 9.3.2). The map is printed as ASCII inside glyph runs (`d` with `u=32`, 9.4), which turn each character into its tile: copying the map gives the ASCII, and a terminal without the protocol shows it, in color, with the keys read from stdin. Cells you remember but cannot see are printed faint and drawn from a dimmed copy of the tiles. Under the map are two lines: a status line (`HP 12/12  Depth 1  Gold 0  Kills 0`; in a pane narrower than 35 columns the short form `HP 12/12 D1 $0 K0`) and a message line cut to the map's width. Clicking a tile (an interactive texture, 9.11) says what is there (`You see: a goblin.`, or `You remember: ...` for a faint one); it never moves you. The canvas is `l=r` (9.8): it disappears when the game ends, and on Ctrl+Z; after `fg` the map is drawn again below the prompt.

```
python examples/rogue.py
examples/c/out/rogue --seed 42
```

*(GIF to come: a few moves, a click on a goblin, the stairs.)*

## player

Usage: `player [--rows N] [--loop] <video file>`. Plays an `.mp4`, `.m4v` or `.webm` file: space pauses and plays, left and right seek 5 s, up and down change the volume by 10%, `m` mutes, `q` quits, and a click on the picture pauses and plays. `--loop` plays it again at the end; `--rows N` sets the picture's height (it is at most two thirds of the pane's rows otherwise).

A status line under the picture shows the state, for example `▶ 0:42 / 2:13  vol 80%  muted` (`||` instead of `▶` while paused). It is cut to the pane's width, never wrapping: the last parts go first (`sound blocked`, `muted`, then the volume).

The file goes to the page as a blob (RFC 9.9), streamed in parts with heartbeats between them, and cached by hash: a rebuild sends only a reference. The program sends each control as an `x` message (7.2), and the page reports its time about four times a second. Sound follows Termpaper's window rules: until you click the sound icon on the picture, the video plays muted and the status line says `sound blocked`; a muted window shows no icon. The canvas is `l=f` and freezes on the last frame shown; after Ctrl+Z and `fg` a new copy is drawn at the cursor and plays on from where it was (time, pause, volume and mute are sent back). A file it cannot read or play ends with one line on stderr (`player: cannot read NAME` or `cannot play NAME: ...`) and status 1. Without the protocol it prints `NAME  N bytes  (this terminal cannot play video)`.

```
python examples/player.py clip.webm
examples/c/out/player --loop --rows 15 movie.mp4
```

*(GIF to come: pausing, seeking and the status line.)*

## banner

Usage: `banner [--height 3|4|6] [--style block|outline|shadow] [--color C1[,C2]] [--rainbow] [--] <text>`. Prints text in big letters in a font the page draws (defaults: `--height 3`, `--style block`). The glyph textures are tinted (`tn`, RFC 9.7.4): their alpha is coverage, painted in each cell's foreground color, so the banner takes the terminal's colors and theme, bold and inverse, and the program's own SGR colors: `--color red` (or `#rrggbb`; names are red, green, yellow, blue, magenta, cyan, white), two colors for a top-to-bottom gradient (`--color red,#00ff80`), or `--rainbow` for a color per letter (not together with `--color`). Several words are joined with spaces; after `--` every word is text, even one that starts with `-`.

Each letter's first cell holds the letter itself and the rest of its block holds spaces, drawn by one `d` run (RFC 9.4) from a texture per glyph, defined once and reused. Copying the top row gives the text back, and search finds it. The face covers printable ASCII; Latin (including accented letters such as é), Greek and Cyrillic letters outside it are drawn as `?` but keep their own character in the first cell, so they copy back too; any other character (wide, combining, control) is a plain `?`. Long text wraps at spaces to the pane's width. The scope is output-only and the canvas freezes (`l=f`, 9.8), so banners stay in the scrollback. Without the protocol (or with consent denied) the same letters print in block characters.

```
python examples/banner.py --rainbow "Hello, world!"
examples/c/out/banner --height 6 --style shadow --color cyan Termpaper
python examples/banner.py -- -h
```

*(GIF to come: the three styles and a gradient.)*

## echo

Usage: `echo`. A page of line feed content (RFC 8), four rows tall, that sends each key typed into it to the program, which sends it back for the page to show (`echo #3: a`). The page has first focus (7.4), so keys reach it without a click; it claims every key but Ctrl+C. Both ways are `x` messages (7.2): the page sends `ready` once loaded and `key {key}` for each key, and the program answers `hello` and `echo {count, key}`. Keys the page leaves, typed to the program, are echoed too. `q` quits, as do Ctrl+C and the terminal ending the item (`closed`, 7.3); the program then prints `N keys echoed.` and the page freezes. Without the protocol (or with consent denied) it echoes the keys typed as text, one line each (`key 1: a`; arrows as `up`, `down`, `left`, `right`, controls as `?`).

```
python examples/echo.py
examples/c/out/echo
```

*(GIF to come: keys typed and echoed.)*

## drop

Usage: `drop`. A page of line feed content, twelve rows tall, to drop files on. The page runtime (RFC 7.5) reads each file dropped on it and sends it to the program as the terminal's event `@drop` (7.2.1): its name, size, type and contents in Base64. The program prints a line for each (`photo.png  48213 bytes  image/png`) and answers with an `x` message (7.2): `show`, with the file, for a picture or a video, which the page then shows (a video plays muted, looping), or `info` for any other file, whose name, size and type the page shows. A file over 7.5 MiB is not sent: the page says `Not sent: ...`. `q` quits, as do Ctrl+C and the terminal ending the item; the program prints `N files received.` Names and types are printed safely (controls as `?`, cut at 200 characters). Without the protocol (or with consent denied) there is nothing to drop on, and it prints `This terminal cannot take dropped files.`

```
python examples/drop.py
examples/c/out/drop
```

*(GIF to come: a picture, a video and a text file dropped.)*

## resume

Usage: `resume [--interval MS] [--count N]`. Counts up on a page of line feed content (RFC 8), three rows tall: once a second, or every `--interval` milliseconds (10 to 60000), until `q`, Ctrl+C, the terminal ending the item, or the count `N` (`--count`, 1 to 999999999). The page keeps nothing: each count comes from the program as an `x` message (7.2), `state {count, rebuilds}`. The client's heartbeat checks that the terminal holds what was sent (the state hash, 6.5). Stop it with Ctrl+Z long enough and the scope lapses (6.6); after `fg` the client opens a new scope and sends the page again, the program prints `Rebuilt in a new scope at count N.` and sends its count, and the page carries on from there, its rebuilds counted. The page is `l=r` (8.5): it goes when the program ends, which prints `Stopped at N.` Without the protocol (or with consent denied) the count prints as text, on one line.

```
python examples/resume.py
examples/c/out/resume --interval 250 --count 40
```

*(GIF to come: Ctrl+Z, a wait, `fg`, and the count carrying on.)*

## calc

Usage: `calc [--rows N]`. A scientific calculator, a page of line feed content (RFC 8) ten rows tall (`--rows`, 1 to 1000). The page works out each expression itself, with a recursive descent parser (no `eval`: the page's CSP forbids it), and sends `result {expression, answer}` to the program as an `x` message (7.2); the program prints `  7+8 = 15`. The page has first focus (7.4): its buttons work on the first click, and it claims the calculator's keys (digits, `+ - * / ^ ( ) .`, Enter, Backspace, Delete) without a click; the keys it leaves go to the program. `q` quits, as do Ctrl+C and the terminal ending the item (`closed`, 7.3); the page then freezes. Without the protocol (or with consent denied) the program is the calculator: type an expression (`+ - * / ^ ( )`, `sin cos tan log ln sqrt`, `pi`, `e`) and Enter, and it prints the answer to 12 digits, or `Error`; `q` on an empty line quits.

```
python examples/calc.py
examples/c/out/calc --rows 12
```

*(GIF to come: 7+8 clicked, then 2*3 typed.)*

## cube

Usage: `cube [--rows N] [--speed PERCENT]`. A cube drawn with WebGL, a page of line feed content (RFC 8) ten rows tall (`--rows`), turning by itself at `--speed` percent (0 to 1000; 0 holds it still at a fixed angle, so a still is always the same picture). The program sends the page once, the speed in its `CONFIG`, and nothing more: the page keeps its own clock. `q`, Ctrl+C or the terminal ending the item ends it, and the item freezes as a still of the last frame (8.5). Without the protocol (or with consent denied) it prints a cube drawn in text.

```
python examples/cube.py --rows 15
examples/c/out/cube --speed 300
```

*(GIF to come: the cube turning, then Ctrl+C and its still.)*

## sysmon

Usage: `sysmon [--interval MS] [--count N] [--samples FILE]`. The CPU's load and the memory in use as two charts, a page of line feed content (RFC 8) five rows tall. The program reads them once a second (`--interval`, 10 to 60000 ms: Windows, Linux and macOS), or takes them from a file (`--samples`: a line each, the CPU and memory percent, 0 to 100 with one decimal at most; it stops at the file's end), and sends each reading as an `x` message (7.2), `sample {sample, keep}`. The program owns the history: one reading per column of the pane, which it hears through a metadata subscription (`ms`, 5.4), and it sends all of it (`history {samples, keep}`) once the page has loaded, so a page made again after a rebuild shows it all. The page is `l=r` (8.5). `q`, Ctrl+C, `--count N` or the terminal ending the item stops it; it prints `Stopped after N readings.` Without the protocol (or with consent denied) each reading prints as a line (`cpu  12.5%  memory  40.0%`).

```
python examples/sysmon.py
examples/c/out/sysmon --interval 250 --count 40
```

*(GIF to come: the charts filling, then the pane made narrower.)*

## lantern

Usage: `lantern [--seed N] [--tick MS] [--step]`. An original maze game: carry the lantern (`@`) through a hedge maze and gather every spark (`*`) while shades (`&`) drift after you. A shade that reaches you snuffs one of your three wicks and everyone goes back to their starts; with no wick left the game ends. An oil flask (`o`) makes the lantern flare for 16 ticks: the shades shrink back (`%`), move at half speed and turn away from you, and one you touch flees to its hollow for a few ticks (50 points; a spark is 10, a flask 25). Clear the hedge garden and the orchard follows; clear that and the game ends. Arrow keys or `w` `a` `s` `d` steer (the lantern keeps going until a hedge stops it), `q` quits. The game moves on a clock, `--tick` milliseconds a step (20 to 2000, default 180), started by the first move; with `--step` it moves one tick per key instead (`.` waits), which is what the scripted runs use. `--seed N` repeats the shades' wandering. The game ends with `Every spark is gathered. Score N.`, `Your lantern goes out. Score N.` or `You set the lantern down. Score N.`

As in rogue, the tiles are pixel art a canvas page draws (one grid of textures, `td` with `g`, RFC 9.3.2), and the maze is printed as ASCII inside glyph runs (`d` with `u=32`, 9.4): it copies as text, and plays in colored ASCII without the protocol, with keys read from stdin. Under the maze are a status line (`Score 120 Wicks 3`, with `Lit N` while the lantern flares) and a message line. The page has first focus (7.4): it claims the game's keys without a click and passes each on to the program as a page event (`key`, 7.2); the keys it leaves reach the program as typed. The canvas is `l=r` (9.8): it disappears when the game ends, and on Ctrl+Z; after `fg` the maze is drawn again below the prompt.

```
python examples/lantern.py
examples/c/out/lantern --seed 42 --tick 120
```

*(GIF to come: a flask drunk, a shade banished, a wick lost.)*

## edit

Usage: `edit [--rows N] FILE`. A text editor on a page of line feed content (RFC 8), 20 rows tall (`--rows`, 1 to 1000). The program owns the file: it reads it (UTF-8 text up to 1 MiB; a `FILE` that does not exist yet is made on the first save), sends the page its text once the page has loaded (`load`, after `@loaded`, 7.2), and writes what the page sends. The page owns the editing: a text area with its own cursor, selection, scrolling, clipboard and undo; Tab inserts a tab, and the bar under it shows the file's name, `Ln`/`Col`, `modified` and the last message. The page has modal focus (7.4): a click gives it the keyboard, Escape gives it back. Ctrl+S sends the whole text (`save`); the program writes it with the file's own line ends (CR LF if the file had any) and answers `saved {ok, message}`, which it also prints: `Saved notes.txt: 12 lines.`, or why not (`Could not save notes.txt.`). The page says `dirty` when it first has unsaved changes. Ctrl+Q, or `q` typed at the terminal once Escape gave the keyboard back, quits; with unsaved changes the first asks again. Ctrl+C and the terminal ending the item (`closed`, 7.3) end it at once. It ends with `Closed notes.txt.` (or `; its unsaved changes are lost.`). A file it cannot read, that is not UTF-8 text (or holds a NUL), or is over 1 MiB ends it with one line on stderr and status 1. Unsaved changes live only in the page: when the scope lapses (Ctrl+Z) the page is loaded again from the file. Without the protocol (or with consent denied) it prints the file with line numbers and says that editing it needs Termpaper.

```
python examples/edit.py notes.txt
examples/c/out/edit --rows 12 notes.txt
```

*(GIF to come: a click, some typing, Ctrl+S, Ctrl+Q.)*

## Placing line feed content

Short Python programs, one feature each, for line feed content's rectangle, rows, order and blending (RFC 8.2 to 8.4). Each states its keys in its docstring; `clients/python/tests/test_examples_placement.py` checks what each sends.

| Example | Shows | Keys |
|---|---|---|
| `footer.py` (and `c/footer.c`) | A 3-row status bar over the program's latest output, updated by `x` | `ct=end(2), cb=end(0), reserve=False, over=True, lifetime="r"` |
| `backdrop.py` | A chart under the whole span as it prints; presses over it still select text | `cb=end(0), reserve=False`, `accepts` without buttons |
| `badge.py` | A badge at a line's right end, as wide and tall as its page | `cb=None, cl=None, reserve=False, over=True` |
| `fitted.py` | A page of a stated size (`termpaper.setSize`) fitted into 6 reserved rows, aligned left | `cb=5, scale="fit", justify="lc"` |
| `masked.py` | A page under a colored status bar: `m=d` (the bar hides it), then `m=*` (the bar's color is transparent; its text stays) | `mask="d"`, `mask="*"` |
| `nofg.py` | A frosted panel that hides the text under it | `no_fg=True` |
| `tinted.py` | An icon painted in each cell's color | `tint=True` |
| `longlog.py` | A page as tall as a long output, drawing only `termpaper.view` | `cb=end(0)` |

## Live checks

Use a release build of Termpaper. Run each example in Python and in C, in a WSL bash pane (`python3 examples/<name>.py`, `examples/c/out/<name>` after `sh examples/c/build.sh`) and in a PowerShell pane (`python examples\<name>.py`, `examples\c\out\<name>.exe` after `examples\c\build.bat`). Record each result. Use any local picture and video for the files below (the player wants an `.mp4` or `.webm`; use your own, or make a short test clip).

| Check | How | Expected |
|---|---|---|
| viewer, three modes | `viewer.py <a PNG with transparency>` with `--mode text`, `canvas`, `mask`; then a JPEG, an SVG and a GIF | The picture at the pane's width; transparent parts show the terminal's background; in mask mode the border and caption are text over the picture; each leaves a still in the scrollback |
| viewer, a bad file | A `.txt` file, a missing file, `--mode x` | One line on stderr, status 1, no leftover picture |
| rogue controls | Arrow keys and `hjkl`; walk into a monster; pick up each item; click a tile, then press arrow keys without pressing Escape; run again in a pane narrower than 35 columns | Moves and fights work; a click says what is there and never moves you; keys keep working after a click; a pane under 35 columns shows the short status line `HP 12/12 D1 $0 K0` |
| lantern | Run it and steer with the arrows and `w a s d` without clicking; drink a flask and touch a shade; let a shade catch you; run `--step` and press `.` | The game's keys move the lantern with no click and never reach the shell; a flaring lantern banishes the shade; a catch costs a wick and resets the maze; with `--step` each key is one tick |
| player controls | Space, left, right, up, down, `m`, a click on the picture; first unmute the window (right-click, Mute Window Audio; new windows start muted and show no icon), then click the sound icon; then mute the window again the same way and run it again | Each control works and the status line follows; sound starts after the icon is clicked; in a muted window the line says `sound blocked` |
| player, unlock while paused | Unmute the window first (right-click, Mute Window Audio). With sound blocked, pause the video (space), then click the sound icon | Sound unlocks. Known quirk to record: the click may resume a video you paused while it was blocked; note whether it does |
| banner | Each style and height, `--color` with one and two colors, `--rainbow`, a long text; select and copy the top row; change the theme (Settings: Background color, Default text color) | Letters in the cell colors, real text when copied, wrapped at spaces; the theme change recolors them |
| banner never freezes empty | Run `banner.py` many times in a row, and once with a long text, at the first run after opening a pane | Each banner shows its letters when it ends; no run leaves a blank frozen area where letters should be |
| banner, copy back | Banner with `Café` (and a Greek or Cyrillic word); select the top row and paste it | The pasted text is the typed text, the é included |
| echo | Type letters, arrows and Enter into the page without clicking it; then `q`. In a new pane, Deny, and type | Each key shows `echo #N: KEY` on the page; `q` prints `N keys echoed.`; denied, each key prints on a line of its own |
| drop | Drop a PNG, a short video, a text file, and a file over 8 MB on the page; then `q` | The picture shows, the video plays muted; the text file's name, size and type show on the page; the large one says `Not sent: ...`; each file sent prints its line |
| calc | Click 7, +, 8, = without clicking the page first; then type `2*3` and Enter at the terminal; then `q`. In a new pane, Deny, and type `sqrt(16)` and Enter | Each answer prints (`7+8 = 15`, `2×3 = 6`); denied, the program prints `sqrt(16) = 4` |
| edit | Run it on a copy of a text file with CR LF line ends; click the page, type, use the arrows, Shift to select, Tab; Ctrl+S; then type more and Ctrl+Q twice. Then run it on a name that does not exist, Ctrl+S, and Escape then `q`. In a new pane, Deny | Typing needs the click first; Ctrl+S prints `Saved NAME: N lines.` and the file keeps CR LF; the first Ctrl+Q with unsaved changes asks again; the new file is made; denied, the file prints with line numbers |
| cube | Run it, then Ctrl+C; run `--speed 0` | The cube turns, then stays as a still; with speed 0 it is still from the start |
| sysmon | Run it for a few seconds; make the pane narrower, then wider; then `q` | The charts and the figures follow the machine's load; the history keeps one reading per column; the page goes at the end |
| resume, lapse (WSL bash only) | Run `resume.py`, press Ctrl+Z, wait 15 s, then `fg` | The page goes on Ctrl+Z; after `fg` it is drawn again, `Rebuilt in a new scope at count N.` prints, and the count goes on from N |
| Ctrl+Z and `fg` (WSL bash only) | Player and rogue only (the viewer and banner finish in under a second); no Escape needed: their pages have first focus and never take the keyboard | On Ctrl+Z the player stays as a still of its last frame and the map vanishes; after `fg` each is drawn again below the prompt (the player plays on from where it was) |
| Ending | Quit the player and rogue (`q`, the end of the video, Ctrl+C); let the viewer and banner finish | The player freezes on its last frame; the map disappears, and in WSL or SSH its rows collapse at the next prompt (in PowerShell they stay); the viewer and banner leave stills when they finish |
| No protocol | Run each in Windows Terminal | Plain text: the viewer and player print the file's name and size, the map plays in colored ASCII, the banner prints in block characters |
| Consent asked | With Settings' Allow Page Content set to Ask First, open a new pane and run each; click Allow on the consent bar | Rogue, the player and the viewer (`canvas`, `mask`) wait at the bar and then run as usual; the banner and `viewer --mode text` show nothing until Allow, then their pages |
| Consent denied | In a new pane, run each and click Deny on the consent bar | The same plain text as without the protocol |
| One normal launch | Start the release exe (`src-tauri/target/release/termpaper.exe`, or the one in your `CARGO_TARGET_DIR`) yourself once, normally (not under `--self-test`) | The window opens as before, with a shell, taking the focus as usual |
