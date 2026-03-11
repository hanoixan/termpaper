/*
 * termpaper.h — single-header C client SDK for the Termpaper 1338 protocol.
 *
 * Usage:
 *   #define TERMPAPER_IMPLEMENTATION
 *   #include "termpaper.h"
 *
 * in exactly ONE .c file. All other files just #include "termpaper.h".
 *
 * Link with -lpthread on Unix.  On Windows, no extra libraries are needed
 * (Win32 threads are used).
 *
 * Optional: #define TERMPAPER_USE_ZLIB before the implementation block
 * and link with -lz to enable gzip compression for large payloads.
 */

#ifndef TERMPAPER_H
#define TERMPAPER_H

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ── Public types ────────────────────────────────────────────────────── */

typedef struct termpaper termpaper_t;
typedef void (*termpaper_event_cb)(const char *name, const char *json, void *ctx);

/* ── Public API ──────────────────────────────────────────────────────── */

termpaper_t *termpaper_create(void);
void         termpaper_destroy(termpaper_t *tp);

/*
 * Display HTML content inline in the terminal.
 * rows: terminal rows to reserve (1–65535).
 * lifetime: "inf" (persist) or "con" (removed when channel ends).
 * Returns 0 on success, -1 on error (e.g. handshake timeout).
 */
int  termpaper_set_content(termpaper_t *tp, const char *html, int rows, const char *lifetime);

/* Send a named event with a pre-encoded JSON string to the iframe. */
void termpaper_send(termpaper_t *tp, const char *name, const char *json);

/* Register / unregister event callbacks. */
void termpaper_on(termpaper_t *tp, const char *name, termpaper_event_cb cb, void *ctx);
void termpaper_off(termpaper_t *tp, const char *name, termpaper_event_cb cb);

/*
 * Query terminal window dimensions (CSS pixels).
 * Returns 0 on success, -1 on timeout.
 */
int  termpaper_get_window_size(termpaper_t *tp, int *width_px, int *height_px, double timeout_sec);

/* Close and remove the displayed content. */
void termpaper_close(termpaper_t *tp);

/* Blocking event loop — keeps the process alive while handling events. */
void termpaper_run(termpaper_t *tp);

#ifdef __cplusplus
}
#endif

#endif /* TERMPAPER_H */


/* ===================================================================== */
/* IMPLEMENTATION                                                        */
/* ===================================================================== */

#ifdef TERMPAPER_IMPLEMENTATION

/* ── Platform detection (must come before any system includes) ───────── */

#ifdef _WIN32
  #ifndef _WIN32_WINNT
    #define _WIN32_WINNT 0x0600
  #endif
#endif

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <signal.h>
#include <time.h>

#ifdef _WIN32
  #define TP_WINDOWS 1
  #ifndef WIN32_LEAN_AND_MEAN
    #define WIN32_LEAN_AND_MEAN
  #endif
  #include <windows.h>
  #include <io.h>
  #include <fcntl.h>
#else
  #define TP_WINDOWS 0
  #include <pthread.h>
  #include <unistd.h>
  #include <termios.h>
  #include <errno.h>
#endif

#ifdef TERMPAPER_USE_ZLIB
  #include <zlib.h>
#endif

/* ── Constants ───────────────────────────────────────────────────────── */

#define TP_ESC              '\x1b'
#define TP_BEL              '\x07'
#define TP_SOH              '\x01'

#define TP_SEQ_1338_START   "\x1b]1338;"
#define TP_SEQ_1338_LEN     7

#define TP_SOH_1338_PREFIX  "1338;"
#define TP_SOH_1338_PREFIX_LEN 5

#define TP_CHUNK_BUDGET     48000
#define TP_COMPRESS_THRESH  4096
#define TP_MAX_FRAME        (256 * 1024)   /* max incoming frame buffer */
#define TP_INPUT_BUF_CAP    4096
#define TP_MAX_LISTENERS    64
#define TP_MAX_PENDING      16
#define TP_MAX_KVS          16

/* ── Platform abstraction: threads, mutexes, conditions ──────────────── */

#if TP_WINDOWS

typedef HANDLE             tp_thread_t;
typedef CRITICAL_SECTION   tp_mutex_t;
typedef CONDITION_VARIABLE tp_cond_t;

/* Older MinGW headers may not declare these — provide prototypes. */
VOID WINAPI InitializeConditionVariable(PCONDITION_VARIABLE);
VOID WINAPI WakeConditionVariable(PCONDITION_VARIABLE);
BOOL WINAPI SleepConditionVariableCS(PCONDITION_VARIABLE, PCRITICAL_SECTION, DWORD);

static void tp__mutex_init(tp_mutex_t *m) { InitializeCriticalSection(m); }
static void tp__mutex_destroy(tp_mutex_t *m) { DeleteCriticalSection(m); }
static void tp__mutex_lock(tp_mutex_t *m) { EnterCriticalSection(m); }
static void tp__mutex_unlock(tp_mutex_t *m) { LeaveCriticalSection(m); }

static void tp__cond_init(tp_cond_t *c) { InitializeConditionVariable(c); }
static void tp__cond_destroy(tp_cond_t *c) { (void)c; }
static void tp__cond_signal(tp_cond_t *c) { WakeConditionVariable(c); }
static int  tp__cond_timedwait(tp_cond_t *c, tp_mutex_t *m, double sec) {
    DWORD ms = (DWORD)(sec * 1000.0);
    return SleepConditionVariableCS(c, m, ms) ? 0 : -1;
}

static DWORD WINAPI tp__thread_entry(LPVOID arg);

typedef struct { void (*fn)(void *); void *arg; } tp__thread_ctx;

static DWORD WINAPI tp__thread_entry(LPVOID arg) {
    tp__thread_ctx *ctx = (tp__thread_ctx *)arg;
    ctx->fn(ctx->arg);
    free(ctx);
    return 0;
}

