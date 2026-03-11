import ctypes
import os
import socket
import sys
import threading
import time
from collections import deque
from typing import Callable

from .protocol import ESC, BEL, SOH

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
        self.input_buffer: deque[str] = deque(maxlen=4096)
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

        self._old_console_mode: int | None = None
        self._old_termios: list | None = None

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
        self._restore_console_mode()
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

    def _setup_console_raw_mode(self) -> None:
        """Put stdin into character-at-a-time mode.

        On Windows: disable ENABLE_LINE_INPUT and ENABLE_ECHO_INPUT while
        keeping ENABLE_PROCESSED_INPUT so Ctrl+C generates SIGINT.

        On Unix: set cbreak mode via termios — disables canonical buffering
        and echo while preserving signal generation (ISIG).  Without this,
        stdin.read(1) blocks until a newline in canonical mode, which never
        arrives for SOH-framed messages.
        """
        if sys.platform != "win32":
            try:
                import termios
                import tty
                fd = sys.stdin.fileno()
                self._old_termios = termios.tcgetattr(fd)
                tty.setcbreak(fd)
            except (ImportError, termios.error, OSError):
                pass
            return
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        STD_INPUT_HANDLE = ctypes.c_ulong(-10 & 0xFFFFFFFF)
        handle = kernel32.GetStdHandle(STD_INPUT_HANDLE)
        mode = ctypes.c_ulong()
        if not kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
            return
        self._old_console_mode = mode.value
        ENABLE_LINE_INPUT = 0x0002
        ENABLE_ECHO_INPUT = 0x0004
        new_mode = mode.value & ~ENABLE_LINE_INPUT & ~ENABLE_ECHO_INPUT
        kernel32.SetConsoleMode(handle, ctypes.c_ulong(new_mode))

    def reapply_raw_mode(self) -> None:
        """Re-apply cbreak/raw mode after it has been reset (e.g. by shell during suspend)."""
        self._setup_console_raw_mode()

    def _restore_console_mode(self) -> None:
        """Restore the original console/terminal mode."""
        if sys.platform != "win32":
            if self._old_termios is not None:
                try:
                    import termios
                    termios.tcsetattr(sys.stdin.fileno(), termios.TCSADRAIN, self._old_termios)
                except (ImportError, termios.error, OSError):
                    pass
                self._old_termios = None
            return
        if self._old_console_mode is None:
            return
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        STD_INPUT_HANDLE = ctypes.c_ulong(-10 & 0xFFFFFFFF)
        handle = kernel32.GetStdHandle(STD_INPUT_HANDLE)
        kernel32.SetConsoleMode(handle, ctypes.c_ulong(self._old_console_mode))
        self._old_console_mode = None

    def _read_char_1338(self) -> str | None:
        """Read a single character from stdin.

        Console mode has been configured by _setup_console_raw_mode() so that
        reads return per-character and Ctrl+C flows through ConPTY normally.
        """
        try:
            if sys.platform == "win32":
                raw = sys.stdin.buffer.read(1)
                if not raw:
                    return ""
                return raw.decode("latin-1")
            else:
                ch = self._stdin.read(1)
                return ch if ch else ""
        except (IOError, OSError):
            time.sleep(0.05)  # Back off on error (e.g. EIO when backgrounded)
            return None        # None = retry, not EOF

    def _stdin_read_loop_1338(self) -> None:
        """Read stdin in 1338 mode: scan for SOH-framed messages.

        Format: SOH 1338; <body> BEL

        Non-SOH bytes are regular keyboard input.
        """
        self._setup_console_raw_mode()
        try:
            self._stdin_read_loop_1338_inner()
        finally:
            self._restore_console_mode()

    def _stdin_read_loop_1338_inner(self) -> None:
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
