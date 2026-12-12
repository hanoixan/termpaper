/*
 * banner: big letters in a built-in font that take the terminal's colors and stay real text
 * (examples/README.md). The C twin of examples/banner.py (parity.py).
 *
 * The page draws the font (banner.html) into a glyph atlas; the program cuts a tinted texture (tn, RFC 9.3,
 * 9.7.4) per glyph and draws each letter with a d run (9.4) over its block of cells, whose first cell holds the
 * letter itself: copying the top row gives the text back. The scope is output-only; the canvas freezes (l=f,
 * 9.8), so banners stay in the scrollback. BANNER_FONT comes from banner.html's FONT line, through pages.h.
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#include <ctype.h>
#ifndef _WIN32
#  include <sys/ioctl.h>
#  include <unistd.h>
#endif

#define PROGRAM "banner"
#define PANE_COLS 80              /* the pane's width when the terminal gives none */
#define UNKNOWN ('?' - 32)        /* the glyph drawn for a letter the face lacks */

static const char USAGE[] =
    "usage: banner [--height 3|4|6] [--style block|outline|shadow]\n"
    "              [--color C1[,C2]] [--rainbow] [--] <text>\n"
    "\n"
    "Prints <text> in big letters that stay text: copy the top row to get it back.\n"
    "A color is #rrggbb or one of red, green, yellow, blue, magenta, cyan, white;\n"
    "two make a top-to-bottom gradient. --rainbow colors each letter.\n"
    "After --, every word is text, even one that starts with -.\n";

static const struct { const char *name; int rgb[3]; } NAMED[] = {
    { "red", { 220, 50, 47 } }, { "green", { 95, 175, 70 } }, { "yellow", { 230, 190, 40 } },
    { "blue", { 60, 120, 220 } }, { "magenta", { 200, 70, 180 } }, { "cyan", { 40, 170, 180 } },
    { "white", { 235, 235, 235 } },
};
static const int RAINBOW[6][3] = {
    { 230, 60, 60 }, { 235, 150, 40 }, { 225, 205, 50 }, { 80, 180, 80 }, { 60, 140, 230 }, { 150, 90, 210 },
};
/* Letters outside the face that keep their own character in the block's first cell (drawn as ?), so they
   copy back: Latin, Greek and Cyrillic, one column wide everywhere (as KEPT in banner.py). */
static const unsigned long KEPT[][2] = {
    { 0x00A1, 0x00AC }, { 0x00AE, 0x024F }, { 0x0370, 0x0377 }, { 0x037A, 0x037F }, { 0x0384, 0x03FF },
    { 0x0400, 0x0482 }, { 0x048A, 0x04FF },
};

typedef unsigned long cp_t;  /* a code point */
typedef struct { size_t at, n; } span_t;

static int height = 3, rainbow = 0, n_colors = 0, colors[2][3];
static const char *style = "block";
static termpaper_t *tp;
static int u, v;
static char defined[95];

/* ---- the text -------------------------------------------------------------------------------------------- */

static int kept(cp_t c) {
    for (size_t i = 0; i < sizeof KEPT / sizeof KEPT[0]; i++) if (c >= KEPT[i][0] && c <= KEPT[i][1]) return 1;
    return 0;
}

/* The text as printed, as code points into out (room for strlen(text)): control characters (and bytes that
   were not UTF-8) are ?, so none starts an escape sequence; so is each character outside the face that KEPT
   does not keep (as shown in banner.py). text is changed (ex_printable). The count. */
static size_t shown(char *text, cp_t *out) {
    const unsigned char *p = (const unsigned char *)text;
    size_t n = 0;
    ex_printable(text);  /* after it, every character is whole UTF-8 */
    while (*p) {
        int len = *p < 0x80 ? 1 : *p < 0xE0 ? 2 : *p < 0xF0 ? 3 : 4;
        cp_t c = len == 1 ? *p : (cp_t)(*p & (0x7F >> len));
        for (int k = 1; k < len; k++) c = c << 6 | (p[k] & 0x3F);
        p += len;
        out[n++] = (c >= 0x20 && c <= 0x7E) || kept(c) ? c : '?';
    }
    return n;
}

