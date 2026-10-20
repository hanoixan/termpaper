"""rogue.py against a fake terminal (spec 3, 7.1)."""
import re
import sys

import pytest

from in_process import EXAMPLES, InProcess
from pipe_terminal import python_command, run

sys.path.insert(0, str(EXAMPLES))
import rogue  # noqa: E402  (main() runs only as __main__)

ESCAPES = re.compile(r"\x1b\][^\x07]*\x07|\x1b\[[0-9;]*[A-Za-z]")
posix_only = pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")


def rogue_run(*args, steps=(), **kwargs):
    return run(python_command("rogue") + list(args), steps, **kwargs)


def first_map(raw):
    """The first drawing's map rows, as printed (runs and escapes included)."""
    start = raw.index("\x1b]1338;d;k=1;t=") if "\x1b]1338;d;k=1;t=" in raw else raw.index("\x1b[")
    return raw[start:].split("\x1b[2K")[0].split("\r\n")[:-1]


def test_the_generator_is_xorshift32():
    rng = rogue.Rng(1)
    assert [rng.next() for _ in range(4)] == [270369, 67634689, 2647435461, 307599695]


def test_the_same_seed_makes_the_same_level():
    a, b = rogue.Game(60, 20, rogue.Rng(7)), rogue.Game(60, 20, rogue.Rng(7))
    assert (a.tiles, a.monsters, a.items, a.px, a.py) == (b.tiles, b.monsters, b.items, b.px, b.py)
    assert sum(row.count(">") for row in a.tiles) == 1
    assert 3 <= len(a.monsters) <= 5 and 2 <= len(a.items) <= 3
    assert a.tiles[a.py][a.px] in ".~" and a.visible[a.py][a.px]


def test_a_session_draws_the_atlas_and_the_map_in_glyph_runs():
    r = rogue_run("--seed", "7", steps=[("until", "HP 12/12"), ("keys", "q")])
    assert r.code == 0, r.err
    assert r.heads[:5] == ["sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr", "cv;k=1;v=1;w=256;h=192;l=r",
                           "td;k=1;t=100;v=1;g=16x12;nf;in;a=stretch", "d;k=1;t=100;u=32;n=95"]
    assert r.heads.count("d;k=1") == 20  # one run per map row
    assert r.heads[-1] == "sc;k=1;x"
    page = [item[3] for item in r.items if item[0] == "msg" and item[1] == "cv"][0]
    assert page.startswith('<script>window.CONFIG={"scale":1};</script>\n<script>')
    assert r.text.endswith("You leave the dungeon. Score 0.\r\n")


def test_the_status_lines_show_hp_depth_gold_kills_and_the_message():
    r = rogue_run("--seed", "7", steps=[("until", "HP 12/12"), ("keys", "q")])
    status = r.quiet.split("\x1b[2K")[1:3]
    assert status == ["HP 12/12  Depth 1  Gold 0  Kills 0\r\n", "Find the stairs (>). Click a tile to look at it."
                      "\r\nYou leave the dungeon. Score 0.\r\n\x1b]1338;sc;k=1;x\x07"]


def test_remembered_cells_are_faint_and_drawn_from_the_dim_half(capsys):
    # Review focus 3: a texture ignores SGR faint unless tinted, so remembered cells use the dim tiles.
    game = rogue.Game(60, 20, rogue.Rng(7))
    x, y = next((x, y) for y in range(game.h) for x in range(game.w)
                if not game.visible[y][x] and game.tiles[y][x] == "#")
    game.seen[y][x] = True

    class Pen:
        def glyphs(self, t, first, count):
            sys.stdout.write(f"<run {t} {first} {count}>")

        def pen_end(self):
            sys.stdout.write("<end>")

    rogue.draw(Pen(), game, up=False)
    row = capsys.readouterr().out.split("\r\n")[y]
    assert re.search(r"<run 196 32 95>\x1b\[2m(\x1b\[37m)?#", row), repr(row)


def test_keys_from_stdin_and_from_the_page_move_the_same_way():
    # Review focus 2: once a press has given the page the keyboard, keys reach the program as page events.
    typed = rogue_run("--seed", "7", steps=[("until", "HP "), ("keys", "\x1b[Cj"), ("until", "HP "), ("keys", "q")])
    passed = rogue_run("--seed", "7", steps=[("until", "HP "), ("event", 1, "key", {"key": "ArrowRight"}),
                                             ("event", 1, "key", {"key": "j"}), ("until", "HP "), ("keys", "q")])
    assert typed.code == passed.code == 0
    assert typed.items == passed.items
    assert typed.quiet.count("\r\x1b[21A") == 2  # two moves, two redraws


