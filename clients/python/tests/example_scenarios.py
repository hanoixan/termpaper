"""Scripted runs of each example, made in Python and in C and compared (spec 7.2) by examples/c/parity.py
and test_examples_parity.py. In args, {png}, {webm} and the other names in braces stand for the files
pipe_terminal.make_media makes (pipe_terminal.media_files). Steps are as pipe_terminal.run takes them."""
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
    "viewer-text-pending": {"program": "viewer", "args": ["--mode", "text", "{png}"], "consent": "p", "steps": []},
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

# Long walks, so monsters wander, see the player, fight it, and items are picked up: every use of the
# generator gets compared.
WALK = "\x1b[C" * 6 + "jjjjjj" + "\x1b[D" * 8 + "kkkkkkkk" + "llllllll" + "....." + "jjjjjjjjjj" + "hhhhhhhhhhhh"
WALK_BACK = "kkkkkkkkkk" + "\x1b[B" * 4 + "llllllllllll" + "\x1b[A" * 6 + "hhhh" + "jjjjjjjj" + "q"
ROGUE_START = ("until", "HP ")
SCENARIOS.update({
    "rogue-help": {"program": "rogue", "args": ["--help"], "steps": []},
    "rogue-play": {"program": "rogue", "args": ["--seed", "7"], "steps": [
        ROGUE_START, ("event", 1, "look", {"ch": "o", "dim": False}), ("event", 1, "key", {"key": "ArrowDown"}),
        ("keys", WALK), ("event", 1, "look", {"ch": "~", "dim": True}), ("keys", WALK_BACK)]},
    "rogue-seed-3": {"program": "rogue", "args": ["--seed", "3"], "steps": [ROGUE_START, ("keys", WALK + WALK_BACK)]},
    "rogue-seed-123456789": {"program": "rogue", "args": ["--seed", "123456789"],
                             "steps": [ROGUE_START, ("keys", WALK_BACK.replace("q", "") + WALK + "q")]},
    "rogue-small": {"program": "rogue", "args": ["--seed", "11"], "meta": "r=14;c=30;cw=8.4;ch=17;dpr=1.25",
                    "steps": [ROGUE_START, ("keys", "llljjjhhhkkk.q")]},
    "rogue-denied": {"program": "rogue", "args": ["--seed", "7"], "consent": "n",
                     "steps": [ROGUE_START, ("keys", "jjllq")]},
    "rogue-bad-seed": {"program": "rogue", "args": ["--seed", "x"], "steps": []},
    "rogue-unknown": {"program": "rogue", "args": ["--fast"], "steps": []},
    # The game's rules, each found by a search over seeds (the outcomes test_example_rogue.py pins).
    "rogue-stairs": {"program": "rogue", "args": ["--seed", "65"], "steps": [ROGUE_START, ("keys", "llkllll")]},
    "rogue-stairs-score": {"program": "rogue", "args": ["--seed", "579"],
                           "steps": [ROGUE_START, ("keys", "jjjjjjjhhjjj")]},
    "rogue-potion": {"program": "rogue", "args": ["--seed", "70"], "steps": [ROGUE_START, ("keys", "ljjjjjjjjjhq")]},
    "rogue-gold": {"program": "rogue", "args": ["--seed", "9"], "steps": [ROGUE_START, ("keys", "jq")]},
    "rogue-scroll": {"program": "rogue", "args": ["--seed", "172"], "steps": [ROGUE_START, ("keys", "hq")]},
    "rogue-kill": {"program": "rogue", "args": ["--seed", "239"], "steps": [ROGUE_START, ("keys", "hhhq")]},
    "rogue-death": {"program": "rogue", "args": ["--seed", "181"], "steps": [ROGUE_START, ("keys", "jj....")]},
    "rogue-wall": {"program": "rogue", "args": ["--seed", "7"], "steps": [ROGUE_START, ("keys", "h" * 16 + "q")]},
    # The narrowest map (20 columns): the short status, and messages cut at a sentence or a word.
    "rogue-narrow": {"program": "rogue", "args": ["--seed", "11"], "meta": "r=14;c=21;cw=8.4;ch=17;dpr=1.25",
                     "steps": [ROGUE_START, ("event", 1, "look", {"ch": "?", "dim": True}),
                               ("event", 1, "look", {"ch": "$", "dim": True}), ("keys", "jjjlllhhhkkk.q")]},
    # Looks at the player, at what it does not know, and keys it does not use (a typed NUL, a page's
    # Shift): each still redraws, the same in both.
    "rogue-looks": {"program": "rogue", "args": ["--seed", "7"], "steps": [
        ROGUE_START, ("event", 1, "look", {"ch": "@", "dim": False}), ("event", 1, "look", {"ch": "Z"}),
        ("event", 1, "look", {"ch": 5}), ("event", 1, "look", {"ch": "\u0023", "dim": True}),
        ("event", 1, "key", {"key": "Shift"}), ("keys", "\x00x\x1b\x1bq")]},
    # A terminal that gives no usable sizes: the defaults (an 80 x 24 pane, a scale from a 16-pixel cell).
    "rogue-zero-sizes": {"program": "rogue", "args": ["--seed", "7"], "meta": "r=0;c=0;cw=0;ch=0;dpr=0",
                         "steps": [ROGUE_START, ("keys", "q")]},
    # Cells so tall the atlas would pass 4096 pixels a side: the scale stops at 16.
    "rogue-huge-cells": {"program": "rogue", "args": ["--seed", "7"], "meta": "r=24;c=80;cw=8;ch=400;dpr=2",
                         "steps": [ROGUE_START, ("keys", "q")]},
})
if os.name != "nt":
    # Ctrl+C while it waits for consent (nothing more is written), and in the game, with and without the
    # canvas (CR LF, the colors reset, the scope closed).
    SCENARIOS.update({
        "rogue-interrupt-consent": {"program": "rogue", "args": ["--seed", "7"], "consent": "p",
                                    "steps": [("until", "Waiting for you"), ("signal", "SIGINT")]},
        "rogue-interrupt-game": {"program": "rogue", "args": ["--seed", "7"],
                                 "steps": [ROGUE_START, ("keys", "jj"), ("pause", 0.3), ("signal", "SIGINT")]},
        "rogue-interrupt-ascii": {"program": "rogue", "args": ["--seed", "7"], "consent": "n",
                                  "steps": [ROGUE_START, ("signal", "SIGINT")]},
    })

