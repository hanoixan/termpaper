import os
import socket
import sys
import threading
import time
from collections import deque
from typing import Callable

ESC = "\x1b"
BEL = "\x07"
SOH = "\x01"
OSC_PREFIX = "7770;"  # After ESC ], expect this prefix for termpaper sequences
SOH_1338_PREFIX = "1338;"  # After SOH, expect this prefix for 1338 sequences


class StdinReader:
    """
    Reads Termpaper input messages from either:
    - TCP side-channel (legacy 7770 mode), or
    - SOH-framed messages on stdin (1338 mode)

    Mode is determined by the TERMPAPER_USE_TCP environment variable.
    Regular keyboard input is buffered for the application.
    """

    def __init__(self, on_osc: Callable[[str], None], _stdin=None, _tcp_port: int | None = None, _client_id: str | None = None, _use_1338: bool | None = None):
        self.on_osc = on_osc
        self.input_buffer: deque[str] = deque()
        self._stdin = _stdin or sys.stdin
        self._stop = threading.Event()
        self._tcp_thread: threading.Thread | None = None
        self._tcp_port = _tcp_port
        self._tcp_socket: socket.socket | None = None
        self._client_id = _client_id

        # Determine mode
        if _use_1338 is not None:
            self._use_1338 = _use_1338
        else:
            self._use_1338 = os.environ.get("TERMPAPER_USE_TCP") is None

        self._stdin_thread = threading.Thread(
            target=self._stdin_read_loop_1338 if self._use_1338 else self._stdin_read_loop,
            daemon=True,
        )

    def start(self) -> None:
        if not self._use_1338:
            # TCP mode: connect to side-channel
            port = self._tcp_port
            if port is None:
                port_str = os.environ.get("TERMPAPER_INPUT_PORT")
                if port_str is not None:
                    port = int(port_str)

            if port is not None:
                self._tcp_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                for attempt in range(20):
                    try:
                        self._tcp_socket.connect(("127.0.0.1", port))
                        break
                    except ConnectionRefusedError:
                        if attempt == 19:
                            raise
                        time.sleep(0.05)
                if self._client_id is not None:
                    self._tcp_socket.sendall(f"{self._client_id}\n".encode())
                self._tcp_thread = threading.Thread(target=self._tcp_read_loop, daemon=True)
                self._tcp_thread.start()

        self._stdin_thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._tcp_socket is not None:
            try:
                self._tcp_socket.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self._tcp_socket.close()

    def _tcp_read_loop(self) -> None:
        """Read newline-delimited messages from TCP socket."""
        buf = b""
        sock = self._tcp_socket
        assert sock is not None
        while not self._stop.is_set():
            try:
                chunk = sock.recv(8192)
                if not chunk:
                    break
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    text = line.decode("utf-8", errors="replace")
                    if text:
                        self.on_osc(text)
            except OSError:
                break

    def _stdin_read_loop(self) -> None:
        """Read stdin character by character, buffering regular input.

        Also recognises OSC 7770 sequences on stdin (for Unix/non-ConPTY
        scenarios where input may arrive via stdin rather than TCP).
        """
        in_osc = False
        osc_buf = ""
        escape_seen = False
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
                        self.on_osc(osc_buf)
                        osc_buf = ""
                        in_osc = False
                    else:
                        osc_buf += ESC + ch
                elif ch == ESC:
                    escape_seen = True
                elif ch == BEL:
                    self.on_osc(osc_buf)
                    osc_buf = ""
                    in_osc = False
                else:
                    osc_buf += ch
            elif reading_osc_id:
                osc_id_buf += ch
                if len(osc_id_buf) == len(OSC_PREFIX):
                    if osc_id_buf == OSC_PREFIX:
                        in_osc = True
                        osc_buf = ""
                    else:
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

    def _read_char_1338(self) -> str | None:
        """Read a single character from stdin, bypassing line buffering.

        On Windows with ConPTY, the console runs with ENABLE_LINE_INPUT by
        default, which makes sys.stdin.read(1) block until CR/LF.  SOH-framed
        messages contain no newline, so they'd never be delivered.  We use
        msvcrt.getch() to bypass line buffering and read each byte immediately.
        """
        if sys.platform == "win32":
            import msvcrt
            try:
                raw = msvcrt.getch()
                if raw == b"\x00" or raw == b"\xe0":
                    # Extended key prefix — consume the second byte and
                    # treat the pair as a single input character.
                    msvcrt.getch()
                    return None  # Discard special keys
                return raw.decode("latin-1")
            except Exception:
                return ""
        else:
            try:
                ch = self._stdin.read(1)
                return ch if ch else ""
            except (IOError, OSError):
                return ""

    def _stdin_read_loop_1338(self) -> None:
        """Read stdin in 1338 mode: scan for SOH-framed messages.

        Format: SOH 1338; <body> BEL

        Non-SOH bytes are regular keyboard input.
        """
        in_soh_frame = False
        soh_buf = ""
        reading_soh_header = False
        soh_header_buf = ""

        while not self._stop.is_set():
            ch = self._read_char_1338()
            if ch is None:
                continue  # Discarded special key
            if ch == "":
                break  # EOF or error

            if in_soh_frame:
                if ch == BEL:
                    # End of SOH frame — deliver body to callback
                    self.on_osc(soh_buf)
                    soh_buf = ""
                    in_soh_frame = False
                else:
                    soh_buf += ch
            elif reading_soh_header:
                soh_header_buf += ch
                if len(soh_header_buf) == len(SOH_1338_PREFIX):
                    if soh_header_buf == SOH_1338_PREFIX:
                        in_soh_frame = True
                        soh_buf = ""
                    else:
                        # Not a 1338 frame — flush SOH + header as input
                        self.input_buffer.append(SOH + soh_header_buf)
                    reading_soh_header = False
                    soh_header_buf = ""
            else:
                if ch == SOH:
                    reading_soh_header = True
                    soh_header_buf = ""
                else:
                    self.input_buffer.append(ch)
