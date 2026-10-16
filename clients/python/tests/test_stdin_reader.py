import io
import time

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
