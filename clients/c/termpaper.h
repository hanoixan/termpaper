/* SPDX-License-Identifier: MIT OR Apache-2.0 */
/*
 * termpaper.h: single-header client for the Termpaper protocol (OSC 1338).
 * Spec: reference/designs/termpaper-rfc.md
 *
 * In exactly one C file:
 *     #define TERMPAPER_IMPLEMENTATION
 *     #include "termpaper.h"
 *
 * There are no threads: call termpaper_poll() at least every 100 ms from your loop
 * (termpaper_run() does it for you); a lone Ctrl+A reaches your input callback
 * only at a poll 100 ms after it (RFC 2.7). It reads replies, sends the heartbeat
 * every 2.5 s, and rebuilds when the terminal's state no longer matches:
 * it replays the content it sent, then calls your on_rebuild callback,
 * which redraws text. Do not call termpaper_content() from that callback.
 *
 * Canvas mode (RFC 9): termpaper_canvas() and termpaper_texture() define canvases
 * and textures, termpaper_pen() and termpaper_draw_rect() draw runs, and
 * termpaper_send_canvas() and termpaper_on_canvas() are the canvas channels.
 *
 * Job control (POSIX): Ctrl+Z ends the scope (sc;...;x) before the job stops, so its pages freeze or
 * disappear; after fg, termpaper_poll() opens a new scope and rebuilds, with termpaper_resuming() 1
 * while on_rebuild runs, so it draws at the cursor rather than over the old place. One Termpaper
 * client per process (job control belongs to the first opened). The client takes over SIGTSTP and
 * SIGCONT while open and gives them back at close.
 *
 * Blobs (RFC 9.9): termpaper_blob_file() and termpaper_blob_bytes() send a file
 * or bytes to a canvas page. A file is hashed when first sent and read only to
 * send its data, part by part, never whole; a rebuild sends a reference for
 * each blob the terminal still holds. A blob refused twice, or a file that
 * cannot be read, fires "blob-error" on termpaper_on_canvas listeners, with
 * data {"name":...,"hash":...} or {"name":...,"error":...}.
 *
 * Keys (and other input outside Termpaper messages): termpaper_on_input() hands each byte to a callback from
 * termpaper_poll(), and keeps stdin in raw mode even when no scope opens, so a program's plain text fallback
 * still reads keys. Escape sequences (arrow keys: ESC [ A) arrive byte by byte.
 *
 * Ctrl+C, Ctrl+Z and Ctrl+\ (RFC 7.4): by default the system keeps them, and they interrupt, stop or quit the
 * program as in any terminal, even while it computes or blocks; the terminal does not offer them to its pages.
 * A page made with .signal_keys = 1 is offered them like any key, and while one is up the client turns the
 * system's handling off (POSIX: ISIG; Windows: processed input) and raises a signal key no page keeps
 * itself. The client has no thread: it reads keys only in termpaper_poll (termpaper_run), so only a program
 * that polls often should ask for them, or Ctrl+C waits until it next polls.
 *
 * Raw mode (an interactive scope, or termpaper_on_input) ends at termpaper_close. A program that ends
 * without it still gets its terminal back as it was: at exit() (atexit); on POSIX, on SIGINT, SIGTERM,
 * SIGQUIT and SIGHUP, which the first client opened takes over while open and chains to the program's
 * handler (one set before open runs after the terminal is given back, and raw mode comes back if it
 * returns; one set after open replaces the client's, and exit() still gives the terminal back); on
 * Windows, on Ctrl+C, Ctrl+Break or the console closing, through a console control handler. _exit()
 * and SIGKILL cannot be caught.
 *
 * Optional: #define TERMPAPER_USE_ZLIB before the implementation to gzip
 * payloads larger than 4 KB (link with -lz).
 */
#ifndef TERMPAPER_H
#define TERMPAPER_H

#include <limits.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

#ifdef __cplusplus
extern "C" {
#endif

/** Listen to events from every item. */
#define TERMPAPER_ANY 0xFFFFFFFFu
#define TERMPAPER_FNV_BASIS 0xcbf29ce484222325ULL

typedef struct termpaper termpaper_t;

/** An event from item `item`'s page; `data_json` is the event's data as JSON text ("null" if none).
 *  The event "closed" means the terminal ended the item. */
typedef void (*termpaper_event_cb)(unsigned item, const char *name, const char *data_json, void *ctx);
typedef void (*termpaper_rebuild_cb)(termpaper_t *tp, void *ctx);

typedef struct {
    int rows, cols, width_px, height_px;
    double cell_width, cell_height, dpr;
    char consent;  /* 'y', 'n', 'p', or 0 when not asked for */
    int version;   /* the protocol's version (RFC 5.2), on a reply to termpaper_metadata; 0 on a subscription's */
    char features[64];  /* its features, comma-separated, e.g. "lf,cv,bl,ip,er" (RFC 5.3); "" on a subscription's */
} termpaper_metadata_t;
typedef void (*termpaper_metadata_cb)(const termpaper_metadata_t *m, void *ctx);

/** interactive = 1: a handshake scope (events, heartbeat). 0: output only. */
termpaper_t *termpaper_open(int interactive);
/** 1 if the terminal accepted the scope; 0 outside Termpaper or when refused. */
int  termpaper_available(const termpaper_t *tp);
/** Register the redraw callback; it is called once now and after every rebuild. */
void termpaper_on_rebuild(termpaper_t *tp, termpaper_rebuild_cb cb, void *ctx);
/** Line feed content's edges (RFC 8.2): a row or column n (0-65535) counts from the start; TERMPAPER_END(n) counts
 *  from the end (the last row the program has printed, or the pane's last column), sent as "-n"; TERMPAPER_FREE
 *  leaves a side free (the page's own size), sent as an empty value. TP_END and TP_FREE are the short names. */
#define TERMPAPER_FREE INT_MIN
#define TERMPAPER_END(n) (-(n) - 1)
#define TP_FREE TERMPAPER_FREE
#define TP_END(n) TERMPAPER_END(n)

/** Line feed content in rows `ct` to `cb` of its span, inclusive, as wide as the pane (RFC 8.2):
 *  termpaper_content(tp, i, html, 0, 9, NULL) is ten rows (what rows = 10 was). With both row edges counted from
 *  the start, the library prints cb + 1 line feeds after it (8.3): send it at column 1. `lifetime`: what happens
 *  when it ends (the program exits, is suspended, or replaces it): "f" or NULL freezes it to a still, "r" removes
 *  it and its blank rows go at the next prompt. Any other value, or a bad edge: -1, nothing sent. */
int  termpaper_content(termpaper_t *tp, unsigned i, const char *html, int ct, int cb, const char *lifetime);
/** Send an event to item i's page; `data_json` is JSON text, or NULL. */
void termpaper_send(termpaper_t *tp, unsigned i, const char *name, const char *data_json);
void termpaper_on(termpaper_t *tp, unsigned i, const char *name, termpaper_event_cb cb, void *ctx);
/** A byte of input outside Termpaper messages: a key typed, or a report the program turned on. */
typedef void (*termpaper_input_cb)(char c, void *ctx);
/** Receive each byte of input outside Termpaper messages, from termpaper_poll. Setting a callback puts stdin in
 *  raw mode, if it is a terminal, and keeps it there with or without a scope (no Termpaper, or consent denied)
 *  until termpaper_close. NULL stops. A program that ends without termpaper_close (exit(), Ctrl+C, a kill)
 *  still gets the terminal back cooked: see the file comment. */
void termpaper_on_input(termpaper_t *tp, termpaper_input_cb cb, void *ctx);
/** An error reply (RFC 6.8): `cmd` the command it concerns ("" if unknown), `code` e.g. "EINVAL", "ENOENT";
 *  `item` the i or v it names, or -1. */
typedef void (*termpaper_error_cb)(const char *cmd, const char *code, long item, void *ctx);
/** Ask the terminal for error replies, delivered to `cb` from termpaper_poll; NULL stops. The scope is reopened
 *  (a rebuild) to ask for them, if it is open already. */
void termpaper_on_error(termpaper_t *tp, termpaper_error_cb cb, void *ctx);
/** The pane's consent as the terminal last reported it: 'y' allowed, 'p' not chosen yet (content is held
 *  back), 'n' denied. */
char termpaper_consent(const termpaper_t *tp);
/** `flags`: comma-separated, e.g. "r,c,cw,ch,dpr". Returns 0, or -1 on timeout. */
int  termpaper_metadata(termpaper_t *tp, const char *flags, termpaper_metadata_t *out, double timeout_sec);
int  termpaper_subscribe(termpaper_t *tp, const char *flags, termpaper_metadata_cb cb, void *ctx);
int  termpaper_poll(termpaper_t *tp);
void termpaper_run(termpaper_t *tp);
void termpaper_stop(termpaper_t *tp);
/** End the scope, restore the terminal and free `tp`. */
void termpaper_close(termpaper_t *tp);

/* Canvas mode (RFC 9). */
void termpaper_canvas(termpaper_t *tp, int v, const char *html, int w, int h);   /* w, h <= 0: leave out */
/** termpaper_canvas with a lifetime: "f" or NULL freezes the canvas to its last frame when it ends, "r"
 *  removes it and erases its cells. Any other value: nothing sent. */
void termpaper_canvas_lifetime(termpaper_t *tp, int v, const char *html, int w, int h, const char *lifetime);
/** 1 while the on_rebuild callback runs after the job was resumed (fg) from Ctrl+Z: draw at the cursor. */
int  termpaper_resuming(const termpaper_t *tp);
void termpaper_texture(termpaper_t *tp, int t, int v, const char *keys);         /* v < 0: leave out; keys like "r=10;c=40;m=4" */
void termpaper_release_canvas(termpaper_t *tp, int v, int n);
void termpaper_release_texture(termpaper_t *tp, int t, int n);
void termpaper_pen(termpaper_t *tp, int t, const char *keys);                    /* keys: "o=1,2" or "u=32;n=95"; may be NULL */
void termpaper_pen_end(termpaper_t *tp);
void termpaper_draw_rect(termpaper_t *tp, int t, const char *keys);
void termpaper_send_canvas(termpaper_t *tp, unsigned v, const char *name, const char *data_json);
void termpaper_on_canvas(termpaper_t *tp, unsigned v, const char *name, termpaper_event_cb cb, void *ctx);
/* Blobs (RFC 9.9). name: 1-64 of 0-9 A-Z a-z . _ - (the terminal echoes it in be). mime may be NULL.
 * path is UTF-8. termpaper_blob_bytes copies the bytes. Handshake scopes only; while there is no scope the
 * blob is only kept, and sent when one opens. Sending a name again replaces its blob. */
void termpaper_blob_file(termpaper_t *tp, int v, const char *name, const char *path, const char *mime);
void termpaper_blob_bytes(termpaper_t *tp, int v, const char *name, const void *data, size_t len, const char *mime);
void termpaper_sha256(const void *data, size_t len, unsigned char out[32]);
/** A blob's h: the first 16 bytes of its SHA-256, Base64url without padding; 22 characters. */
void termpaper_blob_hash(const void *data, size_t len, char out[23]);

/* Input to pages (RFC 7.4). A page has first focus (the default: it is offered the keys, pointer events and
 * wheel turns over it, no click needed) or modal focus (a click gives it the keyboard, Escape takes it
 * back), and accepts some kinds of input (all by default). A page made with an input filter has every event
 * the terminal offers it come here first, from termpaper_poll: the filter routes it (page, console or drop)
 * and may take it, to hear the page's answer (termpaper_on_claimed) or wait for it (termpaper_input_take,
 * termpaper_input_claimed). An event the filter did not take is the library's: a key the page leaves, or
 * routed to the console, reaches the termpaper_on_input callback as typed, in order with every other key.
 * Without a filter the terminal asks the page itself, and the keys it leaves arrive as typed bytes. */
enum { TERMPAPER_FOCUS_FIRST = 0, TERMPAPER_FOCUS_MODAL = 1 };
enum {
    TERMPAPER_INPUT_KEY = 1, TERMPAPER_INPUT_MOVE = 2, TERMPAPER_INPUT_BUTTON = 4, TERMPAPER_INPUT_WHEEL = 8,
    TERMPAPER_INPUT_ALL = 15,
    TERMPAPER_INPUT_NONE = 16    /* accepts nothing; 0 means the default, all */
};
typedef enum { TERMPAPER_ROUTE_PAGE = 0, TERMPAPER_ROUTE_CONSOLE, TERMPAPER_ROUTE_DROP } termpaper_route_t;

/** An event offered to a page (ie). Borrowed: it and its strings are valid during the callback it is given to. */
typedef struct {
    unsigned seq, item;
    int canvas;                  /* 1 for a canvas page */
    int kind;                    /* one TERMPAPER_INPUT_ bit */
    const char *type;            /* "key", "move", "enter", "leave", "down", "up", "cancel", "wheel" */
    const char *key, *code;      /* keys; "" otherwise */
    const char *typed;           /* a key's bytes, as the terminal would have typed them (may hold NUL) */
    size_t typed_len;
    int alt, ctrl, shift, meta, repeat;
    double x, y;                 /* CSS pixels in content, canvas pixels on a canvas */
    int button, buttons;
    int texture;                 /* the canvas texture under the pointer; -1 when none */
    double dx, dy;
    int mode;                    /* the wheel's: 0 pixels, 1 lines, 2 pages */
} termpaper_input_t;

typedef termpaper_route_t (*termpaper_input_filter_cb)(termpaper_t *tp, const termpaper_input_t *ev, void *ctx);
typedef void (*termpaper_claimed_cb)(termpaper_t *tp, const termpaper_input_t *ev, int claimed, void *ctx);

/** A page's options; a zeroed struct is the default (freeze, first focus, all kinds, the scope's filter, and
 *  Ctrl+C, Ctrl+Z and Ctrl+\ left to the system). */
typedef struct {
    const char *lifetime;                /* "f" or NULL, "r" */
    int focus;                           /* TERMPAPER_FOCUS_FIRST (0) or TERMPAPER_FOCUS_MODAL */
    unsigned accepts;                    /* TERMPAPER_INPUT_ bits; 0: all */
    termpaper_input_filter_cb filter;    /* NULL: the scope's (termpaper_set_input_filter), if any */
    void *filter_ctx;
    /* 1: the page is offered Ctrl+C, Ctrl+Z and Ctrl+\ like any key (RFC 7.4), and while it is up the
       system's handling of them is off (POSIX: ISIG; Windows: processed input): one no page keeps the client
       raises, when termpaper_poll reads it. Only for a program that polls often: it has no thread reading
       keys, so while it computes, blocks or sleeps Ctrl+C would wait, and a hung program could not be
       interrupted. 0 (the default; sk=0 on the wire): the terminal never offers them to the page, and the
       system keeps them: they interrupt the program as before. Ignored for a modal page or one that does not
       accept keys. */
    int signal_keys;
} termpaper_page_options_t;

/** termpaper_content with options (`o` NULL: the defaults). -1 for a bad lifetime, focus or accepts. */
int  termpaper_content_with(termpaper_t *tp, unsigned i, const char *html, int ct, int cb, const termpaper_page_options_t *o);

enum { TERMPAPER_SIDE_LEFT = 1, TERMPAPER_SIDE_RIGHT = 2 };
/** Where line feed content lies and how it blends (RFC 8.2 to 8.4). A zeroed struct: the pane's width, under the
 *  text, rows reserved by RFC 8.3. */
typedef struct {
    unsigned sides;                     /* which of left and right are given (TERMPAPER_SIDE_); the others keep 0 and TP_END(0) */
    int left, right;                    /* columns, inclusive; TP_END(n) and TP_FREE as for rows */
    int no_reserve;                     /* nr: no line feeds; it lies over or under the text there */
    int over;                           /* ov: drawn over the text; by default under it */
    const char *mask;                   /* under the text, the cell background it shows through: NULL or "*", "d", "0"-"255", "#rrggbb" */
    int no_fg, tint;                    /* nf: glyphs over it hidden; tn: its alpha in each cell's color */
    const char *scale, *justify, *edges;/* a, j (a page that states its size), ed (accepted); NULL: the defaults */
} termpaper_place_t;
/** termpaper_content_with with a placement (`p` NULL: the defaults). -1 for a bad edge, an edge on the wrong side
 *  of its partner (RFC 8.2's static errors), or a bad blend value. */
int  termpaper_content_placed(termpaper_t *tp, unsigned i, const char *html, int ct, int cb,
                              const termpaper_page_options_t *o, const termpaper_place_t *p);
/** termpaper_canvas with options (`o` NULL: the defaults). -1 for a bad lifetime, focus or accepts. */
int  termpaper_canvas_with(termpaper_t *tp, int v, const char *html, int w, int h, const termpaper_page_options_t *o);
/** The filter for pages made from now on that name none of their own; NULL removes it. A filter set after a
 *  page was sent applies from that page's next content or canvas call. */
void termpaper_set_input_filter(termpaper_t *tp, termpaper_input_filter_cb cb, void *ctx);
/** Inside the filter only (else -1): `cb` hears the page's answer, from termpaper_poll; the event is the
 *  program's (nothing is typed for it unless the program calls termpaper_input_type). The library keeps its
 *  own copy of `ev` until `cb` returns. */
int  termpaper_on_claimed(termpaper_t *tp, const termpaper_input_t *ev, termpaper_claimed_cb cb, void *ctx);
/** Inside the filter only (else NULL): the program will wait for the answer itself. The ticket holds a copy of
 *  the event, owned by the program until termpaper_ticket_free (termpaper_close frees what is left). */
typedef struct termpaper_ticket termpaper_ticket_t;
termpaper_ticket_t *termpaper_input_take(termpaper_t *tp, const termpaper_input_t *ev);
/** Wait for the page's answer, running termpaper_poll meanwhile (as termpaper_metadata does), for `timeout_ms`:
 *  0 polls once, a negative value waits until the answer comes or the client is closed. 1 claimed, 0 left (or
 *  never offered), -1 no answer yet (the ticket stays valid), -2 called inside any of the client's callbacks
 *  (on_input, termpaper_on, a subscription, the filter, on_claimed, on_rebuild), where it would poll in the poll. */
int  termpaper_input_claimed(termpaper_t *tp, termpaper_ticket_t *t, int timeout_ms);
const termpaper_input_t *termpaper_ticket_event(const termpaper_ticket_t *t);
void termpaper_ticket_free(termpaper_t *tp, termpaper_ticket_t *t);
/** A key's bytes to the termpaper_on_input callback now, as if typed. */
void termpaper_input_type(termpaper_t *tp, const termpaper_input_t *ev);

/* Reading the JSON objects pages send (event data, metadata values): members of a top-level object. */
/** Member `name` of the top-level object `json`: 1 and its value's text (`*start`, `*len` bytes, not
 *  terminated), or 0 if absent or `json` is not an object. */
int    termpaper_json_member(const char *json, const char *name, const char **start, size_t *len);
/** Member `name` as a number: its value, or `fallback` if absent or not a number. */
double termpaper_json_number(const char *json, const char *name, double fallback);
/** Member `name` as a boolean: 1 true, 0 false, -1 absent or not a boolean. */
int    termpaper_json_bool(const char *json, const char *name);
/** Member `name` as a string, its escapes undone into `out`: \uXXXX (and a surrogate pair) as UTF-8, a
 *  lone surrogate or \u0000 as the one byte 0xFF (not UTF-8). Cut at `cap` - 1 bytes, at a character's
 *  end. 1, or 0 if absent or not a string; a string cut short by the end of `json` counts, as far as it
 *  goes. */
int    termpaper_json_string(const char *json, const char *name, char *out, size_t cap);

/* Lower level, used by the tests. */
void termpaper_set_output(termpaper_t *tp, FILE *out);                            /* where messages go */
uint64_t termpaper_fnv(uint64_t h, const char *text, size_t len);
void termpaper_base62(unsigned long long n, int width, char *out);       /* out: >= 12 bytes */
void termpaper_make_key(unsigned long pid, int bits, uint32_t random, char out[7]);
typedef struct { const char *key; const char *value; } termpaper_kv_t;  /* value NULL for a flag */
/** Parse a message body in place. Returns the number of keys, or -1 if malformed. Past max_kvs distinct keys,
 *  the later new keys are skipped, not the message (RFC 3.1: unknown keys are ignored). */
int  termpaper_parse(char *body, const char **cmd, termpaper_kv_t *kvs, int max_kvs, const char **payload);
/** "ESC ] 1338 ; <cmd><keys>[:<payload>] BEL"; `keys` like ";k=1;i=0". Returns its length, or -1. */
int  termpaper_encode(char *out, size_t cap, const char *cmd, const char *keys, const char *payload);

#ifdef __cplusplus
}
#endif
#endif /* TERMPAPER_H */

