#!/usr/bin/env python3
"""Long log: a page under a long output, as tall as all of it (RFC 8.2: cb=end(0)).

The page grows with every line printed, so it can be thousands of pixels tall. It draws only what is on
screen: termpaper.view says which slice of it is visible, and the 'view' event when that moves, as a
virtual list does. A canvas sized to the whole page would pass the browsers' canvas limits."""
from termpaper import Termpaper, end

PAGE = """
<style>html, body { margin: 0; } #slice { position: absolute; left: 0; right: 0; background: rgba(0, 160, 120, 0.15);
  border-left: 3px solid #0a8; }</style>
<div id="slice"></div>
<script>
  const slice = document.getElementById('slice');
  function place(v) {
    if (!v) { slice.style.display = 'none'; return; }
    Object.assign(slice.style, { display: 'block', top: v.y + 'px', height: v.height + 'px' });
  }
  termpaper.on('view', place);
  place(termpaper.view);
</script>
"""


def main() -> None:
    tp = Termpaper()
    tp.content(0, PAGE, cb=end(0), reserve=False)
    for n in range(400):
        print(f"{n:4} log line: the quick brown fox jumps over the lazy dog")
    tp.close()


if __name__ == "__main__":
    main()
