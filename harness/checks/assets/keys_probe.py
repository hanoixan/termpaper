"""The keys check's program (harness/checks/keys.json): prints every key event that reaches it, as it reads it.

On Windows it reads the console's input records (ReadConsoleInputW), as a console program such as Claude
Code's runtime does, and prints each key event: down or up, its virtual key, scan code, character, control
key state and repeat count. That is what ConPTY made of the terminal's input: with win32-input-mode
(DECSET 9001, which ConPTY asks the terminal for) a key's modifiers reach the program; without it, only what
the VT bytes say (Ctrl+Enter came as a bare Enter).

Elsewhere it puts the terminal in raw mode, asks for the kitty keyboard protocol's flags (`CSI > flags u`,
1 by default: disambiguate) and, with --mok N, xterm's modifyOtherKeys (`CSI > 4 ; N m`), queries the flags
(`CSI ? u`, then a primary device attributes query, which every terminal answers), and prints each read as
it came, ESC written \\e.

A plain q (no modifier) ends it, and so does Ctrl+C in whatever form the terminal sends it (it reads keys raw):
a raw ETX, the kitty protocol's CSI 99;5u (its press, repeat or release), modifyOtherKeys' CSI 27;5;99~, or on
Windows its key record; or a minute without input. Under kitty flag 8 (every key as an escape code) a plain q
comes as one too, so there Ctrl+C is the way out. It undoes what it set on the way out (it pops the kitty flags it pushed).

    python keys_probe.py [--tag T] [--flags N] [--mok N] [--no-kitty] [--reset-9001]

--tag T starts each line it prints with T, so a check can tell one run's lines from an earlier run's.

--reset-9001 (Windows): first writes DECRST 9001 to the console, as Claude Code does at start, to see
whether that reaches the terminal (it should not: ConPTY keeps the mode it asked for).
"""
import os
import re
import sys
import time

IDLE_S = 60

# kitty: CSI code[:shifted[:base]] ; mods[:event] [; text] u
KITTY_KEY = re.compile(rb"\x1b\[(\d+)(?::(\d*)(?::(\d+))?)?;(\d+)(?::([123]))?(?:;[\d:]*)?u")


def is_ctrl_c(data: bytes) -> bool:
    """Whether a read holds Ctrl+C, in any mode: ETX; kitty's CSI 99;5u (a press, repeat or release, by its code or
    its base layout key, with the lock bits masked off); modifyOtherKeys' CSI 27;5;99~. As keys/pane-keys.ts's
    isCtrlC reads them."""
    if b"\x03" in data or b"\x1b[27;5;99~" in data:
        return True
    for m in KITTY_KEY.finditer(data):
        is_c = m.group(1) == b"99" or m.group(3) == b"99"
        if is_c and ((int(m.group(4)) - 1) & ~0xC0) == 4:
            return True
    return False


def tagged(args: list) -> str:
    return args[args.index("--tag") + 1] + " " if "--tag" in args else ""


def show(data: bytes) -> str:
    out = []
    for b in data:
        if b == 0x1B:
            out.append("\\e")
        elif b < 0x20 or b == 0x7F:
            out.append(f"\\x{b:02x}")
        else:
            out.append(chr(b))
    return "".join(out)


