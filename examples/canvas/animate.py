#!/usr/bin/env python3
"""An animating canvas bound to a rectangle; Ctrl+C freezes it on the last frame."""
from _common import draw_in_place, page, start, wait

PAGE = page("""
  let n = 0;
  const draw = () => {
    n++;
    g.fillStyle = '#10131c'; g.fillRect(0, 0, 480, 240);
    for (let i = 0; i < 5; i++) {
      const a = n / 40 + i * 1.26;
      g.fillStyle = 'hsl(' + (i * 70 + n) % 360 + ',80%,60%)';
      g.beginPath(); g.arc(240 + Math.cos(a) * 160, 120 + Math.sin(a * 1.3) * 80, 24, 0, 7); g.fill();
    }
    g.fillStyle = '#fff'; g.fillRect(n * 3 % 480, 220, 40, 8);
    g.font = 'bold 32px monospace'; g.fillText('frame ' + n, 12, 40);
    requestAnimationFrame(draw);
  };
  draw();
""")

tp = start()
print("EXPECT: shapes move and a frame counter climbs. After Ctrl+C it freezes on its last frame and the prompt is plain text.")
tp.canvas(1, PAGE, 480, 240)
tp.texture(1, 1, rows=8, cols=40)
draw_in_place(tp, lambda: tp.draw_rect(1), rows=8, lines_under=1)  # redrawn after a rebuild
print("Running; press Ctrl+C.")
wait(tp)
tp.close()
print("Stopped: the picture above should be frozen, and this text and the prompt drawn normally.")
