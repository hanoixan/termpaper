"""The line-feed-placement check's program (harness/checks/line-feed-placement.json; RFC 8.2 to 8.5).

It places four content items, then prints, then waits for the check to read them, and ends:
  0  cb=2, under the text (the default): three reserved rows, freezes to a still at the end;
  1  a footer, ct=end(2) cb=end(0), no reserved rows, over the text, removed at the end (l=r);
  2  a badge, cb and cl free (its page's size), no reserved rows, over the text;
  3  a page stating 200 x 50 CSS px, fitted into cb=3 with a=fit j=lc, under the text, nf.
The first @placed event the terminal sends for item 1 is printed as "placed#<n> rows=<r> cols=<c> screen=<cols>".
It prints "probe-ready" once placed and printed, and ends at "probe-done" after `wait` seconds (argv[1], 8); with a
tag (argv[2]) "probe-done-<tag>", so a later run in the same pane is told from an earlier one.
An @placed event with other screen columns than the first prints "placed-resized from <a> to <b>".
"""
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "clients", "python", "src"))
from termpaper import Termpaper, end  # noqa: E402

# The pages fill their rectangles, with no margins of their own (a stated size is laid out exactly).
FILL = '<style>html, body {{ margin: 0; height: 100%; overflow: hidden; }}</style>'
PAGE = FILL + '<div style="font:13px system-ui;color:#fff;background:rgba(40,90,160,0.85);height:100%">{}</div>'
BADGE = '<span style="display:inline-block;padding:2px 8px;background:#2a7;color:#fff;font:12px system-ui">badge</span>'
FITTED = ('<style>body { margin: 0; overflow: hidden; }</style><div style="width:200px;height:50px;background:#f80;color:#fff;font:14px system-ui">fitted 200x50</div>'
          '<script>termpaper.setSize({ width: 200, height: 50 });</script>')

wait = float(sys.argv[1]) if len(sys.argv) > 1 else 8.0
tag = f"-{sys.argv[2]}" if len(sys.argv) > 2 else ""
tp = Termpaper()
count = [0]
first_cols = []


@tp.on("@placed", item=1)
def placed(data):
    # Printed only for the first and for a change of the screen: every line printed grows the footer's span,
    # which sends placed again (RFC B.3), so printing at each would print for ever.
    count[0] += 1
    rect, screen = data["rect"], data["screen"]
    if not first_cols:
        first_cols.append(screen["cols"])
        print(f"placed#{count[0]} rows={rect['rows']} cols={rect['cols']} screen={screen['cols']}", flush=True)
    elif screen["cols"] != first_cols[0] and len(first_cols) == 1:
        first_cols.append(screen["cols"])
        print(f"placed-resized from {first_cols[0]} to {screen['cols']}", flush=True)


tp.content(0, PAGE.format("reserved rows"), cb=2)
tp.content(1, PAGE.format("footer over the latest output"), ct=end(2), cb=end(0), reserve=False, over=True, lifetime="r")
for n in range(6):
    print(f"output line {n}", flush=True)
print("badge line ", end="", flush=True)
tp.content(2, BADGE, cb=None, cl=None, reserve=False, over=True)
print(flush=True)
tp.content(3, FITTED, cb=3, scale="fit", justify="lc", no_fg=True)
time.sleep(1.0)
print("probe-ready", flush=True)
time.sleep(wait)
tp.close()
print(f"probe-done{tag}", flush=True)
