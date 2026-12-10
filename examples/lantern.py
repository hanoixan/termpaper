#!/usr/bin/env python3
"""lantern: carry a lantern through a hedge maze, gathering sparks while shades wander after you
(examples/README.md). The Python twin of examples/c/lantern.c: for the same seed and keys the two send the
same bytes (examples/c/parity.py).

The maze is ASCII printed in glyph runs (RFC 9.4) over a grid of tiles a canvas page draws (9.2, 9.3.2), so
it copies as text and plays as text without the protocol. The page has first focus (7.4): it claims the
game's keys without a click and passes them on as page events (7.2). The canvas is l=r (9.8).

The game moves on a clock (--tick); with --step it moves one tick per key instead, so a scripted run is
the same every time."""
from __future__ import annotations

import re
import sys
import time

from _shared import MAX_CANVAS, Inbox, cell, connect, fail, page, page_key, rnd, setup_output, wants_help, write

PROGRAM = "lantern"
USAGE = (
    "usage: lantern [--seed N] [--tick MS] [--step]\n"
    "\n"
    "Carry the lantern (@) through the hedge maze and gather every spark (*).\n"
    "Shades (&) drift after you and snuff your wick; an oil flask (o) makes\n"
    "the lantern flare, and a flaring lantern sends shades back to their hollow.\n"
    "Arrow keys or w a s d steer, q quits. --tick MS sets the pace (20 to 2000,\n"
    "default 180); --step moves one tick per key (. waits); --seed N repeats\n"
    "the shades' wandering.\n"
)
TEX = 100           # texture of the atlas's first slot: slot k draws code point 32 + k
TILE = 16           # art pixels per tile side (lantern.html)
ATLAS = (16, 6)     # the atlas in tiles
WICKS = 3           # lives
FLARE = 16          # ticks an oil flask lasts
REST = 6            # ticks a banished shade waits in its hollow
SPARK, OIL, BANISH = 10, 25, 50
# Two original mazes, 25 x 13: # hedge, * spark, o oil flask, P the lantern's start, S a shade's start.
MAZES = (
    ("The hedge garden", (
        "#########################",
        "#o**********#**********o#",
        "#*###*#####*#*#####*###*#",
        "#*#*****#*******#*****#*#",
        "#*#*###*#*##S##*#*###*#*#",
        "#*****#***#S S#***#*****#",
        "###*#*###*##*##*###*#*###",
        "#***#*****  P  *****#***#",
        "#*#####*#########*#####*#",
        "#*******#*******#*******#",
        "#*#####*#*#####*#*#####*#",
        "#o*********************o#",
        "#########################",
    )),
    ("The orchard", (
        "#########################",
        "#***#*******o*******#***#",
        "#*#*#*#####*#*#####*#*#*#",
        "#*#***#***#***#***#***#*#",
        "#*###*#*#*##S##*#*#*###*#",
        "#o****#*#*#S S#*#*#****o#",
        "#*###*#*#*#####*#*#*###*#",
        "#*****#*#*******#*#*****#",
        "###*###*###*P*###*###*###",
        "#*****#*****#*****#*****#",
        "#*###*#*###*#*###*#*###*#",
        "#***********#***********#",
        "#########################",
    )),
)
W, H = 25, 13
COLORS = {"#": "32", "*": "93", "o": "33", "@": "97", "&": "35", "%": "36", " ": "39"}
DIRS = ((0, -1), (-1, 0), (0, 1), (1, 0))  # the order shades weigh their ways: up, left, down, right
MOVES = {"up": (0, -1), "w": (0, -1), "left": (-1, 0), "a": (-1, 0), "down": (0, 1), "s": (0, 1),
         "right": (1, 0), "d": (1, 0)}


class Rng:
    """xorshift32 (13, 17, 5), as rogue's: the same numbers as lantern.c for the same seed."""

    def __init__(self, seed: int):
        self.s = (seed & 0xFFFFFFFF) or 1

    def below(self, n: int) -> int:
        s = self.s
        s ^= (s << 13) & 0xFFFFFFFF
        s ^= s >> 17
        s ^= (s << 5) & 0xFFFFFFFF
        self.s = s
        return s % n