# The player's start (the probe's size, then the picture drawn) and a report of the page's state, shared
# with test_example_player.py.
PLAYER_START = [("until", "bl;k=1;v=2"), ("event", 2, "size", {"width": 640, "height": 360, "duration": 12.5}),
                ("until", "dr;k=1;t=1")]
PLAYER_TIME = {"t": 1.25, "d": 12.5, "paused": False, "volume": 1, "muted": False, "blocked": False}
SCENARIOS.update({
    "player-help": {"program": "player", "args": ["--help"], "steps": []},
    "player-play": {"program": "player", "args": ["{webm}"], "steps": [
        *PLAYER_START, ("event", 1, "time", dict(PLAYER_TIME, blocked=True)), ("until", "sound blocked"),
        ("keys", " \x1b[D\x1b[C\x1b[A\x1b[Bm"), ("event", 1, "key", {"key": "ArrowLeft"}),
        ("event", 1, "time", dict(PLAYER_TIME, t=61.5, paused=True, volume=0.7, muted=True)),
        ("event", 1, "ended", dict(PLAYER_TIME, t=12.5, paused=True))]},
    "player-rows-loop": {"program": "player", "args": ["--rows", "6", "--loop", "{webm}"],
                         "steps": [*PLAYER_START, ("event", 1, "key", {"key": " "}), ("keys", "q")]},
    "player-small-pane": {"program": "player", "args": ["{webm}"], "meta": "r=9;c=40;cw=8.4;ch=17;dpr=2",
                          "steps": [*PLAYER_START, ("keys", "q")]},
    "player-error": {"program": "player", "args": ["{webm}"],
                     "steps": [PLAYER_START[0], ("event", 2, "error", {"message": "this video format is not supported"})]},
    "player-late-error": {"program": "player", "args": ["{webm}"],
                          "steps": [*PLAYER_START, ("event", 1, "error", {"message": "the video could not be decoded"})]},
    "player-denied": {"program": "player", "args": ["{webm}"], "consent": "n", "steps": []},
    "player-bad-type": {"program": "player", "args": ["film.avi"], "steps": []},
    "player-missing": {"program": "player", "args": ["gone.webm"], "steps": []},
    # The status line cut to the pane (c - 1 columns): sound blocked, muted, then the volume go, then the
    # time is cut, by characters (the play sign is one).
    "player-narrow": {"program": "player", "args": ["{webm}"], "meta": "r=24;c=21;cw=8.4;ch=17;dpr=1.25", "steps": [
        *PLAYER_START, ("event", 1, "time", dict(PLAYER_TIME, muted=True, blocked=True)),
        ("event", 1, "time", dict(PLAYER_TIME, t=600, d=3600, paused=True)), ("keys", "q")]},
    "player-tiny-pane": {"program": "player", "args": ["{webm}"], "meta": "r=4;c=4;cw=8.4;ch=17;dpr=1.25", "steps": [
        *PLAYER_START, ("event", 1, "time", PLAYER_TIME), ("event", 1, "time", dict(PLAYER_TIME, paused=True)),
        ("keys", "q")]},
    # Just wide enough for the whole line (46 characters); then numbers out of range, and values of the
    # wrong type (kept as they were).
    "player-wide-status": {"program": "player", "args": ["{webm}"], "meta": "r=24;c=47;cw=8.4;ch=17;dpr=1.25",
                           "steps": [*PLAYER_START,
                                     ("event", 1, "time", dict(PLAYER_TIME, t=12, d=12, paused=True, muted=True,
                                                               blocked=True)),
                                     ("event", 1, "time", dict(PLAYER_TIME, t=5e12, d=-3, volume=7)),
                                     ("event", 1, "time", dict(PLAYER_TIME, volume=-2, t="x", paused=1, muted=None)),
                                     ("keys", "q")]},
    # A terminal that gives no usable sizes: a pane of 24 x 80, so 16 rows and a status of 79 columns.
    "player-zero-sizes": {"program": "player", "args": ["{webm}"], "meta": "r=0;c=0;cw=0;ch=0;dpr=0",
                          "steps": [*PLAYER_START, ("event", 1, "time", dict(PLAYER_TIME, muted=True, blocked=True)),
                                    ("keys", "q")]},
    # The file cannot be sent (the terminal refused it twice): for the probe, and for the picture.
    "player-blob-error-probe": {"program": "player", "args": ["{webm}"],
                                "steps": [PLAYER_START[0], ("refuse", 2, "video")]},
    "player-blob-error-play": {"program": "player", "args": ["{webm}"],
                               "steps": [*PLAYER_START, ("refuse", 1, "video")]},
    # The page's codec error, printed safely and cut at 200 characters.
    "player-codec-error": {"program": "player", "args": ["{webm}"], "steps": [
        PLAYER_START[0], ("event", 2, "error", {"message": "codec \x1b[31mvp9\u009b " + "é" * 300})]},
    "player-no-picture": {"program": "player", "args": ["{webm}"],
                          "steps": [PLAYER_START[0], ("event", 2, "size", {"width": 0, "height": 360, "duration": 3})]},
    "player-huge-picture": {"program": "player", "args": ["{webm}"],
                            "steps": [PLAYER_START[0], ("event", 2, "size", {"width": 100001, "height": 360})]},
    "player-biggest-picture": {"program": "player", "args": ["{webm}"],
                               "steps": [PLAYER_START[0], ("event", 2, "size", {"width": 100000, "height": 1}),
                                         ("until", "dr;k=1;t=1"), ("keys", "q")]},
    # Every control, typed and passed on by the page, with --loop; keys it does not use send nothing.
    "player-loop-keys": {"program": "player", "args": ["--loop", "{webm}"], "steps": [
        *PLAYER_START, ("keys", "x\x00\x1b[Z\x1b\x1b"),
        *[("event", 1, "key", {"key": k}) for k in ("ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "m", " ",
                                                     "Shift", "M")],
        ("event", 1, "key", {"key": "q"})]},
    # A lapse: drawn again in place, and the page told where it was (unrounded values).
    "player-lapse": {"program": "player", "args": ["{webm}"], "steps": [
        *PLAYER_START, ("event", 1, "time", dict(PLAYER_TIME, t=7.3, paused=True, volume=0.7, muted=True)),
        ("until", "0:07"), ("lapse",), ("until", "x;k=2;v=1:"), ("keys", "q")]},
    "player-usage": {"program": "player", "args": ["--rows", "0", "{webm}"], "steps": []},
    "player-two-files": {"program": "player", "args": ["{webm}", "{webm}"], "steps": []},
    "player-no-file": {"program": "player", "args": ["--loop"], "steps": []},
    "player-strange-option": {"program": "player", "args": ["--z\x1b[2J\u009b", "{webm}"], "steps": []},
    "player-strange-name": {"program": "player", "args": ["café\x1b[31m\x07.mkv"], "steps": []},
})
if os.name != "nt":
    # Ctrl+C while it waits for consent and during the probe (nothing more written), and while it plays
    # (CR LF); the colors reset and the scope closed but in the consent wait.
    SCENARIOS.update({
        "player-interrupt-consent": {"program": "player", "args": ["{webm}"], "consent": "p",
                                     "steps": [("until", "Waiting for you"), ("signal", "SIGINT")]},
        "player-interrupt-probe": {"program": "player", "args": ["{webm}"],
                                   "steps": [PLAYER_START[0], ("pause", 0.3), ("signal", "SIGINT")]},
        "player-interrupt-play": {"program": "player", "args": ["{webm}"],
                                  "steps": [*PLAYER_START, ("pause", 0.3), ("signal", "SIGINT")]},
    })

