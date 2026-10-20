"""examples/_shared.py and examples/c/gen_pages.py (spec 1, 6)."""
import importlib.util
import sys
from pathlib import Path

import pytest

EXAMPLES = Path(__file__).resolve().parents[3] / "examples"
sys.path.insert(0, str(EXAMPLES))
import _shared  # noqa: E402

META = {"r": 24, "c": 80, "cw": 8.4, "ch": 17.0, "dpr": 1.25}


def gen_pages():
    spec = importlib.util.spec_from_file_location("gen_pages", EXAMPLES / "c" / "gen_pages.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_a_page_starts_with_its_config_as_compact_json_in_the_order_given(tmp_path, monkeypatch):
    (tmp_path / "demo.html").write_text("<p>page</p>\n", encoding="utf-8")
    monkeypatch.setattr(_shared, "PAGES", tmp_path)
    assert _shared.page("demo", height=3, style="block", cell=[11, 21], probe=True) == (
        '<script>window.CONFIG={"height":3,"style":"block","cell":[11,21],"probe":true};</script>\n<p>page</p>\n')


def test_a_page_from_a_windows_checkout_reads_with_lf_line_ends(tmp_path, monkeypatch):
    (tmp_path / "demo.html").write_bytes(b"<p>\r\n</p>\r\n")
    monkeypatch.setattr(_shared, "PAGES", tmp_path)
    assert _shared.page("demo").endswith(";</script>\n<p>\n</p>\n")


@pytest.mark.parametrize("x, rounded", [(0.5, 1), (1.49, 1), (10.5, 11), (212.5, 213), (2.5, 3)])
def test_rnd_rounds_half_up_as_c_does(x, rounded):
    assert _shared.rnd(x) == rounded


def test_fit_takes_the_pane_width_at_the_picture_aspect():
    assert _shared.fit(320, 160, META) == (20, 80)


def test_fit_with_rows_given_narrows_to_the_aspect():
    assert _shared.fit(320, 160, META, rows=10) == (10, 40)


def test_fit_caps_the_rows_and_narrows():
    assert _shared.fit(640, 360, META, most=16) == (16, 58)


def test_canvas_size_scales_both_sides_by_one_factor_to_fit_4096():
    meta = {"cw": 8.4, "ch": 17, "dpr": 1.25}
    assert _shared.canvas_size(80, 20, meta) == (840, 425)
    assert _shared.canvas_size(500, 124, meta) == (4096, 2056)   # 5250 x 2635, times 4096 / 5250
    assert _shared.canvas_size(1, 1000, meta) == (2, 4096)       # 10.5 x 21250, times 4096 / 21250
    assert _shared.canvas_size(1, 1, {"cw": 0.1, "ch": 0.1, "dpr": 1}) == (1, 1)


@pytest.mark.parametrize("text, rows", [("1", 1), ("1000", 1000), ("0", None), ("1001", None), ("12a", None), ("", None), ("00012", None)])
def test_parse_rows(text, rows):
    assert _shared.parse_rows(text) == rows


def test_names_and_text():
    assert _shared.basename("a/b\\c.png") == "c.png"
    assert _shared.extension("Photo.JPEG") == "jpeg" and _shared.extension("noext") == ""
    assert _shared.ascii_only("café\t!") == "caf??!"
    assert _shared.printable("a\x1b[31m\x07b\x7f\x9bcafé\t") == "a?[31m?b??café?"
    assert _shared.wants_help(["x", "-h"]) and not _shared.wants_help(["x"])


def test_printable_turns_bytes_that_were_not_utf8_into_question_marks():
    # On POSIX, argv bytes that are not UTF-8 come as U+DC80..U+DCFF (surrogateescape); C's
    # ex_printable makes each such byte one "?", and so does this.
    name = b"a\xff\xe2\x82b\xc2\x85\xed\xa0\x80.png".decode("utf-8", "surrogateescape")
    assert _shared.printable(name) == "a???b????.png"
    assert _shared.printable("\ud800x\udfff") == "?x?"  # any lone surrogate: it cannot be written as UTF-8


def test_a_page_message_is_printable_and_cut_at_200_characters():
    assert _shared.page_message({"message": "a\x1b]0;x\x07" + "\U0001F600" * 300}) == "a?]0;x?" + "\U0001F600" * 193
    assert _shared.page_message({"message": 3}) == _shared.page_message(None) == ""


def test_setup_output_writes_utf8_on_stdout_and_stderr(monkeypatch):
    calls = {}

    class Stream:
        def __init__(self, name):
            self.name = name

        def reconfigure(self, **kwargs):
            calls[self.name] = kwargs

    monkeypatch.setattr(sys, "stdout", Stream("out"))
    monkeypatch.setattr(sys, "stderr", Stream("err"))
    _shared.setup_output()
    assert calls == {"out": {"encoding": "utf-8", "newline": ""},
                     "err": {"encoding": "utf-8", "errors": "backslashreplace"}}


def test_fail_prints_its_message_safely(capsys):
    assert _shared.fail("viewer", "unknown option --z\x1b[2J\x9b\udcff") == 1
    assert capsys.readouterr().err == "viewer: unknown option --z?[2J??\n"


@pytest.mark.parametrize("meta", [
    {"c": 80}, {"c": 80, "cw": 0, "ch": -17, "dpr": 0}, {"c": 80, "cw": float("nan"), "ch": float("inf"), "dpr": None},
])
def test_fit_and_canvas_size_take_defaults_for_a_cell_size_that_is_missing_or_not_usable(meta):
    defaults = {"c": 80, **_shared.CELL}
    assert _shared.fit(320, 160, meta) == _shared.fit(320, 160, defaults) == (20, 80)
    assert _shared.canvas_size(80, 20, meta) == _shared.canvas_size(80, 20, defaults) == (640, 320)


def test_fit_keeps_sizes_within_what_c_can_hold():
    assert _shared.fit(1, 100000, {"c": 2 ** 40, "cw": 10000, "ch": 0.001, "dpr": 1}) == (_shared.LOTS, 2 ** 40)
    assert _shared.fit(100000, 1, {"c": 0, "cw": 0.001, "ch": 10000, "dpr": 1}, rows=1) == (1, 1)


@pytest.mark.parametrize("data, key", [
    ({"key": "ArrowUp"}, "up"), ({"key": "ArrowRight"}, "right"), ({"key": "q"}, "q"), ({"key": " "}, " "),
    ({"key": "Shift"}, ""), ({"key": 3}, ""), (None, ""),
])
def test_page_keys(data, key):
    assert _shared.page_key(data) == key


def test_page_event_readers_take_only_their_own_types():
    data = {"t": 1.5, "n": 3, "yes": True, "word": "hi"}
    assert (_shared.number(data, "t"), _shared.number(data, "n"), _shared.number(data, "yes", 9.0)) == (1.5, 3.0, 9.0)
    assert (_shared.flag(data, "yes"), _shared.flag(data, "n"), _shared.flag(None, "yes")) == (True, None, None)
    assert (_shared.string(data, "word"), _shared.string(data, "t")) == ("hi", None)


def test_the_inbox_joins_escape_sequences_into_key_names():
    inbox = _shared.Inbox()
    for ch in "a\x1b[A\x1b[D\x1bxq\x1b[Zz":
        inbox.key(ch)
    assert [inbox.wait(("key",), 1)[1] for _ in range(6)] == ["a", "up", "left", "x", "q", "z"]


def test_a_typed_nul_is_the_key_named_empty_as_in_c():
    inbox = _shared.Inbox()
    for ch in "\x00\x1b\x00\x1b[\x00\x1b\x1bk":
        inbox.key(ch)
    assert [inbox.wait(("key",), 1)[1] for _ in range(4)] == ["", "", "\x1b", "k"]


def test_the_inbox_drops_kinds_not_waited_for_and_times_out():
    inbox = _shared.Inbox()
    inbox.event("size")({"width": 3})
    inbox.key("k")
    assert inbox.wait(("key",), 1) == ("key", "k")
    assert inbox.wait(("size",), 0.05) == (None, None)


def test_gen_pages_writes_each_page_as_c_string_literals(tmp_path):
    pages = tmp_path / "pages"
    pages.mkdir()
    (pages / "demo-page.html").write_bytes('<b class="x">a\\b ?? é</b>\r\nnext\r\n'.encode("utf-8"))
    out = gen_pages().generate(pages)
    assert ('const char PAGE_DEMO_PAGE[] =\n'
            '    "<b class=\\"x\\">a\\\\b \\?\\? \\303\\251</b>\\n"\n'
            '    "next\\n";') in out


def test_gen_pages_escapes_control_characters_as_octal(tmp_path):
    pages = tmp_path / "pages"
    pages.mkdir()
    (pages / "ctl.html").write_bytes(b"a\x08b\tc\x00d\x7fe\n")
    out = gen_pages().generate(pages)
    assert '    "a\\010b\\011c\\000d\\177e\\n";' in out
    assert all(ch == "\n" or " " <= ch <= "~" for ch in out)


def test_gen_pages_carries_the_banner_font(tmp_path):
    pages = tmp_path / "pages"
    pages.mkdir()
    (pages / "banner.html").write_text("<script>\nconst FONT = '" + "01234567" * 71 + "01" + "';\n</script>\n", encoding="utf-8")
    out = gen_pages().generate(pages)
    assert 'const char BANNER_FONT[] = "' + "01234567" * 71 + "01" + '";' in out
    (pages / "banner.html").write_text("<script></script>\n", encoding="utf-8")
    with pytest.raises(SystemExit):
        gen_pages().generate(pages)


def test_gen_pages_runs_on_the_real_pages(tmp_path):
    target = tmp_path / "pages.h"
    assert gen_pages().main(["gen_pages.py", str(target)]) == 0
    text = target.read_text(encoding="ascii")
    for page in sorted((EXAMPLES / "pages").glob("*.html")):
        assert f"const char PAGE_{page.stem.upper()}[] =" in text


@pytest.mark.parametrize("page", sorted(p.name for p in (EXAMPLES / "pages").glob("*.html")))
def test_the_pages_are_plain_ascii(page):
    data = (EXAMPLES / "pages" / page).read_bytes()
    assert all(b in (9, 10, 13) or 32 <= b < 127 for b in data), page