def test_a_click_on_a_tile_says_what_is_there_and_never_moves_the_player():
    r = rogue_run("--seed", "7", steps=[
        ("until", "HP "), ("event", 1, "look", {"ch": "g", "dim": False}), ("until", "You see: a goblin."),
        ("event", 1, "look", {"ch": "#", "dim": True}), ("until", "You remember: a wall."), ("keys", "q")])
    assert r.code == 0, r.err
    draws = r.quiet.split("\r\x1b[21A")  # heartbeats out: one landing inside a row would break the slice (F2)
    assert len(draws) == 3
    maps = [first_map(draws[0])] + [d.split("\x1b[2K")[0].split("\r\n")[:-1] for d in draws[1:]]
    assert maps[0] == maps[1] == maps[2]


def test_a_look_at_something_unknown_is_ignored():
    game = rogue.Game(60, 20, rogue.Rng(7))
    for data in ({"ch": "Z"}, {"ch": "ab"}, {"ch": 3}, [], None):
        game.look(data)
        assert game.message == "Find the stairs (>). Click a tile to look at it."


def test_without_the_protocol_it_plays_in_ascii_with_colours():
    r = rogue_run("--seed", "7", consent="n", steps=[("until", "HP "), ("keys", "lq")])
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1;h;bc=TOKEN1"]
    assert "@" in r.text and "\x1b[37m#" in r.text
    assert r.quiet.count("\r\x1b[21A") == 1  # the key moved the game on: one redraw
    assert r.text.endswith("You leave the dungeon. Score 0.\r\n")


def test_a_small_pane_gets_a_smaller_map():
    r = rogue_run("--seed", "3", meta="r=14;c=30;cw=8.4;ch=17;dpr=1.25", steps=[("until", "HP "), ("keys", "q")])
    rows = first_map(r.quiet)
    assert len(rows) == 10
    assert all(len(ESCAPES.sub("", row)) == 29 for row in rows)


@pytest.mark.parametrize("args, message", [
    (["--seed"], "--seed needs a whole number (up to 9 digits)"),
    (["--seed", "x"], "--seed needs a whole number (up to 9 digits)"),
    (["--fast"], "unknown argument --fast"),
    (["--\x1b[31m"], "unknown argument --?[31m"),
])
def test_usage_errors_exit_1_with_one_line(args, message):
    r = rogue_run(*args)
    assert (r.code, r.err, r.heads) == (1, f"rogue: {message}\n", [])


def test_help_prints_the_usage_and_exits_0():
    r = rogue_run("--help")
    assert r.code == 0 and r.text.startswith("usage: rogue [--seed N]\n")


def test_after_ctrl_z_and_fg_the_map_is_drawn_at_the_cursor_and_after_a_lapse_in_place(monkeypatch):
    run_ = InProcess(monkeypatch, "rogue.py", "--seed", "7")
    first = run_.wait_for("HP 12/12")
    run_.resume()
    again = run_.wait_for("d;k=2;t=100;u=32;n=95", first)
    end = run_.wait_for("HP 12/12", again)
    assert "\x1b[21A" not in run_.screen.raw[first:end]
    run_.lapse()
    run_.wait_for("\r\x1b[21A\x1b]1338;d;k=3;t=100", end)
    run_.keys.type("q")
    assert run_.finish() == 0


def test_ctrl_c_in_the_game_ends_it_with_the_colours_reset_and_the_scope_closed(monkeypatch):
    # In process, so it runs on Windows too: the inbox raises as Ctrl+C would in its wait.
    import _shared
    waits = []
    wait = _shared.Inbox.wait

    def interrupted(self, kinds, timeout=None):
        if waits:
            raise KeyboardInterrupt
        waits.append(kinds)
        return wait(self, kinds, timeout)

    monkeypatch.setattr(_shared.Inbox, "wait", interrupted)
    run_ = InProcess(monkeypatch, "rogue.py", "--seed", "7")
    assert run_.finish() == 0
    raw = run_.screen.raw
    assert raw.endswith("\x1b[0m\r\n\x1b]1338;sc;k=1;x\x07"), repr(raw[-200:])
    assert "You leave the dungeon" not in raw


@posix_only
def test_ctrl_c_while_it_waits_for_consent_ends_it_quietly():
    r = rogue_run("--seed", "7", consent="p", steps=[("until", "Waiting for you"), ("signal", "SIGINT")])
    assert (r.code, r.err) == (0, "")
    assert "HP " not in r.text and r.heads[-1] == "sc;k=1;x"


@posix_only
def test_ctrl_c_in_the_game_ends_it_with_the_terminal_given_back():
    r = rogue_run("--seed", "7", steps=[("until", "HP 12/12"), ("signal", "SIGINT")])
    assert (r.code, r.err) == (0, "")
    assert r.text.endswith("\x1b[0m\r\n") and r.heads[-1] == "sc;k=1;x"


@posix_only
def test_ctrl_c_in_the_ascii_game_ends_it_too():
    r = rogue_run("--seed", "7", consent="n", steps=[("until", "HP 12/12"), ("signal", "SIGINT")])
    assert (r.code, r.err) == (0, "")
    assert r.text.endswith("\x1b[0m\r\n")
