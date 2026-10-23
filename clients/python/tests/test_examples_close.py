"""The examples stop when the terminal ends their item: the client fires "closed"."""
import io
import re
import runpy
import sys
import time
from pathlib import Path

import termpaper
from fake_terminal import FakeTerminal

EXAMPLES = Path(__file__).resolve().parents[3] / "examples"


def test_echo_test_stops_when_its_item_is_closed(monkeypatch):
    made = []

    class FakeTermpaper(termpaper.Termpaper):
        def __init__(self, *args, **kwargs):
            term = FakeTerminal()
            term.client = self
            super().__init__(out=term, stdin=io.StringIO(""), heartbeat=None)
            made.append(self)

        def run(self):
            return None

    monkeypatch.setattr(termpaper, "Termpaper", FakeTermpaper)
    runpy.run_path(str(EXAMPLES / "echo_test.py"), run_name="__main__")
    [tp] = made
    assert not tp._stopped.is_set()
    tp._frame(f"e;k={tp._k};i=0")
    assert tp._stopped.is_set()


def _fake_client(monkeypatch, on_run):
    """Patch Termpaper to a fake-terminal-backed client; run() calls on_run(client)."""
    made = []

    class FakeTermpaper(termpaper.Termpaper):
        def __init__(self, *args, **kwargs):
            term = FakeTerminal()
            term.client = self
            super().__init__(out=term, stdin=io.StringIO(""), heartbeat=None)
            made.append(self)

        def run(self):
            on_run(self)

    monkeypatch.setattr(termpaper, "Termpaper", FakeTermpaper)
    return made


def _close_item_0(tp):
    tp._frame(f"e;k={tp._k};i=0")


def _blocking_run_stops_on_close(monkeypatch, name):
    """run() would block until stop(): close item 0, then require that run() would return."""
    def on_run(tp):
        assert not tp._stopped.is_set()
        _close_item_0(tp)
        assert tp._stopped.is_set(), f"{name}: run() would keep blocking after the item was closed"

    made = _fake_client(monkeypatch, on_run)
    runpy.run_path(str(EXAMPLES / name), run_name="__main__")
    assert len(made) == 1


def _sleep_loop_stops_on_close(monkeypatch, name, patches=()):
    """The first sleep sees the item closed; a second sleep means the loop did not stop."""
    sleeps = []

    def fake_sleep(seconds):
        sleeps.append(seconds)
        assert len(sleeps) == 1, f"{name}: still looping after the item was closed"
        _close_item_0(made[0])

    made = _fake_client(monkeypatch, lambda tp: None)
    monkeypatch.setattr(time, "sleep", fake_sleep)
    namespace = runpy.run_path(str(EXAMPLES / name), run_name="example")
    # run_path gives back a copy of the module's globals: main looks names up in its own.
    main = namespace["main"]
    main.__globals__.update(patches)
    main()
    assert sleeps == [1.0]
    assert made[0]._closed  # tp.close() ran


def test_sysmon_stops_when_its_item_is_closed(monkeypatch):
    _sleep_loop_stops_on_close(monkeypatch, "sysmon.py", [
        ("memory_percent", lambda: 40.0),
        ("cpu_sampler", lambda: (lambda: 10.0)),
    ])


def test_resume_stops_when_its_item_is_closed(monkeypatch):
    _sleep_loop_stops_on_close(monkeypatch, "resume.py")


def test_cube_stops_when_its_item_is_closed(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["cube.py"])
    made = _fake_client(monkeypatch, lambda tp: (
        _close_item_0(tp),
        _assert_stopped(tp, "cube.py"),
    ))
    namespace = runpy.run_path(str(EXAMPLES / "cube.py"), run_name="example")
    namespace["main"]()
    assert made[0]._closed


def _assert_stopped(tp, name):
    assert tp._stopped.is_set(), f"{name}: run() would keep blocking after the item was closed"


def test_drop_demo_stops_when_its_item_is_closed(monkeypatch):
    _blocking_run_stops_on_close(monkeypatch, "drop_demo.py")


def test_imgdrop_stops_when_its_item_is_closed(monkeypatch):
    _blocking_run_stops_on_close(monkeypatch, "imgdrop.py")


def test_no_example_listens_for_the_never_fired_close_event():
    offenders = [
        f"{path.name}:{n}"
        for path in sorted(EXAMPLES.rglob("*.py"))
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1)
        if re.search(r"""\.on\(\s*["']close["']""", line)
    ]
    assert offenders == []
