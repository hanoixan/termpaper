"""Scripted runs of each example, made in Python and in C and compared (spec 7.2) by examples/c/parity.py
and test_examples_parity.py. In args, {png} and {webm} are the files pipe_terminal.make_media makes. Steps
are as pipe_terminal.run takes them. Tasks 6, 8, 10 and 12 add each example's runs."""
import os

SCENARIOS: dict[str, dict] = {}

VIEWER_SIZE = [("until", "bl;k=1;v=2"), ("event", 2, "size", {"width": 320, "height": 160})]
VIEWER_DRAWN = ("event", 1, "drawn", {})
VIEWER_CANVAS = [*VIEWER_SIZE, ("until", "dr;k=1;t=1"), VIEWER_DRAWN]
SCENARIOS.update({
    "viewer-help": {"program": "viewer", "args": ["--help"], "steps": []},
    "viewer-text": {"program": "viewer", "args": ["--mode", "text", "{png}"], "steps": []},
    "viewer-text-rows": {"program": "viewer", "args": ["--mode", "text", "--rows", "7", "{png}"], "steps": []},
    "viewer-canvas": {"program": "viewer", "args": ["{png}"], "steps": VIEWER_CANVAS},
    "viewer-canvas-wide": {"program": "viewer", "args": ["{png}"], "meta": "r=24;c=500;cw=8.4;ch=17;dpr=1.25",
                           "steps": VIEWER_CANVAS},
    "viewer-mask": {"program": "viewer", "args": ["--mode", "mask", "--rows", "9", "{png}"],
                    "steps": [*VIEWER_SIZE, ("until", "d;k=1\x07"), VIEWER_DRAWN]},
    "viewer-decode-error": {"program": "viewer", "args": ["{png}"],
                            "steps": [VIEWER_SIZE[0], ("event", 2, "error", {"message": "bad data"})]},
    "viewer-denied": {"program": "viewer", "args": ["{png}"], "consent": "n", "steps": []},
    "viewer-text-denied": {"program": "viewer", "args": ["--mode", "text", "{png}"], "consent": "n", "steps": []},
    "viewer-bad-mode": {"program": "viewer", "args": ["--mode", "film", "{png}"], "steps": []},
    "viewer-missing": {"program": "viewer", "args": ["missing.png"], "steps": []},
    "viewer-not-a-picture": {"program": "viewer", "args": ["notes.txt"], "steps": []},
    # What comes from outside prints safely, and the same in both: a name beyond ASCII as it is, controls
    # as "?", in file errors and usage errors alike; a page's message with JSON escapes undone first.
    "viewer-strange-name": {"program": "viewer", "args": ["café\x1b[31m\x07\x7f\u0085.png"], "steps": []},
    "viewer-strange-option": {"program": "viewer", "args": ["--z\x1b[2J\u009b", "{png}"], "steps": []},
    "viewer-strange-message": {"program": "viewer", "args": ["{png}"], "steps": [
        VIEWER_SIZE[0], ("event", 2, "error", {"message": "bad\x1b]0;owned\x07 café \u009b\b\f\r\n\t\\/\"\U0001F600"})]},
    # A page's message is cut at 200 characters (MESSAGE_MOST), however it was escaped, in both.
    "viewer-long-message": {"program": "viewer", "args": ["{png}"], "steps": [
        VIEWER_SIZE[0], ("event", 2, "error", {"message": "a" * 190 + "é😀" * 30})]},
    "viewer-longer-message": {"program": "viewer", "args": ["{png}"], "steps": [
        VIEWER_SIZE[0], ("event", 2, "error", {"message": "😀" * 400})]},
    "viewer-huge-size": {"program": "viewer", "args": ["{png}"],
                         "steps": [VIEWER_SIZE[0], ("event", 2, "size", {"width": 100000.5, "height": float("inf")})]},
    "viewer-huge-width": {"program": "viewer", "args": ["{png}"],
                          "steps": [VIEWER_SIZE[0], ("event", 2, "size", {"width": 1e12, "height": 160})]},
    # A terminal that gives no usable cell size: the defaults, not a crash.
    "viewer-no-cell-size": {"program": "viewer", "args": ["{png}"], "meta": "r=24;c=80", "steps": VIEWER_CANVAS},
    "viewer-zero-cell-size": {"program": "viewer", "args": ["{png}"], "meta": "r=24;c=80;cw=0;ch=-17;dpr=0",
                              "steps": VIEWER_CANVAS},
    "viewer-text-zero-cell-size": {"program": "viewer", "args": ["--mode", "text", "{png}"],
                                   "meta": "r=24;c=80;cw=0;ch=0;dpr=0", "steps": []},
})
if os.name != "nt":
    # Bytes that are not UTF-8 (Python reads them as U+DC80..U+DCFF): each prints as one "?".
    SCENARIOS["viewer-not-utf8-name"] = {"program": "viewer", "args": ["a\udcff\udce2\udc82b\udcc2\udc85.png"],
                                         "steps": []}
    # Ctrl+C while it waits for consent, or for the terminal's sizes: it ends, with no fallback line.
    VIEWER_INTERRUPT = ("signal", "SIGINT")
    SCENARIOS.update({
        "viewer-interrupt-consent": {"program": "viewer", "args": ["{png}"], "consent": "p",
                                     "steps": [("until", "Waiting for you"), VIEWER_INTERRUPT]},
        "viewer-interrupt-metadata": {"program": "viewer", "args": ["{png}"], "silent": ["mq"],
                                      "steps": [("until", "mq;h=q1"), VIEWER_INTERRUPT]},
        "viewer-text-interrupt-metadata": {"program": "viewer", "args": ["--mode", "text", "{png}"], "silent": ["mq"],
                                           "steps": [("until", "mq;h=q1"), VIEWER_INTERRUPT]},
    })
