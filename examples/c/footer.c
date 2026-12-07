/* Footer: a 3-row status bar over the program's latest output (RFC 8.2 to 8.4), as examples/footer.py.
 * End-tied (ct = TP_END(2), cb = TP_END(0)), no reserved rows, over the text, removed when the program ends;
 * its numbers change by x messages. Built by build.bat and build.sh */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include <stdio.h>
#include <time.h>

static const char PAGE[] =
    "<style>html, body { margin: 0; height: 100%; }"
    " body { display: flex; align-items: center; gap: 2em; padding: 0 1em; box-sizing: border-box;"
    " background: rgba(20, 30, 60, 0.92); color: #cde; font: 13px system-ui, sans-serif; } b { color: #fff; }</style>"
    "<span>Lines <b id=\"lines\">0</b></span>"
    "<script>termpaper.on('progress', (d) => { document.getElementById('lines').textContent = d.lines; });</script>";

static void pause_ms(int ms) {
    clock_t until = clock() + (clock_t)ms * CLOCKS_PER_SEC / 1000;
    while (clock() < until) {}
}

int main(void) {
    termpaper_t *tp = termpaper_open(1);
    termpaper_page_options_t o = {0};
    termpaper_place_t p = {0};
    char data[32];
    if (!tp) return 1;
    o.lifetime = "r";
    p.no_reserve = 1;
    p.over = 1;
    termpaper_content_placed(tp, 0, PAGE, TP_END(2), TP_END(0), &o, &p);
    for (int n = 1; n <= 60; n++) {
        printf("line %d: building part %d of the thing\n", n, n % 7);
        fflush(stdout);
        snprintf(data, sizeof data, "{\"lines\":%d}", n);
        termpaper_send(tp, 0, "progress", data);
        termpaper_poll(tp);
        pause_ms(50);
    }
    termpaper_close(tp);
    return 0;
}