/* The face's glyph for a letter of shown text: its own, or ? for one the face lacks. */
static int glyph(cp_t c) { return c >= 0x20 && c <= 0x7E ? (int)c - 32 : UNKNOWN; }

static void put(cp_t c) {
    unsigned char bytes[4];
    fwrite(bytes, 1, (size_t)ex_utf8_put(c, bytes), stdout);
}

/* ---- the face ------------------------------------------------------------------------------------------- */

/* Glyph k's width in pixels, 1-3 (as banner.html and banner.py count it). */
static int pixels_wide(int k) {
    int w = 1;
    for (int r = 0; r < 6; r++) {
        int bits = BANNER_FONT[k * 6 + r] - '0';
        if (bits & 1) w = 3;
        else if ((bits & 2) && w < 2) w = 2;
    }
    return w;
}

/* A letter's width in cells: its pixels, and one of space. */
static int cells(cp_t c) { return pixels_wide(glyph(c)) + 1; }

/* Pixel x (0-2) of pixel row q (0 to 2 * height - 1) of glyph k; the face's 6 rows repeat to fill them. */
static int lit(int k, int x, int q) {
    return x <= 2 && (((BANNER_FONT[k * 6 + q * 6 / (2 * height)] - '0') >> (2 - x)) & 1);
}

/* ---- colors -------------------------------------------------------------------------------------------- */

static int parse_color(const char *text, size_t n, int out[3]) {
    for (size_t i = 0; i < sizeof NAMED / sizeof NAMED[0]; i++) {
        if (strlen(NAMED[i].name) == n && !strncmp(text, NAMED[i].name, n)) {
            memcpy(out, NAMED[i].rgb, sizeof NAMED[i].rgb);
            return 1;
        }
    }
    if (n != 7 || text[0] != '#') return 0;
    for (size_t i = 1; i < 7; i++) if (!isxdigit((unsigned char)text[i])) return 0;
    for (int j = 0; j < 3; j++) {
        char hex[3] = { text[1 + 2 * j], text[2 + 2 * j], '\0' };
        out[j] = (int)strtol(hex, NULL, 16);
    }
    return 1;
}

/* --color C1[,C2]: 1, or 0 if it is not one or two colors. */
static int parse_colors(const char *value) {
    const char *comma = strchr(value, ',');
    n_colors = 0;
    if (comma && strchr(comma + 1, ',')) return 0;
    if (!parse_color(value, comma ? (size_t)(comma - value) : strlen(value), colors[0])) return 0;
    if (comma && !parse_color(comma + 1, strlen(comma + 1), colors[1])) return 0;
    n_colors = comma ? 2 : 1;
    return 1;
}

/* Letter i's color on row r (by letter for a rainbow, one color, or a top-to-bottom gradient of two, in
   integer arithmetic as color_of in banner.py) as SGR, or nothing. */
static void sgr(size_t i, int r) {
    int rgb[3];
    if (rainbow) memcpy(rgb, RAINBOW[i % 6], sizeof rgb);
    else if (n_colors == 1) memcpy(rgb, colors[0], sizeof rgb);
    else if (n_colors == 2) {
        int n = height - 1;
        for (int j = 0; j < 3; j++) rgb[j] = (colors[0][j] * (n - r) + colors[1][j] * r + n / 2) / n;
    } else return;
    printf("\x1b[38;2;%d;%d;%dm", rgb[0], rgb[1], rgb[2]);
}

/* ---- sizes ---------------------------------------------------------------------------------------------- */

/* (U, V): a cell's size in atlas pixels, the terminal's cell in device pixels. When the atlas (64 U x 6 height
   V) would be over EX_MAX_CANVAS a side, both shrink by one factor, in integers (as atlas_cell in banner.py),
   so every slot stays on whole pixels. */