def windows(args: list) -> None:
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class KEY_EVENT_RECORD(ctypes.Structure):
        _fields_ = [
            ("bKeyDown", wintypes.BOOL),
            ("wRepeatCount", wintypes.WORD),
            ("wVirtualKeyCode", wintypes.WORD),
            ("wVirtualScanCode", wintypes.WORD),
            ("UnicodeChar", wintypes.WCHAR),
            ("dwControlKeyState", wintypes.DWORD),
        ]

    class EVENT(ctypes.Union):
        _fields_ = [("KeyEvent", KEY_EVENT_RECORD), ("pad", ctypes.c_byte * 16)]

    class INPUT_RECORD(ctypes.Structure):
        _fields_ = [("EventType", wintypes.WORD), ("Event", EVENT)]

    STD_INPUT_HANDLE, STD_OUTPUT_HANDLE = -10, -11
    KEY_EVENT = 0x0001
    ENABLE_VIRTUAL_TERMINAL_PROCESSING = 0x0004
    WAIT_OBJECT_0 = 0
    kernel32.GetStdHandle.restype = wintypes.HANDLE
    hin = kernel32.GetStdHandle(STD_INPUT_HANDLE)
    hout = kernel32.GetStdHandle(STD_OUTPUT_HANDLE)
    old_in, old_out = wintypes.DWORD(), wintypes.DWORD()
    if not kernel32.GetConsoleMode(hin, ctypes.byref(old_in)):
        sys.exit("keys-probe: stdin is not a console")
    kernel32.GetConsoleMode(hout, ctypes.byref(old_out))
    # No line input, no echo, no processed input: Ctrl+C is a key like any. ENABLE_EXTENDED_FLAGS (0x80) alone.
    kernel32.SetConsoleMode(hin, 0x0080)
    kernel32.SetConsoleMode(hout, old_out.value | ENABLE_VIRTUAL_TERMINAL_PROCESSING)

    tag = tagged(args)

    def say(line: str) -> None:
        sys.stdout.write(tag + line + "\n")
        sys.stdout.flush()

    try:
        if "--reset-9001" in args:
            sys.stdout.write("\x1b[?9001l")
            sys.stdout.flush()
        say("keys-probe ready (windows)")
        record = INPUT_RECORD()
        n = wintypes.DWORD()
        last = time.monotonic()
        while time.monotonic() - last < IDLE_S:
            if kernel32.WaitForSingleObject(hin, 500) != WAIT_OBJECT_0:
                continue
            if not kernel32.ReadConsoleInputW(hin, ctypes.byref(record), 1, ctypes.byref(n)) or n.value != 1:
                continue
            if record.EventType != KEY_EVENT:
                continue
            last = time.monotonic()
            k = record.Event.KeyEvent
            cs = k.dwControlKeyState
            ch = ord(k.UnicodeChar) if k.UnicodeChar else 0
            ctrl = 1 if cs & 0x000C else 0
            alt = 1 if cs & 0x0003 else 0
            shift = 1 if cs & 0x0010 else 0
            say(
                f"key {'down' if k.bKeyDown else 'up'} vk={k.wVirtualKeyCode} sc={k.wVirtualScanCode} ch={ch} "
                f"ctrl={ctrl} shift={shift} alt={alt} cs=0x{cs:04x} rep={k.wRepeatCount}"
            )
            if k.bKeyDown and k.wVirtualKeyCode == 0x51 and not (cs & 0x001F):
                break
            if k.bKeyDown and k.wVirtualKeyCode == 0x43 and cs & 0x000C and not cs & 0x0013:
                break
        say("keys-probe done")
    finally:
        kernel32.SetConsoleMode(hin, old_in.value)
        kernel32.SetConsoleMode(hout, old_out.value)


def posix(args: list) -> None:
    import select
    import termios
    import tty

    flags = 1
    mok = None
    if "--flags" in args:
        flags = int(args[args.index("--flags") + 1])
    if "--mok" in args:
        mok = int(args[args.index("--mok") + 1])
    kitty = "--no-kitty" not in args
    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    out = sys.stdout

    tag = tagged(args)

    def say(line: str) -> None:
        out.write(tag + line + "\r\n")
        out.flush()

    tty.setraw(fd)
    try:
        setup = ""
        if kitty:
            setup += f"\x1b[>{flags}u"
        if mok is not None:
            setup += f"\x1b[>4;{mok}m"
        out.write(setup + "\x1b[?u\x1b[c")
        out.flush()
        say(f"keys-probe ready (posix flags={flags if kitty else 'none'} mok={mok})")
        last = time.monotonic()
        while time.monotonic() - last < IDLE_S:
            ready, _, _ = select.select([fd], [], [], 0.5)
            if not ready:
                continue
            data = os.read(fd, 1024)
            if not data:
                break
            last = time.monotonic()
            say(f"read {show(data)}")
            if data == b"q" or is_ctrl_c(data):
                break
        say("keys-probe done")
    finally:
        undo = ""
        if kitty:
            undo += "\x1b[<u"
        if mok is not None:
            undo += "\x1b[>4m"
        out.write(undo)
        out.flush()
        termios.tcsetattr(fd, termios.TCSADRAIN, saved)


if __name__ == "__main__":
    if os.name == "nt":
        windows(sys.argv[1:])
    else:
        posix(sys.argv[1:])