NARROW = "r=24;c=20;cw=8.4;ch=17;dpr=1.25"
SCENARIOS.update({
    "banner-help": {"program": "banner", "args": ["--help"], "steps": []},
    "banner-plain": {"program": "banner", "args": ["Hello, world!"], "steps": []},
    "banner-outline-gradient": {"program": "banner", "args": ["--height", "4", "--style", "outline", "--color",
                                                              "red,#00ff80", "Hello, world!"], "steps": []},
    "banner-shadow-rainbow-wrap": {"program": "banner", "args": ["--height", "6", "--style", "shadow", "--rainbow",
                                                                 "the quick brown fox jumps over the lazy dog"], "steps": []},
    "banner-narrow-cut": {"program": "banner", "args": ["--color", "cyan", "WWWWWWW tiny {|}~"],
                          "meta": NARROW, "steps": []},
    "banner-words": {"program": "banner", "args": ["  two", "", "words  "], "steps": []},
    "banner-denied": {"program": "banner", "args": ["--color", "#ff8800", "Hi! ~"], "consent": "n", "steps": []},
    "banner-pending": {"program": "banner", "args": ["--color", "#ff8800", "Hi! ~"], "consent": "p", "steps": []},
    "banner-bad-height": {"program": "banner", "args": ["--height", "5", "x"], "steps": []},
    "banner-both-colors": {"program": "banner", "args": ["--rainbow", "--color", "red", "x"], "steps": []},
    "banner-empty": {"program": "banner", "args": ["   "], "steps": []},
    # Every style at every height, the gradient over 6 rows, and every printable letter of the face.
    "banner-outline-6-gradient": {"program": "banner", "args": ["--style", "outline", "--height", "6", "--color",
                                                                "#102030,white", "Ag(j)"], "steps": []},
    "banner-shadow-3": {"program": "banner", "args": ["--style", "shadow", "--color", "magenta", "Qy,"], "steps": []},
    "banner-block-4-named": {"program": "banner", "args": ["--height", "4", "--style", "block", "--color", "green,yellow",
                                                           "Ok"], "steps": []},
    "banner-every-letter": {"program": "banner", "args": ["--rainbow", "".join(chr(c) for c in range(33, 127))],
                            "meta": "r=24;c=200;cw=8.4;ch=17;dpr=1.25", "steps": []},
    "banner-named-colors": {"program": "banner", "args": ["--color", "blue,white", "--color", "#AbCdEf", "hi"], "steps": []},
    # Wrapping: at spaces, a word longer than the pane cut, and a letter wider than the pane on its own line.
    "banner-wrap": {"program": "banner", "args": ["aaaa bbbb cccc dddd eeee"], "meta": "r=24;c=41;cw=8.4;ch=17;dpr=1.25",
                    "steps": []},
    "banner-long-word": {"program": "banner", "args": ["ab", "supercalifragilistic", "x"], "meta": NARROW, "steps": []},
    "banner-tiny-pane": {"program": "banner", "args": ["Wi W"], "meta": "r=24;c=4;cw=8.4;ch=17;dpr=1.25", "steps": []},
    # Letters outside the face: one-column Latin, Greek and Cyrillic keep their character (drawn as ?); wide,
    # combining and format characters are a plain ?. The same in the fallback.
    "banner-kept": {"program": "banner", "args": ["café Привет εδ ½ ÿŁƀɏ Ͱ҃Ҋӿ"],
                    "meta": "r=24;c=120;cw=8.4;ch=17;dpr=1.25", "steps": []},
    "banner-not-kept": {"program": "banner", "args": ["日本 é  ­ \U0001F600 — ͸"], "steps": []},
    "banner-kept-denied": {"program": "banner", "args": ["--rainbow", "café Ж 日"], "consent": "n", "steps": []},
    # Control characters are ?, so none starts an escape sequence, in the banner and in usage errors.
    "banner-controls": {"program": "banner", "args": ["a\x1b[31mb\x07\x7f\u0085c\t"], "steps": []},
    "banner-controls-denied": {"program": "banner", "args": ["\x1b]0;x\x07"], "consent": "n", "steps": []},
    "banner-strange-option": {"program": "banner", "args": ["--z\x1b[2J\u009b", "x"], "steps": []},
    # -- ends the options: help only before it, and text may start with dashes after it.
    "banner-double-dash": {"program": "banner", "args": ["--color", "red", "--", "-h", "--help", "--x", "--"],
                           "meta": "r=24;c=120;cw=8.4;ch=17;dpr=1.25", "steps": []},
    "banner-help-before-dash": {"program": "banner", "args": ["-h", "--", "x"], "steps": []},
    "banner-only-dash": {"program": "banner", "args": ["x", "--"], "steps": []},
    "banner-dash-value": {"program": "banner", "args": ["--color", "--", "x"], "steps": []},
    "banner-single-dash": {"program": "banner", "args": ["-x", "-", "y"], "steps": []},
    # Usage errors.
    "banner-bad-style": {"program": "banner", "args": ["--style", "fancy", "x"], "steps": []},
    "banner-bad-color": {"program": "banner", "args": ["--color", "red,green,blue", "x"], "steps": []},
    "banner-bad-hex": {"program": "banner", "args": ["--color", "#12345g", "x"], "steps": []},
    "banner-no-value": {"program": "banner", "args": ["x", "--height"], "steps": []},
    "banner-unknown": {"program": "banner", "args": ["--big", "x"], "steps": []},
    "banner-no-text": {"program": "banner", "args": ["--rainbow"], "steps": []},
    # Consent n with the pane's width: the fallback wraps to it. No answer: the fallback at 80 columns.
    "banner-denied-narrow": {"program": "banner", "args": ["--height", "4", "--color", "red,blue", "WWWWWWW tiny"],
                             "consent": "n", "meta": NARROW, "steps": []},
    "banner-no-answer": {"program": "banner", "args": ["--height", "6", "the quick brown fox jumps over the lazy dog"],
                         "silent": ["mq"], "steps": []},
    # Sizes: none usable (the defaults, 80 columns), and cells so big the atlas shrinks by one factor.
    "banner-zero-sizes": {"program": "banner", "args": ["Hi"], "meta": "r=0;c=0;cw=0;ch=0;dpr=0", "steps": []},
    "banner-huge-cells": {"program": "banner", "args": ["--height", "6", "Hi"], "meta": "r=24;c=80;cw=90;ch=180;dpr=1",
                          "steps": []},
    "banner-huge-dpr": {"program": "banner", "args": ["Hi"], "meta": "r=24;c=80;cw=8.4;ch=17;dpr=9999", "steps": []},
})
if os.name != "nt":
    SCENARIOS.update({
        # Bytes that are not UTF-8: each one ?.
        "banner-not-utf8": {"program": "banner", "args": ["a\udcff\udce2\udc82b\udcc2\udc85"], "steps": []},
        # Ctrl+C while it waits for the terminal's sizes: it ends, with no fallback.
        "banner-interrupt-metadata": {"program": "banner", "args": ["Hi"], "silent": ["mq"],
                                      "steps": [("until", "mq;h=q1"), ("signal", "SIGINT")]},
    })

