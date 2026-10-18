"""The canvas visual checks (examples/canvas) against FakeTerminal."""
import io
import sys
import threading
import time
from pathlib import Path

import pytest

import termpaper
from fake_terminal import FakeTerminal

CANVAS = Path(__file__).resolve().parents[3] / "examples" / "canvas"
sys.path.insert(0, str(CANVAS))
import _common  # noqa: E402


def fake_termpaper(monkeypatch, consent):
    """Make _common.start() connect to a FakeTerminal; returns (made, term)."""
    made = []
    term = FakeTerminal(consent)

    class FakeTermpaper(termpaper.Termpaper):
        def __init__(self, *args, **kwargs):
            term.client = self
            made.append(self)
            super().__init__(out=term, stdin=io.StringIO(""), heartbeat=None)

    monkeypatch.setattr(_common, "Termpaper", FakeTermpaper)
    monkeypatch.setattr(_common, "DRY_RUN", None)
    return made, term


def decide_later(made, term, consent):
    """The user clicks Allow or Deny; the heartbeat thread hears it."""
    def run():
        deadline = time.monotonic() + 2
        while not made and time.monotonic() < deadline:
            time.sleep(0.01)
        time.sleep(0.1)  # start() is waiting by now
        tp = made[0]
        term.consent = consent
        tp._beat()
        tp._service()
    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return thread


def test_start_waits_for_allow_then_returns_the_reopened_scope(monkeypatch, capsys):
    made, term = fake_termpaper(monkeypatch, "p")
    decider = decide_later(made, term, "y")
    tp = _common.start()
    decider.join(2)
    assert "Waiting for you to allow content (click Allow on the bar)" in capsys.readouterr().out
    assert tp.consent == "y" and tp._k == "2"
    tp.canvas(1, "<p>x</p>", 8, 8)
    assert term.bodies[-1].startswith("cv;k=2;")


def test_start_exits_quietly_when_content_is_denied(monkeypatch, capsys):
    made, term = fake_termpaper(monkeypatch, "p")
    decide_later(made, term, "n")
    with pytest.raises(SystemExit) as exited:
        _common.start()
    assert exited.value.code == 0
    out = capsys.readouterr().out
    assert "Waiting for you to allow content" in out
    assert "Content was denied; nothing to show." in out
    assert not any(b.startswith(("cv;", "td;", "dr;")) for b in term.bodies)


def test_start_does_not_wait_when_content_is_already_allowed(monkeypatch, capsys):
    made, term = fake_termpaper(monkeypatch, "y")
    tp = _common.start()
    assert tp.consent == "y"
    assert "Waiting" not in capsys.readouterr().out


def test_start_says_denied_when_the_pane_already_refused(monkeypatch, capsys):
    fake_termpaper(monkeypatch, "n")  # the handshake is refused with cs=n
    with pytest.raises(SystemExit) as exited:
        _common.start()
    assert exited.value.code == 0
    out = capsys.readouterr().out
    assert "Content was denied; nothing to show." in out
    assert "No Termpaper handshake reply" not in out
