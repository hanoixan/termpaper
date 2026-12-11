#define __USE_MINGW_ANSI_STDIO 1  /* %llu with MinGW's msvcrt */
#ifndef _WIN32
#define _GNU_SOURCE  /* posix_openpt and friends, for the pseudo-terminal test */
#endif
#include <stdio.h>

/* Blob streaming reads go through this, so a test can make a read fail mid-file. */
static size_t test_fread(void *buf, size_t n, FILE *f, int *error);
#define TERMPAPER_TEST_FREAD test_fread
/* The client's clock: real, or a fake one the blob tests move on as parts are read. */
static double test_now(void);
#define TERMPAPER_TEST_NOW test_now
/* Keys' random bits: real, or the same value for the next `random_repeats` draws, then that value plus one. */
#include <stdint.h>
static int random_repeats = -1;
static uint32_t random_value = 0;
static int test_random(uint32_t *r) {
    if (random_repeats < 0) return 0;
    *r = random_repeats > 0 ? random_value : random_value + 1;
    if (random_repeats > 0) random_repeats--;
    return 1;
}
#define TERMPAPER_TEST_RANDOM test_random
#ifdef _WIN32
/* Raw mode's console calls go through these, so a test can see the modes set. */
#include <windows.h>
static DWORD test_GetFileType(HANDLE h);
static BOOL test_GetConsoleMode(HANDLE h, LPDWORD mode);
static BOOL test_SetConsoleMode(HANDLE h, DWORD mode);
#define TERMPAPER_TEST_CONSOLE 1
#endif
#ifndef _WIN32
#include <signal.h>
/* Ctrl+Z in the tests: count the stop instead of stopping the test. With cont_on_stop the job is
   resumed (fg) at once; with real_stop (a forked child) it really stops. */
static int test_stops = 0, cont_on_stop = 0;
static void (*real_stop)(void) = NULL;
static void test_stop(void) {
    test_stops++;
    if (real_stop) real_stop();
    if (cont_on_stop) raise(SIGCONT);
}
#define TERMPAPER_TEST_STOP test_stop
#endif
/* Signal keys no page kept (RFC 7.4): recorded instead of raised, so the tests go on running. */
static char raised[16];
static int n_raised = 0;
static int test_raise(void *tp, char c) {
    (void)tp;
    if (n_raised + 1 < (int)sizeof raised) { raised[n_raised++] = c; raised[n_raised] = '\0'; }
    return 1;
}
#define TERMPAPER_TEST_RAISE(tp, c) test_raise(tp, c)
#define TERMPAPER_IMPLEMENTATION
#include "../termpaper.h"
#include "vectors.inc"

#include <stdio.h>
#include <string.h>
#ifndef _WIN32
#include <fcntl.h>
#include <sys/wait.h>
#include <sys/ioctl.h>
#endif

static int failures = 0;
/* Results go to stderr; stdout, where clients write before a test can redirect them, goes to out/stdout.txt. */
#define CHECK(cond, ...) do { if (!(cond)) { failures++; fprintf(stderr, "FAIL line %d: ", __LINE__); fprintf(stderr, __VA_ARGS__); fprintf(stderr, "\n"); } } while (0)
#define COUNT(a) (sizeof(a) / sizeof((a)[0]))

static void hex64(unsigned long long h, char out[17]) { snprintf(out, 17, "%016llx", h); }

static void run_client(termpaper_t *tp, int i) {
    const char *call = CLIENTS[i].call;
    if (!strcmp(call, "canvas")) {
        if (CLIENTS[i].lifetime) termpaper_canvas_lifetime(tp, CLIENTS[i].v, CLIENTS[i].html, CLIENTS[i].w, CLIENTS[i].h, CLIENTS[i].lifetime);
        else termpaper_canvas(tp, CLIENTS[i].v, CLIENTS[i].html, CLIENTS[i].w, CLIENTS[i].h);
    }
    else if (!strcmp(call, "content")) termpaper_content(tp, (unsigned)CLIENTS[i].i, CLIENTS[i].html, 0, CLIENTS[i].cb, CLIENTS[i].lifetime);
    else if (!strcmp(call, "texture")) termpaper_texture(tp, CLIENTS[i].t, CLIENTS[i].v, CLIENTS[i].keys);
    else if (!strcmp(call, "pen") || !strcmp(call, "glyphs")) termpaper_pen(tp, CLIENTS[i].t, CLIENTS[i].keys);
    else if (!strcmp(call, "pen_end")) termpaper_pen_end(tp);
    else if (!strcmp(call, "draw_rect")) termpaper_draw_rect(tp, CLIENTS[i].t, CLIENTS[i].keys);
    else if (!strcmp(call, "release_canvas")) termpaper_release_canvas(tp, CLIENTS[i].v, CLIENTS[i].n);
    else if (!strcmp(call, "release_texture")) termpaper_release_texture(tp, CLIENTS[i].t, CLIENTS[i].n);
}

/* The bodies of the 1533 messages in `text`, one per line. */
static void bodies(const char *text, char *out, size_t cap) {
    size_t o = 0;
    out[0] = '\0';
    while ((text = strstr(text, "\x1b]1533;")) != NULL) {
        const char *end = strchr(text, '\a');
        size_t len;
        if (!end) break;
        text += 7;
        len = (size_t)(end - text);
        o += snprintf(out + o, o < cap ? cap - o : 0, "%s%.*s", o ? "\n" : "", (int)len, text);
        text = end + 1;
    }
}

static int canvas_event_count = 0;
static void on_canvas_event(unsigned item, const char *name, const char *data, void *ctx) {
    (void)ctx;
    if (item == 2 && !strcmp(name, "click") && !strcmp(data, "5")) canvas_event_count++;
}

/* ---- blobs (RFC 9.9) --------------------------------------------------------- */

static int fail_read_at = 0;  /* the n-th streaming read fails; 0: none */
static int stream_reads = 0;
static int fake_clock = 0;     /* 1: test_now() returns fake_ms, which each streaming read moves on */
static double fake_ms = 0, ms_per_read = 0;
#ifndef _WIN32
/* Ctrl+Z during a handshake: the first read of the clock while this client waits for its sr (tp__wait
   reads the clock in its loop, after it has set want) raises SIGTSTP. NULL: none. */
static termpaper_t *stop_while_waiting = NULL;
#endif
static double test_now(void) {
#ifndef _WIN32
    if (stop_while_waiting && !strncmp(stop_while_waiting->want, "sr:", 3)) {
        stop_while_waiting = NULL;
        raise(SIGTSTP);
    }
#endif
    return fake_clock ? fake_ms : tp__clock_ms();
}
static size_t test_fread(void *buf, size_t n, FILE *f, int *error) {
    size_t got;
    fake_ms += ms_per_read;
    if (fail_read_at && ++stream_reads == fail_read_at) { *error = 1; return 0; }
    got = fread(buf, 1, n, f);
    *error = ferror(f) != 0;
    return got;
}

static FILE *blob_sink = NULL;  /* where the blob tests' scopes write when not captured */
static int blob_errors = 0;
static char last_blob_error[256];
static void on_blob_error(unsigned item, const char *name, const char *data, void *ctx) {
    (void)item; (void)ctx;
    if (!strcmp(name, "blob-error")) { blob_errors++; snprintf(last_blob_error, sizeof last_blob_error, "%s", data); }
}

/* Run `call(tp, arg)` with tp's output captured; the 1533 bodies it wrote, one per line, in `out`. */
static void capture(termpaper_t *tp, void (*call)(termpaper_t *, const void *), const void *arg, char *out, size_t cap) {
    char *raw;
    long size;
    size_t n;
    FILE *before = tp->out;
    FILE *f = fopen("out/capture.txt", "w+b");
    out[0] = '\0';
    if (!f) { CHECK(0, "cannot open out/capture.txt"); return; }
    termpaper_set_output(tp, f);
    call(tp, arg);
    fflush(f);
    fseek(f, 0, SEEK_END);
    size = ftell(f);
    rewind(f);
    raw = (char *)malloc((size_t)size + 1);
    if (raw) {
        n = fread(raw, 1, (size_t)size, f);
        raw[n] = '\0';
        bodies(raw, out, cap);
        free(raw);
    }
    fclose(f);
    termpaper_set_output(tp, before);
}

static void send_vector(termpaper_t *tp, const void *arg) {
    int i = *(const int *)arg;
    termpaper_blob_bytes(tp, BLOB_SEND[i].v, BLOB_SEND[i].name, BLOB_SEND[i].text, strlen(BLOB_SEND[i].text), BLOB_SEND[i].mime);
}
static void replay_canvas_1(termpaper_t *tp, const void *arg) { (void)arg; tp__blob_replay(tp, 1); }
static void replay_all(termpaper_t *tp, const void *arg) { (void)arg; tp__replay(tp, tp->k); }
static void blob_file(termpaper_t *tp, const void *arg) { termpaper_blob_file(tp, 1, "f", (const char *)arg, NULL); }
static void blob_named(termpaper_t *tp, const void *arg) { termpaper_blob_bytes(tp, 1, (const char *)arg, "abc", 3, NULL); }
static void refuse(termpaper_t *tp, const void *arg) {
    char body[128];
    snprintf(body, sizeof body, "%s", (const char *)arg);
    tp__handle(tp, body);
}
typedef struct { const unsigned char *data; size_t len; } bytes_arg;
static void blob_big_bytes(termpaper_t *tp, const void *arg) {
    const bytes_arg *a = (const bytes_arg *)arg;
    termpaper_blob_bytes(tp, 1, "big", a->data, a->len, "image/png");
}
static void blob_big_file(termpaper_t *tp, const void *arg) { termpaper_blob_file(tp, 1, "big", (const char *)arg, "image/png"); }

/* A handshake scope with short id 1, without a terminal: what the blob tests need. */
static termpaper_t *interactive_scope(void) {
    termpaper_t *tp = termpaper_open(0);
    tp->interactive = 1;
    snprintf(tp->k, sizeof tp->k, "1");
    tp->last_beat = tp__now_ms();  /* as tp__open_scope leaves it */
    termpaper_set_output(tp, blob_sink);
    return tp;
}

/* tp__open_scope against a terminal that answers its sc with `body` (an sr): the reply waits on a pipe
   standing in for stdin. */
static void open_scope_with_body(termpaper_t *tp, const char *body) {
    char reply[160];
    int n = snprintf(reply, sizeof reply, "\x01" "1533;%s\a", body);
#ifdef _WIN32
    HANDLE r, w, before = tp->in;
    DWORD wrote = 0;
    if (!CreatePipe(&r, &w, NULL, 0)) { CHECK(0, "cannot create a pipe"); return; }
    WriteFile(w, reply, (DWORD)n, &wrote, NULL);
    tp->in = r;
    tp__open_scope(tp);
    tp->in = before;
    CloseHandle(r);
    CloseHandle(w);
#else
    int fds[2], saved = dup(STDIN_FILENO);
    if (pipe(fds) != 0) { CHECK(0, "cannot create a pipe"); return; }
    if (write(fds[1], reply, (size_t)n) != n) CHECK(0, "cannot write the reply");
    dup2(fds[0], STDIN_FILENO);
    tp__open_scope(tp);
    dup2(saved, STDIN_FILENO);
    close(saved);
    close(fds[0]);
    close(fds[1]);
#endif
}

/* The same, answered with short id 1. */
static void open_scope_with_reply(termpaper_t *tp) {
    char body[96];
    snprintf(body, sizeof body, "sr;k=%s;s=1;cs=y", tp->key);
    open_scope_with_body(tp, body);
}

/* scopes.json's replies, as Termpaper sends them: the client takes the short id an sr gives, whatever
   it is, and rebuilds on a lapsed hr for its own short id only. */
static void test_scope_vectors(void) {
    for (int i = 0; i < (int)COUNT(SCOPE_SR); i++) {
        termpaper_t *tp = termpaper_open(1);
        termpaper_set_output(tp, blob_sink);
        snprintf(tp->key, sizeof tp->key, "%s", SCOPE_SR[i].key);
        open_scope_with_body(tp, SCOPE_SR[i].body);
        CHECK(!strcmp(tp->k, SCOPE_SR[i].s) && tp->available, "%s: short id \"%s\"", SCOPE_SR[i].body, tp->k);
        termpaper_close(tp);
    }
    for (int i = 0; i < (int)COUNT(SCOPE_LAPSED); i++) {
        char body[64];
        termpaper_t *mine = interactive_scope(), *other = interactive_scope();
        snprintf(mine->k, sizeof mine->k, "%s", SCOPE_LAPSED[i].k);
        snprintf(other->k, sizeof other->k, "%s", strcmp(SCOPE_LAPSED[i].k, "zzzzz") ? "zzzzz" : "yyyyy");
        snprintf(body, sizeof body, "%s", SCOPE_LAPSED[i].body);
        tp__handle(mine, body);
        snprintf(body, sizeof body, "%s", SCOPE_LAPSED[i].body);
        tp__handle(other, body);
        CHECK(mine->want_rebuild && !other->want_rebuild, "%s: rebuild %d for its scope, %d for another",
              SCOPE_LAPSED[i].body, mine->want_rebuild, other->want_rebuild);
        termpaper_close(mine);
        termpaper_close(other);
    }
}

static void write_file(const char *path, const char *text) {
    FILE *f = fopen(path, "wb");
    if (f) { fputs(text, f); fclose(f); }
}

static void write_bytes(const char *path, const unsigned char *data, size_t len) {
    FILE *f = fopen(path, "wb");
    if (f) { fwrite(data, 1, len, f); fclose(f); }
}

/* The bl bodies RFC 9.9 multipart gives for `data`: parts of 48000 Base64 characters. */
static void expected_parts(const unsigned char *data, size_t len, const char *keys, const char *routing, char *out, size_t cap) {
    char *b64 = tp__b64_encode(data, len);
    size_t total = strlen(b64), off = 0, o = 0;
    int first = 1;
    do {
        size_t n = total - off > 48000 ? 48000 : total - off;
        int more = off + n < total;
        o += snprintf(out + o, o < cap ? cap - o : 0, "%sbl;k=1%s%s%s:%.*s", first ? "" : "\n", first ? keys : routing, first ? "" : ";q", more ? ";p" : "", (int)n, b64 + off);
        off += n;
        first = 0;
    } while (off < total);
    free(b64);
}

static size_t longest_line(const char *text) {
    size_t best = 0;
    while (*text) {
        const char *nl = strchr(text, '\n');
        size_t n = nl ? (size_t)(nl - text) : strlen(text);
        if (n > best) best = n;
        text += n + (nl ? 1 : 0);
    }
    return best;
}

