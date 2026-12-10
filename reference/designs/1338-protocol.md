# OSC 1338: Cross-PTY Inline Content and Bidirectional Channels

## Status

Superseded by `reference/designs/termpaper-rfc.md`, the Termpaper protocol, which is authoritative. Kept as a record of the first design.

## Abstract

This document specifies a protocol for structured communication between applications and terminal emulators over a standard pseudoterminal (PTY). The protocol provides two capabilities: (1) delivery of representational content (HTML) for inline display, and (2) establishment of bidirectional data channels. Communication uses only byte values that survive all common PTY implementations including Unix PTY, Windows ConPTY, SSH, and terminal multiplexers.

## 1. Introduction

Terminal applications today are limited to character-cell output. Protocols like iTerm2's OSC 1337 extended this by allowing inline image display, but only in the output direction.

OSC 1338 generalizes this pattern to support arbitrary representational content (beginning with HTML) and adds a bidirectional channel mechanism so that the displayed content and the application can communicate. The protocol operates entirely over stdin and stdout, requiring no side-channel (TCP, Unix socket, etc.), making it suitable for use over SSH and through terminal multiplexers.

### 1.1 Conventions

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in RFC 2119.

### 1.2 Terminology

- **Application**: The child process running inside the PTY (e.g., a Python script).
- **Terminal**: The hosting terminal emulator that owns the PTY master side.
- **Output direction**: Application to terminal (stdout).
- **Input direction**: Terminal to application (stdin).
- **Channel**: A bidirectional data path identified by an integer, established by handshake.

## 2. Transport Safety

### 2.1 Output Direction

The output direction uses Operating System Command (OSC) escape sequences, which pass through Windows ConPTY and Unix PTY layers reliably. The protocol registers OSC number **1338**.

### 2.2 Input Direction

The `ESC` byte (0x1B) triggers VT sequence parsing in ConPTY's input pipeline and MUST NOT be used to frame input-direction messages. Instead, the protocol uses `SOH` (0x01) as the message introducer.

Of the 32 ASCII control characters (0x00–0x1F), only 8 pass through all PTY layers on all tested platforms (Unix cooked/raw mode, Windows ConPTY) in the input direction:

| Byte | Name |
|------|------|
| 0x01 | SOH |
| 0x02 | STX |
| 0x05 | ENQ |
| 0x06 | ACK |
| 0x10 | DLE |
| 0x1D | GS |
| 0x1E | RS |
| 0x1F | US |

The input framing (Section 3) uses only SOH from this set, plus BEL (0x07) as a string terminator. BEL is safe in the input direction on all tested platforms.

The following bytes are known unsafe in the input direction and MUST NOT appear in protocol framing:

| Byte | Reason |
|------|--------|
| 0x03 (ETX) | Generates SIGINT / CTRL_C_EVENT |
| 0x04 (EOT) | EOF on Unix |
| 0x0A (LF) | Line submit on ConPTY |
| 0x0D (CR) | Line submit on ConPTY |
| 0x11 (DC1) | XON flow control |
| 0x13 (DC3) | XOFF flow control |
| 0x1A (SUB) | SIGTSTP on Unix; EOF on Windows (known bug) |
| 0x1B (ESC) | Triggers ConPTY VT input parser |
| 0x1C (FS) | SIGQUIT on Unix |

## 3. Message Format

### 3.1 Common Structure

All messages in both directions share the same body format:

```
<Header> <Command> <KVPairs> <Payload> <ST>
```

Where:

- **Header**: Direction-specific introducer (Section 3.2).
- **Command**: One or two lowercase ASCII characters identifying the action.
- **KVPairs**: Zero or more key-value pairs, each preceded by `;`. See Section 3.3.
- **Payload**: An optional base64-encoded data block, preceded by `:`. See Section 3.4.
- **ST**: String Terminator. See Section 3.5.

### 3.2 Headers

Output (application to terminal):

```
HOUT = ESC ] 1338;
       0x1B 0x5D 0x31 0x33 0x33 0x38 0x3B
```

