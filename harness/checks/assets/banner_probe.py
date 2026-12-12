"""The banner example (examples/banner.py), run from the harness: an output-only program, which cannot hear
the consent bar's answer and sends its content anyway (page-content.json's ask-first-output-only). Prints
banner-done once the banner has ended."""
import os
import runpy
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..")
sys.path[:0] = [os.path.join(ROOT, "clients", "python", "src"), os.path.join(ROOT, "examples")]
sys.argv = ["banner", *(sys.argv[1:] or ["Hi"])]
try:
    runpy.run_path(os.path.join(ROOT, "examples", "banner.py"), run_name="__main__")
except SystemExit:
    pass
print("banner-done", flush=True)
