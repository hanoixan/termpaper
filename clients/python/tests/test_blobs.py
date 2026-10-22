"""Blobs (RFC 9.9; B2 spec section 5.1) against FakeTerminal."""
import io
import threading
import json
import re
from pathlib import Path

import pytest

import termpaper.blobs as blobs_module
from fake_terminal import FakeTerminal
from termpaper import Termpaper
from termpaper.blobs import BlobSource, blob_hash, blob_token
from termpaper.wire import PART_BUDGET, message_bodies
from test_client import connect

VECTORS = json.loads((Path(__file__).resolve().parents[3] / "fixtures" / "1338" / "canvas.json").read_text(encoding="utf-8"))["blobs"]
ABC = next(v["h"] for v in VECTORS["hashes"] if v["text"] == "abc")
HELLO = next(v["h"] for v in VECTORS["hashes"] if v["text"] == "hello, blob")


def rebuild(term, tp):
    """The scope lapses; the heartbeat notices and the client rebuilds. The bodies sent after the new sc."""
    term.lapsed = True
    tp._beat()
    tp._service()
    start = max(i for i, b in enumerate(term.bodies) if b.startswith("sc;") and "h" in b.split(";"))
    return term.bodies[start + 1:]


@pytest.mark.parametrize("case", VECTORS["hashes"], ids=lambda c: c["text"] or "empty")
def test_hash_vectors(case):
    assert blob_hash(case["text"].encode()) == case["h"]


def test_the_token_is_128_random_bits_kept_for_the_process_and_sent_on_every_handshake():
    token = blob_token()
    assert re.fullmatch(r"[A-Za-z0-9_-]{22}", token)
    assert blob_token() == token
    term, tp = connect()
    assert term.bodies[0] == f"sc;k={tp._key};h;bc={token}"


@pytest.mark.parametrize("case", VECTORS["send"], ids=lambda c: c["name"])
def test_send_vectors(case):
    term, tp = connect()
    tp._held = set(case["held"])
    a = case["args"]
    before = len(term.bodies)
    tp.blob(a["v"], a["name"], a["text"].encode(), a.get("mime"))
    assert term.bodies[before:] == case["bodies"]


def test_the_terminal_says_what_it_holds_in_bh():
    term, tp = connect()
    term.held = {ABC, HELLO}
    rebuild(term, tp)
    assert tp._held == {ABC, HELLO}


def test_a_rebuild_sends_references_for_what_the_terminal_holds_and_data_for_the_rest_right_after_the_canvas():
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp.blob(1, "a", b"abc", "image/png")
    tp.blob(1, "b", b"hello, blob")
    tp.texture(1, 1, rows=2)
    term.held = {ABC}
    assert rebuild(term, tp) == [
        "cv;k=2;v=1;w=8;h=8:PHA+",
        f"bl;k=2;v=1;n=a;h={ABC};t=image/png",
        f"bl;k=2;v=1;n=b;h={HELLO}:aGVsbG8sIGJsb2I=",
        "td;k=2;t=1;v=1;r=2",
    ]
    assert tp.status()["blobs"] == {"data": 3, "refs": 1}


def test_a_file_is_read_only_to_send_its_data(tmp_path, monkeypatch):
    path = tmp_path / "pic.png"
    path.write_bytes(b"abc")
    reads = []
    original = BlobSource.chunks
    monkeypatch.setattr(BlobSource, "chunks", lambda self, size: reads.append(self.path) or original(self, size))
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp.blob(1, "pic", path, "image/png")
    assert term.bodies[-1] == f"bl;k=1;v=1;n=pic;h={ABC};t=image/png:YWJj"
    term.held = {ABC}
    assert f"bl;k=2;v=1;n=pic;h={ABC};t=image/png" in rebuild(term, tp)
    assert reads == [str(path)]


