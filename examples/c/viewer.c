/*
 * viewer: a picture in the terminal, three ways (examples/README.md). The C twin of examples/viewer.py: for
 * the same input the two send the same bytes (parity.py).
 *
 *   text    line feed content (RFC 8): an <img> of the file as a data: URL, in an output-only scope
 *   canvas  a blob (RFC 9.9) drawn by a canvas page (9.2), shown with one texture (9.3) and one dr (9.5)
 *   mask    the same canvas drawn by a d run (9.4) only on blue cells (9.7.1), under a border and caption
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#define PROGRAM "viewer"
#define WAIT_S 10.0      /* longest the page may take to decode or to draw the picture */
#define TEXT_ROWS 12     /* text mode, for a picture whose header gives no size */
#define MOST_ROWS 1000   /* the most rows a picture takes unasked (as --rows allows): a tall one is narrower then */
#define BIGGEST 100000UL

static const char USAGE[] =
    "usage: viewer [--mode text|canvas|mask] [--rows N] <image>\n"
    "\n"
    "Shows a picture in the terminal, three ways (default canvas):\n"
    "  text    line feed content: an <img> in the rows it takes (RFC 8)\n"
    "  canvas  a blob, drawn by a canvas page and shown with one dr (RFC 9.2-9.5, 9.9)\n"
    "  mask    the same canvas drawn only on blue cells, under a border and caption (RFC 9.4, 9.7.1)\n";

static const char TEXT_STYLE[] =
    "<style>html,body{margin:0;height:100%;overflow:hidden}"
    "img{display:block;width:100%;height:100%;object-fit:contain;object-position:left top}</style>";

static const char *const TYPES[][2] = {
    { "png", "image/png" }, { "jpg", "image/jpeg" }, { "jpeg", "image/jpeg" }, { "gif", "image/gif" },
    { "webp", "image/webp" }, { "svg", "image/svg+xml" }, { "avif", "image/avif" }, { "bmp", "image/bmp" },
};

static unsigned long be(const unsigned char *p, int n) {
    unsigned long v = 0;
    for (int i = 0; i < n; i++) v = v << 8 | p[i];
    return v;
}

/* The pixel size from the file's header, for PNG, GIF and JPEG: 1, or 0 for others (as sniff in viewer.py). */
static int sniff(const unsigned char *d, size_t n, int *w, int *h) {
    unsigned long width = 0, height = 0;
    if (n >= 24 && memcmp(d, "\x89PNG\r\n\x1a\n", 8) == 0) {
        width = be(d + 16, 4);
        height = be(d + 20, 4);
    } else if (n >= 10 && (memcmp(d, "GIF87a", 6) == 0 || memcmp(d, "GIF89a", 6) == 0)) {
        width = d[6] | (unsigned long)d[7] << 8;
        height = d[8] | (unsigned long)d[9] << 8;
    } else if (n >= 2 && d[0] == 0xFF && d[1] == 0xD8) {
        size_t i = 2;
        while (i + 9 < n && d[i] == 0xFF) {
            unsigned marker = d[i + 1];
            if (marker == 0xD8 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
                i += 2;
            } else if (marker >= 0xC0 && marker <= 0xCF && marker != 0xC4 && marker != 0xC8 && marker != 0xCC) {
                width = be(d + i + 7, 2);
                height = be(d + i + 5, 2);
                break;
            } else {
                i += 2 + be(d + i + 2, 2);
            }
        }
    }
    if (width < 1 || width > BIGGEST || height < 1 || height > BIGGEST) return 0;
    *w = (int)width;
    *h = (int)height;
    return 1;
}