# echo, drop and resume show line feed content: their pages' events are item events, and the terminal
# ends the item with ("end", 0). The page is up once its c is out.
PAGE_UP = ("until", "\x1b]1533;c;")
SCENARIOS.update({
    "echo-help": {"program": "echo", "args": ["--help"], "steps": []},
    "echo-run": {"program": "echo", "args": [], "steps": [
        PAGE_UP, ("item-event", 0, "ready", {}), ("item-event", 0, "key", {"key": "a"}),
        ("item-event", 0, "key", {"key": "ArrowLeft"}), ("item-event", 0, "key", {"key": "é😀"}),
        ("keys", "b\x1b[A\x00\r"), ("item-event", 0, "key", {"key": "Shift"}),
        ("item-event", 0, "key", {"nothing": 1}), ("item-event", 0, "key", {"key": "q"})]},
    # What comes from the page prints and goes back safely: controls are "?", and a long key is cut.
    "echo-strange-keys": {"program": "echo", "args": [], "steps": [
        PAGE_UP, ("item-event", 0, "key", {"key": "a\x1b[31m\u009b\x07"}), ("item-event", 0, "key", {"key": "é" * 300}),
        ("item-event", 0, "key", {"key": 5}), ("keys", "q")]},
    "echo-typed-quit": {"program": "echo", "args": [], "steps": [PAGE_UP, ("keys", "xyq")]},
    "echo-closed": {"program": "echo", "args": [], "steps": [PAGE_UP, ("item-event", 0, "key", {"key": "z"}), ("end", 0)]},
    "echo-denied": {"program": "echo", "args": [], "consent": "n",
                    "steps": [("until", "Type keys"), ("keys", "ab\x1b[Ac\x1b\x1bd\x07q")]},
    "echo-bad-args": {"program": "echo", "args": ["--fast"], "steps": []},
    "echo-strange-arg": {"program": "echo", "args": ["x\x1b[2J\u009b"], "steps": []},
})

