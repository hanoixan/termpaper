"""Reads SOH-framed Termpaper messages from stdin (RFC 2.2, 2.4).

A handshake scope needs stdin in raw mode: line input and echo off, so
messages arrive whole and are not echoed (and, on Windows, VT input on, so
mouse reports arrive as bytes). Input outside frames is
dropped unless a program asks for it (on_text); programs that use the protocol
otherwise take their input from their pages.
"""
from __future__ import annotations

import codecs
import ctypes
import io
import os
import select
import sys
import threading
import time
from typing import Callable

HEADER = "1338;"
POLL_S = 0.05  # POSIX: how long a read waits before it looks at stop() again


class StdinReader:
    def __init__(self, on_frame: Callable[[str], None], stdin=None, on_text: Callable[[str], None] | None = None):
        self._on_frame = on_frame
        self._on_text = on_text
        self._stdin = stdin
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._old_console_mode: int | None = None
        self._old_termios = None
        self._lock = threading.Lock()  # start() and the thread's own check of _stop
        self._running = False  # a thread is in _loop: it may be waiting for input while stopped
        self._decoder = None  # POSIX: bytes from the descriptor to characters
        self._decoded = ""  # characters decoded and not yet returned

    def start(self) -> None:
        """Read stdin, in raw mode. Started again after stop(), the same thread carries on if it is still
        waiting for input: a second would race it for stdin, and what one read into a buffered stdin
        would stay in a buffer the other never sees."""
        with self._lock:
            self._stop.clear()
            self.reapply_raw_mode()
            if self._running:
                return
            self._running = True
            self._thread = threading.Thread(target=self._loop, daemon=True)
            self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._restore()

    def reapply_raw_mode(self) -> None:
        """Enter raw mode (again: a shell resets the terminal while a job is stopped)."""
        if self._stdin is not None:
            return  # a test stream, not a terminal
        if sys.platform == "win32":
            kernel32 = ctypes.windll.kernel32
            handle = kernel32.GetStdHandle(ctypes.c_ulong(-10 & 0xFFFFFFFF))
            mode = ctypes.c_ulong()
            if not kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
                return
            if self._old_console_mode is None:
                self._old_console_mode = mode.value
            enable_line_input, enable_echo_input = 0x0002, 0x0004
            # Without VT input the console turns mouse reports (SGR, ESC [ < ...) into
            # MOUSE_EVENT records, which a raw read never sees.
            enable_virtual_terminal_input = 0x0200
            raw = (mode.value & ~enable_line_input & ~enable_echo_input) | enable_virtual_terminal_input
            if not kernel32.SetConsoleMode(handle, ctypes.c_ulong(raw)):
                # A legacy console refuses VT input: line input and echo still go off.
                kernel32.SetConsoleMode(handle, ctypes.c_ulong(raw & ~enable_virtual_terminal_input))
            return
        try:
            import termios
            import tty
        except ImportError:
            return
        try:
            fd = sys.stdin.fileno()
            if self._old_termios is None:
                self._old_termios = termios.tcgetattr(fd)
            tty.setcbreak(fd)  # canonical mode and echo off; signals kept
        except (termios.error, OSError, ValueError):
            pass

    def raw_mode_lost(self) -> bool:
        """True if stdin is a terminal back in line mode or echoing (POSIX only)."""
        if self._stdin is not None or sys.platform == "win32" or self._old_termios is None:
            return False
        try:
            import termios
        except ImportError:
            return False
        try:
            lflag = termios.tcgetattr(sys.stdin.fileno())[3]
        except (termios.error, OSError, ValueError):
            return False
        return bool(lflag & (termios.ICANON | termios.ECHO))

    def _restore(self) -> None:
        if self._stdin is not None:
            return
        if sys.platform == "win32":
            if self._old_console_mode is not None:
                kernel32 = ctypes.windll.kernel32
                handle = kernel32.GetStdHandle(ctypes.c_ulong(-10 & 0xFFFFFFFF))
                kernel32.SetConsoleMode(handle, ctypes.c_ulong(self._old_console_mode))
            return
        if self._old_termios is not None:
            try:
                import termios
                termios.tcsetattr(sys.stdin.fileno(), termios.TCSADRAIN, self._old_termios)
            except (ImportError, OSError, ValueError):
                pass

    def restore_now(self) -> bool:
        """From a signal handler (POSIX): the terminal's mode from before raw mode back at once, if this
        process is in the terminal's foreground (from the background, tcsetattr would stop it).
        True if it was given back."""
        if self._stdin is not None or sys.platform == "win32" or self._old_termios is None:
            return False
        try:
            import termios
        except ImportError:
            return False
        try:
            fd = sys.stdin.fileno()
            try:
                foreground = os.tcgetpgrp(fd) == os.getpgrp()
            except OSError:
                foreground = True  # no controlling terminal: nothing to stop the process
            if not foreground:
                return False
            termios.tcsetattr(fd, termios.TCSANOW, self._old_termios)
            return True
        except (termios.error, OSError, ValueError):
            return False

    def _read_char(self) -> str | None:
        """One character; "" at end of input; None to try again."""
        if self._stdin is not None:
            return self._stdin.read(1)
        try:
            if sys.platform == "win32":
                # The raw stream: a buffered read holds the BufferedReader lock while blocked,
                # and interpreter shutdown aborts when it cannot take that lock.
                buffer = getattr(sys.stdin, "buffer", None)
                stream = getattr(buffer, "raw", buffer)  # a replaced stdin may have no raw stream
                if stream is None:
                    return sys.stdin.read(1)
                data = stream.read(1)
                return data.decode("latin-1") if data else ""
            return self._read_posix()
        except (IOError, OSError):
            time.sleep(0.05)  # e.g. EIO while in the background
            return None

    def _read_posix(self) -> str | None:
        """A byte from the descriptor once it has one, a short wait at a time: a stopped reader takes
        nothing more, so the program's own reads (input(), readline) get the whole line. Bytes are
        decoded as sys.stdin decodes them. A stdin with no descriptor is read as it is."""
        try:
            fd = sys.stdin.fileno()
        except (AttributeError, ValueError, io.UnsupportedOperation):
            return sys.stdin.read(1)
        if not self._decoded:
            if not select.select([fd], [], [], POLL_S)[0]:
                return None
            data = os.read(fd, 1)
            if not data:
                return ""
            if self._decoder is None:
                encoding = getattr(sys.stdin, "encoding", None) or "utf-8"
                self._decoder = codecs.getincrementaldecoder(encoding)(errors="replace")
            self._decoded = self._decoder.decode(data)
            if not self._decoded:
                return None  # the middle of a character
        ch, self._decoded = self._decoded[0], self._decoded[1:]
        return ch

    def _loop(self) -> None:
        try:
            self._read_frames()
        finally:  # however it ended (an exception too), start() makes a new thread
            with self._lock:
                if self._thread is threading.current_thread():  # not one start() made after a stop
                    self._running = False

    def _read_frames(self) -> None:
        state, header, frame = "text", "", []
        while True:
            with self._lock:  # with start(): a stop either ends this thread, or start() finds it running
                if self._stop.is_set():
                    self._running = False
                    return
            ch = self._read_char()
            if ch is None:
                continue
            if ch == "":
                return
            if state == "frame":
                if ch == "\x07":
                    self._deliver("".join(frame))
                    state = "text"
                else:
                    frame.append(ch)
            elif state == "header":
                if ch == "\x01":
                    header = ""
                    continue
                header += ch
                if header == HEADER:
                    state, frame = "frame", []
                elif not HEADER.startswith(header):
                    state = "text"
            elif ch == "\x01":
                state, header = "header", ""
            elif self._on_text is not None:
                self._text(ch)  # input outside frames, for a program that asked for it

    def _text(self, ch: str) -> None:
        try:
            self._on_text(ch)
        except Exception as err:  # a bad callback must not stop the reader
            print(f"termpaper: {err!r}", file=sys.stderr)

    def _deliver(self, body: str) -> None:
        try:
            self._on_frame(body)
        except Exception as err:  # a bad callback must not stop the reader
            print(f"termpaper: {err!r}", file=sys.stderr)
