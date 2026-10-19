#!/usr/bin/env python3
"""Sound (spec 4.4): a canvas page and line feed content, each playing a tone, stay silent until you click their icons."""
from _common import draw_in_place, start, wait, write

# Each page starts a Web Audio tone at load; the page runtime keeps it suspended until the user unlocks it.
CANVAS_PAGE = """<script>termpaper.canvas.then((c) => {
  const g = c.getContext('2d');
  g.fillStyle = '#313244';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#f9e2af';
  g.font = '20px sans-serif';
  g.fillText('Canvas page: 440 Hz tone', 16, 40);
  termpaper.invalidate();
  const ctx = new AudioContext();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = 440;
  gain.gain.value = 0.1;
  osc.connect(gain).connect(ctx.destination);
  osc.start();
});</script>"""

CONTENT = """<style>body { margin: 0; padding: 8px; background: #11111b; color: #cdd6f4; font: 14px sans-serif; }</style>
<p>Line feed content: 660 Hz tone (higher than the canvas page).</p>
<script>
  const ctx = new AudioContext();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = 660;
  gain.gain.value = 0.1;
  osc.connect(gain).connect(ctx.destination);
  osc.start();
</script>"""

CHECKS = [
    "New windows start muted, and a muted window shows no icons: first uncheck right-click > Mute Window Audio."
    " Then both pages are silent, and each shows a 🔊 icon at the right edge of its visible part (the canvas block, then the content band).",
    "Scroll the pane with the wheel: each icon follows the visible part of its page, and hides when the page leaves the view.",
    "Clicking an icon plays that page only, and you hear it (440 Hz for the canvas page, 660 Hz for the content); the other stays silent, with its icon.",
    "Checking right-click > Mute Window Audio again silences the window and hides the icons; unchecking it brings them back.",
    "A new window (Ctrl+Shift+N, or New Window) starts muted while Settings > Window Audio Starts Muted is on.",
    "With another window covering part of Termpaper (not the icon), clicking an icon still unlocks its page.",
]

tp = start()
print("EXPECT:")
for check in CHECKS:
    print("  - " + check)
tp.canvas(1, CANVAS_PAGE, 320, 180)
tp.texture(1, 1, rows=10, cols=36)
# redrawn after a rebuild, over the gap line and the content's 8 rows
draw_in_place(tp, lambda: tp.draw_rect(1), rows=10, lines_under=9)
write("\n")
tp.content(0, CONTENT, rows=8)
wait(tp)
