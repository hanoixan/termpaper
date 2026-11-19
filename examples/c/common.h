/*
 * common.h: what the four C examples share. examples/_shared.py is its Python twin: keep the two in step,
 * or the Python and C versions of an example stop sending the same bytes (parity.py).
 *
 * Include it after termpaper.h's implementation:
 *     #define TERMPAPER_IMPLEMENTATION
 *     #include "../../clients/c/termpaper.h"
 *     #include "common.h"
 * Every function is static inline, so a program that leaves some unused builds without warnings.
 */
#ifndef EXAMPLES_COMMON_H
#define EXAMPLES_COMMON_H

#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#  include <fcntl.h>
#  include <io.h>
#  include <shellapi.h>
#else
#  include <time.h>
#endif

#define EX_MAX_CANVAS 4096  /* largest canvas side (RFC 9.2) */
#define EX_ITEMS 256        /* the inbox's size; more items than that waiting are dropped */
#define EX_VALUE 4096       /* an item's value, cut at this less one byte: room for EX_MESSAGE_MOST
                               characters however escaped (12 bytes for an escaped surrogate pair) */
#define EX_MESSAGE_MOST 200 /* characters of a page's message printed (MESSAGE_MOST, ex_page_message) */
#define EX_LOTS 1e9         /* the most rows or columns ex_fit gives, so an int holds them (LOTS) */
#define EX_CELL_W 8.0       /* a cell's size when the terminal gives none usable (CELL, ex_cell) */
#define EX_CELL_H 16.0
#define EX_DPR 1.0

/* The pane in cells and a cell in CSS pixels, from mq (RFC 5.1). */
typedef struct { int rows, cols; double cw, ch, dpr; } ex_meta;

/* ---- output -------------------------------------------------------------------------------------------- */

#ifdef _WIN32
static inline UINT *ex_old_output_cp(void) {
    static UINT cp = 0;
    return &cp;
}
static inline void ex_restore_output_cp(void) { SetConsoleOutputCP(*ex_old_output_cp()); }
#endif

/* UTF-8 out, with line ends exactly as written (as setup_output: no LF becomes CR LF; the programs write
   CR LF where the column matters). Call it before anything is written. On Windows the console's output
   code page is UTF-8 until the program exits. */
static inline void ex_setup_output(void) {
#ifdef _WIN32
    UINT cp = GetConsoleOutputCP();
    if (cp != 0 && cp != CP_UTF8 && SetConsoleOutputCP(CP_UTF8)) {
        *ex_old_output_cp() = cp;
        atexit(ex_restore_output_cp);
    }
    _setmode(_fileno(stdout), _O_BINARY);
#endif
}

static inline void ex_write(const char *text) {
    fputs(text, stdout);
    fflush(stdout);
}

static inline void ex_printf(const char *format, ...) {
    va_list args;
    va_start(args, format);
    vfprintf(stdout, format, args);
    va_end(args);
    fflush(stdout);
}

static inline char *ex_vstrf(const char *format, va_list args) {
    va_list again;
    char *out;
    int n;
    va_copy(again, args);
    n = vsnprintf(NULL, 0, format, args);
    if (n < 0 || !(out = (char *)malloc((size_t)n + 1))) { va_end(again); return NULL; }
    vsnprintf(out, (size_t)n + 1, format, again);
    va_end(again);
    return out;
}

/* printf into a new string, or NULL if out of memory. Free it. */
static inline char *ex_strf(const char *format, ...) {
    va_list args;
    char *out;
    va_start(args, format);
    out = ex_vstrf(format, args);
    va_end(args);
    return out;
}

/* ---- errors that end a program --------------------------------------------------------------------- */

/* "out of memory", as an error message that needs no memory: functions that return an error message (NULL
   meaning none) return this when they cannot make one. Free errors with ex_free_error, which leaves it be. */
static inline char *ex_out_of_memory(void) {
    static char text[] = "out of memory";
    return text;
}

/* printf into a new error message; ex_out_of_memory() if out of memory, so it is never NULL. */
static inline char *ex_error(const char *format, ...) {
    va_list args;
    char *out;
    va_start(args, format);
    out = ex_vstrf(format, args);
    va_end(args);
    return out ? out : ex_out_of_memory();
}

