"""echo.py against a fake terminal over its pipes (spec 5, 7.1)."""
import json

from example_scenarios import PAGE_UP
from pipe_terminal import python_command, run


def echo_run(*args, **kwargs):
    return run(python_command("echo") + list(args), kwargs.pop("steps", ()), **kwargs)


def sent(result):
    """The x messages the program sent its page, as (name, data)."""
    return [(m["name"], m["data"]) for m in (json.loads(item[3]) for item in result.items
                                             if item[0] == "msg" and item[1] == "x")]


def test_the_page_is_four_rows_of_content_and_the_program_answers_ready_with_hello():
    r = echo_run(steps=[PAGE_UP, ("item-event", 0, "ready", {}), ("keys", "q")])
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr", "c;k=1;i=0;cb=3", "x;k=1;i=0", "sc;k=1;x"]
    page = [item[3] for item in r.items if item[0] == "msg" and item[1] == "c"][0]
    assert page.startswith("<script>window.CONFIG={};</script>\n<style>") and "termpaper.onKey" in page
    assert sent(r) == [("hello", {})]
    assert r.text == "\n\n\n\n0 keys echoed.\r\n"


def test_each_key_from_the_page_or_typed_goes_back_counted_and_q_quits():
    r = echo_run(steps=[PAGE_UP, ("item-event", 0, "key", {"key": "a"}), ("item-event", 0, "key", {"key": "Enter"}),
                        ("keys", "\x1b[D\r"), ("item-event", 0, "key", {"key": "a\x1b[2J"}),
                        ("item-event", 0, "key", {"other": 1}), ("item-event", 0, "key", {"key": "q"})])
    assert r.code == 0, r.err
    assert sent(r) == [("echo", {"count": 1, "key": "a"}), ("echo", {"count": 2, "key": "Enter"}),
                       ("echo", {"count": 3, "key": "left"}), ("echo", {"count": 4, "key": "?"}),
                       ("echo", {"count": 5, "key": "a?[2J"})]
    assert r.text.endswith("5 keys echoed.\r\n")


def test_it_ends_when_the_terminal_ends_its_item():
    r = echo_run(steps=[PAGE_UP, ("item-event", 0, "key", {"key": "x"}), ("end", 0)])
    assert (r.code, r.heads[-1]) == (0, "sc;k=1;x")
    assert r.text.endswith("1 key echoed.\r\n")


def test_without_consent_the_keys_typed_are_echoed_as_text():
    r = echo_run(consent="n", steps=[("until", "Type keys"), ("keys", "a\x1b[B\x07q")])
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1;h;bc=TOKEN1"]
    assert r.text == "Type keys to echo them; q quits.\r\nkey 1: a\r\nkey 2: down\r\nkey 3: ?\r\n3 keys echoed.\r\n"


def test_help_and_bad_arguments():
    r = echo_run("--help")
    assert (r.code, r.err, r.heads) == (0, "", [])
    assert r.text.startswith("usage: echo\n")
    r = echo_run("extra")
    assert (r.code, r.err, r.heads, r.text) == (1, "echo: unknown argument extra\n", [], "")
