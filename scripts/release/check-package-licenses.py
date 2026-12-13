"""Checks that each built package holds Termpaper's license files: LICENSES/'s MIT.txt and Apache-2.0.txt,
THIRD_PARTY_NOTICES.md and the generated THIRD_PARTY_LICENSES.md (scripts/release/notices.py), in a
`licenses` folder (tauri.conf.json, tauri.ship.conf.json), and for the Flatpak in share/licenses/<id> too.

    python scripts/release/check-package-licenses.py <package> [<package> ...]

It lists each package's files without installing it:
  .exe (NSIS)       7-Zip (7z, or 7-Zip's own folder on Windows)
  .msi              the File table, through Windows Installer's COM object (PowerShell)
  .deb              dpkg-deb -c
  .rpm              rpm -qlp
  .AppImage         --appimage-extract into a temporary folder
  .flatpak          flatpak build-import-bundle into a temporary OSTree repository, then ostree ls
  .dmg              hdiutil attach (read only, not shown in the Finder), then the files under it
  .app, a folder    the files under it
Exits 1, naming what is missing, if any package lacks a file; 2 if a package cannot be read.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

FILES = ("MIT.txt", "Apache-2.0.txt", "THIRD_PARTY_NOTICES.md", "THIRD_PARTY_LICENSES.md")
FLATPAK_ID = "io.github.hanoixan.Termpaper"


def run(*args: str, cwd: str | None = None) -> str:
    done = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace", cwd=cwd, check=False)
    if done.returncode != 0:
        raise RuntimeError(f"{' '.join(args[:2])} failed ({done.returncode}): {done.stderr.strip()[:500]}")
    return done.stdout


def files_under(root: Path) -> list[str]:
    return [p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file()]


def seven_zip() -> str:
    found = shutil.which("7z") or shutil.which("7za")
    if found:
        return found
    for base in (os.environ.get("ProgramFiles", ""), os.environ.get("ProgramFiles(x86)", "")):
        candidate = Path(base) / "7-Zip" / "7z.exe"
        if base and candidate.is_file():
            return str(candidate)
    raise RuntimeError("7-Zip is not installed")


def nsis(path: Path) -> list[str]:
    out = run(seven_zip(), "l", "-slt", str(path))
    return [line[len("Path = "):].replace("\\", "/") for line in out.splitlines() if line.startswith("Path = ")]


MSI_LIST = r"""param([string]$Path)
$i = New-Object -ComObject WindowsInstaller.Installer
$d = $i.GetType().InvokeMember('OpenDatabase', 'InvokeMethod', $null, $i, @($Path, 0))
$q = 'SELECT `File`.`FileName`, `Directory`.`DefaultDir` FROM `File`, `Component`, `Directory` ' +
     'WHERE `File`.`Component_` = `Component`.`Component` AND `Component`.`Directory_` = `Directory`.`Directory`'
