/*
 * hello.c — Minimal Termpaper C SDK example.
 *
 * Build:
 *   gcc -o hello hello.c -lpthread   (Unix)
 *   cl hello.c                       (Windows)
 *
 * Note: This will timeout on the channel handshake unless running inside
 * a Termpaper-aware terminal. It demonstrates that the SDK compiles and
 * the API surface works.
 */

#define TERMPAPER_IMPLEMENTATION
#include "../termpaper.h"

#include <stdio.h>

static void on_click(const char *name, const char *json, void *ctx) {
    (void)ctx;
    printf("Received event '%s': %s\n", name, json);
}

int main(void) {
    termpaper_t *tp = termpaper_create();
    if (!tp) {
        fprintf(stderr, "Failed to create termpaper instance\n");
        return 1;
    }

    const char *html =
        "<html><body style='background:#1e1e2e;color:#cdd6f4;display:flex;"
        "align-items:center;justify-content:center;height:100%'>"
        "<h1>Hello from C!</h1></body></html>";

    int rc = termpaper_set_content(tp, html, 10, "inf");
    if (rc != 0) {
        fprintf(stderr, "set_content failed (no termpaper terminal?)\n");
        termpaper_destroy(tp);
        return 1;
    }

    termpaper_on(tp, "click", on_click, NULL);

    /* Block until Ctrl+C */
    termpaper_run(tp);

    termpaper_destroy(tp);
    return 0;
}
