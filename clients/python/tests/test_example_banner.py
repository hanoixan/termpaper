"""banner.py against a fake terminal (spec 5, 7.1)."""
import io
import re
import sys

import pytest
from termpaper import Termpaper

from in_process import EXAMPLES
from pipe_terminal import heads, python_command, run

sys.path.insert(0, str(EXAMPLES))
import banner  # noqa: E402  (main() runs only as __main__)

posix_only = pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")


def banner_run(*args, **kwargs):
    return run(python_command("banner") + list(args), kwargs.pop("steps", ()), **kwargs)


def after(result, head):
    """The item right after the first message whose head is `head`."""
    items = result.items
    for n, item in enumerate(items):
        if item[0] == "msg" and heads([item]) == [head]:
            return items[n + 1]
    raise AssertionError(f"no {head!r} in {result.heads}")


def test_the_face_has_95_glyphs_2_to_4_cells_wide():
    font = banner.load_font()
    assert len(font) == 570 and set(font) <= set("01234567")
    widths = {chr(32 + k): banner.cells(font, chr(32 + k)) for k in range(95)}
    assert set(widths.values()) == {2, 3, 4}
    assert (widths["i"], widths["("], widths["W"]) == (2, 3, 4)


def test_each_letter_is_a_run_over_its_block_from_a_tinted_texture_per_glyph():
    r = banner_run("Hi there")
    assert r.code == 0, r.err
    assert r.heads[:4] == ["sc;k=KEY1", "mq;h=q1;r;c;cw;ch;dpr;cs", "cv;k=KEY1;v=1;w=704;h=378",
                           "td;k=KEY1;t=72;v=1;x=352;y=126;w=44;h=63;r=3;c=4;tn;a=stretch"]
    assert "td;k=KEY1;t=105;v=1;x=396;y=252;w=22;h=63;r=3;c=2;tn;a=stretch" in r.heads
    assert sum(h.startswith("td;") for h in r.heads) == 7  # H i space t h e r: e is cut once and used twice
    assert r.heads.count("d;k=KEY1") == 8                  # one run per letter
    assert after(r, "d;k=KEY1;t=72") == ("text", "H   \x1b[1B\x1b[4D    \x1b[1B\x1b[4D    ")
    page = [item[3] for item in r.items if item[0] == "msg" and item[1] == "cv"][0]
    assert page.startswith('<script>window.CONFIG={"height":3,"style":"block","cell":[11,21]};</script>\n<script>')
    assert r.heads[-1] == "sc;k=KEY1;x"


def test_the_rows_are_made_before_the_cursor_moves_down_through_them():
    # CUD does not scroll, so at the bottom of the pane a letter's lower rows would land on
    # its top row. Each line first prints its rows' line feeds and moves back up.
    r = banner_run("--height", "4", "Hi")
    assert after(r, "cv;k=KEY1;v=1;w=704;h=504") == ("text", "\r\n\r\n\r\n\x1b[3A")
    assert r.text.endswith("\x1b[3A\x1b[0m\x1b[3B\r\n")


def test_two_colors_make_a_top_to_bottom_gradient():
    r = banner_run("--color", "red,#00ff80", "I")
    assert after(r, "d;k=KEY1;t=73") == ("text", "\x1b[38;2;220;50;47mI   \x1b[1B\x1b[4D"
                                                 "\x1b[38;2;110;153;88m    \x1b[1B\x1b[4D\x1b[38;2;0;255;128m    ")


def test_rainbow_colors_each_letter():
    r = banner_run("--rainbow", "ab")
    assert after(r, "d;k=KEY1;t=97")[1].startswith("\x1b[38;2;230;60;60ma")
    assert after(r, "d;k=KEY1;t=98")[1].startswith("\x1b[38;2;235;150;40mb")


def test_long_text_wraps_at_spaces_to_the_pane_width():
    r = banner_run("aaaa bbbb cccc dddd eeee", meta="r=24;c=41;cw=8.4;ch=17;dpr=1.25")
    assert r.quiet.count("\x1b[0m\x1b[2B\r\n") == 3  # aaaa bbbb / cccc dddd / eeee
    assert banner.lines_of("aaaa bbbb cccc dddd eeee", banner.load_font(), 40) == ["aaaa bbbb", "cccc dddd", "eeee"]
    assert banner.lines_of("WWWWWWW", banner.load_font(), 19) == ["WWWW", "WWW"]


