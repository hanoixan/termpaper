"""The line feed placement examples (RFC 8.2 to 8.4): each sends its content with the keys its docstring
describes, to a fake terminal, in-process."""
import importlib.util
import io
import sys
from pathlib import Path

import pytest

from test_client import connect

EXAMPLES = Path(__file__).resolve().parents[3] / "examples"

CASES = {
    "footer": "c;k={k};i=0;cb=-0;ct=-2;nr;ov;l=r",
    "backdrop": "c;k={k};i=0;cb=-0;nr;ac=kmw",
    "badge": "c;k={k};i=0;cb=;cl=;nr;ov",
    "fitted": "c;k={k};i=0;cb=5;a=fit;j=lc",
    "masked": "c;k={k};i=0;cb=2;nr;m=d",
    "nofg": "c;k={k};i=0;cb=3;cl=4;cr=40;nf",
    "tinted": "c;k={k};i=0;cb=2;cr=39;nr;tn",
    "longlog": "c;k={k};i=0;cb=-0;nr",
}


def load(name):
    spec = importlib.util.spec_from_file_location(f"example_{name}", EXAMPLES / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("name", sorted(CASES))
def test_example_sends_its_placement(name, monkeypatch):
    term, tp = connect()
    module = load(name)
    monkeypatch.setattr(module, "Termpaper", lambda *a, **k: tp)
    if hasattr(module, "time"):
        monkeypatch.setattr(module.time, "sleep", lambda s: None)
    monkeypatch.setattr(sys, "stdout", io.StringIO())
    module.main()
    contents = [b.split(":", 1)[0] for b in term.bodies if b.startswith("c;")]
    want = CASES[name].format(k=tp._k or term.live or "")
    assert contents and contents[0].startswith(want.rsplit(";k=", 1)[0])
    assert contents[0].split(";", 2)[2] == want.split(";", 2)[2]
