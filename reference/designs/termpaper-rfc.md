# The Termpaper Protocol (OSC 1338)

## Status of this document

Pre-RFC draft, 2026-11-17. Not yet released.

**Changes since 2026-11-17.**
- **Line feed content placement (8, 8.2 to 8.5, new; wire change):** `c` places content by a rectangle of four inclusive edges, `ct`, `cb`, `cl` and `cr`: rows of its span, counted from its anchor row or (with a sign, `-0` the last) from its end row, the lowest the cursor has reached; columns from the left or the right; an empty value leaves a side free, to the page's natural size. `h` is gone: `h=N` is `cb=N-1`, and a `c` without `cb` is malformed. Content reserves `cb + 1` rows only when both row edges count from the anchor and `nr` is not set. Content now lies under the text by default (`ov` puts it over), with a texture's blend keys: `m` (the matching cell background is transparent over it), `nf`, `tn`, `a` and `j`; `ed` is accepted and ignored. An ended item's still holds only what was on the screen. 3.1 allows empty values where a key's definition says so. The default placement, `cb=9`, looks as `h=10` did.

**Changes since 2026-10-22.**
- **Input to pages (7.4, new):** a page has first focus (the default: it is offered the keys, pointer events and wheel turns over it, no click needed, and claims or leaves each) or modal focus (as before: a click gives it the keyboard). Its program states the mode, the kinds it accepts (`fo`, `ac` on `c` and `cv`), and whether it routes each event itself (`rf`, with the new `ie`, `ir` and `ia`). A page is offered only kinds it has a handler for, so a page that knows nothing of this behaves as before. Output-only scopes have modal focus only. 11 and 11.3 say what first focus does to keystrokes.

