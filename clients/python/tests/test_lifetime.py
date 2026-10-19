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


def job_control(monkeypatch, tp, at_stop=None):
    """The POSIX handlers, installed on any platform. os.kill runs the SIGTSTP handler as set, or,
    under SIG_DFL, stops nothing but is recorded (and calls at_stop, to see what was sent by then)."""
    installed = {}

    def set_handler(sig, handler):
        previous, installed[sig] = installed.get(sig, signal.SIG_DFL), handler
        return previous

    def kill(pid, sig):
        if installed.get(sig, signal.SIG_DFL) is not signal.SIG_DFL:
            installed[sig](sig, None)
            return
        stops.append(sig)
        if at_stop is not None:
            at_stop()
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(client_module, "_SIGTSTP", SIGTSTP)
    monkeypatch.setattr(client_module, "_SIGCONT", SIGCONT)
    monkeypatch.setattr(client_module.signal, "signal", set_handler)
    stops = []
    monkeypatch.setattr(client_module.os, "kill", kill)
    tp._tstp_installed = False  # on POSIX the constructor already installed the real handlers
    tp._install_job_control()
    return installed[SIGTSTP], installed[SIGCONT], stops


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


@pytest.mark.parametrize("reply", ["in hand at the stop", "during the stop", "not in time"])
def test_a_ctrl_z_while_a_rebuild_waits_for_its_handshake_ends_that_scope(monkeypatch, reply):
    term, tp = connect()
    seen = []
    tp.on_rebuild(lambda: seen.append((tp._k, tp.resuming)))
    tp.content(0, "<b>hi</b>", rows=2)
    at_stop = []
    tstp, cont, stops = job_control(monkeypatch, tp, lambda: at_stop.append(list(term.bodies)))
    opening = []
    await_reply = tp._await

    def stopped_while_waiting(name, event, slot, timeout):
        if name != "sr" or opening:
            return await_reply(name, event, slot, timeout)
        opening.append(tp._key)
        sr = list(slot)  # the fake terminal answers at once
        if reply != "in hand at the stop":
            del slot[:]
        tstp(SIGTSTP, None)  # Ctrl+Z after the rebuild's sc went out, before its reply was read
        if reply == "not in time":
            tp._pending.pop(name, None)
            return None  # stopped for longer than REPLY_TIMEOUT_S
        slot[:] = sr
        return await_reply(name, event, slot, timeout)
    monkeypatch.setattr(tp, "_await", stopped_while_waiting)
    term.lapsed = True
    tp._beat()
    tp._service()  # the rebuild, stopped while it waits
    assert stops == [SIGTSTP]
    sc = f"sc;k={opening[0]};h;bc={blob_token()}"
    if reply == "in hand at the stop":
        assert at_stop[0][-2:] == [sc, "sc;k=2;x"]  # ended by its short id before the job stopped
    else:
        assert at_stop[0][-1] == sc
    assert tp._k is None  # the scope that ended at the stop is not taken up afterwards
    cont(SIGCONT, None)
    tp._service()
    assert tp.available and tp._k == "3" and tp._reader is not None
    ended = ["sc;k=2;x"] if reply == "during the stop" else []  # once its short id is known
    after = term.bodies[len(at_stop[0]):]
    assert after == [*ended, f"sc;k={tp._key};h;bc={blob_token()}", "c;k=3;i=0;h=2:PGI+aGk8L2I+"]
    assert seen == [("1", False), ("3", True)]


def test_a_ctrl_z_while_an_output_only_scope_opens_ends_it_once_it_is_open(monkeypatch):
    out = FakeTerminal()
    tp = Termpaper(interactive=False, out=out, heartbeat=None)
    tp.content(0, "<b>hi</b>", rows=1)
    at_stop = []
    tstp, cont, _ = job_control(monkeypatch, tp, lambda: at_stop.append(list(out.bodies)))
    write = out.write
    fired = []

    def ctrl_z_inside_the_sc(s):
        write(s)
        if "sc;k=" in s and ";x" not in s and not fired:
            fired.append(True)
            tstp(SIGTSTP, None)  # mid-frame: waits for the frame, and for the scope to be taken up
    monkeypatch.setattr(out, "write", ctrl_z_inside_the_sc)
    tp._rebuild()
    reopened = tp._key
    assert at_stop[0][-2:] == [f"sc;k={reopened}", f"sc;k={reopened};x"]
    assert tp._k is None
    cont(SIGCONT, None)
    tp._service()
    assert tp._key != reopened
    assert out.bodies[len(at_stop[0]):] == [f"sc;k={tp._key}", f"c;k={tp._key};i=0;h=1:PGI+aGk8L2I+"]