static int tp__thread_create(tp_thread_t *t, void (*fn)(void *), void *arg) {
    tp__thread_ctx *ctx = (tp__thread_ctx *)malloc(sizeof(*ctx));
    if (!ctx) return -1;
    ctx->fn = fn;
    ctx->arg = arg;
    *t = CreateThread(NULL, 0, tp__thread_entry, ctx, 0, NULL);
    return *t ? 0 : -1;
}

static void tp__sleep_ms(int ms) { Sleep((DWORD)ms); }

#else /* POSIX */

typedef pthread_t          tp_thread_t;
typedef pthread_mutex_t    tp_mutex_t;
typedef pthread_cond_t     tp_cond_t;

static void tp__mutex_init(tp_mutex_t *m) { pthread_mutex_init(m, NULL); }
static void tp__mutex_destroy(tp_mutex_t *m) { pthread_mutex_destroy(m); }
static void tp__mutex_lock(tp_mutex_t *m) { pthread_mutex_lock(m); }
static void tp__mutex_unlock(tp_mutex_t *m) { pthread_mutex_unlock(m); }

static void tp__cond_init(tp_cond_t *c) { pthread_cond_init(c, NULL); }
static void tp__cond_destroy(tp_cond_t *c) { pthread_cond_destroy(c); }
static void tp__cond_signal(tp_cond_t *c) { pthread_cond_signal(c); }
static int  tp__cond_timedwait(tp_cond_t *c, tp_mutex_t *m, double sec) {
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    long ns = (long)(sec * 1e9);
    ts.tv_sec  += ns / 1000000000L;
    ts.tv_nsec += ns % 1000000000L;
    if (ts.tv_nsec >= 1000000000L) {
        ts.tv_sec  += 1;
        ts.tv_nsec -= 1000000000L;
    }
    return pthread_cond_timedwait(c, m, &ts) == 0 ? 0 : -1;
}

static void *tp__thread_entry_posix(void *arg);
typedef struct { void (*fn)(void *); void *a; } tp__thread_ctx;

static void *tp__thread_entry_posix(void *arg) {
    tp__thread_ctx *ctx = (tp__thread_ctx *)arg;
    ctx->fn(ctx->a);
    free(ctx);
    return NULL;
}

static int tp__thread_create(tp_thread_t *t, void (*fn)(void *), void *arg) {
    tp__thread_ctx *ctx = (tp__thread_ctx *)malloc(sizeof(*ctx));
    if (!ctx) return -1;
    ctx->fn = fn;
    ctx->a = arg;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    int rc = pthread_create(t, &attr, tp__thread_entry_posix, ctx);
    pthread_attr_destroy(&attr);
    if (rc != 0) { free(ctx); return -1; }
    return 0;
}

static void tp__sleep_ms(int ms) {
    struct timespec ts = { ms / 1000, (ms % 1000) * 1000000L };
    nanosleep(&ts, NULL);
}

#endif /* platform */

/* ── Base64 (RFC 4648) ───────────────────────────────────────────────── */

static const char tp__b64_enc[] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static const unsigned char tp__b64_dec[256] = {
    /* 0x00-0x2A */ 255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,
                    255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,
                    255,255,255,255,255,255,255,255,255,255,255,
    /* +  (0x2B) */ 62,
    /* 0x2C-0x2F */ 255,255,255, 63,
    /* 0-9       */ 52,53,54,55,56,57,58,59,60,61,
    /* 0x3A-0x40 */ 255,255,255,255,255,255,255,
    /* A-Z       */  0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,
    /* 0x5B-0x60 */ 255,255,255,255,255,255,
    /* a-z       */ 26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,
    /* 0x7B-0xFF */ 255,255,255,255,255,
                    255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,
                    255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,
                    255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,
                    255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,
                    255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,
                    255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,
                    255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,
                    255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,255,
};

/* Returns malloc'd string (caller frees). out_len set to length. */
static char *tp__b64_encode(const unsigned char *data, size_t len, size_t *out_len) {
    size_t olen = 4 * ((len + 2) / 3);
    char *out = (char *)malloc(olen + 1);
    if (!out) return NULL;
    size_t i = 0, j = 0;
    for (; i + 2 < len; i += 3) {
        unsigned int v = ((unsigned int)data[i] << 16) | ((unsigned int)data[i+1] << 8) | data[i+2];
        out[j++] = tp__b64_enc[(v >> 18) & 63];
        out[j++] = tp__b64_enc[(v >> 12) & 63];
        out[j++] = tp__b64_enc[(v >>  6) & 63];
        out[j++] = tp__b64_enc[ v        & 63];
    }
    if (i < len) {
        unsigned int v = (unsigned int)data[i] << 16;
        if (i + 1 < len) v |= (unsigned int)data[i+1] << 8;
        out[j++] = tp__b64_enc[(v >> 18) & 63];
        out[j++] = tp__b64_enc[(v >> 12) & 63];
        out[j++] = (i + 1 < len) ? tp__b64_enc[(v >> 6) & 63] : '=';
        out[j++] = '=';
    }
    out[j] = '\0';
    if (out_len) *out_len = j;
    return out;
}

/* Returns malloc'd buffer (caller frees). out_len set to decoded length. */
static unsigned char *tp__b64_decode(const char *b64, size_t b64_len, size_t *out_len) {
    if (b64_len == 0) { *out_len = 0; return (unsigned char *)calloc(1, 1); }
    size_t pad = 0;
    if (b64_len >= 1 && b64[b64_len-1] == '=') pad++;
    if (b64_len >= 2 && b64[b64_len-2] == '=') pad++;
    size_t olen = (b64_len / 4) * 3 - pad;
    unsigned char *out = (unsigned char *)malloc(olen + 1);
    if (!out) return NULL;
    size_t i = 0, j = 0;
    while (i < b64_len) {
        unsigned int a = tp__b64_dec[(unsigned char)b64[i++]];
        unsigned int b = (i < b64_len) ? tp__b64_dec[(unsigned char)b64[i++]] : 0;
        unsigned int c = (i < b64_len) ? tp__b64_dec[(unsigned char)b64[i++]] : 0;
        unsigned int d = (i < b64_len) ? tp__b64_dec[(unsigned char)b64[i++]] : 0;
        if (a == 255 || b == 255) break;
        unsigned int v = (a << 18) | (b << 12) | (c << 6) | d;
        if (j < olen) out[j++] = (unsigned char)(v >> 16);
        if (j < olen) out[j++] = (unsigned char)(v >> 8);
        if (j < olen) out[j++] = (unsigned char)(v);
    }
    out[j] = '\0';
    *out_len = j;
    return out;
}

