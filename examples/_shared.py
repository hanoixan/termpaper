"""What the curated examples (viewer, rogue, player, banner, echo, drop, resume, calc, cube, sysmon, lantern,
edit) share: their pages, start-up, waiting for input, and sizes.

examples/c/common.h is its C twin: keep the two in step, or the Python and C versions of an example
stop sending the same bytes (examples/c/parity.py). Run the examples with the client importable:
pip install -e clients/python, then python examples/viewer.py --help."""
from __future__ import annotations

import json
import queue
import re
import signal
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable

from termpaper import Termpaper

PAGES = Path(__file__).resolve().parent / "pages"
FLAGS = ("r", "c", "cw", "ch", "dpr")  # asked of the terminal (mq): the pane in cells, a cell in CSS pixels
MAX_CANVAS = 4096                      # largest canvas side (RFC 9.2)
CELL = {"cw": 8.0, "ch": 16.0, "dpr": 1.0}  # a cell's size when the terminal gives none usable (cell)
MESSAGE_MOST = 200                     # characters of a page's message printed (page_message)
LOTS = 1e9                             # the most rows or columns fit gives, so C's int holds them
PAGE_KEYS = {"ArrowUp": "up", "ArrowDown": "down", "ArrowLeft": "left", "ArrowRight": "right"}
ARROWS = {"A": "up", "B": "down", "C": "right", "D": "left"}


def page(name: str, **config) -> str:
    """examples/pages/<name>.html after a script that sets window.CONFIG: compact JSON, keys in the
    order given, so a C program (ex_page) sends the same bytes."""
    text = (PAGES / f"{name}.html").read_text(encoding="utf-8")
    return "<script>window.CONFIG=" + json.dumps(config, separators=(",", ":")) + ";</script>\n" + text


def setup_output() -> None:
    """UTF-8 out, with line ends exactly as written: the programs write CR LF where the column matters.
    stderr in UTF-8 too, wherever it goes (as C writes it; what fail prints is always valid UTF-8)."""
    reconfigure = getattr(sys.stdout, "reconfigure", None)
    if reconfigure is not None:
        reconfigure(encoding="utf-8", newline="")
    reconfigure = getattr(sys.stderr, "reconfigure", None)
    if reconfigure is not None:
        reconfigure(encoding="utf-8", errors="backslashreplace")


def write(text: str) -> None:
    sys.stdout.write(text)
    sys.stdout.flush()


def fail(program: str, message: str) -> int:
    """A usage or file error: one line on stderr; the exit status is 1. The message is made printable,
    since it may carry text from the command line."""
    print(f"{program}: {printable(message)}", file=sys.stderr)
    return 1


def wants_help(args: list[str]) -> bool:
    return "--help" in args or "-h" in args


def parse_rows(text: str) -> int | None:
    """--rows N: 1 to 1000, digits only."""
    return int(text) if re.fullmatch(r"[0-9]{1,4}", text) and 1 <= int(text) <= 1000 else None


def basename(path: str) -> str:
    """The file's name, after the last / or \\, on every platform (as ex_basename)."""
    return re.split(r"[\\/]", path)[-1]


def extension(name: str) -> str:
    return name.rsplit(".", 1)[1].lower() if "." in name else ""


def ascii_only(text: str) -> str:
    return "".join(ch if " " <= ch <= "~" else "?" for ch in text)


def printable(text: str) -> str:
    """Text from outside (a file name, a page's message) made safe to print: each C0 control, DEL and C1
    control is "?", so it cannot start an escape sequence, and so is each lone surrogate (on POSIX, a
    byte of the command line that was not UTF-8 comes as U+DC80..U+DCFF); other characters are kept. As
    ex_printable, which makes each byte that is not UTF-8 one "?"."""
    return "".join("?" if ord(ch) < 0x20 or 0x7F <= ord(ch) <= 0x9F or 0xD800 <= ord(ch) <= 0xDFFF else ch
                   for ch in text)


