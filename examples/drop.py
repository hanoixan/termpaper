#!/usr/bin/env python3
"""drop: files dropped on a page reach the program, which prints what each is and sends a picture or a
video back for the page to show (examples/README.md). The Python twin of examples/c/drop.c
(examples/c/parity.py).

The page (drop.html) is line feed content (RFC 8). A file dropped on it comes to the program as the
terminal's event @drop (7.2.1), {name, size, type, data} with the contents in Base64, raised by the page
runtime (7.5); a file over 7.5 MiB is not sent, and the page says so. The program prints a line per file and
answers with an x message (7.2): show, with the file, for a picture or a video, and info for any other. q
quits; so does the terminal ending the item (closed, 7.3). Outside Termpaper, or with consent denied, there
is nothing to drop on, and it says so."""
from __future__ import annotations

import sys

from _shared import Inbox, connect, fail, number, page, page_text, setup_output, string, wants_help, write

PROGRAM = "drop"
USAGE = (
    "usage: drop\n"
    "\n"
    "Shows a page to drop files on: each file's name, size and type print here, and a\n"
    "picture or a video shows on the page. q quits.\n"
)
ROWS = 12  # the page's height in rows
MOST = 1e15  # the largest size printed as it is; others print as 0
QUIT = ("q", "\x03")


def received(tp, data) -> None:
    """One dropped file: its line, and the page told what to show."""
    name, mime, size = page_text(data, "name"), page_text(data, "type"), number(data, "size")
    size = int(size) if 0 <= size <= MOST else 0
    write(f"{name}  {size} bytes  {mime or 'unknown type'}\r\n")
    contents = string(data, "data")
    if mime.startswith(("image/", "video/")) and contents is not None:
        tp.send(0, "show", {"name": name, "type": mime, "data": contents})
    else:
        tp.send(0, "info", {"name": name, "size": size, "type": mime})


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
        if meta is None:
            write("This terminal cannot take dropped files.\r\n")
            return 0
        inbox = Inbox()
        tp.on("@drop", inbox.event("drop"), item=0)
        tp.on("closed", inbox.event("closed"), item=0)
        tp.content(0, page("drop"), cb=ROWS - 1)
        tp.on_input(inbox.key)
        count = 0
        try:
            while True:
                kind, value = inbox.wait(("key", "drop", "closed"))
                if kind == "closed" or (kind == "key" and value in QUIT):
                    break
                if kind == "drop":
                    count += 1
                    received(tp, value)
        except KeyboardInterrupt:
            pass
        write(f"{count} {'file' if count == 1 else 'files'} received.\r\n")
        return 0
    finally:
        tp.close()


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:  # Ctrl+C before the page (the consent wait): the client gives the terminal back
        sys.exit(0)
