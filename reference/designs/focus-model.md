# Focus model: first focus, input kinds, claimed events

Design note, 2026-11-17. Branch `focus-nov17`, cut from and merging into `rfc-consolidation`. Signed off by the owner on 2026-11-17, with every open choice as recommended (section 10).

Status: implemented; the RFC now carries it as "Input to pages" (7.4). The tables below are the plan as written. bashtp (section 9) lives outside this repository.

Sources: the owner's request ("New focus model", in the project's private task list), the owner's sketch (`tmp/new-focus-design.md`), the owner's answers of 2026-11-17, and today's code (`src/protocol/page-runtime.ts`, `src/segment-manager.ts`, `src/canvas/input.ts`, `src/canvas/host.ts`).

## Summary

| | Today | New |
|---|---|---|
| Who chooses | Nobody: one behavior for every page | The program, in the message that makes the page (`c`, `cv`), before the page's script runs |
| Focus modes | Modal only | **First focus** (the default) or **modal** |
| First focus | n/a | Keys, pointer moves, pointer buttons and the wheel over the page go to the page first, with no click. The page claims an event or leaves it. What it leaves goes where it would have gone without the page |
| Modal focus | Click gives the page the keyboard; Escape gives it back | The same |
| Input kinds | All | The program lists what the page accepts: key, pointer move, pointer button, wheel. Default: all |
| The program's part | Hears nothing | Can set an **input filter**: every offered event comes to the program first, it routes it (page, console or drop), and it hears the page's answer |
| Old pages | | Unchanged. A page offers itself only for kinds it has a handler for, so a page that knows nothing of this behaves as it does today |

The three rules that make it work:
1. **The terminal always gets the input first.** The keyboard stays in the terminal under first focus. Pointer input stays under the shield (line feed content) or the input router (canvas cells), as today. The terminal then offers each event to the page.
2. **A page is offered only what it has a handler for.** `termpaper.onKey`, `onPointer` and `onWheel`. No key handler: keys go straight to the program, with no delay, exactly as today.
3. **A handler answers at once.** `true` claims the event; `false` (or nothing) leaves it.

---

## 1. What the program declares

Three new keys on `c` (line feed content) and `cv` (canvas page):

| Key | Value | Default | Meaning |
|---|---|---|---|
| `fo` | `f` or `m` | `f` | Focus mode: `f` first focus, `m` modal. Any other value is `f` |
| `ac` | letters from `k m b w`, in any order | `kmbw` | Input kinds the page accepts: `k` key, `m` pointer move (with enter and leave), `b` pointer button (press, release, cancel), `w` wheel. Unknown letters are ignored, so `ac=0` accepts nothing (an empty value is malformed, RFC 3.1) |
| `rf` | flag | not set | Route first: offered events go to the program, which routes each one (section 3.2). The client libraries set it when the program sets an input filter |

`ac` and `rf` apply to first focus only. A modal page behaves as today whatever they say.

Examples:

```
E]1533;c;k=3;i=0;cb=9:<html>\a                       first focus, all kinds (a page made by an old program too)
E]1533;c;k=3;i=1;cb=5;fo=m:<html>\a                   modal, as today: an editor with real text inputs
E]1533;cv;k=3;v=2;w=800;h=200;ac=mb:<html>\a         first focus, pointer moves and buttons only: no keys, no wheel
E]1533;c;k=3;i=4;cb=7;ac=k;rf:<html>\a                first focus, keys only, routed through the program's filter
```

- Each `c` or `cv` states them, as it does `l`: a `cv` that replaces a page may change them.
- **Output-only scopes get modal focus**, whatever `fo` says (open choice 2). They have no program to route through, and a page from a `cat`'d file should not see what the user types next.

**What the page accepts in the end** is what `ac` allows *and* what the page has a handler for. The program gates; the page opts in.

## 2. Which page an event is offered to

### 2.1 Pointer and wheel

"Over the page" means what it means today:
- **Line feed content:** the pointer is over the content's rectangle (RFC 8.2), maximized or not, under the text or over it, where its page is: not a gap that `a=fit` leaves.
- **Canvas page:** the pointer is over an interactive cell (a texture with `in`), mapped to a canvas pixel by RFC 9.11's geometry. A gap left by `fit` is not over the page.
- **A press the page claims captures the pointer**, as 9.11 says today: moves and the release go to the same page until the release, even off its cells. A press the page leaves captures nothing.

