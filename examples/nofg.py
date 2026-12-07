#!/usr/bin/env python3
"""No foreground: a frosted panel that hides the text under it (RFC 8.4: nf).

The page lies under the text (the default) with no_fg=True: the glyphs in its rectangle are not drawn, so
the panel shows instead of the text the program printed there. Copying still yields that text (RFC 10)."""
from termpaper import Termpaper

PAGE = """
<style>html, body { margin: 0; height: 100%; } body { display: grid; place-items: center;
  background: rgba(220, 230, 255, 0.35); color: #fff; font: 15px system-ui, sans-serif; }</style>
<div>hidden behind frosted glass</div>
"""


def main() -> None:
    tp = Termpaper()
    tp.content(0, PAGE, cb=3, cl=4, cr=40, no_fg=True)
    for n in range(4):
        print("    secret text that the panel hides " + str(n))
    tp.close()


if __name__ == "__main__":
    main()