def rnd(x: float) -> int:
    """x >= 0 rounded half up, as (int)(x + 0.5) in C (Python's round() rounds half to even)."""
    return int(x + 0.5)


def cell(meta: dict, key: str) -> float:
    """meta's cw, ch or dpr: CELL's when the terminal gave none, or one no terminal reports (not from
    0.001 to 10000; so no size below divides by zero). As ex_cell."""
    value = meta.get(key)
    usable = isinstance(value, (int, float)) and not isinstance(value, bool) and 0.001 <= value <= 10000
    return float(value) if usable else CELL[key]


def canvas_size(cols: int, rows: int, meta: dict) -> tuple[int, int]:
    """(width, height) in canvas pixels for cols x rows cells (each at least 1): both sides scaled by one
    factor, so that neither is over MAX_CANVAS and the picture keeps its shape. The same expressions, in
    the same order, as ex_canvas_size in common.h."""
    w = cols * cell(meta, "cw") * cell(meta, "dpr")
    h = rows * cell(meta, "ch") * cell(meta, "dpr")
    s = min(1.0, MAX_CANVAS / w, MAX_CANVAS / h)
    return min(MAX_CANVAS, max(1, rnd(w * s))), min(MAX_CANVAS, max(1, rnd(h * s)))


def fit(width: int, height: int, meta: dict, rows: int | None = None, most: int | None = None) -> tuple[int, int]:
    """(rows, cols) for a width x height picture (each at least 1): the pane's width at its aspect
    ratio, or `rows` tall when given; at most `most` rows, and narrower then; never more than LOTS. The
    same expressions, in the same order, as ex_fit in common.h."""
    cw, ch, cols = cell(meta, "cw"), cell(meta, "ch"), max(1, meta.get("c") or 0)
    if rows is None:
        rows = max(1, rnd(min(LOTS, cols * cw * height / (width * ch))))
        if most is None or rows <= most:
            return rows, cols
        rows = most
    return rows, max(1, min(cols, rnd(min(LOTS, rows * ch * width / (height * cw)))))


def page_key(data) -> str:
    """A key a page passed on ({"key": KeyboardEvent.key}), named as the programs name keys; "" for others."""
    key = data.get("key") if isinstance(data, dict) else None
    if not isinstance(key, str):
        return ""
    return PAGE_KEYS.get(key, key if len(key) == 1 else "")


def number(data, key: str, default: float = 0.0) -> float:
    """A number in a page event's data (as ex_json_number), or `default`."""
    value = data.get(key) if isinstance(data, dict) else None
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else default


def flag(data, key: str) -> bool | None:
    """A boolean in a page event's data (as ex_json_bool), or None."""
    value = data.get(key) if isinstance(data, dict) else None
    return value if isinstance(value, bool) else None


def string(data, key: str) -> str | None:
    """A string in a page event's data (as ex_json_string), or None."""
    value = data.get(key) if isinstance(data, dict) else None
    return value if isinstance(value, str) else None


def page_text(data, key: str) -> str:
    """A string in a page event's data, printable and cut at MESSAGE_MOST characters (as ex_page_text); ""
    if none."""
    return printable(string(data, key) or "")[:MESSAGE_MOST]


def page_message(data) -> str:
    """The message of a page's error event ({"message": ...}), printable and cut at MESSAGE_MOST
    characters (as ex_page_message); "" if none."""
    return page_text(data, "message")


