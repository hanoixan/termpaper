"""Scope keys (RFC 6.1): 32 bits of PID and random bits, as 6 Base62 characters."""
from __future__ import annotations

import os
import secrets
import sys

BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"


def base62(n: int, width: int = 0) -> str:
    digits = ""
    while n:
        n, r = divmod(n, 62)
        digits = BASE62[r] + digits
    return (digits or "0").rjust(width, "0")


def pid_bits() -> int:
    """Bits needed for the largest PID this system can issue."""
    if sys.platform == "win32":
        return 22  # PIDs are multiples of 4; PID / 4 in 22 bits
    if sys.platform == "darwin":
        return 17  # PIDs up to 99999
    try:
        with open("/proc/sys/kernel/pid_max", encoding="ascii") as f:
            pid_max = int(f.read().strip())
    except (OSError, ValueError):
        pid_max = 4194304
    return max(1, (pid_max - 1).bit_length())


def make_key(pid: int | None = None, bits: int | None = None, rnd: int | None = None) -> str:
    if bits is None:
        bits = pid_bits()
    if pid is None:
        pid = os.getpid() // 4 if sys.platform == "win32" else os.getpid()
    if rnd is None:
        rnd = secrets.randbits(32 - bits)
    n = ((pid % (1 << bits)) << (32 - bits)) | (rnd & ((1 << (32 - bits)) - 1))
    return base62(n, 6)
