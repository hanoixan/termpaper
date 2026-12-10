"""Input to pages (RFC 7.4): what a page accepts, how the program routes each event, and the page's answer.

A page made with an input filter (Termpaper.content or canvas, input_filter=..., or Termpaper.input_filter)
carries `rf`: every event the terminal offers it comes to the program first, as an InputEvent. The filter
routes it (Route.PAGE, CONSOLE or DROP) and the page's answer comes back. Without a filter the terminal asks
the page itself, and the keys it leaves arrive at on_input as typed bytes, as they always did.
"""
from __future__ import annotations

import concurrent.futures
import enum
import math
import threading
from typing import TYPE_CHECKING, Any, Callable

if TYPE_CHECKING:
    from .client import Termpaper


class Input(enum.Flag):
    """The kinds of input a page accepts (`ac`). ALL is the default; NONE accepts nothing."""
    NONE = 0
    KEY = 1
    MOVE = 2
    BUTTON = 4
    WHEEL = 8
    ALL = KEY | MOVE | BUTTON | WHEEL


class Route(enum.Enum):
    """Where the program's filter sends an event (`ir`): the page, the console (a key typed, the wheel scrolls
    the terminal), or nowhere."""
    PAGE = "p"
    CONSOLE = "c"
    DROP = "d"


_KIND = {"k": "key", "m": "move", "b": "button", "w": "wheel"}


def _number(value: Any, default: float = 0.0) -> float:
    """A JSON number as a float; anything else (a string, a list, null) is `default`."""
    ok = isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    return float(value) if ok else default


def _whole(value: Any, default: int = 0) -> int:
    """A JSON number as an int (toward zero); anything else is `default`."""
    ok = isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    return int(value) if ok else default


# Ctrl+C, Ctrl+Z and Ctrl+\ as a terminal types them. Offered like any key; one the page leaves, or routed to the
# console, the client raises what the system would have (Termpaper._raise_key), rather than type it (RFC 7.4).
SIGNAL_KEYS = frozenset({"\x03", "\x1a", "\x1c"})


def _text(value: Any) -> str:
    return value if isinstance(value, str) else ""


_LETTERS = ((Input.KEY, "k"), (Input.MOVE, "m"), (Input.BUTTON, "b"), (Input.WHEEL, "w"))
FOCUS_MODES = ("first", "modal")


def input_keys(focus: str, accepts: Input, routed: bool, keep_signals: bool = False) -> list[tuple[str, "str | bool"]]:
    """fo, ac, rf and sk for a c or cv: only what differs from the defaults (first focus, every kind, no filter,
    the signal keys offered). keep_signals: sk=0, the system keeps Ctrl+C, Ctrl+Z and Ctrl+\\."""
    if focus not in FOCUS_MODES:
        raise ValueError(f"focus must be 'first' or 'modal', not {focus!r}")
    if not isinstance(accepts, Input):
        raise TypeError("accepts must be an Input flag, such as Input.KEY | Input.BUTTON")
    keys: list[tuple[str, "str | bool"]] = []
    if focus == "modal":
        keys.append(("fo", "m"))
    if accepts != Input.ALL:
        keys.append(("ac", "".join(letter for flag, letter in _LETTERS if flag in accepts) or "0"))
    if routed:
        keys.append(("rf", True))
    if keep_signals:
        keys.append(("sk", "0"))
    return keys


