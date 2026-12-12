"""viewer.py against a fake terminal (spec 2, 7.1)."""
import sys

import pytest

from in_process import EXAMPLES, InProcess
from pipe_terminal import make_png, python_command, run
from termpaper.blobs import blob_hash

sys.path.insert(0, str(EXAMPLES))
import viewer as module  # noqa: E402  (main() runs only as __main__)

PNG = make_png(320, 160)
SIZE = ("until", "bl;k=1;v=2"), ("event", 2, "size", {"width": 320, "height": 160})
CANVAS = [*SIZE, ("until", "dr;k=1;t=1"), ("event", 1, "drawn", {})]


@pytest.fixture
def photo(tmp_path):
    path = tmp_path / "photo.png"
    path.write_bytes(PNG)
    return path


def viewer(*args, steps=(), **kwargs):
    return run(python_command("viewer") + [str(a) for a in args], steps, **kwargs)


def payloads(result, cmd):
    return [item[3] for item in result.items if item[0] == "msg" and item[1] == cmd]


def test_text_mode_is_one_content_item_in_an_output_only_scope(photo):
    r = viewer("--mode", "text", photo)
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1", "mq;h=q1;r;c;cw;ch;dpr;cs", "c;k=KEY1;i=0;cb=19", "sc;k=KEY1;x"]
    content = payloads(r, "c")[0]
    assert content.startswith("<style>html,body{margin:0;") and '<img src="data:image/png;base64,' in content
    assert r.text.endswith("\n" * 20 + "photo.png  320x160  text\r\n\x1b[0m")


def test_canvas_mode_learns_the_size_then_shows_the_blob_by_reference(photo):
    r = viewer(photo, steps=CANVAS)
    h = blob_hash(PNG)
    assert r.code == 0, r.err
    assert r.heads == [
        "sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr",
        "cv;k=1;v=2;w=1;h=1", f"bl;k=1;v=2;n=image;h={h};t=image/png", "cx;k=1;v=2",
        "cv;k=1;v=1;w=840;h=425", f"bl;k=1;v=1;n=image;h={h};t=image/png",
        "td;k=1;t=1;v=1;r=20;c=80", "dr;k=1;t=1", "sc;k=1;x",
    ]
    blobs = payloads(r, "bl")
    assert blobs[0].startswith(f"{len(PNG)} bytes") and blobs[1] is None  # data once, then a reference
    pages = payloads(r, "cv")
    assert pages[0].startswith('<script>window.CONFIG={"probe":true};</script>\n<script>')
    assert pages[1].startswith('<script>window.CONFIG={"probe":false};</script>\n<script>')
    assert r.text.endswith("photo.png  320x160  canvas\r\n\x1b[0m")


def test_canvas_mode_keeps_its_scope_until_the_page_has_drawn(photo):
    # Ending the scope first would freeze an empty canvas.
    r = viewer(photo, steps=[*CANVAS[:3], ("pause", 0.5), CANVAS[3]])
    assert r.code == 0, r.err
    assert "sc;k=1;x" not in r.raw[:r.marks[-1]]


def test_mask_mode_draws_a_run_over_blue_cells_under_a_border_and_caption(photo):
    r = viewer("--mode", "mask", photo, steps=[*SIZE, ("until", "d;k=1\x07"), ("event", 1, "drawn", {})])
    assert r.code == 0, r.err
    assert "td;k=1;t=1;v=1;r=20;c=80;m=4" in r.heads and "dr;k=1;t=1" not in r.heads
    raw = r.quiet  # heartbeats out: one landing inside the run would break the slice
    run_text = raw[raw.index("d;k=1;t=1\x07") + len("d;k=1;t=1\x07"):raw.index("\x1b]1533;d;k=1\x07")]
    lines = run_text.split("\r\n")
    assert len(lines) == 21 and lines[-1] == ""                       # 20 rows, each ended by CR LF
    assert lines[0] == "┌" + "─" * 78 + "┐"            # the border's top
    assert lines[1] == "│\x1b[44m" + " " * 78 + "\x1b[49m│"  # blue cells inside it
    assert "│ photo.png  320x160 │" in lines[17]            # the caption box, bottom left
    assert r.text.endswith("photo.png  320x160  mask\r\n\x1b[0m")


