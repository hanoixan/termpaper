#!/usr/bin/env python3
"""Fitted: a page of a stated size fitted into 6 reserved rows and aligned left (RFC 8.2: a, j).

The page says it is 320 x 120 CSS px (termpaper.setSize); the terminal scales it by `fit` into the
rectangle (rows 0 to 5, the pane's width) and places it by `j=lc`: left, vertically centered."""
from termpaper import Termpaper

PAGE = """
<style>body { margin: 0; width: 320px; height: 120px; display: grid; place-items: center;
  background: linear-gradient(135deg, #f80, #f0a); color: #fff; font: bold 28px system-ui, sans-serif; }</style>
320 &times; 120
<script>termpaper.setSize({ width: 320, height: 120 });</script>
"""


def main() -> None:
    tp = Termpaper()
    tp.content(0, PAGE, cb=5, scale="fit", justify="lc")
    tp.close()


if __name__ == "__main__":
    main()
