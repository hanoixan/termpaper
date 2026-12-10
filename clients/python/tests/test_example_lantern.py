"""lantern.py against a fake terminal, and its rules on their own."""
import sys

import pytest

from in_process import EXAMPLES
from pipe_terminal import python_command, run

sys.path.insert(0, str(EXAMPLES))
import lantern  # noqa: E402  (main() runs only as __main__)

START = ("until", "Score ")


def lantern_run(*args, steps=(), **kwargs):
    return run(python_command("lantern") + list(args), steps, **kwargs)


def test_the_mazes_are_closed_connected_and_the_same_size():
    for _, rows in lantern.MAZES:
        assert len(rows) == lantern.H and all(len(row) == lantern.W for row in rows)
        assert set(rows[0]) == set(rows[-1]) == {"#"} and all(row[0] == row[-1] == "#" for row in rows)
        assert "".join(rows).count("P") == 1 and "".join(rows).count("S") == 3
        start = next((x, y) for y, row in enumerate(rows) for x, ch in enumerate(row) if ch == "P")
        seen, todo = {start}, [start]
        while todo:
            x, y = todo.pop()
            for dx, dy in lantern.DIRS:
                n = (x + dx, y + dy)
                if rows[n[1]][n[0]] != "#" and n not in seen:
                    seen.add(n)
                    todo.append(n)
        assert len(seen) == sum(len(row) - row.count("#") for row in rows)


def test_a_session_draws_the_atlas_and_the_maze_in_glyph_runs():
    r = lantern_run("--seed", "7", "--step", steps=[START, ("keys", "q")])
    assert r.code == 0, r.err
    assert r.heads[:5] == ["sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr", "cv;k=1;v=1;w=256;h=96;l=r",
                           "td;k=1;t=100;v=1;g=16x6;nf;in;a=stretch", "d;k=1;t=100;u=32;n=95"]
    assert r.heads.count("d;k=1;t=100;u=32;n=95") == lantern.H
    assert r.heads[-1] == "sc;k=1;x"
    page = [item[3] for item in r.items if item[0] == "msg" and item[1] == "cv"][0]
    assert page.startswith('<script>window.CONFIG={"scale":1};</script>\n<script>')
    assert "Score 0 Wicks 3\r\n\x1b[2KGather every spark (*)." in r.text
    assert r.text.endswith("You set the lantern down. Score 0.\r\n\x1b[0m")


def test_keys_from_stdin_and_from_the_page_move_the_same_way():
    typed = lantern_run("--seed", "7", "--step", steps=[START, ("keys", "[D"), START, ("keys", "a"), START,
                                                        ("keys", "q")])
    passed = lantern_run("--seed", "7", "--step", steps=[START, ("event", 1, "key", {"key": "ArrowLeft"}), START,
                                                         ("event", 1, "key", {"key": "a"}), START, ("keys", "q")])
    assert typed.code == passed.code == 0
    assert typed.items == passed.items


def test_with_step_other_keys_neither_tick_nor_redraw():
    r = lantern_run("--seed", "7", "--step", steps=[START, ("keys", "xz\x00q")])
    assert r.quiet.count(f"\r\x1b[{lantern.H + 1}A") == 0


def test_on_the_clock_the_game_moves_by_itself_once_moved():
    r = lantern_run("--seed", "7", "--tick", "20", steps=[START, ("keys", "a"), ("until", "Score 30"), ("keys", "q")])
    assert r.code == 0, r.err


def test_sparks_oil_and_shades():
    game = lantern.Game(lantern.Rng(1))
    sparks = game.sparks
    game.tiles[game.py][game.px - 1] = "*"
    game.wanted = (-1, 0)
    game.tick()
    assert (game.score, game.sparks) == (10, sparks - 1)
    game.tiles[game.py][game.px - 1] = "o"
    game.tick()
    assert game.flare == lantern.FLARE - 1 and game.message == "The lantern flares!"
    shade = game.shades[0]
    shade[0], shade[1], shade[4] = game.px - 1, game.py, 5
    game.tick()
    assert (shade[0], shade[1]) == game.homes[0] and shade[4] == lantern.REST - 1  # it rested this tick too
    assert game.message == "A shade flees the light." and game.score == 35 + lantern.BANISH + lantern.SPARK


def test_a_shade_snuffs_a_wick_and_the_last_ends_the_game():
    game = lantern.Game(lantern.Rng(1))
    for wicks in (2, 1):
        shade = game.shades[0]
        shade[0], shade[1], shade[4] = game.px, game.py, 5
        game.tick()
        assert game.wicks == wicks and (game.px, game.py) == game.start
    shade = game.shades[0]  # reset made new shades
    shade[0], shade[1], shade[4] = game.px, game.py, 5
    game.tick()
    assert game.over == "Your lantern goes out. Score 0."


def test_gathering_every_spark_moves_to_the_orchard_then_ends():
    game = lantern.Game(lantern.Rng(1))
    game.sparks = 1
    game.tiles[game.py][game.px - 1] = "*"
    game.wanted = (-1, 0)
    game.tick()
    assert game.level == 1 and game.message == "The orchard: more sparks."
    game.sparks = 1
    game.tiles[game.py][game.px - 1] = "*"
    game.wanted = (-1, 0)
    game.tick()
    assert game.over == f"Every spark is gathered. Score {game.score}."


def test_without_the_protocol_it_plays_in_ascii_with_colors():
    r = lantern_run("--seed", "7", "--step", consent="n", steps=[START, ("keys", "aaaq")])
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1;h;bc=TOKEN1"]
    assert "\x1b[97m@" in r.text and "\x1b[32m#" in r.text
    assert r.text.endswith("You set the lantern down. Score 10.\r\n\x1b[0m")


@pytest.mark.parametrize("args, message", [
    (["--seed"], "--seed needs a whole number (up to 9 digits)"),
    (["--seed", "x"], "--seed needs a whole number (up to 9 digits)"),
    (["--tick", "2001"], "--tick needs a whole number from 20 to 2000"),
    (["--fast"], "unknown argument --fast"),
])
def test_usage_errors_exit_1_with_one_line(args, message):
    r = lantern_run(*args)
    assert (r.code, r.err, r.heads) == (1, f"lantern: {message}\n", [])


def test_help_prints_the_usage_and_exits_0():
    r = lantern_run("--help")
    assert r.code == 0 and r.text.startswith("usage: lantern [--seed N] [--tick MS] [--step]\n")
