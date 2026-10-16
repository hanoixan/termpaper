/* A button whose clicks are printed by the program. */
#define TERMPAPER_IMPLEMENTATION
#include "../termpaper.h"
#include <stdio.h>

static void on_click(unsigned item, const char *name, const char *data, void *ctx) {
    (void)item; (void)name; (void)ctx;
    printf("clicked: %s\r\n", data);
    fflush(stdout);
}

static const char *HTML =
    "<button onclick=\"termpaper.send('click', {at: Date.now()})\" "
    "style=\"font: 20px system-ui; margin: 8px\">Click me</button>";

int main(void) {
    termpaper_t *tp = termpaper_open(1);
    if (!termpaper_available(tp)) {
        printf("Not running in Termpaper, so there is nothing to show.\n");
        termpaper_close(tp);
        return 0;
    }
    termpaper_on(tp, 0, "click", on_click, NULL);
    termpaper_content(tp, 0, HTML, 4, "con");
    termpaper_run(tp);   /* Ctrl+C to quit */
    termpaper_close(tp);
    return 0;
}
