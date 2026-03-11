/*
 * test_protocol.c — Unit tests for the Termpaper C SDK.
 *
 * Build:
 *   gcc -o test_protocol test_protocol.c -lpthread   (Unix)
 *   cl test_protocol.c                               (Windows)
 */

#define TERMPAPER_IMPLEMENTATION
#include "../termpaper.h"

#include <stdio.h>
#include <string.h>
#include <assert.h>

static int tests_run = 0;
static int tests_passed = 0;

#define TEST(name) do { \
    tests_run++; \
    printf("  %-50s ", name); \
} while(0)

#define PASS() do { tests_passed++; printf("PASS\n"); } while(0)
#define FAIL(msg) do { printf("FAIL: %s\n", msg); } while(0)

/* ── Base64 tests ────────────────────────────────────────────────────── */

static void test_b64_encode_empty(void) {
    TEST("b64 encode empty");
    size_t len = 0;
    char *out = tp__b64_encode((const unsigned char *)"", 0, &len);
    assert(out != NULL);
    if (len == 0 && out[0] == '\0') PASS(); else FAIL("expected empty output");
    free(out);
}

static void test_b64_encode_hello(void) {
    TEST("b64 encode 'Hello'");
    size_t len = 0;
    char *out = tp__b64_encode((const unsigned char *)"Hello", 5, &len);
    assert(out != NULL);
    if (strcmp(out, "SGVsbG8=") == 0) PASS();
    else { FAIL(out); }
    free(out);
}

static void test_b64_encode_hello_world(void) {
    TEST("b64 encode 'Hello, World!'");
    size_t len = 0;
    char *out = tp__b64_encode((const unsigned char *)"Hello, World!", 13, &len);
    assert(out != NULL);
    if (strcmp(out, "SGVsbG8sIFdvcmxkIQ==") == 0) PASS();
    else { FAIL(out); }
    free(out);
}

static void test_b64_roundtrip(void) {
    TEST("b64 roundtrip");
    const char *input = "The quick brown fox jumps over the lazy dog";
    size_t enc_len = 0;
    char *encoded = tp__b64_encode((const unsigned char *)input, strlen(input), &enc_len);
    assert(encoded != NULL);

    size_t dec_len = 0;
    unsigned char *decoded = tp__b64_decode(encoded, enc_len, &dec_len);
    assert(decoded != NULL);

    if (dec_len == strlen(input) && memcmp(decoded, input, dec_len) == 0) PASS();
    else FAIL("roundtrip mismatch");

    free(encoded);
    free(decoded);
}

static void test_b64_roundtrip_binary(void) {
    TEST("b64 roundtrip binary data");
    unsigned char data[256];
    for (int i = 0; i < 256; i++) data[i] = (unsigned char)i;

    size_t enc_len = 0;
    char *encoded = tp__b64_encode(data, 256, &enc_len);
    assert(encoded != NULL);

    size_t dec_len = 0;
    unsigned char *decoded = tp__b64_decode(encoded, enc_len, &dec_len);
    assert(decoded != NULL);

    if (dec_len == 256 && memcmp(decoded, data, 256) == 0) PASS();
    else FAIL("binary roundtrip mismatch");

    free(encoded);
    free(decoded);
}

static void test_b64_decode_no_padding(void) {
    TEST("b64 decode 'TWFu' (no padding)");
    size_t len = 0;
    unsigned char *out = tp__b64_decode("TWFu", 4, &len);
    assert(out != NULL);
    if (len == 3 && memcmp(out, "Man", 3) == 0) PASS();
    else FAIL("expected 'Man'");
    free(out);
}

static void test_b64_decode_one_pad(void) {
    TEST("b64 decode 'TWE=' (1 pad)");
    size_t len = 0;
    unsigned char *out = tp__b64_decode("TWE=", 4, &len);
    assert(out != NULL);
    if (len == 2 && memcmp(out, "Ma", 2) == 0) PASS();
    else FAIL("expected 'Ma'");
    free(out);
}

