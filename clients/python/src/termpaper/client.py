"""The Termpaper client: scopes, heartbeat, replay and rebuild (RFC 6-8)."""
from __future__ import annotations

import atexit
import collections
import base64
import json
import os
import signal
import sys
import threading
import time
from contextlib import contextmanager
from typing import Any, Callable

from .blobs import BlobSource, blob_token
from .fnv import BASIS, fnv_hex, fnv_update
from .input import SIGNAL_KEYS, Input, InputEvent, Route, call_filter, input_keys
from .key import make_key
from .stdin_reader import StdinReader
from .wire import BEL, OUT_START, PART_BUDGET, ROUTING, Keys, PartAssembler, body, message_bodies, parse, stream_bodies

# td keys in the order the clients send them (fixtures/1338/canvas.json).
TD_ORDER = ("t", "v", "x", "y", "w", "h", "r", "c", "g", "m", "nf", "tn", "in", "a", "j", "ed")


def _texture_keys(values: dict) -> Keys:
    return [(k, True if values[k] is True else str(values[k])) for k in TD_ORDER if values.get(k) is not None]


def _value_ok(text, longest: int) -> bool:
    """A key value: 1 to `longest` printable ASCII characters, none of ; = and : (as the C client checks)."""
    return (isinstance(text, str) and 1 <= len(text) <= longest
            and all(" " <= ch <= "~" for ch in text) and not any(ch in ";=:" for ch in text))


def _blob_name_ok(name) -> bool:
    """A blob name: 1-64 of 0-9 A-Z a-z . _ - (RFC 9.9). The terminal echoes it in be, into stdin."""
    return isinstance(name, str) and 1 <= len(name) <= 64 and all(ch.isascii() and (ch.isalnum() or ch in "._-") for ch in name)


def _merge(old: Keys, new: Keys) -> Keys:
    merged = dict(old)
    merged.update(new)
    return [(k, merged[k]) for k in TD_ORDER if k in merged]


class End:
    """A row or column counted from the end (RFC 8.2): end(0) is the end row, or the pane's last column."""

    __slots__ = ("n",)

    def __init__(self, n: int):
        if isinstance(n, bool) or not isinstance(n, int) or not 0 <= n <= 65535:
            raise ValueError(f"end(n) takes 0 to 65535 rows or columns from the end, not {n!r}")
        self.n = n

    def __eq__(self, other) -> bool:
        return isinstance(other, End) and other.n == self.n

    def __hash__(self) -> int:
        return hash(("end", self.n))

    def __repr__(self) -> str:
        return f"end({self.n})"


def end(n: int = 0) -> End:
    """An edge counted from the end (RFC 8.2), sent as -n: end(0) is the last row printed, or the last column."""
    return End(n)


_END0 = End(0)


def _edge(name: str, value) -> str:
    """A content edge on the wire (RFC 8.2): n from the start, end(n) as -n, None as an empty value (a free side).
    A plain negative number is refused, so -9 is never taken for end(9)."""
    if value is None:
        return ""
    if isinstance(value, End):
        return f"-{value.n}"
    if isinstance(value, bool) or not isinstance(value, int):
        raise TypeError(f"{name} takes a row or column number, end(n) or None, not {value!r}")
    if not 0 <= value <= 65535:
        raise ValueError(f"{name}={value}: rows and columns are 0 to 65535 from the start; use end(n) to count from the end")
    return str(value)


def _upper_ok(a, b) -> bool:
    """Whether edge a may be the upper (or left) side of b before they resolve (RFC 8.2's static errors)."""
    if a is None or b is None:
        return True
    if isinstance(a, End) and isinstance(b, End):
        return a.n >= b.n
    if isinstance(a, End):
        return False  # from the end above one from the start: they cross as soon as the program prints
    return isinstance(b, End) or a <= b


def content_keys(*, ct=0, cb=9, cl=0, cr=_END0, reserve: bool = True, over: bool = False, mask=None,
                 no_fg: bool = False, tint: bool = False, scale: str | None = None, justify: str | None = None,
                 edges: str | None = None) -> Keys:
    """The placement and blend keys of a c (RFC 8.2 to 8.4), defaults left out, in the clients' order
    (fixtures/1338/content.json)."""
    for name, value in (("ct", ct), ("cb", cb), ("cl", cl), ("cr", cr)):
        _edge(name, value)
    if not _upper_ok(ct, cb):
        raise ValueError(f"ct={ct!r} lies below cb={cb!r} (RFC 8.2: ct is the upper side)")
    if not _upper_ok(cl, cr):
        raise ValueError(f"cl={cl!r} lies right of cr={cr!r} (RFC 8.2)")
    keys: Keys = [("cb", _edge("cb", cb))]
    if not (ct == 0 and not isinstance(ct, (End, bool)) and ct is not None):
        keys.append(("ct", _edge("ct", ct)))
    if not (cl == 0 and not isinstance(cl, (End, bool)) and cl is not None):
        keys.append(("cl", _edge("cl", cl)))
    if cr != _END0:
        keys.append(("cr", _edge("cr", cr)))
    if not reserve:
        keys.append(("nr", True))
    if over:
        keys.append(("ov", True))
    if mask is not None:
        m = str(mask)
        if not (m in ("*", "d") or (m.isdigit() and str(int(m)) == m and int(m) <= 255)
                or (len(m) == 7 and m[0] == "#" and all(c in "0123456789abcdefABCDEF" for c in m[1:]))):
            raise ValueError(f"mask must be '*', 'd', a palette index 0-255 or '#rrggbb', not {mask!r}")
        keys.append(("m", m))
    if no_fg:
        keys.append(("nf", True))
    if tint:
        keys.append(("tn", True))
    if scale is not None:
        if scale not in ("fit", "fill", "stretch"):
            raise ValueError(f"scale must be 'fit', 'fill' or 'stretch', not {scale!r}")
        keys.append(("a", scale))
    if justify is not None:
        if not (isinstance(justify, str) and len(justify) == 2 and justify[0] in "lcr" and justify[1] in "tcb"):
            raise ValueError(f"justify is l, c or r then t, c or b ('cc', 'lt'), not {justify!r}")
        keys.append(("j", justify))
    if edges is not None:
        if not (isinstance(edges, str) and 1 <= len(edges) <= 2 and all(c in "ct" for c in edges)):
            raise ValueError(f"edges is c (clamp) or t (tile), once or for each axis, not {edges!r}")
        keys.append(("ed", edges))
    return keys


def reserved(keys) -> int:
    """The line feeds a c's program prints after it (RFC 8.3): cb + 1 when both row edges count from the anchor and
    nr is not set; else none (end-tied, a free side)."""
    k = dict(keys)
    cb, ct = k.get("cb", ""), k.get("ct", "0")
    if "nr" in k or not isinstance(cb, str) or not cb.isdigit() or not isinstance(ct, str) or not ct.isdigit():
        return 0
    return int(cb) + 1


def _lifetime_keys(lifetime: str) -> Keys:
    """l (spec 1.1): sent only as l=r; f is the default."""
    if lifetime not in _LIFETIMES:
        raise ValueError(f"lifetime must be 'f' (freeze to a still) or 'r' (remove), not {lifetime!r}")
    return [("l", "r")] if lifetime == "r" else []

HEARTBEAT_S = 2.5
REPLY_TIMEOUT_S = 2.0
_SIGTSTP = getattr(signal, "SIGTSTP", None)  # None on Windows
_SIGCONT = getattr(signal, "SIGCONT", None)  # None on Windows
# Signals that end a program without atexit (a kill, a hangup, Ctrl+\): handled while raw (POSIX).
# SIGINT is not among them: Python raises KeyboardInterrupt, and atexit gives the terminal back.
_EXIT_SIGNALS = tuple(s for s in (getattr(signal, n, None) for n in ("SIGTERM", "SIGHUP", "SIGQUIT"))
                      if s is not None)
_LIFETIMES = ("f", "r")
_now = time.monotonic  # the heartbeat clock; tests replace it
WAIT_SLICE_S = 0.05  # blocking waits wake this often, so Ctrl+C is handled on Windows
_NUMERIC = {"wh": int, "ww": int, "r": int, "c": int, "cw": float, "ch": float, "dpr": float}


def _values(keys: dict) -> dict:
    out: dict = {}
    for key, value in keys.items():
        if key in _NUMERIC and isinstance(value, str):
            out[key] = _NUMERIC[key](value)
        elif key == "cs" and isinstance(value, str):
            out[key] = value
        elif key == "v" and isinstance(value, str) and value.isdigit():
            out[key] = int(value)  # the protocol's version (RFC 5.2)
        elif key == "f" and isinstance(value, str):
            out[key] = value.split(",")  # its features (RFC 5.3)
    return out


