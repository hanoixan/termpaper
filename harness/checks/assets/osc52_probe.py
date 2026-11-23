"""The copy-paste check's OSC 52 program (harness/checks/copy-paste.json): it sets the clipboard as tmux and
Neovim do, `ESC ] 52 ; Pc ; base64 BEL`, then asks to read it back (`Pd` of `?`), and prints whatever the
terminal sent it within a second and a half (`reply none`: nothing, as a terminal that refuses the read sends).

    python osc52_probe.py --tag T --text TEXT [--target c] [--repeat N]

--target is the selections (c the clipboard, p the primary selection; c by default). --repeat N sets the
text N times over (a set past the terminal's size limit sets nothing).
"""
import base64
import os
import sys
import time

args = sys.argv[1:]
tag = args[args.index("--tag") + 1] + " " if "--tag" in args else ""
text = args[args.index("--text") + 1] if "--text" in args else "osc52"
target = args[args.index("--target") + 1] if "--target" in args else "c"
repeat = int(args[args.index("--repeat") + 1]) if "--repeat" in args else 1
WAIT_S = 1.5


def show(data: bytes) -> str:
    return "".join("\\e" if b == 0x1B else f"\\x{b:02x}" if b < 0x20 or b == 0x7F else chr(b) for b in data)


payload = base64.b64encode((text * repeat).encode()).decode()
out = sys.stdout


def say(line: str) -> None:
    out.write(tag + line + "\r\n")
    out.flush()


if os.name == "nt":
    import ctypes
    import msvcrt
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GetStdHandle.restype = wintypes.HANDLE
    hin, hout = kernel32.GetStdHandle(-10), kernel32.GetStdHandle(-11)
    old_in, old_out = wintypes.DWORD(), wintypes.DWORD()
    kernel32.GetConsoleMode(hin, ctypes.byref(old_in))
    kernel32.GetConsoleMode(hout, ctypes.byref(old_out))
    # Raw VT input (a reply arrives as the terminal sent it), VT output.
    kernel32.SetConsoleMode(hin, 0x0080 | 0x0200)
    kernel32.SetConsoleMode(hout, old_out.value | 0x0004)
    try:
        out.write(f"\x1b]52;{target};{payload}\x07\x1b]52;{target};?\x07")
        out.flush()
        got = b""
        end = time.monotonic() + WAIT_S
        while time.monotonic() < end:
            while msvcrt.kbhit():
                got += msvcrt.getwch().encode("utf-8", "replace")
            time.sleep(0.05)
    finally:
        kernel32.SetConsoleMode(hin, old_in.value)
        kernel32.SetConsoleMode(hout, old_out.value)
else:
    import select
    import termios
    import tty

    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    tty.setraw(fd)
    try:
        out.write(f"\x1b]52;{target};{payload}\x07\x1b]52;{target};?\x07")
        out.flush()
        got = b""
        end = time.monotonic() + WAIT_S
        while True:
            left = end - time.monotonic()
            if left <= 0:
                break
            ready, _, _ = select.select([fd], [], [], left)
            if ready:
                got += os.read(fd, 4096)
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, saved)
say(f"reply {show(got) if got else 'none'}")
say("osc52-probe done")
