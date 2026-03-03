import base64
import gzip
import json
from typing import Any

ESC = "\x1b"
BEL = "\x07"

# Use OSC 7770 as transport — APC is silently consumed by Windows ConPTY.
# Wire format: ESC ] 7770 ; T <params> ; <base64> BEL
SEQ_START = f"{ESC}]7770;T"
SEQ_END = BEL

CHUNK_BUDGET = 4000  # conservative base64 bytes per chunk
COMPRESS_THRESHOLD = 4096  # compress payloads above this size


def encode_params(params: dict[str, str]) -> str:
    """Encode parameters as comma-separated key=value pairs."""
    return ",".join(f"{k}={v}" for k, v in params.items())


def encode_payload(data: str, compress: bool = False) -> tuple[str, bool]:
    """Base64-encode a payload, optionally gzip-compressing first."""
    raw = data.encode("utf-8")
    if compress or len(raw) > COMPRESS_THRESHOLD:
        raw = gzip.compress(raw)
        compress = True
    return base64.b64encode(raw).decode("ascii"), compress


def decode_payload(b64: str, compressed: bool = False) -> str:
    """Decode a base64 (optionally gzip) payload."""
    raw = base64.b64decode(b64)
    if compressed:
        raw = gzip.decompress(raw)
    return raw.decode("utf-8")


def encode_apc(params: dict[str, str], payload: str | None = None) -> str:
    """Build a complete OSC 7770 escape sequence."""
    if payload is not None:
        b64, compressed = encode_payload(payload)
        if compressed:
            params = {**params, "z": "1"}
        param_str = encode_params(params)
        return f"{SEQ_START}{param_str};{b64}{SEQ_END}"
    param_str = encode_params(params)
    return f"{SEQ_START}{param_str}{SEQ_END}"


def parse_apc(raw: str) -> tuple[dict[str, str], str | None]:
    """Parse a sequence body (content between delimiters) into params and payload."""
    semi_idx = raw.find(";")
    if semi_idx == -1:
        params = dict(p.split("=", 1) for p in raw.split(",") if "=" in p)
        return params, None
    param_str = raw[:semi_idx]
    b64 = raw[semi_idx + 1 :]
    params = dict(p.split("=", 1) for p in param_str.split(",") if "=" in p)
    compressed = params.get("z") == "1"
    return params, decode_payload(b64, compressed)
