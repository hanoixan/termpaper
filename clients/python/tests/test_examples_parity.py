"""Each example's Python and C versions send the same messages for the same input (spec 7.2). Needs the C
examples built: examples/c/build.bat or build.sh, which run the same check as examples/c/parity.py."""
from pathlib import Path

import pytest

from example_scenarios import SCENARIOS
from pipe_terminal import c_command, differences, make_media, run_scenario


@pytest.fixture(scope="module")
def media(tmp_path_factory):
    folder = tmp_path_factory.mktemp("media")
    make_media(folder)
    return folder


@pytest.mark.parametrize("name", sorted(SCENARIOS))
def test_python_and_c_send_the_same(name, media):
    scenario = SCENARIOS[name]
    if not Path(c_command(scenario["program"])[0]).exists():
        pytest.skip("build the C examples first: examples/c/build.bat or build.sh")
    assert differences(run_scenario(scenario, "python", media), run_scenario(scenario, "c", media)) == []
