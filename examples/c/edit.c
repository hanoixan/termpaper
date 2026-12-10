/*
 * edit: a text editor on a page; the program owns the file (examples/README.md). The C twin of
 * examples/edit.py (parity.py).
 *
 * The program reads the file and, once the page has loaded (@loaded, 7.2), sends it the text (load). The page
 * (edit.html) is line feed content (RFC 8) with modal focus (7.4): a click gives it the keyboard and Escape
 * gives it back. It edits the text in a text area and tells the program when it first has unsaved changes
 * (dirty). Ctrl+S sends the whole text (save); the program writes it, with the file's own line ends, and
 * answers saved {ok, message}, which it also prints. Ctrl+Q (or q typed at the terminal) asks to quit; with
 * unsaved changes the first asks again. Ctrl+C and the terminal ending the item (closed, 7.3) end it at once.
 * Outside Termpaper, or with consent denied, it prints the file with line numbers.
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#include <errno.h>

#define PROGRAM "edit"
#define MOST (1 << 20)  /* the largest file it opens or saves, in bytes (an x message holds 10 MiB, RFC 3.5) */
#define AGAIN "Unsaved changes: quit again to lose them, or Ctrl+S to save."

static const char USAGE[] =
    "usage: edit [--rows N] FILE\n"
    "\n"
    "Edits FILE on a page N rows tall (20 by default, 1 to 1000); a FILE that does\n"
    "not exist yet is made on the first save. Click the page to type; Ctrl+S saves,\n"
    "Ctrl+Q quits, Escape gives the keyboard back (q then quits). Without Termpaper\n"
    "it prints FILE with line numbers.\n";

/* ---- text ---------------------------------------------------------------------------------------------- */

static size_t lines_of(const char *text) {
    size_t n = 0, len = strlen(text);
    for (const char *p = text; *p; p++) n += *p == '\n';
    return n + (len > 0 && text[len - 1] != '\n');
}

static const char *plural(size_t n) { return n == 1 ? "" : "s"; }

/* 1 if text (len bytes) is UTF-8 with no NUL, by Python's rules (ex_utf8_length); text[len] must be NUL. */
static int utf8_text(const unsigned char *text, size_t len) {
    for (size_t i = 0; i < len; ) {
        int n = text[i] < 0x80 ? (text[i] != 0) : ex_utf8_length(text + i);
        if (n == 0) return 0;
        i += (size_t)n;
    }
    return 1;
}

/* text with each CR LF as LF, and then, with crlf, each LF as CR LF: a new string, or NULL. */
static char *line_ends(const char *text, int crlf) {
    char *out = (char *)malloc(strlen(text) * 2 + 1), *q = out;
    if (!out) return NULL;
    for (const char *p = text; *p; p++) {
        if (p[0] == '\r' && p[1] == '\n') continue;
        if (*p == '\n' && crlf) *q++ = '\r';
        *q++ = *p;
    }
    *q = '\0';
    return out;
}

/* ---- the file ----------------------------------------------------------------------------------------- */

/* Read the file: 0 with *text its text with LF line ends (NULL for a file that does not exist yet) and *crlf
   whether it has any CR LF; -1 with *error the message for a file it cannot open; -2 if out of memory. */
static int read_text(const char *path, char **text, int *crlf, char **error) {
    char *name = ex_strf("%s", path);
    unsigned char *data, *grown;
    size_t len = 0;
    *text = NULL;
    *crlf = 0;
    *error = NULL;
    if (!name) return -2;
    ex_printable(name);
    errno = 0;
    data = ex_read_file(path, &len);
    if (!data && errno == ENOENT) { free(name); return 0; }
    if (!data) *error = ex_strf("cannot read %s", name);
    else if (len > MOST) *error = ex_strf("%s is larger than 1 MiB", name);
    else if (!(grown = (unsigned char *)realloc(data, len + 1))) { free(data); free(name); return -2; }
    else {
        data = grown;
        data[len] = '\0';
        if (!utf8_text(data, len)) *error = ex_strf("%s is not UTF-8 text", name);
        else {
            *crlf = strstr((char *)data, "\r\n") != NULL;
            *text = line_ends((char *)data, 0);
            if (!*text) { free(data); free(name); return -2; }
        }
    }
    free(data);
    free(name);
    if (*text) return 0;
    return *error ? -1 : -2;
}

static int write_file(const char *path, const char *data, size_t len) {
    FILE *f;
    int ok;
#ifdef _WIN32
    int wn = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, NULL, 0);
    wchar_t *wide = wn > 0 ? (wchar_t *)malloc((size_t)wn * sizeof *wide) : NULL;
    f = wide && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, wide, wn) == wn ? _wfopen(wide, L"wb") : NULL;
    free(wide);
#else
    f = fopen(path, "wb");
#endif
    if (!f) return 0;
    ok = fwrite(data, 1, len, f) == len;
    return fclose(f) == 0 && ok;
}

