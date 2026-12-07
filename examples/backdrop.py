#!/usr/bin/env python3
"""Backdrop: a chart under the whole span of the program's output as it prints (RFC 8.2, 8.4).

cb=end(0) with reserve=False: the content runs from the line it started on to the last line printed, growing
as the program prints, under the text (the default). Cells with the default background show the chart; text
stays crisp over it. Made with accepts without buttons, so a press over it still selects text (RFC 8.4)."""
import math
import time

from termpaper import Input, Termpaper, end

PAGE = """
<style>html, body { margin: 0; height: 100%; overflow: hidden; } canvas { display: block; width: 100%; height: 100%; }</style>
<canvas id="c"></canvas>
<script>
  const c = document.getElementById('c');
  const points = [];
  function draw() {
    const w = c.width = c.clientWidth, h = c.height = c.clientHeight, g = c.getContext('2d');
    g.fillStyle = 'rgba(40, 80, 160, 0.25)';
    g.beginPath();
    g.moveTo(0, h);
    points.forEach((v, i) => g.lineTo(i / Math.max(1, points.length - 1) * w, h - v * h));
    g.lineTo(w, h);
    g.fill();
  }
  termpaper.on('point', (v) => { points.push(v); draw(); });
  new ResizeObserver(draw).observe(c);
</script>
"""


def main() -> None:
    tp = Termpaper()
    tp.content(0, PAGE, cb=end(0), reserve=False, accepts=Input.KEY | Input.MOVE | Input.WHEEL)
    for n in range(40):
        value = 0.5 + 0.4 * math.sin(n / 5)
        print(f"sample {n:2}: {value:.3f}")
        tp.send(0, "point", value)
        time.sleep(0.05)
    tp.close()


if __name__ == "__main__":
    main()
