#!/usr/bin/env python3
"""Input to an interactive texture (RFC 9.11): draw with the mouse, type, Shift-drag to select."""
from _common import page, start, wait, write

ROWS, COLS = 10, 60

PAGE = page("""
  g.fillStyle = '#101820'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#89b4fa'; g.font = '18px sans-serif';
  g.fillText('Draw here. Click, then type. Escape gives the keyboard back.', 12, 26);
  termpaper.invalidate();
  let down = false, last = null, typed = '';
  const line = (e) => {
    g.strokeStyle = '#f9e2af'; g.lineWidth = 3; g.lineCap = 'round';
    g.beginPath(); g.moveTo(last[0], last[1]); g.lineTo(e.offsetX, e.offsetY); g.stroke();
    last = [e.offsetX, e.offsetY];
    termpaper.invalidate();
  };
  addEventListener('pointerdown', (e) => { down = true; last = [e.offsetX, e.offsetY]; line(e); });
  addEventListener('pointermove', (e) => { if (down) line(e); });
  addEventListener('pointerup', () => { down = false; });
  addEventListener('wheel', (e) => {
    g.fillStyle = e.deltaY < 0 ? '#a6e3a1' : '#f38ba8';
    g.fillRect(c.width - 30, 40, 20, 20);
    termpaper.invalidate();
  });
  addEventListener('keydown', (e) => {
    if (e.key.length !== 1) return;
    typed = (typed + e.key).slice(-50);
    g.fillStyle = '#101820'; g.fillRect(0, c.height - 40, c.width, 40);
    g.fillStyle = '#cdd6f4'; g.fillText('Typed: ' + typed, 12, c.height - 14);
    termpaper.invalidate();
  });
""")

tp = start()
print("EXPECT: a dark area with a line of blue instructions. Drag in it: a yellow line follows the mouse.")
print("Click it, then type (with an IME too, if you have one): the letters appear at its bottom, and a thin outline shows the page has the keyboard.")
print("Escape gives the keyboard back to the shell. Shift-drag over the area selects the dots under it (text), not the picture.")
print("Wheel over it: a green (up) or red (down) square at its right.")
print("Then run a program with mouse reporting in this pane (vim, :set mouse=a) over the area: presses on it still go to the page.")
tp.canvas(1, PAGE, 640, 240)
tp.texture(1, 1, rows=ROWS, cols=COLS, scale="stretch", interactive=True, no_fg=True)
with tp.drawing(1):
    write("\n".join("." * COLS for _ in range(ROWS)) + "\n")
wait(tp)
