import base64
import io
import json
import os
import queue
import re
import secrets
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from fake_terminal import FakeTerminal
from termpaper import Termpaper
from termpaper.blobs import blob_token
from termpaper.wire import PART_BUDGET


def connect(consent="y"):
    term = FakeTerminal(consent)
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(out=term, stdin=io.StringIO(""), heartbeat=None)
    return term, tp


def test_output_only_writes_scope_content_and_rows():
    out = io.StringIO()
    tp = Termpaper(interactive=False, out=out)
    tp.content(0, "<b>hi</b>", cb=1)
    key = tp._key
    assert out.getvalue() == (
        f"\x1b]1533;sc;k={key}\x07"
        f"\x1b]1533;c;k={key};i=0;cb=1:PGI+aGk8L2I+\x07\n\n"
    )
    assert tp._reader is None


def test_handshake_and_matching_hash_cause_no_rebuild():
    term, tp = connect()
    assert tp.available and tp._k == "1"
    tp.content(0, "<b>hi</b>", cb=1)
    tp._beat()
    tp._beat()  # idle: the same hash again is fine
    assert not tp._rebuild_wanted.is_set()
    assert len(tp._sent) == 1  # the match stays as the oldest entry (RFC 6.5)


def test_a_second_hr_with_the_same_f_and_nothing_sent_between_does_not_rebuild():
    term, tp = connect()
    tp.content(0, "<b>hi</b>", cb=1)
    tp._beat()
    f = tp._sent[0]
    tp._frame(f"hr;k=1;y;f={f};cs=y")  # the same answer again, as the RFC's old rule would have rebuilt on
    assert not tp._rebuild_wanted.is_set()
    assert tp._sent == [f]


def test_a_heartbeat_unanswered_for_the_timeout_rebuilds(monkeypatch):
    import termpaper.client as client
    term, tp = connect()
    clock = [100.0]
    monkeypatch.setattr(client, "_now", lambda: clock[0])
    term.silent = True  # the terminal stops answering hb
    tp._beat()
    clock[0] += client.HR_TIMEOUT_S - 1
    tp._beat()
    assert not tp._rebuild_wanted.is_set()
    clock[0] += 1
    tp._beat()
    assert tp._rebuild_wanted.is_set()


def test_the_hash_list_keeps_at_most_max_sent(monkeypatch):
    import termpaper.client as client
    monkeypatch.setattr(client, "MAX_SENT", 3)
    term, tp = connect()
    for i in range(5):
        tp.content(i, "x", cb=0)
    assert len(tp._sent) == 3


def test_metadata_reports_the_version_and_features():
    term, tp = connect()
    values = tp.metadata("cs")
    assert values["v"] == 1 and values["f"] == ["lf", "cv", "bl", "ip", "er"] and values["cs"] == "y"


def test_error_replies_are_asked_for_with_on_error_and_reported():
    term = FakeTerminal("y")
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    errors = []
    tp.__init__(out=term, stdin=io.StringIO(""), heartbeat=None, on_error=errors.append)
    assert term.bodies[0] == f"sc;k={tp._key};h;bc={blob_token()};q=1"
    tp._frame("er;k=1;c=x;i=9;e=ENOENT")
    tp._frame("er;k=OTHER;c=x;e=EINVAL")  # another scope's: not ours
    assert errors == [{"c": "x", "i": "9", "e": "ENOENT"}]


def test_without_on_error_no_error_replies_are_asked_for():
    term, tp = connect()
    assert term.bodies[0] == f"sc;k={tp._key};h;bc={blob_token()}"


def test_lapse_rebuilds_with_a_new_key_and_replays():
    term, tp = connect()
    drawn = []
    tp.on_rebuild(lambda: drawn.append(tp._k))
    tp.content(0, "<b>hi</b>", cb=1, lifetime="r")
    old_key = tp._key
    term.lapsed = True
    tp._beat()
    tp._service()
    assert tp._key != old_key
    assert term.bodies[-3:] == ["sc;k=1;x", f"sc;k={tp._key};h;bc={blob_token()}", "c;k=2;i=0;cb=1;l=r:PGI+aGk8L2I+"]
    assert drawn == ["1", "2"]


def test_the_client_uses_whatever_short_ids_the_terminal_draws():
    # Termpaper's short ids are random (RFC 6.3): nothing may assume 1, 2, 3.
    term = FakeTerminal("y", shorts=["Xk2Q9", "Xk2Q9", "b7RwM"])
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(out=term, stdin=io.StringIO(""), heartbeat=None)
    tp.content(0, "<b>hi</b>", cb=1)
    assert tp._k == "Xk2Q9" and term.bodies[-1] == "c;k=Xk2Q9;i=0;cb=1:PGI+aGk8L2I+"
    term.lapsed = True
    tp._beat()
    tp._service()
    assert tp._k == "b7RwM"  # the repeated draw was skipped: never issued twice
    assert term.bodies[-3:] == ["sc;k=Xk2Q9;x", f"sc;k={tp._key};h;bc={blob_token()}", "c;k=b7RwM;i=0;cb=1:PGI+aGk8L2I+"]
    tp._beat()
    assert not tp._rebuild_wanted.is_set()


def test_a_late_lapsed_reply_for_an_old_short_id_does_not_rebuild_again():
    term = FakeTerminal("y", shorts=["Xk2Q9", "b7RwM"])
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(out=term, stdin=io.StringIO(""), heartbeat=None)
    term.lapsed = True
    tp._beat()
    tp._service()
    assert tp._k == "b7RwM"
    tp._frame("hr;k=Xk2Q9")  # what the terminal answers an hb for the ended scope (RFC 6.5)
    assert not tp._rebuild_wanted.is_set()