**Changes since 2026-10-15.**
- **Limits (3.8, new):** one table of every limit, with what a terminal must support, what a program may rely on, and what happens past each; it replaces the wordings of 3.5, 9.8 and 11. Live canvases and line feed content now share one limit of live pages, 8 per scope and 32 per pane. A program past its own limit ends only its own pages, and a page ends by how far back it is and how long it has been off screen, no longer by age alone.
- **New reply `le` (3.8):** a `td` past the texture limit, a transfer past the transfers limit (a blob's included) and an `ms` past the subscriptions limit are refused, and a handshake program is told. Programs that do not know `le` ignore it (3.1). `be` keeps its meaning: a hash missing or not matching.
- **Wire change, blobs (3.6, 9.9):** a blob still has no overall timeout, but its parts may now be at most 60 seconds apart. A blob with no room left in the terminal's budget, or past the transfers limit, is refused with `le`.
- **Scopes (3.8, 6.6):** past 64 open scopes in a pane, the oldest output-only scope ends to make room; only a pane of 64 handshake scopes refuses one. Time the terminal spends holding a program's output back does not count toward a lapse or a part timeout.
- **Consent (6.7, 3.8, 11.2):** while the user is asked, the pane's output is held, text included, from the message that raised the question, no longer dropped. On `y` it is shown in order, so a one-shot output-only program (`cat` of a file) shows its content once the user allows it; on `n` its display messages are ignored and its text shown. `mq`, `hb` and a handshake `sc` are still answered as they arrive, with `cs=p`. Past what it holds, the terminal reads the PTY more slowly, and the time held does not count toward a lapse.
- **Backpressure (3.8):** `x` from programs is paced to 1000 messages and 8 MiB a second per pane, and a canvas page that has not loaded holds 1024 messages or 16 MiB: past either, and while a blob is checked, the terminal reads the PTY more slowly, and drops nothing. A canvas page not loaded within 10 s of its `cv` ends, and a handshake program hears `e`. Output-only scopes are stated to have no timeout.
- **`dr` (9.5):** the size a terminal must draw is now normative (the screen's width, and the screen's height or 1000 rows, whichever is more); larger ones may be ignored. Appendix B no longer lists it as a difference.
- **Wire change, multipart (3.6):** every part but the first now carries the flag `q`, every part but the last only whole Base64 quads, and a part without `q` discards an incomplete message of the same route. A sender of the earlier draft (only `p`) has its later parts taken as messages of their own, or ignored; update both ends together.
- **Parsing (2.7, new):** both directions' scanners as state machines, with cancel bytes, an exact 65,536-byte maximum (3.5) and the lone-SOH rule.
- **Echo of input messages (2.6, new):** the bounds a terminal keeps when it removes the echo of its own replies, and a known limit on Windows: text the terminal hides still takes rows in ConPTY.

The rest of this section describes the document as a whole.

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
- A program that also wants messages back opens a **handshake** scope. That gives it a short scope id, a channel to each of its items, and a heartbeat that tells it, by a chained hash of everything it sent for the scope, whether the terminal received all of it, in order. The hash detects lost bytes, not a difference of state: a message the terminal received but ignored is hashed all the same. A program that wants to know why a message was ignored asks for error replies (6.8).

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
| Short id | The id of 1–5 Base62 characters a terminal draws at random for a handshake scope (6.3) |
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
| Prompt mark | The shell's sign that the foreground program is done and the prompt is being drawn: OSC 133;A, FinalTerm's prompt start (as kitty, iTerm2, WezTerm and VS Code use it). A terminal MAY also take OSC 7 and OSC 9;9 as prompt marks, as a heuristic, in a pane whose shell has not sent OSC 133;A; once it has, they are not. Those two report the working directory, and an editor or file manager may send them too: a program that sends them ends its own output-only scopes, runs and row collapsing as a shell's prompt would |
| Focus mode | How a page gets input (7.4): **first focus**, offered the input over it without a click, or **modal focus**, input only once the user gives it the keyboard |
| Offer, claim | Under first focus the terminal offers a page each event of a kind it accepts; the page claims it, and keeps it, or leaves it to the terminal (7.4) |
| Key page | The page a pane's keys are offered to under first focus (7.4) |
| Span, anchor row, end row | Line feed content's rows: from the line it was placed on (the anchor row, row 0) to the lowest line the cursor has reached since (the end row) (8.2) |
| Rectangle | Where line feed content lies: from row `ct` to row `cb` of its span, and from column `cl` to column `cr`, inclusive (8.2) |
| End-tied, anchored | Line feed content with a row edge counted from the end row, which moves or grows as the program prints; content whose row edges count from the anchor, which scrolls with its rows (8.2) |
| Natural size | The size a page's document takes, laid out within its rectangle's constrained sides; a free side takes it (8.2) |

### 1.3 Overview

| Area | Commands | Section |
|---|---|---|
| Metadata | `mq`, `mr`, `ms` | 5 |
| Scopes and liveness | `sc`, `sr`, `hb`, `hr` | 6 |
| Channels | `x`, `e` | 7 |
| Input to pages | `ie`, `ir`, `ia` | 7.4 |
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

Section 2.7 gives both scanners exactly, with what cancels a message and what bounds it.

### 2.4 Ordering and raw input

The protocol relies on the PTY delivering bytes in order, in each direction. The chained hash (6.5) depends on it.

A program with a handshake scope open MUST, for as long as the scope lives, read stdin so that input-direction messages arrive intact and are not echoed:
- **Unix:** non-canonical mode, with echo off;
- **Windows:** console line input and echo input turned off.

In canonical mode, long messages are cut at the line limit and echoed back to the screen. Output-only programs read nothing and are unaffected.

### 2.5 When the terminal writes to stdin

Whatever the terminal writes to stdin is read by whichever process reads the PTY at that moment: the program, or, once it has exited or been stopped, the shell, which takes it as typed input. And any output can carry a message: a file shown with `cat`, a page fetched with `curl`, a commit message in `git log`, a background job. The terminal therefore writes input-direction messages only in the cases below (11.1).

**With no live scope**, it writes only these three replies, each straight after the message it answers:

| Reply | Answers | What the reply carries |
|---|---|---|
| `mr` | an `mq` (5.1) whose handle is 1–16 Base62 characters | that handle, and values of the terminal's own |
| `sr` | a handshake `sc` (6.2) whose key is 6 Base62 characters | that key, a short id the terminal drew, the consent state, and hashes of blobs it holds |
| `hr` without `y` | an `hb` (6.5) whose `k` is 1–5 Base62 characters and names no live scope: one ended or lapsed, or one this pane never issued | that `k` |

Any other message gets no reply: an `mq` or `sc` whose handle or key fails its grammar, an `hb` whose `k` is not 1–5 Base62 characters (a 6-character scope key among them), and every message of an output-only scope.

These three are safe for whatever process reads them:
- **Nothing to run.** Each is a command word fixed by the terminal, then keys and values. The only text the output chose is a Base62 handle, key or short id, after an `=`. The rest is the terminal's own: short ids, hexadecimal and Base64url hashes, numbers, `y`, `n` and `p`.
- **No line end.** No reply contains CR, LF or ESC (2.2), so none submits a line or starts a sequence. SOH and BEL are line-editing keys at worst (readline: Ctrl+A, beginning of line; Ctrl+G, abort).
- **One for one.** Each answers one message, so output that sends none gets none.

**To a live handshake scope** the terminal also writes `x`, `e`, `be`, `le`, `hr` with `y`, `mr` for `ms` subscriptions (5.4), and `ie` and `ia` (7.4). These go only to a short id that output cannot guess (6.3), and what they carry that a program chose is either Base64 (the payload of `x`), a number, or a value of an equally narrow grammar: a subscription's handle (5.4), a blob's name (9.9). `ie` carries the user's own input, as Base64, and `ia` only numbers and a letter.

The terminal MUST NOT write anything else to stdin: nothing for an output-only scope, and nothing for a lapsed scope or no scope beyond the three replies above.

### 2.6 Echo of input messages

**Echo.** Whatever the terminal writes to stdin is echoed onto the output by a reader that has echo on: on Windows, a console reader with line input and echo input on (cmd.exe and PowerShell at their prompts, or a program that has not turned them off, 2.4), which ConPTY renders; on Unix, a tty in canonical mode with echo. Input-direction messages are echoed with the rest, either raw (`SOH 1338;…BEL`) or in caret notation (`^A1338;…^G`, as ConPTY and a Unix tty with `ECHOCTL` show control characters). A reader echoes when it reads: at once at a prompt, or later, when a program that did not read a reply exits and the shell reads it as type-ahead.

A terminal MAY remove these echoes from the output it shows. A terminal that does MUST keep to these bounds, so that output it did not cause is never hidden:
- **Exact copies only.** It removes only an exact copy, raw or in caret notation, of a whole message it wrote to that PTY, and each message's copy at most once. Output that merely contains `^A1338;` or SOH `1338;` (a file quoting this document, a log of a session) is shown as it is.
- **Recent messages only.** A message is looked for during 10 seconds after it was written, and the terminal remembers at most 32 messages, and 256 KiB of them (counted as written, not twice for the two echo forms), per PTY; older ones are forgotten. So the type-ahead case above is covered only for a short program: the echo of a reply that a program running longer than 10 seconds left unread is shown when the shell reads it.
- **Control sequences inside.** ConPTY draws an echo with cursor moves inside it (`^A ESC[1;3H 1338;… ESC[1;21H ^G`). Inside a match, a CSI sequence (ESC `[`, parameter and intermediate bytes, a final byte) of at most 32 bytes is held with the echo and removed with it; it does not count towards the match. Any other byte that does not match ends the match; the bytes held are then looked at again from the second on, since an echo may begin inside them.
- **Hold little, and only when an echo is due.** It holds output back only while the bytes held are the start of the echo of a message it remembers: never more than twice the longest message (3.5), CSI sequences included. Held bytes that stop matching, or whose message is forgotten, are shown in their place, and so are held bytes after which no output has come for 50 ms: a `^` or SOH that ends the output (a prompt, a typed `^`) waits at most that long, even while a reply's echo is due. When the output ends, whatever is held is shown before the program's exit is reported. While it remembers no message it holds nothing: a `^` or SOH at the end of a read is shown at once.

Removing the echo from the screen does not remove the message from the reader's line buffer: a shell that reads a reply as type-ahead still has it on its command line. Programs avoid both by reading in raw mode while they have a handshake scope (2.4), and by waiting for the replies they ask for (5.1, 6.3).

**Known limit on Windows: hidden text still takes rows in ConPTY.** ConPTY keeps its own copy of the screen and lays out everything it renders there, an echo included, before the terminal sees it. Text the terminal then does not show (an echo it removes, or protocol text such as `SOH 1338;…` with no BEL that it hides) takes rows in ConPTY's screen that the terminal's does not have, once it wraps or ends a line. ConPTY places some later output by absolute row (a shell's line editing at its prompt does), so that output can land a row or more off: a prompt overwritten, a command's echo on the line above. Programs keep it rare by reading in raw mode while they have a handshake scope (2.4), so that no reply is echoed.

*Note (non-normative).* Termpaper accepts this limit: it does not have ConPTY redraw after hidden text, and the bundled ConPTY does not redraw on a resize, so resizing does not put the rows right either. For resizes Termpaper does something of its own: after a pane resizes, it holds the pane's input until the pseudo console has the new size, so ConPTY does not echo what is typed laid out for the old width.

### 2.7 Parsing

Each direction is parsed by a byte state machine with a bounded buffer, in the model of ECMA-48 and the DEC VT parser: a message can be cancelled, and a message too long is dropped whole, so that no input, however malformed, makes a receiver hold more than one message or lose the text after it for good. `MAX` is 65,536 bytes, header and terminator included (3.5): no sender sends a longer message in either direction, and a longer payload is sent in parts (3.6).

**Output direction (the terminal).**

| State | Byte | Action, next state |
|---|---|---|
| ground | ESC | escape |
| ground | any other | text; ground |
| escape | `]` | osc-number, with no digits |
| escape | ESC | the first ESC is text; escape |
| escape | any other | ESC and the byte are text; ground |
| osc-number | a digit, up to 5 | keep it; osc-number |
| osc-number | a sixth digit | ESC `]`, the digits and this one are text; ground |
| osc-number | `;` after exactly `1338` | body, empty |
| osc-number | `;` after other digits | ESC `]`, the digits and `;` are text (another OSC, for the rest of the terminal); ground |
| osc-number | any other | ESC `]` and the digits are text; the byte is parsed again in ground |
| body | BEL | the body is a message; ground |
| body | ESC | body-escape |
| body | CAN (0x18), SUB (0x1A) | the message is cancelled (dropped), the byte consumed; ground |
| body | any other, the body under `MAX` − 8 | keep it; body |
| body | any other, the body at `MAX` − 8 | the message is dropped; discard |
| body-escape | `\`, the body under `MAX` − 8 | the body is a message; ground |
| body-escape | `\`, the body at `MAX` − 8 | the message is dropped (with ESC `\` it is `MAX` + 1 bytes); ground |
| body-escape | any other | the message is cancelled; the ESC starts a new sequence: the byte is parsed again in escape |
| discard | BEL, CAN, SUB | ground |
| discard | ESC | discard-escape |
| discard | any other | dropped; discard |
| discard-escape | `\` | ground |
| discard-escape | any other | the byte is parsed again in escape |

A message whose body breaks the grammar of 3.1 (a control character in it, say) is malformed and ignored. A dropped or cancelled message is gone whole: none of it is shown as text, and none of it is a message.

**Input direction (the application).**

| State | Byte | Action, next state |
|---|---|---|
| ground | SOH | header, holding the SOH |
| ground | any other | a key |
| header | the next byte of `1338;` | hold it; header, or body (empty) after the `;` |
| header | any other | the SOH and the bytes held are keys; the byte is parsed again in ground |
| body | BEL | the body is a message; ground |
| body | 0x20–0x7E, the body under `MAX` − 7 | keep it; body |
| body | 0x20–0x7E, the body at `MAX` − 7 | the message is dropped; discard |
| body | any other (a control character, DEL, a byte over 0x7E) | the message is cancelled; the byte is parsed again in ground |
| discard | BEL | ground |
| discard | 0x20–0x7E | dropped; discard |
| discard | any other | the byte is parsed again in ground |

- **A lone SOH.** SOH is also a key: Ctrl+A (readline and Emacs: beginning of line; tmux's default prefix). A SOH not followed by `1338;` is a key, and so are the bytes after it: an application that reads keys gets them all, in order. An application MAY hold a SOH, and the part of `1338;` after it, until the next byte shows which it is, but SHOULD pass them on as keys once 100 ms pass after the last of them with no further byte: a user's Ctrl+A alone must not wait for the next key. The terminal writes each message in one write, so its messages do not pause there. A message's body never times out.
- **A stray header.** Keys typed after a stray `SOH 1338;` (pasted text, say) are swallowed only until the first control character (Enter, Escape, an arrow key, Backspace): that cancels the message and is itself a key.
- **Text.** An application decodes the keys it reads with a decoder that replaces bytes it cannot decode, never one that fails: one bad byte must not stop it reading.

---

## 3. Message format

### 3.1 Structure

```
message  = header command *( ";" key [ "=" value ] ) [ ":" payload ] ST
header   = ESC "]" "1338;"        (output direction)
         / SOH "1338;"            (input direction)
command  = 1*2( %x61-7A )         (one or two lowercase letters)
```

- **Keys** are one to three lowercase ASCII letters. **Values** consist of printable ASCII (0x20–0x7E), excluding `;`, `=` and `:`. A key without `=` is a **flag**. Keys may appear in any order, and a key given twice takes its last value. Each key's meaning is its command's: the same letters mean different things in different commands (4).
- **Multipart messages.** The keys of an assembled multipart message are those of its first part; the later parts carry their routing keys (3.6) and their other keys are ignored.
- **Empty values.** A key followed by `=` and nothing has an **empty value**. A key's definition says whether an empty value is allowed; where it does not, the message is malformed. Only the four edges of `c` allow one (8.2). An empty key (`;=x`) makes the message malformed.
- **Unknown keys** MUST be ignored. Applications rely on this to probe for features (5.3).
- **Unknown commands** MUST be ignored.
- **Malformed messages** MUST be ignored as a whole. A message is malformed when it lacks a required key, has a value out of range or of the wrong form, or lacks a scope key where one is required.

### 3.2 Numbers

Every numeric value is a decimal integer without sign or leading `+`, unless its key defines otherwise. The exceptions are:
- `cw`, `ch` and `dpr` in `mr`, which may have a decimal fraction (5.2);
- `o` in `d` and `dr`, whose parts may be negative (9.4);
- `ct`, `cb`, `cl` and `cr` in `c`, which may carry a sign, `-0` included (8.2);
- the heartbeat hash `f` in `hr`, 16 lowercase hexadecimal digits (6.5);
- blob hashes (`h` in `bl` and `be`, each hash in `bh`) and the blob cache token `bc`, which are 22 Base64url characters (RFC 4648 §5, no padding; 9.9, 6.2).

**Digits.** A decimal integer has no leading zeros (`0` itself apart) and at most 16 digits; a value outside its key's range is out of range (3.1). The ranges are each key's own: ids are 0–65535, for instance.

**Sizes.** Every size in this document is in bytes, and its units are binary: 1 KiB is 1024 bytes, 4 KB means 4096 bytes, 1 MiB 1,048,576.

### 3.3 Payload

The payload, when present, follows the first `:` and is Base64 (RFC 4648, with padding). The Base64 alphabet contains neither BEL nor ESC, so the terminator is unambiguous without a length.

- **Compression.** The flag `z` on any command with a payload means the payload was gzip-compressed (RFC 1952) before Base64 encoding. The receiver MUST decode, then gunzip. Senders SHOULD compress payloads larger than 4 KB, except media that is already compressed. A few kilobytes of gzip can inflate to gigabytes, so the receiver MUST gunzip incrementally and abort once the output passes the limit (3.5); the message is then malformed (3.1) and ignored as a whole.

### 3.4 String terminator

- **Output direction:** BEL, or ESC `\`. Terminals MUST accept both.
- **Input direction:** BEL only. Terminals MUST send BEL there, and applications MUST NOT rely on receiving ESC `\`.

### 3.5 Message size

- **Per message.** A message is at most 65,536 bytes, header and terminator included, in either direction (3.8). No implementation sends a longer one: a longer payload is sent in parts (3.6). Each part of a multipart message is a message for this purpose. A receiver drops a longer message whole (2.7).
- **Assembled messages.** A multipart message assembles to at most 10 MiB of decoded payload, and a blob (9.9) to at most 256 MiB (3.8).
- **Decompressed bytes.** The assembled limits count payload bytes after `z` decompression. A receiver MUST NOT inflate past them: it aborts at the limit and treats the message as malformed (3.3). Without `z` the decoded payload is the count.
- **No negotiation.** These limits, like every limit of 3.8, are fixed. A program never has to ask for them, and a terminal never advertises different ones.

### 3.6 Multipart messages

Any command with a payload MAY be sent in parts, in either direction; one whose message would be longer than 65,536 bytes (3.5) MUST be. The terminal sends `x` in parts that way, and applications assemble them.
- **Marking parts.** The flag `p` marks every part except the last; the flag `q` marks every part except the first. So a first part carries `p`, a middle part `q` and `p`, and the last part `q`. A message in one part carries neither.
- **Keys.** The first part carries all of the message's keys. Every later part MUST repeat the scope key `k` and the command's **routing keys**, and `q` (and `p`), and SHOULD carry nothing else. Other keys on later parts MUST be ignored: the assembled message has the first part's keys, whatever a later part says.
- **Base64 across parts.** Every part but the last MUST carry whole Base64 quads: a multiple of 4 characters, with no `=` padding. Only the last part may end in padding. A part before the last that breaks this makes its message malformed: the receiver discards what it has of it, and ignores its later parts.
- **Matching.** The receiver matches each part to its message by command, `k` and routing keys.
- **A new first part.** A part without `q` (a first part, or a message in one part) whose command, `k` and routing keys match an incomplete message discards that incomplete message; the part is then handled as usual. A single-part message in the middle of a transfer is therefore a message of its own, never taken as the transfer's last part.
- **Nothing to continue.** A part with `q` that matches no incomplete message (its first part was discarded, timed out or never came) is ignored.
- **Assembly.** The receiver concatenates the Base64 text of the parts in order, then decodes it, gunzipping when the first part had `z`.

| Command | Routing keys |
|---|---|
| `c` | `i` |
| `cv` | `v` |
| `x` | `i` or `v`, whichever the message carries |
| `bl` | `v`, `n` |

`ie`, `ir` and `ia` (7.4) are never sent in parts: each is far under 65,536 bytes.

**Interleaving.** Multipart messages with different routing may interleave freely, with each other and with single-part messages. Two multipart messages with the same command, `k` and routing keys MUST NOT interleave.

**Timeouts.** An incomplete message is discarded if its next part does not arrive within 10 seconds; an incomplete blob (9.9), within 60 seconds. A blob has no overall timeout: it may take as long as it needs, while its parts keep coming.

### 3.7 The scope key on messages

Every message about a scope's items, canvases, textures or draw runs MUST carry `k`:
- a handshake scope's **short id**, once the handshake has completed;
- otherwise, the scope's full **key**.

There is no "current scope". Messages without a required `k` are malformed. Section 4 lists which commands require `k`. Input-direction messages for a scope always carry its `k`, so a program discards any message whose `k` is not its own.

### 3.8 Limits

Output can make a terminal hold pages, images, blobs and messages. Every resource that output can grow has a limit, and this table lists them all; the rest of this document refers to it.
- **The minimum.** A terminal MUST support at least the minimum in each row, and MAY support more.
- **What a program may rely on.** A program MUST NOT rely on more than that column. Totals are shared: what a program may rely on assumes that the other programs in the pane, and in the terminal's other panes, leave it room.
- **Past a limit.** The terminal does what the last column says. It never drops output text for a limit.

| Resource | A terminal MUST support at least | A program may rely on | Past the limit |
|---|---|---|---|
| Message, either direction | 65,536 bytes, header and terminator included | 65,536 bytes | Dropped whole (2.7). A longer payload is sent in parts (3.6) |
| Assembled message, after `z` | 10 MiB of decoded payload | 10 MiB | Malformed, and ignored as a whole (3.3) |
| Blob, after `z` | 256 MiB | 256 MiB | Malformed, and ignored as a whole (3.3) |
| Time between parts | 10 s; for a blob, 60 s | The same | The incomplete message is discarded (3.6) |
| Transfers at once (multipart messages, blobs included) | 4 per scope, 16 per pane | 4 | The new transfer is refused: `le` |
| Open scopes, handshake and output-only | 64 per pane | 1, its own | The oldest output-only scope ends, as by `sc;…;x`, to make room. When all are handshake scopes, the new one is refused: a handshake `sc` gets an `sr` without `s` (6.3), and an output-only `sc` is ignored |
| `ms` subscriptions | 64 per scope | 64 | The `ms` with a new handle is refused: `le` |
| Live pages: canvases and line feed content together | 8 per scope; 32 per pane | 8 | A page ends, as below. Its program hears `e` (7.3), and the page follows its `l` (8, 9.8) |
| A canvas page that has not loaded | Holds 1024 messages or 16 MiB for it (blobs not counted), and waits 10 s for it to load | The same | Past what it holds, the terminal reads the PTY more slowly until the page loads; nothing is dropped. A page not loaded within 10 s ends, as by a live-page limit |
| Textures | 4096 per pane, across scopes | 4096, less what the pane's other scopes hold | The `td` is refused: `le` |
| Canvas size | 4096 × 4096 pixels | 4096 × 4096 | Malformed, and ignored (9.2) |
| A free side of line feed content (8.2) | 8192 CSS px, or the pane's extent on that axis if more | The same | Shown at the limit, clipped |
| `dr` size | The screen's width; the screen's height or 1000 rows, whichever is more | The same | The `dr` MAY be ignored as a whole (9.5) |
| `x` from programs | 1000 messages and 8 MiB a second, per pane | The same | The terminal reads the PTY more slowly until the rate falls back; nothing is dropped |
| Events waiting for `ir` (7.4) | 256 per scope | 256 | Further pointer moves are dropped; keys and buttons wait their turn, so nothing typed is lost |
| Frozen images: canvas stills and line feed content stills | A memory budget of the terminal's choosing | None | Images no cell, texture or id uses are discarded first, then the oldest. A content still discarded goes as removed content does, leaving its rows (8) |
| Blob cache | None: a terminal MAY keep no cache (9.9) | None: any blob may be evicted before the program refers to it | Blobs no live page holds are evicted, least recently used first. A blob still arriving takes room too: with none left, it is refused with `le` |

**Ending live pages.** A canvas, or line feed content, is a live page from its `cv` or `c` until it ends (8, 9.8). A page that has ended but still runs, such as a canvas waiting for its first frame to freeze, still counts.
- **A program's own limit.** A scope past its own limit ends one of its own pages. A terminal MUST NOT end another scope's page for it.
- **Shared totals.** Past the pane's total, the terminal ends a page of any scope in the pane. A terminal MAY also keep a total across panes (Termpaper: per window, B.2), no lower than one pane's; past it, it ends a page of any pane.
- **Which page.** The terminal SHOULD end the page with the highest score: (rows from the bottom of the buffer + 1) × the time since the page was last on screen. A page's rows are its content's rectangle's last row (end-tied content is on the screen), or its canvas's lowest bound cell, counted from the bottom of the buffer that holds them: the normal buffer's pages keep their distance while the alternate buffer is shown. A page on screen scores 0, so pages on screen end last. A page with no row or bound cell in either buffer counts as farther back than the normal buffer's first line. Among equal scores, the oldest page ends. A page that has ended and still runs ends before any other.

**Output-only scopes have no timeout.** They have no heartbeat to lapse (6.6). One ends only by a prompt mark (9.8), by `sc;…;x` or its key opening a scope again (6.2), with the pane's process, or, past the pane's open scopes, to make room for a new one (the table). Until then, only the live-page limits end its pages.

**Rates slow a program down.** Past a rate, or past what a page that has not loaded holds, the terminal reads the program's output more slowly until it has caught up, as it does with any output faster than it can draw. It drops nothing. The time it holds the output back does not count toward a lapse (6.6) or a part timeout (3.6): the program's heartbeats and parts are waiting in that output.

**The consent question holds the output.** While the user is asked for consent (6.7, `p`), the terminal holds the pane's output, text included, from the message that raised the question until the answer. It still answers each `mq`, `hb` and handshake `sc` in that output as it arrives (6.7). Past what it holds, it reads the PTY more slowly, as above: the program waits on its writes, and nothing is dropped. The time held does not count toward a lapse or a part timeout either.

**`le`: limit exceeded.**

```
SOH 1338;le;k=<short id>;c=<command>[;i=<id>|v=<id>|t=<id>|h=<handle>] BEL
SOH 1338;le;k=<short id>;c=bl;v=<canvas>[;n=<name>][;h=<hash>] BEL
```

The terminal sends `le` when it refuses a message for a limit of this table, other than a scope (which gets an `sr` without `s`).
- **`c`** is the refused message's command: `td`, `ms`, or the command of a refused transfer (`c`, `cv`, `x`, `bl`).
- **The id** names what was refused: `t` for a `td`, `h` for an `ms`, and the routing keys of a transfer (3.6). A blob's `le` carries its `v`, and its `n` and `h` when they have the grammar of 9.9.
- **Not `be`.** A blob refused for a limit hears `le`, never `be`: `be` means the terminal is missing the hash or the data did not match it, and a program answers it only once (9.9). A limit may pass, so a program MAY send the blob again later, and that does not count as answering a `be`.
- **Who hears it.** It goes only to a live handshake scope (2.5). An output-only program hears nothing, and sees only that the item is missing.
- **What to do.** A program that hears `le` MAY free what it holds (`tx`, `cx`, an `ms` with no flags, or waiting for a transfer to finish) and send the message again.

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
| `ie` | in | short id | An input event offered to a page that routes first | 7.4 |
| `ir` | out | short id | The program's route for input events | 7.4 |
| `ia` | in | short id | The page's answer to an input event | 7.4 |
| `c` | out | yes | Content (line feed mode) | 8 |
| `cv` | out | yes | Canvas define | 9.2 |
| `td` | out | yes | Texture define | 9.3 |
| `d` | out | yes | Draw run start or end | 9.4 |
| `dr` | out | yes | Draw rectangle | 9.5 |
| `cx` | out | yes | Canvas release | 9.6 |
| `tx` | out | yes | Texture release | 9.6 |
| `bl` | out | short id | Blob stream to a canvas page | 9.9 |
| `be` | in | short id | Blob missing, or its data did not match | 9.9 |
| `le` | in | short id | A message refused for a limit | 3.8 |
| `er` | in | short id | Error reply, when asked for | 6.8 |

---

## 5. Metadata

### 5.1 `mq`: metadata query

```
E]1338;mq;h=<handle>[;wh][;ww][;r][;c][;cw][;ch][;dpr][;cs] ST
```

| Key | Req | Value | Meaning |
|---|---|---|---|
| `h` | yes | 1–16 Base62 characters | Handle chosen by the application, echoed in the reply |
| `wh`, `ww` | no | flag | Request the pane's height and width in CSS pixels |
| `r`, `c` | no | flag | Request the pane's rows and columns |
| `cw`, `ch` | no | flag | Request the cell width and height in CSS pixels |
| `dpr` | no | flag | Request the device pixel ratio |
| `cs` | no | flag | Request the consent state (6.7) |

`mq` needs no scope: it is how a program probes before opening one. The terminal MUST reply with `mr` as the `mq` arrives, even while it holds the pane's output for the consent question (6.7), unless `h` is missing or is not 1–16 Base62 characters: then it MUST NOT reply, since the reply would echo whatever text the output chose (2.5, 11.1). It MUST omit from the reply any requested key it does not support. It MAY also withhold the pixel keys for the user's privacy (12).

### 5.2 `mr`: metadata response

```
SOH 1338;mr;h=<handle>[;k=<short id>][;v=<version>;f=<features>][;wh=<px>][;ww=<px>][;r=<n>][;c=<n>][;cw=<px>][;ch=<px>][;dpr=<x>][;cs=<y|n|p>] BEL
```

| Key | Value |
|---|---|
| `h` | The handle from the query or subscription |
| `k` | Present on replies to a subscription (5.4) |
| `v` | The protocol's major version, a decimal integer: `1` for this document. On every reply to `mq`; never on a subscription's |
| `f` | The features the terminal implements (5.3), comma-separated, in any order. With `v` |
| `wh`, `ww` | Integers, CSS pixels |
| `r`, `c` | Integers |
| `cw`, `ch` | CSS pixels, with up to 3 decimal places |
| `dpr` | Device pixels per CSS pixel, with up to 3 decimal places |
| `cs` | Consent: `y` granted, `n` denied, `p` pending (6.7) |

### 5.3 Detecting support

An application sends `mq` and waits. The RECOMMENDED timeout is 2 seconds. The reply comes within it whatever the consent: the consent question holds the pane's output, but not the answer to an `mq` (6.7).

**Faster detection.** Waiting the full timeout costs a program without the protocol 2 seconds at start-up. A program SHOULD instead send `mq` followed by Primary Device Attributes (DA1, `CSI c`), which every terminal answers, as kitty's and iTerm2's own detection does: replies arrive in order, so a DA1 reply with no `mr` before it means no support, at once. On Windows, ConPTY may answer DA1 itself, ahead of the terminal: there a program falls back to the timeout, or treats an early DA1 reply as inconclusive.

| Outcome | Meaning |
|---|---|
| No reply | The terminal does not implement this protocol |
| `mr` | The protocol, at version `v`, with the features in `f` |
| `cs=n` | Supported, but the user has declined. Show only the fallback |

**Versions.** `v` changes only for a change a program written for the old version would get wrong: a message whose meaning changes, a reply it would misread. Adding a feature, a command, or a key is not such a change. A program MUST NOT use a terminal whose `v` it does not know: it shows its fallback. A terminal MUST answer an `mq` with the version it implements; it implements one.

**Features.** Each feature names a part of this document. A terminal MUST list every feature it implements, and MUST NOT list one it does not. A program MUST ignore a feature it does not know, and MUST NOT send messages of a feature the terminal did not list (they are ignored, or answered `ENOTSUP`, 6.8).

| Feature | Sections | What it covers |
|---|---|---|
| `lf` | 8 | Line feed mode: `c` |
| `cv` | 9 (without 9.9) | Canvas address mode: `cv`, `td`, `d`, `dr`, `cx`, `tx` |
| `bl` | 9.9 | Blob streams: `bl`, `be`, the blob cache token |
| `ip` | 7.4, 9.11 | Input to pages: `ie`, `ir`, `ia`, the `ac` and `rf` keys |
| `er` | 6.8 | Error replies |

Metadata (5), scopes (6, but 6.8), channels (7.1–7.3) and limits (3.8) are the core: every terminal that answers `mq` implements them, and they are not listed.

**Profiles.** A profile is a named set of features, for a terminal or an intermediary that implements part of the protocol:

| Profile | Features |
|---|---|
| Full | `lf`, `cv`, `bl`, `ip`, `er` |
| Line feed only | `lf` |
| Canvas only | `cv`, `bl` |

A terminal that implements a profile lists its features; the profile's name is not sent. Termpaper implements the full profile.

### 5.4 `ms`: metadata subscribe

```
E]1338;ms;k=<short id>;h=<handle>[;<flags as in mq>] ST
```

- **Scope.** Subscriptions belong to a handshake scope.
- **Handle.** 1–16 Base62 characters, as in `mq`. An `ms` with any other handle is ignored.
- **Updates.** The terminal immediately sends an `mr` with `k`, the handle, and the requested keys. It then sends another whenever any requested value changes. Changes MUST be coalesced, by time, to at most one reply per subscription every 50 milliseconds, whether or not the terminal draws frames (a headless or remote terminal coalesces the same way); the last value is always sent.
- **Cancelling.** `ms;k=<short id>;h=<handle>` with no flags cancels the subscription. A cancel for a handle with no subscription does nothing: it never starts one.
- **Replacing.** An `ms` with flags for a handle already subscribed replaces its flags, and is answered as a new subscription is.
- **Ending.** Subscriptions end with their scope (6.6).
- **Limit.** A scope holds up to 64 subscriptions (3.8). An `ms` with a new handle past them is refused with `le`. A program SHOULD NOT need more than 8; a terminal MUST accept at least 8.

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

A program SHOULD generate a fresh scope key for every opening `sc`: at start-up, and again for each rebuild (6.2). A key is made from a 32-bit number:

```
pidBits  = number of bits needed for the largest PID the system can issue
           Linux: from /proc/sys/kernel/pid_max (e.g. 4194304, systemd's setting, -> 22 bits;
                  32768, the kernel's default, -> 15 bits)
           macOS: 99999 -> 17 bits
           Windows: PIDs are multiples of 4, so use PID / 4, with 22 bits
pid      = the program's PID (divided by 4 on Windows), modulo 2^pidBits
random   = (32 - pidBits) bits from a cryptographically secure generator
n32      = pid << (32 - pidBits) | random
key      = n32 in Base62 (alphabet 0-9, A-Z, a-z, most significant digit first),
           left-padded with "0" to exactly 6 characters
```

Keys are always exactly 6 characters. Short ids (6.3) are at most 5, so the two can never be confused.

- **Collisions** require two keys with the same PID modulo `2^pidBits` and the same random bits.
  - **Random bits.** A key has `32 - pidBits` of them, so two keys with equal PID bits are equal with probability 1 in `2^(32 - pidBits)`:
    - Linux with `pid_max` at 4194304, the value systemd sets (22 PID bits): 10 random bits, 1 in 1024;
    - Linux with the kernel's default `pid_max` of 32768 (15 PID bits): 17 random bits, 1 in 131,072. The kernel raises its default on machines with more than 32 CPUs (1024 PIDs per CPU), which takes bits from the random part;
    - Windows (22 PID bits): 10 random bits, 1 in 1024;
    - macOS (17 PID bits): 15 random bits, 1 in 32,768.
  - **In one process.** Each rebuild draws a new key from the same PID, so without care one rebuild in `2^(32 - pidBits)` would get its old key back: one in 1024 on Windows, or on Linux under systemd. Programs SHOULD draw again until the new key differs from the old one, as the clients do (B.4).
  - **Across processes.** Two programs collide only when their PIDs are equal modulo `2^pidBits`, which happens across containers and hosts, and then with the probability above.
- **When one happens,** the second program's opening `sc` restarts the first program's scope (6.2). The first program learns this from its next heartbeat (6.5) and rebuilds with a new key. It cannot tell a collision from a lapse (6.6), and need not: both are answered by rebuilding with a fresh key, which collides again only with the probability above.
- **The key is not a secret.** It is predictable from the PID, and it travels in the program's own output: on its opening `sc`, and on every message of an output-only scope, so a log or recording of that output holds it.
- **A known key can end a scope.** Output that sends `sc;k=<another program's key>`, with or without `h`, ends that program's scope, live handshake scope included, exactly as the program's own reopening `sc` does (6.2): its items end by their lifetime, and a handshake program hears of it at its next heartbeat (6.5) and rebuilds. The terminal cannot refuse this, since repeating `sc` is how a program rebuilds. It is denial of service only: the new scope's short id goes to stdin, which the output cannot read, so the output gains no access to the program's items. An output-only scope is addressed by its key alone, which grants nothing the output could not do by opening a scope of its own.

### 6.2 `sc`: opening and ending a scope

```
E]1338;sc;k=<key>[;h][;q=<0|1>] ST    open the scope; h = expect a handshake; q = error replies (6.8)
E]1338;sc;k=<key or short id>;x ST     end the scope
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
- An output-only scope has no timeout: it ends only as 3.8 says.

**With `h`: a handshake scope.** The terminal replies with `sr` (6.3), and the program waits for that reply before sending anything else for the scope. It then uses the short id as `k`.

**Ending: `sc;k=…;x`.** `k` is the scope's short id, or the key it was opened with: either ends a handshake scope (a known key can end one already, by opening it again, 6.1).
- Every item of the scope is removed or frozen, as its lifetime says (7.3, 8, 9.8).
- Every id is freed.
- Cells drawn from the scope keep their pictures.

No reply is sent. Programs SHOULD end their scope when they exit.

#### 6.2.1 Lifecycle

A handshake scope, as each side sees it:

| State | Program | Terminal | `k` the terminal accepts |
|---|---|---|---|
| Closed | Nothing sent, or the scope ended | No scope for the key | none |
| Opening | `sc;…;h` sent, `sr` awaited | — (the terminal opens the scope as it reads the `sc`) | — |
| Live | `sr` with `s` received | Scope open, `s` issued | the short id; the full key only on `sc;…;x` |
| Lapsed | Heard `hr` without `y`, or no `hr` in time (6.5) | Ended by a lapse (6.6) | none: `hb` with the old short id is answered without `y` |
| Ended | Sent `sc;…;x`, or its key was opened again | Ended by `x` or by a new `sc` with its key | none |

| From | Event | To | Program does |
|---|---|---|---|
| Closed | sends `sc;k=<fresh key>;h` | Opening | waits for `sr`, sending nothing else for the scope |
| Opening | `sr` with `s` | Live | sends its definitions and drawing with `k=<s>` |
| Opening | `sr` without `s` (refused) | Closed | shows its fallback; MAY try again, no sooner than 1 second later and backing off (doubling, up to 60 seconds) |
| Opening | no `sr` within 2 seconds | Closed | treats the terminal as one without the protocol (5.3) |
| Live | `hr` with `y`, `f` in its list | Live | — |
| Live | `hr` with `y`, `f` not in its list; `hr` without `y`; no `hr` for 10 seconds after an `hb` | Lapsed | rebuilds: Closed, then Opening with a fresh key |
| Live | the program ends the scope (`sc;…;x`) | Ended | — |
| Lapsed, Ended | — | Closed | — |

A message with the scope's full key sent after `sr` reaches no scope, and is ignored: a handshake scope is addressed by its short id. The exception is `sc;k=<key>;x`, which ends it.

### 6.3 `sr`: the handshake reply

```
SOH 1338;sr;k=<key>;s=<short id>;cs=<y|n|p>[;bh=<hash>,<hash>,…] BEL
SOH 1338;sr;k=<key>;cs=<…> BEL                     refused: no s
```

| Key | Meaning |
|---|---|
| `k` | The key from `sc` |
| `s` | The short id: 1–5 Base62 characters, drawn by the terminal at random from a cryptographically secure generator (Termpaper draws 5, so 62^5 = 916,132,832 ids). A short id is never issued twice in the pane's life, so a lapsed one can never reach another program. Absent: refused, and no scope was opened |
| `cs` | Consent state (6.7) |
| `bh` | The hashes of the blobs the terminal holds under the `sc`'s `bc` token (9.9): comma-separated, unordered, without duplicates. Present only when the `sc` carried `bc` and at least one is held. A terminal MAY leave hashes out (to keep the reply short, say), but every hash listed MUST be held when the reply is sent |

A terminal MAY refuse a scope, for instance when consent is denied or the pane's open scopes are at their limit (3.8). A refused program shows only its fallback, and MAY try again later.

**The short id is a weak capability.** Holding a live short id is what lets output address a handshake scope: `x` to its items, `cx`, `sc;…;x`, and the replies of 2.5. A terminal MUST draw short ids at random, as above, and MUST NOT issue one twice in a pane.

The first reason is replayed output, not attackers. Output that addresses a scope by short id is often shown again: a session log or recording played back with `cat`, a test capture, a program's output saved to a file. If short ids were issued in order, nearly every pane's first program would hold the same id as the recording, and the replay would land in whatever program held it then: messages its pages never expected, its canvases released, its scope ended. With random ids, a replayed message almost never matches a live scope, and is ignored.

The second reason is output that cannot see a program's id (a file shown with `cat`, a background job of the same shell): it cannot guess it but by chance, 1 in 62^5 per try with Termpaper. This gains less than it may seem. Such output can already paint the screen, open a scope of its own under the pane's consent (6.7), and imitate any page (11.3); what a guessed id adds is sending `x` that a program's own pages take as the program's, and ending its scope (11.1). It is not a secret: it travels on the PTY in clear, can appear on screen (echoed in canonical mode, 2.4, or by ConPTY, B.2), and any process that can read the program's input, its memory or the screen can learn it. Programs MUST NOT rely on it for more than keeping other output out of their scope.

### 6.4 Items and ids

Within a scope:
- **line feed content** is item `i` (0–65535);
- **canvases** are item `v` (0–65535);
- **textures** are `t` (0–65535).

All are chosen by the program. Definitions never wait for a reply.

### 6.5 Heartbeat and state hash

**The chained hash.** Each side keeps a hash for every handshake scope:
- It starts at the FNV-1a 64 offset basis (`0xcbf29ce484222325`) when the scope opens.
- The opening `sc` is hashed first, with the starting value as its basis.
- Then every output-direction message whose `k` field is the scope's short id, except `hb` and `sc`, updates it: `hash = FNV-1a 64 over the message's bytes, continuing from the current hash`. The terminal hashes the message as it reads it, before it checks anything else: a malformed message, an unknown command, a message refused for a limit, a display message ignored for consent, and one naming an id the scope does not hold are all hashed. A program hashes every message it sends for the scope.
- The `k` field is the first field of the message, before any `:`, that starts with `k=`.
- A message's bytes run from its command letter up to, but not including, its terminator.
- Each part of a multipart message is a message here.

The hash therefore says whether the terminal received every byte the program sent, in order. It does not say whether the terminal acted on them: a message it ignored is hashed as one it carried out. Error replies (6.8) report what was ignored.

**Heartbeat.** The program sends a heartbeat at least every 3 seconds:

```
E]1338;hb;k=<short id> ST
SOH 1338;hr;k=<short id>;y;f=<hash>;cs=<y|n|p> BEL      alive
SOH 1338;hr;k=<short id> BEL                           lapsed: rebuild
```

`f` is the terminal's current hash, as 16 lowercase hexadecimal digits.

The terminal answers every `hb` whose `k` has the short id grammar, 1–5 Base62 characters (2.5): with `y` while the scope is live, and without `y` otherwise, whether the scope ended, lapsed, or was never issued by this pane. The last case is a program carried to a new pane on the same PTY, such as a tab torn off into another window, or a multiplexer reattached: it hears that its scope is gone and rebuilds. Any other `k`, a 6-character scope key among them, gets no reply.

**The program's check.** The program keeps a list of hashes. When the scope opens, the list holds one entry, the hash after the opening `sc`. After each message it sends, the program appends its own new hash. On each `hr`:
- **Lapsed (no `y`).** The scope is gone. The program rebuilds (6.2).
- **`f` in the list.** All is well. The program removes every entry before the matching one, and keeps the match as the oldest entry: a second `hr` with the same `f`, nothing sent in between, finds it again. Bytes arrive in order, so entries after the match are messages still on their way.
- **`f` not in the list.** Something was lost. The program rebuilds.
- **`cs` changed to `y`.** The user has just consented. The program rebuilds, so that its content now shows.

**Limits.** A program SHOULD keep at most 4096 entries: past them it removes the oldest, and an `hr` naming a removed entry then rebuilds, which is safe. A program that gets no `hr` for 10 seconds after an `hb` SHOULD take the scope as lapsed and rebuild: the terminal answers every `hb` (above), so silence means the pane, or the path to it, has changed. The 10 seconds allow for output the terminal holds (3.8, 6.7), during which `hb` waits too.

### 6.6 Lapse

A handshake scope **lapses** when:
- no `hb` has arrived for 6 seconds;
- or, on platforms where the terminal can observe it, the PTY's foreground process group differs from the one that was in the foreground when the scope opened. That is the case when the program is suspended, sent to the background, or has exited. Termpaper as a Flatpak cannot observe it in time: its panes run on the host, whose process groups the sandbox sees only through a watcher of its own, up to a second late, after a new program's first output. There a pane's handshake scopes lapse only by the 6 seconds.

Time during which the terminal holds the pane's output back (3.8: a rate, a page that has not loaded, a blob being checked, the consent question) does not count toward the 6 seconds: an `hb` the program sent meanwhile is waiting in that output. The output is the pane's, not one program's, so every handshake scope in the pane waits the same time, whichever program's output is held.

A lapse ends the scope as `sc;…;x` does, with three differences:
- the terminal sends nothing;
- the short id is never issued again in the pane (6.3), so the program's next `hb` with it always gets a reply without `y` (6.5);
- any later message carrying the lapsed short id is ignored.

A suspended program therefore finds its scope lapsed when it resumes, and rebuilds from its current state.

A program that can tell it is being suspended (SIGTSTP on POSIX) SHOULD end its scope itself, with `sc;…;x`, before it stops, and open a new scope when it resumes (SIGCONT), drawing again at the cursor. Its items then end at once, by their lifetime (8, 9.8), rather than when the lapse comes, up to 6 seconds later. On Windows there is no SIGTSTP, and the lapse ends the scope.

### 6.7 Consent

A terminal MUST NOT show content or canvases from a program without the user's consent. It MAY obtain consent in any of these ways:
- **always**, by a setting. Termpaper's setting defaults to off (11);
- **per profile**;
- **by asking the user** the first time a program in a pane opens a scope.

| `cs` | Meaning | Terminal behaviour |
|---|---|---|
| `y` | Granted | Normal |
| `p` | Pending: the user is being asked | The terminal holds the program's output, text included, from the message that raised the question until the answer, and reads it more slowly past what it holds (3.8). A message that arrives while the question is asked waits with it, except `mq`, `hb` and a handshake `sc`: those are answered as they arrive, with `cs=p` (the `sc`'s scope opens then), since by the answer their program may be gone and its reader another's (11.1). An `hb` whose scope the held output ends first (its `sc;…;x`, its key opened again, a new foreground process group) gets no reply. Its lapse moves on only by the time since it was last heard from (3.8). On `y` the held output is shown in order; on `n` its display messages are ignored and its text shown. The answer is reported in the next `hr` |
| `n` | Denied | Display messages are ignored. Scopes MAY be refused |

