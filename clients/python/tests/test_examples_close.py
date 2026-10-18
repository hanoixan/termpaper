"""The examples stop when the terminal ends their item: the client fires "closed"."""
import io
import re
import runpy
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


def test_no_example_listens_for_the_never_fired_close_event():
    offenders = [
        f"{path.name}:{n}"
        for path in sorted(EXAMPLES.rglob("*.py"))
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1)
        if re.search(r"""\.on\(\s*["']close["']""", line)
    ]
    assert offenders == []
