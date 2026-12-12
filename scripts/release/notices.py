"""Writes target/notices/THIRD_PARTY_LICENSES.md: the licenses of the Rust crates and npm packages built into
Termpaper, generated at each release build from Cargo.lock and node_modules so they stay current.

The release builds (scripts/release/build-*.sh, build-windows.ps1) run it before `tauri build`, whose
tauri.ship.conf.json bundles the file beside LICENSES/ and THIRD_PARTY_NOTICES.md (the code vendored or
shipped beside the program). It needs cargo-about (cargo install cargo-about --locked --version 0.9.3
--features cli) and node_modules installed.

    python scripts/release/notices.py [--out <file>]
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent / "notices"
OUT = ROOT / "target" / "notices" / "THIRD_PARTY_LICENSES.md"
CARGO_ABOUT = "0.9.3"
LICENSE_FILES = ("LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE", "COPYING", "license", "license.md",
                 "LICENSE-MIT", "LICENSE-APACHE-2.0")
# Packages published without a license file, and the package from the same repository whose file is theirs.
SAME_LICENSE_AS = {"@xterm/addon-serialize": "@xterm/xterm"}

HEADER = """# Third-party licenses

Termpaper is licensed under MIT OR Apache-2.0 (LICENSES/MIT.txt, LICENSES/Apache-2.0.txt). It is built with
the open source packages below, whose licenses follow. THIRD_PARTY_NOTICES.md lists the code vendored into
its source and the programs shipped beside it.

This file is generated at each release build by scripts/release/notices.py.

"""


def rust() -> str:
    """The crates' section, by cargo-about."""
    if shutil.which("cargo-about") is None:
        sys.exit(f"notices: cargo-about is not installed (cargo install cargo-about --locked --version {CARGO_ABOUT} --features cli)")
    version = subprocess.run(["cargo", "about", "--version"], capture_output=True, text=True, check=True).stdout.split()[-1]
    if version != CARGO_ABOUT:
        sys.exit(f"notices: cargo-about {version} found, {CARGO_ABOUT} wanted")
    # To a file: cargo-about refuses to write to a pipe on Windows.
    part = OUT.parent / "rust.md"
    part.parent.mkdir(parents=True, exist_ok=True)
    done = subprocess.run(
        ["cargo", "about", "generate", "--locked", "-m", str(ROOT / "src-tauri" / "Cargo.toml"),
         "-c", str(HERE / "about.toml"), "-o", str(part), str(HERE / "about.hbs")],
        capture_output=True, text=True, encoding="utf-8", check=False)
    if done.returncode != 0:
        sys.exit(f"notices: cargo about failed:\n{done.stderr}")
    text = part.read_text(encoding="utf-8")
    part.unlink()
    return text


def package_dir(name: str, under: Path) -> Path | None:
    """Where node resolves `name` from a package in `under`: its own node_modules, then each one above."""
    for base in [under, *under.parents]:
        candidate = base / "node_modules" / name
        if (candidate / "package.json").is_file():
            return candidate
        if base == ROOT:
            break
    return None


def npm() -> str:
    """The section of the npm packages the frontend bundles: package.json's dependencies and theirs."""
    top = json.loads((ROOT / "package.json").read_text(encoding="utf-8")).get("dependencies", {})
    seen: dict[str, dict] = {}
    todo = [(name, ROOT) for name in sorted(top)]
    while todo:
        name, under = todo.pop()
        where = package_dir(name, under)
        if where is None:
            sys.exit(f"notices: {name} is not in node_modules (npm ci first)")
        meta = json.loads((where / "package.json").read_text(encoding="utf-8"))
        key = f"{meta['name']}@{meta['version']}"
        if key in seen:
            continue
        source = package_dir(SAME_LICENSE_AS[meta["name"]], ROOT) if meta["name"] in SAME_LICENSE_AS else where
        texts = [(source / f).read_text(encoding="utf-8", errors="replace").strip()
                 for f in LICENSE_FILES if source is not None and (source / f).is_file()]
        text = "\n\n".join(texts) or None
        if text is None:
            sys.exit(f"notices: {key} has no license file")
        repo = meta.get("repository")
        seen[key] = {"license": meta.get("license", "see its text"), "text": text,
                     "repo": repo.get("url") if isinstance(repo, dict) else repo}
        todo += [(dep, where) for dep in sorted(meta.get("dependencies", {}))]
    out = ["## npm packages", "",
           "The npm packages bundled into Termpaper's pages. Each package's source is on npmjs.com under its name and version.",
           ""]
    for key in sorted(seen):
        p = seen[key]
        out += [f"### {key} ({p['license']})", ""]
        if p["repo"]:
            out += [p["repo"], ""]
        out += ["```", p["text"], "```", ""]
    return "\n".join(out)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args()
    text = HEADER + npm() + "\n" + rust()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(text.replace("\r\n", "\n"), encoding="utf-8", newline="\n")
    print(f"notices: {args.out} ({len(text) // 1024} KiB)")
    return 0


if __name__ == "__main__":
    os.chdir(ROOT)
    sys.exit(main())
