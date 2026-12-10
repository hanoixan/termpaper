"""Scope state: the scope key and short id, the hash list of sent messages, replies awaited, consent and
the terminal's metadata values (RFC 5.2, 5.3, 6).

A mixin of Termpaper (client.py), which holds the lock order. MAX_SENT is read from client.py at call
time, so a test that replaces it there still takes effect here.
"""
from __future__ import annotations

import re
import threading

from .fnv import BASIS, fnv_hex, fnv_update
from .wire import Keys

_WHOLE = ("wh", "ww", "r", "c")
_REAL = ("cw", "ch", "dpr")
_INTEGER = re.compile(r"-?[0-9]{1,16}")
_DECIMAL = re.compile(r"-?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][-+]?[0-9]+)?")


def _client():
    """client.py, where the module-level settings live (imported late: client.py imports this module)."""
    from . import client
    return client


def _values(keys: dict) -> dict:
    """An mr's keys as values: sizes as numbers, the version, the features and the consent. A size that is not
    a number (a malformed reply) is left out rather than raised from the reader thread or metadata()."""
    out: dict = {}
    for key, value in keys.items():
        if not isinstance(value, str):
            continue
        if key in _WHOLE and _INTEGER.fullmatch(value):
            out[key] = int(value)
        elif key in _REAL and _DECIMAL.fullmatch(value):
            out[key] = float(value)
        elif key == "cs":
            out[key] = value
        elif key == "v" and _INTEGER.fullmatch(value) and not value.startswith("-"):
            out[key] = int(value)  # the protocol's version (RFC 5.2)
        elif key == "f":
            out[key] = value.split(",")  # its features (RFC 5.3)
    return out


class ScopeState:
    """The scope's identity and what was sent under it, the replies awaited, and the consent."""

    def _init_scope(self, key: str) -> None:
        self._key = key
        self._k: str | None = None
        self._hash = BASIS
        self._sent: list[str] = []
        self._confirmed: str | None = None
        self._consent = "y"
        self._consent_changed = threading.Condition()
        self._reopening = False  # consent became y: True until the scope is reopened and replayed
        self._cache: dict[str, tuple[str, Keys, bytes | None]] = {}
        self._pending: dict[str, tuple[threading.Event, list]] = {}
        self._handles = 0
        self._opening: str | None = None  # the key of a handshake scope whose sc is out, until its reply is read
        self._opening_ended = False  # the SIGTSTP handler ended that scope (its reply was in)
        self._rebuilding = False  # from ending the old scope until the replay is done
        self._rows_owed = 0  # rows of content held back for a replay; line feeds if no scope opens
        self._suspended = False  # Ctrl+Z ended the scope; SIGCONT reopens it (spec 1.4)
        self._resuming = False  # on_rebuild functions run after a resume

    # ---- the hash list (RFC 6.5) ----------------------------------------------

    def _start_hash(self, sc_body: str) -> None:
        """A handshake sc is the first hashed message; call under _lock."""
        self._hash = fnv_update(BASIS, sc_body)
        self._sent = [fnv_hex(self._hash)]
        self._confirmed = None

    def _record_sent(self, b: str) -> None:
        """A hashed message body went out; call under _lock."""
        self._hash = fnv_update(self._hash, b)
        self._sent.append(fnv_hex(self._hash))
        if len(self._sent) > _client().MAX_SENT:
            del self._sent[0]

    def _confirm(self, f) -> bool:
        """An hr's f: True if it names a hash sent. The match stays as the oldest entry: a second hr with the
        same f, nothing sent between, finds it again (RFC 6.5). Entries after it are messages still on their
        way. Call under _lock."""
        if f in self._sent:
            del self._sent[: self._sent.index(f)]
            self._confirmed = f
            return True
        return False

    def _unconfirmed(self) -> int:
        return len(self._sent) - (1 if self._confirmed is not None else 0)

    # ---- replies awaited ------------------------------------------------------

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

    # ---- consent --------------------------------------------------------------

    def _set_consent(self, cs: str, reopening: bool | None = None) -> None:
        with self._consent_changed:
            self._consent = cs
            if reopening is not None:
                self._reopening = reopening
            self._consent_changed.notify_all()
