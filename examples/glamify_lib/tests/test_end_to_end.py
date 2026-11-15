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
META = "r=24;c=80;cw=8;ch=16;dpr=1"
TABLE = ("  PID USER      %%CPU  RSS  TIME CMD\\n"
         "  412 sean      12.5 2048  0:01 bash\\n"
         "  977 sean       3.0 8192  0:13 python3\\n"
         " 1022 sean       0.0  512  0:00 ps\\n")
PEN = r"\x1b\]1338;d;k=[^;\x07]+;t=(\d+);o=(\d+),0\x07"


def test_a_table_shows_only_as_its_view_once_its_page_is_ready():
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", f"printf '{TABLE}'; sleep 1.5"], meta=META, timeout=20,
                               steps=[("until", "\x1b]1338;cv;"), ("event", 1, "ready", {"v": 1})])
    assert result.code == 0, result.err
    heads = result.heads
    assert any(h.startswith("cv") for h in heads) and any(h.startswith("td") for h in heads), heads
    quiet = result.quiet
    # Its text went out once, inside draw runs, after the page was ready: never as plain text first.
    assert quiet.count("python3") == 1
    runs = list(re.finditer(PEN, quiet))
    assert [int(m.group(2)) for m in runs] == [0, 1, 2, 3]
    ready_at = result.marks[0]
    assert ready_at < runs[0].start() < quiet.index("python3")


def test_a_page_never_ready_still_gets_its_rows():
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", f"printf '{TABLE}'; sleep 1.5"], meta=META, timeout=20)
    assert result.code == 0, result.err
    assert result.quiet.count("python3") == 1
    assert re.search(PEN, result.quiet)


def frame(n: int) -> str:
    return ("\\033[H\\033[2J"
            f"Tasks: {20 + n} total,   1 running,  {19 + n} sleeping\\r\\n"
            "\\r\\n" + TABLE.replace("12.5", f"{10 + n}.5").replace("\\n", "\\r\\n"))


def test_a_full_screen_program_becomes_a_live_view():
    script = ("printf '\\033[?1049h'; "
              f"printf '{frame(0)}'; sleep 0.8; printf '{frame(1)}'; sleep 0.8; "
              "printf '\\033[?1049l'; echo done")
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", script], meta=META, timeout=20)
    assert result.code == 0, result.err
    heads = result.heads
    # One page for the whole screen; the second frame has the same shapes: a model, not a new page.
    assert sum(1 for h in heads if h.startswith("cv")) == 1, heads
    assert sum(1 for h in heads if h.startswith("x;")) >= 1, heads
    quiet = result.quiet
    assert "\x1b[?1049h" in quiet and "\x1b[?1049l" in quiet
    alt = quiet[quiet.index("\x1b[?1049h"):quiet.index("\x1b[?1049l")]
    assert "\x1b[2J" not in alt  # glamify drew the screen itself
    assert re.search(r"\x1b\]1338;d;k=[^;\x07]+;t=\d+;o=0,0\x07", alt)
    assert "11.5" in alt and "done" in quiet[quiet.index("\x1b[?1049l"):]


def test_a_program_redrawing_the_main_screen_keeps_its_view_live():
    # As top does: no alternate screen, a clear and a redraw every so often.
    script = f"printf '{frame(0)}'; sleep 0.8; printf '{frame(1)}'; sleep 0.8; printf '{frame(2)}'; sleep 2"
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", script], meta=META, timeout=20)
    assert result.code == 0, result.err
    heads = result.heads
    # The shapes as first found, then one live view over the whole screen once they are redrawn; every
    # later redraw is a model for that page, never a new page (which would flash).
    assert sum(1 for h in heads if h.startswith("cv")) == 2, heads
    assert sum(1 for h in heads if h.startswith("x;")) >= 1, heads
    quiet = result.quiet
    assert "\x1b[2J" not in quiet
    assert "12.5" in quiet


def test_plain_text_is_drawn_once_as_it_is():
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", "echo just some words; sleep 1"], meta=META, timeout=20)
    assert result.code == 0, result.err
    assert not any(h.startswith("cv") for h in result.heads)
    assert result.quiet.count("just some words") == 1


def test_a_program_using_termpaper_itself_hears_the_terminal():
    child = ("import sys; from termpaper import Termpaper; tp = Termpaper(); "
             "tp.content(0, '<b>hi</b>', rows=2); print('available', tp.available); tp.close()")
    result = pipe_terminal.run(GLAMIFY + [sys.executable, "-c", child], meta=META, timeout=20)
    assert result.code == 0, result.err
    # Two scopes opened, glamify's and the child's, and the child got its handshake reply through glamify.
    assert sum(1 for h in result.heads if h.startswith("sc;") and ";h" in h) == 2, result.heads
    assert "available True" in result.text
    assert any(h.startswith("c;") for h in result.heads), result.heads


def test_the_exit_status_is_the_child_s():
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", "exit 3"], meta=META, timeout=20)
    assert result.code == 3


def test_output_taller_than_the_screen_reaches_the_scrollback_in_order():
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", "for i in $(seq 1 60); do echo line-$i; done; sleep 0.5"],
                               meta=META, timeout=20)
    assert result.code == 0, result.err
    lines = re.findall(r"line-(\d+)", result.quiet)
    assert [int(n) for n in lines] == list(range(1, 61))


def test_an_animation_is_drawn_frame_by_frame_once_it_runs():
    # A spinner on a line of its own, every 30 ms: held at first like any new output, then, changing
    # again and again, drawn as it changes; never held back and coalesced.
    script = 'for i in $(seq 1 50); do printf "\rspin-%02d" $i; sleep 0.03; done; echo; sleep 0.3'
    result = pipe_terminal.run(GLAMIFY + ["sh", "-c", script], meta=META, timeout=30)
    assert result.code == 0, result.err
    shown = {int(n) for n in re.findall(r"spin-(\d\d)", result.quiet)}
    assert set(range(30, 51)) <= shown, sorted(shown)
