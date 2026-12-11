# Termpaper — High-Level Design

> Status: superseded by [termpaper-rfc.md](../../spec/termpaper-rfc.md); this is the original APC design, before OSC 1533 and the current protocol. Kept for its rationale. For the current code, see [docs/protocol-implementation.md](../../docs/protocol-implementation.md) and [docs/architecture-proposals.md](../../docs/architecture-proposals.md).

Termpaper is a cross-platform terminal emulator built on **Tauri + Xterm.js** whose distinguishing feature is allowing console applications to create **inline browser-based (iframe) interfaces** via a custom APC escape-sequence protocol. Think of it as the Kitty Graphics Protocol, but for interactive HTML/JS content.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [APC Protocol Specification](#2-apc-protocol-specification)
3. [Chunked Transport Protocol](#3-chunked-transport-protocol)
4. [Bidirectional Communication](#4-bidirectional-communication)
5. [Xterm.js Integration](#5-xtermjs-integration)
6. [iframe Sandbox Model](#6-iframe-sandbox-model)
7. [Tauri Backend](#7-tauri-backend)
8. [Event Flow Diagrams](#8-event-flow-diagrams)
9. [Platform Risks & Mitigations](#9-platform-risks--mitigations)
10. [Python Client Library Design](#10-python-client-library-design)

---

## 1. Architecture Overview

### Component Diagram

```
┌─────────────────────────────────────────────────────────────────┐
│                        Tauri Window                             │
│                                                                 │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │                     WebView (Frontend)                    │  │
│  │                                                           │  │
│  │  ┌─────────────────────────────────────────────────────┐  │  │
│  │  │                   Xterm.js                          │  │  │
│  │  │                                                     │  │  │
│  │  │   ┌───────────────────────────────────────────┐     │  │  │
│  │  │   │  Terminal output (regular text)            │     │  │  │
│  │  │   ├───────────────────────────────────────────┤     │  │  │
│  │  │   │  ┌─────────────────────────────────────┐  │     │  │  │
│  │  │   │  │  iframe (App A interface)           │  │     │  │  │
│  │  │   │  │  sandbox="allow-scripts"            │  │     │  │  │
│  │  │   │  └─────────────────────────────────────┘  │     │  │  │
│  │  │   ├───────────────────────────────────────────┤     │  │  │
│  │  │   │  More terminal output                     │     │  │  │
│  │  │   └───────────────────────────────────────────┘     │  │  │
│  │  │                                                     │  │  │
│  │  │        APC Pre-Parser  ←──→  iframe Manager          │  │  │
│  │  └─────────────────────────────────────────────────────┘  │  │
│  │                         ↕ Tauri IPC                       │  │
│  └───────────────────────────────────────────────────────────┘  │
│                             ↕                                   │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │                  Tauri Backend (Rust)                      │  │
│  │                                                           │  │
│  │   PTY Manager  ←──→  Shell Process (bash/pwsh/cmd)        │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
                              ↕ stdin/stdout
                    ┌───────────────────┐
                    │  Console App      │
                    │  (Python, etc.)   │
                    └───────────────────┘
```

### Data Flow Summary

```
Console App  ←→  PTY  ←→  Rust Backend  ←→  Tauri IPC  ←→  Frontend (Xterm.js + iframe Manager)  ←→  iframe
```

- **Regular terminal I/O** flows through the same pipeline but is rendered by Xterm.js as normal text.
- **APC escape sequences** are intercepted by a pre-parser before reaching Xterm.js and routed to the iframe Manager instead of being rendered.
- **iframe→App communication** reverses the path: `postMessage` → host listener → Tauri command → PTY stdin.

---

## 2. APC Protocol Specification

### Wire Format

```
ESC _ T <params> ; <base64_payload> ESC \
│   │ │ │          │                │   │
│   │ │ │          │                │   └─ ST (String Terminator)
│   │ │ │          │                └───── ESC (0x1B)
│   │ │ │          └────────────────────── base64-encoded payload
│   │ │ └───────────────────────────────── comma-separated key=value pairs
│   │ └─────────────────────────────────── "T" (0x54) — Termpaper identifier
│   └───────────────────────────────────── APC introducer "_" (0x5F)
└───────────────────────────────────────── ESC (0x1B)
```

- The `T` identifier (ASCII 84) marks the sequence as a Termpaper APC. It is detected by a pre-parser that scans raw PTY output before it reaches xterm.js.
- The semicolon `;` separates parameters from the payload.
- If there is no payload, the semicolon and payload may be omitted.

### Parameter Keys

| Key   | Name         | Description                                             |
|-------|--------------|---------------------------------------------------------|
| `a`   | action       | The action to perform (see actions below)               |
| `h`   | handle       | Handle ID for request/response correlation (uint32)     |
| `m`   | more         | `1` = more chunks follow; `0` = final chunk (default 0) |
| `ci`  | chunk index  | 0-based index of this chunk within a chunked transfer   |
| `tid` | transport ID | Groups chunks belonging to the same logical message     |
| `n`   | name         | Event name (for `event` and `input` actions)            |
| `s`   | status       | Status code in responses (`ok`, `error`)                |
| `z`   | compressed   | `1` = payload is gzip-compressed before base64 encoding |

### Actions — App→Host (via stdout)

| Action   | Description                              | Required Params       | Payload              |
|----------|------------------------------------------|-----------------------|----------------------|
| `set`    | Set iframe HTML content                  | `a=set`, `h`          | base64(HTML string)  |
| `close`  | Close and remove the iframe              | `a=close`             | (none)               |
| `event`  | Send named event to iframe               | `a=event`, `n`; `h` optional | base64(JSON string)  |
| `resize` | Resize the iframe (rows)                 | `a=resize`, `h`       | base64(JSON: `{"rows": N}`) |

### Actions — Host→App (via stdin)

| Action  | Description                              | Required Params          | Payload              |
|---------|------------------------------------------|--------------------------|----------------------|
| `resp`  | Response to a previous App→Host command  | `a=resp`, `h`, `s`       | base64(JSON string)  |
| `input` | Deliver an input event from the iframe   | `a=input`, `h`, `n`      | base64(JSON string)  |
| `ack`   | Acknowledge receipt of a chunked message | `a=ack`, `tid`           | (none)               |

### 4096-Byte Limit & Overhead Budget

Each APC message (including the ESC sequences) must fit within **4096 bytes**:

```
Component                    Bytes
─────────────────────────────────
ESC _ T                      3
Params (typical max)         ~45   (e.g., a=set,h=4294967295,m=1,ci=999,tid=4294967295)
;                            1
base64 payload               ≤ 4045
ESC \                        2
─────────────────────────────────
Total                        ≤ 4096
```

Conservative payload budget: **~4,000 bytes of base64** per chunk, which encodes **~3,000 bytes of raw data**.

---

## 3. Chunked Transport Protocol

Any message whose encoded APC would exceed 4096 bytes must be split into chunks using the chunked transport protocol.

### Chunk Structure

**First chunk** — carries the full action parameters plus chunk metadata:

```
ESC _ T a=set,h=1,tid=100,ci=0,m=1 ; <base64_chunk_0> ESC \
```

**Intermediate chunks** — carry only transport metadata:

```
ESC _ T tid=100,ci=1,m=1 ; <base64_chunk_1> ESC \
ESC _ T tid=100,ci=2,m=1 ; <base64_chunk_2> ESC \
```

**Final chunk** — `m=0` signals completion:

```
ESC _ T tid=100,ci=3,m=0 ; <base64_chunk_3> ESC \
```

### Reassembly Rules

1. The receiver buffers chunks keyed by `tid`.
2. Chunks are ordered by `ci` (0-based). Out-of-order chunks are buffered and assembled in `ci` order.
3. When a chunk with `m=0` arrives and all preceding `ci` values are present, the payload is concatenated, base64-decoded (and decompressed if `z=1` was set on the first chunk), and the action from the first chunk is executed.
4. The receiver sends an `ack` for the completed transport: `ESC _ T a=ack,tid=100 ESC \`

### Timeouts & Limits

| Constraint          | Value   | Behavior on violation                |
|---------------------|---------|--------------------------------------|
| Incomplete transfer | 10 s    | Discard buffered chunks, log warning |
| Max message size    | 10 MB   | Reject on final chunk, send error response |
| Max concurrent tids | 16      | Reject new tid, send error response  |

---

## 4. Bidirectional Communication

### App→Host Path (stdout)

```
Console App                Shell PTY              Rust Backend           Frontend
    │                          │                       │                     │
    │── write APC to stdout ──→│                       │                     │
    │                          │── PTY read loop ─────→│                     │
    │                          │                       │── Tauri event ─────→│
    │                          │                       │   "pty-output"      │
    │                          │                       │                     │── APC pre-parser
    │                          │                       │                     │   extracts & routes
    │                          │                       │                     │── iframe Manager
    │                          │                       │                     │   executes action
```

### Host→App Path (stdin)

```
iframe                    Frontend                 Rust Backend           Shell PTY          Console App
    │                          │                       │                     │                    │
    │── postMessage ──────────→│                       │                     │                    │
    │                          │── Tauri command ─────→│                     │                    │
    │                          │   "write_to_pty"      │                     │                    │
    │                          │                       │── write APC ───────→│                    │
    │                          │                       │   to PTY stdin      │                    │
    │                          │                       │                     │── deliver to ─────→│
    │                          │                       │                     │   app stdin        │
```

### Handle ID Correlation

- Every App→Host action that expects a response carries a handle ID (`h=<uint32>`).
- The host includes the same `h` value in any `resp` or `input` messages sent back.
- Multiple async responses may reference the same handle ID, enabling streaming or event subscription patterns.
- Handle IDs are generated by the client library (monotonically increasing per session).

### Opt-In Activation

The host does **not** blindly inject APC sequences into a process's stdin. A process must first send at least one valid Termpaper APC via stdout before the host will route any Host→App APC messages to that process's stdin. This prevents confusing applications that are unaware of the protocol.

### One iframe Per Application

Each running application that opts in is assigned a single iframe. If an application sends a `set` action when it already has an iframe, the existing iframe's content is replaced. The application's PID (or a backend-assigned session ID) serves as the implicit iframe owner.

### iframe Lifecycle — Explicit Close Only

An iframe persists until the owning application sends `a=close`, or the user manually dismisses it. Specifically:

- If the application process exits without sending `close`, the iframe **remains visible** in the terminal scrollback.
- This allows "fire and forget" interfaces (e.g., a chart that outlives the script that produced it).
- The host marks orphaned iframes as read-only (no further Host→App communication since the process is gone).

---

## 5. Xterm.js Integration

### APC Parsing via Pre-Parser — No Source Modification Required

Xterm.js does not expose a public `registerApcHandler` API. The public parser API (`IParser`) provides handlers for CSI, DCS, ESC, and OSC sequences, but not APC. To intercept APC sequences, a **pre-parser** scans raw PTY output before it reaches `terminal.write()`:

```typescript
// Pre-parse raw PTY output to extract APC sequences
const { terminalData, apcSequences } = apcParser.parse(rawPtyOutput);

// Non-APC bytes go to xterm.js
terminal.write(terminalData);

// APC sequences go to the iframe manager
for (const apc of apcSequences) {
  iframeManager.handleApc(apc);
}
```

The pre-parser implements a state machine that detects `ESC _` (APC start) and `ESC \` (String Terminator), buffering APC content and passing all other bytes through. It handles APC sequences that span chunk boundaries, since PTY output arrives in arbitrary-sized chunks.

This approach requires **no fork or source modification of xterm.js** and works with any version.

### Inline iframe via Decoration API

Xterm.js provides a **Decoration API** for attaching DOM elements to specific buffer positions:

```typescript
// 1. Write newlines to reserve vertical space
terminal.write('\n'.repeat(rows));

// 2. Create a marker at the line where the iframe should start
const marker = terminal.registerMarker(-rows);

// 3. Attach a decoration
const decoration = terminal.registerDecoration({
  marker,
  width: terminal.cols,   // full terminal width
  height: rows,           // height in terminal rows
});

decoration.onRender((element) => {
  element.appendChild(iframeElement);
});
```

**Cursor advancement**: Before creating the decoration, the host emits `\n` characters equal to the iframe's row height. This pushes the cursor below the iframe region, so subsequent terminal output appears beneath it.

**Scroll synchronization**: Decorations created via the Decoration API automatically scroll with the terminal buffer — no manual scroll tracking needed.

### Fallback — Overlay Positioning

If the Decoration API proves insufficient for very large iframes (e.g., iframes taller than the viewport), the host falls back to an **absolutely positioned overlay `<div>`** layered on top of the terminal:

- Position is computed from the marker's viewport offset.
- Scroll events update the overlay's `top` offset.
- The overlay is hidden when scrolled out of view.

This is a secondary strategy; the Decoration API is preferred.

---

## 6. iframe Sandbox Model

### Sandbox Attributes

```html
<iframe sandbox="allow-scripts"
        srcdoc="..."
        style="width: 100%; border: none;">
</iframe>
```

The `sandbox="allow-scripts"` attribute enables JavaScript execution while blocking:
- Same-origin access to the host page
- Form submission
- Top-level navigation
- Popups and modals
- Pointer lock, presentation, downloads

### Content Security Policy

An inline `<meta>` CSP tag is injected at the top of every `srcdoc` document:

```html
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none';
               script-src 'unsafe-inline';
               style-src 'unsafe-inline';
               img-src data:;
               font-src data:;
               connect-src 'none';">
```

This ensures:
- **No network access** — `connect-src 'none'` blocks `fetch`, `XMLHttpRequest`, WebSocket.
- **No external resources** — `default-src 'none'` blocks loading of external scripts, stylesheets, images, etc.
- **Inline code only** — all JS and CSS must be inline.
- **Data URIs for media** — images and fonts can be embedded as base64 data URIs (served by the application via APC).

### Content Delivery via `srcdoc`

All iframe content is delivered via the `srcdoc` attribute (a string of HTML). No `src` URL is used. This avoids same-origin complications and ensures the iframe is truly sandboxed.

### Injected Runtime — `termpaper` API

Before the application's HTML is inserted into `srcdoc`, the host prepends an injected `<script>` block that provides the `termpaper` communication API:

```javascript
// Injected by the host into every srcdoc
window.termpaper = (() => {
  const listeners = {};

  // Listen for messages from the host
  window.addEventListener('message', (event) => {
    const { name, data } = event.data;
    if (listeners[name]) {
      listeners[name].forEach(cb => cb(data));
    }
  });

  return {
    /** Send a named event to the console application */
    send(name, data) {
      window.parent.postMessage({ type: 'termpaper', name, data }, '*');
    },

    /** Register a handler for a named event from the application */
    on(name, callback) {
      if (!listeners[name]) listeners[name] = [];
      listeners[name].push(callback);
    },

    /** Remove a handler */
    off(name, callback) {
      if (listeners[name]) {
        listeners[name] = listeners[name].filter(cb => cb !== callback);
      }
    }
  };
})();
```

**Usage from within an iframe:**

```html
<button id="btn">Click me</button>
<script>
  document.getElementById('btn').addEventListener('click', () => {
    termpaper.send('button_click', { id: 'btn' });
  });

  termpaper.on('update', (data) => {
    document.body.innerHTML = `<p>Count: ${data.count}</p>`;
  });
</script>
```

---

## 7. Tauri Backend

### PTY Management

The Rust backend uses the **`portable-pty`** crate, which provides a cross-platform API over:
- **Unix**: native PTY via `openpty()`
- **Windows**: ConPTY (Windows 10 1809+)

```
Tauri Backend
├── PTY Manager
│   ├── spawn_shell(shell_path) → (reader, writer, child)
│   ├── read_loop(reader) → emits "pty-output" Tauri events
│   └── write_to_pty(writer, bytes) → Tauri command
├── Shell Detection
│   ├── Unix: $SHELL or fallback to /bin/bash
│   └── Windows: PowerShell (pwsh/powershell.exe) or cmd.exe
└── Session Management
    ├── Track active sessions (PID → PTY handle)
    └── Track opted-in processes (for APC routing)
```

### Transparent Byte Pipe

The backend acts as a **transparent byte pipe** — it does not parse or interpret APC sequences. It reads raw bytes from the PTY and forwards them to the frontend via Tauri events. The frontend (APC pre-parser + Xterm.js + iframe Manager) is responsible for parsing.

```rust
// Simplified read loop
loop {
    let n = pty_reader.read(&mut buf)?;
    if n == 0 { break; }
    app_handle.emit("pty-output", &buf[..n])?;
}
```

```rust
// Simplified write command
#[tauri::command]
fn write_to_pty(session: State<Session>, data: Vec<u8>) {
    session.pty_writer.lock().write_all(&data)?;
}
```

### Shell Detection

| Platform | Default Shell         | Fallback          |
|----------|-----------------------|-------------------|
| Linux    | `$SHELL`              | `/bin/bash`       |
| macOS    | `$SHELL`              | `/bin/zsh`        |
| Windows  | `pwsh.exe` (PS 7+)   | `powershell.exe`, then `cmd.exe` |

The user can override the shell via a configuration setting.

---

## 8. Event Flow Diagrams

### 8.1 Setting iframe Content (Including Chunked Transfer)

```
Console App                    Rust Backend              Frontend (APC Pre-Parser)
    │                               │                          │
    │  // HTML is 9000 bytes, needs 3 chunks                   │
    │                               │                          │
    │─ APC: a=set,h=1,tid=50,      │                          │
    │       ci=0,m=1 ; <chunk0> ───→│── Tauri event ──────────→│
    │                               │                          │─ buffer chunk 0
    │                               │                          │
    │─ APC: tid=50,ci=1,m=1 ;      │                          │
    │       <chunk1> ──────────────→│── Tauri event ──────────→│
    │                               │                          │─ buffer chunk 1
    │                               │                          │
    │─ APC: tid=50,ci=2,m=0 ;      │                          │
    │       <chunk2> ──────────────→│── Tauri event ──────────→│
    │                               │                          │─ reassemble & decode
    │                               │                          │─ create/update iframe
    │                               │                          │   with full HTML
    │                               │                          │
    │                               │                          │─ reassembly complete
    │                               │     Tauri cmd            │
    │                               │←─ write_to_pty ──────────│
    │←─ APC: a=ack,tid=50 ─────────│                          │
    │                               │                          │
    │                               │                          │─ iframe fires "load"
    │                               │     Tauri cmd            │
    │                               │←─ write_to_pty ──────────│
    │←─ APC: a=resp,h=1,s=ok ──────│                          │
    │        payload: {"event":     │                          │
    │         "loaded"}             │                          │
```

### 8.2 User Interacting with iframe (Button Click)

```
User clicks button          iframe                    Frontend              Rust Backend         Console App
        │                      │                          │                      │                    │
        │── click event ──────→│                          │                      │                    │
        │                      │─ termpaper.send(         │                      │                    │
        │                      │   'button_click',        │                      │                    │
        │                      │   {id:'btn'}) ──────────→│                      │                    │
        │                      │   (postMessage)          │                      │                    │
        │                      │                          │── Tauri command ────→│                    │
        │                      │                          │   "write_to_pty"     │                    │
        │                      │                          │   APC: a=input,h=1,  │                    │
        │                      │                          │   n=button_click ;   │                    │
        │                      │                          │   base64({"id":"btn"})│                   │
        │                      │                          │                      │── write to stdin ─→│
        │                      │                          │                      │                    │
        │                      │                          │                      │                    │─ app
        │                      │                          │                      │                    │  handles
        │                      │                          │                      │                    │  event
```

### 8.3 App Sending Event to iframe

```
Console App                    Rust Backend              Frontend              iframe
    │                               │                      │                      │
    │─ APC: a=event,               │                      │                      │
    │       n=update ;              │                      │                      │
    │       base64({"count":42}) ──→│── Tauri event ──────→│                      │
    │                               │                      │── postMessage ──────→│
    │                               │                      │   {name:"update",    │
    │                               │                      │    data:{count:42}}  │
    │                               │                      │                      │─ termpaper.on
    │                               │                      │                      │  callback fires
    │                               │                      │                      │  with {count:42}
```

---

## 9. Platform Risks & Mitigations

### 9.1 ConPTY May Strip or Corrupt APC Sequences

**Risk**: Windows ConPTY is known to filter or modify certain escape sequences. APC sequences (`ESC _`) may be silently stripped.

**Mitigation — OSC Fallback**:
If APC passthrough fails on ConPTY, fall back to an OSC (Operating System Command) sequence which ConPTY is known to pass through:

```
ESC ] 7770 ; T<params>;<base64_payload> BEL
```

- `7770` is a private-use OSC code.
- The payload format after `T` is identical to the APC format.
- Detection: on startup, the backend sends a test APC and checks if the frontend receives it. If not, the backend notifies the client library to use OSC mode.

### 9.2 Xterm.js Decoration API Limitations

**Risk**: The Decoration API may not handle very tall iframes (e.g., >50 rows) well, or may have rendering issues at terminal edges.

**Mitigation — Hybrid Overlay Approach**:
- Use the Decoration API for iframes up to a configurable height threshold.
- For larger iframes, switch to an absolutely positioned overlay `<div>`.
- The overlay tracks its marker position on scroll and hides when out of viewport.
- Both strategies share the same iframe Manager interface.

### 9.3 stdin Multiplexing — APC Mixed with Regular Input

**Risk**: When the host writes APC sequences to a process's stdin, the application must distinguish APC bytes from regular user-typed input.

**Mitigation — Opt-In Activation + Client Library Parsing**:
- A process only receives APC on stdin after it has first sent an APC on stdout (opt-in).
- The client library installs an input filter that buffers stdin and extracts complete APC sequences, delivering them to the Termpaper event system while passing non-APC bytes through to the application's normal input handling.
- Applications without the client library never receive APC on stdin.

### 9.4 Large Payloads & Performance

**Risk**: Transferring large HTML documents (e.g., complex visualizations with embedded images) over APC may be slow due to base64 overhead and chunking.

**Mitigation — Optional gzip Compression**:
- The `z=1` parameter indicates the payload is gzip-compressed before base64 encoding.
- Compression ratio for HTML/JS/SVG is typically 5–10x, significantly reducing chunk count.
- The client library transparently compresses payloads above a configurable threshold (default: 4 KB).

### 9.5 Security — Malicious iframe Content

**Risk**: An application could attempt to craft iframe content that escapes the sandbox.

**Mitigation — Defense in Depth**:
- `sandbox="allow-scripts"` prevents origin access, navigation, and forms.
- CSP blocks all network access and external resource loading.
- `srcdoc` avoids URL-based content loading entirely.
- The injected runtime uses `postMessage` with structured data — no `eval` or DOM injection across the boundary.
- Future: Tauri's webview isolation features can add an additional layer.

---

## 10. Python Client Library Design

The Python client library provides a high-level API that wraps the APC protocol, handling chunking, handle management, and stdin APC parsing.

### Installation

```bash
pip install termpaper
```

### API Overview

```python
from termpaper import Termpaper

tp = Termpaper()

# Set iframe content (automatically chunks if needed)
tp.set_content("""
<h1>Hello from Python</h1>
<button id="btn">Click me</button>
<script>
  termpaper.on('update', (data) => {
    document.getElementById('btn').textContent = data.label;
  });
  document.getElementById('btn').addEventListener('click', () => {
    termpaper.send('click', { id: 'btn' });
  });
</script>
""")

# Listen for events from the iframe
@tp.on('click')
def handle_click(data):
    print(f"Button {data['id']} clicked!")
    tp.send('update', {'label': 'Clicked!'})

# Send event to iframe
tp.send('update', {'label': 'Ready'})

# Start event loop (blocks, processes stdin for APC)
tp.run()

# Or integrate with asyncio
# await tp.run_async()

# Close iframe when done
tp.close()
```

### Class: `Termpaper`

| Method | Description |
|--------|-------------|
| `Termpaper()` | Initialize, detect terminal capabilities |
| `set_content(html: str) → int` | Set iframe HTML content. Returns handle ID. Automatically chunks and compresses large payloads. |
| `send(name: str, data: Any)` | Send a named event with JSON payload to the iframe |
| `on(name: str, callback: Callable)` | Register handler for named events from the iframe |
| `off(name: str, callback: Callable)` | Remove an event handler |
| `close()` | Close and remove the iframe |
| `run()` | Start the blocking event loop (reads stdin for APC) |
| `run_async()` | Async version of `run()` for asyncio integration |

### Internal Responsibilities

- **Handle ID generation**: monotonically increasing uint32, wraps at 2^32.
- **Chunking**: splits payloads exceeding the byte budget into properly framed APC chunks with `tid`, `ci`, and `m` parameters.
- **Compression**: transparently gzip-compresses payloads above 4 KB before base64-encoding (sets `z=1`).
- **stdin parsing**: installs a non-blocking reader on stdin that detects `ESC _ T ... ESC \` sequences and routes them to registered event handlers, while passing all other input to the application's normal stdin.
- **Capability detection**: on first use, sends a probe APC and waits for a response. Falls back to OSC mode if APC is not passed through (ConPTY workaround).

### Raw Protocol Documentation

The APC wire format (Section 2) is fully documented so that developers can implement clients in any language without the Python library. The protocol is entirely text-based (ASCII control codes + base64), requiring no special binary encoding beyond what any language's standard library provides.
