# WebKit: removed iframes, elements and streams kept alive (five patterns)

Write-ups for WebKit bug reports (bugs.webkit.org), from the soak's leak hunt of 2026-11-14
(reference/designs/soak-test.md, "The WebKit leak hunt"). Both are shown outside Termpaper with
`scripts/repro/iframe-churn.html` in a bare WKWebView (`scripts/repro/iframe-churn.swift`, a window never
shown or activated), counted with `heap -s` on the WebContent process at 60 s and 300 s of churning
(an iframe made from `srcdoc`, kept 1.5 s, removed, the next made; about 60 iframes between the counts).
The `scripts/repro/` probes named here are not published: they were one-off tools of the investigation, kept out of the repository. What each one did is described where it is named.

Seen on macOS 26.2 (WebKit 21623.1.14.11.9); the same page patterns grew WebKitGTK 2.50's and 2.52's web
processes in Termpaper's soak (WSL, the Linux test machine).

## 1. Script reads a running CSS animation's style: the frame's document is kept

**Component:** Animations.

In an iframe whose page runs a CSS animation, reading the animated element's style from script once the
animation is running (`getComputedStyle(el).getPropertyValue(...)`, or `el.getAnimations()`), then removing
the iframe, keeps the iframe's document: its `HTMLDocument`, `LocalDOMWindow`, render tree and any WebGL
context it made, every iframe.

    swift scripts/repro/iframe-churn.swift "$PWD/scripts/repro/iframe-churn.html" "anim=1&render=3" 330

| query | what the frame does at 1.5 s | HTMLDocument kept (about 60 frames) | footprint |
|---|---|---|---|
| `anim=1&render=3` | `getComputedStyle()` of every element | +60 | 20.4 to 42.0 MB |
| `anim=1&render=4` | `getAnimations()` of every element | +60 | 22.7 to 40.4 MB |
| `anim=1&render=2` | both | +60 | 20.4 to 42.0 MB |
| `anim=1&ga=load` | `getAnimations()` at load, before the animation runs | 0 | 15.7 to 16.6 MB |
| `anim=1&render=1&ga=0` | neither (a page render without them) | 0 | 20.2 to 21.0 MB |
| `anim=1&render=3&stop=after` | reads, then styles every animation off | 0 | 15.8 to 19.1 MB |
| `anim=1&render=3&stop=hide` | reads; at pagehide cancels and styles them off | 0 | 15.8 to 18.6 MB |

Canceling the animations after the read without styling them off (`anim=1&render=1&cancel=1`) still kept
every document.

**Expected:** removing the iframe ends its document whatever script read from its animations' styles.

**Termpaper's workaround:** every page's runtime cancels its animations and styles them off at `pagehide`
(`src/protocol/page-runtime.ts`, BASE_RUNTIME).

## 2. WebGL work at pagehide while the frame is removed: the frame's document is kept

**Component:** WebGL.

A `pagehide` handler that loses the page's WebGL contexts (`getExtension('WEBGL_lose_context').loseContext()`)
or empties its canvases (`canvas.width = canvas.height = 0`), run as the iframe is removed, keeps the iframe's
document for good. Shown with Termpaper's own line feed frame for its cube (a WebGL canvas drawn each animation
frame) built by `scripts/repro/iframe-churn-tp.ts`, its runtime as of commit 4422845:

| frame (`?tp=...&norender=1`) | HTMLDocument kept (about 60 frames) |
|---|---|
| the page alone, or with the runtime without its render part | 0 |
| the runtime with the pagehide handler (loses contexts, empties canvases) | +61 |
| the handler losing contexts only | +61 |
| the handler emptying canvases only (it still asks for the extension) | +61 |
| the runtime without the handler | 0 |

**Expected:** work done at `pagehide` does not keep the document once the iframe is gone.

**Termpaper's workaround:** a frozen frame's WebGL contexts and canvases are let go of just after its still is
made, while the frame is still in the document, not at `pagehide`.

## 3. CSS transitions begun while the page is hidden: their elements are kept after removal

**Component:** Animations.

In a page whose view is hidden (`document.visibilityState` hidden: a window behind others, or off screen), every
CSS transition that starts is kept, with its `KeyframeEffect` and the element it moves (and that element's
subtree), after the element is removed, until the page is shown again. `scripts/repro/transition-churn.html`
(a block of 40 divs, each with `transition: background 0.1s, opacity 0.15s`, a class change starting both,
the block removed 70 ms later, again and again) in the bare WKWebView, counted after 120 s (the first rows without a
collection first; the last three just after one, `_garbageCollectJavaScriptObjectsForTesting`, as `iframe-churn.swift`
now does every 10 s):

