# The Termpaper Protocol (OSC 1338)

## Status of this document

Pre-RFC draft, 2026-10-15. Not yet released.

- **What it covers.** This document specifies the complete protocol:
  - line feed mode;
  - canvas address mode;
  - scopes, with their handshake, heartbeat and state hash;
  - the channels between a program and its content;
  - metadata.
- **What it replaces.**
  - It supersedes `reference/designs/1338-protocol.md`.
  - It is authoritative for the wire format over `tmp/canvas-addressing-spec.md`, which remains the design rationale and implementation plan for canvas address mode.
  - The legacy OSC 7770 encoding and its TCP side channel are out of scope.
- **Appendices.** Appendix B records where the current Termpaper implementation differs, and documents Termpaper's page script interface. It is informative; the body is normative.

**Design principle.** The application owns its state, and the terminal's copy of it is disposable. Anything that may desynchronise the two is made cheap to detect and cheap to recover from:
- a program rebuilds its display by repeating its opening sequence;
- the heartbeat tells it when it must.

## Abstract

The Termpaper protocol lets a program running in a terminal display rich content and exchange messages with it, using only its standard input and output. That makes it work through a Unix PTY, Windows ConPTY, SSH and terminal multiplexers. It has two display modes:
- **Line feed mode** shows an HTML document in a band of rows at the cursor.
- **Canvas address mode** binds pieces of live, page-drawn pixel canvases to individual character cells, so that ordinary printed text carries images, video or custom glyphs. In a terminal without the protocol, that same text is the fallback.

**Scopes** keep the definitions of different programs apart:
- A program that only draws opens an **output-only** scope, with no reply.
- A program that also wants messages back opens a **handshake** scope. That gives it a short scope id, a channel to each of its items, and a heartbeat that tells it, by a chained hash of everything it sent, whether the terminal's state still matches its own.

---

## 1. Introduction

### 1.1 Conventions

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY" and "OPTIONAL" are to be interpreted as described in RFC 2119.

In examples, `E]` is ESC `]` (0x1B 0x5D), `\a` is BEL (0x07), `E[` is ESC `[`, and `SOH` is 0x01. Spaces in syntax definitions separate symbols and are not literal bytes.

### 1.2 Terminology

