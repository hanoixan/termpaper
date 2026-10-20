#!/usr/bin/env python3
"""player: a video player with controls (examples/README.md). The Python twin of examples/c/player.c: for
the same keys and page events the two send the same bytes (examples/c/parity.py).

The file goes to the page as a blob (RFC 9.9), streamed in parts with heartbeats between them, and cached by
hash, so a rebuild sends a reference. The page plays it into its canvas (9.2), shown with one dr (9.5) of an
interactive texture (9.11); the program sends the controls as x messages (7.2) and draws a status line from
the page's time events. The canvas is l=f: it freezes on the last frame shown (9.8). After a rebuild (a
lapse, or Ctrl+Z and fg) the page starts again, and is told where it was (restore)."""
from __future__ import annotations

import sys

from _shared import (LOTS, Inbox, basename, canvas_size, connect, extension, fail, fit, flag, number, page,
                     page_key, page_message, parse_rows, printable, rnd, setup_output, wants_help, write)

PROGRAM = "player"
USAGE = (
    "usage: player [--rows N] [--loop] <video file>\n"
    "\n"
    "Plays an .mp4 or .webm file. Space pauses and plays, left and right seek 5 s,\n"
    "up and down change the volume, m mutes, q quits; a click on the picture\n"
    "pauses and plays too.\n"
)
TYPES = {"mp4": "video/mp4", "m4v": "video/mp4", "webm": "video/webm"}
WAIT_S = 20.0  # longest the page may take to open the video
BIGGEST = 100000  # pixels a side: no video is bigger
PANE_ROWS, PANE_COLS = 24, 80  # the pane's size when the terminal gives none
CONTROLS = {" ": ("toggle", None), "left": ("seek", {"by": -5}), "right": ("seek", {"by": 5}),
            "up": ("volume", {"by": 0.1}), "down": ("volume", {"by": -0.1}), "m": ("mute", None)}


def clock(seconds: float) -> str:
    """m:ss; 0:00 below zero (or NaN), and at most LOTS seconds, so C's int holds it (as clock_text)."""
    s = int(min(seconds, LOTS)) if seconds > 0 else 0
    return f"{s // 60}:{s % 60:02d}"


def status(state: dict, width: int | None = None) -> str:
    """The line under the picture, for example "▶ 0:42 / 2:13  vol 80%  muted". The volume shows from 0 to
    100%, whatever the page said. At most `width` characters (each one column), so it never wraps: a wrapped
    line would scroll the picture up at each report. The last parts go first (sound blocked, muted, the
    volume), then the time is cut."""
    volume = rnd(max(0.0, min(1.0, state["volume"])) * 100)
    parts = [("|| " if state["paused"] else "▶ ") + f"{clock(state['t'])} / {clock(state['d'])}", f"  vol {volume}%"]
    if state["muted"]:
        parts.append("  muted")
    if state["blocked"]:
        parts.append("  sound blocked")
    if width is None:
        return "".join(parts)
    while len(parts) > 1 and len("".join(parts)) > width:
        parts.pop()
    return "".join(parts)[:max(1, width)]


def update(state: dict, data) -> None:
    """The page's report (time, ended) into the state: the numbers and booleans it has (as update in player.c)."""
    for key in ("t", "d", "volume"):
        state[key] = number(data, key, state[key])
    for key in ("paused", "muted", "blocked"):
        value = flag(data, key)
        if value is not None:
            state[key] = value