static void blob_tests(void) {
    char got[2048], want[2048];
    const char *abc = NULL, *hello = NULL;
    blob_sink = fopen("out/sink.txt", "wb");
    if (!blob_sink) { CHECK(0, "cannot open out/sink.txt"); return; }
    for (size_t i = 0; i < COUNT(BLOB_HASHES); i++) {
        if (!strcmp(BLOB_HASHES[i].text, "abc")) abc = BLOB_HASHES[i].h;
        if (!strcmp(BLOB_HASHES[i].text, "hello, blob")) hello = BLOB_HASHES[i].h;
    }

    for (size_t i = 0; i < COUNT(SHA256); i++) {
        unsigned char d[32];
        char hex[65];
        termpaper_sha256(SHA256[i].text, strlen(SHA256[i].text), d);
        for (int b = 0; b < 32; b++) snprintf(hex + 2 * b, 3, "%02x", d[b]);
        CHECK(!strcmp(hex, SHA256[i].hex), "sha256(\"%s\") = %s", SHA256[i].text, hex);
    }
    {
        char *a = (char *)malloc(SHA256_REPEAT.count);
        unsigned char d[32];
        char hex[65];
        memset(a, SHA256_REPEAT.c, SHA256_REPEAT.count);
        termpaper_sha256(a, SHA256_REPEAT.count, d);
        for (int b = 0; b < 32; b++) snprintf(hex + 2 * b, 3, "%02x", d[b]);
        CHECK(!strcmp(hex, SHA256_REPEAT.hex), "sha256 of a million 'a' = %s", hex);
        free(a);
    }
    for (size_t i = 0; i < COUNT(BLOB_HASHES); i++) {
        char h[23];
        termpaper_blob_hash(BLOB_HASHES[i].text, strlen(BLOB_HASHES[i].text), h);
        CHECK(!strcmp(h, BLOB_HASHES[i].h), "blob hash of \"%s\" = %s", BLOB_HASHES[i].text, h);
    }

    {
        /* The token: 22 Base64url characters, the same for the whole process, on every handshake sc. */
        termpaper_t *tp = interactive_scope();
        const char *token = tp__blob_token();
        char body[64], expect[64], sr[160];
        const char *cmd, *payload;
        termpaper_kv_t kv[24];
        int n;
        CHECK(strlen(token) == 22 && strspn(token, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_") == 22, "token %s", token);
        CHECK(tp__blob_token() == token, "the token changed");
        tp__scope_body(tp, body, sizeof body);
        snprintf(expect, sizeof expect, "sc;k=%s;h;bc=%s", tp->key, token);
        CHECK(!strcmp(body, expect), "sc body %s", body);
        tp->interactive = 0;
        tp__scope_body(tp, body, sizeof body);
        snprintf(expect, sizeof expect, "sc;k=%s", tp->key);
        CHECK(!strcmp(body, expect), "output-only sc body %s", body);
        tp->interactive = 1;
        tp__held_parse(tp, BLOB_SR_HELD);
        CHECK(tp__held_has(tp, abc) && tp__held_has(tp, hello) && !tp__held_has(tp, "zzzzzzzzzzzzzzzzzzzzzz"), "bh parsed");
        snprintf(sr, sizeof sr, "%s", BLOB_SR_BODY);
        n = termpaper_parse(sr, &cmd, kv, 24, &payload);
        tp__held_parse(tp, n < 0 ? NULL : tp__kv(kv, n, "bh"));
        CHECK(tp->n_held == 2 && tp__held_has(tp, abc) && tp__held_has(tp, hello), "the sr vector's bh");
        termpaper_close(tp);
    }

    for (int i = 0; i < (int)COUNT(BLOB_SEND); i++) {
        termpaper_t *tp = interactive_scope();
        tp__held_parse(tp, BLOB_SEND[i].held);
        capture(tp, send_vector, &i, got, sizeof got);
        CHECK(!strcmp(got, BLOB_SEND[i].bodies), "blob vector %d: got \"%s\", want \"%s\"", i, got, BLOB_SEND[i].bodies);
        termpaper_close(tp);
    }

    {
        /* Names outside 0-9 A-Z a-z . _ - are refused: be echoes a name into stdin (RFC 11). */
        static const char *bad[] = { "a b", " img", "$(reboot)", "`id`", "a&b", "a/b", "a\\b", "\"q\"", "a,b", "a~b" };
        for (int i = 0; i < (int)COUNT(bad); i++) {
            termpaper_t *tp = interactive_scope();
            capture(tp, blob_named, bad[i], got, sizeof got);
            CHECK(got[0] == '\0' && tp->n_blobs == 0, "blob name \"%s\" refused: got \"%s\"", bad[i], got);
            termpaper_close(tp);
        }
        termpaper_t *tp = interactive_scope();
        capture(tp, blob_named, "My_clip-2.webm", got, sizeof got);
        CHECK(!strncmp(got, "bl;k=1;v=1;n=My_clip-2.webm;", 28), "blob name My_clip-2.webm sent: got \"%s\"", got);
        termpaper_close(tp);
    }

    {
        /* A rebuild: the canvas, then its blobs (by reference when held, else with data), then textures. */
        termpaper_t *tp = interactive_scope();
        termpaper_canvas(tp, 1, "<p>", 8, 8);
        termpaper_blob_bytes(tp, 1, "a", "abc", 3, "image/png");
        termpaper_blob_bytes(tp, 1, "b", "hello, blob", 11, NULL);
        termpaper_texture(tp, 1, 1, "r=2");
        tp__held_parse(tp, abc);
        capture(tp, replay_all, NULL, got, sizeof got);
        snprintf(want, sizeof want, "cv;k=1;v=1;w=8;h=8;sk=0:PHA+\nbl;k=1;v=1;n=a;h=%s;t=image/png\nbl;k=1;v=1;n=b;h=%s:aGVsbG8sIGJsb2I=\ntd;k=1;t=1;v=1;r=2", abc, hello);
        CHECK(!strcmp(got, want), "replay: got \"%s\"", got);
        termpaper_close(tp);
    }

    {
        /* A file: read only to send its data; hashed again when it changes. */
        termpaper_t *tp = interactive_scope();
        write_file("out/blob.bin", "abc");
        capture(tp, blob_file, "out/blob.bin", got, sizeof got);
        snprintf(want, sizeof want, "bl;k=1;v=1;n=f;h=%s:YWJj", abc);
        CHECK(!strcmp(got, want), "file blob: got \"%s\"", got);
        CHECK(tp->file_reads == 1, "file read %lu times", tp->file_reads);
        capture(tp, replay_canvas_1, NULL, got, sizeof got);
        snprintf(want, sizeof want, "bl;k=1;v=1;n=f;h=%s", abc);
        CHECK(!strcmp(got, want) && tp->file_reads == 1, "held file: got \"%s\", %lu reads", got, tp->file_reads);
        write_file("out/blob.bin", "hello, blob");
        capture(tp, replay_canvas_1, NULL, got, sizeof got);
        snprintf(want, sizeof want, "bl;k=1;v=1;n=f;h=%s:aGVsbG8sIGJsb2I=", hello);
        CHECK(!strcmp(got, want), "changed file: got \"%s\"", got);
        termpaper_close(tp);
    }

    {
        /* A UTF-8 path with non-ASCII characters is hashed and read (on Windows, not through the ANSI codepage). */
        static const char utf8_path[] = "out/Jos\xc3\xa9.bin";
        termpaper_t *tp = interactive_scope();
        FILE *f;
#ifdef _WIN32
        f = _wfopen(L"out/José.bin", L"wb");
#else
        f = fopen(utf8_path, "wb");
#endif
        CHECK(f != NULL, "cannot create %s", utf8_path);
        if (f) { fputs("abc", f); fclose(f); }
        blob_errors = 0;
        termpaper_on_canvas(tp, 1, "blob-error", on_blob_error, NULL);
        capture(tp, blob_file, utf8_path, got, sizeof got);
        snprintf(want, sizeof want, "bl;k=1;v=1;n=f;h=%s:YWJj", abc);
        CHECK(!strcmp(got, want) && blob_errors == 0, "a non-ASCII path: got \"%s\", %d errors %s", got, blob_errors, blob_errors ? last_blob_error : "");
        tp->n_held = 0;  /* the replay stats the path again and sends the data again */
        capture(tp, replay_canvas_1, NULL, got, sizeof got);
        CHECK(!strcmp(got, want), "a non-ASCII path replayed: got \"%s\"", got);
        termpaper_close(tp);
    }

    {
        /* le (RFC 3.8): ignored, sends nothing and spends no be retry. */
        termpaper_t *tp = interactive_scope();
        int img = 0;
        blob_errors = 0;
        termpaper_on_canvas(tp, 1, "blob-error", on_blob_error, NULL);
        capture(tp, send_vector, &img, got, sizeof got);
        capture(tp, refuse, BLOB_LE, got, sizeof got);
        CHECK(got[0] == '\0' && blob_errors == 0, "le ignored: got \"%s\", %d errors", got, blob_errors);
        capture(tp, refuse, BLOB_BE, got, sizeof got);
        snprintf(want, sizeof want, "bl;k=1;v=1;n=img;h=%s;t=image/png:YWJj", abc);
        CHECK(!strcmp(got, want), "be after le answered: got \"%s\"", got);
        termpaper_close(tp);
    }

    {
        /* be: answered once with data; refused again, the blob is given up and blob-error fires. */
        termpaper_t *tp = interactive_scope();
        int img = 0;
        blob_errors = 0;
        termpaper_on_canvas(tp, 1, "blob-error", on_blob_error, NULL);
        capture(tp, send_vector, &img, got, sizeof got);
        capture(tp, refuse, BLOB_BE, got, sizeof got);
        snprintf(want, sizeof want, "bl;k=1;v=1;n=img;h=%s;t=image/png:YWJj", abc);
        CHECK(!strcmp(got, want), "be answered: got \"%s\"", got);
        capture(tp, refuse, BLOB_BE, got, sizeof got);
        CHECK(got[0] == '\0' && blob_errors == 1, "be refused again: got \"%s\", %d errors", got, blob_errors);
        snprintf(want, sizeof want, "{\"name\":\"img\",\"hash\":\"%s\"}", abc);
        CHECK(!strcmp(last_blob_error, want), "blob-error data %s", last_blob_error);
        tp__held_parse(tp, abc);
        capture(tp, replay_canvas_1, NULL, got, sizeof got);
        CHECK(got[0] == '\0', "a given-up blob was replayed: \"%s\"", got);
        termpaper_close(tp);
    }

    {
        /* be(h) answered with data that hashes to h2 now: a first be(h2) is answered too (at most one
           be per name and hash refused, spec 1.4); a second be(h2) gives the blob up. */
        termpaper_t *tp = interactive_scope();
        char be[96];
        blob_errors = 0;
        termpaper_on_canvas(tp, 1, "blob-error", on_blob_error, NULL);
        write_file("out/be.bin", "abc");
        capture(tp, blob_file, "out/be.bin", got, sizeof got);
        write_file("out/be.bin", "hello, blob");
        snprintf(be, sizeof be, "be;k=1;n=f;h=%s", abc);
        capture(tp, refuse, be, got, sizeof got);
        snprintf(want, sizeof want, "bl;k=1;v=1;n=f;h=%s:aGVsbG8sIGJsb2I=", hello);
        CHECK(!strcmp(got, want), "be(h) answered under h2: got \"%s\"", got);
        snprintf(be, sizeof be, "be;k=1;n=f;h=%s", hello);
        capture(tp, refuse, be, got, sizeof got);
        CHECK(!strcmp(got, want) && blob_errors == 0, "a first be(h2): got \"%s\", %d errors", got, blob_errors);
        capture(tp, refuse, be, got, sizeof got);
        CHECK(got[0] == '\0' && blob_errors == 1, "a second be(h2): got \"%s\", %d errors", got, blob_errors);
        termpaper_close(tp);
    }

    {
        /* be for a reference: resent with data. */
        termpaper_t *tp = interactive_scope();
        char be[96];
        tp__held_parse(tp, abc);
        termpaper_blob_bytes(tp, 1, "img", "abc", 3, NULL);
        snprintf(be, sizeof be, "be;k=1;n=img;h=%s", abc);
        capture(tp, refuse, be, got, sizeof got);
        snprintf(want, sizeof want, "bl;k=1;v=1;n=img;h=%s:YWJj", abc);
        CHECK(!strcmp(got, want), "be for a reference: got \"%s\"", got);
        termpaper_close(tp);
    }

    {
        /* A be in a later scope is answered again, not taken as a second refusal. */
        termpaper_t *tp = interactive_scope();
        int img = 0;
        blob_errors = 0;
        termpaper_on_canvas(tp, 1, "blob-error", on_blob_error, NULL);
        capture(tp, send_vector, &img, got, sizeof got);
        capture(tp, refuse, BLOB_BE, got, sizeof got);
        open_scope_with_reply(tp);  /* a new scope, as a rebuild opens it */
        CHECK(tp->available && !strcmp(tp->k, "1"), "the scope did not open: k \"%s\"", tp->k);
        capture(tp, refuse, BLOB_BE, got, sizeof got);
        snprintf(want, sizeof want, "bl;k=1;v=1;n=img;h=%s;t=image/png:YWJj", abc);
        CHECK(!strcmp(got, want) && blob_errors == 0, "be in a later scope: got \"%s\", %d errors", got, blob_errors);
        termpaper_close(tp);
    }

    {
        /* Sending the same blob again resets its refusal count. */
        termpaper_t *tp = interactive_scope();
        int img = 0;
        blob_errors = 0;
        termpaper_on_canvas(tp, 1, "blob-error", on_blob_error, NULL);
        capture(tp, send_vector, &img, got, sizeof got);
        capture(tp, refuse, BLOB_BE, got, sizeof got);
        capture(tp, send_vector, &img, got, sizeof got);
        capture(tp, refuse, BLOB_BE, got, sizeof got);
        snprintf(want, sizeof want, "bl;k=1;v=1;n=img;h=%s;t=image/png:YWJj", abc);
        CHECK(!strcmp(got, want) && blob_errors == 0, "be after a resend: got \"%s\", %d errors", got, blob_errors);
        termpaper_close(tp);
    }

    {
        /* Releasing a canvas, or the terminal ending it, forgets its blobs. */
        termpaper_t *tp = interactive_scope();
        int img = 0;
        char e[] = "e;k=1;v=2";
        capture(tp, send_vector, &img, got, sizeof got);
        termpaper_blob_bytes(tp, 2, "b", "abc", 3, NULL);
        termpaper_release_canvas(tp, 1, 1);
        capture(tp, replay_canvas_1, NULL, got, sizeof got);
        CHECK(got[0] == '\0', "a released canvas's blob was replayed: \"%s\"", got);
        tp__handle(tp, e);
        CHECK(tp->n_blobs == 0, "an ended canvas kept %lu blobs", (unsigned long)tp->n_blobs);
        termpaper_close(tp);
    }

    {
        /* Without a scope a blob is only registered: no read, no hash. The replay sends it. */
        termpaper_t *tp = interactive_scope();
        tp->k[0] = '\0';
        write_file("out/blob.bin", "abc");
        capture(tp, blob_file, "out/blob.bin", got, sizeof got);
        CHECK(got[0] == '\0' && tp->file_reads == 0 && tp->n_blobs == 1 && tp->blobs[0].h[0] == '\0',
              "a blob without a scope: got \"%s\", %lu reads", got, tp->file_reads);
        snprintf(tp->k, sizeof tp->k, "1");
        capture(tp, replay_canvas_1, NULL, got, sizeof got);
        snprintf(want, sizeof want, "bl;k=1;v=1;n=f;h=%s:YWJj", abc);
        CHECK(!strcmp(got, want), "replayed after the scope opened: got \"%s\"", got);
        termpaper_close(tp);
    }

    {
        /* Output-only scopes send no blobs. */
        termpaper_t *tp = termpaper_open(0);
        int img = 0;
        capture(tp, send_vector, &img, got, sizeof got);
        CHECK(got[0] == '\0' && tp->n_blobs == 0, "an output-only scope sent \"%s\"", got);
        termpaper_close(tp);
    }

    {
        /* A file that cannot be read fires blob-error and sends nothing. */
        termpaper_t *tp = interactive_scope();
        blob_errors = 0;
        termpaper_on_canvas(tp, 1, "blob-error", on_blob_error, NULL);
        capture(tp, blob_file, "out/missing.bin", got, sizeof got);
        CHECK(got[0] == '\0' && blob_errors == 1 && strstr(last_blob_error, "\"name\":\"f\",\"error\":") && tp->n_blobs == 0,
              "missing file: got \"%s\", %d errors, %s", got, blob_errors, last_blob_error);
        termpaper_close(tp);
    }

    {
        /* Large blobs go out part by part, in the RFC 9.9 multipart format, from a file or bytes. */
        static const size_t SIZES[] = { 0, 5, 36000, 36001, 100000 };
        size_t cap = 400000;
        char *big_got = (char *)malloc(cap), *big_want = (char *)malloc(cap);
        unsigned char *data = (unsigned char *)malloc(100000);
        for (size_t i = 0; i < 100000; i++) data[i] = (unsigned char)(i % 251);
        for (size_t s = 0; s < COUNT(SIZES); s++) {
            termpaper_t *tp = interactive_scope();
            char h[23], keys[96];
            bytes_arg a = { data, SIZES[s] };
            termpaper_blob_hash(data, SIZES[s], h);
            snprintf(keys, sizeof keys, ";v=1;n=big;h=%s;t=image/png", h);
            expected_parts(data, SIZES[s], keys, ";v=1;n=big", big_want, cap);
            write_bytes("out/big.bin", data, SIZES[s]);
            capture(tp, blob_big_file, "out/big.bin", big_got, cap);
            CHECK(!strcmp(big_got, big_want), "streamed file of %lu bytes: got %lu characters, want %lu", (unsigned long)SIZES[s],
                  (unsigned long)strlen(big_got), (unsigned long)strlen(big_want));
            CHECK(longest_line(big_got) < 48000 + 200, "a part of %lu characters", (unsigned long)longest_line(big_got));
            tp->n_held = 0;  /* so the bytes go with data too */
            capture(tp, blob_big_bytes, &a, big_got, cap);
            CHECK(!strcmp(big_got, big_want), "bytes of %lu bytes: got %lu characters", (unsigned long)SIZES[s], (unsigned long)strlen(big_got));
            termpaper_close(tp);
        }

        {
            /* A read that fails mid-file closes the open transfer with a final empty part, then reports. */
            termpaper_t *tp = interactive_scope();
            char h[23];
            char *expect = (char *)malloc(cap);
            const char *colon;
            blob_errors = 0;
            termpaper_on_canvas(tp, 1, "blob-error", on_blob_error, NULL);
            write_bytes("out/big.bin", data, 100000);
            termpaper_blob_hash(data, 100000, h);
            expected_parts(data, 36000, "", "", big_want, cap);  /* "bl;k=1:" and the first part's 48000 characters */
            colon = strchr(big_want, ':');
            snprintf(expect, cap, "bl;k=1;v=1;n=big;h=%s;t=image/png;p:%s\nbl;k=1;v=1;n=big;q:", h, colon ? colon + 1 : "");
            stream_reads = 0;
            fail_read_at = 3;
            capture(tp, blob_big_file, "out/big.bin", big_got, cap);
            fail_read_at = 0;
            CHECK(!strcmp(big_got, expect), "a failed read mid-file: got %.120s...", big_got);
            CHECK(blob_errors == 1 && strstr(last_blob_error, "\"error\":") && tp->n_blobs == 0, "a failed read: %d errors, %s", blob_errors, last_blob_error);
            /* failing on the first read: nothing was open, nothing is sent */
            stream_reads = 0;
            fail_read_at = 1;
            capture(tp, blob_big_file, "out/big.bin", big_got, cap);
            fail_read_at = 0;
            CHECK(big_got[0] == '\0' && blob_errors == 2, "a failed first read: got %.120s, %d errors", big_got, blob_errors);
            free(expect);
            termpaper_close(tp);
        }
        {
            /* A stream longer than the heartbeat interval beats between its parts; the parts keep their order. */
            static const size_t PARTS = 8;
            size_t big = PARTS * 36000;
            unsigned char *eight = (unsigned char *)malloc(big);
            termpaper_t *tp = interactive_scope();
            char h[23], keys[96];
            char *parts = (char *)malloc(cap * 4), *p, *q, *bl = (char *)malloc(cap * 4);
            size_t beats = 0, o = 0;
            int first_is_bl, last_is_bl;
            for (size_t i = 0; i < big; i++) eight[i] = (unsigned char)(i % 251);
            write_bytes("out/big.bin", eight, big);
            termpaper_blob_hash(eight, big, h);
            snprintf(keys, sizeof keys, ";v=1;n=big;h=%s;t=image/png", h);
            expected_parts(eight, big, keys, ";v=1;n=big", bl, cap * 4);
            fake_clock = 1;
            fake_ms = 10000;
            ms_per_read = 1000;  /* 8 s of reading */
            tp->last_beat = fake_ms;
            capture(tp, blob_big_file, "out/big.bin", parts, cap * 4);
            fake_clock = 0;
            ms_per_read = 0;
            /* split the hb lines out; what is left must be the parts, in order */
            first_is_bl = !strncmp(parts, "bl;", 3);
            for (p = parts; *p; p = q + (*q ? 1 : 0)) {
                q = strchr(p, '\n');
                if (!q) q = p + strlen(p);
                last_is_bl = !strncmp(p, "bl;", 3);
                if ((size_t)(q - p) == 6 && !strncmp(p, "hb;k=1", 6)) { beats++; continue; }
                memmove(parts + o, p, (size_t)(q - p));
                o += (size_t)(q - p);
                parts[o++] = '\n';
            }
            if (o) parts[o - 1] = '\0'; else parts[0] = '\0';
            CHECK(beats >= 2 && first_is_bl && last_is_bl, "a long stream: %lu beats between its parts", (unsigned long)beats);
            CHECK(!strcmp(parts, bl), "a long stream's parts out of order or changed (%lu characters)", (unsigned long)strlen(parts));
            free(parts);
            free(bl);
            free(eight);
            termpaper_close(tp);
        }
        free(big_got);
        free(big_want);
        free(data);
    }
    fclose(blob_sink);
    blob_sink = NULL;
}

#ifdef _WIN32
#ifndef ENABLE_VIRTUAL_TERMINAL_INPUT
#define ENABLE_VIRTUAL_TERMINAL_INPUT 0x0200  /* older MinGW headers */
#endif
static DWORD console_mode;   /* the fake console's input mode */
static int console_sets = 0;
static int console_refuses_vt = 0;  /* a legacy console: VT input is refused */
static DWORD test_GetFileType(HANDLE h) { (void)h; return FILE_TYPE_CHAR; }
static BOOL test_GetConsoleMode(HANDLE h, LPDWORD mode) { (void)h; *mode = console_mode; return TRUE; }
static BOOL test_SetConsoleMode(HANDLE h, DWORD mode) {
    (void)h;
    if (console_refuses_vt && (mode & ENABLE_VIRTUAL_TERMINAL_INPUT)) return FALSE;
    console_mode = mode;
    console_sets++;
    return TRUE;
}

/* Raw mode asks for VT input: without it the console turns mouse reports (ESC [ < ...) into
   MOUSE_EVENT records, which a raw read never sees. */
static void test_raw_mode_console(void) {
    const DWORD original = (ENABLE_PROCESSED_INPUT | ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT | ENABLE_MOUSE_INPUT
                            | ENABLE_QUICK_EDIT_MODE | ENABLE_EXTENDED_FLAGS);
    termpaper_t *tp = termpaper_open(0);
    console_mode = original;
    console_sets = 0;
    tp__enter_raw(tp);
    CHECK(console_sets == 1, "raw mode sets the console mode once, not %d times", console_sets);
    CHECK(console_mode & ENABLE_VIRTUAL_TERMINAL_INPUT, "raw mode leaves VT input off: %#lx", (unsigned long)console_mode);
    CHECK(!(console_mode & (ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT)), "raw mode leaves line input or echo on: %#lx", (unsigned long)console_mode);
    tp__restore(tp);
    CHECK(console_mode == original, "restore gives back %#lx, not %#lx", (unsigned long)console_mode, (unsigned long)original);
    termpaper_close(tp);

    /* A legacy console refuses VT input: line input and echo still go off. */
    tp = termpaper_open(0);
    console_mode = original;
    console_refuses_vt = 1;
    tp__enter_raw(tp);
    CHECK(console_mode == (original & ~(DWORD)(ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT)),
          "raw mode on a legacy console: %#lx", (unsigned long)console_mode);
    tp__restore(tp);
    CHECK(console_mode == original, "restore on a legacy console gives back %#lx", (unsigned long)console_mode);
    console_refuses_vt = 0;
    termpaper_close(tp);

    /* A first-focus page that takes keys (RFC 7.4): processed input off, so Ctrl+C is a key; back with the page
       gone, and as it was at close. */
    tp = termpaper_open(0);
    console_mode = original;
    tp->interactive = 1;
    tp->available = 1;
    tp__enter_raw(tp);
    termpaper_content_with(tp, 3, "<p>", 0, 0, NULL);
    CHECK(console_mode & ENABLE_PROCESSED_INPUT, "processed input off for a page with the default options: %#lx", (unsigned long)console_mode);
    termpaper_content_with(tp, 1, "<p>", 0, 0, &(termpaper_page_options_t){ .signal_keys = 1 });
    CHECK(!(console_mode & ENABLE_PROCESSED_INPUT), "processed input on with a page that takes keys: %#lx", (unsigned long)console_mode);
    tp__key_page_set(tp, 'i', 1, 0);
    tp__update_signals(tp);
    CHECK(console_mode & ENABLE_PROCESSED_INPUT, "processed input off with no page: %#lx", (unsigned long)console_mode);
    termpaper_content_with(tp, 2, "<p>", 0, 0, &(termpaper_page_options_t){ .signal_keys = 1 });
    termpaper_close(tp);
    CHECK(console_mode == original, "close gives back %#lx, not %#lx", (unsigned long)original, (unsigned long)console_mode);
}
#endif

static void bad_content(termpaper_t *tp, const void *arg) {
    (void)arg;
    CHECK(termpaper_content(tp, 0, "x", 0, 0, "con") == -1, "lifetime con accepted");
    termpaper_canvas_lifetime(tp, 1, "x", 8, 8, "inf");
}

static void rebuild(termpaper_t *tp, const void *arg) { (void)arg; tp__rebuild(tp); }

/* A rebuild always opens its scope with a new key (design 6, RFC 6.1): when the random bits give the old key
   back (one rebuild in 1024 with 10 random bits), they are drawn again. */
static void test_rebuild_gets_a_new_key(void) {
    termpaper_t *tp;
    char old[8], got[512];
    random_value = 12345;
    random_repeats = 3;  /* the open, then the rebuild's first two draws: the same key each time */
    tp = termpaper_open(0);
    snprintf(old, sizeof old, "%s", tp->key);
    capture(tp, rebuild, NULL, got, sizeof got);
    CHECK(strcmp(old, tp->key) != 0, "the rebuild kept the key %s", old);
    CHECK(random_repeats == 0, "the rebuild drew %d times too few", random_repeats);
    random_repeats = -1;
    termpaper_close(tp);
}

static void test_lifetimes(void) {
    termpaper_t *tp = termpaper_open(0);
    char got[512];
    capture(tp, bad_content, NULL, got, sizeof got);
    CHECK(got[0] == '\0', "an unknown lifetime sent \"%s\"", got);
    termpaper_close(tp);
}

#ifndef _WIN32
static int plain_draws = 0, resumed_draws = 0;
static void count_draws(termpaper_t *tp, void *ctx) {
    (void)ctx;
    if (termpaper_resuming(tp)) resumed_draws++;
    else plain_draws++;
}

static void suspend_and_resume(termpaper_t *tp, const void *arg) {
    (void)arg;
    termpaper_on_rebuild(tp, count_draws, NULL);
    termpaper_content(tp, 0, "<b>hi</b>", 0, 0, "r");
    raise(SIGTSTP);
    CHECK(test_stops == 1, "Ctrl+Z stopped the job %d times", test_stops);
    raise(SIGCONT);
    termpaper_poll(tp);
    termpaper_poll(tp);
}

/* Runs fn with stdin a pipe on which `input` arrives after `delay_ms`, as the terminal's replies would:
   a reply written before fn starts would be read (and dropped) before the message it answers is sent. */
static void with_stdin(const char *input, int delay_ms, void (*fn)(termpaper_t *), termpaper_t *tp) {
    int fds[2], saved = dup(STDIN_FILENO);
    size_t n = strlen(input);
    pid_t child;
    if (pipe(fds) != 0) { CHECK(0, "cannot create a pipe"); return; }
    if (delay_ms == 0) {  /* there at once */
        if (write(fds[1], input, n) != (ssize_t)n) CHECK(0, "cannot write the input");
        child = -1;
    } else if ((child = fork()) == 0) {
        struct timespec ts = { delay_ms / 1000, (long)(delay_ms % 1000) * 1000000L };
        nanosleep(&ts, NULL);
        _exit(write(fds[1], input, n) == (ssize_t)n ? 0 : 1);
    }
    dup2(fds[0], STDIN_FILENO);
    fn(tp);
    dup2(saved, STDIN_FILENO);
    close(saved);
    close(fds[0]);
    close(fds[1]);
    if (child > 0) waitpid(child, NULL, 0);
}

static void open_handshake(termpaper_t *tp) { tp__open_scope(tp); }
static void poll_once(termpaper_t *tp) { termpaper_poll(tp); }

/* What the terminal would send: an sr with short id `s` for `key`. */
static void sr_for(const char *key, const char *s, char *out, size_t cap) {
    snprintf(out, cap, "\x01" "1533;sr;k=%s;s=%s;cs=y\a", key, s);
}

static void suspend_and_resume_handshake(termpaper_t *tp, const void *arg) {
    char reply[96];
    const char *next_key = (const char *)arg;
    termpaper_on_rebuild(tp, count_draws, NULL);
    termpaper_content(tp, 0, "<b>hi</b>", 0, 0, "r");
    raise(SIGTSTP);
    CHECK(test_stops == 1, "Ctrl+Z stopped the job %d times", test_stops);
    raise(SIGCONT);
    /* fg: the new scope's sr waits on stdin, then the old scope's hb reply arrives late, lapsed
       (RFC 6.5: the terminal answers an ended short id without y). It must not cause a second rebuild
       (review focus 4). */
    sr_for(next_key, "b7RwM", reply, sizeof reply);
    with_stdin(reply, 200, poll_once, tp);
    with_stdin("\x01" "1533;hr;k=Xk2Q9\a", 0, poll_once, tp);
    with_stdin("", 0, poll_once, tp);  /* where a second rebuild would start */
}

/* Spec 1.4: Ctrl+Z ends the scope before the job stops; after fg, poll reopens it and rebuilds once. */
static void test_job_control(void) {
    termpaper_t *tp = termpaper_open(0);
    char old[8], got[4096], want[512];
    test_stops = 0;
    snprintf(old, sizeof old, "%s", tp->k);
    capture(tp, suspend_and_resume, old, got, sizeof got);
    snprintf(want, sizeof want, "c;k=%s;i=0;cb=0;l=r:PGI+aGk8L2I+\nsc;k=%s;x\nsc;k=%s\nc;k=%s;i=0;cb=0;l=r:PGI+aGk8L2I+", old, old, tp->k, tp->k);
    CHECK(strcmp(got, want) == 0, "suspend and resume: got \"%s\", want \"%s\"", got, want);
    CHECK(strcmp(old, tp->k) != 0, "the resumed scope kept its key");
    CHECK(plain_draws == 1 && resumed_draws == 1, "draws: %d plain, %d after the resume", plain_draws, resumed_draws);
    CHECK(!termpaper_resuming(tp), "still resuming after the rebuild");
    termpaper_close(tp);
}

/* The same with a handshake scope and the terminal's real replies: random short ids, the rebuild's sr
   on stdin, and a late lapsed hr for the old short id that must not rebuild again. */
static void test_job_control_handshake(void) {
    termpaper_t *tp;
    char reply[96], old_key[8], next_key[8], got[4096], want[1024];
    test_stops = 0;
    plain_draws = resumed_draws = 0;
    random_repeats = 1;  /* the first key from random_value, every later one from random_value + 1 */
    random_value = 5;
    tp = termpaper_open(1);
    termpaper_set_output(tp, blob_sink);
    snprintf(old_key, sizeof old_key, "%s", tp->key);
    termpaper_make_key((unsigned long)getpid(), tp__pid_bits(), random_value + 1, next_key);
    sr_for(old_key, "Xk2Q9", reply, sizeof reply);
    with_stdin(reply, 0, open_handshake, tp);
    CHECK(!strcmp(tp->k, "Xk2Q9"), "the handshake gave short id \"%s\"", tp->k);
    capture(tp, suspend_and_resume_handshake, next_key, got, sizeof got);
    random_repeats = -1;
    snprintf(want, sizeof want, "c;k=Xk2Q9;i=0;cb=0;l=r;sk=0:PGI+aGk8L2I+\nsc;k=Xk2Q9;x\nsc;k=%s;h;bc=%s\nc;k=b7RwM;i=0;cb=0;l=r;sk=0:PGI+aGk8L2I+",
             next_key, tp__blob_token());
    CHECK(strcmp(got, want) == 0, "suspend and resume, handshake: got \"%s\", want \"%s\"", got, want);
    CHECK(!strcmp(tp->k, "b7RwM"), "the resumed scope's short id is \"%s\"", tp->k);
    CHECK(plain_draws == 1 && resumed_draws == 1, "handshake draws: %d plain, %d after the resume", plain_draws, resumed_draws);
    termpaper_close(tp);
}

/* Content sent after a Ctrl+Z, before poll takes it, goes out neither under the old scope nor as rows:
   the rebuild replays it, rows and all. */
static void test_held_back_content(void) {
    termpaper_t *tp = termpaper_open(0);
    FILE *f = fopen("out/held.txt", "w+b");
    char old[8], raw[4096], got[4096], want[512];
    size_t n, rows = 0;
    test_stops = 0;
    if (!f) { CHECK(0, "cannot open out/held.txt"); termpaper_close(tp); return; }
    termpaper_set_output(tp, f);
    snprintf(old, sizeof old, "%s", tp->k);
    termpaper_content(tp, 0, "<b>hi</b>", 0, 0, NULL);
    raise(SIGTSTP);
    raise(SIGCONT);
    termpaper_content(tp, 1, "<b>hi</b>", 0, 1, "r");
    termpaper_poll(tp);
    fflush(f);
    rewind(f);
    n = fread(raw, 1, sizeof raw - 1, f);
    raw[n] = '\0';
    fclose(f);
    termpaper_set_output(tp, stdout);
    for (size_t i = 0; i < n; i++) rows += raw[i] == '\n';
    bodies(raw, got, sizeof got);
    snprintf(want, sizeof want, "c;k=%s;i=0;cb=0:PGI+aGk8L2I+\nsc;k=%s;x\nsc;k=%s\nc;k=%s;i=0;cb=0:PGI+aGk8L2I+\nc;k=%s;i=1;cb=1;l=r:PGI+aGk8L2I+",
             old, old, tp->k, tp->k, tp->k);
    CHECK(strcmp(got, want) == 0, "held back: got \"%s\", want \"%s\"", got, want);
    CHECK(rows == 4, "held back: %lu rows, want 1 before the stop and 3 replayed", (unsigned long)rows);
    termpaper_close(tp);
}

/* A Ctrl+Z while a handshake scope opens: once its reply is in, the scope is ended by its short id (the
   terminal finds handshake scopes only by it), and nothing opens until the resume. */
static void stop_while_opening(termpaper_t *tp, const void *arg) {
    (void)arg;
    stop_while_waiting = tp;
    open_scope_with_reply(tp);
    stop_while_waiting = NULL;
}

/* Ctrl+Z, then fg, during the handshake wait: the shell left the terminal cooked, so the wait puts raw
   mode back, and the reply (no newline) is read rather than held for a line, echoed. stdin is a
   pseudo-terminal in cooked mode with the reply already in it. */
/* A pseudo-terminal in cooked mode (ICANON and ECHO on): 0, or -1 (a failure is reported). */
static int open_cooked_pty(int *master, int *slave, struct termios *t) {
    char name[128];
    *master = posix_openpt(O_RDWR | O_NOCTTY);
    if (*master < 0 || grantpt(*master) != 0 || unlockpt(*master) != 0 || ptsname_r(*master, name, sizeof name) != 0
        || (*slave = open(name, O_RDWR | O_NOCTTY)) < 0) {
        CHECK(0, "cannot open a pseudo-terminal");
        if (*master >= 0) close(*master);
        return -1;
    }
    tcgetattr(*slave, t);
    t->c_lflag |= ICANON | ECHO;
    tcsetattr(*slave, TCSANOW, t);
    return 0;
}

static int pty_cooked(int slave) {
    struct termios t;
    return tcgetattr(slave, &t) == 0 && (t.c_lflag & (ICANON | ECHO)) == (ICANON | ECHO);
}

static int pty_raw(int slave) {
    struct termios t;
    return tcgetattr(slave, &t) == 0 && !(t.c_lflag & (ICANON | ECHO));
}

static void test_raw_again_in_wait(void) {
    termpaper_t *tp = interactive_scope();
    char reply[96], got[512], want[512];
    int master, slave, saved, n;
    struct termios t;
    if (open_cooked_pty(&master, &slave, &t) != 0) {
        termpaper_close(tp);
        return;
    }
    tp->old_termios = t;
    tp->raw = 1;  /* the client was raw before the stop */
    tp->k[0] = '\0';
    n = snprintf(reply, sizeof reply, "\x01" "1533;sr;k=%s;s=1;cs=y\a", tp->key);
    if (write(master, reply, (size_t)n) != n) CHECK(0, "cannot write the reply");
    saved = dup(STDIN_FILENO);
    dup2(slave, STDIN_FILENO);
    test_stops = 0;
    cont_on_stop = 1;
    stop_while_waiting = tp;
    {
        FILE *f = fopen("out/raw.txt", "w+b");
        char raw[1024];
        size_t len;
        termpaper_set_output(tp, f);
        tp__open_scope(tp);
        fflush(f);
        rewind(f);
        len = fread(raw, 1, sizeof raw - 1, f);
        raw[len] = '\0';
        fclose(f);
        termpaper_set_output(tp, stdout);
        bodies(raw, got, sizeof got);
    }
    stop_while_waiting = NULL;
    cont_on_stop = 0;
    tcgetattr(slave, &t);
    tp->raw = 0;  /* close must not restore the test's stdin from the pseudo-terminal's modes */
    dup2(saved, STDIN_FILENO);
    close(saved);
    close(slave);
    close(master);
    CHECK(test_stops == 1, "the handshake was stopped %d times", test_stops);
    CHECK(!(t.c_lflag & (ICANON | ECHO)), "the wait left the terminal cooked after fg");
    snprintf(want, sizeof want, "sc;k=%s;h;bc=%s\nsc;k=1;x", tp->key, tp__blob_token());
    CHECK(strcmp(got, want) == 0, "a reply after fg: got \"%s\", want \"%s\"", got, want);
    tp__continued = 0;
    termpaper_close(tp);
}

/* The handler stops the job the default way: stopped by SIGTSTP (the shell says "Stopped", and an
   orphaned process group is not stopped), and armed again after fg. In a child, which really stops. */
static void test_real_stop(void) {
    pid_t pid;
    int status = 0, stopped = 0, waited;
    fflush(NULL);
    pid = fork();
    if (pid < 0) { CHECK(0, "cannot fork"); return; }
    if (pid == 0) {
        termpaper_t *tp;
        struct sigaction now;
        FILE *sink = fopen("/dev/null", "wb");
        setpgid(0, 0);  /* a process group of its own, whose parent is in the session: not orphaned */
        tp = termpaper_open(0);
        if (sink) termpaper_set_output(tp, sink);
        real_stop = tp__stop_default;
        raise(SIGTSTP);
        sigaction(SIGTSTP, NULL, &now);
        _exit(now.sa_handler == tp__on_tstp ? 0 : 3);
    }
    for (waited = 0; waited < 500; waited++) {  /* 5 s at most */
        pid_t r = waitpid(pid, &status, WUNTRACED | WNOHANG);
        if (r == pid) { stopped = WIFSTOPPED(status); break; }
        tp__sleep_ms(10);
    }
    CHECK(stopped && WSTOPSIG(status) == SIGTSTP, "the job was not stopped by SIGTSTP (status %#x)", status);
    kill(pid, SIGCONT);
    for (waited = 0; waited < 500; waited++) {
        pid_t r = waitpid(pid, &status, WNOHANG);
        if (r == pid) break;
        tp__sleep_ms(10);
    }
    if (waited == 500) { kill(pid, SIGKILL); waitpid(pid, &status, 0); }
    CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 0, "after fg the handler was not armed again (status %#x)", status);
}

/* close gives the program's own SIGTSTP and SIGCONT handlers back. */
static void program_handler(int sig) { (void)sig; }
static void test_close_restores_handlers(void) {
    struct sigaction mine, before_tstp, before_cont, now;
    termpaper_t *tp;
    memset(&mine, 0, sizeof mine);
    sigemptyset(&mine.sa_mask);
    mine.sa_handler = program_handler;
    sigaction(SIGTSTP, &mine, &before_tstp);
    sigaction(SIGCONT, &mine, &before_cont);
    tp = termpaper_open(0);
    sigaction(SIGTSTP, NULL, &now);
    CHECK(now.sa_handler == tp__on_tstp, "open did not install the SIGTSTP handler");
    termpaper_close(tp);
    sigaction(SIGTSTP, NULL, &now);
    CHECK(now.sa_handler == program_handler, "close did not give SIGTSTP back");
    sigaction(SIGCONT, NULL, &now);
    CHECK(now.sa_handler == program_handler, "close did not give SIGCONT back");
    sigaction(SIGTSTP, &before_tstp, NULL);
    sigaction(SIGCONT, &before_cont, NULL);
}

/* The signals that end a program: open takes them over (so a raw terminal comes back cooked) and close
   gives the program's handler back; a handler the program sets after open is left at close. */
static void test_close_restores_fatal_handlers(void) {
    struct sigaction mine, before_int, before_term, now;
    termpaper_t *tp;
    memset(&mine, 0, sizeof mine);
    sigemptyset(&mine.sa_mask);
    mine.sa_handler = program_handler;
    sigaction(SIGINT, &mine, &before_int);
    tp = termpaper_open(0);
    sigaction(SIGINT, NULL, &now);
    CHECK((now.sa_flags & SA_SIGINFO) && now.sa_sigaction == tp__on_fatal, "open did not take SIGINT over");
    termpaper_close(tp);
    sigaction(SIGINT, NULL, &now);
    CHECK(!(now.sa_flags & SA_SIGINFO) && now.sa_handler == program_handler, "close did not give SIGINT back");
    sigaction(SIGINT, &before_int, NULL);

    sigaction(SIGTERM, NULL, &before_term);
    tp = termpaper_open(0);
    sigaction(SIGTERM, &mine, NULL);
    termpaper_close(tp);
    sigaction(SIGTERM, NULL, &now);
    CHECK(!(now.sa_flags & SA_SIGINFO) && now.sa_handler == program_handler, "close replaced the handler set after open");
    sigaction(SIGTERM, &before_term, NULL);
}

static void test_stop_while_opening(void) {
    termpaper_t *tp = interactive_scope();
    char got[512], want[512];
    tp->k[0] = '\0';
    test_stops = 0;
    capture(tp, stop_while_opening, NULL, got, sizeof got);
    CHECK(test_stops == 1, "the handshake was stopped %d times", test_stops);
    snprintf(want, sizeof want, "sc;k=%s;h;bc=%s\nsc;k=1;x", tp->key, tp__blob_token());
    CHECK(strcmp(got, want) == 0, "a stop while opening: got \"%s\", want \"%s\"", got, want);
    CHECK(!tp->k[0] && !tp->available && tp->resumed && tp->want_rebuild, "a stop while opening left k \"%s\", resumed %d", tp->k, tp->resumed);
    termpaper_close(tp);
}
#endif

static char typed[32];
static size_t n_typed = 0;
static void on_typed(char c, void *ctx) {
    (void)ctx;
    if (n_typed + 1 < sizeof typed) { typed[n_typed++] = c; typed[n_typed] = '\0'; }
}

/* ---- input to pages (RFC 7.4) ------------------------------------------------------- */

typedef struct { unsigned n; const char *kind, *item, *json; } ie_arg;
/* The terminal offers an event (ie) to item `item` of scope 1. */
static void deliver_ie(termpaper_t *tp, const void *arg) {
    const ie_arg *a = (const ie_arg *)arg;
    char *b64 = tp__b64_encode((const unsigned char *)a->json, strlen(a->json));
    char body[600];
    snprintf(body, sizeof body, "ie;k=1;%s;n=%u;t=%s:%s", a->item, a->n, a->kind, b64 ? b64 : "");
    free(b64);
    tp__handle(tp, body);
}
static void deliver_ia(termpaper_t *tp, unsigned n, const char *c) {
    char body[64];
    snprintf(body, sizeof body, "ia;k=1;n=%u;c=%s", n, c);
    tp__handle(tp, body);
}

typedef struct { int i; const termpaper_page_options_t *o; } page_arg;
static void make_content(termpaper_t *tp, const void *arg) {
    const page_arg *a = (const page_arg *)arg;
    termpaper_content_with(tp, (unsigned)a->i, "<p>", 0, 0, a->o);
}
static void make_canvas(termpaper_t *tp, const void *arg) {
    const page_arg *a = (const page_arg *)arg;
    termpaper_canvas_with(tp, a->i, "<p>", 8, 8, a->o);
}

static termpaper_route_t route_page(termpaper_t *tp, const termpaper_input_t *ev, void *ctx) {
    (void)tp; (void)ev; (void)ctx;
    return TERMPAPER_ROUTE_PAGE;
}
static termpaper_route_t route_ctrl_to_console(termpaper_t *tp, const termpaper_input_t *ev, void *ctx) {
    (void)tp; (void)ctx;
    if (ev->kind == TERMPAPER_INPUT_KEY && ev->ctrl) return TERMPAPER_ROUTE_CONSOLE;
    if (ev->kind == TERMPAPER_INPUT_KEY && !strcmp(ev->key, "x")) return TERMPAPER_ROUTE_DROP;
    return TERMPAPER_ROUTE_PAGE;
}

/* The page keys: only what differs from the defaults; a bad focus or accepts sends nothing. */
static void test_page_input_keys(void) {
    termpaper_t *tp = interactive_scope();
    char out[512];
    termpaper_page_options_t modal, some, none, bad;
    page_arg a;
    memset(&modal, 0, sizeof modal);
    modal.focus = TERMPAPER_FOCUS_MODAL;
    memset(&some, 0, sizeof some);
    some.accepts = TERMPAPER_INPUT_KEY | TERMPAPER_INPUT_BUTTON;
    some.filter = route_page;
    memset(&none, 0, sizeof none);
    none.accepts = TERMPAPER_INPUT_NONE;
    none.lifetime = "r";
    memset(&bad, 0, sizeof bad);
    bad.accepts = 99;
    a.i = 1; a.o = NULL;
    capture(tp, make_content, &a, out, sizeof out);
    CHECK(!strcmp(out, "c;k=1;i=1;cb=0;sk=0:PHA+"), "default page keys (the system keeps the signal keys): %s", out);
    a.o = &modal;
    capture(tp, make_content, &a, out, sizeof out);
    CHECK(!strcmp(out, "c;k=1;i=1;cb=0;fo=m:PHA+"), "modal: %s", out);
    a.i = 2; a.o = &some;
    capture(tp, make_content, &a, out, sizeof out);
    CHECK(!strcmp(out, "c;k=1;i=2;cb=0;ac=kb;rf;sk=0:PHA+"), "kinds and a filter: %s", out);
    a.i = 3; a.o = &none;
    capture(tp, make_canvas, &a, out, sizeof out);
    CHECK(!strcmp(out, "cv;k=1;v=3;w=8;h=8;l=r;ac=0:PHA+"), "a canvas accepting nothing: %s", out);
    a.o = &bad;
    capture(tp, make_canvas, &a, out, sizeof out);
    CHECK(out[0] == '\0', "a bad accepts sent \"%s\"", out);
    CHECK(termpaper_content_with(tp, 4, "<p>", 0, 0, &bad) == -1, "a bad accepts is refused");
    /* The scope's filter, for pages made from now on. */
    termpaper_set_input_filter(tp, route_page, NULL);
    a.i = 5; a.o = NULL;
    capture(tp, make_content, &a, out, sizeof out);
    CHECK(!strcmp(out, "c;k=1;i=5;cb=0;rf;sk=0:PHA+"), "the scope's filter: %s", out);
    termpaper_close(tp);
}

/* The filter routes each event (ir); a key the page leaves, or routed to the console, is typed in order. */
static void test_input_routes(void) {
    termpaper_t *tp = interactive_scope();
    termpaper_page_options_t o;
    char out[512];
    ie_arg e1 = { 1, "k", "i=1", "{\"key\":\"a\",\"typed\":\"a\"}" };
    ie_arg e2 = { 2, "k", "i=1", "{\"key\":\"c\",\"ctrl\":true,\"typed\":\"\\u0003\"}" };
    ie_arg e3 = { 3, "k", "i=1", "{\"key\":\"x\",\"typed\":\"x\"}" };
    ie_arg e4 = { 4, "k", "i=1", "{\"key\":\"b\",\"typed\":\"b\"}" };
    memset(&o, 0, sizeof o);
    o.filter = route_ctrl_to_console;
    termpaper_content_with(tp, 1, "<p>", 0, 0, &o);
    n_typed = 0;
    typed[0] = '\0';
    termpaper_on_input(tp, on_typed, NULL);
    capture(tp, deliver_ie, &e1, out, sizeof out);
    CHECK(!strcmp(out, "ir;k=1;n=1;r=p"), "routed to the page: %s", out);
    capture(tp, deliver_ie, &e2, out, sizeof out);
    CHECK(!strcmp(out, "ir;k=1;n=2;r=c"), "routed to the console: %s", out);
    capture(tp, deliver_ie, &e3, out, sizeof out);
    CHECK(!strcmp(out, "ir;k=1;n=3;r=d"), "dropped: %s", out);
    CHECK(n_typed == 0, "Ctrl+C typed before the key the page still has (%lu)", (unsigned long)n_typed);
    n_raised = 0;
    raised[0] = '\0';
    deliver_ia(tp, 1, "n");
    /* Ctrl+C routed to the console does what the system would: raised, not typed (RFC 7.4). */
    CHECK(!strcmp(typed, "a") && !strcmp(raised, "\x03"), "after the answer: typed \"%s\", raised %d", typed, n_raised);
    capture(tp, deliver_ie, &e4, out, sizeof out);
    deliver_ia(tp, 4, "y");
    CHECK(!strcmp(typed, "a"), "a claimed key was typed: \"%s\"", typed);
    termpaper_on_input(tp, NULL, NULL);
    termpaper_close(tp);
}

static int claimed_seen[4], n_claimed_seen = 0;
static void on_claimed_cb(termpaper_t *tp, const termpaper_input_t *ev, int claimed, void *ctx) {
    (void)ctx;
    if (n_claimed_seen < 4) claimed_seen[n_claimed_seen++] = claimed;
    if (!claimed) termpaper_input_type(tp, ev);  /* taken, so typing is ours */
}
static termpaper_route_t route_with_callback(termpaper_t *tp, const termpaper_input_t *ev, void *ctx) {
    (void)ctx;
    CHECK(termpaper_on_claimed(tp, ev, on_claimed_cb, NULL) == 0, "on_claimed in the filter");
    return TERMPAPER_ROUTE_PAGE;
}

static void test_input_on_claimed(void) {
    termpaper_t *tp = interactive_scope();
    termpaper_page_options_t o;
    char out[512];
    ie_arg up = { 1, "k", "i=1", "{\"key\":\"ArrowUp\",\"typed\":\"\\u001b[A\"}" };
    ie_arg a = { 2, "k", "i=1", "{\"key\":\"a\",\"typed\":\"a\"}" };
    memset(&o, 0, sizeof o);
    o.filter = route_with_callback;
    termpaper_content_with(tp, 1, "<p>", 0, 0, &o);
    n_typed = 0;
    typed[0] = '\0';
    n_claimed_seen = 0;
    termpaper_on_input(tp, on_typed, NULL);
    capture(tp, deliver_ie, &up, out, sizeof out);
    capture(tp, deliver_ie, &a, out, sizeof out);
    deliver_ia(tp, 1, "n");
    deliver_ia(tp, 2, "y");
    CHECK(n_claimed_seen == 2 && claimed_seen[0] == 0 && claimed_seen[1] == 1, "callbacks %d", n_claimed_seen);
    CHECK(!strcmp(typed, "\x1b[A"), "typed by the callback: \"%s\"", typed);
    CHECK(termpaper_on_claimed(tp, NULL, on_claimed_cb, NULL) == -1, "on_claimed outside the filter");
    termpaper_on_input(tp, NULL, NULL);
    termpaper_close(tp);
}

static termpaper_ticket_t *taken_ticket = NULL;
static int claimed_in_filter = 99;
static termpaper_route_t route_take(termpaper_t *tp, const termpaper_input_t *ev, void *ctx) {
    (void)ctx;
    taken_ticket = termpaper_input_take(tp, ev);
    claimed_in_filter = termpaper_input_claimed(tp, taken_ticket, 0);
    return TERMPAPER_ROUTE_PAGE;
}

static void test_input_tickets(void) {
    termpaper_t *tp = interactive_scope();
    termpaper_page_options_t o;
    char out[512];
    ie_arg press = { 1, "b", "v=2", "{\"type\":\"down\",\"x\":13.5,\"y\":25,\"button\":0,\"buttons\":1,\"t\":7,\"shift\":false}" };
    ie_arg key = { 2, "k", "v=2", "{\"key\":\"\\u00e9\",\"code\":\"KeyE\",\"typed\":\"\\u00e9\"}" };
    const termpaper_input_t *ev;
    memset(&o, 0, sizeof o);
    o.filter = route_take;
    termpaper_canvas_with(tp, 2, "<p>", 8, 8, &o);
    capture(tp, deliver_ie, &press, out, sizeof out);
    CHECK(taken_ticket != NULL, "no ticket");
    CHECK(claimed_in_filter == -2, "a wait inside the filter: %d", claimed_in_filter);
    ev = termpaper_ticket_event(taken_ticket);
    CHECK(ev && ev->canvas && ev->item == 2 && ev->kind == TERMPAPER_INPUT_BUTTON && !strcmp(ev->type, "down")
          && ev->x == 13.5 && ev->y == 25 && ev->buttons == 1 && ev->texture == 7, "the press as taken");
    CHECK(termpaper_input_claimed(tp, taken_ticket, 0) == -1, "answered too soon");
    deliver_ia(tp, 1, "y");
    CHECK(termpaper_input_claimed(tp, taken_ticket, 0) == 1, "the answer");
    termpaper_ticket_free(tp, taken_ticket);
    /* A key's text decoded from JSON, as UTF-8. */
    capture(tp, deliver_ie, &key, out, sizeof out);
    ev = termpaper_ticket_event(taken_ticket);
    CHECK(ev && !strcmp(ev->key, "\xc3\xa9") && ev->typed_len == 2 && ev->texture == -1, "the key as taken: \"%s\"", ev ? ev->key : "");
    /* Unanswered at close: settled, and freed with the client. */
    termpaper_close(tp);
}

/* `bytes` read through tp__read_input, as termpaper_poll reads stdin: from a pipe standing in for it. */
static void read_typed(termpaper_t *tp, const char *bytes) {
    int n = (int)strlen(bytes);
#ifdef _WIN32
    HANDLE r, w, before = tp->in;
    DWORD wrote = 0;
    if (!CreatePipe(&r, &w, NULL, 0)) { CHECK(0, "cannot create a pipe"); return; }
    WriteFile(w, bytes, (DWORD)n, &wrote, NULL);
    tp->in = r;
    tp__read_input(tp);
    tp->in = before;
    CloseHandle(r);
    CloseHandle(w);
#else
    int fds[2], saved = dup(STDIN_FILENO);
    if (pipe(fds) != 0) { CHECK(0, "cannot create a pipe"); return; }
    if (write(fds[1], bytes, (size_t)n) != n) CHECK(0, "cannot write the bytes");
    dup2(fds[0], STDIN_FILENO);
    tp__read_input(tp);
    dup2(saved, STDIN_FILENO);
    close(saved);
    close(fds[0]);
    close(fds[1]);
#endif
}

/* Review I5: a wait from any of the client's callbacks (here on_input) is refused: it would poll in the poll. */
static termpaper_ticket_t *waited_ticket = NULL;
static int claimed_from_input = 99;
static void input_waits(char c, void *ctx) {
    termpaper_t *tp = (termpaper_t *)ctx;
    (void)c;
    claimed_from_input = termpaper_input_claimed(tp, waited_ticket, 50);
}
static termpaper_route_t route_take_for_wait(termpaper_t *tp, const termpaper_input_t *ev, void *ctx) {
    (void)ctx;
    waited_ticket = termpaper_input_take(tp, ev);
    return TERMPAPER_ROUTE_PAGE;
}
static void test_input_claimed_refused_in_callbacks(void) {
    termpaper_t *tp = interactive_scope();
    termpaper_page_options_t o;
    char out[512];
    ie_arg press = { 1, "b", "i=1", "{\"type\":\"down\",\"x\":1,\"y\":1}" };
    memset(&o, 0, sizeof o);
    o.filter = route_take_for_wait;
    termpaper_content_with(tp, 1, "<p>", 0, 0, &o);
    capture(tp, deliver_ie, &press, out, sizeof out);
    termpaper_on_input(tp, input_waits, tp);
    read_typed(tp, "k");  /* a key read from stdin, as termpaper_poll reads it */
    CHECK(claimed_from_input == -2, "a wait inside on_input: %d", claimed_from_input);
    /* A negative timeout waits until the answer: here it is there already. */
    deliver_ia(tp, 1, "n");
    CHECK(termpaper_input_claimed(tp, waited_ticket, -1) == 0, "a wait until answered");
    termpaper_on_input(tp, NULL, NULL);
    termpaper_close(tp);
}

/* Ctrl+C (RFC 7.4, the owner's answer to the review's M8): offered like any key. While a first-focus page takes
   keys the signals are the client's: a Ctrl+C read as a byte, or left by the page on the routed path, is raised;
   one a page keeps is not. Without such a page the system has them, as before. */
static void test_signal_keys(void) {
    termpaper_t *tp = interactive_scope();
    termpaper_page_options_t pointer_only, routed;
    char out[512];
    ie_arg kept = { 1, "k", "i=3", "{\"key\":\"c\",\"ctrl\":true,\"typed\":\"\\u0003\"}" };
    ie_arg left = { 2, "k", "i=3", "{\"key\":\"c\",\"ctrl\":true,\"typed\":\"\\u0003\"}" };
    tp->available = 1;
    n_raised = 0;
    raised[0] = '\0';
    n_typed = 0;
    typed[0] = '\0';
    termpaper_on_input(tp, on_typed, NULL);
    memset(&pointer_only, 0, sizeof pointer_only);
    pointer_only.accepts = TERMPAPER_INPUT_MOVE | TERMPAPER_INPUT_BUTTON;
    termpaper_content_with(tp, 1, "<p>", 0, 0, &pointer_only);
    CHECK(!tp->signals_off, "signals off for a page that takes no keys");
    tp__feed(tp, '\x03');
    CHECK(n_raised == 0 && !strcmp(typed, "\x03"), "signals on: a Ctrl+C byte is typed (raised %d)", n_raised);
    termpaper_content_with(tp, 4, "<p>", 0, 0, NULL);
    CHECK(!tp->signals_off, "signals off for a page with the default options (the system keeps Ctrl+C)");
    termpaper_content_with(tp, 2, "<p>", 0, 0, &(termpaper_page_options_t){ .signal_keys = 1 });
    CHECK(tp->signals_off, "signals still the system's with a first-focus page that asked for the signal keys");
    tp__feed(tp, '\x03');
    tp__feed(tp, 'x');
    CHECK(!strcmp(raised, "\x03") && !strcmp(typed, "\x03x"), "a Ctrl+C byte the page left: raised \"%s\", typed \"%s\"", raised, typed);
    memset(&routed, 0, sizeof routed);
    routed.filter = route_page;
    routed.signal_keys = 1;
    termpaper_content_with(tp, 3, "<p>", 0, 0, &routed);
    capture(tp, deliver_ie, &kept, out, sizeof out);
    deliver_ia(tp, 1, "y");
    CHECK(n_raised == 1, "a Ctrl+C the page kept was raised");
    capture(tp, deliver_ie, &left, out, sizeof out);
    deliver_ia(tp, 2, "n");
    CHECK(n_raised == 2, "a Ctrl+C the page left was not raised");
    tp__handle(tp, (char[]){ "e;k=1;i=2" });
    tp__handle(tp, (char[]){ "e;k=1;i=3" });
    CHECK(!tp->signals_off, "signals still the client's with no first-focus page that takes keys");
    termpaper_on_input(tp, NULL, NULL);
    termpaper_close(tp);
}

/* page-input.json: the bodies a page's options send, and the events ie bodies make. */
static termpaper_input_t vector_event;
static int vector_events = 0;
static termpaper_route_t route_keep(termpaper_t *tp, const termpaper_input_t *ev, void *ctx) {
    termpaper_ticket_t *t = termpaper_input_take(tp, ev);
    (void)ctx;
    vector_events++;
    vector_event = *termpaper_ticket_event(t);  /* its strings live with the ticket, until close */
    return TERMPAPER_ROUTE_PAGE;
}
static void test_page_input_vectors(void) {
    for (size_t i = 0; i < COUNT(PAGE_KEYS); i++) {
        termpaper_t *tp = interactive_scope();
        termpaper_page_options_t o;
        page_arg a;
        char out[512];
        memset(&o, 0, sizeof o);
        o.focus = PAGE_KEYS[i].modal ? TERMPAPER_FOCUS_MODAL : TERMPAPER_FOCUS_FIRST;
        o.accepts = PAGE_KEYS[i].accepts;
        o.lifetime = PAGE_KEYS[i].lifetime;
        if (PAGE_KEYS[i].filter) o.filter = route_page;
        o.signal_keys = PAGE_KEYS[i].signal_keys;
        a.i = PAGE_KEYS[i].id;
        a.o = &o;
        capture(tp, strcmp(PAGE_KEYS[i].cmd, "c") == 0 ? make_content : make_canvas, &a, out, sizeof out);
        CHECK(!strcmp(out, PAGE_KEYS[i].body), "page keys \"%s\", want \"%s\"", out, PAGE_KEYS[i].body);
        termpaper_close(tp);
    }
    for (size_t i = 0; i < COUNT(PAGE_EVENTS); i++) {
        termpaper_t *tp = interactive_scope();
        termpaper_page_options_t o;
        char body[600];
        const termpaper_input_t *e = &vector_event;
        memset(&o, 0, sizeof o);
        o.filter = route_keep;
        if (PAGE_EVENTS[i].canvas) termpaper_canvas_with(tp, (int)PAGE_EVENTS[i].item, "<p>", 8, 8, &o);
        else termpaper_content_with(tp, PAGE_EVENTS[i].item, "<p>", 0, 0, &o);
        vector_events = 0;
        snprintf(body, sizeof body, "%s", PAGE_EVENTS[i].body);
        tp__handle(tp, body);
        CHECK(vector_events == 1, "event %lu not offered", (unsigned long)i);
        if (vector_events == 1) {
            CHECK(e->seq == PAGE_EVENTS[i].seq && e->item == PAGE_EVENTS[i].item && e->canvas == PAGE_EVENTS[i].canvas
                  && e->kind == PAGE_EVENTS[i].kind, "event %lu: seq, item, canvas, kind", (unsigned long)i);
            CHECK(!strcmp(e->type, PAGE_EVENTS[i].type) && !strcmp(e->key, PAGE_EVENTS[i].key) && !strcmp(e->code, PAGE_EVENTS[i].code)
                  && e->typed_len == strlen(PAGE_EVENTS[i].typed) && !memcmp(e->typed, PAGE_EVENTS[i].typed, e->typed_len),
                  "event %lu: type \"%s\", key \"%s\"", (unsigned long)i, e->type, e->key);
            CHECK(e->x == PAGE_EVENTS[i].x && e->y == PAGE_EVENTS[i].y && e->dy == PAGE_EVENTS[i].dy && e->buttons == PAGE_EVENTS[i].buttons
                  && e->texture == PAGE_EVENTS[i].texture && e->mode == PAGE_EVENTS[i].mode && e->shift == PAGE_EVENTS[i].shift
                  && e->ctrl == PAGE_EVENTS[i].ctrl && e->repeat == PAGE_EVENTS[i].repeat, "event %lu: numbers and flags", (unsigned long)i);
        }
        termpaper_close(tp);
    }
}

static void test_input_settled_by_a_rebuild(void) {
    termpaper_t *tp = interactive_scope();
    termpaper_page_options_t o;
    char out[512];
    ie_arg a = { 1, "k", "i=1", "{\"key\":\"a\",\"typed\":\"a\"}" };
    memset(&o, 0, sizeof o);
    o.filter = route_page;
    termpaper_content_with(tp, 1, "<p>", 0, 0, &o);
    n_typed = 0;
    typed[0] = '\0';
    termpaper_on_input(tp, on_typed, NULL);
    capture(tp, deliver_ie, &a, out, sizeof out);
    CHECK(n_typed == 0, "typed before an answer");
    tp__input_settle_all(tp);
    CHECK(!strcmp(typed, "a"), "a key still waiting is typed when its scope ends: \"%s\"", typed);
    termpaper_on_input(tp, NULL, NULL);
    termpaper_close(tp);
}

/* A message's keys are never cut, however long (they were copied into a char[192], and ";z" strcat'd
   after them). */
static void send_long_keys(termpaper_t *tp, const void *arg) {
    tp__message(tp, "c", (const char *)arg, "", (const unsigned char *)"hi", 2, NULL, 0);
}

static void test_long_keys(void) {
    termpaper_t *tp = interactive_scope();
    char keys[400], got[1024], want[1024];
    size_t n = 0;
    while (n + 6 < 300) n += (size_t)snprintf(keys + n, sizeof keys - n, ";a%03u", (unsigned)n);
    capture(tp, send_long_keys, keys, got, sizeof got);
    snprintf(want, sizeof want, "c;k=1%s:aGk=", keys);
    CHECK(strcmp(got, want) == 0, "long keys: got \"%s\"", got);
    termpaper_close(tp);
}

/* ---- multipart input (RFC 3.6) against spec/vectors/multipart.json ---- */

/* `body` as one message: each key once, with its last value, where it first appeared (as a JSON object of the
   keys has it); malloc'd. */
static char *canonical(const char *body) {
    termpaper_kv_t kv[TP_MAX_KVS];
    const char *cmd, *payload;
    char *copy = tp__strdup(body), *out = (char *)malloc(strlen(body) + 2);
    size_t o = 0;
    int n = copy ? termpaper_parse(copy, &cmd, kv, TP_MAX_KVS, &payload) : -1;
    if (!out || n < 0) { free(copy); free(out); return tp__strdup(body); }
    o += (size_t)sprintf(out, "%s", cmd);
    for (int i = 0; i < n; i++) o += (size_t)(kv[i].value ? sprintf(out + o, ";%s=%s", kv[i].key, kv[i].value) : sprintf(out + o, ";%s", kv[i].key));
    if (payload) sprintf(out + o, ":%s", payload);
    free(copy);
    return out;
}

static void test_multipart_vectors(void) {
    for (size_t i = 0; i < COUNT(MULTIPART); i++) {
        tp__parts parts;
        char *got = (char *)calloc(1, 1);
        size_t len = 0;
        memset(&parts, 0, sizeof parts);
        for (int s = 0; got && s < MULTIPART[i].n; s++) {
            char *raw = tp__assemble(&parts, MULTIPART[i].bodies[s], MULTIPART[i].at[s]);
            char *whole = raw ? canonical(raw) : NULL;
            char *grown;
            free(raw);
            if (!whole) continue;
            grown = (char *)realloc(got, len + strlen(whole) + 2);
            if (grown) {
                got = grown;
                len += (size_t)sprintf(got + len, "%s%s", len ? "\n" : "", whole);
            }
            free(whole);
        }
        CHECK(got && strcmp(got, MULTIPART[i].complete) == 0, "multipart: %s: got %lu bytes \"%.200s\", want %lu bytes \"%.200s\"",
              MULTIPART[i].name, (unsigned long)len, got ? got : "", (unsigned long)strlen(MULTIPART[i].complete), MULTIPART[i].complete);
        free(got);
        tp__parts_clear(&parts);
    }
}

static int x_seen = 0;
static char x_data[256];
static void on_x(unsigned item, const char *name, const char *data, void *ctx) {
    (void)item; (void)name; (void)ctx;
    x_seen++;
    snprintf(x_data, sizeof x_data, "%s", data);
}

/* client.json: an x to short id 1 reaches a listener, or does not. */
static void test_client_x_vectors(void) {
    for (size_t i = 0; i < COUNT(CLIENT_X); i++) {
        termpaper_t *tp = interactive_scope();
        char body[TP_MAX_BODY];
        x_seen = 0;
        x_data[0] = '\0';
        termpaper_on(tp, CLIENT_X[i].item < 0 ? TERMPAPER_ANY : (unsigned)CLIENT_X[i].item, CLIENT_X[i].event, on_x, NULL);
        snprintf(body, sizeof body, "%s", CLIENT_X[i].body);
        tp__handle(tp, body);
        CHECK(x_seen == CLIENT_X[i].delivered, "client x \"%s\": %d calls", CLIENT_X[i].name, x_seen);
        CHECK(!CLIENT_X[i].delivered || strcmp(x_data, CLIENT_X[i].data) == 0, "client x \"%s\": data \"%s\"", CLIENT_X[i].name, x_data);
        termpaper_close(tp);
    }
}

/* An sr for another key (a stale one, for an earlier program's sc) is not the reply this client waits for. */
static void test_sr_for_another_key(void) {
    termpaper_t *tp = interactive_scope();
    char body[64];
    snprintf(tp->want, sizeof tp->want, "sr:%s", tp->key);
    tp->got = 0;
    snprintf(body, sizeof body, "sr;k=%s;s=1;cs=y", strcmp(tp->key, "AAAAAA") ? "AAAAAA" : "BBBBBB");
    tp__handle(tp, body);
    CHECK(!tp->got, "an sr for another key was taken as the reply");
    snprintf(body, sizeof body, "sr;k=%s;s=1;cs=y", tp->key);
    tp__handle(tp, body);
    CHECK(tp->got, "the sr for this key was not taken as the reply");
    tp->want[0] = '\0';
    termpaper_close(tp);
}

/* An x the terminal sent in parts reaches the program once, whole. */
static void test_x_in_parts(void) {
    termpaper_t *tp = interactive_scope();
    const char *frames[] = {
        "\x01" "1533;x;k=1;i=0;p:eyJuYW1l\a",
        "\x01" "1533;x;k=1;i=0;q;p:Ijoi\a",
        "\x01" "1533;x;k=1;i=0;q:YmlnIiwiZGF0YSI6NDJ9\a",
    };
    x_seen = 0;
    termpaper_on(tp, 0, "big", on_x, NULL);
    for (size_t f = 0; f < COUNT(frames); f++) {
        for (const char *p = frames[f]; *p; p++) tp__feed(tp, *p);
        CHECK(x_seen == (f + 1 == COUNT(frames)), "x in parts: %d calls after part %lu", x_seen, (unsigned long)f);
    }
    CHECK(strcmp(x_data, "42") == 0, "x in parts: data \"%s\"", x_data);
    termpaper_close(tp);
}

/* ---- the input scanner (RFC 2.7) against spec/vectors/input.json ---- */

typedef struct { char *buf; size_t len, cap; char last; } scan_log;

static void log_put(scan_log *l, char kind, const char *s, size_t n) {
    if (l->len + n + 3 > l->cap) {
        size_t cap = (l->len + n + 3) * 2;
        char *grown = (char *)realloc(l->buf, cap);
        if (!grown) return;
        l->buf = grown;
        l->cap = cap;
    }
    /* each event as kind, its text, then RS; keys in a row are one event */
    if (kind == 'k' && l->last == 'k') l->len--;
    else l->buf[l->len++] = kind;
    memcpy(l->buf + l->len, s, n);
    l->len += n;
    l->buf[l->len++] = '\x1e';
    l->last = kind;
}

static void log_key(char c, void *ctx) { log_put((scan_log *)ctx, 'k', &c, 1); }
static void log_frame(char *body, void *ctx) { log_put((scan_log *)ctx, 'f', body, strlen(body)); }

static char *input_text_of(const input_text *t, size_t *n) {
    size_t pre = strlen(t->pre), post = strlen(t->post);
    char *s = (char *)malloc(pre + t->count + post + 1);
    if (!s) return NULL;
    memcpy(s, t->pre, pre);
    memset(s + pre, t->rep, t->count);
    memcpy(s + pre + t->count, t->post, post + 1);
    *n = pre + t->count + post;
    return s;
}

static void test_input_vectors(void) {
    for (size_t i = 0; i < COUNT(INPUT_VECTORS); i++) {
        scan_log got = { NULL, 0, 0, 0 }, want = { NULL, 0, 0, 0 };
        tp__scanner s;
        size_t n = 0;
        char *in = input_text_of(&INPUT_VECTORS[i].input, &n);
        memset(&s, 0, sizeof s);
        for (size_t b = 0; in && b < n; b++) tp__scan(&s, in[b], log_key, log_frame, &got);
        CHECK(tp__scan_held(&s) <= INPUT_MAX, "%s: holds %lu bytes", INPUT_VECTORS[i].name, (unsigned long)tp__scan_held(&s));
        for (int e = 0; e < INPUT_VECTORS[i].n; e++) {
            size_t m = 0;
            char *text = input_text_of(&INPUT_VECTORS[i].events[e].text, &m);
            if (text) log_put(&want, INPUT_VECTORS[i].events[e].kind, text, m);
            free(text);
        }
        CHECK(got.len == want.len && (got.len == 0 || memcmp(got.buf, want.buf, got.len) == 0), "input vector: %s", INPUT_VECTORS[i].name);
        free(in);
        free(got.buf);
        free(want.buf);
        free(s.frame);
    }
}

/* A lone SOH is a key once 100 ms pass with no byte after it (RFC 2.7); the scanner's clock is set by its
   caller before each batch, and an idle moment is tp__scan_idle. */
static void test_input_timed(void) {
    for (size_t i = 0; i < COUNT(INPUT_TIMED); i++) {
        scan_log got = { NULL, 0, 0, 0 }, want = { NULL, 0, 0, 0 };
        tp__scanner s;
        memset(&s, 0, sizeof s);
        for (int t = 0; t < INPUT_TIMED[i].n; t++) {
            s.clock = INPUT_TIMED[i].at[t];
            if (!INPUT_TIMED[i].input[t]) tp__scan_idle(&s, INPUT_TIMED[i].at[t], log_key, &got);
            else for (const char *p = INPUT_TIMED[i].input[t]; *p; p++) tp__scan(&s, *p, log_key, log_frame, &got);
        }
        for (int e = 0; e < INPUT_TIMED[i].n_events; e++) log_put(&want, INPUT_TIMED[i].events[e].kind, INPUT_TIMED[i].events[e].text, strlen(INPUT_TIMED[i].events[e].text));
        CHECK(got.len == want.len && (got.len == 0 || memcmp(got.buf, want.buf, got.len) == 0), "timed input: %s", INPUT_TIMED[i].name);
        free(got.buf);
        free(want.buf);
        free(s.frame);
    }
}

/* termpaper_poll passes a lone Ctrl+A on to the program once 100 ms pass with nothing after it. */
static void test_poll_passes_a_lone_soh_on(void) {
    termpaper_t *tp = interactive_scope();
    n_typed = 0;
    typed[0] = '\0';
    termpaper_on_input(tp, on_typed, NULL);
    fake_clock = 1;
    fake_ms = 1000;
    tp->scanner.clock = fake_ms;
    tp__feed(tp, '\x01');
#ifdef _WIN32
    {
        HANDLE in = tp->in;
        tp->in = INVALID_HANDLE_VALUE;  /* poll reads nothing */
        fake_ms = 1050;
        tp__read_input(tp);
        CHECK(n_typed == 0, "a SOH passed on after 50 ms");
        fake_ms = 1100;
        tp__read_input(tp);
        tp->in = in;
    }
#else
    {
        int saved = dup(STDIN_FILENO), null = open("/dev/null", O_RDONLY);
        dup2(null, STDIN_FILENO);
        fake_ms = 1050;
        tp__read_input(tp);
        CHECK(n_typed == 0, "a SOH passed on after 50 ms");
        fake_ms = 1100;
        tp__read_input(tp);
        dup2(saved, STDIN_FILENO);
        close(saved);
        close(null);
    }
#endif
    fake_clock = 0;
    CHECK(n_typed == 1 && typed[0] == '\x01', "a lone SOH was not passed on after 100 ms (%lu keys)", (unsigned long)n_typed);
    termpaper_on_input(tp, NULL, NULL);
    termpaper_close(tp);
}

/* Seeded fuzz: random framing noise gives bounded state, frames of printable ASCII only, and every byte
   that is not in a frame or its framing comes out as a key, in order. */
static void test_input_fuzz(void) {
    static const char *pieces[] = { "\x01", ("\x01" "1533;"), "1533;", "\a", "\x1b", "\r", "hr;k=1", ":", "AAAA", "\x7f", "a", "15" };
    const char *heavy = getenv("TERMPAPER_FUZZ");
    unsigned cases = heavy && strcmp(heavy, "heavy") == 0 ? 20000 : 400;
    for (unsigned seed = 1; seed <= cases; seed++) {
        uint32_t r = seed * 2654435761u;
        char in[256];
        size_t n = 0;
        scan_log got = { NULL, 0, 0, 0 };
        tp__scanner s;
        int len;
#define NEXT() (r ^= r << 13, r ^= r >> 17, r ^= r << 5, r)
        len = (int)(NEXT() % 60) + 1;
        for (int p = 0; p < len && n < sizeof in - 8; p++) {
            if (NEXT() % 10 < 7) {
                const char *piece = pieces[NEXT() % COUNT(pieces)];
                size_t m = strlen(piece);
                if (n + m >= sizeof in) break;
                memcpy(in + n, piece, m);
                n += m;
            } else {
                in[n++] = (char)(NEXT() % 255 + 1);
            }
        }
#undef NEXT
        memset(&s, 0, sizeof s);
        for (size_t b = 0; b < n; b++) tp__scan(&s, in[b], log_key, log_frame, &got);
        CHECK(tp__scan_held(&s) <= INPUT_MAX, "fuzz %u: holds %lu", seed, (unsigned long)tp__scan_held(&s));
        for (size_t b = 0; b < got.len;) {
            char kind = got.buf[b++];
            while (b < got.len && got.buf[b] != '\x1e') {
                unsigned char ch = (unsigned char)got.buf[b++];
                if (kind == 'f') CHECK(ch >= 0x20 && ch <= 0x7e, "fuzz %u: a frame holds %#x", seed, ch);
            }
            b++;
        }
        free(got.buf);
        free(s.frame);
    }
}

/* termpaper_on_input: bytes outside messages reach the callback; messages are still read as replies. */
static void test_input(void) {
    termpaper_t *tp = interactive_scope();
    const char *stream = "a\x01" "1533;hr;k=1;y;cs=p\a" "b\x1b[A";
    n_typed = 0;
    typed[0] = '\0';
    CHECK(termpaper_consent(tp) == 'y', "consent before any reply: %c", termpaper_consent(tp));
    termpaper_on_input(tp, on_typed, NULL);
    for (const char *p = stream; *p; p++) tp__feed(tp, *p);
    CHECK(strcmp(typed, "ab\x1b[A") == 0, "typed \"%s\"", typed);
    CHECK(termpaper_consent(tp) == 'p', "consent after cs=p: %c", termpaper_consent(tp));
    termpaper_on_input(tp, NULL, NULL);
    tp__feed(tp, 'c');
    CHECK(strcmp(typed, "ab\x1b[A") == 0, "typed after NULL: \"%s\"", typed);
    termpaper_close(tp);
}

/* The protocol was OSC 1338 before it was 1533: a frame with the old number is typed input, not a reply. */
static void test_input_old_number_is_typed(void) {
    termpaper_t *tp = interactive_scope();
    const char *stream = "\x01" "1338;hr;k=1;y;cs=p\a";
    n_typed = 0;
    typed[0] = '\0';
    termpaper_on_input(tp, on_typed, NULL);
    for (const char *p = stream; *p; p++) tp__feed(tp, *p);
    CHECK(strcmp(typed, stream) == 0, "typed \"%s\"", typed);
    CHECK(termpaper_consent(tp) == 'y', "consent after an old-number frame: %c", termpaper_consent(tp));
    termpaper_close(tp);
}

#ifdef _WIN32
/* A client reading keys keeps raw mode when no scope can be opened (a rebuild without a terminal restores
   it), until close. */
static void test_input_keeps_raw_mode(void) {
    const DWORD original = ENABLE_PROCESSED_INPUT | ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT;
    termpaper_t *tp = termpaper_open(0);
    console_mode = original;
    termpaper_on_input(tp, on_typed, NULL);
    CHECK(!(console_mode & (ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT)), "on_input left line input or echo on: %#lx", (unsigned long)console_mode);
    tp__restore(tp);
    CHECK(!(console_mode & ENABLE_LINE_INPUT), "raw mode dropped while keys are read: %#lx", (unsigned long)console_mode);
    termpaper_close(tp);
    CHECK(console_mode == original, "close gives back %#lx, not %#lx", (unsigned long)console_mode, (unsigned long)original);
}

/* A program that ends without termpaper_close gets its console mode back: at exit(), and on Ctrl+C or the
   console closing (the control handler gives it back and lets the program end; if another handler keeps
   the program running, the next poll puts raw mode back). */
static void test_exit_gives_console_back(void) {
    const DWORD original = ENABLE_PROCESSED_INPUT | ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT;
    termpaper_t *tp = termpaper_open(0);
    HANDLE in = tp->in;
    console_mode = original;
    termpaper_on_input(tp, on_typed, NULL);
    tp__at_exit();
    CHECK(console_mode == original, "exit gives back %#lx, not %#lx", (unsigned long)console_mode, (unsigned long)original);
    termpaper_on_input(tp, on_typed, NULL);
    CHECK(!(console_mode & ENABLE_LINE_INPUT), "on_input after exit's give back: %#lx", (unsigned long)console_mode);
    CHECK(!tp__on_console_ctrl(CTRL_C_EVENT), "the control handler kept Ctrl+C from ending the program");
    CHECK(console_mode == original, "Ctrl+C gives back %#lx, not %#lx", (unsigned long)console_mode, (unsigned long)original);
    tp->in = INVALID_HANDLE_VALUE;  /* poll reads nothing */
    termpaper_poll(tp);
    tp->in = in;
    CHECK(!(console_mode & ENABLE_LINE_INPUT), "raw mode not back after a Ctrl+C the program survived: %#lx", (unsigned long)console_mode);
    CHECK(!tp__on_console_ctrl(CTRL_CLOSE_EVENT), "the control handler kept the close from ending the program");
    CHECK(console_mode == original, "closing the console gives back %#lx", (unsigned long)console_mode);
    termpaper_close(tp);
    CHECK(console_mode == original, "close gives back %#lx, not %#lx", (unsigned long)console_mode, (unsigned long)original);
    console_mode = ENABLE_PROCESSED_INPUT;
    tp__at_exit();
    CHECK(console_mode == ENABLE_PROCESSED_INPUT, "exit after close set the mode: %#lx", (unsigned long)console_mode);
}
#else
/* A program reading keys with no scope: raw mode survives a rebuild-style restore; on_input(NULL) and
   close give the terminal back. stdin is a pseudo-terminal. */
static void test_input_keeps_raw_mode_pty(void) {
    int master, slave, saved;
    struct termios t;
    termpaper_t *tp;
    if (open_cooked_pty(&master, &slave, &t) != 0) return;
    saved = dup(STDIN_FILENO);
    dup2(slave, STDIN_FILENO);
    tp = termpaper_open(0);
    termpaper_on_input(tp, on_typed, NULL);
    CHECK(pty_raw(slave), "on_input left the terminal cooked");
    tp__restore(tp);
    CHECK(pty_raw(slave), "raw mode dropped while keys are read");
    termpaper_on_input(tp, NULL, NULL);
    CHECK(pty_cooked(slave), "on_input(NULL) left the terminal raw");
    termpaper_on_input(tp, on_typed, NULL);
    CHECK(pty_raw(slave), "on_input again left the terminal cooked");
    termpaper_close(tp);
    CHECK(pty_cooked(slave), "close left the terminal raw");
    CHECK(!tp__raw_saved, "close left the exit restore armed");

    /* A first-focus page that takes keys (RFC 7.4): ISIG off, so Ctrl+C is a byte; back with the page gone, and as
       it was at close. */
    {
        struct termios now;
        tp = termpaper_open(0);
        if (blob_sink) termpaper_set_output(tp, blob_sink);
        tp->interactive = 1;
        tp->available = 1;
        termpaper_on_input(tp, on_typed, NULL);
        termpaper_content_with(tp, 3, "<p>", 0, 0, NULL);
        tcgetattr(slave, &now);
        CHECK(now.c_lflag & ISIG, "ISIG off for a page with the default options");
        termpaper_content_with(tp, 1, "<p>", 0, 0, &(termpaper_page_options_t){ .signal_keys = 1 });
        tcgetattr(slave, &now);
        CHECK(!(now.c_lflag & ISIG), "ISIG on with a page that takes keys");
        tp__key_page_set(tp, 'i', 1, 0);
        tp__update_signals(tp);
        tcgetattr(slave, &now);
        CHECK(now.c_lflag & ISIG, "ISIG off with no page");
        termpaper_content_with(tp, 2, "<p>", 0, 0, &(termpaper_page_options_t){ .signal_keys = 1 });
        termpaper_close(tp);
        tcgetattr(slave, &now);
        CHECK((now.c_lflag & ISIG) && pty_cooked(slave), "close did not give the terminal back, ISIG included");
    }
    dup2(saved, STDIN_FILENO);
    close(saved);
    close(slave);
    close(master);
}

/* How a child reading keys (raw, no scope) ends, on a pseudo-terminal: what the terminal is left as. */
enum { END_SIGINT, END_SIGTERM, END_HANDLER_BEFORE_OPEN, END_HANDLER_AFTER_OPEN, END_EXIT };
static volatile sig_atomic_t handler_saw_cooked = 0;
static void handler_returns(int sig) { (void)sig; handler_saw_cooked = pty_cooked(STDIN_FILENO); }
static void handler_exits(int sig) { (void)sig; exit(0); }
static void end_child(int how) {
    struct sigaction mine;
    termpaper_t *tp;
    FILE *sink = fopen("/dev/null", "wb");
    memset(&mine, 0, sizeof mine);
    sigemptyset(&mine.sa_mask);
    signal(SIGINT, SIG_DFL);
    signal(SIGTERM, SIG_DFL);
    tp__owner = NULL;  /* this process's first client */
    tp__raw_saved = 0;
    if (how == END_HANDLER_BEFORE_OPEN) { mine.sa_handler = handler_returns; sigaction(SIGINT, &mine, NULL); }
    tp = termpaper_open(0);
    if (sink) termpaper_set_output(tp, sink);
    termpaper_on_input(tp, on_typed, NULL);
    if (!pty_raw(STDIN_FILENO)) _exit(4);
    if (how == END_HANDLER_AFTER_OPEN) { mine.sa_handler = handler_exits; sigaction(SIGINT, &mine, NULL); }
    if (how == END_SIGTERM) raise(SIGTERM);
    else if (how != END_EXIT) raise(SIGINT);
    if (how == END_HANDLER_BEFORE_OPEN) {
        if (!handler_saw_cooked) _exit(5);    /* the program's handler ran with the terminal raw */
        if (!pty_raw(STDIN_FILENO)) _exit(6); /* the program lives on, but raw mode did not come back */
    }
    if (how == END_SIGINT || how == END_SIGTERM || how == END_HANDLER_AFTER_OPEN) _exit(7);  /* survived */
    exit(0);  /* without termpaper_close */
}

/* Review F1: a C program with a page made with the default options, busy (not polling), is interrupted by
   Ctrl+C from its terminal, as before: the system keeps the signal keys unless a page asks for them. */
static void test_busy_program_interrupted(void) {
    int master, slave, status = 0, waited;
    struct termios t;
    pid_t pid;
    if (open_cooked_pty(&master, &slave, &t) != 0) return;
    fflush(NULL);
    pid = fork();
    if (pid < 0) { CHECK(0, "cannot fork"); close(slave); close(master); return; }
    if (pid == 0) {
        termpaper_t *tp;
        FILE *sink = fopen("/dev/null", "wb");
        setsid();
        ioctl(slave, TIOCSCTTY, 0);  /* the pty is its terminal: Ctrl+C there is its SIGINT */
        dup2(slave, STDIN_FILENO);
        signal(SIGINT, SIG_DFL);
        tp__owner = NULL;
        tp__raw_saved = 0;
        tp = termpaper_open(0);
        if (sink) termpaper_set_output(tp, sink);
        tp->interactive = 1;
        tp->available = 1;
        termpaper_on_input(tp, on_typed, NULL);
        termpaper_content(tp, 1, "<p>", 0, 0, NULL);  /* the default options */
        for (;;) tp__sleep_ms(50);  /* busy: never polls */
    }
    tp__sleep_ms(500);
    if (write(master, "\x03", 1) != 1) CHECK(0, "cannot type Ctrl+C");
    for (waited = 0; waited < 300; waited++) {  /* 3 s at most */
        if (waitpid(pid, &status, WNOHANG) == pid) break;
        tp__sleep_ms(10);
    }
    if (waited == 300) { kill(pid, SIGKILL); waitpid(pid, &status, 0); }
    CHECK(WIFSIGNALED(status) && WTERMSIG(status) == SIGINT, "a busy program with a default page was not interrupted by Ctrl+C (status %#x)", status);
    close(slave);
    close(master);
}

static void test_exit_gives_terminal_back(void) {
    static const struct { int how, sig; const char *what; } cases[] = {
        { END_SIGINT, SIGINT, "Ctrl+C" },
        { END_SIGTERM, SIGTERM, "a kill" },
        { END_HANDLER_BEFORE_OPEN, 0, "the program's SIGINT handler (set before open), then exit()" },
        { END_HANDLER_AFTER_OPEN, 0, "the program's SIGINT handler (set after open) calling exit()" },
        { END_EXIT, 0, "exit() without close" },
    };
    for (size_t i = 0; i < COUNT(cases); i++) {
        int master, slave, status = 0, waited;
        struct termios t;
        pid_t pid;
        if (open_cooked_pty(&master, &slave, &t) != 0) return;
        fflush(NULL);
        pid = fork();
        if (pid < 0) { CHECK(0, "cannot fork"); close(slave); close(master); return; }
        if (pid == 0) {
            dup2(slave, STDIN_FILENO);
            end_child(cases[i].how);
        }
        for (waited = 0; waited < 500; waited++) {  /* 5 s at most */
            if (waitpid(pid, &status, WNOHANG) == pid) break;
            tp__sleep_ms(10);
        }
        if (waited == 500) { kill(pid, SIGKILL); waitpid(pid, &status, 0); }
        if (cases[i].sig) CHECK(WIFSIGNALED(status) && WTERMSIG(status) == cases[i].sig, "%s: the child did not die of it (status %#x)", cases[i].what, status);
        else CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 0, "%s: status %#x", cases[i].what, status);
        CHECK(pty_cooked(slave), "%s left the terminal raw", cases[i].what);
        close(slave);
        close(master);
    }
}
#endif

