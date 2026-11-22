"""The links check's program (harness/checks/links.json): links to click in the pane's text, and pages whose links
must take nowhere.

It prints a web link Termpaper finds in the text and OSC 8 hyperlinks of each kind of scheme (https, file, mailto,
javascript, data), each on a line of its own. Then a content page and a canvas page each follow a link to a web
page, one with a new window as its target, call window.open and send the window's top elsewhere, and say where
they still are ("heard ... still here"): a page's frame stays on its own document, and the window on the app's
page. It ends once both have said so (20 s at most), its pages frozen where they were.

    links_probe.py RUN    (RUN: the run's stamp, in the links)
"""
import os
import pathlib
import sys
import threading

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "clients", "python", "src"))
from termpaper import Termpaper  # noqa: E402

RUN = sys.argv[1] if len(sys.argv) > 1 else "run"
FILE_URL = pathlib.Path(os.path.abspath(__file__)).as_uri()


def osc8(url: str, text: str) -> str:
    return f"\x1b]8;;{url}\x1b\\{text}\x1b]8;;\x1b\\"


def say(text: str) -> None:
    sys.stdout.write(text + "\r\n")
    sys.stdout.flush()


# What a page does with links: each would take its frame, a new window or the window elsewhere.
TRIES = """
  const a = (href, target) => { const l = document.createElement('a'); l.href = href; if (target) l.target = target; document.body.appendChild(l); return l; };
  setTimeout(() => {
    a('https://example.com/page-link').click();
    a('https://example.com/page-new-window', '_blank').click();
    let opened = 'none';
    try { if (window.open('https://example.com/page-open')) opened = 'a window'; } catch (e) { opened = 'threw'; }
    try { window.top.location.href = 'https://example.com/page-top'; } catch (e) { /* sandboxed: no top navigation */ }
    setTimeout(() => termpaper.send('heard', WHAT + ' still here at ' + location.href + ', window.open gave ' + opened), 1500);
  }, 500);
"""

CONTENT = f"""<div style="font:13px system-ui;color:#cde">a page with links</div>
<script>const WHAT = 'content';{TRIES}</script>"""

CANVAS = f"""<script>
  termpaper.canvas.then((c) => {{
    const g = c.getContext('2d');
    g.fillStyle = '#203040'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#cde'; g.font = '13px system-ui'; g.fillText('a canvas page with links', 6, 18);
    termpaper.invalidate();
  }});
  const WHAT = 'canvas';{TRIES}
</script>"""

say(f"web https://example.com/web-link-{RUN} end")
say(f"osc {osc8(f'https://example.org/osc8-link-{RUN}', 'OSC8-LINK')} end")
say(f"file {osc8(FILE_URL, 'FILE-LINK')} end")
say(f"mail {osc8(f'mailto:links-{RUN}@example.com', 'MAIL-LINK')} end")
say(f"js {osc8('javascript:alert(1)', 'JS-LINK')} end")
say(f"data {osc8('data:text/html,<p>hi</p>', 'DATA-LINK')} end")

tp = Termpaper()
heard: set[str] = set()


def on_heard(data) -> None:
    say(f"heard {data}")
    heard.add(str(data).split(" ", 1)[0])
    if {"content", "canvas"} <= heard:
        tp.stop()


tp.on("heard", on_heard)
tp.on("heard", on_heard, canvas=True)
tp.content(0, CONTENT, rows=2)
tp.canvas(1, CANVAS, 240, 24)
tp.texture(1, 1, rows=1, cols=30, scale="stretch", no_fg=True)
with tp.drawing(1):
    sys.stdout.write("." * 30 + "\r\n")
    sys.stdout.flush()
say("links-probe ready")
timer = threading.Timer(20, tp.stop)
timer.start()
tp.run()
timer.cancel()
tp.close()
say("links-probe done")