/* ── Gzip compression (optional) ─────────────────────────────────────── */

#ifdef TERMPAPER_USE_ZLIB

/* Gzip compress. Returns malloc'd buffer. */
static unsigned char *tp__gzip_compress(const unsigned char *data, size_t len, size_t *out_len) {
    z_stream strm;
    memset(&strm, 0, sizeof(strm));
    /* 15 + 16 = gzip format */
    if (deflateInit2(&strm, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY) != Z_OK)
        return NULL;
    size_t bound = deflateBound(&strm, (uLong)len);
    unsigned char *out = (unsigned char *)malloc(bound);
    if (!out) { deflateEnd(&strm); return NULL; }
    strm.next_in  = (Bytef *)data;
    strm.avail_in = (uInt)len;
    strm.next_out = out;
    strm.avail_out = (uInt)bound;
    deflate(&strm, Z_FINISH);
    *out_len = strm.total_out;
    deflateEnd(&strm);
    return out;
}

/* Gzip decompress. Returns malloc'd buffer. */
static unsigned char *tp__gzip_decompress(const unsigned char *data, size_t len, size_t *out_len) {
    z_stream strm;
    memset(&strm, 0, sizeof(strm));
    if (inflateInit2(&strm, 15 + 16) != Z_OK) return NULL;

    size_t cap = len * 4;
    if (cap < 4096) cap = 4096;
    unsigned char *out = (unsigned char *)malloc(cap);
    if (!out) { inflateEnd(&strm); return NULL; }

    strm.next_in  = (Bytef *)data;
    strm.avail_in = (uInt)len;
    size_t total = 0;
    int rc;
    do {
        if (total >= cap) {
            cap *= 2;
            unsigned char *tmp = (unsigned char *)realloc(out, cap);
            if (!tmp) { free(out); inflateEnd(&strm); return NULL; }
            out = tmp;
        }
        strm.next_out  = out + total;
        strm.avail_out = (uInt)(cap - total);
        rc = inflate(&strm, Z_NO_FLUSH);
        total = cap - strm.avail_out;
    } while (rc == Z_OK);

    inflateEnd(&strm);
    if (rc != Z_STREAM_END) { free(out); return NULL; }
    *out_len = total;
    /* null-terminate for convenience */
    if (total >= cap) { out = (unsigned char *)realloc(out, total + 1); }
    if (out) out[total] = '\0';
    return out;
}

#endif /* TERMPAPER_USE_ZLIB */

/* ── Protocol: key-value pair ────────────────────────────────────────── */

typedef struct {
    char key[32];
    char value[256];
    int  is_flag;   /* 1 = valueless boolean true, 0 = has string value */
} tp__kv_t;

typedef struct {
    char     cmd[4];
    tp__kv_t kvs[TP_MAX_KVS];
    int      nkvs;
    char    *payload;   /* decoded payload (malloc'd) or NULL */
} tp__parsed_msg_t;

/* ── Protocol: encode_1338 ───────────────────────────────────────────── */

/*
 * Write a complete OSC 1338 message to buf.
 * kvs_keys/kvs_vals/kvs_flags: parallel arrays of length nkvs.
 * b64_payload: pre-encoded base64 string, or NULL.
 * Returns number of bytes written (excluding NUL).
 */
static int tp__encode_1338_raw(
    char *buf, size_t bufsize,
    const char *cmd,
    const char **kvs_keys, const char **kvs_vals, const int *kvs_flags, int nkvs,
    const char *b64_payload)
{
    int off = 0;
    off += snprintf(buf + off, bufsize - (size_t)off, "%s%s", TP_SEQ_1338_START, cmd);
    for (int i = 0; i < nkvs; i++) {
        if (kvs_flags && kvs_flags[i]) {
            off += snprintf(buf + off, bufsize - (size_t)off, ";%s", kvs_keys[i]);
        } else if (kvs_vals[i]) {
            off += snprintf(buf + off, bufsize - (size_t)off, ";%s=%s", kvs_keys[i], kvs_vals[i]);
        }
    }
    if (b64_payload) {
        off += snprintf(buf + off, bufsize - (size_t)off, ":%s", b64_payload);
    }
    if ((size_t)off < bufsize) buf[off++] = TP_BEL;
    if ((size_t)off < bufsize) buf[off] = '\0';
    return off;
}

/* Convenience: encode with payload string (auto base64, optional compress). */
static int tp__encode_1338(
    char *buf, size_t bufsize,
    const char *cmd,
    const char **kvs_keys, const char **kvs_vals, const int *kvs_flags, int nkvs,
    const char *payload)
{
    if (!payload) {
        return tp__encode_1338_raw(buf, bufsize, cmd, kvs_keys, kvs_vals, kvs_flags, nkvs, NULL);
    }

    size_t payload_len = strlen(payload);
    const unsigned char *raw = (const unsigned char *)payload;
    size_t raw_len = payload_len;
    int compressed = 0;

    unsigned char *comp_buf = NULL;

#ifdef TERMPAPER_USE_ZLIB
    if (raw_len > TP_COMPRESS_THRESH) {
        size_t comp_len = 0;
        comp_buf = tp__gzip_compress(raw, raw_len, &comp_len);
        if (comp_buf) {
            raw = comp_buf;
            raw_len = comp_len;
            compressed = 1;
        }
    }
#endif

    /* Add z flag if compressed */
    const char *all_keys[TP_MAX_KVS + 1];
    const char *all_vals[TP_MAX_KVS + 1];
    int         all_flags[TP_MAX_KVS + 1];
    int n = 0;
    for (int i = 0; i < nkvs && n < TP_MAX_KVS; i++) {
        all_keys[n] = kvs_keys[i];
        all_vals[n] = kvs_vals[i];
        all_flags[n] = kvs_flags ? kvs_flags[i] : 0;
        n++;
    }
    if (compressed) {
        all_keys[n] = "z";
        all_vals[n] = NULL;
        all_flags[n] = 1;
        n++;
    }

    size_t b64_len = 0;
    char *b64 = tp__b64_encode(raw, raw_len, &b64_len);
    free(comp_buf);

    int ret = tp__encode_1338_raw(buf, bufsize, cmd, all_keys, all_vals, all_flags, n, b64);
    free(b64);
    return ret;
}

