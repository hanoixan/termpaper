# TCP Side-Channel Workaround (Rejected)

> Status: historical. The files it names (`src/iframe-host.ts`, `src/iframe-manager.ts`, their tests, `echo_test.py`) and the 7770 protocol are gone; input now travels as SOH-framed messages (see [the RFC](../../spec/termpaper-rfc.md)).

## Problem

Windows ConPTY silently consumes VT escape sequences written to its input pipe.
When the TS frontend writes OSC 7770 messages (iframe → Python direction) via
`write_to_pty`, ConPTY's VT parser intercepts and discards them before they
reach the child process's stdin. This breaks all bidirectional communication
(edit.py, echo_test.py input events, etc.).

Unix PTYs pass raw bytes from master to slave — ConPTY does not.

## Approach

Create a TCP localhost side-channel that bypasses ConPTY entirely for termpaper
input messages. The output direction (Python → iframe) continues to use the PTY
since ConPTY passes unknown sequences through on output.

## Changes

### Rust — `src-tauri/src/pty.rs`

- Added `input_stream: Arc<Mutex<Option<TcpStream>>>` field to `PtySession`.
- In `spawn_shell`: bind a `TcpListener` on `127.0.0.1:0` (OS-assigned port),
  set `TERMPAPER_INPUT_PORT=<port>` env var on the `CommandBuilder`, then spawn
  a background thread that calls `listener.accept()` and stores the resulting
  `TcpStream` in `input_stream`.

### Rust — `src-tauri/src/lib.rs`

- New Tauri command `write_to_input`: locks `session.input_stream`, writes data
  to the TCP stream with `write_all` + `flush`. Returns an error if the
  connection hasn't been established yet.
- Registered `write_to_input` in `generate_handler!`.

### TypeScript — `src/main.ts`

- Added `writeToInput()` function that invokes the `write_to_input` Tauri
  command (mirrors `writeToPty` but targets the TCP channel).
- Passed `writeToInput` as a third argument to `IframeManager` and as the
  write function for `IframeHost`.

### TypeScript — `src/iframe-host.ts`

- Constructor parameter renamed from `writeToPty` to `writeToInput`.
- `handleMessage` writes APC input messages via `writeToInput` instead of
  `writeToPty`.

### TypeScript — `src/iframe-manager.ts`

- Constructor takes a third parameter `writeToInput`.
- `sendResponse` (used for `a=resp` and `a=size` replies) writes via
  `writeToInput` instead of `writeToPty`.
- `writeToPty` is still used for terminal control signals (Ctrl+C in
  `onBackground`/`onKill` handlers).

### Python — `clients/python/src/termpaper/stdin_reader.py`

- On init, checks `TERMPAPER_INPUT_PORT` env var.
- If set, connects a TCP socket to `127.0.0.1:<port>` and wraps it with
  `socket.makefile('r', encoding='utf-8')`.
- `_read_loop` reads from the TCP file object instead of `sys.stdin` when the
  TCP connection is available. Same OSC 7770 parsing state machine.
- Falls back to stdin when env var is absent (Unix, tests with `_stdin` param).

### Tests

- `tests/iframe-host.test.ts`: renamed `writeToPty` mock to `writeToInput`.
- `tests/iframe-manager.test.ts`: added `writeToInput` mock as third constructor
  arg. Size-action tests assert against `writeToInput` instead of `writeToPty`.
  Tests for `onBackground`/`onKill` still assert `writeToPty` (Ctrl+C).

## Why Rejected

A simpler approach exists: encode input messages as plain text (no ESC prefix)
so ConPTY doesn't intercept them, and filter them from the stdin stream. This
avoids the TCP listener, background accept thread, socket connection, env var
plumbing, and the `write_to_input` Tauri command. See the SOH-framed text
protocol design that replaced this.
