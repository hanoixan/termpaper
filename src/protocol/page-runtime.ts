import baseSource from './runtime/base.ts?runtime';
import audioSource from './runtime/audio.ts?runtime';
import renderSource from './runtime/render.ts?runtime';
import lineFeedClickSource from './runtime/line-feed-click.ts?runtime';
import lineFeedSizeSource from './runtime/line-feed-size.ts?runtime';
import canvasFramesSource from './runtime/canvas-frames.ts?runtime';
import canvasBlobsSource from './runtime/canvas-blobs.ts?runtime';
import canvasInputSource from './runtime/canvas-input.ts?runtime';
import canvasDrawHtmlSource from './runtime/canvas-draw-html.ts?runtime';

/**
 * The largest file a page sends as a drop: its x (the file Base64 in JSON, 4/3 of it) must fit the 10 MiB an
 * x may carry (RFC 3.5), with 4 KiB to spare for the name, type and size.
 * @internal Exported for its tests.
 */
export const MAX_DROP_BYTES = 7.5 * 1024 * 1024 - 4096;

const BASE_RUNTIME = baseSource.replace('__MAX_DROP_BYTES__', String(MAX_DROP_BYTES));

/**
 * Sound (spec 4.4), in every page, canvas or line feed. The browser keeps a
 * frame silent until a trusted input lands in it; this watches the page,
 * cooperatively, and tells the terminal with _audio:
 *   blocked   a media play() was refused, or an AudioContext is suspended
 *             while the page has had no user activation; at most every 500 ms
 *   playing   unmuted media plays, or an AudioContext runs
 *   stopped   nothing plays any more
 *   unlocked  the user clicked the unlock DIV, and blocked sound was retried
 * playing and stopped are posted only when they change. The unlock DIV is
 * inert until the terminal arms it under the page's 🔊 icon (_audio_arm);
 * presses on it never reach the page, and only the user's own click unlocks,
 * never a script's.
 * @internal Exported for its tests.
 */
export const AUDIO_RUNTIME = audioSource;

/** The runtime every page has, canvas or line feed (RFC appendix B.3). */
export const TERMPAPER_RUNTIME = BASE_RUNTIME + AUDIO_RUNTIME;

/**
 * Page render (spec 2.3), line feed content only. On `_render` the runtime
 * copies its document as it looks now (canvases and videos as images, form
 * values kept, the properties an animation is moving pinned where they are, no
 * scripts, no animations), lays it out at the size the terminal gives inside
 * an SVG <foreignObject>, rasterizes that at `scale` with alpha, and answers
 * `_render_result` with the ImageBitmap (null when it cannot draw one). It
 * never waits for an animation frame, so a frame Termpaper hides still answers.
 * Every WebGL context keeps its drawing buffer, so an idle WebGL canvas can be
 * copied. Limits: external images and fonts, shadow DOM, nested frames, inner
 * scroll positions, :hover and :focus.
 * @internal Exported for its tests.
 */
export const RENDER_RUNTIME = renderSource;

/**
 * Line feed content sees no pointer until a press on it gives it the keyboard
 * (RFC 11.3): the terminal then sends that press as _click, at the frame's own
 * pixel, so the first click acts (an input under it takes the focus, a button
 * is clicked). The events are the page's own, so isTrusted is false: they
 * unlock no sound. Only from the terminal (the parent window).
 * @internal Exported for its tests.
 */
export const LINE_FEED_CLICK = lineFeedClickSource;

/**
 * Line feed content's size and place (RFC 8.2, appendix B.3). The page's natural size: what it states
 * (termpaper.setSize({width, height}), either null to be measured) or what its document measures, laid out at
 * CSS fit-content on a free width; posted as _size, at most once an animation frame and only when it changed,
 * and only while a side is free or stated. termpaper.rect (its rectangle: row, col, rows, cols from its anchor
 * row; width, height in CSS px) and termpaper.view (the visible slice of the page, in its own CSS px; null off
 * screen), each with its event ('rect', 'view'), come from the terminal as _rect and _view.
 * @internal Exported for its tests.
 */
export const LINE_FEED_SIZE = lineFeedSizeSource;

/** The runtime of line feed content: every page's, plus page render, the forwarded first click, and its size and place. */
export const LINE_FEED_RUNTIME = TERMPAPER_RUNTIME + RENDER_RUNTIME + LINE_FEED_CLICK + LINE_FEED_SIZE;

/**
 * Canvas pages only (RFC 9.10, appendix B.3). termpaper.canvas is a Promise of
 * the page's own OffscreenCanvas, made at the size the terminal sends. Each
 * frame is posted as an ImageBitmap one animation frame after it was drawn,
 * once it has been committed; termpaper.invalidate() reports a frame drawn
 * outside requestAnimationFrame. A frame that cannot be sent (a tainted
 * canvas) is reported once per distinct error as _frame_error (spec 4.3), for
 * at most 16 distinct errors.
 */
const CANVAS_FRAMES = canvasFramesSource;

/**
 * Blobs (spec 4.1): termpaper.blob(name) resolves with the current Blob for
 * name, or waits for its first delivery, and rejects once the canvas froze;
 * termpaper.on('blob', ({name, blob}) => …) hears every delivery.
 */
const CANVAS_BLOBS = canvasBlobsSource;

/**
 * Input (spec 3.2): each `_input` from the terminal, and each pointer event the
 * page claimed under first focus (RFC 7.4), becomes a real PointerEvent or
 * WheelEvent dispatched on the page's window, with clientX, clientY, offsetX
 * and offsetY all set to the canvas pixel. Pages listen on window.
 */
const CANVAS_INPUT = canvasInputSource;

/**
 * drawHTML (spec 4.2): the HTML (and optional CSS), made well-formed XHTML
 * without its scripts, inside an SVG <foreignObject> of the given size, loaded
 * as an Image from a data: URL and drawn onto the page's canvas. A static
 * snapshot: no script runs, and fonts, images and stylesheets must be inline
 * data: URLs. A data: URL keeps the canvas origin-clean; an SVG drawn from a
 * blob: URL would taint it.
 */
const CANVAS_DRAW_HTML = canvasDrawHtmlSource;

export const CANVAS_RUNTIME = CANVAS_FRAMES + CANVAS_BLOBS + CANVAS_INPUT + CANVAS_DRAW_HTML;
