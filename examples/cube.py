#!/usr/bin/env python3
"""cube: a cube drawn with WebGL, turning in the terminal (examples/README.md). The Python twin of
examples/c/cube.c (examples/c/parity.py).

The page (cube.html) is line feed content (RFC 8) that draws itself: the program sends it once, with the
turning speed in its CONFIG (0 holds the cube still), and sends nothing more. It turns until q, Ctrl+C or the
terminal ending the item (closed, 7.3); then the item freezes as a still of its last frame (8.5). Outside
Termpaper, or with consent denied, the program prints a cube in text."""
from __future__ import annotations

import re
import sys

from _shared import Inbox, connect, fail, page, parse_rows, setup_output, wants_help, write

PROGRAM = "cube"
USAGE = (
    "usage: cube [--rows N] [--speed PERCENT]\n"
    "\n"
    "Shows a cube turning, N rows tall (10 by default, 1 to 1000), at PERCENT of\n"
    "its speed (100 by default, 0 to 1000; 0 holds it still), until q.\n"
)
QUIT = ("q", "\x03")
TEXT = (
    "    +--------+\r\n"
    "   /        /|\r\n"
    "  /        / |\r\n"
    " +--------+  |\r\n"
    " |        |  +\r\n"
    " |        | /\r\n"
    " |        |/\r\n"
    " +--------+\r\n"
    "This terminal cannot show the turning cube.\r\n"
)


def parse(args: list[str]):
    """(rows, speed), or a usage error (a str)."""
    rows, speed = 10, 100
    i = 0
    while i < len(args):
        arg = args[i]
        if arg not in ("--rows", "--speed"):
            return f"unknown argument {arg}"
        if i + 1 == len(args):
            return f"{arg} needs a value"
        value = args[i + 1]
        i += 2
        if arg == "--rows":
            rows = parse_rows(value)
            if rows is None:
                return "--rows must be 1 to 1000"
        else:
            if not re.fullmatch(r"[0-9]{1,4}", value) or int(value) > 1000:
                return "--speed must be 0 to 1000 (percent)"
            speed = int(value)
    return rows, speed


def main(argv: list[str]) -> int:
    setup_output()
    args = argv[1:]
    if wants_help(args):
        write(USAGE)
        return 0
    parsed = parse(args)
    if isinstance(parsed, str):
        return fail(PROGRAM, parsed)
    rows, speed = parsed
    tp, meta = connect(True)
    try:
        if meta is None:
            write(TEXT)
            return 0
        inbox = Inbox()
        tp.on("closed", inbox.event("closed"), item=0)
        tp.content(0, page("cube", speed=speed), cb=rows - 1)
        tp.on_input(inbox.key)
        while True:
            try:
                kind, value = inbox.wait(("key", "closed"))
            except KeyboardInterrupt:
                break
            if kind == "closed" or value in QUIT:
                break
        return 0
    finally:
        tp.close()


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:  # Ctrl+C before the cube (the consent wait): the client gives the terminal back
        sys.exit(0)
