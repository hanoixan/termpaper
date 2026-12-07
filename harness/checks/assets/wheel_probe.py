"""A full-screen program the wheel is turned over, as tmux or a pager starts (vendored xterm patch 33):

    python wheel_probe.py --tmux    the alternate screen, keypad mode, and mouse reporting turned off, as tmux
                                    3.2a writes at its start with `mouse off` (its default): the wheel must send
                                    it nothing (tmux would hand the arrow keys to the program in its pane)
    python wheel_probe.py --pager   the alternate screen and keypad mode alone, as less writes: the wheel must
                                    send it arrow keys (ESC O A, ESC O B)

It reads its input raw on the alternate screen, says `wheel-probe ready`, and counts what it reads until q (or
60 s); back on the normal screen it says `wheel-probe <mode> done: up <n>, down <n>, other <n>`. The pane-gear
check (harness/checks/pane-gear.json) runs it.
"""
import os
import sys
import time

MODES = {
    "--tmux": "\x1b[?1049h\x1b[22;0;0t\x1b[?1h\x1b=\x1b[H\x1b[2J\x1b[?12l\x1b[?25h"
              "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1005l",
    "--pager": "\x1b[?1049h\x1b[22;0;0t\x1b[?1h\x1b=\r",
}
LIMIT_S = 60

mode = sys.argv[1] if len(sys.argv) == 2 else ""
if mode not in MODES:
    sys.exit("usage: wheel_probe.py --tmux | --pager")

if os.name == "nt":
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    handle = kernel32.GetStdHandle(-10)  # STD_INPUT_HANDLE
    saved_mode = wintypes.DWORD()
    kernel32.GetConsoleMode(handle, ctypes.byref(saved_mode))
    # Raw VT input: no line editing or echo; keys arrive as the terminal sent them.
    kernel32.SetConsoleMode(handle, 0x80 | 0x200)  # ENABLE_EXTENDED_FLAGS | ENABLE_VIRTUAL_TERMINAL_INPUT

    def ready() -> bool:
        return kernel32.WaitForSingleObject(handle, 200) == 0

    def read() -> bytes:
        buf = ctypes.create_unicode_buffer(256)
        n = wintypes.DWORD()
        if not kernel32.ReadConsoleW(handle, buf, 256, ctypes.byref(n), None):
            return b""
        return buf[: n.value].encode("utf-8", "replace")

    def restore() -> None:
        kernel32.SetConsoleMode(handle, saved_mode.value)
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

sys.stdout.write(MODES[mode] + "wheel-probe ready\r\n")
sys.stdout.flush()
got = b""
end = time.monotonic() + LIMIT_S
try:
    while time.monotonic() < end and b"q" not in got:
        if ready():
            got += read()
finally:
    restore()
    got = got.replace(b"q", b"", 1)
    up = got.count(b"\x1bOA") + got.count(b"\x1b[A")
    down = got.count(b"\x1bOB") + got.count(b"\x1b[B")
    other = len(got.replace(b"\x1bOA", b"").replace(b"\x1b[A", b"").replace(b"\x1bOB", b"").replace(b"\x1b[B", b""))
    sys.stdout.write("\x1b[?1l\x1b>\x1b[?1049l\x1b[23;0;0t")
    sys.stdout.write(f"wheel-probe {mode[2:]} done: up {up}, down {down}, other {other}\r\n")
    sys.stdout.flush()