| Term | Meaning |
|---|---|
| Application, program | The process running inside the PTY |
| Terminal | The terminal emulator holding the PTY's master side |
| Pane | One PTY session in the terminal, with its own screen buffers |
| Output direction | Application to terminal (the application's stdout) |
| Input direction | Terminal to application (the application's stdin) |
| Scope | The namespace of one program's items, canvases and textures |
| Scope key | The 6-character key a program generates for its scope (6.1) |
| Short id | The 1–5 character id a terminal assigns to a handshake scope (6.3) |
| Output-only scope | A scope opened without a handshake. The terminal never writes to it |
| Handshake scope | A scope opened with a handshake. It has channels and a heartbeat |
| Item | Something a program displays: line feed content (`i`) or a canvas (`v`) |
| Channel | The path for `x` messages between a program and one of its items, in a handshake scope |
| Canvas | A sandboxed HTML page drawing into a pixel canvas of fixed size |
| Texture | A source rectangle of a canvas mapped onto a rectangle of cells, with a blend configuration |
| Draw run | Text printed while a draw pen is set |
| Anchor | The cell of the first character printed in a draw run |
| Binding | A texture and an offset, stamped into a cell when a character is printed during a run |
| Live / frozen | A live canvas updates every cell drawn from it; a frozen one shows its last frame |
| Lapse | The terminal's decision that a handshake scope's program is gone (6.6) |

### 1.3 Overview

| Area | Commands | Section |
|---|---|---|
| Metadata | `mq`, `mr`, `ms` | 5 |
| Scopes and liveness | `sc`, `sr`, `hb`, `hr` | 6 |
| Channels | `x`, `e` | 7 |
| Line feed mode | `c` | 8 |
| Canvas address mode | `cv`, `cx`, `td`, `tx`, `d`, `dr`, `bl` | 9 |

Both display modes may be used in one pane, at the same time. Neither needs a mode switch. Every display message belongs to a scope.

---

## 2. Transport

### 2.1 Output direction

Messages from the application are Operating System Command (OSC) sequences with the number **1338**, which every PTY layer passes through.

### 2.2 Input direction

ConPTY's input pipeline parses ESC (0x1B) as the start of a VT sequence, so ESC MUST NOT frame input-direction messages. They are introduced by SOH (0x01) and terminated by BEL (0x07).

Of the 32 C0 control characters, only these pass through all PTY layers (Unix cooked and raw modes, Windows ConPTY) in the input direction:

| Byte | Name |
|---|---|
| 0x01 | SOH |
| 0x02 | STX |
| 0x05 | ENQ |
| 0x06 | ACK |
| 0x10 | DLE |
| 0x1D | GS |
| 0x1E | RS |
| 0x1F | US |

BEL is also safe in the input direction. These bytes MUST NOT appear in input framing:

| Byte | Reason |
|---|---|
| 0x03 (ETX) | Generates SIGINT / CTRL_C_EVENT |
| 0x04 (EOT) | EOF on Unix |
| 0x0A (LF), 0x0D (CR) | Line submit on ConPTY |
| 0x11 (DC1), 0x13 (DC3) | XON/XOFF flow control |
| 0x1A (SUB) | SIGTSTP on Unix; EOF on Windows |
| 0x1B (ESC) | Triggers ConPTY's VT input parser |
| 0x1C (FS) | SIGQUIT on Unix |

### 2.3 Coexistence with normal data

Protocol messages and normal data share the same streams. Normal data may appear before or after a complete message, never inside one.

- **Output.** The terminal scans the output stream for `ESC ] 1338 ;` and consumes everything up to the string terminator as one message. Bytes outside messages are rendered as usual. OSC sequences with other numbers are not affected.
- **Input.** The application scans stdin for `SOH 1338 ;` and consumes everything up to BEL as one message. Bytes outside messages are keyboard or paste data.

### 2.4 Ordering and raw input

The protocol relies on the PTY delivering bytes in order, in each direction. The chained hash (6.5) depends on it.

A program with a handshake scope open MUST, for as long as the scope lives, read stdin so that input-direction messages arrive intact and are not echoed:
- **Unix:** non-canonical mode, with echo off;
- **Windows:** console line input and echo input turned off.

In canonical mode, long messages are cut at the line limit and echoed back to the screen. Output-only programs read nothing and are unaffected.

### 2.5 When the terminal writes to stdin

The terminal writes input-direction messages only:
- in reply to a message the program just sent (`mr`, `sr`, `hr`);
- or to a live handshake scope (`x`, `e`, `be`, and `mr` for `ms` subscriptions).

It MUST NOT write to stdin for an output-only scope, a lapsed scope, or no scope. Whatever it writes would otherwise be read by whichever process is in the foreground, such as the shell.

---

## 3. Message format

### 3.1 Structure

```
message  = header command *( ";" key [ "=" value ] ) [ ":" payload ] ST
header   = ESC "]" "1338;"        (output direction)
         / SOH "1338;"            (input direction)
command  = 1*2( %x61-7A )         (one or two lowercase letters)
```

- **Keys and values** consist of printable ASCII (0x20–0x7E), excluding `;`, `=` and `:`. A key without `=` is a **flag**. Keys may appear in any order, and a key given twice takes its last value.
- **Unknown keys** MUST be ignored. Applications rely on this to probe for features (5.3).
- **Unknown commands** MUST be ignored.
- **Malformed messages** MUST be ignored as a whole. A message is malformed when it lacks a required key, has a value out of range or of the wrong form, or lacks a scope key where one is required.

### 3.2 Numbers

Every numeric value is a decimal integer without sign or leading `+`, unless its key defines otherwise. The exceptions are:
- `cw`, `ch` and `dpr` in `mr`, which may have a decimal fraction (5.2);
- `o` in `d` and `dr`, whose parts may be negative (9.4);
- hashes, which are hexadecimal (6.5).

### 3.3 Payload

The payload, when present, follows the first `:` and is Base64 (RFC 4648, with padding). The Base64 alphabet contains neither BEL nor ESC, so the terminator is unambiguous without a length.

- **Compression.** The flag `z` on any command with a payload means the payload was gzip-compressed (RFC 1952) before Base64 encoding. The receiver MUST decode, then gunzip. Senders SHOULD compress payloads larger than 4 KB, except media that is already compressed.

### 3.4 String terminator

- **Output direction:** BEL, or ESC `\`. Terminals MUST accept both.
- **Input direction:** BEL only. Terminals MUST send BEL there, and applications MUST NOT rely on receiving ESC `\`.

### 3.5 Message size

- **Per message.** Every implementation MUST accept messages of at least 65,536 bytes, header and terminator included. Each part of a multipart message is a message for this purpose.
- **Assembled messages.** Every implementation MUST accept a multipart message that assembles to 10 MiB of decoded payload, and a blob (9.9) of 256 MiB.
- **No negotiation.** These limits are fixed. A program never has to ask for them, and a terminal never advertises different ones.

### 3.6 Multipart messages

Any command with a payload MAY be sent in parts:
- **Marking parts.** The flag `p` marks every part except the last.
- **Keys.** The first part carries all of the message's keys. Every later part MUST repeat the scope key `k` and the command's **routing keys**, and SHOULD carry nothing else. Other keys on later parts MUST be ignored.
- **Matching.** The receiver matches each part to its message by command, `k` and routing keys.
- **Assembly.** The receiver concatenates the Base64 text of the parts in order, then decodes it, gunzipping when the first part had `z`.

| Command | Routing keys |
|---|---|
| `c` | `i` |
| `cv` | `v` |
| `x` | `i` or `v`, whichever the message carries |
| `bl` | `v`, `n` |

**Interleaving.** Multipart messages with different routing may interleave freely, with each other and with single-part messages. Two multipart messages with the same command, `k` and routing keys MUST NOT interleave.

**Timeouts.** An incomplete message is discarded if its next part does not arrive within 10 seconds. A blob (9.9) has no timeout while its scope is alive.

### 3.7 The scope key on messages

Every message about a scope's items, canvases, textures or draw runs MUST carry `k`:
- a handshake scope's **short id**, once the handshake has completed;
- otherwise, the scope's full **key**.

There is no "current scope". Messages without a required `k` are malformed. Section 4 lists which commands require `k`. Input-direction messages for a scope always carry its `k`, so a program discards any message whose `k` is not its own.

---

## 4. Command summary

| Cmd | Dir | `k` | Name | Section |
|---|---|---|---|---|
| `mq` | out | no | Metadata query | 5.1 |
| `mr` | in | no | Metadata response | 5.2 |
| `ms` | out | short id | Metadata subscribe | 5.4 |
| `sc` | out | key or short id | Scope open or end | 6.2 |
| `sr` | in | key | Scope reply | 6.3 |
| `hb` | out | short id | Heartbeat | 6.5 |
| `hr` | in | short id | Heartbeat reply | 6.5 |
| `x` | both | short id | Transmit | 7.2 |
| `e` | both | short id | End an item's channel | 7.3 |
| `c` | out | yes | Content (line feed mode) | 8 |
| `cv` | out | yes | Canvas define | 9.2 |
| `td` | out | yes | Texture define | 9.3 |
| `d` | out | yes | Draw run start or end | 9.4 |
| `dr` | out | yes | Draw rectangle | 9.5 |
| `cx` | out | yes | Canvas release | 9.6 |
| `tx` | out | yes | Texture release | 9.6 |
| `bl` | out | short id | Blob stream to a canvas page | 9.9 |
| `be` | in | short id | Blob missing or refused | 9.9 |

---

## 5. Metadata

### 5.1 `mq`: metadata query

```
E]1338;mq;h=<handle>[;wh][;ww][;r][;c][;cw][;ch][;dpr][;cs] ST
```

| Key | Req | Value | Meaning |
|---|---|---|---|
| `h` | yes | string | Handle chosen by the application, echoed in the reply |
| `wh`, `ww` | no | flag | Request the pane's height and width in CSS pixels |
| `r`, `c` | no | flag | Request the pane's rows and columns |
| `cw`, `ch` | no | flag | Request the cell width and height in CSS pixels |
| `dpr` | no | flag | Request the device pixel ratio |
| `cs` | no | flag | Request the consent state (6.7) |

`mq` needs no scope: it is how a program probes before opening one. The terminal MUST reply with `mr`. It MUST omit from the reply any requested key it does not support.

### 5.2 `mr`: metadata response

```
SOH 1338;mr;h=<handle>[;k=<short id>][;wh=<px>][;ww=<px>][;r=<n>][;c=<n>][;cw=<px>][;ch=<px>][;dpr=<x>][;cs=<y|n|p>] BEL
```

| Key | Value |
|---|---|
| `h` | The handle from the query or subscription |
| `k` | Present on replies to a subscription (5.4) |
| `wh`, `ww` | Integers, CSS pixels |
| `r`, `c` | Integers |
| `cw`, `ch` | CSS pixels, with up to 3 decimal places |
| `dpr` | Device pixels per CSS pixel, with up to 3 decimal places |
| `cs` | Consent: `y` granted, `n` denied, `p` pending (6.7) |

### 5.3 Detecting support

An application sends `mq` and waits. The RECOMMENDED timeout is 2 seconds.

| Outcome | Meaning |
|---|---|
| No reply | The terminal does not implement this protocol |
| `mr` | Everything in this document. There are no versions or optional parts: a terminal that replies supports the whole protocol |
| `cs=n` | Supported, but the user has declined. Show only the fallback |

### 5.4 `ms`: metadata subscribe

```
E]1338;ms;k=<short id>;h=<handle>[;<flags as in mq>] ST
```

- **Scope.** Subscriptions belong to a handshake scope.
- **Updates.** The terminal immediately sends an `mr` with `k`, the handle, and the requested keys. It then sends another whenever any requested value changes. Changes MUST be coalesced to at most one reply per rendered frame.
- **Cancelling.** `ms;k=<short id>;h=<handle>` with no flags cancels the subscription.
- **Ending.** Subscriptions end with their scope (6.6).

### 5.5 The PTY's pixel size

When it resizes the PTY, a terminal implementing canvas address mode SHOULD set the PTY's pixel size as well:
- width: columns × `cw` × `dpr`;
- height: rows × `ch` × `dpr`;
- both rounded to integers.

On Unix, `TIOCGWINSZ` then reports pixels, and `SIGWINCH` announces each change. ConPTY has no pixel size, so on Windows applications SHOULD use `ms`.

---

## 6. Scopes

A scope holds one program's items, canvases and textures. Programs never see or overwrite another scope's definitions.

### 6.1 The scope key

A program generates its scope key once, at start-up, from a 32-bit number:

```
pidBits  = number of bits needed for the largest PID the system can issue
           Linux: from /proc/sys/kernel/pid_max (e.g. 32768 -> 15 bits)
           macOS: 99999 -> 17 bits
           Windows: PIDs are multiples of 4, so use PID / 4, with 22 bits
