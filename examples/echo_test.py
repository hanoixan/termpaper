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

    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') return;
        e.preventDefault();
        out.textContent = 'sent key: ' + e.key;
        termpaper.send('key', { key: e.key });
    });

    termpaper.send('ready', {});
    out.textContent = 'ready sent, waiting for echo...';
</script>
"""

tp.set_content(html, rows=5)

@tp.on("ready")
def on_ready(data):
    tp.send("echo", {"msg": "hello from python"})

@tp.on("key")
def on_key(data):
    tp.send("echo", data)

@tp.on("close")
def on_close(data):
    tp.close()
    tp._running = False

tp.run()
