"""glamify's main loop: the child in its own pty, its screen kept by an emulator (vt.py), and the shapes on
it upgraded in place (examples/glamify.py; examples/README.md, glamify).

glamify draws the screen itself, from the emulator, row by row as rows change. The child's modes, titles,
bells and queries pass on as they come; its drawing does not.

Holding. New lines of output are held back a moment instead of drawn. When the output pauses, the rows
above the cursor are searched for shapes (shapes.py). Rows that hold no shape are drawn then, as text. A
shape gets a canvas page that draws a modern view of it, and its rows are drawn only once that page says
it is ready (its first frame is out), each cell printed with its own character and colors inside a draw
run bound to the page's texture (RFC 9.4). So a shape goes from nothing to its view, never through its
text, while the text is still in the cells (copying gives it back) and scrolls with the output. Output that
keeps streaming is drawn as text after a short hold, and upgraded once it pauses; a page that is not ready
in time is drawn bound anyway (its text shows until its first frame).

Redraws. A program that redraws a shape in place (top), or any program on the alternate screen, gets one
live page for the whole screen: each change sends it a new model (an x message) and moves its textures,
and it eases to the new view; the page is never replaced, which would show text until the new page's first
frame. On the main screen, once the child is quiet a moment, the view freezes to a still where it is.

Scrollback. Lines the child scrolls off are drawn into the terminal's scrollback as they go (the emulator
keeps them), so the terminal's history is the child's.

The child's own Termpaper output. The terminal's replies that are not for glamify's scope go to the child
(on_foreign), so a program run under glamify can talk to the terminal itself. When the child writes a
Termpaper message, glamify draws what is pending, then passes the child's output through exactly as it
comes until the child is done (a prompt mark, or a quiet spell). The rows it touched are the child's: they
are never searched for shapes, nor drawn again unless their text changes.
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
from .vt import Cell, Kind, Screen, sgr

PAGE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "glamify.html")
MAX_CANVAS = 4096   # largest canvas side (RFC 9.2)
MAX_LIVE = 6        # live pages kept: the scope may have 8 (RFC 3.8)
QUIET_S = 0.06      # output paused this long: search the held rows
HOLD_S = 0.35       # output still streaming after this long: draw it as text
ANIMATION_S = 0.5   # a row changing again within this is animating: drawn at once, never held
READY_S = 0.6       # a page not ready after this long: draw its rows bound anyway
SCAN_S = 0.25       # a live view's screen is searched at most this often
SETTLE_S = 0.04     # and only once output has paused this long (never a half-drawn frame)
FRAME_S = 1 / 60    # the screen is drawn at most this often
HAND_BACK_S = 1.2   # a live view on the main screen freezes after this long quiet
RAW_QUIET_S = 2.0   # the child's own Termpaper output: passed through until this long quiet, or a prompt
OSC_1533 = "\x1b]1533;"
IN_START = "\x011533;"
PROMPT_MARKS = ("\x1b]133;A", "\x1b]7;", "\x1b]9;9;")
QUERY = re.compile(r"\x1b\[[?>=]?[\d;]*[nc]$")  # DSR, DA: the terminal answers where its cursor is
CPR = re.compile(r"\x1b\[(\d+);(\d+)R")
CPR_PREFIX = re.compile(r"\x1b(\[(\d+(;\d*)?)?)?")
_LOG = os.environ.get("GLAMIFY_LOG")


def log(message: str) -> None:
    """A line in the file GLAMIFY_LOG names, if it names one: what glamify found and did."""
    if _LOG:
        try:
            with open(_LOG, "a", encoding="utf-8") as f:
                f.write(f"{time.strftime('%H:%M:%S')} {message}\n")
        except OSError:
            pass  # a log that cannot be written never stops the program


class Out:
    """stdout for the client and glamify alike: each write is whole, so a message never lands inside
    another write."""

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
    scrolled away (Screen.scrolled + row); texts: what its cells held when it was found."""

    def __init__(self, v: int, regions: list[shapes.Region], screen: Screen):
        self.v = v
        self.regions = regions
        self.textures: list[int] = []
        self.abs_tops = [screen.scrolled + g.top for g in regions]
        self.texts = [[screen.line(r)[g.left:g.left + g.cols] for r in range(g.top, g.top + g.rows)]
                      for g in regions]
        self.alive = [True] * len(regions)
        self.ended = False             # its page is gone: frozen to its last frame
        self.ready_by: float | None = None  # waiting for its page's first frame until then
        self.origin = (0, 0, 1, 1)     # the canvas's cells: top, left, rows, cols
        self.cell_px = (1.0, 1.0)      # a cell in canvas pixels

    def row(self, i: int, screen: Screen) -> int:
        return self.abs_tops[i] - screen.scrolled

    def rows(self, screen: Screen) -> set[int]:
        """Screen rows of its shapes still followed."""
        out: set[int] = set()
        for i, g in enumerate(self.regions):
            if self.alive[i]:
                row = self.row(i, screen)
                out.update(r for r in range(row, row + g.rows) if 0 <= r < screen.rows)
        return out

    def rewritten(self, screen: Screen) -> list[int]:
        """Shapes on screen whose text the child changed."""
        out = []
        for i, g in enumerate(self.regions):
            row = self.row(i, screen)
            if not self.alive[i] or row < 0 or row + g.rows > screen.rows:
                continue
            if any(screen.line(row + k)[g.left:g.left + g.cols] != self.texts[i][k] for k in range(g.rows)):
                out.append(i)
        return out


