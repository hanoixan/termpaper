#!/usr/bin/env python3
"""calc: a scientific calculator on a page, which sends each answer to the program (examples/README.md). The
Python twin of examples/c/calc.c (examples/c/parity.py).

The page (calc.html) is line feed content (RFC 8) with first focus (7.4): its buttons work on the first click,
and it claims the calculator's keys (digits, + - * / ^ ( ) . Enter Backspace Delete) without a click. It works
out each expression itself, with a recursive descent parser (no eval), and sends result {expression, answer}
as an x message (7.2); the program prints `expression = answer`. Keys it leaves go to the program: q quits, as
do Ctrl+C and the terminal ending the item (closed, 7.3). Outside Termpaper, or with consent denied, the
program is the calculator: type an expression and Enter, and it prints the answer."""
from __future__ import annotations

import math
import sys

from _shared import Inbox, connect, fail, page, page_text, parse_rows, setup_output, wants_help, write

PROGRAM = "calc"
USAGE = (
    "usage: calc [--rows N]\n"
    "\n"
    "Shows a scientific calculator, N rows tall (10 by default, 1 to 1000), and\n"
    "prints each answer worked out on it. q quits. Without Termpaper, type an\n"
    "expression and Enter: + - * / ^ ( ), sin cos tan log ln sqrt, pi and e.\n"
)
QUIT = ("q", "\x03")
LINE_MOST = 100  # characters in an expression typed without Termpaper
FUNCTIONS = (("sin(", math.sin), ("cos(", math.cos), ("tan(", math.tan), ("log(", math.log10), ("ln(", math.log),
             ("sqrt(", math.sqrt))
NAME_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789."


class Bad(Exception):
    """An expression that has no answer."""


def finite(x: float) -> float:
    if not math.isfinite(x):
        raise Bad
    return x


class Parser:
    """The page's grammar, in ASCII (as calc.c's parser): expr = term (+|- term)*; term = power (*|/ power)*;
    power = unary (^ power)?; unary = - unary | call; call = name( expr [)] | atom; atom = ( expr [) ] | pi |
    e | number. Spaces are skipped. Every result must be finite."""

    def __init__(self, text: str) -> None:
        self.s, self.p = text, 0

    def peek(self) -> str:
        while self.s[self.p:self.p + 1] == " ":
            self.p += 1
        return self.s[self.p:self.p + 1]

    def whole(self) -> float:
        x = self.expr()
        if self.peek():
            raise Bad
        return x

    def expr(self) -> float:
        x = self.term()
        while (op := self.peek()) in ("+", "-") and op:
            self.p += 1
            y = self.term()
            x = finite(x + y if op == "+" else x - y)
        return x

    def term(self) -> float:
        x = self.power()
        while (op := self.peek()) in ("*", "/") and op:
            self.p += 1
            y = self.power()
            if op == "/" and y == 0:
                raise Bad
            x = finite(x * y if op == "*" else x / y)
        return x

    def power(self) -> float:
        x = self.unary()
        if self.peek() == "^":
            self.p += 1
            x = finite(math.pow(x, self.power()))
        return x

    def unary(self) -> float:
        if self.peek() == "-":
            self.p += 1
            return -self.unary()
        return self.call()

    def close(self) -> None:
        if self.peek() == ")":
            self.p += 1

    def call(self) -> float:
        self.peek()
        for name, function in FUNCTIONS:
            if self.s.startswith(name, self.p):
                self.p += len(name)
                x = self.expr()
                self.close()
                return finite(function(x))
        return self.atom()

    def atom(self) -> float:
        c = self.peek()
        if c == "(":
            self.p += 1
            x = self.expr()
            self.close()
            return x
        if self.s.startswith("pi", self.p):
            self.p += 2
            return math.pi
        after = self.s[self.p + 1:self.p + 2]
        if c == "e" and (after == "" or after not in NAME_CHARS):
            self.p += 1
            return math.e
        start = self.p
        while self.s[self.p:self.p + 1] and self.s[self.p] in "0123456789.":
            self.p += 1
        span = self.s[start:self.p]
        if not span or span.count(".") > 1 or span == ".":
            raise Bad
        return finite(float(span))


def answer(text: str) -> str:
    """The answer to an expression, to 12 significant digits (as the page shows it), or Error."""
    try:
        x = Parser(text).whole()
    except (Bad, ValueError, OverflowError, ZeroDivisionError):
        return "Error"
    return f"{x if x != 0 else 0.0:.12g}"  # -0 as 0


def run(tp, inbox: Inbox, shown: bool) -> None:
    """Print each answer until q (on an empty line, without Termpaper), Ctrl+C or the item's end."""
    line = ""
    if not shown:
        write("Type an expression and Enter; q quits.\r\n> ")
    while True:
        try:
            kind, value = inbox.wait(("key", "result", "closed"))
        except KeyboardInterrupt:
            break
        if kind == "closed":
            break
        if kind == "result":
            write(f"  {page_text(value, 'expression')} = {page_text(value, 'answer')}\r\n")
        elif value == "\x03" or (value == "q" and (shown or not line)):
            break
        elif shown:
            continue
        elif value in ("\r", "\n"):
            write("\r\n" + (f"  {line} = {answer(line)}\r\n" if line else "") + "> ")
            line = ""
        elif value in ("\x7f", "\x08"):
            if line:
                line = line[:-1]
                write("\b \b")
        elif len(value) == 1 and " " <= value <= "~" and len(line) < LINE_MOST:
            line += value
            write(value)
    if not shown:
        write("\r\n")


def main(argv: list[str]) -> int:
    setup_output()
    args = argv[1:]
    if wants_help(args):
        write(USAGE)
        return 0
    rows = 10
    if args:
        if args[0] != "--rows":
            return fail(PROGRAM, f"unknown argument {args[0]}")
        if len(args) == 1:
            return fail(PROGRAM, "--rows needs a value")
        rows = parse_rows(args[1])
        if rows is None:
            return fail(PROGRAM, "--rows must be 1 to 1000")
        if len(args) > 2:
            return fail(PROGRAM, f"unknown argument {args[2]}")
    tp, meta = connect(True)
    try:
        inbox = Inbox()
        shown = meta is not None
        if shown:
            tp.on("result", inbox.event("result"), item=0)
            tp.on("closed", inbox.event("closed"), item=0)
            tp.content(0, page("calc"), cb=rows - 1)
        tp.on_input(inbox.key)
        run(tp, inbox, shown)
        return 0
    finally:
        tp.close()


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:  # Ctrl+C before the calculator (the consent wait): the client gives the terminal back
        sys.exit(0)
