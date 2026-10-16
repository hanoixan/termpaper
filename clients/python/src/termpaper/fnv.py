"""FNV-1a 64, for the chained state hash (RFC 6.5)."""
BASIS = 0xCBF29CE484222325
PRIME = 0x100000001B3
MASK = (1 << 64) - 1


def fnv_update(h: int, text: str) -> int:
    for b in text.encode("ascii"):
        h = ((h ^ b) * PRIME) & MASK
    return h


def fnv_hex(h: int) -> str:
    return format(h, "016x")
