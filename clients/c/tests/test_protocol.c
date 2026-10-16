#define TERMPAPER_IMPLEMENTATION
#include "../termpaper.h"
#include "vectors.inc"

#include <stdio.h>
#include <string.h>

static int failures = 0;
#define CHECK(cond, ...) do { if (!(cond)) { failures++; printf("FAIL line %d: ", __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)
#define COUNT(a) (sizeof(a) / sizeof((a)[0]))

static void hex64(unsigned long long h, char out[17]) { snprintf(out, 17, "%016llx", h); }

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

    printf("%s\n", failures ? "FAILED" : "all passed");
    return failures != 0;
}
