import sys
import random
from .protocol import (
    encode_osc, encode_payload, encode_params,
    CHUNK_BUDGET, SEQ_START, SEQ_END,
    CHUNK_BUDGET_1338, encode_1338_raw,
)


def generate_tid() -> int:
    """Generate a random transport ID (uint32)."""
    return random.randint(0, 2**32 - 1)


def send_chunked(
    params: dict[str, str],
    payload: str,
    write=None,
    flush=None,
) -> None:
    """Send a payload, chunking if needed."""
    if write is None:
        write = sys.stdout.write
    if flush is None:
        flush = sys.stdout.flush
    b64, compressed = encode_payload(payload)
    if compressed:
        params = {**params, "z": "1"}

    if len(b64) <= CHUNK_BUDGET:
        param_str = encode_params(params)
        seq = f"{SEQ_START}{param_str};{b64}{SEQ_END}"
        write(seq)
        flush()
        return

    tid = str(generate_tid())
    chunks = [b64[i : i + CHUNK_BUDGET] for i in range(0, len(b64), CHUNK_BUDGET)]

    for ci, chunk in enumerate(chunks):
        is_last = ci == len(chunks) - 1
        chunk_params = {
            **(params if ci == 0 else {}),
            "tid": tid,
            "ci": str(ci),
            "m": "0" if is_last else "1",
        }
        param_str = encode_params(chunk_params)
        seq = f"{SEQ_START}{param_str};{chunk}{SEQ_END}"
        write(seq)
        flush()


def send_chunked_1338(
    cmd: str,
    kvs: dict[str, str | bool],
    payload: str,
    write=None,
    flush=None,
) -> None:
    """Send a 1338 payload, chunking with `p` flag if needed."""
    if write is None:
        write = sys.stdout.write
    if flush is None:
        flush = sys.stdout.flush

    b64, compressed = encode_payload(payload)
    if compressed:
        kvs = {**kvs, "z": True}

    if len(b64) <= CHUNK_BUDGET_1338:
        seq = encode_1338_raw(cmd, kvs, b64)
        write(seq)
        flush()
        return

    chunks = [b64[i : i + CHUNK_BUDGET_1338] for i in range(0, len(b64), CHUNK_BUDGET_1338)]

    for ci, chunk in enumerate(chunks):
        is_last = ci == len(chunks) - 1
        if ci == 0:
            chunk_kvs: dict[str, str | bool] = {**kvs, "p": True}
        elif is_last:
            chunk_kvs = {}
        else:
            chunk_kvs = {"p": True}
        seq = encode_1338_raw(cmd, chunk_kvs, chunk)
        write(seq)
        flush()