Input (terminal to application):

```
HIN = SOH 1338;
      0x01 0x31 0x33 0x33 0x38 0x3B
```

Spaces in the definitions above are symbol divisions, not literal bytes. The headers share the same trailing structure (`1338;`). They differ only in the introducer byte(s): `ESC ]` for output, `SOH` for input. This symmetry allows parsers to share most of their logic.

### 3.3 Key-Value Pairs

```
KVPairs = *( ";" key [ "=" value ] )
```

Each pair is preceded by a semicolon (0x3B). A key MAY have an associated value separated by `=` (0x3D), or it MAY be valueless (a flag). Keys and values consist of printable ASCII characters (0x20–0x7E) excluding `;`, `=`, `:`, and `BEL`.

### 3.4 Payload

```
Payload = [ ":" base64 ]
```

If present, the payload is preceded by a colon (0x3A). The content is encoded using Base64 (RFC 4648). Since the Base64 alphabet (A–Z, a–z, 0–9, +, /, =) does not include BEL (0x07) or ESC (0x1B), the string terminator is unambiguous and no length prefix is required.

Any command with a payload MAY include the valueless key `z` to indicate that the payload is gzip-compressed (RFC 1952) before Base64 encoding. When `z` is present, the receiver MUST gunzip after Base64-decoding. Senders SHOULD compress payloads larger than 4 KB.

### 3.5 String Terminator

The string terminator (ST) ends every message. Two forms are defined:

- **BEL**: 0x07. Supported in both directions.
- **ESC \\**: 0x1B 0x5C. Supported in the output direction ONLY. Terminals MUST accept both forms on output. Applications MUST NOT rely on receiving ESC \\ in the input direction, as ESC is unsafe through ConPTY's input path.

Terminals sending input-direction messages MUST use BEL as the terminator.

### 3.6 Maximum Message Size

All implementations MUST support a maximum payload size of at least 65,536 bytes (64 KB) per individual message (including header, parameters, and Base64 payload).

The `c` (content) command has no channel negotiation and therefore MUST limit each part to the default maximum of 64 KB. Applications SHOULD use multipart delivery (Section 3.7) for content larger than this limit.

For `x` (transmit) commands on an established channel, the terminal MAY advertise a larger maximum via the `b` parameter in the `r` (ready) response (Section 4.2). If `b` is not present, the default 64 KB limit applies.

### 3.7 Multipart Messages

Any command MAY be sent as multiple parts. The valueless key `p` indicates that the current message is a non-final part. The absence of `p` indicates the final (or only) message.

```
HOUT c;p;h=10:PGh0bWw+ BEL       (part, not final)
HOUT c;p:PGJvZHk+        BEL       (part, not final)
HOUT c:PC9ib2R5Pg==      BEL       (final part)
```

The receiver MUST buffer parts and process the complete message upon receipt of the final part (the one without `p`). Parameters from the first part apply to the assembled message. Subsequent parts SHOULD carry only `p` and the payload.

Each individual part MUST NOT exceed the applicable maximum message size (Section 3.6).

## 4. Commands

### 4.1 `s` — Start Channel (Output Only)

Requests establishment of a bidirectional channel.

```
HOUT s;i=<id> ST
```

**Parameters:**

| Key | Required | Value | Description |
|-----|----------|-------|-------------|
| `i` | REQUIRED | Integer, 0–255 | Application-scoped channel identifier |

The terminal MUST respond with an `r` command (Section 4.2). If no response arrives within a RECOMMENDED timeout of 2 seconds, the application SHOULD assume the terminal does not support the protocol.

### 4.2 `r` — Ready (Input Only)

Terminal response to a channel start request.

```
HIN r;i=<id>[;y][;b=<maxsize>] ST
```

**Parameters:**

