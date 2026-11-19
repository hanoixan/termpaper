"""Ctrl+C with a first-focus page that takes keys (RFC 7.4; the owner's answer to the review's M8): the client turns
the system's own handling off (POSIX ISIG, Windows processed input) so the key arrives as a byte, raises the
interrupt itself when no page keeps it, and gives the terminal its modes back after a normal exit or an exception.
A real terminal each: a pseudo terminal on POSIX, a pseudo console (ConPTY) on Windows. Nothing takes the focus."""
from __future__ import annotations

import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path


SRC = str(Path(__file__).resolve().parents[1] / "src")

CHILD = r"""
import atexit, os, sys, time
sys.path.insert(0, sys.argv[1])
log, ending = sys.argv[2], sys.argv[3]

def note(text):
    with open(log, "a", encoding="utf-8") as f:
        f.write(text + "\n")

def signals():
    if sys.platform == "win32":
        import ctypes
        k = ctypes.windll.kernel32
        mode = ctypes.c_ulong()
        k.GetConsoleMode(k.GetStdHandle(ctypes.c_ulong(-10 & 0xFFFFFFFF)), ctypes.byref(mode))
        return "on" if mode.value & 1 else "off"
    import termios
    return "on" if termios.tcgetattr(0)[3] & termios.ISIG else "off"

if sys.platform == "win32":
    # Ctrl+C heard, as in a console started by hand: a test runner may have left it ignored, which children inherit.
    import ctypes
    ctypes.windll.kernel32.SetConsoleCtrlHandler(None, False)

# Registered first, so it runs last: after the client's own close() at exit.
atexit.register(lambda: note("at exit " + signals()))
from termpaper import Termpaper
note("before " + signals())
tp = Termpaper(heartbeat=None)
note("available %s" % tp.available)
tp.content(1, "<p>", rows=1)  # first focus, keys: the signals are the client's now
note("page " + signals())
try:
    time.sleep(10)
    note("slept")
except KeyboardInterrupt:
    note("interrupted")
if ending == "crash":
    raise RuntimeError("the program fails")
"""

SC = re.compile(rb"\x1b\]1338;sc;k=([0-9A-Za-z]{6});h")


class Pty:
    """The child on a real terminal: write() types, `output` is what it printed."""

    def __init__(self, args: list[str]):
        self.output = bytearray()
        if sys.platform == "win32":
            from conpty import ConPty
            self._con = ConPty(subprocess.list2cmdline(args))
            self._proc = None
            return
        import pty
        master, slave = pty.openpty()
        self._master = master
        def controlling() -> None:
            # A session of its own, with this pseudo terminal as its controlling terminal, as a shell's job has:
            # the tty's own Ctrl+C handling (ISIG) is then real.
            import fcntl
            import termios
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)
        self._proc = subprocess.Popen(args, stdin=slave, stdout=slave, stderr=slave, preexec_fn=controlling)
        os.close(slave)
        threading.Thread(target=self._drain, daemon=True).start()

    def _drain(self) -> None:
        while True:
            try:
                data = os.read(self._master, 4096)
            except OSError:
                return
            if not data:
                return
            self.output += data

    def text(self) -> bytes:
        return bytes(self._con.output if self._proc is None else self.output)

    def write(self, data: bytes) -> None:
        if self._proc is None:
            self._con.write(data)
        else:
            os.write(self._master, data)

    def close(self) -> None:
        if self._proc is None:
            self._con.close()
        else:
            self._proc.kill()
            self._proc.wait(5)
            os.close(self._master)


def wait_for(path: Path, line: str, seconds: float) -> bool:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if path.exists() and line in path.read_text(encoding="utf-8").splitlines():
            return True
        time.sleep(0.02)
    return False


def run(tmp_path: Path, ending: str) -> str:
    log = tmp_path / "events.txt"
    child = Pty([sys.executable, "-c", CHILD, SRC, str(log), ending])
    try:
        # Termpaper's side of the handshake: an sr for the child's sc.
        end = time.monotonic() + 15
        found = None
        while time.monotonic() < end and not found:
            found = SC.search(child.text())
            time.sleep(0.02)
        assert found, child.text()
        child.write(b"\x011338;sr;k=" + found.group(1) + b";s=1;cs=y\x07")
        assert wait_for(log, "page off", 10), log.read_text(encoding="utf-8")
        time.sleep(0.2)
        child.write(b"\x03")  # Ctrl+C as Termpaper writes it when the page leaves it
        assert wait_for(log, "interrupted", 5), log.read_text(encoding="utf-8")
        assert wait_for(log, "at exit on", 10), log.read_text(encoding="utf-8")
        return log.read_text(encoding="utf-8")
    finally:
        child.close()


def test_ctrl_c_a_page_leaves_interrupts_and_the_modes_come_back_after_a_normal_exit(tmp_path):
    events = run(tmp_path, "exit").splitlines()
    assert events[:4] == ["before on", "available True", "page off", "interrupted"]
    assert events[-1] == "at exit on"


def test_the_modes_come_back_after_an_exception(tmp_path):
    events = run(tmp_path, "crash").splitlines()
    assert "interrupted" in events and events[-1] == "at exit on"
