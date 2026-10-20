"""player.py against a fake terminal (spec 4, 7.1)."""
import base64
import json
import sys

import pytest

from example_scenarios import PLAYER_START as START
from example_scenarios import PLAYER_TIME as TIME
from in_process import EXAMPLES, InProcess
from pipe_terminal import CLIP, python_command, run
from termpaper.blobs import blob_hash

posix_only = pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")
CLOSED = "\x1b]1338;sc;k=1;x\x07"


@pytest.fixture
def module(monkeypatch):
    """player.py as a module (main() runs only as __main__)."""
    monkeypatch.syspath_prepend(str(EXAMPLES))
    import player
    return player


@pytest.fixture
def clip(tmp_path):
    path = tmp_path / "clip.webm"
    path.write_bytes(CLIP)
    return path


def player(*args, steps=(), **kwargs):
    return run(python_command("player") + [str(a) for a in args], steps, **kwargs)


def sent(result):
    return [json.loads(item[3]) for item in result.items if item[0] == "msg" and item[1] == "x"]


def payloads(result, cmd):
    return [item[3] for item in result.items if item[0] == "msg" and item[1] == cmd]


def test_the_video_is_probed_then_shown_two_thirds_of_the_pane_high(clip):
    r = player(clip, steps=[*START, ("keys", "q")])
    h = blob_hash(CLIP)
    assert r.code == 0, r.err
    assert r.heads == [
        "sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr",
        "cv;k=1;v=2;w=1;h=1", f"bl;k=1;v=2;n=video;h={h};t=video/webm", "cx;k=1;v=2",
        "cv;k=1;v=1;w=609;h=340", f"bl;k=1;v=1;n=video;h={h};t=video/webm",
        "td;k=1;t=1;v=1;r=16;c=58;in", "dr;k=1;t=1", "sc;k=1;x",
    ]
    blobs = payloads(r, "bl")
    assert blobs[0].startswith(f"{len(CLIP)} bytes") and blobs[1] is None  # data once, then a reference
    pages = payloads(r, "cv")
    assert pages[0].startswith('<script>window.CONFIG={"probe":true,"loop":false};</script>\n<script>')
    assert pages[1].startswith('<script>window.CONFIG={"probe":false,"loop":false};</script>\n<script>')
    assert r.text.endswith("\r\x1b[2K▶ 0:00 / 0:12  vol 100%\r\n\x1b[0m")


def test_a_large_file_streams_in_parts_once_then_goes_by_reference(tmp_path):
    path = tmp_path / "big.mp4"
    data = CLIP * 20000  # about 540 KB: a dozen parts
    path.write_bytes(data)
    r = player(path, steps=[*START, ("keys", "q")])
    assert r.code == 0, r.err
    assert r.quiet.count("\x1b]1338;bl;k=1;v=2;n=video") > 10  # its parts, each routed by k, v and n
    blobs = payloads(r, "bl")
    assert blobs[0].startswith(f"{len(data)} bytes") and blobs[1] is None


def test_keys_become_page_messages_and_time_events_the_status_line(clip):
    r = player(clip, steps=[*START, ("event", 1, "time", dict(TIME, blocked=True)), ("until", "sound blocked"),
                            ("keys", " \x1b[D\x1b[C\x1b[A\x1b[Bm"),
                            ("event", 1, "ended", dict(TIME, t=12.5, paused=True))])
    assert r.code == 0, r.err
    assert sent(r) == [
        {"name": "toggle", "data": None}, {"name": "seek", "data": {"by": -5}}, {"name": "seek", "data": {"by": 5}},
        {"name": "volume", "data": {"by": 0.1}}, {"name": "volume", "data": {"by": -0.1}},
        {"name": "mute", "data": None},
    ]
    assert "▶ 0:01 / 0:12  vol 100%  sound blocked" in r.text
    assert r.text.endswith("\r\x1b[2K|| 0:12 / 0:12  vol 100%\r\n\x1b[0m")