/* RFC 6.5: the matching hash stays as the oldest entry, so the same hr twice, nothing sent between, is in step. */
static void test_heartbeat_keeps_the_match(void) {
    termpaper_t *tp = interactive_scope();
    char body[96];
    tp__push_sent(tp);  /* the sc's hash */
    termpaper_content(tp, 0, "a", 0, 0, NULL);
    snprintf(body, sizeof body, "hr;k=1;y;f=%s;cs=y", tp->sent[tp->n_sent - 1]);
    tp__handle(tp, body);
    CHECK(!tp->want_rebuild && tp->n_sent == 1, "first hr: rebuild %d, %lu kept", tp->want_rebuild, (unsigned long)tp->n_sent);
    snprintf(body, sizeof body, "hr;k=1;y;f=%s;cs=y", tp->sent[0]);
    tp__handle(tp, body);
    CHECK(!tp->want_rebuild && tp->n_sent == 1, "the same hr again: rebuild %d", tp->want_rebuild);
    termpaper_close(tp);
}

/* RFC 6.5: an hb unanswered for TP_HR_TIMEOUT_MS rebuilds; an hr in time does not. */
static void test_heartbeat_timeout(void) {
    termpaper_t *tp = interactive_scope();
    tp__beat(tp);
    tp->beat_since -= TP_HR_TIMEOUT_MS - 1000;
    tp__beat(tp);
    CHECK(!tp->want_rebuild, "rebuilt before the timeout");
    tp->beat_since -= 2000;
    tp__beat(tp);
    CHECK(tp->want_rebuild, "no rebuild after %g ms without an hr", TP_HR_TIMEOUT_MS);
    termpaper_close(tp);
}

