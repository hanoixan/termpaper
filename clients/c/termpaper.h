/*
 * termpaper.h: single-header client for the Termpaper protocol (OSC 1338).
 * Spec: reference/designs/termpaper-rfc.md
 *
 * In exactly one C file:
 *     #define TERMPAPER_IMPLEMENTATION
 *     #include "termpaper.h"
 *
 * There are no threads: call termpaper_poll() regularly from your loop
 * (termpaper_run() does it for you). It reads replies, sends the heartbeat
 * every 2.5 s, and rebuilds when the terminal's state no longer matches:
 * it replays the content it sent, then calls your on_rebuild callback,
 * which redraws text. Do not call termpaper_content() from that callback.
 *
 * Canvas mode (RFC 9): termpaper_canvas() and termpaper_texture() define canvases
 * and textures, termpaper_pen() and termpaper_draw_rect() draw runs, and
 * termpaper_send_canvas() and termpaper_on_canvas() are the canvas channels.
 *
 * Optional: #define TERMPAPER_USE_ZLIB before the implementation to gzip
 * payloads larger than 4 KB (link with -lz).
 */
#ifndef TERMPAPER_H
#define TERMPAPER_H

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
} termpaper_metadata_t;
typedef void (*termpaper_metadata_cb)(const termpaper_metadata_t *m, void *ctx);

/** interactive = 1: a handshake scope (events, heartbeat). 0: output only. */
termpaper_t *termpaper_open(int interactive);
/** 1 if the terminal accepted the scope; 0 outside Termpaper or when refused. */
int  termpaper_available(const termpaper_t *tp);
/** Register the redraw callback; it is called once now and after every rebuild. */
void termpaper_on_rebuild(termpaper_t *tp, termpaper_rebuild_cb cb, void *ctx);
/** Line feed content: `rows` 1-65535, lifetime "inf" or "con". Send it at column 1. */
int  termpaper_content(termpaper_t *tp, unsigned i, const char *html, int rows, const char *lifetime);
/** Send an event to item i's page; `data_json` is JSON text, or NULL. */
void termpaper_send(termpaper_t *tp, unsigned i, const char *name, const char *data_json);
void termpaper_on(termpaper_t *tp, unsigned i, const char *name, termpaper_event_cb cb, void *ctx);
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
void termpaper_texture(termpaper_t *tp, int t, int v, const char *keys);         /* v < 0: leave out; keys like "r=10;c=40;m=4" */
void termpaper_release_canvas(termpaper_t *tp, int v, int n);
void termpaper_release_texture(termpaper_t *tp, int t, int n);
void termpaper_pen(termpaper_t *tp, int t, const char *keys);                    /* keys: "o=1,2" or "u=32;n=95"; may be NULL */
void termpaper_pen_end(termpaper_t *tp);
void termpaper_draw_rect(termpaper_t *tp, int t, const char *keys);
void termpaper_send_canvas(termpaper_t *tp, unsigned v, const char *name, const char *data_json);
void termpaper_on_canvas(termpaper_t *tp, unsigned v, const char *name, termpaper_event_cb cb, void *ctx);

/* Lower level, used by the tests. */
void termpaper_set_output(termpaper_t *tp, FILE *out);                            /* where messages go */
uint64_t termpaper_fnv(uint64_t h, const char *text, size_t len);
void termpaper_base62(unsigned long long n, int width, char *out);       /* out: >= 12 bytes */
void termpaper_make_key(unsigned long pid, int bits, uint32_t random, char out[7]);
typedef struct { const char *key; const char *value; } termpaper_kv_t;  /* value NULL for a flag */
/** Parse a message body in place. Returns the number of keys, or -1 if malformed. */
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
#define TP_MAX_FRAME     (1 << 20)
#define TP_MAX_LISTENERS 64
#define TP_MAX_SUBS      8
#define TP_MAX_KVS       24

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

