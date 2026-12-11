import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))


def pytest_configure(config):
    """The vectors come from the spec/ submodule (termpaper-rfc); say so plainly when it is missing."""
    if not (Path(__file__).resolve().parents[3] / "spec" / "vectors" / "wire.json").is_file():
        raise pytest.UsageError("spec/ (the termpaper-rfc submodule) is not checked out: run git submodule update --init")


@pytest.fixture(autouse=True)
def _no_real_job_control(monkeypatch):
    """A Termpaper made in a test takes neither this process's SIGTSTP and SIGCONT nor a service
    thread that would race the test's own _service() calls. Job control tests install it themselves."""
    from termpaper import client
    monkeypatch.setattr(client, "_SIGTSTP", None)
    monkeypatch.setattr(client, "_SIGCONT", None)
