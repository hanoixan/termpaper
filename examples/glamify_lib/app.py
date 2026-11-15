"""glamify's main loop: the child in its own pty, its output passed on, and the shapes on its screen
upgraded in place (examples/glamify.py; examples/README.md, glamify).

Passing on. While nothing it upgraded is being redrawn, the child's output passes through unchanged, in
whole pieces (vt.py never splits an escape sequence). When it goes quiet, the rows above the cursor are
searched for shapes (shapes.py). A shape found is drawn by a canvas page, and its cells are printed again
over themselves, with the same characters and colours, inside a draw run bound to that page's texture
(RFC 9.4): the cells show the page's view, still hold the original text (copying gives it back), scroll
with it, and freeze to a still when the page ends.

Drawing. A program that redraws in place (top, or anything on the alternate screen) would overwrite those
cells and unbind them. So when the child switches to the alternate screen, or rewrites an upgraded shape,
glamify stops passing its drawing on and draws the screen itself from the emulator, row by row as rows
change, with each shape's cells inside draw runs, so a redraw keeps the binding. Its page is live then:
every change sends it a new model (an x message) and it eases to it. Modes, titles and queries still pass.
On the main screen, glamify hands the screen back once the child has been quiet a moment, and the last
view stays, frozen to a still.
"""
from __future__ import annotations

import codecs
import json
import os
import re
import shutil
import sys
import threading
import time

from termpaper import Termpaper

from . import shapes
from .host import spawn
from .vt import Kind, Screen, sgr

PAGE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "glamify.html")
MAX_CANVAS = 4096   # largest canvas side (RFC 9.2)
MAX_LIVE = 6        # live pages kept: the scope may have 8 (RFC 3.8)
QUIET_S = 0.12      # output quiet this long: search the main screen
SCAN_S = 0.25       # while drawing, the screen is searched at most this often
SETTLE_S = 0.04     # and only once output has paused this long
FRAME_S = 1 / 30    # and drawn at most this often
HAND_BACK_S = 1.2   # drawing the main screen: quiet this long, and it is passed through again
CPR = re.compile(r"\x1b\[(\d+);(\d+)R")
CPR_PREFIX = re.compile(r"\x1b(\[(\d+(;\d*)?)?)?")
_LOG = os.environ.get("GLAMIFY_LOG")


def log(message: str) -> None:
    """A line in the file GLAMIFY_LOG names, if it names one: what glamify found and did."""
    if _LOG:
        with open(_LOG, "a", encoding="utf-8") as f:
            f.write(f"{time.strftime('%H:%M:%S')} {message}\n")


class Out:
    """stdout for the client and glamify alike: each write is whole, so a message never lands inside
    another write (and glamify only ever writes whole pieces of its child's output)."""

    def __init__(self):
        self._lock = threading.Lock()
        self._raw = sys.stdout.buffer
        if sys.platform == "win32":
            import ctypes
            k32 = ctypes.windll.kernel32
            handle = k32.GetStdHandle(-11)
            mode = ctypes.c_ulong()
            if k32.GetConsoleMode(handle, ctypes.byref(mode)):
                k32.SetConsoleMode(handle, mode.value | 0x0004 | 0x0008)  # VT processing, no auto CR

    def write(self, text: str) -> int:
        with self._lock:
            self._raw.write(text.encode("utf-8", "surrogateescape"))
            self._raw.flush()
        return len(text)

    def flush(self) -> None:
        pass

    def fileno(self) -> int:
        return self._raw.fileno()