static inline void ex_free_error(char *error) {
    if (error != ex_out_of_memory()) free(error);
}

/* The length of the UTF-8 character at p (2 to 4), or 0 if the bytes there are not one: the rules of
   Python's decoder (no overlong forms, no surrogates, nothing past U+10FFFF). */
static inline int ex_utf8_length(const unsigned char *p) {
    unsigned char b = p[0], lo = 0x80, hi = 0xBF;
    int n, i;
    if (b >= 0xC2 && b <= 0xDF) n = 2;
    else if (b >= 0xE0 && b <= 0xEF) n = 3;
    else if (b >= 0xF0 && b <= 0xF4) n = 4;
    else return 0;
    if (b == 0xE0) lo = 0xA0;
    else if (b == 0xED) hi = 0x9F;
    else if (b == 0xF0) lo = 0x90;
    else if (b == 0xF4) hi = 0x8F;
    if (p[1] < lo || p[1] > hi) return 0;
    for (i = 2; i < n; i++) if (p[i] < 0x80 || p[i] > 0xBF) return 0;
    return n;
}

/* Code point c (below 0x110000) as UTF-8 into out: its length, 1 to 4. */
static inline int ex_utf8_put(unsigned long c, unsigned char *out) {
    int len = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    static const unsigned char lead[] = { 0, 0, 0xC0, 0xE0, 0xF0 };
    if (len == 1) { out[0] = (unsigned char)c; return 1; }
    out[0] = (unsigned char)(lead[len] | c >> (6 * (len - 1)));
    for (int k = 1; k < len; k++) out[k] = (unsigned char)(0x80 | (c >> (6 * (len - 1 - k)) & 63));
    return len;
}

/* In place: text from outside (a file name, a page's message) made safe to print. Each C0 control, DEL
   and C1 control (C2 80 to C2 9F) becomes one '?', so it cannot start an escape sequence, and so does
   each byte that is not part of a UTF-8 character; other characters are kept (as _shared.printable,
   which reads such bytes as U+DC80..U+DCFF). */
static inline void ex_printable(char *text) {
    unsigned char *in = (unsigned char *)text, *out = in;
    while (*in) {
        int n = *in < 0x80 ? 1 : ex_utf8_length(in);
        if (*in < 0x20 || *in == 0x7F) n = 0;
        if (n == 2 && in[0] == 0xC2 && in[1] <= 0x9F) { *out++ = '?'; in += 2; continue; }
        if (n == 0) { *out++ = '?'; in++; continue; }
        while (n--) *out++ = *in++;
    }
    *out = '\0';
}

/* A usage or file error: one line on stderr, made printable (it may carry text from the command line);
   the exit status is 1. */
static inline int ex_fail(const char *program, const char *message) {
    char *safe = ex_strf("%s", message);
    if (safe) ex_printable(safe);
    fprintf(stderr, "%s: %s\n", program, safe ? safe : "out of memory");
    free(safe);
    return 1;
}

/* ---- the command line -------------------------------------------------------------------------------- */

/* On Windows, argv as UTF-8, read from the wide command line (as Python reads it), not in the ANSI code
   page; a lone surrogate is one byte that is not UTF-8 (ex_printable makes it '?'). Elsewhere argv as
   given. Call it first; the strings live until the program exits. */
static inline void ex_args(int *argc, char ***argv) {
#ifdef _WIN32
    int n = 0;
    wchar_t **wide = CommandLineToArgvW(GetCommandLineW(), &n);
    char **out = wide && n > 0 ? (char **)calloc((size_t)n + 1, sizeof *out) : NULL;
    if (!out) { if (wide) LocalFree(wide); return; }
    for (int i = 0; i < n; i++) {
        const wchar_t *w = wide[i];
        size_t len = wcslen(w);
        unsigned char *o = (unsigned char *)malloc(len * 3 + 1), *q = o;
        if (!o) { LocalFree(wide); return; }
        for (size_t j = 0; j < len; j++) {
            unsigned long c = w[j];
            if (c >= 0xD800 && c <= 0xDBFF && j + 1 < len && w[j + 1] >= 0xDC00 && w[j + 1] <= 0xDFFF) {
                c = 0x10000 + ((c - 0xD800) << 10) + (w[++j] - 0xDC00);
            } else if (c >= 0xD800 && c <= 0xDFFF) {
                *q++ = 0xFF;
                continue;
            }
            q += ex_utf8_put(c, q);
        }
        *q = '\0';
        out[i] = (char *)o;
    }
    LocalFree(wide);
    *argc = n;
    *argv = out;
#else
    (void)argc;
    (void)argv;
#endif
}