def test_a_rebuild_draws_again_when_the_random_bits_give_the_old_key_back(monkeypatch):
    # With 22 bits of PID only 10 are random: one rebuild in 1024 would get its old key back (design 6).
    keys = iter(["AbCdEf", "AbCdEf", "AbCdEf", "XyZ123"])
    monkeypatch.setattr("termpaper.client.make_key", lambda: next(keys))
    term, tp = connect()
    assert tp._key == "AbCdEf"
    term.lapsed = True
    tp._beat()
    tp._service()
    assert tp._key == "XyZ123"
    assert "sc;k=XyZ123;h;bc=" + blob_token() in term.bodies


def test_lost_message_is_detected_by_the_hash():
    term, tp = connect()
    tp.content(0, "<b>hi</b>", cb=1)
    term.hash = 0  # the terminal never saw what the client sent
    tp._beat()
    assert tp._rebuild_wanted.is_set()


def test_consent_turning_on_rebuilds():
    term, tp = connect("p")
    assert tp.available
    term.consent = "y"
    tp._beat()
    assert tp._rebuild_wanted.is_set()


def test_refused_scope_is_unavailable_and_sends_nothing():
    term, tp = connect("n")
    assert not tp.available
    tp.content(0, "x", cb=0)
    assert term.bodies == [f"sc;k={tp._key};h;bc={blob_token()}"]


def test_events_are_dispatched_by_item_and_name():
    term, tp = connect()
    got = []
    tp.on("click", lambda d: got.append(("any", d)))
    tp.on("click", lambda d: got.append(("zero", d)), item=0)
    tp.on("closed", lambda d: got.append(("closed", d)), item=0)
    payload = base64.b64encode(json.dumps({"name": "click", "data": 5}).encode()).decode()
    tp._frame(f"x;k=1;i=0:{payload}")
    tp._frame(f"x;k=1;i=1:{payload}")
    tp._frame(f"x;k=9;i=0:{payload}")
    tp._frame("e;k=1;i=0")
    assert got == [("zero", 5), ("any", 5), ("any", 5), ("closed", None)]


def test_an_x_in_parts_is_assembled_before_it_is_dispatched():
    term, tp = connect()
    got = []
    tp.on("big", got.append, item=0)
    payload = base64.b64encode(json.dumps({"name": "big", "data": "y" * 100}).encode()).decode()
    tp._frame(f"x;k=1;i=0;p:{payload[:40]}")
    tp._frame(f"x;k=1;i=0;q;p:{payload[40:80]}")
    assert got == []
    tp._frame(f"x;k=1;i=0;q:{payload[80:]}")
    assert got == ["y" * 100]
    # A continuation with nothing to continue, and a new first part cutting one short, give nothing.
    tp._frame(f"x;k=1;i=0;q:{payload[80:]}")
    tp._frame(f"x;k=1;i=0;p:{payload[:40]}")
    tp._frame(f"x;k=1;i=0;p:{payload[:40]}")
    tp._frame(f"x;k=1;i=0;q:{payload[40:]}")
    assert got == ["y" * 100, "y" * 100]


def test_metadata_and_subscriptions():
    term, tp = connect()
    assert tp.metadata("r", "cw", "dpr") == {"v": 1, "f": ["lf", "cv", "bl", "ip", "er"], "r": 24, "c": 80, "cw": 8.4, "ch": 17.0, "dpr": 1.25}
    seen = []
    handle = tp.subscribe(seen.append, "r")
    assert seen == [{"r": 24}]
    tp.unsubscribe(handle)
    assert f"ms:{handle}" not in tp._cache


def test_replacing_content_keeps_one_cache_entry():
    term, tp = connect()
    tp.content(0, "a", cb=0)
    tp.content(0, "b", cb=0)
    assert list(tp._cache) == ["c:0"]


def test_large_content_is_split_with_routing_keys_on_later_parts():
    term, tp = connect()
    html = secrets.token_hex(PART_BUDGET)  # does not compress below one part
    tp.content(3, html, cb=0)
    parts = [b for b in term.bodies if b.startswith("c;")]
    assert len(parts) >= 2
    assert parts[0].startswith("c;k=1;i=3;cb=0;z;p:")
    for later in parts[1:-1]:
        assert later.startswith("c;k=1;i=3;q;p:")
    assert parts[-1].startswith("c;k=1;i=3;q:")


def test_status_reports_scope_and_hash_progress():
    term, tp = connect()
    tp.content(0, "a", cb=0)
    assert tp.status() == {"key": tp._key, "short": "1", "confirmed": None, "unconfirmed": 2, "blobs": {"data": 0, "refs": 0}}
    tp._beat()
    assert tp.status()["unconfirmed"] == 0
    assert tp.status()["confirmed"] == tp._confirmed


def test_sigcont_handler_only_flags_the_heartbeat_thread():
    term, tp = connect()
    sent = len(term.bodies)
    tp._on_cont()
    assert len(term.bodies) == sent  # nothing written from inside the signal handler
    assert tp._resumed.is_set()
    tp._service()  # the heartbeat thread's turn
    assert term.bodies[-1] == "hb;k=1"
    assert not tp._resumed.is_set()


