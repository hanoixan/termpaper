# Termpaper

A terminal emulator that lets CLI programs render rich HTML inline. Built with [Tauri](https://tauri.app/) (Rust), [xterm.js](https://xtermjs.org/) (TypeScript), and a zero-dependency Python client library.

Programs write a custom OSC escape sequence to stdout; Termpaper intercepts it and displays the HTML payload in a sandboxed iframe positioned over reserved terminal lines. The iframe and the program communicate bidirectionally through the same escape-sequence channel.

## Features

- **Inline iframes** over terminal text, positioned with xterm.js markers and scrollable with the buffer
- **Bidirectional messaging** between iframe and PTY process (`termpaper.send` / `termpaper.on`)
- **Maximize/restore** toggle on each iframe (expand to fill the viewport, then shrink back)
- **Background/kill** controls to suspend a foreground process or terminate a background job
- **Freeze-to-snapshot** captures a static image of the iframe when the process exits, then removes the live iframe to stop JS execution
- **Chunked transport** for large payloads (automatic splitting at 4 KB, optional gzip compression above 4 KB)
- **ConPTY-safe protocol** using OSC 7770 instead of APC, which Windows ConPTY silently drops
- **Sandbox security** via CSP and `sandbox="allow-scripts"` on every iframe
- **Session restore, presets and templates**: windows, tabs, splits, folders and pane history come back on restart; windows can be saved as presets and tabs as templates, opened from the + and [+] menus (see [docs/termpaper-usage.md](docs/termpaper-usage.md#sessions-presets-templates-and-config-files))
- **Cross-language conformance tests** with shared JSON fixtures validated by both TypeScript and Python

## Prerequisites

- **Node.js** >= 18
- **Rust** toolchain (install via [rustup](https://rustup.rs/))
- **Python** >= 3.10 (for the client library and examples)

## Project Structure

```
termpaper/
├── src/                     # TypeScript frontend
│   ├── main.ts              #   App entry point, PTY event loop
│   ├── terminal.ts          #   xterm.js setup (Cascadia Code, WebGL addon)
│   ├── apc-parser.ts        #   Byte-level OSC 7770 state machine
│   ├── apc-protocol.ts      #   Encode/decode params + base64 payloads
│   ├── chunk-assembler.ts   #   Reassemble multi-chunk messages
│   ├── iframe-manager.ts    #   Create/close/freeze iframes, route actions
│   ├── iframe-host.ts       #   postMessage bridge (iframe ↔ PTY)
│   ├── segment-manager.ts   #   Position wrappers, maximize, bg/kill buttons
│   └── termpaper-runtime.ts #   JS runtime injected into every iframe srcdoc
├── src-tauri/               # Rust backend
│   ├── src/lib.rs           #   Tauri commands (create_session, write_to_pty, …)
│   ├── src/pty.rs           #   PTY spawn + read loop
│   ├── src/session.rs       #   Session state manager
│   └── src/shell.rs         #   Default shell detection
├── clients/python/          # Python client library (zero dependencies)
│   └── src/termpaper/
│       ├── client.py        #   High-level API (Termpaper class)
│       ├── protocol.py      #   OSC 7770 encoding/decoding
│       ├── transport.py     #   Chunked message sender
│       └── stdin_reader.py  #   Background thread for APC responses
├── examples/                # Example applications
│   ├── calc.py              #   Scientific calculator
│   ├── cube.py              #   WebGL spinning cube
│   └── imgview.py           #   Inline image viewer
├── tests/                   # TypeScript tests
│   ├── adversarial/         #   Sandbox escape + malformed input tests
│   ├── integration/         #   Full APC pipeline tests
│   └── conformance.test.ts  #   Cross-language fixture validation
├── fixtures/                # Shared JSON test vectors
├── e2e/                     # E2E test scenarios
├── vite/                    # Vite/Vitest config
│   ├── vite.config.ts
│   └── vitest.config.ts
└── index.html               # App shell
```

## Getting Started

### Install Dependencies

```bash
npm install
cd clients/python && pip install -e .
```

### Run in Development Mode

```bash
npx tauri dev
```

This starts the Vite dev server on `http://localhost:5173` and launches the Tauri desktop window with your default shell.

### Build for Production

```bash
npx tauri build
```

The binary is written to `src-tauri/target/release/`.

## Examples

Install the Python client first, then run examples inside the Termpaper terminal:

```bash
cd clients/python && pip install -e .
```

### Scientific Calculator

```bash
python examples/calc.py -l 12
```

A fully interactive calculator with keyboard support, trig functions, and a recursive-descent parser (no `eval`).

### Spinning Cube

```bash
python examples/cube.py -l 15
```

A WebGL-rendered 3D cube with Catppuccin Mocha face colors, spinning in real time. Press Ctrl+C to freeze it as a static grayscale snapshot.

### Image Viewer

```bash
pip install Pillow
python examples/imgview.py photo.png
```

Displays an image inline via a `data:` URI. Supports PNG, JPG, GIF, WebP, and SVG.

## Current Directory in Tab Tooltips

Hovering over a tab shows the focused pane's shell, its title in full, and its current directory. Termpaper only knows the directory if the shell reports it, with OSC 7 (`file://host/path`) or OSC 9;9 (`path`), which Termpaper reads as each prompt is printed.

Command Prompt and PowerShell (`cmd.exe`, `powershell.exe`, `pwsh.exe`) need no setup. Termpaper starts them with a prompt that sends OSC 9;9: for cmd it prefixes `PROMPT` (keeping any `PROMPT` you have set), and for PowerShell it runs `-NoExit -EncodedCommand` with a wrapper around whatever prompt your profile defines.

Many bash and zsh setups already send OSC 7; otherwise add one of these to your shell's startup file.

bash (`~/.bashrc`):

```bash
PROMPT_COMMAND='printf "\e]7;file://%s%s\a" "$HOSTNAME" "$PWD"'"${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
```

zsh (`~/.zshrc`):

```zsh
autoload -Uz add-zsh-hook
_termpaper_osc7() { print -n "\e]7;file://${HOST}${PWD}\a" }
add-zsh-hook precmd _termpaper_osc7
```

## Protocol

Termpaper uses **OSC 7770** as the transport, which survives Windows ConPTY (unlike APC `0x9F`, which ConPTY silently strips).

### Wire Format

```
ESC ] 7770 ; T <params> ; <base64-payload> BEL
```

| Component | Bytes | Description |
|-----------|-------|-------------|
| `ESC ]` | `1B 5D` | OSC introducer |
| `7770` | ASCII | Private-use OSC ID |
| `;` | `3B` | Delimiter |
| `T` | `54` | Termpaper prefix |
| params | ASCII | Comma-separated `key=value` pairs |
| `;` | `3B` | Delimiter (only if payload follows) |
| payload | ASCII | Base64-encoded HTML (optionally gzip'd) |
| `BEL` | `07` | String terminator (or `ESC \`) |

### Parameters

| Key | Values | Description |
|-----|--------|-------------|
| `a` | `set`, `close`, `size`, `event`, `input`, `resp` | Action type |
| `r` | integer | Rows to reserve for the iframe |
| `h` | string | Request handle for response correlation |
| `z` | `1` | Payload is gzip-compressed |
| `tid` | string | Transfer ID for chunked messages |
| `ci` | integer | Chunk index (0-based) |
| `m` | `0`, `1` | More chunks follow (`1`) or final chunk (`0`) |
| `n` | string | Event name |

### Iframe Lifecycle

1. **Client** sends `a=set,r=10` with HTML payload, then writes `r` newlines to reserve space
2. **Frontend** registers an xterm.js marker, creates a sandboxed iframe with the HTML, positions it over the blank lines
3. **Client** sends events via `a=event,n=<name>` with JSON payload
4. **Iframe** responds via `termpaper.send(name, data)` which becomes `a=input,n=<name>` back to the PTY
5. **Client** sends `a=close` to freeze the iframe (captured as a static image)

## Python Client API

```python
from termpaper import Termpaper

tp = Termpaper()

# Display HTML inline (height in terminal rows)
tp.set_content("<h1>Hello</h1>", rows=5)

# Send data to the iframe
tp.send("update", {"value": 42})

# Listen for events from the iframe
@tp.on("click")
def handle_click(data):
    print("Clicked:", data)

# Query terminal dimensions
size = tp.get_window_size()  # {"widthPx": 800, "heightPx": 600}

# Block until Ctrl+C, then clean up
try:
    tp.run()
finally:
    tp.close()
```

### Iframe-Side Runtime

Every iframe gets a `termpaper` global:

```javascript
// Send data back to the PTY process
termpaper.send("result", { answer: 42 });

// Receive data from the PTY process
termpaper.on("update", function(data) {
    document.body.textContent = data.value;
});

// Release focus back to terminal on Escape (enabled by default)
termpaper.trapEscape(true);
```

## Running Tests

### TypeScript

```bash
npm test
```

Runs all tests via Vitest with jsdom:

| Directory | Description |
|-----------|-------------|
| `tests/*.test.ts` | Unit tests for parser, protocol, assembler, managers |
| `tests/conformance.test.ts` | Protocol conformance against shared JSON fixtures |
| `tests/integration/` | Full APC pipeline integration tests |
| `tests/adversarial/` | Sandbox escaping and malformed-input tests |

### Python

```bash
cd clients/python
pip install -e ".[dev]"
python -m pytest
```

Covers protocol encoding/decoding, chunked transport, stdin reader, client API, and cross-language conformance against the same shared fixtures.

### Rust

```bash
cd src-tauri
cargo check
```

### E2E

E2E tests in `e2e/terminal.spec.ts` require a built Tauri binary and `tauri-driver` on PATH:

```bash
npx tauri build
# then run with a WebDriver-compatible runner
```

## Security Model

- Iframes use `sandbox="allow-scripts"` (no forms, popups, navigation, or same-origin access)
- CSP restricts iframes to inline scripts/styles and `data:` images/fonts; all network access is blocked
- The APC protocol is opt-in: iframes are only created after the session's first APC sequence (`mark_opted_in`)
- The freeze-to-snapshot mechanism ensures terminated processes cannot continue running JS in the background