/* RFC 6.5: at most TP_MAX_SENT hashes are kept. */
static void test_sent_list_is_bounded(void) {
    termpaper_t *tp = interactive_scope();
    for (int i = 0; i < TP_MAX_SENT + 10; i++) tp__push_sent(tp);
    CHECK(tp->n_sent == TP_MAX_SENT, "%lu hashes kept", (unsigned long)tp->n_sent);
    termpaper_close(tp);
}

static char got_error[64];
static void error_seen(const char *cmd, const char *code, long item, void *ctx) {
    (void)ctx;
    snprintf(got_error, sizeof got_error, "%s %s %ld", cmd, code, item);
}

/* RFC 6.8: error replies are asked for (q=1 on sc) once a callback is set, and reported to it. */
static void test_error_replies(void) {
    termpaper_t *tp = interactive_scope();
    char body[64], sc[128];
    termpaper_on_error(tp, error_seen, NULL);
    CHECK(tp->want_rebuild, "setting the callback does not reopen the scope to ask");
    tp__scope_body(tp, sc, sizeof sc);
    CHECK(strstr(sc, ";q=1") != NULL, "sc without q=1: %s", sc);
    snprintf(body, sizeof body, "er;k=1;c=x;i=9;e=ENOENT");
    tp__handle(tp, body);
    CHECK(!strcmp(got_error, "x ENOENT 9"), "error seen: \"%s\"", got_error);
    termpaper_close(tp);
}