$v = $d.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $d, @($q))
[void]$v.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $v, $null)
while ($r = $v.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $v, $null)) {
    $f = $r.GetType().InvokeMember('StringData', 'GetProperty', $null, $r, 1)
    $g = $r.GetType().InvokeMember('StringData', 'GetProperty', $null, $r, 2)
    ($g -split '\|')[-1] + '/' + ($f -split '\|')[-1]
}
"""


def msi(path: Path) -> list[str]:
    # The File table names each file (short|long) and the Directory table its folder: the long names of
    # the two tell licenses\MIT.txt from another MIT.txt.
    with tempfile.TemporaryDirectory() as work:
        script = Path(work) / "msi-files.ps1"
        script.write_text(MSI_LIST, encoding="utf-8")
        return run("powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(script),
                   "-Path", str(path.resolve())).splitlines()


def deb(path: Path) -> list[str]:
    return [line.split()[-1].lstrip(".") for line in run("dpkg-deb", "-c", str(path)).splitlines() if line.strip()]


def rpm(path: Path) -> list[str]:
    if shutil.which("rpm"):
        return run("rpm", "-qlp", str(path)).splitlines()
    return rpm_files(path.read_bytes())


def rpm_files(data: bytes) -> list[str]:
    """An .rpm's file list, from its header's DIRNAMES, BASENAMES and DIRINDEXES (where `rpm` is not installed).
    The lead is 96 bytes; then the signature header, padded to 8 bytes; then the main header."""
    def header(at: int) -> tuple[dict[int, tuple[int, int, int]], bytes, int]:
        if data[at:at + 3] != b"\x8e\xad\xe8":
            raise RuntimeError("not an rpm header")
        count, size = int.from_bytes(data[at + 8:at + 12], "big"), int.from_bytes(data[at + 12:at + 16], "big")
        index = at + 16
        tags = {}
        for i in range(count):
            e = data[index + 16 * i:index + 16 * i + 16]
            tags[int.from_bytes(e[0:4], "big")] = (int.from_bytes(e[4:8], "big"), int.from_bytes(e[8:12], "big"),
                                                    int.from_bytes(e[12:16], "big"))
        store = data[index + 16 * count:index + 16 * count + size]
        return tags, store, index + 16 * count + size

    _, _, end = header(96)
    tags, store, _ = header(end + (-end % 8))

    def strings(tag: int) -> list[str]:
        _, offset, count = tags[tag]
        parts = store[offset:].split(b"\0")[:count]
        return [p.decode("utf-8", "replace") for p in parts]

    def ints(tag: int) -> list[int]:
        _, offset, count = tags[tag]
        return [int.from_bytes(store[offset + 4 * i:offset + 4 * i + 4], "big") for i in range(count)]

    if 1117 not in tags:
        return []
    names, dirs, index = strings(1117), strings(1118), ints(1116)
    return [dirs[d] + n for d, n in zip(index, names)]


def appimage(path: Path) -> list[str]:
    with tempfile.TemporaryDirectory() as work:
        image = Path(work) / path.name
        shutil.copy2(path, image)
        image.chmod(0o755)
        run(str(image), "--appimage-extract", cwd=work)
        return files_under(Path(work) / "squashfs-root")


def flatpak(path: Path) -> list[str]:
    with tempfile.TemporaryDirectory() as work:
        repo = str(Path(work) / "repo")
        run("ostree", "init", f"--repo={repo}", "--mode=archive")
        run("flatpak", "build-import-bundle", "--no-update-summary", repo, str(path))
        refs = [r for r in run("ostree", f"--repo={repo}", "refs").splitlines() if r.startswith("app/")]
        if not refs:
            raise RuntimeError("the bundle has no app")
        out = run("ostree", f"--repo={repo}", "ls", "-R", refs[0])
        return [line.split()[-1] for line in out.splitlines() if line.strip()]


def dmg(path: Path) -> list[str]:
    with tempfile.TemporaryDirectory() as mount:
        run("hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", mount, str(path))
        try:
            return files_under(Path(mount))
        finally:
            run("hdiutil", "detach", mount)


def listing(path: Path) -> list[str]:
    name = path.name.lower()
    if path.is_dir():
        return files_under(path)
    for suffix, reader in ((".exe", nsis), (".msi", msi), (".deb", deb), (".rpm", rpm), (".appimage", appimage),
                           (".flatpak", flatpak), (".dmg", dmg)):
        if name.endswith(suffix):
            return reader(path)
    raise RuntimeError("not a package this script knows")


def missing(paths: list[str], flatpak_bundle: bool) -> list[str]:
    """The files `paths` lacks: each of FILES in a `licenses` folder, and for a Flatpak in share/licenses/<id>."""
    norm = ["/" + p.strip("/").replace("\\", "/") for p in paths]
    lacks = [f"licenses/{f}" for f in FILES if not any(p.endswith(f"/licenses/{f}") for p in norm)]
    if flatpak_bundle:
        lacks += [f"share/licenses/{FLATPAK_ID}/{f}" for f in FILES
                  if not any(p.endswith(f"/share/licenses/{FLATPAK_ID}/{f}") for p in norm)]
    return lacks


def main(argv: list[str]) -> int:
    if not argv:
        print(__doc__)
        return 2
    status = 0
    for arg in argv:
        path = Path(arg)
        try:
            paths = listing(path)
        except (RuntimeError, OSError) as err:
            print(f"{path.name}: cannot be read: {err}")
            status = max(status, 2)
            continue
        lacks = missing(paths, path.name.lower().endswith(".flatpak"))
        if lacks:
            print(f"{path.name}: missing {', '.join(lacks)}")
            status = max(status, 1)
        else:
            print(f"{path.name}: ok ({len(FILES)} license files)")
    return status


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
