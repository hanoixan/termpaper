"""Plays the terminal's side of the protocol for client tests."""
import re

from termpaper.fnv import BASIS, fnv_hex, fnv_update
from termpaper.wire import parse

LAPSE_MS = 6000
# What Termpaper echoes into stdin, and so answers (RFC 2.5, 11.1): anything else gets no reply.
KEY = re.compile(r"[0-9A-Za-z]{6}")
SHORT_ID = re.compile(r"[0-9A-Za-z]{1,5}")
HANDLE = re.compile(r"[0-9A-Za-z]{1,16}")


def _is(grammar: re.Pattern, value) -> bool:
    return isinstance(value, str) and grammar.fullmatch(value) is not None


class FakeTerminal:
    """shorts: the short ids it draws, in order (Termpaper draws them at random), then 1, 2, 3 ...
    An id it has issued is never issued again. now: milliseconds, set by a test that wants lapses by
    time (RFC 6.6); None, the scope lapses only when a test sets lapsed."""

    def __init__(self, consent: str = "y", shorts: list[str] | None = None):
        self.client = None
        self.shorts = list(shorts or [])
        self.issued: set[str] = set()
        self.now: float | None = None
        self.deadline = 0.0
        self.buffer = ""
        self.bodies: list[str] = []
        self.text = ""
        self.consent = consent
        self.next_short = 1
        self.live: str | None = None
        self.hash = BASIS
        self.lapsed = False
        self.held: set[str] = set()
        self.meta = "r=24;c=80;cw=8.4;ch=17;dpr=1.25"  # what mq replies, whatever is asked

    # file-like, used as the client's stdout
    def write(self, s: str) -> None:
        self.buffer += s
        while True:
            start = self.buffer.find("\x1b]1338;")
            if start < 0:
                self.text += self.buffer
                self.buffer = ""
                return
            self.text += self.buffer[:start]
            end = self.buffer.find("\x07", start)
            if end < 0:
                self.buffer = self.buffer[start:]
                return
            body = self.buffer[start + 7:end]
            self.buffer = self.buffer[end + 1:]
            self.bodies.append(body)
            self._handle(body)

    def flush(self) -> None:
        pass

    def _draw(self) -> str:
        while self.shorts:
            short = self.shorts.pop(0)
            if short not in self.issued:
                return short
        while str(self.next_short) in self.issued:
            self.next_short += 1
        return str(self.next_short)

    def _reply(self, body: str) -> None:
        self.client._frame(body)

    def _handle(self, body: str) -> None:
        parsed = parse(body)
        if parsed is None:
            return  # an output body the input-direction parser refuses (a c's empty edge, RFC 8.2): nothing to answer
        cmd, keys, _ = parsed
        k = keys.get("k")
        if cmd == "sc" and keys.get("x") is True:
            if k == self.live:
                self.live = None
            return
        if cmd == "sc":
            if not _is(KEY, k):
                return
            if keys.get("h") is True and self.consent == "n":
                self._reply(f"sr;k={k};cs=n")
            elif keys.get("h") is True:
                short = self._draw()
                self.issued.add(short)
                self.live, self.lapsed = short, False
                self.deadline = (self.now or 0) + LAPSE_MS
                self.hash = fnv_update(BASIS, body)
                bh = f";bh={','.join(sorted(self.held))}" if self.held and "bc" in keys else ""
                self._reply(f"sr;k={k};s={short};cs={self.consent}{bh}")
            return
        if cmd == "mq":
            if not _is(HANDLE, keys.get("h")):
                return
            cs = f";cs={self.consent}" if keys.get("cs") is True else ""
            meta = f";{self.meta}" if self.meta else ""
            self._reply(f"mr;h={keys['h']}{meta}{cs}")
            return
        if cmd == "hb":
            if not _is(SHORT_ID, k):
                return
            if self.now is not None and self.now >= self.deadline:
                self.lapsed = True
            if self.lapsed or k != self.live:
                self._reply(f"hr;k={k}")
            else:
                self.deadline = (self.now or 0) + LAPSE_MS
                self._reply(f"hr;k={k};y;f={fnv_hex(self.hash)};cs={self.consent}")
            return
        if k == self.live:
            self.hash = fnv_update(self.hash, body)
            if cmd == "ms" and len(keys) > 2 and _is(HANDLE, keys.get("h")):
                self._reply(f"mr;h={keys['h']};k={k};r=24")