static void atlas_cell(const termpaper_metadata_t *m) {
    double dpr = ex_cell(m->dpr, EX_DPR);
    int big;
    u = ex_round(ex_cell(m->cell_width, EX_CELL_W) * dpr);
    v = ex_round(ex_cell(m->cell_height, EX_CELL_H) * dpr);
    u = u < 1 ? 1 : u > EX_MAX_CANVAS ? EX_MAX_CANVAS : u;
    v = v < 1 ? 1 : v > EX_MAX_CANVAS ? EX_MAX_CANVAS : v;
    big = 64 * u > 6 * height * v ? 64 * u : 6 * height * v;
    if (big > EX_MAX_CANVAS) {
        u = u * EX_MAX_CANVAS / big;
        v = v * EX_MAX_CANVAS / big;
        if (u < 1) u = 1;
        if (v < 1) v = 1;
    }
}

/* The pane's width in columns: as the terminal said (even when it declined content, so the fallback fits
   too); else the console's, when stdout is one; else PANE_COLS (as pane_width in banner.py). */
static int pane_width(const termpaper_metadata_t *m) {
    int pane = m ? m->cols : 0;
    if (pane > 0) return pane;
#ifdef _WIN32
    {
        CONSOLE_SCREEN_BUFFER_INFO info;
        if (GetConsoleScreenBufferInfo(GetStdHandle(STD_OUTPUT_HANDLE), &info))
            pane = info.srWindow.Right - info.srWindow.Left + 1;
    }
#else
    {
        struct winsize ws;
        if (ioctl(STDOUT_FILENO, TIOCGWINSZ, &ws) == 0) pane = ws.ws_col;
    }
#endif
    return pane > 0 ? pane : PANE_COLS;
}

/* ---- lines ---------------------------------------------------------------------------------------------- */

static int wide(const cp_t *s, size_t n) {
    int w = 0;
    for (size_t i = 0; i < n; i++) w += cells(s[i]);
    return w;
}

/* The text (n code points) in banner lines at most `width` cells wide, broken at spaces; a word wider than
   that is cut (and a letter wider than `width` takes a line of its own), as lines_of in banner.py. The
   lines' letters go into buf (room for n), each line a span of it in lines (room for n): the count. */
static size_t lines_of(const cp_t *text, size_t n, int width, cp_t *buf, span_t *lines) {
    size_t at = 0, count = 0, i = 0;
    span_t line = { 0, 0 };
    while (i < n) {
        const cp_t *word;
        size_t wn;
        while (i < n && text[i] == ' ') i++;
        if (i == n) break;
        word = text + i;
        while (i < n && text[i] != ' ') i++;
        wn = (size_t)(text + i - word);
        if ((line.n ? wide(buf + line.at, line.n) + cells(' ') : 0) + wide(word, wn) <= width) {
            if (line.n) { buf[at++] = ' '; line.n++; }
            memcpy(buf + at, word, wn * sizeof *word);
            at += wn;
            line.n += wn;
            continue;
        }
        if (line.n) lines[count++] = line;
        while (wide(word, wn) > width && wn > 1) {
            size_t cut = 1;
            while (wide(word, cut + 1) <= width) cut++;
            memcpy(buf + at, word, cut * sizeof *word);
            lines[count].at = at;
            lines[count++].n = cut;
            at += cut;
            word += cut;
            wn -= cut;
        }
        memcpy(buf + at, word, wn * sizeof *word);
        line.at = at;
        line.n = wn;
        at += wn;
    }
    if (line.n) lines[count++] = line;
    return count;
}

/* ---- drawing -------------------------------------------------------------------------------------------- */

/* Glyph k's texture, cut from its slot the first time it is used; later lines reuse it. */
static void define(int k) {
    char keys[128];
    int w = pixels_wide(k) + 1;
    if (defined[k]) return;
    defined[k] = 1;
    snprintf(keys, sizeof keys, "x=%d;y=%d;w=%d;h=%d;r=%d;c=%d;tn;a=stretch",
             (k % 16) * 4 * u, (k / 16) * height * v, w * u, height * v, height, w);
    termpaper_texture(tp, 32 + k, 1, keys);
}

/* One banner line: each letter a d run over its block of cells (its first cell the letter, the rest spaces),
   row by row with cursor moves. The rows are made first: moving down does not scroll. 0 if Ctrl+C cut it
   short (the letter's run ended), else 1. */
