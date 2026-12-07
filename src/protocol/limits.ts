/**
 * Every limit of the protocol in one place (RFC 3.8): what Termpaper holds for
 * a program, and what happens past each. The RFC's table lists the same
 * numbers; tests/protocol/limits.test.ts keeps the two in step.
 */

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;

// ---- messages (RFC 3.5, 3.6) ---------------------------------------------

/** The longest message, framing included, in either direction (RFC 3.5). */
export const MAX_MESSAGE = 64 * KiB;
/** A multipart message's decoded payload, after `z` (RFC 3.5). */
export const ASSEMBLED_BYTES = 10 * MiB;
/** A blob's decoded bytes, after `z` (RFC 9.9). */
export const BLOB_BYTES = 256 * MiB;
/** An incomplete multipart message is dropped when its next part is this late (RFC 3.6). */
export const PART_TIMEOUT_MS = 10_000;
/** A blob has no overall timeout, but its parts are at most this far apart (RFC 3.6, 9.9). */
export const BLOB_PART_TIMEOUT_MS = 60_000;
/** Multipart transfers (blobs included) in progress at once: a new one past either is refused (RFC 3.8). */
export const TRANSFERS_PER_SCOPE = 4;
export const TRANSFERS_PER_PANE = 16;

// ---- scopes and metadata (RFC 5.4, 6) ------------------------------------

/** Open scopes, handshake or output-only, per pane: a new one past it is refused (RFC 6.3). */
export const SCOPES_PER_PANE = 64;
/** `ms` subscriptions per scope: a new handle past it is refused (RFC 5.4). */
export const SUBSCRIPTIONS_PER_SCOPE = 64;

// ---- line feed content (RFC 8.2) --------------------------------------------

/** A free side of line feed content: its page's natural extent, at most this or the pane's extent if more (CSS px). */
export const FREE_SIDE_MAX_PX = 8192;

// ---- live pages (RFC 3.8, 9.8) --------------------------------------------

/**
 * Live pages, canvases and line feed content together. A scope past its own
 * limit ends one of its own pages; past the pane's or the window's total, the
 * lowest-priority page of any scope ends (src/protocol/live-pages.ts).
 */
export const LIVE_PAGES_PER_SCOPE = 8;
export const LIVE_PAGES_PER_PANE = 32;
export const LIVE_PAGES_PER_WINDOW = 48;
/** A canvas page not loaded this long after its `cv` ends, and its queued messages go (RFC 3.8). */
export const PAGE_LOAD_MS = 10_000;
/**
 * Messages held for a canvas page that has not loaded yet: past either, the
 * pane stops reading output until the page loads or ends. Blobs (`_blob`) are
 * never counted, and never dropped.
 */
export const PAGE_QUEUE_MESSAGES = 1024;
export const PAGE_QUEUE_BYTES = 16 * MiB;

// ---- canvases and textures (RFC 9) ----------------------------------------

/** Texture definitions per pane, across scopes: a `td` past it is refused (RFC 9.3). */
export const MAX_TEXTURES = 4096;
/** A canvas's width and height in pixels, at most (RFC 9.2). */
export const MAX_CANVAS_SIZE = 4096;
/**
 * The tallest `dr` drawn when the screen is shorter (RFC 9.5). A `dr` prints
 * rows × cols cells at once on the UI thread, so its size is bounded: no wider
 * than the screen, and no taller than the screen or this, whichever is more.
 */
export const DRAW_RECT_ROWS = 1000;

// ---- memory budgets (RFC 3.8, 9.8, 9.9) -----------------------------------

/** Blobs kept per pane, and per window across its panes; past either, least recently used go first. */
export const BLOB_BUDGET = 512 * MiB;
export const WINDOW_BLOB_BUDGET = 1 * GiB;
/** Frozen images per pane, and per window, counted as w × h × 4; past either, the oldest go first. */
export const FROZEN_BYTES = 256 * MiB;
export const WINDOW_FROZEN_BYTES = 512 * MiB;

// ---- rates (RFC 3.8) ------------------------------------------------------

/**
 * `x` from programs, per pane: a token bucket that refills at these rates and
 * holds this many seconds' worth. Empty, the pane stops reading output until
 * it refills, so a program sending faster is slowed; nothing is dropped.
 */
export const X_MESSAGES_PER_SECOND = 1000;
export const X_BYTES_PER_SECOND = 8 * MiB;
export const X_BURST_SECONDS = 2;

// ---- input to pages (RFC 7.4) ---------------------------------------------

/** How long the terminal waits for a page's answer to an offered event; then it counts as not claimed. */
export const INPUT_ANSWER_MS = 200;
/** How long the terminal waits for a program's `ir`; then the event is not offered, and `ia;c=t` goes. */
export const INPUT_ROUTE_MS = 1000;
/** Events waiting for an `ir`, per scope: past it moves are dropped, keys and buttons wait (RFC 3.8). */
export const INPUT_WAITING_PER_SCOPE = 256;
/**
 * Unanswered offers in a row after which a page is offered nothing until it answers, registers a handler again, or
 * INPUT_SKIP_MS has passed (then one more unanswered offer skips it again).
 */
export const INPUT_TIMEOUTS_IN_A_ROW = 3;
export const INPUT_SKIP_MS = 10_000;
