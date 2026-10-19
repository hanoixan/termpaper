"""Lifetimes (l) and job control: Ctrl+Z ends the scope, fg reopens it (spec 1.4, 5)."""
import signal
import sys

import pytest

from fake_terminal import FakeTerminal
from termpaper import Termpaper
from termpaper import client as client_module
from termpaper.blobs import blob_token
from test_client import connect

SIGTSTP = getattr(signal, "SIGTSTP", 20)
SIGCONT = getattr(signal, "SIGCONT", 18)


def test_content_and_canvases_say_l_r_only_when_removed():
    term, tp = connect()
    tp.content(0, "<b>hi</b>", rows=2)
    tp.content(1, "<b>hi</b>", rows=2, lifetime="r")
    tp.canvas(1, "<p>", 8, 8, lifetime="r")
    tp.canvas(2, "<p>", 8, 8, lifetime="f")
    assert term.bodies[-4:] == [
        "c;k=1;i=0;h=2:PGI+aGk8L2I+", "c;k=1;i=1;h=2;l=r:PGI+aGk8L2I+",
        "cv;k=1;v=1;w=8;h=8;l=r:PHA+", "cv;k=1;v=2;w=8;h=8:PHA+",
    ]


@pytest.mark.parametrize("lifetime", ["con", "inf", "", "R"])
def test_any_other_lifetime_is_refused_before_anything_is_sent(lifetime):
    term, tp = connect()
    before = len(term.bodies)
    with pytest.raises(ValueError):
        tp.content(0, "x", rows=1, lifetime=lifetime)
    with pytest.raises(ValueError):
        tp.canvas(1, "x", 8, 8, lifetime=lifetime)
    assert len(term.bodies) == before
    assert "c:0" not in tp._cache and "cv:1" not in tp._cache


def test_a_rebuild_replays_the_lifetime():
    term, tp = connect()
    tp.content(0, "<b>hi</b>", rows=2, lifetime="r")
    term.lapsed = True
    tp._beat()
    tp._service()
    assert term.bodies[-1] == "c;k=2;i=0;h=2;l=r:PGI+aGk8L2I+"


def job_control(monkeypatch, tp):
    """The POSIX handlers, installed on any platform; os.kill stops nothing but is recorded."""
    calls = []

    def set_handler(sig, handler):
        calls.append((sig, handler))
        return signal.SIG_DFL
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(client_module, "_SIGTSTP", SIGTSTP)
    monkeypatch.setattr(client_module, "_SIGCONT", SIGCONT)
    monkeypatch.setattr(client_module.signal, "signal", set_handler)
    stops = []
    monkeypatch.setattr(client_module.os, "kill", lambda pid, sig: stops.append(sig))
    tp._tstp_installed = False  # on POSIX the constructor already installed the real handlers
    tp._install_job_control()
    handlers = dict(calls)
    return handlers[SIGTSTP], handlers[SIGCONT], stops


def test_ctrl_z_ends_the_scope_before_the_job_stops(monkeypatch):
    term, tp = connect()
    tp.content(0, "<b>hi</b>", rows=2)
    tstp, _, stops = job_control(monkeypatch, tp)
    tstp(SIGTSTP, None)
    assert term.bodies[-1] == "sc;k=1;x"
    assert stops == [SIGTSTP]
    assert tp._k is None and term.live is None


def test_fg_reopens_the_scope_and_rebuilds_once_at_the_cursor(monkeypatch):
    term, tp = connect()
    seen = []
    tp.on_rebuild(lambda: seen.append((tp._k, tp.resuming)))
    tp.content(0, "<b>hi</b>", rows=2)
    tstp, cont, _ = job_control(monkeypatch, tp)
    tstp(SIGTSTP, None)
    term._reply("hr;k=1")  # a heartbeat sent under the old id before the stop gets its reply now (review focus 4)
    assert not tp._rebuild_wanted.is_set()
    cont(SIGCONT, None)
    tp._service()
    after = term.bodies[term.bodies.index("sc;k=1;x") + 1:]
    assert after == [f"sc;k={tp._key};h;bc={blob_token()}", "c;k=2;i=0;h=2:PGI+aGk8L2I+"]
    assert seen == [("1", False), ("2", True)]
    assert tp.resuming is False
    term._reply("hr;k=1")
    assert not tp._rebuild_wanted.is_set()


def test_an_output_only_program_ends_and_reopens_its_scope_too(monkeypatch):
    out = FakeTerminal()
    tp = Termpaper(interactive=False, out=out, heartbeat=None)
    tp.content(0, "<b>hi</b>", rows=1)
    key = tp._key
    tstp, cont, _ = job_control(monkeypatch, tp)
    tstp(SIGTSTP, None)
    cont(SIGCONT, None)
    tp._service()
    assert tp._key != key
    assert out.bodies[-3:] == [f"sc;k={key};x", f"sc;k={tp._key}", f"c;k={tp._key};i=0;h=1:PGI+aGk8L2I+"]


def test_on_windows_there_is_no_job_control(monkeypatch):
    calls = []
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(client_module.signal, "signal", lambda *a: calls.append(a))
    term, tp = connect()
    tp._install_job_control()
    assert calls == [] and not tp._tstp_installed