/* ── Protocol: parse_1338 ────────────────────────────────────────────── */

/* Parse a 1338 message body (after "1338;" header stripped).
 * Fills msg struct. payload is malloc'd (caller frees via tp__parsed_msg_free). */
static int tp__parse_1338(const char *body, size_t body_len, tp__parsed_msg_t *msg) {
    memset(msg, 0, sizeof(*msg));

    /* Find colon separating header from payload */
    const char *colon = memchr(body, ':', body_len);
    size_t header_len = colon ? (size_t)(colon - body) : body_len;

    /* Parse header: split on ';' */
    const char *p = body;
    const char *end = body + header_len;
    int idx = 0;
    int compressed = 0;

    while (p < end) {
        const char *semi = memchr(p, ';', (size_t)(end - p));
        size_t seg_len = semi ? (size_t)(semi - p) : (size_t)(end - p);
        if (idx == 0) {
            /* Command */
            size_t cl = seg_len < sizeof(msg->cmd) - 1 ? seg_len : sizeof(msg->cmd) - 1;
            memcpy(msg->cmd, p, cl);
            msg->cmd[cl] = '\0';
        } else if (seg_len > 0 && msg->nkvs < TP_MAX_KVS) {
            /* Key=value or flag */
            const char *eq = memchr(p, '=', seg_len);
            tp__kv_t *kv = &msg->kvs[msg->nkvs];
            if (eq) {
                size_t kl = (size_t)(eq - p);
                if (kl >= sizeof(kv->key)) kl = sizeof(kv->key) - 1;
                memcpy(kv->key, p, kl);
                kv->key[kl] = '\0';
                size_t vl = seg_len - kl - 1;
                if (vl >= sizeof(kv->value)) vl = sizeof(kv->value) - 1;
                memcpy(kv->value, eq + 1, vl);
                kv->value[vl] = '\0';
                kv->is_flag = 0;
            } else {
                size_t kl = seg_len < sizeof(kv->key) - 1 ? seg_len : sizeof(kv->key) - 1;
                memcpy(kv->key, p, kl);
                kv->key[kl] = '\0';
                kv->value[0] = '\0';
                kv->is_flag = 1;
                /* Check for z flag */
                if (kl == 1 && kv->key[0] == 'z') {
                    compressed = 1;
                    /* Don't increment nkvs — consume z flag */
                    p = semi ? semi + 1 : end;
                    idx++;
                    continue;
                }
            }
            msg->nkvs++;
        }
        p = semi ? semi + 1 : end;
        idx++;
    }

    /* Decode payload */
    if (colon) {
        const char *b64_start = colon + 1;
        size_t b64_len = body_len - (size_t)(b64_start - body);
        if (b64_len > 0) {
            size_t dec_len = 0;
            unsigned char *decoded = tp__b64_decode(b64_start, b64_len, &dec_len);
            if (!decoded) return -1;

#ifdef TERMPAPER_USE_ZLIB
            if (compressed) {
                size_t decomp_len = 0;
                unsigned char *decomp = tp__gzip_decompress(decoded, dec_len, &decomp_len);
                free(decoded);
                if (!decomp) return -1;
                msg->payload = (char *)decomp;
            } else
#endif
            {
                if (compressed) {
                    /* Compressed but no zlib — reject */
                    free(decoded);
                    return -1;
                }
                msg->payload = (char *)decoded;
            }
        }
    }

    return 0;
}

static void tp__parsed_msg_free(tp__parsed_msg_t *msg) {
    free(msg->payload);
    msg->payload = NULL;
}

/* ── Protocol helpers ────────────────────────────────────────────────── */

/* Find a kv value by key. Returns NULL if not found. */
static const char *tp__kv_get(const tp__parsed_msg_t *msg, const char *key) {
    for (int i = 0; i < msg->nkvs; i++) {
        if (strcmp(msg->kvs[i].key, key) == 0 && !msg->kvs[i].is_flag)
            return msg->kvs[i].value;
    }
    return NULL;
}

/* Check if a flag is set. */
static int tp__kv_has_flag(const tp__parsed_msg_t *msg, const char *key) {
    for (int i = 0; i < msg->nkvs; i++) {
        if (strcmp(msg->kvs[i].key, key) == 0 && msg->kvs[i].is_flag)
            return 1;
    }
    return 0;
}

/* ── Transport: chunked sending ──────────────────────────────────────── */

/* Encode payload to base64 (with optional compression), then send in
 * chunks via encode_1338_raw.  Writes directly to stdout. */
