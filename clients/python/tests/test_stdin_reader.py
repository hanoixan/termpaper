import io
import os
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from termpaper.stdin_reader import RUN, StdinReader


def read_all(text):
    frames = []
    reader = StdinReader(frames.append, stdin=io.StringIO(text))
    reader.start()
    for _ in range(100):
        if not reader._thread.is_alive():
            break
        time.sleep(0.01)
    return frames


def test_frames_are_extracted_and_keys_dropped():
    assert read_all("ab\x011533;hr;k=1\x07cd\x011533;x;k=1;i=0:e30=\x07") == ["hr;k=1", "x;k=1;i=0:e30="]


def test_non_matching_soh_is_ignored():
    assert read_all("\x01xyz\x011533;sr;k=a\x07") == ["sr;k=a"]


def test_the_old_number_is_not_a_frame():
    assert read_all("\x011338;hr;k=1\x07") == []


def test_soh_inside_a_broken_header_restarts_it():
    assert read_all("\x0115\x011533;hb\x07") == ["hb"]


@pytest.mark.skipif(sys.platform != "win32", reason="Windows stdin reader shutdown")
def test_exit_with_blocked_reader_does_not_abort_interpreter():
    # stdin stays open and is never written: the reader thread stays blocked in a read.
    src = str(Path(__file__).resolve().parents[1] / "src")
    child = """
import time
from termpaper.stdin_reader import StdinReader
r = StdinReader(lambda b: None)
r.start()
time.sleep(0.3)
r.stop()
"""
    env = dict(os.environ, PYTHONPATH=src)
    p = subprocess.Popen([sys.executable, "-c", child], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    try:
        # Not communicate(): it closes stdin, which would end the blocked read.
        p.wait(timeout=30)
        err = p.stderr.read()
    finally:
        p.stdin.close()
        p.stdout.close()
        p.stderr.close()
    assert b"Fatal Python error" not in err
    assert p.returncode == 0


@pytest.mark.skipif(sys.platform != "win32", reason="the Windows branch reads sys.stdin.buffer.raw")
def test_a_stdin_without_a_raw_stream_is_still_read(monkeypatch):
    # e.g. a stdin replaced by a TextIOWrapper over BytesIO, whose buffer has no .raw
    monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(b"ab\x011533;sr;k=a\x07")))
    monkeypatch.setattr(StdinReader, "reapply_raw_mode", lambda self: None)
    monkeypatch.setattr(StdinReader, "_restore", lambda self: None)
    errors = []
    monkeypatch.setattr("threading.excepthook", lambda args: errors.append(args.exc_type))
    frames = []
    reader = StdinReader(frames.append)
    reader.start()
    reader._thread.join(2)
    assert errors == []
    assert frames == ["sr;k=a"]


class FakeKernel32:
    """Stands in for kernel32's console calls; records each SetConsoleMode."""

    def __init__(self, mode):
        self.mode = mode
        self.set_calls = []

    def GetStdHandle(self, which):
        return 7

    def GetConsoleMode(self, handle, mode_ref):
        mode_ref._obj.value = self.mode
        return 1

    def SetConsoleMode(self, handle, mode):
        self.mode = mode.value
        self.set_calls.append(mode.value)
        return 1


def test_windows_raw_mode_asks_for_virtual_terminal_input(monkeypatch):
    # Without ENABLE_VIRTUAL_TERMINAL_INPUT the console turns SGR mouse reports into
    # MOUSE_EVENT records, which a raw read never sees.
    original = 0x1F7 & ~0x200  # line, echo, processed input and others on; VT input off
    kernel32 = FakeKernel32(original)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr("ctypes.windll", type("WinDLL", (), {"kernel32": kernel32})(), raising=False)
    reader = StdinReader(lambda body: None)
    reader.reapply_raw_mode()
    raw = kernel32.set_calls[-1]
    assert raw & 0x200, "ENABLE_VIRTUAL_TERMINAL_INPUT set"
    assert raw & 0x6 == 0, "line input and echo off"
    reader._restore()
    assert kernel32.set_calls[-1] == original


