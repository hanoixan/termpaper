"""The canvas visual checks (examples/canvas) against FakeTerminal."""
import io
import re
import runpy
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


# ---- redrawing after a rebuild ------------------------------------------------
# A rebuild replays canvases and textures, but not draw runs (d, dr): the scripts
# have to bind their cells again, in the same place.

OSC, BEL = "\x1b]1338;", "\x07"


class Recorder(FakeTerminal):
    """A FakeTerminal that is also the script's stdout, keeping everything in order."""

    def __init__(self, consent="y"):
        super().__init__(consent)
        self.raw = ""

    def write(self, s):
        self.raw += s
        super().write(s)


def run_script(monkeypatch, name, on_wait=None):
    term = Recorder()
    made = []

    class FakeTermpaper(termpaper.Termpaper):
        def __init__(self, *args, **kwargs):
            term.client = self
            made.append(self)
            super().__init__(out=term, stdin=io.StringIO(""), heartbeat=None)

        def run(self):
            if on_wait:
                on_wait(self, term)

    monkeypatch.setattr(_common, "Termpaper", FakeTermpaper)
    monkeypatch.setattr(_common, "DRY_RUN", None)
    monkeypatch.setattr(sys, "stdout", term)
    runpy.run_path(str(CANVAS / name), run_name="__main__")
    return term, made[0]


def lapse(tp, term):
    """The scope lapses (say the program was suspended); the heartbeat notices and rebuilds."""
    term.lapsed = True
    tp._beat()
    tp._service()


def after_reopen(term):
    """Everything sent after the rebuild reopened the scope (the second sc;…;h)."""
    opens = [m.start() for m in re.finditer(re.escape(OSC) + r"sc;k=[0-9A-Za-z]+;h;bc=[A-Za-z0-9_-]+" + BEL, term.raw)]
    assert len(opens) >= 2, "no rebuild happened"
    return term.raw[opens[1]:]


def test_animate_binds_its_rectangle_again_in_place_after_a_rebuild(monkeypatch):
    term, tp = run_script(monkeypatch, "animate.py", on_wait=lapse)
    rest = after_reopen(term)
    # back up over the 8-row rectangle and the line under it, redraw, come back down
    redraw = "\r\x1b[9A" + OSC + "dr;k=2;t=1" + BEL + "\x1b[1B"
    assert redraw in rest


def test_nine_canvases_binds_every_bar_again_in_place_after_a_rebuild(monkeypatch):
    monkeypatch.setattr(time, "sleep", lambda s: None)
    term, tp = run_script(monkeypatch, "nine_canvases.py", on_wait=lapse)
    rest = after_reopen(term)
    bars = "".join(OSC + f"dr;k=2;t={i}" + BEL for i in range(1, 10))
    assert "\r\x1b[19A" + bars + "\x1b[1B" in rest


def test_die_mid_run_reopens_its_draw_run_after_a_rebuild(monkeypatch):
    import os

    term_box = []
    calls = []

    def sleep(seconds):
        calls.append(seconds)
        if len(calls) == 1:
            lapse(term_box[0].client, term_box[0])
        else:
            raise KeyboardInterrupt

    monkeypatch.setattr(time, "sleep", sleep)
    monkeypatch.setattr(os, "_exit", lambda code: (_ for _ in ()).throw(SystemExit(code)))
    original = Recorder.__init__

    def remember(self, *args, **kwargs):
        original(self, *args, **kwargs)
        term_box.append(self)
    monkeypatch.setattr(Recorder, "__init__", remember)
    with pytest.raises(SystemExit):
        run_script(monkeypatch, "die_mid_run.py")
    rest = after_reopen(term_box[0])
    assert OSC + "d;k=2;t=1" + BEL in rest  # the run is open again in the new scope
    assert rest.index(OSC + "d;k=2;t=1" + BEL) < rest.index("line 2")


