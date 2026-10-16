import json
from pathlib import Path

import pytest

from termpaper.fnv import BASIS, fnv_hex, fnv_update
from termpaper.key import base62, make_key
from termpaper.wire import body, parse

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "1338"


def load(name):
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", load("fnv")["single"])
def test_fnv_single(case):
    assert fnv_hex(fnv_update(BASIS, case["text"])) == case["hash"]


@pytest.mark.parametrize("chain", load("fnv")["chains"])
def test_fnv_chain(chain):
    h = BASIS
    for message, expected in zip(chain["messages"], chain["hashes"]):
        h = fnv_update(h, message)
        assert fnv_hex(h) == expected


@pytest.mark.parametrize("case", load("keys")["keys"])
def test_keys(case):
    assert make_key(pid=case["pid"], bits=case["bits"], rnd=case["random"]) == case["key"]


@pytest.mark.parametrize("case", load("keys")["base62"])
def test_base62(case):
    assert base62(case["n"], case["width"]) == case["text"]


@pytest.mark.parametrize("case", load("wire")["parse"])
def test_parse(case):
    assert parse(case["body"]) == (case["cmd"], case["keys"], case["payload"])


@pytest.mark.parametrize("case", load("wire")["malformed"])
def test_malformed(case):
    assert parse(case["body"]) is None


@pytest.mark.parametrize("case", load("wire")["encodeOutput"])
def test_encode_output(case):
    keys = [tuple(k) for k in case["keys"]]
    assert "\x1b]1338;" + body(case["cmd"], keys, case["payload"]) + "\x07" == case["wire"]
