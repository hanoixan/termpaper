/*
 * cube: a cube drawn with WebGL, turning in the terminal (examples/README.md). The C twin of examples/cube.py
 * (parity.py).
 *
 * The page (cube.html) is line feed content (RFC 8) that draws itself: the program sends it once, with the
 * turning speed in its CONFIG (0 holds the cube still), and sends nothing more. It turns until q, Ctrl+C or the
 * terminal ending the item (closed, 7.3); then the item freezes as a still of its last frame (8.5). Outside
 * Termpaper, or with consent denied, the program prints a cube in text.
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#define PROGRAM "cube"

static const char USAGE[] =
    "usage: cube [--rows N] [--speed PERCENT]\n"
    "\n"
    "Shows a cube turning, N rows tall (10 by default, 1 to 1000), at PERCENT of\n"
    "its speed (100 by default, 0 to 1000; 0 holds it still), until q.\n";

static const char TEXT[] =
    "    +--------+\r\n"
    "   /        /|\r\n"
    "  /        / |\r\n"
    " +--------+  |\r\n"
    " |        |  +\r\n"
    " |        | /\r\n"
    " |        |/\r\n"
    " +--------+\r\n"
    "This terminal cannot show the turning cube.\r\n";

int main(int argc, char **argv) {
    static ex_item item;
    termpaper_t *tp;
    ex_meta m = { 0, 0, 0.0, 0.0, 0.0 };
    int rows = 10, speed = 100;
    char config[32], *html;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in cube.py */
    ex_args(&argc, &argv);
    ex_setup_output();
    if (ex_wants_help(argc, argv)) { ex_write(USAGE); return 0; }
    for (int i = 1; i < argc; i += 2) {
        const char *arg = argv[i], *value;
        char *message = NULL;
        int code;
        if (strcmp(arg, "--rows") && strcmp(arg, "--speed")) message = ex_strf("unknown argument %s", arg);
        else if (i + 1 == argc) message = ex_strf("%s needs a value", arg);
        if (message) {
            code = ex_fail(PROGRAM, message);
            free(message);
            return code;
        }
        value = argv[i + 1];
        if (!strcmp(arg, "--rows")) {
            if (!(rows = ex_parse_rows(value))) return ex_fail(PROGRAM, "--rows must be 1 to 1000");
        } else {
            if (!ex_digits(value, 4) || atoi(value) > 1000) return ex_fail(PROGRAM, "--speed must be 0 to 1000 (percent)");
            speed = atoi(value);
        }
    }
    if (ex_interrupted()) return 0;
    if (!ex_connect(1, &tp, &m)) {
        if (!ex_interrupted()) ex_write(TEXT);  /* Ctrl+C while it waited: nothing more */
        termpaper_close(tp);
        return 0;
    }
    snprintf(config, sizeof config, "{\"speed\":%d}", speed);
    if (!(html = ex_page(PAGE_CUBE, config))) {
        termpaper_close(tp);
        return ex_fail(PROGRAM, "out of memory");
    }
    termpaper_on(tp, 0, "closed", ex_on_event, "closed");
    termpaper_content_with(tp, 0, html, 0, rows - 1, &EX_SIGNAL_KEYS);
    free(html);
    termpaper_on_input(tp, ex_on_key, NULL);
    for (;;) {
        if (ex_wait(tp, "key,closed", -1, &item) <= 0) break;  /* Ctrl+C */
        if (!strcmp(item.kind, "closed") || !strcmp(item.value, "q") || !strcmp(item.value, "\x03")) break;
    }
    termpaper_close(tp);
    return 0;
}
