#!/usr/bin/env python3
"""sysmon: live CPU and memory charts on a page whose history the program owns (examples/README.md). The
Python twin of examples/c/sysmon.c (examples/c/parity.py).

The program reads the CPU's load and the memory in use once a second (Windows, Linux and macOS), or takes the
readings from a file (--samples), and sends each to its page (sysmon.html, line feed content, RFC 8) as an x
message (7.2); the page only draws them. The program keeps the history: one reading per column of the pane,
which it hears through a metadata subscription (ms, 5.4); it sends the whole history once the page has loaded,
so a page made again after a rebuild (6.6) shows it all. The page is removed when the program ends (l=r, 8.5).
q, --count N, the file's end or the terminal ending the item (closed, 7.3) stops it. Outside Termpaper, or with
consent denied, each reading prints as a line of text."""
from __future__ import annotations

import ctypes
import re
import sys
import time

from _shared import Inbox, connect, fail, page, rnd, setup_output, wants_help, write

PROGRAM = "sysmon"
USAGE = (
    "usage: sysmon [--interval MS] [--count N] [--samples FILE]\n"
    "\n"
    "Charts the CPU's load and the memory in use, read once a second (--interval:\n"
    "10 to 60000 ms), until q or N readings. --samples takes the readings from FILE\n"
    "instead, a line each: the CPU and memory percent (0 to 100, one decimal at most).\n"
)
ROWS = 5           # the page's height in rows
KEEP_LEAST = 10    # readings the history holds, at the least
KEEP_MOST = 1000   # and at the most
QUIT = ("q", "\x03")
PERCENT = re.compile(r"([0-9]{1,3})(?:\.([0-9]))?")


# ---- readings, in tenths of a percent ---------------------------------------------------------------------

def tenths(text: str) -> int | None:
    """A percent, 0 to 100 with one decimal at most, in tenths; None if it is not one."""
    match = PERCENT.fullmatch(text)
    if match is None:
        return None
    value = int(match.group(1)) * 10 + int(match.group(2) or 0)
    return value if value <= 1000 else None


def read_samples(path: str):
    """The readings in a file, as [cpu, memory] pairs, or an error message (a str). Blank lines are skipped."""
    try:
        with open(path, "rb") as f:
            data = f.read()
    except OSError:
        return f"cannot read {path}"
    samples = []
    for n, line in enumerate(data.split(b"\n"), 1):
        fields = line.decode("ascii", "replace").split()
        if not fields:
            continue
        pair = [tenths(field) for field in fields]
        if len(pair) != 2 or None in pair:
            return f"{path}, line {n}: expected two percents (0 to 100)"
        samples.append(pair)
    return samples


def _mach():
    """macOS: libSystem, for the host's statistics."""
    import ctypes.util

    return ctypes.CDLL(ctypes.util.find_library("System") or "/usr/lib/libSystem.B.dylib")


def cpu_times() -> tuple[int, int]:
    """(idle, total) CPU time since start-up, in the system's units."""
    if sys.platform == "win32":
        idle, kernel, user = ctypes.c_uint64(), ctypes.c_uint64(), ctypes.c_uint64()
        ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user))
        return idle.value, kernel.value + user.value  # kernel time includes idle time
    if sys.platform == "darwin":
        # host_statistics(HOST_CPU_LOAD_INFO): ticks in user, system, idle and nice (macOS has no /proc).
        ticks, count, libc = (ctypes.c_uint32 * 4)(), ctypes.c_uint32(4), _mach()
        libc.host_statistics(libc.mach_host_self(), 3, ticks, ctypes.byref(count))
        return ticks[2], sum(ticks)
    with open("/proc/stat", encoding="ascii") as f:
        fields = [int(x) for x in f.readline().split()[1:]]
    return fields[3] + fields[4], sum(fields)  # idle and iowait


def memory_tenths() -> int:
    """The memory in use, in tenths of a percent."""
    if sys.platform == "win32":
        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [("length", ctypes.c_uint32), ("load", ctypes.c_uint32)] + [
                (name, ctypes.c_uint64) for name in ("total", "avail", "page_total", "page_avail", "virt_total",
                                                     "virt_avail", "ext")]
        status = MEMORYSTATUSEX()
        status.length = ctypes.sizeof(status)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
        return min(1000, status.load * 10)
    if sys.platform == "darwin":
        # The pages free or inactive (host_statistics64 HOST_VM_INFO64) of all memory (hw.memsize).
        libc = _mach()
        total, size = ctypes.c_uint64(), ctypes.c_size_t(8)
        libc.sysctlbyname(b"hw.memsize", ctypes.byref(total), ctypes.byref(size), None, 0)
        stats, count, page_size = (ctypes.c_uint32 * 64)(), ctypes.c_uint32(38), ctypes.c_size_t()
        libc.host_statistics64(libc.mach_host_self(), 4, stats, ctypes.byref(count))
        libc.host_page_size(libc.mach_host_self(), ctypes.byref(page_size))
        total_bytes, available = total.value, (stats[0] + stats[2]) * page_size.value
    else:
        info = {}
        with open("/proc/meminfo", encoding="ascii") as f:
            for line in f:
                key, value = line.split(":", 1)
                info[key] = int(value.split()[0])
        total_bytes = info.get("MemTotal", 0)
        # MemAvailable is missing where the kernel is older than 3.14 or not Linux's (WSL 1): then what is
        # free, plus the caches it could take back.
        available = info.get("MemAvailable")
        if available is None:
            available = sum(info.get(k, 0) for k in ("MemFree", "Buffers", "Cached", "SReclaimable"))
    return 0 if total_bytes <= 0 else min(1000, max(0, rnd(1000.0 * (1.0 - available / total_bytes))))