def test_a_pane_narrower_than_a_letter_still_takes_one_letter_a_line():
    font = banner.load_font()
    assert banner.lines_of("WW i", font, 3) == ["W", "W", "i"]
    assert banner.lines_of("  a  b ", font, 40) == ["a b"]  # runs of spaces between words fold into one


def test_without_the_protocol_it_prints_the_font_in_block_characters():
    r = banner_run("I", consent="n")
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1", "mq;h=q1;r;c;cw;ch;dpr;cs", "sc;k=KEY1;x"]
    assert r.text.endswith("▀█▀ \x1b[0m\r\n █  \x1b[0m\r\n▀▀▀ \x1b[0m\r\n")


def test_while_the_pane_asks_for_consent_it_draws_as_when_allowed():
    # The pane holds the output until the answer (RFC 6.7): shown on Allow; on Deny the letters print as
    # text, and the rows left blank go at the next prompt.
    pending, allowed = banner_run("I", consent="p"), banner_run("I", consent="y")
    assert pending.code == 0, pending.err
    assert any(h.startswith("d;k=KEY1;t=") for h in pending.heads)
    assert (pending.heads, pending.text) == (allowed.heads, allowed.text)


def test_the_fallback_wraps_to_the_pane_width_too():
    r = banner_run("aaaa bbbb cccc", consent="n", meta="r=24;c=21;cw=8.4;ch=17;dpr=1.25")
    rows = r.text.split("\r\n")
    assert len([row for row in rows if "\x1b[0m" in row]) == 9  # three lines of three rows
    assert all(len(re.sub(r"\x1b\[[0-9;]*m", "", row)) <= 20 for row in rows)


def test_control_characters_in_the_text_are_question_marks():
    # The text is printed: an ESC in it would start an escape sequence.
    r = banner_run("a\x1b[31mb\tc")
    assert r.code == 0, r.err
    assert "\x1b[31m" not in r.quiet and "\t" not in r.quiet
    letters = [h for h in r.heads if h.startswith("d;k=KEY1;t=")]
    assert letters == ["d;k=KEY1;t=97", "d;k=KEY1;t=63", "d;k=KEY1;t=91", "d;k=KEY1;t=51", "d;k=KEY1;t=49",
                       "d;k=KEY1;t=109", "d;k=KEY1;t=98", "d;k=KEY1;t=63", "d;k=KEY1;t=99"]


def test_letters_outside_the_face_keep_their_own_character_for_copying():
    # é is drawn with the face's ? but its first cell holds é, so copying the top row gives the text back;
    # a wide character (two columns) would push the block out of line, so it is a plain ?.
    font = banner.load_font()
    assert banner.shown("café 日本") == "café ??"
    assert banner.cells(font, "é") == banner.cells(font, "?")
    r = banner_run("é")
    assert r.code == 0, r.err
    assert "td;k=KEY1;t=63;v=1;x=" in r.heads[3]
    assert after(r, "d;k=KEY1;t=63")[1].startswith("é")


def test_a_big_cell_scales_the_atlas_by_one_factor_to_fit_4096():
    r = banner_run("--height", "6", "x", meta="r=24;c=80;cw=30;ch=60;dpr=3")
    # A cell of 90 x 180 pixels: 5760 x 6480 for the atlas, so both sides shrink by 4096 / 6480.
    assert r.heads[2] == "cv;k=KEY1;v=1;w=3584;h=4068"
    page = [item[3] for item in r.items if item[0] == "msg" and item[1] == "cv"][0]
    assert page.startswith('<script>window.CONFIG={"height":6,"style":"block","cell":[56,113]};</script>')
    assert banner.atlas_cell({"cw": 8.4, "ch": 17, "dpr": 1.25}, 3) == (11, 21)
    assert banner.atlas_cell({"cw": 0, "ch": -1, "dpr": "x"}, 3) == (8, 16)  # the defaults when unusable


