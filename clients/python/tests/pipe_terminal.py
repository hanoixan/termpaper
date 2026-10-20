"""Runs an example program as a child process against a FakeTerminal over its pipes, and turns what it
wrote into a transcript by which the Python and C versions can be compared (spec 7.1, 7.2, 8)."""
from __future__ import annotations

import base64
import codecs
import gzip
import hashlib
import json
import os
import struct
import subprocess
import sys
import threading
import time
import zlib
from pathlib import Path

from fake_terminal import FakeTerminal
from termpaper.wire import parse

ROOT = Path(__file__).resolve().parents[3]
EXAMPLES = ROOT / "examples"
C_OUT = EXAMPLES / "c" / "out"
OSC, BEL = "\x1b]1338;", "\x07"


def python_command(program: str) -> list[str]:
    return [sys.executable, "-X", "utf8", str(EXAMPLES / f"{program}.py")]


def c_command(program: str) -> list[str]:
    return [str(C_OUT / (program + (".exe" if os.name == "nt" else "")))]


def make_png(width: int, height: int) -> bytes:
    """A red-green gradient PNG, made without an imaging library."""
    rows = b"".join(b"\x00" + bytes(v for x in range(width) for v in (x * 255 // width, y * 255 // height, 160))
                    for y in range(height))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def make_media(folder: Path) -> None:
    """The scenarios' files: a picture, and a stand-in video (the scripted page events stand in for playback)."""
    (folder / "photo.png").write_bytes(make_png(320, 160))
    (folder / "clip.webm").write_bytes(b"\x1aE\xdf\xa3 not a real video")


class PipeTerminal(FakeTerminal):
    """FakeTerminal for a child process: its replies go to the child's stdin, as SOH 1338;...BEL frames."""

    def __init__(self, proc: subprocess.Popen, consent: str = "y"):
        super().__init__(consent)
        self.proc = proc
        self.raw = ""
        self.changed = threading.Condition()

    def _reply(self, body: str) -> None:
        self.type("\x01" + "1338;" + body + "\x07")

    def type(self, text: str) -> None:
        try:
            self.proc.stdin.write(text.encode("utf-8"))
            self.proc.stdin.flush()
        except (OSError, ValueError):
            pass  # the program has exited

    def event(self, v: int, name: str, data) -> None:
        payload = base64.b64encode(json.dumps({"name": name, "data": data}).encode("utf-8")).decode("ascii")
        self.type("\x01" + f"1338;x;k={self.live};v={v}:{payload}" + "\x07")

    def read(self, text: str) -> None:
        """What the child wrote: kept, and parsed as the terminal does (which may reply)."""
        with self.changed:
            self.raw += text
            self.write(text)
            self.changed.notify_all()


class Result:
    def __init__(self, raw: str, code: int, err: str, marks: list[int]):
        self.raw, self.code, self.err, self.marks = raw, code, err, marks

    @property
    def items(self) -> list[tuple]:
        return transcript(self.raw)

    @property
    def heads(self) -> list[str]:
        return heads(self.items)

    @property
    def text(self) -> str:
        return "".join(item[1] for item in self.items if item[0] == "text")


def run(command: list[str], steps=(), *, consent: str = "y", meta: str | None = None, timeout: float = 20.0) -> Result:
    """Run `command` against a PipeTerminal, take `steps`, and wait for it to exit."""
    env = dict(os.environ, PYTHONPATH=str(ROOT / "clients" / "python" / "src"), PYTHONIOENCODING="utf-8",
               PYTHONUNBUFFERED="1")
    proc = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            env=env, cwd=str(ROOT))
    term = PipeTerminal(proc, consent)
    if meta is not None:
        term.meta = meta
    errors: list[bytes] = []

    def pump() -> None:
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        while chunk := os.read(proc.stdout.fileno(), 65536):
            term.read(decoder.decode(chunk))
        term.read(decoder.decode(b"", final=True))

    threads = [threading.Thread(target=pump, daemon=True),
               threading.Thread(target=lambda: errors.append(proc.stderr.read()), daemon=True)]
    for thread in threads:
        thread.start()
    deadline = time.monotonic() + timeout
    marks: list[int] = []
    mark = 0
    try:
        for step in steps:
            if step[0] == "until":
                with term.changed:
                    while step[1] not in term.raw[mark:]:
                        left = deadline - time.monotonic()
                        if left <= 0:
                            raise AssertionError(f"never wrote {step[1]!r}; the end of its output: {term.raw[-1500:]!r}")
                        term.changed.wait(min(left, 0.1))
            elif step[0] == "pause":
                time.sleep(step[1])
            else:
                with term.changed:
                    mark = len(term.raw)
                marks.append(mark)
                if step[0] == "keys":
                    term.type(step[1])
                elif step[0] == "event":
                    term.event(*step[1:])
                else:
                    raise ValueError(f"unknown step {step!r}")
        code = proc.wait(max(0.1, deadline - time.monotonic()))
    except BaseException:
        proc.kill()
        proc.wait()
        raise
    finally:
        for thread in threads:
            thread.join(5)
        try:
            proc.stdin.close()
        except OSError:
            pass
    err = b"".join(errors).decode("utf-8", "replace").replace("\r\n", "\n")
    return Result(term.raw, code, err, marks)


def transcript(raw: str) -> list[tuple]:
    """What a program wrote, comparable between Python and C (spec 8): ("text", s) runs, with CR LF read as
    LF (repeatedly: CR CR LF is LF too), and ("msg", cmd, keys, payload) messages, with parts joined, gzip undone, x payloads as sorted JSON,
    blob data as its length and hash, scope keys as KEY and cache tokens as TOKEN. Heartbeats (hb) are left
    out, and the text on either side of one joins."""
    items: list[tuple] = []
    pending: list[str] = []
    parts: dict[tuple, tuple[dict, list[str]]] = {}

    def flush() -> None:
        text = "".join(pending)
        pending.clear()
        while "\r\n" in text:
            text = text.replace("\r\n", "\n")
        if text:
            items.append(("text", text))

    pos = 0
    while True:
        start = raw.find(OSC, pos)
        end = raw.find(BEL, start) if start >= 0 else -1
        if start < 0 or end < 0:
            pending.append(raw[pos:])
            break
        pending.append(raw[pos:start])
        pos = end + 1
        message = _message(raw[start + len(OSC):end], parts)
        if message is not None:
            flush()
            items.append(message)
    flush()
    return items


def _message(body: str, parts: dict) -> tuple | None:
    parsed = parse(body)
    if parsed is None:
        return ("bad", body)
    cmd, keys, payload = parsed
    if cmd == "hb":
        return None
    route = (cmd, keys.get("k"), keys.get("i"), keys.get("v"), keys.get("n"))
    first, pieces = parts.pop(route, (keys, []))
    if payload is not None:
        pieces.append(payload)
    if keys.get("p") is True:
        parts[route] = (first, pieces)
        return None
    data = base64.b64decode("".join(pieces)) if pieces else None
    if data is not None and first.get("z") is True:
        data = gzip.decompress(data)
    named = tuple((k, _named(k, v)) for k, v in first.items() if k not in ("p", "z"))
    return ("msg", cmd, named, _shown(cmd, data))


def _named(key: str, value):
    if key == "k" and isinstance(value, str) and len(value) == 6:
        return "KEY"
    if key == "bc":
        return "TOKEN"
    return value


def _shown(cmd: str, data: bytes | None):
    if data is None:
        return None
    if cmd == "x":
        return json.dumps(json.loads(data), sort_keys=True)
    if cmd == "bl":
        return f"{len(data)} bytes, sha256 {hashlib.sha256(data).hexdigest()[:16]}"
    return data.decode("utf-8", "replace")


def heads(items: list[tuple]) -> list[str]:
    """Each message as `cmd;key=value;flag`, without its payload."""
    return [item[1] + "".join(f";{k}" if v is True else f";{k}={v}" for k, v in item[2])
            for item in items if item[0] == "msg"]


def differences(python: Result, c: Result) -> list[str]:
    """How the C run differs from the Python run: exit status, stderr, and the first transcript item."""
    out = []
    if python.code != c.code:
        out.append(f"exit status: Python {python.code}, C {c.code}")
    if python.err != c.err:
        out.append(f"stderr: Python {python.err!r}, C {c.err!r}")
    a, b = python.items, c.items
    for n, (x, y) in enumerate(zip(a, b)):
        if x != y:
            out.append(f"item {n}: Python {x!r:.300}, C {y!r:.300}")
            return out
    if len(a) != len(b):
        extra = a[len(b)] if len(a) > len(b) else b[len(a)]
        out.append(f"Python wrote {len(a)} items, C {len(b)}; the first extra: {extra!r:.300}")
    return out


def run_scenario(scenario: dict, language: str, media: Path) -> Result:
    files = {"{png}": str(media / "photo.png"), "{webm}": str(media / "clip.webm")}
    command = (python_command if language == "python" else c_command)(scenario["program"])
    args = [files.get(arg, arg) for arg in scenario["args"]]
    return run(command + args, scenario.get("steps", ()), consent=scenario.get("consent", "y"), meta=scenario.get("meta"))
