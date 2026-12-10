"""The examples stop when the terminal ends their item: the client fires "closed". The curated examples are
checked through their pipes (test_example_*.py); here, that none listens for the never-fired "close"."""
import re
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parents[3] / "examples"


def test_no_example_listens_for_the_never_fired_close_event():
    offenders = [
        f"{path.name}:{n}"
        for path in sorted(EXAMPLES.rglob("*.py"))
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1)
        if re.search(r"""\.on\(\s*["']close["']""", line)
    ]
    assert offenders == []
