#!/usr/bin/env python3
"""
Diagnostic 5: Verify that APC data actually arrives on Python's stdin.

Shows a simple iframe that sends 'ping' every 2 seconds.
Logs every character received on stdin to stderr.

Uses sys.stdin.read(1) — same as StdinReader — not os.read().
"""
import sys, os, threading, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'clients', 'python', 'src'))
from termpaper import Termpaper

def stdin_sniffer():
    """Read characters from sys.stdin and log them."""
    sys.stderr.write("[diag5] stdin sniffer started\n")
    buf = ""
    while True:
        try:
            ch = sys.stdin.read(1)
            if not ch:
                sys.stderr.write("[diag5] stdin EOF\n")
                break
            buf += ch
            # Log on BEL (end of APC) or every 50 chars
            if ch == '\x07' or len(buf) >= 50:
                sys.stderr.write(f"[diag5] stdin got: {buf!r}\n")
                buf = ""
        except Exception as e:
            sys.stderr.write(f"[diag5] stdin error: {e}\n")
            break
    if buf:
        sys.stderr.write(f"[diag5] stdin remaining: {buf!r}\n")

html = """
<div id="out" style="color:#0f0;font:16px monospace;padding:10px">loading...</div>
<script>
    var out = document.getElementById('out');
    var n = 0;
    function ping() {
        n++;
        out.textContent = 'ping #' + n + ' sent at ' + new Date().toLocaleTimeString();
        termpaper.send('ping', { n: n });
    }
    termpaper.send('ready', {});
    out.textContent = 'ready sent, pinging every 2s...';
    setInterval(ping, 2000);
</script>
"""

tp = Termpaper()
tp.set_content(html, rows=5)

sys.stderr.write("[diag5] set_content done, starting stdin sniffer in 1s...\n")
time.sleep(1)

sniffer = threading.Thread(target=stdin_sniffer, daemon=True)
sniffer.start()

sys.stderr.write("[diag5] sniffer running. Wait 10s for ping data...\n")
try:
    time.sleep(10)
except KeyboardInterrupt:
    pass
sys.stderr.write("[diag5] done\n")
tp.close()
