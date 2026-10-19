"""Blobs (RFC 9.9; B2 spec section 5.1) against FakeTerminal."""
import io
import json
import re
from pathlib import Path

import pytest

from termpaper import Termpaper
from termpaper.blobs import BlobSource, blob_hash, blob_token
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
    original = BlobSource.read
    monkeypatch.setattr(BlobSource, "read", lambda self: reads.append(self.path) or original(self))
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
    assert term.bodies[-1] == f"bl;k=1;v=1;n=img;h={ABC};t=image/png:YWJj"
    count = len(term.bodies)
    tp._frame(VECTORS["be"]["body"])
    assert len(term.bodies) == count
    assert errors == [{"name": "img", "hash": ABC}]
    term.held = {ABC}
    assert not any(b.startswith("bl;") for b in rebuild(term, tp))


def test_be_for_a_reference_resends_with_data():
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp._held = {ABC}
    tp.blob(1, "img", b"abc")
    assert term.bodies[-1] == f"bl;k=1;v=1;n=img;h={ABC}"
    tp._frame(f"be;k=1;n=img;h={ABC}")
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
