"""The shift-enter check's program (harness/checks/shift-enter.json): asks the terminal what Claude Code asks at
its start, turns on a keyboard mode, and prints what Shift+Enter, Ctrl+Enter and Alt+Enter then bring.

It reads its input as Claude Code's runtime does: on Windows the console in VT input mode
(ENABLE_VIRTUAL_TERMINAL_INPUT, the bytes ConPTY makes of the terminal's input, read with ReadConsoleW), after
writing DECRST 9001 as Claude Code does; elsewhere the terminal in raw mode. So on Windows it sees what ConPTY
passes on: a key typed as a win32-input-mode record comes as ConPTY's VT for it (Shift+Enter as a bare CR), one
typed as a kitty or modifyOtherKeys sequence as those bytes.

    python shift_enter_probe.py --tag T [--mode none|kitty|mok|claude]

First the queries, each answer printed on its own line (`T reply <name> <value>`, or `T reply <name> none`):
XTVERSION (CSI > 0 q), the kitty flags (CSI ? u), modifyOtherKeys (XTQMODKEYS, CSI ? 4 m), the secondary
and primary device attributes (CSI > c, CSI c; the primary last, which every terminal answers: as Claude Code
does, the probe takes its answer for the end of the others). Then the mode: kitty pushes the flags Claude Code
pushes (5: disambiguate, report alternate keys), mok sets modifyOtherKeys 2, claude does what Claude Code does
(pops, pushes 5, modifyOtherKeys 2), none nothing; the kitty flags and modifyOtherKeys are asked again
(`T mode kitty=5 mok=0`). Then `T ready`, and each read as it came, ESC written \\e (`T read \\e[13;2u`).

A plain q ends it, and so does Ctrl+C in any form, or a minute without input. It undoes its mode on the way out.
"""
import os
import re
import sys
import time

IDLE_S = 60
QUERIES = "\x1b[>0q\x1b[?u\x1b[?4m\x1b[>c\x1b[c"
DA1 = re.compile(r"\x1b\[\?[\d;]*c")


def tagged(args: list) -> str:
    return args[args.index("--tag") + 1] + " " if "--tag" in args else ""


def show(data: str) -> str:
    out = []
    for c in data:
        if c == "\x1b":
            out.append("\\e")
        elif ord(c) < 0x20 or ord(c) == 0x7F:
            out.append(f"\\x{ord(c):02x}")
        else:
            out.append(c)
    return "".join(out)


def replies(data: str) -> list:
    """The answers in `data`, by name."""
    found = []
    m = re.search(r"\x1bP>\|([^\x1b]*)\x1b\\", data)
    found.append(("xtversion", m.group(1) if m else "none"))
    m = re.search(r"\x1b\[\?(\d+)u", data)
    found.append(("kitty", m.group(1) if m else "none"))
    m = re.search(r"\x1b\[>4;(\d+)m", data)
    found.append(("mok", m.group(1) if m else "none"))
    m = re.search(r"\x1b\[>([\d;]*)c", data)
    found.append(("da2", m.group(1) if m else "none"))
    m = re.search(r"\x1b\[\?([\d;]*)c", data)
    found.append(("da1", m.group(1) if m else "none"))
    return found


def is_end(data: str) -> bool:
    """q, or Ctrl+C as ETX, kitty's CSI 99;5u or modifyOtherKeys' CSI 27;5;99~."""
    return data == "q" or "\x03" in data or "\x1b[99;5u" in data or "\x1b[27;5;99~" in data