DROPPED = {"name": "photo.png", "size": 14, "type": "image/png", "data": "aGVsbG8sIHdvcmxkIQ=="}
SCENARIOS.update({
    "drop-help": {"program": "drop", "args": ["--help"], "steps": []},
    "drop-run": {"program": "drop", "args": [], "steps": [
        PAGE_UP, ("item-event", 0, "@drop", DROPPED),
        ("item-event", 0, "@drop", {"name": "clip.webm", "size": 3, "type": "video/webm", "data": "YWJj"}),
        ("item-event", 0, "@drop", {"name": "notes.txt", "size": 5, "type": "text/plain", "data": "aGVsbG8="}),
        ("item-event", 0, "@drop", {"name": "blob", "size": 0, "type": "", "data": ""}), ("keys", "q")]},
    # Names and types from the page print safely; a size out of range prints as 0; a picture without
    # its data is shown as info.
    "drop-strange": {"program": "drop", "args": [], "steps": [
        PAGE_UP, ("item-event", 0, "@drop", {"name": "a\x1b]0;x\x07b" + "é" * 300, "size": -4, "type": "text/\x1b[31m"}),
        ("item-event", 0, "@drop", {"name": "big.png", "size": 1e16, "type": "image/png"}),
        ("item-event", 0, "@drop", {"name": 7, "size": "x", "type": None, "data": 3}),
        ("item-event", 0, "@drop", {"name": "half.png", "size": 12.9, "type": "image/png", "data": "QQ=="}), ("keys", "q")]},
    # A larger file (as big as one message from the terminal holds): the whole of it goes back to the page,
    # in parts.
    "drop-large": {"program": "drop", "args": [], "steps": [
        PAGE_UP, ("item-event", 0, "@drop", {"name": "large.png", "size": 30000, "type": "image/png",
                                                "data": "QUJD" * 10000}), ("keys", "q")]},
    "drop-closed": {"program": "drop", "args": [], "steps": [PAGE_UP, ("item-event", 0, "@drop", DROPPED), ("end", 0)]},
    "drop-denied": {"program": "drop", "args": [], "consent": "n", "steps": []},
    "drop-bad-args": {"program": "drop", "args": ["photo.png"], "steps": []},
})

SCENARIOS.update({
    "resume-help": {"program": "resume", "args": ["--help"], "steps": []},
    "resume-count": {"program": "resume", "args": ["--interval", "30", "--count", "4"], "steps": []},
    # A lapse: the client opens a new scope and sends the page again; the program sends its count.
    "resume-lapse": {"program": "resume", "args": ["--interval", "60000"], "steps": [
        PAGE_UP, ("item-event", 0, "@loaded", {}), ("lapse",), ("until", "Rebuilt"), ("lapse",), ("until", "Rebuilt"),
        ("keys", "q")]},
    "resume-closed": {"program": "resume", "args": ["--interval", "60000"], "steps": [PAGE_UP, ("end", 0)]},
    "resume-quit": {"program": "resume", "args": ["--interval", "60000"], "steps": [PAGE_UP, ("keys", "xq")]},
    "resume-denied": {"program": "resume", "args": ["--interval", "20", "--count", "3"], "consent": "n", "steps": []},
    "resume-bad-interval": {"program": "resume", "args": ["--interval", "5"], "steps": []},
    "resume-bad-count": {"program": "resume", "args": ["--count", "0"], "steps": []},
    "resume-no-value": {"program": "resume", "args": ["--count"], "steps": []},
    "resume-unknown": {"program": "resume", "args": ["--fast"], "steps": []},
})

