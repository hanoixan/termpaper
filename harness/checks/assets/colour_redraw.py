"""Draws as Claude Code does, for the colours check (harness/checks/colours.json).

Sets the palette (OSC 4), the default foreground and the cursor (OSC 10, 12; not the background, which
would colour the whole pane), then draws
the colour probe's sample lines (src/dev-harness/colour-probe.ts) and redraws them in place every 50 ms,
moving the cursor up over them and erasing each line first, as Ink does, until the time given (seconds,
90 by default) is up. Each sample line names the program's colour; the probe reads the cell after it.
"""

import sys
import time

if sys.platform == "win32":
    import ctypes

    kernel32 = ctypes.windll.kernel32
    handle = kernel32.GetStdHandle(-11)
    mode = ctypes.c_uint32()
    if kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
        kernel32.SetConsoleMode(handle, mode.value | 0x0004)  # ENABLE_VIRTUAL_TERMINAL_PROCESSING

BLOCK = "█"
LINES = [
    ("ansi", "fg", "#cd0000", "\x1b[31m", BLOCK),
    ("ansi", "bg", "#0000ee", "\x1b[44m", " "),
    ("p256", "fg", "#ff8700", "\x1b[38;5;208m", BLOCK),
    ("p256", "bg", "#005fff", "\x1b[48;5;27m", " "),
    ("rgb", "fg", "#c87828", "\x1b[38;2;200;120;40m", BLOCK),
    ("rgb", "bg", "#28a05a", "\x1b[48;2;40;160;90m", " "),
    ("osc4", "fg", "#ff40c0", "\x1b[38;5;100m", BLOCK),
    ("osc4", "bg", "#30c0a0", "\x1b[48;5;101m", " "),
    ("osc10", "fg", "#e0b030", "", BLOCK),
]


def main() -> None:
    seconds = float(sys.argv[1]) if len(sys.argv) > 1 else 90.0
    out = sys.stdout
    out.reconfigure(encoding="utf-8")
    out.write("\x1b]4;100;rgb:ff/40/c0\x07\x1b]4;101;rgb:30/c0/a0\x07\x1b]10;rgb:e0/b0/30\x07\x1b]12;rgb:10/e0/e0\x07")
    end = time.monotonic() + seconds
    frame = 0
    first = True
    while time.monotonic() < end:
        if not first:
            out.write(f"\x1b[{len(LINES) + 1}A")
        first = False
        out.write(f"\r\x1b[2Kframe {frame}\r\n")
        for name, kind, raw, sgr, cell in LINES:
            out.write(f"\r\x1b[2Ktpc {name} {kind} {raw} {sgr}{cell}\x1b[0m\r\n")
        out.flush()
        frame += 1
        time.sleep(0.05)
    out.write("colour-redraw done\r\n")
    out.flush()


main()