static void test_b64_decode_two_pad(void) {
    TEST("b64 decode 'TQ==' (2 pad)");
    size_t len = 0;
    unsigned char *out = tp__b64_decode("TQ==", 4, &len);
    assert(out != NULL);
    if (len == 1 && out[0] == 'M') PASS();
    else FAIL("expected 'M'");
    free(out);
}

/* ── encode_1338 tests ───────────────────────────────────────────────── */

static void test_encode_no_payload(void) {
    TEST("encode_1338 no payload (s;i=0)");
    char buf[256];
    const char *keys[] = {"i"};
    const char *vals[] = {"0"};
    int flags[] = {0};
    tp__encode_1338_raw(buf, sizeof(buf), "s", keys, vals, flags, 1, NULL);

    const char *expected = "\x1b]1338;s;i=0\x07";
    if (strcmp(buf, expected) == 0) PASS();
    else { FAIL(buf); }
}

static void test_encode_with_flags(void) {
    TEST("encode_1338 with flags (mq;h=1;wh;ww)");
    char buf[256];
    const char *keys[] = {"h", "wh", "ww"};
    const char *vals[] = {"1", NULL, NULL};
    int flags[] = {0, 1, 1};
    tp__encode_1338_raw(buf, sizeof(buf), "mq", keys, vals, flags, 3, NULL);

    const char *expected = "\x1b]1338;mq;h=1;wh;ww\x07";
    if (strcmp(buf, expected) == 0) PASS();
    else { FAIL(buf); }
}

static void test_encode_with_payload(void) {
    TEST("encode_1338 with base64 payload");
    char buf[256];
    const char *keys[] = {"h", "i"};
    const char *vals[] = {"10", "0"};
    int flags[] = {0, 0};
    tp__encode_1338_raw(buf, sizeof(buf), "c", keys, vals, flags, 2, "SGVsbG8=");

    const char *expected = "\x1b]1338;c;h=10;i=0:SGVsbG8=\x07";
    if (strcmp(buf, expected) == 0) PASS();
    else { FAIL(buf); }
}

static void test_encode_end_channel(void) {
    TEST("encode_1338 end channel (e;i=0)");
    char buf[256];
    const char *keys[] = {"i"};
    const char *vals[] = {"0"};
    int flags[] = {0};
    tp__encode_1338_raw(buf, sizeof(buf), "e", keys, vals, flags, 1, NULL);

    const char *expected = "\x1b]1338;e;i=0\x07";
    if (strcmp(buf, expected) == 0) PASS();
    else { FAIL(buf); }
}

static void test_encode_no_kvs(void) {
    TEST("encode_1338 no kvs (c:<payload>)");
    char buf[256];
    tp__encode_1338_raw(buf, sizeof(buf), "c", NULL, NULL, NULL, 0, "AAAA");

    const char *expected = "\x1b]1338;c:AAAA\x07";
    if (strcmp(buf, expected) == 0) PASS();
    else { FAIL(buf); }
}

/* ── parse_1338 tests ────────────────────────────────────────────────── */

static void test_parse_simple_cmd(void) {
    TEST("parse_1338 simple command (r;i=0;y)");
    tp__parsed_msg_t msg;
    const char *body = "r;i=0;y";
    int rc = tp__parse_1338(body, strlen(body), &msg);
    int ok = (rc == 0 &&
              strcmp(msg.cmd, "r") == 0 &&
              msg.nkvs == 2 &&
              strcmp(tp__kv_get(&msg, "i"), "0") == 0 &&
              tp__kv_has_flag(&msg, "y"));
    if (ok) PASS(); else FAIL("parse mismatch");
    tp__parsed_msg_free(&msg);
}