class Live:
    """Readings of this machine: the CPU's load over the time since the last reading."""

    def __init__(self) -> None:
        self.last = cpu_times()

    def __call__(self) -> list[int]:
        now = cpu_times()
        idle, total = now[0] - self.last[0], now[1] - self.last[1]
        self.last = now
        cpu = 0 if total <= 0 else min(1000, max(0, rnd(1000.0 * (1.0 - idle / total))))
        return [cpu, memory_tenths()]


# ---- the program --------------------------------------------------------------------------------------------

def parse(args: list[str]):
    """(interval in seconds, the count to stop at or None, the samples file or None), or a usage error (a str)."""
    interval, stop, samples = 1000, None, None
    i = 0
    while i < len(args):
        arg = args[i]
        if arg not in ("--interval", "--count", "--samples"):
            return f"unknown argument {arg}"
        if i + 1 == len(args):
            return f"{arg} needs a value"
        value = args[i + 1]
        i += 2
        if arg == "--interval":
            if not re.fullmatch(r"[0-9]{1,5}", value) or not 10 <= int(value) <= 60000:
                return "--interval must be 10 to 60000 (milliseconds)"
            interval = int(value)
        elif arg == "--count":
            if not re.fullmatch(r"[0-9]{1,9}", value) or int(value) < 1:
                return "--count must be 1 to 999999999"
            stop = int(value)
        else:
            samples = value
    return interval / 1000, stop, samples


def percent(value: int) -> str:
    return f"{value // 10}.{value % 10}%"


def monitor(tp, inbox: Inbox, shown: bool, keep: int, interval: float, stop: int | None, read) -> int:
    """Take a reading every `interval` seconds until q, Ctrl+C, the item's end, `stop` readings or the
    readings' end (read() gives None); the number taken."""
    history: list[list[int]] = []
    count = 0
    tick = time.monotonic() + interval
    while True:
        try:
            kind, value = inbox.wait(("key", "loaded", "size", "closed"), max(0.0, tick - time.monotonic()))
        except KeyboardInterrupt:
            return count
        if kind is None:  # the timer
            sample = read()
            if sample is None:
                return count
            count += 1
            tick += interval
            history.append(sample)
            del history[:-keep]
            if shown:
                tp.send(0, "sample", {"sample": sample, "keep": keep})
            else:
                write(f"cpu {percent(sample[0]):>6}  memory {percent(sample[1]):>6}\r\n")
            if count == stop:
                return count
        elif kind == "closed" or (kind == "key" and value in QUIT):
            return count
        elif kind == "size":
            cols = value.get("c")
            if isinstance(cols, int) and cols > 0:
                keep = min(KEEP_MOST, max(KEEP_LEAST, cols))
                del history[:-keep]
                tp.send(0, "history", {"samples": history, "keep": keep})
        elif kind == "loaded":
            tp.send(0, "history", {"samples": history, "keep": keep})


def main(argv: list[str]) -> int:
    setup_output()
    args = argv[1:]
    if wants_help(args):
        write(USAGE)
        return 0
    parsed = parse(args)
    if isinstance(parsed, str):
        return fail(PROGRAM, parsed)
    interval, stop, path = parsed
    if path is not None:
        samples = read_samples(path)
        if isinstance(samples, str):
            return fail(PROGRAM, samples)
        given = iter(samples)

        def read():
            return next(given, None)
    else:
        read = Live()
    tp, meta = connect(True)
    try:
        inbox = Inbox()
        shown = meta is not None
        keep = 80
        if shown:
            keep = min(KEEP_MOST, max(KEEP_LEAST, meta.get("c") or 0))
            tp.on("@loaded", inbox.event("loaded"), item=0)
            tp.on("closed", inbox.event("closed"), item=0)
            tp.content(0, page("sysmon"), cb=ROWS - 1, lifetime="r")
            tp.subscribe(inbox.event("size"), "c")
        tp.on_input(inbox.key)
        count = monitor(tp, inbox, shown, keep, interval, stop, read)
        write(f"Stopped after {count} {'reading' if count == 1 else 'readings'}.\r\n")
        return 0
    finally:
        tp.close()


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:  # Ctrl+C before the readings (the consent wait): the client gives the terminal back
        sys.exit(0)