**Display messages** are those that show something or feed a page: `c`, `cv`, `td`, `d`, `dr`, `bl` and `x`. The others (`mq`, `ms`, `sc`, `hb`, `e`, `cx`, `tx`, `ir`) are carried out whatever the consent: they ask, end or release, and show nothing.

Output-only programs cannot hear about a change of consent. Their output is held while the user is asked, and shown once consent is granted; under `n` they show their fallback.

### 6.8 Error replies

A program that asks for them, with `q=1` on its handshake `sc`, hears why a message for its scope was not carried out:

```
SOH 1338;er;k=<short id>[;c=<cmd>][;i=<n>|;v=<n>];e=<code> BEL
```

| Key | Meaning |
|---|---|
| `c` | The message's command, when it has the command grammar (3.1) |
| `i`, `v` | The item the message names, when the error is about it |
| `e` | The error code |

| Code | Meaning |
|---|---|
| `EINVAL` | The message is malformed (3), or its keys are not valid for its command |
| `ENOTSUP` | The command is unknown, or belongs to a feature the terminal does not implement (5.3) |
| `ENOENT` | The message names an item, canvas or texture the scope does not hold |
| `EPERM` | A display message ignored because the user denied consent (6.7) |

- **Asking.** `q=1` asks for error replies; `q=0` asks for them too (there are no success replies to ask for). Without `q`, or with any other value, none are sent. An output-only scope never gets them: it has no reader.
- **Best effort.** A terminal that lists the `er` feature MUST use these codes when it sends an error reply, but need not send one for every ignored message. Limits keep their own reply, `le` (3.8), and blobs `be` (9.9).
- **No reply is the same as before.** An error reply never changes what the terminal does with the message: it was hashed (6.5), and ignored.
- **Rate.** Error replies are replies like `le`: the terminal sends them only while the scope is live, and MAY drop them past a rate of its choosing.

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
- **Payload.** The payload is a UTF-8 JSON object, `{"name": <string>, "data": <any JSON>}`. The terminal relays its `name` and `data` unchanged, in each direction.
- **Reserved names.** Names beginning with `_` are reserved for the terminal. The terminal MUST drop, in either direction, any `x` whose name begins with `_`: one from a program never reaches its page, where it could pose as the terminal's own messages (7.5.4), and a page's message with such a name never becomes an `x` to its program. It also drops an `x` whose payload is not a JSON object with a string `name`.
- **Terminal events.** Names beginning with `@` are the terminal's own events to a program (7.2.1). A program MUST NOT send them, and a terminal drops an `x` from a program with one; from a page only the runtime's `@drop` passes.
- **Undelivered messages.** An `x` for an item that does not exist is ignored (or answered `ENOENT`, 6.8).
- **Size.** `x` may be multipart (3.6), within the fixed limits of 3.5 and 3.8, in either direction: the terminal sends an `x` longer than 65,536 bytes in parts, and does not send one whose payload decodes past 10 MiB.
- **Streaming.** A program that wants to stream data to a page beyond a blob does so with `x`.

