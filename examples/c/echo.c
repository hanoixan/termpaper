/*
 * echo: keys typed into a page go to the program, which sends each one back for the page to show
 * (examples/README.md). The C twin of examples/echo.py (parity.py).
 *
 * The page (echo.html) is line feed content (RFC 8) with first focus (7.4): keys reach it without a click. It
 * claims each key but Ctrl+C and sends it to the program as an x message (7.2); the program answers with
 * another, which the page shows. The page says ready once loaded, and the program answers hello. q quits; so
 * does the terminal ending the item (closed, 7.3). Outside Termpaper, or with consent denied, the keys typed
 * are echoed as text.
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#define PROGRAM "echo"
#define ROWS 4  /* the page's height in rows */

static const char USAGE[] =
    "usage: echo\n"
    "\n"
    "Shows a page that sends each key typed into it to the program, which sends it\n"
    "back for the page to show. q quits. Without Termpaper, keys are echoed as text.\n";

/* Echo keys until q, Ctrl+C or the item's end: the number echoed; -1 if out of memory. */
static int echo(termpaper_t *tp, int shown) {
    static ex_item item;
    char key[EX_MESSAGE_MOST * 4 + 1];
    int count = 0;
    for (;;) {
        if (ex_wait(tp, "key,page-key,ready,closed", -1, &item) < 0) return count;  /* Ctrl+C */
        if (!strcmp(item.kind, "closed")) return count;
        if (!strcmp(item.kind, "ready")) {
            termpaper_send(tp, 0, "hello", "{}");
            continue;
        }
        if (!strcmp(item.kind, "key")) {
            size_t n = strlen(item.value);  /* a key is short: cut, as snprintf would, past the buffer */
            if (n >= sizeof key) n = sizeof key - 1;
            memcpy(key, item.value, n);
            key[n] = '\0';
        }
        else ex_page_text(item.value, "key", key, sizeof key);
        if (!strcmp(key, "q") || !strcmp(key, "\x03")) return count;
        if (!key[0]) continue;
        count++;
        ex_printable(key);
        if (shown) {
            char *quoted = ex_json_quote(key), *data;
            if (!quoted) return -1;
            data = ex_strf("{\"count\":%d,\"key\":%s}", count, quoted);
            free(quoted);
            if (!data) return -1;
            termpaper_send(tp, 0, "echo", data);
            free(data);
        } else {
            ex_printf("key %d: %s\r\n", count, key);
        }
    }
}

int main(int argc, char **argv) {
    termpaper_t *tp;
    ex_meta m = { 0, 0, 0.0, 0.0, 0.0 };
    int shown, count;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in echo.py */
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
    shown = ex_connect(1, &tp, &m);
    if (!shown && ex_interrupted()) {  /* Ctrl+C while it waited: nothing more */
        termpaper_close(tp);
        return 0;
    }
    if (shown) {
        char *html = ex_page(PAGE_ECHO, "{}");
        if (!html) {
            termpaper_close(tp);
            return ex_fail(PROGRAM, "out of memory");
        }
        termpaper_on(tp, 0, "ready", ex_on_event, "ready");
        termpaper_on(tp, 0, "key", ex_on_event, "page-key");
        termpaper_on(tp, 0, "closed", ex_on_event, "closed");
        termpaper_content_with(tp, 0, html, 0, ROWS - 1, &EX_SIGNAL_KEYS);
        free(html);
    } else {
        ex_write("Type keys to echo them; q quits.\r\n");
    }
    termpaper_on_input(tp, ex_on_key, NULL);
    count = echo(tp, shown);
    if (count < 0) {
        termpaper_close(tp);
        return ex_fail(PROGRAM, "out of memory");
    }
    ex_printf("%d %s echoed.\r\n", count, count == 1 ? "key" : "keys");
    termpaper_close(tp);
    return 0;
}