class Console:
    """The input, read as Claude Code's runtime reads it, and the output."""

    def __init__(self):
        self.windows = os.name == "nt"
        if self.windows:
            import ctypes
            from ctypes import wintypes

            self.ctypes, self.wintypes = ctypes, wintypes
            self.k = ctypes.WinDLL("kernel32", use_last_error=True)
            self.k.GetStdHandle.restype = wintypes.HANDLE
            self.hin = self.k.GetStdHandle(-10)
            self.hout = self.k.GetStdHandle(-11)
            self.old_in, self.old_out = wintypes.DWORD(), wintypes.DWORD()
            if not self.k.GetConsoleMode(self.hin, ctypes.byref(self.old_in)):
                sys.exit("shift-enter-probe: stdin is not a console")
            self.k.GetConsoleMode(self.hout, ctypes.byref(self.old_out))
            # VT input, no line input, no echo, no processed input (Ctrl+C is a key): ENABLE_VIRTUAL_TERMINAL_INPUT
            # (0x200) and ENABLE_EXTENDED_FLAGS (0x80); VT output.
            self.k.SetConsoleMode(self.hin, 0x0200 | 0x0080)
            self.k.SetConsoleMode(self.hout, self.old_out.value | 0x0004)
            self.buf = ctypes.create_unicode_buffer(1024)
        else:
            import termios
            import tty

            self.termios = termios
            self.fd = sys.stdin.fileno()
            self.saved = termios.tcgetattr(self.fd)
            tty.setraw(self.fd)

    def write(self, s: str) -> None:
        sys.stdout.write(s)
        sys.stdout.flush()

    def read(self, timeout: float) -> str:
        """What came within `timeout` seconds (empty if nothing did)."""
        if self.windows:
            if self.k.WaitForSingleObject(self.hin, int(timeout * 1000)) != 0:
                return ""
            n = self.wintypes.DWORD()
            if not self.k.ReadConsoleW(self.hin, self.buf, 1024, self.ctypes.byref(n), None):
                return ""
            return self.buf.value[: n.value]
        import select

        ready, _, _ = select.select([self.fd], [], [], timeout)
        if not ready:
            return ""
        return os.read(self.fd, 1024).decode("utf-8", "replace")

    def read_until(self, pattern, seconds: float) -> str:
        got = ""
        end = time.monotonic() + seconds
        while time.monotonic() < end and not pattern.search(got):
            got += self.read(0.1)
        # Anything answered after it, by a terminal that answers out of order.
        got += self.read(0.2)
        return got

    def restore(self) -> None:
        if self.windows:
            self.k.SetConsoleMode(self.hin, self.old_in.value)
            self.k.SetConsoleMode(self.hout, self.old_out.value)
        else:
            self.termios.tcsetattr(self.fd, self.termios.TCSADRAIN, self.saved)


def main(args: list) -> None:
    mode = args[args.index("--mode") + 1] if "--mode" in args else "none"
    if mode not in ("none", "kitty", "mok", "claude"):
        sys.exit(f"shift-enter-probe: unknown mode {mode}")
    tag = tagged(args)
    con = Console()

    def say(line: str) -> None:
        con.write(tag + line + "\r\n")

    try:
        say(f"shift-enter-probe start ({'windows' if con.windows else 'posix'}, mode {mode})")
        # Claude Code's start on Windows: win32-input-mode off (ConPTY keeps its own).
        con.write(("\x1b[?9001l" if con.windows else "") + QUERIES)
        got = con.read_until(DA1, 5)
        say(f"replies {show(got)}")
        for name, value in replies(got):
            say(f"reply {name} {value}")
        setup = {"none": "", "kitty": "\x1b[>5u", "mok": "\x1b[>4;2m", "claude": "\x1b[<u\x1b[>5u\x1b[>4;2m"}[mode]
        con.write(setup + "\x1b[?u\x1b[?4m\x1b[c")
        got = con.read_until(DA1, 5)
        now = dict(replies(got))
        say(f"mode kitty={now['kitty']} mok={now['mok']}")
        say("ready")
        last = time.monotonic()
        while time.monotonic() - last < IDLE_S:
            data = con.read(0.5)
            if not data:
                continue
            last = time.monotonic()
            say(f"read {show(data)}")
            if is_end(data):
                break
        say("shift-enter-probe done")
    finally:
        undo = {"none": "", "kitty": "\x1b[<u", "mok": "\x1b[>4m", "claude": "\x1b[<u\x1b[>4m"}[mode]
        con.write(undo)
        con.restore()


if __name__ == "__main__":
    main(sys.argv[1:])
