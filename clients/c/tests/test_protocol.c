#define TERMPAPER_IMPLEMENTATION
#include "../termpaper.h"
#include "vectors.inc"

#include <stdio.h>
#include <string.h>

static int failures = 0;
#define CHECK(cond, ...) do { if (!(cond)) { failures++; printf("FAIL line %d: ", __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)
#define COUNT(a) (sizeof(a) / sizeof((a)[0]))

static void hex64(unsigned long long h, char out[17]) { snprintf(out, 17, "%016llx", h); }

static void run_client(termpaper_t *tp, int i) {
    const char *call = CLIENTS[i].call;
    if (!strcmp(call, "canvas")) termpaper_canvas(tp, CLIENTS[i].v, CLIENTS[i].html, CLIENTS[i].w, CLIENTS[i].h);
    else if (!strcmp(call, "texture")) termpaper_texture(tp, CLIENTS[i].t, CLIENTS[i].v, CLIENTS[i].keys);
    else if (!strcmp(call, "pen") || !strcmp(call, "glyphs")) termpaper_pen(tp, CLIENTS[i].t, CLIENTS[i].keys);
    else if (!strcmp(call, "pen_end")) termpaper_pen_end(tp);
    else if (!strcmp(call, "draw_rect")) termpaper_draw_rect(tp, CLIENTS[i].t, CLIENTS[i].keys);
    else if (!strcmp(call, "release_canvas")) termpaper_release_canvas(tp, CLIENTS[i].v, CLIENTS[i].n);
    else if (!strcmp(call, "release_texture")) termpaper_release_texture(tp, CLIENTS[i].t, CLIENTS[i].n);
}

/* The bodies of the 1338 messages in `text`, one per line. */
static void bodies(const char *text, char *out, size_t cap) {
    size_t o = 0;
    out[0] = '\0';
    while ((text = strstr(text, "\x1b]1338;")) != NULL) {
        const char *end = strchr(text, '\a');
        size_t len;
        if (!end) break;
        text += 7;
        len = (size_t)(end - text);
        o += snprintf(out + o, o < cap ? cap - o : 0, "%s%.*s", o ? "\n" : "", (int)len, text);
        text = end + 1;
    }
}

static int canvas_event_count = 0;
static void on_canvas_event(unsigned item, const char *name, const char *data, void *ctx) {
    (void)ctx;
    if (item == 2 && !strcmp(name, "click") && !strcmp(data, "5")) canvas_event_count++;
}