def play(tp, meta, name, path, mime, rows_wanted, loop) -> str | None:
    """None when it ended well (q, the end, Ctrl+C), else the error message: main prints it once the scope
    has ended, so it does not land mid-line before the shell's prompt."""
    inbox = Inbox()
    for kind in ("size", "error", "time", "ended", "blob-error"):  # blob-error: the client could not read the file
        tp.on(kind, inbox.event(kind), canvas=True)
    tp.on("key", inbox.event("page-key"), canvas=True)
    drawn = False
    try:
        # The video's size and length first, from a 1 x 1 canvas whose page only opens it. Released, it
        # leaves the blob held by the terminal, so the real canvas gets it by reference.
        tp.canvas(2, page("player", probe=True, loop=False), 1, 1)
        tp.blob(2, "video", path, mime)
        kind, value = inbox.wait(("size", "error", "blob-error"), WAIT_S)
        tp.release_canvas(2)
        if kind is None:
            return f"the terminal did not open {name}"
        if kind == "blob-error":
            return f"cannot read {name}"
        if kind == "error":
            return f"cannot play {name}: {page_message(value)}"
        width, height = number(value, "width"), number(value, "height")
        if not (1 <= width < BIGGEST + 1 and 1 <= height < BIGGEST + 1):
            return f"cannot play {name}: the video has no picture"
        width, height = int(width), int(height)
        state = {"t": 0.0, "d": number(value, "duration"), "paused": False, "volume": 1.0, "muted": False,
                 "blocked": False}
        # Two thirds of the pane high at most, so the status line and the prompt stay in sight.
        pane = meta.get("r") or 0
        rows, cols = fit(width, height, meta, rows_wanted, max(1, (pane if pane > 0 else PANE_ROWS) * 2 // 3))
        tp.canvas(1, page("player", probe=False, loop=loop), *canvas_size(cols, rows, meta))
        tp.blob(1, "video", path, mime)
        tp.texture(1, 1, rows=rows, cols=cols, interactive=True)
        tp.on_rebuild(inbox.rebuild(tp))  # the first drawing is its first item
        tp.on_input(inbox.key)
        pane = meta.get("c") or 0
        line = max(1, (pane if pane > 0 else PANE_COLS) - 1)  # the status line's width: never the last column
        while True:
            kind, value = inbox.wait(("redraw", "time", "ended", "error", "blob-error", "key", "page-key"))
            if kind == "redraw":
                # In place after a lapse; at the cursor first, and after Ctrl+Z and fg (the old one is gone).
                write("\r" if not drawn or value else f"\r\x1b[{rows}A")
                tp.draw_rect(1)
                write("\r\x1b[2K" + status(state, line))
                if drawn:  # a rebuild started the page again: on from where it was
                    tp.send(1, "restore", {"t": state["t"], "paused": state["paused"], "volume": state["volume"],
                                           "muted": state["muted"]}, canvas=True)
                drawn = True
            elif kind in ("time", "ended"):
                update(state, value)
                write("\r\x1b[2K" + status(state, line))
                if kind == "ended":
                    break
            elif kind in ("error", "blob-error"):
                if drawn:
                    write("\r\n")
                return f"cannot play {name}: {page_message(value)}" if kind == "error" else f"cannot read {name}"
            else:
                key = value if kind == "key" else page_key(value)
                if key == "q":
                    break
                if key in CONTROLS:
                    tp.send(1, *CONTROLS[key], canvas=True)
        write("\r\n")
    except KeyboardInterrupt:  # Ctrl+C: the shell's prompt on a line of its own
        if drawn:
            write("\r\n")
    return None


def main(argv: list[str]) -> int:
    setup_output()
    args = argv[1:]
    if wants_help(args):
        write(USAGE)
        return 0
    rows_wanted, loop, path = None, False, None
    i = 0
    while i < len(args):
        arg = args[i]
        if arg == "--loop":
            loop = True
            i += 1
        elif arg == "--rows":
            if i + 1 == len(args) or (rows_wanted := parse_rows(args[i + 1])) is None:
                return fail(PROGRAM, "--rows must be a whole number from 1 to 1000")
            i += 2
        elif arg.startswith("-") and arg != "-":
            return fail(PROGRAM, f"unknown option {arg}")
        elif path is not None:
            return fail(PROGRAM, "give one video file")
        else:
            path = arg
            i += 1
    if path is None:
        return fail(PROGRAM, "give a video file (player --help)")
    name = printable(basename(path))  # printed in every line below: no escape sequences from it
    mime = TYPES.get(extension(name))
    if mime is None:
        return fail(PROGRAM, f"{name} is not a video type it knows (mp4, m4v, webm)")
    try:
        with open(path, "rb") as f:
            size = f.seek(0, 2)
    except OSError:
        return fail(PROGRAM, f"cannot read {name}")
    tp, meta = connect(True)
    try:
        if meta is None:
            write(f"{name}  {size} bytes  (this terminal cannot play video)\r\n")
            error = None
        else:
            error = play(tp, meta, name, path, mime, rows_wanted, loop)
    finally:
        try:
            write("\x1b[0m")  # on every way out, even a crash: no colour left on the prompt
        finally:
            tp.close()
    return fail(PROGRAM, error) if error else 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:  # Ctrl+C before it plays (the consent wait): the client gives the terminal back
        sys.exit(0)
