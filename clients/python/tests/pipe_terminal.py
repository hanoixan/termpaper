"""Runs an example program as a child process against a FakeTerminal over its pipes, and turns what it
wrote into a transcript by which the Python and C versions can be compared (spec 7.1, 7.2, 8)."""
from __future__ import annotations

import base64
import codecs
import gzip
import hashlib
import json
import os
import queue
import re
import signal
import struct
import subprocess
import sys
import threading
import time
import zlib
from pathlib import Path

from fake_terminal import FakeTerminal
from termpaper.wire import ROUTING, parse

ROOT = Path(__file__).resolve().parents[3]
EXAMPLES = ROOT / "examples"
C_OUT = EXAMPLES / "c" / "out"
OSC, BEL = "\x1b]1533;", "\x07"
# sysmon's readings (make_media): CPU and memory percents, a blank line and CR LF among them.
SAMPLES = b"12.5 40\n7 41.3\r\n\n  100\t0.0  \n0 99.9\n3.1 100\n"
HEARTBEAT = re.compile(re.escape(OSC) + r"hb;[^\x07]*\x07")
JOIN = 5.0  # seconds the output may stay open after the program exits
CLIP = b"\x1aE\xdf\xa3 not a real video"  # the stand-in video (make_media): a WebM signature, then text
# edit's files (make_texts): LF line ends with a tab, controls and a long line, a lone CR;
# the last line has no line end.
NOTES = "first line\n\tindented\x1b[31m caf\u00e9\rx\n\n" + "x" * 300 + "\nno line end"

# The programs start with the signals at their defaults, as a terminal's shell starts them: a run under
# nohup or started with & ignores SIGHUP, SIGINT and SIGQUIT, a child inherits what is ignored, and the
# client rightly leaves an ignored signal ignored, so a ("signal", "SIGINT") step would go unheard.
if sys.platform != "win32" and threading.current_thread() is threading.main_thread():
    for _name, _default in (("SIGHUP", signal.SIG_DFL), ("SIGINT", signal.default_int_handler),
                            ("SIGQUIT", signal.SIG_DFL)):
        if signal.getsignal(getattr(signal, _name)) == signal.SIG_IGN:
            signal.signal(getattr(signal, _name), _default)


def python_command(program: str) -> list[str]:
    return [sys.executable, "-X", "utf8", str(EXAMPLES / f"{program}.py")]


def c_binary(program: str, root: Path = ROOT) -> Path:
    return root / "examples" / "c" / "out" / (program + (".exe" if os.name == "nt" else ""))


def c_command(program: str) -> list[str]:
    return [str(c_binary(program))]


def stale_build(program: str, root: Path = ROOT) -> list[Path]:
    """What the program's C build is older than: its .c, common.h, termpaper.h and the pages (embedded
    through pages.h); the build itself when it is missing. Empty when the build is current."""
    binary = c_binary(program, root)
    if not binary.exists():
        return [binary]
    built = binary.stat().st_mtime
    sources = [root / "examples" / "c" / f"{program}.c", root / "examples" / "c" / "common.h",
               root / "clients" / "c" / "termpaper.h", *sorted((root / "examples" / "pages").glob("*.html"))]
    return [source for source in sources if source.exists() and source.stat().st_mtime > built]


