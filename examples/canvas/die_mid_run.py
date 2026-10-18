#!/usr/bin/env python3
"""Simulates a program killed mid-draw-run: the run is never ended."""
import os
import time

from _common import DRY_RUN, page, start, write

PAGE = page("""
  let n = 0;
  const draw = () => {
    n++;
    g.fillStyle = 'hsl(' + (n * 2) % 360 + ',60%,35%)'; g.fillRect(0, 0, 320, 80);
    g.fillStyle = '#fff'; g.fillRect((n * 5) % 320, 30, 24, 24);
    g.font = '20px monospace'; g.fillText('frame ' + n, 8, 24);
    requestAnimationFrame(draw);
  };
  draw();
""")

tp = start()
print("EXPECT: lines below show the animating texture. After Ctrl+C the next shell prompt is plain text in cmd and PowerShell")
print("(a prompt mark ends the run); in Git Bash it may stay textured unless prompt marks are configured (docs/termpaper-usage.md).")
tp.canvas(1, PAGE, 320, 80)
tp.texture(1, 1, rows=4, cols=40, edges="t")
tp.on_rebuild(lambda: tp.pen(1))  # never ended; a rebuild opens it again in the new scope
n = 0
try:
    while not (DRY_RUN and n >= 3):
        n += 1
        write(f"line {n:<4} (draw run still open)\n")
        time.sleep(0.5)
except KeyboardInterrupt:
    pass
if DRY_RUN:
    import sys
    sys.stdout.flush()
os._exit(130)  # no pen_end, no sc;x: like a killed program