static inline int ex_wants_help(int argc, char **argv) {
    for (int i = 1; i < argc; i++) if (!strcmp(argv[i], "--help") || !strcmp(argv[i], "-h")) return 1;
    return 0;
}

/* 1 if text is 1 to `most` digits. */
static inline int ex_digits(const char *text, size_t most) {
    size_t n = strlen(text);
    if (n < 1 || n > most) return 0;
    for (size_t i = 0; i < n; i++) if (text[i] < '0' || text[i] > '9') return 0;
    return 1;
}

/* --rows N: 1 to 1000, digits only; 0 if not. */
static inline int ex_parse_rows(const char *text) {
    int n = ex_digits(text, 4) ? atoi(text) : 0;
    return n >= 1 && n <= 1000 ? n : 0;
}

/* The file's name, after the last / or \ (on every platform, as _shared.basename). */
static inline const char *ex_basename(const char *path) {
    const char *base = path;
    for (const char *p = path; *p; p++) if (*p == '/' || *p == '\\') base = p + 1;
    return base;
}

/* The name's extension in lower case: "" if none, or if longer than 7 bytes (no type has one, so it
   matches the same types as _shared.extension). */
static inline void ex_extension(const char *name, char out[8]) {
    const char *dot = strrchr(name, '.');
    size_t n = dot ? strlen(dot + 1) : 0;
    out[0] = '\0';
    if (!dot || n > 7) return;
    for (size_t i = 0; i <= n; i++) {
        char c = dot[1 + i];
        out[i] = (char)(c >= 'A' && c <= 'Z' ? c + 32 : c);
    }
}

/* In place: each character outside printable ASCII becomes one '?', a UTF-8 character as one (as
   _shared.ascii_only). For text that went through ex_printable, so every character is whole. */
static inline void ex_ascii_only(char *text) {
    char *out = text;
    for (const unsigned char *p = (const unsigned char *)text; *p; p++) {
        if ((*p & 0xC0) == 0x80) continue;  /* a UTF-8 continuation byte */
        *out++ = (char)(*p >= 0x20 && *p <= 0x7E ? *p : '?');
    }
    *out = '\0';
}

/* ---- sizes --------------------------------------------------------------------------------------------- */

/* x >= 0 rounded half up (as _shared.rnd). */
static inline int ex_round(double x) { return (int)(x + 0.5); }

/* A cell size or dpr from mq, or `fallback` when the terminal gave none (0) or one no terminal reports
   (not from 0.001 to 10000), so no size below divides by zero (as _shared.cell). */
static inline double ex_cell(double x, double fallback) { return x >= 0.001 && x <= 10000 ? x : fallback; }

/* x, at most EX_LOTS. */
static inline double ex_lots(double x) { return x < EX_LOTS ? x : EX_LOTS; }

/* (*w, *h) in canvas pixels for cols x rows cells (each at least 1): both sides scaled by one factor, so
   that neither is over EX_MAX_CANVAS and the picture keeps its shape. The same expressions, in the same
   order, as _shared.canvas_size. */
static inline void ex_canvas_size(int cols, int rows, const ex_meta *m, int *w, int *h) {
    double dpr = ex_cell(m->dpr, EX_DPR);
    double cw = (double)cols * ex_cell(m->cw, EX_CELL_W) * dpr;
    double ch = (double)rows * ex_cell(m->ch, EX_CELL_H) * dpr;
    double s = 1.0;
    int x, y;
    if (EX_MAX_CANVAS / cw < s) s = EX_MAX_CANVAS / cw;
    if (EX_MAX_CANVAS / ch < s) s = EX_MAX_CANVAS / ch;
    x = ex_round(cw * s);
    y = ex_round(ch * s);
    *w = x < 1 ? 1 : x > EX_MAX_CANVAS ? EX_MAX_CANVAS : x;
    *h = y < 1 ? 1 : y > EX_MAX_CANVAS ? EX_MAX_CANVAS : y;
}

