"""The input-direction scanner (RFC 2.7) against fixtures/1338/input.json, and fuzzed."""
import json
import os
import random
import sys
from pathlib import Path

import pytest

from termpaper.stdin_reader import InputScanner, StdinReader

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "1338"
VECTORS = json.loads((FIXTURES / "input.json").read_text(encoding="utf-8"))
HEAVY = os.environ.get("TERMPAPER_FUZZ") == "heavy"


def expand(pieces):
    if isinstance(pieces, str):
        return pieces
    return "".join(p if isinstance(p, str) else p["repeat"] * p["count"] for p in pieces)


def scan(chunks):
    events = []

    def key(ch):
        if events and events[-1][0] == "key":
            events[-1][1] += ch
        else:
            events.append(["key", ch])

    scanner = InputScanner(lambda body: events.append(["frame", body]), key)
    for chunk in chunks:
        scanner.feed(chunk)
    return events


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: c["name"])
def test_input_vectors(case):
    text = expand(case["input"])
    want = [[kind, expand(value)] for kind, value in case["events"]]
    assert scan([text]) == want
    assert scan(list(text)) == want


@pytest.mark.parametrize("case", VECTORS["timed"], ids=lambda c: c["name"])
def test_timed_input_vectors(case):
    events = []

    def key(ch):
        if events and events[-1][0] == "key":
            events[-1][1] += ch
        else:
            events.append(["key", ch])

    scanner = InputScanner(lambda body: events.append(["frame", body]), key)
    for step in case["steps"]:
        if step.get("idle"):
            scanner.idle(step["at"])
        else:
            scanner.feed(step["input"], step["at"])
    assert events == case["events"]


def test_the_reader_passes_a_lone_soh_on_while_waiting_for_input(monkeypatch):
    """The reader's own wake (a read that finds nothing) gives the scanner its idle moment."""
    typed = []
    reader = StdinReader(lambda body: None, on_text=typed.append)
    reads = iter(["\x01", None, None, None, ""])
    ticks = iter(range(1000))
    monkeypatch.setattr(reader, "_read_char", lambda holding=False: next(reads))
    import termpaper.stdin_reader as sr
    monkeypatch.setattr(sr.time, "monotonic", lambda: next(ticks) * 0.05)  # 50 ms on at each look
    reader._read_frames()
    assert typed == ["\x01"]


PIECES = ["\x01", "\x011338;", "1338;", "\x07", "\x1b", "\r", "hr;k=1", ":", "AAAA", "\x7f", "é", "a", "13"]


def test_fuzz_cutting_the_input_changes_nothing():
    for seed in range(5000 if HEAVY else 300):
        r = random.Random(seed)
        text = "".join(r.choice(PIECES) if r.random() < 0.7 else chr(r.randrange(256)) for _ in range(r.randrange(1, 80)))
        whole = scan([text])
        cuts = sorted(r.sample(range(1, len(text)), min(len(text) - 1, r.randrange(0, 8)))) if len(text) > 1 else []
        parts = [text[a:b] for a, b in zip([0, *cuts], [*cuts, len(text)])]
        assert scan(parts) == whole, seed
        for kind, value in whole:
            if kind == "frame":
                assert all(0x20 <= ord(c) <= 0x7E for c in value), seed


def test_a_stray_header_never_holds_more_than_a_message():
    scanner = InputScanner(lambda body: None, lambda ch: None)
    scanner.feed("\x011338;" + "A" * 200_000)
    assert scanner.held() <= VECTORS["max"]


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX descriptor reads")
def test_an_undecodable_byte_does_not_end_the_reader(monkeypatch):
    import threading

    read_fd, write_fd = os.pipe()

    class Stdin:
        encoding = "utf-8"
        errors = "strict"

        def fileno(self):
            return read_fd

    monkeypatch.setattr(sys, "stdin", Stdin())
    got = threading.Event()
    frames = []

    def on_frame(body):
        frames.append(body)
        got.set()

    reader = StdinReader(on_frame)
    reader._stdin = None
    reader._read_char = reader._read_posix  # no raw mode: a pipe
    reader._thread = threading.Thread(target=reader._loop, daemon=True)
    reader._running = True
    reader._thread.start()
    os.write(write_fd, b"\xff\xfe junk \x011338;hr;k=1\x07")
    assert got.wait(5), "the reader stopped at a byte it could not decode"
    assert frames == ["hr;k=1"]
    reader.stop()
    os.close(write_fd)
    reader._thread.join(5)
