"""StdinReader on a real Windows console: a headless pseudo console (ConPTY), as Termpaper gives a program.
Nothing is replaced: the reader reads the console as it would in Termpaper."""
import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "win32", reason="Windows console input")

SRC = str(Path(__file__).resolve().parents[1] / "src")

CHILD = r"""
import sys, time
sys.path.insert(0, sys.argv[1])
from termpaper.stdin_reader import StdinReader
log = sys.argv[2]
def note(text):
    with open(log, "a", encoding="utf-8") as f:
        f.write(text + "\n")
r = StdinReader(lambda body: note("F" + body), on_text=lambda ch: note("K%02x" % ord(ch)))
r.start()
note("ready")
time.sleep(20)
"""


def wait_for(path: Path, line: str, seconds: float) -> bool:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if path.exists() and line in path.read_text(encoding="utf-8").splitlines():
            return True
        time.sleep(0.02)
    return False


def test_a_lone_ctrl_a_reaches_the_program_on_a_real_console(tmp_path):
    import subprocess
    from conpty import ConPty
    log = tmp_path / "events.txt"
    pty = ConPty(subprocess.list2cmdline([sys.executable, "-c", CHILD, SRC, str(log)]))
    try:
        assert wait_for(log, "ready", 15), pty.output
        time.sleep(0.3)  # raw mode set
        pty.write(b"\x01")
        assert wait_for(log, "K01", 2), f"a lone Ctrl+A was held: {log.read_text(encoding='utf-8')!r}"
        pty.write(b"\x011533;hr;k=1\x07")
        assert wait_for(log, "Fhr;k=1", 2), log.read_text(encoding="utf-8")
        pty.write(b"x")
        assert wait_for(log, "K78", 2), log.read_text(encoding="utf-8")
    finally:
        pty.close()


def test_messages_arrive_at_a_pace_a_dropped_file_needs(tmp_path):
    """A 7 MB file dropped on a page reaches its program as ~200 messages of 64 KiB. Read a byte at a time
    from the console that took minutes (about 32 KB/s); 3 messages of 64 KiB must take well under 3 s."""
    import subprocess
    from conpty import ConPty
    log = tmp_path / "events.txt"
    pty = ConPty(subprocess.list2cmdline([sys.executable, "-c", CHILD, SRC, str(log)]))
    try:
        assert wait_for(log, "ready", 15), pty.output
        time.sleep(0.3)  # raw mode set
        body = "x;k=1;i=0:" + "QUFB" * 16000
        frames = [f"\x011533;{body}{n}\x07".encode() for n in range(3)]
        start = time.monotonic()
        for frame in frames:
            pty.write(frame)
        assert wait_for(log, "F" + body + "2", 3), f"3 messages of 64 KiB took over 3 s ({time.monotonic() - start:.1f} s so far)"
        lines = log.read_text(encoding="utf-8").splitlines()
        assert [line for line in lines if line.startswith("F")] == ["F" + body + str(n) for n in range(3)]
    finally:
        pty.close()


SIGNALS_CHILD = r"""
import sys, time, atexit, ctypes
sys.path.insert(0, sys.argv[1])
from termpaper.stdin_reader import StdinReader
log = sys.argv[2]
def note(text):
    with open(log, "a", encoding="utf-8") as f:
        f.write(text + "\n")
def processed():
    k = ctypes.windll.kernel32
    mode = ctypes.c_ulong()
    k.GetConsoleMode(k.GetStdHandle(ctypes.c_ulong(-10 & 0xFFFFFFFF)), ctypes.byref(mode))
    return mode.value & 1
r = StdinReader(lambda body: None, on_text=lambda ch: note("K%02x" % ord(ch)))
r.set_signals_off(True)
r.start()
note("ready %d" % processed())
try:
    time.sleep(6)
    note("slept")
except KeyboardInterrupt:
    note("interrupted")
r.set_signals_off(False)
note("on again %d" % processed())
r.stop()
note("stopped %d" % processed())
"""


def test_ctrl_c_is_a_key_while_signals_are_off_on_a_real_console(tmp_path):
    """Termpaper writes Ctrl+C into the pseudo console as 0x03: with processed input off the program reads it
    as a key, not a CTRL_C_EVENT; on again, and after stop(), processed input is back (RFC 7.4)."""
    import subprocess
    from conpty import ConPty
    log = tmp_path / "events.txt"
    pty = ConPty(subprocess.list2cmdline([sys.executable, "-c", SIGNALS_CHILD, SRC, str(log)]))
    try:
        assert wait_for(log, "ready 0", 15), (log.read_text(encoding="utf-8") if log.exists() else "", pty.output)
        time.sleep(0.3)
        pty.write(b"\x03")
        assert wait_for(log, "K03", 3), log.read_text(encoding="utf-8")
        assert wait_for(log, "slept", 10), log.read_text(encoding="utf-8")  # no CTRL_C_EVENT interrupted it
        assert wait_for(log, "on again 1", 3), log.read_text(encoding="utf-8")
        assert wait_for(log, "stopped 1", 3), log.read_text(encoding="utf-8")
    finally:
        pty.close()