/* Rows and columns for a width x height picture (each at least 1): the pane's width at its aspect ratio,
   or rows_wanted tall (> 0); at most `most` rows (> 0), and narrower then; never more than EX_LOTS. The
   same expressions, in the same order, as _shared.fit. */
static inline void ex_fit(int width, int height, const ex_meta *m, int rows_wanted, int most, int *rows, int *cols) {
    double cw = ex_cell(m->cw, EX_CELL_W), ch = ex_cell(m->ch, EX_CELL_H);
    int r = rows_wanted, c = m->cols < 1 ? 1 : m->cols, n;
    if (r <= 0) {
        r = ex_round(ex_lots((double)c * cw * height / ((double)width * ch)));
        if (r < 1) r = 1;
        if (most <= 0 || r <= most) { *rows = r; *cols = c; return; }
        r = most;
    }
    n = ex_round(ex_lots((double)r * ch * width / ((double)height * cw)));
    if (n > c) n = c;
    if (n < 1) n = 1;
    *rows = r;
    *cols = n;
}

/* ---- files and pages ----------------------------------------------------------------------------------- */

/* The whole file (path in UTF-8), or NULL if it cannot be read; *len its size. Free it. */
static inline unsigned char *ex_read_file(const char *path, size_t *len) {
    FILE *f;
    unsigned char *data = NULL;
    size_t cap = 0, n = 0, got;
#ifdef _WIN32
    int wn = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, NULL, 0);
    wchar_t *wide = wn > 0 ? (wchar_t *)malloc((size_t)wn * sizeof *wide) : NULL;
    f = wide && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, wide, wn) == wn ? _wfopen(wide, L"rb") : NULL;
    free(wide);
#else
    f = fopen(path, "rb");
#endif
    if (!f) return NULL;
    do {
        if (n == cap) {
            unsigned char *grown = (unsigned char *)realloc(data, cap = cap ? cap * 2 : 65536);
            if (!grown) { free(data); fclose(f); return NULL; }
            data = grown;
        }
        got = fread(data + n, 1, cap - n, f);
        n += got;
    } while (got > 0);
    if (ferror(f)) { free(data); fclose(f); return NULL; }  /* a folder, say */
    fclose(f);
    *len = n;
    return data;
}

/* A page as the examples send it (as _shared.page): a script that sets window.CONFIG, then the page from
   pages.h; NULL if out of memory. Free it. Built with -DEX_TEST_NO_PAGE, it is always NULL, so the tests
   can see how each program ends then (test_examples_out_of_memory.py). */
static inline char *ex_page(const char *page, const char *config_json) {
#ifdef EX_TEST_NO_PAGE
    (void)page;
    (void)config_json;
    return NULL;
#else
    return ex_strf("<script>window.CONFIG=%s;</script>\n%s", config_json, page);
#endif
}

/* ---- time and Ctrl+C ----------------------------------------------------------------------------------- */

static inline void ex_sleep_ms(int ms) {
#ifdef _WIN32
    Sleep((DWORD)ms);
#else
    struct timespec ts = { ms / 1000, (long)(ms % 1000) * 1000000L };
    nanosleep(&ts, NULL);
#endif
}

/* Seconds on a clock that only goes forward. */
static inline double ex_now(void) {
#ifdef _WIN32
    return (double)GetTickCount64() / 1000.0;
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
#endif
}

/* Ctrl+C: ex_wait returns -1, and the program ends as when it finishes (as KeyboardInterrupt in Python).
   Call it before ex_connect, so the client's own handler gives the terminal back first. */
