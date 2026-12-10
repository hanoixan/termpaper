# Sub-project A: Protocol core and line feed mode

Design, 2026-10-16. Branch `rfc-consolidation`.

## Goal

Make Termpaper and its clients conform to `reference/designs/termpaper-rfc.md` for everything except canvas address mode:
- remove the legacy OSC 7770 / TCP path entirely;
- rebuild the protocol layer around the RFC's message format, scopes, heartbeat, consent and metadata;
- make line feed mode conform;
- move the Python and C clients, and every example, to the new protocol.

This is the first of four sub-projects:

| | Sub-project | Depends on |
|---|---|---|
| **A** | **Protocol core and line feed mode** (this document) | — |
| B | Canvas address mode: canvas host, textures, the xterm.js patch, WebGL compositor, draw runs, blobs, input, client APIs | A |
| C | New examples: image viewer three ways, roguelike tilemap, video player, custom-font banner | B |
| D | Cleanup pass: what A and B leave, including `split-view.ts` and `tab-manager.ts` | A, B |

### Success criteria

1. **No legacy path.** No OSC 7770, TCP, `TERMPAPER_USE_TCP` or `TERMPAPER_INPUT_PORT` code remains in Rust, TypeScript, the clients, the tests or the fixtures.
2. **Conformance.** Every RFC rule outside section 9 holds in Termpaper. RFC appendix B lists only canvas address mode, and the canvas parts of the content policy, as differences. The Unix process-group check is written but unverified until the Linux/macOS port.
3. **Clients.** The Python and C clients implement the RFC's program side: scope key, handshake, `k` on every message, heartbeat with hash list, replay and rebuild, raw input, metadata and subscriptions.
4. **Examples.** All existing examples run on the new protocol, and two new ones, `sysmon.py` and `resume.py`, demonstrate subscriptions and rebuilds.
5. **Tests.**
   - `npm test`, `pytest` and the C test all pass, with zero failures. The 4 that fail on `main` today are rewritten or replaced.
   - All three test suites run the shared conformance vectors.
   - Each example, the consent flow, the content removal cases and Ctrl+Z / `fg` in WSL are checked live in a release build.

### Out of scope

- **Canvas address mode** (`cv`, `td`, `d`, `dr`, `cx`, `tx`, `bl`, `x;v`): sub-project B. A parses and validates these commands only as far as multipart routing needs; their handlers are B's.
- **New client languages** (C++, Rust, NodeJS), which are queued in the project's task list.
- **Restoring content across a restart.** RFC section 10 allows terminals to skip it.

---

## 1. Modules and data flow

```
PTY ──bytes──▶ Rust reader (src-tauri/src/pty.rs)
                 · strips ConPTY echo of SOH frames            (echo_strip.rs, kept)
                 · [unix] samples tcgetpgrp on each read → sends {"foreground": pgid}
                 └──▶ the pane's output channel (raw bytes; small JSON messages)
                                     │
                                     ▼
  src/protocol/stream.ts        OscParser (kept, 1338 only): splits text from messages in stream order
       │ text ──▶ xterm.write                 │ message bodies ──▶ wire.parse
                                                              ▼
  src/protocol/wire.ts          RFC 3 grammar: command, keys, flags, numbers, payload; encoder for
                                input-direction messages (SOH … BEL)
  src/protocol/multipart.ts     assembly by command + k + routing keys; fixed limits; 10 s timeout
  src/protocol/fnv.ts           FNV-1a 64 on two 32-bit halves; chaining; 16-hex formatting
  src/protocol/scopes.ts        keys, short ids, output-only vs handshake, chained hash, lapse
                                deadlines, consent state, a foreground change → lapse
  src/protocol/metadata.ts      mq/mr, ms subscriptions (coalesced per frame), cell metrics
  src/protocol/pane-protocol.ts one per pane: owns the above, dispatches commands to handlers,
                                and is the only writer of input-direction messages (the stdin gate)
       ├──▶ src/protocol/handlers/line-feed.ts   c, x;i, e;i: content items, ids, lifetimes
       │        └── src/segment-manager.ts       placement and removal of frames (fixed, below)
       └──▶ src/protocol/handlers/canvas.ts      sub-project B (not in A)
  src/protocol/page-runtime.ts  the iframe runtime (renamed from termpaper-runtime.ts)
  src/consent-prompt.ts         the per-pane consent bar
```

