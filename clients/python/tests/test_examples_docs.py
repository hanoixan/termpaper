"""The examples' README (spec 7.5), and imgview.py replaced by the viewer (spec 1)."""
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]


def readme() -> str:
    return (ROOT / "examples" / "README.md").read_text(encoding="utf-8")


@pytest.mark.parametrize("name", ["viewer", "rogue", "player", "banner", "echo", "drop", "resume", "calc",
                                  "cube", "sysmon", "lantern", "edit"])
def test_each_example_has_a_section_with_both_languages_its_rfc_sections_and_a_gif_slot(name):
    section = readme().split(f"\n## {name}\n")[1].split("\n## ")[0]
    assert f"python examples/{name}.py" in section
    assert f"examples/c/out/{name}" in section
    assert "RFC" in section and "GIF" in section


def test_the_readme_has_the_live_checklist():
    checks = readme().split("\n## Live checks\n")[1]
    for word in ("WSL", "PowerShell", "Ctrl+Z", "fg", "Deny", "Windows Terminal", "never freezes empty",
                 "normal launch", "é", "paused"):
        assert word in checks


def test_the_docs_have_no_control_characters():
    for doc in ("README.md", "examples/README.md", "examples/canvas/README.md"):
        text = (ROOT / doc).read_text(encoding="utf-8")
        assert not [c for c in text if ord(c) < 32 and c not in "\n\t"], doc


def test_imgview_is_gone_and_nothing_points_at_it():
    assert not (ROOT / "examples" / "imgview.py").exists()
    for doc in ("README.md", "examples/canvas/README.md", "examples/README.md"):
        assert "imgview" not in (ROOT / doc).read_text(encoding="utf-8"), doc