def test_a_refused_handshake_gives_the_terminal_back():
    term, tp = connect(consent="n")
    assert not tp.available
    assert tp._reader is None  # raw mode restored, no thread reading the keyboard


def test_a_sigcont_that_lands_in_a_timed_out_wait_is_still_serviced():
    # Observed interleaving: the heartbeat wait times out, SIGCONT's handler runs
    # before the thread clears the wake event, and the shell has left the tty
    # cooked. In cooked mode the terminal's hr sits in the line buffer, so the
    # client hears nothing back until it restores raw mode.
    term, tp = connect()
    tp.content(0, "<b>hi</b>", cb=1)
    old_key = tp._key

    class Reader:
        raw = True
        reapplied = 0

        def raw_mode_lost(self):
            return not self.raw

        def reapply_raw_mode(self):
            self.raw = True
            self.reapplied += 1

        def stop(self):
            pass

    reader = Reader()
    tp._reader = reader
    cooked_hb = []
    handle = term._handle

    def handle_unless_cooked(body):
        if body.startswith("hb;") and not reader.raw:
            cooked_hb.append(body)
            return  # the reply would be stuck in the line buffer
        handle(body)
    term._handle = handle_unless_cooked

    class LateCont(threading.Event):
        first = True

        def wait(self, timeout=None):
            if self.first:
                self.first = False
                term.lapsed = True  # the scope lapsed while the job was stopped
                reader.raw = False  # and the shell put the tty back in cooked mode
                tp._on_cont()  # SIGCONT arrives after the wait timed out
                return False
            return super().wait(timeout)

    tp._wake = LateCont()
    sent = len(term.bodies)
    threading.Thread(target=tp._heartbeat_loop, args=(0.02,), daemon=True).start()
    deadline = time.monotonic() + 0.5
    while time.monotonic() < deadline and tp._key == old_key:
        time.sleep(0.01)
    tp.close()
    assert cooked_hb == []  # raw mode came back before any hb
    assert reader.reapplied >= 1
    assert not tp._resumed.is_set()
    assert tp._key != old_key
    assert f"sc;k={tp._key};h;bc={blob_token()}" in term.bodies[sent:]


class _OrderReader:
    """A reader stub that records the order of raw-mode calls and stop()."""

    def __init__(self, on_lost=None):
        self.calls = []
        self.stopped = None
        self.on_lost = on_lost

    def raw_mode_lost(self):
        self.calls.append("lost")
        if self.on_lost:
            self.on_lost()
        return True

    def reapply_raw_mode(self):
        self.calls.append("reapply")

    def stop(self):
        self.calls.append("stop")
        if self.stopped is not None:
            self.stopped.set()


def _close_on_another_thread(tp, reader):
    """Run close() on another thread; give it until stop() or a short timeout."""
    reader.stopped = threading.Event()
    threading.Thread(target=tp.close, daemon=True).start()
    reader.stopped.wait(0.5)


def _assert_no_reapply_after_stop(reader):
    assert "stop" in reader.calls
    assert "reapply" not in reader.calls[reader.calls.index("stop"):]


def test_a_heartbeat_never_reapplies_raw_mode_after_close_restored_the_tty():
    term, tp = connect()
    reader = _OrderReader(on_lost=lambda: _close_on_another_thread(tp, reader))
    tp._reader = reader
    tp._beat()
    deadline = time.monotonic() + 2
    while "stop" not in reader.calls and time.monotonic() < deadline:
        time.sleep(0.01)
    _assert_no_reapply_after_stop(reader)


def test_a_resume_never_reapplies_raw_mode_after_close_restored_the_tty():
    term, tp = connect()
    reader = _OrderReader()
    tp._reader = reader

    class CloseOnClear(threading.Event):
        def clear(self):
            super().clear()
            _close_on_another_thread(tp, reader)  # close() lands just after the resume is taken

    tp._resumed = CloseOnClear()
    tp._resumed.set()
    tp._service()
    _assert_no_reapply_after_stop(reader)


def _wait_in_thread(tp, timeout=2.0):
    result = []
    thread = threading.Thread(target=lambda: result.append(tp.wait_for_consent(timeout)), daemon=True)
    thread.start()
    return thread, result


def test_consent_is_public_and_read_only():
    term, tp = connect("p")
    assert tp.consent == "p"
    with pytest.raises(AttributeError):
        tp.consent = "y"


def test_a_refused_handshake_reports_consent_n():
    term, tp = connect("n")
    assert tp.consent == "n"


def test_wait_for_consent_returns_y_once_the_reopened_scope_is_up():
    term, tp = connect("p")
    tp.canvas(1, "<p>page</p>", 8, 8)
    thread, result = _wait_in_thread(tp)
    term.consent = "y"
    tp._beat()
    # consent is y, but the scope has not been reopened yet: still waiting
    thread.join(0.2)
    assert thread.is_alive() and result == []
    tp._service()  # the heartbeat thread's turn: rebuild under the new consent
    thread.join(2)
    assert result == ["y"]
    assert tp._k == "2"
    tp.canvas(2, "<p>next</p>", 8, 8)
    assert term.bodies[-1].startswith("cv;k=2;v=2;")


def test_wait_for_consent_returns_n_on_denial_and_nothing_is_drawn():
    term, tp = connect("p")
    thread, result = _wait_in_thread(tp)
    sent = len(term.bodies)
    term.consent = "n"
    tp._beat()
    thread.join(2)
    assert result == ["n"]
    assert not any(b.startswith(("cv;", "td;", "dr;", "d;")) for b in term.bodies[sent:])


