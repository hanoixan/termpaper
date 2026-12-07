#!/usr/bin/env python3
"""Footer: a 3-row status bar over the program's latest output (RFC 8.2 to 8.4).

The bar is end-tied (ct=end(2), cb=end(0)): it covers the last three rows the program has printed and moves
down as it prints. It reserves no rows (reserve=False), lies over the text (over=True) and is removed when
the program ends (lifetime="r"). Its numbers change by x messages, never by a new content item."""
import time

from termpaper import Termpaper, end

PAGE = """
<style>
  html, body { margin: 0; height: 100%; }
  body { display: flex; align-items: center; gap: 2em; padding: 0 1em; box-sizing: border-box;
         background: rgba(20, 30, 60, 0.92); color: #cde; font: 13px system-ui, sans-serif; }
  b { color: #fff; }
</style>
<span>Lines <b id="lines">0</b></span><span>Elapsed <b id="time">0.0 s</b></span>
<script>
  termpaper.on('progress', (d) => {
    document.getElementById('lines').textContent = d.lines;
    document.getElementById('time').textContent = d.elapsed.toFixed(1) + ' s';
  });
</script>
"""


def main() -> None:
    tp = Termpaper()
    tp.content(0, PAGE, ct=end(2), cb=end(0), reserve=False, over=True, lifetime="r")
    start = time.monotonic()
    for n in range(1, 61):
        print(f"line {n}: building part {n % 7} of the thing")
        tp.send(0, "progress", {"lines": n, "elapsed": time.monotonic() - start})
        time.sleep(0.05)
    tp.close()


if __name__ == "__main__":
    main()
