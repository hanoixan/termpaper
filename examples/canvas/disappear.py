#!/usr/bin/env python3
"""A transient progress page that disappears (RFC 8.5, 9.8): line feed content and a canvas, both l=r.
While it runs, Ctrl+Z makes both vanish and fg brings them back below the new prompt. When it
finishes (or on Ctrl+C) both vanish, and at the next prompt their blank rows are deleted."""
import time

from _common import draw_in_place, page, start, write

SECONDS = 20

CONTENT = """<div style="font: 14px sans-serif; color: #cdd6f4; padding: 4px 8px">
  <div id="label">Working… 0%</div>
  <div style="height: 10px; background: #313244; border-radius: 5px; margin-top: 6px">
    <div id="bar" style="height: 10px; width: 0; background: #a6e3a1; border-radius: 5px"></div>
  </div>
</div>
<script>termpaper.on('progress', (p) => {
  document.getElementById('bar').style.width = p + '%';
  document.getElementById('label').textContent = 'Working… ' + p + '%';
});</script>"""

SPINNER = page("""let t = 0;
function frame() {
  g.clearRect(0, 0, c.width, c.height);
  g.strokeStyle = '#89b4fa';
  g.lineWidth = 6;
  g.beginPath();
  g.arc(32, 32, 22, t, t + 4);
  g.stroke();
  t += 0.15;
  requestAnimationFrame(frame);
}
frame();""")

tp = start()
print("EXPECT: a progress bar and a spinning arc. Both vanish when this ends (after 20 s, or Ctrl+C),")
print("and at the next prompt the rows they used are deleted, so the prompt moves up (WSL, SSH, macOS, Linux; the rows stay on PowerShell, cmd and Git Bash).")
print("The progress bar takes the keyboard when it appears: press Escape first to give it back to the terminal, then Ctrl+Z or Ctrl+C.")
print("Ctrl+Z: both vanish; fg: both come back below the new prompt.")
tp.content(0, CONTENT, cb=2, lifetime="r")
tp.canvas(1, SPINNER, 64, 64, lifetime="r")
tp.texture(1, 1, rows=3, cols=6)
draw_in_place(tp, lambda: tp.draw_rect(1), rows=3, lines_under=0)
try:
    for step in range(SECONDS * 4 + 1):
        tp.send(0, "progress", step * 100 // (SECONDS * 4))
        time.sleep(0.25)
except KeyboardInterrupt:
    pass
finally:
    tp.close()
write("done\n")
