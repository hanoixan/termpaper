"""calc.py against a fake terminal over its pipes (spec 5, 7.1)."""
import pytest

from example_scenarios import PAGE_UP
from pipe_terminal import python_command, run


def calc_run(*args, **kwargs):
    return run(python_command("calc") + list(args), kwargs.pop("steps", ()), **kwargs)


def test_the_page_is_ten_rows_and_each_answer_it_sends_is_printed():
    r = calc_run(steps=[PAGE_UP, ("item-event", 0, "result", {"expression": "7+8", "answer": "15"}),
                        ("item-event", 0, "result", {"expression": "2×3", "answer": "6"}), ("keys", "q")])
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr", "c;k=1;i=0;cb=9", "sc;k=1;x"]
    page = [item[3] for item in r.items if item[0] == "msg" and item[1] == "c"][0]
    assert page.startswith("<script>window.CONFIG={};</script>\n") and 'class="calc"' in page
    assert r.text == "\n" * 10 + "  7+8 = 15\r\n  2×3 = 6\r\n"


def test_rows_and_the_items_end():
    r = calc_run("--rows", "3", steps=[PAGE_UP, ("item-event", 0, "result", {"expression": "a\x1b[2J", "answer": 1}),
                                       ("end", 0)])
    assert (r.code, r.heads[2], r.heads[-1]) == (0, "c;k=1;i=0;cb=2", "sc;k=1;x")
    assert r.text == "\n\n\n  a?[2J = \r\n"


def test_without_consent_the_program_works_out_what_is_typed():
    r = calc_run(consent="n", steps=[("until", "> "), ("keys", "2*(3+4)^2\rsqrt(16)+ln(e)\r1/0\rpi\r12\x7f3\rq")])
    assert (r.code, r.heads) == (0, ["sc;k=KEY1;h;bc=TOKEN1"])
    assert r.text == ("Type an expression and Enter; q quits.\r\n"
                      "> 2*(3+4)^2\r\n  2*(3+4)^2 = 98\r\n> sqrt(16)+ln(e)\r\n  sqrt(16)+ln(e) = 5\r\n"
                      "> 1/0\r\n  1/0 = Error\r\n> pi\r\n  pi = 3.14159265359\r\n> 12\b \b3\r\n  13 = 13\r\n> \r\n")


@pytest.mark.parametrize("args, message", [
    (["--rows", "0"], "--rows must be 1 to 1000"),
    (["--rows"], "--rows needs a value"),
    (["-l", "12"], "unknown argument -l"),
    (["--rows", "4", "x"], "unknown argument x"),
])
def test_bad_arguments(args, message):
    r = calc_run(*args)
    assert (r.code, r.err, r.heads, r.text) == (1, f"calc: {message}\n", [], "")


def test_help():
    r = calc_run("--help")
    assert (r.code, r.heads) == (0, []) and r.text.startswith("usage: calc [--rows N]\n")
