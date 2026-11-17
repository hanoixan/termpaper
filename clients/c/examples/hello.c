/* A button whose clicks are printed by the program. */
#define TERMPAPER_IMPLEMENTATION
#include "../termpaper.h"
#include <stdio.h>

static void on_click(unsigned item, const char *name, const char *data, void *ctx) {
    (void)item; (void)name; (void)ctx;
    printf("clicked: %s\r\n", data);
    fflush(stdout);
}

/* First focus (RFC 7.4): the page claims presses over its button, so the first click is the button's and
   the keyboard stays the terminal's (Ctrl+C still ends the program). */
static const char *HTML =
    "<button onclick=\"termpaper.send('click', {at: Date.now()})\" "
    "style=\"font: 20px system-ui; margin: 8px\">Click me</button>"
    "<script>termpaper.onPointer(function (p) {"
    " var el = document.elementFromPoint(p.x, p.y); return !!(el && el.closest('button')); });</script>";

int main(void) {
    termpaper_t *tp = termpaper_open(1);
    if (!termpaper_available(tp)) {
        printf("Not running in Termpaper, so there is nothing to show.\n");
        termpaper_close(tp);
        return 0;
    }
    termpaper_on(tp, 0, "click", on_click, NULL);
    {
        /* Only the pointer: the page is never offered keys or the wheel. */
        termpaper_page_options_t o = { "r", TERMPAPER_FOCUS_FIRST, TERMPAPER_INPUT_MOVE | TERMPAPER_INPUT_BUTTON, NULL, NULL };
        termpaper_content_with(tp, 0, HTML, 4, &o);
    }
    termpaper_run(tp);   /* Ctrl+C to quit */
    termpaper_close(tp);
    return 0;
}