@pytest.mark.parametrize("args, message", [
    ([], "give the text to print (banner --help)"),
    (["   "], "give the text to print (banner --help)"),
    (["--height", "5", "x"], "--height must be 3, 4 or 6"),
    (["--style", "fancy", "x"], "--style must be block, outline or shadow"),
    (["--color", "puce", "x"], "--color takes one or two colors: #rrggbb or a name"),
    (["--color", "red,green,blue", "x"], "--color takes one or two colors: #rrggbb or a name"),
    (["--rainbow", "--color", "red", "x"], "use --color or --rainbow, not both"),
    (["--height"], "--height needs a value"),
    (["--big", "x"], "unknown option --big"),
    (["--big\x1b[2J", "x"], "unknown option --big?[2J"),
])
def test_usage_errors_exit_1_with_one_line(args, message):
    r = banner_run(*args)
    assert (r.code, r.err, r.heads) == (1, f"banner: {message}\n", [])


def test_help_prints_the_usage_and_exits_0():
    r = banner_run("--help")
    assert r.code == 0 and r.text.startswith("usage: banner [--height 3|4|6]")
    assert all(len(line) < 80 for line in banner.USAGE.split("\n"))


def test_the_styles_go_to_the_page():
    r = banner_run("--style", "outline", "x")
    page = [item[3] for item in r.items if item[0] == "msg" and item[1] == "cv"][0]
    assert page.startswith('<script>window.CONFIG={"height":3,"style":"outline","cell":[11,21]};</script>')


def test_double_dash_ends_the_options_so_text_can_start_with_dashes():
    r = banner_run("--", "--x", "-h")
    assert r.code == 0, r.err
    letters = [h for h in r.heads if h.startswith("d;k=KEY1;t=")]
    assert letters == ["d;k=KEY1;t=45", "d;k=KEY1;t=45", "d;k=KEY1;t=120", "d;k=KEY1;t=32", "d;k=KEY1;t=45",
                       "d;k=KEY1;t=104"]
    assert banner.parse(["--rainbow", "--", "--height"])[3:] == (True, "--height")
    assert banner.parse(["--"]) == "give the text to print (banner --help)"
    assert "[--] <text>" in banner.USAGE.split("\n")[1]


class Pen:
    """A stand-in client that notes the runs, with the client's own drawing()."""
    drawing = Termpaper.drawing

    def __init__(self):
        self.calls = []

    def pen(self, t, offset=None):
        self.calls.append(("pen", t))

    def pen_end(self):
        self.calls.append(("end",))


class Breaks(io.StringIO):
    """stdout that is Ctrl+C'd at its `n`th write."""

    def __init__(self, n):
        super().__init__()
        self.n = n

    def write(self, text):
        self.n -= 1
        if self.n == 0:
            raise KeyboardInterrupt
        return super().write(text)


def test_ctrl_c_mid_letter_still_ends_its_run(monkeypatch):
    tp = Pen()
    monkeypatch.setattr(sys, "stdout", Breaks(3))  # the line's rows, the letter's top row, then Ctrl+C
    with pytest.raises(KeyboardInterrupt):
        banner.draw_line(tp, banner.load_font(), "Hi", 3, None, False, lambda k: None)
    assert tp.calls == [("pen", 72), ("end",)]


@posix_only
def test_ctrl_c_while_it_waits_for_the_terminal_ends_it_with_no_fallback():
    r = banner_run("hello", silent=["mq"], steps=[("until", "mq;h=q1"), ("signal", "SIGINT")])
    assert (r.code, r.err) == (0, "")
    assert "█" not in r.text and r.heads[-1] == "sc;k=KEY1;x"


def test_the_page_sizes_letters_by_the_face_it_shares_with_the_programs():
    # The page draws each letter in a real typeface, in a box as wide as the face's glyph: the same face, and
    # the same width rule as pixels_wide, so the letters fill the cells the program printed for them.
    page = (EXAMPLES / "pages" / "banner.html").read_text(encoding="utf-8")
    assert len(re.findall(r"const FONT = '[0-7]{570}';", page)) == 1
    assert "if (v & 1) w = 3; else if (v & 2) w = Math.max(w, 2);" in page
