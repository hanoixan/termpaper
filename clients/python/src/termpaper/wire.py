"""Message bodies (RFC 3): `cmd *(;key[=value]) [:base64]`."""
from __future__ import annotations

import base64
import gzip
import re

OUT_START = "\x1b]1338;"
BEL = "\x07"
PART_BUDGET = 48000          # Base64 characters per part, well inside 64 KiB
COMPRESS_THRESHOLD = 4096
ROUTING = {"c": ("i",), "cv": ("v",), "x": ("i", "v"), "bl": ("v", "n")}

_COMMAND = re.compile(r"[a-z]{1,2}")  # RFC 3.1 command; used with fullmatch
_KEY = re.compile(r"[a-z]{1,3}")  # RFC 3.1 key; used with fullmatch
_VALUE = re.compile(r"[\x20-\x39\x3c\x3e-\x7e]+")  # RFC 3.1 value: printable ASCII but ; : =
# RFC 3.1 payload: whole quads, padding only at the end
_BASE64 = re.compile(r"(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?")

Keys = list[tuple[str, "str | bool"]]


def body(cmd: str, keys: Keys, payload: str | None = None) -> str:
    fields = [cmd]
    for key, value in keys:
        if value is True:
            fields.append(key)
        elif value is not False and value is not None:
            fields.append(f"{key}={value}")
    text = ";".join(fields)
    return text if payload is None else f"{text}:{payload}"


def message_bodies(cmd: str, keys: Keys, data: bytes | None = None, compress: bool | None = None) -> list[str]:
    """The bodies of one message, split into parts as RFC 3.6 requires."""
    if data is None:
        return [body(cmd, keys)]
    if compress is None:
        compress = len(data) > COMPRESS_THRESHOLD
    if compress:
        data = gzip.compress(data)
        keys = [*keys, ("z", True)]
    b64 = base64.b64encode(data).decode("ascii")
    if len(b64) <= PART_BUDGET:
        return [body(cmd, keys, b64)]
    routing = [(k, v) for k, v in keys if k == "k" or k in ROUTING.get(cmd, ())]
    chunks = [b64[i:i + PART_BUDGET] for i in range(0, len(b64), PART_BUDGET)]
    out = []
    for n, chunk in enumerate(chunks):
        head = keys if n == 0 else routing
        out.append(body(cmd, [*head, *_part_flags(n > 0, n < len(chunks) - 1)], chunk))
    return out


def _part_flags(continued: bool, more: bool) -> Keys:
    """RFC 3.6: q on every part but the first, p on every part but the last."""
    return [*([("q", True)] if continued else []), *([("p", True)] if more else [])]


def stream_bodies(cmd: str, keys: Keys, chunks):
    """The bodies of one multipart message whose payload arrives as raw chunks, produced one at a time.
    Every chunk but the last must be PART_BUDGET * 3 // 4 bytes, so the parts match message_bodies."""
    routing = [(k, v) for k, v in keys if k == "k" or k in ROUTING.get(cmd, ())]
    it = iter(chunks)
    current = next(it, b"")
    first = True
    while True:
        following = next(it, None)
        head = keys if first else routing
        yield body(cmd, [*head, *_part_flags(not first, following is not None)], base64.b64encode(current).decode("ascii"))
        if following is None:
            return
        current, first = following, False


_DECIMAL = re.compile(r"0|[1-9][0-9]{0,15}")  # RFC 3.2: no leading zeros, at most 16 digits


def decimal(value, hi: int = 65535) -> int | None:
    """A decimal value in 0..hi (ids are 0-65535, RFC 3.2), or None: a flag, a malformed number, one out of range."""
    if not isinstance(value, str) or not _DECIMAL.fullmatch(value):
        return None
    n = int(value)
    return n if n <= hi else None


def parse(text: str) -> tuple[str, dict[str, str | bool], str | None] | None:
    head, colon, payload = text.partition(":")
    if colon and not _BASE64.fullmatch(payload):
        return None
    fields = head.split(";")
    if not _COMMAND.fullmatch(fields[0]):
        return None
    keys: dict[str, str | bool] = {}
    for field in fields[1:]:
        key, eq, value = field.partition("=")
        if not _KEY.fullmatch(key):
            return None
        if eq and not _VALUE.fullmatch(value):
            return None
        keys[key] = value if eq else True  # a key given twice takes its last value (RFC 3.1)
    return fields[0], keys, (payload if colon else None)


MAX_FRAME = 65536  # RFC 3.5: the longest message, header and terminator included
IN_START = "\x011338;"
IN_FRAMING = len(IN_START) + len(BEL)  # what frames an input body (SOH 1338; ... BEL): 7 bytes
ASSEMBLED_LIMIT = 10 * 1024 * 1024  # RFC 3.5: decoded bytes of an assembled message (a blob's is larger)
BLOB_LIMIT = 256 * 1024 * 1024
PART_TIMEOUT_MS = 10_000
MAX_TRANSFERS = 64  # incomplete messages held at once; past it the oldest is dropped


class PartAssembler:
    """Joins the parts of a multipart message (RFC 3.6): p on every part but the last, q on every part
    but the first. A part without q drops an incomplete message of the same command, k and routing keys;
    a part with q and nothing to continue is ignored; a part before the last that is not whole Base64
    quads, unpadded, drops the message; the first part's keys are the message's. An incomplete message
    is dropped 10 s after its last part (a blob's never), or past the assembled limit."""

    def __init__(self):
        self._transfers: dict[tuple, list] = {}  # route -> [cmd, keys, chunks, length, deadline]

    def add(self, cmd: str, keys: dict, payload: str | None, now_ms: float, body_length: int = 0):
        """(cmd, keys, payload) once a message is whole, else None."""
        if body_length + IN_FRAMING > MAX_FRAME:
            return None
        self._expire(now_ms)
        routing = ROUTING.get(cmd)
        if routing is None:
            return cmd, keys, payload
        route = (cmd, keys.get("k"), *(keys.get(r) for r in routing))
        more, continued = keys.get("p") is True, keys.get("q") is True
        chunk = payload or ""
        transfer = self._transfers.get(route)
        if not continued:
            self._transfers.pop(route, None)  # a first part, or one alone: the incomplete one is gone
            if not more:
                return cmd, keys, payload
            if not _whole_quads(chunk):
                return None
            if len(self._transfers) >= MAX_TRANSFERS:
                self._transfers.pop(next(iter(self._transfers)))
            first = {k: v for k, v in keys.items() if k != "p"}
            deadline = None if cmd == "bl" else now_ms + PART_TIMEOUT_MS
            self._transfers[route] = [cmd, first, [chunk], len(chunk), deadline]
            return None
        if transfer is None:
            return None
        if more and not _whole_quads(chunk):
            del self._transfers[route]
            return None
        transfer[2].append(chunk)
        transfer[3] += len(chunk)
        if transfer[3] * 3 // 4 > (BLOB_LIMIT if cmd == "bl" else ASSEMBLED_LIMIT):
            del self._transfers[route]
            return None
        if more:
            if transfer[4] is not None:
                transfer[4] = now_ms + PART_TIMEOUT_MS
            return None
        del self._transfers[route]
        return transfer[0], transfer[1], "".join(transfer[2])

    def _expire(self, now_ms: float) -> None:
        for route in [r for r, t in self._transfers.items() if t[4] is not None and t[4] <= now_ms]:
            del self._transfers[route]


def _whole_quads(chunk: str) -> bool:
    return len(chunk) % 4 == 0 and "=" not in chunk
