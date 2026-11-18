"""The frame-shown check's capture (harness/checks/frame-shown.json; Linux under WSLg, an X11 client there).

After DELAY seconds, captures Termpaper's window as the X server holds it (what is on the screen, with xwd: no
window is focused or raised) and counts what is shown on the row under the anchor bar the check printed (a
row of 60 coloured cells): the cells inked after the prompt's "$ ", less the cursor's.
Writes "frame-shown: <characters> of <expected>" to OUT, so the check can read it once the capture is done.

    python3 frame_shown.py DELAY EXPECTED OUT
"""
import os
import re
import struct
import subprocess
import sys
import time

detail = ""
delay, expected, out = float(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
# WSLg's own display: a .bashrc may point DISPLAY at an X server on the Windows host.
os.environ["DISPLAY"] = ":0"


def say(text: str) -> None:
    with open(out, "w") as f:
        f.write(text + "\n")


def window() -> str:
    tree = subprocess.run(["xwininfo", "-root", "-tree"], capture_output=True, text=True, timeout=10).stdout
    found = []
    for line in tree.splitlines():
        m = re.match(r"\s*(0x[0-9a-f]+) (.*?) (\d+)x(\d+)\+", line)
        if m and '"termpaper" "Termpaper"' in m.group(2) and "arness" not in m.group(2):
            found.append((int(m.group(3)) * int(m.group(4)), m.group(1)))
    if not found:
        raise RuntimeError("no Termpaper window")
    return max(found)[1]


def capture(wid: str):
    data = subprocess.run(["xwd", "-silent", "-id", wid], capture_output=True, timeout=10).stdout
    hdr = struct.unpack(">25I", data[:100])
    size, width, height, order, bpp, bpl, ncolors = hdr[0], hdr[4], hdr[5], hdr[7], hdr[11], hdr[12], hdr[19]
    if bpp != 32:
        raise RuntimeError(f"a {bpp}-bit capture")
    pix = data[size + ncolors * 12:]

    def at(x: int, y: int):
        p = pix[y * bpl + x * 4: y * bpl + x * 4 + 4]
        return (p[2], p[1], p[0]) if order == 0 else (p[1], p[2], p[3])

    return width, height, at


def count(width: int, height: int, at) -> int:
    # The anchor: the topmost rows with a long run of one saturated colour (the bar of coloured cells).
    bar = []
    for y in range(height):
        run, best, prev = 0, 0, None
        for x in range(0, width):
            c = at(x, y)
            saturated = max(c) - min(c) > 60
            run = run + 1 if saturated and c == prev else (1 if saturated else 0)
            prev = c
            best = max(best, run)
        if best > 200:
            bar.append(y)
        elif bar:
            break
    if not bar:
        raise RuntimeError("no anchor bar")
    top, bottom = bar[0], bar[-1]
    left = next(x for x in range(width) if max(at(x, top)) - min(at(x, top)) > 60)
    rows = range(bottom + 1, bottom + 1 + (bottom - top + 1))
    background = at(width - 2, rows[len(rows) // 2])
    ink = [any(sum(abs(a - b) for a, b in zip(at(x, y), background)) > 90 for y in rows) for x in range(left, width - 4)]
    # The bar is 60 cells: the cell width. Cells inked from the third (after "$ "), up to the first blank one,
    # less the cursor's: the characters shown.
    bar_width = 0
    while left + bar_width < width and max(at(left + bar_width, top)) - min(at(left + bar_width, top)) > 60:
        bar_width += 1
    cell = bar_width / 60
    cells = []
    for i in range(int((width - 4 - left) / cell)):
        cells.append(any(ink[x] for x in range(int(i * cell), min(int((i + 1) * cell), len(ink)))))
    shown = 0
    for on in cells[2:]:
        if not on:
            break
        shown += 1
    global detail
    detail = f"band {top}-{bottom}, cell {cell:.2f} px, cells inked {''.join('#' if c else '.' for c in cells[:24])}"
    return shown - 1  # the cursor's cell


try:
    time.sleep(delay)
    shown = count(*capture(window()))
    say(f"frame-shown: {shown} of {expected}; {detail}")
except Exception as e:  # the check reads why
    say(f"frame-shown: failed: {e}")
