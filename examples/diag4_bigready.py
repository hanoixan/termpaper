#!/usr/bin/env python3
"""
Diagnostic 4: Large HTML (same size as edit.py) with the ready/echo pattern.

If this works → edit.py's specific HTML/JS content is the problem.
If this fails → large HTML payloads break iframe loading.
"""
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'clients', 'python', 'src'))
from termpaper import Termpaper

# Pad to match edit.py's HTML size (~6000 bytes) with a CSS comment
padding = "/* " + "a" * 5500 + " */"

html = f"""
<style>{padding}
* {{ box-sizing: border-box; margin: 0; padding: 0; }}
html, body {{ height:100%; background:#000; color:#fff; font:16px monospace; }}
</style>
<div id="out" style="padding:10px">waiting...</div>
<script>
    var out = document.getElementById('out');
    termpaper.on('echo', function(data) {{
        out.textContent = 'echo: ' + JSON.stringify(data);
    }});
    document.addEventListener('keydown', function(e) {{
        if (e.key === 'Escape') return;
        e.preventDefault();
        termpaper.send('key', {{ key: e.key }});
    }});
    termpaper.send('ready', {{}});
    out.textContent = 'ready sent (HTML ~{len(padding)+500} bytes)';
</script>
"""

sys.stderr.write(f"[diag4] HTML size: {len(html.encode('utf-8'))} bytes\n")

tp = Termpaper()
tp.set_content(html, rows=20)

@tp.on("ready")
def on_ready(data):
    sys.stderr.write("[diag4] on_ready fired!\n")
    tp.send("echo", {"msg": "hello from python"})

@tp.on("key")
def on_key(data):
    sys.stderr.write(f"[diag4] key: {data}\n")
    tp.send("echo", data)

@tp.on("close")
def on_close(data):
    tp.close()
    tp._running = False

tp.run()
