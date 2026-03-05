#!/usr/bin/env python3
"""
Diagnostic 3: Send edit.py's exact HTML through the echo pattern.

If this shows the editor UI → edit.py's Python logic is the problem.
If this shows "IFRAME LOADED" but no editor → JS error in the editor code.
If this shows nothing (black) → the HTML itself fails to parse/load.
"""
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'clients', 'python', 'src'))
from termpaper import Termpaper

# Import the exact HTML from edit.py
sys.path.insert(0, os.path.dirname(__file__))
from edit import HTML

tp = Termpaper()
tp.set_content(HTML, rows=20)

@tp.on("ready")
def on_ready(data):
    sys.stderr.write("[diag3] on_ready fired!\n")
    # Send a minimal view to test rendering
    tp.send("view", {
        "lines": ["Hello from diag3!"],
        "lineNumbers": [1],
        "scrollTop": 0,
        "totalLines": 1,
        "cursorLine": 0,
        "cursorCol": 0,
        "selStart": None,
        "selEnd": None,
        "dirty": False,
        "wordWrap": False,
        "statusText": "diag3 test",
        "bodyRows": 19,
    })

@tp.on("key")
def on_key(data):
    sys.stderr.write(f"[diag3] key: {data}\n")

@tp.on("close")
def on_close(data):
    tp.close()
    tp._running = False

tp.run()