def test_keys_the_page_passes_on_work_like_typed_keys(clip):
    # Review focus 2: a click on the picture gives the page the keyboard; its keys come back as key events.
    typed = player(clip, steps=[*START, ("keys", " mq")])
    passed = player(clip, steps=[*START, ("event", 1, "key", {"key": " "}), ("event", 1, "key", {"key": "m"}),
                                 ("event", 1, "key", {"key": "q"})])
    assert typed.code == passed.code == 0
    assert typed.items == passed.items
    assert [m["name"] for m in sent(passed)] == ["toggle", "mute"]


def test_keys_it_does_not_use_send_nothing(clip):
    r = player(clip, steps=[*START, ("keys", "x\x00\x1b\x1b"), ("event", 1, "key", {"key": "Shift"}),
                            ("event", 1, "key", {"key": 5}), ("keys", "q")])
    assert r.code == 0, r.err
    assert sent(r) == []


def test_rows_and_loop(clip):
    r = player("--rows", "6", "--loop", clip, steps=[*START, ("keys", "q")])
    assert "td;k=1;t=1;v=1;r=6;c=22;in" in r.heads and "cv;k=1;v=1;w=231;h=128" in r.heads
    pages = payloads(r, "cv")
    assert pages[1].startswith('<script>window.CONFIG={"probe":false,"loop":true};</script>\n')


def test_a_small_pane_caps_the_picture_at_two_thirds_of_its_rows(clip):
    r = player(clip, meta="r=9;c=40;cw=8.4;ch=17;dpr=2", steps=[*START, ("keys", "q")])
    # most = 9 * 2 // 3 = 6 rows; 6 * 17 * 640 / (360 * 8.4) = 21.6 -> 22 columns; 22 * 16.8 x 6 * 34.
    assert "td;k=1;t=1;v=1;r=6;c=22;in" in r.heads and "cv;k=1;v=1;w=370;h=204" in r.heads


def test_in_a_narrow_pane_the_status_line_never_wraps(clip):
    # 21 columns: the line takes at most 20, so it never wraps and scrolls the picture up.
    steps = [*START, ("event", 1, "time", dict(TIME, muted=True, blocked=True)), ("until", "0:01"), ("keys", "q")]
    r = player(clip, meta="r=24;c=21;cw=8.4;ch=17;dpr=1.25", steps=steps)
    assert r.code == 0, r.err
    lines = r.text.split("\r\x1b[2K")[1:]
    assert lines == ["▶ 0:00 / 0:12", "▶ 0:01 / 0:12\r\n\x1b[0m"]


def test_a_terminal_with_no_usable_sizes_gets_the_defaults(clip):
    r = player(clip, meta="r=0;c=0;cw=0;ch=0;dpr=0", steps=[*START, ("keys", "q")])
    # A 24-row pane (16 rows at most), one column wide; cells of 8 x 16 at dpr 1.
    assert r.code == 0, r.err
    assert "td;k=1;t=1;v=1;r=1;c=1;in" in r.heads and "cv;k=1;v=1;w=8;h=16" in r.heads


def test_a_video_the_page_cannot_play_exits_1(clip):
    r = player(clip, steps=[START[0], ("event", 2, "error", {"message": "this video format is not supported"})])
    assert (r.code, r.err) == (1, "player: cannot play clip.webm: this video format is not supported\n")
    assert r.heads[-1] == "sc;k=1;x"


def test_an_error_while_it_plays_ends_the_line_and_exits_1(clip):
    r = player(clip, steps=[*START, ("event", 1, "error", {"message": "the video could not be decoded"})])
    assert (r.code, r.err) == (1, "player: cannot play clip.webm: the video could not be decoded\n")
    assert r.text.endswith("vol 100%\r\n\x1b[0m") and r.heads[-1] == "sc;k=1;x"