class Game:
    def __init__(self, rng: Rng):
        self.rng = rng
        self.score, self.wicks, self.level = 0, WICKS, 0
        self.over: str | None = None
        self.load(0)
        self.message = "Gather every spark (*)."

    def load(self, level: int) -> None:
        self.level = level
        rows = MAZES[level][1]
        self.tiles = [[" " if ch in "PS" else ch for ch in row] for row in rows]
        self.start = next((x, y) for y, row in enumerate(rows) for x, ch in enumerate(row) if ch == "P")
        self.homes = [(x, y) for y, row in enumerate(rows) for x, ch in enumerate(row) if ch == "S"]
        self.sparks = sum(row.count("*") for row in rows)
        self.reset()

    def reset(self) -> None:
        """Everyone back to their starts: a new level, or a wick lost."""
        self.px, self.py = self.start
        self.dir = self.wanted = (0, 0)
        self.shades = [[x, y, 0, 0, 4 + 6 * i] for i, (x, y) in enumerate(self.homes)]  # x, y, dx, dy, rest
        self.flare = 0
        self.ticks = 0

    def open(self, x: int, y: int) -> bool:
        return self.tiles[y][x] != "#"

    def tick(self) -> None:
        wx, wy = self.wanted
        if (wx or wy) and self.open(self.px + wx, self.py + wy):
            self.dir = self.wanted
        dx, dy = self.dir
        if (dx or dy) and self.open(self.px + dx, self.py + dy):
            self.px, self.py = self.px + dx, self.py + dy
            self.gather()
        if self.meet() or self.over is not None or self.cleared():
            return
        self.drift()
        if self.meet():
            return
        if self.flare > 0:
            self.flare -= 1
        self.ticks += 1

    def gather(self) -> None:
        here = self.tiles[self.py][self.px]
        if here == "*":
            self.score += SPARK
            self.sparks -= 1
            self.message = ""
        elif here == "o":
            self.score += OIL
            self.flare = FLARE
            self.message = "The lantern flares!"
        self.tiles[self.py][self.px] = " "

    def cleared(self) -> bool:
        if self.sparks > 0:
            return False
        if self.level + 1 < len(MAZES):
            self.load(self.level + 1)
            self.message = f"{MAZES[self.level][0]}: more sparks."
        else:
            self.over = f"Every spark is gathered. Score {self.score}."
        return True

    def meet(self) -> bool:
        """A shade on the lantern's cell: banished while it flares, else a wick lost. True when the round
        ended (a wick lost)."""
        for i, shade in enumerate(self.shades):
            if (shade[0], shade[1]) != (self.px, self.py):
                continue
            if self.flare > 0:
                self.score += BANISH
                shade[0], shade[1] = self.homes[i]
                shade[2] = shade[3] = 0
                shade[4] = REST
                self.message = "A shade flees the light."
                continue
            self.wicks -= 1
            if self.wicks == 0:
                self.over = f"Your lantern goes out. Score {self.score}."
            else:
                self.message = "A shade snuffs a wick."
                self.reset()
            return True
        return False

    def drift(self) -> None:
        """Each shade takes a step: no turning back but at a dead end; one time in two the way that
        nears the lantern (or, while it flares, the way that leaves it), else a way at random. While the
        lantern flares, shades move every other tick."""
        for shade in self.shades:
            if shade[4] > 0:
                shade[4] -= 1
                continue
            if self.flare > 0 and self.ticks % 2 == 1:
                continue
            x, y, bx, by = shade[0], shade[1], -shade[2], -shade[3]
            ways = [(dx, dy) for dx, dy in DIRS if self.open(x + dx, y + dy) and ((dx, dy) != (bx, by) or not (bx or by))]
            if not ways:
                ways = [(bx, by)]
            if self.rng.below(2) == 0:
                best = None
                for dx, dy in ways:
                    d = abs(x + dx - self.px) + abs(y + dy - self.py)
                    if self.flare > 0:
                        d = -d
                    if best is None or d < best[0]:
                        best = (d, dx, dy)
                dx, dy = best[1], best[2]
            else:
                dx, dy = ways[self.rng.below(len(ways))]
            shade[0], shade[1], shade[2], shade[3] = x + dx, y + dy, dx, dy

    def cell(self, x: int, y: int) -> str:
        if (x, y) == (self.px, self.py):
            return "@"
        if any((s[0], s[1]) == (x, y) for s in self.shades):
            return "%" if self.flare > 0 else "&"
        return self.tiles[y][x]

    def status(self) -> str:
        text = f"Score {self.score} Wicks {self.wicks}" + (f" Lit {self.flare}" if self.flare else "")
        return text[:W]