static void tp__send_chunked_1338(
    const char *cmd,
    const char **kvs_keys, const char **kvs_vals, const int *kvs_flags, int nkvs,
    const char *payload)
{
    size_t payload_len = strlen(payload);
    const unsigned char *raw = (const unsigned char *)payload;
    size_t raw_len = payload_len;
    int compressed = 0;
    unsigned char *comp_buf = NULL;

#ifdef TERMPAPER_USE_ZLIB
    if (raw_len > TP_COMPRESS_THRESH) {
        size_t comp_len = 0;
        comp_buf = tp__gzip_compress(raw, raw_len, &comp_len);
        if (comp_buf) {
            raw = comp_buf;
            raw_len = comp_len;
            compressed = 1;
        }
    }
#endif

    size_t b64_len = 0;
    char *b64 = tp__b64_encode(raw, raw_len, &b64_len);
    free(comp_buf);
    if (!b64) return;

    /* Build kvs with z flag if compressed */
    const char *all_keys[TP_MAX_KVS + 2];
    const char *all_vals[TP_MAX_KVS + 2];
    int         all_flags[TP_MAX_KVS + 2];
    int n = 0;
    for (int i = 0; i < nkvs && n < TP_MAX_KVS; i++) {
        all_keys[n] = kvs_keys[i];
        all_vals[n] = kvs_vals[i];
        all_flags[n] = kvs_flags ? kvs_flags[i] : 0;
        n++;
    }
    if (compressed) {
        all_keys[n] = "z"; all_vals[n] = NULL; all_flags[n] = 1; n++;
    }

    if (b64_len <= TP_CHUNK_BUDGET) {
        /* Single message */
        char *buf = (char *)malloc(b64_len + 512);
        if (buf) {
            int len = tp__encode_1338_raw(buf, b64_len + 512, cmd,
                                          all_keys, all_vals, all_flags, n, b64);
            fwrite(buf, 1, (size_t)len, stdout);
            fflush(stdout);
            free(buf);
        }
    } else {
        /* Multipart */
        size_t offset = 0;
        int ci = 0;
        while (offset < b64_len) {
            size_t chunk_len = b64_len - offset;
            if (chunk_len > TP_CHUNK_BUDGET) chunk_len = TP_CHUNK_BUDGET;
            int is_last = (offset + chunk_len >= b64_len);

            /* Temporarily null-terminate this chunk */
            char saved = b64[offset + chunk_len];
            b64[offset + chunk_len] = '\0';

            const char *ck[TP_MAX_KVS + 2];
            const char *cv[TP_MAX_KVS + 2];
            int         cf[TP_MAX_KVS + 2];
            int cn = 0;

            if (ci == 0) {
                /* First part: all kvs + p flag */
                for (int i = 0; i < n; i++) {
                    ck[cn] = all_keys[i]; cv[cn] = all_vals[i]; cf[cn] = all_flags[i]; cn++;
                }
                if (!is_last) {
                    ck[cn] = "p"; cv[cn] = NULL; cf[cn] = 1; cn++;
                }
            } else if (!is_last) {
                /* Middle part: p flag only */
                ck[0] = "p"; cv[0] = NULL; cf[0] = 1; cn = 1;
            }
            /* Final part (ci > 0 && is_last): no kvs */

            char *buf = (char *)malloc(chunk_len + 512);
            if (buf) {
                int len = tp__encode_1338_raw(buf, chunk_len + 512, cmd,
                                              ck, cv, cf, cn, b64 + offset);
                fwrite(buf, 1, (size_t)len, stdout);
                fflush(stdout);
                free(buf);
            }

            b64[offset + chunk_len] = saved;
            offset += chunk_len;
            ci++;
        }
    }
    free(b64);
}

/* ── Terminal raw mode ───────────────────────────────────────────────── */

typedef struct {
#if TP_WINDOWS
    HANDLE  handle;
    DWORD   old_mode;
    int     saved;
#else
    struct termios old_termios;
    int            saved;
#endif
} tp__term_state_t;

static void tp__enter_raw_mode(tp__term_state_t *st) {
    memset(st, 0, sizeof(*st));
#if TP_WINDOWS
    st->handle = GetStdHandle(STD_INPUT_HANDLE);
    if (st->handle == INVALID_HANDLE_VALUE) return;
    if (!GetConsoleMode(st->handle, &st->old_mode)) return;
    st->saved = 1;
    DWORD mode = st->old_mode;
    mode &= ~(ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT);
    SetConsoleMode(st->handle, mode);
#else
    int fd = fileno(stdin);
    if (tcgetattr(fd, &st->old_termios) != 0) return;
    st->saved = 1;
    struct termios raw = st->old_termios;
    /* cbreak mode: disable canonical + echo, keep ISIG */
    raw.c_lflag &= ~((tcflag_t)ICANON | (tcflag_t)ECHO);
    raw.c_cc[VMIN] = 1;
    raw.c_cc[VTIME] = 0;
    tcsetattr(fd, TCSANOW, &raw);
#endif
}

static void tp__restore_term(tp__term_state_t *st) {
    if (!st->saved) return;
#if TP_WINDOWS
    SetConsoleMode(st->handle, st->old_mode);
#else
    tcsetattr(fileno(stdin), TCSADRAIN, &st->old_termios);
#endif
    st->saved = 0;
}

/* ── Internal state structures ───────────────────────────────────────── */

typedef struct {
    char               name[64];
    termpaper_event_cb cb;
    void              *ctx;
} tp__listener_t;

typedef struct {
    int        id;         /* channel id or handle id */
    int        signaled;
    int        accepted;   /* for channel ready: was y flag set? */
    int        width_px;   /* for metadata response */
    int        height_px;
    tp_mutex_t mu;
    tp_cond_t  cv;
} tp__pending_t;

struct termpaper {
    /* Public state */
    int             active_channel;
    int             channel_valid;  /* is active_channel set? */
    int             channel_counter;
    int             handle_counter;
    int             rows;
    char           *last_html;
    int             last_rows;
    char            last_lifetime[8];

    /* Listeners */
    tp__listener_t  listeners[TP_MAX_LISTENERS];
    int             nlisteners;
    tp_mutex_t      listener_mu;

    /* Pending channel handshakes */
    tp__pending_t  *pending_channels[TP_MAX_PENDING];
    int             npending_channels;
    tp_mutex_t      pending_mu;

    /* Pending metadata queries */
    tp__pending_t  *pending_metadata[TP_MAX_PENDING];
    int             npending_meta;

    /* Reader thread */
    tp_thread_t     reader_thread;
    int             reader_started;
    volatile int    stop_flag;
    volatile int    running;
    tp__term_state_t term_state;

    /* Signal handling */
#if !TP_WINDOWS
    struct sigaction old_sigint;
    struct sigaction old_sigtstp;
#endif
};

/* ── Forward declarations ────────────────────────────────────────────── */

