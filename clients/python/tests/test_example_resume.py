"""resume.py against a fake terminal over its pipes (spec 5, 6.5, 6.6, 7.1)."""
import json

import pytest

from example_scenarios import PAGE_UP
from pipe_terminal import python_command, run


def resume_run(*args, **kwargs):
    return run(python_command("resume") + list(args), kwargs.pop("steps", ()), **kwargs)


def states(result):
    return [json.loads(item[3])["data"] for item in result.items if item[0] == "msg" and item[1] == "x"]


def test_it_counts_on_a_page_removed_at_the_end_and_stops_at_count():
    r = resume_run("--interval", "20", "--count", "3")
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr", "c;k=1;i=0;cb=2;l=r", *["x;k=1;i=0"] * 4,
                       "sc;k=1;x"]
    assert states(r) == [{"count": n, "rebuilds": 0} for n in range(4)]
    assert r.text == "\n\n\nStopped at 3.\r\n"


def test_after_a_lapse_the_page_is_made_again_in_a_new_scope_from_the_programs_count():
    r = resume_run("--interval", "60000", steps=[PAGE_UP, ("item-event", 0, "@loaded", {}), ("lapse",),
                                                 ("until", "Rebuilt"), ("keys", "q")])
    assert r.code == 0, r.err
    assert r.heads[3:] == ["x;k=1;i=0", "x;k=1;i=0", "sc;k=1;x", "sc;k=KEY2;h;bc=TOKEN1", "c;k=2;i=0;cb=2;l=r",
                           "x;k=2;i=0", "sc;k=2;x"]
    assert states(r) == [{"count": 0, "rebuilds": 0}, {"count": 0, "rebuilds": 0}, {"count": 0, "rebuilds": 1}]
    assert "\rRebuilt in a new scope at count 0.\r\nStopped at 0.\r\n" in r.text


def test_it_stops_when_the_terminal_ends_its_item():
    r = resume_run("--interval", "60000", steps=[PAGE_UP, ("end", 0)])
    assert (r.code, r.heads[-1], r.text) == (0, "sc;k=1;x", "\n\n\nStopped at 0.\r\n")


def test_without_consent_the_count_prints_as_text():
    r = resume_run("--interval", "10", "--count", "2", consent="n")
    assert (r.code, r.heads) == (0, ["sc;k=KEY1;h;bc=TOKEN1"])
    assert r.text == "\rcount 0\rcount 1\rcount 2\r\nStopped at 2.\r\n"


@pytest.mark.parametrize("args, message", [
    (["--interval", "9"], "--interval must be 10 to 60000 (milliseconds)"),
    (["--interval", "60001"], "--interval must be 10 to 60000 (milliseconds)"),
    (["--count", "0"], "--count must be 1 to 999999999"),
    (["--count", "1234567890"], "--count must be 1 to 999999999"),
    (["--count"], "--count needs a value"),
    (["now"], "unknown argument now"),
])
def test_bad_arguments(args, message):
    r = resume_run(*args)
    assert (r.code, r.err, r.heads, r.text) == (1, f"resume: {message}\n", [], "")


def test_help():
    r = resume_run("-h")
    assert (r.code, r.heads) == (0, []) and r.text.startswith("usage: resume [--interval MS] [--count N]\n")