/* Write the page's text (NULL: none came) to the file, with CR LF line ends if the file had them: 1 if saved,
   0 if not, -1 if out of memory; *message what to say. On a save, *saved is the text with LF line ends. */
static int save(const char *path, const char *name, const char *text, int crlf, char **message, char **saved) {
    char *data, *lf;
    size_t len;
    *message = NULL;
    *saved = NULL;
    if (!text) return (*message = ex_strf("Not saved: the page sent no text.")) ? 0 : -1;
    if (!utf8_text((const unsigned char *)text, strlen(text)))  /* \u0000 and lone surrogates come as 0xFF */
        return (*message = ex_strf("Not saved: the text holds a NUL or a lone surrogate.")) ? 0 : -1;
    if (!(lf = line_ends(text, 0))) return -1;
    if (!(data = line_ends(lf, crlf))) { free(lf); return -1; }
    len = strlen(data);
    if (len > MOST) *message = ex_strf("Not saved: %s would be larger than 1 MiB.", name);
    else if (!write_file(path, data, len)) *message = ex_strf("Could not save %s.", name);
    else {
        size_t n = lines_of(lf);
        *message = ex_strf("Saved %s: %lu line%s.", name, (unsigned long)n, plural(n));
        *saved = lf;
        lf = NULL;
    }
    free(data);
    free(lf);
    if (!*message) { free(*saved); *saved = NULL; return -1; }
    return *saved != NULL;
}

/* The fallback: the file with line numbers, tabs as four spaces. 0, or -1 if out of memory. */
static int show(const char *name, const char *text) {
    size_t n = 0, total;
    if (!text) {
        ex_printf("%s: a new file. Editing it needs Termpaper.\r\n", name);
        return 0;
    }
    total = lines_of(text);
    for (const char *p = text; n < total; n++) {
        const char *end = strchr(p, '\n');
        size_t len = end ? (size_t)(end - p) : strlen(p), tabs = 0;
        char *line, *q;
        for (size_t i = 0; i < len; i++) tabs += p[i] == '\t';
        if (!(line = q = (char *)malloc(len + tabs * 3 + 1))) return -1;
        for (size_t i = 0; i < len; i++) {
            if (p[i] == '\t') { memcpy(q, "    ", 4); q += 4; }
            else *q++ = p[i];
        }
        *q = '\0';
        ex_printable(line);
        ex_printf("%4lu  %s\r\n", (unsigned long)(n + 1), line);
        free(line);
        p = end ? end + 1 : p + len;
    }
    ex_printf("%s: %lu line%s. Editing it needs Termpaper.\r\n", name, (unsigned long)total, plural(total));
    return 0;
}

/* ---- the program -------------------------------------------------------------------------------------- */

/* The saves not yet taken, whole (an inbox item holds EX_VALUE bytes, a save up to 1 MiB): the inbox holds a
   "save" item for each, in order. */
typedef struct pending { struct pending *next; char json[]; } pending_t;
static pending_t *first_save, *last_save;

/* For termpaper_on: a copy of the event's data, and its item in the inbox. */
static void on_save(unsigned item, const char *name, const char *data, void *ctx) {
    size_t n = strlen(data);
    pending_t *s;
    (void)item;
    (void)name;
    (void)ctx;
    if (ex_box()->count == EX_ITEMS || !(s = (pending_t *)malloc(sizeof *s + n + 1))) return;  /* as the inbox drops */
    memcpy(s->json, data, n + 1);
    s->next = NULL;
    if (last_save) last_save->next = s;
    else first_save = s;
    last_save = s;
    ex_push("save", "", 0);
}

static pending_t *take_save(void) {
    pending_t *s = first_save;
    if (s && !(first_save = s->next)) last_save = NULL;
    return s;
}

/* The page's text in a save's data: a new string, or NULL if it has none (*oom set if out of memory). */
static char *page_text_whole(const char *json, int *oom) {
    const char *at;
    size_t len;
    char *text;
    if (!termpaper_json_member(json, "text", &at, &len) || len == 0 || *at != '"') return NULL;
    if (!(text = (char *)malloc(len + 1))) { *oom = 1; return NULL; }
    termpaper_json_string(json, "text", text, len + 1);
    return text;
}

/* Send JSON made by ex_strf (NULL: out of memory, -1). */
static int send(termpaper_t *tp, const char *name, char *json) {
    if (!json) return -1;
    termpaper_send(tp, 0, name, json);
    free(json);
    return 0;
}

