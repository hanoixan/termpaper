#!/usr/bin/env python3
"""termpaper.drawHTML (RFC 9.10): styled HTML drawn into a canvas as a static snapshot."""
import json

from _common import draw_in_place, start, wait

HTML = """<div style="font: 26px Georgia, serif; color: #f5e0dc; padding: 14px;">
  <b style="color: #f38ba8">drawHTML</b> renders <i>styled</i> text,
  <span style="background: #45475a; padding: 0 6px; border-radius: 6px;">boxes</span> and
  <u style="text-decoration-color: #a6e3a1">underlines</u>.
</div>"""

PAGE = """<script>termpaper.canvas.then(async (c) => {
  const g = c.getContext('2d');
  g.fillStyle = '#1e1e2e';
  g.fillRect(0, 0, c.width, c.height);
  await termpaper.drawHTML(%s, { width: c.width, height: c.height, css: 'b { letter-spacing: 2px; }' });
});</script>""" % json.dumps(HTML)

tp = start()
print("EXPECT: one sentence in a serif font: 'drawHTML' bold, pink and spaced out, 'styled' in italics,")
print("'boxes' on a gray rounded box, and 'underlines' underlined in green.")
tp.canvas(1, PAGE, 640, 120)
tp.texture(1, 1, rows=5, cols=64)
draw_in_place(tp, lambda: tp.draw_rect(1), rows=5, lines_under=0)  # redrawn after a rebuild
wait(tp)