def test_a_message_built_before_the_stop_is_not_sent_under_the_ended_scope(monkeypatch):
    term, tp = connect()
    tstp, cont, _ = job_control(monkeypatch, tp)
    build = client_module.message_bodies

    def ctrl_z_once_built(cmd, *args, **kwargs):
        bodies = build(cmd, *args, **kwargs)
        if cmd == "c":
            tstp(SIGTSTP, None)  # after the bodies were built under k=1, before they are written
        return bodies
    monkeypatch.setattr(client_module, "message_bodies", ctrl_z_once_built)
    tp.content(0, "<b>hi</b>", rows=2)
    monkeypatch.setattr(client_module, "message_bodies", build)
    assert term.bodies[-1] == "sc;k=1;x"
    assert "\n" not in term.text  # its rows go with the replay, at the cursor
    cont(SIGCONT, None)
    tp._service()
    assert term.bodies[-2:] == [f"sc;k={tp._key};h;bc={blob_token()}", "c;k=2;i=0;h=2:PGI+aGk8L2I+"]
    tp._beat()
    assert not tp._rebuild_wanted.is_set()  # the new scope's hash chain has nothing of k=1


def test_a_blob_stream_cut_by_the_stop_sends_no_more_parts_under_the_ended_scope(monkeypatch):
    term, tp = connect()
    tp.canvas(1, "<p>", 8, 8)
    tstp, cont, _ = job_control(monkeypatch, tp)
    write = term.write
    fired = []

    def ctrl_z_after_the_first_part(s):
        write(s)
        if "bl;k=1" in s and not fired:
            fired.append(True)
            tstp(SIGTSTP, None)
    monkeypatch.setattr(term, "write", ctrl_z_after_the_first_part)
    tp.blob(1, "big", bytes(100_000))
    ended = term.bodies.index("sc;k=1;x")
    assert not any(b.startswith("bl;k=1") for b in term.bodies[ended:])
    cont(SIGCONT, None)
    tp._service()
    assert any(b.startswith("bl;k=2;v=1;n=big") and ":" in b for b in term.bodies[ended:])  # replayed whole, with data
    tp._beat()
    assert not tp._rebuild_wanted.is_set()


def test_the_constructor_installs_job_control_on_posix_and_close_gives_both_handlers_back(monkeypatch):
    def programs_tstp(signum, frame):
        pass

    def programs_cont(signum, frame):
        pass
    installed = {SIGTSTP: programs_tstp, SIGCONT: programs_cont}

    def set_handler(sig, handler):
        previous, installed[sig] = installed.get(sig), handler
        return previous
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(client_module, "_SIGTSTP", SIGTSTP)  # over the conftest fixture
    monkeypatch.setattr(client_module, "_SIGCONT", SIGCONT)
    monkeypatch.setattr(client_module.signal, "signal", set_handler)
    term, tp = connect()
    assert tp._tstp_installed
    assert installed[SIGTSTP] == tp._on_tstp and installed[SIGCONT] is not programs_cont
    tp.close()
    assert installed[SIGTSTP] is programs_tstp and installed[SIGCONT] is programs_cont


def test_a_replay_cut_by_a_ctrl_z_stops_there_and_writes_no_more_rows(monkeypatch):
    term, tp = connect()
    seen = []
    tp.on_rebuild(lambda: seen.append((tp._k, tp.resuming)))
    tp.content(0, "<b>a</b>", rows=2)
    tp.content(1, "<b>b</b>", rows=3)
    text_at_stop = []
    tstp, cont, stops = job_control(monkeypatch, tp, lambda: text_at_stop.append(len(term.text)))
    write = term.write

    def ctrl_z_inside_the_first_replayed_content(s):
        write(s)
        if s.startswith("\x1b]1338;c;k=2;i=0") and not stops:
            tstp(SIGTSTP, None)  # mid-frame: the stop comes once the frame (and its rows) is out
    monkeypatch.setattr(term, "write", ctrl_z_inside_the_first_replayed_content)
    term.lapsed = True
    tp._beat()
    tp._service()  # the rebuild: stopped after the first content, then resumed by the shell
    assert stops == [SIGTSTP]
    assert "\n" not in term.text[text_at_stop[0]:]  # the rest of the replay wrote no rows
    assert seen == [("1", False)]  # and the redraw functions did not run for the ended scope
    cont(SIGCONT, None)
    tp._service()
    assert term.text[text_at_stop[0]:].count("\n") == 5
    assert seen == [("1", False), ("3", True)]


