#!/usr/bin/env python3
"""echo: keys typed into a page go to the program, which sends each one back for the page to show
(examples/README.md). The Python twin of examples/c/echo.c (examples/c/parity.py).

The page (echo.html) is line feed content (RFC 8) with first focus (7.4): keys reach it without a click. It
claims each key but Ctrl+C and sends it to the program as an x message (7.2); the program answers with
another, which the page shows. The page says ready once loaded, and the program answers hello. q quits; so
does the terminal ending the item (closed, 7.3). Outside Termpaper, or with consent denied, the keys typed
are echoed as text."""
from __future__ import annotations

import sys

from _shared import Inbox, connect, fail, page, page_text, printable, setup_output, wants_help, write

PROGRAM = "echo"
USAGE = (
    "usage: echo\n"
    "\n"
    "Shows a page that sends each key typed into it to the program, which sends it\n"
    "back for the page to show. q quits. Without Termpaper, keys are echoed as text.\n"
)
ROWS = 4  # the page's height in rows
QUIT = ("q", "\x03")


def echo(tp, inbox: Inbox, shown: bool) -> int:
    """Echo keys until q, Ctrl+C or the item's end; the number echoed."""
    count = 0
    while True:
        try:
            kind, value = inbox.wait(("key", "page-key", "ready", "closed"))
        except KeyboardInterrupt:
            return count
        if kind == "closed":
            return count
        if kind == "ready":
            tp.send(0, "hello", {})
            continue
        key = value if kind == "key" else page_text(value, "key")
        if key in QUIT:
            return count
        if not key:
            continue
        count += 1
        if shown:
            tp.send(0, "echo", {"count": count, "key": printable(key)})
        else:
            write(f"key {count}: {printable(key)}\r\n")


def main(argv: list[str]) -> int:
    setup_output()
    args = argv[1:]
    if wants_help(args):
        write(USAGE)
        return 0
    if args:
        return fail(PROGRAM, f"unknown argument {args[0]}")
    tp, meta = connect(True)
    try:
        inbox = Inbox()
        if meta is not None:
            tp.on("ready", inbox.event("ready"), item=0)
            tp.on("key", inbox.event("page-key"), item=0)
            tp.on("closed", inbox.event("closed"), item=0)
            tp.content(0, page("echo"), cb=ROWS - 1)
        else:
            write("Type keys to echo them; q quits.\r\n")
        tp.on_input(inbox.key)
        count = echo(tp, inbox, meta is not None)
        write(f"{count} {'key' if count == 1 else 'keys'} echoed.\r\n")
        return 0
    finally:
        tp.close()


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:  # Ctrl+C before the echo (the consent wait): the client gives the terminal back
        sys.exit(0)