def connect(interactive: bool) -> tuple[Termpaper, dict | None]:
    """Open a scope (a handshake one when interactive) and ask the terminal for the pane's size and its
    cell size (mq). The metadata is None when content cannot show (no Termpaper, consent denied, or not
    yet given to an output-only scope): the program prints its plain text fallback then. The scope stays open either way, so on_input still reads
    keys; close it at the end."""
    tp = Termpaper(interactive)
    if not interactive:
        meta = tp.metadata(*FLAGS, "cs")
        # Only under consent y. Under p the pane holds its output until the user answers (RFC 6.7): content
        # sent then would show on Allow, but leave blank rows on Deny, so the plain text prints instead.
        return tp, None if meta is None or meta.get("cs") != "y" else meta
    if tp.available and tp.consent == "p":
        write("Waiting for you to allow content (click Allow on the bar)...\r\n")
        tp.wait_for_consent()
    if not tp.available or tp.consent != "y":
        return tp, None
    return tp, tp.metadata(*FLAGS)


class Inbox:
    """What a program's loop reacts to, in the order it came: keys typed (stdin in raw mode), page events,
    and redraws after a rebuild. The client calls in on its own threads; the loop waits here, so all
    drawing happens on the main thread, in the same order as in the C programs (ex_wait)."""

    def __init__(self) -> None:
        self._items: queue.Queue = queue.Queue()
        self._escape = ""

    def key(self, ch: str) -> None:
        """For Termpaper.on_input."""
        self._items.put(("key", ch))

    def event(self, kind: str) -> Callable[[Any], None]:
        """For Termpaper.on(..., canvas=True): the event's data, as an item of `kind`."""
        return lambda data: self._items.put((kind, data))

    def rebuild(self, tp: Termpaper) -> Callable[[], None]:
        """For Termpaper.on_rebuild: a redraw, True when it is a resume (draw at the cursor)."""
        return lambda: self._items.put(("redraw", tp.resuming))

    def wait(self, kinds, timeout: float | None = None) -> tuple[str | None, Any]:
        """The next item whose kind is in `kinds`, as (kind, value); items of other kinds are dropped.
        (None, None) after `timeout` seconds. Keys come as names: the character, or up, down, left, right."""
        # Ctrl+C is taken as a flag while the queue waits, and raised once it has: a KeyboardInterrupt raised
        # inside the queue's condition (while it takes its lock back) left that lock released, and the
        # program ended on "release unlocked lock" instead of its Ctrl+C (CPython; 1 run in 40 on WSL).
        interrupted: list[bool] = []
        main = threading.current_thread() is threading.main_thread()
        previous = signal.signal(signal.SIGINT, lambda *_: interrupted.append(True)) if main else None
        try:
            return self._wait(kinds, timeout, interrupted)
        finally:
            if main:
                signal.signal(signal.SIGINT, previous)
                if interrupted:
                    if callable(previous):
                        previous(signal.SIGINT, None)
                    elif previous == signal.SIG_DFL:
                        raise KeyboardInterrupt

    def _wait(self, kinds, timeout: float | None, interrupted: list[bool]) -> tuple[str | None, Any]:
        deadline = None if timeout is None else time.monotonic() + timeout
        while not interrupted:
            left = 0.1 if deadline is None else min(0.1, deadline - time.monotonic())
            if left <= 0:
                return None, None
            try:
                kind, value = self._items.get(timeout=left)  # short waits: Ctrl+C works on Windows
            except queue.Empty:
                continue
            if kind == "key":
                value = self._name(value)
                if value is None:
                    continue
            if kind in kinds:
                return kind, value
        return None, None

    def _name(self, ch: str) -> str | None:
        """A key's name, or None inside an escape sequence: ESC [ A is up; ESC then another character is
        that character (a lone Escape is dropped); ESC [ then anything but A-D is dropped. A NUL is the key
        named "", as in ex_on_key (a C string cannot hold it)."""
        if self._escape == "":
            if ch == "\x1b":
                self._escape = "\x1b"
                return None
            return "" if ch == "\x00" else ch
        if self._escape == "\x1b" and ch == "[":
            self._escape = "\x1b["
            return None
        was, self._escape = self._escape, ""
        if was == "\x1b":
            return "" if ch == "\x00" else ch
        return ARROWS.get(ch)