class LegacyKernel32(FakeKernel32):
    """A console without VT input: SetConsoleMode refuses ENABLE_VIRTUAL_TERMINAL_INPUT."""

    def SetConsoleMode(self, handle, mode):
        if mode.value & 0x200:
            self.set_calls.append(("refused", mode.value))
            return 0
        return super().SetConsoleMode(handle, mode)


def test_windows_raw_mode_without_vt_input_still_turns_line_input_and_echo_off(monkeypatch):
    original = 0x1F7 & ~0x200
    kernel32 = LegacyKernel32(original)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr("ctypes.windll", type("WinDLL", (), {"kernel32": kernel32})(), raising=False)
    reader = StdinReader(lambda body: None)
    reader.reapply_raw_mode()
    assert kernel32.mode == original & ~0x6, hex(kernel32.mode)
    reader._restore()
    assert kernel32.mode == original


def test_a_stopped_reader_started_again_carries_on_with_its_waiting_thread():
    chars = queue.Queue()
    reading = threading.Event()

    class Typing:
        def read(self, n=1):
            reading.set()
            return chars.get()

    got = []
    reader = StdinReader(lambda body: None, stdin=Typing(), on_text=got.append)
    reader.start()
    first = reader._thread
    assert reading.wait(2)  # stopped before its first read, a thread ends instead, and start() makes another
    reader.stop()
    reader.start()  # before any input: the first thread is still waiting in read()
    assert reader._thread is first
    chars.put("a")
    chars.put("")
    first.join(2)
    assert got == ["a"] and not first.is_alive()
    reader.start()  # it ended at the end of input: a new thread
    assert reader._thread is not first
    chars.put("")
    reader._thread.join(2)


@pytest.mark.filterwarnings("ignore::pytest.PytestUnhandledThreadExceptionWarning")
def test_a_reader_whose_thread_died_of_an_exception_starts_again():
    chars = queue.Queue()
    reads = []

    class Breaks:
        def read(self, n=1):
            reads.append(n)
            if len(reads) == 1:
                raise RuntimeError("a stdin that broke")
            return chars.get()

    got = []
    reader = StdinReader(lambda body: None, stdin=Breaks(), on_text=got.append)
    reader.start()
    first = reader._thread
    first.join(2)
    assert not first.is_alive()
    reader.start()
    assert reader._thread is not first
    chars.put("a")
    chars.put("")
    reader._thread.join(2)
    assert got == ["a"]


@pytest.mark.skipif(sys.platform == "win32", reason="the POSIX branch reads the descriptor")
def test_a_stopped_reader_takes_nothing_more_and_characters_decode_whole(monkeypatch):
    r, w = os.pipe()
    stdin = open(r, encoding="utf-8")
    monkeypatch.setattr(sys, "stdin", stdin)
    monkeypatch.setattr(StdinReader, "reapply_raw_mode", lambda self: None)
    monkeypatch.setattr(StdinReader, "_restore", lambda self: None)
    got, done = [], threading.Event()

    def typed(ch):
        got.append(ch)
        done.set()
    reader = StdinReader(lambda body: None, on_text=typed)
    reader.start()
    os.write(w, "\u00e9".encode())  # two bytes, one character
    assert done.wait(2) and got == ["\u00e9"]
    thread = reader._thread
    reader.stop()
    thread.join(2)
    assert not thread.is_alive()
    os.write(w, b"line\n")
    assert stdin.readline() == "line\n"  # nothing taken by the stopped reader
    stdin.close()
    os.close(w)


def piped_stdin(monkeypatch, **kwargs):
    r, w = os.pipe()
    stdin = open(r, **kwargs)
    monkeypatch.setattr(sys, "stdin", stdin)
    monkeypatch.setattr(StdinReader, "reapply_raw_mode", lambda self: None)
    monkeypatch.setattr(StdinReader, "_restore", lambda self: None)
    return stdin, w


