# Canvas address mode visual checks (sub-projects B1, B2 and B3)

Run each script inside Termpaper, with no arguments: `python examples\canvas\<name>.py`. Each prints a line starting `EXPECT:` saying what you should see. Outside Termpaper (no handshake reply) a script says so and exits. If Termpaper asks whether to allow content, a script waits until you click Allow on the bar (Deny makes it exit).

| Script | RFC | Look for |
|---|---|---|
| `image_mask.py` | A.3, 9.7.1 | A 640x360 image (gradient, circles, TERMPAPER) shows only inside the blue ellipse (`m=4`). The dots and the `[ not blue ]` label in the middle stay plain text. |
| `custom_font.py` | A.4, 9.4, 9.7.4 | The `Custom:` line is a hollow outline font (`g=16x16;a=stretch;tn`); `world` is red, the rest in the normal text colour. |
| `animate.py` | 9.5, 9.8 | Shapes move and a frame counter climbs. After Ctrl+C the picture is frozen on its last frame, and the shell prompt is NOT drawn with the texture. |
| `nine_canvases.py` | 9.8 | Nine numbered coloured bars appear one by one, half a second apart so each draws first. When bar 9 appears, bar 1 freezes showing its last frame (8 live pages per program, RFC 3.8: with every bar on screen, the oldest ends); 2 to 9 animate. Press Ctrl+C to end (Enter is not read: a handshake scope drops keyboard input). |
| `zoom_seams.py` | 9.7.5 | Static fine checkerboard, red diagonals, 1 px green grid. Ctrl+wheel to zoom and change the font size in Settings: no gaps, dark or light lines, or uneven grid lines between cells. |
| `select_copy.py` | 9.4, 9.7.4 | Three image bands with the glyphs hidden (`nf`). Selecting across them shows the highlight over the image; copy and paste gives exactly the three lines printed under `EXPECTED COPY:`. |
| `paint.py` | 9.11 | Drawing with the mouse; typing after a click (an IME too); Escape gives the keyboard back; Shift-drag selects the text under the picture; wheel squares; with `--mouse` the script turns mouse reporting on: presses on the picture draw (no report), presses on plain cells print `program got mouse press at row,col`. |
| `blob_image.py` | 9.9 | A gradient picture sent as a blob. After a rebuild (WSL: Ctrl+Z, then `fg`) the picture comes back below the new prompt, and the line under it counts one more reference and no more data. |
| `video.py` | 9.9, 9.10 | A video file playing muted in a 40 x 12 block, with no `@frame-error`. Defaults to `C:\Users\Sean\Downloads\Big_Buck_Bunny_720_10s_5MB.mp4` on Windows, `/mnt/c/Users/Sean/Downloads/Big_Buck_Bunny_720_10s_5MB.mp4` in WSL or Linux (not in the repository; it has no audio track); give another .mp4 or .webm as the argument. Prints a message if the file is missing. |
| `draw_html.py` | 9.10 | A styled sentence drawn by `termpaper.drawHTML`. |
| `sound.py` | 9.10 (B.3) | The sound checklist it prints, using an in-page Web Audio tone (440 Hz canvas page, 660 Hz line feed content). New windows start muted and a muted window shows no icons, so first uncheck right-click > Mute Window Audio; then both icons appear. The checks: silent pages, an icon per page that follows scrolling, a click unlocks one page, Mute Window Audio, new windows start muted, unlocking with Termpaper partly covered. |
| `disappear.py` | 8, 9.8, 8.1 | A progress bar (line feed content) and a spinning arc (a canvas), both `l=r`. When it ends (20 s, or Ctrl+C) both vanish at once; at the next prompt their rows are deleted and the prompt moves up (where collapsing is on: WSL, SSH, macOS, Linux; see `docs/termpaper-usage.md`). The progress bar takes the keyboard when it appears, so press Escape (which gives it back to the terminal) before Ctrl+Z or Ctrl+C. Ctrl+Z: both vanish; `fg`: both come back below the new prompt. |

