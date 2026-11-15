from glamify_lib.vt import BOLD, INVERSE, Kind, Screen, sgr


def text(s: Screen, r: int) -> str:
    return s.line(r).rstrip()


def test_prints_wraps_and_scrolls():
    s = Screen(3, 5)
    s.feed("abcdefg\r\nxy\r\nz\r\nq")
    assert [text(s, r) for r in range(3)] == ["xy", "z", "q"]
    assert s.scrolled == 2


def test_pending_wrap_at_last_column():
    s = Screen(2, 3)
    s.feed("abc")
    assert (s.r, s.c, s.pending) == (0, 2, True)
    s.feed("d")
    assert text(s, 1) == "d"


def test_cursor_moves_and_erases():
    s = Screen(3, 10)
    s.feed("hello\x1b[1;3HX\x1b[2;1Hworld\x1b[1K")
    assert text(s, 0) == "heXlo"
    assert text(s, 1) == ""
    s.feed("\x1b[2J")
    assert all(text(s, r) == "" for r in range(3))


def test_sgr_kept_per_cell():
    s = Screen(1, 10)
    s.feed("\x1b[1;31ma\x1b[0;7;38;5;200mb\x1b[38;2;1;2;3mc")
    a, b, c = s.cells[0][:3]
    assert (a.fg, a.at) == (2, BOLD)
    assert (b.fg, b.at) == (201, INVERSE)
    assert c.fg == (1 << 24) | 0x010203
    assert sgr(a.fg, a.bg, a.at) == "\x1b[0;1;31m"


def test_wide_characters_take_two_cells():
    s = Screen(1, 6)
    s.feed("a界b")
    assert [cell.w for cell in s.cells[0][:4]] == [1, 2, 0, 1]
    assert s.line(0)[:4] == "a界\0b"


def test_dec_line_drawing():
    s = Screen(1, 5)
    s.feed("\x1b(0lqk\x1b(B")
    assert text(s, 0) == "┌─┐"


def test_alternate_screen_and_pieces():
    s = Screen(3, 10)
    pieces = []
    s.on_piece = lambda kind, t: pieces.append((kind, t))
    s.feed("main\x1b[?1049h\x1b[Halt\x1b]0;title\x07")
    assert s.alt_active and text(s, 0) == "alt"
    kinds = [k for k, _ in pieces]
    assert Kind.ALT_ON in kinds and kinds[-1] == Kind.OTHER
    assert "".join(t for _, t in pieces) == "main\x1b[?1049h\x1b[Halt\x1b]0;title\x07"
    s.feed("\x1b[?1049l")
    assert not s.alt_active and text(s, 0) == "main" and (s.r, s.c) == (0, 4)


def test_pieces_never_split_a_sequence():
    s = Screen(2, 10)
    pieces = []
    s.on_piece = lambda kind, t: pieces.append(t)
    s.feed("a\x1b[3")
    assert pieces == ["a"] and not s.idle
    s.feed("1mb")
    assert pieces == ["a", "\x1b[31m", "b"] and s.idle


def test_scroll_region_and_insert_delete_lines():
    s = Screen(4, 5)
    s.feed("1\r\n2\r\n3\r\n4\x1b[2;3r\x1b[2;1H\x1b[M")
    assert [text(s, r) for r in range(4)] == ["1", "3", "", "4"]
    s.feed("\x1b[L")
    assert [text(s, r) for r in range(4)] == ["1", "", "3", "4"]
    assert s.scrolled == 0


def test_generations_follow_rows_through_a_scroll():
    s = Screen(3, 5)
    s.feed("a\r\nb\r\nc")
    before = s.gen[1]
    s.feed("\r\nd")
    assert s.gen[0] == before  # b moved up a row, unchanged
