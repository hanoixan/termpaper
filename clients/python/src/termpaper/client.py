import atexit
import json
import sys
import threading
import uuid
from typing import Any, Callable
from .protocol import encode_osc, parse_osc
from .transport import send_chunked
from .stdin_reader import StdinReader


class Termpaper:
    """High-level client for the Termpaper OSC protocol."""

    def __init__(self):
        self._handle_counter = 0
        self._client_id = uuid.uuid4().hex[:8]
        self._listeners: dict[str, list[Callable]] = {}
        self._pending_responses: dict[str, tuple[threading.Event, dict | None]] = {}
        self._stdin_reader = StdinReader(on_osc=self._handle_incoming_osc, _client_id=self._client_id)
        self._running = False
        atexit.register(self._on_exit)

    def _on_exit(self):
        try:
            self.close()
        except Exception:
            pass

    def _next_handle(self) -> str:
        self._handle_counter = (self._handle_counter + 1) % (2**32)
        return str(self._handle_counter)

    def set_content(self, html: str, rows: int = 10) -> str:
        """Set iframe HTML content. Returns handle ID."""
        h = self._next_handle()
        # Send the OSC *before* the blank lines.  The terminal frontend
        # registers a marker at the current cursor position when it sees the
        # OSC, then the newlines advance the cursor past the reserved space.
        # This ordering guarantees the marker is always placed before the
        # newlines regardless of how the PTY batches the output.
        send_chunked({"a": "set", "h": h, "cid": self._client_id, "r": str(rows)}, html)
        sys.stdout.write('\n' * rows)
        sys.stdout.flush()
        return h

    def send(self, name: str, data: Any) -> None:
        """Send a named event with JSON payload to the iframe."""
        payload = json.dumps(data)
        osc = encode_osc({"a": "event", "n": name}, payload)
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

    def close(self) -> None:
        """Close and remove the iframe."""
        osc = encode_osc({"a": "close"})
        sys.stdout.write(osc)
        sys.stdout.flush()

    def run(self) -> None:
        """Start the blocking event loop (reads stdin for APC responses/events)."""
        import signal
        import time

        self._running = True
        prev_handler = signal.getsignal(signal.SIGINT)
        signal.signal(signal.SIGINT, lambda *_: setattr(self, '_running', False))
        self._stdin_reader.start()
        try:
            while self._running:
                time.sleep(0.05)
        except KeyboardInterrupt:
            pass
        finally:
            signal.signal(signal.SIGINT, prev_handler)
            self._stdin_reader.stop()

    async def run_async(self) -> None:
        """Async version of run() for asyncio integration."""
        import asyncio

        self._running = True
        self._stdin_reader.start()
        try:
            while self._running:
                await asyncio.sleep(0.05)
        except asyncio.CancelledError:
            pass
        finally:
            self._stdin_reader.stop()

    @staticmethod
    def decode_drop(data: dict) -> tuple[str, bytes]:
        """Decode a drop event payload into (filename, file_bytes)."""
        import base64
        return data['name'], base64.b64decode(data['data'])

    def _handle_incoming_osc(self, raw: str) -> None:
        """Handle an OSC sequence received from stdin."""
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
