"""The parity harness itself (spec 7.2, 8): transcripts, and a child process run against the fake terminal."""
import base64
import gzip
import json
import os
import sys

import pytest

import pipe_terminal
from in_process import InProcess
from pipe_terminal import PipeTerminal, Result, differences, heads, run, stale_build, transcript

OSC, BEL = "\x1b]1533;", "\x07"


def msg(body):
    return OSC + body + BEL


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def test_parts_gzip_and_json_spacing_do_not_matter():
    page = ("<p>" + "x" * 5000 + "</p>").encode()
    python = (msg(f"cv;k=1;v=1;w=8;h=8;z:{b64(gzip.compress(page))}")
              + msg("x;k=1;v=1:" + b64(json.dumps({"name": "seek", "data": {"by": -5}}).encode())))
    c = (msg(f"cv;k=1;v=1;w=8;h=8;p:{b64(page)[:4000]}") + msg(f"cv;k=1;v=1;q:{b64(page)[4000:]}")
         + msg("x;k=1;v=1:" + b64(b'{"name":"seek","data":{"by":-5}}')))
    assert transcript(python) == transcript(c)
    assert heads(transcript(c)) == ["cv;k=1;v=1;w=8;h=8", "x;k=1;v=1"]


def test_key_order_and_payloads_still_matter():
    assert transcript(msg("td;k=1;t=1;v=1;r=2;c=4")) != transcript(msg("td;k=1;t=1;v=1;c=4;r=2"))
    assert transcript(msg("c;k=1;i=0;cb=0:" + b64(b"<b>a</b>"))) != transcript(msg("c;k=1;i=0;cb=0:" + b64(b"<b>b</b>")))
    assert transcript("a" + msg("dr;k=1;t=1")) != transcript("b" + msg("dr;k=1;t=1"))
    assert transcript("a\n") != transcript("a\r\n")  # a raw-mode staircase shows
    assert transcript("a\r\r\n") == transcript("a\r\n")


def test_repeated_keys_still_matter():
    assert transcript(msg("td;k=1;r=2;r=3")) != transcript(msg("td;k=1;r=3"))
    assert heads(transcript(msg("td;k=1;r=2;r=3"))) == ["td;k=1;r=2;r=3"]


def test_a_continuation_part_carries_only_the_routing_keys():
    page = b64(b"<p>" + b"y" * 300 + b"</p>")
    good = msg(f"cv;k=1;v=1;w=8;h=8;p:{page[:100]}") + msg(f"cv;k=1;v=1;q:{page[100:]}")
    bad = msg(f"cv;k=1;v=1;w=8;h=8;p:{page[:100]}") + msg(f"cv;k=1;v=1;w=9;q:{page[100:]}")
    assert heads(transcript(good)) == ["cv;k=1;v=1;w=8;h=8"]
    assert transcript(good) != transcript(bad)
    assert ("bad part", "cv;k=1;v=1;w=9") in transcript(bad)


def test_a_message_whose_parts_never_end_is_named():
    items = transcript("a" + msg("cv;k=1;v=1;w=8;h=8;p:" + b64(b"<p>")))
    assert items == [("text", "a"), ("unfinished", "cv;k=1;v=1;w=8;h=8")]


def test_heartbeats_go_and_the_text_around_them_joins_with_crs_before_lf_as_one():
    raw = "a\r" + msg("hb;k=1") + "\nb\r\r\n" + msg("dr;k=1;t=1") + "c"
    assert transcript(raw) == [("text", "a\r\nb\r\n"), ("msg", "dr", (("k", "1"), ("t", "1")), None), ("text", "c")]


def test_quiet_is_the_raw_output_without_heartbeats():
    raw = "a" + msg("hb;k=1") + "b" + msg("dr;k=1;t=1") + msg("hb;k=Zz9Yy8") + "c"
    assert Result(raw, 0, "", []).quiet == "ab" + msg("dr;k=1;t=1") + "c"


