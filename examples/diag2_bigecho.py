#!/usr/bin/env python3
"""
Diagnostic 2: Echo test with HTML padded to >4096 bytes (triggers compression).

If this works, compression itself is fine and the issue is in the
editor's JS/CSS rendering code.

If this fails (nothing shows up), the async decompression race condition
is confirmed as the root cause.
"""
from termpaper import Termpaper

tp = Termpaper()

# Pad with a large CSS comment to push past the 4096-byte compression threshold
padding = "/* " + "x" * 5000 + " */"

html = f"""
<style>{padding}</style>
<div id="out" style="color:#0f0;font:20pt monospace;padding:10px">
  waiting...
</div>
<script>
    var out = document.getElementById('out');
    var count = 0;

    termpaper.on('echo', function(data) {{
        count++;
        out.textContent = 'echo #' + count + ': ' + JSON.stringify(data);
    }});

    document.addEventListener('keydown', function(e) {{
        if (e.key === 'Escape') return;
        e.preventDefault();
        out.textContent = 'sent key: ' + e.key;
        termpaper.send('key', {{ key: e.key }});
    }});

    termpaper.send('ready', {{}});
    out.textContent = 'ready sent, waiting for echo...';
</script>
"""

tp.set_content(html, rows=20)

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
