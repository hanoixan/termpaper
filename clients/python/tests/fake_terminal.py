"""Plays the terminal's side of the protocol for client tests."""
from termpaper.fnv import BASIS, fnv_hex, fnv_update
from termpaper.wire import parse


class FakeTerminal:
    def __init__(self, consent: str = "y"):
        self.client = None
        self.buffer = ""
        self.bodies: list[str] = []
        self.text = ""
        self.consent = consent
        self.next_short = 1
        self.live: str | None = None
        self.hash = BASIS
        self.lapsed = False
        self.held: set[str] = set()
        self.meta = "r=24;c=80;cw=8.4;ch=17;dpr=1.25"  # what mq replies, whatever is asked

    # file-like, used as the client's stdout
    def write(self, s: str) -> None:
        self.buffer += s
        while True:
            start = self.buffer.find("\x1b]1338;")
            if start < 0:
                self.text += self.buffer
                self.buffer = ""
                return
            self.text += self.buffer[:start]
            end = self.buffer.find("\x07", start)
            if end < 0:
                self.buffer = self.buffer[start:]
                return
            body = self.buffer[start + 7:end]
            self.buffer = self.buffer[end + 1:]
            self.bodies.append(body)
            self._handle(body)

    def flush(self) -> None:
        pass

    def _reply(self, body: str) -> None:
        self.client._frame(body)

    def _handle(self, body: str) -> None:
        cmd, keys, _ = parse(body)
        k = keys.get("k")
        if cmd == "sc" and keys.get("x") is True:
            if k == self.live:
                self.live = None
            return
        if cmd == "sc":
            if keys.get("h") is True and self.consent == "n":
                self._reply(f"sr;k={k};cs=n")
            elif keys.get("h") is True:
                short = str(self.next_short)
                self.next_short += 1
                self.live, self.lapsed = short, False
                self.hash = fnv_update(BASIS, body)
                bh = f";bh={','.join(sorted(self.held))}" if self.held and "bc" in keys else ""
                self._reply(f"sr;k={k};s={short};cs={self.consent}{bh}")
            return
        if cmd == "mq":
            cs = f";cs={self.consent}" if keys.get("cs") is True else ""
            self._reply(f"mr;h={keys['h']};{self.meta}{cs}")
            return
        if cmd == "hb":
            if self.lapsed or k != self.live:
                self._reply(f"hr;k={k}")
            else:
                self._reply(f"hr;k={k};y;f={fnv_hex(self.hash)};cs={self.consent}")
            return
        if k == self.live:
            self.hash = fnv_update(self.hash, body)
            if cmd == "ms" and len(keys) > 2:
                self._reply(f"mr;h={keys['h']};k={k};r=24")