# calc's answers come from its page (result); without Termpaper the program works them out itself.
CALC_TYPED = ("7+8\r2 * (3+4)^2\r-2^2\rsqrt(16)+ln(e)\rlog(1000)/3\r1/0\rsqrt(-1)\r9^999\r1.2.3\rpi*2\r"
              "e2\r.5+5.\r0.1+0.2\r10^21\r2^-1074\r-0\rsin(pi/2\r((2)\r1/3\r\r12x\x7f\x7f3\x08\x08\x08\x7f9q\rq")
SCENARIOS.update({
    "calc-help": {"program": "calc", "args": ["--help"], "steps": []},
    "calc-run": {"program": "calc", "args": ["--rows", "12"], "steps": [
        PAGE_UP, ("item-event", 0, "result", {"expression": "7+8", "answer": "15"}),
        ("item-event", 0, "result", {"expression": "√(2)×π", "answer": "4.44288293816"}),
        ("item-event", 0, "result", {"expression": 5}), ("keys", "x\x1b[Aq")]},
    "calc-strange": {"program": "calc", "args": [], "steps": [
        PAGE_UP, ("item-event", 0, "result", {"expression": "1\x1b[2J+1\u009b", "answer": "2" * 300}),
        ("keys", "q")]},
    "calc-closed": {"program": "calc", "args": [], "steps": [
        PAGE_UP, ("item-event", 0, "result", {"expression": "2×3", "answer": "6"}), ("end", 0)]},
    "calc-denied": {"program": "calc", "args": [], "consent": "n",
                    "steps": [("until", "> "), ("keys", CALC_TYPED)]},
    "calc-denied-interrupt": {"program": "calc", "args": [], "consent": "n",
                              "steps": [("until", "> "), ("keys", "2+2\r3\x03")]},
    "calc-long-line": {"program": "calc", "args": [], "consent": "n",
                       "steps": [("until", "> "), ("keys", "1+" * 60 + "1\r" + "(" * 50 + "1\rq")]},
    "calc-bad-rows": {"program": "calc", "args": ["--rows", "0"], "steps": []},
    "calc-no-value": {"program": "calc", "args": ["--rows"], "steps": []},
    "calc-unknown": {"program": "calc", "args": ["--lines", "3"], "steps": []},
    "calc-extra": {"program": "calc", "args": ["--rows", "3", "x"], "steps": []},
})

SCENARIOS.update({
    "cube-help": {"program": "cube", "args": ["--help"], "steps": []},
    "cube-run": {"program": "cube", "args": [], "steps": [PAGE_UP, ("keys", "x\x1b[Bq")]},
    "cube-still": {"program": "cube", "args": ["--rows", "6", "--speed", "0"], "steps": [PAGE_UP, ("keys", "q")]},
    "cube-fast": {"program": "cube", "args": ["--speed", "1000", "--rows", "1000"], "steps": [PAGE_UP, ("end", 0)]},
    "cube-denied": {"program": "cube", "args": [], "consent": "n", "steps": []},
    "cube-bad-speed": {"program": "cube", "args": ["--speed", "1001"], "steps": []},
    "cube-bad-rows": {"program": "cube", "args": ["--rows", "x"], "steps": []},
    "cube-no-value": {"program": "cube", "args": ["--speed"], "steps": []},
    "cube-unknown": {"program": "cube", "args": ["-l", "10"], "steps": []},
})

# sysmon's readings come from a file (--samples), so both versions send the same.
SCENARIOS.update({
    "sysmon-help": {"program": "sysmon", "args": ["--help"], "steps": []},
    "sysmon-samples": {"program": "sysmon", "args": ["--interval", "20", "--samples", "{samples}"], "steps": []},
    "sysmon-count": {"program": "sysmon", "args": ["--interval", "20", "--count", "2", "--samples", "{samples}"],
                     "steps": []},
    "sysmon-narrow": {"program": "sysmon", "args": ["--interval", "10", "--samples", "{samples}"],
                      "meta": "r=24;c=3;cw=8.4;ch=17;dpr=1.25", "steps": []},
    # The page loaded (after a rebuild too): it is sent the whole history, here after the first reading and
    # well before the second.
    "sysmon-loaded": {"program": "sysmon", "args": ["--interval", "1500", "--samples", "{samples}"], "steps": [
        PAGE_UP, ("until", "\x1b]1533;x;"), ("item-event", 0, "@loaded", {}), ("until", "\x1b]1533;x;"),
        ("keys", "q")]},
    "sysmon-closed": {"program": "sysmon", "args": ["--interval", "60000", "--samples", "{samples}"],
                      "steps": [PAGE_UP, ("end", 0)]},
    "sysmon-quit": {"program": "sysmon", "args": ["--interval", "60000", "--samples", "{samples}"],
                    "steps": [PAGE_UP, ("keys", "xq")]},
    "sysmon-denied": {"program": "sysmon", "args": ["--interval", "10", "--samples", "{samples}"], "consent": "n",
                      "steps": []},
    "sysmon-bad-file": {"program": "sysmon", "args": ["--samples", "{bad-samples}"], "steps": []},
    "sysmon-missing": {"program": "sysmon", "args": ["--samples", "missing.txt"], "steps": []},
    "sysmon-bad-interval": {"program": "sysmon", "args": ["--interval", "9"], "steps": []},
    "sysmon-bad-count": {"program": "sysmon", "args": ["--count", "x"], "steps": []},
    "sysmon-no-value": {"program": "sysmon", "args": ["--samples"], "steps": []},
    "sysmon-unknown": {"program": "sysmon", "args": ["--fast"], "steps": []},
})