# How long close() waits for the answer to a heartbeat still on its way.
BEAT_ANSWER_WAIT_S = 2.0
# A heartbeat unanswered this long: the scope is taken as lapsed, and rebuilt (RFC 6.5).
HR_TIMEOUT_S = 10.0
# The hashes kept for the heartbeat's check, at most (RFC 6.5): past it the oldest go, and an hr naming
# one of them rebuilds.
MAX_SENT = 4096
# close() reads on until the terminal has been quiet this long after sc;x, and at most this long.
CLOSE_QUIET_S = 0.15
CLOSE_DRAIN_S = 0.6


def _console_ctrl_c() -> bool:
    """Windows: a CTRL_C_EVENT to every process on this console, as a Ctrl+C typed there sends (a generated event
    reaches them whatever the console's input mode). True if sent."""
    import ctypes
    return bool(ctypes.WinDLL("kernel32").GenerateConsoleCtrlEvent(0, 0))


class Termpaper:
    """A program's connection to the terminal.

    interactive=True opens a handshake scope: content can talk back, and the
    client keeps a heartbeat. If anything goes out of step (a lapse while
    suspended, a lost message, consent granted later), the client replays
    what it sent and calls the on_rebuild callbacks so the program redraws.
    interactive=False opens an output-only scope: nothing is read back.
    On POSIX, Ctrl+Z ends the scope before the job stops, and fg opens a new one and rebuilds:
    on_rebuild functions then see resuming True and draw at the cursor (spec 1.4).

    heartbeat: seconds between heartbeats (hb). None sends none: then nothing
    notices a lapse, so no rebuild happens, and a be (a blob the terminal lacks)
    is never answered, unless job control (POSIX, main thread) keeps the service
    thread running anyway. A long blob stream still beats between its parts.
    """

    def __init__(self, interactive: bool = True, *, out=None, stdin=None, heartbeat: float | None = HEARTBEAT_S,
                 on_error: Callable[[dict], None] | None = None):
        self.interactive = interactive
        # Error replies (RFC 6.8): asked for (q=1 on the handshake sc) only when there is someone to tell.
        self._on_error = on_error
        # When the oldest heartbeat still unanswered was sent; None while none is waiting (RFC 6.5).
        self._beat_waiting_since: float | None = None
        self.available = False
        self._out = out if out is not None else sys.stdout
        self._stdin = stdin
        self._lock = threading.RLock()  # the output, the message hash and the reader's raw mode
        # Held for a whole message, so nothing splits a blob's parts; hb takes only _lock and may.
        # Lock order: _rebuild_lock, _blob_lock, _send_lock, _lock.
        self._send_lock = threading.RLock()
        self._last_beat = _now()
        # Set while no heartbeat is waiting for its hr: close() waits for one that is, so the terminal's
        # answer is read here and never reaches the shell as typed input (the soak of 2026-11-12:
        # nine_canvases ended with "1338;hr;...;cs=y" on PowerShell's command line).
        self._beat_answered = threading.Event()
        self._beat_answered.set()
        # When the terminal last sent a message (monotonic s): close() reads on until it has been quiet a
        # moment, so a page's message sent before the terminal saw sc;x is read here too.
        self._last_heard = 0.0
        self._beat_every = heartbeat or HEARTBEAT_S  # a long blob stream beats itself this often
        self._input_cb: Callable[[str], None] | None = None  # on_input
        # Input to pages (RFC 7.4): the filter for pages made from now on, each page's own, the events the page
        # has still to answer (by number), and the keys in the order they came, typed in that order.
        self._scope_filter: Callable[[InputEvent], Route | None] | None = None
        self._filters: dict[tuple[str, int], Callable[[InputEvent], Route | None]] = {}
        self._offered: dict[int, InputEvent] = {}
        self._keys_in_order: collections.deque[InputEvent] = collections.deque()
        self._reader_ident: int | None = None  # the thread that reads the terminal's messages
        # _offered, _keys_in_order and _orphaned are the reader thread's; a rebuild or close on another thread
        # moves the events still waiting to _orphaned under this lock, and the reader settles them (types
        # their keys) at its next message, so on_input is only ever called by one thread at a time.
        self._input_lock = threading.RLock()
        self._orphaned: list[InputEvent] = []
        # First-focus pages that take keys (RFC 7.4): while there are any, the terminal's signal keys are bytes
        # here (_update_signals), so a page may keep Ctrl+C; one it leaves the client raises itself (_raise_key).
        self._key_pages: set[tuple[str, int]] = set()
        self._signals_off = False
        self._held_signals: list[str] | None = None  # close() holds the signal keys it settles (F3)
        self._foreign_cb: Callable[[str], None] | None = None  # on_foreign
        self._parts = PartAssembler()  # input messages in parts (RFC 3.6); read on the reader thread
        self._rebuild_lock = threading.Lock()
        self._key = make_key()
        self._k: str | None = None
        self._hash = BASIS
        self._sent: list[str] = []
        self._confirmed: str | None = None
        self._consent = "y"
        self._consent_changed = threading.Condition()
        self._reopening = False  # consent became y: True until the scope is reopened and replayed
        self._cache: dict[str, tuple[str, Keys, bytes | None]] = {}
        self._listeners: dict[tuple[str, int | None, str], list[Callable[[Any], None]]] = {}
        self._rebuilders: list[Callable[[], None]] = []
        self._subscriptions: dict[str, Callable[[dict], None]] = {}
        self._pending: dict[str, tuple[threading.Event, list]] = {}
        self._handles = 0
        self._rebuild_wanted = threading.Event()
        self._resumed = threading.Event()  # set by SIGCONT, handled by the heartbeat thread
        self._wake = threading.Event()
        self._stopped = threading.Event()
        self._closed = False
        self._modes: tuple[str, str] | None = None  # terminal_modes(on, off)
        # Held for each write to the terminal: a Ctrl+Z that finds it taken, mid-frame, leaves its
        # stop to the writer (_stop_deferred) instead of writing inside the frame. A plain Lock, so
        # the handler's try fails inside its own thread's write too; _framed nests by owner instead.
        self._frame_lock = threading.Lock()
        self._frame_owner: int | None = None
        self._tstp_installed = False
        self._tstp_previous: Any = None  # the program's SIGTSTP handler, given back at close()
        self._exit_previous: dict[int, Any] | None = None  # the program's _EXIT_SIGNALS handlers, once taken
        self._cont_previous: Any = None  # and its SIGCONT handler
        self._opening: str | None = None  # the key of a handshake scope whose sc is out, until its reply is read
        self._opening_ended = False  # the SIGTSTP handler ended that scope (its reply was in)
        self._rebuilding = False  # from ending the old scope until the replay is done
        self._rows_owed = 0  # rows of content held back for a replay; line feeds if no scope opens
        self._stop_deferred: list[bool] = []  # popped (atomically) by whoever stops the job
        self._reader: StdinReader | None = None
        self._idle_reader: StdinReader | None = None  # stopped when no scope opened; started again for on_input
        self._asking = 0  # metadata() calls awaiting a reply: the reader must run for them
        self._blobs: dict[tuple[int, str], BlobSource] = {}
        self._held: set[str] = set()  # hashes the terminal holds under our token (bh, and what we sent since)
        # (name, hash) pairs whose last bl was the answer to a be, in this scope
        self._answered: set[tuple[str, str]] = set()
        self._blob_lock = threading.RLock()  # _blobs, _held, _answered, _blob_stats: reader, heartbeat and program threads
        self._refusals: collections.deque[tuple[str | None, dict]] = collections.deque()  # be, answered by _service
        self._blob_stats = {"data": 0, "refs": 0}
        self._beats = bool(interactive and heartbeat)  # the service thread sends hb only then
        self._suspended = False  # Ctrl+Z ended the scope; SIGCONT reopens it (spec 1.4)
        self._resuming = False  # on_rebuild functions run after a resume
        atexit.register(self.close)
        self._open()
        self._install_job_control()
        if self._beats or self._tstp_installed:
            threading.Thread(target=self._heartbeat_loop, args=(heartbeat or HEARTBEAT_S,), daemon=True).start()

    # ---- public API ---------------------------------------------------------

    def content(self, i: int, html: str, *, ct=0, cb=9, cl=0, cr=_END0, lifetime: str = "f",
                reserve: bool = True, over: bool = False, mask=None, no_fg: bool = False, tint: bool = False,
                scale: str | None = None, justify: str | None = None, edges: str | None = None,
                focus: str = "first", accepts: Input = Input.ALL,
                input_filter: Callable[[InputEvent], Route | None] | None = None, signal_keys: bool = True) -> None:
        """Show `html` at the cursor (line feed mode, RFC 8). Its rectangle (8.2): rows ct to cb of its span and
        columns cl to cr, inclusive; n counts from the line it starts on (rows) or the left (columns), end(n) from
        the last row the program has printed or the right, None leaves a side free (the page's own size). The
        default, cb=9, is ten rows as wide as the pane. reserve: with both row edges counted from the start, the
        library prints cb + 1 line feeds after it (8.3), so the rows exist; send it at column 1 then. False (nr):
        it lies over or under the text there, and prints none. over (ov): drawn over the text; by default it lies
        under it, each cell's background drawn over it but where its colour matches mask (8.4: '*', 'd', a
        palette index or '#rrggbb'). no_fg (nf) hides the glyphs over it, tint (tn) paints its alpha in each cell's
        colour; scale and justify place a page that states its size (termpaper.setSize); edges is accepted.
        lifetime: what happens when it ends (the program exits, is suspended, or replaces it):
        "f" freezes it to a still; "r" removes it, and its blank rows go at the next prompt.
        focus: "first" (the page is offered the input over it, no click needed) or "modal" (a click gives it
        the keyboard, Escape takes it back). accepts: the kinds of input it is offered (RFC 7.4).
        input_filter: routes each event offered to the page (see input_filter()); default the scope's.
        signal_keys: a first-focus page that accepts keys is offered Ctrl+C, Ctrl+Z and Ctrl+\\ like any key, and
        while it is up the system's handling of them is off; the client's reader raises one no page keeps, so
        they still interrupt a busy program (RFC 7.4). False (sk=0): they are never offered to the page, and the
        system keeps them."""
        place = content_keys(ct=ct, cb=cb, cl=cl, cr=cr, reserve=reserve, over=over, mask=mask, no_fg=no_fg,
                             tint=tint, scale=scale, justify=justify, edges=edges)
        keys: Keys = [("i", str(i)), *place, *_lifetime_keys(lifetime),
                      *self._page_input(("i", i), focus, accepts, input_filter, signal_keys)]
        self._message("c", keys, html.encode("utf-8"), cache=f"c:{i}", rows=reserved(keys))

    def input_filter(self, fn: Callable[[InputEvent], Route | None] | None):
        """The input filter for pages made from now on that name none of their own (RFC 7.4); None removes it.
        Usable as a decorator. A page made with a filter sends every event the terminal offers it here first:
        fn(ev) runs on the reader thread (keep it quick, never block in it) and returns where it goes:
        Route.PAGE (the default, also for None), Route.CONSOLE (typed to on_input, or the terminal scrolls)
        or Route.DROP. The page's answer: ev.on_claimed(cb), or ev.take() and later ev.claimed(timeout).
        A filter set after a page was sent applies from that page's next content() or canvas()."""
        self._scope_filter = fn
        return fn

    def _page_input(self, page: tuple[str, int], focus: str, accepts: Input,
                    fn: Callable[[InputEvent], Route | None] | None, signal_keys: bool = True) -> Keys:
        """A page's fo, ac, rf and sk, and its filter kept for the events to come."""
        fn = fn if fn is not None else self._scope_filter
        routed = fn is not None and self.interactive
        takes_keys = focus == "first" and isinstance(accepts, Input) and Input.KEY in accepts and self.interactive
        signals = bool(signal_keys) and takes_keys
        keys = input_keys(focus, accepts, routed, takes_keys and not signal_keys)
        if routed:
            self._filters[page] = fn
        else:
            self._filters.pop(page, None)
        if signals:
            self._key_pages.add(page)
        else:
            self._key_pages.discard(page)
        self._update_signals()
        return keys

    def _update_signals(self) -> None:
        """The terminal's signal keys are bytes here while a first-focus page that takes keys is up (a page may
        keep Ctrl+C, RFC 7.4); otherwise the system's, as before. Only with a live handshake scope."""
        off = bool(self._key_pages) and self.interactive and self.available and not self._closed
        self._signals_off = off
        set_off = getattr(self._reader, "set_signals_off", None)  # a test's reader may have none
        if set_off is not None:
            set_off(off)

    def _raise_key(self, ch: str) -> bool:
        """A signal key no page kept: what the system would have done with it, done here. POSIX: SIGINT (Ctrl+C),
        SIGTSTP (Ctrl+Z) or SIGQUIT (Ctrl+\\) to the process group, as the tty sends it. Windows: a CTRL_C_EVENT to the
        console's processes for Ctrl+C (Python's KeyboardInterrupt and the program's own handler work as ever,
        and its console children are interrupted with it, as by a Ctrl+C there); Ctrl+Z and Ctrl+\\ are no
        signals there, and are typed. True if raised."""
        if sys.platform == "win32":
            if ch != "\x03":
                return False
            # A CTRL_C_EVENT to every process on the console, as a Ctrl+C there would send (the C client's too):
            # a child the program waits on (os.system's) is interrupted with it, and Python's own handler makes
            # it SIGINT here. Only if the console will not, SIGINT in this process.
            try:
                if _console_ctrl_c():
                    return True
            except (AttributeError, OSError):
                pass
            signal.raise_signal(signal.SIGINT)
            return True
        sig = {"\x03": signal.SIGINT, "\x1a": getattr(signal, "SIGTSTP", None), "\x1c": getattr(signal, "SIGQUIT", None)}.get(ch)
        if sig is None:
            return False
        try:
            os.killpg(os.getpgrp(), sig)
        except OSError:
            signal.raise_signal(sig)
        return True

    def send(self, i: int, name: str, data: Any = None, *, canvas: bool = False) -> None:
        """Send an event to item i's page: content, or canvas i with canvas=True."""
        if self.interactive:
            key = "v" if canvas else "i"
            self._message("x", [(key, str(i))], json.dumps({"name": name, "data": data}).encode("utf-8"))

    def on(self, name: str, callback: Callable[[Any], None] | None = None, *, item: int | None = None, canvas: bool = False):
        """Listen for events named `name` from item `item`'s page (any item if None); canvas pages with canvas=True.
        The event "closed" fires when the terminal ends an item (e)."""
        kind = "v" if canvas else "i"

        def register(fn: Callable[[Any], None]) -> Callable[[Any], None]:
            self._listeners.setdefault((kind, item, name), []).append(fn)
            return fn
        return register(callback) if callback is not None else register

    def on_rebuild(self, fn: Callable[[], None]) -> Callable[[], None]:
        """Register a draw function: called now, and after every rebuild.

        A rebuild replays content, canvases and textures, but not draw runs
        (pen, glyphs, draw_rect): the cells drawn in the old scope keep its
        frozen frame. Bind them again from here, in the same place, so they
        show the new scope's live canvases."""
        self._rebuilders.append(fn)
        self._call(fn)
        return fn

    @property
    def consent(self) -> str:
        """The pane's consent as the terminal last reported it: 'y' (allowed),
        'p' (the user has not chosen yet; content is held back) or 'n' (denied)."""
        return self._consent

    @property
    def resuming(self) -> bool:
        """True while on_rebuild functions run after the job was resumed (fg) from Ctrl+Z: its pages
        ended at the stop (spec 1.4), so draw at the cursor, not over the old place."""
        return self._resuming

    def wait_for_consent(self, timeout: float | None = None) -> str:
        """Block while consent is 'p'. Returns 'y' once the scope has been reopened
        under the new consent (what was sent is replayed and on_rebuild callbacks
        have run, so drawing now reaches the terminal), or 'n' if the user denied it.
        After `timeout` seconds it returns the current value. If the terminal stops
        answering while the scope is reopened, `available` turns False and it
        returns 'p': content still cannot show. Needs the heartbeat, which is what
        hears the change."""
        decided = lambda: self._consent == "n" or (self._consent == "y" and not self._reopening)  # noqa: E731
        deadline = None if timeout is None else time.monotonic() + timeout
        with self._consent_changed:
            # Short waits, as run() does: on Windows an untimed wait ignores Ctrl+C.
            while not decided():
                left = WAIT_SLICE_S if deadline is None else min(WAIT_SLICE_S, deadline - time.monotonic())
                if left <= 0:
                    break
                self._consent_changed.wait(left)
            if self._consent == "y" and not self._reopening and not self.available:
                return "p"  # allowed, but the scope could not be reopened
            return self._consent

    # ---- canvas address mode (RFC 9) --------------------------------------------

    def canvas(self, v: int, html: str, w: int | None = None, h: int | None = None, lifetime: str = "f", *,
               focus: str = "first", accepts: Input = Input.ALL,
               input_filter: Callable[[InputEvent], Route | None] | None = None, signal_keys: bool = True) -> None:
        """Define canvas v: an HTML page drawing into a w × h canvas (both needed for a new id),
        or give an existing canvas a new page. Replayed on a rebuild. lifetime: "f" freezes it to
        its last frame when it ends; "r" removes it, erasing its cells. focus, accepts, input_filter and
        signal_keys: as for content(), over the canvas's interactive cells (RFC 7.4)."""
        end = _lifetime_keys(lifetime)
        keys: Keys = [("v", str(v))]
        if w is not None:
            keys.append(("w", str(w)))
        if h is not None:
            keys.append(("h", str(h)))
        keys += end
        keys += self._page_input(("v", v), focus, accepts, input_filter, signal_keys)
        self._message("cv", keys, html.encode("utf-8"), cache=f"cv:{v}")

    def texture(self, t: int, v: int | None = None, *, x=None, y=None, w=None, h=None, rows=None, cols=None,
                grid=None, mask=None, no_fg=None, tint=None, interactive=None, scale=None, justify=None,
                edges=None) -> None:
        """Define or update texture t (td). Keys left out keep their values; the merged definition is replayed."""
        update = _texture_keys({
            "t": t, "v": v, "x": x, "y": y, "w": w, "h": h, "r": rows, "c": cols,
            "g": None if grid is None else f"{grid[0]}x{grid[1]}", "m": mask,
            "nf": no_fg or None, "tn": tint or None, "in": interactive or None,
            "a": scale, "j": justify, "ed": edges,
        })
        cached = self._cache.get(f"td:{t}")
        self._cache.pop(f"tx:{t}", None)
        self._cache[f"td:{t}"] = ("td", _merge(cached[1] if cached else [], update), None)
        self._message("td", update)

    def release_canvas(self, v: int, n: int = 1) -> None:
        for i in range(v, v + n):
            self._cache.pop(f"cv:{i}", None)
            self._forget_blobs(i)
            self._key_pages.discard(("v", i))
        self._update_signals()
        self._message("cx", [("v", str(v))] + ([("n", str(n))] if n != 1 else []))

    def release_texture(self, t: int, n: int = 1) -> None:
        """Release texture ids. Ids inside a grid defined at another id are remembered, and replayed after it."""
        for i in range(t, t + n):
            if self._cache.pop(f"td:{i}", None) is None:
                self._cache[f"tx:{i}"] = ("tx", [("t", str(i))], None)
        self._message("tx", [("t", str(t))] + ([("n", str(n))] if n != 1 else []))

    def pen(self, t: int, offset: tuple[int, int] | None = None) -> None:
        """Start a draw run (d): characters printed now bind to texture t."""
        keys: Keys = [("t", str(t))]
        if offset is not None:
            keys.append(("o", f"{offset[0]},{offset[1]}"))
        self._message("d", keys)

    def glyphs(self, t: int, first: int, count: int | None = None) -> None:
        """Start a glyph run: code point first + k draws texture t + k."""
        keys: Keys = [("t", str(t)), ("u", str(first))]
        if count is not None:
            keys.append(("n", str(count)))
        self._message("d", keys)

    def pen_end(self) -> None:
        self._message("d", [])

    @contextmanager
    def drawing(self, t: int, offset: tuple[int, int] | None = None):
        """`with tp.drawing(t):` binds what is printed inside to texture t."""
        self.pen(t, offset)
        try:
            yield self
        finally:
            self.pen_end()

    def draw_rect(self, t: int, offset: tuple[int, int] | None = None) -> None:
        """dr: the texture's rows × columns of spaces at the cursor, bound to it; the cursor ends below."""
        keys: Keys = [("t", str(t))]
        if offset is not None:
            keys.append(("o", f"{offset[0]},{offset[1]}"))
        self._message("dr", keys)

    def blob(self, v: int, name: str, source, mime: str | None = None) -> None:
        """Send a blob to canvas v's page under `name` (bl): a file path (str or Path) or bytes.
        A file is hashed when first sent and read only to send its data; a rebuild sends a
        reference for each blob the terminal still holds. Needs a handshake scope. A blob the
        terminal refuses twice, or a file that cannot be read, fires 'blob-error' on the canvas
        (listen with on('blob-error', cb, canvas=True)). name: 1-64 of 0-9 A-Z a-z . _ -
        (the terminal echoes it in be); mime 1-127 printable ASCII characters without ; = or : (so
        the first part stays under 64 KiB); otherwise ValueError."""
        if not _blob_name_ok(name):
            raise ValueError(f"blob name must be 1-64 of 0-9 A-Z a-z . _ - (got {name!r})")
        if mime is not None and not _value_ok(mime, 127):
            raise ValueError(f"blob mime type must be 1-127 printable characters without ; = or : (got {mime!r})")
        if not self.interactive:
            return
        source = BlobSource(source, mime)
        with self._blob_lock:
            self._blobs[(v, name)] = source
            self._answered = {pair for pair in self._answered if pair[0] != name}
        self._send_blob(v, name, source)

    def metadata(self, *flags: str, timeout: float = REPLY_TIMEOUT_S) -> dict | None:
        """Ask the terminal for sizes and consent (mq). None if it does not answer."""
        with self._lock:
            self._asking += 1
            self._ensure_reader()
        try:
            h = self._handle()
            event, slot = self._expect(f"mr:{h}")
            self._write(message_bodies("mq", [("h", h), *[(f, True) for f in flags]]), hashed=False)
            keys = self._await(f"mr:{h}", event, slot, timeout)
        finally:
            with self._lock:  # read for the reply only: with no scope, the terminal goes back
                self._asking -= 1
                self._park_idle_reader()
        return None if keys is None else _values(keys)

    def subscribe(self, callback: Callable[[dict], None], *flags: str) -> str | None:
        """Call `callback` with the values now and whenever they change (ms)."""
        if not self.interactive or self._k is None:
            return None
        h = self._handle()
        self._subscriptions[h] = callback
        self._message("ms", [("h", h), *[(f, True) for f in flags]], cache=f"ms:{h}")
        return h

    def unsubscribe(self, handle: str) -> None:
        self._subscriptions.pop(handle, None)
        self._cache.pop(f"ms:{handle}", None)
        self._message("ms", [("h", handle)])

    def terminal_modes(self, on: str, off: str) -> None:
        """Turn terminal modes on (escape sequences, for example mouse reporting) for as long
        as the program runs: writes `on` now and `off` at close(). On POSIX, `off` is also
        written when the job is stopped (Ctrl+Z, SIGTSTP), so the shell does not get the modes,
        and `on` again when it resumes (written by the heartbeat thread, so it needs one).
        `off` never lands inside a Termpaper message: a Ctrl+Z that arrives while one is being
        written (by any thread) waits for it, and the job stops right after that message.
        Call it from the main thread. close() gives SIGTSTP back to the handler the program had before."""
        with self._send_lock, self._lock:
            if self._closed:
                return
            self._modes = (on, off)
            with self._framed():
                self._out.write(on)
                self._out.flush()
        self._install_job_control()

    def run(self) -> None:
        """Block until stop() or Ctrl+C."""
        main = threading.current_thread() is threading.main_thread()
        # Ctrl+C only notes itself: the handler runs on this thread, maybe inside the wait below, which
        # holds the event's lock, so setting the event there (stop()) waited on that lock for good and
        # the program never ended (the soak's pacman, nine-canvases and calc, 2026-11-13: their stacks).
        interrupted: list[bool] = []
        previous = signal.signal(signal.SIGINT, lambda *_: interrupted.append(True)) if main else None
        try:
            while not interrupted and not self._stopped.wait(0.05):
                pass
        finally:
            if main:
                signal.signal(signal.SIGINT, previous)
        if interrupted:
            self.stop()

    def stop(self) -> None:
        self._stopped.set()

    def close(self) -> None:
        """End the scope (sc;k;x) and restore the terminal."""
        if self._closed:
            return
        self._closed = True
        self._key_pages.clear()
        self._signals_off = False  # the reader's stop gives the terminal its modes from before, signals included
        self._stopped.set()
        self._wake.set()  # wake the heartbeat thread so it exits
        # A heartbeat still waiting for its answer: read the answer first (at most BEAT_ANSWER_WAIT_S; a
        # terminal that never answers costs that once). Before the sc;x: behind it, the terminal sends no
        # answer at all (pane-protocol.ts drops a reply to an ended scope), and the wait would be in vain.
        if self._reader is not None and not self._beat_answered.is_set():
            self._beat_answered.wait(BEAT_ANSWER_WAIT_S)
        if self._k is not None:
            try:
                self._write([f"sc;k={self._k};x"], hashed=False)
            except (ValueError, OSError):
                pass
        # Messages on their way when the terminal took the sc;x (a page's events, the soak's player: an x
        # left on the shell's command line): read until the terminal has been quiet for CLOSE_QUIET_S, at
        # most CLOSE_DRAIN_S, so none reaches the shell as typed input.
        if self._reader is not None and self.interactive:
            sent = time.monotonic()
            tick = threading.Event()  # never set: a wait that is not the program's time.sleep
            while True:
                now = time.monotonic()
                if now - max(sent, self._last_heard) >= CLOSE_QUIET_S or now - sent >= CLOSE_DRAIN_S:
                    break
                tick.wait(0.01)
        if self._modes is not None:
            try:
                with self._send_lock, self._lock, self._framed():
                    self._out.write(self._modes[1])
                    self._out.flush()
            except (ValueError, OSError):
                pass
        if self._tstp_installed and threading.current_thread() is threading.main_thread():
            self._tstp_installed = False
            # None: the handler was not set from Python; the default is the nearest.
            for sig, previous in ((_SIGTSTP, self._tstp_previous), (_SIGCONT, self._cont_previous)):
                try:
                    signal.signal(sig, previous if previous is not None else signal.SIG_DFL)
                except (ValueError, OSError, TypeError):
                    pass
        # Under the lock: a heartbeat reapplying raw mode must not land after
        # stop() has restored the terminal.
        with self._lock:
            reader = self._reader
            if reader is not None:
                reader.stop()
        join = getattr(reader, "join", None)  # a test's reader may have none
        if join is not None:
            join()  # out of its read before the program exits
        # The reader is gone: the events still waiting are settled here (their keys typed), on this thread alone.
        # A signal key among them is held, not raised here: raised on this thread, its KeyboardInterrupt would
        # cut close() short, losing the keys after it and the exit handlers' give-back (final review F3).
        self._held_signals = []
        try:
            self._settle_inputs()
            self._settle_orphans()
        finally:
            held, self._held_signals = self._held_signals, None
        self._give_back_exit_signals()  # after the stop: until then a kill still gives the terminal back
        # Then the first one held does what it would have done: everything is given back by now.
        if held:
            self._raise_key(held[0])

    @staticmethod
    def decode_drop(data: dict) -> tuple[str, bytes]:
        return data["name"], base64.b64decode(data["data"])

    def status(self) -> dict:
        """The scope and hash-check state, for diagnostics."""
        with self._lock:
            unconfirmed = len(self._sent) - (1 if self._confirmed is not None else 0)
            return {"key": self._key, "short": self._k, "confirmed": self._confirmed, "unconfirmed": unconfirmed,
                    "blobs": dict(self._blob_stats)}


    # ---- scope --------------------------------------------------------------

    def _open(self) -> None:
        # The scope's state changes inside a frame, which a Ctrl+Z waits for: the SIGTSTP handler
        # sees either no scope, a scope opening (_opening, its sc out) or the scope, never between.
        if not self.interactive:
            with self._send_lock, self._lock, self._framed():
                if self._suspended:
                    return  # stopped before the scope opened: the resume opens it
                self._emit(message_bodies("sc", [("k", self._key)]), hashed=False)
                self._k = self._key
            self.available = True
            self._update_signals()
            return
        self._ensure_reader()
        sc_keys = [("k", self._key), ("h", True), ("bc", blob_token())]
        if self._on_error is not None:
            sc_keys.append(("q", "1"))
        bodies = message_bodies("sc", sc_keys)
        event, slot = self._expect("sr")
        with self._send_lock, self._lock, self._framed():
            if self._suspended:
                self._pending.pop("sr", None)
                return  # stopped before the scope opened: the resume opens it
            self._hash = fnv_update(BASIS, bodies[0])
            self._sent = [fnv_hex(self._hash)]
            self._confirmed = None
            self._emit(bodies, hashed=False)
            self._opening = self._key
        keys = self._await("sr", event, slot, REPLY_TIMEOUT_S)
        if keys and isinstance(keys.get("cs"), str):
            self._set_consent(keys["cs"])  # a refused scope reports it too (cs=n)
        answered = bool(keys) and keys.get("k") == self._key and isinstance(keys.get("s"), str)
        with self._send_lock, self._lock, self._framed():
            # None: a Ctrl+Z stopped the job while this scope opened; the resume opens another.
            ended, self._opening = self._opening is None, None
            if ended and answered and not self._opening_ended:
                self._emit([f"sc;k={keys['s']};x"], hashed=False)  # the reply came during the stop
            elif not ended and answered:
                self._k = keys["s"]
        if ended:
            return
        if self._k is None:
            self.available = False
            self._update_signals()
            with self._blob_lock:
                self._held = set()
            # No Termpaper, or refused: give the terminal back to the program's fallback, unless it reads keys.
            if self._reader is not None and self._input_cb is None:
                self._reader.stop()
                self._idle_reader, self._reader = self._reader, None
            return
        bh = keys.get("bh")
        with self._blob_lock:
            self._held = set(bh.split(",")) if isinstance(bh, str) and bh else set()
            self._answered = set()
        self.available = True
        self._update_signals()

    def _rebuild(self, resuming: bool = False) -> None:
        # Hold waiters until the scope is reopened and redrawn: the rebuild's own
        # sr can be what reports y (consent given while the scope had lapsed).
        with self._consent_changed:
            self._reopening = True
        self._resuming = resuming
        try:
            self._rebuild_locked()
        finally:
            self._resuming = False
            # Wake wait_for_consent, unless another rebuild was asked for meanwhile
            # (consent may have turned y after this one reopened the scope).
            with self._consent_changed:  # a Condition's lock is reentrant
                self._set_consent(self._consent, reopening=self._reopening and self._rebuild_wanted.is_set())

    def _rebuild_locked(self) -> None:
        with self._rebuild_lock:
            if self._closed:
                return
            with self._send_lock, self._lock, self._framed():
                if self._k is not None:
                    self._emit([f"sc;k={self._k};x"], hashed=False)
                self._k = None
                self._rebuilding = True  # a Ctrl+Z from here on is a suspend (_end_scope_for_stop)
                if self._resuming:
                    self._suspended = False  # handed over in one frame: content() holds its rows back throughout
            self._settle_inputs()  # the old scope's events get no answer now
            try:
                # New random bits, drawn again until the key differs from the old one: with 22 bits of PID
                # only 10 are random, so one rebuild in 1024 would otherwise get its old key back, and a
                # rebuild after a key collision (RFC 6.1) could collide again. As tp__fresh_key in C.
                old, self._key = self._key, make_key()
                while self._key == old:
                    self._key = make_key()
                self._open()
                with self._send_lock, self._lock, self._framed():
                    opened = self._k
                    if opened is not None:
                        replay = list(self._cache.values())
                        self._rows_owed = 0  # the replay makes them
                    elif not self._suspended and self._rows_owed:
                        # No scope (no terminal, or refused): the held-back content keeps its rows.
                        self._out.write("\n" * self._rows_owed)
                        self._out.flush()
                        self._rows_owed = 0
                if opened is None:
                    return
                for cmd, keys, data in replay:
                    rows = reserved(keys) if cmd == "c" else 0
                    if not self._message(cmd, keys, data, rows=rows):
                        return  # a Ctrl+Z ended the scope: the resume replays it all
                    if cmd == "cv":
                        # Blobs follow their canvas, before textures and drawing (spec 5.1).
                        self._replay_blobs(int(dict(keys)["v"]))
                if self._k != opened:
                    return
                for fn in list(self._rebuilders):
                    self._call(fn)
            finally:
                self._rebuilding = False

    def _service(self) -> bool:
        """Handle a resume or a wanted rebuild; True if it sent a heartbeat."""
        if self._closed:
            return False
        beat = False
        self._answer_refusals()
        if self._resumed.is_set():
            self._resumed.clear()
            with self._lock:  # close() stops the reader under it
                if not self._closed and self._reader is not None:
                    self._reader.reapply_raw_mode()
            self._modes_on_again()
            if self._suspended:
                # Ctrl+Z ended the scope: a new one, and everything drawn again, at the cursor (spec 1.4).
                # The rebuild clears _suspended in its first frame.
                self._rebuild(resuming=True)
            else:
                self._beat()  # a scope that lapsed while stopped is reported at once
            beat = True
        if self._rebuild_wanted.is_set():
            self._rebuild_wanted.clear()
            self._rebuild()
        return beat

    def _heartbeat_loop(self, interval: float) -> None:
        while not self._closed:
            woke = self._wake.wait(interval)
            self._wake.clear()
            # Service every turn: SIGCONT can set the wake event after the wait
            # timed out and before clear(), and then only _resumed remembers it.
            beat = self._service()
            if not woke and not beat and self._beats:
                self._beat()

    def _beat(self) -> None:
        if not self.interactive:
            return
        # Under the lock, which close() holds to stop the reader, so raw mode
        # is never reapplied after the terminal has been restored.
        with self._lock, self._framed():  # a Ctrl+Z cannot end the scope between the check and the hb
            if self._k is None or self._closed:
                return
            # A shell puts the tty back in cooked mode while the job is stopped,
            # and SIGCONT's handler can run late: in cooked mode the reply would
            # sit in the line buffer, echoed.
            if self._reader is not None and self._reader.raw_mode_lost():
                self._reader.reapply_raw_mode()
            # No hr for HR_TIMEOUT_S: the scope is gone without a word (a new pane, a lost reply); rebuild.
            if self._beat_answered.is_set():
                self._beat_waiting_since = _now()
            elif self._beat_waiting_since is not None and _now() - self._beat_waiting_since >= HR_TIMEOUT_S:
                self._beat_waiting_since = None
                self._beat_answered.set()
                self._rebuild_wanted.set()
                self._wake.set()
                return
            self._beat_answered.clear()
            self._emit([f"hb;k={self._k}"], hashed=False)
            self._last_beat = _now()

    def _install_job_control(self) -> None:
        """POSIX, main thread: Ctrl+Z ends the scope (sc;…;x) and turns the modes off before the job
        stops; fg reopens the scope and rebuilds once, on the service thread (spec 1.4)."""
        if (sys.platform == "win32" or _SIGTSTP is None or _SIGCONT is None or self._tstp_installed
                or threading.current_thread() is not threading.main_thread()):
            return
        self._tstp_previous = signal.signal(_SIGTSTP, self._on_tstp)
        self._cont_previous = signal.signal(_SIGCONT, lambda *_: self._on_cont())
        self._tstp_installed = True

    def _on_tstp(self, signum, frame) -> None:
        # Ctrl+Z: turn the modes off before the job stops, then stop it the default way.
        # Never inside a frame: the handler may run in the middle of this thread's own write
        # (PEP 475), or while another thread writes. Then the writer stops the job once its
        # frame is out (_framed); the frame lock is not re-entrant, so this thread's own
        # interrupted write counts as taken too.
        if not self._frame_lock.acquire(blocking=False):
            self._stop_deferred.append(True)
            if not self._frame_lock.acquire(blocking=False):
                return
            if not self._claim_stop():  # the writer finished meanwhile and took the stop
                self._frame_lock.release()
                return
        try:
            self._end_scope_for_stop()
            self._write_off()
        finally:
            self._frame_lock.release()
        signal.signal(_SIGTSTP, signal.SIG_DFL)
        os.kill(os.getpid(), _SIGTSTP)  # stops here until SIGCONT
        signal.signal(_SIGTSTP, self._on_tstp)  # resumed: armed for the next Ctrl+Z

    def _raw_write(self, text: str) -> None:
        """From the SIGTSTP handler with the frame lock held: os.write, not the stream, whose lock the
        write this handler interrupted may hold."""
        try:
            fd = self._out.fileno()
        except (AttributeError, OSError, ValueError):
            fd = None
        try:
            if fd is not None:
                os.write(fd, text.encode("utf-8"))
            else:
                self._out.write(text)  # not a file (tests)
        except (OSError, ValueError):
            pass

    def _end_scope_for_stop(self) -> None:
        """sc;…;x before the job stops (spec 1.4). The short id goes at once, so nothing is sent under it
        after the stop and a late reply for it is ignored (review focus 4)."""
        k = self._k
        if k is None and self._opening is not None:
            # A handshake scope whose sc is out: ended by its short id, which only its reply gives.
            # If that has not come yet, _open ends the scope once it does, or it lapses (RFC 6.6);
            # nothing was replayed into it.
            pending = self._pending.get("sr")
            reply = pending[1][0] if pending and pending[1] else {}
            if reply.get("k") == self._opening and isinstance(reply.get("s"), str):
                k = reply["s"]
            self._opening_ended = k is not None
            self._opening = None
            self._suspended = True
        if k is None:
            if self._rebuilding:
                self._suspended = True  # the old scope ended, the new one not opened: _open waits for fg
            return
        self._k = None
        self._suspended = True
        self._raw_write(OUT_START + f"sc;k={k};x" + BEL)

    def _write_off(self) -> None:
        """`off`, from the SIGTSTP handler with the frame lock held."""
        if self._modes is not None:
            self._raw_write(self._modes[1])

    def _claim_stop(self) -> bool:
        """Take a deferred Ctrl+Z; list.pop is atomic, so only one taker gets it."""
        try:
            self._stop_deferred.pop()
            return True
        except IndexError:
            return False

    @contextmanager
    def _framed(self):
        """One write to the terminal, which a Ctrl+Z must not split; a Ctrl+Z that came
        during it is raised again once it is out."""
        me = threading.get_ident()
        if self._frame_owner == me:  # a write made from inside one (a reply handled on the spot)
            yield
            return
        self._frame_lock.acquire()
        self._frame_owner = me
        try:
            yield
        finally:
            self._frame_owner = None
            self._frame_lock.release()
            if self._claim_stop():
                os.kill(os.getpid(), _SIGTSTP)  # the handler (on the main thread) turns the modes off and stops

    def _modes_on_again(self) -> None:
        """After a resume: the modes back on (the heartbeat thread)."""
        with self._send_lock, self._lock:  # close() writes off under them
            if self._closed or self._modes is None:
                return
            try:
                with self._framed():
                    self._out.write(self._modes[0])
                    self._out.flush()
            except (ValueError, OSError):
                pass

    def _on_cont(self) -> None:
        # Signal handlers run between bytecodes of the main thread, possibly in
        # the middle of its own stdout write: only flag the work.
        self._resumed.set()
        self._wake.set()

    # ---- writing ------------------------------------------------------------

    def _write(self, bodies: list[str], hashed: bool) -> None:
        """Write a whole message: no other message's parts in between."""
        with self._send_lock, self._lock:
            self._emit(bodies, hashed)

    def _emit(self, bodies: list[str], hashed: bool) -> None:
        """Write message bodies; call with self._lock held."""
        with self._framed():
            for b in bodies:
                self._out.write(OUT_START + b + BEL)
                if hashed:
                    self._hash = fnv_update(self._hash, b)
                    self._sent.append(fnv_hex(self._hash))
                    if len(self._sent) > MAX_SENT:
                        del self._sent[0]
            self._out.flush()

    def _message(self, cmd: str, keys: Keys, data: bytes | None = None, cache: str | None = None,
                 compress: bool | None = None, rows: int = 0) -> bool:
        """Send a message, then `rows` line feeds (content) in the same frame. With no scope only the
        rows go out (they keep the program's layout). False if nothing went out: the scope it was
        built for ended (Ctrl+Z) first, or there is none while the job is suspended or a rebuild
        runs; the cache replays it, rows and all, in the next scope."""
        if cache is not None:
            self._cache[cache] = (cmd, keys, data)
        k = self._k
        bodies = None if k is None else message_bodies(cmd, [("k", k), *keys], data, compress)
        with self._send_lock, self._lock, self._framed():
            if self._k != k or (k is None and (self._suspended or self._rebuilding)):
                self._rows_owed += rows
                return False
            if bodies is not None:
                self._emit(bodies, hashed=self.interactive)
            if rows:
                self._out.write("\n" * rows)
                self._out.flush()
        return True

    def _send_blob(self, v: int, name: str, source: BlobSource, force_data: bool = False,
                   errors: list | None = None) -> None:
        """bl: by reference when the terminal holds the hash, else with data (never gzipped: media is
        compressed already), streamed in parts. Does nothing while there is no scope; a replay sends
        the blob then. A failure fires blob-error, or is added to `errors` for the caller to fire
        once it has released _blob_lock."""
        failure = None
        with self._blob_lock:
            if self._k is None:
                return
            try:
                h = source.current_hash()
                keys: Keys = [("v", str(v)), ("n", name), ("h", h)]
                if source.mime:
                    keys.append(("t", source.mime))
                if not force_data:
                    self._answered.discard((name, h))
                    if h in self._held:
                        self._blob_stats["refs"] += 1
                        self._message("bl", keys)
                        return
                if self._stream_blob(keys, source):
                    self._blob_stats["data"] += 1
                    self._held.add(h)
            except OSError as err:
                self._blobs.pop((v, name), None)
                failure = (v, {"name": name, "error": str(err)})
        if failure and errors is not None:
            errors.append(failure)
        elif failure:
            self._dispatch("v", failure[0], "blob-error", failure[1])

    def _stream_blob(self, keys: Keys, source: BlobSource) -> bool:
        """Emit bl with data part by part, as the bytes are read. The send lock keeps other messages
        out of the transfer; the scope lock is taken per part, so the heartbeat thread can beat in
        between, and a long stream beats itself once the heartbeat interval has passed (parts are
        matched by k, v and n, RFC 3.6), so the scope does not lapse mid-transfer. False if the scope
        went away before the stream began
        or (Ctrl+Z) during it. A read error after a part was sent ends the transfer with
        an empty final part, which the terminal drops, then propagates."""
        with self._send_lock:
            k = self._k
            if k is None:
                return False
            routing: Keys = [("k", k), *[(key, value) for key, value in keys if key in ("v", "n")]]
            sent = False
            try:
                for part in stream_bodies("bl", [("k", k), *keys], source.chunks(PART_BUDGET * 3 // 4)):
                    if sent and _now() - self._last_beat >= self._beat_every:
                        self._beat()
                    with self._lock, self._framed():
                        if self._k != k:
                            return False  # the scope ended (Ctrl+Z): the replay sends it whole
                        self._emit([part], hashed=self.interactive)
                    sent = True
            except OSError:
                if sent:
                    with self._lock, self._framed():
                        if self._k == k:
                            self._emit([body("bl", [*routing, ("q", True)], "")], hashed=self.interactive)
                raise
        return True

    def _replay_blobs(self, v: int) -> None:
        with self._blob_lock:
            pending = [(name, source) for (bv, name), source in self._blobs.items() if bv == v]
        for name, source in pending:
            self._send_blob(v, name, source)

    def _forget_blobs(self, v: int) -> None:
        with self._blob_lock:
            for key in [key for key in self._blobs if key[0] == v]:
                del self._blobs[key]

    def _answer_refusals(self) -> None:
        while self._refusals:
            k, keys = self._refusals.popleft()
            if k != self._k:
                continue  # for a scope that has since been rebuilt
            try:
                self._blob_refused(keys)
            except Exception as err:
                print(f"termpaper: blob refusal failed: {err!r}", file=sys.stderr)

    def _blob_refused(self, keys: dict) -> None:
        """be: the terminal lacks the hash, or the data did not match it. Answered with data from the
        source hashed again; refused again right after that answer, the blob is given up."""
        name, h = keys.get("n"), keys.get("h")
        if not isinstance(name, str) or not isinstance(h, str):
            return
        errors: list = []  # fired once _blob_lock is released
        with self._blob_lock:
            self._held.discard(h)
            again = (name, h) in self._answered
            for (v, n), source in list(self._blobs.items()):
                if n != name or source.hash != h:
                    continue
                if again:
                    del self._blobs[(v, n)]
                    errors.append((v, {"name": name, "hash": h}))
                    continue
                self._answered.add((name, h))
                try:
                    source.current_hash(force=True)
                except OSError:
                    pass  # _send_blob reports it
                self._send_blob(v, n, source, force_data=True, errors=errors)
            if again:
                self._answered.discard((name, h))
        for v, data in errors:
            self._dispatch("v", v, "blob-error", data)

    # ---- reading ------------------------------------------------------------

    def _ensure_reader(self) -> None:
        if self._reader is None:
            # The reader a failed handshake stopped, if any: its thread may still be waiting for input.
            self._reader = self._idle_reader or StdinReader(self._frame, stdin=self._stdin, on_text=self._text)
            self._idle_reader = None
            set_off = getattr(self._reader, "set_signals_off", None)  # a test's reader may have none
            if set_off is not None:
                set_off(self._signals_off)
            self._reader.start()
            if self._stdin is None:  # a terminal, not a test stream
                self._take_exit_signals()

    def _take_exit_signals(self) -> None:
        """POSIX, main thread: while open, a kill, a hangup or a quit (SIGQUIT) gives the terminal back
        before the program's handler runs, or the default action ends the program. Signals the program
        ignores stay ignored."""
        if (sys.platform == "win32" or self._exit_previous is not None
                or threading.current_thread() is not threading.main_thread()):
            return
        self._exit_previous = {}
        for sig in _EXIT_SIGNALS:
            try:
                previous = signal.getsignal(sig)
                if previous == signal.SIG_IGN:
                    continue  # nohup
                signal.signal(sig, self._on_exit_signal)
            except (ValueError, OSError, TypeError):
                continue
            self._exit_previous[sig] = previous

    def _give_back_exit_signals(self) -> None:
        """The program's handlers back, except where it set its own since."""
        if not self._exit_previous or threading.current_thread() is not threading.main_thread():
            return
        taken, self._exit_previous = self._exit_previous, {}
        for sig, previous in taken.items():
            try:
                if signal.getsignal(sig) == self._on_exit_signal:
                    # None: the handler was not set from Python; the default is the nearest.
                    signal.signal(sig, previous if previous is not None else signal.SIG_DFL)
            except (ValueError, OSError, TypeError):
                pass

    def _on_exit_signal(self, signum, frame) -> None:
        reader = self._reader
        given_back = reader is not None and reader.restore_now()
        previous = (self._exit_previous or {}).get(signum)
        if callable(previous):
            previous(signum, frame)  # may end the program (SystemExit: atexit runs close())
            with self._lock:  # it returned: the program goes on, raw again (close() stops under _lock)
                if given_back and not self._closed and self._reader is reader:
                    reader.reapply_raw_mode()
            return
        signal.signal(signum, signal.SIG_DFL)
        os.kill(os.getpid(), signum)  # ends the program, with the signal's status

    def _handle(self) -> str:
        self._handles += 1
        return f"q{self._handles}"

    def _expect(self, name: str) -> tuple[threading.Event, list]:
        slot: list = []
        event = threading.Event()
        self._pending[name] = (event, slot)
        return event, slot

    def _await(self, name: str, event: threading.Event, slot: list, timeout: float) -> dict | None:
        event.wait(timeout)
        self._pending.pop(name, None)
        return slot[0] if slot else None

    def _resolve(self, name: str, keys: dict) -> None:
        pending = self._pending.get(name)
        if pending:
            pending[1].append(keys)
            pending[0].set()

    def on_input(self, fn: Callable[[str], None] | None) -> None:
        """Receive each character the terminal sends outside Termpaper messages (keys typed, or mouse
        reports a program turned on), one at a time. Setting a function also keeps stdin read, in raw
        mode, with or without a scope (no Termpaper, consent denied), until close(); None stops, and
        with no handshake scope open gives the terminal back (cooked stdin), as C does. `fn`
        runs on the reader thread, which reads the terminal's replies too: keep it quick and never block
        in it (hand work to another thread). An exception it raises is printed and the reader goes on."""
        self._input_cb = fn
        with self._lock:  # with close(): it either finds this reader to stop, or this finds it closed
            if fn is not None and not self._closed:
                self._ensure_reader()
            elif fn is None:
                self._park_idle_reader()

    def _park_idle_reader(self) -> None:
        """Under _lock. With no handshake scope, no on_input and no reply awaited (a reopen, metadata),
        stop the reader and give the terminal back, as a failed handshake does: parked, its thread may
        still be waiting for input, and starts again for the next reader."""
        if (self._reader is not None and self._input_cb is None and (not self.interactive or self._k is None)
                and self._opening is None and not self._rebuilding and not self._asking):
            self._reader.stop()
            self._idle_reader, self._reader = self._reader, None

    def on_foreign(self, fn: Callable[[str], None] | None) -> None:
        """Receive each Termpaper message from the terminal that is not for this client: a reply or event
        for another scope, or a reply to a query this client did not make. A program that runs other
        programs in a terminal of its own (a multiplexer, a recorder) hands these on to them, framed again
        as SOH 1338; <body> BEL, so the programs it runs can talk to the terminal too. Without a function
        they are dropped, as before. `fn` gets the body and runs on the reader thread, as on_input's does."""
        self._foreign_cb = fn

    def _foreign(self, body: str) -> None:
        fn = self._foreign_cb
        if fn is not None:
            self._call(fn, body)

    def _text(self, ch: str) -> None:
        # A signal key read as a byte (signals off for a page that takes keys): the page left it; what the system
        # would have done, done here (RFC 7.4).
        if self._signals_off and ch in SIGNAL_KEYS and self._raise_key(ch):
            return
        fn = self._input_cb
        if fn is not None:
            fn(ch)

    def _frame(self, body: str) -> None:
        self._last_heard = time.monotonic()
        self._reader_ident = threading.get_ident()
        if self._orphaned:
            self._settle_orphans()
        parsed = parse(body)
        if parsed is None:
            return
        cmd, keys, payload = parsed
        if cmd == "hr":
            self._beat_answered.set()  # read, whatever scope it is for
        if cmd == "sr":
            if keys.get("k") == self._key and "sr" in self._pending:
                self._resolve("sr", keys)
            else:
                self._foreign(body)
            return
        if cmd == "mr":
            h = keys.get("h")
            if f"mr:{h}" in self._pending:
                self._resolve(f"mr:{h}", keys)
            elif keys.get("k") == self._k and h in self._subscriptions:
                self._call(self._subscriptions[h], _values(keys))
            else:
                self._foreign(body)
            return
        if self._k is None or keys.get("k") != self._k:
            self._foreign(body)
            return
        if cmd == "hr":
            self._heartbeat_reply(keys)
            return
        if cmd == "er":
            if self._on_error is not None:
                self._call(self._on_error, {key: v for key, v in keys.items() if key != "k"})
            return
        if cmd == "be":
            # Answered by the heartbeat thread (rehashing a file takes time); the reader keeps draining.
            self._refusals.append((self._k, keys))
            self._wake.set()
            return
        if cmd == "ie":
            self._input_event(keys, payload)
            return
        if cmd == "ia":
            self._input_answer(keys)
            return
        if cmd in ROUTING:  # an x may come in parts (RFC 3.6)
            whole = self._parts.add(cmd, keys, payload, time.monotonic() * 1000, len(body))
            if whole is None:
                return
            cmd, keys, payload = whole
        kind = "i" if "i" in keys else "v"
        item = keys.get(kind)
        if not isinstance(item, str) or not item.isdigit():
            return
        index = int(item)
        if cmd == "x":
            try:
                message = json.loads(base64.b64decode(payload or ""))
            except (ValueError, TypeError):
                return
            if isinstance(message, dict) and isinstance(message.get("name"), str):
                self._dispatch(kind, index, message["name"], message.get("data"))
        elif cmd == "e":
            if kind == "v":
                self._forget_blobs(index)
            self._cache.pop(f"c:{index}" if kind == "i" else f"cv:{index}", None)
            self._key_pages.discard((kind, index))
            self._update_signals()
            self._dispatch(kind, index, "closed", None)

    # ---- input to pages (RFC 7.4) ---------------------------------------------

    def _input_event(self, keys: dict, payload: str | None) -> None:
        """ie: an event offered to a page with a filter. The filter routes it (ir); a page's answer comes as ia."""
        kind = "i" if "i" in keys else "v"
        item, n, t = keys.get(kind), keys.get("n"), keys.get("t")
        if not (isinstance(item, str) and item.isdigit() and isinstance(n, str) and n.isdigit() and t in ("k", "m", "b", "w")):
            return
        try:
            data = json.loads(base64.b64decode(payload or ""))
        except (ValueError, TypeError):
            return
        if not isinstance(data, dict):
            return
        ev = InputEvent(self, int(n), int(item), kind == "v", t, data)
        with self._input_lock:
            if ev.kind == "key":
                self._keys_in_order.append(ev)
            fn = self._filters.get((kind, ev.item))
            report = lambda err: print(f"termpaper: input filter failed: {err!r}", file=sys.stderr)  # noqa: E731
            route = call_filter(fn, ev, report) if fn is not None else Route.PAGE
            if route is Route.PAGE:
                self._offered[ev.seq] = ev
            self._message("ir", [("n", n), ("r", route.value)])
            if route is not Route.PAGE:
                self._settle_input(ev, False, typed=route is Route.CONSOLE)

    def _input_answer(self, keys: dict) -> None:
        """ia: the page claimed the event (y), left it (n), or did not answer in time or had gone (t)."""
        n = keys.get("n")
        with self._input_lock:
            ev = self._offered.pop(int(n), None) if isinstance(n, str) and n.isdigit() else None
            if ev is not None:
                claimed = keys.get("c") == "y"
                self._settle_input(ev, claimed, typed=not claimed)

    def _settle_input(self, ev: InputEvent, claimed: bool, typed: bool) -> None:
        with self._input_lock:
            ev._typed = typed
            for cb in ev._settle(claimed):
                self._call(cb, claimed)
            # Keys are typed in the order they came: one waiting for its page holds back the keys after it.
            while self._keys_in_order and self._keys_in_order[0]._answered.is_set():
                key = self._keys_in_order.popleft()
                if not key._taken and getattr(key, "_typed", False):
                    # A signal key left by the page, or routed to the console, does what the system would have
                    # done (RFC 7.4): raised here, not typed.
                    if key.typed in SIGNAL_KEYS:
                        if self._held_signals is not None:
                            self._held_signals.append(key.typed)
                            continue
                        if self._raise_key(key.typed):
                            continue
                    self._type_text(key.typed)

    def _settle_inputs(self) -> None:
        """The scope ended (a rebuild, close): events waiting for an answer never get one. They are moved
        aside, to be settled (their keys typed) by the reader thread at its next message, or by close() once the
        reader has stopped: on_input is never called from here, a thread of its own."""
        with self._input_lock:
            self._orphaned.extend(sorted(self._offered.values(), key=lambda e: e.seq))
            self._offered.clear()

    def _settle_orphans(self) -> None:
        with self._input_lock:
            orphans, self._orphaned = self._orphaned, []
            for ev in orphans:
                self._settle_input(ev, False, typed=True)

    def _type_text(self, text: str) -> None:
        # Each character through _call: a callback that raises loses nothing else, and the keys after it are typed.
        for ch in text:
            self._call(self._text, ch)

    def _on_reader(self) -> bool:
        return self._reader_ident is not None and threading.get_ident() == self._reader_ident

    def _wait(self, event: threading.Event, timeout: float | None) -> bool:
        """Wait in short slices, as run() does: on Windows an untimed wait ignores Ctrl+C."""
        deadline = None if timeout is None else time.monotonic() + timeout
        while not event.is_set():
            left = WAIT_SLICE_S if deadline is None else min(WAIT_SLICE_S, deadline - time.monotonic())
            if left <= 0:
                return False
            event.wait(left)
        return True

    def _heartbeat_reply(self, keys: dict) -> None:
        if keys.get("y") is not True:
            self._rebuild_wanted.set()
            self._wake.set()
            return
        f = keys.get("f")
        with self._lock:
            # The match stays as the oldest entry: a second hr with the same f, nothing sent between, finds it
            # again (RFC 6.5). Entries after it are messages still on their way.
            if f in self._sent:
                del self._sent[: self._sent.index(f)]
                self._confirmed = f
                in_step = True
            else:
                in_step = False
        cs = keys.get("cs")
        became_allowed = cs == "y" and self._consent != "y"
        if isinstance(cs, str):
            # Allowed: waiters hold on until the rebuild has reopened the scope.
            # Set before the rebuild is asked for, so it cannot finish first.
            self._set_consent(cs, reopening=True if became_allowed else None)
        if not in_step or became_allowed:
            self._rebuild_wanted.set()
            self._wake.set()

    def _set_consent(self, cs: str, reopening: bool | None = None) -> None:
        with self._consent_changed:
            self._consent = cs
            if reopening is not None:
                self._reopening = reopening
            self._consent_changed.notify_all()

    def _dispatch(self, kind: str, index: int, name: str, data: Any) -> None:
        for fn in self._listeners.get((kind, index, name), []) + self._listeners.get((kind, None, name), []):
            self._call(fn, data)

    @staticmethod
    def _call(fn: Callable, *args) -> None:
        try:
            fn(*args)
        except Exception as err:
            print(f"termpaper: callback failed: {err!r}", file=sys.stderr)