static inline volatile sig_atomic_t *ex_interrupt_flag(void) {
    static volatile sig_atomic_t flag = 0;
    return &flag;
}
static inline int ex_interrupted(void) { return *ex_interrupt_flag() != 0; }
#ifdef _WIN32
static inline BOOL WINAPI ex_on_ctrl(DWORD type) {
    if (type != CTRL_C_EVENT && type != CTRL_BREAK_EVENT) return FALSE;
    *ex_interrupt_flag() = 1;
    return TRUE;
}
static inline void ex_catch_interrupt(void) { SetConsoleCtrlHandler(ex_on_ctrl, TRUE); }
#else
static inline void ex_on_sigint(int sig) { (void)sig; *ex_interrupt_flag() = 1; }
static inline void ex_catch_interrupt(void) { signal(SIGINT, ex_on_sigint); }
#endif

/* ---- reading the flat JSON objects pages send ------------------------------------------------------ */

/* The value of "name": its first character, or NULL. */
static inline const char *ex_json_value(const char *json, const char *name) {
    char key[64];
    int n = snprintf(key, sizeof key, "\"%s\"", name);
    for (const char *p = json ? strstr(json, key) : NULL; p; p = strstr(p + 1, key)) {
        const char *q = p + n;
        while (*q == ' ' || *q == '\t' || *q == '\r' || *q == '\n') q++;
        if (*q != ':') continue;
        q++;
        while (*q == ' ' || *q == '\t' || *q == '\r' || *q == '\n') q++;
        return q;
    }
    return NULL;
}

/* A number (as _shared.number): its value, or `fallback` if absent or not a number. */
static inline double ex_json_number(const char *json, const char *name, double fallback) {
    const char *v = ex_json_value(json, name);
    char *end;
    double d;
    if (!v || !((*v >= '0' && *v <= '9') || *v == '-')) return fallback;
    d = strtod(v, &end);
    return end == v ? fallback : d;
}

/* A boolean (as _shared.flag): 1, 0, or -1 if absent or not a boolean. */
static inline int ex_json_bool(const char *json, const char *name) {
    const char *v = ex_json_value(json, name);
    if (v && !strncmp(v, "true", 4)) return 1;
    if (v && !strncmp(v, "false", 5)) return 0;
    return -1;
}

/* The \uXXXX at p (p at the u): the code unit, or -1 if four hex digits do not follow. */
static inline long ex_json_hex(const char *p) {
    long v = 0;
    for (int k = 1; k <= 4; k++) {
        char c = p[k];
        int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
        if (d < 0) return -1;
        v = v * 16 + d;
    }
    return v;
}

/* A string (as _shared.string), its escapes undone: \uXXXX (and a surrogate pair) as UTF-8, and a lone
   surrogate or \u0000 as one byte that is not UTF-8, so ex_printable prints it as '?' (as printable
   does). Cut at cap - 1 bytes, at a character's end. 1, or 0 if absent or not a string; a string cut
   short by the end of `json` (an ex_item's value ends at EX_VALUE - 1 bytes) counts, as far as it goes. */
static inline int ex_json_string(const char *json, const char *name, char *out, size_t cap) {
    const char *v = ex_json_value(json, name);
    size_t n = 0;
    int full = 0;
    if (!v || *v != '"' || cap == 0) return 0;
    for (v++; *v && *v != '"'; v++) {
        unsigned char bytes[4];
        int len = 1;
        bytes[0] = (unsigned char)*v;
        if (*v == '\\' && v[1]) {
            v++;
            switch (*v) {
            case 'n': bytes[0] = '\n'; break;
            case 't': bytes[0] = '\t'; break;
            case 'r': bytes[0] = '\r'; break;
            case 'b': bytes[0] = '\b'; break;
            case 'f': bytes[0] = '\f'; break;
            case 'u': {
                long u = ex_json_hex(v), low;
                if (u < 0) { bytes[0] = 'u'; break; }
                v += 4;
                if (u >= 0xD800 && u <= 0xDBFF && v[1] == '\\' && v[2] == 'u' &&
                    (low = ex_json_hex(v + 2)) >= 0xDC00 && low <= 0xDFFF) {
                    u = 0x10000 + ((u - 0xD800) << 10) + (low - 0xDC00);
                    v += 6;
                }
                if (u == 0 || (u >= 0xD800 && u <= 0xDFFF)) bytes[0] = 0xFF;
                else len = ex_utf8_put((unsigned long)u, bytes);
                break;
            }
            default: bytes[0] = (unsigned char)*v;
            }
        }
        if (full || n + (size_t)len >= cap) { full = 1; continue; }
        memcpy(out + n, bytes, (size_t)len);
        n += (size_t)len;
    }
    out[n] = '\0';
    return 1;
}

