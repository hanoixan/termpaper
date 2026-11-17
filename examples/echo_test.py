#!/usr/bin/env python3
"""Minimal echo test: type a key, Python sends it back to render."""
from termpaper import Termpaper

tp = Termpaper()

html = """
<div id="out" style="color:#fff;font:20pt monospace;padding:10px">waiting...</div>
<script>
    var out = document.getElementById('out');
    var count = 0;

    termpaper.on('echo', function(data) {
        count++;
        out.textContent = 'echo #' + count + ': ' + JSON.stringify(data);
    });

    // First focus (RFC 7.4): keys come without a click. Every key is claimed but Ctrl+C, which goes to
    // the program as typed, and ends it.
    termpaper.onKey(function(k) {
        if (k.ctrl && k.key.toLowerCase() === 'c') return false;  // Caps Lock gives 'C'
        out.textContent = 'sent key: ' + k.key;
        termpaper.send('key', { key: k.key });
        return true;
    });

    termpaper.send('ready', {});
    out.textContent = 'ready sent, waiting for echo...';
</script>
"""

tp.content(0, html, rows=5)

@tp.on("ready")
def on_ready(data):
    tp.send(0, "echo", {"msg": "hello from python"})

@tp.on("key")
def on_key(data):
    tp.send(0, "echo", data)

@tp.on("closed")
def on_close(data):
    tp.stop()

tp.run()
