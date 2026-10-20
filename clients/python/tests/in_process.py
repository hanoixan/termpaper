"""Runs an example program on a thread of this process against a FakeTerminal (spec 7.1), for what needs
the client's insides: a resume after Ctrl+Z, which a child process on Windows cannot be given."""
from __future__ import annotations

import base64
import json
import queue
import runpy
import sys
import threading
import time
import traceback
from pathlib import Path

import termpaper
from fake_terminal import FakeTerminal

EXAMPLES = Path(__file__).resolve().parents[3] / "examples"


class Keys:
    """The program's stdin: read(1) blocks until the test types something."""

    def __init__(self) -> None:
        self._chars: queue.Queue = queue.Queue()

    def read(self, n: int = 1) -> str:
        return self._chars.get()

    def type(self, text: str) -> None:
        for ch in text:
            self._chars.put(ch)


class Screen(FakeTerminal):
    """The terminal, and the program's stdout: keeps everything written, in order."""

    def __init__(self, consent: str = "y") -> None:
        super().__init__(consent)
        self.raw = ""
        self._lock = threading.RLock()

    def write(self, s: str) -> None:
        with self._lock:
            self.raw += s
            super().write(s)


class InProcess:
    def __init__(self, monkeypatch, script, *args: str, consent: str = "y") -> None:
        monkeypatch.syspath_prepend(str(EXAMPLES))
        import _shared
        self.screen, self.keys, self.tp, self.code = Screen(consent), Keys(), None, None
        self.error: str | None = None  # the traceback, when the program raised
        run = self

        class FakeTermpaper(termpaper.Termpaper):
            def __init__(self, interactive=True, **kwargs):
                run.screen.client = self
                run.tp = self
                super().__init__(interactive, out=run.screen, stdin=run.keys, heartbeat=None)

        monkeypatch.setattr(_shared, "Termpaper", FakeTermpaper)
        monkeypatch.setattr(sys, "stdout", self.screen)
        path = Path(script) if Path(script).is_absolute() else EXAMPLES / script
        monkeypatch.setattr(sys, "argv", [str(path), *args])
        self._thread = threading.Thread(target=self._main, args=(str(path),), daemon=True)
        self._thread.start()

    def _main(self, path: str) -> None:
        try:
            runpy.run_path(path, run_name="__main__")
            self.code = 0
        except SystemExit as end:
            self.code = end.code if isinstance(end.code, int) else 0 if end.code is None else 1
        except BaseException:
            self.error = traceback.format_exc()
            self.code = 1

    def wait_for(self, text: str, start: int = 0, timeout: float = 5.0) -> int:
        """Where `text` was written, at or after `start`."""
        deadline = time.monotonic() + timeout
        while (at := self.screen.raw.find(text, start)) < 0:
            if time.monotonic() > deadline:
                raise AssertionError(f"never wrote {text!r}; "
                                     f"the end of its output: {self.screen.raw[-1500:]!r}")
            time.sleep(0.01)
        return at

    # event, resume and lapse reach into termpaper.client.Termpaper's private state (_frame, _k,
    # _suspended, _resumed, _service, _beat) to play what its reader, signal handlers and heartbeat
    # thread would: a change to those in client.py must be made here too.

    def event(self, v: int, name: str, data) -> None:
        if self.tp is None or self.tp._k is None:
            raise RuntimeError(f"no live scope to send the {name!r} event to")
        payload = base64.b64encode(json.dumps({"name": name, "data": data}).encode("utf-8")).decode("ascii")
        self.tp._frame(f"x;k={self.tp._k};v={v}:{payload}")

    def resume(self) -> None:
        """Ctrl+Z, then fg: the scope ended at the stop, and the service thread rebuilds
        (B3 spec 1.4)."""
        tp = self.tp
        tp._k = None
        tp._suspended = True
        tp._resumed.set()
        tp._service()

    def lapse(self) -> None:
        """The scope lapsed: the heartbeat hears it and rebuilds, and the old pages are still there."""
        self.screen.lapsed = True
        self.tp._beat()
        self.tp._service()

    def finish(self, timeout: float = 5.0) -> int:
        self._thread.join(timeout)
        end = self.screen.raw[-1500:]
        assert not self._thread.is_alive(), f"still running; the end of its output: {end!r}"
        assert self.error is None, f"the program raised:\n{self.error}\nthe end of its output: {end!r}"
        return self.code
