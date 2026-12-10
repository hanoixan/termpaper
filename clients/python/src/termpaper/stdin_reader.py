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
import re
import select
import stat
import sys
import threading
import time
from typing import Callable

from .wire import IN_FRAMING, MAX_FRAME

MAX_BODY = MAX_FRAME - IN_FRAMING  # RFC 3.5: the longest input body

HEADER = "1338;"
POLL_S = 0.05  # POSIX: how long a read waits before it looks at stop() again
STOP_JOIN_S = 0.25  # how long stop() waits for the thread to leave its read
CHUNK = 65536  # POSIX: the most one read takes
RUN = 4096  # Windows: the most one read takes inside a message's body (a byte at a time outside one)
HEADER_WAIT_MS = 100  # RFC 2.7: a lone SOH is a key once this passes with no byte after it
_NOT_BODY = re.compile(r"[^\x20-\x7e]")  # what ends a body: BEL, or any byte that cancels it


def _win_readable(stream, timeout_s: float) -> bool:
    """Windows: whether `stream` has input within `timeout_s` (a console's input buffer, or a pipe's bytes).
    True when it cannot tell: the read then blocks, as it did before."""
    try:
        import msvcrt
        kernel32 = ctypes.windll.kernel32
        handle = msvcrt.get_osfhandle(stream.fileno())
        kind = kernel32.GetFileType(ctypes.c_void_p(handle))
        if kind == 2:  # FILE_TYPE_CHAR: a console
            return _console_has_char(kernel32, handle, timeout_s)
        if kind == 3:  # FILE_TYPE_PIPE
            avail = ctypes.c_ulong(0)
            if not kernel32.PeekNamedPipe(ctypes.c_void_p(handle), None, 0, None, ctypes.byref(avail), None):
                return True  # broken: the read reports the end
            if avail.value:
                return True
            time.sleep(timeout_s)
            return False
    except (OSError, ValueError, AttributeError, io.UnsupportedOperation):
        pass
    return True


def _console_has_char(kernel32, handle: int, timeout_s: float) -> bool:
    """Whether the console input buffer holds a character to read within `timeout_s`. The buffer is
    signaled by any record (a key's release, focus, the mouse, a resize), and a read blocks until a key
    press with a character, so only that counts: records before it are taken out of the way."""
    from ctypes import wintypes

    class KEY_EVENT_RECORD(ctypes.Structure):
        _fields_ = [("bKeyDown", wintypes.BOOL), ("wRepeatCount", wintypes.WORD), ("wVirtualKeyCode", wintypes.WORD),
                    ("wVirtualScanCode", wintypes.WORD), ("UnicodeChar", wintypes.WCHAR), ("dwControlKeyState", wintypes.DWORD)]

    class EVENT(ctypes.Union):
        _fields_ = [("KeyEvent", KEY_EVENT_RECORD), ("padding", ctypes.c_byte * 16)]

    class INPUT_RECORD(ctypes.Structure):
        _fields_ = [("EventType", wintypes.WORD), ("Event", EVENT)]

    h = ctypes.c_void_p(handle)
    records = (INPUT_RECORD * 64)()
    count = wintypes.DWORD()
    end = time.monotonic() + timeout_s
    while True:
        if not kernel32.PeekConsoleInputW(h, records, 64, ctypes.byref(count)):
            return True  # cannot tell: read
        skip = 0
        for rec in records[:count.value]:
            if rec.EventType == 1 and rec.Event.KeyEvent.bKeyDown and rec.Event.KeyEvent.UnicodeChar != "\0":
                break
            skip += 1
        if skip < count.value:
            return True
        if skip:
            kernel32.ReadConsoleInputW(h, records, skip, ctypes.byref(count))  # out of the way, in order
        left = end - time.monotonic()
        if left <= 0:
            return False
        kernel32.WaitForSingleObject(h, max(1, int(left * 1000)))