pid      = the program's PID (divided by 4 on Windows), modulo 2^pidBits
random   = (32 - pidBits) bits from a cryptographically secure generator
n32      = pid << (32 - pidBits) | random
key      = n32 in Base62 (alphabet 0-9, A-Z, a-z, most significant digit first),
           left-padded with "0" to exactly 6 characters
```

Keys are always exactly 6 characters. Short ids (6.3) are at most 5, so the two can never be confused.

- **Collisions** require two programs with the same PID modulo `2^pidBits`, which happens across containers and hosts. Even then they also need the same random bits.
- **When one happens,** the second program's opening `sc` restarts the first program's scope (6.2). The first program learns this from its next heartbeat (6.5) and rebuilds with a new key.

### 6.2 `sc`: opening and ending a scope

```
E]1338;sc;k=<key>[;h] ST              open the scope; h = expect a handshake
E]1338;sc;k=<key or short id>;x ST    end the scope
```

A handshake `sc` MAY also carry a blob cache token:

```
E]1338;sc;k=<key>;h;bc=<token> ST
```

**`bc`: the blob cache token.** 22 Base64url characters (128 bits), which the program chooses at random once per process and reuses on every rebuild. It names the program's blob cache in this pane (9.9): holding the token is what grants access to it, and the terminal never lists one token's blobs to a scope opened with another. A terminal ignores `bc` on an output-only `sc`, and ignores a malformed one. A handshake scope without a token (none sent, or a malformed one) still gets its blobs delivered, but none is kept for it: its `sr` lists no `bh`, and every reference it sends is answered with `be`.

**Opening always starts fresh.** If a scope with this key already exists in the pane, it is ended first, exactly as by `x`. A program therefore rebuilds its display by repeating its opening sequence:
1. `sc`;
2. its definitions;
3. its drawing.

**Without `h`: an output-only scope.**
- The terminal sends no reply, and never writes to stdin for it.
- The program uses its full key as `k` on every message.
- Output-only scopes have no channels, subscriptions, blobs or heartbeat.

**With `h`: a handshake scope.** The terminal replies with `sr` (6.3), and the program waits for that reply before sending anything else for the scope. It then uses the short id as `k`.

**Ending: `sc;k=…;x`.**
- Every item of the scope is removed or frozen, as its lifetime says (7.3, 8, 9.8).
- Every id is freed.
- Cells drawn from the scope keep their pictures.

No reply is sent. Programs SHOULD end their scope when they exit.

### 6.3 `sr`: the handshake reply

```
SOH 1338;sr;k=<key>;s=<short id>;cs=<y|n|p>[;bh=<hash>,<hash>,…] BEL
SOH 1338;sr;k=<key>;cs=<…> BEL                     refused: no s
```

| Key | Meaning |
|---|---|
| `k` | The key from `sc` |
| `s` | The short id: 1–5 Base62 characters, chosen by the terminal. A short id is never issued twice while the pane's process runs, so a lapsed one can never reach another program. Absent: refused, and no scope was opened |
| `cs` | Consent state (6.7) |
| `bh` | The hashes of the blobs the terminal holds under the `sc`'s `bc` token (9.9): comma-separated, unordered, without duplicates. Present only when the `sc` carried `bc` and at least one is held. A terminal MAY leave hashes out (to keep the reply short, say), but every hash listed MUST be held when the reply is sent |

A terminal MAY refuse a scope, for instance when consent is denied or a pane limit is reached. A refused program shows only its fallback, and MAY try again later.

### 6.4 Items and ids

Within a scope:
- **line feed content** is item `i` (0–65535);
- **canvases** are item `v` (0–65535);
- **textures** are `t` (0–65535).

All are chosen by the program. Definitions never wait for a reply.

### 6.5 Heartbeat and state hash

**The chained hash.** Each side keeps a hash for every handshake scope:
- It starts at the FNV-1a 64 offset basis (`0xcbf29ce484222325`) when the scope opens.
- For every output-direction message that carries the scope's `k`, except `hb`, it is updated: `hash = FNV-1a 64 over the message's bytes, continuing from the current hash`.
- A message's bytes run from its command letter up to, but not including, its terminator.
- Each part of a multipart message is a message here.
- The opening `sc` is hashed too, with the starting value as its basis.

**Heartbeat.** The program sends a heartbeat at least every 3 seconds:

```
E]1338;hb;k=<short id> ST
SOH 1338;hr;k=<short id>;y;f=<hash>;cs=<y|n|p> BEL      alive
SOH 1338;hr;k=<short id> BEL                           lapsed: rebuild
```

`f` is the terminal's current hash, as 16 lowercase hexadecimal digits.

**The program's check.** After each message it sends, the program appends its own new hash to a list. On each `hr`:
- **Lapsed (no `y`).** The scope is gone. The program rebuilds (6.2).
- **`f` in the list.** All is well. The program removes every entry up to and including the matching one. Bytes arrive in order, so entries after the match are messages still on their way.
- **`f` not in the list.** Something was lost. The program rebuilds.
- **`cs` changed to `y`.** The user has just consented. The program rebuilds, so that its content now shows.

### 6.6 Lapse

A handshake scope **lapses** when:
- no `hb` has arrived for 6 seconds;
- or, on platforms where the terminal can observe it, the PTY's foreground process group differs from the one that was in the foreground when the scope opened. That is the case when the program is suspended, sent to the background, or has exited.

A lapse ends the scope as `sc;…;x` does, with three differences:
- the terminal sends nothing;
- the short id is never issued again (6.3), so the program's next `hb` with it always gets a reply without `y`;
- any later message carrying the lapsed short id is ignored.

A suspended program therefore finds its scope lapsed when it resumes, and rebuilds from its current state.

### 6.7 Consent

A terminal MUST NOT show content or canvases from a program without the user's consent. It MAY obtain consent in any of these ways:
- **always**, by a setting. Termpaper's setting defaults to on;
- **per profile**;
- **by asking the user** the first time a program in a pane opens a scope.

| `cs` | Meaning | Terminal behaviour |
|---|---|---|
| `y` | Granted | Normal |
| `p` | Pending: the user is being asked | Display messages are ignored. When the answer arrives, it is reported in the next `hr` |
| `n` | Denied | Display messages are ignored. Scopes MAY be refused |

Output-only programs cannot hear about a change of consent. Their messages are ignored until consent is granted, and they show their fallback.

---

## 7. Channels

### 7.1 Model

In a handshake scope, every item has a channel automatically: line feed content `i`, and canvas `v`. No handshake per item is needed. Output-only scopes have no channels.

### 7.2 `x`: transmit

```
E]1338;x;k=<short id>;i=<content>|v=<canvas>:<base64> ST       program to item
SOH 1338;x;k=<short id>;i=<content>|v=<canvas>:<base64> BEL    item to program
```