class InputEvent:
    """An event the terminal offered a page that has an input filter (`ie`).

    In the filter (which runs on the reader thread: keep it quick) the program routes it by returning a Route,
    and may take the event: ev.on_claimed(cb) has cb(claimed) called on the reader thread when the page answers;
    ev.take() keeps it for a wait from another thread, ev.claimed(timeout) or ev.future. A taken event is the
    program's: the library types nothing for it (call ev.as_typed() for that). An event not taken is the library's:
    a key the page leaves (or routed to the console) reaches on_input as typed, in order with every other key.
    """

    def __init__(self, client: "Termpaper", seq: int, item: int, canvas: bool, kind: str, data: dict):
        self._client = client
        self.seq = seq
        self.item = item
        self.canvas = canvas
        self.kind = _KIND.get(kind, kind)
        # Each field as the RFC gives it, or its default when it is missing or of another type (as C reads them).
        self.type = "key" if kind == "k" else "wheel" if kind == "w" else _text(data.get("type"))
        self.key = _text(data.get("key"))
        self.code = _text(data.get("code"))
        self.typed = _text(data.get("typed"))
        self.repeat = data.get("repeat") is True
        self.x = _number(data.get("x"))
        self.y = _number(data.get("y"))
        self.button = _whole(data.get("button"))
        self.buttons = _whole(data.get("buttons"))
        t = data.get("t")
        self.texture: int | None = t if isinstance(t, int) and not isinstance(t, bool) else None
        self.dx = _number(data.get("dx"))
        self.dy = _number(data.get("dy"))
        self.mode = _whole(data.get("mode"))
        self.alt = data.get("alt") is True
        self.ctrl = data.get("ctrl") is True
        self.shift = data.get("shift") is True
        self.meta = data.get("meta") is True
        self.future: concurrent.futures.Future[bool] = concurrent.futures.Future()
        self._answered = threading.Event()
        self._claimed: bool | None = None
        self._callbacks: list[Callable[[bool], None]] = []
        self._taken = False
        self._typed = False  # settled as typed: a key the page left, or routed to the console
        self._in_filter = False
        self._lock = threading.Lock()

    def __repr__(self) -> str:
        what = repr(self.key) if self.kind == "key" else f"{self.type} at ({self.x:g}, {self.y:g})"
        return f"<InputEvent {self.seq} {self.kind} {what} {'canvas' if self.canvas else 'content'} {self.item}>"

    def take(self) -> "InputEvent":
        """In the filter: the program will settle this event itself (wait with claimed(), or ev.future)."""
        if not self._in_filter:
            raise RuntimeError("take() is for the input filter: the library settles events the filter left")
        self._taken = True
        return self

    def on_claimed(self, cb: Callable[[bool], None]) -> None:
        """cb(claimed) when the page answers, on the reader thread (at once if it has). Called in the filter, it
        takes the event too."""
        if self._in_filter:
            self._taken = True
        with self._lock:
            if not self._answered.is_set():
                self._callbacks.append(cb)
                return
            claimed = bool(self._claimed)
        self._client._call(cb, claimed)

    def claimed(self, timeout: float | None = None) -> bool | None:
        """Wait for the page's answer: True if it claimed the event, False if it left it (or it never went to
        the page), None if `timeout` seconds passed first. Never on the reader thread, which reads the answer."""
        if self._client._on_reader():
            raise RuntimeError("claimed() waits for the reader thread: call it from another thread (or use on_claimed)")
        if not self._client._wait(self._answered, timeout):
            return None
        return self._claimed

    def as_typed(self) -> None:
        """A key's bytes to the on_input callback now, on this thread, as if typed. (Named so because
        ev.type is the event's type: "key", "down", "move" ...)"""
        if self.kind == "key":
            self._client._type_text(self.typed)

    def _settle(self, claimed: bool) -> list[Callable[[bool], None]]:
        with self._lock:
            if self._answered.is_set():
                return []
            self._claimed = claimed
            self._answered.set()
            callbacks, self._callbacks = self._callbacks, []
        if not self.future.done():
            self.future.set_result(claimed)
        return callbacks


def call_filter(fn: Callable[[InputEvent], Any], ev: InputEvent, report: Callable[[BaseException], None]) -> Route:
    """The filter's route for `ev`: its Route, PAGE for None or a failure (reported)."""
    ev._in_filter = True
    try:
        route = fn(ev)
    except Exception as err:  # noqa: BLE001 - a program's callback
        report(err)
        route = Route.PAGE
    finally:
        ev._in_filter = False
    if route is None:
        return Route.PAGE
    if not isinstance(route, Route):
        report(TypeError(f"an input filter returns a Route, not {route!r}"))
        return Route.PAGE
    return route