/* An event's name is JSON-escaped as Python's json.dumps escapes it: quotes, backslashes, control characters and
   every character past ASCII (a byte that is not UTF-8 as U+FFFD), so the x payload stays a JSON object. */
typedef struct { int canvas; const char *name; } event_arg;
static void send_event(termpaper_t *tp, const void *arg) {
    const event_arg *a = (const event_arg *)arg;
    if (a->canvas) termpaper_send_canvas(tp, 2, a->name, "1");
    else termpaper_send(tp, 3, a->name, NULL);
}
static void test_send_escapes_the_name(void) {
    static const struct { int canvas; const char *name, *keys, *json; } CASES[] = {
        { 0, "click", "x;k=1;i=3", "{\"name\":\"click\",\"data\":null}" },
        { 1, "say \"hi\"\\\n", "x;k=1;v=2", "{\"name\":\"say \\\"hi\\\"\\\\\\n\",\"data\":1}" },
        { 0, "caf\xc3\xa9 \xf0\x9f\x98\x80\x01", "x;k=1;i=3", "{\"name\":\"caf\\u00e9 \\ud83d\\ude00\\u0001\",\"data\":null}" },
        { 0, "bad\xff", "x;k=1;i=3", "{\"name\":\"bad\\ufffd\",\"data\":null}" },
    };
    for (size_t i = 0; i < COUNT(CASES); i++) {
        termpaper_t *tp = interactive_scope();
        event_arg a = { CASES[i].canvas, CASES[i].name };
        char got[512], json[512];
        const char *colon;
        size_t n = 0;
        capture(tp, send_event, &a, got, sizeof got);
        colon = strchr(got, ':');
        if (colon) n = tp__b64_decode(colon + 1, (unsigned char *)json);
        json[n] = '\0';
        CHECK(colon && strlen(CASES[i].keys) == (size_t)(colon - got) && !strncmp(got, CASES[i].keys, (size_t)(colon - got))
              && !strcmp(json, CASES[i].json), "event %lu: got \"%s\" (%s)", (unsigned long)i, got, json);
        termpaper_close(tp);
    }
}