/* A key a page passed on ({"key": KeyboardEvent.key}), named as the programs name keys; "" for others (as
   _shared.page_key). */
static inline void ex_page_key(const char *data, char *out, size_t cap) {
    static const char *const names[][2] = { { "ArrowUp", "up" }, { "ArrowDown", "down" }, { "ArrowLeft", "left" }, { "ArrowRight", "right" } };
    char key[32];
    out[0] = '\0';
    if (!ex_json_string(data, "key", key, sizeof key)) return;
    for (size_t i = 0; i < 4; i++) if (!strcmp(key, names[i][0])) { snprintf(out, cap, "%s", names[i][1]); return; }
    if (strlen(key) == 1) snprintf(out, cap, "%s", key);
}

/* The message of a page's error event ({"message": ...}): printable, cut at EX_MESSAGE_MOST characters
   (as _shared.page_message); "" if none. A cap of EX_MESSAGE_MOST * 4 + 1 bytes holds any. */
static inline void ex_page_message(const char *data, char *out, size_t cap) {
    static char text[EX_VALUE];
    size_t n = 0;
    int chars = 0;
    if (cap == 0) return;
    if (!ex_json_string(data, "message", text, sizeof text)) text[0] = '\0';
    ex_printable(text);
    for (const char *p = text; *p; p++) {
        if ((*p & 0xC0) != 0x80 && chars++ == EX_MESSAGE_MOST) break;  /* at a character's first byte */
        if (n + 1 >= cap) break;
        out[n++] = *p;
    }
    out[n] = '\0';
}

/* ---- start-up ---------------------------------------------------------------------------------------- */

/* Open a scope (a handshake one when interactive) and ask for the pane's size and its cell size (mq): 1 if
   content can show, 0 for the plain text fallback (no Termpaper, consent denied, or for output-only, not yet given). *tp stays open either
   way (termpaper_on_input still reads keys); close it at the end. As _shared.connect. Ctrl+C while it
   waits (call ex_catch_interrupt first): 0 with ex_interrupted() 1; then end without the fallback, as
   KeyboardInterrupt ends the Python one. */
static inline int ex_connect(int interactive, termpaper_t **tp_out, ex_meta *meta) {
    termpaper_metadata_t m;
    termpaper_t *tp = termpaper_open(interactive);
    *tp_out = tp;
    if (!tp) return 0;
    if (!interactive) {
        /* Content only under consent y, as in _shared.connect. */
        if (termpaper_metadata(tp, "r,c,cw,ch,dpr,cs", &m, 2.0) != 0 || m.consent != 'y') return 0;
    } else {
        if (termpaper_available(tp) && termpaper_consent(tp) == 'p') {
            ex_write("Waiting for you to allow content (click Allow on the bar)...\r\n");
            /* The heartbeat hears the choice; on y the client opens a new scope and replays. */
            while (termpaper_available(tp) && termpaper_consent(tp) == 'p' && !ex_interrupted()) {
                termpaper_poll(tp);
                ex_sleep_ms(50);
            }
        }
        if (ex_interrupted() || !termpaper_available(tp) || termpaper_consent(tp) != 'y') return 0;
        if (termpaper_metadata(tp, "r,c,cw,ch,dpr", &m, 2.0) != 0) return 0;
    }
    if (ex_interrupted()) return 0;  /* during the metadata wait, which ends within 2 s */
    meta->rows = m.rows;
    meta->cols = m.cols;
    meta->cw = m.cell_width;
    meta->ch = m.cell_height;
    meta->dpr = m.dpr;
    return 1;
}

/* ---- the inbox: keys, page events and redraws, in the order they came (as _shared.Inbox) ------------- */