### 1.1 Rules for the module

- **No DOM below the handlers.** Everything in `src/protocol/` except `handlers/` and `page-runtime.ts` is plain TypeScript with no DOM or xterm.js imports, so vitest tests it directly.
- **Injected clock.** Time comes from an injected clock (`now()`, `setTimer`, `clearTimer`), so lapse, timeout and coalescing tests need no real waiting. Each pane runs one timer, set to the nearest deadline.
- **One entry point per pane.** Each pane's leaf in `split-view.ts` holds one `PaneProtocol`, and calls `feed(bytes)`, `resized(rows, cols, metrics)`, `processExited()` and `dispose()` on it. All 1338 code now in `split-view.ts` (about lines 330–420 and 440–510) moves out.

### 1.2 Removed

| Where | What |
|---|---|
| Rust (`pty.rs`, `lib.rs`) | The TCP input server; `TERMPAPER_USE_TCP` and `TERMPAPER_INPUT_PORT`; `send_to_input_channel`; `mark_opted_in` and the session's `opted_in` field |
| TypeScript | `iframe-host.ts`; `iframe-manager.ts` (replaced by `handlers/line-feed.ts`); the 7770 code in `osc-protocol.ts`, `osc-parser.ts`, `split-view.ts`, `tab-manager.ts` and `main.ts`; `chunk-assembler.ts` (replaced by `multipart.ts`); `osc-protocol.ts` itself (replaced by `wire.ts`) |
| Tests | Every 7770 and TCP test; the `iframe-manager` and `iframe-host` tests (replaced) |
| Fixtures | `chunked-messages.json`, `edge-cases.json`, `osc-encode-decode.json` (7770); replaced by `fixtures/1338/` |
| Clients | The 7770 and TCP paths, `set_content`, and the single-content model |

---

## 2. Scopes, heartbeat, lapse and consent

### 2.1 The scope registry (`scopes.ts`, one per pane)

```ts
interface Scope {
  key: string;                 // the 6-character key from sc
  short?: string;              // handshake scopes only
  handshake: boolean;
  hash: Fnv64;                 // handshake scopes only
  deadline?: number;           // handshake scopes: lapse time, from the clock
  foreground?: number;         // unix: the foreground pgid when it opened
  items: Map<string, Item>;    // owned items, keyed "i:<n>" (line feed) or "v:<n>" (canvas, B)
}
```

Scopes are looked up by key, or by short id once one has been issued. Lapsed short ids are kept in a set, so later messages naming them are ignored and `hb` gets a lapsed reply.

### 2.2 Opening: `sc;k=<key>[;h]`

1. **Key check.** The key MUST be exactly 6 Base62 characters, or the message is ignored as malformed.
2. **Reopening.** If the key, or the short id issued for it, names an open scope, that scope is ended first (2.6).
3. **Output-only (no `h`).** No reply is sent. Its display messages count only while the pane's consent is `y`.
4. **Handshake (with `h`).** The reply depends on the pane's consent:

| Pane consent | Reply | Result |
|---|---|---|
| `y` | `sr;k=<key>;s=<short>;cs=y` | Open |
| `p` | `sr;k=<key>;s=<short>;cs=p` | Open; display messages ignored until consent becomes `y` |
| `n` | `sr;k=<key>;cs=n` | Refused (no `s`) |

**Short ids** come from a per-pane counter written in Base62, starting at `1`. They are never reused. The counter allows 916,132,832 ids; when it runs out, `sc;…;h` is refused.

### 2.3 The chained hash (`fnv.ts`)