static int draw_line(const cp_t *line, size_t n) {
    for (int r = 1; r < height; r++) fputs("\r\n", stdout);
    printf("\x1b[%dA", height - 1);
    for (size_t i = 0; i < n; i++) {
        int k = glyph(line[i]), w = cells(line[i]);
        if (ex_interrupted()) return 0;
        define(k);
        termpaper_pen(tp, 32 + k, NULL);
        for (int r = 0; r < height; r++) {
            if (ex_interrupted()) { termpaper_pen_end(tp); return 0; }  /* the run ends, as tp.drawing ends it */
            sgr(i, r);
            put(r == 0 ? line[i] : ' ');
            for (int c = 1; c < w; c++) putchar(' ');
            if (r < height - 1) printf("\x1b[1B\x1b[%dD", w);
        }
        termpaper_pen_end(tp);
        printf("\x1b[%dA", height - 1);
    }
    printf("\x1b[0m\x1b[%dB\r\n", height - 1);
    fflush(stdout);
    return 1;
}

/* The fallback: the same letters in block characters, two pixel rows per text row. 0 if Ctrl+C cut it short,
   else 1. */
static int plain_line(const cp_t *line, size_t n) {
    for (int r = 0; r < height; r++) {
        for (size_t i = 0; i < n; i++) {
            int k = glyph(line[i]);
            if (ex_interrupted()) return 0;
            sgr(i, r);
            for (int x = 0; x < cells(line[i]); x++) {
                int top = lit(k, x, 2 * r), bottom = lit(k, x, 2 * r + 1);
                fputs(top && bottom ? "\xe2\x96\x88" : top ? "\xe2\x96\x80" : bottom ? "\xe2\x96\x84" : " ", stdout);
            }
        }
        fputs("\x1b[0m\r\n", stdout);
    }
    fflush(stdout);
    return 1;
}

/* ---- the command line ----------------------------------------------------------------------------------- */

/* A usage error naming an argument (made printable by ex_fail). */
static int fail_with(const char *format, const char *arg) {
    char *message = ex_strf(format, arg);
    int code = ex_fail(PROGRAM, message ? message : "out of memory");
    free(message);
    return code;
}

/* Reads the options; the text's words, joined by spaces, into *text (free it). 0, or a usage error's exit
   status (as parse in banner.py). */
static int parse(int argc, char **argv, char **text) {
    size_t cap = 1;
    int words = 0;
    for (int i = 1; i < argc; i++) cap += strlen(argv[i]) + 1;
    if (!(*text = (char *)calloc(cap, 1))) return ex_fail(PROGRAM, "out of memory");
    for (int i = 1; i < argc; i++) {
        const char *arg = argv[i];
        if (!strcmp(arg, "--height") || !strcmp(arg, "--style") || !strcmp(arg, "--color")) {
            const char *value;
            if (i + 1 == argc) return fail_with("%s needs a value", arg);
            value = argv[++i];
            if (!strcmp(arg, "--height")) {
                if (strcmp(value, "3") && strcmp(value, "4") && strcmp(value, "6"))
                    return ex_fail(PROGRAM, "--height must be 3, 4 or 6");
                height = atoi(value);
            } else if (!strcmp(arg, "--style")) {
                if (strcmp(value, "block") && strcmp(value, "outline") && strcmp(value, "shadow"))
                    return ex_fail(PROGRAM, "--style must be block, outline or shadow");
                style = value;
            } else if (!parse_colors(value)) {
                return ex_fail(PROGRAM, "--color takes one or two colors: #rrggbb or a name");
            }
        } else if (!strcmp(arg, "--rainbow")) {
            rainbow = 1;
        } else if (!strcmp(arg, "--")) {  /* the end of the options: the rest is text, dashes and all */
            for (i++; i < argc; i++) {
                if (words++) strcat(*text, " ");
                strcat(*text, argv[i]);
            }
        } else if (!strncmp(arg, "--", 2)) {
            return fail_with("unknown option %s", arg);
        } else {
            if (words++) strcat(*text, " ");
            strcat(*text, arg);
        }
    }
    if (rainbow && n_colors) return ex_fail(PROGRAM, "use --color or --rainbow, not both");
    return 0;
}

