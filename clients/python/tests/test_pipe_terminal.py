"""The parity harness itself (spec 7.2, 8): transcripts, and a child process run against the fake terminal."""
import base64
import gzip
import json
import sys

from in_process import InProcess
from pipe_terminal import Result, differences, heads, run, transcript

OSC, BEL = "\x1b]1338;", "\x07"


def msg(body):
    return OSC + body + BEL


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def test_parts_gzip_and_json_spacing_do_not_matter():
    page = ("<p>" + "x" * 5000 + "</p>").encode()
    python = (msg(f"cv;k=1;v=1;w=8;h=8;z:{b64(gzip.compress(page))}")
              + msg("x;k=1;v=1:" + b64(json.dumps({"name": "seek", "data": {"by": -5}}).encode())))
    c = (msg(f"cv;k=1;v=1;w=8;h=8;p:{b64(page)[:4000]}") + msg(f"cv;k=1;v=1:{b64(page)[4000:]}")
         + msg("x;k=1;v=1:" + b64(b'{"name":"seek","data":{"by":-5}}')))
    assert transcript(python) == transcript(c)
    assert heads(transcript(c)) == ["cv;k=1;v=1;w=8;h=8", "x;k=1;v=1"]


def test_key_order_and_payloads_still_matter():
    assert transcript(msg("td;k=1;t=1;v=1;r=2;c=4")) != transcript(msg("td;k=1;t=1;v=1;c=4;r=2"))
    assert transcript(msg("c;k=1;i=0;h=1:" + b64(b"<b>a</b>"))) != transcript(msg("c;k=1;i=0;h=1:" + b64(b"<b>b</b>")))
    assert transcript("a" + msg("dr;k=1;t=1")) != transcript("b" + msg("dr;k=1;t=1"))


def test_heartbeats_go_and_the_text_around_them_joins_with_cr_lf_as_lf():
    raw = "a\r" + msg("hb;k=1") + "\nb\r\r\n" + msg("dr;k=1;t=1") + "c"
    assert transcript(raw) == [("text", "a\nb\n"), ("msg", "dr", (("k", "1"), ("t", "1")), None), ("text", "c")]


def test_scope_keys_and_cache_tokens_are_named_not_compared():
    raw = (msg("sc;k=4fT0bQ;h;bc=AAAABBBBCCCCDDDDEEEEFF") + msg("sc;k=Zz9Yy8") + msg("c;k=Zz9Yy8;i=0;h=1:" + b64(b"x"))
           + msg("sc;k=1;x"))
    assert heads(transcript(raw)) == ["sc;k=KEY;h;bc=TOKEN", "sc;k=KEY", "c;k=KEY;i=0;h=1", "sc;k=1;x"]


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
    assert r.heads == ["sc;k=KEY;h;bc=TOKEN", "mq;h=q1;r;c;cw;ch;dpr;cs", "cv;k=1;v=1;w=8;h=8", "sc;k=1;x"]
    assert "ping 7 at 80 columns, consent y\n" in r.text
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