#### 7.2.1 Terminal events

The terminal sends these to a program as `x` on an item's channel, in addition to what the item's page sends. They are the only `@` names. A new one is added to this table (see 13).

| Name | Direction | Item | `data` | Sent by | When |
|---|---|---|---|---|---|
| `@loaded` | terminal to program | content (`i`) | `{}` | the terminal | The content's page has loaded. Again after each rebuild |
| `@placed` | terminal to program | content (`i`) | `{rect: {row, col, rows, cols, width, height}, screen: {rows, cols, width, height}}`: `row` from the anchor row; widths and heights in CSS pixels | the terminal | The content's rectangle or the screen changed (placement, a natural size change, end-row growth, a pane resize); only the last change in each rendered frame. A program SHOULD NOT print in answer to every one for end-tied content (8.2): each line it prints moves the end row, and so sends another |
| `@drop` | terminal to program | content or canvas | `{name, size, type, data}`: the file's name, size in bytes, MIME type, and contents in Base64 | the page runtime, in the page (7.5) | A file was dropped on the page and fits an `x` (3.5). A page can imitate it, since it is raised inside the page |
| `@frame-error` | terminal to program | canvas (`v`) | `{name, message}`: the error's name and message, at most 100 and 500 characters | the terminal | The page could not send a frame; once per distinct error per canvas, for at most 16 distinct errors |

### 7.3 `e`: end an item's channel

```
E]1338;e;k=<short id>;i=<content>|v=<canvas> ST       program ends it
SOH 1338;e;k=<short id>;i=<content>|v=<canvas> BEL    terminal ends it
```

- **After `e`.** No further `x` is sent for that item, and the item ends and follows its lifetime, `l`: line feed content by 8, canvases by 9.8.
- **Terminal-side end.** The terminal sends `e` when it ends an item itself: when the user closes it, or when it is removed from the buffer. It does so only while the scope is live (2.5).

### 7.4 Input to pages

**Focus modes.** Every page, line feed content and canvas page alike, has a focus mode, which its program states on the `c` or `cv` that makes it, before the page's own script runs:
- **First focus** (the default). The terminal keeps the keyboard and the pointer. It offers the page each event of a kind the page accepts that comes over it, and the page **claims** it (keeps it) or **leaves** it. What it leaves goes where it would have gone without the page: a key to the program as typed input, a wheel turn scrolls the terminal, a press does nothing.
- **Modal focus.** The page sees no input until the user gives it the keyboard (11.3: a press on it, or a key the terminal defines). It then has the keyboard, and the pointer over it, natively, until the user takes them back by the terminal's own means (Termpaper: Escape, unless the page turns that off; a press elsewhere; another pane; B.3).

Pages of output-only scopes always have modal focus: they have no program to route through, and output (a `cat`'d file) should not see what the user types next (11.3).

**Keys on `c` and `cv`.**

| Key | Value | Default | Meaning |
|---|---|---|---|
| `fo` | `f` or `m` | `f` | Focus mode: `f` first focus, `m` modal. Any other value is `f` |
| `ac` | letters from `k`, `m`, `b`, `w` | `kmbw` | Kinds accepted: `k` keys, `m` pointer moves (with enter and leave), `b` pointer buttons (press, release, cancel), `w` the wheel. Unknown letters are ignored, so `ac=0` accepts nothing (an empty value is malformed, 3.1). A bare `ac` is the default |
| `rf` | flag | not set | Route first: each event offered to the page goes to its program first (below) |

`ac` and `rf` apply to first focus only. Each `c` or `cv` states them, as it does `l`: a `cv` that replaces a page may change them.

**What a page is offered.** Under first focus a page is offered only the kinds it accepts and has a handler for: a page says which kinds it handles (by registering handlers, 7.5.2), so a page that knows nothing of offers behaves as it would under modal focus. For each kind:
- **accepted, with a handler:** offered;
- **accepted, without a handler:** as under modal focus (a press gives it the keyboard; keys go to the program until then);
- **not accepted:** the terminal's own, as if the page were not there (a press starts a text selection, the wheel scrolls).

**Over the page.**
- **Pointer and wheel.** Over line feed content's rectangle, where its page is (not a gap `fit` leaves, 8.2), under the text or over it, or over a canvas page's interactive cells (9.11, which also gives the canvas position). A press the page claims makes it the target of the following moves and the release, as 9.11 says; a press it leaves captures nothing. Either way an offered press is the user's act on the page's pane: the terminal gives the pane the keyboard (from another pane, or from a page with modal focus), and the page none unless it takes modal focus with it. Anything with the terminal's selection modifier held (Termpaper: Shift) is never offered.
- **Keys.** The terminal keeps the keyboard, so keys go to the pane's **key page**: a page with modal focus, if there is one (it has the keys natively, and no first-focus page is offered them); otherwise, among the first-focus pages of the pane's live handshake scopes that accept keys and have a key handler, the one under the pointer, or else the newest with part of its rectangle or a cell on screen. After the shell's prompt mark a scope's pages are offered no keys until the scope is heard from again (its next heartbeat), so a program that died without ending its scope is not offered the shell's keys until it lapses. Keys bound to a terminal command, keys that type nothing on their own (a modifier alone), key releases, pastes and text from an input method are never offered.

**The page's answer.** A page answers each offer at once: it claims the event, leaves it, or, for a press only, takes modal focus with it (the user's own press, which the terminal received first, 11.3). A page that does not answer within 200 ms leaves the event; one that has not answered three offers in a row is offered nothing more until it answers, registers a handler again, or 10 s have passed (then one more unanswered offer skips it again), and meanwhile is given nothing either: its events are the terminal's, as for a kind it does not accept. Keys are settled in order: the terminal writes nothing typed to the PTY, a paste included, while an earlier key of the pane still waits for its answer.

**Routing through the program.** A page made with `rf` has every offered event go to its program first, which routes it, and hears the page's answer:

```
SOH 1338;ie;k=<short id>;i=<content>|v=<canvas>;n=<seq>;t=<k|m|b|w>:<base64 JSON> BEL      terminal to program
E]1338;ir;k=<short id>;n=<seq>[-<seq>];r=<p|c|d> ST                                      program to terminal
SOH 1338;ia;k=<short id>;n=<seq>;c=<y|n|t> BEL                                           terminal to program
```

