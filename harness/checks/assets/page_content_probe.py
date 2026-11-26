"""The page-content check's program (harness/checks/page-content.json; Settings' Allow Page Content).

One run: a content item, then 1.5 s on a second one and a canvas page, then done. Under Ask First the pane
asks at the first (its output held until answered) and shows the rest of the run as answered; under Always
it all shows; under Ignore none of it shows, and the pane's strip says so once for the run.
"""
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "clients", "python", "src"))
from termpaper import Termpaper  # noqa: E402

PAGE = '<div style="font:14px system-ui;color:#cde;background:#203040;height:100%">page content probe {}</div>'

tp = Termpaper()
tp.content(0, PAGE.format("first"), rows=2)
print("probe-sent first", flush=True)
time.sleep(1.5)
tp.content(1, PAGE.format("second"), rows=2)
tp.canvas(0, PAGE.format("canvas"), w=200, h=40)
print("probe-sent second", flush=True)
time.sleep(1.0)
print("probe-done", flush=True)
