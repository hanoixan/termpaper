#!/usr/bin/env python3
"""Masked: a page under a coloured status bar, with two masks (RFC 8.4).

Under the text, each cell's background is drawn over the content unless its colour matches the mask. With
m=d only default-background cells show the page: the blue bar hides it. With m='*' every background
colour is transparent over it: the bar's colour is gone where the page is, and its text stays."""
import sys

from termpaper import Termpaper

PAGE = """
<style>html, body { margin: 0; height: 100%; background: repeating-linear-gradient(45deg, #fa0 0 12px, #f60 12px 24px); }</style>
"""
BAR = "\x1b[44;97m" + " status: all good ".ljust(60) + "\x1b[0m"


def show(tp: Termpaper, i: int, mask: str) -> None:
    print(f"mask={mask}:")
    tp.content(i, PAGE, cb=2, mask=mask, reserve=False)
    print("plain text over the page")
    print(BAR)
    print("more plain text")


def main() -> None:
    tp = Termpaper()
    show(tp, 0, "d")
    show(tp, 1, "*")
    sys.stdout.flush()
    tp.close()


if __name__ == "__main__":
    main()