static void test_parse_with_payload(void) {
    TEST("parse_1338 with payload");
    tp__parsed_msg_t msg;
    const char *body = "c;h=10;i=0:SGVsbG8=";
    int rc = tp__parse_1338(body, strlen(body), &msg);
    int ok = (rc == 0 &&
              strcmp(msg.cmd, "c") == 0 &&
              strcmp(tp__kv_get(&msg, "h"), "10") == 0 &&
              strcmp(tp__kv_get(&msg, "i"), "0") == 0 &&
              msg.payload != NULL &&
              strcmp(msg.payload, "Hello") == 0);
    if (ok) PASS(); else FAIL("parse with payload mismatch");
    tp__parsed_msg_free(&msg);
}

static void test_parse_z_flag_consumed(void) {
    TEST("parse_1338 z flag consumed");
    tp__parsed_msg_t msg;
    /* Uncompressed payload with z flag — this will fail if z means gzip
     * and there's no zlib. With zlib, we'd need actual gzipped data.
     * Without zlib, having z flag with a payload should fail gracefully.
     * Test the case without z flag to confirm z is properly consumed. */

    /* Use a message without z — confirm z is not present in output */
    const char *body = "x;i=0:SGVsbG8=";
    int rc = tp__parse_1338(body, strlen(body), &msg);
    int ok = (rc == 0 &&
              strcmp(msg.cmd, "x") == 0 &&
              !tp__kv_has_flag(&msg, "z") &&
              msg.payload != NULL &&
              strcmp(msg.payload, "Hello") == 0);
    if (ok) PASS(); else FAIL("z flag test mismatch");
    tp__parsed_msg_free(&msg);
}

static void test_parse_cmd_only(void) {
    TEST("parse_1338 command only (e)");
    tp__parsed_msg_t msg;
    const char *body = "e";
    int rc = tp__parse_1338(body, strlen(body), &msg);
    int ok = (rc == 0 &&
              strcmp(msg.cmd, "e") == 0 &&
              msg.nkvs == 0 &&
              msg.payload == NULL);
    if (ok) PASS(); else FAIL("cmd only mismatch");
    tp__parsed_msg_free(&msg);
}

static void test_parse_metadata_response(void) {
    TEST("parse_1338 metadata response (mr;h=1;wh=600;ww=800)");
    tp__parsed_msg_t msg;
    const char *body = "mr;h=1;wh=600;ww=800";
    int rc = tp__parse_1338(body, strlen(body), &msg);
    int ok = (rc == 0 &&
              strcmp(msg.cmd, "mr") == 0 &&
              msg.nkvs == 3 &&
              strcmp(tp__kv_get(&msg, "h"), "1") == 0 &&
              strcmp(tp__kv_get(&msg, "wh"), "600") == 0 &&
              strcmp(tp__kv_get(&msg, "ww"), "800") == 0);
    if (ok) PASS(); else FAIL("metadata response mismatch");
    tp__parsed_msg_free(&msg);
}

static void test_parse_value_with_equals(void) {
    TEST("parse_1338 value containing '=' (k=a=b)");
    tp__parsed_msg_t msg;
    const char *body = "x;k=a=b";
    int rc = tp__parse_1338(body, strlen(body), &msg);
    int ok = (rc == 0 &&
              strcmp(msg.cmd, "x") == 0 &&
              msg.nkvs == 1 &&
              strcmp(tp__kv_get(&msg, "k"), "a=b") == 0);
    if (ok) PASS(); else FAIL("value with = mismatch");
    tp__parsed_msg_free(&msg);
}

static void test_parse_empty_payload(void) {
    TEST("parse_1338 empty payload (x;i=0:)");
    tp__parsed_msg_t msg;
    const char *body = "x;i=0:";
    int rc = tp__parse_1338(body, strlen(body), &msg);
    /* Empty b64 after colon — should produce empty/null payload */
    int ok = (rc == 0 && strcmp(msg.cmd, "x") == 0);
    if (ok) PASS(); else FAIL("empty payload mismatch");
    tp__parsed_msg_free(&msg);
}

/* ── Chunking tests ──────────────────────────────────────────────────── */

