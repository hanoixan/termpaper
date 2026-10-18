#!/usr/bin/env python3
"""RFC A.4: a custom outlined font from a 16x16 glyph grid, tinted by the cell colour."""
from _common import page, start

# 256 glyphs of 18 x 36 pixels: glyph k (code point k) is at column k % 16, row k // 16.
PAGE = page("""
  g.lineWidth = 2.5; g.lineJoin = 'round'; g.strokeStyle = '#fff';
  g.font = 'bold 30px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let k = 33; k < 127; k++) {
    const x = (k % 16) * 18 + 9, y = Math.floor(k / 16) * 36 + 18;
    g.save(); g.translate(x, y); g.scale(0.62, 1.15); g.strokeText(String.fromCharCode(k), 0, 0); g.restore();
  }
  termpaper.invalidate();
""")

tp = start()
print("EXPECT: the 'Custom' line is in a hollow outline font; 'world' is red, the rest in the normal text colour.")
print("Plain:  Hello, world")
tp.canvas(5, PAGE, 288, 576)
tp.texture(100, 5, grid=(16, 16), scale="stretch", tint=True)
print("Custom: ", end="")
tp.glyphs(100, 0, 256)
print("Hello, \x1b[31mworld\x1b[39m")
tp.pen_end()
print("(end of check)")