# lantern moves one tick per key with --step, so its runs are the same every time. The two long routes gather
# sparks, drink oil, banish shades and lose wicks: one clears both mazes (seed 5), one runs out of wicks
# (seed 1). Made by a breadth-first walk to the nearest spark.
LANTERN_START = ("until", "Score ")
LANTERN_CLEAR = (
    "wsaaawwwwddwwaaaaaaaaaassssddwwddwsddssddssadaaaawwaassaassssddddddwwwsaaaaadddddssddwwddddddssaaaaaddddddd"
    "wwwwaawwwwaawwddddddssaassaawwaaassssdddddddwwddwwaawwddddssssaassddssaaaaddddssaaaaaawwdwaaawwwwaassssssss"
    "aawwaawwaawwwwwwddssddwwddddddssddwwadddddddssssssddssaassaawwwwwwwwaassssaassssddddwwaaaawaasaaaassddddwsa"
    "aaaaaaaaawwddwwddwwwsaaaaswswddddssaassdd.ssddwwddddwddsssddddddddddwwaawwddwwwwwwaassaassddd")
LANTERN_OUT = (
    "wsaaawwwwdassaawwaawwaaaassssddwwdassssaassssddddddwwwwaawwadssdddaswddwwwwddwwdddwwwwaawwddddddssaassaass"
    "ddssssaawwaaaaaassadddddddddddddddwwwwaawwwwaawwddddssssaaaassaassdddddaaaaawsssaaaaaaaaaawwaaaaaawwddwwwwdd"
    "wwddddddssdwaaawwwwaassssssssaawwaawwaawwwwwwddssddwwddddddasaaaassddddwwwddwddwwwwddssssssaaaassddddwsdd")


def lantern_route(keys: str) -> list:
    """Keys in parts of 100 with a pause after each: the C inbox holds 256 items (common.h, EX_ITEMS)."""
    steps: list = [LANTERN_START]
    for i in range(0, len(keys), 100):
        steps += [("keys", keys[i:i + 100]), ("pause", 1.0)]
    return steps


SCENARIOS.update({
    "lantern-help": {"program": "lantern", "args": ["--help"], "steps": []},
    "lantern-play": {"program": "lantern", "args": ["--seed", "7", "--step"], "steps": [
        LANTERN_START, ("event", 1, "key", {"key": "ArrowLeft"}), ("keys", "\x1b[D\x1b[Awwx.."),
        ("event", 1, "key", {"key": "d"}), ("event", 1, "key", {"key": "Shift"}), ("keys", "\x00ddq")]},
    "lantern-clear": {"program": "lantern", "args": ["--seed", "5", "--step"],
                      "steps": lantern_route(LANTERN_CLEAR)},
    "lantern-out": {"program": "lantern", "args": ["--seed", "1", "--step"],
                    "steps": lantern_route(LANTERN_OUT)},
    "lantern-page-quit": {"program": "lantern", "args": ["--seed", "3", "--step"],
                          "steps": [LANTERN_START, ("keys", "aaa"), ("event", 1, "key", {"key": "q"})]},
    # On the clock the game waits for the first move, so a q before it is the same every time.
    "lantern-clock-quit": {"program": "lantern", "args": ["--seed", "3", "--tick", "2000"],
                           "steps": [LANTERN_START, ("keys", "xq")]},
    "lantern-denied": {"program": "lantern", "args": ["--seed", "7", "--step"], "consent": "n",
                       "steps": [LANTERN_START, ("keys", "aaawwq")]},
    "lantern-huge-cells": {"program": "lantern", "args": ["--seed", "7", "--step"], "meta": "r=24;c=80;cw=8;ch=400;dpr=2",
                           "steps": [LANTERN_START, ("keys", "q")]},
    "lantern-zero-sizes": {"program": "lantern", "args": ["--seed", "7", "--step"], "meta": "r=0;c=0;cw=0;ch=0;dpr=0",
                           "steps": [LANTERN_START, ("keys", "q")]},
    "lantern-bad-seed": {"program": "lantern", "args": ["--seed", "x"], "steps": []},
    "lantern-bad-tick": {"program": "lantern", "args": ["--tick", "19"], "steps": []},
    "lantern-no-value": {"program": "lantern", "args": ["--tick"], "steps": []},
    "lantern-unknown": {"program": "lantern", "args": ["-l", "12"], "steps": []},
})
if os.name != "nt":
    SCENARIOS.update({
        "lantern-interrupt-consent": {"program": "lantern", "args": ["--seed", "7"], "consent": "p",
                                      "steps": [("until", "Waiting for you"), ("signal", "SIGINT")]},
        "lantern-interrupt-game": {"program": "lantern", "args": ["--seed", "7", "--step"],
                                   "steps": [LANTERN_START, ("keys", "aa"), ("pause", 0.3), ("signal", "SIGINT")]},
    })