**Rebuilds.** If the scope has to be rebuilt while a script runs (it lapsed, a message was lost, or content was allowed again mid-run), the client replays the canvases and textures. Every script that waits (`animate.py`, `nine_canvases.py`, `paint.py`, `blob_image.py`, `video.py`, `draw_html.py`, `sound.py`) then draws its cells again in place after a lapse or a lost message, moving the cursor back up over what they drew; `die_mid_run.py` reopens its draw run. After Ctrl+Z and `fg` there is nothing to move up over (the pages ended at the stop, and the shell has printed below them), so the scripts draw again at the cursor, below the new prompt. That needs the pane tall enough to show the drawing and the line under it: about 10 rows for `animate.py`, about 20 for `nine_canvases.py`. In a shorter pane the redraw lands too high. A rebuild also recreates all nine of `nine_canvases.py`'s canvases at once, so bar 1 may then freeze before drawing and stay blank.

`_common.py` holds the shared start-up code. Setting `TP_DRY_RUN=<file>` makes a script write everything it would send to that file instead (output-only scope, no wait), for offline inspection.

## Other checks

- **Background image (B6).** Set a background image in Settings, then rerun `image_mask.py` and `animate.py`. Canvas drawing should still work, and cells with the default background should be transparent over the image.
- **Prompt marks in Git Bash (B3).** Termpaper ends a draw run at OSC 133;A, OSC 7 or OSC 9;9, and adds OSC 9;9 only for cmd and PowerShell. In Git Bash the prompt may therefore be tinted or drawn with a texture if a program dies mid-run, unless you add a prompt mark (see "Content from programs" in `docs/termpaper-usage.md`):

  ```bash
  PROMPT_COMMAND='printf "\033]133;A\007"'"${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
  ```

  `die_mid_run.py` tests this: it leaves a draw run open and prints forever; press Ctrl+C and look at the next prompt. It must be plain text in cmd and PowerShell; in Git Bash it may stay textured until a prompt mark is configured. The other scripts end their runs themselves.

## Lifetime checks (B3)

Use a release build. Run the commands from the repository root. WSL (bash) commands use `python3` and forward slashes; Windows (PowerShell) commands use `python` and backslashes. Ctrl+Z and `fg` exist only in bash, so step 1 is bash-only.

1. **Ctrl+Z and `fg` (WSL bash only).** Run `python3 examples/canvas/blob_image.py`, press Ctrl+Z, then type `fg`. Repeat with `python3 examples/canvas/video.py` (default clip, or give an .mp4 or .webm path) and `python3 examples/canvas/disappear.py` (its progress bar takes the keyboard when it appears: press Escape first to give it back to the terminal, or Ctrl+Z goes to the page). On Ctrl+Z the freeze pages (`blob_image.py`, `video.py`) stay as stills and nothing plays; the disappear page vanishes. After `fg` every script draws again below the new prompt, and nothing is drawn over the old picture. This holds in every shell. Rows: `disappear.py`'s blank rows collapse at the next prompt in WSL and SSH; in PowerShell, cmd and Git Bash they stay, which is not a failure. In PowerShell, which has no Ctrl+Z job control, just run `python examples\canvas\blob_image.py`, `python examples\canvas\video.py` and `python examples\canvas\disappear.py` and confirm each runs and ends cleanly with Ctrl+C.
2. **Kill each script.** In bash press Ctrl+C (Escape first for `disappear.py`), or from another pane run `kill %1` (same shell) or `kill <pid>`. In PowerShell or cmd press Ctrl+C, or from another pane run `Stop-Process -Id <pid>`. Nothing keeps animating or playing; a freeze page leaves a still; `disappear.py` leaves no trace once the next prompt appears (in PowerShell, cmd and Git Bash its blank rows stay: collapsing is off on ConPTY shells).
3. **Frozen Content Capture.** Windows: run `python examples\viewer.py --mode text <an image with transparency>` and `python examples\canvas\sound.py` (WSL: `python3 examples/viewer.py --mode text ...`, `python3 examples/canvas/sound.py`), end them, and look at the stills. Switch Settings -> Frozen Content Capture to Screen capture, run them again, and compare: the stills should look the same, with the terminal's background showing through transparent parts.