class Live:
    """A canvas and the shapes it draws. abs_tops: each shape's line, counting the main screen's lines
    scrolled away (Screen.scrolled + row); texts: what its cells held when it was drawn."""

    def __init__(self, v: int, regions: list[shapes.Region], textures: list[int], screen: Screen):
        self.v = v
        self.regions = regions
        self.textures = textures
        self.abs_tops = [screen.scrolled + g.top for g in regions]
        self.texts = [[screen.line(r)[g.left:g.left + g.cols] for r in range(g.top, g.top + g.rows)]
                      for g in regions]
        self.alive = [True] * len(regions)
        self.ended = False
        self.origin: tuple[int, int, int, int] | None = None  # the canvas's cells: top, left, rows, cols
        self.cell_px = (1.0, 1.0)                              # a cell in canvas pixels

    def row(self, i: int, screen: Screen) -> int:
        return self.abs_tops[i] - screen.scrolled

    def changed(self, screen: Screen) -> bool:
        """Whether the child rewrote a shape still on screen."""
        for i, g in enumerate(self.regions):
            row = self.row(i, screen)
            if not self.alive[i] or row < 0 or row + g.rows > screen.rows:
                continue
            if any(screen.line(row + k)[g.left:g.left + g.cols] != self.texts[i][k] for k in range(g.rows)):
                return True
        return False