static char *base64(const unsigned char *data, size_t len) {
    static const char digits[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    char *out = (char *)malloc((len + 2) / 3 * 4 + 1), *o = out;
    size_t i = 0;
    if (!out) return NULL;
    for (; i + 2 < len; i += 3) {
        unsigned long v = (unsigned long)data[i] << 16 | (unsigned long)data[i + 1] << 8 | data[i + 2];
        *o++ = digits[v >> 18 & 63]; *o++ = digits[v >> 12 & 63]; *o++ = digits[v >> 6 & 63]; *o++ = digits[v & 63];
    }
    if (len - i == 1) {
        unsigned long v = (unsigned long)data[i] << 16;
        *o++ = digits[v >> 18 & 63]; *o++ = digits[v >> 12 & 63]; *o++ = '='; *o++ = '=';
    } else if (len - i == 2) {
        unsigned long v = (unsigned long)data[i] << 16 | (unsigned long)data[i + 1] << 8;
        *o++ = digits[v >> 18 & 63]; *o++ = digits[v >> 12 & 63]; *o++ = digits[v >> 6 & 63]; *o++ = '=';
    }
    *o = '\0';
    return out;
}

/* The line after the picture. */
static void info(const char *name, int known, int w, int h, const char *mode) {
    if (known) ex_printf("%s  %dx%d  %s\r\n", name, w, h, mode);
    else ex_printf("%s  size unknown  %s\r\n", name, mode);
}

/* The text printed over the picture in mask mode: a border round it and a caption box at its bottom left; the
   character at (r, c) as UTF-8, or NULL where the picture shows (a blue cell). As frame_at in viewer.py; the
   label is ASCII, so its characters are its bytes. */
static const char *frame_at(int r, int c, int rows, int cols, const char *label) {
    static char one[2];
    if (rows >= 2 && cols >= 2) {
        int top = r == 0, bottom = r == rows - 1, left = c == 0, right = c == cols - 1;
        if ((top || bottom) && (left || right)) return bottom ? (right ? "┘" : "└") : (right ? "┐" : "┌");
        if (top || bottom) return "─";
        if (left || right) return "│";
    }
    if (rows >= 6 && cols >= 12) {
        int len = (int)strlen(label), r0 = rows - 4, c0 = 2, width;
        if (len > cols - 8) len = cols - 8;
        width = len + 4;
        if (r >= r0 && r < r0 + 3 && c >= c0 && c < c0 + width) {
            int i = c - c0;
            if (r == r0 + 1) {
                if (i == 0 || i == width - 1) return "│";
                if (i == 1 || i == width - 2) return " ";
                one[0] = label[i - 2];
                one[1] = '\0';
                return one;
            }
            if (i == 0) return r == r0 ? "┌" : "└";
            if (i == width - 1) return r == r0 ? "┐" : "┘";
            return "─";
        }
    }
    return NULL;
}

/* One d run over the picture's cells: blue spaces bind to the texture (m=4); the border and caption, on the
   default background, stay text, sharing the picture's area (RFC 9.4, 9.7.1). */
static void draw_mask(termpaper_t *tp, int rows, int cols, const char *label) {
    termpaper_pen(tp, 1, NULL);
    for (int r = 0; r < rows; r++) {
        int blue = 0;
        for (int c = 0; c < cols; c++) {
            const char *ch = frame_at(r, c, rows, cols, label);
            if ((ch == NULL) != blue) {
                blue = ch == NULL;
                fputs(blue ? "\x1b[44m" : "\x1b[49m", stdout);
            }
            fputs(ch ? ch : " ", stdout);
        }
        fputs(blue ? "\x1b[49m\r\n" : "\r\n", stdout);
    }
    termpaper_pen_end(tp);
    fflush(stdout);
}

/* show_text and show_canvas: NULL when shown (or on Ctrl+C), else the error message, never NULL (ex_error,
   or ex_out_of_memory(); free it with ex_free_error): main prints it once the scope has ended, so it does not
   land mid-line before the shell's prompt. */
static char *show_text(termpaper_t *tp, const ex_meta *m, const char *name, const unsigned char *data, size_t len,
                       const char *mime, int rows_wanted) {
    int w = 0, h = 0, rows = rows_wanted > 0 ? rows_wanted : TEXT_ROWS, cols;
    int known = sniff(data, len, &w, &h);
    char *image = base64(data, len), *html;
    if (!image) return ex_out_of_memory();
    if (known) ex_fit(w, h, m, rows_wanted, MOST_ROWS, &rows, &cols);
    html = ex_strf("%s<img src=\"data:%s;base64,%s\">", TEXT_STYLE, mime, image);
    free(image);
    if (!html) return ex_out_of_memory();
    ex_write("\r");
    termpaper_content_with(tp, 0, html, 0, rows - 1, &EX_SIGNAL_KEYS);
    info(name, known, w, h, "text");
    free(html);
    return NULL;
}

/* A page's error event as the message: "cannot show NAME: MESSAGE". */
static char *page_error(const char *name, const char *data) {
    char reason[EX_MESSAGE_MOST * 4 + 1];
    ex_page_message(data, reason, sizeof reason);
    return ex_error("cannot show %s: %s", name, reason);
}

static char *show_canvas(termpaper_t *tp, const ex_meta *m, const char *name, const unsigned char *data, size_t len,
                         const char *mime, int rows_wanted, int masked) {
    ex_item item;
    char *html, keys[64], *label;
    int got, w, h, rows, cols, cw, ch, drawn = 0;
    double width, height;
    termpaper_on_canvas(tp, TERMPAPER_ANY, "size", ex_on_event, NULL);
    termpaper_on_canvas(tp, TERMPAPER_ANY, "error", ex_on_event, NULL);
    termpaper_on_canvas(tp, TERMPAPER_ANY, "drawn", ex_on_event, NULL);
    /* The picture's size first, from a 1 x 1 canvas whose page only decodes it. Released, it leaves the blob
       held by the terminal, so the real canvas gets it by reference. */
    if (!(html = ex_page(PAGE_VIEWER, "{\"probe\":true}"))) return ex_out_of_memory();
    termpaper_canvas_with(tp, 2, html, 1, 1, &EX_SIGNAL_KEYS);
    free(html);
    termpaper_blob_bytes(tp, 2, "image", data, len, mime);
    got = ex_wait(tp, "size,error", WAIT_S, &item);
    if (got < 0) return NULL;
    termpaper_release_canvas(tp, 2, 1);
    if (got == 0) return ex_error("the terminal did not decode %s", name);
    if (!strcmp(item.kind, "error")) return page_error(name, item.value);
    /* as int() in viewer.py, which truncates: whole sizes from 1 to BIGGEST (as sniff: no picture is bigger) */
    width = termpaper_json_number(item.value, "width", 0);
    height = termpaper_json_number(item.value, "height", 0);
    if (!(width >= 1 && width < BIGGEST + 1 && height >= 1 && height < BIGGEST + 1))
        return ex_error("the terminal did not decode %s", name);
    w = (int)width;
    h = (int)height;
    ex_fit(w, h, m, rows_wanted, MOST_ROWS, &rows, &cols);
    ex_canvas_size(cols, rows, m, &cw, &ch);
    if (!(html = ex_page(PAGE_VIEWER, "{\"probe\":false}"))) return ex_out_of_memory();
    termpaper_canvas_with(tp, 1, html, cw, ch, &EX_SIGNAL_KEYS);
    free(html);
    termpaper_blob_bytes(tp, 1, "image", data, len, mime);
    snprintf(keys, sizeof keys, "r=%d;c=%d%s", rows, cols, masked ? ";m=4" : "");
    termpaper_texture(tp, 1, 1, keys);
    if (!(label = ex_strf("%s  %dx%d", name, w, h))) return ex_out_of_memory();
    ex_ascii_only(label);
    termpaper_on_rebuild(tp, ex_on_rebuild, NULL);
    for (;;) {
        got = ex_wait(tp, "redraw,drawn,error", WAIT_S, &item);
        if (got < 0) { free(label); return NULL; }
        if (got == 0) { free(label); return ex_error("the terminal did not draw %s", name); }
        if (!strcmp(item.kind, "redraw")) {
            /* In place after a lapse; at the cursor first, and after Ctrl+Z and fg (the old one is gone). */
            if (!drawn || item.flag) ex_write("\r");
            else ex_printf("\r\x1b[%dA", rows);
            if (masked) draw_mask(tp, rows, cols, label);
            else termpaper_draw_rect(tp, 1, NULL);
            drawn = 1;
        } else if (!strcmp(item.kind, "drawn")) {
            break;
        } else {
            free(label);
            return page_error(name, item.value);
        }
    }
    free(label);
    info(name, 1, w, h, masked ? "mask" : "canvas");
    return NULL;
}

int main(int argc, char **argv) {
    const char *mode = "canvas", *path = NULL, *mime = NULL;
    char ext[8], *name, *error = NULL, *message;
    int rows_wanted = 0, code, connected = 1;
    unsigned char *data = NULL;
    size_t len = 0;
    termpaper_t *tp;
    ex_meta m;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in viewer.py */
    ex_args(&argc, &argv);
    ex_setup_output();
    if (ex_wants_help(argc, argv)) { ex_write(USAGE); return 0; }
    for (int i = 1; i < argc; i++) {
        const char *arg = argv[i];
        if (!strcmp(arg, "--mode") || !strcmp(arg, "--rows")) {
            if (i + 1 == argc) {
                message = ex_strf("%s needs a value", arg);
                code = ex_fail(PROGRAM, message ? message : "out of memory");
                free(message);
                return code;
            }
            if (!strcmp(arg, "--mode")) {
                mode = argv[++i];
                if (strcmp(mode, "text") && strcmp(mode, "canvas") && strcmp(mode, "mask"))
                    return ex_fail(PROGRAM, "--mode must be text, canvas or mask");
            } else if (!(rows_wanted = ex_parse_rows(argv[++i]))) {
                return ex_fail(PROGRAM, "--rows must be a whole number from 1 to 1000");
            }
        } else if (arg[0] == '-' && arg[1] != '\0') {
            message = ex_strf("unknown option %s", arg);
            code = ex_fail(PROGRAM, message ? message : "out of memory");
            free(message);
            return code;
        } else if (path) {
            return ex_fail(PROGRAM, "give one image file");
        } else {
            path = arg;
        }
    }
    if (!path) return ex_fail(PROGRAM, "give an image file (viewer --help)");
    /* printed in every line below: no escape sequences from it */
    if (!(name = ex_strf("%s", ex_basename(path)))) return ex_fail(PROGRAM, "out of memory");
    ex_printable(name);
    ex_extension(name, ext);
    for (size_t i = 0; i < sizeof TYPES / sizeof TYPES[0]; i++) if (!strcmp(ext, TYPES[i][0])) mime = TYPES[i][1];
    message = !mime ? ex_strf("%s is not a picture type it knows (png, jpg, gif, webp, svg, avif, bmp)", name)
              : !(data = ex_read_file(path, &len)) ? ex_strf("cannot read %s", name) : NULL;
    if (!mime || !data) {
        code = ex_fail(PROGRAM, message ? message : "out of memory");
        free(message);
        free(name);
        return code;
    }
    if (ex_interrupted()) { free(data); free(name); return 0; }  /* Ctrl+C before the scope opens */
    if (!ex_connect(strcmp(mode, "text") != 0, &tp, &m)) {
        /* Ctrl+C while it waited ends it there (as KeyboardInterrupt in viewer.py, before its try) */
        if (ex_interrupted()) connected = 0;
        else ex_printf("%s  %llu bytes  (this terminal cannot show pictures)\r\n", name, (unsigned long long)len);
    } else if (!strcmp(mode, "text")) {
        error = show_text(tp, &m, name, data, len, mime, rows_wanted);
    } else {
        error = show_canvas(tp, &m, name, data, len, mime, rows_wanted, !strcmp(mode, "mask"));
    }
    if (connected) ex_write("\x1b[0m");  /* on every way out from here: no color left on the prompt */
    termpaper_close(tp);
    code = error ? ex_fail(PROGRAM, error) : 0;
    ex_free_error(error);
    free(data);
    free(name);
    return code;
}