- **Exactly one item.** Every `x` carries exactly one of `i` or `v`.
- **Payload.** The payload is a UTF-8 JSON object, `{"name": <string>, "data": <any JSON>}`. The terminal relays it unchanged, in each direction.
- **Reserved names.** Names beginning with `_` are reserved for the terminal and MUST NOT be relayed.
- **Undelivered messages.** An `x` for an item that does not exist is ignored.
- **Size.** `x` may be multipart (3.6), within the fixed limits of 3.5.
- **Streaming.** A program that wants to stream data to a page beyond a blob does so with `x`.

### 7.3 `e`: end an item's channel

```
E]1338;e;k=<short id>;i=<content>|v=<canvas> ST       program ends it
SOH 1338;e;k=<short id>;i=<content>|v=<canvas> BEL    terminal ends it
```

- **After `e`.** No further `x` is sent for that item, and the item follows its lifetime: line feed content by `lt` (8), canvases by freezing (9.8).
- **Terminal-side end.** The terminal sends `e` when it ends an item itself: when the user closes it, or when it is removed from the buffer. It does so only while the scope is live (2.5).

---

## 8. Line feed mode: `c`

```
E]1338;c;k=<scope>;i=<content>;h=<rows>[;lt=<con|inf>][;z][;p]:<base64 html> ST
```

| Key | Req | Value | Meaning |
|---|---|---|---|
| `k` | yes | | Scope. Content always belongs to a scope; an output-only scope (6.2) is enough for content the program never talks to |
| `i` | yes | 0–65535 | Content id |
| `h` | yes | 1–65535 | Rows the content occupies |
| `lt` | no | `con` or `inf` | Lifetime. `con`: removed when its channel or scope ends. `inf`: stays until dismissed, erased, or scrolled out of the scrollback. Default `inf` |
| `z`, `p` | no | flags | Compression and multipart |

**Placing content.**
1. **Column 1.** The program MUST send `c` with the cursor in column 1. If the cursor may be elsewhere, it prints CR LF first.
2. **The anchor.** The terminal anchors the content to the cursor's line, identified by its position in the buffer (scrollback included), not in the viewport.
3. **The rows.** The program MUST follow `c` with `h` line feeds, so that the rows exist and the cursor moves below them. The terminal does not move the cursor. In a terminal without the protocol, those line feeds leave `h` blank rows, which is the fallback.

**Showing content.** The payload is shown as the body of an HTML document in a sandboxed frame (11).
- The frame is `h` rows tall and as wide as the pane, and follows its anchor line as the buffer scrolls.
- A `c` without a valid `h` MUST be ignored.

**Replacing content.** A scoped `c` whose `i` already exists replaces that item. The old frame is removed and its rows stay in the buffer. The new content anchors where the new `c` is sent.

**Removing content.** Content is removed, and its channel ended (7.3), when:
- its rows are erased (ED, or the screen is cleared);
- its anchor line leaves the scrollback;
- the user dismisses it;
- with `lt=con`, its channel or scope ends.

Removing content leaves its rows in the buffer.

**Screen buffers.** Content placed on the alternate screen buffer is removed when that buffer is left. Content on the main buffer MUST NOT be shown while the alternate buffer is displayed.

---

## 9. Canvas address mode

### 9.1 Model

1. **Canvases.** A program defines canvases: HTML pages that draw into a pixel canvas of a stated size.
2. **Textures.** It defines textures: a source rectangle of a canvas, the rectangle of cells it maps onto, and a blend configuration.
3. **Draw runs.** It sets a **draw pen** with a texture and prints ordinary text. Each character printed while the pen is set is **bound**: its cell stores the texture and the character's offset from the run's anchor.
4. **Drawing.** Bound cells show their piece of the texture, live.

A binding belongs to its cell. It moves wherever the character moves, and lasts until the cell is overwritten or erased.

In a terminal without the protocol, every message is dropped and the printed text is all that shows. Programs choose that text so the fallback reads correctly: a mask colour, half-block pixels, or the very characters a custom font replaces.

### 9.2 `cv`: canvas define

```
E]1338;cv;k=<scope>;v=<id>[;w=<px>;h=<px>][;z][;p]:<base64 html> ST
```

| Key | Req | Value | Meaning |
|---|---|---|---|
| `k` | yes | | Scope |
| `v` | yes | 0–65535 | Canvas id |
| `w`, `h` | for a new id | 1–4096 | Canvas size in pixels |
| `z`, `p` | no | flags | Compression and multipart |

- **The page.** The payload is the body of an HTML document, shown in a sandboxed frame that is never displayed (11). The terminal gives the page a canvas of `w × h` pixels to draw into, by 2D or WebGL rendering, including video frames. The page's pixels reach the screen only through textures.
- **A new id** requires both `w` and `h`. A `cv` for a new id without them MUST be ignored.
- **An existing id.** A `cv` for an existing id replaces the page:
  - Textures and cells drawn from the canvas are kept.
  - `w` and `h`, when left out, keep their old values.
  - Texture source rectangles that fall outside a smaller new size are clipped.
  - Until the new page has drawn its first frame, cells keep showing the old page's last frame.

### 9.3 `td`: texture define

```
E]1338;td;k=<scope>;t=<id>;v=<canvas>[;x=<px>;y=<px>;w=<px>;h=<px>][;r=<rows>;c=<cols>][;g=<cols>x<rows>]
         [;m=<mask>][;nf][;tn][;a=<scale>][;j=<hv>][;ed=<modes>] ST
```

| Key | Default for a new texture | Meaning |
|---|---|---|
| `k` | required | Scope |
| `t` | required | Texture id; with `g`, the grid's first id |
| `v` | required | Canvas id. A `td` naming a canvas not defined in the scope MUST be ignored |
| `x`, `y`, `w`, `h` | `0`, `0`, canvas width, canvas height | Source rectangle, in canvas pixels |
| `r`, `c` | `1`, `1` | The cell rectangle the source maps onto |
| `g` | none | Grid: `<cols>x<rows>` (9.3.2) |
| `m` | `*` | Mask: `*` any background; `d` the default background; `0`–`255` a palette index; `#rrggbb` a true colour (9.7.1) |
| `nf` | not set | Flag: the cell's foreground is not drawn |
| `in` | not set | Flag: interactive. Pointer and keyboard input on cells drawn from this texture goes to the canvas page (9.11) |
| `tn` | not set | Flag: tint. The texture's alpha is coverage, painted in the cell's foreground colour. Implies `nf` (9.7.4) |
| `a` | `fit` | Scaling: `fit`, `fill` or `stretch` |
| `j` | `cc` | Justification: horizontal `l`/`c`/`r`, then vertical `t`/`c`/`b` |
| `ed` | `c` | Edge mode past the rectangle: `c` clamp, `t` tile; one letter for both axes, or two for horizontal then vertical (9.7.2) |

#### 9.3.1 Defining and updating

- **A new id.** A `td` for an id not defined in the scope defines it, with the defaults above for absent keys.
- **An existing id.** A `td` for an existing id updates it in place: keys present change, keys absent keep their values. Every cell drawn from it shows the change at the next frame. The rule has two refinements:
  - a changed `m` applies only to cells printed afterwards;
  - a changed `ed`, `r` or `c` applies to cells already drawn.
- **Flags.** A flag present in an update sets it. An update cannot clear a flag, since an absent key keeps its value: to clear one, release the texture (`tx`) and define it again.
- **The canvas.** A texture holds the canvas it names when it is defined or given a new `v`, not the canvas id. A later `cv` on that id swaps the page under it.

#### 9.3.2 Grids