def test_wait_for_consent_times_out_with_the_current_value():
    term, tp = connect("p")
    assert tp.wait_for_consent(0.05) == "p"


def test_wait_for_consent_returns_at_once_when_already_decided():
    term, tp = connect("y")
    assert tp.wait_for_consent(0) == "y"


def test_wait_for_consent_without_a_timeout_still_ends_on_ctrl_break():
    # On Windows an untimed Condition.wait is not interrupted by a console
    # control event: a script waiting at the consent bar ignored Ctrl+C.
    if sys.platform != "win32":
        pytest.skip("Windows console control events")
    here = Path(__file__).resolve().parent
    child = """
import io, signal, sys
# What Ctrl+C does to a script: Python raises KeyboardInterrupt in the main
# thread (Ctrl+Break stands in for it: Ctrl+C cannot target one process group).
signal.signal(signal.SIGBREAK, signal.default_int_handler)
from fake_terminal import FakeTerminal
from termpaper import Termpaper
term = FakeTerminal("p")
tp = Termpaper.__new__(Termpaper)
term.client = tp
tp.__init__(out=term, stdin=io.StringIO(""), heartbeat=None)
print("waiting", flush=True)
try:
    tp.wait_for_consent()
except KeyboardInterrupt:
    sys.exit(130)
"""
    env = dict(os.environ, PYTHONPATH=os.pathsep.join([str(here.parent / "src"), str(here)]))
    p = subprocess.Popen([sys.executable, "-c", child], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                         env=env, creationflags=subprocess.CREATE_NEW_PROCESS_GROUP)
    try:
        assert p.stdout.readline().strip() == b"waiting"
        time.sleep(0.2)
        p.send_signal(signal.CTRL_BREAK_EVENT)
        try:
            p.wait(timeout=3)
        except subprocess.TimeoutExpired:
            pytest.fail("still blocked in wait_for_consent 3 s after Ctrl+Break")
        assert p.returncode == 130  # interrupted, as Ctrl+C would
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
        p.stdout.close()
        p.stderr.close()


def test_wait_for_consent_holds_y_until_a_lapsed_scope_is_reopened_and_redrawn():
    # Consent turns y while the scope has lapsed: the hr carries no cs, and the
    # rebuild's sr is what reports y. The waiter must not wake on that sr, before
    # the new short id is set and the program has redrawn.
    term, tp = connect("p")
    redrawn = []
    tp.on_rebuild(lambda: redrawn.append(tp._k))
    seen = []
    done = threading.Event()

    def waiter():
        result = tp.wait_for_consent(3)
        seen.append((result, tp._k, list(redrawn)))
        done.set()
    threading.Thread(target=waiter, daemon=True).start()
    set_consent = tp._set_consent

    def slow_set_consent(cs, reopening=None):
        set_consent(cs, reopening)
        if cs == "y" and tp._k is None:
            done.wait(0.3)  # the sr's y: give an early wake-up time to show
    tp._set_consent = slow_set_consent
    term.lapsed = True
    term.consent = "y"
    tp._beat()
    tp._service()
    assert done.wait(3)
    assert seen == [("y", "2", ["1", "2"])]


def test_wait_for_consent_does_not_report_y_when_the_scope_cannot_be_reopened(monkeypatch):
    import termpaper.client

    monkeypatch.setattr(termpaper.client, "REPLY_TIMEOUT_S", 0.1)
    term, tp = connect("p")
    result = []
    waiter = threading.Thread(target=lambda: result.append(tp.wait_for_consent(3)), daemon=True)
    waiter.start()
    handle = term._handle
    term._handle = lambda body: None if body.startswith("sc;") else handle(body)  # stops answering
    term.consent = "y"
    tp._beat()
    tp._service()
    waiter.join(3)
    assert result == ["p"]  # content still cannot show
    assert not tp.available


def test_a_rebuild_decides_whether_waiters_may_wake_under_the_consent_lock():
    term, tp = connect("p")
    owned = []

    class Watched(threading.Event):
        def is_set(self):
            owned.append(tp._consent_changed._is_owned())
            return super().is_set()

    tp._rebuild_wanted = Watched()
    tp._rebuild()
    assert owned and all(owned)


class Typing:
    """A stdin whose read(1) blocks until the test types a character ("" ends it)."""

    def __init__(self):
        self.chars = queue.Queue()

    def read(self, n=1):
        return self.chars.get()


def test_on_input_reads_keys_without_a_scope():
    keys = Typing()
    term = FakeTerminal("n")
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(out=term, stdin=keys, heartbeat=None)
    assert not tp.available and tp._reader is None  # refused: the reader stopped (its thread still waits)
    got, done = [], threading.Event()

    def typed(ch):
        got.append(ch)
        if len(got) == 2:
            done.set()
    tp.on_input(typed)
    assert tp._reader is not None
    keys.chars.put("a")
    keys.chars.put("b")
    assert done.wait(2)
    assert got == ["a", "b"]
    tp.close()
    keys.chars.put("")


