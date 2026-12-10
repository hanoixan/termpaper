"""The small VT emulator glamify keeps of its child's screen.

It tracks what a program's output does to a screen: characters and SGR attributes per cell, the cursor,
scroll regions, erases, inserts and deletes, the alternate screen and DEC line drawing. That is enough for
bash, coreutils, top and git. It is not a whole terminal and answers nothing: queries pass through to the
real terminal, whose answers reach the child the same way.

feed() reports each completed piece of output, classified (Kind), so glamify can pass the output on in
whole pieces (never half an escape sequence), and, while it draws the alternate screen itself, forward
only the pieces it does not draw: modes, titles, queries and bells.
"""
from __future__ import annotations

import re
import unicodedata
from enum import Enum
from functools import lru_cache
from typing import Callable, NamedTuple

HISTORY = 4000  # lines kept of what scrolled off the main screen
RGB = 1 << 24  # a color is 0 (default), 1-256 (palette index + 1) or RGB | 0xRRGGBB

BOLD, FAINT, ITALIC, UNDERLINE, BLINK, INVERSE, HIDDEN, STRIKE = (1 << i for i in range(8))


class Cell(NamedTuple):
    ch: str      # "" for the second cell of a wide character
    fg: int
    bg: int
    at: int
    w: int       # 1, 2 (first cell of a wide character) or 0 (its second cell)


BLANK = Cell(" ", 0, 0, 0, 1)


class Kind(Enum):
    PRINT = 1    # printed characters
    SCREEN = 2   # changes the screen or the cursor: a renderer draws its effect
    OTHER = 3    # modes, titles, queries, bells: the real terminal must see it
    ALT_ON = 4   # the switch to the alternate screen
    ALT_OFF = 5  # and back


@lru_cache(maxsize=4096)
def wcwidth(ch: str) -> int:
    """Display width of one character: 0 (combining or format), 1 or 2."""
    if unicodedata.combining(ch) or unicodedata.category(ch) in ("Mn", "Me", "Cf"):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1


DEC_GRAPHICS = dict(zip("`abcdefghijklmnopqrstuvwxyz{|}~",
                        "◆▒␉␌␍␊°±␤␋┘┐┌└┼⎺⎻─⎼⎽├┤┴┬│≤≥π≠£·"))

_PRINTABLE = re.compile(r"[^\x00-\x1f\x7f\x1b]+")
_GROUND, _ESC, _ESC_INTER, _CSI, _OSC, _OSC_ESC, _STR, _STR_ESC = range(8)


def sgr(fg: int, bg: int, at: int) -> str:
    """The attributes as one SGR sequence, from a reset."""
    parts = ["0"]
    for bit, code in ((BOLD, "1"), (FAINT, "2"), (ITALIC, "3"), (UNDERLINE, "4"), (BLINK, "5"),
                      (INVERSE, "7"), (HIDDEN, "8"), (STRIKE, "9")):
        if at & bit:
            parts.append(code)
    for color, base, low, high in ((fg, 38, 30, 90), (bg, 48, 40, 100)):
        if not color:
            continue
        if color & RGB:
            parts.append(f"{base};2;{(color >> 16) & 255};{(color >> 8) & 255};{color & 255}")
        elif color - 1 < 8:
            parts.append(str(low + color - 1))
        elif color - 1 < 16:
            parts.append(str(high + color - 9))
        else:
            parts.append(f"{base};5;{color - 1}")
    return "\x1b[" + ";".join(parts) + "m"