`g=<cols>x<rows>` cuts the source rectangle into `cols × rows` equal pieces and defines one texture per piece:
- the textures are numbered `t, t+1, …` in row-major order;
- each one maps onto `r × c` cells;
- all of them share the other keys.

A texture defined without `g` is a grid of one.

- **One texture of a grid.** A `td` on a single id of a grid, without `g`, changes only that texture. It stays in its grid.
- **Re-cutting.** A `td` on a grid's first id with `g` re-cuts the whole grid:
  - the source rectangle, new or kept, is cut into the given pieces;
  - every other key present applies to every texture of the grid;
  - the grid's ids become exactly `t` to `t + cols × rows − 1`;
  - ids that leave the grid are released, and ids that join it replace any texture that had them.

### 9.4 `d`: draw runs

```
E]1338;d;k=<scope>;t=<id>[;o=<row>,<col>] ST              start a run
E]1338;d;k=<scope>;t=<id>;u=<code>[;n=<count>] ST         start a glyph run
E]1338;d;k=<scope> ST                                     end the run
```

**Starting a run.** `d;k;t` sets the draw pen to texture `t` of scope `k`. The pen is cursor state, like SGR attributes.
- **The anchor** is the cell of the next character printed, not the cursor position when `d` arrives.
- **Binding.** Each character printed while the pen is set is bound to the texture at its offset from the anchor (9.7.3).
- **`o=<row>,<col>`** gives the anchor's own offset in the texture. The default is `0,0`, and values may be negative.
- **An undefined `t`.** A `d` whose `t` is not defined in the scope sets no pen, and ends any run in progress.
- **Switching.** A new `d;k;t` while a run is in progress ends that run and starts another, with a new anchor.

**Ending a run.** `d;k` ends the run, if the pen belongs to scope `k`. A run also ends at:
- RIS (`ESC c`);
- DECSTR (`CSI ! p`);
- a switch between the main and alternate screen buffers;
- the end or lapse of its scope.
- a shell prompt mark: OSC 133;A, OSC 7, or OSC 9;9. A program that dies in the middle of a run then never binds the shell's prompt.

**Saving the cursor.** DECSC/DECRC (`ESC 7`, `ESC 8`) and SCOSC/SCORC (`CSI s`, `CSI u`) save and restore the pen with the other cursor attributes.

**Glyph runs.** With `u=<code>`, a character with code point `cp` selects texture `t + (cp − u)`, drawn from that texture's offset `0,0`. It binds only when all of these hold:
- `cp ≥ u`;
- `cp < u + n`, when `n` is given;
- `t + (cp − u)` is a defined texture in the same grid as `t`.

Any other character prints unbound. Without `n`, the run covers the rest of `t`'s grid. `o` is ignored in a glyph run.

**What binds.**
- **Characters.** Every graphic character that occupies cells, space included, binds when printed during a run.
- **Wide characters** bind both their cells, at consecutive column offsets. In a glyph run those are offsets 0 and 1 of the glyph's texture, so grids of wide glyphs need `c=2`.
- **Combining marks** join their base cell and do not change its binding.
- **Blank cells.** Cells erased (EL, ED, ECH, DECSED), inserted blank (ICH, IL) or scrolled in are never bound, even during a run. Only printing binds.

### 9.5 `dr`: draw rectangle

```
E]1338;dr;k=<scope>;t=<id>[;o=<row>,<col>] ST
```

`dr` MUST behave exactly as if the program had sent all of the following:
1. `d;k;t` (with `o` when given);
2. `c` spaces, where `c` is the texture's columns;
3. for each of the texture's remaining `r − 1` rows: CR, LF (scrolling as needed), a cursor move back to the starting column, then `c` spaces;
4. CR, LF and a move back to the starting column;
5. `d;k`.

This has three consequences:
- **Attributes.** The spaces take the current SGR attributes, so the mask is tested against the current background.
- **Undefined texture.** A `dr` whose `t` is not defined in the scope MUST be ignored: nothing is written and the cursor does not move, as in a terminal without this protocol. An undefined texture has no size to draw.
- **Other terminals.** A terminal without the protocol ignores `dr` entirely. Programs that need a visible fallback print the equivalent text themselves.

### 9.6 `cx` and `tx`: releasing ids

```
E]1338;cx;k=<scope>;v=<id>[;n=<count>] ST
E]1338;tx;k=<scope>;t=<id>[;n=<count>] ST
```

- **The range.** Each releases ids `id` to `id + n − 1` in the scope. `n` defaults to 1. Undefined ids in the range are skipped.
- **`cx`.** Each canvas freezes (9.8), its page is destroyed and its channel ended. Textures and cells drawn from it keep its last frame.
- **`tx`.** Each texture id is freed. Cells drawn from it keep showing it as it was. A released id also leaves its grid.

### 9.7 How bound cells are drawn

#### 9.7.1 The mask

The mask is tested once, when a character is printed. A cell whose background does not match is not bound. The test compares the cell's **stored** background attribute, never its displayed colour:

| Mask | Matches |
|---|---|
| `*` | Every background |
| `d` | Only the default background |
| `<n>` | A background of palette colour `n`, however set (SGR 40–47, 100–107, `48;5;n`) |
| `#rrggbb` | Only a true-colour background (`48;2;r;g;b`) of exactly that value |

Inverse (SGR 7) does not affect the test.

#### 9.7.2 Geometry, scaling and edge modes

For a texture of `R` rows and `C` columns, a source rectangle of `w × h` pixels, and a cell size of `cw × ch`:

```
rect   = (C·cw) × (R·ch)
scale  = fit: min(C·cw/w, R·ch/h)    fill: max(C·cw/w, R·ch/h)
         stretch: C·cw/w horizontally, R·ch/h vertically
image  = (w·scale) × (h·scale), placed in rect by j
```

- **The cell's square.** A cell bound at offset `(dr, dc)` covers the square `(dc·cw, dr·ch, cw, ch)` of the rectangle, in unwrapped coordinates.
- **Edge modes.** Each sample point `(px, py)` of that square is mapped into the rectangle, axis by axis:
  - tile: `px' = px mod (C·cw)`, a floor modulo;
  - clamp: `px'` is `px` clamped into the rectangle.
- **Sampling.** `(px', py')` then samples the image. Where the image does not reach, the cell's background shows.

Inside the rectangle the two edge modes agree. All of this is in cell units, so a change of cell size rescales every texture at the next frame.

#### 9.7.3 Offsets follow the program's layout

Offsets are measured in the program's own layout, so a character keeps its piece of texture even when the program's idea of the pane width is wrong:

- **The anchor** is the first printed character's position: its buffer line (scrollback included) and its column.
- **Autowrap.** When a character autowraps onto a continuation line, the row offset does not change, and the column offset continues past the right margin. That is, `dc = col + cols·k − col0`, where `k` counts soft wraps since the logical line began.
- **Line moves.** Each hard line move (LF, IND, NEL, CUD, CUU, CUP, VPA) changes the row offset by the lines moved.
- **Column moves.** Cursor moves within a line (CR, CUF, CUB, CHA, CUP) set the column offset from the new column, in the same logical terms.

**Once printed, a character and its piece of texture are one unit.** The binding stays in the cell through:
- scrolling, scroll regions, IL and DL;
- reflow on a width change;
- ICH, DCH and insert mode.

It ends only when the cell is overwritten or erased, or its line leaves the scrollback:
- overwriting a bound cell outside a run clears its binding;
- overwriting it inside a run replaces the binding.

