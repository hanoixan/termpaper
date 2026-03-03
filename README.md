# Termpaper

A terminal emulator with inline iframe support, built with Tauri (Rust backend), xterm.js (TypeScript frontend), and a Python client library. Programs running in the terminal can display rich HTML content inline via a custom APC (Application Program Command) protocol.

## Prerequisites

- **Node.js** >= 18
- **Rust** toolchain (install via [rustup](https://rustup.rs/))
- **Python** >= 3.10 (for the client library)

## Project Structure

```
├── src/                  # TypeScript frontend
├── src-tauri/            # Rust backend (Tauri)
├── clients/python/       # Python client library
├── tests/                # TypeScript tests (unit, integration, adversarial)
├── fixtures/             # Shared cross-language test vectors
├── e2e/                  # E2E test scenarios
└── examples/             # Example applications
```

## Getting Started

### Install Dependencies

```bash
npm install
```

This installs the TypeScript/Vite toolchain, xterm.js, and the Tauri CLI.

### Run in Development Mode

```bash
npx tauri dev
```

This starts the Vite dev server on `http://localhost:5173` and launches the Tauri desktop window. The terminal will open with your default shell.

### Build for Production

```bash
npx tauri build
```

The built binary will be in `src-tauri/target/release/`.

## Running Tests

### TypeScript Tests

```bash
npm test
```

This runs all tests via Vitest with a jsdom environment. The test suite includes:

| Directory | Description |
|-----------|-------------|
| `tests/*.test.ts` | Unit tests for parser, protocol, assembler, managers |
| `tests/conformance.test.ts` | Protocol conformance against shared fixtures |
| `tests/integration/` | Full pipeline integration tests |
| `tests/adversarial/` | Security and malformed-input tests |

### Python Tests

```bash
cd clients/python
pip install -e ".[dev]"
python -m pytest
```

The Python test suite covers the client library: protocol encoding/decoding, chunked transport, stdin reader, client API, and cross-language conformance against the same shared fixtures.

### Rust

```bash
cd src-tauri
cargo check
```

## Python Client Library

The Python client library lets programs display rich HTML content inside the Termpaper terminal. Install it from the local source:

```bash
cd clients/python
pip install -e .
```

### Usage

```python
from termpaper import Termpaper

tp = Termpaper()

# Display HTML content inline (height in terminal rows)
tp.set_content("<h1>Hello</h1><p>World</p>", rows=5)

# Listen for events from the iframe
@tp.on("click")
def handle_click(data):
    print("Clicked:", data)

# Start the event loop (blocks until the iframe is closed)
tp.run()
```

See `examples/imgview.py` for a more complete example.

## E2E Tests

E2E tests in `e2e/terminal.spec.ts` require a built Tauri binary and `tauri-driver` on PATH. Build the app first with `npx tauri build`, then run them with a WebDriver-compatible test runner.
