#!/usr/bin/env python3
"""edit: a text editor on a page; the program owns the file (examples/README.md). The Python twin of
examples/c/edit.c (examples/c/parity.py).

The program reads the file and, once the page has loaded (@loaded, 7.2), sends it the text (load). The page
(edit.html) is line feed content (RFC 8) with modal focus (7.4): a click gives it the keyboard and Escape
gives it back. It edits the text in a text area and tells the program when it first has unsaved changes
(dirty). Ctrl+S sends the whole text (save); the program writes it, with the file's own line ends, and
answers saved {ok, message}, which it also prints. Ctrl+Q (or q typed at the terminal) asks to quit; with
unsaved changes the first asks again. Ctrl+C and the terminal ending the item (closed, 7.3) end it at once.
Outside Termpaper, or with consent denied, it prints the file with line numbers."""
from __future__ import annotations

import sys

from _shared import Inbox, basename, connect, fail, page, parse_rows, printable, setup_output, string, wants_help, write

PROGRAM = "edit"
USAGE = (
    "usage: edit [--rows N] FILE\n"
    "\n"
    "Edits FILE on a page N rows tall (20 by default, 1 to 1000); a FILE that does\n"
    "not exist yet is made on the first save. Click the page to type; Ctrl+S saves,\n"
    "Ctrl+Q quits, Escape gives the keyboard back (q then quits). Without Termpaper\n"
    "it prints FILE with line numbers.\n"
)
MOST = 1 << 20  # the largest file it opens or saves, in bytes (an x message holds 10 MiB, RFC 3.5)
AGAIN = "Unsaved changes: quit again to lose them, or Ctrl+S to save."


def lines_of(text: str) -> int:
    return text.count("\n") + (1 if text and not text.endswith("\n") else 0)


def counted(n: int) -> str:
    return f"{n} line" + ("" if n == 1 else "s")


def read(path: str) -> tuple[str | None, bool, str | None]:
    """(text with LF line ends, crlf, error): text None for a file that does not exist yet; crlf when the
    file has any CR LF. error is the message for a file it cannot open."""
    name = printable(path)
    try:
        with open(path, "rb") as f:
            data = f.read()
    except FileNotFoundError:
        return None, False, None
    except OSError:
        return None, False, f"cannot read {name}"
    if len(data) > MOST:
        return None, False, f"{name} is larger than 1 MiB"
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return None, False, f"{name} is not UTF-8 text"
    if "\x00" in text:
        return None, False, f"{name} is not UTF-8 text"
    return text.replace("\r\n", "\n"), "\r\n" in text, None


def save(path: str, name: str, text: str | None, crlf: bool) -> tuple[bool, str]:
    """Write the page's text to the file, with CR LF line ends if the file had them: (ok, message)."""
    if text is None:
        return False, "Not saved: the page sent no text."
    if any(ch == "\x00" or 0xD800 <= ord(ch) <= 0xDFFF for ch in text):
        return False, "Not saved: the text holds a NUL or a lone surrogate."
    text = text.replace("\r\n", "\n")
    data = (text.replace("\n", "\r\n") if crlf else text).encode("utf-8")
    if len(data) > MOST:
        return False, f"Not saved: {name} would be larger than 1 MiB."
    try:
        with open(path, "wb") as f:
            f.write(data)
    except OSError:
        return False, f"Could not save {name}."
    return True, f"Saved {name}: {counted(lines_of(text))}."


def show(name: str, text: str | None) -> None:
    """The fallback: the file with line numbers, tabs as four spaces."""
    if text is None:
        write(f"{name}: a new file. Editing it needs Termpaper.\r\n")
        return
    for n, line in enumerate(text.split("\n")[:lines_of(text)], 1):
        write(f"{n:4}  {printable(line.replace(chr(9), '    '))}\r\n")
    write(f"{name}: {counted(lines_of(text))}. Editing it needs Termpaper.\r\n")


def run(tp, inbox: Inbox, path: str, name: str, text: str | None, crlf: bool) -> None:
    """Load the page, save what it sends, until a quit, Ctrl+C or the item's end."""
    dirty = warned = False
    while True:
        try:
            kind, value = inbox.wait(("key", "loaded", "dirty", "save", "quit", "closed"))
        except KeyboardInterrupt:
            break
        if kind == "closed" or (kind == "key" and value == "\x03"):
            break
        if kind == "loaded":  # after a rebuild too: the page starts again from what is saved
            dirty = warned = False
            tp.send(0, "load", {"name": name, "text": text or "", "new": text is None})
        elif kind == "dirty":
            dirty, warned = True, False
        elif kind == "save":
            ok, message = save(path, name, string(value, "text"), crlf)
            if ok:
                text = string(value, "text").replace("\r\n", "\n")
                dirty = warned = False
            write(message + "\r\n")
            tp.send(0, "saved", {"ok": ok, "message": message})
        elif kind == "quit" or (kind == "key" and value == "q"):
            if not dirty or warned:
                break
            warned = True
            write(AGAIN + "\r\n")
            tp.send(0, "status", {"message": AGAIN})
    write(f"Closed {name}" + ("; its unsaved changes are lost.\r\n" if dirty else ".\r\n"))


def main(argv: list[str]) -> int:
    setup_output()
    args = argv[1:]
    if wants_help(args):
        write(USAGE)
        return 0
    rows, path = 20, None
    while args:
        arg = args.pop(0)
        if arg == "--rows":
            if not args:
                return fail(PROGRAM, "--rows needs a value")
            rows = parse_rows(args.pop(0))
            if rows is None:
                return fail(PROGRAM, "--rows must be 1 to 1000")
        elif arg.startswith("-") or path is not None:
            return fail(PROGRAM, f"unknown argument {arg}")
        else:
            path = arg
    if path is None:
        return fail(PROGRAM, "no file given")
    text, crlf, error = read(path)
    if error:
        return fail(PROGRAM, error)
    name = printable(basename(path))
    tp, meta = connect(True)
    try:
        if meta is None:
            show(name, text)
            return 0
        inbox = Inbox()
        for event in ("@loaded", "dirty", "save", "quit", "closed"):
            tp.on(event, inbox.event(event.lstrip("@")), item=0)
        tp.content(0, page("edit"), cb=rows - 1, focus="modal")
        tp.on_input(inbox.key)
        run(tp, inbox, path, name, text, crlf)
        return 0
    finally:
        tp.close()


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:  # Ctrl+C before the editor (the consent wait): the client gives the terminal back
        sys.exit(0)