def make_png(width: int, height: int) -> bytes:
    """A red-green gradient PNG, made without an imaging library."""
    rows = b"".join(b"\x00" + bytes(v for x in range(width) for v in (x * 255 // width, y * 255 // height, 160))
                    for y in range(height))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def make_media(folder: Path) -> None:
    """The scenarios' files: a picture, a stand-in video (the scripted page events stand in for playback), and
    sysmon's readings (--samples): good ones, and a file with a bad line."""
    (folder / "photo.png").write_bytes(make_png(320, 160))
    (folder / "clip.webm").write_bytes(CLIP)
    (folder / "samples.txt").write_bytes(SAMPLES)
    (folder / "bad-samples.txt").write_bytes(b"10 20\n\n30 100.5\n")
    make_texts(folder)


def make_texts(folder: Path) -> None:
    """edit's files, made again before each run (run_scenario), since edit writes them; and no new.txt."""
    (folder / "notes.txt").write_bytes(NOTES.encode("utf-8"))
    (folder / "crlf.txt").write_bytes(b"one\r\ntwo\r\n")
    (folder / "latin1.txt").write_bytes(b"caf\xe9\n")
    (folder / "nul.txt").write_bytes(b"a\x00b\n")
    (folder / "large.txt").write_bytes(b"a" * (1 << 20) + b"\n")
    (folder / "new.txt").unlink(missing_ok=True)


def media_files(folder: Path) -> dict[str, str]:
    """What {png}, {webm}, {samples}, {bad-samples} and edit's {notes}, {crlf}, {latin1}, {nul}, {large}, {new}
    (not there), {no-folder} (a file in a folder that is not there) and {folder} in a scenario's args stand for."""
    files = {"{png}": "photo.png", "{webm}": "clip.webm", "{samples}": "samples.txt", "{bad-samples}": "bad-samples.txt",
             "{notes}": "notes.txt", "{crlf}": "crlf.txt", "{latin1}": "latin1.txt", "{nul}": "nul.txt",
             "{large}": "large.txt", "{new}": "new.txt", "{no-folder}": "no-such-folder/new.txt"}
    return {key: str(folder / name) for key, name in files.items()} | {"{folder}": str(folder)}


class PipeTerminal(FakeTerminal):
    """FakeTerminal for a child process: its replies go to the child's stdin, as SOH 1533;...BEL frames.
    Everything for stdin goes through one writer thread, in order, so a reply made while the output is
    being read (under `changed`) never blocks on a full stdin pipe."""

    def __init__(self, proc: subprocess.Popen | None, consent: str = "y", silent=()):
        super().__init__(consent)
        self.proc = proc
        # Commands it never answers (a terminal that stopped replying). Not FakeTerminal.silent, which
        # leaves every hb unanswered: a terminal that drops mq still answers heartbeats.
        self.unanswered = set(silent)
        self.raw = ""
        self.changed = threading.Condition()
        self._writes: queue.Queue = queue.Queue()
        self._writer = threading.Thread(target=self._write_all, daemon=True)
        self._writer.start()

    def _write_all(self) -> None:
        while (text := self._writes.get()) is not None:
            try:
                self.proc.stdin.write(text.encode("utf-8"))
                self.proc.stdin.flush()
            except (OSError, ValueError):
                pass  # the program has exited

    def _handle(self, body: str) -> None:
        parsed = parse(body)
        if parsed is not None and parsed[0] in self.unanswered:
            return
        super()._handle(body)

    def _reply(self, body: str) -> None:
        self.type("\x01" + "1533;" + body + "\x07")

    def type(self, text: str) -> None:
        self._writes.put(text)

    def event(self, v: int, name: str, data, key: str = "v") -> None:
        """An event from canvas v's page (key "v"), or from content item v's (key "i")."""
        with self.changed:
            live = self.live
        if live is None:
            raise RuntimeError(f"no live scope to send the {name!r} event to")
        payload = base64.b64encode(json.dumps({"name": name, "data": data}).encode("utf-8")).decode("ascii")
        self.type("\x01" + f"1533;x;k={live};{key}={v}:{payload}" + "\x07")

    def end(self, i: int) -> None:
        """Content item i ended by the terminal (e): the program hears "closed"."""
        with self.changed:
            live = self.live
        if live is None:
            raise RuntimeError(f"no live scope to end item {i} in")
        self._reply(f"e;k={live};i={i}")

    def refuse(self, v: int, name: str) -> None:
        """Answer canvas v's last blob `name` with be twice (the terminal lacks it, then the data did not
        match it): the client sends it again after the first, and gives it up (blob-error) after the second."""
        with self.changed:
            live, raw = self.live, self.raw
        found = re.findall(re.escape(OSC) + rf"bl;k=[^;:\x07]+;v={v};n={re.escape(name)};h=([^;:\x07]+)", raw)
        if live is None or not found:
            raise RuntimeError(f"no blob {name!r} of canvas {v} in a live scope to refuse")
        for _ in range(2):
            self._reply(f"be;k={live};v={v};n={name};h={found[-1]}")

    def read(self, text: str) -> None:
        """What the child wrote: kept, and parsed as the terminal does (which may reply)."""
        with self.changed:
            self.raw += text
            self.write(text)
            self.changed.notify_all()

    def stop(self, timeout: float) -> None:
        """Send what is queued, then stop the writer."""
        self._writes.put(None)
        self._writer.join(timeout)


class Result:
    def __init__(self, raw: str, code: int, err: str, marks: list[int]):
        self.raw, self.code, self.err, self.marks = raw, code, err, marks

    @property
    def quiet(self) -> str:
        """raw without heartbeats, for tests that cut exact text out of it: an hb frame can land anywhere."""
        return HEARTBEAT.sub("", self.raw)

    @property
    def items(self) -> list[tuple]:
        return transcript(self.raw)

    @property
    def heads(self) -> list[str]:
        return heads(self.items)

    @property
    def text(self) -> str:
        return "".join(item[1] for item in self.items if item[0] == "text")


def run(command: list[str], steps=(), *, consent: str = "y", meta: str | None = None, silent=(),
        timeout: float = 20.0) -> Result:
    """Run `command` against a PipeTerminal, take `steps`, and wait for it to exit. The terminal never
    answers the commands in `silent`. Steps:

    ("until", text)             wait until the program has written `text` (since the last input step)
    ("keys", text)              type `text`
    ("signal", name)            send the program that signal (POSIX: "SIGINT" is Ctrl+C)
    ("pause", seconds)          wait
    ("event", v, name, data)    an event from canvas v's page
    ("item-event", i, ...)      an event from content item i's page
    ("end", i)                  the terminal ends content item i
    ("lapse",)                  the scope lapses, so the program rebuilds at its next heartbeat
    ("refuse", v, name)         canvas v's blob `name` refused twice, so the client gives it up (blob-error)"""
    env = dict(os.environ, PYTHONPATH=str(ROOT / "clients" / "python" / "src"), PYTHONIOENCODING="utf-8",
               PYTHONUNBUFFERED="1")
    proc = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            env=env, cwd=str(ROOT))
    term = PipeTerminal(proc, consent, silent)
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
    # TERMPAPER_TEST_TIMEOUT_SCALE (a number, 1 by default) gives a loaded machine longer.
    deadline = time.monotonic() + timeout * float(os.environ.get("TERMPAPER_TEST_TIMEOUT_SCALE") or 1)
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
            elif step[0] == "signal":
                proc.send_signal(getattr(signal, step[1]))
            elif step[0] == "pause":
                time.sleep(step[1])
            elif step[0] in ("keys", "event", "item-event", "end", "lapse", "refuse"):
                with term.changed:
                    mark = len(term.raw)
                    if step[0] == "lapse":  # the next heartbeat hears it, and the program rebuilds
                        term.lapsed = True
                marks.append(mark)
                if step[0] == "keys":
                    term.type(step[1])
                elif step[0] == "event":
                    term.event(*step[1:])
                elif step[0] == "item-event":
                    term.event(*step[1:], key="i")
                elif step[0] == "end":
                    term.end(step[1])
                elif step[0] == "refuse":
                    term.refuse(*step[1:])
            else:
                raise ValueError(f"unknown step {step!r}")
        code = proc.wait(max(0.1, deadline - time.monotonic()))
    except BaseException:
        proc.kill()
        proc.wait()
        raise
    finally:
        for thread in threads:
            thread.join(JOIN)
        term.stop(JOIN)
        try:
            proc.stdin.close()
        except OSError:
            pass
    if any(thread.is_alive() for thread in threads):
        raise AssertionError(f"the program's output was still open {JOIN} s after it exited (a process it started?), "
                             f"so the transcript would be truncated; the end so far: {term.raw[-1500:]!r}")
    err = b"".join(errors).decode("utf-8", "replace").replace("\r\n", "\n")
    return Result(term.raw, code, err, marks)


def transcript(raw: str) -> list[tuple]:
    """What a program wrote, comparable between Python and C (spec 8): ("text", s) runs, with each run of
    CRs before an LF read as one CR LF (a bare LF stays as it is), and ("msg", cmd, fields, payload)
    messages. The fields are the head's (key, value) pairs in order, repeats kept (True for a flag). Parts
    are joined, gzip undone, x payloads compared as parsed JSON with object keys sorted (key order carries
    no meaning to the page, and a number reads as its value: C's %.17g against Python's repr), blob data
    as its length and hash; 6-character scope keys read as KEY1, KEY2, ... and cache tokens (bc) as
    TOKEN1, ... by first appearance. A part after the first must carry only the routing keys (k, and those
    of termpaper.wire.ROUTING) and p, or a ("bad part", head) item says so; parts never finished end the
    transcript as ("unfinished", head).
    Heartbeats (hb) are left out, and the text on either side of one joins."""
    items: list[tuple] = []
    pending: list[str] = []
    parts: dict[tuple, tuple[str, list, list[str]]] = {}
    names: dict[tuple[str, str], str] = {}

    def flush() -> None:
        text = re.sub(r"\r+\n", "\r\n", "".join(pending))
        pending.clear()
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
        found = _message(raw[start + len(OSC):end], parts, names)
        if found:
            flush()
            items.extend(found)
    flush()
    for cmd, fields, _ in parts.values():
        items.append(("unfinished", _head(cmd, _shown_fields(fields, names))))
    return items


def _fields(body: str) -> list[tuple[str, str | bool]]:
    """The head's (key, value) pairs, in order and with repeats (wire.parse keeps the last of each)."""
    fields = []
    for field in body.partition(":")[0].split(";")[1:]:
        key, eq, value = field.partition("=")
        fields.append((key, value if eq else True))
    return fields


def _message(body: str, parts: dict, names: dict) -> list[tuple]:
    parsed = parse(body)
    if parsed is None:
        return [("bad", body)]
    cmd, _, payload = parsed
    if cmd == "hb":
        return []
    fields = _fields(body)
    routing = [(k, v) for k, v in fields if k == "k" or k in ROUTING.get(cmd, ())]
    route = (cmd, *routing)
    out = []
    more, continued = ("p", True) in fields, ("q", True) in fields
    if continued:  # RFC 3.6: q on every part but the first
        if route not in parts:
            return [("bad part", "continues nothing: " + _head(cmd, _shown_fields(fields, names)))]
        _, first, pieces = parts.pop(route)
        own = [(k, v) for k, v in fields if k not in ("p", "q")]
        if own != routing:
            out.append(("bad part", _head(cmd, _shown_fields(own, names))))
    else:
        if route in parts:  # a new first part (or a single one) drops the incomplete message
            _, old, _ = parts.pop(route)
            out.append(("unfinished", _head(cmd, _shown_fields(old, names))))
        first, pieces = fields, []
    if more and payload is not None and (len(payload) % 4 or "=" in payload):
        out.append(("bad part", "not whole Base64 quads: " + _head(cmd, _shown_fields(fields, names))))
    if payload is not None:
        pieces.append(payload)
    if more:
        parts[route] = (cmd, first, pieces)
        return out
    data = base64.b64decode("".join(pieces)) if pieces else None
    if data is not None and ("z", True) in first:
        data = gzip.decompress(data)
    out.append(("msg", cmd, _shown_fields(first, names), _shown(cmd, data)))
    return out


def _shown_fields(fields: list, names: dict) -> tuple:
    return tuple((k, _named(k, v, names)) for k, v in fields if k not in ("p", "q", "z"))


def _named(key: str, value, names: dict):
    if key == "k" and isinstance(value, str) and len(value) == 6:
        kind = "KEY"
    elif key == "bc" and isinstance(value, str):
        kind = "TOKEN"
    else:
        return value
    if (kind, value) not in names:
        names[(kind, value)] = f"{kind}{sum(1 for named in names if named[0] == kind) + 1}"
    return names[(kind, value)]


def _shown(cmd: str, data: bytes | None):
    if data is None:
        return None
    if cmd == "x":
        return json.dumps(json.loads(data), sort_keys=True)
    if cmd == "bl":
        return f"{len(data)} bytes, sha256 {hashlib.sha256(data).hexdigest()[:16]}"
    return data.decode("utf-8", "replace")


def _head(cmd: str, fields) -> str:
    return cmd + "".join(f";{k}" if v is True else f";{k}={v}" for k, v in fields)


def heads(items: list[tuple]) -> list[str]:
    """Each message as `cmd;key=value;flag`, without its payload."""
    return [_head(item[1], item[2]) for item in items if item[0] == "msg"]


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
    make_texts(media)
    files = media_files(media)
    command = (python_command if language == "python" else c_command)(scenario["program"])
    args = [files.get(arg, arg) for arg in scenario["args"]]
    return run(command + args, scenario.get("steps", ()), consent=scenario.get("consent", "y"), meta=scenario.get("meta"),
               silent=scenario.get("silent", ()))
