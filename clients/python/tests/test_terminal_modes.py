"""terminal_modes(on, off): modes a program turns on are off while it is stopped and after it ends."""
import os
import signal
import sys
import time
from pathlib import Path

import pytest

from termpaper import client as client_module
from test_client import connect

ON, OFF = "\x1b[?1000h\x1b[?1006h", "\x1b[?1000l\x1b[?1006l"
SIGTSTP = getattr(signal, "SIGTSTP", 20)


def posix_signals(monkeypatch):
    """Run the POSIX branch on any platform: record signal.signal and os.kill."""
    calls = []
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(client_module, "_SIGTSTP", SIGTSTP)
    monkeypatch.setattr(client_module.signal, "signal", lambda sig, handler: calls.append(("signal", sig, handler)))
    return calls


def test_suspend_turns_the_modes_off_and_resume_turns_them_on_again(monkeypatch):
    term, tp = connect()
    calls = posix_signals(monkeypatch)
    tp.terminal_modes(ON, OFF)
    assert term.text.endswith(ON)
    assert [c[:2] for c in calls] == [("signal", SIGTSTP)]
    handler = calls[0][2]

    def kill(pid, sig):
        # The job stops here: the modes are already off, and SIGTSTP's default action is back.
        assert pid == os.getpid() and sig == SIGTSTP
        assert term.text.endswith(OFF)
        assert calls[-1] == ("signal", SIGTSTP, signal.SIG_DFL)
        calls.append(("kill", sig))
    monkeypatch.setattr(client_module.os, "kill", kill)
    handler(SIGTSTP, None)
    assert calls[-2:] == [("kill", SIGTSTP), ("signal", SIGTSTP, handler)]  # armed again on resume

    tp._on_cont()  # SIGCONT
    assert term.text.endswith(OFF)  # nothing written from the SIGCONT handler
    tp._service()  # the heartbeat thread's turn
    assert term.text.endswith(ON)

    tp.close()
    assert term.text.endswith(OFF)
    tp._resumed.set()
    tp._service()
    assert term.text.endswith(OFF)  # never on again after close()


def test_on_windows_the_modes_are_only_turned_off_at_close(monkeypatch):
    term, tp = connect()
    calls = []
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(client_module.signal, "signal", lambda *a: calls.append(a))
    tp.terminal_modes(ON, OFF)
    assert term.text.endswith(ON)
    assert calls == []
    tp.close()
    assert term.text.endswith(OFF)


CHILD = r"""
import os, signal, sys, time
sys.path.insert(0, sys.argv[1])
# A login shell's job control in miniature: the program runs in its own foreground process
# group (a stopped session leader's group would be orphaned, and SIGTSTP discarded).
pid = os.fork()
if pid == 0:
    os.setpgid(0, 0)
    while os.tcgetpgrp(0) != os.getpgrp():
        time.sleep(0.01)
    from termpaper import Termpaper
    tp = Termpaper(heartbeat=0.2)  # nothing answers the handshake: no scope, the modes still apply
    tp.terminal_modes("<ON>", "<OFF>")
    print("READY", os.getpid(), flush=True)
    while True:
        time.sleep(0.05)
os.setpgid(pid, pid)
os.tcsetpgrp(0, pid)
while True:
    _, status = os.waitpid(pid, os.WUNTRACED | os.WCONTINUED)
    if os.WIFSTOPPED(status):
        print("STOPPED", flush=True)
    elif os.WIFEXITED(status) or os.WIFSIGNALED(status):
        break
"""


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX job control")
def test_ctrl_z_turns_the_modes_off_before_the_job_stops_and_fg_turns_them_on():
    import pty
    import re
    import select

    src = str(Path(__file__).resolve().parents[1] / "src")
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.execv(sys.executable, [sys.executable, "-c", CHILD, src])
        finally:
            os._exit(127)
    seen = ""

    def read_until(pattern, timeout=10.0):
        nonlocal seen
        deadline = time.monotonic() + timeout
        while not re.search(pattern, seen, re.S):
            left = deadline - time.monotonic()
            assert left > 0, f"no {pattern!r} in {seen!r}"
            if select.select([fd], [], [], left)[0]:
                try:
                    seen += os.read(fd, 4096).decode("latin-1")
                except OSError:
                    break
        return re.search(pattern, seen, re.S)

    program = None
    try:
        program = int(read_until(r"READY (\d+)").group(1))
        assert seen.count("<ON>") == 1
        os.kill(program, signal.SIGTSTP)
        read_until(r"STOPPED")
        assert seen.rfind("<OFF>") > seen.rfind("<ON>"), seen
        assert seen.rfind("<OFF>") < seen.rfind("STOPPED"), "off before the job stopped"
        os.kill(program, signal.SIGCONT)
        read_until(r"STOPPED.*<ON>")
        os.kill(program, signal.SIGTSTP)  # the handler was armed again
        read_until(r"STOPPED.*<ON>.*<OFF>.*STOPPED")
    finally:
        for p in (program, pid):
            if p:
                try:
                    os.kill(p, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        os.waitpid(pid, 0)
        os.close(fd)