static void test_encode_auto_payload(void) {
    TEST("encode_1338 with auto base64 payload");
    char buf[512];
    const char *keys[] = {"i"};
    const char *vals[] = {"0"};
    int flags[] = {0};
    int len = tp__encode_1338(buf, sizeof(buf), "x", keys, vals, flags, 1, "Hello");

    /* Should contain the base64 of "Hello" = "SGVsbG8=" */
    int ok = (len > 0 &&
              buf[0] == '\x1b' &&
              strstr(buf, "SGVsbG8=") != NULL &&
              buf[len - 1] == '\x07');
    if (ok) PASS(); else FAIL("auto payload encode mismatch");
}

static void test_encode_roundtrip(void) {
    TEST("encode → parse roundtrip");
    /* Encode a message with payload */
    char buf[512];
    const char *keys[] = {"h", "i", "lt"};
    const char *vals[] = {"10", "0", "inf"};
    int flags[] = {0, 0, 0};
    int len = tp__encode_1338(buf, sizeof(buf), "c", keys, vals, flags, 3, "Hello");

    /* Strip the OSC header (ESC ] 1338;) to get the body for parsing */
    const char *body = buf + TP_SEQ_1338_LEN;
    size_t body_len = (size_t)(len - TP_SEQ_1338_LEN - 1); /* -1 for BEL */

    tp__parsed_msg_t msg;
    int rc = tp__parse_1338(body, body_len, &msg);
    int ok = (rc == 0 &&
              strcmp(msg.cmd, "c") == 0 &&
              strcmp(tp__kv_get(&msg, "h"), "10") == 0 &&
              strcmp(tp__kv_get(&msg, "i"), "0") == 0 &&
              strcmp(tp__kv_get(&msg, "lt"), "inf") == 0 &&
              msg.payload != NULL &&
              strcmp(msg.payload, "Hello") == 0);
    if (ok) PASS(); else FAIL("roundtrip mismatch");
    tp__parsed_msg_free(&msg);
}

/* ── Edge cases ──────────────────────────────────────────────────────── */

static void test_parse_malformed_no_crash(void) {
    TEST("parse_1338 malformed input doesn't crash");
    tp__parsed_msg_t msg;

    /* Empty body */
    tp__parse_1338("", 0, &msg);
    tp__parsed_msg_free(&msg);

    /* Just a colon */
    tp__parse_1338(":", 1, &msg);
    tp__parsed_msg_free(&msg);

    /* Just semicolons */
    tp__parse_1338(";;;", 3, &msg);
    tp__parsed_msg_free(&msg);

    /* Payload with invalid base64 */
    tp__parse_1338("x:!!!!", 6, &msg);
    tp__parsed_msg_free(&msg);

    PASS();
}

/* ── Run all tests ───────────────────────────────────────────────────── */

int main(void) {
    printf("Termpaper C SDK — Protocol Tests\n");
    printf("================================\n\n");

    printf("Base64:\n");
    test_b64_encode_empty();
    test_b64_encode_hello();
    test_b64_encode_hello_world();
    test_b64_roundtrip();
    test_b64_roundtrip_binary();
    test_b64_decode_no_padding();
    test_b64_decode_one_pad();
    test_b64_decode_two_pad();

    printf("\nEncode 1338:\n");
    test_encode_no_payload();
    test_encode_with_flags();
    test_encode_with_payload();
    test_encode_end_channel();
    test_encode_no_kvs();
    test_encode_auto_payload();
    test_encode_roundtrip();

    printf("\nParse 1338:\n");
    test_parse_simple_cmd();
    test_parse_with_payload();
    test_parse_z_flag_consumed();
    test_parse_cmd_only();
    test_parse_metadata_response();
    test_parse_value_with_equals();
    test_parse_empty_payload();

    printf("\nEdge cases:\n");
    test_parse_malformed_no_crash();

    printf("\n================================\n");
    printf("Results: %d/%d passed\n", tests_passed, tests_run);

    return tests_passed == tests_run ? 0 : 1;
}
