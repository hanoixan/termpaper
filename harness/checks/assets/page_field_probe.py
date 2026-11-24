"""The copy-paste check's page with a text field (harness/checks/copy-paste.json): a program's page with the
keyboard shares the terminal's copy and paste keys (src/protocol/page-runtime.ts, src/page-clipboard.ts).

It shows one modal page with a text field. A click gives the page the keyboard (modal focus). Then a plain f typed
in the pane's terminal tells the page to try the keys in its field, as the user would press them there: it fills
the field with `field-text`, selects it, and presses Ctrl+Shift+C; then puts `x` in it, selected, and presses
Ctrl+Shift+V, which pastes what was copied over it (`heard field field-text`). The check stands in for the user's own presses (app.checkClipboard pagesPressKeys).
A plain s selects nothing first and waits for the Mac's Edit menu's Select All (app.editSelectAll). The page says
what came of it: `heard field <value>`, `heard selected <n>` (the field's selected length).

    python page_field_probe.py [--tag T]

Ctrl+C (as the client raises it) or a minute ends it.
"""
import os
import sys
import threading
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "clients", "python", "src"))
from termpaper import Termpaper  # noqa: E402

PAGE = """<input id="f" style="position:fixed;left:4px;top:4px;width:60%;font:14px monospace">
<script>
  const f = document.getElementById('f');
  const key = (k, code, mods) => f.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: k, code: code, bubbles: true, cancelable: true }, mods)));
  const tell = () => termpaper.send('heard', 'field ' + f.value);
  f.addEventListener('select', () => termpaper.send('heard', 'selected ' + (f.selectionEnd - f.selectionStart)));
  termpaper.on('try', () => {
    f.focus();
    f.value = 'field-text';
    f.select();
    key('C', 'KeyC', { ctrlKey: true, shiftKey: true });
    // Then other text, selected, which the paste replaces with what was copied.
    setTimeout(() => {
      f.value = 'x';
      f.select();
      key('V', 'KeyV', { ctrlKey: true, shiftKey: true });
      setTimeout(tell, 600);
    }, 400);
  });
  termpaper.on('ready', () => {
    f.focus();
    f.value = 'select me';
    f.setSelectionRange(0, 0);
    termpaper.send('heard', 'field ready');
  });
</script>"""

args = sys.argv[1:]
tag = args[args.index("--tag") + 1] + " " if "--tag" in args else ""
lock = threading.Lock()
last = [time.monotonic()]


def say(text: str) -> None:
    with lock:
        sys.stdout.write(tag + text + "\r\n")
        sys.stdout.flush()


tp = Termpaper()
tp.on("heard", lambda data: say(f"heard {data}"))


def typed(ch: str) -> None:
    last[0] = time.monotonic()
    if ch == "f":
        tp.send(0, "try", True)
    elif ch == "s":
        tp.send(0, "ready", True)


def idle() -> None:
    while time.monotonic() - last[0] < 60:
        time.sleep(0.5)
    tp.stop()


tp.on_input(typed)
tp.content(0, PAGE, rows=3, focus="modal")
threading.Thread(target=idle, daemon=True).start()
say("page-field-probe ready")
try:
    tp.run()
finally:
    tp.close()
    say("page-field-probe done")
