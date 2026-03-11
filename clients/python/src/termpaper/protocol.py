import base64
import gzip
import os

ESC = "\x1b"
BEL = "\x07"
SOH = "\x01"

# Use OSC 7770 as transport — APC is silently consumed by Windows ConPTY.
# Wire format: ESC ] 7770 ; T <params> ; <base64> BEL
SEQ_START = f"{ESC}]7770;T"
SEQ_END = BEL

# OSC 1338 delimiters
SEQ_1338_START = f"{ESC}]1338;"
SOH_1338_START = f"{SOH}1338;"

CHUNK_BUDGET = 4000  # conservative base64 bytes per chunk
CHUNK_BUDGET_1338 = 48000  # 1338 allows up to 64KB per part; leave room for headers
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


def encode_osc(params: dict[str, str], payload: str | None = None) -> str:
    """Build a complete OSC 7770 escape sequence."""
    if payload is not None:
        b64, compressed = encode_payload(payload)
        if compressed:
            params = {**params, "z": "1"}
        param_str = encode_params(params)
        return f"{SEQ_START}{param_str};{b64}{SEQ_END}"
    param_str = encode_params(params)
    return f"{SEQ_START}{param_str}{SEQ_END}"


def parse_osc(raw: str) -> tuple[dict[str, str], str | None]:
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


# ---------------------------------------------------------------------------
# OSC 1338 protocol functions
# ---------------------------------------------------------------------------


def is_1338_mode() -> bool:
    """Check if we should use the 1338 protocol (absence of TERMPAPER_USE_TCP)."""
    return os.environ.get("TERMPAPER_USE_TCP") is None


def encode_1338(cmd: str, kvs: dict[str, str | bool], payload: str | None = None) -> str:
    """Build a complete OSC 1338 escape sequence for stdout output."""
    msg = f"{SEQ_1338_START}{cmd}"
    for k, v in kvs.items():
        if v is True:
            msg += f";{k}"
        elif v is not False:
            msg += f";{k}={v}"
    if payload is not None:
        b64, compressed = encode_payload(payload)
        if compressed:
            # Insert z flag before the payload
            msg += ";z"
        msg += f":{b64}"
    return msg + BEL


def encode_1338_raw(cmd: str, kvs: dict[str, str | bool], b64_payload: str) -> str:
    """Build a 1338 escape sequence with a pre-encoded base64 payload."""
    msg = f"{SEQ_1338_START}{cmd}"
    for k, v in kvs.items():
        if v is True:
            msg += f";{k}"
        elif v is not False:
            msg += f";{k}={v}"
    msg += f":{b64_payload}"
    return msg + BEL


def parse_1338(body: str) -> tuple[str, dict[str, str | bool], str | None]:
    """Parse a 1338 message body into (cmd, kvs, decoded_payload).

    Body format: <cmd>[;k=v | ;flag]* [:base64payload]
    """
    # Split payload
    colon_idx = body.find(":")
    header_part = body[:colon_idx] if colon_idx != -1 else body
    raw_payload = body[colon_idx + 1:] if colon_idx != -1 else None

    parts = header_part.split(";")
    cmd = parts[0]
    kvs: dict[str, str | bool] = {}

    for part in parts[1:]:
        if not part:
            continue
        eq_idx = part.find("=")
        if eq_idx != -1:
            kvs[part[:eq_idx]] = part[eq_idx + 1:]
        else:
            kvs[part] = True  # valueless flag

    payload = None
    if raw_payload is not None:
        compressed = kvs.pop("z", None) is True
        payload = decode_payload(raw_payload, compressed)

    return cmd, kvs, payload
