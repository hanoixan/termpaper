#!/usr/bin/env python3
"""rogue: a small roguelike drawn with a tile atlas (examples/README.md). The Python twin of
examples/c/rogue.c: from the same seed the two make the same level and, for the same keys and clicks,
send the same bytes (examples/c/parity.py).

The map is ASCII printed in glyph runs (RFC 9.4) over a grid of tiles a canvas page draws (9.2, 9.3.2), so
it copies as text, and plays as text in a terminal without the protocol. A click on a tile is a page event
(9.11). The canvas is l=r: it disappears when the game ends or is suspended (9.8)."""
from __future__ import annotations

import re
import sys
import time

from _shared import (MAX_CANVAS, Inbox, cell, connect, fail, flag, page, page_key, rnd, setup_output, string,
                     wants_help, write)

PROGRAM = "rogue"
USAGE = (
    "usage: rogue [--seed N]\n"
    "\n"
    "Walk to the stairs (>) and leave with what you found. Arrow keys or h j k l\n"
    "move, . waits, q quits; walk into a monster to fight it. Click a tile to see\n"
    "what is there. --seed N makes the same level again.\n"
)
LIT, DIM = 100, 196  # the atlas's grid: slot k of the top six rows draws code point 32 + k; the bottom six, dimmed
TILE = 16            # art pixels per tile side (tiles.html)
ATLAS = (16, 12)     # the atlas in tiles: its canvas is ATLAS * TILE * scale pixels, at most MAX_CANVAS a side
DEPTH = 1            # one level, but the status line shows the depth all the same (spec 3)
MAX_HP = 12
NAMES = {"#": "a wall", ".": "the floor", "+": "a door", ">": "stairs down", "~": "water", "@": "yourself",
         "g": "a goblin", "o": "an orc", "r": "a rat", "!": "a potion", "$": "some gold", "?": "a scroll",
         " ": "nothing"}
COLOURS = {"#": "37", ".": "90", "+": "33", ">": "97", "~": "34", "@": "97", "g": "32", "o": "31", "r": "33",
           "!": "35", "$": "93", "?": "36", " ": "39"}
KINDS = {"g": "goblin", "o": "orc", "r": "rat"}
STRENGTH = {"g": (3, 2), "o": (5, 3), "r": (2, 1)}  # hit points, damage
MOVES = {"left": (-1, 0), "h": (-1, 0), "right": (1, 0), "l": (1, 0), "up": (0, -1), "k": (0, -1),
         "down": (0, 1), "j": (0, 1)}
WANDER = ((-1, 0), (1, 0), (0, -1), (0, 1))


class Rng:
    """xorshift32 (13, 17, 5): the same numbers as rogue.c for the same seed."""

    def __init__(self, seed: int):
        self.s = (seed & 0xFFFFFFFF) or 1

    def next(self) -> int:
        s = self.s
        s ^= (s << 13) & 0xFFFFFFFF
        s ^= s >> 17
        s ^= (s << 5) & 0xFFFFFFFF
        self.s = s
        return s

    def below(self, n: int) -> int:
        return self.next() % n


def sign(v: int) -> int:
    return (v > 0) - (v < 0)


