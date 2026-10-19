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
SIGCONT = getattr(signal, "SIGCONT", 18)


def posix_signals(monkeypatch):
    """Run the POSIX branch on any platform: record signal.signal and os.kill."""
    calls = []
    installed = {SIGTSTP: PROGRAMS_HANDLER}

    def set_handler(sig, handler):
        calls.append(("signal", sig, handler))
        previous, installed[sig] = installed.get(sig), handler
        return previous
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(client_module, "_SIGTSTP", SIGTSTP)
    monkeypatch.setattr(client_module, "_SIGCONT", SIGCONT)
    monkeypatch.setattr(client_module.signal, "signal", set_handler)
    return calls


def PROGRAMS_HANDLER(signum, frame):
    """The program's own SIGTSTP handler, set before terminal_modes."""


def test_close_gives_the_program_its_own_sigtstp_handler_back(monkeypatch):
    term, tp = connect()
    calls = posix_signals(monkeypatch)
    tp.terminal_modes(ON, OFF)
    tp.terminal_modes(ON, OFF)  # again: the handler to give back is still the program's
    tp.close()
    assert tstp_handler(calls) is PROGRAMS_HANDLER


def test_suspend_turns_the_modes_off_and_resume_turns_them_on_again(monkeypatch):
    term, tp = connect()
    calls = posix_signals(monkeypatch)
    tp.terminal_modes(ON, OFF)
    assert term.text.endswith(ON)
    assert [c[:2] for c in calls] == [("signal", SIGTSTP), ("signal", SIGCONT)]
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


def tstp_handler(calls):
    """SIGTSTP's handler as last set."""
    return [c for c in calls if c[0] == "signal" and c[1] == SIGTSTP][-1][2]


def deliver(monkeypatch, calls, stops, raw):
    """os.kill(self, SIGTSTP): runs the Python handler, or stops the job (recording what was written) under SIG_DFL."""
    def kill(pid, sig):
        assert pid == os.getpid() and sig == SIGTSTP
        handler = tstp_handler(calls)
        if handler is signal.SIG_DFL:
            stops.append("".join(raw))
        else:
            handler(sig, None)
    monkeypatch.setattr(client_module.os, "kill", kill)


def test_a_ctrl_z_inside_a_frame_turns_the_modes_off_after_the_frame(monkeypatch):
    # PEP 475: the handler runs inside the main thread's own write, between the parts of a frame.
    term, tp = connect()
    calls = posix_signals(monkeypatch)
    tp.terminal_modes(ON, OFF)
    raw, stops = [], []
    deliver(monkeypatch, calls, stops, raw)
    write = term.write
    interrupted = []

    def write_in_two(s):
        half = len(s) // 2
        raw.append(s[:half])
        write(s[:half])
        if "hb;" in s and not interrupted:
            interrupted.append(True)
            tstp_handler(calls)(SIGTSTP, None)  # Ctrl+Z, mid-frame
            assert stops == [] and OFF not in "".join(raw), "nothing written or stopped inside the frame"
        raw.append(s[half:])
        write(s[half:])
    monkeypatch.setattr(term, "write", write_in_two)
    tp._beat()
    assert interrupted
    assert len(stops) == 1
    frame = "\x1b]1338;hb;k=1\x07"
    end = "\x1b]1338;sc;k=1;x\x07"
    assert stops[0].endswith(frame + end + OFF), repr(stops[0])  # the scope ends right after the frame, then the modes go off
    assert "hb;k=1" in term.bodies


def test_a_ctrl_z_while_another_thread_writes_waits_for_its_frame(monkeypatch):
    import threading

    term, tp = connect()
    calls = posix_signals(monkeypatch)
    tp.terminal_modes(ON, OFF)
    raw, stops = [], []
    deliver(monkeypatch, calls, stops, raw)
    write = term.write
    mid_frame, finish = threading.Event(), threading.Event()

    def slow_write(s):
        if "hb;" in s and threading.current_thread() is not threading.main_thread():
            raw.append(s[:3])
            write(s[:3])
            mid_frame.set()
            finish.wait(5)
            s = s[3:]
        raw.append(s)
        write(s)
    monkeypatch.setattr(term, "write", slow_write)
    writer = threading.Thread(target=tp._beat)
    writer.start()
    assert mid_frame.wait(5)
    tstp_handler(calls)(SIGTSTP, None)  # Ctrl+Z on the main thread while the heartbeat thread is mid-frame
    assert stops == [] and OFF not in "".join(raw)
    finish.set()
    writer.join(5)
    assert len(stops) == 1  # the writer stops the job once its frame is out
    assert stops[0].endswith("\x1b]1338;hb;k=1\x07" + "\x1b]1338;sc;k=1;x\x07" + OFF), repr(stops[0])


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
