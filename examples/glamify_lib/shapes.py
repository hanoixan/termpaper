"""Finds text-UI shapes on a screen, by their shape alone: no rules for any program.

find() looks at rows of a Screen and returns Regions, each a rectangle of cells and a model of what it
shows, which the canvas page (examples/pages/glamify.html) draws as a modern view of the same thing:

- diagram: box-drawing frames and lines (Unicode, or ASCII +--+ boxes)
- tree:    branch lines (├── └──, or |-- `--)
- graph:   lane columns of * | / \\ before text (a commit graph's shape)
- meter:   [|||||    45.2%] gauges
- bars:    runs of █ (with eighths), one per row, starting in one column
- spark:   runs of ▁▂▃▄▅▆▇█
- stats:   "label: 12.3 unit, 4 unit, ..." lines
- table:   rows whose columns line up, with or without a header

Anything that does not clearly match is left alone: the fallback is always the text itself.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from .vt import BOLD, INVERSE, UNDERLINE, Cell, Screen

BOX = set("─━│┃┄┅┆┇┈┉┊┋┌┍┎┏┐┑┒┓└┕┖┗┘┙┚┛├┝┞┟┠┡┢┣┤┥┦┧┨┩┪┫┬┭┮┯┰┱┲┳┴┵┶┷┸┹┺┻┼┽┾┿╀╁╂╃╄╅╆╇╈╉╊╋"
          "═║╒╓╔╕╖╗╘╙╚╛╜╝╞╟╠╡╢╣╤╥╦╧╨╩╪╫╬╭╮╯╰╴╵╶╷")
ARROWS = set("▶►▸▷◀◄◂◁▲▼△▽→←↑↓⟶⟵")
TREE = re.compile(r"^(?P<indent> *)(?P<guides>(?:[│|]   |    )*)(?P<branch>[├└]── |[|`]-- )(?P<name>.*\S)\s*$")
GRAPH = re.compile(r"^(?P<lanes> *[*|/\\_](?:[ *|/\\_.-]*[*|/\\_])?)(?P<rest>(?: +\S.*)?)$")
HASH = re.compile(r"^([0-9a-f]{7,40})\b")
REFS = re.compile(r"^\(([^)]*)\)\s*")
METER = re.compile(r"\[(?P<fill>[|#=*█▓▒░:\-]+)(?P<gap> *)(?P<text>[^\[\]|#=*█]*?)\]")
FILL = set("|#=*█▓▒░:-")
BAR = re.compile(r"█+[▏▎▍▌▋▊▉]?|[▏▎▍▌▋▊▉]")
EIGHTHS = {"▏": 1, "▎": 2, "▍": 3, "▌": 4, "▋": 5, "▊": 6, "▉": 7, "█": 8}
SPARK = re.compile(r"[▁▂▃▄▅▆▇█]{4,}")
LEVELS = {ch: i + 1 for i, ch in enumerate("▁▂▃▄▅▆▇█")}
LABEL = re.compile(r"(?P<label>[A-Za-z%][\w%()/ .-]*?) *: +(?=\S)")
ITEM = re.compile(r"(?P<value>-?\d[\d,]*(?:\.\d+)?)(?P<unit>%| *[A-Za-z%][\w%+/-]*)?")
NUMBER = re.compile(r"^[-+]?\d[\d,]*(?:\.\d+)?$")
SIZE = re.compile(r"^(?P<n>\d+(?:\.\d+)?)(?P<u>[KMGTPE])(?:i?B)?$", re.I)
PERCENT = re.compile(r"^(?P<n>\d+(?:\.\d+)?)%$")
CLOCK = re.compile(r"^\d+:\d\d(?::\d\d)?(?:\.\d+)?$")
UNITS = {"K": 1 << 10, "M": 1 << 20, "G": 1 << 30, "T": 1 << 40, "P": 1 << 50, "E": 1 << 60}


@dataclass
class Region:
    kind: str
    top: int     # screen row
    left: int
    rows: int
    cols: int
    model: dict[str, Any] = field(default_factory=dict)

    @property
    def rect(self) -> tuple[int, int, int, int]:
        return self.top, self.left, self.rows, self.cols

    def signature(self) -> tuple:
        """What must stay the same for a live view to take new data instead of being drawn again."""
        return (self.kind, self.rect, self.model.get("shape"))


def _runs(cells: list[Cell], c0: int, c1: int) -> list[list]:
    """The colours of cells c0..c1 as [start, length, fg, bg, at] runs, relative to c0."""
    runs: list[list] = []
    for c in range(c0, c1):
        cell = cells[c]
        key = (cell.fg, cell.bg, cell.at)
        if runs and tuple(runs[-1][2:]) == key:
            runs[-1][1] += 1
        else:
            runs.append([c - c0, 1, *key])
    return runs


def _text(line: str) -> str:
    return line.replace("\0", "")


def _span_cells(cells: list[Cell], c0: int, c1: int) -> tuple[int, int, int]:
    """The most common (fg, at) of the non-blank cells c0..c1, and how many there were."""
    counts: dict[tuple[int, int], int] = {}
    for c in range(c0, c1):
        if cells[c].ch.strip():
            key = (cells[c].fg, cells[c].at & (BOLD | INVERSE | UNDERLINE))
            counts[key] = counts.get(key, 0) + 1
    if not counts:
        return 0, 0, 0
    (fg, at), n = max(counts.items(), key=lambda kv: kv[1])
    return fg, at, n


class _Claims:
    def __init__(self, rows: int, cols: int):
        self.cells = [[False] * cols for _ in range(rows)]
        self.rows = [False] * rows

    def take(self, region: Region, whole_rows: bool) -> None:
        for r in range(region.top, region.top + region.rows):
            for c in range(region.left, region.left + region.cols):
                self.cells[r][c] = True
            if whole_rows:
                self.rows[r] = True

    def free(self, r: int, c0: int, c1: int) -> bool:
        return not self.rows[r] and not any(self.cells[r][c0:c1])


# ---- diagrams --------------------------------------------------------------------------------------------

def _ascii_boxes(lines: list[str], rows: range) -> set[tuple[int, int]]:
    """Cells of ASCII boxes (+--+ over | | over +--+) that close."""
    found: set[tuple[int, int]] = set()
    for r in rows:
        line = lines[r]
        for m in re.finditer(r"\+-{2,}\+", line):
            c0, c1 = m.start(), m.end() - 1
            for r2 in range(r + 2, rows.stop):
                l2 = lines[r2]
                if len(l2) > c1 and l2[c0] == "+" and l2[c1] == "+" and set(l2[c0 + 1:c1]) <= {"-"}:
                    sides = all(len(lines[k]) > c1 and lines[k][c0] in "|+" and lines[k][c1] in "|+"
                                for k in range(r + 1, r2))
                    if sides:
                        for c in range(c0, c1 + 1):
                            found.add((r, c))
                            found.add((r2, c))
                        for k in range(r + 1, r2):
                            found.add((k, c0))
                            found.add((k, c1))
                    break
                if len(l2) <= c1 or l2[c0] not in "|+" or l2[c1] not in "|+":
                    break
    return found


def _diagrams(screen: Screen, lines: list[str], rows: range, claims: _Claims) -> list[Region]:
    marks = {(r, c) for r in rows for c, ch in enumerate(lines[r]) if ch in BOX or ch in ARROWS}
    marks |= _ascii_boxes(lines, rows)
    if not marks:
        return []
    # Components of drawing cells, then joined across a gap of up to 3 columns or 1 row (arrows, labels);
    # a group is a diagram if one of its components is a frame of its own, not only a line.
    seen: set[tuple[int, int]] = set()
    boxes: list[list[int]] = []
    for start in sorted(marks):
        if start in seen:
            continue
        stack, comp = [start], []
        seen.add(start)
        while stack:
            r, c = stack.pop()
            comp.append((r, c))
            for dr in (-1, 0, 1):
                for dc in (-1, 0, 1):
                    n = (r + dr, c + dc)
                    if n in marks and n not in seen:
                        seen.add(n)
                        stack.append(n)
        r0 = min(p[0] for p in comp)
        r1 = max(p[0] for p in comp)
        c0 = min(p[1] for p in comp)
        c1 = max(p[1] for p in comp)
        frame = len(comp) >= 6 and r1 - r0 >= 2 and c1 - c0 >= 3
        boxes.append([r0, c0, r1, c1, frame])
    merged = True
    while merged:
        merged = False
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                a, b = boxes[i], boxes[j]
                if a[0] <= b[2] + 1 and b[0] <= a[2] + 1 and a[1] <= b[3] + 4 and b[1] <= a[3] + 4:
                    boxes[i] = [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]), a[4] or b[4]]
                    del boxes[j]
                    merged = True
                    break
            if merged:
                break
    out = []
    for r0, c0, r1, c1, frame in boxes:
        if not frame:
            continue
        # Labels that run past the frame on its rows belong to the drawing too (an arrow's caption).
        for r in range(r0, r1 + 1):
            line = lines[r].rstrip()
            while c1 + 1 < len(line) and line[c1 + 1] != " ":
                c1 += 1
        region = Region("diagram", r0, c0, r1 - r0 + 1, c1 - c0 + 1)
        if not all(claims.free(r, c0, c1 + 1) for r in range(r0, r1 + 1)):
            continue
        cells = screen.cells
        region.model = {
            "lines": [lines[r][c0:c1 + 1] for r in range(r0, r1 + 1)],
            "runs": [_runs(cells[r], c0, c1 + 1) for r in range(r0, r1 + 1)],
        }
        out.append(region)
    return out


# ---- trees and graphs --------------------------------------------------------------------------------------

def _trees(screen: Screen, lines: list[str], rows: range, claims: _Claims) -> list[Region]:
    out = []
    r = rows.start
    while r < rows.stop:
        if not TREE.match(lines[r].rstrip("\0")) or not claims.free(r, 0, screen.cols):
            r += 1
            continue
        start = r
        while r < rows.stop and TREE.match(lines[r]) and claims.free(r, 0, screen.cols):
            r += 1
        end = r
        if end - start < 2:
            continue
        top = start
        root = None
        if start > rows.start and lines[start - 1].strip() and not TREE.match(lines[start - 1]) \
                and claims.free(start - 1, 0, screen.cols):
            top = start - 1
            root = _text(lines[top]).strip()
        items = []
        left = min(TREE.match(lines[k]).start("guides") for k in range(start, end))
        width = 0
        for k in range(start, end):
            m = TREE.match(lines[k])
            fg, at, _ = _span_cells(screen.cells[k], m.start("name"), m.end("name"))
            items.append({"depth": len(m.group("guides")) // 4, "name": _text(m.group("name")),
                          "last": m.group("branch")[0] in "└`", "fg": fg, "at": at})
            width = max(width, m.end("name"))
        if root is not None:
            width = max(width, len(lines[top].rstrip()))
        region = Region("tree", top, left, end - top, max(4, width - left))
        region.model = {"root": root, "items": items}
        out.append(region)
    return out


def _graphs(screen: Screen, lines: list[str], rows: range, claims: _Claims) -> list[Region]:
    out = []
    r = rows.start
    while r < rows.stop:
        start = r
        while r < rows.stop and claims.free(r, 0, screen.cols):
            if r > start and screen.wrapped[r]:
                r += 1  # the line above goes on here
                continue
            m = GRAPH.match(_text(lines[r]).rstrip())
            if not m or "\0" in lines[r]:
                break
            r += 1
        if r == start:
            r += 1
            continue
        block = range(start, r)
        texts = [_text(lines[k]).rstrip() for k in block]
        heads = [t for k, t in zip(block, texts) if not (k > start and screen.wrapped[k])]
        if len(heads) < 3 or sum(1 for t in heads if "*" in GRAPH.match(t).group("lanes")) < 2:
            continue
        entries: list[dict[str, Any]] = []
        width = 0
        for k, t in zip(block, texts):
            if k > start and screen.wrapped[k]:
                # A wrapped message: its lanes go on straight down beside it.
                lanes = "".join("|" if ch in "*|" else " " for ch in entries[-1]["lanes"]).rstrip()
                entries.append({"lanes": lanes, "hash": None, "refs": [], "text": t.strip(),
                                "fg": entries[-1]["fg"], "cont": True})
                width = max(width, len(t))
                continue
            m = GRAPH.match(t)
            rest = m.group("rest").strip()
            entry: dict[str, Any] = {"lanes": m.group("lanes"), "hash": None, "refs": [], "text": rest}
            h = HASH.match(rest)
            if h:
                entry["hash"] = h.group(1)
                rest = rest[h.end():].lstrip()
                refs = REFS.match(rest)
                if refs:
                    entry["refs"] = [x.strip() for x in refs.group(1).split(",") if x.strip()]
                    rest = rest[refs.end():]
                entry["text"] = rest
            fg, at, _ = _span_cells(screen.cells[k], m.end("lanes"), len(t))
            entry["fg"] = fg
            entries.append(entry)
            width = max(width, len(t))
        region = Region("graph", start, 0, len(block), width)
        region.model = {"rows": entries}
        out.append(region)
    return out


# ---- meters, bars, sparklines, stats ---------------------------------------------------------------------

def _meters(screen: Screen, lines: list[str], rows: range, claims: _Claims) -> list[Region]:
    out = []
    for r in rows:
        line = lines[r]
        for m in METER.finditer(line):
            width = m.end() - m.start() - 2
            if width < 6 or not claims.free(r, m.start(), m.end()):
                continue
            text = m.group("text").strip()
            frac = len(m.group("fill")) / width
            pct = re.search(r"(\d+(?:\.\d+)?)%", text)
            if pct:
                frac = min(1.0, float(pct.group(1)) / 100)
            cells = screen.cells[r]
            segments: list[list[int]] = []
            for c in range(m.start("fill"), m.end("fill")):
                if segments and segments[-1][1] == cells[c].fg:
                    segments[-1][0] += 1
                else:
                    segments.append([1, cells[c].fg])
            region = Region("meter", r, m.start(), 1, m.end() - m.start())
            region.model = {"frac": frac, "text": _text(text), "segments": segments, "width": width,
                            "shape": "meter"}
            out.append(region)
    return out


def _bars(screen: Screen, lines: list[str], rows: range, claims: _Claims) -> list[Region]:
    out = []
    found: dict[int, list[tuple[int, int, float, int]]] = {}
    for r in rows:
        for m in BAR.finditer(lines[r]):
            if m.end() - m.start() >= 1 and claims.free(r, m.start(), m.end()):
                value = sum(EIGHTHS[ch] for ch in m.group()) / 8
                found.setdefault(m.start(), []).append((r, m.end(), value, screen.cells[r][m.start()].fg))
    for c0, hits in found.items():
        hits.sort()
        group: list = []
        for hit in hits + [None]:
            if hit is not None and (not group or hit[0] == group[-1][0] + 1):
                group.append(hit)
                continue
            if len(group) >= 2 and max(g[2] for g in group) >= 3:
                c1 = max(g[1] for g in group)
                region = Region("bars", group[0][0], c0, len(group), c1 - c0)
                region.model = {"values": [g[2] for g in group], "fgs": [g[3] for g in group], "cols": c1 - c0}
                out.append(region)
            group = [hit] if hit is not None else []
    return out


def _sparks(screen: Screen, lines: list[str], rows: range, claims: _Claims) -> list[Region]:
    out = []
    for r in rows:
        for m in SPARK.finditer(lines[r]):
            if len(set(m.group())) < 2 or not claims.free(r, m.start(), m.end()):
                continue
            region = Region("spark", r, m.start(), 1, m.end() - m.start())
            region.model = {"values": [LEVELS[ch] for ch in m.group()], "fg": screen.cells[r][m.start()].fg,
                            "shape": "spark"}
            out.append(region)
    return out


def parse_stats(text: str) -> list[dict] | None:
    """'label: 1 unit, 2 unit' segments of a line; None unless it holds a label and two numbers."""
    labels = list(LABEL.finditer(text))
    if not labels:
        return None
    segments: list[dict] = []
    prefix = text[:labels[0].start()].strip()
    if prefix:
        segments.append({"label": prefix, "items": [], "plain": True})
    numbers = 0
    for i, lm in enumerate(labels):
        body = text[lm.end():labels[i + 1].start() if i + 1 < len(labels) else len(text)]
        items = []
        for part in [p.strip() for p in body.split(",")]:
            if not part:
                continue
            m = ITEM.fullmatch(part)
            if m:
                items.append({"value": m.group("value"), "unit": (m.group("unit") or "").strip()})
                numbers += 1
            else:
                items.append({"value": None, "unit": part})
        segments.append({"label": lm.group("label").strip(), "items": items})
    return segments if numbers >= 2 else None


def _stats(screen: Screen, lines: list[str], rows: range, claims: _Claims) -> list[Region]:
    out = []
    for r in rows:
        text = _text(lines[r]).rstrip()
        if "\0" in lines[r] or not text.strip() or not claims.free(r, 0, screen.cols):
            continue
        segments = parse_stats(text.strip())
        if segments is None:
            continue
        left = len(text) - len(text.lstrip())
        region = Region("stats", r, left, 1, screen.cols - left)
        labels = "|".join(seg["label"] for seg in segments if not seg.get("plain"))
        region.model = {"segments": segments, "shape": "stats:" + labels}
        out.append(region)
    return out


# ---- tables ----------------------------------------------------------------------------------------------

def _value(text: str) -> tuple[str, float] | None:
    t = text.strip()
    if NUMBER.match(t):
        return "number", float(t.replace(",", ""))
    m = PERCENT.match(t)
    if m:
        return "percent", float(m.group("n"))
    m = SIZE.match(t)
    if m:
        return "size", float(m.group("n")) * UNITS[m.group("u").upper()]
    if CLOCK.match(t):
        return "clock", 0.0
    return None


def _fields(lines: list[str]) -> list[tuple[int, int]]:
    """Column spans that every line leaves a space between."""
    width = max(len(line.rstrip()) for line in lines)
    gap = [all(c >= len(line) or line[c] == " " for line in lines) for c in range(width)]
    spans, c = [], 0
    while c < width:
        if gap[c]:
            c += 1
            continue
        start = c
        while c < width and not gap[c]:
            c += 1
        spans.append((start, c))
    return spans


def _table_at(screen: Screen, lines: list[str], block: list[int]) -> Region | None:
    if screen.wrapped[block[0]]:
        return None
    rows_all = block
    conts = {r for r in block if screen.wrapped[r]}  # a long row goes on here: it rides along
    block = [r for r in block if r not in conts]
    if len(block) < 3:
        return None
    texts = [lines[r].rstrip() for r in block]
    if any("\0" in t for t in texts):
        return None
    spans = _fields(texts)
    if len(spans) < 3:
        return None
    # Each column has something in most rows, and each row in most columns: free text that happens to
    # line up does not, and neither does a prompt or a summary line over the table.
    for c0, c1 in spans:
        filled = sum(1 for t in texts if t[c0:c1].strip())
        if filled < 0.6 * len(texts):
            return None
    for t in texts:
        if sum(1 for c0, c1 in spans if t[c0:c1].strip()) < 0.6 * len(spans):
            return None
    header = False
    first = screen.cells[block[0]]
    body_at = {screen.cells[r][c].at & (INVERSE | BOLD | UNDERLINE) for r in block[1:] for c in range(spans[0][0], spans[0][1])}
    head_at = {first[c].at & (INVERSE | BOLD | UNDERLINE) for c in range(spans[0][0], spans[-1][1]) if first[c].ch.strip()}
    if head_at and head_at.isdisjoint(body_at) and any(head_at):
        header = True
    fields = []
    for c0, c1 in spans:
        cells_text = [t[c0:c1].strip() for t in texts]
        body = cells_text[1:] if len(cells_text) > 3 else cells_text
        kinds: dict[str, int] = {}
        for x in body:
            v = _value(x)
            if v:
                kinds[v[0]] = kinds.get(v[0], 0) + 1
        kind = max(kinds, key=kinds.get) if kinds else "text"
        if kinds.get(kind, 0) < 0.8 * len([x for x in body if x]):
            kind = "text"
        if kind != "text" and _value(cells_text[0]) is None and cells_text[0]:
            header = True
        fields.append({"left": c0, "width": c1 - c0, "type": kind})
    left = spans[0][0]
    rows_model: list = []
    for r in rows_all:
        if r in conts:
            fg, _, _ = _span_cells(screen.cells[r], 0, screen.cols)
            rows_model.append({"cont": _text(lines[r]).strip(), "fg": fg})
            continue
        row = []
        cells = screen.cells[r]
        for f in fields:
            c0 = f["left"]
            c1 = c0 + f["width"] if f is not fields[-1] else screen.cols
            text = _text(lines[r][c0:c1]).strip()
            fg, at, _ = _span_cells(cells, c0, c1)
            v = _value(text) if f["type"] != "text" and not (header and r == block[0]) else None
            row.append({"text": text, "fg": fg, "at": at, "value": v[1] if v else None})
        rows_model.append(row)
    for j, f in enumerate(fields):
        values = [row[j]["value"] for row in rows_model if isinstance(row, list) and row[j]["value"] is not None]
        f["max"] = max(values) if values else 0
        f["min"] = min(values) if values else 0
        f["left"] -= left
    region = Region("table", rows_all[0], left, len(rows_all), screen.cols - left)
    region.model = {"fields": fields, "header": header, "rows": rows_model,
                    "shape": "table:" + ",".join(f["type"] for f in fields)}
    return region


def _tables(screen: Screen, lines: list[str], rows: range, claims: _Claims) -> list[Region]:
    out = []
    blocks: list[list[int]] = []
    current: list[int] = []
    for r in rows:
        if lines[r].strip() and claims.free(r, 0, screen.cols):
            current.append(r)
        else:
            if current:
                blocks.append(current)
            current = []
    if current:
        blocks.append(current)
    for block in blocks:
        # Lines over the table (a prompt, a total) or under it (the next prompt) are left out.
        found = None
        for skip in range(0, min(6, len(block) - 2)):
            for trim in range(0, min(3, len(block) - skip - 2)):
                found = _table_at(screen, lines, block[skip:len(block) - trim])
                if found is not None:
                    break
            if found is not None:
                out.append(found)
                break
    return out


# ---- all of them -----------------------------------------------------------------------------------------

def find(screen: Screen, rows: range, skip_rows: set[int] = frozenset()) -> list[Region]:
    """Regions on screen rows `rows`, leaving out rows in skip_rows."""
    lines = [screen.line(r) for r in range(screen.rows)]
    claims = _Claims(screen.rows, screen.cols)
    for r in skip_rows:
        if 0 <= r < screen.rows:
            claims.rows[r] = True
    found: list[Region] = []
    for finder, whole in ((_diagrams, True), (_trees, True), (_graphs, True), (_meters, False),
                          (_bars, False), (_sparks, False), (_stats, True), (_tables, True)):
        for region in finder(screen, lines, rows, claims):
            claims.take(region, whole)
            found.append(region)
    found.sort(key=lambda g: (g.top, g.left))
    return found
