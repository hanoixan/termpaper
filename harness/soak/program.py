#!/usr/bin/env python3
"""The soak test's protocol programs (reference/designs/soak-test.md), run in a pane by the soak.program
step: one example or canvas check with the Python client, its exit code said after it ends.

  program.py <tag> <script> [args...]   runs the script with this Python (the soak's venv, which has the
                                        client), in the pane's terminal, and prints
                                        "soak-program-<tag> start" before and "soak-program-<tag> exit=<n>"
                                        after it
  program.py --media <folder>           writes the soak's picture (picture.png, generated) into the folder

Ctrl+C reaches the program (the whole foreground group gets it); this runner waits on through it, so its
exit line always follows the program's end. Standard library only: it runs before the venv has anything.
"""
from __future__ import annotations

import os
import struct
import subprocess
import sys
import tempfile
import zlib

STACKS_AFTER_S = 40  # a program still running this long has its threads' stacks written, and every 40 s after

# Runs the script as its own __main__, its threads' stacks written to argv[1] should it run past STACKS_AFTER_S
# (faulthandler's watchdog: on Windows too, and whatever the program's threads are blocked in).
BOOT = (
    "import faulthandler, runpy, sys\n"
    "stacks = open(sys.argv[1], 'w')\n"
    f"faulthandler.dump_traceback_later({STACKS_AFTER_S}, repeat=True, file=stacks)\n"
    "script = sys.argv[2]\n"
    "sys.argv = sys.argv[2:]\n"
    "sys.path.insert(0, __import__('os').path.dirname(script))\n"
    "runpy.run_path(script, run_name='__main__')\n"
)


def stacks_path(tag: str) -> str:
    """Where a program's stacks go (stacks_path's twin in harness/src-tauri/src/soak/programs.rs)."""
    folder = os.path.join(tempfile.gettempdir(), "termpaper-soak-stacks")
    os.makedirs(folder, exist_ok=True)
    return os.path.join(folder, f"{tag}.txt")


def picture(width: int = 64, height: int = 48) -> bytes:
    """A small PNG: a color gradient with a bright diagonal, so a picture shown wrong is easy to see."""
    rows = bytearray()
    for y in range(height):
        rows.append(0)  # filter: none
        for x in range(width):
            on_line = abs(x * height - y * width) < width
            rows += bytes((255, 255, 255) if on_line else (x * 255 // (width - 1), y * 255 // (height - 1), 160))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)  # 8-bit RGB
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b"")


def tty_modes():
    """The terminal's modes now (POSIX), to put back after the program: one that dies without restoring
    them (die_mid_run.py ends with os._exit, as a killed program) leaves the tty raw, echo off, and the
    shell's next read gets no echo and no line end (seen on WSL and on a Linux desktop). A shell such as zsh does
    the same for the programs it runs; bash's read does not."""
    try:
        import termios
    except ImportError:
        return None
    try:
        return termios, termios.tcgetattr(sys.stdin.fileno())
    except (termios.error, OSError, ValueError):
        return None  # not a terminal


def run(tag: str, script: str, args: list[str]) -> int:
    modes = tty_modes()
    print(f"soak-program-{tag} start", flush=True)
    script = os.path.abspath(script)
    # A program that does not end: its stacks show where (the soak's engine reads them, stacks_path).
    child = subprocess.Popen([sys.executable, "-c", BOOT, stacks_path(tag), script, *args], cwd=os.path.dirname(script))
    code = None
    while code is None:
        try:
            code = child.wait()
        except KeyboardInterrupt:
            continue  # Ctrl+C was for the program: wait for its end
    if modes is not None:
        termios, saved = modes
        try:
            termios.tcsetattr(sys.stdin.fileno(), termios.TCSADRAIN, saved)
        except (termios.error, OSError, ValueError):
            pass
    while True:
        try:
            # On a line of its own: a program cut short may leave the cursor mid-line.
            print(f"\r\nsoak-program-{tag} exit={code}", flush=True)
            return 0
        except KeyboardInterrupt:
            continue


def main(argv: list[str]) -> int:
    if len(argv) == 3 and argv[1] == "--media":
        os.makedirs(argv[2], exist_ok=True)
        with open(os.path.join(argv[2], "picture.png"), "wb") as f:
            f.write(picture())
        print(os.path.join(argv[2], "picture.png"))
        return 0
    if len(argv) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    return run(argv[1], argv[2], argv[3:])


if __name__ == "__main__":
    sys.exit(main(sys.argv))
