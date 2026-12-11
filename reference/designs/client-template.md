# Termpaper Client SDK — Language-Agnostic Implementation Template

> Status: superseded by [termpaper-rfc.md](../../spec/termpaper-rfc.md) and the Python client (`clients/python/src/termpaper/`: `client.py` with the mixins `_transport.py`, `_scope.py` and `_heartbeat.py`, plus `wire.py`, `fnv.py`, `key.py`, `blobs.py`, `input.py`, `stdin_reader.py`); the conformance vectors are in `spec/vectors/`. This template describes the earlier single-content API (`set_content`) and the 7770/TCP paths, which are gone. Kept for its rationale.

This document is a complete blueprint for implementing a Termpaper client SDK in any programming language. It covers every protocol detail, wire format, state machine, platform concern, and public API surface needed to produce a fully conformant client.

The reference implementation is in `clients/python/src/termpaper/`.

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Constants and Wire Format](#2-constants-and-wire-format)
3. [Module: Protocol](#3-module-protocol)
4. [Module: Transport (Chunking)](#4-module-transport-chunking)
5. [Module: Stdin Reader](#5-module-stdin-reader)
6. [Module: Client (Public API)](#6-module-client-public-api)
7. [Platform-Specific Concerns](#7-platform-specific-concerns)
8. [Conformance Testing](#8-conformance-testing)
9. [Error Handling Philosophy](#9-error-handling-philosophy)
10. [Packaging Guidelines](#10-packaging-guidelines)

---

## 1. Architecture Overview

A Termpaper client SDK has four internal modules and one public entry point:

```
┌───────────────────────────────────────────────┐
│                  Client (public API)           │
│  set_content  send  on/off  run  close  ...   │
├───────────────┬───────────────┬───────────────┤
│   Protocol    │   Transport   │  Stdin Reader │
│  encode/parse │   chunking    │  input thread │
└───────────────┴───────────────┴───────────────┘
        │               │               │
        └───────── stdout ──────────────┘
                                        │
                                   stdin (raw)
```

**Threading model**: The client runs on the caller's thread. A background daemon thread reads stdin character-by-character and dispatches parsed protocol messages back to the client via callbacks. Event handler callbacks fire on the stdin reader thread.

**Zero dependencies**: The SDK should have no external dependencies beyond the language's standard library (base64, gzip, threading, JSON, console/terminal APIs).

---

## 2. Constants and Wire Format

### Control Characters

```
ESC = 0x1B    # Escape
BEL = 0x07    # Bell — string terminator in both directions
SOH = 0x01    # Start of Heading — input-direction message introducer
```

### Sequence Delimiters

**Output direction** (application writes to stdout):
```
OSC 1338 header:  ESC ] 1338;       (bytes: 1B 5D 31 33 33 38 3B)
```

**Input direction** (terminal writes to application's stdin):
```
SOH 1338 header:  SOH 1338;         (bytes: 01 31 33 33 38 3B)
```

Both directions terminate with `BEL` (0x07). The output direction also accepts `ESC \` (0x1B 0x5C) as a terminator, but input MUST use BEL only (ESC is unsafe through ConPTY).

### 1338 Message Format

```
<header><command>[;key=value | ;flag]*[:<base64-payload>]<BEL>
```

- **command**: 1-2 lowercase ASCII characters
- **key-value pairs**: preceded by `;`, key and value separated by `=`
- **flags**: key with no `=value` (boolean true)
- **payload**: preceded by `:`, base64-encoded (RFC 4648), optionally gzip-compressed (indicated by the `z` flag)

### Legacy 7770 Protocol (TCP Mode)

The legacy protocol uses OSC 7770 and a TCP side-channel for input. It exists for terminals that don't support 1338. Mode is selected by the `TERMPAPER_USE_TCP` environment variable:

- **If `TERMPAPER_USE_TCP` is absent**: use 1338 protocol (default)
- **If `TERMPAPER_USE_TCP` is set**: use legacy 7770 + TCP

Legacy 7770 wire format:
```
ESC ] 7770; T <comma-separated key=value> [;<base64-payload>] BEL
```

Legacy 7770 input arrives over a TCP connection to `127.0.0.1:<TERMPAPER_INPUT_PORT>` as newline-delimited messages. The client sends `<client_id>\n` as a handshake upon connecting.

**Implementation note**: The legacy protocol is optional. New SDKs MAY implement only 1338. If implementing both, the mode check should happen once at construction time.

### Compression

- **Threshold**: 4,096 bytes (pre-encoding). Payloads above this size SHOULD be gzip-compressed before base64 encoding.
- **Flag**: The valueless key `z` indicates the payload is gzip-compressed.
- **Encoding order**: UTF-8 encode → gzip compress → base64 encode.
- **Decoding order**: base64 decode → gzip decompress → UTF-8 decode.

### Chunk Budgets

- **1338 mode**: 48,000 base64 bytes per message part (leaves room within the 64 KB max)
- **7770 mode**: 4,000 base64 bytes per chunk

---

## 3. Module: Protocol

This module handles encoding and parsing individual messages. It is pure (no I/O, no state).

### 3.1 Functions to Implement

#### `encode_1338(cmd, kvs, payload?) → string`

Build a complete OSC 1338 escape sequence for stdout.

```
Input:  cmd="c", kvs={"h": "10", "i": "0", "z": true}, payload=null
Output: "\x1b]1338;c;h=10;i=0;z\x07"

Input:  cmd="c", kvs={"h": "10"}, payload="<html>Hello</html>"
Output: "\x1b]1338;c;h=10:<base64-of-payload>\x07"
```

Algorithm:
1. Start with `ESC ] 1338; <cmd>`
2. For each key-value pair:
   - If value is boolean `true`: append `;key`
   - If value is boolean `false`: **skip entirely** (do not emit)
   - Otherwise: append `;key=value`
3. If payload is present:
   - UTF-8 encode the payload
   - If byte length > 4096, gzip compress and insert `;z` flag before the payload separator
   - Base64 encode
   - Append `:<base64>`
4. Append `BEL`

#### `encode_1338_raw(cmd, kvs, b64_payload) → string`

Same as `encode_1338` but accepts a pre-encoded base64 string (used by the chunking transport layer). Does not compress or re-encode.

#### `parse_1338(body) → (cmd, kvs, payload)`

Parse a 1338 message body (content between the header and terminator, i.e., after `1338;` is stripped by the stdin reader).

```
Input:  "c;h=10;i=0;z:PGh0bWw+..."
Output: cmd="c", kvs={"h": "10", "i": "0"}, payload="<html>..."
```

Algorithm:
1. Split on first `:` to separate header from raw payload
2. Split header on `;` — first element is the command, rest are key-value pairs
3. For each pair:
   - If contains `=`: split on first `=` → key, value (value is a string)
   - If no `=`: this is a flag → key maps to boolean `true`
4. If raw payload exists:
   - Check for and **consume** (remove) the `z` flag from kvs
   - Base64 decode, gunzip if `z` was present, UTF-8 decode
5. Return (cmd, kvs, payload_or_null)

**Important**: The `z` flag is a transport-level detail. After using it to determine decompression, remove it from the returned kvs dict so callers don't see it.

#### `encode_payload(data_string) → (base64_string, was_compressed)`

UTF-8 encode, optionally gzip compress (if > 4096 bytes), then base64 encode.

#### `decode_payload(base64_string, compressed) → string`

Base64 decode, optionally gzip decompress, then UTF-8 decode.

### 3.2 Legacy 7770 Functions (Optional)

If supporting the legacy protocol:

#### `encode_osc(params, payload?) → string`

```
Output: "\x1b]7770;T<key=val,key=val>[;<base64>]\x07"
```

Params are comma-separated `key=value` pairs. If compressed, add `z=1` to params.

#### `parse_osc(body) → (params, payload)`

Body is the content between `ESC ] 7770; T` and `BEL`. Split on first `;` to separate comma-delimited params from base64 payload. Decompress if `z=1`.

---

## 4. Module: Transport (Chunking)

Handles splitting large payloads into multiple protocol messages. Writes directly to stdout.

### 4.1 `send_chunked_1338(cmd, kvs, payload)`

Encode and send a 1338 message, splitting into multipart if the base64 payload exceeds `CHUNK_BUDGET_1338` (48,000 bytes).

**Single message path** (base64 length <= budget):
```
ESC]1338;<cmd>;key=val:<full-base64>BEL
```

**Multipart path** (base64 length > budget):
```
Part 0: ESC]1338;<cmd>;<original-kvs>;p:<chunk0-b64>BEL    (first part: all kvs + p flag)
Part 1: ESC]1338;<cmd>;p:<chunk1-b64>BEL                   (middle: only p flag)
...
Part N: ESC]1338;<cmd>:<chunkN-b64>BEL                     (final: no p flag)
```

Key rules:
- The `p` flag (valueless) marks non-final parts
- Original kvs appear only on the first part
- Middle parts carry only `p`
- The final part has no `p` flag (signals completion)
- Flush stdout after each part
- If the payload compresses, add `z=true` to kvs before chunking

### 4.2 Legacy `send_chunked` (Optional)

For 7770 mode, chunking uses numbered chunks with a transport ID:

```
Chunk 0: ESC]7770;T<original-params>,tid=<random-u32>,ci=0,m=1;<chunk0>BEL
Chunk 1: ESC]7770;Ttid=<tid>,ci=1,m=1;<chunk1>BEL
...
Chunk N: ESC]7770;Ttid=<tid>,ci=N,m=0;<chunkN>BEL
```

- `tid`: random uint32, same across all chunks of one message
- `ci`: chunk index (0-based)
- `m`: `"1"` = more chunks follow, `"0"` = last chunk
- Original params appear only on chunk 0

---

## 5. Module: Stdin Reader

The stdin reader runs on a daemon background thread. It reads stdin character-by-character, detects protocol messages, and dispatches them via a callback. Non-protocol bytes (keyboard input) are buffered.

### 5.1 Construction

```
StdinReader(
    on_message: callback(string) → void,   # called with message body (after header stripped)
    use_1338: bool,                         # protocol mode
    client_id: string | null,               # for TCP handshake (legacy only)
)
```

Internal state:
- `input_buffer`: bounded queue/deque of characters (maxlen = 4096), for keyboard input
- `stop_flag`: thread-safe boolean/event for signaling shutdown
- Platform-specific saved terminal state (for restoring on exit)

### 5.2 Console Raw Mode

Before reading stdin in 1338 mode, the reader MUST put the terminal into character-at-a-time mode. Without this, stdin blocks until a newline in canonical/cooked mode, and SOH-framed messages never arrive.

**Unix (termios)**:
```
Save current termios settings
Set cbreak mode (disable canonical buffering and echo, preserve ISIG for Ctrl+C)
```

**Windows (Console API)**:
```
Save current console mode via GetConsoleMode
Clear ENABLE_LINE_INPUT (0x0002) and ENABLE_ECHO_INPUT (0x0004)
Keep ENABLE_PROCESSED_INPUT (0x0001) so Ctrl+C generates SIGINT
Apply via SetConsoleMode
```

On stop, restore the saved settings.

Provide a `reapply_raw_mode()` method — the shell resets terminal mode during suspend/resume (SIGTSTP), and the client needs to re-enter raw mode after resuming.

### 5.3 Input State Machine (1338 Mode)

The reader scans stdin for SOH-framed messages:

```
Format: SOH 1338; <body> BEL
```

States:
```
NORMAL → on SOH → READING_HEADER
READING_HEADER → accumulate chars until 5 collected ("1338;")
    → if match → IN_FRAME
    → if no match → flush SOH + accumulated chars to input_buffer → NORMAL