/* kind "key" (value: the key's name), "redraw" (flag: 1 when resuming), or a page event's kind (value: its
   data as JSON, cut at EX_VALUE - 1 bytes). */
typedef struct { char kind[16]; char value[EX_VALUE]; int flag; } ex_item;
typedef struct { ex_item items[EX_ITEMS]; int first, count, escape; } ex_inbox;

static inline ex_inbox *ex_box(void) {
    static ex_inbox box;
    return &box;
}

static inline void ex_push(const char *kind, const char *value, int flag) {
    ex_inbox *box = ex_box();
    ex_item *item;
    if (box->count == EX_ITEMS) return;
    item = &box->items[(box->first + box->count++) % EX_ITEMS];
    snprintf(item->kind, sizeof item->kind, "%s", kind);
    snprintf(item->value, sizeof item->value, "%s", value ? value : "");
    item->flag = flag;
}

/* For termpaper_on_input: each byte typed. ESC [ A is up (B down, C right, D left); ESC then another byte is
   that byte (ESC ESC is one Escape; a lone Escape is dropped); ESC [ then anything else is dropped. A NUL
   byte is a key named "". */
static inline void ex_on_key(char c, void *ctx) {
    static const char arrows[] = "ABCD";
    static const char *const names[] = { "up", "down", "right", "left" };
    ex_inbox *box = ex_box();
    char one[2] = { c, '\0' };
    const char *arrow;
    (void)ctx;
    if (box->escape == 0) {
        if (c == '\x1b') box->escape = 1;
        else ex_push("key", one, 0);
        return;
    }
    if (box->escape == 1 && c == '[') { box->escape = 2; return; }
    if (box->escape == 1) { box->escape = 0; ex_push("key", one, 0); return; }
    box->escape = 0;
    if (c && (arrow = strchr(arrows, c)) != NULL) ex_push("key", names[arrow - arrows], 0);
}

/* For termpaper_on_canvas: the event's data, as an item named by ctx (a string), or by the event's name. */
static inline void ex_on_event(unsigned item, const char *name, const char *data, void *ctx) {
    (void)item;
    ex_push(ctx ? (const char *)ctx : name, data, 0);
}

/* For termpaper_on_rebuild: a redraw, flag 1 when it is a resume (draw at the cursor). */
static inline void ex_on_rebuild(termpaper_t *tp, void *ctx) {
    (void)ctx;
    ex_push("redraw", "", termpaper_resuming(tp));
}

/* 1 if `kind` is one of the comma-separated `kinds`. */
static inline int ex_kind_in(const char *kind, const char *kinds) {
    size_t n = strlen(kind);
    for (const char *p = kinds; *p; ) {
        const char *end = strchr(p, ',');
        size_t len = end ? (size_t)(end - p) : strlen(p);
        if (len == n && !strncmp(p, kind, n)) return 1;
        if (!end) break;
        p = end + 1;
    }
    return 0;
}

/* The examples' pages are offered Ctrl+C, Ctrl+Z and Ctrl+\ like any key, as the Python examples' are (RFC 7.4,
   .signal_keys): every example waits in ex_wait, which polls every 10 ms, so one no page keeps still ends it at
   once. */
static const termpaper_page_options_t EX_SIGNAL_KEYS = { .signal_keys = 1 };

/* The next item whose kind is in `kinds` (items of other kinds are dropped): 1; 0 after `timeout` seconds
   (< 0: no timeout); -1 on Ctrl+C. termpaper_poll is what reads keys and events, and rebuilds. */
static inline int ex_wait(termpaper_t *tp, const char *kinds, double timeout, ex_item *out) {
    ex_inbox *box = ex_box();
    double deadline = ex_now() + timeout;
    for (;;) {
        termpaper_poll(tp);
        while (box->count > 0) {
            *out = box->items[box->first];
            box->first = (box->first + 1) % EX_ITEMS;
            box->count--;
            if (ex_kind_in(out->kind, kinds)) return 1;
        }
        if (ex_interrupted()) return -1;
        if (timeout >= 0 && ex_now() >= deadline) return 0;
        ex_sleep_ms(10);
    }
}

#endif /* EXAMPLES_COMMON_H */