- **Arithmetic.** FNV-1a 64 (offset basis `0xcbf29ce484222325`, prime `0x100000001b3`), computed with two 32-bit halves and `Math.imul`, not BigInt.
- **What is hashed.** Every well-framed output message whose `k` names the scope, except `hb`. That includes messages the scope then ignores (display messages while consent is `p`, unknown item ids), because the program hashes everything it sent. The opening `sc` is hashed first, from the offset basis.
- **Which bytes.** A message's body, from its command letter up to but not including its terminator. Bodies are ASCII (keys are printable ASCII, payloads Base64), so each character is one byte.
- **Reporting.** `f` is the hash as 16 lowercase hexadecimal digits.

### 2.4 Heartbeat: `hb;k=<short>`

| Scope | Reply | Effect |
|---|---|---|
| Live | `hr;k;y;f=<16 hex>;cs=<state>` | The deadline moves to now + 6 s |
| Lapsed, or never issued | `hr;k` | None |

Both are replies to the message just received, so the stdin gate allows them (2.7).

### 2.5 Lapse

A handshake scope lapses when either:
- **its deadline passes,** 6 s after it opened or after its last `hb`;
- **or, on Unix,** a `{"foreground": pgid}` channel message arrives and the scope's recorded `foreground` is a different group.

For the Unix check, Rust samples `tcgetpgrp` on the PTY master each time it reads output and emits the event on change. The frontend keeps the pane's current group, and a scope records that group when it opens. All of this is compiled only on Unix: Windows has no equivalent through ConPTY.

A lapsed scope ends silently (2.6), and its short id joins the lapsed set.

### 2.6 Ending

`sc;…;x`, a lapse, a reopen and the pane's process exiting all end a scope the same way:
- **line feed content:** with `lt=con` it is removed; with `lt=inf` it stays as a page with no channel;
- **canvases:** freeze (sub-project B);
- **subscriptions:** dropped.

Nothing is written to stdin.

### 2.7 The stdin gate

`PaneProtocol.send(message, route)` is the only path to `write_to_pty` for protocol messages:
- `route` is `{ reply: true }` while the message that caused the reply is being handled;
- otherwise it is `{ scope }`.

A scoped message is written only if its scope is a live handshake scope. That is RFC 2.5, enforced in one place.

### 2.8 Consent

> Since changed: the boolean below became "Allow Page Content" (`allowPageContent`, `src/protocol/content-mode.ts`) with three modes: Always (the default, `y`), Ask First (`p`, the bar asks once per program run) and Ignore (`n`, a one-time notice instead of the bar). The saved `alwaysAllowContent` value is dropped.

- **The setting.** "Always allow Termpaper content" (`alwaysAllowContent`), on by default, in Settings. While it is on, every pane is `y`.
- **When it is off,** each pane starts at `p`. The first `sc` in the pane shows a bar across its top: "A program wants to show content here — Allow · Deny".
  - The choice sets the pane's state, `y` or `n`, for as long as the pane exists.
  - Live handshake scopes see it in their next `hr`, and clients rebuild when it becomes `y`.
  - The bar closes when either button is pressed.
- **Turning the setting on later** makes every pane `y`. Turning it off sends panes whose `y` came only from the setting back to `p`: the next `sc` there shows the bar again, and live scopes see `cs=p` in their next `hr`. Panes where the user pressed Allow stay `y`, panes at `p` or `n` keep their state, content already shown stays until it ends, and new panes start at `p`.

---

## 3. Line feed mode, channels and metadata

### 3.1 Content (`handlers/line-feed.ts`)

**Accepting `c`.** `c;k;i;h[;lt][;z][;p]` is handled once complete. It is ignored unless:
- `k` names an open scope: the key of an output-only scope, or the short id of a handshake scope;
- the pane's consent is `y`;
- `h` is 1–65535.

**Ids.** Content items are keyed by `i` within their scope. A `c` with an existing `i` removes the old frame, whose rows stay in the buffer, and places the new one at the cursor.

**Placement** (`segment-manager.ts`):
- **Anchor.** The anchor is the cursor's buffer line, `buffer.active.baseY + cursorY`. This replaces `viewportY + cursorY` at `segment-manager.ts:68` and `:111`, which is wrong while the view is scrolled back. The "next line when not in column 1" adjustment at `:99` is removed, because column 1 is the program's job.
- **Timing.** As now, placement waits for the queued line feeds to be written (`terminal.write('', cb)`), registers a marker, and overlays the frame.