IN_FRAME → accumulate chars until BEL
    → on BEL → deliver body to on_message callback → NORMAL
    → all other chars → append to frame buffer
NORMAL → on any non-SOH char → append to input_buffer
```

**Character reading** (platform-specific):
- Unix: `stdin.read(1)` (returns empty string on EOF)
- Windows: `stdin.buffer.read(1)` then decode as latin-1 (to handle raw bytes)
- On I/O errors (e.g., EIO when backgrounded): sleep 50ms and retry (return a sentinel to distinguish from EOF)

### 5.4 Input State Machine (Legacy 7770 Mode, Optional)

Scans stdin for OSC 7770 sequences:

```
Format: ESC ] 7770; T <body> (BEL | ESC \)
```

States:
```
NORMAL → on ESC → ESCAPE_SEEN
ESCAPE_SEEN → on ] → READING_OSC_ID
ESCAPE_SEEN → on other → flush ESC + char to input_buffer → NORMAL
READING_OSC_ID → accumulate until 5 chars ("7770;")
    → match → IN_OSC (expecting body with "T" prefix)
    → no match → flush ESC ] + accumulated to input_buffer → NORMAL
IN_OSC → accumulate until BEL or ESC
    → on BEL → deliver body to callback → NORMAL
    → on ESC → ESCAPE_IN_OSC