def test_nine_canvases_lets_each_canvas_draw_before_making_the_next(monkeypatch):
    # Made in a tight loop, canvas 1 hit the live limit before its first frame
    # and showed nothing; paced, it freezes on a frame it has drawn.
    terms = []
    original = Recorder.__init__

    def remember(self, *args, **kwargs):
        original(self, *args, **kwargs)
        terms.append(self)
    monkeypatch.setattr(Recorder, "__init__", remember)

    def sleep(seconds):
        terms[0].raw += f"<sleep {seconds}>"
    monkeypatch.setattr(time, "sleep", sleep)
    term, tp = run_script(monkeypatch, "nine_canvases.py")
    raw = term.raw
    for i in range(1, 9):
        drawn = raw.index(OSC + f"dr;k=1;t={i}" + BEL)
        made_next = raw.index(OSC + f"cv;k=1;v={i + 1};")
        pauses = [float(p) for p in __import__("re").findall(r"<sleep ([0-9.]+)>", raw[drawn:made_next])]
        assert sum(pauses) >= 0.5, f"canvas {i + 1} made {sum(pauses)} s after canvas {i} was drawn"
    assert "freezes showing its last frame" in raw


def test_start_explains_when_the_terminal_stops_answering_after_allow(monkeypatch, capsys):
    import termpaper.client

    monkeypatch.setattr(termpaper.client, "REPLY_TIMEOUT_S", 0.1)
    made, term = fake_termpaper(monkeypatch, "p")
    handle = term._handle
    opened = []

    def handle_first_scope_only(body):
        if body.startswith("sc;") and "h" in body.split(";"):
            opened.append(body)
            if len(opened) > 1:
                return  # the rebuild's handshake gets no reply
        handle(body)
    term._handle = handle_first_scope_only
    decide_later(made, term, "y")
    with pytest.raises(SystemExit) as exited:
        _common.start()
    assert exited.value.code == 1
    assert "stopped answering" in capsys.readouterr().out


def _has_audio(bodies, cmd):
    return any(b.startswith(cmd + ";") and "AudioContext" in _decoded(b) for b in bodies)


@pytest.mark.parametrize("name, sent", [
    ("paint.py", lambda bodies: any(b.startswith("td;") and "in" in b.partition(":")[0].split(";") for b in bodies)),
    ("blob_image.py", lambda bodies: any(b.startswith("bl;") for b in bodies)),
    ("draw_html.py", lambda bodies: any(b.startswith("cv;") and "drawHTML" in _decoded(b) for b in bodies)),
    ("sound.py", lambda bodies: _has_audio(bodies, "cv") and _has_audio(bodies, "c")),
])
def test_the_b2_live_scripts_run(monkeypatch, name, sent):
    """Each B2 live-check script starts, sends what it should, and waits (spec 6.3)."""
    monkeypatch.setattr(sys, "argv", [name])
    term, _ = run_script(monkeypatch, name)
    assert sent(term.bodies), term.bodies


def test_paint_binds_its_area_again_in_place_after_a_rebuild(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["paint.py"])
    term, tp = run_script(monkeypatch, "paint.py", on_wait=lapse)
    rest = after_reopen(term)
    # back up over the 10 rows and bind them again
    assert "\r\x1b[10A" + OSC + "d;k=2;t=1" + BEL + "." * 60 in rest


def test_video_script_sends_the_given_file_as_a_blob(monkeypatch, tmp_path):
    clip = tmp_path / "clip.mp4"
    clip.write_bytes(b"not really a video")
    monkeypatch.setattr(sys, "argv", ["video.py", str(clip)])
    term, _ = run_script(monkeypatch, "video.py")
    assert any(b.startswith("bl;") and ";t=video/mp4" in b for b in term.bodies), term.bodies


