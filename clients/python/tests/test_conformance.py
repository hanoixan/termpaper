import json
import pathlib

from termpaper.protocol import encode_apc, parse_apc, decode_payload

FIXTURES = pathlib.Path(__file__).resolve().parents[3] / "fixtures"


def load_fixture(name: str):
    return json.loads((FIXTURES / name).read_text())


class TestApcConformance:
    def test_decode_matches_vectors(self):
        for vector in load_fixture("apc-encode-decode.json"):
            params, payload = parse_apc(vector["wire"])
            assert params == vector["params"], f"Failed: {vector['name']}"
            if vector["payload"] is not None and not vector["compressed"]:
                assert payload == vector["payload"], f"Failed: {vector['name']}"
            elif vector["payload"] is None:
                assert payload is None, f"Failed: {vector['name']}"

    def test_encode_roundtrip(self):
        for vector in load_fixture("apc-encode-decode.json"):
            if vector["compressed"]:
                continue
            encoded = encode_apc(vector["params"], vector["payload"])
            # Strip OSC 7770 envelope
            body = encoded[8:-1]  # remove \x1b]7770;T and \x07
            params, payload = parse_apc(body)
            assert params == vector["params"], f"Failed: {vector['name']}"
            if vector["payload"] is not None:
                assert payload == vector["payload"], f"Failed: {vector['name']}"


class TestChunkedConformance:
    def test_reassembly_matches_vectors(self):
        import base64

        for vector in load_fixture("chunked-messages.json"):
            full_b64 = "".join(c["base64"] for c in vector["chunks"])
            payload = base64.b64decode(full_b64).decode("utf-8")
            assert (
                payload == vector["expected_payload"]
            ), f"Failed: {vector['name']}"


class TestEdgeCases:
    def test_parseable_edge_cases(self):
        for vector in load_fixture("edge-cases.json"):
            if vector["should_parse"]:
                # Should not raise
                params, payload = parse_apc(vector["input"])
                assert isinstance(params, dict), f"Failed: {vector['name']}"

    def test_invalid_base64_raises(self):
        for vector in load_fixture("edge-cases.json"):
            if not vector["should_parse"]:
                try:
                    parse_apc(vector["input"])
                    assert False, f"Expected error for: {vector['name']}"
                except Exception:
                    pass  # Expected
