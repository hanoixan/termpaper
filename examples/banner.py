#!/usr/bin/env python3
"""banner: big letters in a built-in font that take the terminal's colours and stay real text
(examples/README.md). The Python twin of examples/c/banner.c (examples/c/parity.py).

The page draws the font (banner.html) into a glyph atlas; the program cuts a tinted texture (tn, RFC 9.3,
9.7.4) per glyph and draws each letter with a d run (9.4) over its block of cells, whose first cell holds
the letter itself: copying the top row gives the text back. The scope is output-only; the canvas freezes
(l=f, 9.8), so banners stay in the scrollback."""
from __future__ import annotations

import os
import re
import sys

from termpaper import Termpaper

from _shared import FLAGS, MAX_CANVAS, PAGES, cell, fail, page, printable, rnd, setup_output, wants_help, write

PROGRAM = "banner"
USAGE = (
    "usage: banner [--height 3|4|6] [--style block|outline|shadow]\n"
    "              [--color C1[,C2]] [--rainbow] [--] <text>\n"
    "\n"
    "Prints <text> in big letters that stay text: copy the top row to get it back.\n"
    "A colour is #rrggbb or one of red, green, yellow, blue, magenta, cyan, white;\n"
    "two make a top-to-bottom gradient. --rainbow colours each letter.\n"
    "After --, every word is text, even one that starts with -.\n"
)
FONT_LINE = re.compile(r"const FONT = '([0-7]{570})';")
NAMED = {"red": (220, 50, 47), "green": (95, 175, 70), "yellow": (230, 190, 40), "blue": (60, 120, 220),
         "magenta": (200, 70, 180), "cyan": (40, 170, 180), "white": (235, 235, 235)}
RAINBOW = ((230, 60, 60), (235, 150, 40), (225, 205, 50), (80, 180, 80), (60, 140, 230), (150, 90, 210))
PANE_COLS = 80  # the pane's width when the terminal gives none
UNKNOWN = ord("?") - 32  # the glyph drawn for a letter the face lacks
# Letters outside the face that keep their own character in the block's first cell (drawn as ?), so they
# copy back: Latin, Greek and Cyrillic, one column wide everywhere. Others (wide, combining, format
# characters) are a plain ?, since a character that is not one column wide would push the block out of line.
KEPT = ((0x00A1, 0x00AC), (0x00AE, 0x024F), (0x0370, 0x0377), (0x037A, 0x037F), (0x0384, 0x03FF),
        (0x0400, 0x0482), (0x048A, 0x04FF))


def load_font() -> str:
    """The face, from banner.html's FONT line: 6 digits per glyph from code point 32, one per pixel row, bit 4
    the left pixel."""
    match = FONT_LINE.search((PAGES / "banner.html").read_text(encoding="utf-8"))
    if match is None:
        raise SystemExit(f"{PROGRAM}: examples/pages/banner.html has no FONT line")
    return match.group(1)


def shown(text: str) -> str:
    """The text as printed: control characters (and bytes that were not UTF-8) are ?, so none starts an
    escape sequence; so is each character outside the face that KEPT does not keep."""
    return "".join(ch if " " <= ch <= "~" or any(a <= ord(ch) <= b for a, b in KEPT) else "?"
                   for ch in printable(text))


def glyph(ch: str) -> int:
    """The face's glyph for a letter of shown text: its own, or ? for one the face lacks."""
    return ord(ch) - 32 if " " <= ch <= "~" else UNKNOWN


def pixels_wide(font: str, k: int) -> int:
    """Glyph k's width in pixels, 1-3 (as banner.html and banner.c count it)."""
    w = 1
    for r in range(6):
        v = int(font[k * 6 + r])
        if v & 1:
            w = 3
        elif v & 2:
            w = max(w, 2)
    return w


def cells(font: str, ch: str) -> int:
    """A letter's width in cells: its pixels, and one of space."""
    return pixels_wide(font, glyph(ch)) + 1