def test_keys_read_before_on_input_reach_it_once_set():
    # As C, where they wait in stdin: a key typed just after the program shows its page and before it
    # sets on_input (the examples' order) is kept for the handler, not dropped (a parity run's quit key
    # was lost so, and the program never quit).
    keys = Typing()
    term = FakeTerminal("y")
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(out=term, stdin=keys, heartbeat=None)
    assert tp.available and tp._reader is not None
    keys.chars.put("q")
    deadline = time.monotonic() + 2
    while not keys.chars.empty() and time.monotonic() < deadline:
        time.sleep(0.01)
    time.sleep(0.2)  # the reader has handed "q" on, to no handler yet
    got, done = [], threading.Event()

    def typed(ch):
        got.append(ch)
        if len(got) == 2:
            done.set()
    tp.on_input(typed)
    keys.chars.put("x")
    assert done.wait(2)
    assert got == ["q", "x"]
    tp.close()
    keys.chars.put("")


def test_a_failed_rebuild_keeps_reading_keys():
    term, tp = connect()
    tp.on_input(lambda ch: None)
    term.consent = "n"
    tp._rebuild()
    assert not tp.available and tp._reader is not None
    tp.close()


def test_on_input_starts_the_reader_under_the_lock_close_takes():
    # close() stops the reader under _lock: on_input must check _closed and start it under _lock too,
    # or a close() between the two leaves a raw reader running.
    keys = Typing()
    term = FakeTerminal("n")
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(out=term, stdin=keys, heartbeat=None)
    with tp._lock:
        setter = threading.Thread(target=tp.on_input, args=(lambda ch: None,))
        setter.start()
        setter.join(0.2)
        assert tp._reader is None  # waiting for the lock
    setter.join(2)
    assert tp._reader is not None
    tp.close()
    keys.chars.put("")


def test_on_input_none_without_a_scope_stops_the_reader_and_on_input_starts_it_again():
    # As C's termpaper_on_input(tp, NULL): with no scope, None gives the terminal back.
    keys = Typing()
    term = FakeTerminal("n")
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(out=term, stdin=keys, heartbeat=None)
    tp.on_input(lambda ch: None)
    reader = tp._reader
    tp.on_input(None)
    assert tp._reader is None and tp._idle_reader is reader and reader._stop.is_set()
    got, done = [], threading.Event()

    def typed(ch):
        got.append(ch)
        done.set()
    tp.on_input(typed)
    assert tp._reader is reader and not reader._stop.is_set()
    keys.chars.put("a")
    assert done.wait(2) and got == ["a"]
    tp.close()
    keys.chars.put("")


@pytest.mark.parametrize("reading_keys", [False, True], ids=["parked_again", "keys_kept"])
def test_metadata_without_a_scope_parks_the_reader_again_unless_keys_are_read(reading_keys):
    # metadata() starts the reader for its reply; with no scope and no on_input, the terminal goes back.
    keys = Typing()
    term = FakeTerminal("n")
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(out=term, stdin=keys, heartbeat=None)
    tp.on_input(lambda ch: None)
    reader = tp._reader
    if not reading_keys:
        tp.on_input(None)
    tp.metadata("r", timeout=0.2)
    if reading_keys:
        assert tp._reader is reader and not reader._stop.is_set()
    else:
        assert tp._reader is None and tp._idle_reader is reader and reader._stop.is_set()
    tp.close()
    keys.chars.put("")


def test_metadata_in_an_output_only_scope_gives_the_terminal_back():
    term = FakeTerminal("y")
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(False, out=term, stdin=Typing(), heartbeat=None)
    assert tp.metadata("r", timeout=0.2) is not None
    assert tp._reader is None and tp._idle_reader is not None and tp._idle_reader._stop.is_set()
    tp.close()
    tp._idle_reader._stdin.chars.put("")


def test_on_input_none_in_a_scope_keeps_the_reader():
    term, tp = connect()
    tp.on_input(lambda ch: None)
    reader = tp._reader
    tp.on_input(None)
    assert tp._reader is reader and not reader._stop.is_set()
    tp.close()


def test_on_input_none_without_a_scope_gives_the_console_its_mode_back(monkeypatch):
    # Windows: a console whose mode a fake kernel32 keeps; stdin is the terminal (no test stream).
    from test_stdin_reader import FakeKernel32
    from termpaper.stdin_reader import StdinReader

    original = 0x1F7 & ~0x200
    kernel32 = FakeKernel32(original)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr("ctypes.windll", type("WinDLL", (), {"kernel32": kernel32})(), raising=False)
    chars = queue.Queue()
    monkeypatch.setattr(StdinReader, "_read_char", lambda self: chars.get())
    term = FakeTerminal("n")
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(out=term, heartbeat=None)
    assert kernel32.mode == original  # refused: given back
    tp.on_input(lambda ch: None)
    assert kernel32.mode & 0x6 == 0, "raw while keys are read"
    tp.on_input(None)
    assert kernel32.mode == original, "on_input(None) left the console raw"
    got, done = [], threading.Event()

    def typed(ch):
        got.append(ch)
        done.set()
    tp.on_input(typed)
    assert kernel32.mode & 0x6 == 0, "on_input again left the console cooked"
    chars.put("a")
    assert done.wait(2) and got == ["a"]
    tp.close()
    assert kernel32.mode == original
    chars.put("")


