"""edit.py against a fake terminal over its pipes (spec 5, 7.1), and its file handling on its own."""
import json
import sys

import pytest

from example_scenarios import PAGE_UP
from in_process import EXAMPLES
from pipe_terminal import make_texts, python_command, run

sys.path.insert(0, str(EXAMPLES))
import edit  # noqa: E402  (main() runs only as __main__)

LOADED = ("item-event", 0, "@loaded", {})


def edit_run(*args, steps=(), **kwargs):
    return run(python_command("edit") + [str(a) for a in args], steps, **kwargs)


def sent(r, name):
    """The data of each x message named `name` the program sent its page."""
    found = [json.loads(item[3]) for item in r.items if item[0] == "msg" and item[1] == "x"]
    return [m["data"] for m in found if m["name"] == name]


@pytest.fixture
def files(tmp_path):
    make_texts(tmp_path)
    return tmp_path


def test_the_page_is_modal_and_loaded_with_the_text_and_a_save_writes_it(files):
    r = edit_run("--rows", "6", files / "crlf.txt", steps=[
        PAGE_UP, LOADED, ("item-event", 0, "dirty", {}), ("item-event", 0, "save", {"text": "one\nTWO\n"}),
        ("until", "Saved"), ("item-event", 0, "quit", {})])
    assert r.code == 0, r.err
    assert r.heads[:3] == ["sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr", "c;k=1;i=0;cb=5;fo=m"]
    page = [item[3] for item in r.items if item[0] == "msg" and item[1] == "c"][0]
    assert page.startswith("<script>window.CONFIG={};</script>\n") and 'id="content"' in page
    assert sent(r, "load") == [{"name": "crlf.txt", "text": "one\ntwo\n", "new": False}]
    assert sent(r, "saved") == [{"ok": True, "message": "Saved crlf.txt: 2 lines."}]
    assert (files / "crlf.txt").read_bytes() == b"one\r\nTWO\r\n"  # the file's own line ends
    assert r.text == "\n" * 6 + "Saved crlf.txt: 2 lines.\r\nClosed crlf.txt.\r\n"


def test_a_new_file_is_made_by_the_first_save_and_a_rebuild_loads_what_was_saved(files):
    r = edit_run(files / "new.txt", steps=[
        PAGE_UP, LOADED, ("item-event", 0, "save", {"text": "hi"}), ("until", "Saved"), LOADED,
        ("until", "\x1b]1338;x;"), ("keys", "q")])
    assert r.code == 0, r.err
    assert sent(r, "load") == [{"name": "new.txt", "text": "", "new": True}, {"name": "new.txt", "text": "hi", "new": False}]
    assert (files / "new.txt").read_bytes() == b"hi"


def test_with_unsaved_changes_quit_asks_again(files):
    r = edit_run(files / "notes.txt", steps=[
        PAGE_UP, LOADED, ("item-event", 0, "dirty", {}), ("keys", "q"), ("until", "Unsaved"), ("item-event", 0, "quit", {})])
    assert r.code == 0, r.err
    assert sent(r, "status") == [{"message": edit.AGAIN}]
    assert r.text.endswith(edit.AGAIN + "\r\nClosed notes.txt; its unsaved changes are lost.\r\n")


def test_a_save_that_fails_says_why_and_leaves_the_changes_unsaved(files):
    r = edit_run(files / "no-such-folder" / "x.txt", steps=[
        PAGE_UP, ("item-event", 0, "dirty", {}), ("item-event", 0, "save", {"text": "x"}),
        ("item-event", 0, "save", {"text": "a\x00"}), ("until", "surrogate"), ("end", 0)])
    assert r.code == 0, r.err
    assert [s["ok"] for s in sent(r, "saved")] == [False, False]
    assert r.text.lstrip("\n") == ("Could not save x.txt.\r\nNot saved: the text holds a NUL or a lone surrogate.\r\n"
                                   "Closed x.txt; its unsaved changes are lost.\r\n")


def test_save_refuses_more_than_a_mebibyte(tmp_path):
    path = str(tmp_path / "big.txt")
    assert edit.save(path, "big.txt", "\n" * (edit.MOST // 2), True) == (True, f"Saved big.txt: {edit.MOST // 2} lines.")
    assert edit.save(path, "big.txt", "\n" * (edit.MOST // 2 + 1), True) == (
        False, "Not saved: big.txt would be larger than 1 MiB.")


def test_without_consent_it_prints_the_file_with_line_numbers(files):
    r = edit_run(files / "notes.txt", consent="n")
    assert (r.code, r.heads) == (0, ["sc;k=KEY1;h;bc=TOKEN1"])
    assert r.text == ("   1  first line\r\n   2      indented?[31m café?x\r\n   3  \r\n   4  " + "x" * 300 + "\r\n"
                      "   5  no line end\r\nnotes.txt: 5 lines. Editing it needs Termpaper.\r\n")
    r = edit_run(files / "new.txt", consent="n")
    assert r.text == "new.txt: a new file. Editing it needs Termpaper.\r\n"


@pytest.mark.parametrize("name, message", [
    ("latin1.txt", "{path} is not UTF-8 text"), ("nul.txt", "{path} is not UTF-8 text"),
    ("large.txt", "{path} is larger than 1 MiB"), ("", "cannot read {path}"),
])
def test_files_it_cannot_open(files, name, message):
    path = str(files / name) if name else str(files)
    r = edit_run(path)
    assert (r.code, r.err, r.heads, r.text) == (1, "edit: " + message.format(path=path) + "\n", [], "")


@pytest.mark.parametrize("args, message", [
    ([], "no file given"),
    (["--rows", "0", "a.txt"], "--rows must be 1 to 1000"),
    (["a.txt", "--rows"], "--rows needs a value"),
    (["-l", "10", "a.txt"], "unknown argument -l"),
    (["a.txt", "b.txt"], "unknown argument b.txt"),
])
def test_bad_arguments(args, message):
    r = edit_run(*args)
    assert (r.code, r.err, r.heads, r.text) == (1, f"edit: {message}\n", [], "")


def test_help():
    r = edit_run("--help")
    assert (r.code, r.heads) == (0, []) and r.text.startswith("usage: edit [--rows N] FILE\n")