def lit(font: str, k: int, x: int, q: int, height: int) -> bool:
    """Pixel x (0-2) of pixel row q (0 to 2 * height - 1) of glyph k; the face's 6 rows repeat to fill them."""
    return x <= 2 and ((int(font[k * 6 + q * 6 // (2 * height)]) >> (2 - x)) & 1) == 1


def parse_colour(text: str) -> tuple[int, int, int] | None:
    if text in NAMED:
        return NAMED[text]
    if re.fullmatch(r"#[0-9a-fA-F]{6}", text):
        return int(text[1:3], 16), int(text[3:5], 16), int(text[5:7], 16)
    return None


def colour_of(i: int, r: int, height: int, colours, rainbow: bool):
    """Letter i's colour on row r: by letter for a rainbow, one colour, or a top-to-bottom gradient of two
    (integer arithmetic, as colour_of in banner.c)."""
    if rainbow:
        return RAINBOW[i % len(RAINBOW)]
    if not colours:
        return None
    if len(colours) == 1:
        return colours[0]
    (a, b), n = colours, height - 1
    return tuple((a[j] * (n - r) + b[j] * r + n // 2) // n for j in range(3))


def sgr(colour) -> str:
    return "\x1b[38;2;%d;%d;%dm" % colour if colour else ""


def lines_of(text: str, font: str, width: int) -> list[str]:
    """`text` in banner lines at most `width` cells wide, broken at spaces; a word wider than that is cut
    (and a letter wider than `width` takes a line of its own)."""
    def wide(s: str) -> int:
        return sum(cells(font, ch) for ch in s)

    lines, line = [], ""
    for word in text.split(" "):
        if not word:
            continue
        joined = word if not line else line + " " + word
        if wide(joined) <= width:
            line = joined
            continue
        if line:
            lines.append(line)
        while wide(word) > width and len(word) > 1:
            cut = 1
            while wide(word[:cut + 1]) <= width:
                cut += 1
            lines.append(word[:cut])
            word = word[cut:]
        line = word
    if line:
        lines.append(line)
    return lines


def atlas_cell(meta: dict, height: int) -> tuple[int, int]:
    """(U, V): a cell's size in atlas pixels, the terminal's cell in device pixels. When the atlas (64 U x
    6 height V) would be over MAX_CANVAS a side, both shrink by one factor, in integers (as atlas_cell in
    banner.c), so every slot stays on whole pixels."""
    u = min(MAX_CANVAS, max(1, rnd(cell(meta, "cw") * cell(meta, "dpr"))))
    v = min(MAX_CANVAS, max(1, rnd(cell(meta, "ch") * cell(meta, "dpr"))))
    big = max(64 * u, 6 * height * v)
    if big > MAX_CANVAS:
        u, v = max(1, u * MAX_CANVAS // big), max(1, v * MAX_CANVAS // big)
    return u, v


def pane_width(answer: dict | None) -> int:
    """The pane's width in columns: as the terminal said (even when it declined content, so the fallback
    fits too); else the console's, when stdout is one; else PANE_COLS (as pane_width in banner.c)."""
    pane = (answer or {}).get("c")
    if isinstance(pane, int) and not isinstance(pane, bool) and pane > 0:
        return pane
    try:
        pane = os.get_terminal_size(sys.stdout.fileno()).columns
    except (OSError, ValueError, AttributeError):
        pane = 0
    return pane if pane > 0 else PANE_COLS


def draw_line(tp, font: str, line: str, height: int, colours, rainbow: bool, define) -> None:
    """One banner line: each letter a d run over its block of cells (its first cell the letter, the rest
    spaces), row by row with cursor moves. The rows are made first: moving down does not scroll."""
    out = sys.stdout
    out.write("\r\n" * (height - 1) + f"\x1b[{height - 1}A")
    for i, ch in enumerate(line):
        k = glyph(ch)
        w = cells(font, ch)
        define(k)
        with tp.drawing(32 + k):  # the run ends even when Ctrl+C cuts the letter short
            for r in range(height):
                out.write(sgr(colour_of(i, r, height, colours, rainbow)) + (ch if r == 0 else " ") + " " * (w - 1))
                if r < height - 1:
                    out.write(f"\x1b[1B\x1b[{w}D")
        out.write(f"\x1b[{height - 1}A")
    out.write(f"\x1b[0m\x1b[{height - 1}B\r\n")
    out.flush()


def plain_line(font: str, line: str, height: int, colours, rainbow: bool) -> None:
    """The fallback: the same letters in block characters, two pixel rows per text row."""
    out = sys.stdout
    for r in range(height):
        for i, ch in enumerate(line):
            k = glyph(ch)
            out.write(sgr(colour_of(i, r, height, colours, rainbow)))
            for x in range(cells(font, ch)):
                top, bottom = lit(font, k, x, 2 * r, height), lit(font, k, x, 2 * r + 1, height)
                out.write("█" if top and bottom else "▀" if top else "▄" if bottom else " ")
        out.write("\x1b[0m\r\n")
    out.flush()


def parse(args: list[str]):
    """(height, style, colours, rainbow, text), or a usage error (a str). The text is shown text."""
    height, style, colours, rainbow, words = 3, "block", None, False, []
    i = 0
    while i < len(args):
        arg = args[i]
        if arg in ("--height", "--style", "--color"):
            if i + 1 == len(args):
                return f"{arg} needs a value"
            value = args[i + 1]
            i += 2
            if arg == "--height":
                if value not in ("3", "4", "6"):
                    return "--height must be 3, 4 or 6"
                height = int(value)
            elif arg == "--style":
                if value not in ("block", "outline", "shadow"):
                    return "--style must be block, outline or shadow"
                style = value
            else:
                parts = value.split(",")
                colours = [parse_colour(part) for part in parts]
                if len(parts) > 2 or None in colours:
                    return "--color takes one or two colours: #rrggbb or a name"
        elif arg == "--rainbow":
            rainbow = True
            i += 1
        elif arg == "--":  # the end of the options: the rest is text, dashes and all
            words += args[i + 1:]
            break
        elif arg.startswith("--"):
            return f"unknown option {arg}"
        else:
            words.append(arg)
            i += 1
    if rainbow and colours:
        return "use --color or --rainbow, not both"
    text = shown(" ".join(words))
    if not text.strip(" "):
        return "give the text to print (banner --help)"
    return height, style, colours, rainbow, text


def main(argv: list[str]) -> int:
    setup_output()
    args = argv[1:]
    if wants_help(args[:args.index("--")] if "--" in args else args):
        write(USAGE)
        return 0
    parsed = parse(args)
    if isinstance(parsed, str):
        return fail(PROGRAM, parsed)
    height, style, colours, rainbow, text = parsed
    font = load_font()
    tp = Termpaper(False)  # an output-only scope: nothing to wait for but the terminal's sizes
    cut = ""  # while a line is printed: what takes the cursor below it, should it end there (Ctrl+C, a crash)
    try:
        answer = tp.metadata(*FLAGS, "cs")
        # Only under consent y: an output-only scope never hears the answer to p (RFC 6.7), so letters drawn
        # while the pane asks would stay blank. The plain letters print instead, this once.
        meta = None if answer is None or answer.get("cs") != "y" else answer
        # Never the last column: a letter's last cell there leaves the cursor waiting to wrap, and the move
        # back to the letter's next row would come up one column short.
        lines = lines_of(text, font, max(1, pane_width(answer) - 1))
        if meta is None:
            for line in lines:
                cut = "\r\n"
                plain_line(font, line, height, colours, rainbow)
                cut = ""
            return 0
        u, v = atlas_cell(meta, height)
        tp.canvas(1, page("banner", height=height, style=style, cell=[u, v]), 64 * u, 6 * height * v)
        defined: set[int] = set()

        def define(k: int) -> None:
            """Glyph k's texture, cut from its slot the first time it is used; later lines reuse it."""
            if k in defined:
                return
            defined.add(k)
            w = pixels_wide(font, k) + 1
            tp.texture(32 + k, 1, x=(k % 16) * 4 * u, y=(k // 16) * height * v, w=w * u, h=height * v,
                       rows=height, cols=w, tint=True, scale="stretch")

        write("\r")
        for line in lines:
            cut = f"\x1b[{height - 1}B\r\n"  # from any row of the line, past its bottom row
            draw_line(tp, font, line, height, colours, rainbow, define)
            cut = ""
        return 0
    except KeyboardInterrupt:  # Ctrl+C mid-banner: the shell's prompt on a line of its own
        return 0
    finally:
        try:
            if cut:  # cut short: no colour left on the prompt, and the prompt below the letters
                write("\x1b[0m" + cut)
        finally:
            tp.close()


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:  # Ctrl+C before it prints (the wait for the terminal's sizes)
        sys.exit(0)