| Key | Required | Value | Description |
|-----|----------|-------|-------------|
| `i` | REQUIRED | Integer, 0–255 | Channel identifier from the `s` request |
| `y` | OPTIONAL | Valueless | Present if the terminal accepts the channel. If absent, the request is rejected. |
| `b` | OPTIONAL | Integer | Maximum message size in bytes that the terminal can handle for `x` commands on this channel. If absent, the default of 65,536 bytes applies. |

If `y` is present, the channel is established and both sides MAY send `x` commands on it. If `y` is absent, the channel was not created.

### 4.3 `x` — Transmit (Either Direction)

Sends a data packet through an established channel.

```
HOUT x;i=<id>:<base64> ST      (application to terminal)
HIN  x;i=<id>:<base64> ST      (terminal to application)
```

**Parameters:**

| Key | Required | Value | Description |
|-----|----------|-------|-------------|
| `i` | REQUIRED | Integer, 0–255 | Channel identifier |

The payload contains the packet data, Base64-encoded. The interpretation of packet contents is defined by the channel's consumer (e.g., JSON events for iframe communication).

The `x` command supports multipart delivery via the `p` key (Section 3.7). Each part MUST NOT exceed the maximum message size negotiated for the channel (Section 4.2) or the default of 65,536 bytes.

### 4.4 `e` — End Channel (Either Direction)

Terminates a bidirectional channel.

```
HOUT e;i=<id> ST      (application ends channel)
HIN  e;i=<id> ST      (terminal ends channel)
```

**Parameters:**

| Key | Required | Value | Description |
|-----|----------|-------|-------------|
| `i` | REQUIRED | Integer, 0–255 | Channel identifier |

After an `e` command is sent or received, no further `x` commands SHALL be sent on that channel. The channel identifier MAY be reused in a subsequent `s` request.

No response is required.

### 4.5 `c` — Content (Output Only)

Delivers representational content for inline display.

```
HOUT c;h=<rows>[;i=<id>][;t=<type>][;s=<size>][;z]:<base64> ST
```

**Parameters:**

| Key | Required | Value | Description |
|-----|----------|-------|-------------|
| `h` | REQUIRED | Integer, 1–65535 | Terminal rows to reserve for display |
| `i` | OPTIONAL | Integer, 0–255 | Channel identifier for bidirectional communication with the content. Default: none (standalone). |
| `t` | OPTIONAL | String, max 32 chars | Content type. Default: `html`. Currently only `html` is defined. |
| `s` | OPTIONAL | Integer, 0–2^64-1 | Total unencoded, uncompressed payload size in bytes. Used for progress indication. |
| `z` | OPTIONAL | Valueless | Payload is gzip-compressed (RFC 1952) before Base64 encoding. |
| `lt` | OPTIONAL | `con` or `inf` | Content lifetime. `con`: content is removed when the channel connection ends (via `e` command). `inf`: content persists until manually dismissed. Default: `inf`. |

The terminal MUST:
1. Decode the Base64 payload (decompressing first if `z` is present).
2. Render the content inline at the current cursor position. For `t=html`, this means displaying an HTML document in a sandboxed iframe that is `h` rows tall, centered, and as wide as the terminal window.
3. Advance the cursor by `h` rows.

If `i` is present, it MUST reference a channel previously established via `s`/`r`. The terminal uses this channel to relay events between the rendered content and the application. If `i` is absent, the content is standalone with no communication channel.

The `c` command supports multipart delivery via the `p` key (Section 3.7). The `h`, `i`, `t`, `s`, and `z` parameters MUST appear on the first part. Subsequent parts carry only `p` and the payload. Each part MUST NOT exceed 65,536 bytes, as there is no channel negotiation for content delivery.

### 4.6 `mq` — Metadata Query (Output Only)

Requests metadata from the terminal.

```
HOUT mq;h=<handle>[;wh][;ww] ST
```

**Parameters:**

| Key  | Required | Value     | Description |
|------|----------|-----------|-------------|
| `h`  | REQUIRED | String    | Caller-chosen handle, echoed in the response for correlation |
| `wh` | OPTIONAL | Valueless | Request window height in CSS pixels |
| `ww` | OPTIONAL | Valueless | Request window width in CSS pixels |

