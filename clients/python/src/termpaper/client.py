import atexit
import json
import sys
import threading
import uuid
from typing import Any, Callable, Optional
from .protocol import encode_osc, parse_osc, is_1338_mode, encode_1338, parse_1338
from .transport import send_chunked, send_chunked_1338
from .stdin_reader import StdinReader


class Termpaper:
    """High-level client for the Termpaper OSC protocol."""

    def __init__(self):
        self._handle_counter = 0
        self._client_id = uuid.uuid4().hex[:8]
        self._listeners: dict[str, list[Callable]] = {}
        self._pending_responses: dict[str, tuple[threading.Event, dict | None]] = {}

        self._rows = 0
        self._last_html: str | None = None
        self._last_rows: int = 0
        self._last_lifetime: str = 'inf'

        # 1338 mode state
        self._use_1338 = is_1338_mode()
        self._channel_id_counter = 0
        self._active_channel: int | None = None
        self._pending_channels: dict[int, threading.Event] = {}
        self._pending_metadata: dict[str, tuple[threading.Event, dict | None]] = {}

        self._stdin_reader = StdinReader(
            on_osc=self._handle_incoming_osc,
            _client_id=self._client_id,
            _use_1338=self._use_1338,
        )
        self._reader_started = False
        self._running = False
        atexit.register(self._on_exit)

    def _on_exit(self):
        try:
            self.close()
        except Exception:
            pass

    def _ensure_reader_started(self) -> None:
        """Start the stdin reader if it hasn't been started yet.

        In 1338 mode, the reader must be running before any request/response
        exchange (e.g. channel handshake, metadata query) so it can receive
        the response on stdin.
        """
        if not self._reader_started:
            self._stdin_reader.start()
            self._reader_started = True

    def _next_handle(self) -> str:
        self._handle_counter = (self._handle_counter + 1) % (2**32)
        return str(self._handle_counter)

    def _next_channel_id(self) -> int:
        cid = self._channel_id_counter
        self._channel_id_counter = (self._channel_id_counter + 1) % 256
        return cid

    def set_content(self, html: str, rows: int = 10, lifetime: str = 'inf') -> str:
        """Set iframe HTML content. Returns handle ID.

        Args:
            html: The HTML content to display.
            rows: Number of terminal rows to reserve.
            lifetime: Content lifetime - 'inf' (persists until dismissed) or
                      'con' (removed when channel ends). Default: 'inf'.
        """
        if self._use_1338:
            return self._set_content_1338(html, rows, lifetime)

        h = self._next_handle()
        send_chunked({"a": "set", "h": h, "cid": self._client_id, "r": str(rows)}, html)
        sys.stdout.write('\n' * rows)
        sys.stdout.flush()
        self._rows = rows
        self._last_html = html
        self._last_rows = rows
        self._last_lifetime = lifetime
        return h

    def _set_content_1338(self, html: str, rows: int, lifetime: str = 'inf') -> str:
        """Set content using 1338 protocol with channel handshake."""
        self._ensure_reader_started()
        channel_id = self._next_channel_id()

        # Start channel
        event = threading.Event()
        self._pending_channels[channel_id] = event
        osc = encode_1338("s", {"i": str(channel_id)})
        sys.stdout.write(osc)
        sys.stdout.flush()

        # Wait for ready response
        if not event.wait(2.0):
            self._pending_channels.pop(channel_id, None)
            raise TimeoutError("Timed out waiting for channel ready response")
        self._pending_channels.pop(channel_id, None)

        self._active_channel = channel_id

        # Send content bound to channel
        kvs = {"h": str(rows), "i": str(channel_id), "lt": lifetime}
        send_chunked_1338("c", kvs, html)
        sys.stdout.write('\n' * rows)
        sys.stdout.flush()
        self._rows = rows
        self._last_html = html
        self._last_rows = rows
        self._last_lifetime = lifetime
        return str(channel_id)

    def send(self, name: str, data: Any) -> None:
        """Send a named event with JSON payload to the iframe."""
        if self._use_1338:
            self._send_1338(name, data)
            return

        payload = json.dumps(data)
        osc = encode_osc({"a": "event", "n": name}, payload)
        sys.stdout.write(osc)
        sys.stdout.flush()

    def _send_1338(self, name: str, data: Any) -> None:
        """Send event via 1338 channel."""
        if self._active_channel is None:
            return
        payload = json.dumps({"name": name, "data": data})
        osc = encode_1338("x", {"i": str(self._active_channel)}, payload)
        sys.stdout.write(osc)
        sys.stdout.flush()

    def on(self, name: str, callback: Callable | None = None):
        """
        Register handler for named events from the iframe.
        Can be used as a decorator: @tp.on('click')
        """

        def decorator(fn: Callable) -> Callable:
            if name not in self._listeners:
                self._listeners[name] = []
            self._listeners[name].append(fn)
            return fn

        if callback is not None:
            decorator(callback)
            return callback
        return decorator

    def off(self, name: str, callback: Callable) -> None:
        """Remove an event handler."""
        if name in self._listeners:
            self._listeners[name] = [
                cb for cb in self._listeners[name] if cb is not callback
            ]

    def get_window_size(self, timeout: float = 5.0) -> dict:
        """Query the terminal window size. Returns {"widthPx": N, "heightPx": N}."""
        if self._use_1338:
            return self._get_window_size_1338(timeout)

        h = self._next_handle()
        event = threading.Event()
        self._pending_responses[h] = (event, None)
        osc = encode_osc({"a": "size", "h": h})
        sys.stdout.write(osc)
        sys.stdout.flush()
        if not event.wait(timeout):
            self._pending_responses.pop(h, None)
            raise TimeoutError("Timed out waiting for size response")
        _, result = self._pending_responses.pop(h)
        return result

    def _get_window_size_1338(self, timeout: float) -> dict:
        """Query window size via mq/mr."""
        self._ensure_reader_started()
        h = self._next_handle()
        event = threading.Event()
        self._pending_metadata[h] = (event, None)
        # wh and ww are valueless flags requesting height and width
        osc = encode_1338("mq", {"h": h, "wh": True, "ww": True})
        sys.stdout.write(osc)
        sys.stdout.flush()
        if not event.wait(timeout):
            self._pending_metadata.pop(h, None)
            raise TimeoutError("Timed out waiting for metadata response")
        _, result = self._pending_metadata.pop(h)
        return result

    def close(self) -> None:
        """Close and remove the iframe."""
        if self._use_1338:
            self._close_1338()
            return

        osc = encode_osc({"a": "close"})
        erase = f'\x1b[{self._rows}A\x1b[J' if self._rows > 0 else ''
        sys.stdout.write(osc + erase)
        sys.stdout.flush()
        self._rows = 0

    def _close_1338(self) -> None:
        """Close via 1338 channel."""
        if self._active_channel is not None:
            osc = encode_1338("e", {"i": str(self._active_channel)})
            sys.stdout.write(osc)
            sys.stdout.flush()
            self._active_channel = None
            self._rows = 0

    def _rebuild(self) -> None:
        """Rebuild the iframe with the last content and fire ready listeners."""
        if self._last_html is not None:
            self.set_content(self._last_html, self._last_rows, lifetime=self._last_lifetime)
            for cb in self._listeners.get("ready", []):
                try:
                    cb(None)
                except Exception:
                    pass

    def _setup_tstp_handler(self) -> Optional[Callable]:
        """Install SIGTSTP handler for suspend/resume. Returns cleanup fn or None."""
        if sys.platform == "win32":
            return None
        import os
        import signal

        def _on_tstp(*_):
            self.close()
            sys.stdout.flush()
            signal.signal(signal.SIGTSTP, signal.SIG_DFL)
            os.kill(os.getpid(), signal.SIGTSTP)
            # ---- process stopped, resumes here ----
            signal.signal(signal.SIGTSTP, _on_tstp)
            # If backgrounded (bg), keep stopping until truly foregrounded
            try:
                while os.tcgetpgrp(sys.stdin.fileno()) != os.getpgrp():
                    signal.signal(signal.SIGTSTP, signal.SIG_DFL)
                    os.kill(os.getpid(), signal.SIGTSTP)
                    signal.signal(signal.SIGTSTP, _on_tstp)
            except OSError:
                pass
            # Restore raw mode (shell reset it during suspend)
            if self._use_1338:
                self._stdin_reader.reapply_raw_mode()
            self._rebuild()

        prev = signal.getsignal(signal.SIGTSTP)
        signal.signal(signal.SIGTSTP, _on_tstp)
        return lambda: signal.signal(signal.SIGTSTP, prev)

    def run(self) -> None:
        """Start the blocking event loop (reads stdin for responses/events)."""
        import signal
        import time

        self._running = True
        prev_handler = signal.getsignal(signal.SIGINT)
        signal.signal(signal.SIGINT, lambda *_: setattr(self, '_running', False))

        cleanup_tstp = self._setup_tstp_handler()
        self._ensure_reader_started()
        try:
            while self._running:
                time.sleep(0.05)
        except KeyboardInterrupt:
            pass
        finally:
            signal.signal(signal.SIGINT, prev_handler)
            if cleanup_tstp:
                cleanup_tstp()
            self._stdin_reader.stop()

    async def run_async(self) -> None:
        """Async version of run() for asyncio integration."""
        import asyncio

        self._running = True

        cleanup_tstp = self._setup_tstp_handler()
        self._ensure_reader_started()
        try:
            while self._running:
                await asyncio.sleep(0.05)
        except asyncio.CancelledError:
            pass
        finally:
            if cleanup_tstp:
                cleanup_tstp()
            self._stdin_reader.stop()

    @staticmethod
    def decode_drop(data: dict) -> tuple[str, bytes]:
        """Decode a drop event payload into (filename, file_bytes)."""
        import base64
        return data['name'], base64.b64decode(data['data'])

    def _handle_incoming_osc(self, raw: str) -> None:
        """Handle an incoming message (from TCP or SOH stdin)."""
        if self._use_1338:
            self._handle_incoming_1338(raw)
        else:
            self._handle_incoming_7770(raw)

    def _handle_incoming_7770(self, raw: str) -> None:
        """Handle a 7770 message received from TCP/stdin."""
        body = raw[1:] if raw.startswith("T") else raw
        params, payload = parse_osc(body)

        action = params.get("a")
        if action == "input":
            name = params.get("n", "")
            data = json.loads(payload) if payload else None
            for cb in self._listeners.get(name, []):
                cb(data)
        elif action == "resp":
            handle = params.get("h")
            if handle and handle in self._pending_responses:
                event, _ = self._pending_responses[handle]
                data = json.loads(payload) if payload else None
                self._pending_responses[handle] = (event, data)
                event.set()
        elif action == "ack":
            pass

    def _handle_incoming_1338(self, raw: str) -> None:
        """Handle a 1338 message body received from SOH-framed stdin."""
        try:
            cmd, kvs, payload = parse_1338(raw)

            if cmd == "r":
                # Ready response for channel start
                channel_id = int(kvs.get("i", -1))
                accepted = kvs.get("y") is True
                if accepted and channel_id in self._pending_channels:
                    self._pending_channels[channel_id].set()

            elif cmd == "x":
                # Transmit on channel — event from iframe
                if payload:
                    parsed = json.loads(payload)
                    name = parsed.get("name", "")
                    data = parsed.get("data")
                    for cb in self._listeners.get(name, []):
                        cb(data)

            elif cmd == "mr":
                # Metadata response
                handle = kvs.get("h")
                if isinstance(handle, str) and handle in self._pending_metadata:
                    result = {}
                    if "wh" in kvs and isinstance(kvs["wh"], str):
                        result["heightPx"] = int(kvs["wh"])
                    if "ww" in kvs and isinstance(kvs["ww"], str):
                        result["widthPx"] = int(kvs["ww"])
                    event, _ = self._pending_metadata[handle]
                    self._pending_metadata[handle] = (event, result)
                    event.set()

            elif cmd == "e":
                # End channel from terminal side
                channel_id_str = kvs.get("i")
                if isinstance(channel_id_str, str):
                    channel_id = int(channel_id_str)
                    if self._active_channel == channel_id:
                        self._active_channel = None
        except (ValueError, KeyError, json.JSONDecodeError):
            return  # drop malformed messages