/* Load the page, save what it sends, until a quit, Ctrl+C or the item's end. 0, or -1 if out of memory. */
static int run(termpaper_t *tp, const char *path, const char *name, char *text, int crlf) {
    static ex_item item;
    int dirty = 0, warned = 0, failed = 0;
    char *qname = ex_json_quote(name);
    if (!qname) return -1;
    while (!failed) {
        if (ex_wait(tp, "key,loaded,dirty,save,quit,closed", -1, &item) < 0) break;  /* Ctrl+C */
        if (!strcmp(item.kind, "closed") || (!strcmp(item.kind, "key") && !strcmp(item.value, "\x03"))) break;
        if (!strcmp(item.kind, "loaded")) {  /* after a rebuild too: the page starts again from what is saved */
            char *qtext = ex_json_quote(text ? text : "");
            dirty = warned = 0;
            failed = !qtext || send(tp, "load", ex_strf("{\"name\":%s,\"text\":%s,\"new\":%s}", qname, qtext,
                                                       text ? "false" : "true")) < 0;
            free(qtext);
        } else if (!strcmp(item.kind, "dirty")) {
            dirty = 1;
            warned = 0;
        } else if (!strcmp(item.kind, "save")) {
            pending_t *s = take_save();
            char *page_text, *message, *saved, *qmessage;
            int oom = 0, ok;
            if (!s) continue;
            page_text = page_text_whole(s->json, &oom);
            free(s);
            ok = oom ? -1 : save(path, name, page_text, crlf, &message, &saved);
            free(page_text);
            if (ok < 0) { failed = 1; break; }
            if (ok) {
                free(text);
                text = saved;
                dirty = warned = 0;
            }
            ex_printf("%s\r\n", message);
            qmessage = ex_json_quote(message);
            free(message);
            failed = !qmessage || send(tp, "saved", ex_strf("{\"ok\":%s,\"message\":%s}", ok ? "true" : "false",
                                                            qmessage)) < 0;
            free(qmessage);
        } else if (!strcmp(item.kind, "quit") || (!strcmp(item.kind, "key") && !strcmp(item.value, "q"))) {
            if (!dirty || warned) break;
            warned = 1;
            ex_write(AGAIN "\r\n");
            termpaper_send(tp, 0, "status", "{\"message\":\"" AGAIN "\"}");
        }
    }
    free(qname);
    free(text);
    while (first_save) free(take_save());
    if (failed) return -1;
    ex_printf("Closed %s%s", name, dirty ? "; its unsaved changes are lost.\r\n" : ".\r\n");
    return 0;
}

int main(int argc, char **argv) {
    static const termpaper_page_options_t modal = { .focus = TERMPAPER_FOCUS_MODAL };
    termpaper_t *tp;
    ex_meta m = { 0, 0, 0.0, 0.0, 0.0 };
    int rows = 20, crlf, code, shown;
    const char *path = NULL;
    char *text, *error, *name, *html;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in edit.py */
    ex_args(&argc, &argv);
    ex_setup_output();
    if (ex_wants_help(argc, argv)) { ex_write(USAGE); return 0; }
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--rows")) {
            if (++i == argc) return ex_fail(PROGRAM, "--rows needs a value");
            if (!(rows = ex_parse_rows(argv[i]))) return ex_fail(PROGRAM, "--rows must be 1 to 1000");
        } else if (argv[i][0] == '-' || path) {
            char *message = ex_strf("unknown argument %s", argv[i]);
            code = ex_fail(PROGRAM, message ? message : "out of memory");
            free(message);
            return code;
        } else {
            path = argv[i];
        }
    }
    if (!path) return ex_fail(PROGRAM, "no file given");
    code = read_text(path, &text, &crlf, &error);
    if (code < 0) {
        code = ex_fail(PROGRAM, error ? error : "out of memory");
        free(error);
        return code;
    }
    if (!(name = ex_strf("%s", ex_basename(path)))) { free(text); return ex_fail(PROGRAM, "out of memory"); }
    ex_printable(name);
    if (ex_interrupted()) { free(text); free(name); return 0; }
    shown = ex_connect(1, &tp, &m);
    if (!shown) {
        code = ex_interrupted() ? 0 : show(name, text) < 0 ? ex_fail(PROGRAM, "out of memory") : 0;
    } else if (!(html = ex_page(PAGE_EDIT, "{}"))) {
        code = ex_fail(PROGRAM, "out of memory");
    } else {
        termpaper_on(tp, 0, "@loaded", ex_on_event, "loaded");
        termpaper_on(tp, 0, "dirty", ex_on_event, "dirty");
        termpaper_on(tp, 0, "save", on_save, NULL);
        termpaper_on(tp, 0, "quit", ex_on_event, "quit");
        termpaper_on(tp, 0, "closed", ex_on_event, "closed");
        termpaper_content_with(tp, 0, html, 0, rows - 1, &modal);
        free(html);
        termpaper_on_input(tp, ex_on_key, NULL);
        code = run(tp, path, name, text, crlf) < 0 ? ex_fail(PROGRAM, "out of memory") : 0;
        text = NULL;  /* run freed it */
    }
    free(text);
    free(name);
    termpaper_close(tp);
    return code;
}