**Removal.** Each case removes the frame, leaves its rows, and sends `e;k;i` when the scope is a live handshake scope:

| Event | Hook |
|---|---|
| Rows erased (ED, screen cleared) | The existing `CSI J` handler |
| Anchor line leaves the scrollback | The marker's `onDispose`. Today the frame is only hidden, and its page keeps running |
| The user presses × | The close button. It used to write Ctrl+C (0x03) to the PTY |
| The program's `e`, or its scope ending | Removed when `lt=con`. With `lt=inf`, it stays as a page with no channel |

**Screen buffers.** Each item records the buffer it was placed on, via xterm's `buffer.onBufferChange`:
- items are hidden while the other buffer is shown;
- items on the alternate buffer are removed when the program leaves it.

**Tab moves between windows** keep carrying frames, as `exportState` and `restoreState` do now. They arrive without a scope, as pages with no channel (RFC section 10).

### 3.2 Channels

- **`x;k;i:<json>` from the program** is decoded and posted to item `i`'s frame as `{name, data}`. An unknown item, or invalid JSON, is ignored. `x;k;v` is handed to the canvas handler (B); in A it is ignored.
- **`termpaper.send(name, data)` from a page** becomes `x;k;i:<json>` through the stdin gate, so it is dropped unless the scope is live. Names beginning with `_` stay internal: `_focus_release`, `_nav_key` and `_capture`.
- **Termpaper's own events,** `loaded` and `drop`, are unchanged. They are documented in RFC appendix B.3.
- **`e;k;i` from the program** ends the item's channel, and the item follows its `lt` (3.1).

### 3.3 Metadata (`metadata.ts`)

- **`mq`** needs no scope and is answered in order. It covers `wh`, `ww`, `r`, `c`, `cw`, `ch`, `dpr` and `cs`. Unsupported keys are omitted. Decimal values are written with up to 3 places.
- **Cell metrics** come from a single `cellMetrics(terminal)` function. It is the only place that reads xterm's private `_core._renderService.dimensions`, which `segment-manager.ts:341` and `selection-cursor.ts:258, 350` currently read directly; both move to it.
- **`ms;k;h;flags`** keeps subscriptions per scope and handle. Sending a handle with no flags cancels it. Subscriptions belong to handshake scopes only.
  - **Replies.** A subscription sends an `mr` with `k` at once, then again when a requested value changes, coalesced to one reply per animation frame.
  - **Triggers.** xterm's `onResize`; font size and zoom changes (Settings and Ctrl+wheel, which already call into the pane); and device pixel ratio changes, through `matchMedia('(resolution: …dppx)')`.
- **PTY pixel size.** `resize_pty` gains `pixel_width` and `pixel_height`, computed as columns × `cw` × `dpr` and rows × `ch` × `dpr`, rounded. ConPTY ignores them; Unix PTYs report them through `TIOCGWINSZ`.

### 3.4 Multipart (`multipart.ts`)

- **Routing keys.** Parts are matched by command, `k` and routing keys:

| Command | Routing keys |
|---|---|
| `c` | `i` |
| `cv` | `v` |
| `x` | `i` or `v` |
| `bl` | `v`, `n` |

- **Keys.** The first part's keys apply to the assembled message, and later parts' other keys are ignored.
- **Timeout.** An incomplete message is discarded 10 s after its last part, except blobs, which have no timeout while their scope lives.
- **Limits.** Fixed: 64 KiB per part, 10 MiB assembled, 256 MiB per blob. A message past a limit is discarded.

---

## 4. Clients, conformance vectors, examples and docs

### 4.1 Python client (`clients/python/src/termpaper/`)