def test_video_script_says_so_when_the_file_is_missing(monkeypatch, tmp_path):
    terms = []
    original = Recorder.__init__

    def remember(self, *args, **kwargs):
        original(self, *args, **kwargs)
        terms.append(self)
    monkeypatch.setattr(Recorder, "__init__", remember)
    monkeypatch.setattr(sys, "argv", ["video.py", str(tmp_path / "nope.mp4")])
    with pytest.raises(SystemExit) as exited:
        run_script(monkeypatch, "video.py")
    assert exited.value.code == 1
    assert "Video file not found" in terms[0].raw


def _decoded(body):
    """A message body's payload, decoded when it is Base64 text (and gunzipped when it has z)."""
    import base64
    import gzip
    head, _, payload = body.partition(":")
    try:
        data = base64.b64decode(payload)
        return (gzip.decompress(data) if "z" in head.split(";") else data).decode("utf-8", "replace")
    except (ValueError, OSError):
        return ""


def test_paint_mouse_turns_reporting_on_reads_reports_and_turns_it_off(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["paint.py", "--mouse"])

    def press(tp, term):
        for ch in "\x1b[<0;12;5M":
            tp._text(ch)

    term, tp = run_script(monkeypatch, "paint.py", on_wait=press)
    on, off = "\x1b[?1000h\x1b[?1006h", "\x1b[?1000l\x1b[?1006l"
    # The client owns the modes (terminal_modes): off while stopped (Ctrl+Z) and at close.
    assert tp._modes == (on, off)
    assert off not in term.raw
    tp.close()
    assert term.raw.index(on) < term.raw.index("program got mouse press at 5,12") < term.raw.index(off)


def test_paint_without_mouse_leaves_reporting_alone(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["paint.py"])
    term, _ = run_script(monkeypatch, "paint.py")
    assert "\x1b[?1000" not in term.raw


def test_the_reader_passes_text_outside_frames_to_on_text():
    import io
    from termpaper.stdin_reader import StdinReader
    got = []
    reader = StdinReader(lambda body: got.append(("frame", body)), stdin=io.StringIO("ab\x011338;x\x07c"), on_text=lambda ch: got.append(ch))
    reader.start()
    reader._thread.join(2)
    assert got == ["a", "b", ("frame", "x"), "c"]


def test_a_failing_on_text_callback_does_not_stop_the_reader(capsys):
    import io
    from termpaper.stdin_reader import StdinReader
    got = []

    def on_text(ch):
        if ch == "a":
            raise RuntimeError("bad callback")
        got.append(ch)
    reader = StdinReader(lambda body: got.append(("frame", body)), stdin=io.StringIO("ab\x011338;x\x07c"), on_text=on_text)
    reader.start()
    reader._thread.join(2)
    assert got == ["b", ("frame", "x"), "c"]
    assert "bad callback" in capsys.readouterr().err


def test_on_input_is_off_until_set():
    from test_client import connect
    _, tp = connect()
    assert tp._input_cb is None
    tp._text("x")  # nothing to call


WAITING = sorted(p.name for p in CANVAS.glob("*.py") if "wait(tp)" in p.read_text(encoding="utf-8"))


@pytest.mark.parametrize("name", WAITING)
def test_every_waiting_script_that_binds_cells_binds_them_again_after_a_rebuild(monkeypatch, tmp_path, name):
    """A rebuild (say after Ctrl+Z and fg) replays canvases and textures but not draw runs:
    a script still showing its picture has to send d or dr again in the new scope."""
    argv = [name]
    if name == "video.py":
        clip = tmp_path / "clip.mp4"
        clip.write_bytes(b"not really a video")
        argv.append(str(clip))
    monkeypatch.setattr(sys, "argv", argv)
    monkeypatch.setattr(time, "sleep", lambda s: None)
    waited = []

    def on_wait(tp, term):
        waited.append(True)
        lapse(tp, term)
    term, _ = run_script(monkeypatch, name, on_wait=on_wait)
    assert waited, f"{name} never waited"
    if not any(b.startswith("td;") for b in term.bodies):
        pytest.skip(f"{name} binds no cells")
    rest = after_reopen(term)
    assert re.search(re.escape(OSC) + r"dr?;k=2;", rest), f"{name} does not draw again after a rebuild"


