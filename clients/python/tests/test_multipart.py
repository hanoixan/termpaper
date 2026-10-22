"""Multipart messages (RFC 3.6): assembling input from the terminal, against fixtures/1338/multipart.json,
and sending output in parts."""
import base64
import json
import os
import random
from pathlib import Path

import pytest

from termpaper.wire import PART_BUDGET, PartAssembler, message_bodies, parse

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "1338"
CASES = json.loads((FIXTURES / "multipart.json").read_text(encoding="utf-8"))
HEAVY = os.environ.get("TERMPAPER_FUZZ") == "heavy"


def expand(pieces):
    """Text, or a list of text and {repeat, count} runs."""
    if pieces is None or isinstance(pieces, str):
        return pieces
    return "".join(p if isinstance(p, str) else p["repeat"] * p["count"] for p in pieces)


# The client assembles input: every case but those bounded by the output direction's framing.
@pytest.mark.parametrize("case", [c for c in CASES if c.get("direction") != "output"], ids=lambda c: c["name"])
def test_multipart_vectors(case):
    a = PartAssembler()
    done = []
    for step in case["steps"]:
        text = expand(step["body"])
        cmd, keys, payload = parse(text)
        whole = a.add(cmd, keys, payload, step["at"], len(text))
        if whole is not None:
            done.append({"cmd": whole[0], "keys": whole[1], "payload": whole[2]})
    want = [{**m, "payload": expand(m["payload"])} for m in case["complete"]]
    assert done == want
    assert all(list(d["keys"]) == list(c["keys"]) for d, c in zip(done, want))


def test_bodies_mark_first_middle_and_last_parts():
    data = os.urandom(PART_BUDGET * 2)  # three parts, random bytes do not compress
    bodies = message_bodies("x", [("k", "1"), ("i", "2"), ("y", "3")], data, compress=False)
    assert [b.split(":")[0] for b in bodies] == ["x;k=1;i=2;y=3;p", "x;k=1;i=2;q;p", "x;k=1;i=2;q"]
    a = PartAssembler()
    results = [a.add(*parse(b), 0, len(b)) for b in bodies]
    assert results[:2] == [None, None]
    assert base64.b64decode(results[2][2]) == data
    for b in bodies[:-1]:
        payload = b.split(":", 1)[1]
        assert len(payload) % 4 == 0 and "=" not in payload


def test_fuzz_random_parts_never_raise_and_hold_little():
    pieces = ["p", "q", "i=0", "i=1", "v=0", "k=1", "k=2", "z", "h=3"]
    payloads = ["", "AAAA", "AA==", "AAA", "QUJD" * 10]
    for seed in range(5000 if HEAVY else 300):
        r = random.Random(seed)
        a = PartAssembler()
        for n in range(r.randrange(1, 30)):
            keys = {p.split("=")[0]: (p.split("=")[1] if "=" in p else True) for p in r.sample(pieces, r.randrange(0, 5))}
            a.add(r.choice(["c", "x", "cv", "bl", "hb"]), keys, r.choice(payloads + [None]), n * r.randrange(0, 6000), 64)
            assert len(a._transfers) <= 64