```python
tp = Termpaper(interactive=True)       # True: handshake scope; False: output-only
@tp.on_rebuild                         # after opening, and after every rebuild
def draw(): ...                        # redraw text and draw runs from current state
tp.content(0, html, rows=10, lifetime="con")   # sends c;k;i;h…, prints the line feeds, caches it
tp.send(0, "update", data)             # x;k;i
@tp.on("click", item=0)                # x from item 0's page
def clicked(data): ...
tp.metadata("cw", "ch", "dpr")         # mq; returns a dict, 2 s timeout
tp.subscribe(on_change, "r", "c")      # ms
tp.close()                             # sc;k;x; also registered with atexit
tp.run()                               # blocking event loop
```

- **Modules.**
  - `key.py`: the scope key (RFC 6.1). Linux reads `/proc/sys/kernel/pid_max`, macOS uses 17 bits, and Windows uses PID ÷ 4 in 22 bits. The random bits come from `secrets`.
  - `fnv.py`: the chained hash.
  - `wire.py`: encoding, decoding and multipart. It replaces `protocol.py` and `transport.py`.
  - `client.py`: the public API above. The scope, heartbeat and transport parts later moved into the mixins `_scope.py` (handshake, hash list, consent, metadata), `_heartbeat.py` (`hb`/`hr`, rebuild, the service thread) and `_transport.py` (framed writes, the reader thread, exit signals).
  - `stdin_reader.py`: kept, with its SOH scanning.
- **The heartbeat thread** sends `hb` every 2.5 s. After each message the program sends, it appends the new hash to the list. On each `hr`:
  - **lapsed** (no `y`): rebuild;
  - **`f` found:** remove it and every entry before it;
  - **`f` not found:** rebuild;
  - **`cs` turned to `y`:** rebuild.
- **Replay cache.** It holds the latest definition for each id, in the order first sent. A later definition replaces an earlier one in place, so the cache never grows without bound.
- **Rebuild.**
  1. Generate a new key (new random bits; RFC 6.1), send `sc;k=<new key>;h`, and wait for the new `sr`. A new key is used every time, so a rebuild caused by a key collision cannot wipe the other program's scope again. Before reopening, the client ends its old scope with `sc;k=<old short id>;x`, so no duplicate content is left behind. Short ids are never shared, so this cannot touch another program; for a lapsed scope it is ignored.
  2. Replay the cache with the new short id.
  3. Call `on_rebuild`.

  Rebuilds are serialized: a rebuild requested during a rebuild runs once more afterwards.
- **Input.** A handshake scope puts stdin in raw mode (RFC 2.4). The `SIGTSTP` close-and-resend handler is removed. A `SIGCONT` handler restores raw mode and sends `hb` at once, so a scope that lapsed while suspended triggers a rebuild immediately.
- **Output-only** clients never read stdin and never wait for replies. `metadata()` is still available, since `mq` needs no scope.

### 4.2 C client (`clients/c/termpaper.h`)

The same model, in a single header, with no threads:

```c
termpaper_t *termpaper_open(int interactive);
void termpaper_on_rebuild(termpaper_t *tp, termpaper_rebuild_cb cb, void *ctx);
int  termpaper_content(termpaper_t *tp, unsigned i, const char *html, int rows, const char *lifetime);
void termpaper_send(termpaper_t *tp, unsigned i, const char *name, const char *json);
void termpaper_on(termpaper_t *tp, unsigned i, const char *name, termpaper_event_cb cb, void *ctx);
int  termpaper_metadata(termpaper_t *tp, const char *keys, termpaper_metadata_t *out, double timeout_sec);
int  termpaper_subscribe(termpaper_t *tp, const char *keys, termpaper_metadata_cb cb, void *ctx);
int  termpaper_poll(termpaper_t *tp);      /* non-blocking: read stdin, heartbeat when due, dispatch */
void termpaper_run(termpaper_t *tp);       /* poll in a loop */
void termpaper_close(termpaper_t *tp);
```

FNV-1a, Base62 and key generation are about 60 lines together. The replay cache copies each definition's bytes.

### 4.3 Conformance vectors (`fixtures/1338/`)