/* An event's name from the terminal, unescaped: a surrogate pair is one character; a \u escape without four hex
   digits is '?' and the characters after it. */
static void test_event_names_unescaped(void) {
    static const struct { const char *json, *name; } CASES[] = {
        { "{\"name\":\"\\ud83d\\ude00\",\"data\":1}", "\xf0\x9f\x98\x80" },
        { "{\"name\":\"a\\u00\",\"data\":1}", "a?00" },
        { "{\"name\":\"\\ud83d\\ude0\",\"data\":1}", "\xed\xa0\xbd?de0" },
    };
    for (size_t i = 0; i < COUNT(CASES); i++) {
        termpaper_t *tp = interactive_scope();
        char *b64 = tp__b64_encode((const unsigned char *)CASES[i].json, strlen(CASES[i].json));
        char body[256];
        x_seen = 0;
        termpaper_on(tp, 0, CASES[i].name, on_x, NULL);
        snprintf(body, sizeof body, "x;k=1;i=0:%s", b64 ? b64 : "");
        free(b64);
        tp__handle(tp, body);
        CHECK(x_seen == 1, "event name %lu: %d calls", (unsigned long)i, x_seen);
        termpaper_close(tp);
    }
}

/* RFC 5.2: the version and features of a metadata reply. */
static void test_metadata_version(void) {
    termpaper_metadata_t m;
    termpaper_kv_t kv[TP_MAX_KVS];
    const char *cmd, *payload;
    char body[] = "mr;h=1;v=1;f=lf,cv,bl,ip,er;r=24";
    int n = termpaper_parse(body, &cmd, kv, TP_MAX_KVS, &payload);
    tp__fill_metadata(&m, kv, n);
    CHECK(m.version == 1 && !strcmp(m.features, "lf,cv,bl,ip,er") && m.rows == 24, "v %d f \"%s\"", m.version, m.features);
}

