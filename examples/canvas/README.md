# Canvas address mode visual checks (sub-project B1)

Run each script inside Termpaper, with no arguments: `python examples\canvas\<name>.py`. Each prints a line starting `EXPECT:` saying what you should see. Outside Termpaper (no handshake reply) a script says so and exits. If Termpaper asks whether to allow content, a script waits until you click Allow on the bar (Deny makes it exit).

| Script | RFC | Look for |
|---|---|---|
| `image_mask.py` | A.3, 9.7.1 | A 640x360 image (gradient, circles, TERMPAPER) shows only inside the blue ellipse (`m=4`). The dots and the `[ not blue ]` label in the middle stay plain text. |
| `custom_font.py` | A.4, 9.4, 9.7.4 | The `Custom:` line is a hollow outline font (`g=16x16;a=stretch;tn`); `world` is red, the rest in the normal text colour. |
| `animate.py` | 9.5, 9.8 | Shapes move and a frame counter climbs. After Ctrl+C the picture is frozen on its last frame, and the shell prompt is NOT drawn with the texture. |
| `nine_canvases.py` | 9.8 | Nine numbered coloured bars appear one by one, half a second apart so each draws first. When bar 9 appears, bar 1 freezes showing its last frame (limit of 8 live canvases); 2 to 9 animate. Press Ctrl+C to end (Enter is not read: a handshake scope drops keyboard input). |
| `zoom_seams.py` | 9.7.5 | Static fine checkerboard, red diagonals, 1 px green grid. Ctrl+wheel to zoom and change the font size in Settings: no gaps, dark or light lines, or uneven grid lines between cells. |
| `select_copy.py` | 9.4, 9.7.4 | Three image bands with the glyphs hidden (`nf`). Selecting across them shows the highlight over the image; copy and paste gives exactly the three lines printed under `EXPECTED COPY:`. |

**Rebuilds.** If the scope has to be rebuilt while a script runs (it lapsed, a message was lost, or content was allowed again mid-run), the client replays the canvases and textures. `animate.py` and `nine_canvases.py` then draw their cells again in place, moving the cursor back up over what they drew; `die_mid_run.py` reopens its draw run. That needs the pane tall enough to show the drawing and the line under it: about 10 rows for `animate.py`, about 20 for `nine_canvases.py`. In a shorter pane the redraw lands too high. A rebuild also recreates all nine of `nine_canvases.py`'s canvases at once, so bar 1 may then freeze before drawing and stay blank.

`_common.py` holds the shared start-up code. Setting `TP_DRY_RUN=<file>` makes a script write everything it would send to that file instead (output-only scope, no wait), for offline inspection.

## Other checks

- **Background image (B6).** Set a background image in Settings, then rerun `image_mask.py` and `animate.py`. Canvas drawing should still work, and cells with the default background should be transparent over the image.
- **Prompt marks in Git Bash (B3).** Termpaper ends a draw run at OSC 133;A, OSC 7 or OSC 9;9, and adds OSC 9;9 only for cmd and PowerShell. In Git Bash the prompt may therefore be tinted or drawn with a texture if a program dies mid-run, unless you add a prompt mark (see "Content from programs" in `docs/termpaper-usage.md`):

  ```bash
  PROMPT_COMMAND='printf "\033]133;A\007"'"${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
  ```

  `die_mid_run.py` tests this: it leaves a draw run open and prints forever; press Ctrl+C and look at the next prompt. It must be plain text in cmd and PowerShell; in Git Bash it may stay textured until a prompt mark is configured. The other scripts end their runs themselves.