def test_content_drawn_after_fg_before_the_rebuild_writes_its_rows_only_with_the_replay(monkeypatch):
    term, tp = connect()
    tp.content(0, "<b>hi</b>", rows=2)
    tstp, cont, _ = job_control(monkeypatch, tp)
    tstp(SIGTSTP, None)
    sent, text = len(term.bodies), len(term.text)
    tp.content(1, "<b>new</b>", rows=4)  # the program draws as soon as it runs again
    assert len(term.bodies) == sent and "\n" not in term.text[text:]
    cont(SIGCONT, None)
    tp._service()
    assert term.bodies[sent:] == [f"sc;k={tp._key};h;bc={blob_token()}",
                                  "c;k=2;i=0;h=2:PGI+aGk8L2I+", "c;k=2;i=1;h=4:PGI+bmV3PC9iPg=="]
    assert term.text[text:].count("\n") == 6


def test_a_ctrl_z_between_ending_the_old_scope_and_opening_the_new_one_is_a_resume(monkeypatch):
    term, tp = connect()
    seen = []
    tp.on_rebuild(lambda: seen.append((tp._k, tp.resuming)))
    tp.content(0, "<b>hi</b>", rows=2)
    tstp, cont, stops = job_control(monkeypatch, tp)
    make_key = client_module.make_key

    def ctrl_z_then_a_key():
        if not stops:
            tstp(SIGTSTP, None)  # after sc;k=1;x, before the new scope's sc
        return make_key()
    monkeypatch.setattr(client_module, "make_key", ctrl_z_then_a_key)
    term.lapsed = True
    tp._beat()
    tp._service()
    assert stops == [SIGTSTP]
    assert term.bodies[-1] == "sc;k=1;x"  # no scope opened while the job was stopped
    text = len(term.text)
    cont(SIGCONT, None)
    tp._service()
    assert term.bodies[-2:] == [f"sc;k={tp._key};h;bc={blob_token()}", "c;k=2;i=0;h=2:PGI+aGk8L2I+"]
    assert term.text[text:].count("\n") == 2
    assert seen == [("1", False), ("2", True)]


def test_content_drawn_as_the_resume_rebuild_starts_writes_its_rows_only_with_the_replay(monkeypatch):
    term, tp = connect()
    tp.content(0, "<b>hi</b>", rows=2)
    tstp, cont, _ = job_control(monkeypatch, tp)
    tstp(SIGTSTP, None)
    text = len(term.text)
    rebuild = tp._rebuild

    def the_program_draws_first(resuming=False):
        tp.content(1, "<b>new</b>", rows=4)  # between _service taking the resume and the rebuild's first frame
        assert "\n" not in term.text[text:]
        rebuild(resuming)
    monkeypatch.setattr(tp, "_rebuild", the_program_draws_first)
    cont(SIGCONT, None)
    tp._service()
    assert term.bodies[-2:] == ["c;k=2;i=0;h=2:PGI+aGk8L2I+", "c;k=2;i=1;h=4:PGI+bmV3PC9iPg=="]
    assert term.text[text:].count("\n") == 6


def test_content_held_back_while_stopped_gets_its_rows_when_no_scope_opens_after_fg(monkeypatch):
    term, tp = connect()
    tp.content(0, "<b>hi</b>", rows=2)
    tstp, cont, _ = job_control(monkeypatch, tp)
    tstp(SIGTSTP, None)
    text = len(term.text)
    tp.content(1, "<b>new</b>", rows=4)
    assert "\n" not in term.text[text:]
    term.consent = "n"  # the reopened scope is refused: nothing replays
    cont(SIGCONT, None)
    tp._service()
    assert tp._k is None
    assert term.text[text:] == "\n" * 4  # the rows it was owed, as plain line feeds