@pytest.mark.skipif(sys.platform == "win32", reason="the POSIX branch reads the descriptor")
def test_bytes_decode_with_the_error_handler_stdin_has(monkeypatch):
    stdin, w = piped_stdin(monkeypatch, encoding="utf-8", errors="surrogateescape")
    got, done = [], threading.Event()

    def typed(ch):
        got.append(ch)
        done.set()
    reader = StdinReader(lambda body: None, on_text=typed)
    reader.start()
    os.write(w, b"\xff")
    assert done.wait(2) and got == ["\udcff"]  # as sys.stdin.read would give it
    reader.stop()
    os.close(w)
    reader._thread.join(2)
    stdin.close()


FRAME_BYTES = 65536 - 9  # the longest body (RFC 3.5) less the "x;" before it
FRAMES = 32  # 2 MB in all


def time_a_frame(reader_for) -> float:
    """Seconds for FRAMES frames of 64 KiB (2 MB) to come through a reader."""
    got = threading.Event()
    seen = []

    def on_frame(body):
        if len(body) == FRAME_BYTES + 2:
            seen.append(1)
            if len(seen) == FRAMES:
                got.set()
    reader = reader_for(on_frame)
    start = time.monotonic()
    reader.start()
    assert got.wait(60)
    elapsed = time.monotonic() - start
    reader.stop()
    return elapsed


@pytest.mark.skipif(sys.platform == "win32", reason="the POSIX branch reads the descriptor")
def test_a_large_frame_reads_at_least_about_as_fast_as_a_stream_does(monkeypatch):
    # Read a character at a time, with a wait on the descriptor for each, 2 MB of frames took ~7x longer.
    frame = ("\x011533;" + "x;" + "a" * FRAME_BYTES + "\x07") * FRAMES
    stream = time_a_frame(lambda on_frame: StdinReader(on_frame, stdin=io.StringIO(frame)))
    stdin, w = piped_stdin(monkeypatch, encoding="utf-8")
    writer = threading.Thread(target=lambda: os.write(w, frame.encode()) and None, daemon=True)
    writer.start()
    piped = time_a_frame(StdinReader)
    writer.join(10)
    os.close(w)
    stdin.close()
    assert piped < 3 * stream + 0.5, (piped, stream)


@pytest.mark.skipif(sys.platform != "win32", reason="the Windows read path")
def test_a_buffered_stdin_is_read_in_runs_without_waiting_for_a_full_run(monkeypatch):
    """Inside a message's body a read takes what the input has, up to a run: from a buffered stream with no
    raw stream under it, read1, which returns what is there, not read(n), which waits for all n bytes."""
    calls = []

    class Buffered:
        def read(self, n):
            calls.append(("read", n))
            return b"x" * n

        def read1(self, n):
            calls.append(("read1", n))
            return b"abc"

    class Stdin:
        buffer = Buffered()

    monkeypatch.setattr(sys, "stdin", Stdin())
    r = StdinReader(lambda body: None)
    r._in_body = True
    assert r._read_char() == "abc"
    assert calls == [("read1", RUN)]
    r._in_body = False
    calls.clear()
    r._read_char()
    assert calls == [("read", 1)]


def test_restoring_a_terminal_that_is_gone_does_not_raise(monkeypatch):
    # termios.error is not an OSError: stop() (and close()) must not fail on a stdin that is no longer a tty.
    class TermiosError(Exception):
        pass

    def tcsetattr(fd, when, attrs):
        raise TermiosError("not a terminal")

    termios = type(sys)("termios")
    termios.error, termios.TCSADRAIN, termios.tcsetattr = TermiosError, 1, tcsetattr
    monkeypatch.setitem(sys.modules, "termios", termios)
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(sys, "stdin", type("Stdin", (), {"fileno": lambda self: 0})())
    reader = StdinReader(lambda body: None)
    reader._old_termios = [0, 0, 0, 0]
    reader.stop()
