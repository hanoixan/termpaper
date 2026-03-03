import sys
import threading
from collections import deque
from typing import Callable

ESC = "\x1b"
BEL = "\x07"
OSC_PREFIX = "7770;"  # After ESC ], expect this prefix for termpaper sequences


class StdinReader:
    """
    Reads stdin in a background thread, separating Termpaper OSC 7770
    sequences from regular input. Termpaper sequences are delivered to
    a callback; regular input is buffered for the application.
    """

    def __init__(self, on_apc: Callable[[str], None], _stdin=None):
        self.on_apc = on_apc
        self.input_buffer: deque[str] = deque()
        self._stdin = _stdin or sys.stdin
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._read_loop, daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _read_loop(self) -> None:
        """Read stdin character by character, extracting OSC 7770 sequences."""
        in_osc = False
        osc_buf = ""
        escape_seen = False
        # After ESC ], accumulate chars to check for "7770;" prefix
        reading_osc_id = False
        osc_id_buf = ""

        while not self._stop.is_set():
            try:
                ch = self._stdin.read(1)
                if not ch:
                    break  # EOF
            except (IOError, OSError):
                break

            if in_osc:
                if escape_seen:
                    escape_seen = False
                    if ch == "\\":
                        # ST (ESC \) terminates OSC
                        self.on_apc(osc_buf)
                        osc_buf = ""
                        in_osc = False
                    else:
                        osc_buf += ESC + ch
                elif ch == ESC:
                    escape_seen = True
                elif ch == BEL:
                    # BEL terminates OSC
                    self.on_apc(osc_buf)
                    osc_buf = ""
                    in_osc = False
                else:
                    osc_buf += ch
            elif reading_osc_id:
                osc_id_buf += ch
                if len(osc_id_buf) == len(OSC_PREFIX):
                    if osc_id_buf == OSC_PREFIX:
                        # It's our OSC 7770
                        in_osc = True
                        osc_buf = ""
                    else:
                        # Not our OSC, flush accumulated chars
                        self.input_buffer.append(ESC + "]" + osc_id_buf)
                    reading_osc_id = False
                    osc_id_buf = ""
            else:
                if escape_seen:
                    escape_seen = False
                    if ch == "]":
                        reading_osc_id = True
                        osc_id_buf = ""
                    else:
                        self.input_buffer.append(ESC + ch)
                elif ch == ESC:
                    escape_seen = True
                else:
                    self.input_buffer.append(ch)
