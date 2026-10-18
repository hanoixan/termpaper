#!/usr/bin/env python3
"""One large static texture to look for seams between cells while zooming."""
from _common import page, start

W, H, ROWS, COLS = 768, 384, 16, 48  # 16 x 24 texture pixels per cell

PAGE = page(f"""
  const img = g.createImageData({W}, {H});
  for (let y = 0; y < {H}; y++) for (let x = 0; x < {W}; x++) {{
    const v = ((x >> 1) + (y >> 1)) & 1 ? 215 : 35;
    let r = v, gr = v, b = v;
    if ((x - y) % 64 === 0 || (x + y) % 96 === 0) {{ r = 255; gr = 40; b = 40; }}
    if (x % 16 === 0 || y % 24 === 0) {{ r = 40; gr = 255; b = 120; }}
    const i = (y * {W} + x) * 4;
    img.data[i] = r; img.data[i + 1] = gr; img.data[i + 2] = b; img.data[i + 3] = 255;
  }}
  g.putImageData(img, 0, 0);
  termpaper.invalidate();
""")

tp = start()
print("EXPECT: a fine checkerboard with red diagonals and a green grid. Hold Ctrl and scroll the wheel, and change the font size in Settings.")
print("LOOK FOR: gaps, dark or light lines, or doubled or uneven green grid lines between cells at any zoom.")
tp.canvas(1, PAGE, W, H)
tp.texture(1, 1, rows=ROWS, cols=COLS, scale="stretch")
tp.draw_rect(1)
print("(end of check)")
