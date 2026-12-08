"""The line-feed-placement check's program for tinted content and row collapse (RFC 8.4 `tn`; spec 3).

  tint      places a tinted page (tn, which implies nf) in 3 reserved rows, whose text changes every 250 ms by
            its document alone, so Termpaper takes a snapshot of it again and again; ends after `wait` seconds.
  collapse  prints "collapse-before", places an l=r page in 3 reserved rows, prints "collapse-after", and ends:
            the page goes at once and its rows are left blank, for the shell's next prompt mark to collapse
            where the pane's shell allows it (src/collapse.ts collapseAllowed).
It prints "probe-ready-<mode>" once placed, and "probe-done-<mode>" as it ends (its own, so a check never reads an
earlier run's).
"""
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "clients", "python", "src"))
from termpaper import Termpaper  # noqa: E402

FILL = '<style>html, body { margin: 0; height: 100%; overflow: hidden; }</style>'
TINTED = (FILL + '<div id="t" style="font:bold 28px system-ui;color:#000">tinted 0</div>'
          '<script>let n = 0; setInterval(() => { document.getElementById("t").textContent = "tinted " + (++n); }, 250);</script>')
PAGE = FILL + '<div style="font:13px system-ui;color:#fff;background:rgba(160,60,40,0.85);height:100%">collapsing rows</div>'

mode = sys.argv[1] if len(sys.argv) > 1 else "tint"
wait = float(sys.argv[2]) if len(sys.argv) > 2 else 8.0
tp = Termpaper()
if mode == "tint":
    tp.content(0, TINTED, cb=2, tint=True)
    time.sleep(1.0)
    print(f"probe-ready-{mode}", flush=True)
    time.sleep(wait)
else:
    print("collapse-before", flush=True)
    tp.content(0, PAGE, cb=2, lifetime="r")
    print("collapse-after", flush=True)
    time.sleep(1.0)
    print(f"probe-ready-{mode}", flush=True)
    time.sleep(wait)
tp.close()
print(f"probe-done-{mode}", flush=True)