#### 9.7.4 Compositing

A bound cell is drawn in this order:
1. **Background.** The cell's background colour, visible only where the image does not reach.
2. **Texture.** The sampled texture, which replaces the background. Canvas alpha blends over the cell's background.
3. **Foreground.** The cell's glyph and combining marks, in the foreground colour, unless the texture has `nf` or `tn`, which hide both.
4. **Decorations and overlays.** Underline, strikethrough and overline as usual, then selection, cursor and search highlights.

**Tinted textures (`tn`)** are drawn as foreground:
- The cell's background fills the cell.
- Each pixel is `mix(background, foreground, a)`, where `a` is the sampled texture alpha.
- The foreground is the colour the terminal would use for the cell's own glyph, after bold-as-bright, faint, inverse and any minimum-contrast adjustment. Invisible (SGR 8) draws nothing.
- Edges MUST be blended as the terminal blends its own glyphs.

#### 9.7.5 Seamless edges

Adjoining bound cells MUST meet exactly: no gap, no overlap, and no seam of a different colour. This holds:
- at every cell size and device pixel ratio;
- in every scale and edge mode;
- across a tile boundary and along a clamped edge.

To meet this, a terminal:
- MUST compute each cell edge once, by a single expression from the integer cell index, so that the two cells sharing an edge use bit-for-bit identical coordinates for it. The coordinates need not be integers;
- MUST derive texture positions from those same edge coordinates;
- MUST filter across tile boundaries within the texture's source rectangle;
- MUST NOT sample outside a texture's source rectangle.

### 9.8 Lifetime

| State | Entered when | Cells show |
|---|---|---|
| live | `cv` defines the canvas | The canvas as it is now |
| frozen | See below | The last frame, as a still image; the page is destroyed |
| discarded | No cell, texture or id refers to the frozen image, or a memory limit forces it | Cells left fall back to their own text and colours |

A canvas **freezes** when any of these happens:
- **always:** `cx`; its scope ends (`sc;…;x`, or the same key opens a scope again); the pane's process exits; the user closes it; a terminal limit forces it;
- **in a handshake scope, also:** its channel ends (`e`, either side), or the scope lapses.

An output-only program's canvases therefore stay live, as interactive pages, until:
- the same program redraws (repeats its opening `sc`) or exits formally (`sc;…;x`);
- the user closes them;
- or a limit forces them to freeze.

**Limits.** Terminals MUST support at least 8 live canvases and 4096 textures per pane, across all scopes:
- Past the live-canvas limit, the oldest live canvas freezes.
- Past a memory limit, the oldest frozen images are discarded.

**Frames.** The terminal shows a canvas's new frames as the page produces them, while any cell drawn from it is visible. A canvas with no visible cell need not be composited, but its page keeps running.

### 9.9 `bl`: blob streams

```
E]1338;bl;k=<short id>;v=<canvas>;n=<name>;h=<hash>[;t=<mime>][;z][;p]:<base64> ST    with data
E]1338;bl;k=<short id>;v=<canvas>;n=<name>;h=<hash>[;t=<mime>] ST                       by reference
SOH 1338;be;k=<short id>;n=<name>;h=<hash> BEL                                          missing or refused
```

- **What it does.** `bl` delivers a binary object, such as a video file, to canvas `v`'s page under `name` (1–64 printable characters). It needs a handshake scope.
- **The hash.** `h` is required: the first 16 bytes of the SHA-256 of the blob's bytes (after `z` decompression), in Base64url without padding, 22 characters.
- **With data.** It is normally multipart. Its parts are matched by `k`, `v` and `n`, so several blobs may stream at once, to one page or several. When the final part arrives, the terminal computes the hash. If it equals `h`, the blob is delivered and kept under the scope's cache token (6.2). If not, it is dropped and the terminal sends `be`.
- **By reference.** Without a payload, `bl` names a blob the terminal holds under the scope's token. It is delivered under `name`, typed `t` if given or as it was stored. If the terminal does not hold it, it sends `be`.
- **Delivery.** The page receives the blob as a `Blob` object, typed `t` (default `application/octet-stream`). Sending the same name again replaces it.
- **`be`.** Sent when a reference names a hash the terminal does not hold (for instance, evicted after the `sr`), or when data does not match its `h`. The program answers by sending the blob with data, after hashing its source again. It answers at most one `be` for a given name and hash: if the data it sent with that hash is refused again, it gives up on that blob and reports the failure, so a program and a terminal that disagree about a hash cannot loop. `be` is an input-direction reply: it is written only to a live handshake scope (2.5).
- **The cache.** The terminal keeps blobs per pane, by token and then by hash, across the program's scopes, and loses them when the pane closes. A scope opened without a token (6.2) has its blobs delivered but not kept, and gets `be` for every reference. A blob delivered to a live page is kept while its name holds it and its canvas is live; past the terminal's budget, other blobs are evicted least recently used first, and a blob larger than the budget can make room for is delivered but not kept. A terminal without a cache still conforms: it lists nothing in `bh` and answers every reference with `be`.
- **Limits.** A blob may be up to 256 MiB (3.5). It has no timeout while its scope is alive.
- **Rebuilds.** Blobs are part of the scope's state, so a rebuild sends them again: by reference for each hash the `sr` listed in `bh`, and with data for the rest. Data that changes continuously is better streamed with `x` (7.2).

### 9.10 Canvas pages

A canvas page is shown under the same sandbox and policy as line feed content (11). It is never displayed itself: it draws into the canvas the terminal gives it, and receives input through its interactive textures (9.11). It MAY:
- use 2D, WebGL and WebGL2 rendering;
- use media from `data:` and `blob:` URLs, and the blobs `bl` delivers, which it receives as `Blob` objects;
- draw HTML of its own through an image of it.

A terminal SHOULD keep every page, canvas page or line feed content, silent until the user interacts with it.

The page script interface is defined by each terminal. Termpaper's is recorded in Appendix B.3. The protocol deliberately fixes only the message shape (7.2), so that pages and libraries can grow on top of it.

### 9.11 Input to canvas pages

Cells drawn from a texture with `in` are **interactive**. Input on them goes to the canvas page, not to the terminal or the program:

- **Pointer.** Pointer events over an interactive cell are delivered to the page at a **canvas position**. The cell's position under the pointer is mapped back through the texture's offset, edge mode, scaling and justification (9.7.2) to a pixel of the canvas:
  - A tiled cell maps into the tile it repeats.
  - A clamped cell maps to the rectangle's edge.
  - A point in a gap left by `fit` is not delivered.
  - Presses, releases, moves, wheel turns and enter and leave are delivered as the page's own pointer events, with that position.
  - A press makes the page the target of the following moves and the release, even when the pointer leaves interactive cells.
- **Keyboard.** A press on an interactive cell gives the page keyboard focus, as clicking line feed content does. Keys then go to the page instead of the PTY. Focus returns to the terminal by the terminal's own means (Termpaper: Escape, B.3), or when the page's canvas freezes.
- **Selection.** On interactive cells, pointer presses go to the page, so the terminal's text selection starts elsewhere (Termpaper: with a modifier held). Cells of textures without `in` select text as usual.
- **Several pages.** Each interactive cell sends input to the page of its own canvas. Cells drawn from one canvas through several textures share one page.
- **Frozen canvases** take no input. Their cells behave as cells without `in`.
- **Output-only scopes** may make textures interactive. That is how a program leaves an interactive page in the scrollback that outlives it (9.8). The page reaches nobody but itself and the user.