def test_scope_keys_and_cache_tokens_are_named_not_compared():
    raw = (msg("sc;k=4fT0bQ;h;bc=AAAABBBBCCCCDDDDEEEEFF") + msg("sc;k=Zz9Yy8") + msg("c;k=Zz9Yy8;i=0;cb=0:" + b64(b"x"))
           + msg("sc;k=1;x"))
    assert heads(transcript(raw)) == ["sc;k=KEY1;h;bc=TOKEN1", "sc;k=KEY2", "c;k=KEY2;i=0;cb=0", "sc;k=1;x"]


def test_a_stale_scope_key_differs_from_the_live_one():
    live = msg("sc;k=AAAAAA;h") + msg("sc;k=BBBBBB;h") + msg("c;k=BBBBBB;i=0")
    stale = msg("sc;k=AAAAAA;h") + msg("sc;k=BBBBBB;h") + msg("c;k=AAAAAA;i=0")
    other = msg("sc;k=CCCCCC;h") + msg("sc;k=DDDDDD;h") + msg("c;k=DDDDDD;i=0")
    assert transcript(live) != transcript(stale)
    assert transcript(other) == transcript(live)


def test_blob_data_is_its_length_and_hash():
    items = transcript(msg("bl;k=1;v=1;n=a;h=HASH;t=image/png:" + b64(b"abc")))
    assert items[0][3] == "3 bytes, sha256 ba7816bf8f01cfea"


def test_differences_name_the_first_item_that_differs():
    a = Result("x" + msg("dr;k=1;t=1"), 0, "", [])
    b = Result("x" + msg("dr;k=1;t=2"), 0, "", [])
    assert differences(a, a) == []
    assert differences(a, b)[0].startswith("item 1: Python ")
    assert differences(a, Result("x", 1, "boom\n", []))[:2] == ["exit status: Python 0, C 1", "stderr: Python '', C 'boom\\n'"]
    assert differences(Result("x", 0, "", []), Result("x" + msg("dr;k=1;t=1"), 0, "", []))[0].startswith("Python wrote 1 items, C 2")


SMOKE = r'''
import sys, threading
from termpaper import Termpaper
tp = Termpaper(heartbeat=None)
meta = tp.metadata("r", "c", "cw", "ch", "dpr", "cs")
got = threading.Event()
def ping(data):
    sys.stdout.write(f"ping {data} at {meta['c']} columns, consent {meta['cs']}\r\n")
    sys.stdout.flush()
    got.set()
tp.on("ping", ping, canvas=True)
tp.canvas(1, "<p>", 8, 8)
got.wait(5)
tp.close()
'''


def test_a_child_process_talks_to_the_fake_terminal_over_its_pipes():
    r = run([sys.executable, "-c", SMOKE], [("until", "cv;k=1;v=1"), ("event", 1, "ping", 7)])
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr;cs", "cv;k=1;v=1;w=8;h=8", "sc;k=1;x"]
    assert "ping 7 at 80 columns, consent y\r\n" in r.text
    assert len(r.marks) == 1 and r.raw[:r.marks[0]].count("cv;k=1;v=1") == 1


def test_the_fake_terminal_answers_mq_with_its_meta():
    r = run([sys.executable, "-c", SMOKE], [("until", "cv;k=1;v=1"), ("event", 1, "ping", 1)], meta="r=10;c=33;cw=8;ch=16;dpr=1")
    assert "at 33 columns" in r.text


DEMO = '''
import sys
from _shared import Inbox, connect, write
tp, meta = connect(True)
inbox = Inbox()
tp.on_rebuild(inbox.rebuild(tp))
tp.on_input(inbox.key)
while True:
    kind, value = inbox.wait(("redraw", "key"))
    if kind == "redraw":
        write(f"draw resuming={value}\\r\\n")
    elif value == "q":
        break
tp.close()
sys.exit(0)
'''


def test_in_process_runs_a_program_on_a_thread_and_resumes_it(monkeypatch, tmp_path):
    script = tmp_path / "demo.py"
    script.write_text(DEMO, encoding="utf-8")
    run_ = InProcess(monkeypatch, script)
    first = run_.wait_for("draw resuming=False")
    run_.resume()
    run_.wait_for("draw resuming=True", first)
    run_.keys.type("q")
    assert run_.finish() == 0
    assert "sc;k=2;x" in run_.screen.raw