| File | Contents |
|---|---|
| `wire.json` | Encoding and decoding of every command, plus each malformed case: bad numbers, missing `k`, bad keys, both `i` and `v` |
| `multipart.json` | Part sequences, interleaving by routing keys, timeouts (as clock steps), limits |
| `fnv.json` | Message lists with the expected chained hash after each |
| `keys.json` | PID, PID bits and random bits, mapped to the expected 6-character key |
| `scopes.json` | Exchanges for `sc`, `sr`, `hb` and `hr` under each consent state, including lapse by clock step |

vitest, pytest and `clients/c/tests/test_protocol.c` all run every file. `fixtures/README.md` describes the format.

### 4.4 Examples

> Since replaced: the examples are now twelve curated programs, each in Python and C (viewer, rogue, player, banner, echo, drop, resume, sysmon, cube, calc, lantern, edit); see [examples/README.md](../../examples/README.md). `pacman.py`, `echo_test.py`, `drop_demo.py`, `imgdrop.py` and `imgview.py` are gone.

| Example | Scope | Change |
|---|---|---|
| `calc.py`, `cube.py`, `drop_demo.py`, `echo_test.py`, `edit.py`, `imgdrop.py`, `pacman.py` | Handshake | Move to the new client API; drawing moves into `on_rebuild` where it is not already state-driven |
| `imgview.py` | Output-only | Shows an image; no reply needed |
| `hello-world.tans` | Output-only | Regenerated as `sc;k=…` followed by `c;k;i;h`, then the rows |
| **`sysmon.py`** (new) | Handshake | CPU and memory sparklines in line feed content. It follows pane resizes through `ms` and redraws from state on rebuild |
| **`resume.py`** (new) | Handshake | Shows its short id, the reported hash and its hash list live. Ctrl+Z, wait, then `fg` (in WSL) shows the lapse and the rebuild from its counter state |

### 4.5 Docs

- **README.** Rewrite the protocol section, which describes 7770, as a short overview that points to the RFC.
- **`docs/termpaper-usage.md`.** Correct the content section, which calls it the "iTerm2/Kitty inline protocol", and document the consent setting.
- **RFC appendix B.** Remove each difference A resolves, and record the Unix process-group check as unverified.

---

## 5. Testing

| Level | Covers |
|---|---|
| vitest, pure | `wire`, `multipart`, `fnv`, `scopes` (fake clock: lapse, reopen, short ids never reused, consent states), `metadata` (coalescing, the PTY pixel size), the stdin gate, and the conformance vectors |
| vitest, jsdom | `line-feed` against a stub terminal and segment manager: anchor while scrolled back, replace by `i`, removal by ED, scrollback trim, ×, `e` and scope end, buffer switches; and the consent bar |
| pytest | Key generation, the hash list and pruning, replay order and replacement, rebuild serialization, heartbeat and lapse with a fake clock, the vectors |
| C | `test_protocol.c` against the vectors; `clients/c/examples/hello.c` built with `build.bat` |
| Live, release build | Every example in cmd and in WSL; Ctrl+Z / `fg` with `resume.py`; consent with the setting off (Allow, Deny, a rebuild after Allow); content removal by `clear`, by scrolling out of the scrollback, by `vim` (alternate screen) and by ×; `ms` updates while resizing and zooming |

The 4 tests that fail on `main` today (`iframe-manager` ×3, `segment-manager` ×1) belong to replaced files. They are rewritten against the new modules, and the suite must end with zero failures.

---

## 6. Risks

| Risk | Mitigation |
|---|---|
| `edit.py` (about 2,600 lines) is tightly coupled to the single-content API | Port it last, behind a thin adapter if needed; its behavior is checked live |
| The heartbeat thread in Python races with the program's own writes to stdout | One lock around every protocol write and its hash update, so the order of hashes equals the order of bytes |
| A frame's page loads after its scope has lapsed | The stdin gate drops its `loaded` event; nothing is written for a dead scope |
| xterm's private renderer dimensions change in an update | Isolated in `cellMetrics()`, with a unit test against the pinned version |
| The Unix process-group code cannot be run here | Compiled only under `#[cfg(unix)]`, reviewed, and listed in RFC appendix B as unverified |