The terminal MUST respond with an `mr` command (Section 4.7). If no response arrives within a RECOMMENDED timeout of 2 seconds, the application SHOULD assume the terminal does not support metadata queries.

### 4.7 `mr` — Metadata Response (Input Only)

Terminal response to a metadata query.

```
HIN mr;h=<handle>[;wh=<pixels>][;ww=<pixels>] ST
```

**Parameters:**

| Key  | Required    | Value   | Description |
|------|-------------|---------|-------------|
| `h`  | REQUIRED    | String  | Handle from the `mq` request |
| `wh` | CONDITIONAL | Integer | Window height in CSS pixels. Present if `wh` was requested. |
| `ww` | CONDITIONAL | Integer | Window width in CSS pixels. Present if `ww` was requested. |

## 5. Normal Data Coexistence

Protocol messages and normal terminal data coexist on the same file descriptors. Normal data may appear before or after any complete protocol message, but never within one.

**Output direction**: The terminal's parser scans the PTY output stream for `ESC ] 1338;`. Upon matching this header, the parser consumes all subsequent bytes as part of the protocol message until ST is encountered. Bytes outside of protocol messages are rendered as normal terminal output.

**Input direction**: The application's parser scans stdin for `SOH` (0x01) followed by `1338;`. Upon matching this header, the parser consumes all subsequent bytes as part of the protocol message until BEL is encountered. Bytes outside of protocol messages are normal keyboard/paste data. SOH does not occur in normal keyboard input, so the boundary is unambiguous.

## 6. Typical Session

```
 Application                              Terminal
  |                                           |
  |  [Normal PTY operation]                   |
  |                                           |
  |  1. Query terminal dimensions             |
  |── HOUT mq;h=1;wh;ww ST ────────────────>|
  |<─ HIN  mr;h=1;wh=600;ww=800 ST ────────|
  |                                           |
  |  2. Start a channel                       |
  |── HOUT s;i=0 ST ────────────────────────>|
  |<─ HIN  r;i=0;y;b=131072 ST ────────────|
  |                                           |
  |  3. Send content, bound to the channel    |
  |── HOUT c;h=10;i=0;p:<chunk1> ST ───────>|
  |── HOUT c:<chunk2> ST ──────────────────>|  Render iframe
  |                                           |
  |  4. Content communicates via the channel  |
  |  (user types on keyboard)                 |
  |  raw keystrokes ────────────────────────>|  Normal stdin
  |                                           |
  |<─ HIN  x;i=0:<event-json> ST ──────────|  Iframe → app
  |── HOUT x;i=0:<update-json> ST ─────────>|  App → iframe
  |                                           |
  |  5. End channel                           |
  |── HOUT e;i=0 ST ──────────────────────>|
  |                                           |
  |  [Normal PTY operation]                   |
```

## 7. Security Considerations

- Content rendered as HTML MUST be sandboxed. Terminals SHOULD use iframe sandboxing with only `allow-scripts` enabled. `allow-same-origin` MUST NOT be granted.
- Applications SHOULD validate channel identifiers on received messages and discard messages for unknown or closed channels.
- Terminals MUST NOT execute protocol commands received from the PTY output of untrusted applications without user awareness, as a malicious application could attempt to inject content.

## 8. IANA Considerations

This document uses OSC parameter number 1338 from the private-use range. No IANA registration is required.

## 9. References

- iTerm2 Inline Images Protocol, OSC 1337: https://iterm2.com/documentation-images.html
- RFC 4648: The Base16, Base32, and Base64 Data Encodings
- RFC 1952: GZIP file format specification
- RFC 2119: Key words for use in RFCs
- ECMA-48: Control Functions for Coded Character Sets (OSC definition)
- Microsoft ConPTY: https://devblogs.microsoft.com/commandline/windows-command-line-introducing-the-windows-pseudo-console-conpty/
