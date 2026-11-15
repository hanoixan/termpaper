"""glamify: runs a console program and upgrades its look in place (examples/README.md, glamify).

usage: python examples/glamify.py [--] [command [args...]]

With no command, it runs your shell ($SHELL, else bash; cmd.exe on Windows without bash). Tables, trees,
commit graphs, box diagrams, meters, bars and stats lines the program prints are drawn again as modern
views over the very same cells: the text is still there underneath (copy it), scrolls with the output,
and full-screen programs such as top become live dashboards. Shapes are found by shape alone, with no
rules for any program. Outside Termpaper it just runs the command.
"""
from __future__ import annotations

import os
import shutil
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from glamify_lib.app import Glamify  # noqa: E402


def default_command() -> list[str]:
    shell = os.environ.get("SHELL")
    if shell and shutil.which(shell):
        return [shell]
    if shutil.which("bash"):
        return ["bash"]
    return [os.environ.get("COMSPEC", "cmd.exe")] if sys.platform == "win32" else ["sh"]


def main(argv: list[str]) -> int:
    args = argv[1:]
    if args and args[0] in ("-h", "--help"):
        print(__doc__.strip())
        return 0
    if args and args[0] == "--":
        args = args[1:]
    return Glamify(args or default_command()).run()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