def test_a_changed_file_is_hashed_again_and_sent_with_data(tmp_path):
    path = tmp_path / "data.bin"
    path.write_bytes(b"abc")
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp.blob(1, "data", str(path))
    path.write_bytes(b"hello, blob")
    term.held = {ABC}
    assert f"bl;k=2;v=1;n=data;h={HELLO}:aGVsbG8sIGJsb2I=" in rebuild(term, tp)


def test_be_is_answered_once_with_data_then_the_blob_is_given_up():
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    errors = []
    tp.on("blob-error", errors.append, canvas=True)
    tp.blob(1, "img", b"abc", "image/png")
    tp._frame(VECTORS["be"]["body"])
    tp._service()
    assert term.bodies[-1] == f"bl;k=1;v=1;n=img;h={ABC};t=image/png:YWJj"
    count = len(term.bodies)
    tp._frame(VECTORS["be"]["body"])
    tp._service()
    assert len(term.bodies) == count
    assert errors == [{"name": "img", "hash": ABC}]
    term.held = {ABC}
    assert not any(b.startswith("bl;") for b in rebuild(term, tp))


def test_le_is_ignored_and_spends_no_be_retry():
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    errors = []
    tp.on("blob-error", errors.append, canvas=True)
    tp.blob(1, "img", b"abc", "image/png")
    count = len(term.bodies)
    tp._frame(VECTORS["le"]["body"])
    tp._service()
    assert len(term.bodies) == count
    assert errors == []
    tp._frame(VECTORS["be"]["body"])
    tp._service()
    assert term.bodies[-1] == f"bl;k=1;v=1;n=img;h={ABC};t=image/png:YWJj"


def test_be_for_a_reference_resends_with_data():
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp._held = {ABC}
    tp.blob(1, "img", b"abc")
    assert term.bodies[-1] == f"bl;k=1;v=1;n=img;h={ABC}"
    tp._frame(f"be;k=1;n=img;h={ABC}")
    tp._service()
    assert term.bodies[-1] == f"bl;k=1;v=1;n=img;h={ABC}:YWJj"


def test_released_and_closed_canvases_forget_their_blobs():
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp.canvas(2, "<p>", w=8, h=8)
    tp.blob(1, "a", b"abc")
    tp.blob(2, "b", b"abc")
    tp.release_canvas(1)
    tp._frame("e;k=1;v=2")
    assert not any(b.startswith("bl;") for b in rebuild(term, tp))


def test_a_file_that_cannot_be_read_fires_blob_error(tmp_path):
    term, tp = connect()
    errors = []
    tp.on("blob-error", errors.append, canvas=True)
    tp.blob(1, "x", tmp_path / "missing.png")
    assert [e["name"] for e in errors] == ["x"]
    assert not any(b.startswith("bl;") for b in term.bodies)


def test_output_only_scopes_send_no_blobs():
    out = io.StringIO()
    tp = Termpaper(interactive=False, out=out)
    tp.blob(1, "img", b"abc")
    assert "bl;" not in out.getvalue()


# ---- review fixes ------------------------------------------------------------

def sent_blob_bodies(term):
    return [b for b in term.bodies if b.startswith("bl;")]