int main(void) {
    char text[512], out[512];

    /* Clients write frames to stdout when opened: keep them off the screen, so the run shows only results. */
    if (!freopen("out/stdout.txt", "wb", stdout)) fprintf(stderr, "cannot redirect stdout\n");

#ifdef _WIN32
    test_raw_mode_console();
#endif
    test_heartbeat_keeps_the_match();
    test_heartbeat_timeout();
    test_sent_list_is_bounded();
    test_error_replies();
    test_metadata_version();
    test_send_escapes_the_name();
    test_event_names_unescaped();

    for (size_t i = 0; i < COUNT(FNV_SINGLE); i++) {
        hex64(termpaper_fnv(TERMPAPER_FNV_BASIS, FNV_SINGLE[i].text, strlen(FNV_SINGLE[i].text)), text);
        CHECK(strcmp(text, FNV_SINGLE[i].hash) == 0, "fnv(\"%s\") = %s, want %s", FNV_SINGLE[i].text, text, FNV_SINGLE[i].hash);
    }

    for (size_t i = 0; i < COUNT(FNV_CHAINS); i++) {
        uint64_t h = TERMPAPER_FNV_BASIS;
        for (int m = 0; m < FNV_CHAINS[i].n; m++) {
            h = termpaper_fnv(h, FNV_CHAINS[i].messages[m], strlen(FNV_CHAINS[i].messages[m]));
            hex64(h, text);
            CHECK(strcmp(text, FNV_CHAINS[i].hashes[m]) == 0, "chain %lu step %d = %s", (unsigned long)i, m, text);
        }
    }

    for (size_t i = 0; i < COUNT(KEYS); i++) {
        char key[7];
        termpaper_make_key(KEYS[i].pid, KEYS[i].bits, (uint32_t)KEYS[i].random, key);
        CHECK(strcmp(key, KEYS[i].key) == 0, "key(%lu, %d) = %s, want %s", KEYS[i].pid, KEYS[i].bits, key, KEYS[i].key);
    }

    for (size_t i = 0; i < COUNT(BASE62); i++) {
        termpaper_base62(BASE62[i].n, BASE62[i].width, out);
        CHECK(strcmp(out, BASE62[i].text) == 0, "base62(%llu) = %s, want %s", BASE62[i].n, out, BASE62[i].text);
    }

    for (size_t i = 0; i < COUNT(PARSE); i++) {
        const char *cmd, *payload;
        termpaper_kv_t kv[24];
        snprintf(text, sizeof text, "%s", PARSE[i].body);
        int n = termpaper_parse(text, &cmd, kv, 24, &payload);
        CHECK(n >= 0, "parse(\"%s\") failed", PARSE[i].body);
        if (n < 0) continue;
        out[0] = '\0';
        for (int k = 0; k < n; k++) {
            if (k) strcat(out, ";");
            strcat(out, kv[k].key);
            if (kv[k].value) { strcat(out, "="); strcat(out, kv[k].value); }
        }
        CHECK(strcmp(cmd, PARSE[i].cmd) == 0, "cmd %s", cmd);
        CHECK(strcmp(out, PARSE[i].keys) == 0, "keys \"%s\", want \"%s\"", out, PARSE[i].keys);
        CHECK((payload == NULL) == (PARSE[i].payload == NULL) && (!payload || strcmp(payload, PARSE[i].payload) == 0),
              "payload of \"%s\"", PARSE[i].body);
    }

    for (size_t i = 0; i < COUNT(MALFORMED); i++) {
        const char *cmd, *payload;
        termpaper_kv_t kv[24];
        snprintf(text, sizeof text, "%s", MALFORMED[i]);
        CHECK(termpaper_parse(text, &cmd, kv, 24, &payload) < 0, "accepted malformed \"%s\"", MALFORMED[i]);
    }

    for (size_t i = 0; i < COUNT(ENCODE); i++) {
        int n = termpaper_encode(out, sizeof out, ENCODE[i].cmd, ENCODE[i].keys, ENCODE[i].payload);
        CHECK(n > 0 && strcmp(out, ENCODE[i].wire) == 0, "encode %s", ENCODE[i].cmd);
    }

    {
        termpaper_t *tp = termpaper_open(0);
        char want[1024], got[1024], raw[4096];
        for (int i = 0; i < (int)COUNT(CLIENTS); i++) {
            FILE *f = fopen("out/capture.txt", "w+b");  /* tmpfile() writes to the drive root on Windows */
            size_t n;
            const char *p = CLIENTS[i].bodies;
            size_t o = 0;
            if (!f) { CHECK(0, "cannot open out/capture.txt"); break; }
            termpaper_set_output(tp, f);
            run_client(tp, i);
            fflush(f);
            rewind(f);
            n = fread(raw, 1, sizeof raw - 1, f);
            raw[n] = '\0';
            fclose(f);
            bodies(raw, got, sizeof got);
            /* the vectors use k=1; an output-only scope's k is its key */
            while (*p) {
                const char *k = strstr(p, ";k=1");
                if (k && (k[4] == ';' || k[4] == ':' || k[4] == '\n' || k[4] == '\0')) {
                    o += snprintf(want + o, sizeof want - o, "%.*s;k=%s", (int)(k - p), p, tp->k);
                    p = k + 4;
                } else {
                    o += snprintf(want + o, sizeof want - o, "%s", p);
                    break;
                }
            }
            CHECK(strcmp(got, want) == 0, "%s: got \"%s\", want \"%s\"", CLIENTS[i].call, got, want);
        }
        /* Line feed content's placement and blend keys, and the line feeds after it (RFC 8.2 to 8.4,
           spec/vectors/content.json), as the Python client sends them. */
        for (int i = 0; i < (int)COUNT(CONTENT); i++) {
            FILE *f = fopen("out/capture.txt", "w+b");
            char raw3[1024], want3[512];
            const char *start, *stop;
            size_t n3;
            int feeds = 0;
            termpaper_page_options_t o3;
            termpaper_place_t p3;
            if (!f) { CHECK(0, "cannot open out/capture.txt"); break; }
            memset(&o3, 0, sizeof o3);
            memset(&p3, 0, sizeof p3);
            o3.lifetime = CONTENT[i].lifetime;
            p3.sides = CONTENT[i].sides;
            p3.left = CONTENT[i].left;
            p3.right = CONTENT[i].right;
            p3.no_reserve = CONTENT[i].no_reserve;
            p3.over = CONTENT[i].over;
            p3.mask = CONTENT[i].mask;
            p3.no_fg = CONTENT[i].no_fg;
            p3.tint = CONTENT[i].tint;
            p3.scale = CONTENT[i].scale;
            p3.justify = CONTENT[i].justify;
            p3.edges = CONTENT[i].edges;
            termpaper_set_output(tp, f);
            termpaper_content_placed(tp, 0, "<b>hi</b>", CONTENT[i].ct, CONTENT[i].cb, &o3, &p3);
            fflush(f);
            rewind(f);
            n3 = fread(raw3, 1, sizeof raw3 - 1, f);
            raw3[n3] = '\0';
            fclose(f);
            snprintf(want3, sizeof want3, "\x1b]1533;c;k=%s;%s:PGI+aGk8L2I+\a", tp->k, CONTENT[i].keys);
            start = strstr(raw3, "\x1b]1533;c;");
            stop = start ? strchr(start, '\a') : NULL;
            CHECK(start && stop && (size_t)(stop + 1 - start) == strlen(want3) && !strncmp(start, want3, strlen(want3)),
                  "content %s: got \"%s\", want \"%s\"", CONTENT[i].name, start ? start + 1 : raw3, want3 + 1);
            for (const char *q = stop ? stop + 1 : raw3 + n3; *q == '\n'; q++) feeds++;
            CHECK(feeds == CONTENT[i].line_feeds, "content %s: %d line feeds, want %d", CONTENT[i].name, feeds, CONTENT[i].line_feeds);
        }
        {
            /* Edges out of range, and on the wrong side of their partners, are refused (RFC 8.2). */
            termpaper_place_t crossed;
            memset(&crossed, 0, sizeof crossed);
            crossed.sides = TERMPAPER_SIDE_LEFT | TERMPAPER_SIDE_RIGHT;
            crossed.left = 5;
            crossed.right = 3;
            CHECK(termpaper_content_placed(tp, 0, "x", 0, 1, NULL, &crossed) == -1, "cl right of cr accepted");
            CHECK(termpaper_content(tp, 0, "x", 5, 3, NULL) == -1, "ct below cb accepted");
            CHECK(termpaper_content(tp, 0, "x", TP_END(0), TP_END(3), NULL) == -1, "ct=-0 below cb=-3 accepted");
            CHECK(termpaper_content(tp, 0, "x", TP_END(2), 5, NULL) == -1, "ct from the end above cb from the start accepted");
            CHECK(termpaper_content(tp, 0, "x", 0, 65536, NULL) == -1, "cb=65536 accepted");
            CHECK(termpaper_content(tp, 0, "x", 0, TP_END(65536), NULL) == -1, "cb=-65536 accepted");
            crossed.sides = 0;
            crossed.mask = "x";
            CHECK(termpaper_content_placed(tp, 0, "x", 0, 1, NULL, &crossed) == -1, "mask x accepted");
        }
        {
            /* the live td message is in td key order whatever order the caller passes */
            static const struct { const char *keys; const char *want; } ORDER[] = {
                { "a=fill;r=12", ";t=1;r=12;a=fill" },
                { "tn;g=4x4", ";t=1;g=4x4;tn" },
            };
            for (int i = 0; i < (int)COUNT(ORDER); i++) {
                FILE *f = fopen("out/capture.txt", "w+b");
                char raw2[512], got2[512], want2[512];
                size_t n2;
                if (!f) { CHECK(0, "cannot open out/capture.txt"); break; }
                termpaper_set_output(tp, f);
                termpaper_texture(tp, 1, -1, ORDER[i].keys);
                fflush(f);
                rewind(f);
                n2 = fread(raw2, 1, sizeof raw2 - 1, f);
                raw2[n2] = '\0';
                fclose(f);
                bodies(raw2, got2, sizeof got2);
                snprintf(want2, sizeof want2, "td;k=%s%s", tp->k, ORDER[i].want);
                CHECK(strcmp(got2, want2) == 0, "td order: got \"%s\", want \"%s\"", got2, want2);
            }
        }
        termpaper_set_output(tp, stdout);

        termpaper_on_canvas(tp, 2, "click", on_canvas_event, NULL);
        termpaper_on(tp, 2, "click", on_canvas_event, NULL);
        {
            char body[128];
            snprintf(body, sizeof body, "x;k=%s;v=2:eyJuYW1lIjoiY2xpY2siLCJkYXRhIjo1fQ==", tp->k);
            tp__handle(tp, body);
        }
        CHECK(canvas_event_count == 1, "canvas events delivered %d times", canvas_event_count);
        termpaper_close(tp);
    }

    test_lifetimes();
    test_rebuild_gets_a_new_key();
    test_scope_vectors();
    test_input();
    test_input_old_number_is_typed();
    test_input_vectors();
    test_input_timed();
    test_poll_passes_a_lone_soh_on();
    test_long_keys();
    test_multipart_vectors();
    test_x_in_parts();
    test_client_x_vectors();
    test_sr_for_another_key();
    test_input_fuzz();
    test_page_input_keys();
    test_input_routes();
    test_input_on_claimed();
    test_input_tickets();
    test_input_settled_by_a_rebuild();
    test_page_input_vectors();
    test_input_claimed_refused_in_callbacks();
    test_signal_keys();
#ifdef _WIN32
    test_input_keeps_raw_mode();
    test_exit_gives_console_back();
#else
    test_input_keeps_raw_mode_pty();
    test_close_restores_fatal_handlers();
    test_exit_gives_terminal_back();
    test_busy_program_interrupted();
#endif
#ifndef _WIN32
    test_job_control();
    test_job_control_handshake();
    test_held_back_content();
    test_stop_while_opening();
    test_close_restores_handlers();
    test_raw_again_in_wait();
    test_real_stop();
#endif
    blob_tests();
    fprintf(stderr, "%s\n", failures ? "FAILED" : "all passed");
    return failures != 0;
}