ESCAPE_IN_OSC → on \ → deliver body to callback → NORMAL
ESCAPE_IN_OSC → on other → append ESC + char to osc buffer → IN_OSC
```

### 5.5 TCP Reader (Legacy 7770 Mode, Optional)

A second daemon thread connects to `127.0.0.1:<TERMPAPER_INPUT_PORT>`:

1. Create TCP socket
2. Retry connection up to 20 times with 50ms backoff
3. Send `<client_id>\n` as handshake
4. Read loop: accumulate into buffer, split on `\n`, deliver each line to `on_message`

### 5.6 Lifecycle

- `start()`: Set up raw mode (1338), start stdin thread (and TCP thread if legacy)
- `stop()`: Signal threads, restore console mode, close TCP socket
- Threads are daemon threads (do not prevent process exit)

---

## 6. Module: Client (Public API)

The client is the sole public export. It manages protocol state and provides the user-facing API.

### 6.1 Construction

```
Termpaper()
```

Internal state initialized at construction:
```
handle_counter: u32 = 0                       # wraps at 2^32
client_id: string = random_hex(8)             # 8-char hex, e.g., "a1b2c3d4"
listeners: map<string, list<callback>>        # event name → handlers
pending_responses: map<string, (event, data)> # handle → (threading event, result)