---

## 10. Interaction with the rest of the terminal

| Situation | Behaviour |
|---|---|
| SGR | Applies as usual. The stored background decides the mask; the foreground colour is used unless `nf` or `tn` |
| Alternate screen | Both modes work there. Content and bindings on the alternate buffer go with it when it is left |
| Line feed content over bound cells | Content covers whatever cells its rows hold |
| Selection and copy | Copy the text, never images |
| Session save and restore | A terminal MAY save and restore content and bindings. One that does not restores the text and colours, which show the fallback. Restored items belong to no live scope |
| Several programs in one pane | Each has its own scope, and names it on every message (3.7) |
| Suspend and resume | The scope lapses (6.6); on resume, the heartbeat reports the lapse and the program rebuilds |

---

## 11. Security considerations

- **Sandbox.** Content and canvas pages MUST be sandboxed:
  - scripts allowed, and nothing else;
  - no same-origin access to the terminal;
  - no network access;
  - no top-level navigation, pop-ups or forms.
- **Content policy.**
  - Resources MUST be limited to the document itself and `data:` URLs.
  - Pages may also use `blob:` URLs for media, and canvas pages for workers.
  - Connections to any host MUST be refused.
- **What pages can see.** Pages MUST NOT be able to read the terminal's buffer, its other content, or other canvases.
- **Consent.** Consent is required (6.7). A terminal that grants it always, by default, SHOULD make the setting easy to find.
- **Sound.** A terminal SHOULD keep every page silent until the user interacts with it (9.10), so output cannot make noise on its own.
- **Imitated text.** Canvas address mode lets output imitate other text, for instance a fake prompt drawn in a custom font. Copying from the screen always yields the real text. Terminals SHOULD let the user reveal the plain text of bound cells.
- **Limits.** Terminals SHOULD enforce:
  - canvas size (4096 × 4096);
  - assembled payloads (10 MiB) and blobs (256 MiB);
  - live canvases (8) and textures (4096) per pane;
  - a memory budget for frozen images.

  Messages past a limit are ignored.
- **Input from the terminal.** Programs MUST discard input-direction messages whose `k` is not their own.

## 12. IANA considerations

This document uses OSC number 1338, from the private-use range. No registration is required.

## 13. References

- RFC 2119: Key words for use in RFCs to Indicate Requirement Levels
- RFC 4648: The Base16, Base32, and Base64 Data Encodings
- RFC 1952: GZIP file format specification
- FNV-1a: Fowler, Noll and Vo, "The FNV Non-Cryptographic Hash Algorithm" (IETF draft-eastlake-fnv)
- ECMA-48: Control Functions for Coded Character Sets (OSC)
- iTerm2 inline images protocol, OSC 1337
- Microsoft: Windows Pseudo Console (ConPTY)

---

## Appendix A: Examples (informative)

Keys in these examples: `4fT0bQ` is a program's scope key; `3` is the short id a terminal assigned.

### A.1 Showing an image, output only

```
E]1338;sc;k=4fT0bQ\a
E]1338;c;k=4fT0bQ;i=0;h=8:<base64 html with a data: image>\a  then 8 line feeds
```

Two messages plus the rows, and no reply to wait for.

### A.2 An interactive page

```
app:  E]1338;mq;h=1;cs\a                    term: SOH 1338;mr;h=1;cs=y\a
app:  E]1338;sc;k=4fT0bQ;h\a                term: SOH 1338;sr;k=4fT0bQ;s=3;cs=y\a
app:  E]1338;c;k=3;i=0;h=10;p:<part 1>\a  E]1338;c;k=3;i=0:<part 2>\a  then 10 line feeds
term: SOH 1338;x;k=3;i=0:<{"name":"loaded","data":{}}>\a
app:  E]1338;x;k=3;i=0:<{"name":"update","data":…}>\a
app:  E]1338;hb;k=3\a                       term: SOH 1338;hr;k=3;y;f=8d1c…;cs=y\a   (every 3 s)
app:  E]1338;sc;k=3;x\a                     on exit
```

### A.3 A masked image in a draw run (output only)

```
E]1338;sc;k=4fT0bQ\a
E]1338;cv;k=4fT0bQ;v=1;w=640;h=360;z:<page>\a
E]1338;td;k=4fT0bQ;t=1;v=1;r=10;c=40;m=4\a
E]1338;d;k=4fT0bQ;t=1\a E[44m<spaces where the image shows>E[49m<other text> … E]1338;d;k=4fT0bQ\a
```

The run costs 22 + 18 bytes. With a handshake scope's short id, it would be 17 + 13.

### A.4 A custom font with several ranges

```
E]1338;cv;k=3;v=5;w=288;h=468;z:<page drawing the glyphs>\a
E]1338;td;k=3;t=100;v=5;x=0;y=0;w=288;h=396;g=16x11;a=stretch;tn\a
E]1338;td;k=3;t=276;v=5;x=0;y=396;w=288;h=72;g=8x2;c=2;a=stretch;nf\a
E]1338;tx;k=3;t=264;n=12\a
E]1338;d;k=3;t=100;u=65;n=26\aSCORE E]1338;d;k=3;t=126;u=48;n=10\a042 E]1338;d;k=3;t=136;u=9472;n=128\a┃ E]1338;d;k=3;t=276;u=128512;n=16\a😀😎E]1338;d;k=3\a
```

### A.5 A movie, delivered as a blob

```
E]1338;cv;k=3;v=3;w=1280;h=720:<page that plays blob "movie" into the canvas>\a
E]1338;bl;k=3;v=3;n=movie;h=<hash>;t=video/webm;p:<part 1>\a  …  E]1338;bl;k=3;v=3;n=movie:<last part>\a
E]1338;td;k=3;t=7;v=3;r=18;c=64\a
E]1338;dr;k=3;t=7\a
```

### A.6 Suspend and resume

```
… program suspended; the terminal sees the foreground process group change, and the scope lapses …
resume:  E]1338;hb;k=3\a             term: SOH 1338;hr;k=3\a        lapsed
rebuild: E]1338;sc;k=4fT0bQ;h\a      term: SOH 1338;sr;k=4fT0bQ;s=5;cs=y\a
         … definitions and drawing from current state, with k=5 …
```

---

## Appendix B: The current Termpaper implementation (informative)

This appendix records how Termpaper, as of sub-project B2 (canvas pages: blobs, input and drawHTML), differs from this document. It also records the transport handling, page interface and client behaviour the implementation has. It is a list of work to do, not part of the protocol.

### B.1 Differences from this document

| # | Section | This document | Current code |
|---|---|---|---|
| 20 | 6.6 | Lapse when the foreground process group changes | Written for Unix (`src-tauri/src/pty.rs`, the `foreground-changed` event) but not yet run: Termpaper builds only for Windows |
| 24 | 9.4 | A run ends at a shell prompt mark | Termpaper adds OSC 9;9 to the prompts of cmd, PowerShell and bash (Git Bash and WSL bash, through `PROMPT_COMMAND` and `WSLENV`; `src-tauri/src/pty.rs`). Other shells (zsh, fish, MSYS2 shells other than bash) must send OSC 133;A or OSC 7 in their prompt themselves, or a drawing program interrupted mid-run leaves its run open over the prompt (`docs/termpaper-usage.md`) |
| 25 | 9.5 | `dr` draws any texture size | A `dr` whose texture is wider than the screen, or taller than both the screen and 1000 rows, is ignored, since it is drawn at once on the UI thread (`DRAW_RECT_ROWS` in `src/protocol/handlers/canvas.ts`). Programs drawing larger pictures use `d` runs |

