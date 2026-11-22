"""The background-page check's server (harness/checks/background-page.json).

On 127.0.0.1:PORT it serves this folder as `python -m http.server` does, and prints each request the same
way ("GET /path HTTP/1.1"). On PORT+1 it is a trap no page with network access off may ever reach: it
prints a TRAP line for every TCP connection it is offered (a preconnect included, which sends no request),
the request line of any that sends one, and every UDP packet (a STUN or TURN binding request from WebRTC).

    python trap_server.py [PORT]
"""

import functools
import http.server
import os
import socket
import sys
import threading

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 48123
TRAP = PORT + 1
HERE = os.path.dirname(os.path.abspath(__file__))


def say(line: str) -> None:
    print(line, flush=True)


def trap_tcp() -> None:
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("127.0.0.1", TRAP))
    listener.listen(64)
    while True:
        conn, peer = listener.accept()
        say(f"TRAP tcp connection from {peer[0]}")
        threading.Thread(target=trap_read, args=(conn,), daemon=True).start()


def trap_read(conn: socket.socket) -> None:
    conn.settimeout(5)
    try:
        data = conn.recv(4096)
        if data:
            say("TRAP tcp request " + data.split(b"\r\n", 1)[0].decode("latin-1")[:200])
    except OSError:
        pass
    finally:
        conn.close()


def trap_udp() -> None:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind(("127.0.0.1", TRAP))
    while True:
        data, peer = sock.recvfrom(65536)
        say(f"TRAP udp {len(data)} bytes from {peer[0]}")


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def main() -> None:
    threading.Thread(target=trap_tcp, daemon=True).start()
    threading.Thread(target=trap_udp, daemon=True).start()
    handler = functools.partial(Handler, directory=HERE)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    say(f"Serving HTTP on 127.0.0.1 port {PORT} (http://127.0.0.1:{PORT}/) ...")
    say(f"Trap on 127.0.0.1 port {TRAP}, TCP and UDP")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