def test_rows_sets_the_height_and_the_width_follows_the_picture(photo):
    r = viewer("--rows", "10", photo, steps=CANVAS)
    assert "td;k=1;t=1;v=1;r=10;c=40" in r.heads and "cv;k=1;v=1;w=420;h=213" in r.heads


def test_a_wide_pane_caps_the_canvas_at_4096_pixels_keeping_its_shape(photo):
    r = viewer(photo, steps=CANVAS, meta="r=24;c=500;cw=8.4;ch=17;dpr=1.25")
    assert "cv;k=1;v=1;w=4096;h=2056" in r.heads and "td;k=1;t=1;v=1;r=124;c=500" in r.heads


@pytest.mark.parametrize("mode", ["text", "canvas"])
def test_without_content_it_prints_a_plain_line(photo, mode):
    r = viewer("--mode", mode, photo, consent="n")
    assert r.code == 0, r.err
    assert not any(h.startswith(("c;", "cv;", "td;")) for h in r.heads)
    assert r.text.endswith(f"photo.png  {len(PNG)} bytes  (this terminal cannot show pictures)\r\n\x1b[0m")


def test_text_mode_while_the_pane_asks_for_consent_sends_the_picture(photo):
    # Output-only, it cannot hear the answer, but the pane holds its output until the user gives it
    # (RFC 6.7): shown on Allow; on Deny the c is ignored and only its line of text shows.
    pending, allowed = viewer("--mode", "text", photo, consent="p"), viewer("--mode", "text", photo, consent="y")
    assert pending.code == 0, pending.err
    assert any(h.startswith("c;") for h in pending.heads)
    assert (pending.heads, pending.text) == (allowed.heads, allowed.text)


def test_a_picture_the_page_cannot_decode_exits_1(photo):
    r = viewer(photo, steps=[SIZE[0], ("event", 2, "error", {"message": "bad data"})])
    assert (r.code, r.err) == (1, "viewer: cannot show photo.png: bad data\n")
    assert r.heads[-1] == "sc;k=1;x"


@pytest.mark.parametrize("args, message", [
    ([], "give an image file (viewer --help)"),
    (["--mode"], "--mode needs a value"),
    (["--mode", "film", "x.png"], "--mode must be text, canvas or mask"),
    (["--rows", "0", "x.png"], "--rows must be a whole number from 1 to 1000"),
    (["--zoom", "x.png"], "unknown option --zoom"),
    (["a.png", "b.png"], "give one image file"),
    (["notes.txt"], "notes.txt is not a picture type it knows (png, jpg, gif, webp, svg, avif, bmp)"),
    (["missing.png"], "cannot read missing.png"),
])
def test_usage_and_file_errors_exit_1_with_one_line(args, message):
    r = viewer(*args)
    assert (r.code, r.err, r.heads) == (1, f"viewer: {message}\n", [])


def test_help_prints_the_usage_and_exits_0():
    r = viewer("--help")
    assert r.code == 0 and r.text.startswith("usage: viewer [--mode text|canvas|mask] [--rows N] <image>\n")


def test_sniff_reads_png_gif_and_jpeg_sizes():
    assert module.sniff(PNG) == (320, 160)
    assert module.sniff(b"GIF89a\x40\x01\xa0\x00" + b"\x00" * 8) == (320, 160)
    jpeg = b"\xff\xd8" + b"\xff\xe0\x00\x04ab" + b"\xff\xc0\x00\x11\x08\x00\xa0\x01\x40" + b"\x00" * 12
    assert module.sniff(jpeg) == (320, 160)
    assert module.sniff(b"<svg/>") is None


