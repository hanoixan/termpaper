import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))


@pytest.fixture(autouse=True)
def _no_real_job_control(monkeypatch):
    """A Termpaper made in a test takes neither this process's SIGTSTP and SIGCONT nor a service
    thread that would race the test's own _service() calls. Job control tests install it themselves."""
    from termpaper import client
    monkeypatch.setattr(client, "_SIGTSTP", None)
    monkeypatch.setattr(client, "_SIGCONT", None)
