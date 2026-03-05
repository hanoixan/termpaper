import os
import socket
import threading
from termpaper.stdin_reader import StdinReader

# OSC 7770 envelope
OSC_START = "\x1b]7770;"
BEL = "\x07"


def test_stdin_reader_separates_osc():
    r_fd, w_fd = os.pipe()
    r = os.fdopen(r_fd, "r")
    w = os.fdopen(w_fd, "w")

    received_oscs = []
    reader = StdinReader(on_osc=received_oscs.append, _stdin=r)
    reader.start()

    w.write(f"hello{OSC_START}Ta=set,h=1;cGF5bG9hZA=={BEL}world")
    w.flush()
    w.close()  # EOF causes reader thread to exit

    reader._stdin_thread.join(timeout=2)
    assert received_oscs == ["Ta=set,h=1;cGF5bG9hZA=="]
    assert "".join(reader.input_buffer) == "helloworld"


def test_stdin_reader_handles_eof_gracefully():
    r_fd, w_fd = os.pipe()
    r = os.fdopen(r_fd, "r")
    w = os.fdopen(w_fd, "w")

    reader = StdinReader(on_osc=lambda _: None, _stdin=r)
    reader.start()

    w.close()  # Immediate EOF
    reader._stdin_thread.join(timeout=2)
    assert not reader._stdin_thread.is_alive()


def test_stdin_reader_multiple_oscs():
    r_fd, w_fd = os.pipe()
    r = os.fdopen(r_fd, "r")
    w = os.fdopen(w_fd, "w")

    received = []
    reader = StdinReader(on_osc=received.append, _stdin=r)
    reader.start()

    w.write(f"{OSC_START}Ta=set,h=1;YQ=={BEL}between{OSC_START}Ta=close{BEL}")
    w.flush()
    w.close()

    reader._stdin_thread.join(timeout=2)
    assert len(received) == 2
    assert received[0] == "Ta=set,h=1;YQ=="
    assert received[1] == "Ta=close"
    assert "".join(reader.input_buffer) == "between"


def test_stdin_reader_tcp_input():
    """Messages arrive over TCP side-channel and are delivered to on_osc callback."""
    # Set up a TCP server to simulate the Termpaper host
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.bind(("127.0.0.1", 0))
    server.listen(1)
    port = server.getsockname()[1]

    received = []
    reader = StdinReader(on_osc=received.append, _tcp_port=port, _client_id="test1234")

    # Accept in a thread so start() can connect
    client_conn = None

    def accept_conn():
        nonlocal client_conn
        client_conn, _ = server.accept()

    accept_thread = threading.Thread(target=accept_conn, daemon=True)
    accept_thread.start()

    reader.start()
    accept_thread.join(timeout=2)

    # Verify handshake line was sent
    assert client_conn is not None
    handshake = client_conn.recv(1024)
    assert handshake == b"test1234\n"

    # Send newline-delimited messages over TCP
    client_conn.sendall(b"Ta=input,n=ready;eyJ4IjoxMH0=\n")
    client_conn.sendall(b"Ta=input,n=key;YQ==\n")
    client_conn.close()

    # Wait for TCP thread to process
    assert reader._tcp_thread is not None
    reader._tcp_thread.join(timeout=2)

    assert len(received) == 2
    assert received[0] == "Ta=input,n=ready;eyJ4IjoxMH0="
    assert received[1] == "Ta=input,n=key;YQ=="

    reader.stop()
    server.close()


def test_stdin_reader_tcp_and_stdin():
    """Both TCP and stdin sources work simultaneously."""
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.bind(("127.0.0.1", 0))
    server.listen(1)
    port = server.getsockname()[1]

    r_fd, w_fd = os.pipe()
    r = os.fdopen(r_fd, "r")
    w = os.fdopen(w_fd, "w")

    received = []
    reader = StdinReader(on_osc=received.append, _stdin=r, _tcp_port=port, _client_id="both5678")

    client_conn = None

    def accept_conn():
        nonlocal client_conn
        client_conn, _ = server.accept()

    accept_thread = threading.Thread(target=accept_conn, daemon=True)
    accept_thread.start()

    reader.start()
    accept_thread.join(timeout=2)

    # Read and verify handshake
    assert client_conn is not None
    handshake = client_conn.recv(1024)
    assert handshake == b"both5678\n"

    # Send a TCP message
    client_conn.sendall(b"Ta=input,n=click;e30=\n")
    client_conn.close()

    # Send stdin data
    w.write("typed text")
    w.flush()
    w.close()

    assert reader._tcp_thread is not None
    reader._tcp_thread.join(timeout=2)
    reader._stdin_thread.join(timeout=2)

    assert received == ["Ta=input,n=click;e30="]
    assert "".join(reader.input_buffer) == "typed text"

    reader.stop()
    server.close()


def test_stdin_reader_no_osc():
    r_fd, w_fd = os.pipe()
    r = os.fdopen(r_fd, "r")
    w = os.fdopen(w_fd, "w")

    received = []
    reader = StdinReader(on_osc=received.append, _stdin=r)
    reader.start()

    w.write("plain text only")
    w.flush()
    w.close()

    reader._stdin_thread.join(timeout=2)
    assert received == []
    assert "".join(reader.input_buffer) == "plain text only"