EXIT_SIGNALS = ("SIGTERM", "SIGHUP", "SIGQUIT")


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")
def test_the_exit_signal_handlers_are_given_back_at_close_except_ones_set_since():
    sigs = [getattr(signal, name) for name in EXIT_SIGNALS]
    saved = {sig: signal.getsignal(sig) for sig in sigs}
    try:
        def program(*_):
            pass

        def later(*_):
            pass
        signal.signal(signal.SIGHUP, program)
        signal.signal(signal.SIGQUIT, signal.SIG_IGN)  # nohup-style: left ignored
        term, tp = connect()
        tp._take_exit_signals()
        assert signal.getsignal(signal.SIGTERM) == tp._on_exit_signal
        assert signal.getsignal(signal.SIGHUP) == tp._on_exit_signal
        assert signal.getsignal(signal.SIGQUIT) is signal.SIG_IGN
        signal.signal(signal.SIGTERM, later)  # the program's own, set after open: kept
        tp.close()
        assert signal.getsignal(signal.SIGTERM) is later
        assert signal.getsignal(signal.SIGHUP) is program
        assert signal.getsignal(signal.SIGQUIT) is signal.SIG_IGN
    finally:
        for sig, handler in saved.items():
            signal.signal(sig, handler if handler is not None else signal.SIG_DFL)


RAW_WITHOUT_A_SCOPE = r"""
import atexit, os, signal, sys, termios, threading
sys.path.insert(0, sys.argv[1])

def mode():
    lflag = termios.tcgetattr(0)[3]
    return "COOKED" if lflag & termios.ICANON and lflag & termios.ECHO else "RAW"
if sys.argv[2] != "-":  # the program's own handler for that signal, set before the client opens
    def program(signum, frame):
        # os.write, not print: a signal handler that prints can land inside another print to stdout
        # (RuntimeError: reentrant call inside BufferedWriter; this test failed so on the Mac).
        os.write(1, ("PROGRAM HANDLER " + mode() + "\n").encode())
    signal.signal(getattr(signal, sys.argv[2]), program)
atexit.register(lambda: print("AT EXIT", mode(), flush=True))  # registered first: runs after the client's
from termpaper import Termpaper
tp = Termpaper(heartbeat=None)  # nothing answers the handshake: no scope
quit = threading.Event()
tp.on_input(lambda ch: quit.set() if ch == "q" else print("KEY", mode(), flush=True))
print("READY", tp.available, mode(), os.ttyname(0), flush=True)
while not quit.wait(0.05):
    pass
"""


class RawChild:
    """RAW_WITHOUT_A_SCOPE on a pty: its output, and its terminal's mode as seen from outside."""

    def __init__(self, handler="-", script=RAW_WITHOUT_A_SCOPE):
        import pty

        src = str(Path(__file__).resolve().parents[1] / "src")
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            try:
                # The signals at their defaults, as a terminal's shell starts a program: a run under
                # nohup or started with & ignores SIGHUP, SIGINT and SIGQUIT, and the client rightly
                # leaves an ignored signal ignored, so the tests that send them would wait forever.
                for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGQUIT, signal.SIGTERM):
                    signal.signal(sig, signal.SIG_DFL)
                os.execv(sys.executable, [sys.executable, "-c", script, src, handler])
            finally:
                os._exit(127)
        self.seen = ""
        self.slave = None

    def read_until(self, pattern, timeout=10.0):
        import select

        deadline = time.monotonic() + timeout
        while not re.search(pattern, self.seen):
            left = deadline - time.monotonic()
            assert left > 0, f"no {pattern!r} in {self.seen!r}"
            if select.select([self.fd], [], [], left)[0]:
                try:
                    data = os.read(self.fd, 4096)
                except OSError:
                    data = b""
                if not data:
                    break
                self.seen += data.decode("latin-1")
        return re.search(pattern, self.seen)

    def ready(self):
        match = self.read_until(r"READY False RAW (\S+)")
        assert match, self.seen
        self.slave = os.open(match.group(1), os.O_RDWR | os.O_NOCTTY)  # kept open: its mode outlives the child

    def mode(self):
        import termios

        try:
            lflag = termios.tcgetattr(self.slave)[3]
        except termios.error:
            # macOS revokes the terminal from every descriptor when its session leader (the child)
            # exits; there the master side still reads the terminal's mode (on Linux it has its own).
            lflag = termios.tcgetattr(self.fd)[3]
        return "COOKED" if lflag & termios.ICANON and lflag & termios.ECHO else "RAW"

    def wait(self):
        _, status = os.waitpid(self.pid, 0)
        self.pid = 0
        return status

    def close(self):
        if self.pid:
            try:
                os.kill(self.pid, 9)
            except ProcessLookupError:
                pass
            os.waitpid(self.pid, 0)
        for fd in (self.fd, self.slave):
            if fd is not None:
                os.close(fd)