static void tp__reader_loop(void *arg);
static void tp__handle_incoming(termpaper_t *tp, const char *body, size_t len);

/* ── Singleton for signal handlers ───────────────────────────────────── */

static termpaper_t *tp__signal_instance = NULL;

/* ── Client implementation ───────────────────────────────────────────── */

termpaper_t *termpaper_create(void) {
    termpaper_t *tp = (termpaper_t *)calloc(1, sizeof(termpaper_t));
    if (!tp) return NULL;
    tp->active_channel = -1;
    tp->channel_valid = 0;
    strncpy(tp->last_lifetime, "inf", sizeof(tp->last_lifetime) - 1);
    tp__mutex_init(&tp->listener_mu);
    tp__mutex_init(&tp->pending_mu);
    return tp;
}

void termpaper_destroy(termpaper_t *tp) {
    if (!tp) return;
    termpaper_close(tp);
    tp->stop_flag = 1;
    /* Restore terminal before waiting for reader thread */
    if (tp->reader_started) {
        tp__restore_term(&tp->term_state);
        tp__sleep_ms(100);
    }
    free(tp->last_html);
    tp__mutex_destroy(&tp->listener_mu);
    tp__mutex_destroy(&tp->pending_mu);
    if (tp__signal_instance == tp) tp__signal_instance = NULL;
    free(tp);
}

static void tp__ensure_reader(termpaper_t *tp) {
    if (tp->reader_started) return;
    tp__enter_raw_mode(&tp->term_state);
    tp->reader_started = 1;
    tp__thread_create(&tp->reader_thread, tp__reader_loop, tp);
}

static int tp__next_channel_id(termpaper_t *tp) {
    int id = tp->channel_counter;
    tp->channel_counter = (tp->channel_counter + 1) & 0xFF;
    return id;
}

static int tp__next_handle(termpaper_t *tp) {
    tp->handle_counter = (tp->handle_counter + 1) & 0x7FFFFFFF;
    return tp->handle_counter;
}

int termpaper_set_content(termpaper_t *tp, const char *html, int rows, const char *lifetime) {
    if (!tp || !html) return -1;
    if (!lifetime) lifetime = "inf";

    tp__ensure_reader(tp);

    int channel_id = tp__next_channel_id(tp);

    /* Create pending entry for channel handshake */
    tp__pending_t *pend = (tp__pending_t *)calloc(1, sizeof(*pend));
    if (!pend) return -1;
    pend->id = channel_id;
    tp__mutex_init(&pend->mu);
    tp__cond_init(&pend->cv);

    tp__mutex_lock(&tp->pending_mu);
    if (tp->npending_channels < TP_MAX_PENDING) {
        tp->pending_channels[tp->npending_channels++] = pend;
    }
    tp__mutex_unlock(&tp->pending_mu);

    /* Send start channel: s;i=<id> */
    char buf[128];
    const char *keys[] = {"i"};
    char id_str[16];
    snprintf(id_str, sizeof(id_str), "%d", channel_id);
    const char *vals[] = {id_str};
    int flags[] = {0};
    int len = tp__encode_1338_raw(buf, sizeof(buf), "s", keys, vals, flags, 1, NULL);
    fwrite(buf, 1, (size_t)len, stdout);
    fflush(stdout);

    /* Wait for ready response (2 second timeout) */
    tp__mutex_lock(&pend->mu);
    if (!pend->signaled) {
        tp__cond_timedwait(&pend->cv, &pend->mu, 2.0);
    }
    int ok = pend->signaled && pend->accepted;
    tp__mutex_unlock(&pend->mu);

    /* Remove from pending list */
    tp__mutex_lock(&tp->pending_mu);
    for (int i = 0; i < tp->npending_channels; i++) {
        if (tp->pending_channels[i] == pend) {
            tp->pending_channels[i] = tp->pending_channels[--tp->npending_channels];
            break;
        }
    }
    tp__mutex_unlock(&tp->pending_mu);

    tp__cond_destroy(&pend->cv);
    tp__mutex_destroy(&pend->mu);
    free(pend);

    if (!ok) return -1;

    tp->active_channel = channel_id;
    tp->channel_valid = 1;

    /* Send content: c;h=<rows>;i=<id>;lt=<lifetime>:<html> */
    char rows_str[16], cid_str[16];
    snprintf(rows_str, sizeof(rows_str), "%d", rows);
    snprintf(cid_str, sizeof(cid_str), "%d", channel_id);
    const char *c_keys[] = {"h", "i", "lt"};
    const char *c_vals[] = {rows_str, cid_str, lifetime};
    int         c_flags[] = {0, 0, 0};
    tp__send_chunked_1338("c", c_keys, c_vals, c_flags, 3, html);

    /* Write newlines to reserve screen space */
    for (int i = 0; i < rows; i++) fputc('\n', stdout);
    fflush(stdout);

    /* Cache for rebuild */
    free(tp->last_html);
    tp->last_html = (char *)malloc(strlen(html) + 1);
    if (tp->last_html) strcpy(tp->last_html, html);
    tp->rows = rows;
    tp->last_rows = rows;
    strncpy(tp->last_lifetime, lifetime, sizeof(tp->last_lifetime) - 1);
    tp->last_lifetime[sizeof(tp->last_lifetime) - 1] = '\0';

    return 0;
}

void termpaper_send(termpaper_t *tp, const char *name, const char *json) {
    if (!tp || !tp->channel_valid) return;

    /* Build JSON: {"name":"<name>","data":<json>} */
    size_t name_len = strlen(name);
    size_t json_len = json ? strlen(json) : 4; /* "null" */
    size_t buf_len = name_len + json_len + 32;
    char *payload = (char *)malloc(buf_len);
    if (!payload) return;
    snprintf(payload, buf_len, "{\"name\":\"%s\",\"data\":%s}", name, json ? json : "null");

    char cid_str[16];
    snprintf(cid_str, sizeof(cid_str), "%d", tp->active_channel);
    const char *keys[] = {"i"};
    const char *vals[] = {cid_str};
    int         flags[] = {0};

    /* Use encode (not chunked) — events are typically small */
    char *buf = (char *)malloc(strlen(payload) * 2 + 256);
    if (buf) {
        int len = tp__encode_1338(buf, strlen(payload) * 2 + 256, "x",
                                  keys, vals, flags, 1, payload);
        fwrite(buf, 1, (size_t)len, stdout);
        fflush(stdout);
        free(buf);
    }
    free(payload);
}

