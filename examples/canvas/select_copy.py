#!/usr/bin/env python3
"""Bound cells whose text is hidden (nf): selection and copy must still use the text."""
from _common import page, start, write

LINES = ["The quick brown fox jumps over the lazy dog.",
         "Pack my box with five dozen liquor jugs 0123.",
         "Sphinx of black quartz, judge my vow: 987654."]
COLS = max(len(s) for s in LINES)

PAGE = page("""
  const grad = g.createLinearGradient(0, 0, 880, 0);
  grad.addColorStop(0, '#f6d365'); grad.addColorStop(1, '#fda085');
  g.fillStyle = grad; g.fillRect(0, 0, 880, 120);
  g.fillStyle = 'rgba(20,20,80,0.5)';
  for (let x = 0; x < 880; x += 40) g.fillRect(x, 0, 20, 120);
  g.fillStyle = '#000'; g.font = 'bold 60px sans-serif'; g.fillText('IMAGE, NOT TEXT', 120, 80);
  termpaper.invalidate();
""")

tp = start()
print("EXPECT: three bands of image with no visible letters. Select across them with the mouse: the highlight must show over the image.")
print("Copy and paste into an editor: it must equal the expected text printed below the image.")
tp.canvas(1, PAGE, 880, 120)
tp.texture(1, 1, rows=len(LINES), cols=COLS, scale="stretch", no_fg=True)
with tp.drawing(1):
    write("\n".join(LINES) + "\n")
print("EXPECTED COPY:")
print("\n".join(LINES))