class InputScanner:
    """The input-direction scanner of RFC 2.7: SOH 1338; <body> BEL is a message (on_frame), everything
    else is keys (on_key, one character at a time). A SOH not followed by 1338; is a key, with what
    follows it; a control character (or DEL, or a character past ASCII) inside a message cancels it and
    is itself a key; a message longer than MAX_FRAME is dropped up to its BEL, or up to a control
    character, which is a key. It never holds more than one message."""

    def __init__(self, on_frame: Callable[[str], None], on_key: Callable[[str], None]):
        self._on_frame = on_frame
        self._on_key = on_key
        self._state = "keys"  # keys, header, body, discard
        self._header = ""  # the SOH's header so far (state header)
        self._header_at = 0.0  # when its last byte came (ms)
        self._body: list[str] = []
        self._length = 0

    def held(self) -> int:
        """Characters held for the message being read: its header and body so far."""
        return len(self._header) + self._length

    def holding(self) -> bool:
        """A SOH (and part of the header) is held, waiting for the next byte or HEADER_WAIT_MS."""
        return self._state == "header"

    def in_body(self) -> bool:
        """Inside a message's body (or one being dropped): what comes next is the message's, up to its BEL."""
        return self._state in ("body", "discard")

    def idle(self, now_ms: float) -> None:
        """No input at `now_ms`: a SOH, and the header after it, held HEADER_WAIT_MS since its last byte are
        keys (RFC 2.7: Ctrl+A alone must not wait for the next key). A message's body never times out."""
        if self._state == "header" and now_ms - self._header_at >= HEADER_WAIT_MS:
            held, self._header, self._state = "\x01" + self._header, "", "keys"
            for k in held:
                self._on_key(k)

    def feed(self, text: str, now_ms: float | None = None) -> None:
        if now_ms is None:
            now_ms = time.monotonic() * 1000
        self._header_at = now_ms  # only read while a header is held, and any input moves it on
        i, n = 0, len(text)
        while i < n:
            state = self._state
            if state in ("body", "discard"):  # a body in runs: a blob's part can be 64 KiB
                m = _NOT_BODY.search(text, i)
                end = m.start() if m else n
                if state == "body":
                    run = text[i:end]
                    if self._length + len(run) > MAX_BODY:
                        self._body, self._length, self._state = [], 0, "discard"
                    else:
                        self._body.append(run)
                        self._length += len(run)
                i = end
                if m is None:
                    return
                ch = text[i]
                i += 1
                if ch == "\x07":
                    if self._state == "body":
                        body = "".join(self._body)
                        self._body, self._length = [], 0
                        self._state = "keys"
                        self._on_frame(body)
                    else:
                        self._state = "keys"
                    continue
                # Canceled: the message is dropped and this character is parsed afresh.
                self._body, self._length, self._state = [], 0, "keys"
                i -= 1
                continue
            ch = text[i]
            i += 1
            if state == "header":
                if ch == HEADER[len(self._header)]:
                    self._header += ch
                    if self._header == HEADER:
                        self._header, self._state = "", "body"
                    continue
                # Not a message: the SOH and what came after it are keys; this character is parsed afresh.
                held, self._header, self._state = "\x01" + self._header, "", "keys"
                for k in held:
                    self._on_key(k)
                i -= 1
            elif ch == "\x01":
                self._state = "header"
            else:
                self._on_key(ch)


