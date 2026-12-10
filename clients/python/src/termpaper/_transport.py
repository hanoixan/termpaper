"""Byte I/O to the terminal: framed writes of escape sequences, the reader thread, and the exit signals.

A mixin of Termpaper (client.py), which holds the lock order; this module only takes the locks it
names. Module-level settings that tests replace (_SIGTSTP, _EXIT_SIGNALS) are read from client.py at
call time, so replacing them there still takes effect here.
"""
from __future__ import annotations

import os
import signal
import sys
import threading
import time
from contextlib import contextmanager
from typing import Any

from .stdin_reader import StdinReader
from .wire import BEL, OUT_START, PartAssembler


def _client():
    """client.py, where the module-level settings live (imported late: client.py imports this module)."""
    from . import client
    return client


class Transport:
    """The output stream and its frames, the reader thread and the signals that give the terminal back."""

    def _init_transport(self, out, stdin) -> None:
        self._out = out if out is not None else sys.stdout
        self._stdin = stdin
        self._lock = threading.RLock()  # the output, the message hash and the reader's raw mode
        # Held for a whole message, so nothing splits a blob's parts; hb takes only _lock and may.
        self._send_lock = threading.RLock()
        # When the terminal last sent a message (monotonic s): close() reads on until it has been quiet a
        # moment, so a page's message sent before the terminal saw sc;x is read here too.
        self._last_heard = 0.0
        self._reader_ident: int | None = None  # the thread that reads the terminal's messages
        self._parts = PartAssembler()  # input messages in parts (RFC 3.6); read on the reader thread
        self._modes: tuple[str, str] | None = None  # terminal_modes(on, off)
        # Held for each write to the terminal: a Ctrl+Z that finds it taken, mid-frame, leaves its
        # stop to the writer (_stop_deferred) instead of writing inside the frame. A plain Lock, so
        # the handler's try fails inside its own thread's write too; _framed nests by owner instead.
        self._frame_lock = threading.Lock()
        self._frame_owner: int | None = None
        self._exit_previous: dict[int, Any] | None = None  # the program's _EXIT_SIGNALS handlers, once taken
        self._stop_deferred: list[bool] = []  # popped (atomically) by whoever stops the job
        self._reader: StdinReader | None = None
        self._idle_reader: StdinReader | None = None  # stopped when no scope opened; started again for on_input
        self._asking = 0  # metadata() calls awaiting a reply: the reader must run for them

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
                    self._record_sent(b)
            self._out.flush()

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
                os.kill(os.getpid(), _client()._SIGTSTP)  # the handler (on the main thread) turns the modes off and stops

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

    def _park_idle_reader(self) -> None:
        """Under _lock. With no handshake scope, no on_input and no reply awaited (a reopen, metadata),
        stop the reader and give the terminal back, as a failed handshake does: parked, its thread may
        still be waiting for input, and starts again for the next reader."""
        if (self._reader is not None and self._input_cb is None and (not self.interactive or self._k is None)
                and self._opening is None and not self._rebuilding and not self._asking):
            self._reader.stop()
            self._idle_reader, self._reader = self._reader, None

    def _on_reader(self) -> bool:
        return self._reader_ident is not None and threading.get_ident() == self._reader_ident

    def _wait(self, event: threading.Event, timeout: float | None) -> bool:
        """Wait in short slices, as run() does: on Windows an untimed wait ignores Ctrl+C."""
        slice_s = _client().WAIT_SLICE_S
        deadline = None if timeout is None else time.monotonic() + timeout
        while not event.is_set():
            left = slice_s if deadline is None else min(slice_s, deadline - time.monotonic())
            if left <= 0:
                return False
            event.wait(left)
        return True

    # ---- exit signals: the terminal given back before the program ends ---------

    def _take_exit_signals(self) -> None:
        """POSIX, main thread: while open, a kill, a hangup or a quit (SIGQUIT) gives the terminal back
        before the program's handler runs, or the default action ends the program. Signals the program
        ignores stay ignored."""
        if (sys.platform == "win32" or self._exit_previous is not None
                or threading.current_thread() is not threading.main_thread()):
            return
        self._exit_previous = {}
        for sig in _client()._EXIT_SIGNALS:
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
