from termpaper.transport import generate_tid, send_chunked
from termpaper.protocol import CHUNK_BUDGET


class TestGenerateTid:
    def test_returns_int(self):
        tid = generate_tid()
        assert isinstance(tid, int)

    def test_uniqueness(self):
        tids = {generate_tid() for _ in range(100)}
        # With 2^32 range and 100 samples, collisions are astronomically unlikely
        assert len(tids) == 100

    def test_range(self):
        for _ in range(100):
            tid = generate_tid()
            assert 0 <= tid < 2**32


class TestSendChunked:
    def test_small_payload_single_message(self):
        output = []

        def write(s):
            output.append(s)

        send_chunked(
            {"a": "set", "h": "1"},
            "Hello",
            write=write,
            flush=lambda: None,
        )

        assert len(output) == 1
        assert "\x1b]7770;T" in output[0]
        assert "\x07" in output[0]

    def test_large_payload_chunked(self):
        output = []

        def write(s):
            output.append(s)

        # Use random bytes to prevent gzip compression from shrinking it
        import os, base64
        big_payload = base64.b85encode(os.urandom(CHUNK_BUDGET * 4)).decode("ascii")

        send_chunked(
            {"a": "set", "h": "1"},
            big_payload,
            write=write,
            flush=lambda: None,
        )

        # Should produce multiple chunks
        assert len(output) > 1

        # First chunk should have original params + tid/ci/m
        assert "a=set" in output[0]
        assert "tid=" in output[0]
        assert "ci=0" in output[0]

        # Last chunk should have m=0
        assert "m=0" in output[-1]

    def test_flush_called_for_each_chunk(self):
        flush_count = 0

        def flush():
            nonlocal flush_count
            flush_count += 1

        # Use random bytes to prevent gzip compression
        import os, base64
        big_payload = base64.b85encode(os.urandom(CHUNK_BUDGET * 4)).decode("ascii")

        send_chunked(
            {"a": "set", "h": "1"},
            big_payload,
            write=lambda s: None,
            flush=flush,
        )

        assert flush_count > 1
