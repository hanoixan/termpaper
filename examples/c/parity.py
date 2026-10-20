#!/usr/bin/env python3
"""Runs every scenario in clients/python/tests/example_scenarios.py with the Python example and with its C
build, against the same fake terminal and scripted input, and compares what the two sent (spec 7.2).
build.bat and build.sh run it after building; it exits 1 if any scenario differs."""
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "clients" / "python" / "src"), str(ROOT / "clients" / "python" / "tests")]

from example_scenarios import SCENARIOS  # noqa: E402
from pipe_terminal import differences, make_media, run_scenario  # noqa: E402


def main() -> int:
    sys.stdout.reconfigure(errors="backslashreplace")  # a difference may hold what the console cannot show
    failed = 0
    with tempfile.TemporaryDirectory() as folder:
        media = Path(folder)
        make_media(media)
        for name in sorted(SCENARIOS):
            found = differences(run_scenario(SCENARIOS[name], "python", media), run_scenario(SCENARIOS[name], "c", media))
            print(f"{'FAIL' if found else 'same'} {name}")
            for line in found:
                print(f"     {line}")
            failed += bool(found)
    print(f"{len(SCENARIOS) - failed} same, {failed} different.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
