#!/usr/bin/env python3
"""resume: a page rebuilt from the program's own state after its scope lapses (examples/README.md). The
Python twin of examples/c/resume.c (examples/c/parity.py).

The program counts up on a timer and sends each count to its page (resume.html, line feed content, RFC 8)
as an x message (7.2); the page keeps nothing. The client's heartbeat checks that the terminal still holds
what was sent (the state hash, 6.5). Stopped by Ctrl+Z long enough, the scope lapses (6.6); after fg the
client opens a new scope and sends the page again, and the program, told of the rebuild, sends its count:
the page carries on from it. The page is removed when the program ends (l=r, 8.5). q, --count N or the
terminal ending the item (closed, 7.3) stops it. Outside Termpaper, or with consent denied, the count
prints as text."""
from __future__ import annotations

import re
import sys
import time

from _shared import Inbox, connect, fail, page, setup_output, wants_help, write

PROGRAM = "resume"
USAGE = (
    "usage: resume [--interval MS] [--count N]\n"
    "\n"
    "Counts up on a page, once a second (--interval: 10 to 60000 ms), until q or\n"
    "until it reaches N. Press Ctrl+Z, wait, then fg (WSL): the scope lapses while it\n"
    "is stopped, and the page is built again from the program's count.\n"
)
ROWS = 3  # the page's height in rows
QUIT = ("q", "\x03")


def parse(args: list[str]):
    """(interval in seconds, the count to stop at or None), or a usage error (a str)."""
    interval, stop = 1000, None
    i = 0
    while i < len(args):
        arg = args[i]
        if arg not in ("--interval", "--count"):
            return f"unknown argument {arg}"
        if i + 1 == len(args):
            return f"{arg} needs a value"
        value = args[i + 1]
        i += 2
        if arg == "--interval":
            if not re.fullmatch(r"[0-9]{1,5}", value) or not 10 <= int(value) <= 60000:
                return "--interval must be 10 to 60000 (milliseconds)"
            interval = int(value)
        else:
            if not re.fullmatch(r"[0-9]{1,9}", value) or int(value) < 1:
                return "--count must be 1 to 999999999"
            stop = int(value)
    return interval / 1000, stop


def count_up(tp, inbox: Inbox, shown: bool, interval: float, stop: int | None) -> int:
    """Count until q, Ctrl+C, the item's end or `stop`; the count reached."""
    count, rebuilds, first = 0, 0, True

    def push() -> None:
        if shown:
            tp.send(0, "state", {"count": count, "rebuilds": rebuilds})
        else:
            write(f"\rcount {count}")

    if not shown:
        push()
    tick = time.monotonic() + interval
    while True:
        try:
            kind, value = inbox.wait(("key", "redraw", "loaded", "closed"), max(0.0, tick - time.monotonic()))
        except KeyboardInterrupt:
            return count
        if kind is None:  # the timer
            count += 1
            tick += interval
            push()
            if count == stop:
                return count
        elif kind == "closed" or (kind == "key" and value in QUIT):
            return count
        elif kind == "redraw":
            # The first is on_rebuild's call when it is registered; each later one a rebuild in a new scope.
            if not first:
                rebuilds += 1
                write(f"\rRebuilt in a new scope at count {count}.\r\n")
            first = False
            push()
        elif kind == "loaded":
            push()


def main(argv: list[str]) -> int:
    setup_output()
    args = argv[1:]
    if wants_help(args):
        write(USAGE)
        return 0
    parsed = parse(args)
    if isinstance(parsed, str):
        return fail(PROGRAM, parsed)
    interval, stop = parsed
    tp, meta = connect(True)
    try:
        inbox = Inbox()
        shown = meta is not None
        if shown:
            tp.on("@loaded", inbox.event("loaded"), item=0)
            tp.on("closed", inbox.event("closed"), item=0)
            tp.content(0, page("resume"), cb=ROWS - 1, lifetime="r")
            tp.on_rebuild(inbox.rebuild(tp))
        tp.on_input(inbox.key)
        count = count_up(tp, inbox, shown, interval, stop)
        write(("" if shown else "\r\n") + f"Stopped at {count}.\r\n")
        return 0
    finally:
        tp.close()


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:  # Ctrl+C before the count (the consent wait): the client gives the terminal back
        sys.exit(0)