# edit's page sends the text it edits (save); the program writes the file, so each run starts from fresh files
# (pipe_terminal.make_texts). {new} is not there until saved; {no-folder} cannot be saved; {folder} cannot be read.
EDIT_LOADED = ("item-event", 0, "@loaded", {})
SCENARIOS.update({
    "edit-help": {"program": "edit", "args": ["--help"], "steps": []},
    "edit-save": {"program": "edit", "args": ["--rows", "8", "{notes}"], "steps": [
        PAGE_UP, EDIT_LOADED, ("item-event", 0, "dirty", {}),
        ("item-event", 0, "save", {"text": "first line\n\tsecond, café \U0001F600\nthird"}), ("until", "Saved"),
        ("item-event", 0, "quit", {})]},
    "edit-crlf": {"program": "edit", "args": ["{crlf}"], "steps": [
        PAGE_UP, EDIT_LOADED, ("item-event", 0, "dirty", {}), ("item-event", 0, "save", {"text": "one\ntwo\r\nthree\n"}),
        ("until", "Saved"), ("keys", "q")]},
    # A new file: made by the first save; a rebuild's page is loaded with what was saved.
    "edit-new": {"program": "edit", "args": ["{new}"], "steps": [
        PAGE_UP, EDIT_LOADED, ("item-event", 0, "dirty", {}), ("item-event", 0, "save", {"text": "hello\n"}),
        ("until", "Saved"), EDIT_LOADED, ("until", "\x1b]1533;x;"), ("item-event", 0, "save", {"text": ""}), ("until", "0 lines"),
        ("keys", "xq")]},
    # With unsaved changes the first quit asks again; a change after the warning asks once more.
    "edit-quit-twice": {"program": "edit", "args": ["{notes}"], "steps": [
        PAGE_UP, EDIT_LOADED, ("item-event", 0, "dirty", {}), ("item-event", 0, "quit", {}), ("until", "Unsaved"),
        ("item-event", 0, "dirty", {}), ("keys", "q"), ("until", "Unsaved"), ("item-event", 0, "quit", {})]},
    "edit-closed": {"program": "edit", "args": ["{notes}"], "steps": [
        PAGE_UP, EDIT_LOADED, ("item-event", 0, "dirty", {}), ("end", 0)]},
    "edit-typed-ctrl-c": {"program": "edit", "args": ["{notes}"], "steps": [PAGE_UP, EDIT_LOADED, ("keys", "x\x03")]},
    # Saves that fail: no text, text that is not a string, a NUL, a lone surrogate; a folder that is not there.
    # (A save over 1 MiB needs a larger event than the fake terminal sends: test_example_edit.py.)
    "edit-save-refused": {"program": "edit", "args": ["{crlf}"], "steps": [
        PAGE_UP, ("item-event", 0, "dirty", {}), ("item-event", 0, "save", {}), ("item-event", 0, "save", {"text": 5}),
        ("item-event", 0, "save", {"text": "a\x00b"}), ("item-event", 0, "save", {"text": "a\ud800b"}),
        ("until", "surrogate.\r\n\x1b]1533;x;"), ("keys", "q"), ("until", "Unsaved"), ("keys", "q")]},
    "edit-cannot-save": {"program": "edit", "args": ["{no-folder}"], "steps": [
        PAGE_UP, EDIT_LOADED, ("item-event", 0, "save", {"text": "x"}), ("until", "Could not"), ("keys", "q")]},
    "edit-denied": {"program": "edit", "args": ["{notes}"], "consent": "n", "steps": []},
    "edit-denied-crlf": {"program": "edit", "args": ["{crlf}"], "consent": "n", "steps": []},
    "edit-denied-new": {"program": "edit", "args": ["{new}"], "consent": "n", "steps": []},
    "edit-folder": {"program": "edit", "args": ["{folder}"], "steps": []},
    "edit-not-utf8": {"program": "edit", "args": ["{latin1}"], "steps": []},
    "edit-nul": {"program": "edit", "args": ["{nul}"], "steps": []},
    "edit-large": {"program": "edit", "args": ["{large}"], "steps": []},
    "edit-no-file": {"program": "edit", "args": [], "steps": []},
    "edit-two-files": {"program": "edit", "args": ["{notes}", "{crlf}"], "steps": []},
    "edit-bad-rows": {"program": "edit", "args": ["--rows", "0", "{notes}"], "steps": []},
    "edit-no-value": {"program": "edit", "args": ["{notes}", "--rows"], "steps": []},
    "edit-unknown": {"program": "edit", "args": ["-l", "10", "{notes}"], "steps": []},
})
