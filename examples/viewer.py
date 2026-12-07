#!/usr/bin/env python3
"""viewer: a picture in the terminal, three ways (examples/README.md). The Python twin of
examples/c/viewer.c: for the same input the two send the same bytes (examples/c/parity.py).

  text    line feed content (RFC 8): an <img> of the file as a data: URL, in an output-only scope
  canvas  a blob (RFC 9.9) drawn by a canvas page (9.2), shown with one texture (9.3) and one dr (9.5)
  mask    the same canvas drawn by a d run (9.4) only on blue cells (9.7.1), under a border and caption"""
from __future__ import annotations

import base64
import sys

from _shared import (Inbox, ascii_only, basename, canvas_size, connect, extension, fail, fit, number, page,
                     page_message, parse_rows, printable, setup_output, wants_help, write)

PROGRAM = "viewer"
USAGE = (
    "usage: viewer [--mode text|canvas|mask] [--rows N] <image>\n"
    "\n"
    "Shows a picture in the terminal, three ways (default canvas):\n"
    "  text    line feed content: an <img> in the rows it takes (RFC 8)\n"
    "  canvas  a blob, drawn by a canvas page and shown with one dr (RFC 9.2-9.5, 9.9)\n"
    "  mask    the same canvas drawn only on blue cells, under a border and caption (RFC 9.4, 9.7.1)\n"
)
TYPES = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp",
         "svg": "image/svg+xml", "avif": "image/avif", "bmp": "image/bmp"}
TEXT_STYLE = ("<style>html,body{margin:0;height:100%;overflow:hidden}"
              "img{display:block;width:100%;height:100%;object-fit:contain;object-position:left top}</style>")
WAIT_S = 10.0   # longest the page may take to decode or to draw the picture
TEXT_ROWS = 12  # text mode, for a picture whose header gives no size (an output-only scope hears no page)
MOST_ROWS = 1000  # the most rows a picture takes unasked (as --rows allows): a tall one is narrower then
BIGGEST = 100000


