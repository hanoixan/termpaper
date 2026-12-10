"""drop.py against a fake terminal over its pipes (spec 5, 7.1)."""
import json

from example_scenarios import PAGE_UP
from pipe_terminal import python_command, run


def drop_run(*args, **kwargs):
    return run(python_command("drop") + list(args), kwargs.pop("steps", ()), **kwargs)


def sent(result):
    return [(m["name"], m["data"]) for m in (json.loads(item[3]) for item in result.items
                                             if item[0] == "msg" and item[1] == "x")]


def dropped(name, size, mime, data="QUJD"):
    return ("item-event", 0, "@drop", {"name": name, "size": size, "type": mime, "data": data})


def test_a_picture_or_a_video_goes_back_to_the_page_and_other_files_as_info():
    r = drop_run(steps=[PAGE_UP, dropped("a.png", 3, "image/png"), dropped("b.webm", 3, "video/webm"),
                        dropped("c.txt", 3, "text/plain"), dropped("d", 0, ""), ("keys", "q")])
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr", "c;k=1;i=0;cb=11", *["x;k=1;i=0"] * 4,
                       "sc;k=1;x"]
    assert sent(r) == [("show", {"name": "a.png", "type": "image/png", "data": "QUJD"}),
                       ("show", {"name": "b.webm", "type": "video/webm", "data": "QUJD"}),
                       ("info", {"name": "c.txt", "size": 3, "type": "text/plain"}),
                       ("info", {"name": "d", "size": 0, "type": ""})]
    assert r.text == ("\n" * 12 + "a.png  3 bytes  image/png\r\nb.webm  3 bytes  video/webm\r\n"
                      "c.txt  3 bytes  text/plain\r\nd  0 bytes  unknown type\r\n4 files received.\r\n")


def test_names_print_safely_and_odd_sizes_print_as_whole_numbers_or_0():
    r = drop_run(steps=[PAGE_UP, dropped("x\x1b[31m.png", 2.7, "image/png"), dropped("y", -1, "text/plain"),
                        dropped("z" * 300, 1e20, "text/plain"), ("end", 0)])
    assert r.code == 0, r.err
    lines = r.text.lstrip("\n").split("\r\n")
    assert lines[:2] == ["x?[31m.png  2 bytes  image/png", "y  0 bytes  text/plain"]
    assert lines[2] == "z" * 200 + "  0 bytes  text/plain"
    assert lines[3] == "3 files received."


def test_outside_termpaper_or_denied_it_says_it_cannot_take_files():
    r = drop_run(consent="n")
    assert (r.code, r.err, r.text) == (0, "", "This terminal cannot take dropped files.\r\n")


def test_help_and_bad_arguments():
    r = drop_run("--help")
    assert (r.code, r.heads) == (0, []) and r.text.startswith("usage: drop\n")
    r = drop_run("file.png")
    assert (r.code, r.err, r.heads) == (1, "drop: unknown argument file.png\n", [])
