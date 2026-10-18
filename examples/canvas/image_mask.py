#!/usr/bin/env python3
"""RFC A.3: an image shown only where the cell background is blue (mask m=4)."""
from _common import page, start, write

PAGE = page("""
  const grad = g.createLinearGradient(0, 0, 640, 360);
  grad.addColorStop(0, '#1b3a8a'); grad.addColorStop(0.5, '#c0398a'); grad.addColorStop(1, '#f4a63a');
  g.fillStyle = grad; g.fillRect(0, 0, 640, 360);
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1;
  for (let x = 0; x <= 640; x += 40) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 360); g.stroke(); }
  for (let y = 0; y <= 360; y += 40) { g.beginPath(); g.moveTo(0, y); g.lineTo(640, y); g.stroke(); }
  for (let r = 150; r > 0; r -= 30) {
    g.fillStyle = (r / 30) % 2 ? '#ffffff' : '#d4202a';
    g.beginPath(); g.arc(320, 180, r, 0, 7); g.fill();
  }
  g.fillStyle = '#2ecc71'; g.fillRect(30, 30, 120, 80);
  g.fillStyle = '#f1c40f'; g.beginPath(); g.moveTo(560, 40); g.lineTo(620, 150); g.lineTo(500, 150); g.fill();
  g.fillStyle = '#000'; g.font = 'bold 56px sans-serif'; g.textAlign = 'center';
  g.fillText('TERMPAPER', 320, 200); g.font = '24px sans-serif'; g.fillText('640 x 360 canvas', 320, 340);
  termpaper.invalidate();
""")

ROWS, COLS = 10, 40
LABEL = "[ not blue ]"  # plain text in the middle of the picture, on row 4


def line(r: int) -> str:
    """One row: blue spaces (bound) inside an ellipse, plain text (unbound) elsewhere."""
    out, blue = "", False
    for c in range(COLS):
        inside = ((c - 19.5) / 19.5) ** 2 + ((r - 4.5) / 4.5) ** 2 <= 1
        in_label = r == 4 and 14 <= c < 14 + len(LABEL)
        want = inside and not in_label
        if want != blue:
            out += "\x1b[44m" if want else "\x1b[49m"
            blue = want
        out += " " if want else (LABEL[c - 14] if in_label else ".")
    return out + "\x1b[0m"


tp = start()
print("EXPECT: a coloured image (circles, shapes, TERMPAPER) visible only inside the blue ellipse; the dots and the label stay plain text.")
tp.canvas(1, PAGE, 640, 360)
# fill: keep the picture's shape and crop the overflow, so it covers every blue cell
# (the default, fit, letterboxes it and leaves the edge columns blue).
tp.texture(1, 1, rows=ROWS, cols=COLS, mask=4, scale="fill")
with tp.drawing(1):
    write("\n".join(line(r) for r in range(ROWS)) + "\n")
print("(end of check)")