class Screen:
    def __init__(self, rows: int, cols: int):
        self.rows, self.cols = max(1, rows), max(1, cols)
        self.main = self._blank_grid()
        self.alt = self._blank_grid()
        self.cells = self.main
        self.gen = [0] * self.rows       # per row: changes with every change to it
        self.known = [True] * self.rows  # per main-screen row: False while it holds what was there before
        # per row of each screen: True when the row goes on from the one above it (autowrap)
        self._wrapped = {False: [False] * self.rows, True: [False] * self.rows}
        self._counter = 0
        self.scrolled = 0                # main-screen lines scrolled off the top since the start
        # The last lines scrolled off (cells, known), oldest first: line scrolled - len(history) + i.
        self.history: list[tuple[tuple[Cell, ...], bool]] = []
        self.r = self.c = 0
        self.pending = False             # a print at the last column waits to wrap
        self.fg = self.bg = self.at = 0
        self.top, self.bottom = 0, self.rows - 1
        self.autowrap = True
        self.origin = self.insert = False
        self.cursor_visible = True
        self.alt_active = False
        self.dec_graphics = False
        self._saved = {False: None, True: None}
        self.last_printed = ""
        self.on_piece: Callable[[Kind, str], None] | None = None
        self._state = _GROUND
        self._params: list[int] = []
        self._priv = ""
        self._inter = ""
        self._piece: list[str] = []      # the sequence being read, for on_piece

    # ---- state ------------------------------------------------------------------------------------------

    def _blank_grid(self) -> list[list[Cell]]:
        return [[BLANK] * self.cols for _ in range(self.rows)]

    def _blank(self) -> Cell:
        return Cell(" ", 0, self.bg, 0, 1) if self.bg else BLANK  # erases take the background color

    def _touch(self, r: int) -> None:
        self._counter += 1
        self.gen[r] = self._counter

    @property
    def wrapped(self) -> list[bool]:
        return self._wrapped[self.alt_active]

    @property
    def counter(self) -> int:
        """The latest generation given to a row: rows changed after a moment have a gen above its counter."""
        return self._counter

    @property
    def idle(self) -> bool:
        """Between sequences: nothing half read."""
        return self._state == _GROUND

    def line(self, r: int) -> str:
        """Row r as text, one character per column: a wide character's second cell is NUL."""
        return "".join(cell.ch or "\0" for cell in self.cells[r])

    def forget(self) -> None:
        """Every main-screen row now holds what someone else put there."""
        for r in range(self.rows):
            self.known[r] = False
            self._touch(r)

    def resize(self, rows: int, cols: int) -> None:
        """Cells keep their row and column, cut or blank-filled. Every row changes."""
        rows, cols = max(1, rows), max(1, cols)

        def fit(grid):
            out = [(row[:cols] + [BLANK] * (cols - len(row))) for row in grid[:rows]]
            return out + [[BLANK] * cols for _ in range(rows - len(out))]

        self.main, self.alt = fit(self.main), fit(self.alt)
        self.cells = self.alt if self.alt_active else self.main
        self.known = (self.known + [False] * rows)[:rows]
        self._wrapped = {k: (v + [False] * rows)[:rows] for k, v in self._wrapped.items()}
        self.rows, self.cols = rows, cols
        self.gen = [0] * rows
        for r in range(rows):
            self._touch(r)
        self.top, self.bottom = 0, rows - 1
        self.r, self.c = min(self.r, rows - 1), min(self.c, cols - 1)
        self.pending = False

    # ---- feeding ----------------------------------------------------------------------------------------

    def feed(self, text: str) -> None:
        i, n = 0, len(text)
        while i < n:
            if self._state == _GROUND:
                m = _PRINTABLE.match(text, i)
                if m:
                    run = m.group()
                    for ch in run:
                        self._print(ch)
                    self._done(Kind.PRINT, run)
                    i = m.end()
                    continue
            ch = text[i]
            i += 1
            self._step(ch)

    def _done(self, kind: Kind, text: str | None = None) -> None:
        if self.on_piece is not None:
            self.on_piece(kind, text if text is not None else "".join(self._piece))
        self._piece = []

    def _step(self, ch: str) -> None:
        self._piece.append(ch)
        o = ord(ch)
        s = self._state
        if s == _GROUND:
            if ch == "\x1b":
                self._state, self._inter = _ESC, ""
            elif o == 0x7F:
                self._piece = []
            else:
                self._control(o)
        elif s == _ESC:
            if ch == "[":
                self._state, self._params, self._priv, self._inter = _CSI, [], "", ""
            elif ch == "]":
                self._state = _OSC
            elif ch in "P_^X":
                self._state = _STR
            elif 0x20 <= o <= 0x2F:
                self._inter, self._state = ch, _ESC_INTER
            elif ch == "\x1b":
                self._piece = [ch]
            else:
                self._state = _GROUND
                self._done(self._esc(ch))
        elif s == _ESC_INTER:
            if 0x20 <= o <= 0x2F:
                return
            self._state = _GROUND
            self._done(self._esc(ch))
        elif s == _CSI:
            if "0" <= ch <= "9":
                if not self._params:
                    self._params.append(0)
                if self._params[-1] < 100000:
                    self._params[-1] = self._params[-1] * 10 + o - 48
            elif ch in ";:":
                if not self._params:
                    self._params.append(0)
                if len(self._params) < 32:
                    self._params.append(0)
            elif 0x3C <= o <= 0x3F:
                self._priv = ch
            elif 0x20 <= o <= 0x2F:
                self._inter = ch
            elif 0x40 <= o <= 0x7E:
                self._state = _GROUND
                self._done(self._csi(ch))
            elif ch == "\x1b":
                self._state, self._piece = _ESC, [ch]
            elif o < 0x20:
                self._piece.pop()  # a control inside a CSI acts at once, as in xterm
                keep = self._piece
                self._piece = [ch]
                self._control(o)
                self._piece = keep
        elif s == _OSC:
            if o == 7:
                self._state = _GROUND
                self._done(Kind.OTHER)
            elif ch == "\x1b":
                self._state = _OSC_ESC
        elif s == _OSC_ESC:
            if ch == "\\":
                self._state = _GROUND
                self._done(Kind.OTHER)
            else:
                self._state = _OSC
        elif s == _STR:
            if ch == "\x1b":
                self._state = _STR_ESC
        elif s == _STR_ESC:
            self._state = _GROUND if ch == "\\" else _STR
            if ch == "\\":
                self._done(Kind.OTHER)

    # ---- printing ---------------------------------------------------------------------------------------

    def _print(self, ch: str) -> None:
        if self.dec_graphics:
            ch = DEC_GRAPHICS.get(ch, ch)
        w = wcwidth(ch)
        if w == 0:
            return  # combining marks join their base cell
        if self.pending and self.autowrap:
            self.c = 0
            self._linefeed()
            self.wrapped[self.r] = True
        self.pending = False
        cols = self.cols
        if w == 2 and self.c == cols - 1:
            if not self.autowrap:
                return
            self._erase(self.r, self.c, cols)
            self.c = 0
            self._linefeed()
            self.wrapped[self.r] = True
        row = self.cells[self.r]
        c = self.c
        if self.insert:
            row[c + w:] = row[c:cols - w]
        old = row[c]
        if old.w == 0 and c > 0:
            row[c - 1] = self._blank()
        if old.w == 2 and c + 1 < cols:
            row[c + 1] = self._blank()
        row[c] = Cell(ch, self.fg, self.bg, self.at, w)
        if w == 2:
            if row[c + 1].w == 2 and c + 2 < cols:
                row[c + 2] = self._blank()
            row[c + 1] = Cell("", self.fg, self.bg, self.at, 0)
        if not self.alt_active:
            self.known[self.r] = True
        self._touch(self.r)
        self.last_printed = ch
        if c + w >= cols:
            self.c, self.pending = cols - 1, True
        else:
            self.c = c + w

    def _control(self, o: int) -> None:
        if o == 7:
            self._done(Kind.OTHER)
            return
        if o == 8:
            if self.c > 0:
                self.c -= 1
            self.pending = False
        elif o == 9:
            self.c = min(self.cols - 1, (self.c // 8 + 1) * 8)
        elif o in (10, 11, 12):
            self._linefeed()
        elif o == 13:
            self.c, self.pending = 0, False
        self._done(Kind.SCREEN)

    def _linefeed(self) -> None:
        self.pending = False
        if self.r == self.bottom:
            self._scroll_up(self.top, self.bottom, 1)
        elif self.r < self.rows - 1:
            self.r += 1

    def _erase(self, r: int, c0: int, c1: int) -> None:
        if not 0 <= r < self.rows:
            return
        c0, c1 = max(0, c0), min(self.cols, c1)
        blank = self._blank()
        row = self.cells[r]
        for c in range(c0, c1):
            row[c] = blank
        if c0 == 0 and c1 == self.cols:
            self.wrapped[r] = False
        if not self.alt_active:
            self.known[r] = True
        self._touch(r)

    def _scroll_up(self, top: int, bottom: int, n: int) -> None:
        n = min(n, bottom - top + 1)
        if n <= 0:
            return
        cells = self.cells
        blank = self._blank()
        if not self.alt_active and top == 0 and bottom == self.rows - 1:
            # Lines leaving the main screen are kept a while, as they left, for whoever draws them later.
            for r in range(n):
                self.history.append((tuple(cells[r]), self.known[r]))
            if len(self.history) > HISTORY:
                del self.history[:len(self.history) - HISTORY]
        del cells[top:top + n]
        for _ in range(n):
            cells.insert(bottom - n + 1, [blank] * self.cols)
        wrapped = self.wrapped
        del wrapped[top:top + n]
        for _ in range(n):
            wrapped.insert(bottom - n + 1, False)
        if not self.alt_active:
            del self.known[top:top + n]
            for _ in range(n):
                self.known.insert(bottom - n + 1, True)
        if not self.alt_active and top == 0 and bottom == self.rows - 1:
            # The whole screen: generations move with their rows, so a row that only moved is not new.
            del self.gen[:n]
            self.gen.extend([0] * n)
            for r in range(self.rows - n, self.rows):
                self._touch(r)
            self.scrolled += n
        else:
            for r in range(top, bottom + 1):
                self._touch(r)

    def _scroll_down(self, top: int, bottom: int, n: int) -> None:
        n = min(n, bottom - top + 1)
        if n <= 0:
            return
        cells = self.cells
        blank = self._blank()
        del cells[bottom - n + 1:bottom + 1]
        for _ in range(n):
            cells.insert(top, [blank] * self.cols)
        wrapped = self.wrapped
        del wrapped[bottom - n + 1:bottom + 1]
        for _ in range(n):
            wrapped.insert(top, False)
        if not self.alt_active:
            del self.known[bottom - n + 1:bottom + 1]
            for _ in range(n):
                self.known.insert(top, True)
        for r in range(top, bottom + 1):
            self._touch(r)

    # ---- sequences --------------------------------------------------------------------------------------

    def _p(self, i: int, default: int = 1) -> int:
        return self._params[i] if i < len(self._params) and self._params[i] > 0 else default

    def _clamp(self) -> None:
        self.r = min(max(self.r, 0), self.rows - 1)
        self.c = min(max(self.c, 0), self.cols - 1)

    def _save(self) -> None:
        self._saved[self.alt_active] = (self.r, self.c, self.pending, self.fg, self.bg, self.at, self.origin,
                                        self.dec_graphics)

    def _restore(self) -> None:
        saved = self._saved[self.alt_active]
        if saved is None:
            self.r = self.c = 0
            self.pending = False
            return
        (self.r, self.c, self.pending, self.fg, self.bg, self.at, self.origin, self.dec_graphics) = saved
        self._clamp()

    def _switch_alt(self, on: bool, save: bool) -> None:
        if on == self.alt_active:
            return
        if on:
            if save:
                self._save()
            self.alt_active = True
            self.alt = self._blank_grid()
            self.cells = self.alt
            self._wrapped[True] = [False] * self.rows
        else:
            self.alt_active = False
            self.cells = self.main
            if save:
                self._restore()
        self.pending = False
        for r in range(self.rows):
            self._touch(r)

    def _mode(self, on: bool) -> Kind:
        kind = Kind.OTHER
        for p in self._params:
            if self._priv == "?":
                if p == 6:
                    self.origin = on
                    self.r, self.c = (self.top if on else 0), 0
                elif p == 7:
                    self.autowrap = on
                elif p == 25:
                    self.cursor_visible = on
                elif p in (47, 1047, 1049):
                    self._switch_alt(on, p == 1049)
                    kind = Kind.ALT_ON if on else Kind.ALT_OFF
                elif p == 1048:
                    self._save() if on else self._restore()
            elif p == 4:
                self.insert = on
        return kind

    def _sgr(self) -> None:
        ps = self._params or [0]
        i = 0
        while i < len(ps):
            p = ps[i]
            if p == 0:
                self.fg = self.bg = self.at = 0
            elif 1 <= p <= 9:
                self.at |= (BOLD, FAINT, ITALIC, UNDERLINE, BLINK, BLINK, INVERSE, HIDDEN, STRIKE)[p - 1]
            elif p in (21, 22):
                self.at &= ~(BOLD | FAINT)
            elif 23 <= p <= 29 and p != 26:
                self.at &= ~{23: ITALIC, 24: UNDERLINE, 25: BLINK, 27: INVERSE, 28: HIDDEN, 29: STRIKE}[p]
            elif 30 <= p <= 37:
                self.fg = p - 29
            elif p == 39:
                self.fg = 0
            elif 40 <= p <= 47:
                self.bg = p - 39
            elif p == 49:
                self.bg = 0
            elif 90 <= p <= 97:
                self.fg = p - 81
            elif 100 <= p <= 107:
                self.bg = p - 91
            elif p in (38, 48):
                if i + 2 < len(ps) and ps[i + 1] == 5:
                    color = (ps[i + 2] & 255) + 1
                    i += 2
                elif i + 4 < len(ps) and ps[i + 1] == 2:
                    color = RGB | (ps[i + 2] & 255) << 16 | (ps[i + 3] & 255) << 8 | (ps[i + 4] & 255)
                    i += 4
                else:
                    break
                if p == 38:
                    self.fg = color
                else:
                    self.bg = color
            i += 1

    def _csi(self, final: str) -> Kind:
        if self._priv == "?" and final in "hl":
            return self._mode(final == "h")
        if self._priv or self._inter:
            if self._inter == "!" and final == "p":  # DECSTR
                self.fg = self.bg = self.at = 0
                self.insert = self.origin = False
                self.autowrap = self.cursor_visible = True
                self.top, self.bottom = 0, self.rows - 1
            return Kind.OTHER
        p = self._p
        if final == "A":
            stop = self.top if self.r >= self.top else 0
            self.r = max(stop, self.r - p(0))
        elif final in "Be":
            stop = self.bottom if self.r <= self.bottom else self.rows - 1
            self.r = min(stop, self.r + p(0))
        elif final in "Ca":
            self.c += p(0)
        elif final == "D":
            self.c -= p(0)
        elif final == "E":
            self.r, self.c = self.r + p(0), 0
        elif final == "F":
            self.r, self.c = self.r - p(0), 0
        elif final in "G`":
            self.c = p(0) - 1
        elif final == "d":
            self.r = p(0) - 1 + (self.top if self.origin else 0)
        elif final in "Hf":
            self.r, self.c = p(0) - 1 + (self.top if self.origin else 0), p(1) - 1
        elif final == "J":
            n = p(0, 0)
            if n == 0:
                self._erase(self.r, self.c, self.cols)
                for r in range(self.r + 1, self.rows):
                    self._erase(r, 0, self.cols)
            elif n == 1:
                for r in range(self.r):
                    self._erase(r, 0, self.cols)
                self._erase(self.r, 0, self.c + 1)
            elif n == 2:
                for r in range(self.rows):
                    self._erase(r, 0, self.cols)
            else:
                return Kind.OTHER  # 3: the scrollback, which only the real terminal has
            return Kind.SCREEN
        elif final == "K":
            n = p(0, 0)
            self._erase(self.r, *((self.c, self.cols) if n == 0 else (0, self.c + 1) if n == 1 else (0, self.cols)))
            return Kind.SCREEN
        elif final == "X":
            self._erase(self.r, self.c, self.c + p(0))
            return Kind.SCREEN
        elif final == "@":
            n, row, c = p(0), self.cells[self.r], self.c
            row[c:] = [self._blank()] * min(n, self.cols - c) + row[c:]
            del row[self.cols:]
            self._touch(self.r)
            return Kind.SCREEN
        elif final == "P":
            n, row, c = p(0), self.cells[self.r], self.c
            del row[c:c + n]
            row.extend([self._blank()] * (self.cols - len(row)))
            self._touch(self.r)
            return Kind.SCREEN
        elif final == "L":
            if self.top <= self.r <= self.bottom:
                self._scroll_down(self.r, self.bottom, p(0))
            self.c = 0
        elif final == "M":
            if self.top <= self.r <= self.bottom:
                self._scroll_up(self.r, self.bottom, p(0))
            self.c = 0
        elif final == "S":
            self._scroll_up(self.top, self.bottom, p(0))
        elif final == "T":
            self._scroll_down(self.top, self.bottom, p(0))
        elif final == "b":
            if self.last_printed:
                for _ in range(min(p(0), self.rows * self.cols)):
                    self._print(self.last_printed)
            return Kind.SCREEN
        elif final == "m":
            self._sgr()
            return Kind.SCREEN
        elif final == "r":
            top, bottom = p(0) - 1, min(p(1, self.rows), self.rows) - 1
            if top < bottom:
                self.top, self.bottom = top, bottom
            self.r, self.c = (self.top if self.origin else 0), 0
        elif final == "s":
            self._save()
        elif final == "u":
            self._restore()
        elif final in "hl":
            return self._mode(final == "h")
        else:
            return Kind.OTHER  # DSR, DA, window ops: the real terminal answers them
        self.pending = False
        self._clamp()
        return Kind.SCREEN

    def _esc(self, final: str) -> Kind:
        if self._inter == "(":
            self.dec_graphics = final == "0"
            return Kind.SCREEN
        if self._inter:
            return Kind.OTHER
        if final == "7":
            self._save()
        elif final == "8":
            self._restore()
        elif final == "D":
            self._linefeed()
        elif final == "E":
            self.c = 0
            self._linefeed()
        elif final == "M":
            self.pending = False
            if self.r == self.top:
                self._scroll_down(self.top, self.bottom, 1)
            elif self.r > 0:
                self.r -= 1
        elif final == "c":
            on_piece, scrolled, counter, history = self.on_piece, self.scrolled, self._counter, self.history
            self.__init__(self.rows, self.cols)
            self.on_piece, self.scrolled, self._counter, self.history = on_piece, scrolled, counter, history
            for r in range(self.rows):
                self._touch(r)
            return Kind.OTHER
        else:
            return Kind.OTHER  # keypad modes (=, >) and the rest
        return Kind.SCREEN
