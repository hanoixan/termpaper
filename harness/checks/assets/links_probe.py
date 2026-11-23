"""The links check's program (harness/checks/links.json): links to click in the pane's text, and pages whose links
must take nowhere.

It prints a web link Termpaper finds in the text and OSC 8 hyperlinks of each kind it judges, each on a line of its
own: https (its text not its address), mailto (with an attachment parameter), an app's scheme (vscode:, its text
not its address), a file: link to a document and to a folder, and the kinds refused outright: javascript:, data:,
a file: link to a program (an .exe)
and to a script (an executable file, a .bat on Windows), files whose handler runs code or connects somewhere (an
.rdp connection, a .command Terminal script, a .webloc whose address is a share, a .sh script
without its execute bit), a .py script (which opens after the question where an editor is its handler, and
is refused where an interpreter is: not checked, as it is the machine's), a file: link to another machine in two
spellings, a drive's path, two of Windows' abused handlers (ms-msdt:, search-ms:), and remote login, file-sharing
and remote-run schemes (ssh:, smb:, ftp:, steam:). The files are made in a folder of its own under the temp folder. Then a content page and a canvas page each follow a
link within the page (#part, which the runtime scrolls to), a link to a web page, one with a new window as its
target, call window.open and send the window's top elsewhere, and say where they still are ("heard ... still
here"): a page's frame stays on its own document, and the window on the app's page. It ends once both have said so
(20 s at most), its pages frozen where they were.

    links_probe.py RUN    (RUN: the run's stamp, in the links)
"""
import os
import pathlib
import sys
import tempfile
import threading

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "clients", "python", "src"))
from termpaper import Termpaper  # noqa: E402

RUN = sys.argv[1] if len(sys.argv) > 1 else "run"
SCRATCH = pathlib.Path(tempfile.mkdtemp(prefix=f"termpaper-links-{RUN}-"))
(SCRATCH / "notes.txt").write_text("notes\n")
(SCRATCH / "tool.exe").write_text("not really a program\n")
(SCRATCH / "connect.rdp").write_text("full address:s:attacker.example\n")
(SCRATCH / "run.command").write_text("echo hi\n")
(SCRATCH / "run.py").write_text("print('hi')\n")
(SCRATCH / "share.webloc").write_text("<plist><dict><key>URL</key><string>smb://attacker.example/share</string></dict></plist>\n")
(SCRATCH / "notes.sh").write_text("echo hi\n")
if os.name == "nt":
    SCRIPT = SCRATCH / "run.bat"
    SCRIPT.write_text("@echo off\n")
else:
    SCRIPT = SCRATCH / "tool"
    SCRIPT.write_text("#!/bin/sh\n")
    SCRIPT.chmod(0o755)


def osc8(url: str, text: str) -> str:
    return f"\x1b]8;;{url}\x1b\\{text}\x1b]8;;\x1b\\"


def say(text: str) -> None:
    sys.stdout.write(text + "\r\n")
    sys.stdout.flush()


# What a page does with links: each would take its frame, a new window or the window elsewhere.
TRIES = """
  const a = (href, target) => { const l = document.createElement('a'); l.href = href; if (target) l.target = target; document.body.appendChild(l); return l; };
  const part = document.createElement('h3');
  part.id = 'part two';
  let reached = 'no';
  part.scrollIntoView = () => { reached = 'yes'; };
  document.body.appendChild(part);
  setTimeout(() => {
    a('#part%20two').click();
    a('https://example.com/page-link').click();
    a('https://example.com/page-new-window', '_blank').click();
    let opened = 'none';
    try { if (window.open('https://example.com/page-open')) opened = 'a window'; } catch (e) { opened = 'threw'; }
    try { window.top.location.href = 'https://example.com/page-top'; } catch (e) { /* sandboxed: no top navigation */ }
    setTimeout(() => termpaper.send('heard', WHAT + ' still here at ' + location.href + ', window.open gave ' + opened + ', #part reached ' + reached), 1500);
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
# Several links a line, so they all stay on a short screen (WSLg's window) with the pages under them.
say(f"osc {osc8(f'https://example.org/osc8-link-{RUN}', 'OSC8-LINK')} {osc8(f'mailto:links-{RUN}@example.com?attach=/etc/passwd', 'MAIL-LINK')} {osc8(f'vscode://file/links-{RUN}.txt', 'APP-LINK')} end")
say(f"file {osc8((SCRATCH / 'notes.txt').as_uri(), 'FILE-LINK')} {osc8(SCRATCH.as_uri(), 'FOLDER-LINK')} end")
say(f"js {osc8('javascript:alert(1)', 'JS-LINK')} {osc8('data:text/html,<p>hi</p>', 'DATA-LINK')} {osc8(chr(67) + ':' + chr(92) + 'Windows' + chr(92) + 'System32' + chr(92) + 'calc.exe', 'DRIVE-LINK')} end")
say(f"exe {osc8((SCRATCH / 'tool.exe').as_uri(), 'EXE-LINK')} {osc8(SCRIPT.as_uri(), 'SCRIPT-LINK')} {osc8((SCRATCH / 'connect.rdp').as_uri(), 'RDP-LINK')} {osc8((SCRATCH / 'run.command').as_uri(), 'COMMAND-LINK')} {osc8((SCRATCH / 'run.py').as_uri(), 'PY-LINK')} end")
say(f"unc {osc8('file://attacker.example/share/report.pdf', 'UNC-LINK')} {osc8('file:///%5C%5Cattacker.example%5Cshare%5Creport.pdf', 'UNC2-LINK')} {osc8('ms-msdt:/id PCWDiagnostic', 'MSDT-LINK')} {osc8('search-ms:query=x', 'SEARCH-LINK')} end")
say(f"remote {osc8('ssh://attacker.example', 'SSH-LINK')} {osc8('smb://attacker.example/share', 'SMB-LINK')} {osc8('ftp://attacker.example/x', 'FTP-LINK')} {osc8('steam://run/1', 'STEAM-LINK')} {osc8((SCRATCH / 'share.webloc').as_uri(), 'WEBLOC-LINK')} {osc8((SCRATCH / 'notes.sh').as_uri(), 'SHELL-LINK')} end")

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