- **`ie`** is the event. `n` numbers the scope's events, 1 for the first after the scope opens, one more for each, across all its pages. `t` is its kind. The payload is a JSON object:
  - keys: `key` and `code` (as the browser names them), `typed` (exactly what the terminal would have written to the PTY for the key, in its current modes: `"\u001b[A"` for Up, `"\u001bOA"` in application cursor mode, `"\u001b[13;5u"` for Ctrl+Enter under the kitty keyboard protocol; under win32-input-mode, which only ConPTY asks for and reads, the key's bytes without it, which is what the program reads of the key), `alt`, `ctrl`, `shift`, `meta`, `repeat`;
  - pointer moves and buttons: `type` (`move`, `enter`, `leave`; `down`, `up`, `cancel`), `x`, `y`, `button`, `buttons`, `pointerType`, the modifiers, and `t`;
  - the wheel: `x`, `y`, `dx`, `dy`, `mode` (0 pixels, 1 lines, 2 pages), the modifiers, and `t`.
  - `x` and `y` are CSS pixels of line feed content's own layout, from its top-left corner, before `a` scales it (8.2), or canvas pixels (9.11), fractions allowed. `t` is the canvas texture under the pointer (`null` in line feed content, and for a captured pointer off the texture).
- **`ir`** routes it, or a run of them (`n=40-45`): `p` to the page, which answers with `ia`; `c` to the console, as if the page were not there (the wheel scrolls; a key is the program's already, in `ie`, and it types it itself); `d` nowhere. `ir` is hashed like any other output message (6.5).
- **`ia`** is the page's answer to an event routed `p`: `y` claimed (or a press that took modal focus), `n` left, `t` no answer in 200 ms, or the page ended first. `t` counts as left.
- **Ctrl+C** (and Ctrl+Z and Ctrl+\ where they are signals) is offered like any key: a page may keep it, and one no page keeps interrupts as usual. A program whose pages are offered it MUST turn its terminal's own handling of these keys off (a tty's ISIG, a console's processed input) while it has a first-focus page that takes keys, so the key reaches the page first, and raise the signal itself for one no page keeps, promptly even while it is busy; the clients do (B.4). A program that cannot (one that reads its input only now and then) sends `sk=0` on the page's `c` or `cv`: the terminal then never offers or routes these keys for it; they are typed, and the tty or console makes them signals as in any terminal.
- **Unclaimed keys.** On this path the terminal writes no key to the PTY: the program has it, and treats a key the page left, or routed to the console, as typed input, in `n` order. The terminal sends a key's `ie` only once every earlier key of the pane is settled or is already with the same program, so keys keep their order across pages and paths; a key it never sent (held, or its page or scope gone first) it types itself.
- **Waits.** The terminal waits 1 s for an `ir`; then the event is not offered, and `ia` with `c=t` is sent so the program settles it. Past 256 events waiting for an `ir` (3.8), further moves are dropped and keys and buttons wait their turn. A scope that ends or lapses ends its waits.
- **Coalescing.** At most one pointer move per page waits at a time: newer moves replace one not yet sent, and a later enter, leave, press or release drops it, so no older move follows them (enter and leave are never dropped). Wheel turns of one `deltaMode` that arrive while one waits are added together; a turn in another `deltaMode` is not shown to the page, and follows the verdict on the turn before it. Only turns of a wheel gesture that began over the page are offered to it (a terminal SHOULD treat turns close together as one gesture, belonging where it began, as scrolling does). Keys and buttons are never coalesced.

Without `rf`, the terminal asks the page itself and the program hears nothing new: a key the page leaves reaches it as typed bytes on stdin. A program on an older library, which ignores `ie` (3.1), is so never asked to route, and loses nothing.

### 7.5 The page runtime

A page, line feed content (8) or a canvas page (9.10), is HTML from the program. This section says what a page can rely on, so that one page works in every terminal that implements its feature: the frame it runs in, and the `window.termpaper` object the terminal's **runtime** script gives it before the page's own scripts run.

#### 7.5.1 The frame

- **Isolation.** A page MUST run in a sandboxed frame with scripts allowed and nothing else: no same-origin access, no top navigation, no forms, no popups (HTML's `sandbox="allow-scripts"`). It has an opaque origin.
- **Content policy.** A page MUST run under a Content Security Policy (W3C CSP3) at least as strict as:
  - line feed content: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data: blob:; connect-src 'none'`;
  - canvas pages: the same, with `img-src data: blob:` and `worker-src blob:`.

  The policy MUST hold for every document the frame loads, not only the first (Termpaper sets it as the frame's `csp` attribute too). A page therefore reaches no network: everything it needs comes inline, by `x` (7.2) or as a blob (9.9).
- **Sound.** A page MUST NOT play sound until the user has acted inside it (a trusted click). A terminal MAY offer a way to unlock it; Termpaper's is in B.3.
- **Messages.** The runtime MUST take messages only from the terminal (its parent window), and the terminal only from the frame of the item it is for: a page cannot speak for another.

#### 7.5.2 `window.termpaper`

Types are written as TypeScript.

| Member | Type | Pages | Behaviour |
|---|---|---|---|
| `send` | `(name: string, data?: any) => void` | all | Sends `{name, data}` to the program as `x` (7.2), while the scope is live. A name beginning with `_` or `@` is dropped (7.2) |
| `on`, `off` | `(name: string, cb: (data: any) => void) => void` | all | Adds or removes a listener for the program's `x` of that name. The runtime's own events (below) are kept in a separate list: a program's `x` of the same name reaches none of them |
| `onKey`, `onPointer`, `onWheel` | `(fn: (event) => boolean \| 'focus' \| void) => () => void` | all | Input under first focus (7.4): `fn` returns `true` to claim the event; `'focus'`, on a press, to take modal focus with it; anything else, a throw or a Promise leaves it. Every handler of the kind runs, and any `true` claims. Returns a function that removes the handler |
| `focusMode` | `'first' \| 'modal'` | all | The page's focus mode (7.4), as the program declared it |
| `accepts` | `{key: boolean, move: boolean, button: boolean, wheel: boolean}` | all | The kinds the program declared (7.4) |
| `releaseOnEscape` | `(enabled: boolean) => void` | all | Under modal focus, whether Escape gives the keyboard back to the terminal. On by default |
| `setSize` | `({width?: number \| null, height?: number \| null}) => void` | line feed | The page's natural size in CSS pixels (8.2); `null` or absent, that side is measured |
| `rect` | `{row, col, rows, cols, width, height} \| null` | line feed | Its rectangle: `row` from the anchor row, in cells; `width` and `height` in CSS pixels |
| `view` | `{x, y, width, height} \| null` | line feed | The part of the page on screen, in its own CSS pixels; `null` while none is |
| `canvas` | `Promise<OffscreenCanvas>` | canvas | The page's canvas, of the size `cv` gave (9.2) |
| `invalidate` | `() => void` | canvas | Asks for a frame to be sent though none was drawn in an animation frame |
| `blob` | `(name: string) => Promise<Blob>` | canvas | The current blob for `name` (9.9), waiting for its first delivery; rejects if the canvas ends first |
| `drawHTML` | `(html: string, opts?: {x?, y?, width?, height?, css?: string}) => Promise<void>` | canvas | Draws a static snapshot of `html` into the canvas, and resolves once the next frame is sent. Scripts in it do not run; its resources must be inline `data:` URLs. Rejects on a position that is not a finite number or a size that is not a finite number above 0 |

**The runtime's events**, heard with `on`:

| Event | `data` | Pages | When |
|---|---|---|---|
| `send-error` | `{name, error}` | all | A message the page sent did not go to its program: larger than an `x` carries (3.5), or its scope has ended. `error` is a sentence for a person |
| `rect`, `view` | as the members | line feed | The member changed |
| `blob` | `{name, blob: Blob}` | canvas | A blob was delivered, a replacement included |

**Input.** Under first focus the runtime offers the page the events its handlers accept, and dispatches a claimed pointer event to the page's document as the matching DOM events (`pointerdown`, `mousedown`, … ; for a canvas page, `PointerEvent` and `WheelEvent` on its `window` with `offsetX`, `offsetY` the canvas pixel). These events are not trusted: they unlock no sound. Under modal focus the page has the keyboard as any document does.

**Dropped files.** A file the user drops on a page is read by the runtime and sent to the program as `@drop` (7.2.1) when it fits an `x`: at most 7.5 MiB less 4 KiB. A larger one is not sent, and the page hears `send-error` with `name` `@drop`.

#### 7.5.3 Frames from a canvas page

A canvas page draws into its `OffscreenCanvas` (2D or WebGL). After each animation frame in which it drew, and on `invalidate`, the runtime sends the terminal the canvas's contents as a frame:
- **Pixel format.** 8 bits per channel, RGBA, the canvas's own size.
- **Colour space.** sRGB: the terminal shows the canvas's pixel values as sRGB, as it shows its text colours.
- **Alpha.** Straight (not premultiplied), as the canvas API reads and writes it. The terminal composites each pixel over the cell's background with source-over blending (9.7.4): a pixel of alpha 0 shows the background, and the same pixel value means the same colour at every alpha.
- **Errors.** A frame that cannot be taken (a tainted canvas, say) is not sent, and the program hears `@frame-error` (7.2.1).
- **Rate.** A terminal MAY send frames on to the screen less often than they come; the page sees no difference.

#### 7.5.4 What the runtime is not

Messages between the runtime and the terminal (named with `_`) are the terminal's own, and this document does not define them: a terminal is free to implement `window.termpaper` as it likes. A page MUST NOT rely on members or events not listed here, and MUST NOT post messages to its parent itself.

---

## 8. Line feed mode: `c`

```
E]1338;c;k=<scope>;i=<content>;cb=[<edge>][;ct=[<edge>]][;cl=[<edge>]][;cr=[<edge>]][;nr][;ov]
        [;m=<mask>][;nf][;tn][;a=<scale>][;j=<hv>][;ed=<modes>][;l=<f|r>][;z][;p]:<base64 html> ST

edge = [ "-" ] 1*5DIGIT          0–65535, either sign; "-0" is not "0"
```

| Key | Req | Value | Meaning |
|---|---|---|---|
| `k` | yes | | Scope. Content always belongs to a scope; an output-only scope (6.2) is enough for content the program never talks to |
| `i` | yes | 0–65535 | Content id |
| `cb` | yes | edge, or empty | The content's last row (8.2). Empty: free |
| `ct` | no | edge, or empty; default `0` | Its first row |
| `cl` | no | edge, or empty; default `0` | Its first column |
| `cr` | no | edge, or empty; default `-0` | Its last column |
| `nr` | no | flag | No reserved rows: the program prints no line feeds (8.3) |
| `ov` | no | flag | Over: drawn over the text. Without it, under the text (8.4) |
| `m` | no | as `td` (9.3); default `*` | Under the text only: the cells whose background the content shows through (8.4). Ignored with `ov` |
| `nf` | no | flag | The glyphs of cells in the rectangle are not drawn (8.4) |
| `tn` | no | flag | Tint: the content's alpha painted in each cell's foreground colour. Implies `nf` (8.4) |
| `a`, `j` | no | as `td`; default `fit`, `cc` | How the page's natural size is scaled and placed in the rectangle (8.2) |
| `ed` | no | as `td` | Accepted and ignored |
| `l` | no | `f` or `r` | Lifetime: what happens when the item ends (below). `f`: it freezes to a still. `r`: it is removed. Default `f`; any other value is `f` |
| `fo`, `ac`, `rf`, `sk` | no | | Input: focus mode, kinds accepted, route first, signal keys (7.4). Default first focus, every kind, not routed |
| `z`, `p`, `q` | no | flags | Compression and multipart (3.6) |

**Malformed** (3.1: ignored as a whole):
- a missing `cb`;
- an edge not of the form above, or past 65535 (`+1`, `1.5`, `-`, `--1`, `100000`);
- an empty value on any key other than the four edges;
- the static errors of 8.2;
- an `m`, `a`, `j` or `ed` that `td` would not accept.

`h` is not a key of `c`. A `c` that carries it gets the unknown-key rule (3.1), so `h` is ignored, and without `cb` the `c` is malformed. What `h=N` was is `cb=N-1`.

**Placing content.**
1. **Column 1.** Unless the content reserves no rows (8.3), the program MUST send `c` with the cursor in column 1. If the cursor may be elsewhere, it prints CR LF first.
2. **The anchor.** The terminal anchors the content to the cursor's line, identified by its position in the buffer (scrollback included), not in the viewport. That line is row 0 of the content's **span**.
3. **The rows.** Where the content reserves rows, the program MUST follow `c` with the line feeds 8.3 gives, so that the rows exist and the cursor moves below them. The terminal does not move the cursor.

**Showing content.** The payload is shown as the body of an HTML document in a sandboxed frame (11). The frame is laid out at the page's natural size and shown in the content's rectangle (8.2), under or over the text (8.4). It follows the rectangle as the buffer scrolls, the program prints and the page's size changes.

**Replacing content.** A scoped `c` whose `i` already exists replaces that item: the old item ends (below), and the new content anchors where the new `c` is sent.

**Removing content.** Content is removed, and its channel ended (7.3), when:
- **its rows are erased.** ED 0 and ED 1 remove content whose rectangle's top row is in the erased range. ED 2 and ED 3 remove content with any row of its rectangle on the screen; end-tied content (8.2) always has its end row on the screen, so a screen clear removes it. EL removes nothing;
- **its anchor line leaves the scrollback.** This applies to content with a row edge counted from the anchor, a free one included, and to stills: a still goes when its own top line leaves. Content whose two row edges both count from the end stays; its span's top becomes the buffer's first line;
- **the user dismisses it.**

Removing content leaves its rows in the buffer.

**Ending content.** An item ends when its scope ends (`sc;…;x`, the same key opening a scope again, a lapse (6.6), the pane's process exiting, or a prompt mark ending an output-only scope, 9.8), when its channel ends (`e`, either side), or when content with the same `i` replaces it. It then follows its `l`:
- `f`: it freezes (8.5). The terminal replaces the page with a still image of it, with its own transparency, and destroys the page. Until the still is ready the page stays in place, but nothing is sent to or from it.
- `r`: it is removed, and the rows it reserved (8.3) are erased to blank. Those rows may then collapse (8.1).

An item that has ended is never live again. Removing content for the reasons above (erased rows, the anchor leaving the scrollback, the user dismissing it) removes it without a still, whatever its `l`.

**Screen buffers.** Content placed on the alternate screen buffer is removed when that buffer is left. Content on the main buffer MUST NOT be shown while the alternate buffer is displayed. On the alternate screen the end row soon reaches its bottom, and stays there.

### 8.1 Collapsing rows

A terminal MAY delete the blank rows that removed `l=r` items leave (8, 9.8), so that what follows them moves up:
- **Marking.** When an `l=r` item is removed, the rows it covered are marked: the rows the content reserved (8.3; none if it reserved none), or each row that had a cell bound to the canvas. The marks follow their rows as the buffer scrolls, reflows and resizes.
- **Collapsing.** At the next prompt mark (1.2), the terminal deletes each marked row that is entirely blank (spaces only, with default attributes), is not a wrapped continuation, is covered by no content's rectangle, and lies above the cursor's row. Everything below moves up. A row written to since it was marked is therefore kept.
- **When nothing collapses.** A terminal MUST NOT collapse rows on the alternate screen, or while a draw run is open (9.4), since deleting rows would move cells under its pen. It SHOULD NOT collapse where deleting rows would put it out of step with what draws the prompt: a line editor that tracks absolute positions through an intermediate copy of the screen, such as ConPTY's.
- **Expiry.** Marks are dropped at the first prompt mark, whether or not their rows were deleted, and 60 seconds after they were made if no prompt mark comes.


### 8.2 The rectangle

**The span.** The content's span runs from its **anchor row** (row 0) to its **end row**. The end row is the lowest buffer line the cursor has reached since the content was placed. It moves down as the program prints and never up. It stops moving at a shell prompt mark (OSC 133;A, OSC 7, OSC 9;9), and moves again once the scope is heard from again (its next heartbeat). The view does not matter: rows are the live buffer's, even while the user has scrolled back.

**Edges are rows and columns, inclusive.**
- **Rows.** `n` (0, 1, …) is the `n`th row of the span, counted down from the anchor row. `-n` (`-0`, `-1`, …) is the `n`th row counted up from the end row: `-0` is the end row itself. A row counted from the end never lies above the anchor row: it is clamped to row 0.
- **Columns.** `n` is the pane's column `n`, counted from the left (0 the first). `-n` counts from the right (`-0` the last).
- **The rectangle** runs from the top of row `ct` to the bottom of row `cb`, and from the left of column `cl` to the right of column `cr`. `ct=0;cb=9` is 10 rows. `cl=0;cr=-0` is the pane's width.
- **End-tied and anchored.** Content with a row edge counted from the end (`ct` or `cb` negative) is **end-tied**: it moves or grows as the program prints. Content whose row edges are all counted from the anchor (or free) is **anchored**: it scrolls with its rows, as content always has.

**Resolution**, with `A` the anchor line, `E` the end row and `C` the pane's columns:

```
row(+n)    = A + n
row(-n)    = max(A, E - n)
column(+n) = n
column(-n) = C - 1 - n
```

**`ct` is the upper side.**
- **Static errors** (malformed):
  - both row edges counted the same way, with `ct` below `cb` (`ct=5;cb=3`, `ct=-0;cb=-3`);
  - `ct` counted from the end and `cb` from the anchor (`ct=-2;cb=5`). The two would cross as soon as the program prints.
  - The same rules hold for `cl` right of `cr`.
- **Resolved errors.** `ct` counted from the anchor and `cb` from the end can resolve with `ct` below `cb` (`ct=5;cb=-0` while the program has printed 3 rows). Columns can cross on a narrow pane. Such content is live but not shown, and shows once it resolves in order.

**Defaults are per side:** `ct=0`, `cl=0`, `cr=-0`. `cb` has none.

**Free sides take the page's natural size.** A key with an empty value (`ct=`) leaves its side free.
- **One side free:** the free edge lies the page's natural extent from the other edge (below `ct`, above `cb`, right of `cl`, left of `cr`).
- **Both sides of an axis free:** the rectangle starts at row 0 or column 0 and is the natural extent long.
- **The natural size** is the size in CSS pixels the page's document takes when laid out within the constrained sides. On a constrained axis it is the rectangle's extent. On a free axis it is what the content needs: its width as CSS `fit-content` within the pane's width, its height as laid out.
- **The page states or reports it** (`setSize`, 7.5.2), and the terminal follows it as it changes.
- **The cap.** A free extent is at least 1 CSS pixel and at most 8192 CSS pixels or the pane's extent on that axis, whichever is more (3.8). A free edge need not lie on a cell boundary.

**Scaling (`a`, `j`).**
- The page, at its natural size `w × h`, is placed in the rectangle by 9.7.2's geometry, with the rectangle in place of `C·cw × R·ch`.
- On a free axis, the rectangle's extent is the natural extent times the scale of the constrained axis (`fit`, `fill`), or times 1 (`stretch`, or both axes free).
- Where the page does not reach (a gap `fit` leaves), nothing of it is drawn, and the pointer there is not over the page (7.4). `fill` is clipped to the rectangle.
- A page with no stated size, on two constrained axes, is laid out at the rectangle's size, so `a` and `j` change nothing.

**Clipping.** The rectangle is clipped to the pane's screen area as the view shows it. Columns past the pane are cut off.

**Examples.**

| Keys | What it does |
|---|---|
| `cb=9` | 10 rows from the anchor, the pane's width, scrolling away with its rows (what `h=10` was) |
| `cb=-0;nr` | The whole span the program has printed, growing as it prints. Scrolled back, it may be very long |
| `ct=-9;cb=-0;nr` | The span's last 10 rows: a band following the output's end |
| `ct=-2;cb=-0;nr;ov` | A 3-row footer over the program's latest output |
| `cb=;cl=;cr=-0;nr;ov` | A badge at the anchor row's right end, as wide and tall as its page |
| `cb=5;a=fit;j=lc` | 6 reserved rows, a page of a stated size fitted into them and aligned left |

### 8.3 Reserving rows

- **Which content reserves rows.** Content reserves rows when both row edges are counted from the anchor (`0 ≤ ct ≤ cb`, `ct` defaulting to 0) and it has no `nr`. The program then prints `cb + 1` line feeds after `c`. Rows `0` to `cb` then exist, and the cursor sits just below the content. With `ct > 0` the rows above the content are reserved too, as blank rows; otherwise the cursor would end inside the content.
- **Other content reserves nothing**, whatever `nr` says:
  - **End-tied:** its bottom follows the output, so line feeds would only make it grow.
  - **A free `cb`:** the program cannot know the height in advance. It may reserve rows itself after `@placed` tells it the height (7.2.1).
- **With `nr`**, content whose rows are all counted from the anchor reserves none. It lies over or under the text already there, and under text printed there later. Collapsing marks no rows for it (8.1). Its cursor may be in any column.
- **The fallback.** In a terminal without the protocol, reserved rows are blank rows, as before; content that reserves none has no fallback.

### 8.4 Order and blending

**Order.**
- **Under the text** (the default). The content is drawn under the pane's text layer. Each cell's background is drawn over it where the mask does not match. Above it come the glyphs, decorations, bound textures, the selection, the cursor and highlights. Reserved rows are blank, so content in them looks as it would over the text.
- **Over the text** (`ov`). The content is drawn over everything in its rectangle. `m` is ignored.
- **Among items.** Within each order, newer content is drawn over older. The terminal's own view of one page (Termpaper's maximize) is over all of them.

**Blending.** The keys mean what they mean for a texture (9.3, 9.7), with the content's rectangle in place of a texture's cells.

| Key | Under the text | Over the text |
|---|---|---|
| `m` | Tested on each cell's stored background (9.7.1's rules) whenever the cell is drawn. The matching background colour counts as transparent, as in canvas mode: there the cell draws no background and the content shows. Elsewhere the cell's background, the default included, is drawn over the content. Text draws over it everywhere | Ignored |
| `nf` | The glyphs in the rectangle are not drawn; decorations are; under the block cursor the glyph is drawn | The same |
| `tn` | Each pixel is `mix(background, foreground, a)`, `a` the content's alpha (9.7.4). Implies `nf` | The same |
| `a`, `j` | 8.2 | 8.2 |
| `ed` | Ignored | Ignored |

- **Content alpha.** Unlike a texture (9.7.4), content does not blend over the matching cell's own colour: where the page itself is transparent, the pane's default background shows.
- **Overlapping masks.** Where several items under the text cover a cell, the topmost one's mask decides it.
- **Partial cells.** A cell any part of which the rectangle covers counts as covered for `m` and `nf`.
- **Input.** A page under the text still takes the input over its rectangle (7.4). A backdrop meant to leave presses to text selection SHOULD be made with `ac` without `b`.
- **Updating.** Content that changes often SHOULD be updated with `x`, or made with `l=r`. Each replacement of `l=f` content leaves a still.

### 8.5 Content that ends

When content ends with `l=f`, its still holds only what was on the screen at that moment: the part of its rectangle within the screen's rows (the buffer's last rows), not the part in the scrollback.
- **The still** is anchored to the buffer line of its own top row and scrolls with it. It keeps the content's order, mask, `nf` and scale, and no longer follows the output, the end row or the page's size.
- **The rest of the span shows nothing of the content.** Its rows show their own text and backgrounds, as if no content had been there. Reserved rows show blank, and `nf` no longer hides their glyphs.
- **Content with nothing on the screen** when it ends (it has scrolled back) keeps a still of at most one screen's height: its rectangle's last rows. The rows above that show nothing of it, as above.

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
E]1338;cv;k=<scope>;v=<id>[;w=<px>;h=<px>][;l=<f|r>][;z][;p]:<base64 html> ST
```

| Key | Req | Value | Meaning |
|---|---|---|---|
| `k` | yes | | Scope |
| `v` | yes | 0–65535 | Canvas id |
| `w`, `h` | for a new id | 1–4096 | Canvas size in pixels |
| `l` | no | `f` or `r` | Lifetime (9.8): `f` freezes the canvas when it ends, `r` removes it. Default `f`; any other value is `f`. Each `cv` for the id states it, so a `cv` that replaces the page may change it |
| `fo`, `ac`, `rf` | no | | Input over its interactive cells: focus mode, kinds accepted, route first (7.4). Default first focus, every kind, not routed |
| `z`, `p`, `q` | no | flags | Compression and multipart (3.6) |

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
         [;m=<mask>][;nf][;in][;tn][;a=<scale>][;j=<hv>][;ed=<modes>] ST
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
| `in` | not set | Flag: interactive. Pointer input on cells drawn from this texture goes to the canvas page, as 7.4 and 9.11 say |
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
- a prompt mark (1.2). A program that dies in the middle of a run then never binds the shell's prompt.

**Saving the cursor.** DECSC/DECRC (`ESC 7`, `ESC 8`) and SCOSC/SCORC (`CSI s`, `CSI u`) save and restore the pen with the other cursor attributes.

**Controls and the pen.** Only printing binds. Every other control moves the cursor, or not, as it does in any terminal; the next character printed binds at its offset from the anchor (9.7.3). In the style of xterm's control sequences:

| Control | Effect on the pen | Effect on offsets |
|---|---|---|
| Graphic character, REP (`CSI b`) | Binds each cell printed (REP prints) | The cell's offset from the anchor |
| HT, CHT, CBT | None: the cells passed are not printed, so not bound | Column offset from the new column |
| BS, CUB, CUF, CHA, HPA, CR | None | Column offset from the new column |
| LF, VT, FF, IND, NEL, CUD, CUU, VPA, CUP, HVP | None | Row offset by the lines moved; column from the new column |
| RI (and a scroll down at the top margin) | None | Row offset one up; lines scrolled carry their bindings |
| SU, SD, a scroll in a region (DECSTBM) | None | The anchor moves with its line, inside the region |
| DECOM | None | Offsets count buffer lines and columns, never origin-relative ones |
| ED, EL, ECH, DECSED, ICH, IL | None | Cells erased or inserted blank are unbound (above) |
| DECSC/DECRC, SCOSC/SCORC | Saved and restored | — |
| RIS, DECSTR, buffer switch, prompt mark | Ends the run | — |

- **Widths.** A character's width is the terminal's (its wcwidth): where the program's idea of a width differs, the offsets follow the terminal's cells, and the program's layout and the texture drift apart from that character on. Programs SHOULD avoid characters of disputed width in runs.
- **SGR forms.** The mask (9.7.1) tests the stored background however it was set, colon form included (`48:5:n`, `48:2::r:g:b`): `48:5:n` is palette colour `n`, `48:2::r:g:b` the true colour `#rrggbb`.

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

The starting column is the cursor's buffer column when the `dr` arrives; LF scrolls within the scroll region (DECSTBM) as it does anywhere. DECOM does not change the column moved back to.

This has three consequences:
- **Attributes.** The spaces take the current SGR attributes, so the mask is tested against the current background.
- **Undefined texture.** A `dr` whose `t` is not defined in the scope MUST be ignored: nothing is written and the cursor does not move, as in a terminal without this protocol. An undefined texture has no size to draw.
- **Other terminals.** A terminal without the protocol ignores `dr` entirely. Programs that need a visible fallback print the equivalent text themselves.

**Size.** A `dr` prints its whole rectangle at once, so its size is bounded (3.8). A terminal MUST draw a `dr` whose texture is at most the screen's columns wide, and at most the screen's rows or 1000 rows tall, whichever is more. It MAY ignore a larger one as a whole, as a malformed message: nothing is written and the cursor does not move. A program draws a larger picture with `d` runs.

### 9.6 `cx` and `tx`: releasing ids

```
E]1338;cx;k=<scope>;v=<id>[;n=<count>] ST
E]1338;tx;k=<scope>;t=<id>[;n=<count>] ST
```

- **The range.** Each releases ids `id` to `id + n − 1` in the scope. `n` defaults to 1. Undefined ids in the range are skipped.
- **`cx`.** Each canvas ends (9.8), its page is destroyed and its channel ended. Textures and cells drawn from a frozen canvas keep its last frame; a removed canvas's cells are erased.
- **`tx`.** Each texture id is freed. Cells drawn from it keep showing it as it was. A released id also leaves its grid.
- **Redefinition.** A `td` that defines a released id again makes a new texture: cells drawn from the old one keep the old one, with its canvas and keys, and only cells printed afterwards use the new one. An update of a live id (9.3.1), by contrast, changes every cell drawn from it.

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

Line feed content's mask (8.4) is tested the same way, but as each cell is drawn, not when it is printed: content binds no cells.

#### 9.7.2 Geometry, scaling and edge modes

For a texture of `R` rows and `C` columns, a source rectangle of `w × h` canvas pixels, and a cell size of `cw × ch` device pixels (CSS pixels times `dpr`):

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
- MUST filter across tile boundaries within the texture's source rectangle, with bilinear filtering (or a better filter that keeps the rest of this section);
- MUST NOT sample outside a texture's source rectangle.

### 9.8 Lifetime

| State | Entered when | Cells show |
|---|---|---|
| live | `cv` defines the canvas | The canvas as it is now |
| frozen | It ends with `l=f` (below) | The last frame, as a still image; the page is destroyed |
| removed | It ends with `l=r` (below) | Nothing: the page is destroyed and every cell bound to it is erased to blank |
| discarded | No cell, texture or id refers to the frozen image, or a memory limit forces it | Cells left fall back to their own text and colours |

A canvas **ends** when any of these happens:
- **always:** `cx`; its scope ends (`sc;…;x`, the same key opening a scope again, or a prompt mark ending an output-only scope); the pane's process exits; the user closes it; a terminal limit forces it;
- **in a handshake scope, also:** its channel ends (`e`, either side), or the scope lapses.

With `l=f` (9.2) an ended canvas freezes. With `l=r` it is removed instead: discarded at once, and every cell bound to it erased to blank (those rows may then collapse, 8.1).

A prompt mark (1.2) means the foreground program is done: it ends every output-only scope opened in the pane since the previous prompt mark, and with them their canvases and content. A terminal ends only the scopes whose `sc` came before the mark in the stream. Handshake scopes end by their own rules. Without prompt marks, an output-only program's canvases stay live, as interactive pages, until:
- the same program redraws (repeats its opening `sc`) or exits formally (`sc;…;x`);
- the user closes them;
- or a limit forces them to end.

Output-only scopes have no timeout (3.8).

**Limits.** Live canvases count against the live-page limits of 3.8, together with line feed content, and a page ends past them as 3.8 says. Past a memory limit, frozen images that no cell, texture or id uses are discarded first, then the oldest (3.8).

**Frames.** The terminal shows a canvas's new frames as the page produces them, while any cell drawn from it is visible. A canvas with no visible cell need not be composited, but its page keeps running.

### 9.9 `bl`: blob streams

```
E]1338;bl;k=<short id>;v=<canvas>;n=<name>;h=<hash>[;t=<mime>][;z][;p]:<base64> ST    with data
E]1338;bl;k=<short id>;v=<canvas>;n=<name>;h=<hash>[;t=<mime>] ST                       by reference
SOH 1338;be;k=<short id>;n=<name>;h=<hash> BEL                                          missing or refused
```

- **What it does.** `bl` delivers a binary object, such as a video file, to canvas `v`'s page under `name`: 1–64 characters of `0-9`, `A-Z`, `a-z`, `.`, `_` and `-`, since `be` echoes it into stdin (2.5). A `bl` with any other name is ignored. It needs a handshake scope.
- **The hash.** `h` is required: the first 16 bytes of the SHA-256 of the blob's bytes (after `z` decompression), in Base64url without padding, 22 characters.
- **With data.** It is normally multipart. Its parts are matched by `k`, `v` and `n`, so several blobs may stream at once, to one page or several. When the final part arrives, the terminal computes the hash. If it equals `h`, the blob is delivered and kept under the scope's cache token (6.2). If not, it is dropped and the terminal sends `be`.
- **By reference.** Without a payload, `bl` names a blob the terminal holds under the scope's token. It is delivered under `name`, typed `t` if given or as it was stored. If the terminal does not hold it, it sends `be`.
- **Delivery.** The page receives the blob as a `Blob` object, typed `t` (default `application/octet-stream`). Sending the same name again replaces it.
- **`be`.** Sent when a reference names a hash the terminal does not hold (for instance, evicted after the `sr`), or when data does not match its `h`. A blob refused for a limit hears `le` instead (3.8). The program answers by sending the blob with data, after hashing its source again. It answers at most one `be` for a given name and hash: if the data it sent with that hash is refused again, it gives up on that blob and reports the failure, so a program and a terminal that disagree about a hash cannot loop. `be` is an input-direction reply: it is written only to a live handshake scope (2.5).
- **The cache.** The terminal keeps blobs per pane, by token and then by hash, across the program's scopes, and loses them when the pane closes. A scope opened without a token (6.2) has its blobs delivered but not kept, and gets `be` for every reference. A blob delivered to a live page is kept while its name holds it and its canvas is live; past the terminal's budget, other blobs are evicted least recently used first. A blob with data takes room in the budget from its first part until it is kept or dropped, its decoded bytes once decompressed, and the terminal reads no further output while it checks one; a blob larger than the budget can make room for is refused with `le` (3.8). A terminal without a cache still conforms: it lists nothing in `bh` and answers every reference with `be`.
- **Limits.** A blob may be up to 256 MiB (3.8). It has no overall timeout, but its parts may be at most 60 seconds apart (3.6). Its bytes take room in the terminal's budget as they arrive: a blob with no room left, or past the transfers limit, is refused with `le` (3.8), and the program may send it again later.
- **Rebuilds.** Blobs are part of the scope's state, so a rebuild sends them again: by reference for each hash the `sr` listed in `bh`, and with data for the rest. Data that changes continuously is better streamed with `x` (7.2).

### 9.10 Canvas pages

A canvas page is shown under the same sandbox and policy as line feed content (11). It is never displayed itself: it draws into the canvas the terminal gives it, and receives input through its interactive textures (9.11). It MAY:
- use 2D, WebGL and WebGL2 rendering;
- use media from `data:` and `blob:` URLs, and the blobs `bl` delivers, which it receives as `Blob` objects;
- draw HTML of its own through an image of it.

A terminal SHOULD keep every page, canvas page or line feed content, silent until the user interacts with it.

The page runtime (7.5) is what a canvas page can rely on; how a terminal implements it is its own (Termpaper's, B.3).

### 9.11 Input to canvas pages

Cells drawn from a texture with `in` are **interactive**. Input on them goes to the canvas page, not to the terminal or the program:

- **Pointer.** Pointer events over an interactive cell are delivered to the page at a **canvas position**. The cell's position under the pointer is mapped back through the texture's offset, edge mode, scaling and justification (9.7.2) to a pixel of the canvas:
  - A tiled cell maps into the tile it repeats.
  - A clamped cell maps to the rectangle's edge.
  - A point in a gap left by `fit` is not delivered.
  - Presses, releases, moves, wheel turns and enter and leave are delivered as the page's own pointer events, with that position.
  - A press makes the page the target of the following moves and the release, even when the pointer leaves interactive cells.
- **Focus and keys.** As 7.4 says. Under first focus the page is offered the pointer events and wheel turns over its interactive cells, and the keys while it is the key page. Under modal focus, and under first focus for a page with no handler of the kind, a press on an interactive cell gives the page keyboard focus, as clicking line feed content does; keys then go to the page instead of the PTY, until focus returns to the terminal by the terminal's own means (Termpaper: Escape, B.3), or the page's canvas ends.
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
| Line feed content and the cells under it | Content over the text covers the cells of its rectangle; content under it shows through them by its mask (8.4) |
| Selection and copy | Copy the text, never images |
| Session save and restore | A terminal MAY save and restore content and bindings. One that does not restores the text and colours, which show the fallback. Restored items belong to no live scope |
| Several programs in one pane | Each has its own scope, and names it on every message (3.7) |
| Keys, the pointer and the wheel over pages | Under first focus, offered to the page first; what it leaves is the terminal's or the program's, as without the page (7.4) |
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
- **Consent.** Consent is required (6.7). A terminal SHOULD NOT grant it always by default: by default it SHOULD ask, as Termpaper does (11.2). A terminal that can grant it always SHOULD make the setting easy to find, and SHOULD say what turning it on lets output do.
- **Keystrokes.** Under first focus (7.4) a page is shown the keys the user types while it is the pane's key page, without a click, so it can record them more easily than a page with modal focus. It gains no way out with them: a page reaches no network (the sandbox and content policy above), and everything it sends leaves through its program, by `x` (7.2). A page sees only keys its own program could read from the PTY at that moment, since keys are offered only to pages of a live handshake scope. Pages of output-only scopes, which have no program, get modal focus only.
- **Sound.** A terminal SHOULD keep every page silent until the user interacts with it (9.10), so output cannot make noise on its own.
- **Imitated text.** Output can show other text than it printed: see 11.3.
- **Limits.** Output can make a terminal hold pages, images, blobs and messages. A terminal MUST bound each of them as 3.8 lists, decompression included (3.3), and MUST NOT end one program's items for another program's own limit.
- **Input from the terminal.** Programs MUST discard input-direction messages whose `k` is not their own.

### 11.1 Replies reaching the wrong reader

The terminal writes its replies into the PTY, and the PTY hands them to whichever process reads it next. While a program lives and reads, that is the program. But:
- output that sends 1338 messages need not come from a program that reads at all: a file shown with `cat`, a page fetched with `curl`, a commit message in `git log`, or a background job can carry any message;
- a program can exit, crash or be stopped while its scope still looks live, for up to the 6 seconds of a lapse where the terminal cannot see the foreground process group (6.6);
- a reply sent late would go to whoever reads by then. So the terminal answers `mq`, `hb` and a handshake `sc` as they arrive, even while it holds the output for the consent question, and sends no reply for messages the held output shows to be from a program already gone (6.7).

Then the shell reads the reply as typed input. Readline takes SOH as Ctrl+A and BEL as Ctrl+G, so the text between them lands on the command line, where one Enter runs it. This is the echo-back class of terminal vulnerability, known from window title reports: a reply carrying text the output chose. The protocol closes it as follows:
- **Grammars, not echoes.** The only values chosen by output that a terminal ever writes back are the `mq` and `ms` handle (1–16 Base62 characters, 5.1, 5.4), the scope key (6 Base62 characters, 6.1) and blob names (1–64 of `0-9 A-Z a-z . _ -`, 9.9), plus the `k` of an `hb` (1–5 Base62 characters, 6.5). A message whose value fails its grammar gets no reply. A Base62 handle, key or short id after `=` cannot run anything on a command line.
- **Short ids only.** `hb` is answered only when its `k` has the short id grammar (6.5): an `hb` with an arbitrary `k` would otherwise be an echo with no grammar at all.
- **No line ends.** No reply contains CR, LF or ESC (2.2), so none submits a command or starts a terminal sequence. At worst a stray reply leaves inert words such as `1338;mr;h=q1;cs=y` on the command line, in plain view before the user presses Enter, and the command words in it are fixed by the terminal.
- **Unguessable addresses.** Everything else the terminal writes (`x`, `e`, `be`, `le`, `hr` with `y`, `mr` for subscriptions, `ie`, `ia`) goes only to a live short id, which output cannot guess (6.3), and carries program-chosen text only as Base64 or in the grammars above. What closes the echo-back class is the grammars and the missing line ends; random short ids add little to it, since a reply to a short id still goes to stdin, which the output cannot read. Their main value is keeping replayed output out of live scopes (6.3).

**Guessing by volume.** The short id is unguessable per try, not per gigabyte. A guess is a message of about 20 bytes (`E]1338;sc;k=Xk2Q9;x\a`), so output of 1 GB (a large file shown with `cat`, a hostile download) can try about 50 million ids. With Termpaper's 5 characters (62^5 = 916,132,832 ids), that finds a given live short id with probability about 5% per GB, and proportionally more when several handshake scopes are live in the pane. What a hit allows is what the id grants (6.3), and no more:
- it can end the scope (`sc;…;x`), or release its canvases and textures (`cx`, `tx`) and end its channels (`e`): denial of service;
- it can send `x` to the scope's items, which their pages receive as the program's own messages, and, with consent, show content and draw in the scope;
- it reads nothing: every reply still goes to the program's stdin, which the output cannot see.

The program finds out at its next heartbeat, at most 3 seconds later (6.5): every message the output sent under its short id is in the terminal's hash and not in the program's, so the hashes differ, and the program rebuilds under a new random short id, which ends what was shown. A page's reaction to a forged `x` is not undone by the rebuild. Programs whose pages act on `x` in ways that matter SHOULD treat `x` as no more trusted than the PTY's output. A miss changes nothing the user can see, though guesses sent as `hb` rather than `sc;…;x` are each answered with a lapsed `hr` (6.5), filling stdin with inert replies.

A terminal MUST NOT write any other reply that echoes text the output chose. An extension that adds a key echoed into stdin MUST give it a grammar as narrow as these, and a message that fails it MUST get no reply.

### 11.2 Consent and untrusted output

Termpaper asks by default: the first program to open a scope in a pane shows a consent bar, and the pane's output waits, unshown, until the user answers ("Always allow content from programs" is off): **Allow** shows it, **Deny** shows its text without content. The answer holds for the pane until it closes: after **Allow**, later output in that pane displays without asking, and after **Deny** none does. A terminal MAY ask again for each program; it MUST NOT treat silence as consent (6.7).

When consent is granted always, or for a pane, it is granted to the output, not to a program the user chose. Then:
- **Untrusted output runs scripts.** Output that sends 1338 messages need not come from a program the user trusts: a file shown with `cat`, a page fetched with `curl`, a commit message, a package's build log, or a remote server over SSH can open a scope and show line feed content or canvas pages. Their JavaScript runs, inside the sandbox and content policy above: it reaches no network, no other page and nothing of the terminal's, but it has the CPU, the rows it is given and the user's eye.
- **Pages keep running when not visible.** A live page runs, though the webview may throttle it, while it is scrolled out of view, in an inactive tab, or in a minimized window, and a canvas page runs while none of its cells is on screen. It costs CPU, memory and battery until it ends (its scope ends or lapses, a prompt mark ends an output-only scope (9.8), the user closes it, or a terminal limit forces it). Output from `cat` therefore runs until the shell's prompt returns; output from a stream that does not end (`tail -f`, a remote session) keeps its pages running. A terminal MAY throttle or pause pages it is not showing; Termpaper limits live pages (3.8), ending first those longest off screen, but does not pause them.
- **What is gained by asking.** With the default, a pane that never ran a program the user allowed shows nothing from such output: until the user answers, its output waits unshown, and after **Deny** its messages are ignored (6.7) and the user sees the fallback text.

### 11.3 Spoofing

A page draws whatever it likes inside the rows or cells it is given, and output can put those rows and cells over text the user trusts:
- **Painting over text.** A canvas drawn in a run, for instance a fake prompt in a custom font, or line feed content placed after a cursor move, can cover a URL, a file name, a command's real output or the shell's prompt with a picture of other text. Copying from the screen always yields the real text (10). Terminals SHOULD let the user reveal the plain text under bound cells and content. End-tied content, and content with `nr`, can lie over the latest output and the shell's prompt line until its end row stops (8.2) and its scope ends.
- **Posing as a prompt.** Line feed content can look like a `sudo` password prompt, a login form or the shell's own line. If it took the keyboard when it loaded, the user's next keys, a password among them, would go to the page and from it, by `x`, to whatever program holds the scope. A terminal MUST NOT give a page keyboard focus when it loads, or because a program or page asks: only when the user clicks it, presses on one of its interactive cells (9.11), or moves to it with a key the terminal defines. **First focus (7.4) is not keyboard focus:** the terminal keeps the keyboard and offers each key to the page's handler, which may keep the key from the program but cannot take the keyboard (it cannot put a caret in a field of its own), and a terminal MUST offer keys only to pages of a live handshake scope, whose program could read the same keys from the PTY. A page that takes modal focus with a press (7.4) does so with the user's own press, received by the terminal first. A terminal SHOULD also turn back focus a page takes by its own script (an `input.focus()` in the page), and SHOULD act on a page's keyboard shortcuts only from the page that has the keyboard. The pointer resting over a page is no grant: the page sees its own pointer, and could focus itself whenever a parked mouse or scrolling output puts the pointer there. The grant SHOULD be an act of the user on the terminal's own controls, such as a press the terminal receives before the page does. Termpaper does all of this (B.3). Terminals SHOULD also show which input target has the keyboard, and SHOULD let the user see what is a page and what is text. Termpaper outlines line feed content that has the keyboard, and the pane of a canvas page that has it, and does not yet mark pages apart from text (sub-project D backlog). Under first focus it outlines the key page faintly, dotted, drawn over the page (line feed content around its own box, a canvas page around its cells), so the user sees which page is offered the keys; content with the keyboard has a solid outline, as a canvas page's pane has.
- **No attribution.** Nothing on screen says which program, or which output, a page came from: a page from a `cat`'d file and one from the program the user started look alike. Terminals SHOULD attribute each page to its scope and the process that opened it (for instance in a tooltip, a frame, or the pane's bar), and SHOULD reveal it on demand. Termpaper does not yet.

### 11.4 The blob cache token

The `bc` token (6.2) is the only key to a program's blob cache, and it is written in clear to the program's output, in every handshake `sc`. Anything that records the raw output stream records it: `script`, asciinema, a terminal or multiplexer that logs or replays the raw stream, or a CI log. With the token, a program in the same pane, for as long as the pane holds the cache, can:
- open a handshake scope with it and read the `sr`'s `bh`, the hashes of the blobs held (6.3), whatever the pane's consent: `sr` is sent under `n` and `p` too. Each hash is the first 16 bytes of the blob's SHA-256 (9.9), so a reader can confirm a guess of what the user viewed (a known picture, a known video), though not recover the bytes from the hash;
- with consent, send `bl` by reference to a canvas of its own, so that its page receives the blob itself and can send its contents back by `x`.

The token is good only in the pane that holds the cache (9.9), so a token from a recording made elsewhere names nothing. Programs SHOULD choose a fresh token per process, as the clients do (B.4), and SHOULD NOT use `bc` for blobs the user would not want another program in the same pane to see. A terminal MUST NOT list one token's blobs, or deliver them, to a scope opened with another (6.2).

### 11.5 Replayed recordings

A recording of a session (`script`, asciinema, a saved log) holds every 1338 message the session's programs sent: their `sc` keys and `bc` tokens, their pages, their blobs. Replaying it into a terminal with this protocol (`cat typescript`, `asciinema play`) sends those messages again:
- with consent, the recorded pages show and run their scripts again, as untrusted output does (11.2);
- each handshake `sc` is answered with an `sr`, written into the PTY for whatever reads it, usually the shell (11.1). A replayed `sc` with `bc`, in a pane that still holds that cache, is answered with the `bh` of its blobs;
- the replay's scopes have no program, so their heartbeats never come and they lapse in 6 seconds (6.6), and its output-only scopes end at the next prompt mark (9.8).

Tools that replay sessions SHOULD strip or neutralise OSC 1338 unless the user asks for it. A user replaying a recording is best off doing so in a pane where content is not always allowed.

## 12. Privacy considerations

The protocol works through SSH, so whatever the terminal tells a program, or lets a page send it, may leave the user's machine.

**Geometry and DPR (`mr`).** `mq` needs no scope (5.1), so any output, and whatever program reads the reply, learns the pane's size in pixels (`wh`, `ww`), its cell size (`cw`, `ch`, which follow the font and its size) and the device pixel ratio (`dpr`, the display's scaling), as well as the consent state (`cs`). Over SSH that goes to the remote host. Together with the PTY's pixel size (5.5) and what else a terminal reports, it narrows down the user's display and settings: it can help fingerprint a user across hosts and sessions.
- **Privacy exception.** A terminal supports every key (5.3), but to protect the user's privacy it MAY leave `wh`, `ww`, `cw`, `ch` and `dpr` out of `mr`, round them, or give them only once consent is `y`. This is the one exception to 5.1 and 5.3: an `mr` without them still means the whole protocol is supported, not that those keys are. Programs MUST lay out without them (from `r` and `c`, or with defaults) when they are missing.
- Termpaper answers every valid `mq` with every key asked for, whatever the consent and as it arrives, the consent question's hold notwithstanding (6.7), so that programs can lay out their fallback text; `ms` updates go only to a live handshake scope (5.4).

**Dropped files (`@drop`).** A file the user drags onto a page is read by the page and sent to its program as `x` (`@drop`, 7.2.1, Base64, up to 7.5 MiB less 4 KiB per file, so that the `x` carrying it fits the 10 MiB of 3.5). The program may run on another machine, so dropping a file on its page uploads the file there.
- A terminal MUST NOT give a page any local file except one the user dropped on it, and MUST NOT let a page read files any other way. Termpaper relies on the sandbox and content policy (11) and the webview's drag and drop for both.
- A dropped file reaches a program only through a live handshake scope (7.1). In an output-only scope the page reads the file but has nowhere to send it (no channel, no network).
- Terminals SHOULD make clear, before or on the drop, that the file goes to the program, and where the program runs when they know it.

**The blob cache (`bc`, `bh`).** Blobs are the pictures and videos a program showed. A program holding a pane's `bc` token can list the hashes of what the cache holds (`bh`) and have it delivered again (11.4). A hash confirms a guess of what the user viewed.
- A terminal MUST keep a pane's blobs only for that pane, and MUST NOT list or deliver them to a scope opened with another token (6.2, 9.9).
- Termpaper keeps blobs as webview `Blob` objects, never in its own files, and drops them when the pane closes. Its session restore saves the panes' text and colours only (10): no content, blobs or tokens. Stills of line feed content carried to another window (a tab torn off) pass through the webview's local storage, which is on disk, until that window takes them.

**Recordings.** A recording of the output stream (`script`, asciinema, a CI or multiplexer log) holds every page and every blob a program sent, in Base64, and every `bc` token (11.4). A recording that also logs input (`script --log-in`, `asciinema rec --stdin`) holds every `x` from the pages: what the user typed into them, and the full contents of every file dropped on them. Sharing such a recording shares all of that. Programs SHOULD NOT send what the user would not want kept with the output. Users would do well to treat a recording of a session that used this protocol as holding everything it showed. Replaying one is covered in 11.5.

## 13. IANA considerations

This document uses OSC number 1338, from the private-use range. No registration is required.

## 14. References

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
E]1338;c;k=4fT0bQ;i=0;cb=7:<base64 html with a data: image>\a  then 8 line feeds
```

Two messages plus the rows, and no reply to wait for.

### A.2 An interactive page

```
app:  E]1338;mq;h=1;cs\a                    term: SOH 1338;mr;h=1;cs=y\a
app:  E]1338;sc;k=4fT0bQ;h\a                term: SOH 1338;sr;k=4fT0bQ;s=3;cs=y\a
app:  E]1338;c;k=3;i=0;cb=9;p:<part 1>\a  E]1338;c;k=3;i=0;q:<part 2>\a  then 10 line feeds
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
E]1338;bl;k=3;v=3;n=movie;h=<hash>;t=video/webm;p:<part 1>\a  …  E]1338;bl;k=3;v=3;n=movie;q:<last part>\a
E]1338;td;k=3;t=7;v=3;r=18;c=64\a
E]1338;dr;k=3;t=7\a
```

### A.6 Suspend and resume

```
suspend: E]1338;sc;k=3;x\a            the SIGTSTP handler ends the scope: its items freeze or are removed
resume:  E]1338;sc;k=9rLm2W;h\a       term: SOH 1338;sr;k=9rLm2W;s=5;cs=y\a
         … definitions and drawing from current state, with k=5, at the cursor …