void termpaper_on(termpaper_t *tp, const char *name, termpaper_event_cb cb, void *ctx) {
    if (!tp || !name || !cb) return;
    tp__mutex_lock(&tp->listener_mu);
    if (tp->nlisteners < TP_MAX_LISTENERS) {
        tp__listener_t *l = &tp->listeners[tp->nlisteners++];
        strncpy(l->name, name, sizeof(l->name) - 1);
        l->name[sizeof(l->name) - 1] = '\0';
        l->cb = cb;
        l->ctx = ctx;
    }
    tp__mutex_unlock(&tp->listener_mu);
}

void termpaper_off(termpaper_t *tp, const char *name, termpaper_event_cb cb) {
    if (!tp || !name || !cb) return;
    tp__mutex_lock(&tp->listener_mu);
    for (int i = 0; i < tp->nlisteners; i++) {
        if (tp->listeners[i].cb == cb && strcmp(tp->listeners[i].name, name) == 0) {
            tp->listeners[i] = tp->listeners[--tp->nlisteners];
            break;
        }
    }
    tp__mutex_unlock(&tp->listener_mu);
}

int termpaper_get_window_size(termpaper_t *tp, int *width_px, int *height_px, double timeout_sec) {
    if (!tp) return -1;
    tp__ensure_reader(tp);

    int handle = tp__next_handle(tp);

    tp__pending_t *pend = (tp__pending_t *)calloc(1, sizeof(*pend));
    if (!pend) return -1;
    pend->id = handle;
    tp__mutex_init(&pend->mu);
    tp__cond_init(&pend->cv);

    tp__mutex_lock(&tp->pending_mu);
    if (tp->npending_meta < TP_MAX_PENDING) {
        tp->pending_metadata[tp->npending_meta++] = pend;
    }
    tp__mutex_unlock(&tp->pending_mu);

    /* Send: mq;h=<handle>;wh;ww */
    char buf[128];
    char h_str[16];
    snprintf(h_str, sizeof(h_str), "%d", handle);
    const char *keys[] = {"h", "wh", "ww"};
    const char *vals[] = {h_str, NULL, NULL};
    int         flags[] = {0, 1, 1};
    int len = tp__encode_1338_raw(buf, sizeof(buf), "mq", keys, vals, flags, 3, NULL);
    fwrite(buf, 1, (size_t)len, stdout);
    fflush(stdout);

    /* Wait for response */
    tp__mutex_lock(&pend->mu);
    if (!pend->signaled) {
        tp__cond_timedwait(&pend->cv, &pend->mu, timeout_sec);
    }
    int ok = pend->signaled;
    if (ok) {
        if (width_px)  *width_px  = pend->width_px;
        if (height_px) *height_px = pend->height_px;
    }
    tp__mutex_unlock(&pend->mu);

    /* Remove from pending */
    tp__mutex_lock(&tp->pending_mu);
    for (int i = 0; i < tp->npending_meta; i++) {
        if (tp->pending_metadata[i] == pend) {
            tp->pending_metadata[i] = tp->pending_metadata[--tp->npending_meta];
            break;
        }
    }
    tp__mutex_unlock(&tp->pending_mu);

    tp__cond_destroy(&pend->cv);
    tp__mutex_destroy(&pend->mu);
    free(pend);

    return ok ? 0 : -1;
}

void termpaper_close(termpaper_t *tp) {
    if (!tp || !tp->channel_valid) return;

    char buf[128];
    char id_str[16];
    snprintf(id_str, sizeof(id_str), "%d", tp->active_channel);
    const char *keys[] = {"i"};
    const char *vals[] = {id_str};
    int         flags[] = {0};
    int len = tp__encode_1338_raw(buf, sizeof(buf), "e", keys, vals, flags, 1, NULL);
    fwrite(buf, 1, (size_t)len, stdout);
    fflush(stdout);

    tp->channel_valid = 0;
    tp->active_channel = -1;
    tp->rows = 0;
}

/* ── Stdin reader thread ─────────────────────────────────────────────── */

static int tp__read_char(termpaper_t *tp) {
    (void)tp;
    /* Returns character value (0-255) or -1 on EOF, -2 on retry. */
#if TP_WINDOWS
    HANDLE h = GetStdHandle(STD_INPUT_HANDLE);
    char c;
    DWORD nread;
    if (!ReadFile(h, &c, 1, &nread, NULL) || nread == 0) return -1;
    return (unsigned char)c;
#else
    unsigned char c;
    ssize_t n = read(fileno(stdin), &c, 1);
    if (n == 1) return (int)c;
    if (n == 0) return -1; /* EOF */
    /* I/O error: backoff and retry */
    tp__sleep_ms(50);
    return -2;
#endif
}