@pytest.mark.skipif(sys.platform == "win32", reason="a pty")
@pytest.mark.parametrize("key", ["\x03", "q"], ids=["ctrl_c", "exit_without_close"])
def test_raw_mode_without_a_scope_is_given_back_on_ctrl_c_and_on_an_exit_without_close(key):
    child = RawChild()
    try:
        child.ready()
        os.write(child.fd, key.encode())
        assert child.read_until(r"AT EXIT (\w+)").group(1) == "COOKED", child.seen
        status = child.wait()
        # Ctrl+C: an uncaught KeyboardInterrupt ends Python by SIGINT, after its atexit functions.
        assert os.WIFEXITED(status) or os.WTERMSIG(status) == signal.SIGINT, status
        assert child.mode() == "COOKED"
    finally:
        child.close()


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")
@pytest.mark.parametrize("name", ["SIGTERM", "SIGHUP"])
def test_raw_mode_without_a_scope_is_given_back_on_a_kill_or_a_hangup(name):
    # These signals end Python without running atexit (a kill %1): the client's handler gives the
    # terminal back first, then the default action ends the program with the signal's status.
    sig = getattr(signal, name)
    child = RawChild()
    try:
        child.ready()
        assert child.mode() == "RAW"
        os.kill(child.pid, sig)
        status = child.wait()
        assert os.WIFSIGNALED(status) and os.WTERMSIG(status) == sig, status
        assert child.mode() == "COOKED"
    finally:
        child.close()


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")
def test_a_program_handler_set_before_open_still_runs_with_the_terminal_given_back():
    child = RawChild("SIGTERM")
    try:
        child.ready()
        os.kill(child.pid, signal.SIGTERM)
        handled = child.read_until(r"PROGRAM HANDLER (\w+)")
        assert handled and handled.group(1) == "COOKED", child.seen
        # The handler returned: the program goes on, raw again. The key waits for the raw mode: typed
        # while the terminal is still cooked, the line discipline holds it for a newline (1 run in 25 on
        # the Mac).
        deadline = time.monotonic() + 5
        while child.mode() != "RAW" and time.monotonic() < deadline:
            time.sleep(0.02)
        os.write(child.fd, b"m")
        assert child.read_until(r"KEY (\w+)").group(1) == "RAW", child.seen
        os.write(child.fd, b"q")
        assert child.read_until(r"AT EXIT (\w+)").group(1) == "COOKED", child.seen
        status = child.wait()
        assert os.WIFEXITED(status) and os.WEXITSTATUS(status) == 0, status
    finally:
        child.close()


MENU_THEN_LINE = r"""
import sys, termios, threading
sys.path.insert(0, sys.argv[1])

def mode():
    lflag = termios.tcgetattr(0)[3]
    return "COOKED" if lflag & termios.ICANON and lflag & termios.ECHO else "RAW"
from termpaper import Termpaper
tp = Termpaper(heartbeat=None)  # nothing answers the handshake: no scope
menu = threading.Event()
tp.on_input(lambda ch: menu.set())
print("READY", tp.available, mode(), __import__("os").ttyname(0), flush=True)
menu.wait()
tp.on_input(None)
print("STOPPED", mode(), flush=True)
print("LINE", repr(sys.stdin.readline()), flush=True)
again = threading.Event()
tp.on_input(lambda ch: again.set())
print("AGAIN", mode(), flush=True)
again.wait()
print("KEYS AGAIN", flush=True)
tp.close()
"""


@pytest.mark.skipif(sys.platform == "win32", reason="a pty")
def test_on_input_none_without_a_scope_gives_the_terminal_back_for_a_line():
    child = RawChild(script=MENU_THEN_LINE)
    try:
        child.ready()
        os.write(child.fd, b"m")  # a menu key
        assert child.read_until(r"STOPPED (\w+)").group(1) == "COOKED", child.seen
        assert child.mode() == "COOKED"
        # The stopped reader takes nothing more: the whole line reaches the program.
        os.write(child.fd, b"xhello\n")
        assert child.read_until(r"LINE '(\w*)\\n'").group(1) == "xhello", child.seen
        assert child.read_until(r"AGAIN (\w+)").group(1) == "RAW", child.seen
        assert child.mode() == "RAW"
        os.write(child.fd, b"k")
        assert child.read_until(r"KEYS AGAIN"), child.seen
        status = child.wait()
        assert os.WIFEXITED(status) and os.WEXITSTATUS(status) == 0, status
        assert child.mode() == "COOKED"
    finally:
        child.close()


ROUNDS_THEN_TWO_LINES = r"""
import sys, threading
sys.path.insert(0, sys.argv[1])
from termpaper import Termpaper
tp = Termpaper(heartbeat=None)  # nothing answers the handshake: no scope
print("READY", tp.available, "RAW", __import__("os").ttyname(0), flush=True)  # what RawChild.ready waits for
for n in range(int(sys.argv[2])):
    key = threading.Event()
    tp.on_input(lambda ch: key.set())
    print("ASK", n, flush=True)
    key.wait()
    tp.on_input(None)  # the reader may be waiting for input right now: it must take nothing more
    print("STOPPED", n, flush=True)
    first = sys.stdin.readline()
    second = sys.stdin.readline()
    print("LINES", n, repr(first), repr(second), flush=True)
tp.close()
"""


@pytest.mark.skipif(sys.platform == "win32", reason="a pty")
def test_a_stopped_reader_never_takes_a_byte_of_the_lines_that_follow():
    rounds = 50
    child = RawChild(str(rounds), script=ROUNDS_THEN_TWO_LINES)
    try:
        child.ready()
        for n in range(rounds):
            child.read_until(rf"ASK {n}\r\n")
            os.write(child.fd, b"m")
            child.read_until(rf"STOPPED {n}\r\n")
            os.write(child.fd, b"first\n")
            time.sleep(0.01)  # the line alone first: the stopped reader wakes on it
            os.write(child.fd, b"second\n")
            match = child.read_until(rf"LINES {n} '(\w*)\\n' '(\w*)\\n'")
            assert match.groups() == ("first", "second"), (n, child.seen[-300:])
        status = child.wait()
        assert os.WIFEXITED(status) and os.WEXITSTATUS(status) == 0, status
    finally:
        child.close()


