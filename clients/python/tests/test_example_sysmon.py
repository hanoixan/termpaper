"""sysmon.py against a fake terminal over its pipes (spec 5, 7.1), its readings from a file (--samples)."""
import json

import pytest

from example_scenarios import PAGE_UP
from pipe_terminal import python_command, run


def sysmon_run(*args, **kwargs):
    return run(python_command("sysmon") + list(args), kwargs.pop("steps", ()), **kwargs)


def sent(result):
    return [(m["name"], m["data"]) for m in (json.loads(item[3]) for item in result.items
                                             if item[0] == "msg" and item[1] == "x")]


@pytest.fixture
def samples(tmp_path):
    path = tmp_path / "samples.txt"
    path.write_bytes(b"12.5 40\r\n\n7 41.3\n100 0.0\n")
    return str(path)


def test_each_reading_goes_to_a_page_removed_at_the_end_and_the_pane_width_is_subscribed(samples):
    r = sysmon_run("--interval", "10", "--samples", samples)
    assert r.code == 0, r.err
    assert r.heads == ["sc;k=KEY1;h;bc=TOKEN1", "mq;h=q1;r;c;cw;ch;dpr", "c;k=1;i=0;cb=4;l=r", "ms;k=1;h=q2;c",
                       *["x;k=1;i=0"] * 3, "sc;k=1;x"]
    assert sent(r) == [("sample", {"sample": s, "keep": 80}) for s in ([125, 400], [70, 413], [1000, 0])]
    assert r.text == "\n" * 5 + "Stopped after 3 readings.\r\n"


def test_the_history_keeps_one_reading_a_column_at_least_ten(samples):
    r = sysmon_run("--interval", "10", "--count", "1", "--samples", samples, meta="r=24;c=4;cw=8;ch=16;dpr=1")
    assert sent(r) == [("sample", {"sample": [125, 400], "keep": 10})]
    assert r.text.endswith("Stopped after 1 reading.\r\n")


def test_a_loaded_page_is_sent_the_whole_history(samples):
    r = sysmon_run("--interval", "1500", "--samples", samples,
                   steps=[PAGE_UP, ("until", "\x1b]1533;x;"), ("item-event", 0, "@loaded", {}),
                          ("until", "\x1b]1533;x;"), ("keys", "q")])
    assert r.code == 0, r.err
    assert sent(r) == [("sample", {"sample": [125, 400], "keep": 80}),
                       ("history", {"samples": [[125, 400]], "keep": 80})]


def test_it_stops_when_the_terminal_ends_its_item(samples):
    r = sysmon_run("--interval", "60000", "--samples", samples, steps=[PAGE_UP, ("end", 0)])
    assert (r.code, r.heads[-1], r.text) == (0, "sc;k=1;x", "\n" * 5 + "Stopped after 0 readings.\r\n")


def test_without_consent_each_reading_prints_as_text(samples):
    r = sysmon_run("--interval", "10", "--samples", samples, consent="n")
    assert (r.code, r.heads) == (0, ["sc;k=KEY1;h;bc=TOKEN1"])
    assert r.text == ("cpu  12.5%  memory  40.0%\r\ncpu   7.0%  memory  41.3%\r\ncpu 100.0%  memory   0.0%\r\n"
                      "Stopped after 3 readings.\r\n")


def test_this_machines_readings_without_consent():
    r = sysmon_run("--interval", "50", "--count", "2", consent="n")
    assert r.code == 0, r.err
    lines = r.text.split("\r\n")
    assert len(lines) == 4 and lines[2] == "Stopped after 2 readings." and lines[3] == ""
    for line in lines[:2]:
        cpu, memory = line.split("  memory ")
        assert cpu.startswith("cpu ") and 0 <= float(cpu[4:].strip(" %")) <= 100
        assert 0 < float(memory.strip(" %")) <= 100


@pytest.mark.parametrize("content, message", [
    (b"10 20\n30\n", "line 2: expected two percents (0 to 100)"),
    (b"10 20 30\n", "line 1: expected two percents (0 to 100)"),
    (b"100.1 0\n", "line 1: expected two percents (0 to 100)"),
    (b"5.25 0\n", "line 1: expected two percents (0 to 100)"),
    (b"-1 0\n", "line 1: expected two percents (0 to 100)"),
])
def test_a_bad_samples_file(tmp_path, content, message):
    path = tmp_path / "s.txt"
    path.write_bytes(content)
    r = sysmon_run("--samples", str(path))
    assert (r.code, r.err, r.heads) == (1, f"sysmon: {path}, {message}\n", [])


@pytest.mark.parametrize("args, message", [
    (["--interval", "9"], "--interval must be 10 to 60000 (milliseconds)"),
    (["--count", "0"], "--count must be 1 to 999999999"),
    (["--samples"], "--samples needs a value"),
    (["--samples", "no-such-file.txt"], "cannot read no-such-file.txt"),
    (["now"], "unknown argument now"),
])
def test_bad_arguments(args, message):
    r = sysmon_run(*args)
    assert (r.code, r.err, r.heads, r.text) == (1, f"sysmon: {message}\n", [], "")


def test_help():
    r = sysmon_run("--help")
    assert (r.code, r.heads) == (0, []) and r.text.startswith("usage: sysmon [--interval MS] [--count N] [--samples FILE]\n")


def _sysmon_module():
    import importlib.util
    from pathlib import Path
    root = Path(__file__).resolve().parents[3]
    spec = importlib.util.spec_from_file_location("sysmon_under_test", root / "examples" / "sysmon.py")
    module = importlib.util.module_from_spec(spec)
    import sys
    sys.path.insert(0, str(root / "examples"))
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("meminfo, tenths", [
    # A kernel that says what is available
    ("MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 400 kB\nCached: 200 kB\n", 600),
    # WSL 1 (and kernels before 3.14): no MemAvailable, so free plus the caches it could take back
    ("MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 200 kB\nSwapCached: 70 kB\nSReclaimable: 50 kB\n", 600),
])
def test_memory_in_use_from_proc_meminfo(monkeypatch, meminfo, tenths):
    import io
    sysmon = _sysmon_module()
    monkeypatch.setattr(sysmon.sys, "platform", "linux")
    monkeypatch.setattr(sysmon, "open", lambda *a, **k: io.StringIO(meminfo), raising=False)
    assert sysmon.memory_tenths() == tenths