Never offered, always the terminal's:
- anything with **Shift** held (text selection; Shift+right click opens the pane's menu);
- a press that begins a selection or drag elsewhere, and moves with a button held that began elsewhere (as today).
- a right click on line feed content: it is the terminal's, as over text (a program reading the mouse gets it), and with Shift it opens the pane's menu (built so; a canvas page's cells are offered every button, as `_input` delivered them).

### 2.2 Keys: the key page

The keyboard stays in the terminal under first focus, so a key is not "over" anything. Each key is offered to the pane's **key page**:
1. a page with modal focus, if there is one (it gets the key natively, as today: not offered);
2. otherwise the first-focus page **under the pointer**, if it takes keys;
3. otherwise the **newest** first-focus page **on screen** (part of its rectangle, or a cell, visible) that takes keys.

"Takes keys" means: a handshake scope, `ac` has `k`, and the page has a key handler.

Never offered, always the terminal's:
- keys bound to a Termpaper command (Alt+arrows, Alt+F11, the tab and pane shortcuts, copy and paste);
- keys that type nothing (Shift, Ctrl or Alt alone), and key releases;
- pastes, and text from an input method (IME): they go to the program as typed, as today.

Example: a program shows one page with a key handler. The user types `ls` with the pointer anywhere in the pane. Each key goes to the page's `onKey`; the page returns `false`; the program reads `l`, `s` as typed. With the pointer over another live page that takes keys, that page is offered them instead.

### 2.3 Old pages: what "no handler" means

A page that registered no handler for a kind gets **today's behavior** for that kind, under either mode:

| Kind | Page has a handler (first focus) | Page has no handler |
|---|---|---|
| Key | Offered. `true`: the page keeps it. `false`: typed to the program | Typed to the program, with no delay, until a press gives the page the keyboard (modal), as today |
| Press | Offered. `true`: the page keeps it (and its DOM sees it, 4.3). `false`: nothing happens | Gives the page modal focus, as today: line feed content gets the press as `_click`; a canvas page gets it as a DOM event |
| Move | Offered | Line feed content: nothing (the shield). Canvas: a DOM event, as today |
| Wheel | Offered. `false`: the terminal scrolls | Line feed content: the terminal scrolls. Canvas: a DOM event, as today |

So the default "first focus for all" (the owner's option 2) changes nothing for a page until it registers a handler.

---

## 3. The wire

### 3.1 Two paths

| | **Direct** | **Routed** |
|---|---|---|
| When | The page has no `rf` (the program set no filter) | The page has `rf` |
| Who asks the page | The terminal, at once | The terminal, once the program says `page` |
| The program hears | Nothing new: unclaimed keys reach it as typed bytes on stdin | Every offered event (`ie`), and the page's answer (`ia`) |
| Unclaimed key | The terminal writes its bytes to the PTY | The client library hands its bytes to the program's input callback, as if typed |
| Extra delay for a key | One message to the page and back (under a millisecond when the page is idle) | The same, plus two trips through the PTY |

The direct path is what "no filter: everything goes to the page" means, without the trip through the program. It is also the only path an old client can use: an old client ignores unknown commands (RFC 3.1), so a key sent to it as `ie` would be lost (open choice 1).

### 3.2 The routed path, step by step

```
user presses "a" over content i=0 (made with rf)
term: SOH 1533;ie;k=3;i=0;n=41;t=k:<{"key":"a","code":"KeyA","typed":"a","alt":false,"ctrl":false,"shift":false,"meta":false,"repeat":false}>\a
      program's filter returns PAGE
app:  E]1533;ir;k=3;n=41;r=p\a
      page's onKey returns false
term: SOH 1533;ia;k=3;n=41;c=n\a
      library hands "a" to the program's input callback
```

```
user turns the wheel over canvas v=2 (made with rf)
term: SOH 1533;ie;k=3;v=2;n=42;t=w:<{"x":310,"y":44,"dx":0,"dy":120,"mode":0,"t":7,...}>\a
      filter returns CONSOLE
app:  E]1533;ir;k=3;n=42;r=c\a
      the terminal scrolls the pane by the wheel's amount; no ia follows
```

### 3.3 The messages

**`ie`: input event** (terminal to program, input direction)

```
SOH 1533;ie;k=<short id>;i=<content>|v=<canvas>;n=<seq>;t=<k|m|b|w>:<base64 JSON> BEL
```

- `n`: the event's number, 1 at the scope's opening, one more for each event, across all the scope's pages. It identifies the event in `ir` and `ia`.
- `t`: the kind.
- Payload: a JSON object (below). Never sent in parts: it is always far under 65,536 bytes.
- Sent only to a live handshake scope (RFC 2.5), for a page made with `rf`.

| Kind | JSON |
|---|---|
| `k` | `{"key", "code", "typed", "alt", "ctrl", "shift", "meta", "repeat"}`. `key` and `code` as the browser names them (`"a"`, `"ArrowUp"`; `"KeyA"`). `typed` is exactly what the terminal would have written to the PTY for this key (`"\u001b[A"` for Up, `"\u001bOA"` in application cursor mode, `"\u001b[13;5u"` for Ctrl+Enter under the kitty keyboard protocol); under win32-input-mode, which only ConPTY asks for and reads, the key's bytes without it, which is what the program reads of the key (`src/keys/`) |
| `m` | `{"type": "move"\|"enter"\|"leave", "x", "y", "buttons", "alt", "ctrl", "shift", "meta", "pointerType", "t"}` |
| `b` | `{"type": "down"\|"up"\|"cancel", "x", "y", "button", "buttons", modifiers, "pointerType", "t"}` |
| `w` | `{"x", "y", "dx", "dy", "mode", modifiers, "t"}`. `mode` 0 pixels, 1 lines, 2 pages, as the browser's `deltaMode` |

**Coordinates.** `x` and `y` are numbers, fractions allowed:
- line feed content: CSS pixels from the frame's top-left corner (what the page's own `clientX`, `clientY` would be);
- canvas page: canvas pixels, mapped through the texture as RFC 9.11 says; a captured pointer is clamped to the canvas.

`t` is the canvas texture under the pointer (canvas pages only; `null` for a captured pointer off the texture). A program's filter can route by texture without asking the page.

**`ir`: input route** (program to terminal, output direction)

```
E]1533;ir;k=<short id>;n=<seq>[-<seq>];r=<p|c|d> ST
```

- `r=p` page: offer it to the page, then answer with `ia`.
- `r=c` console: the terminal does what it would without the page (the wheel scrolls; a press does nothing). A key is the program's already: it has its bytes in `ie`, and the library types it.
- `r=d` drop: nothing happens anywhere.
- `n=40-45` routes a run of events the same way.
- Hashed like any other output message under the short id (RFC 6.5).

**`ia`: input answer** (terminal to program, input direction)

```
SOH 1533;ia;k=<short id>;n=<seq>[-<seq>];c=<y|n|t> BEL
```

- `c=y` claimed; `c=n` not claimed; `c=t` no answer in time, or the page ended first. `t` counts as not claimed.
- Sent only for `r=p`.

### 3.4 Order, coalescing and timeouts

**Order.**
- The terminal offers a page its events in order, and the program sees `ie` in `n` order. Pages answer in the same order, since handlers answer at once.
- **Keys are settled in order, per pane.** The terminal writes no key, paste or IME text to the PTY while an earlier key of the pane is still waiting for its answer. The library hands typed bytes to the program in `n` order. So `l`, `s` never arrive as `s`, `l`, whichever path each took.
- Pointer events have their own order, apart from keys.

**Coalescing.** Moves and the wheel can come at 120 a second.
- At most one move per page waits at a time. Newer moves replace a move not yet sent; enter and leave are never dropped.
- Wheel turns that arrive while one waits are added together.
- Keys and buttons are never coalesced.

**Timeouts.**

| Wait | Limit | Then |
|---|---|---|
| The page's answer (both paths) | 200 ms | Not claimed (`c=t`). The page's late answer is ignored. After 3 timeouts in a row the page is offered nothing until it next answers an event or registers a handler again |
| The program's `ir` | 1 s | The terminal stops waiting: the event is not offered, and `ia;c=t` is sent so the library settles it (a key is then typed) |
| Events waiting for `ir` | 256 per scope | Further moves are dropped; further keys and buttons wait (nothing typed is lost) |

**When things end.** A page that freezes or is removed with events waiting answers them `c=t`. A scope that ends or lapses ends its waits; the library types any key still waiting, so the program's own fallback input does not lose it. Keys already sent as `ie` to a program that then exits are lost, as type-ahead a program read and never used.

---

## 4. The page runtime API

### 4.1 Handlers

```js
const stop = termpaper.onKey((k) => {
  // k: { key, code, alt, ctrl, shift, meta, repeat }
  return k.key === 'ArrowUp' || k.key === 'ArrowDown';   // claim the arrows, leave the rest
});

termpaper.onPointer((p) => {
  // p: { type: 'down'|'up'|'cancel'|'move'|'enter'|'leave', x, y, button, buttons, alt, ctrl, shift, meta, pointerType }
  return document.elementFromPoint(p.x, p.y)?.closest('button') != null;   // claim over buttons only
});

termpaper.onWheel((w) => {
  // w: { x, y, dx, dy, mode, alt, ctrl, shift, meta }
  const list = document.elementFromPoint(w.x, w.y)?.closest('.list');
  if (!list) return false;                          // leave it: the terminal scrolls
  list.scrollTop += w.dy;
  return true;
});

stop();   // each on… returns a function that removes the handler
```

- **Return values.** `true` claims. `false`, `undefined` or anything else leaves the event. A Promise counts as leaving it (handlers answer at once; the runtime logs this once to the page's console).
- **Several handlers** of a kind are all called, in the order registered; the event is claimed if any returns `true`. A handler that throws counts as `false`.
- **Registering tells the terminal.** The runtime posts `_handlers` (`{key, pointer, wheel}`) whenever a kind gains its first handler or loses its last. Until then that kind is not offered (2.3).
- **Read-only facts:** `termpaper.focusMode` (`'first'` or `'modal'`) and `termpaper.accepts` (`{key, move, button, wheel}`), from the create message, so one page can serve both modes.

### 4.2 Keys never reach the page's DOM under first focus

A key claimed under first focus reaches only `onKey`. It is not typed into an `<input>`: the keyboard is still the terminal's, and a synthetic key types nothing. A page that needs real text fields wants modal focus, or takes it on a press (open choice 4).

### 4.3 Pointer events still reach the DOM when claimed

A pointer event the page claims is then dispatched to the page's DOM, as today:
- canvas: a `PointerEvent` or `WheelEvent` on `window`, with `offsetX` and `offsetY` (today's `_input`);
- line feed content: `pointerdown`, `mousedown`, `pointerup`, `mouseup` and `click` at the element under the point (today's `_click`).

So `<button onclick=…>` keeps working: claim over buttons, and the click fires (open choice 5). An event left unclaimed is not dispatched. CSS `:hover` does not follow the pointer under first focus: the page sees synthetic events only.

### 4.4 What it replaces

| Today | New |
|---|---|
| `trapEscape(enabled)`: Escape gives the keyboard back, unless turned off | `termpaper.releaseOnEscape(enabled)`, modal focus only. `trapEscape` stays as an alias until the public release (open choice 9) |
| `_focus_release`, posted on every Escape | Posted only in modal focus, only while Escape releases. Under first focus there is nothing to release: Escape is a key like any other, offered to `onKey` |
| `_nav_key` (Alt+arrows, Alt+F11) from the focused frame | Unchanged, modal focus only. Under first focus the terminal has these keys itself |
| `_click`, the press that gave line feed content the keyboard | Unchanged for modal presses; also the DOM dispatch of a claimed press (4.3) |
| `_input`, pointer events to canvas pages | Unchanged for pages with no pointer handler; the DOM dispatch of a claimed event |

New internal messages (all `_`, never relayed, from the terminal only):
- `_offer` `{n, kind, event}`, terminal to page;
- `_answer` `{n, claimed}`, page to terminal;
- `_handlers` `{key, pointer, wheel}`, page to terminal.

---

## 5. Python client

### 5.1 API

```python
from termpaper import Termpaper, Route, Input

tp.content(i, html, *, ct=0, cb=9, cl=0, cr=end(0), lifetime="f", focus="first", accepts=Input.ALL, input_filter=None)
tp.canvas(v, html, w=None, h=None, lifetime="f", *, focus="first", accepts=Input.ALL, input_filter=None)
tp.input_filter(fn)          # the filter for pages made from now on that do not name their own; None removes it
```

- `focus`: `"first"` or `"modal"`. `accepts`: an `enum.Flag`, `Input.KEY | Input.MOVE | Input.BUTTON | Input.WHEEL`; `Input.ALL`; `Input.NONE`.
- `input_filter(ev) -> Route`: `Route.PAGE`, `Route.CONSOLE` or `Route.DROP`. Returning `None` is `PAGE`. A filter that raises is printed, and the event goes to `PAGE`.
- A page sent with a filter carries `rf`, and a rebuild sends it again with it. A filter given to `tp.input_filter` after a page was sent applies from that page's next `content`/`canvas` (open choice 11).

The event:

```python
class InputEvent:
    seq: int; item: int; canvas: bool
    kind: str            # "key" | "move" | "button" | "wheel"
    type: str            # "key", "move", "enter", "leave", "down", "up", "cancel", "wheel"
    key: str; code: str; typed: str; repeat: bool                       # keys
    x: float; y: float; button: int; buttons: int; texture: int | None  # pointer and wheel
    dx: float; dy: float; mode: int                                     # wheel
    alt: bool; ctrl: bool; shift: bool; meta: bool

    def on_claimed(self, cb: Callable[[bool], None]) -> None   # async form
    def take(self) -> "InputEvent"                              # the program will wait for the answer itself
    def claimed(self, timeout: float | None = None) -> bool | None   # wait form
    future: concurrent.futures.Future[bool]                     # for asyncio: await asyncio.wrap_future(ev.future)
    def as_typed(self) -> None                                  # hand a key's bytes to on_input now
```

### 5.2 Threads, and the library's default

- **The filter runs on the reader thread**, like `on_input`'s callback: keep it quick and never block in it. The answer it would wait for is read by that same thread.
- **`ev.claimed()` called on the reader thread raises `RuntimeError`** rather than hang. Call it from any other thread.
- **`on_claimed` callbacks run on the reader thread**, in `seq` order, when the `ia` arrives (at once if it already has).
- **The default.** If, by the time the filter returns, the program has called neither `ev.on_claimed(...)` nor `ev.take()`, the library handles the answer itself: an unclaimed key's `typed` goes to the `on_input` callback, in order with every other typed key. Nothing blocks: the library acts when `ia` arrives.
- **A taken event is the program's.** The library types nothing for it; the program calls `ev.as_typed()` if it wants the key typed (`ev.type` is the event's type). `ev.as_typed()` calls the `on_input` callback on the calling thread. Call it from the `on_claimed` callback to keep typing order; a program that waits on events from its own thread keeps its own order.
- `Route.CONSOLE` for a key: the library types it at once (after earlier keys still waiting). `Route.DROP`: nothing.
- `ev.claimed()` on an event that was not taken just reports the answer; the default still applies.

### 5.3 Example

A list picker: the page claims Up, Down and Enter; every other key is typed at the program's own prompt line; Ctrl+C never reaches the page.

```python
import sys
from termpaper import Termpaper, Route, Input

PAGE = """
<style>li.on { background: #335; }</style>
<ul><li>apples</li><li>pears</li><li>plums</li></ul>
<script>
  const items = [...document.querySelectorAll('li')];
  let at = 0;
  const show = () => items.forEach((li, i) => li.classList.toggle('on', i === at));
  termpaper.onKey((k) => {
    if (k.key === 'ArrowUp')   { at = Math.max(0, at - 1); show(); return true; }
    if (k.key === 'ArrowDown') { at = Math.min(items.length - 1, at + 1); show(); return true; }
    if (k.key === 'Enter')     { termpaper.send('picked', items[at].textContent); return true; }
    return false;              // typed at the program's prompt instead
  });
  termpaper.onPointer((p) => {
    const li = document.elementFromPoint(p.x, p.y)?.closest('li');
    if (li && p.type === 'up') termpaper.send('picked', li.textContent);
    return li != null;
  });
  show();
</script>"""

tp = Termpaper()
claimed_keys = 0

def route(ev):
    global claimed_keys
    if ev.kind == "key" and ev.ctrl and ev.key == "c":
        return Route.CONSOLE                       # Ctrl+C goes straight to on_input
    if ev.kind == "key":
        def counted(claimed):                      # async form: runs on the reader thread
            global claimed_keys
            claimed_keys += claimed
            if not claimed:
                ev.as_typed()                      # taken, so typing is ours: keep the default
        ev.on_claimed(counted)
    return Route.PAGE

tp.content(1, PAGE, cb=3, accepts=Input.KEY | Input.BUTTON, input_filter=route)

line = []
def typed(ch):
    if ch == "\x03":
        tp.stop()
    elif ch in "\r\n":
        print(f"\r\nyou typed: {''.join(line)}  (the list kept {claimed_keys} keys)\r")
        line.clear()
    else:
        line.append(ch)
        sys.stdout.write(ch); sys.stdout.flush()

tp.on_input(typed)
tp.on("picked", lambda name: print(f"\r\npicked {name}\r"), item=1)
tp.run()
tp.close()
```

The wait form, for a program that handles events on its own thread:

```python
import queue, threading
events = queue.Queue()

def route(ev):
    events.put(ev.take())          # taken: the worker decides
    return Route.PAGE

def worker():
    while True:
        ev = events.get()
        claimed = ev.claimed(timeout=0.5)     # None: no answer yet
        if claimed is False and ev.kind == "key":
            ev.as_typed()
threading.Thread(target=worker, daemon=True).start()
```

Without a filter at all, none of this is needed: the page is offered keys directly, and the keys it leaves arrive at `on_input` as typed bytes, as before.

---

## 6. C client

### 6.1 API

The proposal's `tp_…` names, in the header's `termpaper_` style. A zeroed options struct is the default.

```c
enum { TERMPAPER_FOCUS_FIRST = 0, TERMPAPER_FOCUS_MODAL = 1 };
enum {
    TERMPAPER_INPUT_KEY = 1, TERMPAPER_INPUT_MOVE = 2, TERMPAPER_INPUT_BUTTON = 4, TERMPAPER_INPUT_WHEEL = 8,
    TERMPAPER_INPUT_ALL = 15,
    TERMPAPER_INPUT_NONE = 16,   /* accepts nothing; 0 means the default, all */
};
typedef enum { TERMPAPER_ROUTE_PAGE = 0, TERMPAPER_ROUTE_CONSOLE, TERMPAPER_ROUTE_DROP } termpaper_route_t;

typedef struct {
    unsigned seq, item;
    int canvas;                  /* 1 for a canvas page */
    int kind;                    /* one TERMPAPER_INPUT_ bit */
    const char *type;            /* "key", "move", "enter", "leave", "down", "up", "cancel", "wheel" */
    const char *key, *code;      /* keys; "" otherwise */
    const char *typed; size_t typed_len;   /* a key's bytes, as the terminal would have typed them (may hold NUL) */
    int alt, ctrl, shift, meta, repeat;
    double x, y; int button, buttons; int texture;   /* texture -1 when none */
    double dx, dy; int mode;
} termpaper_input_t;

typedef termpaper_route_t (*termpaper_input_filter_cb)(termpaper_t *tp, const termpaper_input_t *ev, void *ctx);
typedef void (*termpaper_claimed_cb)(termpaper_t *tp, const termpaper_input_t *ev, int claimed, void *ctx);

typedef struct {
    const char *lifetime;                /* "f" or NULL, "r" */
    int focus;                           /* TERMPAPER_FOCUS_FIRST (0) or _MODAL */
    unsigned accepts;                    /* 0: all */
    termpaper_input_filter_cb filter;    /* NULL: the scope's filter, if any (termpaper_set_input_filter) */
    void *filter_ctx;
} termpaper_page_options_t;

int  termpaper_content_with(termpaper_t *tp, unsigned i, const char *html, int ct, int cb, const termpaper_page_options_t *o);
int  termpaper_canvas_with(termpaper_t *tp, int v, const char *html, int w, int h, const termpaper_page_options_t *o);
void termpaper_set_input_filter(termpaper_t *tp, termpaper_input_filter_cb cb, void *ctx);

/* Inside the filter only. Each returns -1 if called elsewhere. */
int  termpaper_on_claimed(termpaper_t *tp, const termpaper_input_t *ev, termpaper_claimed_cb cb, void *ctx);
typedef struct termpaper_ticket termpaper_ticket_t;
termpaper_ticket_t *termpaper_input_take(termpaper_t *tp, const termpaper_input_t *ev);

/* Anywhere but inside a callback. */
int  termpaper_input_claimed(termpaper_t *tp, termpaper_ticket_t *t, int timeout_ms); /* 1, 0, -1 no answer yet, -2 in a callback */
const termpaper_input_t *termpaper_ticket_event(const termpaper_ticket_t *t);
void termpaper_ticket_free(termpaper_t *tp, termpaper_ticket_t *t);

/* Hand a key's bytes to the on_input callback now. */
void termpaper_input_type(termpaper_t *tp, const termpaper_input_t *ev);
```

### 6.2 The event loop and ownership

- **No threads.** Every callback (the filter, `on_claimed` callbacks, `on_input`) runs inside `termpaper_poll`, in `seq` order.
- **`ev` is borrowed.** It and its strings are valid only during the callback. To keep an event past the filter, take it: `termpaper_input_take` copies it into a ticket the program owns, until `termpaper_ticket_free` (or `termpaper_close`, which frees what is left).
- **`termpaper_on_claimed`** keeps its own copy and frees it when the callback returns: nothing to free.
- **`termpaper_input_claimed`** runs `termpaper_poll` while it waits, as `termpaper_metadata` does, so other callbacks may run inside it. It refuses (-2) inside a callback, where it would wait on the poll that called it. -1 leaves the ticket valid: ask again later.
- **The default**, as in Python: an event neither taken nor given an `on_claimed` callback is the library's, and an unclaimed key's bytes reach `on_input` in order. A taken one is the program's: call `termpaper_input_type` to type it.
- The old `termpaper_content` and `termpaper_canvas_lifetime` stay, as `_with` with no options.

### 6.3 Example

The same list picker, in C. The page is `PAGE` from 5.3.

```c
#define TERMPAPER_IMPLEMENTATION
#include "termpaper.h"
#include <stdio.h>
#include <string.h>

extern const char *PAGE;   /* the HTML of 5.3 */

typedef struct { termpaper_t *tp; char line[256]; size_t len; int claimed_keys; } app_t;

static void counted(termpaper_t *tp, const termpaper_input_t *ev, int claimed, void *ctx) {
    app_t *app = ctx;
    app->claimed_keys += claimed;
    if (!claimed) termpaper_input_type(tp, ev);         /* taken, so typing is ours: keep the default */
}

static termpaper_route_t route(termpaper_t *tp, const termpaper_input_t *ev, void *ctx) {
    if (ev->kind == TERMPAPER_INPUT_KEY && ev->ctrl && strcmp(ev->key, "c") == 0)
        return TERMPAPER_ROUTE_CONSOLE;                  /* Ctrl+C goes straight to on_input */
    if (ev->kind == TERMPAPER_INPUT_KEY) termpaper_on_claimed(tp, ev, counted, ctx);
    return TERMPAPER_ROUTE_PAGE;
}

static void typed(char c, void *ctx) {
    app_t *app = ctx;
    if (c == 3) { termpaper_stop(app->tp); return; }
    if (c == '\r' || c == '\n') {
        printf("\r\nyou typed: %.*s  (the list kept %d keys)\r\n", (int)app->len, app->line, app->claimed_keys);
        app->len = 0;
    } else if (app->len < sizeof app->line) {
        app->line[app->len++] = c;
        putchar(c);
    }
    fflush(stdout);
}

static void picked(unsigned item, const char *name, const char *data_json, void *ctx) {
    (void)item; (void)name; (void)ctx;
    printf("\r\npicked %s\r\n", data_json);
}

int main(void) {
    app_t app = {0};
    app.tp = termpaper_open(1);
    termpaper_page_options_t o = { .accepts = TERMPAPER_INPUT_KEY | TERMPAPER_INPUT_BUTTON, .filter = route, .filter_ctx = &app };
    termpaper_content_with(app.tp, 1, PAGE, 0, 3, &o);
    termpaper_on_input(app.tp, typed, &app);
    termpaper_on(app.tp, 1, "picked", picked, NULL);
    termpaper_run(app.tp);
    termpaper_close(app.tp);
    return 0;
}
```

The wait form, from the program's own loop:

```c
static termpaper_ticket_t *waiting[64]; static int n_waiting;

static termpaper_route_t route(termpaper_t *tp, const termpaper_input_t *ev, void *ctx) {
    if (ev->kind == TERMPAPER_INPUT_KEY && n_waiting < 64) waiting[n_waiting++] = termpaper_input_take(tp, ev);
    return TERMPAPER_ROUTE_PAGE;
}

/* in main's loop, after termpaper_poll: */
while (n_waiting) {
    int c = termpaper_input_claimed(tp, waiting[0], 0);
    if (c < 0) break;                                   /* not answered yet: next time round */
    if (c == 0) termpaper_input_type(tp, termpaper_ticket_event(waiting[0]));
    termpaper_ticket_free(tp, waiting[0]);
    memmove(waiting, waiting + 1, --n_waiting * sizeof *waiting);
}
```

---

## 7. Modal focus, as today

A page made with `fo=m` (and every page of an output-only scope) works exactly as today:
- **Click to focus.** The page sees no pointer (line feed content: the shield) until the user presses on it. Content under the text (RFC 8.4) works the same: its shield lies over the text's canvas, and while it has the keyboard the canvas lets the pointer through to it. The press gives it the keyboard and reaches the page as `_click`. A canvas page sees pointer events over its interactive cells before any press, as today (open choice 10), and a press gives it the keyboard.
- **Keys** then go to the page natively: real `keydown` events, real text inputs. `onKey` handlers are called too, but their answer changes nothing: in modal focus every key is the page's.
- **Escape** gives the keyboard back to the terminal, unless the page called `termpaper.releaseOnEscape(false)`. Then the user leaves with Alt+Down, a press elsewhere, or another pane.
- **Alt+arrows** and Alt+F11 work from the focused page as today (`_nav_key`, acted on only from the frame that has the keyboard). Alt+Up from the terminal still moves the keyboard into the bottom-most page of the pane, of either mode: for a first-focus page that is how the user gives it modal focus without the mouse.
- `ac` and `rf` are ignored: nothing is offered and nothing is routed.

A first-focus page also falls into modal focus when the user presses on it and it has no pointer handler (2.3), or (open choice 4) when its pointer handler returns `'focus'` for a press. From then on it is modal until the keyboard goes elsewhere; it is first-focus again after.

---

## 8. Security

### 8.1 RFC 11.3, "focus only by a user act", reconciled

First focus gives a page no focus. The keyboard stays in the terminal; the page is shown each key (a copy) and may keep it from the program. What 11.3 protects still holds:
- **No page takes the keyboard by itself.** It cannot put a caret in its own `<input>`, so it cannot pose as a prompt the user types into. Modal focus still comes only from a user's press the terminal receives first, or from Alt+Up.
- **What a page sees, its program could read.** Keys are offered only to pages of a live handshake scope, whose program is the one reading the PTY: without the page, those keys would have gone to that program. Output-only scopes (a `cat`'d file, a `curl`'d page) have no program and get modal focus only.
- **A page can hide keys from its program**, which is new: a page that claims Enter changes what the program reads. It is the program's own page, and the program can see every event first by setting a filter.
- **The pointer resting over a page** decides which page is offered keys (2.2). That is no grant: it chooses between pages of programs that could read the keys anyway.

Proposed text for 11.3's "Posing as a prompt" (replacing its fourth sentence on):

> A terminal MUST NOT give a page keyboard focus when it loads, or because a program or page asks: only when the user clicks it, presses on one of its interactive cells (9.11), or moves to it with a key the terminal defines. **First focus (7.4) is not keyboard focus:** the terminal keeps the keyboard and offers each key to the page's handler, which may keep the key from the program but cannot take the keyboard, and a terminal MUST offer keys only to pages of a live handshake scope. A terminal SHOULD also turn back focus a page takes by its own script …

### 8.2 Next to consent (RFC 11, the bullet list)

> - **Keystrokes.** Under first focus (7.4) a page is shown the keys the user types while it is the pane's key page, without a click, so it can record them more easily than a page with modal focus. It gains no way out with them: a page reaches no network (the sandbox and content policy above), and everything it sends leaves through its program, by `x` (7.2). A page sees only keys its own program could read from the PTY at that moment, since keys are offered only to pages of a live handshake scope. Pages of output-only scopes, which have no program, get modal focus only.

---

## 9. bashtp

bashtp's page is one canvas shared by every adornment; only adornments are interactive cells. Today a press on an adornment gives the page the keyboard, so the next keys go to a page that ignores them, and the user needs Escape before typing at the prompt.

After the move:
- `engine.py` makes the canvas with `accepts=Input.MOVE | Input.BUTTON`: no keys, no wheel. No filter: the direct path, the least delay.
- Keys: never offered (not accepted, and no `onKey`). Typing at the prompt goes straight to bash, as if the page were not there.
- Wheel: not accepted, so it scrolls the pane over adornments too.
- `shell.html`'s input section becomes one handler, which claims only over an interactive adornment. A claimed press gives no keyboard, so Escape is never needed:

```js
// ---- input: claim only over interactive adornments; keys and the wheel are never the page's ----------
termpaper.onPointer((p) => {
  const it = at(p.x, p.y);
  switch (p.type) {
    case 'enter':
    case 'move':
      if (it !== hovered) hoverTo(it, p);   // today's pointermove body: leave(), then hover timer
      return it !== null;
    case 'leave':
      leave();
      return false;
    case 'down':
      if (it) { it.state.pressed = true; touch(it); }
      return it !== null;
    case 'up':
    case 'cancel': {
      const wasPressed = [...items.values()].some((o) => o.state.pressed);
      for (const o of items.values()) if (o.state.pressed) { o.state.pressed = false; touch(o); }
      const ev = it && (KINDS[it.kind] || {}).events || {};
      if (p.type === 'up' && it && ev.click) raise(it, 'click', cellOf(it, p.x, p.y));
      return it !== null || wasPressed;
    }
  }
  return false;
});
```

- `p.x`, `p.y` are canvas pixels, which is what `e.offsetX`, `e.offsetY` are today, so `at()` and `cellOf()` stay as they are.
- A press over an adornment's cells but outside its slot (a gap) is left: nothing happens, as for plain text.
- Inner programs run under bashtp send their own `sc`, `c`, `cv`: their `ie` and `ia` reach bashtp first, which hands them on with `on_foreign`, as it does every other reply.

Done on the `bashtp` branch after this merges: merge `rfc-consolidation` into `bashtp`, then this change, tested there. bashtp's own merge stays its own decision.

---

## 10. Open choices

**Decided 2026-11-17:** the owner signed the note off ("signed off, go with your recommendations"): every choice below goes as recommended.

Each with a recommendation.

1. **Route only when the program sets a filter, or always.** Recommend: **only with a filter** (`rf`). Without one, the terminal asks the page directly; the result is the same as a filter that always says `PAGE`, minus two PTY trips per key. Always routing would lose every key for programs on old clients, which ignore unknown commands.
2. **Output-only scopes.** Recommend: **modal focus only**, whatever `fo` says. No program to route through, and untrusted output should not see keystrokes.
3. **Which page gets keys.** Recommend: **the page under the pointer, else the newest page on screen**. Alternatives: only the page under the pointer (keys reach a page only while the mouse is over it; simple, but a parked mouse decides); or the page last pressed on (sticky; needs a way to un-stick).
4. **A press a page leaves.** Recommend: it does **nothing**, but a pointer handler may return **`'focus'`** for a press to take modal focus on it (the user's own press, which the terminal received first). This is how a first-focus page with a real text field lets the user click into it.
5. **Claimed pointer events also reach the DOM** (4.3). Recommend: **yes**, so `onclick` keeps working; a page that wants only the handler ignores its DOM.
6. **Timeouts.** Recommend: **200 ms** for a page's answer, **1 s** for the program's route, **256** events waiting per scope.
7. **Showing the key page** (11.3 asks terminals to show the input target). Recommend: a **faint dotted outline** on a first-focus page while it is the key page and has a key handler; today's solid outline stays for modal focus.
8. **Where in the RFC.** Recommend: a **new §7.4** "Input to pages" (both display modes; next to channels, which `ie`/`ir`/`ia` are like), with 9.11 keeping the canvas geometry. No renumbering, so the many "11.3" references in code stay right.
9. **`trapEscape`.** Recommend: keep it as an alias of `releaseOnEscape` until the public release, then remove it.
10. **Modal canvas pages and the pointer.** Today a canvas page sees pointer events over its interactive cells before any press; the sketch says a modal page sees nothing until clicked. Recommend: **keep today's** ("as it works now"); `in` on a texture is already the program's opt-in.
11. **A filter set after the page was sent.** Recommend: it applies from the page's **next** `c`/`cv` (a rebuild sends it again). The alternative is a small message to switch `rf` on a live page.

---

## 10a. Behavior settled while building (review round 1)

Where the note left a rule open, the choice a user would expect, now in the RFC (7.4, B.3) and the code:
- **A press on a first-focus page is the user's act on its pane.** Claimed or left, it gives the pane's terminal the keyboard: from another pane, or from a page of the pane with modal focus (as "a press elsewhere" takes it back, §7). The page itself gets none unless it answers `'focus'`.
- **Keys typed while the pane is scrolled back** (Termpaper's mini split has the keyboard then) are the pane's keys like any: offered to the key page if one is on screen, and kept in order.
- **No key page while a page of the pane has the keyboard** (modal focus): the keys are its own, natively, and no first-focus page is outlined.
- **After the shell's prompt mark**, a program's pages are offered no keys until its scope is heard from again (its next heartbeat): a program killed without a word stops being offered the shell's keys within a heartbeat, not a lapse. Only pages the output stream had reached before the mark are concerned (a program started at that prompt is not). Two costs, accepted: a program that keeps running past a prompt mark (a background job, a program that hosts a shell, as glamify does) loses its pages' keys for up to one heartbeat (2.5 s in both clients) after each mark, the keys going to it as typed instead; and a scope's deadline is also moved on, with no heartbeat, by the time the terminal held the output back (RFC 3.8), which can give the keys back to a quiet page early.
- **Order across pages:** a key for a page that routes first is sent to its program (`ie`) only once every key before it is settled, or is already with that same program. A program never types a key ahead of one the terminal still holds for another page.
- **A routed key the program was never sent** (held past the waiting limit, or its page or scope gone first) is typed by the terminal: nothing typed is lost.
- **A page skipped for not answering** is given nothing at all: a press on it is the terminal's (a selection), never the keyboard into a page that does not answer. It is offered events again 10 s after it was skipped (and one more offer it leaves unanswered skips it again), or at once when it answers late or registers a handler: so a page busy while it loaded comes back by itself, and "until it next answers" holds.
- **Pointer order:** a move still waiting is dropped when a later pointer event (enter, leave, a press, a release) comes, so the page never sees an older move after it. Wheel turns are added together only within one `deltaMode`; each turn the page leaves scrolls the terminal by its own amount. A turn in another `deltaMode` than the one waiting is not shown to the page at all: it follows the verdict on the turn before it.
- **Seen as the owner's hand sees them (retest, round 3):** the key page's outline is drawn over the page (an outline of the content item's own was hidden by its frame), a canvas page's around its own cells rather than its pane's whole screen, and content with modal focus has the solid outline a canvas page's pane has, so the two never look alike. A user's press that gives a page the keyboard holds it for a second against a move back by no act of the user's (a press that activates the window, after which WebView2 restores the element focused before). A wheel gesture (turns under 300 ms apart; a turn the other way, or one rising again after they had been dying away, starts a new one) belongs to what its first turn was over, both ways: the owner spun the wheel over text at the bottom, then put the pointer on the blue page, which heard the spin's last turns one after another until it died; and a page's own gesture goes on to it when the pointer drifts off it (the final review's F4). Turns that cannot scroll, at the bottom or the top, are dropped.
- **Order behind written bytes:** a key for a page that routes first also waits behind bytes the terminal has settled and still has to write (a paste, input-method text, a key a direct page left), so the program reads them first.
- **`trapEscape`** keeps its old meaning: no value, 0 or null keep Escape for the page.

**Ctrl+C (the owner's answer, round 2): "offered like any key".** A page may keep it; one no page keeps interrupts as usual. And, the owner's addition: the program turns the system's own Ctrl+C handling off, so it has the chance to handle it, and to pass it to its page. So, in both clients, while the program has a first-focus page that takes keys (and an open handshake scope):
- **The system's handling is off.** POSIX (Linux, macOS, and programs in WSL): ISIG is cleared on the tty, so Ctrl+C arrives as the byte 0x03, not SIGINT. Windows console programs: ENABLE_PROCESSED_INPUT is cleared, so Ctrl+C arrives as a key (0x03), not a CTRL_C_EVENT. Termpaper writes Ctrl+C into the pseudo console as 0x03, which a console with processed input off reads as that key (`clients/python/tests/test_conpty_reader.py`). The modes come back as they were when no such page is left, at close, at exit and on the crash paths the clients already cover (atexit; SIGTERM, SIGHUP and SIGQUIT handlers; Windows' console control handler), since they are part of the modes from before raw mode.
- **The key goes through the filter and the page like any key.** On the direct path the terminal offers it to the page, and writes 0x03 to the PTY if the page leaves it; the client, reading that byte, raises the interrupt. On the routed path the program's filter sees it, and a Ctrl+C the page leaves, or the filter routes to the console, is raised by the client; one the filter drops is dropped.
- **Raised as the system would.** POSIX: SIGINT to the process group (as the tty sends it), so KeyboardInterrupt and the program's own handlers work as before. Windows: Python raises SIGINT in the process (`signal.raise_signal`); C sends a CTRL_C_EVENT to the console's processes (`GenerateConsoleCtrlEvent`), which its control handler hears as before.
- **Without such a page** (none up, a modal page, a page that takes no keys, an output-only scope), the system has Ctrl+C, as before. A program with no filter and a page with no key handler behave as today: Ctrl+C interrupts (the page is never offered it, and the client raises the byte at once).
- **Left to the system, per page (`sk=0`; the final review's F1).** The terminal offers the signal keys to every first-focus page that takes keys, unless its program sends `sk=0` on its `c`/`cv`; then they are typed and the tty makes them signals. Python's pages are offered them by default: its reader thread reads keys all the time, so a busy Python program is still interrupted at once. C's only when made with `.signal_keys = 1` (by default it sends `sk=0`): the C client has no thread and reads keys only in `termpaper_poll`, so with the system's Ctrl+C off a program that computes, blocks or sleeps could not be interrupted until it next polls, and a hung one not at all. By default a C program keeps its tty's Ctrl+C, Ctrl+Z and Ctrl+\\ as in any terminal; `clients/c/examples/hello.c`, which only waits in `termpaper_run`, asks.
- **Ctrl+Z and Ctrl+\\ get the same treatment, recommended and built:** clearing ISIG takes SIGTSTP and SIGQUIT from the tty too, so leaving them out would break job control and quit. On POSIX each is offered like any key, and one no page keeps is raised as SIGTSTP or SIGQUIT to the process group (the clients' own SIGTSTP handler then ends the scope and stops the job, as before). On Windows neither is a signal (processed input concerns Ctrl+C alone): they are typed, as before.

## 11. RFC changes, by section

| Section | Change |
|---|---|
| 1.2 Terminology | Add: focus mode, first focus, modal focus, key page, offer, claim |
| 1.3 Overview | Add a row: Input, `ie` `ir` `ia`, 7.4 |
| 2.5 When the terminal writes to stdin | Add `ie` and `ia` to what goes to a live handshake scope; what they carry is Base64 (the user's keys and pointer, never output's text) or numbers |
| 3.6 Multipart | `ie`, `ir`, `ia` are never sent in parts |
| 3.8 Limits | Add a row: events waiting for `ir`, 256 per scope; past it moves are dropped, keys and buttons wait |
| 4 Command summary | Add `ie` (in), `ir` (out), `ia` (in) |
| 6.5 Hash | No change: `ir` is hashed like every output message under the short id |
| **7.4 (new) Input to pages** | Sections 1–3 and 7 of this note: the keys, which page is offered what, the two paths, the messages, order, coalescing, timeouts, modal focus, Escape as the terminal's own means |
| 8 `c` | Add `fo`, `ac`, `rf` to the key table. Later (line feed placement): `c`'s rectangle (`ct`, `cb`, `cl`, `cr`) replaces `h`; "over the page" is over the rectangle, where the page is; on screen means part of the rectangle (RFC 7.4, 8.2) |
| 9.2 `cv` | Add `fo`, `ac`, `rf` to the key table |
| 9.3 `td` | `in`: input on these cells goes to the canvas page "as 7.4 and 9.11 say" |
| 9.11 Input to canvas pages | Keep the geometry (pointer mapping, capture, selection, several pages, frozen, output-only); replace the **Keyboard** bullet with a pointer to 7.4 |
| 10 Interaction | Add a row: keys and the wheel over pages (7.4) |
| 11 Security | Add the **Keystrokes** bullet next to Consent (8.2 above) |
| 11.1 | Add `ie` and `ia` to "Unguessable addresses" |
| 11.3 | Rewrite "Posing as a prompt" as 8.1 above |
| A.7 (new) | The two exchanges of 3.2 |
| B.3 Page interface | `onKey`, `onPointer`, `onWheel`, `focusMode`, `accepts`, `releaseOnEscape`, `trapEscape` as an alias; the shield under first focus; `_offer`, `_answer`, `_handlers`; the key page's outline |
| B.4 Client libraries | Page options, filters, routes, the default, `take`/`on_claimed`/`claimed`, tickets in C |

### Examples to update

| Example | Today | After |
|---|---|---|
| `examples/calc.py` | Buttons need a click first; `keydown` after | `onKey` claims calculator keys; `onPointer` claims over buttons (their `onclick` fires, 4.3). No click needed |
| `examples/edit.py` | `trapEscape(false)`, real text inputs | `focus="modal"`, `releaseOnEscape(false)` |
| `examples/echo.py` (then `echo_test.py`) | `keydown` after a click | `onKey`, returning `true` |
| `examples/lantern.py` | Keys without a click | `onKey` claims the game's keys and passes them on; other keys reach the program |
| `examples/canvas/paint.py` | `pointerdown`, `keydown` after a press | `onPointer` claims on the canvas; `onKey` for its keys |
| `examples/pages/player.html` | Click controls | `onPointer` claims over controls |
| `examples/pages/tiles.html` | Click | `onPointer` |
| `clients/c/examples/hello.c` | Click | `termpaper_content_with`, and an `onKey` in its page |
| `examples/README.md`, `docs/termpaper-usage.md` | Escape, Alt+Up, clicking pages | First focus, the two modes, Escape in modal only |

---

## 12. Tests, first

- **Harness (all four platforms, unfocused windows; no test takes the focus):** over a first-focus page and a modal page, each of: a click, typing (claimed and not), the wheel (claimed and not); a page with no handlers behaves as today; bashtp-shaped canvas: a press on an adornment, then typing reaches the shell with no Escape.
- **TypeScript:** the key page rule; ordering of keys across both paths; coalescing; each timeout; `ac` ∩ handlers; output-only scopes forced modal; the runtime's handler contract (`true`, `false`, throws, Promise, several handlers).
- **Python and C:** `ie`/`ir`/`ia` from shared vectors in `spec/vectors/`; the default typing in order; `take`, `on_claimed`, `claimed`, tickets (C), `claimed()` refused on the reader thread (Python) and in a callback (C); a rebuild with events waiting.
