"""A program that reads the mouse, as Claude Code does: it turns on button reports (?1000h) with SGR coordinates
(?1006h), reads its input raw, and prints each mouse report it reads, one a line:

    mouse press 2 at 10,5      (button 0 left, 1 middle, 2 right)
    mouse release 2 at 10,5 shift   (with the modifiers held, as the report has them)

and any other input as `read <bytes>`. q, or 120 s, ends it: the reports are turned off again, and it says how
many it read: `mouse-reader done: right presses 1, right releases 1, other reports 0`.
The pane-gear check (harness/checks/pane-gear.json) and the app suite's paneRightClick scene run it.

With `--leave-on` it turns the reports on (with focus reports, ?1004h) and ends at once without turning them off,
as a program that reads the mouse does when it is killed or its ssh connection drops; it says
`mouse-reader left them on`. The shell's next prompt must stop them (src/split-view.ts).

    python mouse_reader.py [--leave-on]
"""
import os
import re
import sys
import time

if sys.argv[1:] == ["--leave-on"]:
    sys.stdout.write("\x1b[?1000h\x1b[?1006h\x1b[?1004h")
    sys.stdout.write("mouse-reader left them on\r\n")
    sys.stdout.flush()
    sys.exit(0)

LIMIT_S = 120
REPORT = re.compile(rb"\x1b\[<(\d+);(\d+);(\d+)([Mm])")
# The start of a report whose rest has not been read yet.
PARTIAL = re.compile(rb"\x1b(\[(<[\d;]*)?)?$")

if os.name == "nt":
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    handle = kernel32.GetStdHandle(-10)  # STD_INPUT_HANDLE
    mode = wintypes.DWORD()
    kernel32.GetConsoleMode(handle, ctypes.byref(mode))
    saved = mode.value
    # Raw VT input: no line editing, echo or Ctrl+C handling; mouse reports arrive as the terminal sent them.
    ENABLE_EXTENDED_FLAGS = 0x80
    ENABLE_VIRTUAL_TERMINAL_INPUT = 0x200
    kernel32.SetConsoleMode(handle, ENABLE_EXTENDED_FLAGS | ENABLE_VIRTUAL_TERMINAL_INPUT)

    def ready() -> bool:
        return kernel32.WaitForSingleObject(handle, 200) == 0

    def read() -> bytes:
        buf = ctypes.create_unicode_buffer(256)
        n = wintypes.DWORD()
        if not kernel32.ReadConsoleW(handle, buf, 256, ctypes.byref(n), None):
            return b""
        return buf[: n.value].encode("utf-8", "replace")

    def restore() -> None:
        kernel32.SetConsoleMode(handle, saved)
else:
    import select
    import termios
    import tty

    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    tty.setraw(fd)

    def ready() -> bool:
        return bool(select.select([fd], [], [], 0.2)[0])

    def read() -> bytes:
        return os.read(fd, 256)

    def restore() -> None:
        termios.tcsetattr(fd, termios.TCSADRAIN, saved)


def say(line: str) -> None:
    sys.stdout.write(line + "\r\n")
    sys.stdout.flush()


sys.stdout.write("\x1b[?1000h\x1b[?1006h")
say("mouse-reader ready")
pending = b""
counts = {"press": 0, "release": 0, "other": 0}
end = time.monotonic() + LIMIT_S
try:
    while time.monotonic() < end:
        if not ready():
            continue
        data = read()
        if not data:
            continue
        pending += data
        while pending:
            m = REPORT.search(pending)
            if m and m.start() == 0:
                code, x, y, kind = int(m.group(1)), m.group(2).decode(), m.group(3).decode(), m.group(4)
                what = "press" if kind == b"M" else "release"
                # SGR's code: the button in its low bits and 64 and up, Shift 4, Alt 8, Ctrl 16, motion 32.
                button = code & ~(4 | 8 | 16)
                held = [name for bit, name in ((4, "shift"), (8, "alt"), (16, "ctrl")) if code & bit]
                counts[what if button == 2 else "other"] += 1
                say(" ".join([f"mouse {what} {button} at {x},{y}", *held]))
                pending = pending[m.end():]
            elif PARTIAL.match(pending):
                break  # a report still arriving
            else:
                cut = m.start() if m else len(pending)
                text = pending[:cut]
                pending = pending[cut:]
                if b"q" in text:
                    end = 0
                    break
                say(f"read {text!r}")
finally:
    sys.stdout.write("\x1b[?1000l\x1b[?1006l")
    sys.stdout.flush()
    restore()
    say(f"mouse-reader done: right presses {counts['press']}, right releases {counts['release']}, other reports {counts['other']}")
