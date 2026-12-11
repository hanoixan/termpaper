"""The heartbeat: hb on a timer, hr checked against the hash list, and a rebuild when the scope has lapsed
(RFC 6.5), plus the service thread that runs resumes, rebuilds and blob refusals.

A mixin of Termpaper (client.py), which holds the lock order. _now and HR_TIMEOUT_S are read from
client.py at call time, so a test that replaces them there still takes effect here.
"""
from __future__ import annotations

import threading


def _client():
    """client.py, where the module-level settings live (imported late: client.py imports this module)."""
    from . import client
    return client


class Heartbeat:
    """hb and hr, and the service thread's turn."""

    def _init_heartbeat(self, interactive: bool, heartbeat: float | None) -> None:
        c = _client()
        # When the oldest heartbeat still unanswered was sent; None while none is waiting (RFC 6.5).
        self._beat_waiting_since: float | None = None
        self._last_beat = c._now()
        # Set while no heartbeat is waiting for its hr: close() waits for one that is, so the terminal's
        # answer is read here and never reaches the shell as typed input (the soak of 2026-11-12:
        # nine_canvases ended with "1533;hr;...;cs=y" on PowerShell's command line).
        self._beat_answered = threading.Event()
        self._beat_answered.set()
        self._beat_every = heartbeat or c.HEARTBEAT_S  # a long blob stream beats itself this often
        self._rebuild_wanted = threading.Event()
        self._resumed = threading.Event()  # set by SIGCONT, handled by the heartbeat thread
        self._wake = threading.Event()
        self._beats = bool(interactive and heartbeat)  # the service thread sends hb only then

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
        c = _client()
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
                self._beat_waiting_since = c._now()
            elif self._beat_waiting_since is not None and c._now() - self._beat_waiting_since >= c.HR_TIMEOUT_S:
                self._beat_waiting_since = None
                self._beat_answered.set()
                self._rebuild_wanted.set()
                self._wake.set()
                return
            self._beat_answered.clear()
            self._emit([f"hb;k={self._k}"], hashed=False)
            self._last_beat = c._now()

    def _heartbeat_reply(self, keys: dict) -> None:
        if keys.get("y") is not True:
            self._rebuild_wanted.set()
            self._wake.set()
            return
        f = keys.get("f")
        with self._lock:
            in_step = self._confirm(f)
        cs = keys.get("cs")
        became_allowed = cs == "y" and self._consent != "y"
        if isinstance(cs, str):
            # Allowed: waiters hold on until the rebuild has reopened the scope.
            # Set before the rebuild is asked for, so it cannot finish first.
            self._set_consent(cs, reopening=True if became_allowed else None)
        if not in_step or became_allowed:
            self._rebuild_wanted.set()
            self._wake.set()

    def _on_cont(self) -> None:
        # Signal handlers run between bytecodes of the main thread, possibly in
        # the middle of its own stdout write: only flag the work.
        self._resumed.set()
        self._wake.set()
