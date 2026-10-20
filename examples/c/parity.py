#!/usr/bin/env python3
"""Runs every scenario in clients/python/tests/example_scenarios.py with the Python example and with its C
build, against the same fake terminal and scripted input, and compares what the two sent (spec 7.2).
build.bat and build.sh run it after building; it exits 1 if any scenario differs, or, run alone, if a C build
is missing or older than its sources (every scenario of a stale build would differ)."""
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "clients" / "python" / "src"), str(ROOT / "clients" / "python" / "tests")]

from example_scenarios import SCENARIOS  # noqa: E402
from pipe_terminal import c_binary, differences, make_media, run_scenario, stale_build  # noqa: E402


def stale() -> list[str]:
    """Why the C builds cannot be checked: one line for each program not built, or older than a source."""
    found = []
    for program in sorted({scenario["program"] for scenario in SCENARIOS.values()}):
        newer = stale_build(program)
        if newer == [c_binary(program)]:
            found.append(f"parity: {program} is not built: run build.bat/build.sh")
        elif newer:
            found.append(f"parity: the {program} build is older than {newer[0]}: run build.bat/build.sh")
    return found


def main() -> int:
    sys.stdout.reconfigure(errors="backslashreplace")  # a difference may hold what the console cannot show
    refused = stale()
    for line in refused:
        print(line, file=sys.stderr)
    if refused:
        return 1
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
