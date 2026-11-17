#!/usr/bin/env python3
"""Input to an interactive texture (RFC 9.11): draw with the mouse, type, Shift-drag to select.

With --mouse the script also turns on mouse reporting, so presses outside the picture reach it."""
import re
import sys

from _common import DRY_RUN, draw_in_place, page, start, wait, write

ROWS, COLS = 10, 60

PAGE = page("""
  g.fillStyle = '#101820'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#89b4fa'; g.font = '18px sans-serif';
  g.fillText('Draw here, and type: no click needed. Ctrl+C ends it.', 12, 26);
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
  // First focus (RFC 7.4): the page is offered the pointer, the wheel and the keys, no click needed. It
  // claims every pointer event and wheel turn (its listeners above then hear them), and printable keys;
  // other keys (Ctrl+C among them) go to the program as typed.
  termpaper.onPointer(() => true);
  termpaper.onWheel(() => true);
  termpaper.onKey((k) => {
    if (k.key.length !== 1 || k.ctrl || k.alt || k.meta) return false;
    typed = (typed + k.key).slice(-50);
    g.fillStyle = '#101820'; g.fillRect(0, c.height - 40, c.width, 40);
    g.fillStyle = '#cdd6f4'; g.fillText('Typed: ' + typed, 12, c.height - 14);
    termpaper.invalidate();
    return true;
  });
""")

tp = start()
print("EXPECT: a dark area with a line of blue instructions. Drag in it: a yellow line follows the mouse.")
print("Type, with no click: the letters appear at its bottom, and a faint dotted outline shows the page is offered the keys.")
print("Ctrl+C ends the script (the page leaves it). Shift-drag over the area selects the dots under it (text), not the picture.")
print("Wheel over it: a green (up) or red (down) square at its right.")
print("With --mouse, mouse reporting is on: presses on the picture still draw (they go to the page, no report printed),")
print("while presses on the plain cells around it print 'program got mouse press at row,col' (they go to this program). Shift-drag still selects.")
MOUSE_ON, MOUSE_OFF = "\x1b[?1000h\x1b[?1006h", "\x1b[?1000l\x1b[?1006l"
SGR_PRESS = re.compile(r"\x1b\[<(\d+);(\d+);(\d+)M")
mouse = "--mouse" in sys.argv[1:]

tp.canvas(1, PAGE, 640, 240)
tp.texture(1, 1, rows=ROWS, cols=COLS, scale="stretch", interactive=True, no_fg=True)


def draw() -> None:
    with tp.drawing(1):
        write("\n".join("." * COLS for _ in range(ROWS)) + "\n")


draw_in_place(tp, draw, rows=ROWS, lines_under=0)  # bound again in place after a rebuild
if mouse and not DRY_RUN:
    pending = ""

    def report(ch: str) -> None:
        """Read the SGR mouse reports the terminal sends for presses it keeps for this program."""
        global pending
        pending = (pending + ch)[-32:]
        found = SGR_PRESS.search(pending)
        if found:
            pending = ""
            print(f"program got mouse press at {found.group(3)},{found.group(2)}", flush=True)

    tp.on_input(report)
if mouse:
    tp.terminal_modes(MOUSE_ON, MOUSE_OFF)  # off at exit and while stopped (Ctrl+Z), on again at fg
wait(tp)