LAPSE = '''
import sys, threading
from termpaper import Termpaper
tp = Termpaper(True)
done, count = threading.Event(), []
def drawn():
    count.append(1)
    sys.stdout.write(f"drawn {len(count)}\\r\\n")
    sys.stdout.flush()
    if len(count) == 2:
        done.set()
tp.on_rebuild(drawn)
done.wait(10)
tp.close()
'''

REFUSED = '''
import sys, threading
from termpaper import Termpaper
tp = Termpaper(True)
got = threading.Event()
def failed(data):
    sys.stdout.write(f"blob-error {sorted(data)} {data['name']}\\r\\n")
    sys.stdout.flush()
    got.set()
tp.on("blob-error", failed, canvas=True)
tp.canvas(1, "<p>", 8, 8)
tp.blob(1, "pic", b"abc", "image/png")
got.wait(10)
tp.close()
'''


def test_a_lapse_step_makes_the_program_rebuild():
    r = run([sys.executable, "-c", LAPSE], [("until", "drawn 1"), ("lapse",), ("until", "drawn 2")])
    assert r.code == 0, r.err
    assert r.heads.count("sc;k=KEY1;h;bc=TOKEN1") == 1 and "sc;k=KEY2;h;bc=TOKEN1" in r.heads


def test_a_refuse_step_refuses_a_blob_twice_so_the_client_gives_it_up():
    r = run([sys.executable, "-c", REFUSED], [("until", "bl;k=1;v=1;n=pic"), ("refuse", 1, "pic")])
    assert r.code == 0, r.err
    assert "blob-error ['hash', 'name'] pic\r\n" in r.text
    assert sum(h.startswith("bl;k=1;v=1;n=pic;") for h in r.heads) == 2  # first, then in answer to the first be


def test_an_event_needs_a_live_scope():
    with pytest.raises(RuntimeError, match="no live scope"):
        PipeTerminal(None).event(1, "ping", 0)


GRANDCHILD = """
import subprocess, sys
subprocess.Popen([sys.executable, "-c", "import time; time.sleep(4)"], stdout=sys.stdout)
"""


def test_output_still_open_after_the_program_exits_fails_loudly(monkeypatch):
    monkeypatch.setattr(pipe_terminal, "JOIN", 0.5)
    with pytest.raises(AssertionError, match="truncated"):
        run([sys.executable, "-c", GRANDCHILD])


def test_an_exception_in_the_program_reaches_finish(monkeypatch, tmp_path):
    script = tmp_path / "boom.py"
    script.write_text("raise ValueError('boom')\n", encoding="utf-8")
    with pytest.raises(AssertionError, match="ValueError: boom"):
        InProcess(monkeypatch, script).finish()


def test_a_c_build_older_than_its_sources_is_stale(tmp_path):
    out = tmp_path / "examples" / "c" / "out"
    out.mkdir(parents=True)
    (tmp_path / "clients" / "c").mkdir(parents=True)
    binary = out / ("demo.exe" if os.name == "nt" else "demo")
    header = tmp_path / "clients" / "c" / "termpaper.h"
    for path in (tmp_path / "examples" / "c" / "demo.c", header, binary):
        path.write_text("x", encoding="utf-8")
        os.utime(path, (1000, 1000))
    assert stale_build("demo", tmp_path) == []
    os.utime(header, (2000, 2000))
    assert stale_build("demo", tmp_path) == [header]
    binary.unlink()
    assert stale_build("demo", tmp_path) == [binary]


def test_a_terminal_that_never_answers_mq_still_answers_heartbeats():
    term = PipeTerminal(None, silent=["mq"])
    replies = []
    term._reply = replies.append
    term.write(msg("sc;k=AbCdEf;h"))
    term.write(msg("mq;h=q1;r"))
    term.write(msg("hb;k=1"))
    term.stop(1)
    assert [r.split(";")[0] for r in replies] == ["sr", "hr"]
    assert ";y;" in replies[-1]
