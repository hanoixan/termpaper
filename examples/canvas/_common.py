"""Shared helpers for the canvas mode visual checks (not a check itself)."""
import os
import sys

from termpaper import Termpaper

DRY_RUN = os.environ.get("TP_DRY_RUN")  # path: write the output to a file instead (offline testing)


def start() -> Termpaper:
    """Open a handshake scope and wait while the pane asks for consent; explain and exit
    if the terminal does not answer or content is denied."""
    if DRY_RUN:
        sys.stdout = out = open(DRY_RUN, "w", encoding="utf-8", newline="")
        return Termpaper(interactive=False, out=out)
    tp = Termpaper()
    if not tp.available and tp.consent == "n":
        print("Content was denied; nothing to show.")
        sys.exit(0)
    if not tp.available:
        print("No Termpaper handshake reply: run this inside Termpaper (and allow the program if asked).")
        sys.exit(1)
    if tp.consent == "p":
        # Asked once per pane: nothing shows until the user chooses on the bar.
        print("Waiting for you to allow content (click Allow on the bar)…", flush=True)
        decided = tp.wait_for_consent()
        if decided == "n":
            print("Content was denied; nothing to show.")
            tp.close()
            sys.exit(0)
        if not tp.available:
            print("Termpaper stopped answering after content was allowed; nothing to show.")
            sys.exit(1)
    return tp


def page(js: str) -> str:
    """A canvas page: `c` is the OffscreenCanvas, `g` its 2D context."""
    return ("<script>termpaper.canvas.then((c) => { const g = c.getContext('2d');\n"
            + js + "\n});</script>")


def draw_in_place(tp: Termpaper, draw, rows: int, lines_under: int) -> None:
    """Run `draw` now, and again after every rebuild.

    A rebuild replays canvases and textures but not draw runs, so the new
    scope's cells have to be bound again. `draw` binds `rows` lines from the
    cursor at column 1 and leaves the cursor below them; the script then prints
    exactly `lines_under` lines (short enough not to wrap) and waits. A redraw
    after a lapse or a lost message moves up over all of them, draws, and moves
    back down; the pane must be tall enough to show the drawing and those lines.
    After Ctrl+Z and fg the old drawing is gone (its scope ended at the stop)
    and the shell has printed below it, so the redraw is at the cursor."""
    drawn = False

    def run() -> None:
        nonlocal drawn
        if not drawn or tp.resuming:
            drawn = True
            draw()
            return
        write(f"\r\x1b[{rows + lines_under}A")
        draw()
        if lines_under:
            write(f"\x1b[{lines_under}B")

    tp.on_rebuild(run)


def wait(tp: Termpaper) -> None:
    """Keep the scope (and its live canvases) alive until Ctrl+C."""
    if not DRY_RUN:
        tp.run()


def write(text: str) -> None:
    """Print text exactly, with CR LF line ends so a draw run keeps its column."""
    sys.stdout.write(text.replace("\n", "\r\n"))
    sys.stdout.flush()