@pytest.mark.parametrize("platform, default", [
    ("win32", r"C:\Users\Sean\Downloads\Big_Buck_Bunny_720_10s_5MB.mp4"),
    ("linux", "/mnt/c/Users/Sean/Downloads/Big_Buck_Bunny_720_10s_5MB.mp4"),
])
def test_video_script_default_clip_suits_the_platform(monkeypatch, platform, default):
    terms = []
    original = Recorder.__init__

    def remember(self, *args, **kwargs):
        original(self, *args, **kwargs)
        terms.append(self)
    monkeypatch.setattr(Recorder, "__init__", remember)
    monkeypatch.setattr(sys, "argv", ["video.py"])
    monkeypatch.setattr(sys, "platform", platform)
    monkeypatch.setattr(Path, "is_file", lambda self: False)
    with pytest.raises(SystemExit):
        run_script(monkeypatch, "video.py")
    assert f"Video file not found: {Path(default)}" in terms[0].raw


def test_sound_checklist_starts_by_unmuting_the_window(monkeypatch):
    """New windows start muted, and a muted window shows no icons: the first check
    can only pass once Mute Window Audio is unchecked."""
    monkeypatch.setattr(sys, "argv", ["sound.py"])
    term, _ = run_script(monkeypatch, "sound.py")
    checks = term.raw[term.raw.index("EXPECT:"):]
    first = checks.split("\n  - ")[1]
    assert "Mute Window Audio" in first and "uncheck" in first.lower(), first
    assert first.lower().index("uncheck") < first.index("🔊")  # unmute before looking for the icons


def resume(tp, term):
    """Ctrl+Z, then fg: the scope ended at the stop, and the service thread rebuilds (spec 1.4)."""
    tp._k = None
    tp._suspended = True
    tp._resumed.set()
    tp._service()


def test_after_ctrl_z_and_fg_a_script_draws_again_at_the_cursor(monkeypatch):
    term, tp = run_script(monkeypatch, "animate.py", on_wait=resume)
    rest = after_reopen(term)
    assert OSC + "dr;k=2;t=1" + BEL in rest
    assert "\x1b[9A" not in rest  # 9 = animate.py's 8 rows + 1 line under; not moved up over the old picture, which is gone


def test_disappear_shows_both_pages_with_l_r_and_ends_its_scope(monkeypatch):
    monkeypatch.setattr(time, "sleep", lambda s: None)
    monkeypatch.setattr(sys, "argv", ["disappear.py"])
    term, tp = run_script(monkeypatch, "disappear.py")
    heads = [b.split(":")[0] for b in term.bodies]
    assert "c;k=1;i=0;cb=2;l=r" in heads
    assert "cv;k=1;v=1;w=64;h=64;l=r" in heads
    assert any(b.startswith("x;k=1;i=0:") for b in term.bodies)  # the progress
    assert term.bodies[-1] == "sc;k=1;x"
    assert term.raw.endswith("done\r\n")


def test_disappear_and_the_checklist_say_to_press_escape_before_ctrl_z(monkeypatch):
    # The progress bar takes the keyboard when it loads: Ctrl+Z would go to the page.
    monkeypatch.setattr(time, "sleep", lambda s: None)
    monkeypatch.setattr(sys, "argv", ["disappear.py"])
    term, tp = run_script(monkeypatch, "disappear.py")
    expect = term.raw
    assert expect.index("Escape") < expect.index("Ctrl+Z")
    readme = (CANVAS / "README.md").read_text(encoding="utf-8")
    checklist = readme[readme.index("## Lifetime checks (B3)"):]
    step = checklist[checklist.index("disappear.py"):]
    assert step.index("Escape") < step.index("On Ctrl+Z")


def test_the_canvas_readme_and_scripts_have_no_control_characters():
    for name in ("README.md", "disappear.py", "_common.py"):
        text = (CANVAS / name).read_text(encoding="utf-8")
        assert not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", text), name