def test_a_video_with_no_picture_exits_1(clip):
    r = player(clip, steps=[START[0], ("event", 2, "size", {"width": 0, "height": 0, "duration": 3})])
    assert (r.code, r.err) == (1, "player: cannot play clip.webm: the video has no picture\n")
    assert "dr;k=1;t=1" not in r.heads


def test_a_page_message_prints_safely_and_at_most_200_characters(clip):
    r = player(clip, steps=[START[0], ("event", 2, "error", {"message": "bad\x1b]0;x\x07" + "é" * 300})])
    assert r.code == 1
    assert r.err == "player: cannot play clip.webm: bad?]0;x?" + "é" * 191 + "\n"


def test_without_content_it_prints_a_plain_line(clip):
    r = player(clip, consent="n")
    assert r.code == 0, r.err
    assert r.text.endswith(f"clip.webm  {len(CLIP)} bytes  (this terminal cannot play video)\r\n\x1b[0m")


@pytest.mark.parametrize("args, message", [
    ([], "give a video file (player --help)"),
    (["--rows", "x", "a.webm"], "--rows must be a whole number from 1 to 1000"),
    (["--rows"], "--rows must be a whole number from 1 to 1000"),
    (["--fast", "a.webm"], "unknown option --fast"),
    (["--f\x1b[2J", "a.webm"], "unknown option --f?[2J"),
    (["a.webm", "b.webm"], "give one video file"),
    (["film.avi"], "film.avi is not a video type it knows (mp4, m4v, webm)"),
    (["gone.webm"], "cannot read gone.webm"),
    (["dir/g\x1b[31m\x9bone.webm"], "cannot read g?[31m?one.webm"),
])
def test_usage_and_file_errors_exit_1_with_one_line(args, message):
    r = player(*args)
    assert (r.code, r.err, r.heads) == (1, f"player: {message}\n", [])


def test_help_prints_the_usage_and_exits_0():
    r = player("--help")
    assert r.code == 0 and r.text.startswith("usage: player [--rows N] [--loop] <video file>\n")


def test_the_status_line(module):
    state = {"t": 42.9, "d": 133, "paused": False, "volume": 0.8, "muted": True, "blocked": False}
    assert module.status(state) == "▶ 0:42 / 2:13  vol 80%  muted"
    blocked = dict(state, paused=True, muted=False, blocked=True)
    assert module.status(blocked) == "|| 0:42 / 2:13  vol 80%  sound blocked"
    # What no page sends still prints: no time below 0, at most LOTS seconds, the volume from 0 to 100%.
    assert module.status(dict(state, t=-3, d=float("nan"), volume=7, muted=False)) == "▶ 0:00 / 0:00  vol 100%"
    assert module.status(dict(state, t=1e300, volume=-1, muted=False)) == "▶ 16666666:40 / 2:13  vol 0%"
    assert module.clock(3599.99) == "59:59" and module.clock(3600) == "60:00"


def test_the_status_line_is_cut_to_fit_the_pane(module):
    state = {"t": 12, "d": 12.5, "paused": True, "volume": 1, "muted": True, "blocked": True}
    assert module.status(state, 46) == "|| 0:12 / 0:12  vol 100%  muted  sound blocked"
    # Too wide: the last parts go first (sound blocked, muted, the volume), then the time is cut.
    assert module.status(state, 45) == "|| 0:12 / 0:12  vol 100%  muted"
    assert module.status(state, 30) == "|| 0:12 / 0:12  vol 100%"
    assert module.status(state, 23) == "|| 0:12 / 0:12"
    assert module.status(state, 9) == "|| 0:12 /"
    assert module.status(dict(state, paused=False), 1) == "▶"


def test_update_takes_the_numbers_and_booleans_it_has(module):
    state = {"t": 1.0, "d": 2.0, "paused": False, "volume": 1.0, "muted": False, "blocked": True}
    module.update(state, {"t": 5, "d": "x", "paused": True, "volume": True, "muted": 1, "blocked": False})
    assert state == {"t": 5.0, "d": 2.0, "paused": True, "volume": 1.0, "muted": False, "blocked": False}
    module.update(state, None)
    assert state["t"] == 5.0


