# Client libraries and the page runtime

How a program uses the Python client (`clients/python`) and what a page can call. The C client (`clients/c/termpaper.h`, a single header) has the same calls under `termpaper_*` names; its header documents each. The wire protocol is [spec/termpaper-rfc.md](https://github.com/hanoixan/termpaper-rfc/blob/main/termpaper-rfc.md), and how Termpaper and both clients implement it is [protocol-implementation.md](protocol-implementation.md).

## Python client API

Install it with `pip install -e clients/python` (Python 3.10 or later, no dependencies).

```python
from termpaper import Termpaper

tp = Termpaper()
tp.content(0, "<button onclick=\"termpaper.send('hi')\">Hi</button>", rows=3)

@tp.on("hi")
def hi(data):
    print("the page said hi")

tp.run()
```

| Member | Does |
|---|---|
| `Termpaper(interactive=True)` | Opens a scope. `interactive=False` opens an output-only scope: no handshake, no replies, no heartbeat. `on_error=fn` asks the terminal for error replies (RFC 6.8) and calls `fn` with each, a dict of `c`, `e` and `i` or `v` (C: `termpaper_on_error`) |
| `available` | True once the terminal has answered the handshake (always true for output-only) |
| `consent` | The pane's consent as last reported: `'y'` (allowed), `'p'` (the user hasn't chosen; content is held back) or `'n'` (denied). Read-only |
| `wait_for_consent(timeout=None)` | Blocks while consent is `'p'`. Returns `'y'` once the scope has been reopened under it (replayed, `on_rebuild` functions run), `'n'` if denied, or the current value after `timeout` seconds. If the scope could not be reopened (the terminal stopped answering), `available` turns False and it returns `'p'` |
| `content(i, html, rows=10, lifetime="f", *, focus="first", accepts=Input.ALL, input_filter=None, signal_keys=True)` | Shows content item `i` at the cursor and prints `rows` line feeds. When it ends (the program exits or is suspended, or `i` is shown again), `lifetime="f"` freezes it to a still and `"r"` removes it. `focus`, `accepts`, `input_filter` and `signal_keys`: its input (below) |
| `input_filter(fn)` | The input filter for pages made from now on that name none (usable as a decorator). A page with a filter sends every event offered to it here first (RFC 7.4): `fn(ev)` runs on the reader thread and returns `Route.PAGE` (the default), `Route.CONSOLE` (a key typed to `on_input`, the wheel scrolls the pane) or `Route.DROP` |
| `Input` | The kinds a page accepts: `Input.KEY`, `MOVE`, `BUTTON`, `WHEEL`, combined with `\|`; `Input.ALL` (the default) and `Input.NONE` |
| `InputEvent` | An event a filter gets: `kind` (`key`, `move`, `button`, `wheel`), `type`, `key`, `code`, `typed`, `x`, `y`, `button`, `buttons`, `texture`, `dx`, `dy`, `mode` and the modifiers. In the filter, `ev.on_claimed(cb)` hears the page's answer on the reader thread, and `ev.take()` keeps it for `ev.claimed(timeout)` (from another thread) or `await asyncio.wrap_future(ev.future)`; a taken key is typed only by `ev.as_typed()`. An event not taken is the library's: a key the page leaves, or routed to the console, reaches `on_input` as typed, in order |
| `send(i, name, data=None)` | Sends an event to item `i`'s page |
| `on(name, callback=None, *, item=None)` | Listens for events from pages (usable as a decorator). `closed` fires when the terminal ends an item |
| `on_rebuild(fn)` | Registers a drawing function, called now and after every rebuild. Content, canvases and textures are replayed by the client; don't call `content()` from it. Draw runs (`pen`, `glyphs`, `draw_rect`) are not replayed: a program binds its cells again from here, in the same place |
| `resuming` | True while `on_rebuild` functions run after Ctrl+Z and `fg`: the old pages are gone, so draw at the cursor |
| `metadata(*flags)` | Asks for sizes and consent (`wh`, `ww`, `r`, `c`, `cw`, `ch`, `dpr`, `cs`); None if the terminal doesn't answer. The reply also gives the protocol's version `v` and its features `f`, a list (RFC 5.3) |
| `subscribe(callback, *flags)` / `unsubscribe(handle)` | The same values now and whenever they change |
| `canvas(v, html, w=None, h=None, lifetime="f", *, focus="first", accepts=Input.ALL, input_filter=None, signal_keys=True)` | Defines canvas `v`: a hidden page drawing into a `w` by `h` pixel canvas; when it ends, `"f"` freezes it to its last frame and `"r"` removes it, erasing its cells. Its input, over its interactive cells, as `content`'s |
| `texture(t, v=None, *, x, y, w, h, rows, cols, ...)` | Defines or updates texture `t`, cut from canvas `v`; keys left out keep their values |
| `release_canvas(v)` / `release_texture(t)` | Frees a canvas or texture id |
| `pen(t, offset=None)` / `glyphs(t, first, count=None)` / `pen_end()` / `drawing(t, offset=None)` | Starts a draw run so printed characters show pieces of texture `t` (`glyphs`: code point `first + k` draws texture `t + k`); `pen_end` ends it, and `with tp.drawing(t):` does both |
| `draw_rect(t, offset=None)` | Prints the texture's rows by columns of spaces at the cursor, bound to texture `t` |
| `blob(v, name, source, mime=None)` | Sends a file (path) or bytes to canvas `v`'s page under `name`. A file is hashed when first sent (and again if it changed), and its data sent only when the terminal lacks it; rebuilds send references. `name` is 1-64 of `0-9 A-Z a-z . _ -` (else `ValueError`). `on('blob-error', cb, canvas=True)` hears a blob given up |
| `send(..., canvas=True)` / `on(..., canvas=True)` | Talks to a canvas page instead of a content item |
| `on_input(fn)` | Calls `fn` with each character the terminal sends outside Termpaper messages (keys, or mouse reports the program turned on); `None` stops. While set, stdin is read in raw mode even without a scope, so a plain text fallback still gets keys; without a scope, `None` gives the terminal back, so `input()` works again. It runs on the reader thread: keep it quick and non-blocking |
| `on_foreign(fn)` | Calls `fn` with the body of each Termpaper message from the terminal that is not for this client: another scope's replies and page events, or a reply to a query it did not make. A program running others in a terminal of its own (as `examples/glamify.py` does) hands them on, framed again as `SOH 1533; <body> BEL`, so the programs it runs talk to the terminal too. Without it they are dropped. It runs on the reader thread |
| `terminal_modes(on, off)` | Turns terminal modes on (for example mouse reporting, `"\x1b[?1000h\x1b[?1006h"`) for as long as the program runs: writes `on` now and `off` at `close()`. On POSIX it also writes `off` when the job is stopped (Ctrl+Z) and `on` again when it resumes, so the shell never gets the modes. (Ctrl+Z also ends the scope, for every program on POSIX; `fg` reopens it and rebuilds.) Call it from the main thread |
| `run()` / `stop()` | Block until `stop()` or Ctrl+C |
| `close()` | Ends the scope and restores the terminal (also run at exit; on POSIX, SIGTERM, SIGHUP and SIGQUIT give the terminal back too, then run the program's own handler or end it) |
| `status()` | The scope key, short id, and hash-check progress, for diagnostics |
| `Termpaper.decode_drop(data)` | The name and bytes of a dropped file |

**Ctrl+C, Ctrl+Z and Ctrl+\\ (RFC 7.4).** A first-focus page that accepts keys is offered them like any key, unless its program leaves them to the system (`sk=0`): then they are typed, and the tty or console makes them signals as in any terminal. While such a page is up, its client turns the system's handling of them off (POSIX: the tty's ISIG; Windows: the console's processed input) and raises one that no page keeps itself, so it still interrupts, stops or quits the program; the modes come back when no such page is left, at close and at exit. In Python this is the default (`signal_keys=True`): its reader thread reads keys all the time, so Ctrl+C still interrupts a busy program. In C (`clients/c/termpaper.h`) it is off by default and asked for with `.signal_keys = 1` in a page's options: the C client has no thread and reads keys only in `termpaper_poll` (`termpaper_run`), so a program that computes, blocks or sleeps would not see Ctrl+C until it next polls. By default a C program's Ctrl+C is its tty's, as in any terminal, and is never offered to its pages.

## Page runtime

Every page gets a `termpaper` global:

```javascript
// Send an event to the program
termpaper.send("result", { answer: 42 });

// Receive events from the program
termpaper.on("update", function(data) {
    document.body.textContent = data.value;
});
termpaper.off("update", handler);

// Input (RFC 7.4). A page has first focus by default: with no click, it is offered the keys typed while it is the
// pane's key page, and the pointer and wheel over it. A handler returns true to claim the event; anything
// else leaves it to the terminal (a key is typed to the program, the wheel scrolls). Each returns a remover.
termpaper.onKey(function(k) {          // { key, code, alt, ctrl, shift, meta, repeat }
    if (k.key !== "ArrowUp") return false;
    moveUp();
    return true;
});
termpaper.onPointer(function(p) {      // { type: "down"|"up"|"move"|..., x, y, button, buttons, ... }
    return !!document.elementFromPoint(p.x, p.y).closest("button");   // claimed: its onclick still runs
});
termpaper.onWheel(function(w) { return false; });   // { x, y, dx, dy, mode, ... }
termpaper.focusMode;                   // "first" or "modal", as the program made the page
termpaper.accepts;                     // { key, move, button, wheel }

// Modal focus (a page made with focus="modal", or one with no pointer handler, once clicked): Escape gives the
// keyboard back unless the page keeps it (trapEscape is the old name)
termpaper.releaseOnEscape(false);
```

Canvas pages also get `termpaper.canvas` (a Promise of the page's `OffscreenCanvas`), `termpaper.invalidate()`, `termpaper.blob(name)` and `termpaper.on('blob', …)` for blobs, and `termpaper.drawHTML(html, options)`. Input on interactive cells arrives as `PointerEvent`s and `WheelEvent`s on `window`, at canvas pixels. Pages are silent until you allow them: a page refused sound shows a 🔊 icon, and clicking it lets that page play. A muted window (new windows start muted by default) shows no icons; unmute it (**Mute Window Audio** in the pane menu) to see and click them. See RFC 7.5 and [protocol-implementation.md](protocol-implementation.md).

When line feed content ends, its page is replaced by a still, rendered by the page itself or captured from the screen (Settings → Frozen Content Capture). See [protocol-implementation.md](protocol-implementation.md); the page runtime itself is RFC 7.5.

Termpaper itself sends the program its own events, named with `@` (RFC 7.2.1): `@loaded` when the page has loaded, `@placed` when its rectangle or the screen changes, `@drop` with `{name, size, type, data}` when a file is dropped on it, and `@frame-error` when a canvas page cannot send a frame.
