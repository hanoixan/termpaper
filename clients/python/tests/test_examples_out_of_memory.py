"""How each C example ends when it runs out of memory: built with -DEX_TEST_NO_PAGE, ex_page (common.h) always
fails, as it would without memory. Each program ends what it opened, closes its scope and exits 1 with
"<program>: out of memory" (as a MemoryError ends the Python one, with exit status 1). Needs a C compiler
(gcc or cc), as examples/c/build.bat and build.sh do."""
import shutil
import subprocess
import sys

import pytest

from in_process import EXAMPLES
from pipe_terminal import make_media, media_files, run

COMPILER = shutil.which("gcc") or shutil.which("cc")
SOURCES = EXAMPLES / "c"
# Each program, its arguments, and the steps that bring it to its page.
CASES = {
    "viewer": (["{png}"], []),
    "player": (["{webm}"], []),
    "rogue": (["--seed", "7"], []),
    "banner": (["Hi"], []),
    "echo": ([], []),
    "drop": ([], []),
    "resume": ([], []),
    "calc": ([], []),
    "cube": ([], []),
    "sysmon": (["--samples", "{samples}"], []),
    "lantern": (["--seed", "7", "--step"], []),
    "edit": (["{notes}"], []),
}

pytestmark = pytest.mark.skipif(COMPILER is None, reason="no C compiler")


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    folder = tmp_path_factory.mktemp("no-page")
    subprocess.run([sys.executable, str(SOURCES / "gen_pages.py")], cwd=SOURCES, check=True, capture_output=True)
    make_media(folder)
    programs = {}
    for name in CASES:
        out = folder / (name + (".exe" if sys.platform == "win32" else ""))
        done = subprocess.run([COMPILER, "-Wall", "-Wextra", "-Werror", "-O2", "-DEX_TEST_NO_PAGE", "-o", str(out),
                               str(SOURCES / f"{name}.c"), "-lm"], capture_output=True, text=True)
        assert done.returncode == 0, done.stderr
        programs[name] = out
    return folder, programs


@pytest.mark.parametrize("name", sorted(CASES))
def test_out_of_memory_ends_the_program_with_status_1(name, built):
    folder, programs = built
    args, steps = CASES[name]
    files = media_files(folder)
    r = run([str(programs[name])] + [files.get(a, a) for a in args], steps, timeout=10)
    assert (r.code, r.err.replace("\r\n", "\n")) == (1, f"{name}: out of memory\n")
    assert not any(h.startswith(("cv;", "c;", "td;", "dr;", "d;")) for h in r.heads), r.heads
    assert r.heads[-1].startswith("sc;") and r.heads[-1].endswith(";x"), r.heads