def test_on_foreign_gets_the_messages_for_other_scopes():
    # A program running others in a terminal of its own (glamify) hands their replies on to them.
    term, tp = connect()
    payload = base64.b64encode(json.dumps({"name": "hi"}).encode()).decode()
    got: list[str] = []
    tp._frame("hr;k=9;y;f=00")  # dropped: nobody asked for them
    tp.on_foreign(got.append)
    mine: list = []
    tp.on("hi", mine.append)
    tp._frame(f"x;k={tp._k};i=0:{payload}")    # this client's: not foreign
    tp._frame(f"x;k=9;i=0:{payload}")           # another scope's page event
    tp._frame("sr;k=OTHERKEY;s=9;cs=y")          # another program's handshake reply
    tp._frame("mr;h=zz;r=24")                    # a reply to a query this client never made
    tp._frame("hr;k=9;y;f=00")                   # another scope's heartbeat reply
    assert mine == [None]
    assert got == [f"x;k=9;i=0:{payload}", "sr;k=OTHERKEY;s=9;cs=y", "mr;h=zz;r=24", "hr;k=9;y;f=00"]
    tp.on_foreign(None)
    tp._frame("hr;k=9;y;f=00")
    assert len(got) == 4
    tp.close()


class _StopReader:
    def __init__(self):
        self.stopped_at = None

    def stop(self):
        self.stopped_at = time.monotonic()

    def raw_mode_lost(self):
        return False


def test_close_reads_the_answer_to_a_heartbeat_on_its_way_before_it_stops_the_reader():
    # Read after the reader stopped, the terminal's hr would reach the shell as typed input.
    term, tp = connect()
    reader = _StopReader()
    tp._reader = reader
    tp._beat_answered.clear()  # a heartbeat sent, its answer not read yet
    answered = []

    def answer():
        time.sleep(0.2)
        answered.append(time.monotonic())
        tp._frame(f"hr;k={tp._k};y;f=x")

    threading.Thread(target=answer).start()
    tp.close()
    assert answered and reader.stopped_at is not None and reader.stopped_at >= answered[0]


def test_close_waits_for_no_answer_when_none_is_on_its_way_nor_long_for_one_that_never_comes():
    term, tp = connect()
    tp._reader = _StopReader()
    start = time.monotonic()
    tp.close()
    assert time.monotonic() - start < 0.4
    term, tp = connect()
    tp._reader = _StopReader()
    tp._beat_answered.clear()
    start = time.monotonic()
    tp.close()
    assert 1.9 <= time.monotonic() - start < 3.5


def test_close_reads_on_while_the_terminal_still_sends_then_stops(monkeypatch):
    # A page's events sent before the terminal took sc;x: read here, not left for the shell. The quiet time
    # is made long against the events' pace, so a slow machine's late sleep does not end the read early.
    import termpaper.client as client
    monkeypatch.setattr(client, "CLOSE_QUIET_S", 0.6)
    monkeypatch.setattr(client, "CLOSE_DRAIN_S", 5.0)
    term, tp = connect()
    reader = _StopReader()
    tp._reader = reader
    heard = []

    def page_events():
        for _ in range(4):
            time.sleep(0.08)
            heard.append(time.monotonic())
            tp._frame(f"x;k={tp._k};v=1:e30=")

    threading.Thread(target=page_events).start()
    tp.close()
    assert len(heard) == 4 and reader.stopped_at >= heard[-1]


def test_ctrl_c_during_runs_wait_ends_it_without_taking_the_events_lock(monkeypatch):
    # The SIGINT handler runs on the main thread, maybe inside run()'s wait, which holds the event's lock:
    # a handler that set the event there waited on that lock for good (the soak's stuck programs).
    if threading.current_thread() is not threading.main_thread():
        pytest.skip("run() installs its handler only on the main thread")
    out = io.StringIO()
    tp = Termpaper(interactive=False, out=out)
    handlers = []
    real_signal = signal.signal

    def capture(sig, handler):
        if sig == signal.SIGINT:
            handlers.append(handler)
            return None
        return real_signal(sig, handler)

    monkeypatch.setattr("termpaper.client.signal.signal", capture)
    stopped = tp._stopped
    calls = []

    def wait(timeout=None):
        calls.append(timeout)
        if len(calls) == 1:
            with stopped._cond:  # as inside Event.wait: the event's lock held while Ctrl+C lands
                handlers[0](2, None)
            return False
        return stopped.is_set()

    monkeypatch.setattr(stopped, "wait", wait)
    done = threading.Event()
    result = []

    def guard():
        if not done.wait(5):
            result.append("deadlocked")
            import _thread
            _thread.interrupt_main()

    threading.Thread(target=guard, daemon=True).start()
    tp.run()
    done.set()
    assert result == []
    assert stopped.is_set()


_CLIENT = json.loads((Path(__file__).resolve().parents[3] / "spec" / "vectors" / "client.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", _CLIENT["x"], ids=lambda c: c["name"])
def test_client_x_vectors(case):
    term, tp = connect()
    got = []
    tp.on(case["listen"]["name"], got.append, item=case["listen"]["item"])
    tp._frame(case["body"])
    assert got == ([case["data"]] if case["delivered"] else [])


def test_metadata_leaves_out_sizes_that_are_not_numbers():
    # A malformed mr must not raise from metadata() (or, for a subscription, on the reader thread).
    term, tp = connect()
    term.meta = "r=abc;c=80;cw=8.x;ch=1e1;dpr=nan;wh=1_0;ww=-0"
    assert tp.metadata("r") == {"v": 1, "f": ["lf", "cv", "bl", "ip", "er"], "c": 80, "ch": 10.0, "ww": 0}