@pytest.mark.parametrize("size", [0, 5, 36000, 36001, 100000])
def test_a_file_is_streamed_in_parts_and_matches_the_buffered_wire_format(tmp_path, monkeypatch, size):
    data = bytes(i % 251 for i in range(size))
    path = tmp_path / "big.bin"
    path.write_bytes(data)
    reads = []
    real_open = open

    class Spy:
        def __init__(self, f):
            self.f = f

        def read(self, n=-1):
            reads.append(n)
            return self.f.read(n)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            self.f.close()

    monkeypatch.setattr(blobs_module, "open", lambda *a, **k: Spy(real_open(*a, **k)), raising=False)
    monkeypatch.setattr(BlobSource, "read", lambda self: pytest.fail("the whole file was read"))
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp.blob(1, "big", path, "image/png")
    h = blob_hash(data)
    expected = message_bodies("bl", [("k", "1"), ("v", "1"), ("n", "big"), ("h", h), ("t", "image/png")], data, False)
    assert sent_blob_bodies(term) == expected
    assert all(n <= 1 << 20 for n in reads)  # hashing in 1 MiB chunks, sending in part-sized chunks
    assert all(n in (1 << 20, PART_BUDGET * 3 // 4) for n in reads)
    assert max(len(b) for b in term.bodies) < PART_BUDGET + 200


def test_a_be_in_a_later_scope_is_answered_again_not_given_up():
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    errors = []
    tp.on("blob-error", errors.append, canvas=True)
    tp.blob(1, "img", b"abc")
    tp._frame(f"be;k=1;n=img;h={ABC}")
    tp._service()
    rebuild(term, tp)
    tp._frame(f"be;k=2;n=img;h={ABC}")
    tp._service()
    assert term.bodies[-1] == f"bl;k=2;v=1;n=img;h={ABC}:YWJj"
    assert errors == []


def test_sending_the_same_blob_again_resets_the_refusal_count():
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp.blob(1, "img", b"abc")
    tp._frame(f"be;k=1;n=img;h={ABC}")
    tp._service()
    tp.blob(1, "img", b"abc")
    tp._frame(f"be;k=1;n=img;h={ABC}")
    tp._service()
    assert term.bodies[-1] == f"bl;k=1;v=1;n=img;h={ABC}:YWJj"


def test_be_is_queued_for_the_heartbeat_thread_not_answered_on_the_reader():
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp.blob(1, "img", b"abc")
    count = len(term.bodies)
    tp._frame(f"be;k=1;n=img;h={ABC}")
    assert len(term.bodies) == count
    assert tp._wake.is_set()
    tp._service()
    assert len(term.bodies) == count + 1


def test_a_blob_before_the_scope_opens_is_only_registered_and_replayed_later(tmp_path, monkeypatch):
    path = tmp_path / "a.bin"
    path.write_bytes(b"abc")
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp._k = None
    tp._held = {ABC}
    monkeypatch.setattr(BlobSource, "read", lambda self: pytest.fail("read"))
    before = len(term.bodies)
    tp.blob(1, "a", path)
    assert len(term.bodies) == before
    assert tp.status()["blobs"] == {"data": 0, "refs": 0}
    assert tp._held == {ABC}
    assert (1, "a") in tp._blobs


def test_forgetting_and_sending_blobs_from_two_threads_is_safe():
    term, tp = connect()
    errors = []

    def churn():
        try:
            for i in range(300):
                tp.blob(1, f"n{i % 7}", b"abc")
        except Exception as err:  # pragma: no cover
            errors.append(err)

    worker = threading.Thread(target=churn)
    worker.start()
    for _ in range(300):
        tp._forget_blobs(1)
        tp._replay_blobs(1)
    worker.join()
    assert errors == []


class VectorTerminal(FakeTerminal):
    def _handle(self, body):
        if body.startswith("sc;") and ";h" in body:
            self.bodies_seen = body
            self._reply(VECTORS["sr"]["body"])
            return
        super()._handle(body)


def test_the_fixture_handshake_and_reply_vectors(monkeypatch):
    monkeypatch.setattr("termpaper.client.make_key", lambda: "AbCdEf")
    monkeypatch.setattr(blobs_module, "_TOKEN", VECTORS["token"])
    term = VectorTerminal()
    tp = Termpaper.__new__(Termpaper)
    term.client = tp
    tp.__init__(out=term, stdin=io.StringIO(""), heartbeat=None)
    assert term.bodies[0] == VECTORS["sc"]
    assert tp._k == "Xk2Q9"  # the s of the sr vector
    assert tp._held == set(VECTORS["sr"]["held"])


# ---- final review fixes ------------------------------------------------------

import termpaper.client as client_module

PART_BYTES = PART_BUDGET * 3 // 4


def slow_stream(monkeypatch, seconds_per_part):
    """A fake clock that moves on `seconds_per_part` each time a part's bytes are read."""
    clock = [1000.0]
    monkeypatch.setattr(client_module, "_now", lambda: clock[0])
    real_chunks = BlobSource.chunks

    def chunks(self, size):
        for chunk in real_chunks(self, size):
            clock[0] += seconds_per_part
            yield chunk
    monkeypatch.setattr(BlobSource, "chunks", chunks)
    return clock


@pytest.mark.parametrize("kind", ["file", "bytes"])
def test_a_long_blob_stream_carries_heartbeats_between_its_parts_which_stay_in_order(tmp_path, monkeypatch, kind):
    slow_stream(monkeypatch, 1.0)
    data = bytes(i % 251 for i in range(PART_BYTES * 8))
    path = tmp_path / "big.bin"
    path.write_bytes(data)
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    start = len(term.bodies)
    tp.blob(1, "big", path if kind == "file" else data, "image/png")
    sent = term.bodies[start:]
    parts = [b for b in sent if b.startswith("bl;")]
    expected = message_bodies("bl", [("k", "1"), ("v", "1"), ("n", "big"), ("h", blob_hash(data)), ("t", "image/png")], data, False)
    assert parts == expected  # every part, in order
    beats = [i for i, b in enumerate(sent) if b == "hb;k=1"]
    assert len(beats) >= 2  # 8 s of streaming: a beat at least every 2.5 s
    assert all(0 < i < len(sent) - 1 for i in beats)  # between parts
    assert not tp._rebuild_wanted.is_set()  # the beats' replies were in step


def test_a_short_blob_stream_sends_no_heartbeat(monkeypatch):
    slow_stream(monkeypatch, 0.1)
    data = bytes(PART_BYTES * 3)
    term, tp = connect()
    tp.blob(1, "big", data)
    assert "hb;k=1" not in term.bodies


def test_the_heartbeat_thread_can_beat_while_a_blob_streams_but_other_messages_wait_for_it(tmp_path, monkeypatch):
    data = bytes(PART_BYTES * 4)
    path = tmp_path / "big.bin"
    path.write_bytes(data)
    gate, reading = threading.Event(), threading.Event()
    real_chunks = BlobSource.chunks

    def chunks(self, size):
        for i, chunk in enumerate(real_chunks(self, size)):
            if i == 2:  # the first part has been sent (parts are read one ahead)
                reading.set()
                gate.wait(5)
            yield chunk
    monkeypatch.setattr(BlobSource, "chunks", chunks)
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    streamer = threading.Thread(target=tp.blob, args=(1, "big", path))
    streamer.start()
    assert reading.wait(5)
    beater = threading.Thread(target=tp._beat)
    beater.start()
    beater.join(2)
    drawer = threading.Thread(target=tp.texture, args=(1, 1), kwargs={"rows": 2})
    drawer.start()
    drawer.join(0.3)
    try:
        assert not beater.is_alive()  # hb is not held up by the stream
        assert drawer.is_alive()  # td waits until the blob's last part is out
    finally:
        gate.set()
        streamer.join(5)
        drawer.join(5)
    sent = [b for b in term.bodies if b.startswith(("bl;", "hb;", "td;"))]
    assert sent[0].startswith("bl;") and sent[1] == "hb;k=1"
    assert sent[-1].startswith("td;")
    assert [b for b in sent if b.startswith("bl;")] == message_bodies(
        "bl", [("k", "1"), ("v", "1"), ("n", "big"), ("h", blob_hash(data))], data, False)


def test_a_file_changed_in_place_with_the_same_size_is_hashed_again(tmp_path):
    import os
    path = tmp_path / "data.bin"
    path.write_bytes(b"abc")
    os.utime(path, ns=(1_000_000_000, 1_000_000_000))
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp.blob(1, "data", path)
    path.write_bytes(b"xyz")  # same size: only the mtime tells
    os.utime(path, ns=(2_000_000_000, 2_000_000_000))
    term.held = {ABC}
    assert f"bl;k=2;v=1;n=data;h={blob_hash(b'xyz')}:eHl6" in rebuild(term, tp)


def test_a_read_error_mid_stream_ends_the_open_transfer_with_an_empty_final_part(tmp_path, monkeypatch):
    data = bytes(PART_BYTES * 4)
    path = tmp_path / "big.bin"
    path.write_bytes(data)
    real_chunks = BlobSource.chunks

    def failing(self, size):
        for i, chunk in enumerate(real_chunks(self, size)):
            if i == 2:
                raise OSError("disk gone")
            yield chunk
    monkeypatch.setattr(BlobSource, "chunks", failing)
    term, tp = connect()
    errors = []
    tp.on("blob-error", errors.append, canvas=True)
    tp.blob(1, "big", path)
    parts = sent_blob_bodies(term)
    assert len(parts) == 2 and parts[0].endswith(tuple("=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"))
    assert ";p:" in parts[0]
    assert parts[1] == "bl;k=1;v=1;n=big;q:"
    assert errors == [{"name": "big", "error": "disk gone"}]
    assert tp.status()["blobs"] == {"data": 0, "refs": 0}  # counted only once a stream completes
    assert blob_hash(data) not in tp._held


def test_a_stream_whose_scope_went_away_before_it_began_sends_nothing(monkeypatch):
    term, tp = connect()
    real_hash = BlobSource.current_hash

    def hash_then_lose_scope(self, force=False):
        h = real_hash(self, force)
        tp._k = None  # a rebuild on another thread closed the scope meanwhile
        return h
    monkeypatch.setattr(BlobSource, "current_hash", hash_then_lose_scope)
    before = len(term.bodies)
    tp.blob(1, "img", b"abc")
    assert term.bodies[before:] == []
    assert tp.status()["blobs"] == {"data": 0, "refs": 0}
    assert ABC not in tp._held


def test_blob_error_from_a_be_answer_fires_after_the_blob_lock_is_released(tmp_path):
    path = tmp_path / "a.bin"
    path.write_bytes(b"abc")
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    seen = []

    def on_error(data):
        got = []

        def probe():  # can another thread take the lock while the listener runs?
            got.append(tp._blob_lock.acquire(timeout=0.5))
            if got[0]:
                tp._blob_lock.release()
        thread = threading.Thread(target=probe)
        thread.start()
        thread.join()
        seen.append((data["name"], got[0]))
    tp.on("blob-error", on_error, canvas=True)
    tp.blob(1, "a", path)
    path.unlink()
    tp._frame(f"be;k=1;n=a;h={ABC}")
    tp._service()
    assert seen == [("a", True)]


@pytest.mark.parametrize("name, mime", [
    ("", None), ("x" * 65, None), ("a;b", None), ("a=b", None), ("a:b", None), ("caf\u00e9", None), ("tab\t", None),
    # be echoes the name into stdin, so only 0-9 A-Z a-z . _ - (RFC 9.9, 11)
    ("a b", None), (" img", None), ("$(reboot)", None), ("`id`", None), ("a&b", None), ("a/b", None), ("a\\b", None),
    ('"q"', None), ("a,b", None), ("a~b", None),
    ("ok", ""), ("ok", "image/png;x"), ("ok", "t" * 128), ("ok", "a=b"),
])
def test_blob_rejects_names_and_mime_types_the_message_grammar_cannot_carry(name, mime):
    term, tp = connect()
    before = len(term.bodies)
    with pytest.raises(ValueError):
        tp.blob(1, name, b"abc", mime)
    assert term.bodies[before:] == [] and tp._blobs == {}


def test_blob_accepts_the_longest_name_and_mime_type_and_the_first_part_fits_64_kib():
    term, tp = connect()
    tp.blob(1, "n" * 64, bytes(100000), "t" * 127)
    first = sent_blob_bodies(term)[0]
    assert len(first) + 8 <= 65536


def test_blob_accepts_names_of_letters_digits_dots_underscores_and_dashes():
    term, tp = connect()
    tp.blob(1, "My_clip-2.webm", b"abc")
    assert sent_blob_bodies(term)[0].startswith("bl;k=1;v=1;n=My_clip-2.webm;")
