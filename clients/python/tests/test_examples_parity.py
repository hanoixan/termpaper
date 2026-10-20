"""Each example's Python and C versions send the same messages for the same input (spec 7.2). Needs the C
examples built: examples/c/build.bat or build.sh, which run the same check as examples/c/parity.py."""
from pathlib import Path

import pytest

from example_scenarios import SCENARIOS
from pipe_terminal import c_command, differences, make_media, run_scenario, stale_build


@pytest.fixture(scope="module")
def media(tmp_path_factory):
    folder = tmp_path_factory.mktemp("media")
    make_media(folder)
    return folder


@pytest.mark.parametrize("name", sorted(SCENARIOS))
def test_python_and_c_send_the_same(name, media):
    scenario = SCENARIOS[name]
    if not Path(c_command(scenario["program"])[0]).exists():
        pytest.skip("the C examples are not built: run examples/c/build.bat or build.sh")
    newer = stale_build(scenario["program"])
    assert not newer, f"the C build is older than {newer[0]}: run examples/c/build.bat or build.sh"
    assert differences(run_scenario(scenario, "python", media), run_scenario(scenario, "c", media)) == []


def load_parity():
    import importlib.util
    path = Path(__file__).resolve().parents[3] / "examples" / "c" / "parity.py"
    spec = importlib.util.spec_from_file_location("parity", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("missing", [False, True], ids=["stale", "missing"])
def test_parity_run_alone_refuses_a_stale_or_missing_build(monkeypatch, capsys, missing):
    # Run by hand after an edit, it would report every scenario of a stale build as different.
    from pipe_terminal import c_binary
    parity = load_parity()

    def stale(program):
        if program != "viewer":
            return []
        return [c_binary(program)] if missing else [Path("examples/c/viewer.c")]

    def never(*_):
        raise AssertionError("ran a scenario against a stale build")
    monkeypatch.setattr(parity, "stale_build", stale)
    monkeypatch.setattr(parity, "run_scenario", never)
    assert parity.main() == 1
    err = capsys.readouterr().err
    assert "viewer" in err and "run build.bat/build.sh" in err
    assert ("not built" in err) == missing