#ifdef TERMPAPER_IMPLEMENTATION
#ifndef TERMPAPER_IMPLEMENTATION_DONE
#define TERMPAPER_IMPLEMENTATION_DONE

#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#ifdef _WIN32
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef _WIN32_WINNT
#    define _WIN32_WINNT 0x0601  /* GetTickCount64 */
#  endif
#  include <windows.h>
#  define TP_WINDOWS 1
#  if defined(__MINGW32__) && _WIN32_WINNT < 0x0600
/* An earlier header fixed _WIN32_WINNT before ours could, hiding this Vista API. */
ULONGLONG WINAPI GetTickCount64(void);
#  endif
#  ifdef _MSC_VER
#    pragma comment(lib, "advapi32.lib")
#  endif
BOOLEAN NTAPI SystemFunction036(PVOID buffer, ULONG length); /* RtlGenRandom */
#else
#  include <errno.h>
#  include <poll.h>
#  include <termios.h>
#  include <time.h>
#  include <unistd.h>
#  define TP_WINDOWS 0
#endif
#ifdef TERMPAPER_USE_ZLIB
#  include <zlib.h>
#endif

#define TP_PART_BUDGET   48000
#define TP_COMPRESS      4096
#define TP_HEARTBEAT_MS  2500.0
#define TP_REPLY_MS      2000.0
#define TP_HR_TIMEOUT_MS 10000.0              /* RFC 6.5: an hb unanswered this long, the scope is taken as lapsed */
#define TP_MAX_SENT      4096                 /* RFC 6.5: hashes kept for the heartbeat's check, at most */
#define TP_MAX_FRAME     65536                /* RFC 3.5: a message, SOH 1338; and BEL included */
#define TP_MAX_BODY      (TP_MAX_FRAME - 7)
#define TP_MAX_LISTENERS 64
#define TP_MAX_SUBS      8
#define TP_MAX_KVS       64                   /* distinct keys kept per message; later new keys are skipped (unknown keys are ignored, RFC 3.1) */

/* ---- hashing, Base62, keys ---------------------------------------------- */

uint64_t termpaper_fnv(uint64_t h, const char *text, size_t len) {
    for (size_t i = 0; i < len; i++) {
        h ^= (unsigned char)text[i];
        h *= 0x100000001b3ULL;
    }
    return h;
}

void termpaper_base62(unsigned long long n, int width, char *out) {
    static const char digits[] = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    char tmp[16];
    int len = 0;
    do { tmp[len++] = digits[n % 62]; n /= 62; } while (n > 0);
    int pad = width > len ? width - len : 0;
    for (int i = 0; i < pad; i++) out[i] = '0';
    for (int i = 0; i < len; i++) out[pad + i] = tmp[len - 1 - i];
    out[pad + len] = '\0';
}

void termpaper_make_key(unsigned long pid, int bits, uint32_t random, char out[7]) {
    unsigned rbits = 32u - (unsigned)bits;
    uint32_t pidpart = (uint32_t)(pid % (1UL << bits));
    uint32_t mask = (1u << rbits) - 1u;
    termpaper_base62((unsigned long long)((pidpart << rbits) | (random & mask)), 6, out);
}

static int tp__pid_bits(void) {
#if TP_WINDOWS
    return 22; /* PIDs are multiples of 4: PID / 4 in 22 bits */
#elif defined(__APPLE__)
    return 17; /* PIDs up to 99999 */
#else
    long max = 4194304;
    FILE *f = fopen("/proc/sys/kernel/pid_max", "r");
    if (f) { if (fscanf(f, "%ld", &max) != 1) max = 4194304; fclose(f); }
    int bits = 0;
    for (long v = max - 1; v > 0; v >>= 1) bits++;
    return bits < 1 ? 1 : bits;
#endif
}

/* Random bits for keys; the tests can replace them. */
static uint32_t tp__random32(void) {
    uint32_t r = 0;
#ifdef TERMPAPER_TEST_RANDOM
    if (TERMPAPER_TEST_RANDOM(&r)) return r;
#endif
#if TP_WINDOWS
    if (!SystemFunction036(&r, sizeof r)) r = (uint32_t)GetTickCount() ^ ((uint32_t)GetCurrentProcessId() * 2654435761u);
#else
    FILE *f = fopen("/dev/urandom", "rb");
    if (!f || fread(&r, sizeof r, 1, f) != 1) r = (uint32_t)time(NULL) ^ ((uint32_t)getpid() * 2654435761u);
    if (f) fclose(f);
#endif
    return r;
}

static void tp__new_key(char out[7]) {
#if TP_WINDOWS
    unsigned long pid = (unsigned long)GetCurrentProcessId() / 4;
#else
    unsigned long pid = (unsigned long)getpid();
#endif
    termpaper_make_key(pid, tp__pid_bits(), tp__random32(), out);
}

/* A rebuild's key: new random bits, drawn again until the key differs from the old one. With 22 bits of
   PID only 10 are random, so one rebuild in 1024 would otherwise get its old key back, and a rebuild after a
   key collision (RFC 6.1) could collide again. */
static void tp__fresh_key(char key[7]) {
    char old[7];
    memcpy(old, key, sizeof old);
    do tp__new_key(key); while (!memcmp(key, old, sizeof old));
}

/* ---- time ---------------------------------------------------------------- */

static double tp__clock_ms(void) {
#if TP_WINDOWS
    return (double)GetTickCount64();
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec * 1000.0 + ts.tv_nsec / 1e6;
#endif
}

/* The heartbeat clock; the tests can replace it. */
static double tp__now_ms(void) {
#ifdef TERMPAPER_TEST_NOW
    return TERMPAPER_TEST_NOW();
#else
    return tp__clock_ms();
#endif
}

static void tp__sleep_ms(int ms) {
#if TP_WINDOWS
    Sleep((DWORD)ms);
#else
    struct timespec ts = { ms / 1000, (long)(ms % 1000) * 1000000L };
    nanosleep(&ts, NULL);
#endif
}

/* ---- Base64 -------------------------------------------------------------- */

static const char tp__b64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/* Base64 of `data` into `out`, which has room for 4 * ((len + 2) / 3) + 1 characters. Returns the length. */
static size_t tp__b64_put(const unsigned char *data, size_t len, char *out) {
    size_t o = 0;
    for (size_t i = 0; i < len; i += 3) {
        uint32_t v = (uint32_t)data[i] << 16;
        if (i + 1 < len) v |= (uint32_t)data[i + 1] << 8;
        if (i + 2 < len) v |= data[i + 2];
        out[o++] = tp__b64[(v >> 18) & 63];
        out[o++] = tp__b64[(v >> 12) & 63];
        out[o++] = i + 1 < len ? tp__b64[(v >> 6) & 63] : '=';
        out[o++] = i + 2 < len ? tp__b64[v & 63] : '=';
    }
    out[o] = '\0';
    return o;
}

static char *tp__b64_encode(const unsigned char *data, size_t len) {
    char *out = (char *)malloc(4 * ((len + 2) / 3) + 1);
    if (out) tp__b64_put(data, len, out);
    return out;
}