static uint32_t tp__random32(void) {
    uint32_t r = 0;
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

/* ---- time ---------------------------------------------------------------- */

static double tp__now_ms(void) {
#if TP_WINDOWS
    return (double)GetTickCount64();
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec * 1000.0 + ts.tv_nsec / 1e6;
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

static char *tp__b64_encode(const unsigned char *data, size_t len) {
    char *out = (char *)malloc(4 * ((len + 2) / 3) + 1);
    size_t o = 0;
    if (!out) return NULL;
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

/* ---- message grammar ----------------------------------------------------- */

static int tp__token(const char *s) {
    if (!*s) return 0;
    for (; *s; s++) if ((unsigned char)*s < 0x20 || (unsigned char)*s > 0x7e) return 0;
    return 1;
}

static int tp__valid_b64(const char *s) {
    int pad = 0;
    for (; *s; s++) {
        if (*s == '=') { pad++; continue; }
        if (pad || tp__b64_value(*s) < 0) return 0;
    }
    return pad <= 2;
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
        if (!tp__token(field) || (value && (!tp__token(value) || strchr(value, '=')))) return -1;
        for (j = 0; j < n; j++) if (strcmp(kvs[j].key, field) == 0) break;  /* a repeated key takes its last value */
        if (j == n) { if (n == max_kvs) return -1; n++; }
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

static const char *tp__kv(const termpaper_kv_t *kv, int n, const char *key) {
    for (int i = 0; i < n; i++) if (strcmp(kv[i].key, key) == 0) return kv[i].value;
    return NULL;
}

static int tp__has_flag(const termpaper_kv_t *kv, int n, const char *key) {
    for (int i = 0; i < n; i++) if (strcmp(kv[i].key, key) == 0 && kv[i].value == NULL) return 1;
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

static int tp__json_member(const char *json, const char *name, const char **start, size_t *len) {
    const char *p = tp__ws(json);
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

/* ---- the client ---------------------------------------------------------- */

typedef struct { unsigned item; char kind; char name[64]; termpaper_event_cb cb; void *ctx; } tp__listener;
typedef struct { char id[32]; char cmd[3]; char *keys; char *routing; char *b64; int rows; } tp__entry;
typedef struct { char h[16]; termpaper_metadata_cb cb; void *ctx; } tp__sub;

struct termpaper {
    FILE *out;
    int interactive, available, closed, running, rebuilding, want_rebuild, raw;
    char key[7];
    char k[8];
    uint64_t hash;
    char (*sent)[17];
    size_t n_sent, cap_sent;
    char confirmed[17];
    char consent;
    tp__listener listeners[TP_MAX_LISTENERS];
    int n_listeners;
    termpaper_rebuild_cb rebuild_cb;
    void *rebuild_ctx;
    tp__sub subs[TP_MAX_SUBS];
    int n_subs;
    tp__entry *cache;
    size_t n_cache, cap_cache;
    char want[24];
    int got;
    char *reply;
    int scan, hdr;
    char *frame;
    size_t frame_len, frame_cap;
    double last_beat;
    unsigned handles;
#if TP_WINDOWS
    HANDLE in;
    DWORD old_mode;
#else
    struct termios old_termios;
#endif
};

static volatile sig_atomic_t tp__interrupted = 0;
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

static void tp__enter_raw(termpaper_t *tp) {
#if TP_WINDOWS
    DWORD mode;
    if (GetFileType(tp->in) != FILE_TYPE_CHAR || !GetConsoleMode(tp->in, &mode)) return;
    if (!tp->raw) tp->old_mode = mode;
    SetConsoleMode(tp->in, mode & ~(DWORD)(ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT));
#else
    struct termios t;
    if (!isatty(STDIN_FILENO) || tcgetattr(STDIN_FILENO, &t) != 0) return;
    if (!tp->raw) tp->old_termios = t;
    t.c_lflag &= ~(tcflag_t)(ICANON | ECHO);  /* signals kept */
    t.c_cc[VMIN] = 1;
    t.c_cc[VTIME] = 0;
    tcsetattr(STDIN_FILENO, TCSANOW, &t);
#endif
    tp->raw = 1;
}

static void tp__restore(termpaper_t *tp) {
    if (!tp->raw) return;
#if TP_WINDOWS
    SetConsoleMode(tp->in, tp->old_mode);
#else
    tcsetattr(STDIN_FILENO, TCSADRAIN, &tp->old_termios);
#endif
    tp->raw = 0;
}

static void tp__push_sent(termpaper_t *tp) {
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

static void tp__write_body(termpaper_t *tp, const char *body, int hashed) {
    fputs("\x1b]1338;", tp->out);
    fputs(body, tp->out);
    fputc('\a', tp->out);
    if (hashed) {
        tp->hash = termpaper_fnv(tp->hash, body, strlen(body));
        tp__push_sent(tp);
    }
}

static void tp__line_feeds(termpaper_t *tp, int rows) {
    for (int i = 0; i < rows; i++) fputc('\n', tp->out);
    fflush(tp->out);
}

/* One message, in parts of TP_PART_BUDGET; later parts carry only k and the routing keys. */
static void tp__send_parts(termpaper_t *tp, const char *cmd, const char *keys, const char *routing, const char *b64) {
    size_t total = b64 ? strlen(b64) : 0;
    size_t head = strlen(cmd) + strlen(tp->k) + strlen(keys) + strlen(routing) + 16;
    char *body = (char *)malloc(head + (total < TP_PART_BUDGET ? total : TP_PART_BUDGET) + 1);
    if (!body) return;
    if (!b64) {
        snprintf(body, head, "%s;k=%s%s", cmd, tp->k, keys);
        tp__write_body(tp, body, tp->interactive);
    } else {
        size_t off = 0;
        int first = 1;
        do {
            size_t n = total - off > TP_PART_BUDGET ? TP_PART_BUDGET : total - off;
            int more = off + n < total;
            int len = snprintf(body, head, "%s;k=%s%s%s:", cmd, tp->k, first ? keys : routing, more ? ";p" : "");
            memcpy(body + len, b64 + off, n);
            body[len + n] = '\0';
            tp__write_body(tp, body, tp->interactive);
            off += n;
            first = 0;
        } while (off < total);
    }
    fflush(tp->out);
    free(body);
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
    char keybuf[192];
    char *b64 = NULL;
    snprintf(keybuf, sizeof keybuf, "%s", keys);
    if (data) {
#ifdef TERMPAPER_USE_ZLIB
        if (len > TP_COMPRESS) {
            size_t zlen = 0;
            unsigned char *z = tp__gzip(data, len, &zlen);
            if (z) { b64 = tp__b64_encode(z, zlen); free(z); strcat(keybuf, ";z"); }
        }
#endif
        if (!b64) b64 = tp__b64_encode(data, len);
        if (!b64) return;
    }
    if (cache_id) tp__cache_put(tp, cache_id, cmd, keybuf, routing, b64, rows);
    if (tp->k[0]) tp__send_parts(tp, cmd, keybuf, routing, b64);
    free(b64);
}

static void tp__frame_put(termpaper_t *tp, char c) {
    if (tp->frame_len + 1 >= tp->frame_cap) {
        size_t cap = tp->frame_cap ? tp->frame_cap * 2 : 256;
        void *grown = realloc(tp->frame, cap);
        if (!grown) { tp->scan = 0; return; }
        tp->frame = (char *)grown;
        tp->frame_cap = cap;
    }
    tp->frame[tp->frame_len++] = c;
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
}

static void tp__dispatch(termpaper_t *tp, char kind, unsigned item, const char *name, const char *data) {
    for (int i = 0; i < tp->n_listeners; i++) {
        tp__listener *l = &tp->listeners[i];
        if (l->kind == kind && (l->item == TERMPAPER_ANY || l->item == item) && strcmp(l->name, name) == 0) l->cb(item, name, data, l->ctx);
    }
}

static void tp__heartbeat_reply(termpaper_t *tp, const termpaper_kv_t *kv, int n) {
    const char *f, *cs;
    int in_step = 0, allowed;
    if (!tp__has_flag(kv, n, "y")) { tp->want_rebuild = 1; return; }
    f = tp__kv(kv, n, "f");
    cs = tp__kv(kv, n, "cs");
    if (f && strcmp(f, tp->confirmed) == 0) {
        in_step = 1;
    } else if (f) {
        for (size_t i = 0; i < tp->n_sent; i++) {
            if (strcmp(tp->sent[i], f) == 0) {
                memmove(tp->sent, tp->sent + i + 1, (tp->n_sent - i - 1) * sizeof *tp->sent);
                tp->n_sent -= i + 1;
                snprintf(tp->confirmed, sizeof tp->confirmed, "%s", f);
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
        if (strcmp(cmd, "sr") == 0) snprintf(want, sizeof want, "sr");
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
    if (!k || !tp->k[0] || strcmp(k, tp->k) != 0) return;
    if (strcmp(cmd, "hr") == 0) { tp__heartbeat_reply(tp, kv, n); return; }
    {
        char kind = 'i';
        item = tp__kv(kv, n, "i");
        if (!item) { item = tp__kv(kv, n, "v"); kind = 'v'; }
        if (!item || !tp__is_decimal(item)) return;
        index = (unsigned)strtoul(item, NULL, 10);
        if (strcmp(cmd, "x") == 0 && payload) {
            char *json = (char *)malloc(strlen(payload) / 4 * 3 + 4);
            const char *ns, *ds;
            size_t nl, dl;
            if (!json) return;
            json[tp__b64_decode(payload, (unsigned char *)json)] = '\0';
            if (tp__json_member(json, "name", &ns, &nl) && nl >= 2 && ns[0] == '"') {
                char name[64];
                char *data = NULL;
                size_t m = nl - 2 < sizeof name - 1 ? nl - 2 : sizeof name - 1;
                memcpy(name, ns + 1, m);
                name[m] = '\0';
                if (tp__json_member(json, "data", &ds, &dl) && (data = (char *)malloc(dl + 1))) { memcpy(data, ds, dl); data[dl] = '\0'; }
                tp__dispatch(tp, kind, index, name, data ? data : "null");
                free(data);
            }
            free(json);
        } else if (strcmp(cmd, "e") == 0) {
            char id[32];
            snprintf(id, sizeof id, kind == 'i' ? "c:%u" : "cv:%u", index);
            tp__cache_drop(tp, id);
            tp__dispatch(tp, kind, index, "closed", "null");
        }
    }
}

static void tp__feed(termpaper_t *tp, char c) {
    static const char header[] = "1338;";
    switch (tp->scan) {
    case 0:
        if (c == '\x01') { tp->scan = 1; tp->hdr = 0; }
        break;
    case 1:
        if (c == '\x01') { tp->hdr = 0; break; }
        if (c != header[tp->hdr]) { tp->scan = 0; break; }
        if (++tp->hdr == 5) { tp->scan = 2; tp->frame_len = 0; }
        break;
    default:
        if (c == '\a') {
            tp__frame_put(tp, '\0');
            tp->scan = 0;
            tp__handle(tp, tp->frame);
        } else if (tp->frame_len + 2 > TP_MAX_FRAME) {
            tp->scan = 0;
        } else {
            tp__frame_put(tp, c);
        }
    }
}

static void tp__read_input(termpaper_t *tp) {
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
    snprintf(tp->want, sizeof tp->want, "%s", want);
    tp->got = 0;
    while (!tp->got && tp__now_ms() < end) {
        tp__read_input(tp);
        if (!tp->got) tp__sleep_ms(5);
    }
    tp->want[0] = '\0';
    return tp->got;
}

static void tp__open_scope(termpaper_t *tp) {
    char body[32];
    const char *cmd, *payload, *k, *s, *cs;
    termpaper_kv_t kv[TP_MAX_KVS];
    int n;
    tp->k[0] = '\0';
    tp->available = 0;
    if (!tp->interactive) {
        snprintf(body, sizeof body, "sc;k=%s", tp->key);
        tp__write_body(tp, body, 0);
        fflush(tp->out);
        snprintf(tp->k, sizeof tp->k, "%s", tp->key);
        tp->available = 1;
        return;
    }
    snprintf(body, sizeof body, "sc;k=%s;h", tp->key);
    tp->hash = termpaper_fnv(TERMPAPER_FNV_BASIS, body, strlen(body));
    tp->n_sent = 0;
    tp__push_sent(tp);
    tp->confirmed[0] = '\0';
    tp__write_body(tp, body, 0);
    fflush(tp->out);
    if (!tp__wait(tp, "sr", TP_REPLY_MS)) return;
    n = termpaper_parse(tp->reply, &cmd, kv, TP_MAX_KVS, &payload);
    if (n < 0) return;
    k = tp__kv(kv, n, "k");
    s = tp__kv(kv, n, "s");
    cs = tp__kv(kv, n, "cs");
    if (!k || strcmp(k, tp->key) != 0 || !s || strlen(s) > 5) return;
    snprintf(tp->k, sizeof tp->k, "%s", s);
    if (cs) tp->consent = cs[0];
    tp->available = 1;
    tp->last_beat = tp__now_ms();
}

static void tp__beat(termpaper_t *tp) {
    char body[24];
    snprintf(body, sizeof body, "hb;k=%s", tp->k);
    tp__write_body(tp, body, 0);
    fflush(tp->out);
    tp->last_beat = tp__now_ms();
}

static void tp__rebuild(termpaper_t *tp) {
    tp->rebuilding = 1;
    if (tp->k[0]) {
        char body[24];
        snprintf(body, sizeof body, "sc;k=%s;x", tp->k);
        tp__write_body(tp, body, 0);
        fflush(tp->out);
    }
    tp__new_key(tp->key);
    tp__open_scope(tp);
    if (!tp->k[0]) tp__restore(tp);  /* no scope: give the terminal back to the fallback */
    if (tp->k[0]) {
        for (size_t i = 0; i < tp->n_cache; i++) {
            tp__entry *e = &tp->cache[i];
            tp__send_parts(tp, e->cmd, e->keys, e->routing, e->b64);
            if (strcmp(e->cmd, "c") == 0) tp__line_feeds(tp, e->rows);
        }
        if (tp->rebuild_cb) tp->rebuild_cb(tp, tp->rebuild_ctx);
    }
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
    if (interactive) tp__enter_raw(tp);
    tp__open_scope(tp);
    /* No Termpaper, or refused: give the terminal back to the program's fallback. */
    if (interactive && !tp->k[0]) tp__restore(tp);
#if !TP_WINDOWS
    if (interactive) signal(SIGCONT, tp__on_signal);
#endif
    return tp;
}

int termpaper_available(const termpaper_t *tp) { return tp && tp->available; }

void termpaper_on_rebuild(termpaper_t *tp, termpaper_rebuild_cb cb, void *ctx) {
    if (!tp) return;
    tp->rebuild_cb = cb;
    tp->rebuild_ctx = ctx;
    if (cb) cb(tp, ctx);
}

int termpaper_content(termpaper_t *tp, unsigned i, const char *html, int rows, const char *lifetime) {
    char keys[64], routing[24], id[32];
    if (!tp || !html || rows < 1 || rows > 65535) return -1;
    snprintf(keys, sizeof keys, ";i=%u;h=%d%s", i, rows, lifetime && strcmp(lifetime, "con") == 0 ? ";lt=con" : "");
    snprintf(routing, sizeof routing, ";i=%u", i);
    snprintf(id, sizeof id, "c:%u", i);
    tp__message(tp, "c", keys, routing, (const unsigned char *)html, strlen(html), id, rows);
    tp__line_feeds(tp, rows);
    return tp->available ? 0 : -1;
}

void termpaper_send(termpaper_t *tp, unsigned i, const char *name, const char *data_json) {
    char keys[24];
    char *json;
    size_t cap;
    if (!tp || !tp->interactive || !name) return;
    cap = strlen(name) + (data_json ? strlen(data_json) : 4) + 32;
    json = (char *)malloc(cap);
    if (!json) return;
    snprintf(json, cap, "{\"name\":\"%s\",\"data\":%s}", name, data_json ? data_json : "null");
    snprintf(keys, sizeof keys, ";i=%u", i);
    tp__message(tp, "x", keys, keys, (const unsigned char *)json, strlen(json), NULL, 0);
    free(json);
}

void termpaper_on(termpaper_t *tp, unsigned i, const char *name, termpaper_event_cb cb, void *ctx) {
    tp__listener *l;
    if (!tp || !name || !cb || tp->n_listeners == TP_MAX_LISTENERS) return;
    l = &tp->listeners[tp->n_listeners++];
    l->kind = 'i';
    l->item = i;
    snprintf(l->name, sizeof l->name, "%s", name);
    l->cb = cb;
    l->ctx = ctx;
}

void termpaper_set_output(termpaper_t *tp, FILE *out) { if (tp && out) tp->out = out; }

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

void termpaper_canvas(termpaper_t *tp, int v, const char *html, int w, int h) {
    char keys[64] = "", routing[24] = "", id[32];
    if (!tp || !html || v < 0 || v > 65535) return;
    tp__append(keys, sizeof keys, ";v=%d", v);
    if (w > 0) tp__append(keys, sizeof keys, ";w=%d", w);
    if (h > 0) tp__append(keys, sizeof keys, ";h=%d", h);
    tp__append(routing, sizeof routing, ";v=%d", v);
    snprintf(id, sizeof id, "cv:%d", v);
    tp__message(tp, "cv", keys, routing, (const unsigned char *)html, strlen(html), id, 0);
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
    for (int i = v; i < v + n; i++) { snprintf(id, sizeof id, "cv:%d", i); tp__cache_drop(tp, id); }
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
    char keys[24];
    char *json;
    size_t cap;
    if (!tp || !tp->interactive || !name) return;
    cap = strlen(name) + (data_json ? strlen(data_json) : 4) + 32;
    json = (char *)malloc(cap);
    if (!json) return;
    snprintf(json, cap, "{\"name\":\"%s\",\"data\":%s}", name, data_json ? data_json : "null");
    snprintf(keys, sizeof keys, ";v=%u", v);
    tp__message(tp, "x", keys, keys, (const unsigned char *)json, strlen(json), NULL, 0);
    free(json);
}

void termpaper_on_canvas(termpaper_t *tp, unsigned v, const char *name, termpaper_event_cb cb, void *ctx) {
    tp__listener *l;
    if (!tp || !name || !cb || tp->n_listeners == TP_MAX_LISTENERS) return;
    l = &tp->listeners[tp->n_listeners++];
    l->kind = 'v';
    l->item = v;
    snprintf(l->name, sizeof l->name, "%s", name);
    l->cb = cb;
    l->ctx = ctx;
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
    fflush(tp->out);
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
    snprintf(s->h, sizeof s->h, "s%u", ++tp->handles);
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
    tp__read_input(tp);
#if !TP_WINDOWS
    if (tp__continued) {
        tp__continued = 0;
        if (tp->interactive && tp->k[0]) { tp__enter_raw(tp); tp__beat(tp); }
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
    if (!tp) return;
    tp->running = 1;
    tp__interrupted = 0;
#if TP_WINDOWS
    SetConsoleCtrlHandler(tp__ctrl_handler, TRUE);
#else
    signal(SIGINT, tp__on_signal);
#endif
    while (tp->running && !tp__interrupted && !tp->closed) {
        termpaper_poll(tp);
        tp__sleep_ms(10);
    }
#if TP_WINDOWS
    SetConsoleCtrlHandler(tp__ctrl_handler, FALSE);
#else
    signal(SIGINT, SIG_DFL);
#endif
    tp->running = 0;
}

void termpaper_stop(termpaper_t *tp) { if (tp) tp->running = 0; }

void termpaper_close(termpaper_t *tp) {
    if (!tp) return;
    if (!tp->closed && tp->k[0]) {
        char body[24];
        snprintf(body, sizeof body, "sc;k=%s;x", tp->k);
        tp__write_body(tp, body, 0);
        fflush(tp->out);
    }
    tp->closed = 1;
    tp__restore(tp);
    for (size_t i = 0; i < tp->n_cache; i++) { free(tp->cache[i].keys); free(tp->cache[i].routing); free(tp->cache[i].b64); }
    free(tp->cache);
    free(tp->sent);
    free(tp->frame);
    free(tp->reply);
    free(tp);
}

#endif /* TERMPAPER_IMPLEMENTATION_DONE */
#endif /* TERMPAPER_IMPLEMENTATION */