class StdinReader:
    """A thread reading stdin in raw mode: each message's body to on_frame, keys typed to on_text."""

    def __init__(self, on_frame: Callable[[str], None], stdin=None, on_text: Callable[[str], None] | None = None):
        self._on_frame = on_frame
        self._on_text = on_text
        self._stdin = stdin
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._old_console_mode: int | None = None
        self._old_termios = None
        # The terminal's own signal keys off (Ctrl+C, and on POSIX Ctrl+Z and Ctrl+\): they arrive as bytes, and the
        # client decides what they do (RFC 7.4: a page offered them may keep them). set_signals_off().
        self._signals_off = False
        self._lock = threading.Lock()  # start() and the thread's own check of _stop
        self._running = False  # a thread is in _loop: it may be waiting for input while stopped
        self._decoder = None  # POSIX: bytes from the descriptor to characters
        self._fd: int | None = None  # POSIX: the descriptor read (_descriptor)
        self._own_fd = False  # opened by this reader, so closed by it
        self._holding = False  # the scanner holds a SOH: reads must not block for long
        self._in_body = False  # the scanner is inside a message's body: a Windows read may take a run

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

    def join(self) -> None:
        """Wait (STOP_JOIN_S at most) for a stopped thread to leave its read. close() does, outside any lock
        and never in a signal handler: a daemon thread waking in select() while the interpreter finalizes
        crashed CPython 3.12 in take_gil (the soak's drop_demo on macOS, SIGSEGV)."""
        thread = self._thread
        if thread is not None and thread is not threading.current_thread() and thread.is_alive():
            thread.join(STOP_JOIN_S)

    def set_signals_off(self, off: bool) -> None:
        """While `off`, the terminal's signal keys arrive as bytes: POSIX's ISIG is cleared (Ctrl+C, Ctrl+Z,
        Ctrl+\\), and Windows' ENABLE_PROCESSED_INPUT (Ctrl+C). Otherwise they are the system's, as before raw
        mode. Applied now if the reader runs; stop() gives back the modes from before raw mode, signals included."""
        with self._lock:
            if off == self._signals_off:
                return
            self._signals_off = off
            if self._running and not self._stop.is_set():
                self.reapply_raw_mode()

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
            enable_processed_input, enable_line_input, enable_echo_input = 0x0001, 0x0002, 0x0004
            # Without VT input the console turns mouse reports (SGR, ESC [ < ...) into
            # MOUSE_EVENT records, which a raw read never sees.
            enable_virtual_terminal_input = 0x0200
            raw = (mode.value & ~enable_line_input & ~enable_echo_input) | enable_virtual_terminal_input
            # Processed input off: Ctrl+C is a key (0x03), not a CTRL_C_EVENT; back as it was otherwise.
            if self._signals_off:
                raw &= ~enable_processed_input
            else:
                raw = (raw & ~enable_processed_input) | (self._old_console_mode & enable_processed_input)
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
            attrs = termios.tcgetattr(fd)
            # ISIG off: Ctrl+C, Ctrl+Z and Ctrl+\ are bytes, not signals; back as it was otherwise.
            isig = termios.ISIG & (0 if self._signals_off else self._old_termios[3])
            if (attrs[3] & termios.ISIG) != isig:
                attrs[3] = (attrs[3] & ~termios.ISIG) | isig
                termios.tcsetattr(fd, termios.TCSANOW, attrs)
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
            except ImportError:
                return
            try:
                termios.tcsetattr(sys.stdin.fileno(), termios.TCSADRAIN, self._old_termios)
            except (termios.error, OSError, ValueError):
                pass  # termios.error is not an OSError: a stdin that is no longer a terminal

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
        """Some characters (one, or on POSIX what the terminal has); "" at end of input; None to try again.
        While the scanner holds a SOH (_holding), a read comes back (None) after POLL_S with nothing, so the
        SOH can be passed on (POSIX reads always do). Inside a message's body (_in_body) a Windows read
        takes what the input has, up to RUN bytes: a byte a read, a 7 MB dropped file took minutes."""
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
                if self._holding and not _win_readable(stream, POLL_S):
                    return None
                if self._in_body:
                    # What the input has, up to a run: a raw stream's read returns that; a buffered one's read
                    # would wait for all RUN bytes, its read1 does not.
                    read1 = getattr(stream, "read1", None) if stream is not getattr(buffer, "raw", None) else None
                    data = read1(RUN) if read1 else stream.read(RUN)
                else:
                    data = stream.read(1)
                return data.decode("latin-1") if data else ""
            return self._read_posix()
        except OSError:
            time.sleep(POLL_S)  # e.g. EIO while in the background
            return None

    def _read_posix(self) -> str | None:
        """What the descriptor has (up to CHUNK bytes) once it has some, a short wait at a time, decoded
        as sys.stdin decodes. A stopped reader takes nothing more, so the program's own reads (input(),
        readline) get every line: after the wait it looks at stop() again, and a terminal is read through
        a descriptor of its own opened non-blocking, so a line the program read first never leaves this
        read waiting for (and taking from) the next. A stdin with no descriptor is read as it is."""
        fd = self._descriptor()
        if fd is None:
            return sys.stdin.read(1)
        if not select.select([fd], [], [], POLL_S)[0]:
            return None
        with self._lock:
            if self._stop.is_set():
                return None
        try:
            data = os.read(fd, CHUNK)
        except BlockingIOError:
            return None  # the program read it first
        if not data:
            return ""
        if self._decoder is None:
            encoding = getattr(sys.stdin, "encoding", None) or "utf-8"
            # As sys.stdin decodes (surrogateescape, say), but never "strict": one byte it cannot decode
            # would end this thread, and with it every reply (RFC 2.7).
            errors = getattr(sys.stdin, "errors", None) or "replace"
            if errors == "strict":
                errors = "replace"
            self._decoder = codecs.getincrementaldecoder(encoding)(errors=errors)
        return self._decoder.decode(data) or None  # None: the middle of a character

    def _descriptor(self) -> int | None:
        """The descriptor to read: for a terminal, or a pipe on Linux, its own, opened for this reader
        non-blocking (a new open file description: the program's stdin stays blocking); otherwise stdin's
        itself. None when stdin has no descriptor."""
        if self._fd is not None:
            return self._fd
        try:
            fd = sys.stdin.fileno()
        except (AttributeError, ValueError, io.UnsupportedOperation):
            return None
        self._fd, self._own_fd = fd, False
        try:
            if os.isatty(fd):
                path = os.ttyname(fd)
            elif stat.S_ISFIFO(os.fstat(fd).st_mode) and os.path.isdir("/proc/self/fd"):
                path = f"/proc/self/fd/{fd}"  # Linux: a pipe opened again is a new description too
            else:
                return self._fd
            self._fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOCTTY)
            self._own_fd = True
        except OSError:
            pass  # the shared one, without the guard against a program's read
        return self._fd

    def _close_descriptor(self) -> None:
        fd, own, self._fd = self._fd, self._own_fd, None
        if fd is not None and own:
            try:
                os.close(fd)
            except OSError:
                pass

    def _loop(self) -> None:
        try:
            self._read_frames()
        finally:  # however it ended (an exception too), start() makes a new thread
            self._close_descriptor()
            with self._lock:
                if self._thread is threading.current_thread():  # not one start() made after a stop
                    self._running = False

    def _read_frames(self) -> None:
        scanner = InputScanner(self._deliver, self._text)
        while True:
            if scanner.holding():
                scanner.idle(time.monotonic() * 1000)
            with self._lock:  # with start(): a stop either ends this thread, or start() finds it running
                if self._stop.is_set():
                    self._running = False
                    return
            self._holding = scanner.holding()
            self._in_body = scanner.in_body()
            text = self._read_char()
            if text is None:
                continue
            if text == "":
                return
            scanner.feed(text, time.monotonic() * 1000)

    def _text(self, ch: str) -> None:
        if self._on_text is None:
            return  # input outside frames is for a program that asked for it
        try:
            self._on_text(ch)
        except Exception as err:  # a bad callback must not stop the reader
            print(f"termpaper: {err!r}", file=sys.stderr)

    def _deliver(self, body: str) -> None:
        try:
            self._on_frame(body)
        except Exception as err:  # a bad callback must not stop the reader
            print(f"termpaper: {err!r}", file=sys.stderr)
