"""Plays the terminal's side of the protocol for client tests."""
import re

from termpaper.fnv import BASIS, fnv_hex, fnv_update
from termpaper.wire import parse

LAPSE_MS = 6000
# What Termpaper echoes into stdin, and so answers (RFC 2.5, 11.1): anything else gets no reply.
KEY = re.compile(r"[0-9A-Za-z]{6}")
SHORT_ID = re.compile(r"[0-9A-Za-z]{1,5}")
HANDLE = re.compile(r"[0-9A-Za-z]{1,16}")
# The output-direction commands Termpaper knows; another is answered ENOTSUP (RFC 6.8).
KNOWN = {"mq", "ms", "sc", "hb", "c", "cv", "td", "d", "dr", "cx", "tx", "bl", "x", "e", "ir"}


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
        self.silent = False  # True: hb goes unanswered (RFC 6.5 timeout tests)
        self.live_key = None  # the live scope's full key: sc;k=<key>;x ends it too (RFC 6.2)
        self.errors = False  # the live scope asked for error replies (q=1, RFC 6.8)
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

    def _error(self, cmd: str, code: str) -> None:
        # Error replies (RFC 6.8): only to the live scope that asked (q=1).
        if self.live is not None and self.errors:
            c = f";c={cmd}" if re.fullmatch(r"[a-z]{1,2}", cmd) else ""
            self._reply(f"er;k={self.live}{c};e={code}")

    def _handle(self, body: str) -> None:
        # Every message carrying the live short id is hashed before it is validated, but sc and hb (RFC 6.5).
        fields = body.split(":", 1)[0].split(";")
        raw_cmd, raw_k = fields[0], next((f[2:] for f in fields if f.startswith("k=")), None)
        live = self.live is not None and raw_k == self.live
        if live and raw_cmd not in ("sc", "hb"):
            self.hash = fnv_update(self.hash, body)
        parsed = parse(body)
        if parsed is None or any(f.startswith("=") for f in fields[1:]):  # an empty key: malformed
            if live:
                self._error(raw_cmd, "EINVAL")
            return  # an output body the input-direction parser refuses (a c's empty edge, RFC 8.2): nothing to answer
        cmd, keys, _ = parsed
        k = keys.get("k")
        if cmd == "sc" and keys.get("x") is True:
            # By its short id or by the key it opened with (RFC 6.2).
            if k is not None and k in (self.live, self.live_key):
                self.live = self.live_key = None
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
                self.live_key = k
                self.errors = keys.get("q") in ("0", "1")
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
            self._reply(f"mr;h={keys['h']};v=1;f=lf,cv,bl,ip,er{meta}{cs}")
            return
        if cmd == "hb":
            if not _is(SHORT_ID, k) or self.silent:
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
            if cmd not in KNOWN:
                self._error(cmd, "ENOTSUP")
                return
            if cmd in ("x", "e") and ("i" in keys) == ("v" in keys):
                self._error(cmd, "EINVAL")
                return
            if cmd == "ms" and len(keys) > 2 and _is(HANDLE, keys.get("h")):
                self._reply(f"mr;h={keys['h']};k={k};r=24")