int main(int argc, char **argv) {
    char *text = NULL, config[96], *html;
    cp_t *letters = NULL, *buf = NULL;
    span_t *lines = NULL;
    size_t bytes, n_letters, n_lines, done = 0;
    int dashes = 1, code = 0, nonblank = 0, answered, canvas, cut = 0, width;
    termpaper_metadata_t m;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in banner.py */
    ex_args(&argc, &argv);
    ex_setup_output();
    while (dashes < argc && strcmp(argv[dashes], "--")) dashes++;
    if (ex_wants_help(dashes, argv)) { ex_write(USAGE); return 0; }  /* help only before -- */
    if ((code = parse(argc, argv, &text)) != 0) { free(text); return code; }
    bytes = strlen(text);
    letters = (cp_t *)malloc((bytes + 1) * sizeof *letters);
    buf = (cp_t *)malloc((bytes + 1) * sizeof *buf);
    lines = (span_t *)malloc((bytes + 1) * sizeof *lines);
    if (!letters || !buf || !lines) {
        free(text); free(letters); free(buf); free(lines);
        return ex_fail(PROGRAM, "out of memory");
    }
    n_letters = shown(text, letters);  /* no more code points than bytes */
    free(text);
    for (size_t i = 0; i < n_letters; i++) if (letters[i] != ' ') nonblank = 1;
    if (!nonblank) {
        free(letters); free(buf); free(lines);
        return ex_fail(PROGRAM, "give the text to print (banner --help)");
    }
    if (ex_interrupted()) { free(letters); free(buf); free(lines); return 0; }  /* before the scope opens */
    tp = termpaper_open(0);  /* an output-only scope: nothing to wait for but the terminal's sizes */
    answered = tp && termpaper_metadata(tp, "r,c,cw,ch,dpr,cs", &m, 2.0) == 0;
    if (!ex_interrupted()) {  /* Ctrl+C during the wait for the sizes: it ends, with no fallback */
        /* Content under consent y or p, as in _shared.connect: under p the output waits for the user's answer
           (RFC 6.7); on Deny the letters print as text, and the rows left blank go at the next prompt. */
        canvas = answered && (m.consent == 'y' || m.consent == 'p');
        /* Never the last column: a letter's last cell there leaves the cursor waiting to wrap, and the move
           back to the letter's next row would come up one column short. */
        width = pane_width(answered ? &m : NULL) - 1;
        n_lines = lines_of(letters, n_letters, width < 1 ? 1 : width, buf, lines);
        if (!canvas) {
            for (; done < n_lines && !ex_interrupted(); done++) {
                cut = 1;
                if (!plain_line(buf + lines[done].at, lines[done].n)) break;
                cut = 0;
            }
            if (cut) ex_write("\x1b[0m\r\n");  /* cut short: no color left on the prompt, which goes below */
        } else {
            atlas_cell(&m);
            snprintf(config, sizeof config, "{\"height\":%d,\"style\":\"%s\",\"cell\":[%d,%d]}", height, style, u, v);
            if (!(html = ex_page(PAGE_BANNER, config))) {
                code = 1;  /* nothing drawn yet: the scope ends, and "out of memory" follows it */
            } else {
                termpaper_canvas_with(tp, 1, html, 64 * u, 6 * height * v, &EX_SIGNAL_KEYS);
                free(html);
                ex_write("\r");
                for (; done < n_lines && !ex_interrupted(); done++) {
                    cut = 1;
                    if (!draw_line(buf + lines[done].at, lines[done].n)) break;
                    cut = 0;
                }
                if (cut) ex_printf("\x1b[0m\x1b[%dB\r\n", height - 1);  /* from any row of the line, past its last */
            }
        }
    }
    termpaper_close(tp);
    free(letters);
    free(buf);
    free(lines);
    return code ? ex_fail(PROGRAM, "out of memory") : 0;
}