class Glamify:
    def __init__(self, argv: list[str]):
        self.argv = argv
        self.out = Out()
        self.tp: Termpaper | None = None
        self.child = None
        self.screen: Screen | None = None
        self.pieces: list[str] = []      # output to pass on now, in order
        self.next_v = 1
        self.next_t = 1
        self.live: list[Live] = []       # shapes on the main screen, drawn bound
        self.view: Live | None = None    # the live view of a program that redraws (main or alternate screen)
        self.shown: list[tuple | None] = []  # what the terminal shows on each row (None: draw it again)
        self.shown_gen: list[int | None] = []
        self.shown_scrolled = 0
        self.main_shown: tuple | None = None  # the main screen's, while the alternate one is up
        self.hold_since: float | None = None
        self.hold_done = False           # the held rows were searched: draw them
        self.raw = False                 # passing the child's own Termpaper output through
        self.raw_since_counter = 0
        self.raw_last = 0.0
        self.raw_prompt = False
        self.foreign: set[int] = set()   # main-screen lines (scrolled + row) the child's own output drew
        self.rewritten: set[tuple[str, int, int]] = set()  # (kind, row, column) of shapes the child rewrote
        self.changed_at: list[float] = []  # per row: when glamify last saw it change
        self.animating: list[bool] = []    # per row: its last change came soon after the one before
        self.last_output = 0.0
        self.last_frame = 0.0
        self.last_view_scan = 0.0
        self._last_scan: tuple | None = None
        self.meta = {"r": 24, "c": 80, "cw": 8.0, "ch": 16.0, "dpr": 1.0}
        self._meta_lock = threading.Lock()
        self._meta_pending: dict | None = None
        self._ready_lock = threading.Lock()
        self._ready: set[int] = set()
        self._cpr_lock = threading.Lock()
        self._cpr_buf = ""
        self._cpr_wanted = False
        self._cpr_result: tuple[int, int] | None = None
        self._cpr_done = threading.Event()
        self._early_input: list[str] = []
        self._said_consent = False

    # ---- start and end ----------------------------------------------------------------------------------

    def run(self) -> int:
        tp = Termpaper(out=self.out)
        self.tp = tp
        if not tp.available:
            tp.close()
            import subprocess
            try:
                return subprocess.call(self.argv)  # not in Termpaper: nothing to upgrade
            except OSError as e:
                print(f"glamify: cannot run {self.argv[0]}: {e}", file=sys.stderr)
                return 127
        meta = tp.metadata("r", "c", "cw", "ch", "dpr")
        if meta:
            self.meta.update(meta)
        else:
            size = shutil.get_terminal_size()
            self.meta.update(r=size.lines, c=size.columns)
        rows, cols = int(self.meta["r"]), int(self.meta["c"])
        tp.on_input(self._on_input)
        tp.on_foreign(self._on_foreign)
        tp.on("ready", self._on_ready, canvas=True)
        s = self.screen = Screen(rows, cols)
        s.on_piece = self._on_piece
        cursor = self._query_cursor()
        if cursor:
            s.r, s.c = min(cursor[0], rows - 1), min(cursor[1], cols - 1)
        for r in range(s.r + (1 if s.c else 0)):
            s.known[r] = False  # what was there before glamify started
        self._take_shown()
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
            if not self.raw:
                self._draw(time.monotonic(), force=True)
            self._flush_pieces()
            code = self.child.wait()
            self.child.close()
            tp.close()
        return code

    def _loop(self) -> None:
        s = self.screen
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        while True:
            data = self.child.read(0.008 if self.hold_since is not None else 0.02)
            if data == b"":
                break
            now = time.monotonic()
            if data:
                scrolled = s.scrolled
                self.last_output = now
                self.hold_done = False
                s.feed(decoder.decode(data))
                self._flush_pieces()
                if not self.raw and not s.alt_active:
                    self._check_live(moved=s.scrolled != scrolled)
            self._take_meta()
            if self.raw:
                if s.idle and not self.pieces and (self.raw_prompt or now - self.raw_last >= RAW_QUIET_S):
                    self._end_raw()
                continue
            upgrading = self.tp.consent == "y"
            if not upgrading and not self._said_consent:
                log(f"consent {self.tp.consent}: nothing is upgraded until it is y")
                self._said_consent = True
            if upgrading:
                with self._ready_lock:
                    ready, self._ready = self._ready, set()
                for live in self.live + ([self.view] if self.view else []):
                    if live.ready_by is not None and (live.v in ready or now >= live.ready_by):
                        if live.v not in ready:
                            log(f"page {live.v} not ready in time: drawn bound anyway")
                        live.ready_by = None
                if self.view is not None or s.alt_active:
                    if now - self.last_view_scan >= SCAN_S and now - self.last_output >= SETTLE_S:
                        self.last_view_scan = now
                        self._scan_view()
                    if self.view is not None and not s.alt_active and now - self.last_output >= HAND_BACK_S:
                        self._hand_back()
                elif now - self.last_output >= QUIET_S and not self.hold_done:
                    self._scan_main()
                    self.hold_done = True
            if now - self.last_frame >= FRAME_S:
                self._draw(now, force=not upgrading)

    # ---- input, replies, size ---------------------------------------------------------------------------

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

    def _on_foreign(self, body: str) -> None:
        """The reader thread: a Termpaper message for another scope, the child's: framed again for it."""
        if self.child is not None:
            self.child.write((IN_START + body + "\x07").encode("utf-8", "surrogateescape"))

    def _on_ready(self, data) -> None:
        if isinstance(data, dict) and isinstance(data.get("v"), int):
            with self._ready_lock:
                self._ready.add(data["v"])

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
        self._draw(time.monotonic(), force=True)
        s.resize(rows, cols)
        self.child.resize(rows, cols)
        log(f"resized to {rows}x{cols}")
        if self.view is not None:
            self._end(self.view)
            self.view = None
        for live in self.live:
            live.alive = [False] * len(live.regions)  # still bound in the terminal, no longer followed here
        self.foreign.clear()
        if not s.alt_active:
            # The terminal reflowed its text, which the emulator cannot follow: start from where the cursor is.
            s.forget()
            cursor = self._query_cursor()
            if cursor:
                s.r, s.c = min(cursor[0], rows - 1), min(cursor[1], cols - 1)
            self._take_shown()
        else:
            self.shown = [None] * rows
            self.shown_gen = [None] * rows
            self.main_shown = None
        self._last_scan = None

    # ---- the child's output -----------------------------------------------------------------------------

    def _on_piece(self, kind: Kind, text: str) -> None:
        """Each whole piece of the child's output, as the emulator takes it in (vt.py)."""
        s = self.screen
        if self.raw:
            self.pieces.append(text)
            if text.startswith(OSC_1533):
                self.raw_last = time.monotonic()
            if text.startswith(PROMPT_MARKS):
                self.raw_prompt = True
            return
        if text.startswith(OSC_1533):
            # The child's own Termpaper output: the terminal up to date first, then everything as it comes.
            self._draw(time.monotonic(), force=True)
            self.raw = True
            self.raw_since_counter = s.counter
            self.raw_last = time.monotonic()
            self.raw_prompt = False
            self.pieces.append(text)
            log("the child's own Termpaper output: passing it through")
            return
        if kind is Kind.ALT_ON:
            # The main screen as the child left it, then the switch (which the emulator has made already).
            self._draw(time.monotonic(), force=True)
            self.main_shown = (self.shown, self.shown_gen, self.shown_scrolled)
            if self.view is not None:
                self._hand_back()
            self.pieces.append(text)
            self._flush_pieces()
            self.shown = [None] * s.rows
            self.shown_gen = [None] * s.rows
            log("alternate screen")
            return
        if kind is Kind.ALT_OFF:
            if self.view is not None:
                self._end(self.view)
                self.view = None
            self.pieces.append(text)
            self.pieces.append(sgr(s.fg, s.bg, s.at))
            self._flush_pieces()
            if self.main_shown is not None and len(self.main_shown[0]) == s.rows:
                self.shown, self.shown_gen, self.shown_scrolled = self.main_shown
            else:
                self.shown = [None] * s.rows
                self.shown_gen = [None] * s.rows
            self.main_shown = None
            self._last_scan = None
            log("main screen")
            return
        if kind is Kind.OTHER:
            if QUERY.match(text):
                self._draw(time.monotonic(), force=True)  # it answers with where its cursor is
            self.pieces.append(text)

    def _flush_pieces(self) -> None:
        if self.pieces:
            text = "".join(self.pieces)
            self.pieces = []
            self.out.write(text)

    def _end_raw(self) -> None:
        """The child is done with its own Termpaper output: what it drew is the terminal's, and is the
        emulator's too; rows it touched are the child's."""
        s = self.screen
        touched = [r for r in range(s.rows) if s.gen[r] > self.raw_since_counter]
        if not s.alt_active:
            self.foreign.update(s.scrolled + r for r in touched)
        self.raw = False
        self._take_shown()
        self._last_scan = None
        log(f"passing through ends: {len(touched)} rows are the child's")

    def _take_shown(self) -> None:
        """The terminal shows exactly the emulator's screen now."""
        s = self.screen
        self.shown = [tuple(row) for row in s.cells]
        self.shown_gen = list(s.gen)
        self.shown_scrolled = s.scrolled

    # ---- shapes on the main screen ----------------------------------------------------------------------

    def _check_live(self, moved: bool) -> None:
        """Shapes whose text the child rewrote are no longer followed. Where they were is remembered: if
        the next search finds the same kind of shape in the same place, the child redraws in place (top),
        and the screen becomes a live view."""
        s = self.screen
        for live in self.live:
            for i in live.rewritten(s):
                live.alive[i] = False
                if not moved:
                    g = live.regions[i]
                    self.rewritten.add((g.kind, live.row(i, s), g.left))
        self._prune()

    def _prune(self) -> None:
        s = self.screen
        keep = []
        for live in self.live:
            for i, g in enumerate(live.regions):
                if live.alive[i] and live.row(i, s) + g.rows <= 0:
                    live.alive[i] = False  # in the scrollback for good
            if any(live.alive):
                keep.append(live)
                continue
            self._end(live)
            for t in live.textures:
                self.tp.release_texture(t)
        self.live = keep
        while sum(1 for x in self.live if not x.ended) > MAX_LIVE:
            self._end(next(x for x in self.live if not x.ended))

    def _input_rows(self) -> set[int]:
        """The cursor's row and the rows its line wrapped from: where the child echoes what is typed."""
        s = self.screen
        r = s.r
        rows = {r}
        while r > 0 and s.wrapped[r]:
            r -= 1
            rows.add(r)
        return rows

    def _scan_main(self) -> None:
        s = self.screen
        top_of_input = min(self._input_rows())
        stamp = (s.scrolled, s.r, tuple(s.gen))
        if stamp == self._last_scan:
            return
        self._last_scan = stamp
        skip = {r for r in range(top_of_input) if not s.known[r] or s.scrolled + r in self.foreign}
        for live in self.live:
            skip |= live.rows(s)
        regions = shapes.find(s, range(0, top_of_input), skip)
        redrawn = any((g.kind, g.top, g.left) in self.rewritten for g in regions)
        self.rewritten.clear()
        if not regions:
            return
        if redrawn:
            # The same shapes, redrawn where they were: one live page for the whole screen from now on.
            log(f"redrawn in place, a live view: {[(g.kind, g.rect) for g in regions]}")
            self.view = self._define(regions, whole_screen=True)
            self.last_view_scan = time.monotonic()
            for r in self.view.rows(s):
                self.shown[r] = None
            return
        log(f"found: {[(g.kind, g.rect) for g in regions]}")
        live = self._define(regions, whole_screen=False)
        self.live.append(live)
        for r in live.rows(s):
            self.shown[r] = None  # drawn again, bound, once its page is ready
        self._prune()

    # ---- live views -------------------------------------------------------------------------------------

    def _scan_view(self) -> None:
        s = self.screen
        skip = set() if s.alt_active else {r for r in range(s.rows)
                                           if not s.known[r] or s.scrolled + r in self.foreign}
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
                        self.shown[r] = None
            if new != old or [g.model for g in regions] != [g.model for g in view.regions]:
                self.tp.send(view.v, "model", {"regions": [self._region_json(g, 0, 0) for g in regions]},
                             canvas=True)
            view.regions = regions
            view.abs_tops = [s.scrolled + g.top for g in regions]
            view.alive = [True] * len(regions)
            return
        if not regions:
            return
        log(f"view: {[(g.kind, g.rect) for g in regions]}")
        if view is not None and not view.ended:
            self._end(view)
        self.view = self._define(regions, whole_screen=True)
        self.shown = [None] * s.rows

    def _hand_back(self) -> None:
        """Quiet a while on the main screen: the view freezes where it is, and its shapes are drawn as any."""
        s = self.screen
        view, self.view = self.view, None
        if view is None:
            return
        if view.ended or not view.regions:
            self._end(view)
            return
        self._draw(time.monotonic(), force=True)
        view.abs_tops = [s.scrolled + g.top for g in view.regions]
        view.texts = [[s.line(r)[g.left:g.left + g.cols] for r in range(g.top, g.top + g.rows)]
                      for g in view.regions]
        view.alive = [True] * len(view.regions)
        self._end(view)
        self.live.append(view)
        self._last_scan = (s.scrolled, s.r, tuple(s.gen))
        log("the live view freezes")

    # ---- pages ------------------------------------------------------------------------------------------

    def _page(self, v: int, regions: list[shapes.Region], origin: tuple[int, int, int, int],
              live: bool) -> tuple[str, int, int, float]:
        top, left, rows, cols = origin
        cw, ch, dpr = float(self.meta["cw"]), float(self.meta["ch"]), float(self.meta["dpr"])
        scale = min(1.0, MAX_CANVAS / (cols * cw * dpr), MAX_CANVAS / (rows * ch * dpr))
        width, height = max(1, round(cols * cw * dpr * scale)), max(1, round(rows * ch * dpr * scale))
        config = {"v": v, "cw": cw, "ch": ch, "dpr": dpr, "scale": scale, "live": live,
                  "regions": [self._region_json(g, top, left) for g in regions]}
        with open(PAGE, encoding="utf-8") as f:
            page = f.read()
        script = json.dumps(config, separators=(",", ":"), ensure_ascii=False).replace("<", "\\u003c")
        return f"<script>window.CONFIG={script};</script>\n{page}", width, height, scale

    @staticmethod
    def _region_json(g: shapes.Region, top: int, left: int) -> dict:
        return {"id": f"{g.kind}:{g.top - top}:{g.left - left}", "kind": g.kind, "x": g.left - left,
                "y": g.top - top, "rows": g.rows, "cols": g.cols, "model": g.model}

    def _define(self, regions: list[shapes.Region], whole_screen: bool) -> Live:
        """A canvas drawing `regions`, and a texture for each. A live view's canvas covers the whole screen,
        so new shapes later only move textures and send a model."""
        s = self.screen
        if whole_screen:
            origin = (0, 0, s.rows, s.cols)
        else:
            top = min(g.top for g in regions)
            left = min(g.left for g in regions)
            origin = (top, left, max(g.top + g.rows for g in regions) - top,
                      max(g.left + g.cols for g in regions) - left)
        v = self.next_v
        self.next_v = self.next_v % 65535 + 1
        html, width, height, scale = self._page(v, regions, origin, whole_screen)
        self.tp.canvas(v, html, width, height, "f")
        live = Live(v, regions, s)
        live.origin = origin
        live.cell_px = (float(self.meta["cw"]) * float(self.meta["dpr"]) * scale,
                        float(self.meta["ch"]) * float(self.meta["dpr"]) * scale)
        live.textures = [self._texture(live, g, None) for g in regions]
        live.ready_by = time.monotonic() + READY_S
        return live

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
        """Its page ends: the canvas freezes to its last frame (l=f), and cells bound to it keep it."""
        if not live.ended:
            live.ended = True
            live.ready_by = None
            self.tp.release_canvas(live.v)

    # ---- drawing ----------------------------------------------------------------------------------------

    def _spans(self, line: int) -> list[tuple[int, int, int, int]]:
        """Draw runs on main-screen line `line` (scrolled + row), or alternate-screen row `line`:
        (start column, end column, texture, row offset)."""
        s = self.screen
        out = []
        sources = [self.view] if self.view is not None and not self.view.ended else []
        if not s.alt_active:
            sources += self.live
        for live in sources:
            for i, g in enumerate(live.regions):
                if not live.alive[i] or i >= len(live.textures):
                    continue
                top = live.abs_tops[i] if not s.alt_active else g.top
                if top <= line < top + g.rows:
                    out.append((g.left, g.left + g.cols, live.textures[i], line - top))
        return out

    def _waiting(self, line: int) -> bool:
        """Whether `line` is in a shape whose page is not ready yet."""
        s = self.screen
        for live in self.live + ([self.view] if self.view is not None else []):
            if live.ready_by is None:
                continue
            for i, g in enumerate(live.regions):
                top = live.abs_tops[i] if not s.alt_active else g.top
                if live.alive[i] and top <= line < top + g.rows:
                    return True
        return False

    def _draw(self, now: float, force: bool = False) -> None:
        """Bring the terminal's screen up to the emulator's: lines scrolled off go into its scrollback, then
        changed rows are drawn, the held ones (fresh output) only once searched, and a shape's rows only
        once its page is ready, unless `force`."""
        s = self.screen
        if not s.idle and not force:
            return
        self.last_frame = now
        buf: list[str] = []
        if not s.alt_active and s.scrolled > self.shown_scrolled:
            self._scroll_out(buf)
        base = 0 if s.alt_active else s.scrolled
        dirty = []
        for r in range(s.rows):
            if self.shown_gen[r] == s.gen[r] and self.shown[r] is not None:
                continue
            row = tuple(s.cells[r])
            if not s.alt_active and not s.known[r]:
                self.shown[r], self.shown_gen[r] = row, s.gen[r]  # not ours to draw
                continue
            if self.shown[r] == row:
                self.shown_gen[r] = s.gen[r]
                continue
            dirty.append(r)
        if len(self.changed_at) != s.rows:
            self.changed_at = [0.0] * s.rows
            self.animating = [False] * s.rows
        for r in dirty:
            if self.shown_gen[r] != -1:  # a change not seen before: how soon after the last one?
                self.animating[r] = self.shown_gen[r] is not None and now - self.changed_at[r] < ANIMATION_S
                self.changed_at[r] = now
                self.shown_gen[r] = -1   # seen; drawn now or once searched
        steady = {r for r in dirty if self.animating[r]}  # a spinner, a progress line: never held
        if not force and dirty and not s.alt_active and self.view is None and self.tp.consent == "y":
            inputs = self._input_rows()
            fresh = [r for r in dirty if r not in inputs and r not in steady]
            if fresh:
                if self.hold_since is None:
                    self.hold_since = now
                holding = not self.hold_done and now - self.hold_since < HOLD_S
                held = set(fresh) | inputs if holding else set()
                dirty = [r for r in dirty if not self._waiting(base + r) and r not in held]
            else:
                self.hold_since = None
                dirty = [r for r in dirty if not self._waiting(base + r)]
        elif not force:
            dirty = [r for r in dirty if not self._waiting(base + r)]
        if not dirty and not buf and not force:
            return
        if not any(not self._waiting(base + r) for r in range(s.rows) if self.shown[r] != tuple(s.cells[r])):
            self.hold_since = None
        for r in dirty:
            self._emit(buf, r, s.cells[r], self._spans(base + r))
            self.shown[r], self.shown_gen[r] = tuple(s.cells[r]), s.gen[r]
        if dirty or buf:
            self._restore_cursor(buf)

    def _scroll_out(self, buf: list[str]) -> None:
        """Lines the child scrolled off since the last frame: each drawn on the terminal's top row (unless
        it shows it already) and pushed into the scrollback by a line feed at the bottom."""
        s = self.screen
        n = s.scrolled - self.shown_scrolled
        first = s.scrolled - len(s.history)
        buf.append("\x1b[?25l")
        for line in range(self.shown_scrolled, s.scrolled):
            k = line - first
            if k >= 0:
                cells, known = s.history[k]
                if known and self.shown[0] != cells:
                    self._emit(buf, 0, list(cells), self._spans(line))
            buf.append(f"\x1b[{s.rows};1H\n")
            self.shown = self.shown[1:] + [tuple(Cell(" ", 0, 0, 0, 1) for _ in range(s.cols))]
            self.shown_gen = self.shown_gen[1:] + [None]
            if self.changed_at:
                self.changed_at = self.changed_at[1:] + [0.0]
                self.animating = self.animating[1:] + [False]
        self.shown_scrolled = s.scrolled
        if n > s.rows:
            log(f"{n} lines into the scrollback")

    def _emit(self, buf: list[str], r: int, row: list, spans: list[tuple[int, int, int, int]]) -> None:
        """Row r's cells at their place, each span in a draw run."""
        buf.append(f"\x1b[?25l\x1b[{r + 1};1H")
        attrs = None
        pen = None
        for c in range(len(row)):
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
        """The cursor, attributes and visibility as the child left them, including a wrap waiting at the
        last column (printing that column's character again there brings it back)."""
        s = self.screen
        if s.pending:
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
