#!/usr/bin/env python3
"""Tinted: an icon whose alpha is painted in each cell's foreground colour (RFC 8.4: tn).

tint=True implies no_fg. The page draws its icon into termpaper.canvas where it can. Termpaper does not
draw the tint yet (RFC appendix B.1): it shows the plain page, with the glyphs under it hidden."""
from termpaper import Termpaper

PAGE = """
<style>html, body { margin: 0; height: 100%; } svg { width: 100%; height: 100%; }</style>
<svg viewBox="0 0 100 40" preserveAspectRatio="xMidYMid meet"><circle cx="20" cy="20" r="16"/><rect x="45" y="6" width="50" height="28" rx="6"/></svg>
"""


def main() -> None:
    tp = Termpaper()
    print("\x1b[31m" + "#" * 40 + "\x1b[0m")
    tp.content(0, PAGE, cb=2, cr=39, tint=True, reserve=False)
    for colour in (32, 33, 36):
        print(f"\x1b[{colour}m" + "#" * 40 + "\x1b[0m")
    tp.close()


if __name__ == "__main__":
    main()
