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
   the keyboard stays the terminal's; and it keeps Enter and space, which press the button too, with no
   click first. Every other key (Ctrl+C among them, which ends the program) goes to the program as typed. */
static const char *HTML =
    "<button onclick=\"termpaper.send('click', {at: Date.now()})\" "
    "style=\"font: 20px system-ui; margin: 8px\">Click me, or press Enter</button>"
    "<script>"
    "termpaper.onPointer(function (p) {"
    " var el = document.elementFromPoint(p.x, p.y); return !!(el && el.closest('button')); });"
    "termpaper.onKey(function (k) {"
    " if (k.ctrl || k.alt || k.meta || (k.key !== 'Enter' && k.key !== ' ')) return false;"
    " termpaper.send('click', {at: Date.now(), key: k.key}); return true; });"
    "</script>";

int main(void) {
    termpaper_t *tp = termpaper_open(1);
    if (!termpaper_available(tp)) {
        printf("Not running in Termpaper, so there is nothing to show.\n");
        termpaper_close(tp);
        return 0;
    }
    termpaper_on(tp, 0, "click", on_click, NULL);
    {
        /* The pointer and keys: the page is never offered the wheel. It is offered Ctrl+C too (.signal_keys):
           this program only waits in termpaper_run, which reads keys, so the one the page leaves still ends
           it at once. Unnamed options keep their defaults. */
        termpaper_page_options_t o = { .lifetime = "r", .accepts = TERMPAPER_INPUT_KEY | TERMPAPER_INPUT_MOVE | TERMPAPER_INPUT_BUTTON,
                                       .signal_keys = 1 };
        termpaper_content_with(tp, 0, HTML, 0, 3, &o);
    }
    termpaper_run(tp);   /* Ctrl+C to quit */
    termpaper_close(tp);
    return 0;
}
