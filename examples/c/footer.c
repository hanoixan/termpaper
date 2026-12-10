/*
 * footer: a 3-row status bar over the program's latest output (RFC 8.2 to 8.4). The C twin of examples/footer.py.
 *
 * The bar is end-tied (ct = TP_END(2), cb = TP_END(0)): it covers the last three rows the program has printed and
 * moves down as it prints. It reserves no rows (no_reserve), lies over the text (over) and is removed when the
 * program ends (l=r). Its numbers change by x messages, never by a new content item.
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"

static const char PAGE[] =
    "<style>\n"
    "  html, body { margin: 0; height: 100%; }\n"
    "  body { display: flex; align-items: center; gap: 2em; padding: 0 1em; box-sizing: border-box;\n"
    "         background: rgba(20, 30, 60, 0.92); color: #cde; font: 13px system-ui, sans-serif; }\n"
    "  b { color: #fff; }\n"
    "</style>\n"
    "<span>Lines <b id=\"lines\">0</b></span><span>Elapsed <b id=\"time\">0.0 s</b></span>\n"
    "<script>\n"
    "  termpaper.on('progress', (d) => {\n"
    "    document.getElementById('lines').textContent = d.lines;\n"
    "    document.getElementById('time').textContent = d.elapsed.toFixed(1) + ' s';\n"
    "  });\n"
    "</script>\n";

int main(void) {
    termpaper_t *tp;
    termpaper_page_options_t o = { .lifetime = "r" };
    termpaper_place_t p = { .no_reserve = 1, .over = 1 };
    double start;
    if (!(tp = termpaper_open(1))) return 1;
    termpaper_content_placed(tp, 0, PAGE, TP_END(2), TP_END(0), &o, &p);
    start = ex_now();
    for (int n = 1; n <= 60; n++) {
        char data[64];
        ex_printf("line %d: building part %d of the thing\n", n, n % 7);
        snprintf(data, sizeof data, "{\"lines\":%d,\"elapsed\":%.3f}", n, ex_now() - start);
        termpaper_send(tp, 0, "progress", data);
        termpaper_poll(tp);  /* the heartbeat, and replies */
        ex_sleep_ms(50);
    }
    termpaper_close(tp);
    return 0;
}
