import base64
import io
import json
import secrets

from fake_terminal import FakeTerminal
from termpaper import Termpaper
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
    tp.content(0, "<b>hi</b>", rows=2)
    key = tp._key
    assert out.getvalue() == (
        f"\x1b]1338;sc;k={key}\x07"
        f"\x1b]1338;c;k={key};i=0;h=2:PGI+aGk8L2I+\x07\n\n"
    )
    assert tp._reader is None


def test_handshake_and_matching_hash_cause_no_rebuild():
    term, tp = connect()
    assert tp.available and tp._k == "1"
    tp.content(0, "<b>hi</b>", rows=2)
    tp._beat()
    tp._beat()  # idle: the same hash again is fine
    assert not tp._rebuild_wanted.is_set()
    assert tp._sent == []


def test_lapse_rebuilds_with_a_new_key_and_replays():
    term, tp = connect()
    drawn = []
    tp.on_rebuild(lambda: drawn.append(tp._k))
    tp.content(0, "<b>hi</b>", rows=2, lifetime="con")
    old_key = tp._key
    term.lapsed = True
    tp._beat()
    tp._service()
    assert tp._key != old_key
    assert term.bodies[-3:] == ["sc;k=1;x", f"sc;k={tp._key};h", "c;k=2;i=0;h=2;lt=con:PGI+aGk8L2I+"]
    assert drawn == ["1", "2"]


def test_lost_message_is_detected_by_the_hash():
    term, tp = connect()
    tp.content(0, "<b>hi</b>", rows=2)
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
    tp.content(0, "x", rows=1)
    assert term.bodies == [f"sc;k={tp._key};h"]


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


def test_metadata_and_subscriptions():
    term, tp = connect()
    assert tp.metadata("r", "cw", "dpr") == {"r": 24, "c": 80, "cw": 8.4, "ch": 17.0, "dpr": 1.25}
    seen = []
    handle = tp.subscribe(seen.append, "r")
    assert seen == [{"r": 24}]
    tp.unsubscribe(handle)
    assert f"ms:{handle}" not in tp._cache


def test_replacing_content_keeps_one_cache_entry():
    term, tp = connect()
    tp.content(0, "a", rows=1)
    tp.content(0, "b", rows=1)
    assert list(tp._cache) == ["c:0"]


def test_large_content_is_split_with_routing_keys_on_later_parts():
    term, tp = connect()
    html = secrets.token_hex(PART_BUDGET)  # does not compress below one part
    tp.content(3, html, rows=1)
    parts = [b for b in term.bodies if b.startswith("c;")]
    assert len(parts) >= 2
    assert parts[0].startswith("c;k=1;i=3;h=1;z;p:")
    for later in parts[1:-1]:
        assert later.startswith("c;k=1;i=3;p:")
    assert parts[-1].startswith("c;k=1;i=3:")


def test_status_reports_scope_and_hash_progress():
    term, tp = connect()
    tp.content(0, "a", rows=1)
    assert tp.status() == {"key": tp._key, "short": "1", "confirmed": None, "unconfirmed": 2}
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