# 1338-specific
use_1338: bool = (env TERMPAPER_USE_TCP is absent)
channel_id_counter: u8 = 0                   # wraps at 256
active_channel: int | null = null
pending_channels: map<int, event>            # channel_id → threading event
pending_metadata: map<string, (event, data)> # handle → (threading event, result)

# Content cache (for suspend/resume rebuild)
rows: int = 0
last_html: string | null = null
last_rows: int = 0
last_lifetime: string = "f"

# Reader
stdin_reader: StdinReader (constructed with on_message = self._handle_incoming)
reader_started: bool = false
running: bool = false
```

Register an atexit/cleanup handler that calls `close()`.

### 6.2 Public Methods

#### `set_content(html: string, rows: int = 10, lifetime: string = "f") → string`

Display HTML content inline in the terminal. Returns a handle/channel ID string.

**Parameters:**
- `html`: HTML content to render
- `rows`: terminal rows to reserve (1–65535)
- `lifetime`: what happens when the content ends (the program exits or is suspended, its scope or channel ends, or it is replaced): `"f"` (the default) freezes it to a still in place; `"r"` removes it, erasing its rows, which the terminal may delete at the next prompt (RFC 8, 8.1). Any other value is refused. On the wire it is `l=r`; `f` is the default and is never sent

**1338 implementation:**
1. Ensure stdin reader is started (lazy start)
2. Allocate next channel ID (0–255, wrapping)
3. Send `s` (start channel) command: `ESC]1338;s;i=<channel_id>BEL`
4. Wait up to 2 seconds for `r` (ready) response via threading event
5. On timeout: raise error
6. On success: store as active channel
7. Send content via `send_chunked_1338("c", {h: rows, i: channel_id} plus {l: "r"} when lifetime is "r", html)`
8. Write `rows` newlines to stdout (reserves screen space)
9. Flush stdout
10. Cache html, rows, lifetime for rebuild
11. Return channel_id as string

**7770 implementation:**
1. Allocate next handle (u32, wrapping)
2. Send via `send_chunked({a: "set", h: handle, cid: client_id, r: rows}, html)`
3. Write `rows` newlines, flush
4. Cache state
5. Return handle as string

#### `send(name: string, data: any) → void`

Send a named event with JSON payload to the displayed content.

**1338 implementation:**
1. If no active channel, return silently
2. JSON-encode: `{"name": name, "data": data}`
3. Send: `ESC]1338;x;i=<active_channel>:<base64-of-json>BEL`

**7770 implementation:**
1. JSON-encode data
2. Send: `ESC]7770;Ta=event,n=<name>;<base64-of-json>BEL`

#### `on(name: string, callback?) → callback | decorator`

Register an event handler. Support both direct call and decorator patterns (if the language supports decorators/closures):

```python
# Direct
tp.on("click", handler)

