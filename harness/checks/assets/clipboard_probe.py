"""The copy-paste check's program (harness/checks/copy-paste.json): a key page that claims the copy and paste keys
when told to, and what reaches the program as typed.

It shows one first-focus page (RFC 7.4) with a key handler. While claiming is on, the page keeps every key with
Ctrl or Cmd held and the Insert key, and tells the program (`heard kept ctrl+shift+V`); otherwise it leaves every
key. A plain k typed turns claiming on (`claim on`, then the page's `heard claim true`), a plain u turns it off.
Everything else the program reads is printed as it came, a burst at a time: `read <bytes>`, ESC written \\e and
other control characters \\xNN (a paste's CR is \\x0d). Under kitty flags 11 a plain key (no modifier) is
printed as the text it types, its release left out, so the lines read the same in every mode.

    python clipboard_probe.py [--tag T] [--flags N] [--bracketed]

--flags N asks for the kitty keyboard protocol's flags (POSIX; 11: every key and its release as an escape code),
--bracketed for bracketed paste (DECSET 2004). Ctrl+C in any form the terminal sends it (ETX, kitty's CSI 99;5u,
or the signal the client raises for it) ends it, and so does a minute without input. --tag T starts each line it
prints with T, so a check can tell one run's lines from an earlier run's.
"""
import os
import re
import sys
import threading
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "clients", "python", "src"))
from termpaper import Termpaper  # noqa: E402

IDLE_S = 60
BURST_S = 0.2
KITTY_KEY = re.compile(r"\x1b\[(\d+)(?::(\d*)(?::(\d+))?)?;(\d+)(?::([123]))?(?:;[\d:]*)?u")
# A key as kitty sends it, its modifiers optional (a plain key's press is CSI code u).
PLAIN_KEY = re.compile(r"\x1b\[(\d+)(?::(\d*)(?::(\d+))?)?(?:;(\d+)(?::([123]))?)?u")

PAGE = """<div style="position:fixed;inset:0;font:13px system-ui;background:#203040;color:#cde;padding:4px">
clipboard probe: while told to, keeps every key with Ctrl or Cmd, and Insert</div>
<script>
  let claim = false;
  termpaper.on('claim', (on) => { claim = !!on; termpaper.send('heard', 'claim ' + claim); });
  termpaper.onKey((k) => {
    if (!claim || !(k.ctrl || k.meta || k.key === 'Insert')) return false;
    const name = [k.ctrl && 'ctrl', k.meta && 'meta', k.alt && 'alt', k.shift && 'shift', k.key].filter(Boolean).join('+');
    termpaper.send('heard', 'kept ' + name);
    return true;
  });
</script>"""

args = sys.argv[1:]
tag = args[args.index("--tag") + 1] + " " if "--tag" in args else ""
flags = int(args[args.index("--flags") + 1]) if "--flags" in args else None
bracketed = "--bracketed" in args
lock = threading.Lock()
finished = threading.Event()


def say(text: str) -> None:
    with lock:
        sys.stdout.write(tag + text + "\r\n")
        sys.stdout.flush()


def show(data: str) -> str:
    out = []
    for ch in data:
        if ch == "\x1b":
            out.append("\\e")
        elif ord(ch) < 0x20 or ord(ch) == 0x7F:
            out.append(f"\\x{ord(ch):02x}")
        else:
            out.append(ch)
    return "".join(out)


def is_ctrl_c(data: str) -> bool:
    if "\x03" in data or "\x1b[27;5;99~" in data:
        return True
    for m in KITTY_KEY.finditer(data):
        if (m.group(1) == "99" or m.group(3) == "99") and ((int(m.group(4)) - 1) & ~0xC0) == 4:
            return True
    return False


tp = Termpaper()
tp.on("heard", lambda data: say(f"heard {data}"))
buffer: list[str] = []
timer: list[threading.Timer] = []
last = [time.monotonic()]


def plain(data: str) -> str:
    """A plain key under kitty flags 11 (`CSI code u`, its release `CSI code ; 1:3 u`) as the text it types, so
    a check reads the same on every platform; keys with modifiers stay as they came."""
    def one(m: re.Match) -> str:
        code, mods, event = m.group(1), m.group(4), m.group(5)
        if (mods not in (None, "1")) or m.group(2) or m.group(3) or not (32 < int(code) < 127):
            return m.group(0)
        return "" if event == "3" else chr(int(code))
    return PLAIN_KEY.sub(one, data)


def flush() -> None:
    with lock:
        data = plain("".join(buffer))
        buffer.clear()
    if not data:
        return
    if data == "k":
        tp.send(0, "claim", True)
        say("claim on")
        return
    if data == "u":
        tp.send(0, "claim", False)
        say("claim off")
        return
    say(f"read {show(data)}")
    if is_ctrl_c(data):
        tp.stop()


def typed(ch: str) -> None:
    # Ctrl+C as ETX never comes here: the client raises it (SIGINT), and tp.run() ends.
    last[0] = time.monotonic()
    with lock:
        buffer.append(ch)
        for t in timer:
            t.cancel()
        timer.clear()
        t = threading.Timer(BURST_S, flush)
        timer.append(t)
        t.start()


def idle() -> None:
    while not finished.is_set():
        if time.monotonic() - last[0] > IDLE_S:
            tp.stop()
            return
        time.sleep(0.5)


setup = (f"\x1b[>{flags}u" if flags is not None else "") + ("\x1b[?2004h" if bracketed else "")
undo = ("\x1b[<u" if flags is not None else "") + ("\x1b[?2004l" if bracketed else "")
tp.on_input(typed)
tp.content(0, PAGE, rows=3)
if setup:
    with lock:
        sys.stdout.write(setup)
        sys.stdout.flush()
threading.Thread(target=idle, daemon=True).start()
say(f"clipboard-probe ready (flags={flags} bracketed={bracketed})")
try:
    tp.run()
finally:
    finished.set()
    for t in timer:
        t.cancel()
    flush()
    if undo:
        sys.stdout.write(undo)
        sys.stdout.flush()
    tp.close()
    say("clipboard-probe done")