| how | blocks made | CSSTransition | HTMLDivElement |
|---|---|---|---|
| view hidden | 43 | 3,520 | 1,766 |
| view hidden, the block hidden (`display: none`) before removal | 43 | 3,520 | 1,767 |
| view hidden, `getAnimations({subtree: true})` canceled before removal | 43 | 3,520 | 1,768 |
| view shown (`VISIBLE=1`) | 1,155 | 80 | 1,271 (the live ones) |
| view hidden, transitions styled off while hidden (`?still=hidden`) | 43 | 0 | 369 |
| view hidden, collected | 43 | 3,600 | 1,802 |
| view shown, collected | 1,156 | 80 | 328 |
| view hidden, styled off while hidden, collected | 43 | 0 | 82 |

`leaks --traceTree` on a kept CSSTransition: referenced from the HTMLDocument (its timeline's list). Canceling
does not let it go; only the page's next rendering update would.

**Expected:** a removed element's transitions end with it, whether the page is shown or not.

**Termpaper's workaround:** while its page is hidden, nothing in a window transitions or animates (html.tp-still,
`src/still-when-hidden.ts`). The soak's tab control on the Mac then kept no transition (730 divs, the live
ones; 6,649 divs and 892 transitions before).

## 4. Every node `textContent` or `innerHTML` replaces is kept, up to 100,000

**Component:** DOM.

An element's text set with `textContent`, or its children with `innerHTML`, makes new nodes; the old ones are
kept, shown page or hidden, on a list the document holds (`leaks --traceTree` on a kept Text node: a vector at the
HTMLDocument, the same one in Termpaper's soak), until it holds 100,000 nodes. `scripts/repro/text-churn.html`
(`?what=text`: a span's `textContent` replaced 465 times a second) in the bare WKWebView, shown, collected before
each count:

| seconds | replacements | WebCore::Text |
|---|---|---|
| 60 | 27,880 | 32,062 |
| 120 | 55,490 | 62,455 |
| 200 | 92,400 | 100,008 |
| 300 | 138,590 | 100,008 |
| 380 | 175,510 | 100,008 |

With `?what=svg` (an icon's SVG, two paths, set again with `innerHTML`) its SVG elements are kept the same way
(24,391 `SVGSVGElement`s after 27,930 in 60 s). So it is bounded, at about 10 MB of Text nodes, more for elements.

**Expected:** a replaced node no script refers to is freed.

**Termpaper's workaround:** text that changes often is set in place, its one Text node's `data` changed
(`src/set-text.ts`: the tabs' titles and activity glyphs, the panes' titles and change times, the input progress),
and the tab's bell icon is made once and hidden while quiet. Before, the soak's one-tab window on the Mac kept 6,400
more Text nodes and 320 more SVG paths every 20 minutes.

## 5. A stream piped through a DecompressionStream and read to its end is kept

**Component:** Streams.

`source.pipeThrough(new DecompressionStream('gzip'))`, its reader read until done, keeps the pipe's state, both
streams, their promises and what the source holds, after a collection. `scripts/repro/gunzip-churn.html` (Termpaper's
gunzip as it was: a pulled ReadableStream of 16 KB slices of a 200 KB gzip payload) in the bare WKWebView, shown,
60 s, collected every 10 s:

| how | runs | StreamPipeToState | ReadableStream | footprint |
|---|---|---|---|---|
| piped, read to the end | 8,462 | 8,897 | 9,531 (9,040 runs) | 411 MB |
| piped, output past the limit, canceled | 6,300 | 2 | 4 | |
| piped, not gzip (the inflater fails) | 9,233 | 8 | 16 | |
| written and read by hand (no pipe) | 6,579 | 0 | 22 | 283 MB |

**Expected:** a pipe that has ended, and its streams, are freed with nothing referring to them.

**Termpaper's workaround:** `gunzip` (src/protocol/wire.ts) writes its slices to the inflater's writable and reads
its readable by hand, and lets go of both when it ends or fails.

## Termpaper's own part

Before these, a frozen line feed frame in Termpaper was kept every run on the Mac (cube: 35 documents over 35
runs, about 2 MB a run with its WebGL context and drawing buffers), though the same frame in the bare host
was not; which of Termpaper's references kept it was not isolated. With the page render's SVG image let go of
once drawn, the animations stopped at `pagehide`, and the drawing let go of after the still, none is kept
(cube: 0 documents over 53 runs, 0.45 MB a run of the warm-up).