def test_a_tall_picture_takes_at_most_1000_rows(tmp_path):
    path = tmp_path / "tall.png"
    path.write_bytes(make_png(1, 100000))
    r = viewer(path, steps=[("until", "bl;k=1;v=2"), ("event", 2, "size", {"width": 1, "height": 100000}),
                            ("until", "dr;k=1;t=1"), ("event", 1, "drawn", {})])
    assert r.code == 0, r.err
    assert "cv;k=1;v=1;w=2;h=4096" in r.heads and "td;k=1;t=1;v=1;r=1000;c=1" in r.heads
    t = viewer("--mode", "text", path)
    assert "c;k=KEY1;i=0;cb=999" in t.heads


def test_text_mode_gives_a_picture_of_unknown_size_12_rows(tmp_path):
    path = tmp_path / "logo.svg"
    path.write_text('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>', encoding="utf-8")
    r = viewer("--mode", "text", path)
    assert r.code == 0, r.err
    assert "c;k=KEY1;i=0;cb=11" in r.heads
    assert '<img src="data:image/svg+xml;base64,' in payloads(r, "c")[0]
    assert r.text.endswith("\n" * 12 + "logo.svg  size unknown  text\r\n\x1b[0m")


def test_rows_sets_the_height_in_text_mode(photo):
    r = viewer("--mode", "text", "--rows", "5", photo)
    assert r.code == 0, r.err
    assert "c;k=KEY1;i=0;cb=4" in r.heads and r.text.endswith("\n" * 5 + "photo.png  320x160  text\r\n\x1b[0m")


def test_an_error_from_the_real_canvas_exits_1_after_the_scope_ends(photo):
    r = viewer(photo, steps=[*SIZE, ("until", "dr;k=1;t=1"), ("event", 1, "error", {"message": "no canvas"})])
    assert (r.code, r.err) == (1, "viewer: cannot show photo.png: no canvas\n")
    assert r.heads[-1] == "sc;k=1;x" and "canvas\r\n" not in r.text


def test_control_characters_in_names_and_messages_print_as_question_marks(photo):
    r = viewer("miss\x1b[31m\x07ing.png")
    assert (r.code, r.err) == (1, "viewer: cannot read miss?[31m?ing.png\n")
    r = viewer(photo, steps=[SIZE[0], ("event", 2, "error", {"message": "bad\x1b]0;owned\x07 data"})])
    assert r.err == "viewer: cannot show photo.png: bad?]0;owned? data\n"


def test_a_name_beyond_ascii_prints_as_it_is(tmp_path):
    path = tmp_path / "café.png"
    path.write_bytes(PNG)
    r = viewer("--mode", "text", path)
    assert r.code == 0, r.err
    assert r.text.endswith("café.png  320x160  text\r\n\x1b[0m")


def short_waits(monkeypatch, kind):
    """Shortens to 1 s only the wait for `kind`, the one under test: the waits before it keep their time, so
    a slow step before it cannot time out first and fail the test on another error."""
    import _shared
    wait = _shared.Inbox.wait
    monkeypatch.setattr(_shared.Inbox, "wait",
                        lambda self, kinds, timeout=None: wait(self, kinds, timeout and 1.0 if kind in kinds else timeout))


class Stderr:
    """The program's stderr, noting what the screen showed when each line came: an error printed while
    the scope is open would leave the prompt mid-line once it ends."""

    def __init__(self, run_):
        self.run, self.lines = run_, []

    def write(self, s):
        if s.strip():
            self.lines.append((s, self.run.screen.raw.endswith("\x1b]1533;sc;k=1;x\x07")))

    def flush(self):
        pass


def timed_out(monkeypatch, photo, kind, *steps):
    short_waits(monkeypatch, kind)
    run_ = InProcess(monkeypatch, "viewer.py", str(photo))
    err = Stderr(run_)
    monkeypatch.setattr(sys, "stderr", err)
    for step in steps:
        step(run_)
    assert run_.finish() == 1
    return run_, err.lines


def test_no_size_from_the_page_in_time_exits_1_after_the_scope_ends(monkeypatch, photo):
    _, lines = timed_out(monkeypatch, photo, "size")
    assert lines == [("viewer: the terminal did not decode photo.png", True)]


