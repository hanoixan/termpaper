"""Line feed content's placement and blending (RFC 8.2 to 8.4): the keys content() sends, against
fixtures/1338/content.json, and the line feeds it prints (8.3), a replay included."""
import io
import json
from pathlib import Path

import pytest

from termpaper import Termpaper, end
from termpaper.client import reserved
from test_client import connect

VECTORS = json.loads((Path(__file__).resolve().parents[3] / "fixtures" / "1338" / "content.json").read_text(encoding="utf-8"))


def _args(raw: dict) -> dict:
    return {k: end(v["end"]) if isinstance(v, dict) else v for k, v in raw.items()}


@pytest.mark.parametrize("case", VECTORS["client"], ids=lambda c: c["name"])
def test_content_keys_and_line_feeds(case):
    out = io.StringIO()
    tp = Termpaper(interactive=False, out=out)
    tp.content(0, "<b>hi</b>", **_args(case["args"]))
    key = tp._key
    assert out.getvalue() == (
        f"\x1b]1338;sc;k={key}\x07"
        f"\x1b]1338;c;k={key};{case['keys']}:PGI+aGk8L2I+\x07" + "\n" * case["lineFeeds"]
    )


@pytest.mark.parametrize("case", VECTORS["valid"], ids=lambda c: c["name"])
def test_reserved_rows_match_the_terminal(case):
    keys = [(f.split("=", 1)[0], f.split("=", 1)[1] if "=" in f else True) for f in case["body"].split(";")[1:]]
    assert reserved(keys) == case["reserved"]


def test_end_is_sent_as_minus_n_and_none_as_a_free_side():
    out = io.StringIO()
    tp = Termpaper(interactive=False, out=out)
    tp.content(1, "x", ct=end(9), cb=end(), cl=None, reserve=False)
    assert ";i=1;cb=-0;ct=-9;cl=;nr:" in out.getvalue()


def test_a_plain_negative_number_is_refused_so_it_is_never_taken_for_end():
    _, tp = connect()
    with pytest.raises(ValueError, match="end"):
        tp.content(0, "x", cb=-9)
    with pytest.raises(ValueError):
        end(-1)
    with pytest.raises(TypeError):
        tp.content(0, "x", cb=1.5)


def test_an_old_positional_rows_names_cb():
    _, tp = connect()
    with pytest.raises(TypeError):
        tp.content(0, "x", 4)
    with pytest.raises(TypeError, match="rows"):
        tp.content(0, "x", rows=4)


def test_static_errors_and_bad_blend_values_are_refused():
    _, tp = connect()
    for kwargs in ({"ct": 5, "cb": 3}, {"ct": end(0), "cb": end(3)}, {"ct": end(2), "cb": 5}, {"cb": 1, "cl": 5, "cr": 3},
                   {"cb": 1, "mask": "x"}, {"cb": 1, "mask": 256}, {"cb": 1, "scale": "big"}, {"cb": 1, "justify": "zz"},
                   {"cb": 1, "edges": "q"}):
        with pytest.raises(ValueError):
            tp.content(0, "x", **kwargs)


def test_a_replay_prints_only_the_rows_8_3_reserves():
    term, tp = connect()
    tp.content(0, "a", cb=2)
    tp.content(1, "b", cb=end(0), reserve=False)
    written = len(term.text)
    term.lapsed = True
    tp._beat()
    tp._service()
    replay = term.text[written:]
    assert replay.count("\n") == 3
