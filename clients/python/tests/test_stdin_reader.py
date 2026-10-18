import io
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from termpaper.stdin_reader import StdinReader


def read_all(text):
    frames = []
    reader = StdinReader(frames.append, stdin=io.StringIO(text))
    reader.start()
    for _ in range(100):
        if not reader._thread.is_alive():
            break
        time.sleep(0.01)
    return frames


def test_frames_are_extracted_and_keys_dropped():
    assert read_all("ab\x011338;hr;k=1\x07cd\x011338;x;k=1;i=0:e30=\x07") == ["hr;k=1", "x;k=1;i=0:e30="]


def test_non_matching_soh_is_ignored():
    assert read_all("\x01xyz\x011338;sr;k=a\x07") == ["sr;k=a"]


def test_soh_inside_a_broken_header_restarts_it():
    assert read_all("\x0113\x011338;hb\x07") == ["hb"]


@pytest.mark.skipif(sys.platform != "win32", reason="Windows stdin reader shutdown")
def test_exit_with_blocked_reader_does_not_abort_interpreter():
    # stdin stays open and is never written: the reader thread stays blocked in a read.
    src = str(Path(__file__).resolve().parents[1] / "src")
    child = """
import time
from termpaper.stdin_reader import StdinReader
r = StdinReader(lambda b: None)
r.start()
time.sleep(0.3)
r.stop()
"""
    env = dict(os.environ, PYTHONPATH=src)
    p = subprocess.Popen([sys.executable, "-c", child], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    try:
        # Not communicate(): it closes stdin, which would end the blocked read.
        p.wait(timeout=30)
        err = p.stderr.read()
    finally:
        p.stdin.close()
        p.stdout.close()
        p.stderr.close()
    assert b"Fatal Python error" not in err
    assert p.returncode == 0


@pytest.mark.skipif(sys.platform != "win32", reason="the Windows branch reads sys.stdin.buffer.raw")
def test_a_stdin_without_a_raw_stream_is_still_read(monkeypatch):
    # e.g. a stdin replaced by a TextIOWrapper over BytesIO, whose buffer has no .raw
    monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(b"ab\x011338;sr;k=a\x07")))
    monkeypatch.setattr(StdinReader, "reapply_raw_mode", lambda self: None)
    monkeypatch.setattr(StdinReader, "_restore", lambda self: None)
    errors = []
    monkeypatch.setattr("threading.excepthook", lambda args: errors.append(args.exc_type))
    frames = []
    reader = StdinReader(frames.append)
    reader.start()
    reader._thread.join(2)
    assert errors == []
    assert frames == ["sr;k=a"]
