"""The content-layers spike's program (src/app-test/scenes/content-layers.ts; the plan's Task 1).

Three items: a page under the text that draws its visible slice (termpaper.view) and a canvas sized to
innerHeight, as tall as the whole output (cb=end(0), no reserved rows); then 1500 lines printed, one a
millisecond, so the page grows to about 900 rows (15,000 CSS px and more; Termpaper keeps 10,000 lines of scrollback in memory, and content whose anchor leaves it goes) while the scene times frames; "spike-done" at the end.
"""
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "clients", "python", "src"))
from termpaper import Termpaper, end  # noqa: E402

PAGE = """<style>html, body { margin: 0; height: 100%; } #c { display: block; width: 100%; }</style>
<canvas id="c"></canvas>
<script>
  const c = document.getElementById('c');
  function draw() {
    c.height = innerHeight;  // as a page sized by its viewport would: past the canvas limits on a tall page
    const g = c.getContext('2d');
    window.spike = { height: innerHeight, canvasOk: !!g && c.height === innerHeight && c.width > 0 };
    if (g) { g.fillStyle = 'rgba(0,128,255,0.2)'; g.fillRect(0, 0, c.width, c.height); }
  }
  addEventListener('resize', draw);
  draw();
</script>"""

tp = Termpaper()
tp.content(0, PAGE, cb=end(0), reserve=False)
for n in range(900):
    print(f"spike line {n}")
    if n % 50 == 0:
        time.sleep(0.05)
print("spike-done", flush=True)
time.sleep(3)
tp.close()
