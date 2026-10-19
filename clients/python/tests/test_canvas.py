import base64
import json
from pathlib import Path

import pytest

from termpaper.blobs import blob_token
from test_client import connect

VECTORS = json.loads((Path(__file__).resolve().parents[3] / "fixtures" / "1338" / "canvas.json").read_text(encoding="utf-8"))


def b64(text):
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


@pytest.mark.parametrize("case", VECTORS["clients"], ids=lambda c: c["bodies"][0])
def test_helper_bodies(case):
    term, tp = connect()
    args = {k: tuple(v) if isinstance(v, list) else v for k, v in case["args"].items()}
    before = len(term.bodies)
    getattr(tp, case["call"])(**args)
    assert term.bodies[before:] == case["bodies"]


def test_definitions_replay_merged_and_in_order_on_rebuild():
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp.texture(1, 1, rows=2)
    tp.texture(1, tint=True)
    tp.texture(10, 1, grid=(2, 1))
    tp.release_texture(11)
    term.lapsed = True
    tp._beat()
    tp._service()
    assert term.bodies[-4:] == ["cv;k=2;v=1;w=8;h=8:PHA+", "td;k=2;t=1;v=1;r=2;tn", "td;k=2;t=10;v=1;g=2x1", "tx;k=2;t=11"]


def test_released_canvases_and_textures_are_not_replayed():
    term, tp = connect()
    tp.canvas(1, "<p>", w=8, h=8)
    tp.texture(1, 1)
    tp.release_canvas(1)
    tp.release_texture(1)
    term.lapsed = True
    tp._beat()
    tp._service()
    assert term.bodies[-1] == f"sc;k={tp._key};h;bc={blob_token()}"


def test_drawing_wraps_text_in_a_run():
    term, tp = connect()
    with tp.drawing(3, offset=(0, 1)):
        tp._out.write("hi")
    assert term.bodies[-2:] == ["d;k=1;t=3;o=0,1", "d;k=1"]
    assert term.text.endswith("hi")


def test_canvas_channels_are_kept_apart_from_content():
    term, tp = connect()
    got = []
    tp.on("click", got.append, item=2, canvas=True)
    tp.on("click", lambda d: got.append(("content", d)), item=2)
    tp.on("closed", lambda _: got.append("closed"), item=2, canvas=True)
    tp.canvas(2, "<p>", w=1, h=1)
    term._reply("x;k=1;v=2:" + b64('{"name":"click","data":5}'))
    term._reply("e;k=1;v=2")
    assert got == [5, "closed"]
    assert "cv:2" not in tp._cache
    tp.send(2, "go", {"a": 1}, canvas=True)
    assert term.bodies[-1] == "x;k=1;v=2:" + b64(json.dumps({"name": "go", "data": {"a": 1}}))


def test_helpers_write_nothing_without_a_scope():
    term, tp = connect(consent="n")
    before = len(term.bodies)
    tp.texture(1, 1)
    tp.pen(1)
    tp.draw_rect(1)
    tp.pen_end()
    assert term.bodies[before:] == []
