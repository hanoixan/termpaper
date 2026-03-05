from termpaper.protocol import (
    encode_osc,
    parse_osc,
    encode_payload,
    decode_payload,
    encode_params,
)


class TestEncodeParams:
    def test_basic(self):
        assert encode_params({"a": "set", "h": "1"}) == "a=set,h=1"

    def test_single(self):
        assert encode_params({"a": "close"}) == "a=close"

    def test_empty(self):
        assert encode_params({}) == ""


class TestEncodePayload:
    def test_basic(self):
        b64, compressed = encode_payload("Hello")
        assert compressed is False
        assert b64 == "SGVsbG8="

    def test_empty(self):
        b64, compressed = encode_payload("")
        assert compressed is False
        assert b64 == ""

    def test_compression_above_threshold(self):
        big = "x" * 5000
        b64, compressed = encode_payload(big)
        assert compressed is True
        assert len(b64) < len(big)  # compressed should be smaller


class TestDecodePayload:
    def test_basic(self):
        assert decode_payload("SGVsbG8=") == "Hello"

    def test_compressed(self):
        import gzip, base64

        raw = gzip.compress(b"Hello compressed")
        b64 = base64.b64encode(raw).decode("ascii")
        assert decode_payload(b64, compressed=True) == "Hello compressed"


class TestEncodeOsc:
    def test_without_payload(self):
        result = encode_osc({"a": "close"})
        assert result == "\x1b]7770;Ta=close\x07"

    def test_with_payload(self):
        result = encode_osc({"a": "set", "h": "1"}, "Hello")
        assert "\x1b]7770;T" in result
        assert "\x07" in result
        assert "a=set" in result

    def test_roundtrip(self):
        original_params = {"a": "event", "n": "click"}
        original_payload = '{"x": 10}'
        encoded = encode_osc(original_params, original_payload)

        # Strip OSC 7770 envelope
        body = encoded[8:-1]  # remove \x1b]7770;T and \x07
        params, payload = parse_osc(body)

        assert params["a"] == "event"
        assert params["n"] == "click"
        assert payload == original_payload


class TestParseOsc:
    def test_without_payload(self):
        params, payload = parse_osc("a=close")
        assert params == {"a": "close"}
        assert payload is None

    def test_with_payload(self):
        import base64

        b64 = base64.b64encode(b"Hello").decode()
        params, payload = parse_osc(f"a=set,h=1;{b64}")
        assert params == {"a": "set", "h": "1"}
        assert payload == "Hello"

    def test_empty_params(self):
        params, payload = parse_osc("")
        assert params == {}
        assert payload is None

    def test_special_chars_in_value(self):
        params, payload = parse_osc("a=set,data=x=y")
        assert params["data"] == "x=y"
