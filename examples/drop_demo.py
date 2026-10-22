#!/usr/bin/env python3
"""Drop demo: drag a file from the OS onto the iframe to see its metadata."""
from termpaper import Termpaper

tp = Termpaper()

html = """
<div id="out" style="color:#0f0;font:16px monospace;padding:10px;white-space:pre-wrap">
Drop a file here...
</div>
<script>
    var out = document.getElementById('out');
    termpaper.on('info', function(data) {
        out.textContent = data.msg;
    });
    // A file too large to send (over 7.5 MB), or the program gone: say so here, where it was dropped.
    termpaper.on('send-error', function(data) {
        out.textContent = 'Not sent: ' + data.error;
    });
</script>
"""

tp.content(0, html, rows=8)

@tp.on("drop")
def on_drop(data):
    name, raw = tp.decode_drop(data)
    msg = f"Received: {name}\nSize: {len(raw)} bytes\nMIME: {data['type']}"
    tp.send(0, "info", {"msg": msg})
    print(msg)

@tp.on("closed", item=0)
def on_close(data):
    tp.stop()


tp.run()
