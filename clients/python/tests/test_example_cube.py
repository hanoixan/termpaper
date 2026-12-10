"""cube.py against a fake terminal over its pipes (spec 5, 7.1)."""
import pytest

from example_scenarios import PAGE_UP
from pipe_terminal import python_command, run


def cube_run(*args, **kwargs):
    return run(python_command("cube") + list(args), kwargs.pop("steps", ()), **kwargs)


def page_of(result):
    return [item[3] for item in result.items if item[0] == "msg" and item[1] == "c"][0]


def test_the_page_is_sent_once_with_its_speed_and_q_ends_it():
    r = cube_run(steps=[PAGE_UP, ("keys", "xq")])
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr", "c;k=1;i=0;cb=9", "sc;k=1;x"]
    assert page_of(r).startswith('<script>window.CONFIG={"speed":100};</script>\n<style>')
    assert r.text == "\n" * 10


def test_rows_speed_and_the_items_end():
    r = cube_run("--rows", "4", "--speed", "0", steps=[PAGE_UP, ("end", 0)])
    assert (r.code, r.heads[2], r.heads[-1]) == (0, "c;k=1;i=0;cb=3", "sc;k=1;x")
    assert page_of(r).startswith('<script>window.CONFIG={"speed":0};</script>\n')


def test_without_consent_a_cube_prints_as_text():
    r = cube_run(consent="n")
    assert (r.code, r.heads) == (0, ["sc;k=KEY1;h;bc=TOKEN1"])
    assert r.text.startswith("    +--------+\r\n") and r.text.endswith("This terminal cannot show the turning cube.\r\n")


@pytest.mark.parametrize("args, message", [
    (["--speed", "1001"], "--speed must be 0 to 1000 (percent)"),
    (["--speed", "-1"], "--speed must be 0 to 1000 (percent)"),
    (["--rows", "1001"], "--rows must be 1 to 1000"),
    (["--rows"], "--rows needs a value"),
    (["-l", "10"], "unknown argument -l"),
])
def test_bad_arguments(args, message):
    r = cube_run(*args)
    assert (r.code, r.err, r.heads, r.text) == (1, f"cube: {message}\n", [], "")


def test_help():
    r = cube_run("-h")
    assert (r.code, r.heads) == (0, []) and r.text.startswith("usage: cube [--rows N] [--speed PERCENT]\n")
