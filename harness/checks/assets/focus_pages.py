"""The focus check's program (harness/checks/focus.json; RFC 7.4): three pages and what reaches it.

Content 0 has first focus: it keeps the key x, and the first Ctrl+C (the next it leaves, which interrupts the
program as usual), and leaves every other key; it claims presses on its button
(which then hears its click), and keeps wheel turns down while it leaves turns up. Content 1 has modal
focus: a click gives it the keyboard. Canvas 3 has first focus over two rows of interactive cells and
claims presses on them. The program prints each thing a page tells it ("heard ...") and each key that
reaches it as typed ("typed ..."); a Ctrl+C no page keeps ends it.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "clients", "python", "src"))
from termpaper import Termpaper  # noqa: E402

BUTTON = "position:fixed;inset:0;width:100%;height:100%;font:16px system-ui;"

FIRST = f"""<button style="{BUTTON}background:#203040;color:#cde">first focus: x is kept, the rest typed</button>
<script>
  const button = document.querySelector('button');
  let keptCtrlC = false;
  termpaper.onKey((k) => {{
    if (k.ctrl && k.key.toLowerCase() === 'c' && !keptCtrlC) {{
      keptCtrlC = true;  // the first Ctrl+C is the page's; the next interrupts the program, as usual
      termpaper.send('heard', 'ctrl+c kept');
      return true;
    }}
    if (k.key !== 'x') return false;
    termpaper.send('heard', 'key x');
    return true;
  }});
  termpaper.onPointer((p) => {{
    const on = !!document.elementFromPoint(p.x, p.y)?.closest('button');
    if (on && p.type === 'down') termpaper.send('heard', 'press');
    return on;
  }});
  termpaper.onWheel((w) => {{
    if (w.dy <= 0) return false;
    termpaper.send('heard', 'wheel down');
    return true;
  }});
  button.addEventListener('click', () => termpaper.send('heard', 'click'));
</script>"""

MODAL = f"""<button style="{BUTTON}background:#402030;color:#ecd">modal focus: click to type here</button>
<script>
  document.querySelector('button').addEventListener('click', () => termpaper.send('heard', 'modal click'));
  document.addEventListener('keydown', (e) => termpaper.send('heard', 'modal key ' + e.key));
</script>"""

CANVAS = """<script>
  termpaper.canvas.then((c) => {
    const g = c.getContext('2d');
    g.fillStyle = '#204030'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#cec'; g.font = '14px system-ui'; g.fillText('canvas: first focus', 8, 24);
    termpaper.invalidate();
  });
  termpaper.onPointer((p) => {
    if (p.type === 'down') termpaper.send('heard', 'canvas press at ' + Math.round(p.x) + ',' + Math.round(p.y));
    return true;
  });
</script>"""


def say(text: str) -> None:
    sys.stdout.write(text + "\r\n")
    sys.stdout.flush()


for n in range(60):
    print(f"filler {n}")
tp = Termpaper()
tp.on("heard", lambda data: say(f"heard {data}"))
tp.on("heard", lambda data: say(f"heard {data}"), canvas=True)


seen = []  # every key the program read as typed, for the check to see none went astray


def typed(ch: str) -> None:
    # A Ctrl+C no page keeps never comes here: the client raises it (SIGINT), and tp.run() ends.
    seen.append(ch)
    say(f"typed {ch!r} (so far {''.join(seen)!r})")


tp.on_input(typed)
tp.content(0, FIRST, rows=4)
tp.content(1, MODAL, rows=4, focus="modal")
tp.canvas(3, CANVAS, 200, 40)
tp.texture(3, 3, rows=2, cols=20, interactive=True, scale="stretch", no_fg=True)  # the page alone: no glyph over it
with tp.drawing(3):
    sys.stdout.write("." * 20 + "\r\n" + "." * 20 + "\r\n")
    sys.stdout.flush()
say("focus-pages ready")
tp.run()
tp.close()
say("focus-pages done")