static int tp__b64_value(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

/* Decode into `out`, which has room for strlen(in) * 3 / 4 + 3 bytes. */
static size_t tp__b64_decode(const char *in, unsigned char *out) {
    uint32_t v = 0;
    int bits = 0;
    size_t o = 0;
    for (; *in && *in != '='; in++) {
        int d = tp__b64_value(*in);
        if (d < 0) break;
        v = (v << 6) | (uint32_t)d;
        bits += 6;
        if (bits >= 8) { bits -= 8; out[o++] = (unsigned char)(v >> bits); }
    }
    return o;
}

/* ---- SHA-256 (FIPS 180-4) and blob hashes ---------------------------------- */

typedef struct { uint32_t h[8]; uint64_t bytes; unsigned char buf[64]; size_t n; } tp__sha256;

static const uint32_t tp__k256[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
};

#define TP__ROR(x, n) (((x) >> (n)) | ((x) << (32 - (n))))

static void tp__sha256_block(tp__sha256 *s, const unsigned char *p) {
    uint32_t w[64], a, b, c, d, e, f, g, h;
    int i;
    for (i = 0; i < 16; i++) w[i] = (uint32_t)p[4 * i] << 24 | (uint32_t)p[4 * i + 1] << 16 | (uint32_t)p[4 * i + 2] << 8 | p[4 * i + 3];
    for (i = 16; i < 64; i++) {
        uint32_t s0 = TP__ROR(w[i - 15], 7) ^ TP__ROR(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = TP__ROR(w[i - 2], 17) ^ TP__ROR(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    a = s->h[0]; b = s->h[1]; c = s->h[2]; d = s->h[3]; e = s->h[4]; f = s->h[5]; g = s->h[6]; h = s->h[7];
    for (i = 0; i < 64; i++) {
        uint32_t t1 = h + (TP__ROR(e, 6) ^ TP__ROR(e, 11) ^ TP__ROR(e, 25)) + ((e & f) ^ (~e & g)) + tp__k256[i] + w[i];
        uint32_t t2 = (TP__ROR(a, 2) ^ TP__ROR(a, 13) ^ TP__ROR(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
        h = g; g = f; f = e; e = d + t1; d = c; c = b; b = a; a = t1 + t2;
    }
    s->h[0] += a; s->h[1] += b; s->h[2] += c; s->h[3] += d; s->h[4] += e; s->h[5] += f; s->h[6] += g; s->h[7] += h;
}

static void tp__sha256_init(tp__sha256 *s) {
    static const uint32_t h0[8] = { 0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19 };
    memcpy(s->h, h0, sizeof h0);
    s->bytes = 0;
    s->n = 0;
}

static void tp__sha256_update(tp__sha256 *s, const unsigned char *p, size_t len) {
    s->bytes += len;
    while (len > 0) {
        size_t take = 64 - s->n < len ? 64 - s->n : len;
        memcpy(s->buf + s->n, p, take);
        s->n += take;
        p += take;
        len -= take;
        if (s->n == 64) { tp__sha256_block(s, s->buf); s->n = 0; }
    }
}

static void tp__sha256_final(tp__sha256 *s, unsigned char out[32]) {
    uint64_t bits = s->bytes * 8;
    unsigned char one = 0x80, zero = 0, length[8];
    int i;
    tp__sha256_update(s, &one, 1);
    while (s->n != 56) tp__sha256_update(s, &zero, 1);
    for (i = 0; i < 8; i++) length[i] = (unsigned char)(bits >> (56 - 8 * i));
    tp__sha256_update(s, length, 8);
    for (i = 0; i < 8; i++) {
        out[4 * i] = (unsigned char)(s->h[i] >> 24);
        out[4 * i + 1] = (unsigned char)(s->h[i] >> 16);
        out[4 * i + 2] = (unsigned char)(s->h[i] >> 8);
        out[4 * i + 3] = (unsigned char)s->h[i];
    }
}

void termpaper_sha256(const void *data, size_t len, unsigned char out[32]) {
    tp__sha256 s;
    tp__sha256_init(&s);
    tp__sha256_update(&s, (const unsigned char *)data, len);
    tp__sha256_final(&s, out);
}

/* Base64url without padding. */
static void tp__b64url(const unsigned char *in, size_t len, char *out) {
    static const char a[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    size_t o = 0, i;
    for (i = 0; i + 2 < len; i += 3) {
        uint32_t v = (uint32_t)in[i] << 16 | (uint32_t)in[i + 1] << 8 | in[i + 2];
        out[o++] = a[v >> 18 & 63]; out[o++] = a[v >> 12 & 63]; out[o++] = a[v >> 6 & 63]; out[o++] = a[v & 63];
    }
    if (len - i == 1) {
        uint32_t v = (uint32_t)in[i] << 16;
        out[o++] = a[v >> 18 & 63]; out[o++] = a[v >> 12 & 63];
    } else if (len - i == 2) {
        uint32_t v = (uint32_t)in[i] << 16 | (uint32_t)in[i + 1] << 8;
        out[o++] = a[v >> 18 & 63]; out[o++] = a[v >> 12 & 63]; out[o++] = a[v >> 6 & 63];
    }
    out[o] = '\0';
}

void termpaper_blob_hash(const void *data, size_t len, char out[23]) {
    unsigned char d[32];
    termpaper_sha256(data, len, d);
    tp__b64url(d, 16, out);
}

/* The blob cache token (bc): 128 random bits, chosen once per process. */
static const char *tp__blob_token(void) {
    static char token[23];
    if (!token[0]) {
        unsigned char r[16];
        for (int i = 0; i < 4; i++) {
            uint32_t x = tp__random32();
            memcpy(r + 4 * i, &x, 4);
        }
        tp__b64url(r, 16, token);
    }
    return token;
}

/* Blob paths are UTF-8. On Windows they are opened through the wide API, not the ANSI codepage. */
#if TP_WINDOWS
typedef struct _stat64 tp__stat_t;
static wchar_t *tp__wide(const char *utf8) {
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, NULL, 0);
    wchar_t *w = n > 0 ? (wchar_t *)malloc((size_t)n * sizeof *w) : NULL;
    if (w && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, w, n) != n) { free(w); w = NULL; }
    return w;
}
static int tp__stat(const char *path, tp__stat_t *st) {
    wchar_t *w = tp__wide(path);
    int r = w ? _wstat64(w, st) : -1;
    free(w);
    return r;
}
static FILE *tp__fopen(const char *path, const char *mode) {
    wchar_t *w = tp__wide(path), *m = tp__wide(mode);
    FILE *f = w && m ? _wfopen(w, m) : NULL;
    free(w);
    free(m);
    return f;
}
#else
typedef struct stat tp__stat_t;
static int tp__stat(const char *path, tp__stat_t *st) { return stat(path, st); }
static FILE *tp__fopen(const char *path, const char *mode) { return fopen(path, mode); }
#endif

/* A file's blob hash, streamed, with its size and mtime. 0 if it cannot be read. */
static int tp__file_hash(const char *path, char out[23], long long *size, long long *mtime) {
    tp__stat_t st;
    unsigned char d[32], *buf;
    tp__sha256 s;
    size_t n;
    int ok;
    FILE *f;
    if (tp__stat(path, &st) != 0 || !(f = tp__fopen(path, "rb"))) return 0;
    if (!(buf = (unsigned char *)malloc(65536))) { fclose(f); return 0; }
    tp__sha256_init(&s);
    while ((n = fread(buf, 1, 65536, f)) > 0) tp__sha256_update(&s, buf, n);
    ok = !ferror(f);
    fclose(f);
    free(buf);
    if (!ok) return 0;
    tp__sha256_final(&s, d);
    tp__b64url(d, 16, out);
    *size = (long long)st.st_size;
    *mtime = (long long)st.st_mtime;
    return 1;
}

/* Blob data is read through this, so the tests can make a read fail part way. */
static size_t tp__fread(void *buf, size_t n, FILE *f, int *error) {
#ifdef TERMPAPER_TEST_FREAD
    return TERMPAPER_TEST_FREAD(buf, n, f, error);
#else
    size_t got = fread(buf, 1, n, f);
    *error = ferror(f) != 0;
    return got;
#endif
}

/* ---- message grammar ----------------------------------------------------- */

/* RFC 3.1 key: one to three lowercase letters. */
static int tp__key_ok(const char *s) {
    size_t i = 0;
    for (; s[i]; i++) if (i == 3 || s[i] < 'a' || s[i] > 'z') return 0;
    return i > 0;
}

/* RFC 3.1 value: printable ASCII but ';', ':' and '='. */
static int tp__value_grammar(const char *s) {
    if (!*s) return 0;
    for (; *s; s++) if ((unsigned char)*s < 0x20 || (unsigned char)*s > 0x7e || *s == ';' || *s == ':' || *s == '=') return 0;
    return 1;
}

/* RFC 3.1 payload: whole quads, padding ("=" or "==") only at its end. */
static int tp__valid_b64(const char *s) {
    size_t len = strlen(s), pad = 0;
    if (len % 4) return 0;
    if (len && s[len - 1] == '=') pad = s[len - 2] == '=' ? 2 : 1;
    for (size_t i = 0; i < len - pad; i++) if (tp__b64_value(s[i]) < 0) return 0;
    return 1;
}

static int tp__is_decimal(const char *s) {
    if (!*s || (s[0] == '0' && s[1])) return 0;
    for (; *s; s++) if (*s < '0' || *s > '9') return 0;
    return 1;
}

int termpaper_parse(char *body, const char **cmd, termpaper_kv_t *kvs, int max_kvs, const char **payload) {
    char *colon = strchr(body, ':');
    char *semi;
    int n = 0;
    size_t len;
    *payload = NULL;
    if (colon) {
        *colon = '\0';
        *payload = colon + 1;
        if (!tp__valid_b64(*payload)) return -1;
    }
    semi = strchr(body, ';');
    if (semi) *semi = '\0';
    len = strlen(body);
    if (len < 1 || len > 2) return -1;
    for (size_t i = 0; i < len; i++) if (body[i] < 'a' || body[i] > 'z') return -1;
    *cmd = body;
    while (semi) {
        char *field = semi + 1;
        char *eq;
        const char *value = NULL;
        int j;
        semi = strchr(field, ';');
        if (semi) *semi = '\0';
        eq = strchr(field, '=');
        if (eq) { *eq = '\0'; value = eq + 1; }
        if (!tp__key_ok(field) || (value && !tp__value_grammar(value))) return -1;
        for (j = 0; j < n; j++) if (strcmp(kvs[j].key, field) == 0) break;  /* a repeated key takes its last value */
        /* Past max_kvs distinct keys the rest are skipped, not the message: unknown keys are ignored (RFC 3.1). */
        if (j == n) { if (n == max_kvs) continue; n++; }
        kvs[j].key = field;
        kvs[j].value = value;
    }
    return n;
}

int termpaper_encode(char *out, size_t cap, const char *cmd, const char *keys, const char *payload) {
    int n = payload ? snprintf(out, cap, "\x1b]1338;%s%s:%s\a", cmd, keys, payload)
                    : snprintf(out, cap, "\x1b]1338;%s%s\a", cmd, keys);
    return n < 0 || (size_t)n >= cap ? -1 : n;
}

/* A key's value (NULL for a flag or no such key), and whether it is a flag. A key given twice takes its last
   value (RFC 3.1): termpaper_parse keeps one entry per key, and these read from the end regardless. */
static const char *tp__kv(const termpaper_kv_t *kv, int n, const char *key) {
    for (int i = n - 1; i >= 0; i--) if (strcmp(kv[i].key, key) == 0) return kv[i].value;
    return NULL;
}

static int tp__has_flag(const termpaper_kv_t *kv, int n, const char *key) {
    for (int i = n - 1; i >= 0; i--) if (strcmp(kv[i].key, key) == 0) return kv[i].value == NULL;
    return 0;
}

/* ---- tiny JSON reader: members of a top-level object --------------------- */

static const char *tp__ws(const char *p) { while (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r') p++; return p; }

static const char *tp__skip_string(const char *p) {
    for (p++; *p && *p != '"'; p++) if (*p == '\\' && p[1]) p++;
    return *p ? p + 1 : p;
}

static const char *tp__skip_value(const char *p) {
    p = tp__ws(p);
    if (*p == '"') return tp__skip_string(p);
    if (*p == '{' || *p == '[') {
        int depth = 0;
        while (*p) {
            if (*p == '"') { p = tp__skip_string(p); continue; }
            if (*p == '{' || *p == '[') depth++;
            else if (*p == '}' || *p == ']') { depth--; if (depth == 0) return p + 1; }
            p++;
        }
        return p;
    }
    while (*p && *p != ',' && *p != '}' && *p != ']') p++;
    return p;
}

int termpaper_json_member(const char *json, const char *name, const char **start, size_t *len) {
    const char *p;
    if (!json) return 0;
    p = tp__ws(json);
    if (*p != '{') return 0;
    p++;
    for (;;) {
        const char *key, *value;
        size_t key_len;
        p = tp__ws(p);
        if (*p != '"') return 0;
        key = p + 1;
        p = tp__skip_string(p);
        key_len = (size_t)(p - 1 - key);
        p = tp__ws(p);
        if (*p != ':') return 0;
        value = tp__ws(p + 1);
        p = tp__skip_value(value);
        if (key_len == strlen(name) && strncmp(key, name, key_len) == 0) {
            *start = value;
            *len = (size_t)(p - value);
            return 1;
        }
        p = tp__ws(p);
        if (*p != ',') return 0;
        p++;
    }
}

double termpaper_json_number(const char *json, const char *name, double fallback) {
    const char *s;
    char *end;
    size_t len;
    double d;
    if (!json || !termpaper_json_member(json, name, &s, &len) || len == 0 || !(*s == '-' || (*s >= '0' && *s <= '9'))) return fallback;
    d = strtod(s, &end);
    return end == s ? fallback : d;
}

int termpaper_json_bool(const char *json, const char *name) {
    const char *s;
    size_t len;
    if (!json || !termpaper_json_member(json, name, &s, &len)) return -1;
    if (len == 4 && strncmp(s, "true", 4) == 0) return 1;
    if (len == 5 && strncmp(s, "false", 5) == 0) return 0;
    return -1;
}

/* Code point u (below 0x110000) as UTF-8 into b: its length, 1 to 4. */
static int tp__utf8_put(unsigned long u, unsigned char *b) {
    if (u < 0x80) { b[0] = (unsigned char)u; return 1; }
    if (u < 0x800) { b[0] = (unsigned char)(0xC0 | (u >> 6)); b[1] = (unsigned char)(0x80 | (u & 0x3F)); return 2; }
    if (u < 0x10000) {
        b[0] = (unsigned char)(0xE0 | (u >> 12)); b[1] = (unsigned char)(0x80 | ((u >> 6) & 0x3F));
        b[2] = (unsigned char)(0x80 | (u & 0x3F));
        return 3;
    }
    b[0] = (unsigned char)(0xF0 | (u >> 18)); b[1] = (unsigned char)(0x80 | ((u >> 12) & 0x3F));
    b[2] = (unsigned char)(0x80 | ((u >> 6) & 0x3F)); b[3] = (unsigned char)(0x80 | (u & 0x3F));
    return 4;
}

/* The \uXXXX at p (p at the u), before `end`: the code unit, or -1 if four hex digits do not follow. */
static long tp__json_hex(const char *p, const char *end) {
    long v = 0;
    if (end - p < 5) return -1;
    for (int k = 1; k <= 4; k++) {
        char c = p[k];
        int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
        if (d < 0) return -1;
        v = v * 16 + d;
    }
    return v;
}

int termpaper_json_string(const char *json, const char *name, char *out, size_t cap) {
    const char *v, *end;
    size_t len, n = 0;
    int full = 0;
    if (!json || cap == 0 || !termpaper_json_member(json, name, &v, &len) || len == 0 || *v != '"') return 0;
    end = v + len;
    for (v++; v < end && *v != '"'; v++) {
        unsigned char b[4];
        int bl = 1;
        b[0] = (unsigned char)*v;
        if (*v == '\\' && v + 1 < end) {
            v++;
            switch (*v) {
            case 'n': b[0] = '\n'; break;
            case 't': b[0] = '\t'; break;
            case 'r': b[0] = '\r'; break;
            case 'b': b[0] = '\b'; break;
            case 'f': b[0] = '\f'; break;
            case 'u': {
                long u = tp__json_hex(v, end), low;
                if (u < 0) { b[0] = 'u'; break; }
                v += 4;
                if (u >= 0xD800 && u <= 0xDBFF && end - v > 2 && v[1] == '\\' && v[2] == 'u' &&
                    (low = tp__json_hex(v + 2, end)) >= 0xDC00 && low <= 0xDFFF) {
                    u = 0x10000 + ((u - 0xD800) << 10) + (low - 0xDC00);
                    v += 6;
                }
                if (u == 0 || (u >= 0xD800 && u <= 0xDFFF)) b[0] = 0xFF;
                else bl = tp__utf8_put((unsigned long)u, b);
                break;
            }
            default: b[0] = (unsigned char)*v;
            }
        }
        if (full || n + (size_t)bl >= cap) { full = 1; continue; }
        memcpy(out + n, b, (size_t)bl);
        n += (size_t)bl;
    }
    out[n] = '\0';
    return 1;
}

/* ---- the client ---------------------------------------------------------- */

typedef struct { unsigned item; char kind; char name[64]; termpaper_event_cb cb; void *ctx; } tp__listener;
/* A first-focus page that takes the signal keys (RFC 7.4, signal_keys), by its kind and id. */
typedef struct { char kind; unsigned id; } tp__key_page;
/* A page's input filter (RFC 7.4), by its kind ('i' content, 'v' canvas) and id. */
typedef struct { char kind; unsigned id; termpaper_input_filter_cb cb; void *ctx; } tp__filter;
typedef struct { char id[32]; char cmd[3]; char *keys; char *routing; char *b64; int rows; } tp__entry;
typedef struct { char h[16]; termpaper_metadata_cb cb; void *ctx; } tp__sub;
/* The input-direction scanner (RFC 2.7): state 0 keys, 1 header (hdr bytes of "1338;" after a SOH),
   2 a message's body, 3 a body too long, dropped up to its BEL. */
typedef struct {
    int state, hdr;
    char *frame;
    size_t len, cap;
    double clock;  /* now (ms), set by the caller before it scans a batch */
    double at;     /* when the header's last byte came (state 1) */
} tp__scanner;
#define TP_HEADER_WAIT_MS 100.0  /* RFC 2.7: a lone SOH is a key once this passes with no byte after it */
/* Input messages arriving in parts (RFC 3.6): each incomplete one by its route (command, k, routing
   keys), with its first part's head and the Base64 so far. */
#define TP_MAX_TRANSFERS 8
typedef struct { char *route, *head, *b64; size_t len, cap; double deadline; int blob; } tp__transfer;
typedef struct { tp__transfer t[TP_MAX_TRANSFERS]; int n; } tp__parts;
/* A blob to replay: a file (path) or a copy of the bytes (data). answered: in this scope, the hash the
   last answered be refused (the data sent may hash differently); empty once the blob is sent any other way. */
typedef struct {
    int v;
    char name[65], mime[128], h[23], answered[23];
    char *path;
    unsigned char *data;
    size_t len;
    long long size, mtime;
} tp__blob;

struct termpaper {
    FILE *out;
    int interactive, available, closed, running, rebuilding, want_rebuild, raw, resuming, resumed;
    int holds;                     /* frames being written (nested): a Ctrl+Z waits until the outermost is out */
    long rows_owed;                /* content rows held back while a Ctrl+Z ended the scope: the rebuild replays them */
    char key[7];
    char k[8];
    uint64_t hash;
    char (*sent)[17];
    size_t n_sent, cap_sent;
    char consent;
    termpaper_error_cb error_cb;   /* error replies (termpaper_on_error, RFC 6.8) */
    void *error_ctx;
    int beat_waiting;              /* an hb is waiting for its hr, since beat_since (RFC 6.5) */
    double beat_since;
    tp__listener listeners[TP_MAX_LISTENERS];
    int n_listeners;
    termpaper_rebuild_cb rebuild_cb;
    void *rebuild_ctx;
    termpaper_input_cb input_cb;   /* bytes outside messages (termpaper_on_input) */
    void *input_ctx;
    tp__sub subs[TP_MAX_SUBS];
    int n_subs;
    tp__entry *cache;
    size_t n_cache, cap_cache;
    char want[24];
    int got;
    char *reply;
    tp__scanner scanner;           /* stdin's messages and keys */
    tp__parts parts;               /* input messages in parts */
    double last_beat;
    unsigned handles;
    tp__blob *blobs;               /* blobs to replay, by canvas and name */
    size_t n_blobs, cap_blobs;
    char (*held)[23];              /* hashes the terminal holds under our token (bh, and what we sent since) */
    size_t n_held, cap_held;
    unsigned long file_reads;      /* files read to send their data */
    /* Input to pages (RFC 7.4): the scope's filter for pages made from now on, each page's own, the events
       offered in order until settled, those the program holds as tickets, and the event in the filter. */
    termpaper_input_filter_cb scope_filter;
    void *scope_filter_ctx;
    tp__filter *filters;
    size_t n_filters, cap_filters;
    struct termpaper_ticket **inputs, **tickets;
    size_t n_inputs, cap_inputs, n_tickets, cap_tickets;
    struct termpaper_ticket *in_filter;
    int in_callback;               /* inside the filter or an on_claimed callback: no waiting there */
    /* First-focus pages that take the signal keys (signal_keys), by kind and id: while there are any (and a
       scope), the terminal's signal keys are bytes here (signals_off: POSIX ISIG, Windows processed input off),
       raised by the client when no page keeps them (RFC 7.4). */
    tp__key_page *key_pages;
    size_t n_key_pages, cap_key_pages;
    int signals_off;
#if TP_WINDOWS
    HANDLE in;
    DWORD old_mode;
#else
    struct termios old_termios;
    sigset_t held_mask;            /* the signal mask before the outermost frame */
#endif
};

static volatile sig_atomic_t tp__interrupted = 0;
/* The first client opened (one client per process): it takes over the signals (POSIX) or the console
   control events (Windows) while open. */
static termpaper_t *tp__owner = NULL;

/* The terminal as it was before raw mode, for a program that ends without termpaper_close: exit()
   (atexit), and Ctrl+C or a kill (POSIX: signal handlers; Windows: a console control handler) give it
   back. */
static volatile sig_atomic_t tp__raw_saved = 0;  /* tp__raw_client is raw: the modes below are set */
static termpaper_t *tp__raw_client = NULL;
#if TP_WINDOWS
static HANDLE tp__saved_in;
static DWORD tp__saved_mode;
static volatile LONG tp__console_given_back = 0;  /* a control handler gave the mode back; if the program
                                                     lives on, the next poll puts raw mode back */
#else
static struct termios tp__saved_termios, tp__raw_termios;
/* Signals that end a program: the terminal comes back cooked first. */
#define TP_FATAL 4
static const int tp__fatal_signals[TP_FATAL] = { SIGINT, SIGTERM, SIGQUIT, SIGHUP };
static struct sigaction tp__old_fatal[TP_FATAL];  /* the program's, chained to and given back at close */
static int tp__took_fatal[TP_FATAL];
#endif

#if TP_WINDOWS
static BOOL WINAPI tp__ctrl_handler(DWORD type) {
    if (type == CTRL_C_EVENT || type == CTRL_BREAK_EVENT) { tp__interrupted = 1; return TRUE; }
    return FALSE;
}
#else
static volatile sig_atomic_t tp__continued = 0;
static void tp__on_signal(int sig) {
    if (sig == SIGINT) tp__interrupted = 1;
    else if (sig == SIGCONT) tp__continued = 1;
}

/* Job control (spec 1.4), for the first client opened (one client per process): the frame that ends
   its scope, written by the SIGTSTP handler with write(2). */
static char tp__end_frame[32];
static volatile sig_atomic_t tp__end_len = 0;
static volatile sig_atomic_t tp__scoped = 0;     /* a scope is open, opening or being rebuilt: a stop suspends it */
static volatile sig_atomic_t tp__suspended = 0;  /* the handler ended the scope; tp__take_stop takes it */
static int tp__out_fd = 1;
static struct sigaction tp__old_tstp, tp__old_cont;  /* the program's, given back at close */

/* Stop the default way, as the shell expects ("Stopped", and never an orphaned process group): SIGTSTP
   again with its default action, let through (it is blocked inside its own handler); then the handler
   back for the next Ctrl+Z. All async-signal-safe. */
static void tp__stop_default(void) {
    struct sigaction dfl, mine;
    sigset_t set;
    memset(&dfl, 0, sizeof dfl);
    sigemptyset(&dfl.sa_mask);
    dfl.sa_handler = SIG_DFL;
    sigaction(SIGTSTP, &dfl, &mine);
    sigemptyset(&set);
    sigaddset(&set, SIGTSTP);
    sigprocmask(SIG_UNBLOCK, &set, NULL);
    raise(SIGTSTP);  /* stops here until SIGCONT */
    sigaction(SIGTSTP, &mine, NULL);
}

#ifdef TERMPAPER_TEST_STOP
#  define tp__stop_job TERMPAPER_TEST_STOP  /* the tests' stop; it may call tp__stop_default */
#else
#  define tp__stop_job tp__stop_default
#endif

static void tp__on_tstp(int sig) {
    int saved = errno;
    (void)sig;
    if (tp__scoped) {
        if (tp__end_len > 0) {
            ssize_t written = write(tp__out_fd, tp__end_frame, (size_t)tp__end_len);
            (void)written;
            tp__end_len = 0;
        }
        tp__suspended = 1;
    }
    tp__stop_job();
    errno = saved;
}
#endif

static char *tp__strdup(const char *s) {
    size_t n;
    char *d;
    if (!s) return NULL;
    n = strlen(s) + 1;
    d = (char *)malloc(n);
    if (d) memcpy(d, s, n);
    return d;
}

/* The frame that ends the scope now open, for the SIGTSTP handler; k NULL or empty: none. */
static void tp__set_end_frame(termpaper_t *tp, const char *k) {
#if TP_WINDOWS
    (void)tp; (void)k;
#else
    sigset_t set, old;
    int n;
    if (tp != tp__owner) return;
    sigemptyset(&set);
    sigaddset(&set, SIGTSTP);
    sigprocmask(SIG_BLOCK, &set, &old);  /* the handler never reads a half-written frame */
    tp__end_len = 0;
    if (k && k[0]) {
        tp__out_fd = fileno(tp->out);
        n = snprintf(tp__end_frame, sizeof tp__end_frame, "\x1b]1338;sc;k=%s;x\a", k);
        if (n > 0 && (size_t)n < sizeof tp__end_frame) tp__end_len = n;
    }
    sigprocmask(SIG_SETMASK, &old, NULL);
#endif
}

/* Whether a Ctrl+Z suspends: a scope is open, opening or being rebuilt. Set inside a frame. */
static void tp__set_scoped(termpaper_t *tp, int scoped) {
#if TP_WINDOWS
    (void)tp; (void)scoped;
#else
    if (tp == tp__owner) tp__scoped = scoped;
#endif
}

/* A Ctrl+Z that ended the scope (the handler wrote sc;...;x): no short id until a new scope opens, so
   nothing is sent under the old one and its replies are ignored (review focus 4); the resume rebuilds.
   Called inside a frame, where the handler cannot run. */
static void tp__take_stop(termpaper_t *tp) {
#if TP_WINDOWS
    (void)tp;
#else
    if (tp != tp__owner || !tp__suspended) return;
    tp__suspended = 0;
    tp->k[0] = '\0';
    tp->resumed = 1;
    tp->want_rebuild = 1;
#endif
}

/* A frame: what goes out with SIGTSTP held, so the handler's write never splits it, and flushed before
   SIGTSTP is let through. Frames nest; the scope's state changes only inside one. A Ctrl+Z that came
   before the frame is taken first, so the frame is built for the scope as it is. */
static void tp__hold(termpaper_t *tp) {
#if !TP_WINDOWS
    if (tp->holds == 0 && tp == tp__owner) {
        sigset_t set;
        sigemptyset(&set);
        sigaddset(&set, SIGTSTP);
        sigprocmask(SIG_BLOCK, &set, &tp->held_mask);
    }
#endif
    tp->holds++;
    tp__take_stop(tp);
}

static void tp__unhold(termpaper_t *tp) {
    if (--tp->holds > 0) return;
    fflush(tp->out);
#if !TP_WINDOWS
    if (tp == tp__owner) sigprocmask(SIG_SETMASK, &tp->held_mask, NULL);
#endif
}

#if TP_WINDOWS
#define TP__ENABLE_VIRTUAL_TERMINAL_INPUT 0x0200  /* ENABLE_VIRTUAL_TERMINAL_INPUT; older MinGW headers lack it */
/* The console calls of raw mode; the tests can replace them. */
#  ifdef TERMPAPER_TEST_CONSOLE
#    define tp__GetFileType test_GetFileType
#    define tp__GetConsoleMode test_GetConsoleMode
#    define tp__SetConsoleMode test_SetConsoleMode
#  else
#    define tp__GetFileType GetFileType
#    define tp__GetConsoleMode GetConsoleMode
#    define tp__SetConsoleMode SetConsoleMode
#  endif
#endif

#if !TP_WINDOWS
/* Whether this process may set the terminal's modes: its foreground job, or a terminal that is not the
   controlling one. A background job would be stopped by SIGTTOU, and the shell owns the modes then.
   Async-signal-safe. */
static int tp__foreground(void) {
    pid_t fg = tcgetpgrp(STDIN_FILENO);
    return fg == -1 || fg == getpgrp();
}
#endif

/* At exit() without termpaper_close: the terminal as it was before raw mode. */
static void tp__at_exit(void) {
    if (!tp__raw_saved) return;
#if TP_WINDOWS
    tp__SetConsoleMode(tp__saved_in, tp__saved_mode);
#else
    if (tp__foreground()) tcsetattr(STDIN_FILENO, TCSADRAIN, &tp__saved_termios);
#endif
    tp__raw_saved = 0;
    tp__raw_client = NULL;
}

#if TP_WINDOWS
/* Ctrl+C, Ctrl+Break or the console closing, while a client is raw: the console mode back, then the
   next handler (the program's, or the default, which ends the program). Runs on its own thread. */
static BOOL WINAPI tp__on_console_ctrl(DWORD type) {
    (void)type;
    if (tp__raw_saved) {
        tp__SetConsoleMode(tp__saved_in, tp__saved_mode);
        InterlockedExchange(&tp__console_given_back, 1);
    }
    return FALSE;
}
#else
/* A signal that ends a program (Ctrl+C, Ctrl+\, a kill, a hangup) while a client is raw: the terminal
   back as it was, then the program's own handler, or the default action. A handler that returns leaves
   the program running, so raw mode comes back. All async-signal-safe. */
static void tp__on_fatal(int sig, siginfo_t *info, void *uc) {
    int saved = errno, i, given_back = 0;
    const struct sigaction *old;
    for (i = 0; i < TP_FATAL && tp__fatal_signals[i] != sig; i++) {}
    if (i == TP_FATAL) return;
    old = &tp__old_fatal[i];
    if (tp__raw_saved && tp__foreground()) given_back = tcsetattr(STDIN_FILENO, TCSANOW, &tp__saved_termios) == 0;
    if (old->sa_flags & SA_SIGINFO) old->sa_sigaction(sig, info, uc);
    else if (old->sa_handler == SIG_DFL) {
        struct sigaction dfl, mine;
        sigset_t set;
        memset(&dfl, 0, sizeof dfl);
        sigemptyset(&dfl.sa_mask);
        dfl.sa_handler = SIG_DFL;
        sigaction(sig, &dfl, &mine);
        sigemptyset(&set);
        sigaddset(&set, sig);
        sigprocmask(SIG_UNBLOCK, &set, NULL);
        raise(sig);  /* ends the program */
        sigaction(sig, &mine, NULL);
    }
    else if (old->sa_handler != SIG_IGN) old->sa_handler(sig);
    if (given_back && tp__raw_saved && tp__foreground()) tcsetattr(STDIN_FILENO, TCSANOW, &tp__raw_termios);
    errno = saved;
}

/* The fatal signals held, so their handler never reads the saved modes half written. */
static void tp__hold_fatal(sigset_t *old) {
    sigset_t set;
    sigemptyset(&set);
    for (int i = 0; i < TP_FATAL; i++) sigaddset(&set, tp__fatal_signals[i]);
    sigprocmask(SIG_BLOCK, &set, old);
}

/* The owner's open: each fatal signal's handler, unless the program ignores it (nohup). */
static void tp__take_fatal(void) {
    for (int i = 0; i < TP_FATAL; i++) {
        struct sigaction old, sa;
        tp__took_fatal[i] = 0;
        if (sigaction(tp__fatal_signals[i], NULL, &old) != 0) continue;
        if (!(old.sa_flags & SA_SIGINFO) && old.sa_handler == SIG_IGN) continue;
        tp__old_fatal[i] = old;
        memset(&sa, 0, sizeof sa);
        sa.sa_mask = old.sa_mask;
        sa.sa_flags = SA_SIGINFO | (old.sa_flags & SA_RESTART);
        sa.sa_sigaction = tp__on_fatal;
        if (sigaction(tp__fatal_signals[i], &sa, NULL) == 0) tp__took_fatal[i] = 1;
    }
}

/* The owner's close: the program's handlers back, except where the program set its own since open. */
static void tp__give_back_fatal(void) {
    for (int i = 0; i < TP_FATAL; i++) {
        struct sigaction now;
        if (!tp__took_fatal[i]) continue;
        tp__took_fatal[i] = 0;
        if (sigaction(tp__fatal_signals[i], NULL, &now) == 0 && (now.sa_flags & SA_SIGINFO) && now.sa_sigaction == tp__on_fatal)
            sigaction(tp__fatal_signals[i], &tp__old_fatal[i], NULL);
    }
}
#endif

/* Note a client's raw mode for an exit without close (raw 1: it went raw, with these modes now; 0: it
   gave the terminal back). */
#if TP_WINDOWS
static void tp__note_raw(termpaper_t *tp, int raw) {
    if (raw) {
        if (tp__raw_saved && tp__raw_client != tp) return;  /* another client's modes are kept */
        tp__saved_in = tp->in;
        tp__saved_mode = tp->old_mode;
        tp__raw_client = tp;
        tp__raw_saved = 1;
    } else if (tp__raw_client == tp) {
        tp__raw_saved = 0;
        tp__raw_client = NULL;
    }
}
#else
static void tp__note_raw(termpaper_t *tp, int raw, const struct termios *now) {
    sigset_t old;
    if (raw ? (tp__raw_saved && tp__raw_client != tp) : tp__raw_client != tp) return;
    tp__hold_fatal(&old);
    if (raw) {
        tp__saved_termios = tp->old_termios;
        tp__raw_termios = *now;
        tp__raw_client = tp;
        tp__raw_saved = 1;
    } else {
        tp__raw_saved = 0;
        tp__raw_client = NULL;
    }
    sigprocmask(SIG_SETMASK, &old, NULL);
}
#endif

static void tp__enter_raw(termpaper_t *tp) {
#if TP_WINDOWS
    DWORD mode;
    if (tp__GetFileType(tp->in) != FILE_TYPE_CHAR || !tp__GetConsoleMode(tp->in, &mode)) return;
    if (!tp->raw) tp->old_mode = mode;
    /* VT input on: without it the console turns mouse reports (ESC [ < ...) into MOUSE_EVENT
       records, which a raw read never sees. */
    mode &= ~(DWORD)(ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT);
    /* Processed input off while a first-focus page takes keys: Ctrl+C is a key (0x03), not a CTRL_C_EVENT. As it
       was otherwise. */
    mode = (mode & ~(DWORD)ENABLE_PROCESSED_INPUT) | (tp->signals_off ? 0 : (tp->old_mode & ENABLE_PROCESSED_INPUT));
    /* A legacy console refuses VT input: line input and echo still go off. */
    if (!tp__SetConsoleMode(tp->in, mode | TP__ENABLE_VIRTUAL_TERMINAL_INPUT)) tp__SetConsoleMode(tp->in, mode);
    tp__note_raw(tp, 1);
#else
    struct termios t;
    if (!isatty(STDIN_FILENO) || tcgetattr(STDIN_FILENO, &t) != 0) return;
    if (!tp->raw) tp->old_termios = t;
    t.c_lflag &= ~(tcflag_t)(ICANON | ECHO);  /* signals kept, unless a first-focus page takes keys: */
    /* ISIG off then, so Ctrl+C, Ctrl+Z and Ctrl+\ are bytes; as it was otherwise. */
    t.c_lflag = (t.c_lflag & ~(tcflag_t)ISIG) | (tp->signals_off ? 0 : (tp->old_termios.c_lflag & (tcflag_t)ISIG));
    t.c_cc[VMIN] = 1;
    t.c_cc[VTIME] = 0;
    tcsetattr(STDIN_FILENO, TCSANOW, &t);
    tp__note_raw(tp, 1, &t);
#endif
    tp->raw = 1;
}

static void tp__restore(termpaper_t *tp) {
    /* A program reading keys keeps raw mode without a scope, until close (termpaper_on_input). */
    if (!tp->raw || (tp->input_cb && !tp->closed)) return;
#if TP_WINDOWS
    tp__SetConsoleMode(tp->in, tp->old_mode);
    tp__note_raw(tp, 0);
#else
    tcsetattr(STDIN_FILENO, TCSADRAIN, &tp->old_termios);
    tp__note_raw(tp, 0, NULL);
#endif
    tp->raw = 0;
}

static void tp__push_sent(termpaper_t *tp) {
    if (tp->n_sent >= TP_MAX_SENT) {  /* the oldest go: an hr naming one rebuilds (RFC 6.5) */
        memmove(tp->sent, tp->sent + 1, (tp->n_sent - 1) * sizeof *tp->sent);
        tp->n_sent--;
    }
    if (tp->n_sent == tp->cap_sent) {
        size_t cap = tp->cap_sent ? tp->cap_sent * 2 : 32;
        void *grown = realloc(tp->sent, cap * sizeof *tp->sent);
        if (!grown) return;
        tp->sent = (char (*)[17])grown;
        tp->cap_sent = cap;
    }
    char *hex = tp->sent[tp->n_sent++];
    uint64_t h = tp->hash;
    for (int i = 15; i >= 0; i--, h >>= 4) hex[i] = "0123456789abcdef"[h & 15];
    hex[16] = 0;
}

/* One body. A body built from tp->k is built inside the caller's frame (tp__hold), after a Ctrl+Z is taken. */
static void tp__write_body(termpaper_t *tp, const char *body, int hashed) {
    tp__hold(tp);
    fputs("\x1b]1338;", tp->out);
    fputs(body, tp->out);
    fputc('\a', tp->out);
    if (hashed) {
        tp->hash = termpaper_fnv(tp->hash, body, strlen(body));
        tp__push_sent(tp);
    }
    tp__unhold(tp);
}

static void tp__line_feeds(termpaper_t *tp, long rows) {
    for (long i = 0; i < rows; i++) fputc('\n', tp->out);
    fflush(tp->out);
}

/* One message, in parts of TP_PART_BUDGET, in one frame; later parts carry only k and the routing keys.
   0 if there is no scope to send it in. */
static int tp__send_parts(termpaper_t *tp, const char *cmd, const char *keys, const char *routing, const char *b64) {
    size_t total = b64 ? strlen(b64) : 0;
    size_t head = strlen(cmd) + sizeof tp->k + strlen(keys) + strlen(routing) + 16;
    char *body = (char *)malloc(head + (total < TP_PART_BUDGET ? total : TP_PART_BUDGET) + 1);
    if (!body) return 0;
    tp__hold(tp);
    if (!tp->k[0]) {
        tp__unhold(tp);
        free(body);
        return 0;
    }
    if (!b64) {
        snprintf(body, head, "%s;k=%s%s", cmd, tp->k, keys);
        tp__write_body(tp, body, tp->interactive);
    } else {
        size_t off = 0;
        int first = 1;
        do {
            size_t n = total - off > TP_PART_BUDGET ? TP_PART_BUDGET : total - off;
            int more = off + n < total;
            int len = snprintf(body, head, "%s;k=%s%s%s%s:", cmd, tp->k, first ? keys : routing, first ? "" : ";q", more ? ";p" : "");
            memcpy(body + len, b64 + off, n);
            body[len + n] = '\0';
            tp__write_body(tp, body, tp->interactive);
            off += n;
            first = 0;
        } while (off < total);
    }
    tp__unhold(tp);
    free(body);
    return 1;
}

static void tp__cache_put(termpaper_t *tp, const char *id, const char *cmd, const char *keys, const char *routing, const char *b64, int rows) {
    tp__entry *e = NULL;
    for (size_t i = 0; i < tp->n_cache; i++) {
        if (strcmp(tp->cache[i].id, id) == 0) {
            e = &tp->cache[i];
            free(e->keys); free(e->routing); free(e->b64);
            break;
        }
    }
    if (!e) {
        if (tp->n_cache == tp->cap_cache) {
            size_t cap = tp->cap_cache ? tp->cap_cache * 2 : 8;
            void *grown = realloc(tp->cache, cap * sizeof *tp->cache);
            if (!grown) return;
            tp->cache = (tp__entry *)grown;
            tp->cap_cache = cap;
        }
        e = &tp->cache[tp->n_cache++];
        snprintf(e->id, sizeof e->id, "%s", id);
    }
    snprintf(e->cmd, sizeof e->cmd, "%s", cmd);
    e->keys = tp__strdup(keys);
    e->routing = tp__strdup(routing);
    e->b64 = tp__strdup(b64);
    e->rows = rows;
}

static void tp__cache_drop(termpaper_t *tp, const char *id) {
    for (size_t i = 0; i < tp->n_cache; i++) {
        if (strcmp(tp->cache[i].id, id) == 0) {
            free(tp->cache[i].keys); free(tp->cache[i].routing); free(tp->cache[i].b64);
            memmove(&tp->cache[i], &tp->cache[i + 1], (tp->n_cache - i - 1) * sizeof *tp->cache);
            tp->n_cache--;
            return;
        }
    }
}

#ifdef TERMPAPER_USE_ZLIB
static unsigned char *tp__gzip(const unsigned char *data, size_t len, size_t *out_len) {
    z_stream s;
    unsigned char *out;
    uLong cap;
    memset(&s, 0, sizeof s);
    if (deflateInit2(&s, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY) != Z_OK) return NULL;
    cap = deflateBound(&s, (uLong)len);
    out = (unsigned char *)malloc(cap);
    if (!out) { deflateEnd(&s); return NULL; }
    s.next_in = (Bytef *)data; s.avail_in = (uInt)len;
    s.next_out = out; s.avail_out = (uInt)cap;
    if (deflate(&s, Z_FINISH) != Z_STREAM_END) { free(out); deflateEnd(&s); return NULL; }
    *out_len = s.total_out;
    deflateEnd(&s);
    return out;
}
#endif

static void tp__message(termpaper_t *tp, const char *cmd, const char *keys, const char *routing,
                        const unsigned char *data, size_t len, const char *cache_id, int rows) {
    /* The keys, and ";z" when compressed: sized to fit, never cut. */
    size_t keycap = strlen(keys) + sizeof ";z";
    char *keybuf = (char *)malloc(keycap);
    char *b64 = NULL;
    int zipped = 0;
    if (!keybuf) return;
    if (data) {
#ifdef TERMPAPER_USE_ZLIB
        if (len > TP_COMPRESS) {
            size_t zlen = 0;
            unsigned char *z = tp__gzip(data, len, &zlen);
            if (z) { b64 = tp__b64_encode(z, zlen); free(z); zipped = b64 != NULL; }
        }
#endif
        if (!b64) b64 = tp__b64_encode(data, len);
        if (!b64) { free(keybuf); return; }
    }
    snprintf(keybuf, keycap, "%s%s", keys, zipped ? ";z" : "");
    if (cache_id) tp__cache_put(tp, cache_id, cmd, keybuf, routing, b64, rows);
    /* The message, then `rows` line feeds (content), in one frame. With no scope only the rows go out (they
       keep the program's layout), except after a Ctrl+Z ended it or while a rebuild runs: the rebuild's
       replay makes them. */
    tp__hold(tp);
    if (!tp->k[0] && (tp->resumed || tp->rebuilding)) {
        tp->rows_owed += rows;
    } else {
        tp__send_parts(tp, cmd, keybuf, routing, b64);
        tp__line_feeds(tp, rows);
    }
    tp__unhold(tp);
    free(b64);
    free(keybuf);
}

/* ---- blobs (RFC 9.9) -------------------------------------------------------- */

static void tp__dispatch(termpaper_t *tp, char kind, unsigned item, const char *name, const char *data);

#define TP__BLOB_CHUNK (TP_PART_BUDGET / 4 * 3)  /* bytes per bl part: TP_PART_BUDGET Base64 characters */

static int tp__held_has(const termpaper_t *tp, const char *h) {
    for (size_t i = 0; i < tp->n_held; i++) if (strcmp(tp->held[i], h) == 0) return 1;
    return 0;
}

static void tp__held_add(termpaper_t *tp, const char *h) {
    if (strlen(h) != 22 || tp__held_has(tp, h)) return;
    if (tp->n_held == tp->cap_held) {
        size_t cap = tp->cap_held ? tp->cap_held * 2 : 16;
        void *grown = realloc(tp->held, cap * sizeof *tp->held);
        if (!grown) return;
        tp->held = (char (*)[23])grown;
        tp->cap_held = cap;
    }
    snprintf(tp->held[tp->n_held++], 23, "%s", h);
}

static void tp__held_remove(termpaper_t *tp, const char *h) {
    for (size_t i = 0; i < tp->n_held; i++) {
        if (strcmp(tp->held[i], h) != 0) continue;
        memmove(tp->held + i, tp->held + i + 1, (tp->n_held - i - 1) * sizeof *tp->held);
        tp->n_held--;
        return;
    }
}

/* An sr's bh: what the terminal holds under our token now. NULL: nothing. */
static void tp__held_parse(termpaper_t *tp, const char *bh) {
    tp->n_held = 0;
    while (bh && *bh) {
        const char *comma = strchr(bh, ',');
        size_t n = comma ? (size_t)(comma - bh) : strlen(bh);
        if (n == 22) {
            char h[23];
            memcpy(h, bh, 22);
            h[22] = '\0';
            tp__held_add(tp, h);
        }
        bh += n + (comma ? 1 : 0);
    }
}

/* A new scope: the terminal holds what its sr listed, and no be has been answered in it yet. */
static void tp__blobs_new_scope(termpaper_t *tp, const char *bh) {
    tp__held_parse(tp, bh);
    for (size_t i = 0; i < tp->n_blobs; i++) tp->blobs[i].answered[0] = '\0';
}

/* The UTF-8 character at p: its code point, and *len its bytes; U+FFFD for a byte that does not start one. */
static unsigned long tp__utf8_get(const unsigned char *p, int *len) {
    int n = p[0] < 0x80 ? 1 : p[0] >= 0xC2 && p[0] <= 0xDF ? 2 : p[0] >= 0xE0 && p[0] <= 0xEF ? 3 : p[0] >= 0xF0 && p[0] <= 0xF4 ? 4 : 0;
    unsigned long u = n == 1 ? p[0] : n ? (unsigned long)(p[0] & (0x7F >> n)) : 0;
    for (int k = 1; k < n; k++) {
        if ((p[k] & 0xC0) != 0x80) { n = 0; break; }
        u = u << 6 | (p[k] & 0x3F);
    }
    if (n == 0 || (n == 3 && (u < 0x800 || (u >= 0xD800 && u <= 0xDFFF))) || (n == 4 && (u < 0x10000 || u > 0x10FFFF))) {
        *len = 1;
        return 0xFFFD;
    }
    *len = n;
    return u;
}

/* `s` (UTF-8) as a JSON string, quotes included, escaped as Python's json.dumps escapes it (ensure_ascii: every
   character past ASCII as \uXXXX), into `out` (cap bytes, NUL-ended; NULL to measure). Its length, as snprintf. */
static size_t tp__json_quote(char *out, size_t cap, const char *s) {
    const unsigned char *p = (const unsigned char *)s;
    char esc[16];
    size_t o = 0;
#define TP__PUT(text) do { const char *t_ = (text); for (; *t_; t_++, o++) if (o + 1 < cap) out[o] = *t_; } while (0)
    TP__PUT("\"");
    while (*p) {
        int n;
        unsigned long u = tp__utf8_get(p, &n);
        p += n;
        if (u == '"') TP__PUT("\\\"");
        else if (u == '\\') TP__PUT("\\\\");
        else if (u == '\n') TP__PUT("\\n");
        else if (u == '\r') TP__PUT("\\r");
        else if (u == '\t') TP__PUT("\\t");
        else if (u == '\b') TP__PUT("\\b");
        else if (u == '\f') TP__PUT("\\f");
        else if (u >= 0x20 && u < 0x80) { esc[0] = (char)u; esc[1] = '\0'; TP__PUT(esc); }
        else if (u < 0x10000) { snprintf(esc, sizeof esc, "\\u%04x", (unsigned)(u & 0xFFFF)); TP__PUT(esc); }
        else {
            u -= 0x10000;
            snprintf(esc, sizeof esc, "\\u%04x\\u%04x", (unsigned)(0xD800 + ((u >> 10) & 0x3FF)),
                     (unsigned)(0xDC00 + (u & 0x3FF)));
            TP__PUT(esc);
        }
    }
    TP__PUT("\"");
#undef TP__PUT
    if (cap) out[o < cap ? o : cap - 1] = '\0';
    return o;
}

static void tp__blob_remove(termpaper_t *tp, size_t i) {
    free(tp->blobs[i].path);
    free(tp->blobs[i].data);
    memmove(tp->blobs + i, tp->blobs + i + 1, (tp->n_blobs - i - 1) * sizeof *tp->blobs);
    tp->n_blobs--;
}

/* Give a blob up: forget it, then fire blob-error on its canvas with {"name", key: value}. */
static void tp__blob_give_up(termpaper_t *tp, size_t i, const char *key, const char *value) {
    char name[140], text[140], json[320];
    unsigned v = (unsigned)tp->blobs[i].v;
    tp__json_quote(name, sizeof name, tp->blobs[i].name);
    tp__json_quote(text, sizeof text, value);
    snprintf(json, sizeof json, "{\"name\":%s,\"%s\":%s}", name, key, text);
    tp__blob_remove(tp, i);
    tp__dispatch(tp, 'v', v, "blob-error", json);
}

/* The blob's hash as its source is now. A file is hashed again only when its size or mtime changed. */
static int tp__blob_rehash(tp__blob *b, int force) {
    tp__stat_t st;
    if (!b->path) {
        if (force || !b->h[0]) termpaper_blob_hash(b->data, b->len, b->h);
        return 1;
    }
    if (tp__stat(b->path, &st) != 0) return 0;
    if (!force && b->h[0] && (long long)st.st_size == b->size && (long long)st.st_mtime == b->mtime) return 1;
    return tp__file_hash(b->path, b->h, &b->size, &b->mtime);
}

static void tp__beat(termpaper_t *tp);

/* One bl part in scope k: `keys` (all of them on the first part, k, v and n on later ones), q on every part
   but the first (`cont`), p when more follow. 0, and nothing sent, if a Ctrl+Z ended that scope. */
static int tp__blob_part(termpaper_t *tp, const char *k, char *body, size_t cap, const char *keys, const unsigned char *data, size_t len, int cont, int more) {
    int n;
    tp__hold(tp);
    if (strcmp(tp->k, k) != 0) { tp__unhold(tp); return 0; }
    n = snprintf(body, cap, "bl;k=%s%s%s%s:", k, keys, cont ? ";q" : "", more ? ";p" : "");
    tp__b64_put(data, len, body + n);
    tp__write_body(tp, body, tp->interactive);
    tp__unhold(tp);
    return 1;
}

/* bl with data in scope k, part by part as it is read: a file is never held whole. 0 if the file could
   not be read; a transfer already begun is then ended with an empty final part, which the terminal
   drops. -1 if a Ctrl+Z ended the scope part way: the resume's replay sends the blob again. */
static int tp__blob_stream(termpaper_t *tp, const char *k, const tp__blob *b, const char *keys, const char *routing) {
    size_t cap = strlen(k) + strlen(keys) + 20 + TP_PART_BUDGET + 1;
    char *body = (char *)malloc(cap);
    unsigned char *buf[2] = { NULL, NULL };
    const unsigned char *cur = b->data;
    size_t ncur = 0, off = 0;
    FILE *f = NULL;
    int ok = 0, sent = 0, error = 0, which = 0, cut = 0;
    if (!body) return 0;
    if (!b->path) {
        ncur = b->len < TP__BLOB_CHUNK ? b->len : TP__BLOB_CHUNK;
        off = ncur;
        ok = 1;
    } else if ((f = tp__fopen(b->path, "rb")) != NULL && (buf[0] = (unsigned char *)malloc(TP__BLOB_CHUNK)) != NULL
               && (buf[1] = (unsigned char *)malloc(TP__BLOB_CHUNK)) != NULL) {
        tp->file_reads++;
        ncur = tp__fread(buf[0], TP__BLOB_CHUNK, f, &error);
        cur = buf[0];
        ok = !error;
    }
    while (ok) {
        const unsigned char *next;
        size_t nnext;
        if (!b->path) {
            next = b->data + off;
            nnext = b->len - off < TP__BLOB_CHUNK ? b->len - off : TP__BLOB_CHUNK;
            off += nnext;
        } else {
            /* read one part ahead, to know whether this one is the last */
            which ^= 1;
            next = buf[which];
            nnext = ncur == TP__BLOB_CHUNK ? tp__fread(buf[which], TP__BLOB_CHUNK, f, &error) : 0;
            if (error) { ok = 0; break; }
        }
        /* A long stream beats between its parts on the poll loop's schedule, so the scope does not
           lapse mid-transfer (parts are matched by k, v and n, RFC 3.6). */
        if (sent && tp->interactive && tp__now_ms() - tp->last_beat >= TP_HEARTBEAT_MS) tp__beat(tp);
        if (!tp__blob_part(tp, k, body, cap, sent ? routing : keys, cur, ncur, sent, nnext > 0)) { cut = 1; break; }
        sent = 1;
        if (nnext == 0) break;
        cur = next;
        ncur = nnext;
    }
    if (!ok && sent) tp__blob_part(tp, k, body, cap, routing, NULL, 0, 1, 0);
    fflush(tp->out);
    if (f) fclose(f);
    free(buf[0]);
    free(buf[1]);
    free(body);
    return cut ? -1 : ok;
}

/* bl: by reference when the terminal holds the hash, else with data (never gzipped: media is compressed
   already). `refused`: the hash a be refused, when this is the answer to it: hashed again and sent with
   data, and that hash is remembered as answered (spec 1.4: at most one be per name and hash refused).
   NULL otherwise. Does nothing while there is no scope; a replay sends the blob then. May give the
   blob up. */
static void tp__blob_send(termpaper_t *tp, size_t i, const char *refused) {
    int answer = refused != NULL;
    tp__blob *b = &tp->blobs[i];
    char keys[320], routing[96], k[sizeof tp->k];
    int streamed;
    tp__hold(tp);  /* takes a Ctrl+Z that ended the scope */
    snprintf(k, sizeof k, "%s", tp->k);
    tp__unhold(tp);
    if (!k[0]) return;
    if (!tp__blob_rehash(b, answer)) { tp__blob_give_up(tp, i, "error", "cannot read the file"); return; }
    snprintf(keys, sizeof keys, ";v=%d;n=%s;h=%s%s%s", b->v, b->name, b->h, b->mime[0] ? ";t=" : "", b->mime);
    snprintf(routing, sizeof routing, ";v=%d;n=%s", b->v, b->name);
    if (!answer) {
        b->answered[0] = '\0';
        if (tp__held_has(tp, b->h)) {
            tp__send_parts(tp, "bl", keys, routing, NULL);
            return;
        }
    }
    streamed = tp__blob_stream(tp, k, b, keys, routing);
    if (streamed == 0) { tp__blob_give_up(tp, i, "error", "cannot read the file"); return; }
    if (streamed < 0) return;
    tp__held_add(tp, b->h);
    if (answer) snprintf(b->answered, sizeof b->answered, "%s", refused);
}

/* Canvas v's blobs, after its cv in a rebuild (spec 5.1). */
static void tp__blob_replay(termpaper_t *tp, int v) {
    for (size_t i = 0; i < tp->n_blobs;) {
        size_t before = tp->n_blobs;
        if (tp->blobs[i].v == v) tp__blob_send(tp, i, NULL);
        if (tp->n_blobs == before) i++;
    }
}

static void tp__blob_forget_canvas(termpaper_t *tp, int v) {
    for (size_t i = 0; i < tp->n_blobs;) {
        if (tp->blobs[i].v == v) tp__blob_remove(tp, i);
        else i++;
    }
}

/* be: the terminal lacks the hash, or the data did not match it. Answered with data, hashed again;
   refused again right after that answer (spec 1.4), the blob is given up. */
static void tp__blob_refused(termpaper_t *tp, const char *be_name, const char *be_h) {
    char name[65], h[23];  /* copies: a blob-error listener may read input, which reuses the frame */
    if (!be_name || !be_h || strlen(be_name) >= sizeof name || strlen(be_h) != 22) return;
    snprintf(name, sizeof name, "%s", be_name);
    snprintf(h, sizeof h, "%s", be_h);
    tp__held_remove(tp, h);
    for (size_t i = 0; i < tp->n_blobs;) {
        size_t before = tp->n_blobs;
        tp__blob *b = &tp->blobs[i];
        if (strcmp(b->name, name) == 0 && strcmp(b->h, h) == 0) {
            if (strcmp(b->answered, h) == 0) tp__blob_give_up(tp, i, "hash", h);
            else tp__blob_send(tp, i, h);
        }
        if (tp->n_blobs == before) i++;
    }
}

/* A slot for canvas v's blob `name`, replacing any earlier one. */
static tp__blob *tp__blob_slot(termpaper_t *tp, int v, const char *name, const char *mime) {
    tp__blob *b = NULL;
    for (size_t i = 0; i < tp->n_blobs; i++) {
        if (tp->blobs[i].v == v && strcmp(tp->blobs[i].name, name) == 0) {
            b = &tp->blobs[i];
            free(b->path);
            free(b->data);
            break;
        }
    }
    if (!b) {
        if (tp->n_blobs == tp->cap_blobs) {
            size_t cap = tp->cap_blobs ? tp->cap_blobs * 2 : 8;
            void *grown = realloc(tp->blobs, cap * sizeof *tp->blobs);
            if (!grown) return NULL;
            tp->blobs = (tp__blob *)grown;
            tp->cap_blobs = cap;
        }
        b = &tp->blobs[tp->n_blobs++];
    }
    memset(b, 0, sizeof *b);
    b->v = v;
    snprintf(b->name, sizeof b->name, "%s", name);
    snprintf(b->mime, sizeof b->mime, "%s", mime ? mime : "");
    return b;
}

/* A key value of at most `max` characters (RFC 3.1's value grammar). */
static int tp__value_ok(const char *s, size_t max) {
    return strlen(s) <= max && tp__value_grammar(s);
}

/* A blob name: 1-64 of 0-9 A-Z a-z . _ - (RFC 9.9). The terminal echoes it in be, into stdin. */
static int tp__blob_name_ok(const char *s) {
    size_t n = strlen(s);
    return n >= 1 && n <= 64 && strspn(s, "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz._-") == n;
}

static int tp__blob_args_ok(const termpaper_t *tp, int v, const char *name, const char *mime) {
    return tp && tp->interactive && name && tp__blob_name_ok(name) && (!mime || tp__value_ok(mime, 127)) && v >= 0 && v <= 65535;
}

void termpaper_blob_file(termpaper_t *tp, int v, const char *name, const char *path, const char *mime) {
    tp__blob *b;
    if (!tp__blob_args_ok(tp, v, name, mime) || !path || !(b = tp__blob_slot(tp, v, name, mime))) return;
    if (!(b->path = tp__strdup(path))) { tp__blob_remove(tp, (size_t)(b - tp->blobs)); return; }
    tp__blob_send(tp, (size_t)(b - tp->blobs), NULL);
}

void termpaper_blob_bytes(termpaper_t *tp, int v, const char *name, const void *data, size_t len, const char *mime) {
    tp__blob *b;
    if (!tp__blob_args_ok(tp, v, name, mime) || (!data && len) || !(b = tp__blob_slot(tp, v, name, mime))) return;
    if (!(b->data = (unsigned char *)malloc(len ? len : 1))) { tp__blob_remove(tp, (size_t)(b - tp->blobs)); return; }
    if (len) memcpy(b->data, data, len);
    b->len = len;
    tp__blob_send(tp, (size_t)(b - tp->blobs), NULL);
}

static void tp__fill_metadata(termpaper_metadata_t *m, const termpaper_kv_t *kv, int n) {
    const char *v;
    memset(m, 0, sizeof *m);
    if ((v = tp__kv(kv, n, "r"))) m->rows = atoi(v);
    if ((v = tp__kv(kv, n, "c"))) m->cols = atoi(v);
    if ((v = tp__kv(kv, n, "wh"))) m->height_px = atoi(v);
    if ((v = tp__kv(kv, n, "ww"))) m->width_px = atoi(v);
    if ((v = tp__kv(kv, n, "cw"))) m->cell_width = atof(v);
    if ((v = tp__kv(kv, n, "ch"))) m->cell_height = atof(v);
    if ((v = tp__kv(kv, n, "dpr"))) m->dpr = atof(v);
    if ((v = tp__kv(kv, n, "cs"))) m->consent = v[0];
    if ((v = tp__kv(kv, n, "v"))) m->version = atoi(v);
    if ((v = tp__kv(kv, n, "f"))) snprintf(m->features, sizeof m->features, "%s", v);
}

static void tp__dispatch(termpaper_t *tp, char kind, unsigned item, const char *name, const char *data) {
    for (int i = 0; i < tp->n_listeners; i++) {
        tp__listener *l = &tp->listeners[i];
        if (l->kind == kind && (l->item == TERMPAPER_ANY || l->item == item) && strcmp(l->name, name) == 0) l->cb(item, name, data, l->ctx);
    }
}

/* ---- input to pages (RFC 7.4) ---------------------------------------------------- */

/* An event offered to a page with a filter, from its ie until it is settled: in tp->inputs (in order) until
   then, and in tp->tickets while the program holds it as a ticket. Freed when in neither. */
struct termpaper_ticket {
    termpaper_input_t ev;
    char *strings;                 /* ev's strings, in one buffer */
    int answered, claimed;
    int typed_default;             /* a key the page left, or routed to the console: typed if not taken */
    int taken;                     /* 0 the library's, 1 an on_claimed callback's, 2 a ticket's */
    int in_inputs, in_tickets;
    termpaper_claimed_cb cb;
    void *ctx;
};

static void tp__input_free(struct termpaper_ticket *r) {
    if (!r || r->in_inputs || r->in_tickets) return;
    free(r->strings);
    free(r);
}

/* A JSON string's text (the quotes at `s` and `s + len - 1`), decoded into `out` as UTF-8; its length. A
   decoded string is never longer than its JSON. */
static size_t tp__json_unquote(const char *s, size_t len, char *out) {
    size_t o = 0;
    if (len < 2 || s[0] != '"') { out[0] = '\0'; return 0; }
    for (size_t i = 1; i + 1 < len; i++) {
        char c = s[i];
        if (c != '\\' || i + 2 >= len) { out[o++] = c; continue; }
        c = s[++i];
        switch (c) {
        case 'b': out[o++] = '\b'; break;
        case 'f': out[o++] = '\f'; break;
        case 'n': out[o++] = '\n'; break;
        case 'r': out[o++] = '\r'; break;
        case 't': out[o++] = '\t'; break;
        case 'u': {
            const char *end = s + len - 1;  /* the closing quote */
            long cp = tp__json_hex(s + i, end), lo;
            if (cp < 0) { out[o++] = '?'; break; }
            i += 4;
            /* a surrogate pair: \uD83D\uDE00 is U+1F600 */
            if (cp >= 0xD800 && cp <= 0xDBFF && end - (s + i) > 2 && s[i + 1] == '\\' && s[i + 2] == 'u'
                && (lo = tp__json_hex(s + i + 2, end)) >= 0xDC00 && lo <= 0xDFFF) {
                cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                i += 6;
            }
            o += (size_t)tp__utf8_put((unsigned long)cp, (unsigned char *)out + o);
            break;
        }
        default: out[o++] = c; break;  /* \" \\ \/ */
        }
    }
    out[o] = '\0';
    return o;
}

/* A member of the event's JSON as a string, into `buf` (moved past it). */
static const char *tp__input_string(const char *json, const char *name, char **buf, size_t *len_out) {
    const char *s;
    size_t len;
    char *at = *buf;
    size_t n = 0;
    if (termpaper_json_member(json, name, &s, &len) && len >= 2 && s[0] == '"') n = tp__json_unquote(s, len, at);
    else at[0] = '\0';
    *buf += n + 1;
    if (len_out) *len_out = n;
    return at;
}
static void tp__input_flush(termpaper_t *tp);

static int tp__signal_char(char c) { return c == '\x03' || c == '\x1a' || c == '\x1c'; }

/* Ctrl+C, Ctrl+Z or Ctrl+\ as a terminal types them: offered like any key; one no page keeps the client raises
   (tp__raise_key) rather than type it (RFC 7.4). */
static int tp__signal_key(const termpaper_input_t *ev) {
    return ev->typed_len == 1 && tp__signal_char(ev->typed[0]);
}

/* What the system would have done with a signal key no page kept, done here. POSIX: SIGINT (Ctrl+C), SIGTSTP
   (Ctrl+Z) or SIGQUIT (Ctrl+\) to the process group, as the tty sends it. Windows: a CTRL_C_EVENT to the
   console's processes for Ctrl+C (the client's own handler ends termpaper_run); Ctrl+Z and Ctrl+\ are no signals
   there, and are typed. 1 if raised. */
#ifdef TERMPAPER_TEST_RAISE
#  define tp__raise_key(tp, c) TERMPAPER_TEST_RAISE(tp, c)
#else
static int tp__raise_key(termpaper_t *tp, char c) {
    (void)tp;
#if TP_WINDOWS
    if (c != '\x03') return 0;
    return GenerateConsoleCtrlEvent(CTRL_C_EVENT, 0) ? 1 : 0;
#else
    int sig = c == '\x03' ? SIGINT : c == '\x1a' ? SIGTSTP : c == '\x1c' ? SIGQUIT : 0;
    if (!sig) return 0;
    kill(0, sig);
    return 1;
#endif
}
#endif

/* The signals are the client's while a first-focus page takes keys and a scope is open; the system's otherwise. */
static void tp__update_signals(termpaper_t *tp) {
    int off = tp->n_key_pages > 0 && tp->interactive && tp->available && !tp->closed;
    if (off == tp->signals_off) return;
    tp->signals_off = off;
    if (tp->raw) tp__enter_raw(tp);
}

static void tp__key_page_set(termpaper_t *tp, char kind, unsigned id, int on) {
    for (size_t i = 0; i < tp->n_key_pages; i++) {
        if (tp->key_pages[i].kind != kind || tp->key_pages[i].id != id) continue;
        if (!on) tp->key_pages[i] = tp->key_pages[--tp->n_key_pages];
        return;
    }
    if (!on) return;
    if (tp->n_key_pages == tp->cap_key_pages) {
        size_t cap = tp->cap_key_pages ? tp->cap_key_pages * 2 : 8;
        tp__key_page *grown = (tp__key_page *)realloc(tp->key_pages, cap * sizeof *grown);
        if (!grown) return;
        tp->key_pages = grown;
        tp->cap_key_pages = cap;
    }
    tp->key_pages[tp->n_key_pages].kind = kind;
    tp->key_pages[tp->n_key_pages].id = id;
    tp->n_key_pages++;
}

/* The page's answer, or the route that kept the event from it: callbacks first, then keys typed in order. */
static void tp__input_settle(termpaper_t *tp, struct termpaper_ticket *r, int claimed, int typed) {
    if (r->answered) return;
    r->answered = 1;
    r->claimed = claimed;
    r->typed_default = typed;
    if (r->taken == 1 && r->cb) {
        tp->in_callback++;
        r->cb(tp, &r->ev, claimed, r->ctx);
        tp->in_callback--;
    }
    tp__input_flush(tp);
}

/* Settled events leave the queue; a key waiting for its page holds back the keys after it, which are typed
   once it is settled. */
static void tp__input_flush(termpaper_t *tp) {
    size_t i = 0;
    while (i < tp->n_inputs) {
        struct termpaper_ticket *r = tp->inputs[i];
        if (!r->answered) {
            if (r->ev.kind == TERMPAPER_INPUT_KEY) break;
            i++;
            continue;
        }
        memmove(tp->inputs + i, tp->inputs + i + 1, (tp->n_inputs - i - 1) * sizeof *tp->inputs);
        tp->n_inputs--;
        r->in_inputs = 0;
        /* A signal key (Ctrl+C, Ctrl+Z, Ctrl+\) left by the page or routed to the console does what the system would
           have done (RFC 7.4): raised, not typed. */
        if (r->ev.kind == TERMPAPER_INPUT_KEY && !r->taken && r->typed_default
            && !(tp__signal_key(&r->ev) && tp__raise_key(tp, r->ev.typed[0]))) termpaper_input_type(tp, &r->ev);
        tp__input_free(r);
    }
}

/* The scope ended (a rebuild, close): what waits for a page's answer gets none. Keys are typed. */
static void tp__input_settle_all(termpaper_t *tp) {
    for (size_t i = 0; i < tp->n_inputs; i++) {
        struct termpaper_ticket *r = tp->inputs[i];
        if (!r->answered) {
            tp__input_settle(tp, r, 0, 1);
            i = (size_t)-1;  /* settling flushed the queue: look again from its start */
        }
    }
}

static tp__filter *tp__filter_of(termpaper_t *tp, char kind, unsigned id) {
    for (size_t i = 0; i < tp->n_filters; i++) if (tp->filters[i].kind == kind && tp->filters[i].id == id) return &tp->filters[i];
    return NULL;
}

/* A page's filter, kept for the events to come; cb NULL forgets it. */
static void tp__filter_set(termpaper_t *tp, char kind, unsigned id, termpaper_input_filter_cb cb, void *ctx) {
    tp__filter *f = tp__filter_of(tp, kind, id);
    if (!cb) {
        if (f) *f = tp->filters[--tp->n_filters];
        return;
    }
    if (!f) {
        if (tp->n_filters == tp->cap_filters) {
            size_t cap = tp->cap_filters ? tp->cap_filters * 2 : 8;
            tp__filter *grown = (tp__filter *)realloc(tp->filters, cap * sizeof *grown);
            if (!grown) return;
            tp->filters = grown;
            tp->cap_filters = cap;
        }
        f = &tp->filters[tp->n_filters++];
        f->kind = kind;
        f->id = id;
    }
    f->cb = cb;
    f->ctx = ctx;
}

/* fo, ac, rf and sk (RFC 7.4), only where they differ from the defaults; -1 for a bad focus or accepts. */
static int tp__input_keys(termpaper_t *tp, char kind, unsigned id, const termpaper_page_options_t *o, char *out, size_t cap) {
    static const char letters[] = "kmbw";
    termpaper_input_filter_cb filter = o && o->filter ? o->filter : tp->scope_filter;
    void *ctx = o && o->filter ? o->filter_ctx : tp->scope_filter_ctx;
    unsigned accepts = o ? o->accepts : 0;
    int focus = o ? o->focus : TERMPAPER_FOCUS_FIRST;
    int routed = filter && tp->interactive;
    int takes_keys, signals;
    size_t len = 0;
    out[0] = '\0';
    if ((focus != TERMPAPER_FOCUS_FIRST && focus != TERMPAPER_FOCUS_MODAL) || (accepts > TERMPAPER_INPUT_ALL && accepts != TERMPAPER_INPUT_NONE)) return -1;
    if (focus == TERMPAPER_FOCUS_MODAL) len += (size_t)snprintf(out + len, cap - len, ";fo=m");
    if (accepts == TERMPAPER_INPUT_NONE) {
        len += (size_t)snprintf(out + len, cap - len, ";ac=0");
    } else if (accepts && accepts != TERMPAPER_INPUT_ALL) {
        len += (size_t)snprintf(out + len, cap - len, ";ac=");
        for (int b = 0; b < 4; b++) if (accepts & (1u << b)) len += (size_t)snprintf(out + len, cap - len, "%c", letters[b]);
    }
    takes_keys = focus == TERMPAPER_FOCUS_FIRST && tp->interactive
                 && (accepts == 0 || (accepts != TERMPAPER_INPUT_NONE && (accepts & TERMPAPER_INPUT_KEY)));
    signals = takes_keys && o && o->signal_keys;
    if (routed) len += (size_t)snprintf(out + len, cap - len, ";rf");
    if (takes_keys && !signals) snprintf(out + len, cap - len, ";sk=0");  /* the system keeps them */
    tp__filter_set(tp, kind, id, routed ? filter : NULL, ctx);
    /* The system's Ctrl+C is off only for a page that asked for the signal keys (signal_keys). */
    tp__key_page_set(tp, kind, id, signals);
    tp__update_signals(tp);
    return 0;
}

/* ie: an event offered to a page with a filter. The filter routes it (ir); the page's answer comes as ia. */
static void tp__input_event(termpaper_t *tp, const termpaper_kv_t *kv, int n, const char *payload, char kind, unsigned item) {
    const char *seq = tp__kv(kv, n, "n"), *t = tp__kv(kv, n, "t");
    static const char kinds[] = "kmbw";
    const char *at;
    struct termpaper_ticket *r;
    char *json, *buf, keys[48];
    tp__filter *f;
    termpaper_route_t route = TERMPAPER_ROUTE_PAGE;
    if (!seq || !tp__is_decimal(seq) || !t || strlen(t) != 1 || !(at = strchr(kinds, t[0])) || !payload) return;
    json = (char *)malloc(strlen(payload) / 4 * 3 + 4);
    if (!json) return;
    json[tp__b64_decode(payload, (unsigned char *)json)] = '\0';
    r = (struct termpaper_ticket *)calloc(1, sizeof *r);
    if (r) r->strings = (char *)malloc(strlen(json) + 48);
    if (!r || !r->strings || tp__ws(json)[0] != '{') { free(json); if (r) free(r->strings); free(r); return; }
    buf = r->strings;
    r->ev.seq = (unsigned)strtoul(seq, NULL, 10);
    r->ev.item = item;
    r->ev.canvas = kind == 'v';
    r->ev.kind = 1 << (int)(at - kinds);
    r->ev.key = tp__input_string(json, "key", &buf, NULL);
    r->ev.code = tp__input_string(json, "code", &buf, NULL);
    r->ev.typed = tp__input_string(json, "typed", &buf, &r->ev.typed_len);
    r->ev.type = tp__input_string(json, "type", &buf, NULL);
    if (t[0] == 'k') r->ev.type = "key";
    if (t[0] == 'w') r->ev.type = "wheel";
    r->ev.alt = 1 == termpaper_json_bool(json, "alt");
    r->ev.ctrl = 1 == termpaper_json_bool(json, "ctrl");
    r->ev.shift = 1 == termpaper_json_bool(json, "shift");
    r->ev.meta = 1 == termpaper_json_bool(json, "meta");
    r->ev.repeat = 1 == termpaper_json_bool(json, "repeat");
    r->ev.x = termpaper_json_number(json, "x", 0);
    r->ev.y = termpaper_json_number(json, "y", 0);
    r->ev.button = (int)termpaper_json_number(json, "button", 0);
    r->ev.buttons = (int)termpaper_json_number(json, "buttons", 0);
    r->ev.texture = (int)termpaper_json_number(json, "t", -1);
    r->ev.dx = termpaper_json_number(json, "dx", 0);
    r->ev.dy = termpaper_json_number(json, "dy", 0);
    r->ev.mode = (int)termpaper_json_number(json, "mode", 0);
    free(json);
    if (tp->n_inputs == tp->cap_inputs) {
        size_t cap = tp->cap_inputs ? tp->cap_inputs * 2 : 16;
        struct termpaper_ticket **grown = (struct termpaper_ticket **)realloc(tp->inputs, cap * sizeof *grown);
        if (!grown) { free(r->strings); free(r); return; }
        tp->inputs = grown;
        tp->cap_inputs = cap;
    }
    tp->inputs[tp->n_inputs++] = r;
    r->in_inputs = 1;
    if ((f = tp__filter_of(tp, kind, item))) {
        tp->in_filter = r;
        tp->in_callback++;
        route = f->cb(tp, &r->ev, f->ctx);
        tp->in_callback--;
        tp->in_filter = NULL;
        if (route != TERMPAPER_ROUTE_CONSOLE && route != TERMPAPER_ROUTE_DROP) route = TERMPAPER_ROUTE_PAGE;
    }
    snprintf(keys, sizeof keys, ";n=%u;r=%c", r->ev.seq, "pcd"[route]);
    tp__message(tp, "ir", keys, "", NULL, 0, NULL, 0);
    if (route != TERMPAPER_ROUTE_PAGE) tp__input_settle(tp, r, 0, route == TERMPAPER_ROUTE_CONSOLE);
}

/* ia: the page claimed the event (y), left it (n), or did not answer in time or had gone (t). */
static void tp__input_answer(termpaper_t *tp, const termpaper_kv_t *kv, int n) {
    const char *seq = tp__kv(kv, n, "n"), *c = tp__kv(kv, n, "c");
    unsigned s;
    if (!seq || !tp__is_decimal(seq) || !c) return;
    s = (unsigned)strtoul(seq, NULL, 10);
    for (size_t i = 0; i < tp->n_inputs; i++) {
        struct termpaper_ticket *r = tp->inputs[i];
        if (r->ev.seq == s && !r->answered) {
            int claimed = strcmp(c, "y") == 0;
            tp__input_settle(tp, r, claimed, !claimed);
            return;
        }
    }
}

void termpaper_set_input_filter(termpaper_t *tp, termpaper_input_filter_cb cb, void *ctx) {
    if (!tp) return;
    tp->scope_filter = cb;
    tp->scope_filter_ctx = ctx;
}

int termpaper_on_claimed(termpaper_t *tp, const termpaper_input_t *ev, termpaper_claimed_cb cb, void *ctx) {
    struct termpaper_ticket *r = tp ? tp->in_filter : NULL;
    if (!r || !ev || ev != &r->ev || !cb) return -1;
    r->taken = 1;
    r->cb = cb;
    r->ctx = ctx;
    return 0;
}

termpaper_ticket_t *termpaper_input_take(termpaper_t *tp, const termpaper_input_t *ev) {
    struct termpaper_ticket *r = tp ? tp->in_filter : NULL;
    if (!r || !ev || ev != &r->ev || r->in_tickets) return NULL;
    if (tp->n_tickets == tp->cap_tickets) {
        size_t cap = tp->cap_tickets ? tp->cap_tickets * 2 : 8;
        struct termpaper_ticket **grown = (struct termpaper_ticket **)realloc(tp->tickets, cap * sizeof *grown);
        if (!grown) return NULL;
        tp->tickets = grown;
        tp->cap_tickets = cap;
    }
    tp->tickets[tp->n_tickets++] = r;
    r->in_tickets = 1;
    r->taken = 2;
    return r;
}

int termpaper_input_claimed(termpaper_t *tp, termpaper_ticket_t *t, int timeout_ms) {
    double deadline;
    if (!tp || !t) return -1;
    if (tp->in_callback) return -2;  /* it would wait on the poll that called it */
    deadline = tp__now_ms() + (timeout_ms > 0 ? timeout_ms : 0);
    for (;;) {
        if (t->answered) return t->claimed ? 1 : 0;
        if (tp->closed) return -1;
        termpaper_poll(tp);
        if (t->answered) return t->claimed ? 1 : 0;
        if (timeout_ms >= 0 && tp__now_ms() >= deadline) return -1;
        tp__sleep_ms(1);
    }
}

const termpaper_input_t *termpaper_ticket_event(const termpaper_ticket_t *t) {
    return t ? &t->ev : NULL;
}

void termpaper_ticket_free(termpaper_t *tp, termpaper_ticket_t *t) {
    if (!tp || !t || !t->in_tickets) return;
    for (size_t i = 0; i < tp->n_tickets; i++) {
        if (tp->tickets[i] != t) continue;
        tp->tickets[i] = tp->tickets[--tp->n_tickets];
        break;
    }
    t->in_tickets = 0;
    tp__input_free(t);  /* still queued: freed once settled */
}

void termpaper_input_type(termpaper_t *tp, const termpaper_input_t *ev) {
    if (!tp || !ev || ev->kind != TERMPAPER_INPUT_KEY || !tp->input_cb) return;
    for (size_t i = 0; i < ev->typed_len; i++) tp->input_cb(ev->typed[i], tp->input_ctx);
}

static void tp__heartbeat_reply(termpaper_t *tp, const termpaper_kv_t *kv, int n) {
    const char *f, *cs;
    int in_step = 0, allowed;
    if (!tp__has_flag(kv, n, "y")) { tp->want_rebuild = 1; return; }
    f = tp__kv(kv, n, "f");
    cs = tp__kv(kv, n, "cs");
    /* The match stays as the oldest entry: a second hr with the same f, nothing sent between, finds it again
       (RFC 6.5). Entries after it are messages still on their way. */
    if (f) {
        for (size_t i = 0; i < tp->n_sent; i++) {
            if (strcmp(tp->sent[i], f) == 0) {
                memmove(tp->sent, tp->sent + i, (tp->n_sent - i) * sizeof *tp->sent);
                tp->n_sent -= i;
                in_step = 1;
                break;
            }
        }
    }
    allowed = cs && cs[0] == 'y' && tp->consent != 'y';
    if (cs) tp->consent = cs[0];
    if (!in_step || allowed) tp->want_rebuild = 1;
}

static void tp__handle(termpaper_t *tp, char *body) {
    char *orig = tp__strdup(body);
    const char *cmd, *payload, *k, *h, *item;
    termpaper_kv_t kv[TP_MAX_KVS];
    int n = termpaper_parse(body, &cmd, kv, TP_MAX_KVS, &payload);
    unsigned index;
    if (n < 0 || !orig) { free(orig); return; }
    k = tp__kv(kv, n, "k");
    h = tp__kv(kv, n, "h");
    if (strcmp(cmd, "sr") == 0 || strcmp(cmd, "mr") == 0) {
        char want[24];
        if (strcmp(cmd, "sr") == 0) snprintf(want, sizeof want, "sr:%s", k ? k : "");
        else snprintf(want, sizeof want, "mr:%s", h ? h : "");
        if (tp->want[0] && strcmp(tp->want, want) == 0) {
            free(tp->reply);
            tp->reply = orig;
            tp->got = 1;
            return;
        }
        if (strcmp(cmd, "mr") == 0 && k && h && strcmp(k, tp->k) == 0) {
            for (int i = 0; i < tp->n_subs; i++) {
                if (strcmp(tp->subs[i].h, h) == 0) {
                    termpaper_metadata_t m;
                    tp__fill_metadata(&m, kv, n);
                    tp->subs[i].cb(&m, tp->subs[i].ctx);
                }
            }
        }
        free(orig);
        return;
    }
    free(orig);
    if (strcmp(cmd, "hr") == 0) tp->beat_waiting = 0;  /* read, whatever scope it is for */
    if (!k || !tp->k[0] || strcmp(k, tp->k) != 0) return;
    if (strcmp(cmd, "hr") == 0) { tp__heartbeat_reply(tp, kv, n); return; }
    if (strcmp(cmd, "er") == 0) {
        const char *c = tp__kv(kv, n, "c"), *e = tp__kv(kv, n, "e"), *it = tp__kv(kv, n, "i");
        if (!it) it = tp__kv(kv, n, "v");
        if (tp->error_cb && e) tp->error_cb(c ? c : "", e, it && tp__is_decimal(it) ? strtol(it, NULL, 10) : -1, tp->error_ctx);
        return;
    }
    if (strcmp(cmd, "be") == 0) { tp__blob_refused(tp, tp__kv(kv, n, "n"), h); return; }
    {
        char kind = 'i';
        item = tp__kv(kv, n, "i");
        if (!item) { item = tp__kv(kv, n, "v"); kind = 'v'; }
        if (strcmp(cmd, "ia") == 0) { tp__input_answer(tp, kv, n); return; }
        if (!item || !tp__is_decimal(item) || strlen(item) > 5 || strtoul(item, NULL, 10) > 65535) return;  /* ids: 0-65535 */
        index = (unsigned)strtoul(item, NULL, 10);
        if (strcmp(cmd, "ie") == 0) {
            tp__input_event(tp, kv, n, payload, kind, index);
        } else if (strcmp(cmd, "x") == 0 && payload) {
            char *json = (char *)malloc(strlen(payload) / 4 * 3 + 4);
            const char *ns, *ds;
            size_t nl, dl;
            if (!json) return;
            json[tp__b64_decode(payload, (unsigned char *)json)] = '\0';
            if (termpaper_json_member(json, "name", &ns, &nl) && nl >= 2 && ns[0] == '"') {
                char name[64];
                char *data = NULL;
                /* Unescaped, as JSON; a name longer than a listener's can be matches none, so is dropped. */
                char *full = (char *)malloc(nl + 1);
                size_t m = full ? tp__json_unquote(ns, nl, full) : sizeof name;
                if (m >= sizeof name || strlen(full) != m) { free(full); free(json); return; }
                memcpy(name, full, m + 1);
                free(full);
                if (termpaper_json_member(json, "data", &ds, &dl) && (data = (char *)malloc(dl + 1))) { memcpy(data, ds, dl); data[dl] = '\0'; }
                tp__dispatch(tp, kind, index, name, data ? data : "null");
                free(data);
            }
            free(json);
        } else if (strcmp(cmd, "e") == 0) {
            char id[32];
            snprintf(id, sizeof id, kind == 'i' ? "c:%u" : "cv:%u", index);
            tp__cache_drop(tp, id);
            if (kind == 'v') tp__blob_forget_canvas(tp, (int)index);
            tp__key_page_set(tp, kind, index, 0);
            tp__update_signals(tp);
            tp__dispatch(tp, kind, index, "closed", "null");
        }
    }
}

/* How many bytes a scanner holds: never more than one message. */
#define tp__scan_held(s) ((size_t)(s)->hdr + ((s)->state == 2 ? (s)->len : 0))

/* One byte of stdin through the scanner of RFC 2.7: a message's body goes to `frame` (NUL-ended, the
   scanner's own buffer), every other byte to `key`, in order. A SOH not followed by "1338;" is a key, and
   so are the bytes after it; a control character (DEL, a byte past ASCII) inside a message cancels it and
   is itself parsed again; a message longer than TP_MAX_FRAME is dropped up to its BEL or a control
   character. Nothing is dropped for want of memory but the message being read. */
static void tp__scan(tp__scanner *s, char c, void (*key)(char, void *), void (*frame)(char *, void *), void *ctx) {
    static const char header[] = "1338;";
    unsigned char u = (unsigned char)c;
    int printable = u >= 0x20 && u <= 0x7e;
    switch (s->state) {
    case 1:
        if (c == header[s->hdr]) {
            s->at = s->clock;
            if (++s->hdr == 5) { s->state = 2; s->hdr = 0; s->len = 0; }
            return;
        }
        /* not a message: the SOH and the header so far are keys, and this byte is parsed afresh */
        if (key) { key('\x01', ctx); for (int i = 0; i < s->hdr; i++) key(header[i], ctx); }
        s->state = 0;
        s->hdr = 0;
        break;
    case 2:
        if (c == '\x07') {
            if (s->frame) { s->frame[s->len] = 0; if (frame) frame(s->frame, ctx); }
            s->state = 0;
            return;
        }
        if (printable) {
            if (s->len >= TP_MAX_BODY) { s->state = 3; return; }
            if (s->len + 1 >= s->cap) {
                size_t cap = s->cap ? s->cap * 2 : 256;
                char *grown;
                if (cap > TP_MAX_BODY + 1) cap = TP_MAX_BODY + 1;
                grown = (char *)realloc(s->frame, cap);
                if (!grown) { s->state = 3; return; }
                s->frame = grown;
                s->cap = cap;
            }
            s->frame[s->len++] = c;
            return;
        }
        s->state = 0; /* canceled */
        break;
    case 3:
        if (c == '\x07') { s->state = 0; return; }
        if (printable) return;
        s->state = 0;
        break;
    default:
        break;
    }
    if (c == '\x01') { s->state = 1; s->hdr = 0; s->at = s->clock; }
    else if (key) key(c, ctx);
}

/* No input at `now` (ms): a SOH, and the header after it, held TP_HEADER_WAIT_MS since its last byte are keys
   (RFC 2.7: Ctrl+A alone must not wait for the next key). A message's body never times out. */
static void tp__scan_idle(tp__scanner *s, double now, void (*key)(char, void *), void *ctx) {
    static const char header[] = "1338;";
    if (s->state != 1 || now - s->at < TP_HEADER_WAIT_MS) return;
    if (key) { key('\x01', ctx); for (int i = 0; i < s->hdr; i++) key(header[i], ctx); }
    s->state = 0;
    s->hdr = 0;
}

static void tp__feed_key(char c, void *ctx) {
    termpaper_t *tp = (termpaper_t *)ctx;
    /* A signal key read as a byte (signals off for a page that takes keys): the page left it, and it does what the
       system would have done (RFC 7.4). */
    if (tp->signals_off && tp__signal_char(c) && tp__raise_key(tp, c)) return;
    if (tp->input_cb) tp->input_cb(c, tp->input_ctx);
}

/* ---- multipart input (RFC 3.6) ---------------------------------------------------- */

#define TP_PART_TIMEOUT_MS 10000.0
#define TP_ASSEMBLED_LIMIT (10u << 20)
#define TP_BLOB_LIMIT      (256u << 20)

static void tp__transfer_drop(tp__parts *a, int i) {
    free(a->t[i].route); free(a->t[i].head); free(a->t[i].b64);
    memmove(&a->t[i], &a->t[i + 1], (size_t)(a->n - i - 1) * sizeof a->t[0]);
    a->n--;
}

static void tp__parts_clear(tp__parts *a) {
    while (a->n > 0) tp__transfer_drop(a, a->n - 1);
}

static int tp__whole_quads(const char *b64) {
    return strlen(b64) % 4 == 0 && !strchr(b64, '=');
}

static int tp__b64_append(tp__transfer *t, const char *b64) {
    size_t n = strlen(b64);
    if (t->len + n + 1 > t->cap) {
        size_t cap = (t->len + n + 1) * 2;
        char *grown = (char *)realloc(t->b64, cap);
        if (!grown) return 0;
        t->b64 = grown;
        t->cap = cap;
    }
    memcpy(t->b64 + t->len, b64, n + 1);
    t->len += n;
    return 1;
}

/* One input message `body`, at `now` (ms): the whole message (malloc'd, the caller frees it) once it is
   complete, a message in one part as it is, or NULL while parts are awaited or when it is dropped. RFC 3.6:
   p on every part but the last, q on every part but the first; a part without q drops an incomplete message
   of the same route, a part with q and nothing to continue is ignored, a part before the last that is not
   whole Base64 quads (unpadded) drops the message, and the first part's keys are the message's. */
static char *tp__assemble(tp__parts *a, const char *body, double now) {
    static const char *routing[][3] = { { "c", "i", NULL }, { "cv", "v", NULL }, { "x", "i", "v" }, { "bl", "v", "n" } };
    termpaper_kv_t kv[TP_MAX_KVS];
    const char *cmd, *payload, *const *keys = NULL;
    char *copy = tp__strdup(body), route[192], *whole = NULL;
    size_t r;
    int n, more, cont, found = -1;
    if (!copy) return NULL;
    if (strlen(body) > TP_MAX_BODY) { free(copy); return NULL; }  /* longer than a message (RFC 3.5) */
    n = termpaper_parse(copy, &cmd, kv, TP_MAX_KVS, &payload);
    if (n < 0) { free(copy); return tp__strdup(body); }
    for (r = 0; r < sizeof routing / sizeof routing[0]; r++) if (strcmp(cmd, routing[r][0]) == 0) keys = routing[r] + 1;
    if (!keys) { free(copy); return tp__strdup(body); }
    {
        const char *k = tp__kv(kv, n, "k"), *r1 = keys[0] ? tp__kv(kv, n, keys[0]) : NULL, *r2 = keys[1] ? tp__kv(kv, n, keys[1]) : NULL;
        snprintf(route, sizeof route, "%s\x1f%s\x1f%s\x1f%s", cmd, k ? k : "", r1 ? r1 : "", r2 ? r2 : "");
    }
    more = tp__has_flag(kv, n, "p");
    cont = tp__has_flag(kv, n, "q");
    if (!payload) payload = "";
    for (int i = a->n - 1; i >= 0; i--) {
        if (a->t[i].deadline > 0 && a->t[i].deadline <= now) tp__transfer_drop(a, i);
    }
    for (int i = 0; i < a->n; i++) if (strcmp(a->t[i].route, route) == 0) found = i;
    if (!cont) {
        tp__transfer t;
        size_t hn = 0, cap = strlen(body) + 1;
        if (found >= 0) tp__transfer_drop(a, found);  /* a first part, or one alone: the incomplete one is gone */
        if (!more) { free(copy); return tp__strdup(body); }
        if (!tp__whole_quads(payload)) { free(copy); return NULL; }
        memset(&t, 0, sizeof t);
        t.route = tp__strdup(route);
        t.head = (char *)malloc(cap);
        if (t.head) {
            hn += (size_t)snprintf(t.head, cap, "%s", cmd);
            for (int i = 0; i < n; i++) {
                if (strcmp(kv[i].key, "p") == 0) continue;
                hn += (size_t)snprintf(t.head + hn, cap - hn, kv[i].value ? ";%s=%s" : ";%s", kv[i].key, kv[i].value);
            }
        }
        t.blob = strcmp(cmd, "bl") == 0;
        t.deadline = t.blob ? 0 : now + TP_PART_TIMEOUT_MS;
        if (!t.route || !t.head || !tp__b64_append(&t, payload)) {
            free(t.route); free(t.head); free(t.b64);
        } else {
            if (a->n == TP_MAX_TRANSFERS) tp__transfer_drop(a, 0);  /* the oldest goes */
            a->t[a->n++] = t;
        }
        free(copy);
        return NULL;
    }
    if (found < 0 || (more && !tp__whole_quads(payload))) {
        if (found >= 0) tp__transfer_drop(a, found);
        free(copy);
        return NULL;
    }
    {
        tp__transfer *t = &a->t[found];
        if (!tp__b64_append(t, payload) || t->len / 4 * 3 > (t->blob ? TP_BLOB_LIMIT : TP_ASSEMBLED_LIMIT)) {
            tp__transfer_drop(a, found);
        } else if (more) {
            if (!t->blob) t->deadline = now + TP_PART_TIMEOUT_MS;
        } else {
            size_t hl = strlen(t->head);
            whole = (char *)malloc(hl + 1 + t->len + 1);
            if (whole) {
                memcpy(whole, t->head, hl);
                whole[hl] = ':';
                memcpy(whole + hl + 1, t->b64, t->len + 1);
            }
            tp__transfer_drop(a, found);
        }
    }
    free(copy);
    return whole;
}

static void tp__feed_frame(char *body, void *ctx) {
    termpaper_t *tp = (termpaper_t *)ctx;
    char *whole = tp__assemble(&tp->parts, body, tp__now_ms());
    if (!whole) return;
    tp__handle(tp, whole);
    free(whole);
}

static void tp__feed(termpaper_t *tp, char c) {
    tp__scan(&tp->scanner, c, tp__feed_key, tp__feed_frame, tp);
}

static void tp__read_available(termpaper_t *tp);

/* What stdin has now, through the scanner; then a SOH held 100 ms with nothing after it is passed on. */
/* Every callback of the program's it runs (on_input, termpaper_on listeners, subscriptions, the filter) runs
   inside it: termpaper_input_claimed refuses to wait there, where it would poll inside the poll. */
static void tp__read_input(termpaper_t *tp) {
    tp->in_callback++;
    tp->scanner.clock = tp__now_ms();
    tp__read_available(tp);
    tp__scan_idle(&tp->scanner, tp__now_ms(), tp__feed_key, tp);
    tp->in_callback--;
}

static void tp__read_available(termpaper_t *tp) {
    char buf[4096];
#if TP_WINDOWS
    if (GetFileType(tp->in) == FILE_TYPE_CHAR) {
        DWORD n = 0;
        while (GetNumberOfConsoleInputEvents(tp->in, &n) && n > 0) {
            INPUT_RECORD rec[64];
            DWORD got = 0;
            if (!ReadConsoleInputA(tp->in, rec, n < 64 ? n : 64, &got)) return;
            for (DWORD i = 0; i < got; i++) {
                KEY_EVENT_RECORD *key = &rec[i].Event.KeyEvent;
                if (rec[i].EventType != KEY_EVENT || !key->bKeyDown || !key->uChar.AsciiChar) continue;
                for (WORD r = 0; r < key->wRepeatCount; r++) tp__feed(tp, key->uChar.AsciiChar);
            }
        }
    } else {
        DWORD avail = 0, got = 0;
        while (PeekNamedPipe(tp->in, NULL, 0, NULL, &avail, NULL) && avail > 0) {
            if (!ReadFile(tp->in, buf, avail < sizeof buf ? avail : (DWORD)sizeof buf, &got, NULL) || got == 0) return;
            for (DWORD i = 0; i < got; i++) tp__feed(tp, buf[i]);
        }
    }
#else
    struct pollfd p;
    p.fd = STDIN_FILENO;
    p.events = POLLIN;
    while (poll(&p, 1, 0) > 0 && (p.revents & POLLIN)) {
        ssize_t got = read(STDIN_FILENO, buf, sizeof buf);
        if (got <= 0) return;
        for (ssize_t i = 0; i < got; i++) tp__feed(tp, buf[i]);
    }
#endif
}

static int tp__wait(termpaper_t *tp, const char *want, double timeout_ms) {
    double end = tp__now_ms() + timeout_ms;
#if !TP_WINDOWS
    int stopped = 0, raw_again = 0;
#endif
    snprintf(tp->want, sizeof tp->want, "%s", want);
    tp->got = 0;
    while (!tp->got) {
#if !TP_WINDOWS
        /* Stopped (Ctrl+Z) while waiting: the time stopped does not count, so a reply that comes after fg is read. */
        if (!stopped && tp__suspended && tp == tp__owner) { stopped = 1; end = tp__now_ms() + timeout_ms; }
        /* Resumed (fg) while waiting: the shell left the terminal in cooked mode, where the reply would
           wait for a newline, echoed. Raw mode now; the flag stays for poll's heartbeat. */
        if (!raw_again && tp__continued && tp->raw) { raw_again = 1; tp__enter_raw(tp); }
#endif
        if (tp__now_ms() >= end) break;
        tp__read_input(tp);
        if (!tp->got) tp__sleep_ms(5);
    }
    tp->want[0] = '\0';
    return tp->got;
}

/* The opening sc: a handshake scope carries the blob cache token (bc). */
static void tp__scope_body(const termpaper_t *tp, char *out, size_t cap) {
    if (tp->interactive) snprintf(out, cap, "sc;k=%s;h;bc=%s%s", tp->key, tp__blob_token(), tp->error_cb ? ";q=1" : "");
    else snprintf(out, cap, "sc;k=%s", tp->key);
}

/* The scope's state changes inside a frame, which a Ctrl+Z waits for: the SIGTSTP handler sees no
   scope, a scope opening (its sc out, tp__scoped set) or the scope (its end frame set), never between. */
static void tp__open_scope(termpaper_t *tp) {
    char body[64], want[24];
    const char *cmd, *payload, *k = NULL, *s = NULL, *cs = NULL;
    termpaper_kv_t kv[TP_MAX_KVS];
    int n = -1, answered;
    tp__hold(tp);
    tp->k[0] = '\0';
    tp__set_end_frame(tp, NULL);
    tp->available = 0;
    tp__blobs_new_scope(tp, NULL);
    if (tp->resumed) { tp__unhold(tp); return; }  /* stopped before the scope opened: the resume opens it */
    tp__scope_body(tp, body, sizeof body);
    tp__set_scoped(tp, 1);
    if (!tp->interactive) {
        tp__write_body(tp, body, 0);
        snprintf(tp->k, sizeof tp->k, "%s", tp->key);
        tp__set_end_frame(tp, tp->k);
        tp->available = 1;
        tp__unhold(tp);
        return;
    }
    tp->hash = termpaper_fnv(TERMPAPER_FNV_BASIS, body, strlen(body));
    tp->n_sent = 0;
    tp__push_sent(tp);
    tp__write_body(tp, body, 0);
    tp__unhold(tp);
    /* A Ctrl+Z may come while the reply is awaited: the scope has no short id to end it by yet. */
    snprintf(want, sizeof want, "sr:%s", tp->key);  /* an sr for another key (a stale one) is not this reply */
    if (tp__wait(tp, want, TP_REPLY_MS)) n = termpaper_parse(tp->reply, &cmd, kv, TP_MAX_KVS, &payload);
    if (n >= 0) {
        k = tp__kv(kv, n, "k");
        s = tp__kv(kv, n, "s");
        cs = tp__kv(kv, n, "cs");
    }
    answered = k && strcmp(k, tp->key) == 0 && s && strlen(s) <= 5;
    tp__hold(tp);
    if (tp->resumed) {
        /* A Ctrl+Z stopped the job while this scope opened. The terminal finds a handshake scope only by
           its short id, which only the reply gives: with the reply in, end the scope now; without one it
           lapses (RFC 6.6). Nothing was replayed into it; the resume opens another. */
        if (answered) {
            char end[24];
            snprintf(end, sizeof end, "sc;k=%s;x", s);
            tp__write_body(tp, end, 0);
        }
    } else if (answered) {
        snprintf(tp->k, sizeof tp->k, "%s", s);
        tp__set_end_frame(tp, tp->k);
        if (cs) tp->consent = cs[0];
        tp->available = 1;
        tp->last_beat = tp__now_ms();
        tp__held_parse(tp, tp__kv(kv, n, "bh"));
    } else {
        tp__set_scoped(tp, 0);  /* no Termpaper, or refused: a Ctrl+Z only stops the job */
    }
    tp__unhold(tp);
    tp__update_signals(tp);
}

static void tp__beat(termpaper_t *tp) {
    char body[24];
    tp__hold(tp);  /* a Ctrl+Z cannot end the scope between the check and the hb */
    if (tp->k[0]) {
        double now = tp__now_ms();
        /* No hr for TP_HR_TIMEOUT_MS: the scope is gone without a word (a new pane, a lost reply); rebuild. */
        if (tp->beat_waiting && now - tp->beat_since >= TP_HR_TIMEOUT_MS) {
            tp->beat_waiting = 0;
            tp->want_rebuild = 1;
            tp__unhold(tp);
            return;
        }
        if (!tp->beat_waiting) tp->beat_since = now;
        snprintf(body, sizeof body, "hb;k=%s", tp->k);
        tp__write_body(tp, body, 0);
        tp->last_beat = now;
        tp->beat_waiting = 1;
    }
    tp__unhold(tp);
}

/* Everything sent so far, again, into scope `opened`; each canvas's blobs right after it (spec 5.1).
   0 if a Ctrl+Z ended that scope part way: the resume replays it all. */
static int tp__replay(termpaper_t *tp, const char *opened) {
    char k[sizeof tp->k];
    snprintf(k, sizeof k, "%s", opened);
    for (size_t i = 0; i < tp->n_cache; i++) {
        tp__entry *e = &tp->cache[i];
        int sent;
        tp__hold(tp);
        sent = strcmp(tp->k, k) == 0 && tp__send_parts(tp, e->cmd, e->keys, e->routing, e->b64);
        if (sent && strcmp(e->cmd, "c") == 0) tp__line_feeds(tp, e->rows);
        tp__unhold(tp);
        if (!sent) return 0;
        if (strcmp(e->cmd, "cv") == 0) tp__blob_replay(tp, atoi(e->id + 3));
    }
    {
        int same;
        tp__hold(tp);
        same = strcmp(tp->k, k) == 0;
        tp__unhold(tp);
        return same;
    }
}

static void tp__rebuild(termpaper_t *tp) {
    char opened[sizeof tp->k];
    tp__hold(tp);
    tp->rebuilding = 1;
    /* A resume hands over to the rebuild in this frame: content holds its rows back throughout. */
    tp->resuming = tp->resumed;
    tp->resumed = 0;
    tp__set_scoped(tp, 1);  /* a Ctrl+Z from here on suspends: the resume rebuilds again */
    if (tp->k[0]) {
        char body[24];
        snprintf(body, sizeof body, "sc;k=%s;x", tp->k);
        tp__write_body(tp, body, 0);
    }
    tp->k[0] = '\0';
    tp__set_end_frame(tp, NULL);
    tp__unhold(tp);
    tp->in_callback++;  /* settling types keys to on_input: a callback of the client's, no waiting in it */
    tp__input_settle_all(tp);  /* the old scope's events get no answer now */
    tp->in_callback--;
    tp__fresh_key(tp->key);
    tp__open_scope(tp);
    tp__hold(tp);
    snprintf(opened, sizeof opened, "%s", tp->k);
    if (opened[0]) {
        tp->rows_owed = 0;  /* the replay makes them */
    } else if (!tp->resumed && tp->rows_owed > 0) {
        /* No scope (no terminal, or refused): the held-back content keeps its rows. */
        tp__line_feeds(tp, tp->rows_owed);
        tp->rows_owed = 0;
    }
    tp__unhold(tp);
    if (!opened[0]) {
        if (!tp->resumed) tp__restore(tp);  /* no scope: give the terminal back to the fallback */
    } else if (tp__replay(tp, opened) && tp->rebuild_cb) {
        tp->in_callback++;  /* a callback of the client's: no waiting in it (termpaper_input_claimed) */
        tp->rebuild_cb(tp, tp->rebuild_ctx);
        tp->in_callback--;
    }
    tp->resuming = 0;
    tp->rebuilding = 0;
}

static void tp__flags(const char *flags, char *out, size_t cap) {
    size_t o = 0;
    out[0] = '\0';
    for (const char *p = flags ? flags : ""; *p && o + 2 < cap;) {
        while (*p == ',' || *p == ' ') p++;
        if (!*p) break;
        out[o++] = ';';
        while (*p && *p != ',' && *p != ' ' && o + 1 < cap) out[o++] = *p++;
        out[o] = '\0';
    }
}

termpaper_t *termpaper_open(int interactive) {
    termpaper_t *tp = (termpaper_t *)calloc(1, sizeof *tp);
    if (!tp) return NULL;
    tp->out = stdout;
    tp->interactive = interactive;
    tp->consent = 'y';
#if TP_WINDOWS
    tp->in = GetStdHandle(STD_INPUT_HANDLE);
#endif
    tp__new_key(tp->key);
    if (!tp__owner) {
        /* job control and the exit handlers are the first client's: one client per process */
        static int at_exit_set = 0;
        tp__owner = tp;
        if (!at_exit_set) at_exit_set = atexit(tp__at_exit) == 0;
#if TP_WINDOWS
        SetConsoleCtrlHandler(tp__on_console_ctrl, TRUE);
#else
        tp__take_fatal();
#endif
    }
    if (interactive) tp__enter_raw(tp);
    tp__open_scope(tp);
    /* No Termpaper, or refused: give the terminal back to the program's fallback. */
    if (interactive && !tp->k[0]) tp__restore(tp);
#if !TP_WINDOWS
    if (tp == tp__owner) {
        /* Every client: Ctrl+Z ends the scope before the job stops, fg reopens it (spec 1.4). */
        struct sigaction sa;
        memset(&sa, 0, sizeof sa);
        sigemptyset(&sa.sa_mask);
        sa.sa_flags = SA_RESTART;
        sa.sa_handler = tp__on_tstp;
        sigaction(SIGTSTP, &sa, &tp__old_tstp);
        sa.sa_handler = tp__on_signal;
        sigaction(SIGCONT, &sa, &tp__old_cont);
    }
#endif
    return tp;
}

int termpaper_resuming(const termpaper_t *tp) { return tp && tp->resuming; }

int termpaper_available(const termpaper_t *tp) { return tp && tp->available; }

void termpaper_on_rebuild(termpaper_t *tp, termpaper_rebuild_cb cb, void *ctx) {
    if (!tp) return;
    tp->rebuild_cb = cb;
    tp->rebuild_ctx = ctx;
    if (cb) cb(tp, ctx);
}

/* l on c and cv (spec 1.1): "" for f (the default, never sent), ";l=r" for r, NULL for any other value. */
static const char *tp__lifetime_key(const char *lifetime) {
    if (!lifetime || strcmp(lifetime, "f") == 0) return "";
    if (strcmp(lifetime, "r") == 0) return ";l=r";
    return NULL;
}

int termpaper_content(termpaper_t *tp, unsigned i, const char *html, int ct, int cb, const char *lifetime) {
    termpaper_page_options_t o;
    memset(&o, 0, sizeof o);
    o.lifetime = lifetime;
    return termpaper_content_placed(tp, i, html, ct, cb, &o, NULL);
}

int termpaper_content_with(termpaper_t *tp, unsigned i, const char *html, int ct, int cb, const termpaper_page_options_t *o) {
    return termpaper_content_placed(tp, i, html, ct, cb, o, NULL);
}

/* An edge (RFC 8.2) as its wire value: "n", "-n" for TP_END(n), "" for TP_FREE; -1 when out of range. */
static int tp__edge(int v, char *out, size_t cap) {
    if (v == TERMPAPER_FREE) { out[0] = '\0'; return 0; }
    if (v >= 0 && v <= 65535) { snprintf(out, cap, "%d", v); return 0; }
    if (v < 0 && v >= TERMPAPER_END(65535)) { snprintf(out, cap, "-%d", -(v + 1)); return 0; }
    return -1;
}

/* Whether edge a may be the upper (or left) side of b before they resolve (RFC 8.2's static errors). */
static int tp__upper_ok(int a, int b) {
    if (a == TERMPAPER_FREE || b == TERMPAPER_FREE) return 1;
    if (a < 0 && b < 0) return a <= b;  /* both from the end: TP_END(n) is -(n)-1, so a farther from the end is lower */
    if (a < 0) return 0;                /* from the end above one from the start: they cross as the program prints */
    return b < 0 || a <= b;
}

/* A blend value (RFC 9.3): a mask, a scale, a justification or an edge mode; NULL is not one. */
static int tp__mask_ok(const char *m) {
    size_t n = strlen(m), k;
    if (!strcmp(m, "*") || !strcmp(m, "d")) return 1;
    if (n == 7 && m[0] == '#') {
        for (k = 1; k < 7; k++) if (!strchr("0123456789abcdefABCDEF", m[k])) return 0;
        return 1;
    }
    if (n < 1 || n > 3 || (n > 1 && m[0] == '0')) return 0;
    for (k = 0; k < n; k++) if (m[k] < '0' || m[k] > '9') return 0;
    return atoi(m) <= 255;
}

int termpaper_content_placed(termpaper_t *tp, unsigned i, const char *html, int ct, int cb,
                             const termpaper_page_options_t *o, const termpaper_place_t *p) {
    char keys[256], input[32], routing[24], id[32], e[4][8];
    const char *l = tp__lifetime_key(o ? o->lifetime : NULL);
    termpaper_place_t none;
    int cl, cr, rows;
    if (!p) { memset(&none, 0, sizeof none); p = &none; }
    cl = (p->sides & TERMPAPER_SIDE_LEFT) ? p->left : 0;
    cr = (p->sides & TERMPAPER_SIDE_RIGHT) ? p->right : TERMPAPER_END(0);
    if (!tp || !html || !l || tp__input_keys(tp, 'i', i, o, input, sizeof input) < 0) return -1;
    if (tp__edge(cb, e[0], sizeof e[0]) < 0 || tp__edge(ct, e[1], sizeof e[1]) < 0 || tp__edge(cl, e[2], sizeof e[2]) < 0
        || tp__edge(cr, e[3], sizeof e[3]) < 0 || !tp__upper_ok(ct, cb) || !tp__upper_ok(cl, cr)) return -1;
    if ((p->mask && !tp__mask_ok(p->mask))
        || (p->scale && strcmp(p->scale, "fit") && strcmp(p->scale, "fill") && strcmp(p->scale, "stretch"))
        || (p->justify && (strlen(p->justify) != 2 || !strchr("lcr", p->justify[0]) || !strchr("tcb", p->justify[1])))
        || (p->edges && (!*p->edges || strlen(p->edges) > 2 || strspn(p->edges, "ct") != strlen(p->edges)))) return -1;
    /* The keys in the clients' order, each only where it differs from its default (fixtures/1338/content.json). */
    snprintf(keys, sizeof keys, ";i=%u;cb=%s", i, e[0]);
    if (ct != 0) { strcat(keys, ";ct="); strcat(keys, e[1]); }
    if (cl != 0) { strcat(keys, ";cl="); strcat(keys, e[2]); }
    if (cr != TERMPAPER_END(0)) { strcat(keys, ";cr="); strcat(keys, e[3]); }
    if (p->no_reserve) strcat(keys, ";nr");
    if (p->over) strcat(keys, ";ov");
    if (p->mask) { strcat(keys, ";m="); strcat(keys, p->mask); }
    if (p->no_fg) strcat(keys, ";nf");
    if (p->tint) strcat(keys, ";tn");
    if (p->scale) { strcat(keys, ";a="); strcat(keys, p->scale); }
    if (p->justify) { strcat(keys, ";j="); strcat(keys, p->justify); }
    if (p->edges) { strcat(keys, ";ed="); strcat(keys, p->edges); }
    strcat(keys, l);
    strcat(keys, input);
    /* The rows it reserves (RFC 8.3): cb + 1 when both row edges count from the start and nr is not set. */
    rows = (!p->no_reserve && ct >= 0 && cb >= 0) ? cb + 1 : 0;
    snprintf(routing, sizeof routing, ";i=%u", i);
    snprintf(id, sizeof id, "c:%u", i);
    tp__message(tp, "c", keys, routing, (const unsigned char *)html, strlen(html), id, rows);  /* and its rows */
    return tp->available ? 0 : -1;
}

/* x to content item or canvas `id` (kind 'i' or 'v'): {"name": name, "data": data_json}. */
static void tp__send_event(termpaper_t *tp, char kind, unsigned id, const char *name, const char *data_json) {
    char keys[24];
    char *json;
    size_t quoted, cap;
    if (!tp || !tp->interactive || !name) return;
    quoted = tp__json_quote(NULL, 0, name);
    cap = quoted + (data_json ? strlen(data_json) : 4) + 20;
    json = (char *)malloc(cap);
    if (!json) return;
    memcpy(json, "{\"name\":", 8);
    tp__json_quote(json + 8, quoted + 1, name);
    snprintf(json + 8 + quoted, cap - 8 - quoted, ",\"data\":%s}", data_json ? data_json : "null");
    snprintf(keys, sizeof keys, ";%c=%u", kind, id);
    tp__message(tp, "x", keys, keys, (const unsigned char *)json, strlen(json), NULL, 0);
    free(json);
}

/* A listener for events from content item or canvas `id` (kind 'i' or 'v'). */
static void tp__listen(termpaper_t *tp, char kind, unsigned id, const char *name, termpaper_event_cb cb, void *ctx) {
    tp__listener *l;
    if (!tp || !name || !cb || tp->n_listeners == TP_MAX_LISTENERS) return;
    l = &tp->listeners[tp->n_listeners++];
    l->kind = kind;
    l->item = id;
    snprintf(l->name, sizeof l->name, "%s", name);
    l->cb = cb;
    l->ctx = ctx;
}

void termpaper_send(termpaper_t *tp, unsigned i, const char *name, const char *data_json) {
    tp__send_event(tp, 'i', i, name, data_json);
}

void termpaper_on(termpaper_t *tp, unsigned i, const char *name, termpaper_event_cb cb, void *ctx) {
    tp__listen(tp, 'i', i, name, cb, ctx);
}

void termpaper_on_error(termpaper_t *tp, termpaper_error_cb cb, void *ctx) {
    if (!tp) return;
    tp->error_cb = cb;
    tp->error_ctx = ctx;
    /* The terminal sends error replies only to a scope whose sc asked (q=1): reopen it to ask. */
    if (cb && tp->interactive && tp->k[0]) tp->want_rebuild = 1;
}

void termpaper_on_input(termpaper_t *tp, termpaper_input_cb cb, void *ctx) {
    if (!tp) return;
    tp->input_cb = cb;
    tp->input_ctx = ctx;
    if (cb) tp__enter_raw(tp);
    else if (!tp->interactive || !tp->k[0]) tp__restore(tp);
}

char termpaper_consent(const termpaper_t *tp) { return tp ? tp->consent : 'n'; }

void termpaper_set_output(termpaper_t *tp, FILE *out) {
    if (!tp || !out) return;
    tp__hold(tp);
    tp->out = out;
    if (tp->k[0]) tp__set_end_frame(tp, tp->k); /* the handler writes where the messages go */
    tp__unhold(tp);
}

/* td keys in the order the clients send them (fixtures/1338/canvas.json). */
static const char *const TP__TD_ORDER[] = { "t", "v", "x", "y", "w", "h", "r", "c", "g", "m", "nf", "tn", "in", "a", "j", "ed" };
#define TP__TD_KEYS 16

static tp__entry *tp__cache_find(termpaper_t *tp, const char *id) {
    for (size_t i = 0; i < tp->n_cache; i++) if (strcmp(tp->cache[i].id, id) == 0) return &tp->cache[i];
    return NULL;
}

/* ";k=v;flag..." from `old` then `update`, merged by key into `out`, in TP__TD_ORDER. */
static void tp__merge_keys(const char *old, const char *update, char *out, size_t cap) {
    char values[TP__TD_KEYS][32];
    int present[TP__TD_KEYS] = { 0 };
    const char *sources[2] = { old, update };
    size_t o = 0;
    for (int s = 0; s < 2; s++) {
        const char *p = sources[s];
        while (p && *p) {
            const char *end, *eq;
            size_t len, klen;
            if (*p == ';') { p++; continue; }
            end = strchr(p, ';');
            len = end ? (size_t)(end - p) : strlen(p);
            eq = (const char *)memchr(p, '=', len);
            klen = eq ? (size_t)(eq - p) : len;
            for (int i = 0; i < TP__TD_KEYS; i++) {
                if (strlen(TP__TD_ORDER[i]) == klen && strncmp(p, TP__TD_ORDER[i], klen) == 0) {
                    present[i] = 1;
                    if (eq) snprintf(values[i], sizeof values[i], "%.*s", (int)(len - klen - 1), eq + 1);
                    else values[i][0] = '\0';
                }
            }
            p += len;
        }
    }
    out[0] = '\0';
    for (int i = 0; i < TP__TD_KEYS; i++) {
        if (!present[i]) continue;
        o += snprintf(out + o, o < cap ? cap - o : 0, values[i][0] ? ";%s=%s" : ";%s", TP__TD_ORDER[i], values[i]);
    }
}

static void tp__append(char *buf, size_t cap, const char *fmt, int value) {
    size_t len = strlen(buf);
    snprintf(buf + len, cap - len, fmt, value);
}

static void tp__append_keys(char *buf, size_t cap, const char *keys) {
    size_t len = strlen(buf);
    if (keys && *keys) snprintf(buf + len, cap - len, ";%s", keys);
}

void termpaper_canvas_lifetime(termpaper_t *tp, int v, const char *html, int w, int h, const char *lifetime) {
    termpaper_page_options_t o;
    memset(&o, 0, sizeof o);
    o.lifetime = lifetime;
    termpaper_canvas_with(tp, v, html, w, h, &o);
}

int termpaper_canvas_with(termpaper_t *tp, int v, const char *html, int w, int h, const termpaper_page_options_t *o) {
    char keys[96] = "", input[32], routing[24] = "", id[32];
    const char *l = tp__lifetime_key(o ? o->lifetime : NULL);
    size_t len;
    if (!tp || !html || v < 0 || v > 65535 || !l || tp__input_keys(tp, 'v', (unsigned)v, o, input, sizeof input) < 0) return -1;
    tp__append(keys, sizeof keys, ";v=%d", v);
    if (w > 0) tp__append(keys, sizeof keys, ";w=%d", w);
    if (h > 0) tp__append(keys, sizeof keys, ";h=%d", h);
    len = strlen(keys);
    snprintf(keys + len, sizeof keys - len, "%s%s", l, input);
    tp__append(routing, sizeof routing, ";v=%d", v);
    snprintf(id, sizeof id, "cv:%d", v);
    tp__message(tp, "cv", keys, routing, (const unsigned char *)html, strlen(html), id, 0);
    return tp->available ? 0 : -1;
}

void termpaper_canvas(termpaper_t *tp, int v, const char *html, int w, int h) {
    termpaper_canvas_lifetime(tp, v, html, w, h, NULL);
}

void termpaper_texture(termpaper_t *tp, int t, int v, const char *keys) {
    char update[192] = "", merged[256], live[256], id[32], tx[32];
    tp__entry *cached;
    if (!tp || t < 0 || t > 65535) return;
    tp__append(update, sizeof update, ";t=%d", t);
    if (v >= 0) tp__append(update, sizeof update, ";v=%d", v);
    tp__append_keys(update, sizeof update, keys);
    snprintf(id, sizeof id, "td:%d", t);
    snprintf(tx, sizeof tx, "tx:%d", t);
    cached = tp__cache_find(tp, id);
    tp__merge_keys(cached ? cached->keys : "", update, merged, sizeof merged);
    tp__cache_drop(tp, tx);
    tp__cache_put(tp, id, "td", merged, "", NULL, 0);
    tp__merge_keys("", update, live, sizeof live);  /* live keys in td order too */
    tp__message(tp, "td", live, "", NULL, 0, NULL, 0);
}

void termpaper_release_canvas(termpaper_t *tp, int v, int n) {
    char keys[48] = "", id[32];
    if (!tp || v < 0 || n < 1) return;
    for (int i = v; i < v + n; i++) {
        snprintf(id, sizeof id, "cv:%d", i);
        tp__cache_drop(tp, id);
        tp__blob_forget_canvas(tp, i);
        tp__key_page_set(tp, 'v', (unsigned)i, 0);
    }
    tp__update_signals(tp);
    tp__append(keys, sizeof keys, ";v=%d", v);
    if (n != 1) tp__append(keys, sizeof keys, ";n=%d", n);
    tp__message(tp, "cx", keys, "", NULL, 0, NULL, 0);
}

void termpaper_release_texture(termpaper_t *tp, int t, int n) {
    char keys[48] = "", id[32], tx[32], one[24];
    if (!tp || t < 0 || n < 1) return;
    for (int i = t; i < t + n; i++) {
        snprintf(id, sizeof id, "td:%d", i);
        if (tp__cache_find(tp, id)) {
            tp__cache_drop(tp, id);
        } else {
            /* An id inside a grid defined at another id: replayed after the grid. */
            snprintf(tx, sizeof tx, "tx:%d", i);
            snprintf(one, sizeof one, ";t=%d", i);
            tp__cache_put(tp, tx, "tx", one, "", NULL, 0);
        }
    }
    tp__append(keys, sizeof keys, ";t=%d", t);
    if (n != 1) tp__append(keys, sizeof keys, ";n=%d", n);
    tp__message(tp, "tx", keys, "", NULL, 0, NULL, 0);
}

void termpaper_pen(termpaper_t *tp, int t, const char *keys) {
    char buf[128] = "";
    if (!tp || t < 0) return;
    tp__append(buf, sizeof buf, ";t=%d", t);
    tp__append_keys(buf, sizeof buf, keys);
    tp__message(tp, "d", buf, "", NULL, 0, NULL, 0);
}

void termpaper_pen_end(termpaper_t *tp) {
    if (tp) tp__message(tp, "d", "", "", NULL, 0, NULL, 0);
}

void termpaper_draw_rect(termpaper_t *tp, int t, const char *keys) {
    char buf[128] = "";
    if (!tp || t < 0) return;
    tp__append(buf, sizeof buf, ";t=%d", t);
    tp__append_keys(buf, sizeof buf, keys);
    tp__message(tp, "dr", buf, "", NULL, 0, NULL, 0);
}

void termpaper_send_canvas(termpaper_t *tp, unsigned v, const char *name, const char *data_json) {
    tp__send_event(tp, 'v', v, name, data_json);
}

void termpaper_on_canvas(termpaper_t *tp, unsigned v, const char *name, termpaper_event_cb cb, void *ctx) {
    tp__listen(tp, 'v', v, name, cb, ctx);
}

int termpaper_metadata(termpaper_t *tp, const char *flags, termpaper_metadata_t *out, double timeout_sec) {
    char h[16], f[128], body[176], want[24];
    const char *cmd, *payload;
    termpaper_kv_t kv[TP_MAX_KVS];
    int was_raw, n, got;
    if (!tp || !out) return -1;
    was_raw = tp->raw;
    if (!was_raw) tp__enter_raw(tp);  /* replies only arrive whole in raw mode */
    snprintf(h, sizeof h, "q%u", ++tp->handles);
    tp__flags(flags, f, sizeof f);
    snprintf(body, sizeof body, "mq;h=%s%s", h, f);
    tp__write_body(tp, body, 0);
    snprintf(want, sizeof want, "mr:%s", h);
    got = tp__wait(tp, want, timeout_sec * 1000.0);
    if (!was_raw) tp__restore(tp);
    if (!got) return -1;
    n = termpaper_parse(tp->reply, &cmd, kv, TP_MAX_KVS, &payload);
    if (n < 0) return -1;
    tp__fill_metadata(out, kv, n);
    return 0;
}

int termpaper_subscribe(termpaper_t *tp, const char *flags, termpaper_metadata_cb cb, void *ctx) {
    char keys[160], f[128], id[32];
    tp__sub *s;
    if (!tp || !tp->interactive || !tp->k[0] || !cb || tp->n_subs == TP_MAX_SUBS) return -1;
    s = &tp->subs[tp->n_subs++];
    snprintf(s->h, sizeof s->h, "q%u", ++tp->handles);  /* handles as the Python client names them: one series for mq and ms */
    s->cb = cb;
    s->ctx = ctx;
    tp__flags(flags, f, sizeof f);
    snprintf(keys, sizeof keys, ";h=%s%s", s->h, f);
    snprintf(id, sizeof id, "ms:%s", s->h);
    tp__message(tp, "ms", keys, "", NULL, 0, id, 0);
    return 0;
}

int termpaper_poll(termpaper_t *tp) {
    if (!tp || tp->closed) return -1;
    tp__hold(tp);  /* takes a Ctrl+Z that ended the scope: the rebuild below reopens it */
    tp__unhold(tp);
#if TP_WINDOWS
    /* a console control handler gave the mode back, and another handler kept the program running */
    if (tp->raw && InterlockedExchange(&tp__console_given_back, 0)) tp__enter_raw(tp);
#endif
    tp__read_input(tp);
#if !TP_WINDOWS
    if (tp__continued) {
        tp__continued = 0;
        /* raw mode for the scope, or for the rebuild's handshake after a Ctrl+Z */
        if ((tp->interactive && (tp->k[0] || tp->resumed)) || tp->input_cb) tp__enter_raw(tp);
        if (tp->interactive && tp->k[0]) tp__beat(tp);  /* a scope that lapsed while stopped is reported at once */
    }
#endif
    if (tp->interactive && tp->k[0] && tp__now_ms() - tp->last_beat >= TP_HEARTBEAT_MS) tp__beat(tp);
    if (tp->want_rebuild && !tp->rebuilding) {
        tp->want_rebuild = 0;
        tp__rebuild(tp);
    }
    return 0;
}

void termpaper_run(termpaper_t *tp) {
#if !TP_WINDOWS
    struct sigaction sa, old_int;  /* the handler before run (the client's or the program's), back after */
#endif
    if (!tp) return;
    tp->running = 1;
    tp__interrupted = 0;
#if TP_WINDOWS
    SetConsoleCtrlHandler(tp__ctrl_handler, TRUE);
#else
    memset(&sa, 0, sizeof sa);
    sigemptyset(&sa.sa_mask);
    sa.sa_handler = tp__on_signal;
    sigaction(SIGINT, &sa, &old_int);
#endif
    while (tp->running && !tp__interrupted && !tp->closed) {
        termpaper_poll(tp);
        tp__sleep_ms(10);
    }
#if TP_WINDOWS
    SetConsoleCtrlHandler(tp__ctrl_handler, FALSE);
#else
    sigaction(SIGINT, &old_int, NULL);
#endif
    tp->running = 0;
}

void termpaper_stop(termpaper_t *tp) { if (tp) tp->running = 0; }

void termpaper_close(termpaper_t *tp) {
    if (!tp) return;
    tp__hold(tp);
    if (!tp->closed && tp->k[0]) {
        char body[24];
        snprintf(body, sizeof body, "sc;k=%s;x", tp->k);
        tp__write_body(tp, body, 0);
    }
    tp->k[0] = '\0';
    tp__set_end_frame(tp, NULL);
    tp__set_scoped(tp, 0);
    tp__unhold(tp);
    tp->in_callback++;  /* on_input, from the settling: no waiting in it */
    tp__input_settle_all(tp);
    tp->in_callback--;
    if (tp == tp__owner) {
#if TP_WINDOWS
        SetConsoleCtrlHandler(tp__on_console_ctrl, FALSE);
#else
        /* the program's earlier handlers back */
        sigaction(SIGTSTP, &tp__old_tstp, NULL);
        sigaction(SIGCONT, &tp__old_cont, NULL);
        tp__give_back_fatal();
        tp__suspended = 0;
#endif
        tp__owner = NULL;
    }
    tp->closed = 1;
    tp__restore(tp);
#if TP_WINDOWS
    tp__note_raw(tp, 0);  /* gone: an exit no longer gives back its modes */
#else
    tp__note_raw(tp, 0, NULL);
#endif
    for (size_t i = 0; i < tp->n_cache; i++) { free(tp->cache[i].keys); free(tp->cache[i].routing); free(tp->cache[i].b64); }
    while (tp->n_blobs) tp__blob_remove(tp, tp->n_blobs - 1);
    free(tp->blobs);
    free(tp->held);
    free(tp->cache);
    free(tp->sent);
    free(tp->scanner.frame);
    while (tp->n_inputs) { tp->inputs[--tp->n_inputs]->in_inputs = 0; tp__input_free(tp->inputs[tp->n_inputs]); }
    while (tp->n_tickets) { tp->tickets[--tp->n_tickets]->in_tickets = 0; tp__input_free(tp->tickets[tp->n_tickets]); }
    free(tp->inputs);
    free(tp->tickets);
    free(tp->filters);
    free(tp->key_pages);
    tp__parts_clear(&tp->parts);
    free(tp->reply);
    free(tp);
}

#endif /* TERMPAPER_IMPLEMENTATION_DONE */
#endif /* TERMPAPER_IMPLEMENTATION */
