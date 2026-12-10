/*
 * resume: a page rebuilt from the program's own state after its scope lapses (examples/README.md). The C twin
 * of examples/resume.py (parity.py).
 *
 * The program counts up on a timer and sends each count to its page (resume.html, line feed content, RFC 8)
 * as an x message (7.2); the page keeps nothing. The client's heartbeat checks that the terminal still holds
 * what was sent (the state hash, 6.5). Stopped by Ctrl+Z long enough, the scope lapses (6.6); after fg the
 * client opens a new scope and sends the page again, and the program, told of the rebuild, sends its count:
 * the page carries on from it. The page is removed when the program ends (l=r, 8.5). q, --count N or the
 * terminal ending the item (closed, 7.3) stops it. Outside Termpaper, or with consent denied, the count
 * prints as text.
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#define PROGRAM "resume"
#define ROWS 3  /* the page's height in rows */

static const char USAGE[] =
    "usage: resume [--interval MS] [--count N]\n"
    "\n"
    "Counts up on a page, once a second (--interval: 10 to 60000 ms), until q or\n"
    "until it reaches N. Press Ctrl+Z, wait, then fg (WSL): the scope lapses while it\n"
    "is stopped, and the page is built again from the program's count.\n";

static termpaper_t *tp;
static int shown, count, rebuilds;

static void push(void) {
    if (shown) {
        char data[64];
        snprintf(data, sizeof data, "{\"count\":%d,\"rebuilds\":%d}", count, rebuilds);
        termpaper_send(tp, 0, "state", data);
    } else {
        ex_printf("\rcount %d", count);
    }
}

/* Count until q, Ctrl+C, the item's end or `stop` (0: none). */
static void count_up(double interval, long stop) {
    static ex_item item;
    int first = 1;
    double tick;
    if (!shown) push();
    tick = ex_now() + interval;
    for (;;) {
        double left = tick - ex_now();
        int got = ex_wait(tp, "key,redraw,loaded,closed", left > 0 ? left : 0, &item);
        if (got < 0) return;  /* Ctrl+C */
        if (got == 0) {       /* the timer */
            count++;
            tick += interval;
            push();
            if (count == stop) return;
        } else if (!strcmp(item.kind, "closed")
                   || (!strcmp(item.kind, "key") && (!strcmp(item.value, "q") || !strcmp(item.value, "\x03")))) {
            return;
        } else if (!strcmp(item.kind, "redraw")) {
            /* The first is on_rebuild's call when it is registered; each later one a rebuild in a new scope. */
            if (!first) {
                rebuilds++;
                ex_printf("\rRebuilt in a new scope at count %d.\r\n", count);
            }
            first = 0;
            push();
        } else if (!strcmp(item.kind, "loaded")) {
            push();
        }
    }
}

int main(int argc, char **argv) {
    ex_meta m = { 0, 0, 0.0, 0.0, 0.0 };
    int interval = 1000;
    long stop = 0;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in resume.py */
    ex_args(&argc, &argv);
    ex_setup_output();
    if (ex_wants_help(argc, argv)) { ex_write(USAGE); return 0; }
    for (int i = 1; i < argc; i += 2) {
        const char *arg = argv[i], *value;
        char *message = NULL;
        int code;
        if (strcmp(arg, "--interval") && strcmp(arg, "--count")) message = ex_strf("unknown argument %s", arg);
        else if (i + 1 == argc) message = ex_strf("%s needs a value", arg);
        if (message) {
            code = ex_fail(PROGRAM, message);
            free(message);
            return code;
        }
        value = argv[i + 1];
        if (!strcmp(arg, "--interval")) {
            if (!ex_digits(value, 5) || atoi(value) < 10 || atoi(value) > 60000)
                return ex_fail(PROGRAM, "--interval must be 10 to 60000 (milliseconds)");
            interval = atoi(value);
        } else {
            if (!ex_digits(value, 9) || atol(value) < 1) return ex_fail(PROGRAM, "--count must be 1 to 999999999");
            stop = atol(value);
        }
    }
    if (ex_interrupted()) return 0;
    shown = ex_connect(1, &tp, &m);
    if (!shown && ex_interrupted()) {  /* Ctrl+C while it waited: nothing more */
        termpaper_close(tp);
        return 0;
    }
    if (shown) {
        char *html = ex_page(PAGE_RESUME, "{}");
        if (!html) {
            termpaper_close(tp);
            return ex_fail(PROGRAM, "out of memory");
        }
        termpaper_on(tp, 0, "@loaded", ex_on_event, "loaded");
        termpaper_on(tp, 0, "closed", ex_on_event, "closed");
        termpaper_content_with(tp, 0, html, 0, ROWS - 1, &(termpaper_page_options_t){ .lifetime = "r", .signal_keys = 1 });
        free(html);
        termpaper_on_rebuild(tp, ex_on_rebuild, NULL);
    }
    termpaper_on_input(tp, ex_on_key, NULL);
    count_up(interval / 1000.0, stop);
    ex_printf("%sStopped at %d.\r\n", shown ? "" : "\r\n", count);
    termpaper_close(tp);
    return 0;
}
