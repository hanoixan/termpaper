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


def test_base62_refuses_a_negative_number():
    with pytest.raises(ValueError):
        base62(-1)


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


# ---- the test terminal against the terminal-side scripts ------------------------------------------
# FakeTerminal plays Termpaper for the client tests, so it must answer as scopes.json says Termpaper
# does: the same replies, the same hashes, nothing for what the grammars refuse (RFC 2.5, 11.1).

class _Replies:
    def __init__(self):
        self.got = []

    def _frame(self, body):
        self.got.append(body)


@pytest.mark.parametrize("script", load("scopes"), ids=lambda s: s["name"])
def test_fake_terminal_plays_the_scope_scripts(script):
    from fake_terminal import FakeTerminal
    term = FakeTerminal(script["consent"], shorts=list(script.get("draws", [])))
    term.meta = ""  # reply with only what mq asked for
    term.client = _Replies()
    for step in script["steps"]:
        term.now = step["at"]
        if "consent" in step:
            term.consent = step["consent"]
            continue
        term.write(f"\x1b]1338;{step['send']}\x07")
        assert term.client.got == step["replies"], step
        term.client.got.clear()
