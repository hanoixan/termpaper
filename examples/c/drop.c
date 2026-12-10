/*
 * drop: files dropped on a page reach the program, which prints what each is and sends a picture or a video
 * back for the page to show (examples/README.md). The C twin of examples/drop.py (parity.py).
 *
 * The page (drop.html) is line feed content (RFC 8). A file dropped on it comes to the program as the
 * terminal's event @drop (7.2.1), {name, size, type, data} with the contents in Base64, raised by the page
 * runtime (7.5); a file over 7.5 MiB is not sent, and the page says so. The program prints a line per file and
 * answers with an x message (7.2): show, with the file, for a picture or a video, and info for any other. q
 * quits; so does the terminal ending the item (closed, 7.3). Outside Termpaper, or with consent denied, there
 * is nothing to drop on, and it says so.
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#define PROGRAM "drop"
#define ROWS 12    /* the page's height in rows */
#define MOST 1e15  /* the largest size printed as it is; others print as 0 */

static const char USAGE[] =
    "usage: drop\n"
    "\n"
    "Shows a page to drop files on: each file's name, size and type print here, and a\n"
    "picture or a video shows on the page. q quits.\n";

/* The drops not yet taken, whole (an inbox item holds EX_VALUE bytes, a file up to 7.5 MiB): the inbox
   holds a "drop" item for each, in order. */
typedef struct dropped { struct dropped *next; char json[]; } dropped_t;
static dropped_t *first_drop, *last_drop;

/* For termpaper_on: a copy of the event's data, and its item in the inbox. */
static void on_drop(unsigned item, const char *name, const char *data, void *ctx) {
    size_t n = strlen(data);
    dropped_t *d;
    (void)item;
    (void)name;
    (void)ctx;
    if (ex_box()->count == EX_ITEMS || !(d = (dropped_t *)malloc(sizeof *d + n + 1))) return;  /* as the inbox drops */
    memcpy(d->json, data, n + 1);
    d->next = NULL;
    if (last_drop) last_drop->next = d;
    else first_drop = d;
    last_drop = d;
    ex_push("drop", "", 0);
}

static dropped_t *take_drop(void) {
    dropped_t *d = first_drop;
    if (d && !(first_drop = d->next)) last_drop = NULL;
    return d;
}

static int starts(const char *text, const char *prefix) { return !strncmp(text, prefix, strlen(prefix)); }

/* One dropped file: its line, and the page told what to show. 0, or -1 if out of memory. */
static int received(termpaper_t *tp, const char *data) {
    char name[EX_MESSAGE_MOST * 4 + 1], mime[EX_MESSAGE_MOST * 4 + 1];
    char *qname, *qmime, *contents = NULL, *message = NULL;
    const char *at;
    size_t len;
    double number = termpaper_json_number(data, "size", 0.0);
    long long size = number >= 0 && number <= MOST ? (long long)number : 0;
    ex_page_text(data, "name", name, sizeof name);
    ex_page_text(data, "type", mime, sizeof mime);
    ex_printf("%s  %lld bytes  %s\r\n", name, size, mime[0] ? mime : "unknown type");
    if (termpaper_json_member(data, "data", &at, &len) && len > 0 && *at == '"') {
        if (!(contents = (char *)malloc(len + 1))) return -1;
        termpaper_json_string(data, "data", contents, len + 1);
    }
    qname = ex_json_quote(name);
    qmime = ex_json_quote(mime);
    if (qname && qmime) {
        if ((starts(mime, "image/") || starts(mime, "video/")) && contents) {
            char *qdata = ex_json_quote(contents);
            if (qdata) message = ex_strf("{\"name\":%s,\"type\":%s,\"data\":%s}", qname, qmime, qdata);
            free(qdata);
            if (message) termpaper_send(tp, 0, "show", message);
        } else {
            message = ex_strf("{\"name\":%s,\"size\":%lld,\"type\":%s}", qname, size, qmime);
            if (message) termpaper_send(tp, 0, "info", message);
        }
    }
    free(qname);
    free(qmime);
    free(contents);
    if (!message) return -1;
    free(message);
    return 0;
}

int main(int argc, char **argv) {
    static ex_item item;
    termpaper_t *tp;
    ex_meta m = { 0, 0, 0.0, 0.0, 0.0 };
    int count = 0;
    char *html;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in drop.py */
    ex_args(&argc, &argv);
    ex_setup_output();
    if (ex_wants_help(argc, argv)) { ex_write(USAGE); return 0; }
    if (argc > 1) {
        char *message = ex_strf("unknown argument %s", argv[1]);
        int code = ex_fail(PROGRAM, message ? message : "out of memory");
        free(message);
        return code;
    }
    if (ex_interrupted()) return 0;
    if (!ex_connect(1, &tp, &m)) {
        if (!ex_interrupted()) ex_write("This terminal cannot take dropped files.\r\n");
        termpaper_close(tp);
        return 0;
    }
    if (!(html = ex_page(PAGE_DROP, "{}"))) {
        termpaper_close(tp);
        return ex_fail(PROGRAM, "out of memory");
    }
    termpaper_on(tp, 0, "@drop", on_drop, NULL);
    termpaper_on(tp, 0, "closed", ex_on_event, "closed");
    termpaper_content_with(tp, 0, html, 0, ROWS - 1, &EX_SIGNAL_KEYS);
    free(html);
    termpaper_on_input(tp, ex_on_key, NULL);
    while (ex_wait(tp, "key,drop,closed", -1, &item) > 0) {
        if (!strcmp(item.kind, "closed")) break;
        if (!strcmp(item.kind, "key") && (!strcmp(item.value, "q") || !strcmp(item.value, "\x03"))) break;
        if (!strcmp(item.kind, "drop")) {
            dropped_t *d = take_drop();
            int failed;
            if (!d) continue;
            count++;
            failed = received(tp, d->json);
            free(d);
            if (failed) {
                termpaper_close(tp);
                return ex_fail(PROGRAM, "out of memory");
            }
        }
    }
    ex_printf("%d %s received.\r\n", count, count == 1 ? "file" : "files");
    termpaper_close(tp);
    while (first_drop) free(take_drop());
    return 0;
}