### B.2 Transport handling

**ConPTY echo.** Input-direction messages written to the PTY's stdin are echoed by ConPTY onto stdout, either raw (`SOH 1338;…BEL`) or in caret notation (`^A1338;…^G`). Termpaper removes both forms twice:
- in Rust (`src-tauri/src/echo_strip.rs`, used from `src-tauri/src/pty.rs`);
- again in the output parser (`src/protocol/stream.ts`).

**Output parsing.** The parser is a byte state machine that recognises `ESC ] 1338 ;` and ends a message at BEL or ESC `\` (`src/protocol/stream.ts`). Other OSC sequences pass through to xterm.js, and 1338 sequences are removed before xterm.js sees the stream.

**Draw pen.** The draw pen is set at its place in the stream through xterm write callbacks (`src/protocol/handlers/canvas.ts`).

### B.3 Page interface

Content runs in an `<iframe sandbox="allow-scripts">` whose `srcdoc` is:
- the content policy `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data: blob:; connect-src 'none'`;
- the runtime script;
- the payload as the body (`src/protocol/handlers/line-feed.ts`).

The frame's `csp` attribute carries the same policy, so the webview enforces it on every document the frame loads: a page cannot navigate itself to a document without the policy. The runtime takes messages only from the terminal (the parent window), never from another page.

Every frame, line feed content and canvas page alike, also has `allow="autoplay 'none'"`.

The runtime (`src/protocol/page-runtime.ts`) defines `window.termpaper`:

| Member | Behaviour |
|---|---|
| `send(name, data)` | Posts `{name, data}` to the terminal, which relays it as `x` while the item's scope is live (`src/protocol/handlers/line-feed.ts`) |
| `on(name, cb)` / `off(name, cb)` | Listens for `x` messages from the program, by name. `blob` is reserved for the runtime's own event (canvas pages, below), kept in a separate listener list: a program's `x` named `blob` reaches no listener, in any page |
| `trapEscape(enabled)` | When on (the default), Escape returns keyboard focus to the terminal |

Events the terminal itself sends to the program:
- `loaded`, when the frame has loaded (`src/protocol/handlers/line-feed.ts`);
- `drop`, with `{name, size, type, data}` (Base64, up to 10 MB per file), when a file is dropped on the content.

Internal messages, all with names beginning with `_`, are never relayed:
- `_focus_release`;
- `_nav_key` (Alt+arrows, Alt+F11);
- `_capture`.

Canvas pages (`src/canvas/`) differ as follows:
- Their content policy is `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; worker-src blob:; connect-src 'none'`, with `sandbox="allow-scripts"`.
- `termpaper.canvas` is a Promise of the page's own `OffscreenCanvas`, of the canvas's size; the runtime sends the terminal each frame as an `ImageBitmap`. `termpaper.invalidate()` asks for a frame drawn outside `requestAnimationFrame`.
- `termpaper.blob(name)` is a Promise of the current `Blob` for `name`, waiting for its first delivery; it rejects if the canvas freezes first. `termpaper.on('blob', ({name, blob}) => …)` hears every delivery, replacements included. Images go through `createImageBitmap(blob)`, video through `URL.createObjectURL(blob)`. A page must not draw an SVG image from a `blob:` URL: that taints the canvas, and its frames are lost (reported as `frame-error`).
- `termpaper.drawHTML(html, {x, y, width, height, css})` draws a static snapshot of HTML through an SVG `<foreignObject>` image from a `data:` URL, and resolves once the next frame is sent. Scripts in the HTML do not run; fonts, images and stylesheets must be inline `data:` URLs. `x` and `y` default to 0 and the size to the canvas's; a position that is not a finite number, or a size that is not a finite number above 0, rejects. Calls made together draw in the order their images load, not the order of the calls: a page that layers snapshots awaits each before the next.
- **Input** to interactive textures arrives as real `PointerEvent`s (`pointerdown`, `pointermove`, `pointerup`, `pointercancel`, `pointerenter`, `pointerleave`) and `WheelEvent`s dispatched on the page's `window`, with `clientX`, `clientY`, `offsetX` and `offsetY` set to the canvas pixel. A press gives the page keyboard focus; keys then arrive as the browser's own events. **Escape** gives the keyboard back to the terminal (`trapEscape`), as do the canvas freezing and a press on other cells or another pane. **Shift** with a press starts a text selection over interactive cells.
- While its 🔊 icon is shown, a canvas page's frame is restyled to the icon's size and back, so the page sees `resize` events: a canvas page should size itself from its canvas, not from `innerWidth`.
- The terminal sends the program `frame-error`, with `{name, message}` (the error's name and message), when the page cannot send a frame, once per distinct error per canvas.
- Internal messages: `_canvas`, `_frame`, `_frame_error`, `_blob`, `_frozen`, `_input`, and the sound messages every page has (below).

**Sound.** Every window's webview runs with `--autoplay-policy=document-user-activation-required`, and every frame with `allow="autoplay 'none'"`, so no page makes sound until a trusted input lands inside it. Each runtime reports a refused `play()` or a suspended `AudioContext` (`_audio`); Termpaper then shows a 🔊 icon at the right edge of the page's visible area, at its vertical middle (fully opaque for 5 seconds, then half), and arms an unlock DIV inside the page under it (`_audio_arm`, `_audio_disarm`, which the runtime takes only from the terminal). The user's click lands in the page itself and unlocks that page only, for its life; the icon hides once the page is unlocked or plays. Windows can be muted ("Mute Window Audio" in the pane menu), and start muted by default ("Window Audio Starts Muted" in Settings); a muted window shows no icons.

### B.4 Client libraries

Two client libraries implement the program side: Python (`clients/python/src/termpaper/`) and a single-header C library (`clients/c/termpaper.h`). Both:
- **Open a scope** with a key from the PID and random bits (6.1), with or without a handshake, and put `k` on every message.
- **Keep the heartbeat**: `hb` every 2.5 seconds, checking each `hr` hash against the list of hashes sent, and dropping the list up to the match.
- **Rebuild** on a lapse, a hash mismatch, or consent becoming `y`: they open a new scope, replay every content item, and call the program's `on_rebuild` functions, which redraw text only.
- **Split and compress** payloads: parts of 48,000 Base64 characters, each repeating `k` and the routing keys, and gzip above 4,096 bytes (in C, only when built with `TERMPAPER_USE_ZLIB`).
- **Send blobs** from a path or bytes (Python `blob`; C `termpaper_blob_file`, `termpaper_blob_bytes`), with a cache token chosen once per process (`bc`). A file is hashed when first sent and read only to send its data. A rebuild sends a reference for each hash the `sr` listed in `bh`, and data for the rest. A `be` is answered once per name and hash; a second refusal fires `blob-error`.
- **Reserve rows** by printing the `h` line feeds after `c` themselves.
- **Read input** in raw mode, scanning for `SOH 1338;…BEL` frames. Python reads on a thread; C is driven by `termpaper_poll`.

`fixtures/1338/` holds the shared test vectors, which the TypeScript, Python and C tests all load.