class Glamify:
    def __init__(self, argv: list[str]):
        self.argv = argv
        self.out = Out()
        self.tp: Termpaper | None = None
        self.child = None
        self.screen: Screen | None = None
        self.drawing = False         # glamify draws the screen itself
        self.drawing_main = False    # ... the main screen (else the alternate one)
        self.pieces: list[tuple[Kind, str]] = []  # output to pass on, in whole pieces
        self.next_v = 1
        self.next_t = 1
        self.live: list[Live] = []   # shapes passed through, still followed
        self.view: Live | None = None  # the live view while drawing
        self.view_sig: list | None = None
        self.rendered: list[int | None] = []
        self.rendered_scrolled = 0
        self.meta = {"r": 24, "c": 80, "cw": 8.0, "ch": 16.0, "dpr": 1.0}
        self._meta_lock = threading.Lock()
        self._meta_pending: dict | None = None
        self._cpr_lock = threading.Lock()
        self._cpr_buf = ""
        self._cpr_wanted = False
        self._cpr_result: tuple[int, int] | None = None
        self._cpr_done = threading.Event()
        self._early_input: list[str] = []
        self._last_scan: tuple | None = None
        self._said_consent = False

    # ---- start and end ----------------------------------------------------------------------------------

    def run(self) -> int:
        tp = Termpaper(out=self.out)
        self.tp = tp
        if not tp.available:
            tp.close()
            import subprocess
            return subprocess.call(self.argv)  # not in Termpaper: nothing to upgrade
        meta = tp.metadata("r", "c", "cw", "ch", "dpr")
        if meta:
            self.meta.update(meta)
        else:
            size = shutil.get_terminal_size()
            self.meta.update(r=size.lines, c=size.columns)
        rows, cols = int(self.meta["r"]), int(self.meta["c"])
        tp.on_input(self._on_input)
        self.screen = Screen(rows, cols)
        self.screen.on_piece = self._on_piece
        cursor = self._query_cursor()
        if cursor:
            self.screen.r, self.screen.c = min(cursor[0], rows - 1), min(cursor[1], cols - 1)
        for r in range(self.screen.r + (1 if self.screen.c else 0)):
            self.screen.known[r] = False  # what was there before glamify started
        env = dict(os.environ)
        env.setdefault("TERM", "xterm-256color")
        env["GLAMIFY"] = "1"
        try:
            self.child = spawn(self.argv, rows, cols, env)
        except OSError as e:
            tp.close()
            print(f"glamify: cannot run {self.argv[0]}: {e}", file=sys.stderr)
            return 127
        with self._cpr_lock:
            early, self._early_input = self._early_input, []
        for ch in early:
            self.child.write(ch.encode("utf-8", "surrogateescape"))
        tp.subscribe(self._on_meta, "r", "c", "cw", "ch", "dpr")
        try:
            self._loop()
        finally:
            code = self.child.wait()
            self.child.close()
            tp.close()
        return code

    def _loop(self) -> None:
        s = self.screen
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        last_output = time.monotonic()
        last_frame = last_scan = 0.0
        while True:
            data = self.child.read(0.016)
            if data == b"":
                break
            now = time.monotonic()
            if data:
                scrolled = s.scrolled
                s.feed(decoder.decode(data))
                last_output = now
                if not self.drawing:
                    touched = [x for x in self.live if not x.ended and x.changed(s)]
                    if touched and s.scrolled == scrolled and self.tp.consent == "y":
                        self._draw_main(touched)
                    else:
                        self._check_live()
                self._flush_pieces()
            self._take_meta()
            if self.tp.consent != "y":
                if not self._said_consent:
                    log(f"consent {self.tp.consent}: nothing is upgraded until it is y")
                    self._said_consent = True
                continue
            if self.drawing:
                if now - last_scan >= SCAN_S and now - last_output >= SETTLE_S:  # never a half-drawn frame
                    last_scan = now
                    self._scan_view()
                if now - last_frame >= FRAME_S:
                    last_frame = now
                    self._render_frame()
                if self.drawing_main and now - last_output >= HAND_BACK_S:
                    self._hand_back()
            elif now - last_output >= QUIET_S:
                self._scan_main()

    # ---- input ------------------------------------------------------------------------------------------

    def _on_input(self, ch: str) -> None:
        """The reader thread: keys for the child, and the answer to our cursor query."""
        with self._cpr_lock:
            if self._cpr_wanted:
                self._cpr_buf += ch
                m = CPR.fullmatch(self._cpr_buf)
                if m:
                    self._cpr_result = (int(m.group(1)) - 1, int(m.group(2)) - 1)
                    self._cpr_wanted, self._cpr_buf = False, ""
                    self._cpr_done.set()
                    return
                if CPR_PREFIX.fullmatch(self._cpr_buf):
                    return
                ch, self._cpr_buf = self._cpr_buf, ""
            if self.child is None:
                self._early_input.append(ch)
                return
        self.child.write(ch.encode("utf-8", "surrogateescape"))

    def _query_cursor(self) -> tuple[int, int] | None:
        with self._cpr_lock:
            self._cpr_wanted, self._cpr_buf, self._cpr_result = True, "", None
            self._cpr_done.clear()
        self.out.write("\x1b[6n")
        self._cpr_done.wait(0.5)
        with self._cpr_lock:
            self._cpr_wanted = False
            rest, self._cpr_buf = self._cpr_buf, ""
            result = self._cpr_result
        if rest and self.child is not None:
            self.child.write(rest.encode("utf-8", "surrogateescape"))
        elif rest:
            self._early_input.append(rest)
        return result

    def _on_meta(self, meta: dict) -> None:
        with self._meta_lock:
            self._meta_pending = {**(self._meta_pending or {}), **meta}

    def _take_meta(self) -> None:
        with self._meta_lock:
            meta, self._meta_pending = self._meta_pending, None
        if not meta:
            return
        old = (int(self.meta["r"]), int(self.meta["c"]))
        self.meta.update(meta)
        rows, cols = int(self.meta["r"]), int(self.meta["c"])
        if (rows, cols) == old:
            return
        s = self.screen
        s.resize(rows, cols)
        self.child.resize(rows, cols)
        log(f"resized to {rows}x{cols}")
        if self.drawing:
            self.rendered = [None] * rows
            self.view_sig = None
            return
        # The terminal reflowed its text, which the emulator cannot follow: start from where the cursor is.
        s.forget()
        cursor = self._query_cursor()
        if cursor:
            s.r, s.c = min(cursor[0], rows - 1), min(cursor[1], cols - 1)
        for live in self.live:
            live.alive = [False] * len(live.regions)  # still bound in the terminal, no longer followed here
        self._last_scan = None

    # ---- passing output on ------------------------------------------------------------------------------

    def _on_piece(self, kind: Kind, text: str) -> None:
        if kind is Kind.ALT_ON:
            self.pieces.append((kind, text))
            self._flush_pieces()
            if self.view is not None:
                self._end(self.view)
            self.drawing, self.drawing_main = True, False
            self.view, self.view_sig = None, None
            self.rendered = [None] * self.screen.rows
            log("alternate screen: drawing it")
            return
        if kind is Kind.ALT_OFF:
            s = self.screen
            self.pieces.append((kind, text))
            self.pieces.append((Kind.OTHER, sgr(s.fg, s.bg, s.at)))
            self._flush_pieces()
            if self.view is not None:
                self._end(self.view)
            self.view, self.view_sig = None, None
            self.drawing = self.drawing_main = False
            self._last_scan = None
            log("main screen: passing through")
            return
        if not self.drawing or kind is Kind.OTHER:
            self.pieces.append((kind, text))

    def _flush_pieces(self) -> None:
        if self.pieces:
            text = "".join(t for _, t in self.pieces)
            self.pieces = []
            self.out.write(text)

    # ---- drawing cells ----------------------------------------------------------------------------------

    def _emit(self, buf: list[str], r: int, c0: int, c1: int, spans: list[tuple[int, int, int, int]]) -> None:
        """Row r's cells c0..c1 at their place, each span (start, end, texture, row offset) in a draw run."""
        row = self.screen.cells[r]
        buf.append(f"\x1b[{r + 1};{c0 + 1}H")
        attrs = None
        pen = None
        for c in range(c0, c1):
            span = next((sp for sp in spans if sp[0] <= c < sp[1]), None)
            if span is not pen:
                self.out.write("".join(buf))
                buf.clear()
                if pen is not None:
                    self.tp.pen_end()
                if span is not None:
                    self.tp.pen(span[2], (span[3], c - span[0]))
                pen = span
            cell = row[c]
            if cell.w == 0:
                continue
            key = (cell.fg, cell.bg, cell.at)
            if key != attrs:
                buf.append(sgr(*key))
                attrs = key
            buf.append(cell.ch)
        if pen is not None:
            self.out.write("".join(buf))
            buf.clear()
            self.tp.pen_end()

    def _restore_cursor(self, buf: list[str]) -> None:
        """The cursor, attributes and visibility back as the child left them, including a wrap waiting at
        the last column (printing that column's character again there brings it back)."""
        s = self.screen
        if s.pending and not s.alt_active:
            c = s.cols - 1
            cell = s.cells[s.r][c]
            if cell.w == 0:
                c, cell = c - 1, s.cells[s.r][c - 1]
            buf.append(f"\x1b[{s.r + 1};{c + 1}H" + sgr(cell.fg, cell.bg, cell.at) + cell.ch)
        else:
            buf.append(f"\x1b[{s.r + 1};{s.c + 1}H")
        buf.append(sgr(s.fg, s.bg, s.at) + ("\x1b[?25h" if s.cursor_visible else ""))
        self.out.write("".join(buf))
        buf.clear()

    def _page(self, regions: list[shapes.Region], top: int, left: int, rows: int, cols: int,
              live: bool) -> tuple[str, int, int, float]:
        cw, ch, dpr = float(self.meta["cw"]), float(self.meta["ch"]), float(self.meta["dpr"])
        scale = min(1.0, MAX_CANVAS / (cols * cw * dpr), MAX_CANVAS / (rows * ch * dpr))
        width, height = max(1, round(cols * cw * dpr * scale)), max(1, round(rows * ch * dpr * scale))
        config = {"cw": cw, "ch": ch, "dpr": dpr, "scale": scale, "live": live,
                  "regions": [self._region_json(g, top, left) for g in regions]}
        with open(PAGE, encoding="utf-8") as f:
            page = f.read()
        script = json.dumps(config, separators=(",", ":"), ensure_ascii=False).replace("<", "\\u003c")
        return f"<script>window.CONFIG={script};</script>\n{page}", width, height, scale

    @staticmethod
    def _region_json(g: shapes.Region, top: int, left: int) -> dict:
        return {"id": f"{g.kind}:{g.top}:{g.left}", "kind": g.kind, "x": g.left - left, "y": g.top - top,
                "rows": g.rows, "cols": g.cols, "model": g.model}

    def _define(self, regions: list[shapes.Region], live: bool, whole_screen: bool = False) -> Live:
        """A canvas drawing `regions`, and a texture for each. A live view's canvas covers the whole
        screen, so new shapes later only move textures and send a model: its page is never replaced,
        which would show the cells' text until the new page's first frame."""
        tp = self.tp
        s = self.screen
        if whole_screen:
            top, left, rows, cols = 0, 0, s.rows, s.cols
        else:
            top = min(g.top for g in regions)
            left = min(g.left for g in regions)
            rows = max(g.top + g.rows for g in regions) - top
            cols = max(g.left + g.cols for g in regions) - left
        html, width, height, scale = self._page(regions, top, left, rows, cols, live)
        v = self.next_v
        self.next_v = self.next_v % 65535 + 1
        tp.canvas(v, html, width, height, "f")
        live_ = Live(v, regions, [], s)
        live_.origin = (top, left, rows, cols)
        live_.cell_px = (float(self.meta["cw"]) * float(self.meta["dpr"]) * scale,
                         float(self.meta["ch"]) * float(self.meta["dpr"]) * scale)
        live_.textures = [self._texture(live_, g, None) for g in regions]
        return live_

    def _texture(self, live: Live, g: shapes.Region, t: int | None) -> int:
        """Texture t (a new id if None) of live's canvas, mapping g's part of it onto g's cells."""
        if t is None:
            t = self.next_t
            self.next_t = self.next_t % 65535 + 1
        top, left, _, _ = live.origin
        cwp, chp = live.cell_px
        self.tp.texture(t, live.v, x=round((g.left - left) * cwp), y=round((g.top - top) * chp),
                        w=max(1, round(g.cols * cwp)), h=max(1, round(g.rows * chp)),
                        rows=g.rows, cols=g.cols, no_fg=True, scale="stretch")
        return t

    def _end(self, live: Live) -> None:
        if not live.ended:
            live.ended = True
            self.tp.release_canvas(live.v)  # it freezes to its last frame (l=f): the cells keep the view
            for t in live.textures:
                self.tp.release_texture(t)

    # ---- the main screen, passed through ----------------------------------------------------------------

    def _safe(self) -> bool:
        s = self.screen
        return s.idle and not s.origin and not s.insert and not self.pieces

    def _scan_main(self) -> None:
        s = self.screen
        stamp = (s.scrolled, s.r, tuple(s.gen[:s.r]))
        if stamp == self._last_scan:
            return
        if not self._safe():
            log(f"main scan waits: idle {s.idle} origin {s.origin} insert {s.insert}")
            return
        self._last_scan = stamp
        skip = {r for r in range(s.r) if not s.known[r]}
        for live in self.live:
            for i, g in enumerate(live.regions):
                if live.alive[i]:
                    row = live.row(i, s)
                    skip.update(range(max(0, row), max(0, row + g.rows)))
        regions = shapes.find(s, range(0, s.r), skip)
        log(f"main scan rows 0-{s.r}: {[(g.kind, g.rect) for g in regions]}")
        if not regions:
            return
        live = self._define(regions, live=False)
        buf = ["\x1b[?25l"]
        for g, t in zip(regions, live.textures):
            for r in range(g.top, g.top + g.rows):
                self._emit(buf, r, g.left, g.left + g.cols, [(g.left, g.left + g.cols, t, r - g.top)])
        self._restore_cursor(buf)
        self.live.append(live)
        while sum(1 for x in self.live if not x.ended) > MAX_LIVE:
            self._end(next(x for x in self.live if not x.ended))
        self.live = [x for x in self.live if not x.ended or any(x.alive)]

    def _check_live(self) -> None:
        """A shape whose text the child changed is no longer drawn (the terminal unbound its cells)."""
        s = self.screen
        for live in self.live:
            for i, g in enumerate(live.regions):
                if not live.alive[i]:
                    continue
                row = live.row(i, s)
                if row < 0 or row + g.rows > s.rows:
                    live.alive[i] = False  # gone into the scrollback, as it is
                    continue
                if any(s.line(row + k)[g.left:g.left + g.cols] != live.texts[i][k] for k in range(g.rows)):
                    live.alive[i] = False
            if not any(live.alive) and not live.ended and all(live.row(i, s) >= 0 for i in range(len(live.regions))):
                self._end(live)  # every shape of it was overwritten
        self.live = [x for x in self.live if not x.ended or any(x.alive)]

    # ---- drawing the screen ourselves -------------------------------------------------------------------

    def _draw_main(self, touched: list[Live]) -> None:
        """The child is rewriting a shape on the main screen: draw the screen from here on, so the shape
        stays bound, and becomes live."""
        s = self.screen
        self.pieces = [(k, t) for k, t in self.pieces if k is Kind.OTHER]
        self.drawing, self.drawing_main = True, True
        self.rendered = [None] * s.rows
        self.rendered_scrolled = s.scrolled
        keep = touched[-1]
        for live in touched[:-1]:
            self._end(live)
        self.live = [x for x in self.live if x not in touched]
        if keep.ended:
            self.view, self.view_sig = None, None
        else:
            # Its shapes where they are now: the same rectangles take new models, live.
            for i, g in enumerate(keep.regions):
                g.top = keep.row(i, s)
            self.view = keep
            self.view_sig = [g.signature() for g in keep.regions]
        log("main screen: drawing it (a shape was rewritten)")

    def _hand_back(self) -> None:
        """Quiet a while on the main screen: draw what is left, freeze the view, pass through again."""
        s = self.screen
        if any(self.rendered[r] != s.gen[r] for r in range(s.rows)) or s.scrolled != self.rendered_scrolled:
            self._render_frame()
            return
        if self.view is not None:
            self.view.abs_tops = [s.scrolled + g.top for g in self.view.regions]
            self.view.texts = [[s.line(r)[g.left:g.left + g.cols] for r in range(g.top, g.top + g.rows)]
                               for g in self.view.regions]
            self._end(self.view)
        self.view, self.view_sig = None, None
        self.drawing = self.drawing_main = False
        self._last_scan = (s.scrolled, s.r, tuple(s.gen[:s.r]))  # the view just frozen covers it
        log("main screen: passing through again")

    def _scan_view(self) -> None:
        s = self.screen
        skip = set() if s.alt_active else {r for r in range(s.rows) if not s.known[r]}
        regions = shapes.find(s, range(s.rows), skip)
        view = self.view
        if view is not None and not view.ended and view.origin == (0, 0, s.rows, s.cols):
            # The same page takes whatever the screen shows now: moved shapes only move their textures.
            old = [g.rect for g in view.regions]
            new = [g.rect for g in regions]
            if new != old:
                log(f"view moves: {[(g.kind, g.rect) for g in regions]}")
                textures = [self._texture(view, g, view.textures[i] if i < len(view.textures) else None)
                            for i, g in enumerate(regions)]
                for t in view.textures[len(regions):]:
                    self.tp.release_texture(t)
                view.textures = textures
                for top, _, rows, _ in old + new:  # their rows: drawn again in their new runs
                    for r in range(top, min(s.rows, top + rows)):
                        self.rendered[r] = None
            if new != old or [g.model for g in regions] != [g.model for g in view.regions]:
                self.tp.send(view.v, "model", {"regions": [self._region_json(g, 0, 0) for g in regions]},
                             canvas=True)
            view.regions = regions
            return
        if not regions:
            return
        log(f"view: {[(g.kind, g.rect) for g in regions]}")
        if view is not None:
            self._end(view)
        self.view = self._define(regions, live=True, whole_screen=True)
        self.rendered = [None] * s.rows

    def _render_frame(self) -> None:
        s = self.screen
        buf = ["\x1b[?25l"]
        if self.drawing_main and s.scrolled > self.rendered_scrolled:
            # The child scrolled the main screen: scroll the terminal's too, so its lines reach the scrollback.
            n = s.scrolled - self.rendered_scrolled
            buf.append(f"\x1b[{s.rows};1H" + "\n" * min(n, s.rows))
            self.rendered = (self.rendered[n:] + [None] * n)[-s.rows:] if n < s.rows else [None] * s.rows
            self.rendered_scrolled = s.scrolled
        dirty = [r for r in range(s.rows) if self.rendered[r] != s.gen[r]]
        if not dirty and len(buf) == 1:
            return
        if not s.idle:
            return
        spans_by_row: dict[int, list] = {}
        if self.view is not None:
            for g, t in zip(self.view.regions, self.view.textures):
                for r in range(g.top, g.top + g.rows):
                    spans_by_row.setdefault(r, []).append((g.left, g.left + g.cols, t, r - g.top))
        for r in dirty:
            self._emit(buf, r, 0, s.cols, spans_by_row.get(r, []))
            self.rendered[r] = s.gen[r]
        self._restore_cursor(buf)