def sniff(data: bytes) -> tuple[int, int] | None:
    """The pixel size from the file's header, for PNG, GIF and JPEG (as sniff in viewer.c); None for others."""
    size = None
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
        size = int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    elif data[:6] in (b"GIF87a", b"GIF89a") and len(data) >= 10:
        size = int.from_bytes(data[6:8], "little"), int.from_bytes(data[8:10], "little")
    elif data[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(data) and data[i] == 0xFF:
            marker = data[i + 1]
            if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                i += 2
            elif 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                size = int.from_bytes(data[i + 7:i + 9], "big"), int.from_bytes(data[i + 5:i + 7], "big")
                break
            else:
                i += 2 + int.from_bytes(data[i + 2:i + 4], "big")
    return size if size and 0 < size[0] <= BIGGEST and 0 < size[1] <= BIGGEST else None


def info(name: str, size, mode: str) -> str:
    """The line after the picture."""
    shown = f"{size[0]}x{size[1]}" if size else "size unknown"
    return f"{name}  {shown}  {mode}\r\n"


def frame_at(r: int, c: int, rows: int, cols: int, label: str) -> str | None:
    """The text printed over the picture in mask mode: a border round it and a caption box at its bottom
    left. None where the picture shows (a blue cell)."""
    if rows >= 2 and cols >= 2:
        top, bottom, left, right = r == 0, r == rows - 1, c == 0, c == cols - 1
        if (top or bottom) and (left or right):
            return "┌┐└┘"[(2 if bottom else 0) + (1 if right else 0)]
        if top or bottom:
            return "─"
        if left or right:
            return "│"
    if rows >= 6 and cols >= 12:
        text = label[:cols - 8]
        r0, c0, width = rows - 4, 2, len(text) + 4
        if r0 <= r < r0 + 3 and c0 <= c < c0 + width:
            i = c - c0
            if r == r0 + 1:
                return "│" if i in (0, width - 1) else " " if i in (1, width - 2) else text[i - 2]
            if i == 0:
                return "┌" if r == r0 else "└"
            if i == width - 1:
                return "┐" if r == r0 else "┘"
            return "─"
    return None


def draw_mask(tp, rows: int, cols: int, label: str) -> None:
    """One d run over the picture's cells: blue spaces bind to the texture (m=4); the border and caption,
    on the default background, stay text, sharing the picture's area (RFC 9.4, 9.7.1)."""
    out = sys.stdout
    with tp.drawing(1):  # the run ends however the draw does (Ctrl+C too); main resets the colour
        for r in range(rows):
            blue = False
            for c in range(cols):
                ch = frame_at(r, c, rows, cols, label)
                if (ch is None) != blue:
                    blue = ch is None
                    out.write("\x1b[44m" if blue else "\x1b[49m")
                out.write(" " if ch is None else ch)
            out.write(("\x1b[49m" if blue else "") + "\r\n")
    out.flush()


def show_text(tp, meta, name, data, mime, rows_wanted) -> str | None:
    """None: shown. (Text mode cannot fail once connected.)"""
    size = sniff(data)
    rows = fit(size[0], size[1], meta, rows_wanted, MOST_ROWS)[0] if size else rows_wanted or TEXT_ROWS
    image = base64.b64encode(data).decode("ascii")
    write("\r")
    tp.content(0, TEXT_STYLE + f'<img src="data:{mime};base64,{image}">', cb=rows - 1)
    write(info(name, size, "text"))
    return None


def show_canvas(tp, meta, name, data, mime, rows_wanted, masked: bool) -> str | None:
    """None when shown, else the error message: main prints it once the scope has ended, so it does not
    land mid-line before the shell's prompt."""
    inbox = Inbox()
    for kind in ("size", "error", "drawn"):
        tp.on(kind, inbox.event(kind), canvas=True)
    # The picture's size first, from a 1 x 1 canvas whose page only decodes it. Released, it leaves the
    # blob held by the terminal, so the real canvas gets it by reference.
    tp.canvas(2, page("viewer", probe=True), 1, 1)
    tp.blob(2, "image", data, mime)
    kind, value = inbox.wait(("size", "error"), WAIT_S)
    tp.release_canvas(2)
    if kind is None:
        return f"the terminal did not decode {name}"
    if kind == "error":
        return f"cannot show {name}: {page_message(value)}"
    width, height = number(value, "width"), number(value, "height")
    if not (1 <= width < BIGGEST + 1 and 1 <= height < BIGGEST + 1):  # as sniff: no picture is bigger
        return f"the terminal did not decode {name}"
    width, height = int(width), int(height)
    rows, cols = fit(width, height, meta, rows_wanted, MOST_ROWS)
    tp.canvas(1, page("viewer", probe=False), *canvas_size(cols, rows, meta))
    tp.blob(1, "image", data, mime)
    tp.texture(1, 1, rows=rows, cols=cols, mask=4 if masked else None)
    label = ascii_only(f"{name}  {width}x{height}")
    tp.on_rebuild(inbox.rebuild(tp))
    drawn = False
    while True:
        kind, value = inbox.wait(("redraw", "drawn", "error"), WAIT_S)
        if kind == "redraw":
            # In place after a lapse; at the cursor first, and after Ctrl+Z and fg (the old one is gone).
            write("\r" if not drawn or value else f"\r\x1b[{rows}A")
            if masked:
                draw_mask(tp, rows, cols, label)
            else:
                tp.draw_rect(1)
            drawn = True
        elif kind == "drawn":
            break
        elif kind == "error":
            return f"cannot show {name}: {page_message(value)}"
        else:
            return f"the terminal did not draw {name}"
    write(info(name, (width, height), "mask" if masked else "canvas"))
    return None


def main(argv: list[str]) -> int:
    setup_output()
    args = argv[1:]
    if wants_help(args):
        write(USAGE)
        return 0
    mode, rows_wanted, path = "canvas", None, None
    i = 0
    while i < len(args):
        arg = args[i]
        if arg in ("--mode", "--rows"):
            if i + 1 == len(args):
                return fail(PROGRAM, f"{arg} needs a value")
            value = args[i + 1]
            i += 2
            if arg == "--mode":
                if value not in ("text", "canvas", "mask"):
                    return fail(PROGRAM, "--mode must be text, canvas or mask")
                mode = value
            elif (rows_wanted := parse_rows(value)) is None:
                return fail(PROGRAM, "--rows must be a whole number from 1 to 1000")
        elif arg.startswith("-") and arg != "-":
            return fail(PROGRAM, f"unknown option {arg}")
        elif path is not None:
            return fail(PROGRAM, "give one image file")
        else:
            path = arg
            i += 1
    if path is None:
        return fail(PROGRAM, "give an image file (viewer --help)")
    name = printable(basename(path))  # printed in every line below: no escape sequences from it
    mime = TYPES.get(extension(name))
    if mime is None:
        return fail(PROGRAM, f"{name} is not a picture type it knows (png, jpg, gif, webp, svg, avif, bmp)")
    try:
        with open(path, "rb") as f:
            data = f.read()
    except OSError:
        return fail(PROGRAM, f"cannot read {name}")
    tp, meta = connect(mode != "text")
    try:
        if meta is None:
            write(f"{name}  {len(data)} bytes  (this terminal cannot show pictures)\r\n")
            error = None
        elif mode == "text":
            error = show_text(tp, meta, name, data, mime, rows_wanted)
        else:
            error = show_canvas(tp, meta, name, data, mime, rows_wanted, mode == "mask")
    finally:
        try:
            write("\x1b[0m")  # on every way out, even a crash mid-draw: no colour left on the prompt
        finally:
            tp.close()
    return fail(PROGRAM, error) if error else 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:
        sys.exit(0)
