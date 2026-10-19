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

_COMMAND = re.compile(r"^[a-z]{1,2}$")
_TOKEN = re.compile(r"^[\x20-\x7e]+$")
_BASE64 = re.compile(r"^[A-Za-z0-9+/]*={0,2}$")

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
        more = [("p", True)] if n < len(chunks) - 1 else []
        out.append(body(cmd, [*head, *more], chunk))
    return out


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
        more = [("p", True)] if following is not None else []
        yield body(cmd, [*head, *more], base64.b64encode(current).decode("ascii"))
        if following is None:
            return
        current, first = following, False


def parse(text: str) -> tuple[str, dict[str, str | bool], str | None] | None:
    head, colon, payload = text.partition(":")
    if colon and not _BASE64.match(payload):
        return None
    fields = head.split(";")
    if not _COMMAND.match(fields[0]):
        return None
    keys: dict[str, str | bool] = {}
    for field in fields[1:]:
        key, eq, value = field.partition("=")
        if not _TOKEN.match(key):
            return None
        if eq and (not _TOKEN.match(value) or "=" in value):
            return None
        keys[key] = value if eq else True
    return fields[0], keys, (payload if colon else None)
