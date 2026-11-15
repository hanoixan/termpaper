"""glamify against the client tests' fake terminal (clients/python/tests/pipe_terminal.py): its child in a
real pty, its output parsed as Termpaper parses it. POSIX only (the pty)."""
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "clients" / "python" / "tests"))
sys.path.insert(0, str(ROOT / "clients" / "python" / "src"))

pipe_terminal = pytest.importorskip("pipe_terminal")
pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="the child's pty is POSIX here")

GLAMIFY = [sys.executable, "-X", "utf8", str(ROOT / "examples" / "glamify.py"), "--"]
TABLE = ("  PID USER      %%CPU  RSS  TIME CMD\\n"
         "  412 sean      12.5 2048  0:01 bash\\n"
         "  977 sean       3.0 8192  0:13 python3\\n"
         " 1022 sean       0.0  512  0:00 ps\\n")


def test_a_table_is_drawn_again_over_its_own_text():
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", f"printf '{TABLE}'; sleep 1.5"],
                               meta="r=24;c=80;cw=8;ch=16;dpr=1", timeout=20)
    assert result.code == 0, result.err
    heads = result.heads
    assert any(h.startswith("cv") for h in heads), heads
    assert any(h.startswith("td") for h in heads), heads
    quiet = result.quiet
    # The child's text went out as it was, then once more inside draw runs, row by row.
    assert quiet.count("python3") == 2
    runs = re.findall(r"\x1b\]1338;d;k=[^;\x07]+;t=(\d+);o=(\d+),0\x07", quiet)
    assert [int(o) for _, o in runs] == [0, 1, 2, 3]


def frame(n: int) -> str:
    return ("\\033[H\\033[2J"
            f"Tasks: {20 + n} total,   1 running,  {19 + n} sleeping\\r\\n"
            "\\r\\n" + TABLE.replace("12.5", f"{10 + n}.5").replace("\\n", "\\r\\n"))


def test_a_full_screen_program_becomes_a_live_view():
    script = ("printf '\\033[?1049h'; "
              f"printf '{frame(0)}'; sleep 0.8; printf '{frame(1)}'; sleep 0.8; "
              "printf '\\033[?1049l'; echo done")
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", script], meta="r=24;c=80;cw=8;ch=16;dpr=1", timeout=20)
    assert result.code == 0, result.err
    heads = result.heads
    # The second frame has the same shapes: the page hears the new model instead of being drawn again.
    assert sum(1 for h in heads if h.startswith("cv")) == 1, heads
    quiet = result.quiet
    assert "\x1b[?1049h" in quiet and "\x1b[?1049l" in quiet
    # The child's own clear never reached the terminal: glamify drew the screen itself, in draw runs.
    alt = quiet[quiet.index("\x1b[?1049h"):quiet.index("\x1b[?1049l")]
    assert "\x1b[2J" not in alt
    assert re.search(r"\x1b\]1338;d;k=[^;\x07]+;t=\d+;o=0,0\x07", alt)
    assert "11.5" in alt and "done" in quiet[quiet.index("\x1b[?1049l"):]


def test_a_program_redrawing_the_main_screen_keeps_its_view_live():
    # As top does: no alternate screen, a clear and a redraw every so often.
    script = f"printf '{frame(0)}'; sleep 0.8; printf '{frame(1)}'; sleep 0.8; printf '{frame(2)}'; sleep 2"
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", script], meta="r=24;c=80;cw=8;ch=16;dpr=1", timeout=20)
    assert result.code == 0, result.err
    heads = result.heads
    # One canvas for the shapes as first passed through, one live view over the whole screen once top
    # redraws them; every later redraw is a model for that page, never a new page (which would flash).
    assert sum(1 for h in heads if h.startswith("cv")) == 2, heads
    # The redraws reached the page as new models, and the cells were drawn again inside draw runs.
    assert sum(1 for h in heads if h.startswith("x;")) >= 1, heads
    quiet = result.quiet
    assert quiet.count("\x1b[2J") == 1  # only the first frame passed through
    assert "12.5" in quiet


def test_plain_text_is_left_alone():
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", "echo just some words; sleep 1"],
                               meta="r=24;c=80;cw=8;ch=16;dpr=1", timeout=20)
    assert result.code == 0, result.err
    assert not any(h.startswith("cv") for h in result.heads)
    assert result.quiet.count("just some words") == 1


def test_the_exit_status_is_the_child_s():
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", "exit 3"], meta="r=24;c=80;cw=8;ch=16;dpr=1", timeout=20)
    assert result.code == 3