```

The resumed scope has a fresh key (6.1), not the one it opened with before.

A program without a SIGTSTP handler (on Windows, say) finds its scope lapsed when it resumes: its `hb` gets a reply without `y`, and it rebuilds the same way.

---

### A.7 Input routed through the program

A page made with `rf` (7.4). The user types `a` over it, then turns the wheel; the program's filter sends the key to the page, which leaves it, and the wheel to the console.

```
app:  E]1338;c;k=3;i=0;cb=3;ac=kw;rf:<page>\a   then 4 line feeds
term: SOH 1338;ie;k=3;i=0;n=1;t=k:<{"key":"a","code":"KeyA","typed":"a",…}>\a
app:  E]1338;ir;k=3;n=1;r=p\a
term: SOH 1338;ia;k=3;n=1;c=n\a                 the program types "a" itself
term: SOH 1338;ie;k=3;i=0;n=2;t=w:<{"x":40,"y":12,"dx":0,"dy":120,"mode":0,…}>\a
app:  E]1338;ir;k=3;n=2;r=c\a                   the terminal scrolls; no ia
```

## Appendix B: The current Termpaper implementation (informative)

This appendix records how Termpaper, as of sub-project B3 (page lifetime: freeze or disappear), differs from this document. It also records the transport handling, page interface and client behaviour the implementation has. It is a list of work to do, not part of the protocol.

### B.1 Differences from this document

| # | Section | This document | Current code |
|---|---|---|---|
| 20 | 6.6 | Lapse when the foreground process group changes | Written for Unix (`src-tauri/src/pty.rs`, a `{"foreground": pgid}` message on the pane's output channel) but not yet run: Termpaper runs only on Windows so far. Not in the Flatpak, whose panes' process groups are the host's (`src-tauri/src/flatpak.rs`): scopes there lapse only by the heartbeat |
| 24 | 9.4 | A run ends at a shell prompt mark | Termpaper adds OSC 9;9 to the prompts of cmd, PowerShell and bash (Git Bash and WSL bash, through `PROMPT_COMMAND` and `WSLENV`; `src-tauri/src/pty.rs`). On Linux and macOS it adds OSC 7 to the prompts of bash (`PROMPT_COMMAND`, `pty.rs`) and zsh (a `precmd` hook in the startup files it gives zsh, `ZSH_ENV` in `src-tauri/src/spawn/launch.rs`). Other shells (fish, zsh on Windows, MSYS2 shells other than bash) must send OSC 133;A or OSC 7 in their prompt themselves, or a drawing program interrupted mid-run leaves its run open over the prompt (`docs/termpaper-usage.md`) |
| 27 | 8.4 | `m`, `nf` and `tn` under and over the text | The WebGL renderer draws `m` and `nf` (vendor patch 34), and `tn` from page-render snapshots of the page, taken as its document changes (at most 10 a second, one at a time), its frame hidden but laid out for input (patch 35); a page that changes only by drawing into a canvas (no DOM change) is not taken again, and `termpaper.canvas` is not offered to content. The DOM renderer (a pane given up on WebGL) draws content under the text under its rows, which draw no default background: `m` acts as `d`, `nf` and `tn` are not drawn, and a `tn` item, its frame hidden, does not show |
| 28 | 8.5 | The still holds the on-screen slice, with the content's order, mask, `nf` and scale | Page render renders the slice (`_render`'s `top`). A page shown scaled (`a`, `j` with a stated size) keeps a still of its whole rectangle. Screen capture captures a frame only when it is shown whole, so a slice of a taller frame falls back to page render |
| 26 | 8.1 | A terminal MAY collapse rows where it stays in step with the shell | Termpaper is designed to collapse on macOS and Linux (not yet run there, see row 20), and collapses in Windows panes whose shell is WSL (`wsl.exe`, System32's `bash.exe`) or SSH (`ssh.exe`); never in PowerShell, cmd or Git Bash panes, whose line editors run on ConPTY (`collapseAllowed` in `src/collapse.ts`). An SSH or WSL session started from inside another shell counts as that shell |

### B.2 Transport handling

**ConPTY echo.** Termpaper removes echoes as 2.6 allows, in Rust (`src-tauri/src/echo_strip.rs`): each session's writer records every whole `SOH 1338;…BEL` frame just before writing it (`EchoRecorder`, from `src-tauri/src/session.rs`), and the session's output drops an exact raw or caret copy of a recorded frame (`EchoStripper`, from `src-tauri/src/pty.rs`), with the bounds of 2.6. The output parser (`src/protocol/stream.ts`) does not strip echoes: SOH and `^` are text to it.

**Multipart.** Output parts are assembled by `MultipartAssembler` (`src/protocol/multipart.ts`), with the rules of 3.6. Every input message the terminal writes goes through `inputParts` there (from `PaneProtocol.send`): an `x` longer than 65,536 bytes goes in parts; one whose payload decodes past 10 MiB is not sent.

**Output parsing.** The parser is the output state machine of 2.7 (`src/protocol/stream.ts`), with a fixed 64 KiB body buffer. Other OSC sequences pass through to xterm.js, and 1338 sequences are removed before xterm.js sees the stream. If the parser ever throws, the pane shows that read as text and starts the parser afresh (`PaneProtocol.feed`).

**Decompression.** `z` payloads are gunzipped as a stream (`gunzip` in `src/protocol/wire.ts`), which stops at 10 MiB (256 MiB for `bl`) and drops the message; it is already in the state hash by then, like any other dropped message. The client libraries only compress: nothing they read from the terminal is gzipped.

**Draw pen.** The draw pen is set at its place in the stream through xterm write callbacks (`src/protocol/handlers/canvas.ts`).

**Limits.** Every limit of 3.8 is in `src/protocol/limits.ts`, at the minimums of the table. Termpaper adds totals across a window's panes: 48 live pages, 1 GiB of blobs and 512 MiB of frozen images; each pane keeps 512 MiB of blobs and 256 MiB of frozen images of its own. Frozen images are canvas stills and content stills alike (`src/canvas/frozen-budget.ts`), counted as w × h × 4; a content still carried from another window counts at its picture's size.
- **Live pages** are kept by `PaneLivePages` (`src/protocol/live-pages.ts`), one per pane, which the window's panes join while they have live pages. What is on screen is read as the pane renders, scrolls and resizes, at most every 250 ms, and at once when its tab or window is hidden or shown; a canvas is found by its bound cells (`boundLines`, vendor patch 18), content by its rows. Where each page's lowest line is, which takes a scan of the buffer, is kept until the buffer next changes (a write parsed, a scroll, a resize, a buffer switch). A pane in a hidden tab or a minimized window shows none of its pages. Ended content stays in the ledger while its still is made, and a canvas waiting for its first frame until the frame comes or the wait ends; either goes first past a limit, without a still.
- **Backpressure.** The `x` rate is a token bucket per pane holding two seconds' worth (`src/protocol/x-rate.ts`). While it is empty, while a canvas page that has not loaded holds 1024 messages or 16 MiB, and while the consent bar waits for its answer (`PaneProtocol.consentHold`), the pane's stream waits: its output is not acknowledged, and Rust stops reading the PTY at 1 MiB unacknowledged (`src/output-flow.ts`; in a hidden window, after up to 8 MiB more acknowledged unparsed, `HIDDEN_ACK_LIMIT`). Scope and part deadlines move on by the time it waited (`PaneProtocol.held`). While the bar waits, `mq`, `hb` and a handshake `sc` are answered as they are read (`PaneProtocol.answerAtOnce`), and those already queued when the bar rose as the stream reaches them; a scope so opened takes the foreground group last queued, and the changes queued before its `sc` pass it by (`ahead`); foreground changes and the pane's exit wait behind the held output, so a program that exits before the answer still has its scope for it. A tab torn off while its pane's bar waits carries the held output to its new window, which asks again, and an exit that waited behind it comes there after it. Known limits (POSIX): past the high water, Rust reports a new foreground group before the bytes it reads next, so a program that wrote its last output into the kernel's buffer and exited while reading was paused has its scope lapse before that output; and a tab carried to another window takes no foreground group with it, so its new pane hears one only at the next change (sub-project D backlog).

### B.3 Page interface

The page runtime is specified in 7.5. This records how Termpaper implements it.

Content runs in an `<iframe sandbox="allow-scripts">` whose `srcdoc` is:
- the content policy `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data: blob:; connect-src 'none'`;
- the runtime script;
- the payload as the body (`src/protocol/handlers/line-feed.ts`).

The frame's `csp` attribute carries the same policy, so the webview enforces it on every document the frame loads: a page cannot navigate itself to a document without the policy. The runtime takes messages only from the terminal (the parent window), never from another page.

Termpaper never gives content the keyboard when it loads. Line feed content works as canvas pages do (9.11): while it does not have the keyboard, a transparent shield in the terminal's document covers it, so the page sees no pointer itself, and the terminal decides what each event over it does (7.4, `src/protocol/page-input.ts`, one broker per pane):
- **Offered** (first focus, a kind the page accepts and has a handler for): the shield sends the event to the page's runtime as `_offer`, in the frame's own pixels, and the page answers `_answer`; a claimed pointer event is then dispatched to the page's document by its runtime, at the element under it (`pointerdown`, `mousedown` for a press; `pointerup`, `mouseup` and `click` for a release; the events are not trusted, so they unlock no sound, and CSS `:hover` does not follow the pointer). A wheel turn the page leaves scrolls the terminal. A right click is never offered: it is the terminal's, as over text (a program reading the mouse gets it), and Shift+right click opens the pane's menu.
- **As before** (modal focus, or no handler of the kind): a press on the shield gives the page the keyboard, removes the shield, and sends the press on as `_click` at the frame's own pixel, so the first click acts (the runtime dispatches it to the element there, which takes the focus if it can). The shield comes back when the keyboard goes elsewhere. The wheel scrolls the terminal under it.
- **Not accepted:** the press reaches xterm, as over text.

Alt+Up and the maximize toggle also give the keyboard. A canvas page gets it when the user presses on one of its interactive cells and it has no pointer handler (or answers `'focus'`). Until then keys go to the pane's key page, if any (7.4: Termpaper reads each key's `typed` from xterm, which writes it to the PTY when the page leaves it), else to the PTY; keys typed in the pane's mini split, while it is scrolled back, are the pane's keys like any. An offered press focuses the pane's terminal. The key page has a faint dotted outline: content's on its own box (`termpaper-key-page`), a canvas page's around its cells (`termpaper-key-page-box`). Content with the keyboard has a solid outline (`termpaper-iframe-focused`), and so has the pane of a canvas page with it (`termpaper-page-focused`). A press that gives a page the keyboard holds it for a second against the keyboard moving back by no act of the user's: a press that activates the window is followed by the window's focus, which restores the element focused before (WebView2), and the page is given the keyboard again (`src/frame-focus.ts`). A wheel gesture (turns less than 300 ms apart, unless one turns the other way or rises again after they had been dying away: a new trackpad swipe during the last one's momentum) belongs to what its first turn was over (`src/wheel-gesture.ts`), both ways: the last turns of a wheel spun over text (a free-spinning wheel goes on turning after the finger leaves it) are not offered to a page the pointer is then put on, and scroll the terminal as text's turns do; and a gesture begun on a page is offered to it to its end wherever the pointer drifts in the pane (a canvas page's at the last point over it), never scrolling the terminal unless the page leaves it. A turn that cannot scroll, at the bottom or the top, is dropped, not kept.

A page's script can still focus an element of its own (`input.focus()`), and WebView2 lets that make the frame the focused element, so Termpaper turns it back (`src/frame-focus.ts`): a frame keeps focus only when Termpaper itself just gave it (one of the acts above), or when it had focus already and nothing else took it since; otherwise whatever had the keyboard before gets it back (another page included), or the pane's terminal. The pointer being over a frame grants nothing. The active element is also checked every 250 ms, since no focus events fire while the window is in the background. While a page's 🔊 icon is armed, the shield lets clicks through at the icon only, to the unlock DIV: that click unlocks sound and never gives the keyboard. `_nav_key` (Alt+arrows, Alt+F11) is acted on only from the frame that has the keyboard.

Every frame, line feed content and canvas page alike, also has `allow="autoplay 'none'"`.

The runtime is TypeScript in `src/protocol/runtime/`, type-checked by its own project (`src/protocol/runtime/tsconfig.json`) and linted, built into strings by `vite/runtime-string.ts` and put into each frame by `src/protocol/page-runtime.ts`. Beyond 7.5.2 it keeps `trapEscape(enabled)`, the old name of `releaseOnEscape`, until the public release, with its old meaning: a falsy value keeps Escape for the page.

Internal messages, all with names beginning with `_`, are never relayed:
- `_focus_release` (Escape, modal focus only);
- `_offer`, `_answer` and `_handlers`: an event offered to the page, its answer, and the kinds it handles (7.4);
- `_nav_key` (Alt+arrows, Alt+F11);
- `_render` and `_render_result` (line feed content, below; `_render` may carry `top`, a slice of the page from that many CSS px down, 8.5);
- `_size`, a line feed page's natural size, taken only from the item's own frame and capped (8.2, 3.8); `_rect` and `_view`, its rectangle and visible slice, to the page;
- `_click`, the press that gave line feed content the keyboard (above);
- `_drop`, files dropped on the shield over line feed content, which the runtime reads and sends as `@drop`, as it does a drop on the page itself;
- `_send_error`, to the page, heard as `send-error` (above).

**Freezing line feed content.** When `l=f` content ends, Termpaper makes its still by the method the "Frozen Content Capture" setting picks (the last item in Settings), and falls back to the other. Content that has not loaded yet is given 2 seconds to load first.
- **Page render**, the default on every platform. The frame's runtime copies its document as it looks (canvases and videos as images, form values, the properties animations are moving), lays it out at the content's size in an SVG `<foreignObject>`, rasterizes it with alpha at the window's device pixel ratio, and answers `_render_result` with an `ImageBitmap`. Every WebGL context in line feed content keeps its drawing buffer (`preserveDrawingBuffer`), so an idle one is copied too. It misses external or cross-origin images and fonts, shadow DOM, nested frames, inner scroll positions and `:hover`/`:focus` state. An upscaled video can differ by about 1% from the screen, since the compositor scales video from YUV. A runtime that does not answer within 2 seconds has failed.
- **Screen capture.** Termpaper hides everything but the frame and captures it from the webview with alpha: on Windows through DevTools (`Page.captureScreenshot` over a transparent background), on macOS through `takeSnapshot` with two private selectors, on Linux through WebKitGTK's snapshot. Frames ending together share one capture, and each capture call has 2 seconds. On Windows a frame Termpaper is not showing (scrolled out, an inactive tab) is paused through DevTools (its media paused, its audio contexts closed, its animations, timers and animation frames stopped) and captured when it is next shown whole; elsewhere, and for content taller than its pane, page render is used. Windows run with `--enable-features=IsolateSandboxedIframes`, so every frame runs out of process and a pause cannot stall the terminal. The macOS selectors are private WebKit API: they may change between releases, and may be a problem for App Store review. The Linux path's check script (`scripts/check-capture-wsl.sh`) has run in WSL (WSLg, WebKitGTK 2.50.4) and passes; the app itself has not yet run on a Linux desktop.
- Until the still is ready the frame stays in place, sending and receiving nothing. If both methods fail, the content becomes an empty box of its size. A still costs width × height × 4 bytes and goes with its rows.
- Content carried to another window (a tab torn off) has no program there: live `l=f` content freezes as it arrives, and live `l=r` content is left behind.

Canvas pages (`src/canvas/`) differ as follows:
- Their content policy is `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; worker-src blob:; connect-src 'none'`, with `sandbox="allow-scripts"`.
- Blobs (7.5.2): images go through `createImageBitmap(blob)`, video through `URL.createObjectURL(blob)`. A page must not draw an SVG image from a `blob:` URL: that taints the canvas, and its frames are lost (reported as `@frame-error`).
- `termpaper.drawHTML(html, {x, y, width, height, css})` draws a static snapshot of HTML through an SVG `<foreignObject>` image from a `data:` URL, and resolves once the next frame is sent. Scripts in the HTML do not run; fonts, images and stylesheets must be inline `data:` URLs. `x` and `y` default to 0 and the size to the canvas's; a position that is not a finite number, or a size that is not a finite number above 0, rejects. Calls made together draw in the order their images load, not the order of the calls: a page that layers snapshots awaits each before the next.
- **Input** to interactive textures arrives as real `PointerEvent`s (`pointerdown`, `pointermove`, `pointerup`, `pointercancel`, `pointerenter`, `pointerleave`) and `WheelEvent`s dispatched on the page's `window`, with `clientX`, `clientY`, `offsetX` and `offsetY` set to the canvas pixel. Under first focus, an event of a kind the page accepts and has a handler for is offered instead (7.4); the runtime dispatches it as one of these events when the page claims it. A press on a page with no pointer handler, or under modal focus, gives it keyboard focus; keys then arrive as the browser's own events. **Escape** gives the keyboard back to the terminal (`releaseOnEscape`), as do the canvas freezing and a press on other cells or another pane. **Shift** with a press starts a text selection over interactive cells. While a canvas page is the key page, its cells have the faint dotted outline around them.
- While its 🔊 icon is shown, a canvas page's frame is restyled to the icon's size and back, so the page sees `resize` events: a canvas page should size itself from its canvas, not from `innerWidth`.
- Internal messages: `_canvas`, `_frame`, `_frame_error`, `_blob`, `_frozen`, `_input`, and the sound messages every page has (below).

**Sound.** Every window's webview runs with `--autoplay-policy=document-user-activation-required`, and every frame with `allow="autoplay 'none'"`, so no page makes sound until a trusted input lands inside it. Each runtime reports a refused `play()` or a suspended `AudioContext` (`_audio`); Termpaper then shows a 🔊 icon at the right edge of the page's visible area, at its vertical middle (fully opaque for 5 seconds, then half), and arms an unlock DIV inside the page under it (`_audio_arm`, `_audio_disarm`, which the runtime takes only from the terminal). The user's click lands in the page itself and unlocks that page only, for its life; the icon hides once the page is unlocked or plays. Windows can be muted ("Mute Window Audio" in the pane menu), and start muted by default ("Mute at window start" in Settings); a muted window shows no icons.

### B.4 Client libraries

Two client libraries implement the program side: Python (`clients/python/src/termpaper/`) and a single-header C library (`clients/c/termpaper.h`). Both:
- **Open a scope** with a key from the PID and random bits (6.1), with or without a handshake, and put `k` on every message.
- **Keep the heartbeat**: `hb` every 2.5 seconds, checking each `hr` hash against the list of hashes sent, and dropping the list up to the match.
- **Rebuild** on a lapse, a hash mismatch, or consent becoming `y`: they open a new scope, replay every content item, and call the program's `on_rebuild` functions, which redraw text only.
- **Split and compress** payloads: parts of 48,000 Base64 characters (whole quads), each later one repeating `k` and the routing keys with `q`, and gzip above 4,096 bytes (in C, only when built with `TERMPAPER_USE_ZLIB`). They assemble an `x` the terminal sent in parts (Python `PartAssembler`, C `tp__assemble`).
- **Send blobs** from a path or bytes (Python `blob`; C `termpaper_blob_file`, `termpaper_blob_bytes`), refusing a name outside 9.9's grammar, with a cache token chosen once per process (`bc`). A file is hashed when first sent and read only to send its data. A rebuild sends a reference for each hash the `sr` listed in `bh`, and data for the rest. A `be` is answered once per name and hash; a second refusal fires `blob-error`.
- **Give items a lifetime** (Python `content(…, lifetime="f"|"r")`, `canvas(…, lifetime=…)`; C `termpaper_content(…, lifetime)`, `termpaper_canvas_lifetime`), sent as `l=r` only; any other value is refused.
- **Place line feed content** (8.2 to 8.4): Python `content(i, html, *, ct=0, cb=9, cl=0, cr=end(0), reserve=True, over=False, mask=, no_fg=, tint=, scale=, justify=, edges=)`, where `end(n)` is sent as `-n` and `None` as an empty value (a free side), and a plain negative number is refused; C `termpaper_content(tp, i, html, ct, cb, lifetime)`, `termpaper_content_with` and `termpaper_content_placed` with a `termpaper_place_t` (a zeroed struct: the pane's width, under the text, rows reserved by 8.3), `TP_END(n)` (`TERMPAPER_END`) and `TP_FREE` (`TERMPAPER_FREE`). Keys are sent only where they differ from the defaults. Both print `cb + 1` line feeds only where 8.3 reserves rows, a replay included. `fixtures/1338/content.json` holds the vectors.
- **End the scope on Ctrl+Z** (POSIX): the SIGTSTP handler writes `sc;…;x`, never inside another message, before the job stops; after SIGCONT a new scope opens and everything is replayed, with `resuming` (Python) or `termpaper_resuming()` (C) true while the program's `on_rebuild` runs, so it draws at the cursor.
- **Reserve rows** by printing the `h` line feeds after `c` themselves.
- **Input to pages** (7.4): a page's focus mode and kinds (Python `content(…, focus=, accepts=Input.KEY | …)`, `canvas(…)`; C `termpaper_content_with`, `termpaper_canvas_with` and `termpaper_page_options_t`, a zeroed struct being the default), sent only where they differ from the defaults. An input filter (Python `input_filter=` or `Termpaper.input_filter`; C `.filter` or `termpaper_set_input_filter`) makes the page `rf`: each `ie` runs it (Python on the reader thread, C inside `termpaper_poll`), it returns a route (`Route.PAGE`, `CONSOLE`, `DROP`; `TERMPAPER_ROUTE_…`), sent as `ir`, and `ia` settles the event. A filter may take the event: an answer callback (Python `ev.on_claimed(cb)`, C `termpaper_on_claimed`), or a wait from elsewhere (Python `ev.take()`, then `ev.claimed(timeout)` or `ev.future`; C `termpaper_input_take`, a ticket the program frees, and `termpaper_input_claimed`, which polls while it waits). A wait is refused where it would hang: on Python's reader thread, inside a C callback. An event not taken is the library's: a key the page leaves, or routed to the console, reaches the program's input callback as typed, in order with every other key; a taken one is typed only by `ev.as_typed()` or `termpaper_input_type`. A rebuild or close types the keys still waiting. `fixtures/1338/page-input.json` holds the vectors.
- **Signal keys** (7.4, `sk=0`): Python's pages are offered them by default (`signal_keys=True`), its reader thread raising them at once; C's only when made with `.signal_keys = 1`, since it reads keys only in `termpaper_poll`: by default it sends `sk=0`, and a C program that computes or blocks between polls keeps its tty's Ctrl+C. While the program has a first-focus page that takes them and a handshake scope, the system's own Ctrl+C handling is off (POSIX: ISIG cleared on the tty, which takes Ctrl+Z and Ctrl+\ too; Windows: ENABLE_PROCESSED_INPUT cleared), and given back with the rest of the modes from before raw mode. A signal key no page kept (read as a byte, or left or routed to the console on the routed path) is raised by the client as the system would: POSIX SIGINT, SIGTSTP or SIGQUIT to the process group; Windows SIGINT in the process (Python) or a CTRL_C_EVENT to the console (C). Without such a page the system has them, as before.
- **Read input** in raw mode, with the input scanner of 2.7 (Python `InputScanner`, C `tp__scan`): a lone SOH and the keys after it reach the program's input callback, a control character cancels a message, and a message over 65,536 bytes is dropped. Python decodes stdin with `errors="replace"`. Python reads on a thread; C is driven by `termpaper_poll`. `fixtures/1338/input.json` holds the scanner's vectors.

`fixtures/1338/` holds the shared test vectors, which the TypeScript, Python and C tests all load.
