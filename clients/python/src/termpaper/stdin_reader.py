import os
import socket
import sys
import threading
import time
from collections import deque
from typing import Callable

ESC = "\x1b"
BEL = "\x07"
OSC_PREFIX = "7770;"  # After ESC ], expect this prefix for termpaper sequences


class StdinReader:
    """
    Reads Termpaper input messages from a TCP side-channel (localhost socket)
    and regular keyboard input from stdin.

    The TCP port is provided by the Termpaper host via the TERMPAPER_INPUT_PORT
    environment variable.  Messages arrive newline-delimited over TCP and are
    delivered to the on_osc callback.  Regular stdin input is buffered for the
    application.
    """

    def __init__(self, on_osc: Callable[[str], None], _stdin=None, _tcp_port: int | None = None, _client_id: str | None = None):
        self.on_osc = on_osc
        self.input_buffer: deque[str] = deque()
        self._stdin = _stdin or sys.stdin
        self._stop = threading.Event()
        self._stdin_thread = threading.Thread(target=self._stdin_read_loop, daemon=True)
        self._tcp_thread: threading.Thread | None = None
        self._tcp_port = _tcp_port
        self._tcp_socket: socket.socket | None = None
        self._client_id = _client_id

    def start(self) -> None:
        # Determine TCP port from explicit param or environment
        port = self._tcp_port
        if port is None:
            port_str = os.environ.get("TERMPAPER_INPUT_PORT")
            if port_str is not None:
                port = int(port_str)

        if port is not None:
            self._tcp_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            # Retry connection — the Rust accept thread may not be scheduled yet
            for attempt in range(20):
                try:
                    self._tcp_socket.connect(("127.0.0.1", port))
                    break
                except ConnectionRefusedError:
                    if attempt == 19:
                        raise
                    time.sleep(0.05)
            # Send client ID handshake before starting the read thread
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