# Decorator (Python, etc.)
@tp.on("click")
def handler(data): ...
```

Multiple handlers per event name are allowed.

#### `off(name: string, callback) → void`

Remove a previously registered event handler.

#### `get_window_size(timeout: float = 5.0) → {widthPx: int, heightPx: int}`

Query the terminal window dimensions in CSS pixels.

**1338 implementation:**
1. Ensure reader started
2. Allocate next handle
3. Send: `ESC]1338;mq;h=<handle>;wh;wwBEL` (`wh` and `ww` are valueless flags)
4. Wait up to `timeout` seconds for `mr` response
5. Return `{widthPx: ..., heightPx: ...}` or raise timeout error

**7770 implementation:**
1. Allocate next handle
2. Send: `ESC]7770;Ta=size,h=<handle>BEL`
3. Wait for response, return or raise

#### `close() → void`

Close and remove the displayed content.

**1338 implementation:**
1. If active channel exists, send: `ESC]1338;e;i=<active_channel>BEL`
2. Flush stdout
3. Clear active channel, reset rows to 0

**7770 implementation:**
1. Send: `ESC]7770;Ta=closeBEL`
2. If rows > 0, erase with ANSI: `ESC[<rows>A ESC[J`
3. Flush, reset rows

#### `run() → void`

Blocking event loop. Keeps the process alive while handling events.

1. Set `running = true`
2. Install SIGINT handler that sets `running = false`
3. Install SIGTSTP handler (Unix only, see Section 7.2)
4. Ensure stdin reader started
5. Loop: sleep 50ms while `running` is true
6. On exit: restore signal handlers, stop stdin reader

#### `run_async() → void` (if the language has async/await)

Async version using the language's async sleep instead of thread sleep. Same signal handling.

#### `decode_drop(data: dict) → (filename: string, bytes: byte_array)`

Static/utility method to decode file drop events from the iframe.

```
Input:  {"name": "file.txt", "data": "<base64>"}
Output: ("file.txt", <decoded bytes>)
```

### 6.3 Incoming Message Dispatch

The stdin reader calls back with raw message bodies. The client dispatches based on command:

#### 1338 Dispatch (`_handle_incoming_1338`)

Parse with `parse_1338(body)` → `(cmd, kvs, payload)`.

**Wrap the entire handler in a try/catch** — malformed input must never crash the reader thread. Catch value/parse/JSON errors and silently drop the message.

| Command | Direction | Action |
|---------|-----------|--------|
| `r` | Input | **Ready response**. Extract `i` (channel ID, parse as int) and check for `y` flag (accepted). If accepted and channel ID is in `pending_channels`, signal the corresponding threading event. |
| `x` | Input | **Event from iframe**. JSON-parse the payload to get `{name, data}`. Look up listeners for `name` and invoke each with `data`. |
| `mr` | Input | **Metadata response**. Extract `h` (handle string). If handle is in `pending_metadata`, extract `wh` and `ww` as integers, build result dict `{heightPx, widthPx}`, store in pending entry, signal event. |
| `e` | Input | **Channel ended by terminal**. Extract `i` as int. If it matches `active_channel`, set `active_channel = null`. |

#### 7770 Dispatch (`_handle_incoming_7770`, Optional)

Parse with `parse_osc(body)` → `(params, payload)`. Dispatch on `params["a"]`:

| Action | Behavior |
|--------|----------|
| `input` | Event from iframe. JSON-parse payload, invoke listeners for `params["n"]`. |
| `resp` | Response to size query. JSON-parse payload, match `params["h"]` to pending_responses, signal event. |
| `ack` | Acknowledgment. Ignore. |

### 6.4 Suspend/Resume (SIGTSTP)

Extract signal setup into a helper that both `run()` and `run_async()` call:

```
_setup_tstp_handler() → cleanup_fn | null
```

- On Windows: return null (no SIGTSTP)
- On Unix:
  1. Save previous SIGTSTP handler
  2. Install new handler that:
     a. Calls `close()` (removes iframe before suspending)
     b. Flushes stdout
     c. Resets SIGTSTP to default
     d. Sends SIGTSTP to self (process suspends here)
     e. On resume: reinstall this handler
     f. Loop: check if truly foregrounded (`tcgetpgrp(stdin) == getpgrp()`), if not re-suspend
     g. Re-apply raw mode (shell reset it during suspend)
     h. Call `_rebuild()` to restore the iframe
  3. Return a cleanup function that restores the previous handler

```
_rebuild():
    if last_html is not null:
        set_content(last_html, last_rows, lifetime=last_lifetime)
        fire all "ready" listeners with null data
```

### 6.5 Lazy Reader Start

The stdin reader is started lazily — only when first needed (by `set_content`, `get_window_size`, or `run`/`run_async`). This avoids entering raw mode for programs that construct a `Termpaper` instance but don't immediately use it.

```
_ensure_reader_started():
    if not reader_started:
        stdin_reader.start()
        reader_started = true
```

---

## 7. Platform-Specific Concerns

### 7.1 Terminal Raw Mode

| Platform | API | Setup | Notes |
|----------|-----|-------|-------|
| Unix/macOS | termios | `tty.setcbreak(fd)` or equivalent | Preserves ISIG (Ctrl+C works) |
| Windows | Console API | Clear `ENABLE_LINE_INPUT`, `ENABLE_ECHO_INPUT`; keep `ENABLE_PROCESSED_INPUT` | Use `GetStdHandle(STD_INPUT_HANDLE)`, `GetConsoleMode`, `SetConsoleMode` |

### 7.2 Signal Handling

| Signal | Platform | Behavior |
|--------|----------|----------|
| SIGINT | All | Set `running = false` to exit event loop gracefully |
| SIGTSTP | Unix only | Suspend/resume cycle (see Section 6.4) |

Windows does not have SIGTSTP. Guard all SIGTSTP code behind a platform check.

### 7.3 Stdin Reading

| Platform | Method | Encoding |
|----------|--------|----------|
| Unix | `stdin.read(1)` | Returns decoded character |
| Windows | `stdin.buffer.read(1)` | Decode as latin-1 (preserves raw byte values) |

On I/O error (e.g., `EIO` when process is backgrounded on Unix): sleep 50ms and retry. Distinguish this from EOF (empty read = EOF → exit thread).

### 7.4 Language-Specific Adaptations

Different languages may need to adapt certain patterns:

- **Callback registration**: Languages without first-class functions may use interfaces/traits
- **Threading event**: Use the language's equivalent of a condition variable with timeout (e.g., `ManualResetEvent` in C#, `chan` in Go, `std::condition_variable` in C++)
- **Decorator pattern**: The `on()` method's decorator form is optional — direct callback registration is sufficient
- **Async support**: `run_async()` is optional; only implement if the language has native async/await
- **atexit**: Use the language's equivalent (e.g., `Runtime.addShutdownHook` in Java, `atexit` in C)

---

## 8. Conformance Testing

### 8.1 Shared Fixture Files

The repository contains shared test vectors in `spec/vectors/` (they were in `fixtures/` when this was written):

- **`osc-encode-decode.json`**: 7770 protocol encode/decode vectors
- **`chunked-messages.json`**: Chunked message reassembly vectors
- **`edge-cases.json`**: Boundary conditions and error cases

All client SDKs MUST pass these conformance vectors. See `spec/vectors/README.md` for the schema of each file.

### 8.2 Required Test Categories

1. **Protocol encoding**: Verify `encode_1338` produces correct wire format (boolean true → valueless flag, boolean false → omitted, string values → `key=value`)
2. **Protocol parsing**: Verify `parse_1338` correctly splits command, kvs, and payload; verify `z` flag is consumed (removed from returned kvs)
3. **Payload encoding**: Verify base64 roundtrip, compression threshold, compression flag
4. **Chunking**: Verify single-message path (under budget) and multipart path (over budget); verify `p` flag presence/absence; verify kvs only on first part
5. **Stdin reader**: Verify SOH-frame detection; verify non-protocol bytes go to input buffer; verify EOF handling
6. **Client state machine**: Verify channel handshake (start → ready → content); verify event dispatch to listeners; verify metadata query/response correlation; verify close clears state
7. **Edge cases**: Empty payloads, missing keys, malformed messages (should not crash)

### 8.3 Test Utilities

Mock stdin with a pipe or in-memory stream. Feed raw bytes including SOH framing to test the reader state machine without a real terminal.

For client tests, mock stdout capture and stdin injection to verify the full request/response cycle.

---

## 9. Error Handling Philosophy

- **Malformed incoming messages**: Silently drop. Never crash the reader thread. Wrap the entire incoming message handler in a try/catch.
- **Timeout on channel handshake**: Raise a timeout error from `set_content`. The caller decides what to do.
- **Timeout on metadata query**: Raise a timeout error from `get_window_size`.
- **I/O errors on stdin**: Retry with backoff (50ms) for recoverable errors (EIO). Exit reader thread on EOF.
- **No active channel**: `send()` silently returns if there is no active channel. `close()` silently returns if already closed.
- **atexit/cleanup**: The atexit handler calls `close()` wrapped in a try/catch. It must never throw.

---

## 10. Packaging Guidelines

### File Structure

```
clients/<language>/
├── README.md                    # Language-specific usage instructions
├── <build-file>                 # pyproject.toml / Cargo.toml / package.json / etc.
├── src/
│   ├── protocol.<ext>           # Encoding/decoding (pure, no I/O)
│   ├── transport.<ext>          # Chunked sending (writes to stdout)
│   ├── stdin_reader.<ext>       # Background input reader thread
│   └── client.<ext>             # Public API (the main export)
└── tests/
    ├── test_protocol.<ext>      # Protocol unit tests + conformance vectors
    ├── test_transport.<ext>     # Chunking tests
    ├── test_stdin_reader.<ext>  # Input parsing tests
    └── test_client.<ext>        # Integration tests
```

### Public API Surface

Export a single class/struct/module named `Termpaper` with these methods:

| Method | Returns | Description |
|--------|---------|-------------|
| `set_content(html, rows?, lifetime?)` | handle string | Display HTML inline |
| `send(name, data)` | void | Send event to content |
| `on(name, callback)` | void/decorator | Register event handler |
| `off(name, callback)` | void | Remove event handler |
| `get_window_size(timeout?)` | `{widthPx, heightPx}` | Query terminal dimensions |
| `close()` | void | Remove content and end channel |
| `run()` | void | Blocking event loop |
| `run_async()` | void (async) | Async event loop (optional) |
| `decode_drop(data)` | `(filename, bytes)` | Decode file drop event |

All protocol internals (encoding, parsing, chunking, stdin reading) are private implementation details and should not be part of the public API.

### Naming Conventions

Follow the target language's conventions:
- Python: `snake_case` methods, `Termpaper` class
- Rust: `snake_case` methods, `Termpaper` struct
- Go: `PascalCase` exported methods, `Termpaper` struct
- C: `termpaper_` prefixed functions, `termpaper_t` handle
- Ruby: `snake_case` methods, `Termpaper` class
- JavaScript/TypeScript: `camelCase` methods, `Termpaper` class

---

## Appendix A: Command Reference

All 1338 commands, for quick reference. See `reference/designs/1338-protocol.md` for the full specification.

| Cmd | Direction | Purpose | Required KVs | Optional KVs |
|-----|-----------|---------|-------------|--------------|
| `s` | Output | Start channel | `i` (0–255) | — |
| `r` | Input | Ready (response to `s`) | `i` | `y` (flag), `b` (max size) |
| `x` | Both | Transmit data on channel | `i` | `p` (flag, multipart) |
| `e` | Both | End channel | `i` | — |
| `c` | Output | Send content | `h` (rows) | `i`, `t`, `s`, `z` (flag), `lt`, `p` (flag) |
| `mq` | Output | Metadata query | `h` (handle) | `wh` (flag), `ww` (flag) |
| `mr` | Input | Metadata response | `h` | `wh` (pixels), `ww` (pixels) |

## Appendix B: Typical Session Sequence

```
Application                              Terminal
 │                                           │
 │  1. Start channel                         │
 │── s;i=0 ────────────────────────────────>│
 │<─ r;i=0;y ─────────────────────────────│
 │                                           │
 │  2. Send content (possibly multipart)     │
 │── c;h=10;i=0;p:<chunk1> ──────────────>│
 │── c:<chunk2> ──────────────────────────>│  Renders iframe
 │                                           │
 │  3. Bidirectional events                  │
 │<─ x;i=0:<event-from-iframe> ───────────│
 │── x;i=0:<update-to-iframe> ────────────>│
 │                                           │
 │  4. Metadata query                        │
 │── mq;h=1;wh;ww ───────────────────────>│
 │<─ mr;h=1;wh=600;ww=800 ───────────────│
 │                                           │
 │  5. End channel                           │
 │── e;i=0 ────────────────────────────────>│
```

## Appendix C: Key Implementation Pitfalls

1. **Boolean false in kvs**: `encode_1338` must skip `false` values entirely, not stringify them as `"False"` or `"false"`.
2. **`z` flag leaking**: `parse_1338` must remove `z` from the returned kvs after using it for decompression.
3. **Unbounded input buffer**: Cap the keyboard input buffer (4096 entries) to prevent memory growth.
4. **Reader thread crash on malformed input**: Wrap the entire incoming message handler in try/catch. Bare int-parsing or JSON-parsing of untrusted input will throw on malformed data.
5. **Raw mode not restored**: Always restore terminal mode in a finally/defer block, even on unexpected errors. Leaving the terminal in raw mode makes it unusable.
6. **Stdin read blocking**: Without raw/cbreak mode, `read(1)` on stdin blocks until newline in canonical mode. The SOH framing will never be delivered. Raw mode setup must happen before the read loop.
7. **Platform gate for SIGTSTP**: Windows does not have SIGTSTP. All suspend/resume code must be gated behind a platform check.
8. **Flush after every write**: Always flush stdout after writing protocol messages. Terminal emulators may not process partial writes.