int main(void) {
    char text[512], out[512];

    for (size_t i = 0; i < COUNT(FNV_SINGLE); i++) {
        hex64(termpaper_fnv(TERMPAPER_FNV_BASIS, FNV_SINGLE[i].text, strlen(FNV_SINGLE[i].text)), text);
        CHECK(strcmp(text, FNV_SINGLE[i].hash) == 0, "fnv(\"%s\") = %s, want %s", FNV_SINGLE[i].text, text, FNV_SINGLE[i].hash);
    }

    for (size_t i = 0; i < COUNT(FNV_CHAINS); i++) {
        uint64_t h = TERMPAPER_FNV_BASIS;
        for (int m = 0; m < FNV_CHAINS[i].n; m++) {
            h = termpaper_fnv(h, FNV_CHAINS[i].messages[m], strlen(FNV_CHAINS[i].messages[m]));
            hex64(h, text);
            CHECK(strcmp(text, FNV_CHAINS[i].hashes[m]) == 0, "chain %lu step %d = %s", (unsigned long)i, m, text);
        }
    }

    for (size_t i = 0; i < COUNT(KEYS); i++) {
        char key[7];
        termpaper_make_key(KEYS[i].pid, KEYS[i].bits, (uint32_t)KEYS[i].random, key);
        CHECK(strcmp(key, KEYS[i].key) == 0, "key(%lu, %d) = %s, want %s", KEYS[i].pid, KEYS[i].bits, key, KEYS[i].key);
    }

    for (size_t i = 0; i < COUNT(BASE62); i++) {
        termpaper_base62(BASE62[i].n, BASE62[i].width, out);
        CHECK(strcmp(out, BASE62[i].text) == 0, "base62(%llu) = %s, want %s", BASE62[i].n, out, BASE62[i].text);
    }

    for (size_t i = 0; i < COUNT(PARSE); i++) {
        const char *cmd, *payload;
        termpaper_kv_t kv[24];
        snprintf(text, sizeof text, "%s", PARSE[i].body);
        int n = termpaper_parse(text, &cmd, kv, 24, &payload);
        CHECK(n >= 0, "parse(\"%s\") failed", PARSE[i].body);
        if (n < 0) continue;
        out[0] = '\0';
        for (int k = 0; k < n; k++) {
            if (k) strcat(out, ";");
            strcat(out, kv[k].key);
            if (kv[k].value) { strcat(out, "="); strcat(out, kv[k].value); }
        }
        CHECK(strcmp(cmd, PARSE[i].cmd) == 0, "cmd %s", cmd);
        CHECK(strcmp(out, PARSE[i].keys) == 0, "keys \"%s\", want \"%s\"", out, PARSE[i].keys);
        CHECK((payload == NULL) == (PARSE[i].payload == NULL) && (!payload || strcmp(payload, PARSE[i].payload) == 0),
              "payload of \"%s\"", PARSE[i].body);
    }

    for (size_t i = 0; i < COUNT(MALFORMED); i++) {
        const char *cmd, *payload;
        termpaper_kv_t kv[24];
        snprintf(text, sizeof text, "%s", MALFORMED[i]);
        CHECK(termpaper_parse(text, &cmd, kv, 24, &payload) < 0, "accepted malformed \"%s\"", MALFORMED[i]);
    }

    for (size_t i = 0; i < COUNT(ENCODE); i++) {
        int n = termpaper_encode(out, sizeof out, ENCODE[i].cmd, ENCODE[i].keys, ENCODE[i].payload);
        CHECK(n > 0 && strcmp(out, ENCODE[i].wire) == 0, "encode %s", ENCODE[i].cmd);
    }

        {
        termpaper_t *tp = termpaper_open(0);
        char want[1024], got[1024], raw[4096];
        for (int i = 0; i < (int)COUNT(CLIENTS); i++) {
            FILE *f = fopen("out/capture.txt", "w+b");  /* tmpfile() writes to the drive root on Windows */
            size_t n;
            const char *p = CLIENTS[i].bodies;
            size_t o = 0;
            if (!f) { CHECK(0, "cannot open out/capture.txt"); break; }
            termpaper_set_output(tp, f);
            run_client(tp, i);
            fflush(f);
            rewind(f);
            n = fread(raw, 1, sizeof raw - 1, f);
            raw[n] = '\0';
            fclose(f);
            bodies(raw, got, sizeof got);
            /* the vectors use k=1; an output-only scope's k is its key */
            while (*p) {
                const char *k = strstr(p, ";k=1");
                if (k && (k[4] == ';' || k[4] == ':' || k[4] == '\n' || k[4] == '\0')) {
                    o += snprintf(want + o, sizeof want - o, "%.*s;k=%s", (int)(k - p), p, tp->k);
                    p = k + 4;
                } else {
                    o += snprintf(want + o, sizeof want - o, "%s", p);
                    break;
                }
            }
            CHECK(strcmp(got, want) == 0, "%s: got \"%s\", want \"%s\"", CLIENTS[i].call, got, want);
        }
        termpaper_set_output(tp, stdout);

        termpaper_on_canvas(tp, 2, "click", on_canvas_event, NULL);
        termpaper_on(tp, 2, "click", on_canvas_event, NULL);
        {
            char body[128];
            snprintf(body, sizeof body, "x;k=%s;v=2:eyJuYW1lIjoiY2xpY2siLCJkYXRhIjo1fQ==", tp->k);
            tp__handle(tp, body);
        }
        CHECK(canvas_event_count == 1, "canvas events delivered %d times", canvas_event_count);
        termpaper_close(tp);
    }

printf("%s\n", failures ? "FAILED" : "all passed");
    return failures != 0;
}