def draw(tp, game: Game, up: bool) -> None:
    """The maze, a glyph run per row over its ASCII, then the status and message lines. `up`: over the last
    drawing; else at the cursor."""
    out = sys.stdout
    out.write(f"\r\x1b[{H + 1}A" if up else "\r")
    for y in range(H):
        tp.glyphs(TEX, 32, 95)
        color = None
        for x in range(W):
            ch = game.cell(x, y)
            if COLORS[ch] != color:
                color = COLORS[ch]
                out.write(f"\x1b[{color}m")
            out.write(ch)
        tp.pen_end()
        out.write("\x1b[0m\r\n")
    out.write(f"\x1b[2K{game.status()}\r\n\x1b[2K{game.message[:W]}")
    out.flush()


def play(tp, game: Game, inbox: Inbox, tick: float | None) -> None:
    """Until the game ends or q. With a tick (seconds), the clock starts at the first move; with None
    (--step), a move key or . is one tick."""
    drawn = False
    deadline = None
    while game.over is None:
        timeout = None if deadline is None else max(0.0, deadline - time.monotonic())
        kind, value = inbox.wait(("redraw", "key", "page-key"), timeout)
        if kind is None:
            deadline += tick
            game.tick()
        elif kind == "redraw":
            # In place after a lapse; at the cursor first, and after Ctrl+Z and fg (the old maze is gone).
            draw(tp, game, up=drawn and not value)
            drawn = True
            if deadline is not None:  # after Ctrl+Z and fg: the clock starts again, with no ticks to catch up
                deadline = time.monotonic() + tick
            continue
        else:
            key = value if kind == "key" else page_key(value)
            if key == "q":
                game.over = f"You set the lantern down. Score {game.score}."
                return
            if key in MOVES:
                game.wanted = MOVES[key]
            if tick is not None:
                if key in MOVES and deadline is None:
                    deadline = time.monotonic() + tick
                continue
            if key not in MOVES and key != ".":
                continue
            game.tick()
        draw(tp, game, up=drawn)
        drawn = True


def main(argv: list[str]) -> int:
    setup_output()
    args = argv[1:]
    if wants_help(args):
        write(USAGE)
        return 0
    seed, tick_ms, step = None, 180, False
    i = 0
    while i < len(args):
        value = args[i + 1] if i + 1 < len(args) else ""
        if args[i] == "--seed":
            if not re.fullmatch(r"[0-9]{1,9}", value):
                return fail(PROGRAM, "--seed needs a whole number (up to 9 digits)")
            seed = int(value)
            i += 2
        elif args[i] == "--tick":
            if not re.fullmatch(r"[0-9]{1,4}", value) or not 20 <= int(value) <= 2000:
                return fail(PROGRAM, "--tick needs a whole number from 20 to 2000")
            tick_ms = int(value)
            i += 2
        elif args[i] == "--step":
            step = True
            i += 1
        else:
            return fail(PROGRAM, f"unknown argument {args[i]}")
    if seed is None:
        seed = int(time.time())
    game = Game(Rng(seed))
    tp, meta = connect(True)
    try:
        inbox = Inbox()
        if meta is not None:
            # An art pixel is about a device pixel of a cell's height; the canvas stays within MAX_CANVAS.
            scale = max(1, min(MAX_CANVAS // (ATLAS[0] * TILE), rnd(cell(meta, "ch") * cell(meta, "dpr") / TILE)))
            tp.canvas(1, page("lantern", scale=scale), ATLAS[0] * TILE * scale, ATLAS[1] * TILE * scale, lifetime="r")
            tp.texture(TEX, 1, grid=ATLAS, no_fg=True, interactive=True, scale="stretch")
            tp.on("key", inbox.event("page-key"), canvas=True)
        tp.on_rebuild(inbox.rebuild(tp))  # the first drawing is its first item
        tp.on_input(inbox.key)
        try:
            play(tp, game, inbox, None if step else tick_ms / 1000)
            write(f"\r\n{game.over}\r\n")
        except KeyboardInterrupt:  # Ctrl+C: the shell's prompt on a line of its own
            write("\r\n")
        return 0
    finally:
        try:
            write("\x1b[0m")  # on every way out: no color left on the prompt
        finally:
            tp.close()


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:  # Ctrl+C before the game (the consent wait): the client gives the terminal back
        sys.exit(0)