class Game:
    """One level: rooms joined by corridors, three to five monsters, two or three items, and the stairs.
    Every call to the generator happens in the same order as in rogue.c."""

    def __init__(self, width: int, height: int, rng: Rng):
        self.w, self.h, self.rng = width, height, rng
        self.tiles = [["#"] * width for _ in range(height)]
        self.seen = [[False] * width for _ in range(height)]
        self.visible = [[False] * width for _ in range(height)]
        self.rooms: list[tuple[int, int, int, int]] = []
        self.monsters: list[list] = []  # [kind, x, y, hp]
        self.items: list[list] = []     # [kind, x, y]
        self.px = self.py = 0
        self.hp, self.gold, self.kills = MAX_HP, 0, 0
        self.over: str | None = None    # the closing line, once the game has ended
        self.build()
        self.message = "Find the stairs (>). Click a tile to look at it."
        self.see()

    def build(self) -> None:
        r = self.rng
        for _ in range(40):
            if len(self.rooms) == 8:
                break
            w, h = 4 + r.below(7), 3 + r.below(4)
            x, y = 1 + r.below(self.w - w - 1), 1 + r.below(self.h - h - 1)
            if any(not (x + w < rx or rx + rw < x or y + h < ry or ry + rh < y) for rx, ry, rw, rh in self.rooms):
                continue
            for yy in range(y, y + h):
                for xx in range(x, x + w):
                    self.tiles[yy][xx] = "."
            if self.rooms:
                px, py, pw, ph = self.rooms[-1]
                self.corridor(px + pw // 2, py + ph // 2, x + w // 2, y + h // 2)
            self.rooms.append((x, y, w, h))
        for rx, ry, rw, rh in self.rooms:  # doors: corridor cells in a room's wall ring
            for xx in range(rx - 1, rx + rw + 1):
                self.door(xx, ry - 1)
                self.door(xx, ry + rh)
            for yy in range(ry, ry + rh):
                self.door(rx - 1, yy)
                self.door(rx + rw, yy)
        x0, y0, w0, h0 = self.rooms[0]
        self.px, self.py = x0 + w0 // 2, y0 + h0 // 2
        xl, yl, wl, hl = self.rooms[-1]
        sx, sy = (xl + wl - 1, yl + hl - 1) if len(self.rooms) == 1 else (xl + wl // 2, yl + hl // 2)
        self.tiles[sy][sx] = ">"
        if len(self.rooms) >= 3:  # a pool in a room between the first and the last
            wx, wy, _, _ = self.rooms[1 + r.below(len(self.rooms) - 2)]
            for xx in (wx + 1, wx + 2):
                if self.tiles[wy + 1][xx] == ".":
                    self.tiles[wy + 1][xx] = "~"
        for _ in range(3 + r.below(3)):
            kind = "gor"[r.below(3)]
            spot = self.free_cell(away=True)
            if spot:
                self.monsters.append([kind, spot[0], spot[1], STRENGTH[kind][0]])
        for _ in range(2 + r.below(2)):
            kind = "!$?"[r.below(3)]
            spot = self.free_cell(away=False)
            if spot:
                self.items.append([kind, spot[0], spot[1]])

    def corridor(self, x0: int, y0: int, x1: int, y1: int) -> None:
        if self.rng.below(2):
            self.dig(x0, x1, y0, True)
            self.dig(y0, y1, x1, False)
        else:
            self.dig(y0, y1, x0, False)
            self.dig(x0, x1, y1, True)

    def dig(self, a: int, b: int, fixed: int, horizontal: bool) -> None:
        for i in range(min(a, b), max(a, b) + 1):
            x, y = (i, fixed) if horizontal else (fixed, i)
            if self.tiles[y][x] == "#":
                self.tiles[y][x] = "."

    def door(self, x: int, y: int) -> None:
        if 0 <= x < self.w and 0 <= y < self.h and self.tiles[y][x] == ".":
            self.tiles[y][x] = "+"

    def free_cell(self, away: bool) -> tuple[int, int] | None:
        """A free floor cell in a random room (not the first, when `away` and there is another), or None."""
        r = self.rng
        for _ in range(100):
            i = r.below(len(self.rooms))
            x0, y0, w0, h0 = self.rooms[i]
            x, y = x0 + r.below(w0), y0 + r.below(h0)
            if away and i == 0 and len(self.rooms) > 1:
                continue
            if self.tiles[y][x] != "." or (x, y) == (self.px, self.py):
                continue
            if self.monster_at(x, y) or self.item_at(x, y):
                continue
            return x, y
        return None

    def monster_at(self, x: int, y: int) -> list | None:
        return next((m for m in self.monsters if m[1] == x and m[2] == y), None)

    def item_at(self, x: int, y: int) -> list | None:
        return next((it for it in self.items if it[1] == x and it[2] == y), None)

    def clear(self, x1: int, y1: int) -> bool:
        """No wall stands between the player and (x1, y1): Bresenham's line; the end may be a wall."""
        x0, y0 = self.px, self.py
        dx, dy = abs(x1 - x0), -abs(y1 - y0)
        sx, sy = (1 if x0 < x1 else -1), (1 if y0 < y1 else -1)
        err, x, y = dx + dy, x0, y0
        while (x, y) != (x1, y1):
            if (x, y) != (x0, y0) and self.tiles[y][x] == "#":
                return False
            e2 = 2 * err
            if e2 >= dy:
                err += dy
                x += sx
            if e2 <= dx:
                err += dx
                y += sy
        return True

    def see(self) -> None:
        """Field of view: within 6 cells and in a clear line; seen cells are remembered."""
        for y in range(self.h):
            for x in range(self.w):
                dx, dy = x - self.px, y - self.py
                self.visible[y][x] = dx * dx + dy * dy <= 36 and self.clear(x, y)
                if self.visible[y][x]:
                    self.seen[y][x] = True

    def reveal(self) -> None:
        """A scroll: every cell that is open, or next to an open cell, is remembered."""
        for y in range(self.h):
            for x in range(self.w):
                if any(0 <= x + dx < self.w and 0 <= y + dy < self.h and self.tiles[y + dy][x + dx] != "#"
                       for dy in (-1, 0, 1) for dx in (-1, 0, 1)):
                    self.seen[y][x] = True

    def cell(self, x: int, y: int) -> tuple[str, bool]:
        """What the map shows at (x, y), and whether it is lit (in sight); remembered cells show the ground
        and items, not monsters; unexplored cells are blank."""
        if self.visible[y][x]:
            if (x, y) == (self.px, self.py):
                return "@", True
            monster = self.monster_at(x, y)
            if monster:
                return monster[0], True
            item = self.item_at(x, y)
            return (item[0] if item else self.tiles[y][x]), True
        if self.seen[y][x]:
            item = self.item_at(x, y)
            return (item[0] if item else self.tiles[y][x]), False
        return " ", True

    def score(self, escaped: bool) -> int:
        return self.gold + 10 * self.kills + (50 if escaped else 0)

    def act(self, key: str) -> None:
        """A key: a move (into a monster, an attack), a wait, or nothing; then the monsters' turn."""
        if key == ".":
            self.message = "You wait."
        elif key in MOVES:
            dx, dy = MOVES[key]
            x, y = self.px + dx, self.py + dy
            monster = self.monster_at(x, y)
            if monster:
                self.attack(monster)
            elif self.tiles[y][x] == "#":
                self.message = "A wall blocks the way."
                return
            else:
                self.px, self.py = x, y
                self.step()
        else:
            return
        self.see()
        if self.over is None:
            self.monsters_act()

    def attack(self, monster: list) -> None:
        monster[3] -= 1 + self.rng.below(3)
        if monster[3] <= 0:
            self.monsters.remove(monster)
            self.kills += 1
            self.message = f"You kill the {KINDS[monster[0]]}."
        else:
            self.message = f"You hit the {KINDS[monster[0]]}."

    def step(self) -> None:
        item = self.item_at(self.px, self.py)
        here = self.tiles[self.py][self.px]
        if item:
            self.items.remove(item)
            if item[0] == "!":
                heal = min(5, MAX_HP - self.hp)
                self.hp += heal
                self.message = f"You drink a potion: +{heal} HP."
            elif item[0] == "$":
                n = 5 + self.rng.below(10)
                self.gold += n
                self.message = f"You pick up {n} gold."
            else:
                self.reveal()
                self.message = "You read a scroll: the level is revealed."
        elif here == ">":
            self.over = f"You take the stairs down. Score {self.score(True)}."
            self.message = "You find the stairs."
        elif here == "~":
            self.message = "You wade through the water."
        else:
            self.message = ""

    def monsters_act(self) -> None:
        """Next to you a monster attacks (one time in two); in sight it steps toward you; else it wanders."""
        for monster in list(self.monsters):
            kind, x, y = monster[0], monster[1], monster[2]
            if abs(x - self.px) + abs(y - self.py) == 1:
                if self.rng.below(2):
                    self.hp = max(0, self.hp - STRENGTH[kind][1])
                    self.message = (self.message + " " if self.message else "") + f"The {KINDS[kind]} hits you."
                    if self.hp == 0:
                        self.over = f"You die. Score {self.score(False)}."
                        return
                continue
            if self.visible[y][x]:
                steps = [(sign(self.px - x), 0), (0, sign(self.py - y))]
            else:
                d = self.rng.below(5)
                steps = [] if d == 4 else [WANDER[d]]
            for dx, dy in steps:
                if dx == 0 and dy == 0:
                    continue
                nx, ny = x + dx, y + dy
                if self.tiles[ny][nx] != "#" and self.monster_at(nx, ny) is None and (nx, ny) != (self.px, self.py):
                    monster[1], monster[2] = nx, ny
                    break

    def look(self, data) -> None:
        """A click on a tile (look): what is there. It never moves the player."""
        ch = string(data, "ch")
        if ch is None or len(ch) != 1 or ch not in NAMES:
            return
        self.message = ("You remember: " if flag(data, "dim") is True else "You see: ") + NAMES[ch] + "."


def status(game: Game) -> str:
    """The first status line: in words when it fits the map's width, else short (at most 18 characters:
    the gold is at most 42, the kills at most 5, so it fits the narrowest map, 20)."""
    wide = f"HP {game.hp}/{MAX_HP}  Depth {DEPTH}  Gold {game.gold}  Kills {game.kills}"
    return wide if len(wide) <= game.w else f"HP {game.hp}/{MAX_HP} D{DEPTH} ${game.gold} K{game.kills}"


def fit_line(text: str, width: int) -> str:
    """The message line, at most `width` characters: the whole sentences from its start that fit, else its
    words that fit and "...", else its first width - 3 characters and "..."."""
    if len(text) <= width:
        return text
    end = text.rfind(". ", 0, width + 1)
    if end >= 0:
        return text[:end + 1]
    cut = text.rfind(" ", 0, width - 2)
    return (text[:cut] if cut > 0 else text[:width - 3]) + "..."


def draw(tp, game: Game, up: bool) -> None:
    """The map, in glyph runs over its ASCII (lit cells from the top half of the atlas, remembered ones
    faint from the bottom half), then two status lines. `up`: over the last drawing; else at the cursor."""
    out = sys.stdout
    out.write(f"\r\x1b[{game.h + 1}A" if up else "\r")
    for y in range(game.h):
        lit = colour = None
        for x in range(game.w):
            ch, now = game.cell(x, y)
            if now != lit:
                tp.glyphs(LIT if now else DIM, 32, 95)
                out.write("\x1b[22m" if now else "\x1b[2m")
                lit = now
            if COLOURS[ch] != colour:
                colour = COLOURS[ch]
                out.write(f"\x1b[{colour}m")
            out.write(ch)
        tp.pen_end()
        out.write("\x1b[0m\r\n")
    out.write(f"\x1b[2K{status(game)}\r\n\x1b[2K{fit_line(game.message, game.w)}")
    out.flush()


def play(tp, game: Game, inbox: Inbox) -> None:
    drawn = False
    while game.over is None:
        kind, value = inbox.wait(("redraw", "key", "page-key", "look"))
        if kind == "redraw":
            # In place after a lapse; at the cursor first, and after Ctrl+Z and fg (the old map is gone).
            draw(tp, game, up=drawn and not value)
            drawn = True
            continue
        if kind == "look":
            game.look(value)
        else:
            key = value if kind == "key" else page_key(value)
            if key == "q":
                game.over = f"You leave the dungeon. Score {game.score(False)}."
                return
            game.act(key)
        draw(tp, game, up=drawn)
        drawn = True


def main(argv: list[str]) -> int:
    setup_output()
    args = argv[1:]
    if wants_help(args):
        write(USAGE)
        return 0
    seed = None
    i = 0
    while i < len(args):
        if args[i] == "--seed" and i + 1 < len(args) and re.fullmatch(r"[0-9]{1,9}", args[i + 1]):
            seed = int(args[i + 1])
            i += 2
        elif args[i] == "--seed":
            return fail(PROGRAM, "--seed needs a whole number (up to 9 digits)")
        else:
            return fail(PROGRAM, f"unknown argument {args[i]}")
    if seed is None:
        seed = int(time.time())
    tp, meta = connect(True)
    try:
        # The pane's size, or a usual one; with no protocol the game plays in ASCII, keys from stdin.
        rows, cols = (meta.get("r") or 24, meta.get("c") or 80) if meta is not None else (24, 80)
        game = Game(max(20, min(60, cols - 1)), max(10, min(20, rows - 4)), Rng(seed))
        inbox = Inbox()
        if meta is not None:
            # An art pixel is about a device pixel of a cell's height; the canvas stays within MAX_CANVAS.
            scale = max(1, min(MAX_CANVAS // (ATLAS[0] * TILE), rnd(cell(meta, "ch") * cell(meta, "dpr") / TILE)))
            tp.canvas(1, page("tiles", scale=scale), ATLAS[0] * TILE * scale, ATLAS[1] * TILE * scale, lifetime="r")
            tp.texture(LIT, 1, grid=ATLAS, no_fg=True, interactive=True, scale="stretch")
            tp.on("look", inbox.event("look"), canvas=True)
            tp.on("key", inbox.event("page-key"), canvas=True)
        tp.on_rebuild(inbox.rebuild(tp))  # the first drawing is its first item
        tp.on_input(inbox.key)
        try:
            play(tp, game, inbox)
            write(f"\r\n{game.over}\r\n")
        except KeyboardInterrupt:  # Ctrl+C: the shell's prompt on a line of its own
            write("\r\n")
        return 0
    finally:
        try:
            write("\x1b[0m")  # on every way out, even a crash mid-draw: no colour left on the prompt
        finally:
            tp.close()


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:  # Ctrl+C before the game (the consent wait): the client gives the terminal back
        sys.exit(0)