static void tp__reader_loop(void *arg) {
    termpaper_t *tp = (termpaper_t *)arg;

    /* State machine for SOH 1338; <body> BEL */
    enum { NORMAL, READING_HEADER, IN_FRAME } state = NORMAL;
    char header_buf[8];
    int  header_len = 0;
    char *frame_buf = NULL;
    size_t frame_cap = 0;
    size_t frame_len = 0;

    while (!tp->stop_flag) {
        int ch = tp__read_char(tp);
        if (ch == -1) break;   /* EOF */
        if (ch == -2) continue; /* retry */

        switch (state) {
        case NORMAL:
            if (ch == TP_SOH) {
                state = READING_HEADER;
                header_len = 0;
            }
            /* else: keyboard input — discarded (no input buffer needed for C SDK) */
            break;

        case READING_HEADER:
            header_buf[header_len++] = (char)ch;
            if (header_len == TP_SOH_1338_PREFIX_LEN) {
                if (memcmp(header_buf, TP_SOH_1338_PREFIX, TP_SOH_1338_PREFIX_LEN) == 0) {
                    state = IN_FRAME;
                    frame_len = 0;
                } else {
                    state = NORMAL;
                }
                header_len = 0;
            }
            break;

        case IN_FRAME:
            if (ch == TP_BEL) {
                /* Deliver message */
                if (frame_buf && frame_len > 0) {
                    tp__handle_incoming(tp, frame_buf, frame_len);
                }
                frame_len = 0;
                state = NORMAL;
            } else {
                /* Grow frame buffer if needed */
                if (frame_len >= frame_cap) {
                    size_t new_cap = frame_cap ? frame_cap * 2 : 4096;
                    if (new_cap > TP_MAX_FRAME) {
                        /* Too large — discard frame */
                        state = NORMAL;
                        frame_len = 0;
                        break;
                    }
                    char *tmp = (char *)realloc(frame_buf, new_cap);
                    if (!tmp) { state = NORMAL; frame_len = 0; break; }
                    frame_buf = tmp;
                    frame_cap = new_cap;
                }
                frame_buf[frame_len++] = (char)ch;
            }
            break;
        }
    }

    free(frame_buf);
}

/* ── Incoming message dispatch ───────────────────────────────────────── */

static void tp__handle_incoming(termpaper_t *tp, const char *body, size_t len) {
    tp__parsed_msg_t msg;
    if (tp__parse_1338(body, len, &msg) != 0) return;

    if (strcmp(msg.cmd, "r") == 0) {
        /* Ready response for channel start */
        const char *i_str = tp__kv_get(&msg, "i");
        int accepted = tp__kv_has_flag(&msg, "y");
        if (i_str && accepted) {
            int channel_id = atoi(i_str);
            tp__mutex_lock(&tp->pending_mu);
            for (int j = 0; j < tp->npending_channels; j++) {
                tp__pending_t *p = tp->pending_channels[j];
                if (p->id == channel_id) {
                    tp__mutex_lock(&p->mu);
                    p->signaled = 1;
                    p->accepted = 1;
                    tp__cond_signal(&p->cv);
                    tp__mutex_unlock(&p->mu);
                    break;
                }
            }
            tp__mutex_unlock(&tp->pending_mu);
        }
    } else if (strcmp(msg.cmd, "x") == 0) {
        /* Event from iframe */
        if (msg.payload) {
            /* Extract "name" and "data" from JSON payload.
             * Simple extraction — look for "name":"..." pattern. */
            const char *name_key = "\"name\":\"";
            const char *np = strstr(msg.payload, name_key);
            char event_name[64] = "";
            if (np) {
                np += strlen(name_key);
                const char *ne = strchr(np, '"');
                if (ne) {
                    size_t nl = (size_t)(ne - np);
                    if (nl >= sizeof(event_name)) nl = sizeof(event_name) - 1;
                    memcpy(event_name, np, nl);
                    event_name[nl] = '\0';
                }
            }
            /* Fire listeners */
            tp__mutex_lock(&tp->listener_mu);
            for (int j = 0; j < tp->nlisteners; j++) {
                if (strcmp(tp->listeners[j].name, event_name) == 0) {
                    tp->listeners[j].cb(event_name, msg.payload, tp->listeners[j].ctx);
                }
            }
            tp__mutex_unlock(&tp->listener_mu);
        }
    } else if (strcmp(msg.cmd, "mr") == 0) {
        /* Metadata response */
        const char *h_str = tp__kv_get(&msg, "h");
        if (h_str) {
            int handle = atoi(h_str);
            const char *wh_str = tp__kv_get(&msg, "wh");
            const char *ww_str = tp__kv_get(&msg, "ww");
            tp__mutex_lock(&tp->pending_mu);
            for (int j = 0; j < tp->npending_meta; j++) {
                tp__pending_t *p = tp->pending_metadata[j];
                if (p->id == handle) {
                    tp__mutex_lock(&p->mu);
                    p->signaled = 1;
                    if (wh_str) p->height_px = atoi(wh_str);
                    if (ww_str) p->width_px  = atoi(ww_str);
                    tp__cond_signal(&p->cv);
                    tp__mutex_unlock(&p->mu);
                    break;
                }
            }
            tp__mutex_unlock(&tp->pending_mu);
        }
    } else if (strcmp(msg.cmd, "e") == 0) {
        /* Channel ended by terminal */
        const char *i_str = tp__kv_get(&msg, "i");
        if (i_str) {
            int channel_id = atoi(i_str);
            if (tp->channel_valid && tp->active_channel == channel_id) {
                tp->channel_valid = 0;
                tp->active_channel = -1;
            }
        }
    }

    tp__parsed_msg_free(&msg);
}

/* ── Signal handlers ─────────────────────────────────────────────────── */

#if TP_WINDOWS
static BOOL WINAPI tp__console_handler(DWORD type) {
    if (type == CTRL_C_EVENT && tp__signal_instance) {
        tp__signal_instance->running = 0;
        return TRUE;
    }
    return FALSE;
}
#else
static void tp__sigint_handler(int sig) {
    (void)sig;
    if (tp__signal_instance) tp__signal_instance->running = 0;
}
#endif

void termpaper_run(termpaper_t *tp) {
    if (!tp) return;
    tp->running = 1;
    tp__signal_instance = tp;
    tp__ensure_reader(tp);

#if TP_WINDOWS
    SetConsoleCtrlHandler(tp__console_handler, TRUE);
#else
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = tp__sigint_handler;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGINT, &sa, &tp->old_sigint);
#endif

    while (tp->running) {
        tp__sleep_ms(50);
    }

#if TP_WINDOWS
    SetConsoleCtrlHandler(tp__console_handler, FALSE);
#else
    sigaction(SIGINT, &tp->old_sigint, NULL);
#endif

    tp->stop_flag = 1;
    tp__restore_term(&tp->term_state);
}

#endif /* TERMPAPER_IMPLEMENTATION */
