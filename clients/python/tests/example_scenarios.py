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
    # canvas (CR LF, the colours reset, the scope closed).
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
    # (CR LF); the colours reset and the scope closed but in the consent wait.
    SCENARIOS.update({
        "player-interrupt-consent": {"program": "player", "args": ["{webm}"], "consent": "p",
                                     "steps": [("until", "Waiting for you"), ("signal", "SIGINT")]},
        "player-interrupt-probe": {"program": "player", "args": ["{webm}"],
                                   "steps": [PLAYER_START[0], ("pause", 0.3), ("signal", "SIGINT")]},
        "player-interrupt-play": {"program": "player", "args": ["{webm}"],
                                  "steps": [*PLAYER_START, ("pause", 0.3), ("signal", "SIGINT")]},
    })
