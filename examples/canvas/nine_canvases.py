#!/usr/bin/env python3
"""Nine live canvases against the limit of 8: the oldest (canvas 1) should freeze on its last frame."""
import time

from _common import draw_in_place, page, start, wait

FIRST_FRAME_S = 0.5  # time for a new canvas's page to load and draw
COLOURS = ["#e74c3c", "#e67e22", "#f1c40f", "#2ecc71", "#1abc9c", "#3498db", "#9b59b6", "#e84393", "#95a5a6"]


def page_for(number: int, colour: str) -> str:
    return page(f"""
  let n = 0;
  const draw = () => {{
    n++;
    g.fillStyle = '{colour}'; g.fillRect(0, 0, 360, 80);
    g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect((n * 4) % 400 - 40, 0, 40, 80);
    g.fillStyle = '#fff'; g.font = 'bold 60px sans-serif'; g.fillText('{number}', 12, 62);
    g.font = '24px monospace'; g.fillText('frame ' + n, 120, 48);
    requestAnimationFrame(draw);
  }};
  draw();
""")


created: set[int] = set()


def draw_bars() -> None:
    """Make and draw each bar in turn. A rebuild replays the canvases and textures,
    so then only the rectangles are drawn again."""
    for i, colour in enumerate(COLOURS, start=1):
        first = i not in created
        if first:
            tp.canvas(i, page_for(i, colour), 360, 80)
            tp.texture(i, i, rows=2, cols=20)
        tp.draw_rect(i)
        if first:
            created.add(i)
            # Let it show a first frame before the next canvas is made: past a
            # program's 8 live pages one of its own freezes (the oldest, while all
            # are on screen), and one frozen before it has drawn has nothing to
            # show (RFC 3.8, 9.8).
            time.sleep(FIRST_FRAME_S)


tp = start()
print("EXPECT: nine numbered bars appear one by one. When bar 9 appears, bar 1 (the oldest, at the top)")
print("freezes showing its last frame (its frame counter stops); 2 to 9 keep animating.")
print("Enter is not read: a handshake scope drops keyboard input.")
draw_in_place(tp, draw_bars, rows=2 * len(COLOURS), lines_under=1)  # redrawn after a rebuild
print("Press Ctrl+C to finish (every canvas then freezes).")
wait(tp)
tp.close()