def test_no_drawn_from_the_page_in_time_exits_1_after_the_scope_ends(monkeypatch, photo):
    run_, lines = timed_out(monkeypatch, photo, "drawn", lambda run_: run_.wait_for("bl;k=1;v=2"),
                            lambda run_: run_.event(2, "size", {"width": 320, "height": 160}))
    assert lines == [("viewer: the terminal did not draw photo.png", True)]
    assert "dr;k=1;t=1" in run_.screen.raw


def test_a_rebuild_draws_again_in_place_and_a_resume_at_the_cursor(monkeypatch, photo):
    run_ = InProcess(monkeypatch, "viewer.py", str(photo))
    run_.wait_for("bl;k=1;v=2")
    run_.event(2, "size", {"width": 320, "height": 160})
    first = run_.wait_for("dr;k=1;t=1")
    run_.lapse()  # the old picture is still there: move up over it
    second = run_.wait_for("dr;k=2;t=1", first)
    assert "\r\x1b[20A" in run_.screen.raw[first:second]
    run_.resume()  # after Ctrl+Z it is gone, and the shell printed below it: draw at the cursor
    third = run_.wait_for("dr;k=3;t=1", second)
    assert "\x1b[20A" not in run_.screen.raw[second:third]
    run_.event(1, "drawn", {})
    assert run_.finish() == 0


posix_only = pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")


@posix_only
@pytest.mark.parametrize("wait, kwargs", [("Waiting for you", {"consent": "p"}), ("mq;h=q1", {"silent": ["mq"]})])
def test_ctrl_c_while_it_waits_to_start_ends_it_with_no_fallback_line(photo, wait, kwargs):
    r = viewer(photo, steps=[("until", wait), ("signal", "SIGINT")], **kwargs)
    assert (r.code, r.err) == (0, "")
    assert "cannot show pictures" not in r.text and r.heads[-1] == "sc;k=1;x"


END_OF_RUN = "\x1b]1533;d;k=1\x07"


def test_ctrl_c_mid_mask_draw_ends_the_run_and_resets_the_colors(monkeypatch, photo):
    # In process, so it runs on Windows too: the screen raises as Ctrl+C would, just after the blue starts.
    import in_process
    write = in_process.Screen.write

    def interrupted(self, s):
        write(self, s)
        if s == "\x1b[44m":
            raise KeyboardInterrupt
    monkeypatch.setattr(in_process.Screen, "write", interrupted)
    run_ = InProcess(monkeypatch, "viewer.py", "--mode", "mask", str(photo))
    run_.wait_for("bl;k=1;v=2")
    run_.event(2, "size", {"width": 320, "height": 160})
    assert run_.finish() == 0
    raw = run_.screen.raw
    tail = raw[raw.index("\x1b[44m"):]
    assert tail.endswith(END_OF_RUN + "\x1b[0m\x1b]1533;sc;k=1;x\x07"), repr(tail[-200:])


INTERRUPT_MID_DRAW = r"""
import os, runpy, signal, sys

class Stdout:
    # The program's stdout: Ctrl+C (a real SIGINT) just after the blue starts.
    def __init__(self, out):
        self._out = out

    def write(self, s):
        n = self._out.write(s)
        if s == "\x1b[44m":
            self._out.flush()
            os.kill(os.getpid(), signal.SIGINT)
        return n

    def __getattr__(self, name):
        return getattr(self._out, name)

sys.stdout = Stdout(sys.stdout)
sys.argv = sys.argv[1:]
sys.path.insert(0, os.path.dirname(sys.argv[0]))  # as running it directly would: _shared beside it
runpy.run_path(sys.argv[0], run_name="__main__")
"""


@posix_only
def test_a_sigint_mid_mask_draw_ends_the_run_and_resets_the_colors(photo):
    command = python_command("viewer")
    command = [*command[:-1], "-c", INTERRUPT_MID_DRAW, command[-1], "--mode", "mask", str(photo)]
    r = run(command, [*SIZE])
    assert (r.code, r.err) == (0, "")
    raw = r.quiet
    tail = raw[raw.index("\x1b[44m"):]
    assert END_OF_RUN in tail and tail.endswith("\x1b[0m\x1b]1533;sc;k=1;x\x07"), repr(tail[-200:])
