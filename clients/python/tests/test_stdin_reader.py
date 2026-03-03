import os
from termpaper.stdin_reader import StdinReader

# OSC 7770 envelope
OSC_START = "\x1b]7770;"
BEL = "\x07"


def test_stdin_reader_separates_osc():
    r_fd, w_fd = os.pipe()
    r = os.fdopen(r_fd, "r")
    w = os.fdopen(w_fd, "w")

    received_apcs = []
    reader = StdinReader(on_apc=received_apcs.append, _stdin=r)
    reader.start()

    w.write(f"hello{OSC_START}Ta=set,h=1;cGF5bG9hZA=={BEL}world")
    w.flush()
    w.close()  # EOF causes reader thread to exit

    reader._thread.join(timeout=2)
    assert received_apcs == ["Ta=set,h=1;cGF5bG9hZA=="]
    assert "".join(reader.input_buffer) == "helloworld"


def test_stdin_reader_handles_eof_gracefully():
    r_fd, w_fd = os.pipe()
    r = os.fdopen(r_fd, "r")
    w = os.fdopen(w_fd, "w")

    reader = StdinReader(on_apc=lambda _: None, _stdin=r)
    reader.start()

    w.close()  # Immediate EOF
    reader._thread.join(timeout=2)
    assert not reader._thread.is_alive()


def test_stdin_reader_multiple_oscs():
    r_fd, w_fd = os.pipe()
    r = os.fdopen(r_fd, "r")
    w = os.fdopen(w_fd, "w")

    received = []
    reader = StdinReader(on_apc=received.append, _stdin=r)
    reader.start()

    w.write(f"{OSC_START}Ta=set,h=1;YQ=={BEL}between{OSC_START}Ta=close{BEL}")
    w.flush()
    w.close()

    reader._thread.join(timeout=2)
    assert len(received) == 2
    assert received[0] == "Ta=set,h=1;YQ=="
    assert received[1] == "Ta=close"
    assert "".join(reader.input_buffer) == "between"


def test_stdin_reader_no_osc():
    r_fd, w_fd = os.pipe()
    r = os.fdopen(r_fd, "r")
    w = os.fdopen(w_fd, "w")

    received = []
    reader = StdinReader(on_apc=received.append, _stdin=r)
    reader.start()

    w.write("plain text only")
    w.flush()
    w.close()

    reader._thread.join(timeout=2)
    assert received == []
    assert "".join(reader.input_buffer) == "plain text only"
