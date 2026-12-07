#!/usr/bin/env python3
"""Badge: a page as wide and tall as itself at a line's right end (RFC 8.2).

cb=None and cl=None leave the bottom and left sides free: the page's natural size fills them, measured by
the runtime as it lays out (or stated with termpaper.setSize). cr keeps its default, the pane's last column.
It reserves no rows and lies over the text, so it sits beside what the program prints on that line."""
from termpaper import Termpaper

PAGE = """
<style>body { margin: 0; } span { display: inline-block; padding: 1px 8px; border-radius: 9px;
  background: #2a7; color: #fff; font: bold 12px system-ui, sans-serif; white-space: nowrap; }</style>
<span>build passed</span>
"""


def main() -> None:
    tp = Termpaper()
    print("compiling 12 files ... done", end="")
    tp.content(0, PAGE, cb=None, cl=None, reserve=False, over=True)
    print()
    tp.close()


if __name__ == "__main__":
    main()
