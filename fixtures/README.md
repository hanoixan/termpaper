# Protocol Conformance Fixtures

This directory contains shared test vectors used by both TypeScript and Python test suites to verify cross-language protocol conformance.

## File Format

Each fixture file is a JSON array of test vectors. Every vector has:

- `name` — A human-readable description of the test case
- Additional fields specific to the fixture type

## Files

### `apc-encode-decode.json`

Test vectors for APC parameter parsing and payload encode/decode.

Each vector:
- `name` — Description
- `wire` — The APC body (content between `ESC _T` and `ESC \`)
- `params` — Expected parsed parameters (key-value object)
- `payload` — Expected decoded payload string (or null)
- `compressed` — Whether the payload is gzip-compressed

### `chunked-messages.json`

Test vectors for chunked message reassembly.

Each vector:
- `name` — Description
- `chunks` — Array of `{ params, base64 }` representing individual chunks
- `expected_params` — Expected params after reassembly (from chunk ci=0)
- `expected_payload` — Expected decoded payload after reassembly

### `edge-cases.json`

Edge case and boundary condition test vectors.

Each vector:
- `name` — Description
- `input` — The raw input string
- `expected_behavior` — Description of expected behavior
- `should_parse` — Boolean indicating whether this should parse successfully

## Adding New Vectors

1. Add the vector to the appropriate JSON file
2. Run both `npx vitest run` and `cd clients/python && python -m pytest` to verify
3. Both suites should pass with the new vectors