def short_waits(monkeypatch):
    import _shared
    wait = _shared.Inbox.wait
    monkeypatch.setattr(_shared.Inbox, "wait", lambda self, kinds, timeout=None: wait(self, kinds, timeout and 1.0))


class Stderr:
    """The program's stderr, noting whether the scope had ended when each line came (an error printed while
    it is open would leave the prompt mid-line once it ends)."""

    def __init__(self, run_):
        self.run, self.lines = run_, []

    def write(self, s):
        if s.strip():
            self.lines.append((s, self.run.screen.raw.endswith(CLOSED)))

    def flush(self):
        pass


def test_no_size_from_the_page_in_time_exits_1_after_the_scope_ends(monkeypatch, clip):
    short_waits(monkeypatch)
    run_ = InProcess(monkeypatch, "player.py", str(clip))
    err = Stderr(run_)
    monkeypatch.setattr(sys, "stderr", err)
    assert run_.finish() == 1
    assert err.lines == [("player: the terminal did not open clip.webm", True)]


def unreadable_from(monkeypatch, n):
    """The video cannot be read from the nth time the client looks at it (1: the probe's blob, 2: the real
    canvas's): the client fires blob-error on that canvas."""
    from termpaper.blobs import BlobSource
    calls = []
    current_hash = BlobSource.current_hash

    def failing(self, force=False):
        calls.append(1)
        if len(calls) >= n:
            raise OSError("gone")
        return current_hash(self, force)

    monkeypatch.setattr(BlobSource, "current_hash", failing)


def test_a_video_it_cannot_read_for_the_probe_exits_1_after_the_scope_ends(monkeypatch, clip):
    unreadable_from(monkeypatch, 1)
    run_ = InProcess(monkeypatch, "player.py", str(clip))
    err = Stderr(run_)
    monkeypatch.setattr(sys, "stderr", err)
    assert run_.finish() == 1
    assert err.lines == [("player: cannot read clip.webm", True)]
    assert "td;" not in run_.screen.raw


def test_a_video_it_cannot_read_for_the_picture_exits_1_after_the_scope_ends(monkeypatch, clip):
    unreadable_from(monkeypatch, 2)
    run_ = InProcess(monkeypatch, "player.py", str(clip))
    err = Stderr(run_)
    monkeypatch.setattr(sys, "stderr", err)
    run_.wait_for("bl;k=1;v=2")
    run_.event(2, "size", {"width": 640, "height": 360, "duration": 12.5})
    assert run_.finish() == 1
    assert err.lines == [("player: cannot read clip.webm", True)]


def test_a_lapse_draws_again_in_place_and_restores_the_page(monkeypatch, clip):
    run_ = InProcess(monkeypatch, "player.py", str(clip))
    run_.wait_for("bl;k=1;v=2")
    run_.event(2, "size", {"width": 640, "height": 360, "duration": 12.5})
    first = run_.wait_for("dr;k=1;t=1")
    run_.event(1, "time", dict(TIME, t=7))
    run_.wait_for("▶ 0:07", first)
    run_.lapse()  # the old picture is still there: move up over it, then on from 0:07
    again = run_.wait_for("dr;k=2;t=1", first)
    assert "\r\x1b[16A" in run_.screen.raw[first:again]
    run_.wait_for("x;k=2;v=1:", again)
    run_.keys.type("q")
    assert run_.finish() == 0


def test_after_ctrl_z_and_fg_playback_resumes_where_it_was(monkeypatch, clip):
    run_ = InProcess(monkeypatch, "player.py", str(clip))
    run_.wait_for("bl;k=1;v=2")
    run_.event(2, "size", {"width": 640, "height": 360, "duration": 12.5})
    first = run_.wait_for("dr;k=1;t=1")
    run_.event(1, "time", dict(TIME, t=42.5, paused=True, volume=0.8, muted=True))
    run_.wait_for("|| 0:42", first)
    run_.resume()
    again = run_.wait_for("dr;k=2;t=1", first)
    assert "\x1b[16A" not in run_.screen.raw[first:again]  # at the cursor: the old picture went at the stop
    start = run_.wait_for("x;k=2;v=1:", again) + len("x;k=2;v=1:")
    payload = run_.screen.raw[start:run_.screen.raw.index("\x07", start)]
    assert json.loads(base64.b64decode(payload)) == {
        "name": "restore", "data": {"t": 42.5, "paused": True, "volume": 0.8, "muted": True}}
    run_.keys.type("q")
    assert run_.finish() == 0


def interrupt_after(monkeypatch, n):
    """Inbox.wait raises KeyboardInterrupt from its n+1th call, as Ctrl+C would in it (in process, so it
    runs on Windows too)."""
    import _shared
    waits = []
    wait = _shared.Inbox.wait

    def interrupted(self, kinds, timeout=None):
        if len(waits) >= n:
            raise KeyboardInterrupt
        waits.append(kinds)
        return wait(self, kinds, timeout)

    monkeypatch.setattr(_shared.Inbox, "wait", interrupted)


def test_ctrl_c_while_it_plays_ends_the_line_resets_the_colours_and_closes_the_scope(monkeypatch, clip):
    interrupt_after(monkeypatch, 2)  # the probe's size, the first drawing
    run_ = InProcess(monkeypatch, "player.py", str(clip))
    run_.wait_for("bl;k=1;v=2")
    run_.event(2, "size", {"width": 640, "height": 360, "duration": 12.5})
    assert run_.finish() == 0
    raw = run_.screen.raw
    assert "dr;k=1;t=1" in raw and raw.endswith("vol 100%\r\n\x1b[0m" + CLOSED), repr(raw[-200:])


def test_ctrl_c_while_it_opens_the_video_ends_it_quietly(monkeypatch, clip):
    interrupt_after(monkeypatch, 0)
    run_ = InProcess(monkeypatch, "player.py", str(clip))
    assert run_.finish() == 0
    raw = run_.screen.raw
    assert "cx;" not in raw and raw.endswith("\x07\x1b[0m" + CLOSED), repr(raw[-200:])


def test_a_crash_still_resets_the_colours_and_closes_the_scope(monkeypatch, clip):
    import _shared
    wait = _shared.Inbox.wait
    calls = []

    def broken(self, kinds, timeout=None):
        calls.append(kinds)
        if len(calls) > 2:
            raise RuntimeError("a bug")
        return wait(self, kinds, timeout)

    monkeypatch.setattr(_shared.Inbox, "wait", broken)
    run_ = InProcess(monkeypatch, "player.py", str(clip))
    run_.wait_for("bl;k=1;v=2")
    run_.event(2, "size", {"width": 640, "height": 360, "duration": 12.5})
    run_._thread.join(5)
    assert run_.error is not None and "a bug" in run_.error
    assert run_.screen.raw.endswith("\x1b[0m" + CLOSED), repr(run_.screen.raw[-200:])


@posix_only
def test_ctrl_c_while_it_waits_for_consent_ends_it_quietly(clip):
    r = player(clip, consent="p", steps=[("until", "Waiting for you"), ("signal", "SIGINT")])
    assert (r.code, r.err) == (0, "")
    assert "cannot play video" not in r.text and r.heads[-1] == "sc;k=1;x"


@posix_only
def test_ctrl_c_while_it_plays_ends_it_with_the_terminal_given_back(clip):
    r = player(clip, steps=[*START, ("pause", 0.3), ("signal", "SIGINT")])
    assert (r.code, r.err) == (0, "")
    assert r.text.endswith("vol 100%\r\n\x1b[0m") and r.heads[-1] == "sc;k=1;x"
