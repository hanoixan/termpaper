/*
 * player: a video player with controls (examples/README.md). The C twin of examples/player.py: for the same
 * keys and page events the two send the same bytes (parity.py).
 *
 * The file goes to the page as a blob (RFC 9.9), streamed in parts with heartbeats between them, and cached
 * by hash, so a rebuild sends a reference. The page plays it into its canvas (9.2), shown with one dr (9.5)
 * of an interactive texture (9.11); the program sends the controls as x messages (7.2) and draws a status
 * line from the page's time events. The canvas is l=f: it freezes on the last frame shown (9.8). After a
 * rebuild (a lapse, or Ctrl+Z and fg) the page starts again, and is told where it was (restore).
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#define PROGRAM "player"
#define WAIT_S 20.0      /* longest the page may take to open the video */
#define BIGGEST 100000.0 /* pixels a side: no video is bigger */
#define PANE_ROWS 24     /* the pane's size when the terminal gives none */
#define PANE_COLS 80

static const char USAGE[] =
    "usage: player [--rows N] [--loop] <video file>\n"
    "\n"
    "Plays an .mp4 or .webm file. Space pauses and plays, left and right seek 5 s,\n"
    "up and down change the volume, m mutes, q quits; a click on the picture\n"
    "pauses and plays too.\n";

static const char *const TYPES[][2] = { { "mp4", "video/mp4" }, { "m4v", "video/mp4" }, { "webm", "video/webm" } };

/* What the page last reported (time, ended): the status line, and a rebuild's restore. */
typedef struct { double t, d, volume; int paused, muted, blocked; } state_t;

/* A key, and the message it sends the page (its data, or NULL for none). */
static const char *const CONTROLS[][3] = {
    { " ", "toggle", NULL }, { "left", "seek", "{\"by\":-5}" }, { "right", "seek", "{\"by\":5}" },
    { "up", "volume", "{\"by\":0.1}" }, { "down", "volume", "{\"by\":-0.1}" }, { "m", "mute", NULL },
};

/* m:ss; 0:00 below zero (or NaN), and at most EX_LOTS seconds, so an int holds it (as clock in player.py). */
static void clock_text(double seconds, char out[32]) {
    int s = seconds > 0 ? (int)(seconds < EX_LOTS ? seconds : EX_LOTS) : 0;
    snprintf(out, 32, "%d:%02d", s / 60, s % 60);
}

/* Characters in UTF-8 text (each one column here). */
static int characters(const char *text) {
    int n = 0;
    for (; *text; text++) if ((*text & 0xC0) != 0x80) n++;
    return n;
}

/* The line under the picture, for example "▶ 0:42 / 2:13  vol 80%  muted", into out (as status in
   player.py). The volume shows from 0 to 100%, whatever the page said. At most `width` characters, so it
   never wraps: the last parts go first (sound blocked, muted, the volume), then the time is cut. */
static void status_text(const state_t *s, int width, char out[160]) {
    char t[32], d[32], parts[4][80];  /* the longest: 4 + 31 + 3 + 31 bytes, and its end */
    double v = s->volume < 1.0 ? s->volume : 1.0;  /* as min(1.0, v) then max(0.0, ...): NaN is 1 */
    int n = 0, kept, chars = 0;
    size_t len = 0;
    v = v > 0.0 ? v : 0.0;
    clock_text(s->t, t);
    clock_text(s->d, d);
    snprintf(parts[n++], sizeof parts[0], "%s%s / %s", s->paused ? "|| " : "▶ ", t, d);
    snprintf(parts[n++], sizeof parts[0], "  vol %d%%", ex_round(v * 100));
    if (s->muted) snprintf(parts[n++], sizeof parts[0], "  muted");
    if (s->blocked) snprintf(parts[n++], sizeof parts[0], "  sound blocked");
    for (kept = n; ; kept--) {
        int total = 0;
        for (int i = 0; i < kept; i++) total += characters(parts[i]);
        if (kept == 1 || total <= width) break;
    }
    if (width < 1) width = 1;
    out[0] = '\0';
    for (int i = 0; i < kept; i++) {
        for (const char *p = parts[i]; *p; p++) {
            if ((*p & 0xC0) != 0x80 && chars++ == width) { out[len] = '\0'; return; }
            out[len++] = *p;
        }
    }
    out[len] = '\0';
}

/* Over the old line. */
static void status_line(const state_t *s, int width) {
    char text[160];
    status_text(s, width, text);
    ex_printf("\r\x1b[2K%s", text);
}

/* The page's report (time, ended) into the state: the numbers and booleans it has (as update in player.py). */
static void update(state_t *s, const char *json) {
    int b;
    s->t = termpaper_json_number(json, "t", s->t);
    s->d = termpaper_json_number(json, "d", s->d);
    s->volume = termpaper_json_number(json, "volume", s->volume);
    if ((b = termpaper_json_bool(json, "paused")) >= 0) s->paused = b;
    if ((b = termpaper_json_bool(json, "muted")) >= 0) s->muted = b;
    if ((b = termpaper_json_bool(json, "blocked")) >= 0) s->blocked = b;
}

/* A page's error event as the message: "cannot play NAME: MESSAGE". */
static char *page_error(const char *name, const char *data) {
    char reason[EX_MESSAGE_MOST * 4 + 1];
    ex_page_message(data, reason, sizeof reason);
    return ex_error("cannot play %s: %s", name, reason);
}

/* NULL when it ended well (q, the end, Ctrl+C), else the error message, never NULL (ex_error, or
   ex_out_of_memory(); free it with ex_free_error): main prints it once the scope has ended, so it does not
   land mid-line before the shell's prompt. */
static char *play(termpaper_t *tp, const ex_meta *m, const char *name, const char *path, const char *mime,
                  int rows_wanted, int loop) {
    static const char *const EVENTS[] = { "size", "error", "time", "ended", "blob-error" };
    state_t s = { 0, 0, 1, 0, 0, 0 };
    ex_item item;
    char keys[48], restore[160], *html;
    int got, w, h, rows, cols, cw, ch, line, drawn = 0;
    int pane = m->rows > 0 ? m->rows : PANE_ROWS, most = pane * 2 / 3;
    double width, height;
    /* blob-error: the client could not read the file */
    for (size_t i = 0; i < sizeof EVENTS / sizeof EVENTS[0]; i++)
        termpaper_on_canvas(tp, TERMPAPER_ANY, EVENTS[i], ex_on_event, NULL);
    termpaper_on_canvas(tp, TERMPAPER_ANY, "key", ex_on_event, "page-key");
    /* The video's size and length first, from a 1 x 1 canvas whose page only opens it. Released, it leaves the
       blob held by the terminal, so the real canvas gets it by reference. */
    if (!(html = ex_page(PAGE_PLAYER, "{\"probe\":true,\"loop\":false}"))) return ex_out_of_memory();
    termpaper_canvas_with(tp, 2, html, 1, 1, &EX_SIGNAL_KEYS);
    free(html);
    termpaper_blob_file(tp, 2, "video", path, mime);
    got = ex_wait(tp, "size,error,blob-error", WAIT_S, &item);
    if (got < 0) return NULL;
    termpaper_release_canvas(tp, 2, 1);
    if (got == 0) return ex_error("the terminal did not open %s", name);
    if (!strcmp(item.kind, "blob-error")) return ex_error("cannot read %s", name);
    if (!strcmp(item.kind, "error")) return page_error(name, item.value);
    width = termpaper_json_number(item.value, "width", 0);
    height = termpaper_json_number(item.value, "height", 0);
    if (!(width >= 1 && width < BIGGEST + 1 && height >= 1 && height < BIGGEST + 1))
        return ex_error("cannot play %s: the video has no picture", name);
    w = (int)width;
    h = (int)height;
    s.d = termpaper_json_number(item.value, "duration", 0);
    /* Two thirds of the pane high at most, so the status line and the prompt stay in sight. */
    ex_fit(w, h, m, rows_wanted, most < 1 ? 1 : most, &rows, &cols);
    ex_canvas_size(cols, rows, m, &cw, &ch);
    if (!(html = ex_page(PAGE_PLAYER, loop ? "{\"probe\":false,\"loop\":true}" : "{\"probe\":false,\"loop\":false}")))
        return ex_out_of_memory();
    termpaper_canvas_with(tp, 1, html, cw, ch, &EX_SIGNAL_KEYS);
    free(html);
    termpaper_blob_file(tp, 1, "video", path, mime);
    snprintf(keys, sizeof keys, "r=%d;c=%d;in", rows, cols);
    termpaper_texture(tp, 1, 1, keys);
    termpaper_on_rebuild(tp, ex_on_rebuild, NULL);  /* the first drawing is its first item */
    termpaper_on_input(tp, ex_on_key, NULL);
    line = (m->cols > 0 ? m->cols : PANE_COLS) - 1;  /* the status line's width: never the last column */
    if (line < 1) line = 1;
    for (;;) {
        got = ex_wait(tp, "redraw,time,ended,error,blob-error,key,page-key", -1, &item);
        if (got < 0) {  /* Ctrl+C: the shell's prompt on a line of its own */
            if (drawn) ex_write("\r\n");
            return NULL;
        }
        if (!strcmp(item.kind, "redraw")) {
            /* In place after a lapse; at the cursor first, and after Ctrl+Z and fg (the old one is gone). */
            if (!drawn || item.flag) ex_write("\r");
            else ex_printf("\r\x1b[%dA", rows);
            termpaper_draw_rect(tp, 1, NULL);
            status_line(&s, line);
            if (drawn) {  /* a rebuild started the page again: on from where it was (the values unrounded) */
                snprintf(restore, sizeof restore, "{\"t\":%.17g,\"paused\":%s,\"volume\":%.17g,\"muted\":%s}",
                         s.t, s.paused ? "true" : "false", s.volume, s.muted ? "true" : "false");
                termpaper_send_canvas(tp, 1, "restore", restore);
            }
            drawn = 1;
        } else if (!strcmp(item.kind, "time") || !strcmp(item.kind, "ended")) {
            update(&s, item.value);
            status_line(&s, line);
            if (!strcmp(item.kind, "ended")) break;
        } else if (!strcmp(item.kind, "error") || !strcmp(item.kind, "blob-error")) {
            if (drawn) ex_write("\r\n");
            return !strcmp(item.kind, "error") ? page_error(name, item.value) : ex_error("cannot read %s", name);
        } else {
            char key[EX_VALUE];
            if (!strcmp(item.kind, "key")) snprintf(key, sizeof key, "%s", item.value);
            else ex_page_key(item.value, key, sizeof key);
            if (!strcmp(key, "q")) break;
            for (size_t i = 0; i < sizeof CONTROLS / sizeof CONTROLS[0]; i++) {
                if (!strcmp(key, CONTROLS[i][0])) termpaper_send_canvas(tp, 1, CONTROLS[i][1], CONTROLS[i][2]);
            }
        }
    }
    ex_write("\r\n");
    return NULL;
}

/* The file's size (path in UTF-8), or -1 if it cannot be read (a folder, say). */
static long long file_size(const char *path) {
    FILE *f;
    unsigned char first;
    long long size;
#ifdef _WIN32
    int wn = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, NULL, 0);
    wchar_t *wide = wn > 0 ? (wchar_t *)malloc((size_t)wn * sizeof *wide) : NULL;
    f = wide && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, wide, wn) == wn ? _wfopen(wide, L"rb") : NULL;
    free(wide);
#else
    f = fopen(path, "rb");
#endif
    if (!f) return -1;
    if (fread(&first, 1, 1, f) != 1 && ferror(f)) { fclose(f); return -1; }
#ifdef _WIN32
    size = _fseeki64(f, 0, SEEK_END) == 0 ? _ftelli64(f) : -1;
#else
    size = fseeko(f, 0, SEEK_END) == 0 ? (long long)ftello(f) : -1;
#endif
    fclose(f);
    return size;
}

int main(int argc, char **argv) {
    const char *path = NULL, *mime = NULL;
    char ext[8], *name, *message, *error = NULL;
    int rows_wanted = 0, loop = 0, code;
    long long size;
    termpaper_t *tp;
    ex_meta m;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in player.py */
    ex_args(&argc, &argv);
    ex_setup_output();
    if (ex_wants_help(argc, argv)) { ex_write(USAGE); return 0; }
    for (int i = 1; i < argc; i++) {
        const char *arg = argv[i];
        if (!strcmp(arg, "--loop")) {
            loop = 1;
        } else if (!strcmp(arg, "--rows")) {
            if (i + 1 == argc || !(rows_wanted = ex_parse_rows(argv[++i])))
                return ex_fail(PROGRAM, "--rows must be a whole number from 1 to 1000");
        } else if (arg[0] == '-' && arg[1] != '\0') {
            message = ex_strf("unknown option %s", arg);
            code = ex_fail(PROGRAM, message ? message : "out of memory");
            free(message);
            return code;
        } else if (path) {
            return ex_fail(PROGRAM, "give one video file");
        } else {
            path = arg;
        }
    }
    if (!path) return ex_fail(PROGRAM, "give a video file (player --help)");
    /* printed in every line below: no escape sequences from it */
    if (!(name = ex_strf("%s", ex_basename(path)))) return ex_fail(PROGRAM, "out of memory");
    ex_printable(name);
    ex_extension(name, ext);
    for (size_t i = 0; i < sizeof TYPES / sizeof TYPES[0]; i++) if (!strcmp(ext, TYPES[i][0])) mime = TYPES[i][1];
    size = mime ? file_size(path) : -1;
    if (!mime || size < 0) {
        message = !mime ? ex_strf("%s is not a video type it knows (mp4, m4v, webm)", name)
                        : ex_strf("cannot read %s", name);
        code = ex_fail(PROGRAM, message ? message : "out of memory");
        free(message);
        free(name);
        return code;
    }
    if (ex_interrupted()) { free(name); return 0; }  /* Ctrl+C before the scope opens */
    if (!ex_connect(1, &tp, &m)) {
        if (ex_interrupted()) {  /* Ctrl+C while it waited: nothing more (as KeyboardInterrupt in player.py) */
            termpaper_close(tp);
            free(name);
            return 0;
        }
        ex_printf("%s  %lld bytes  (this terminal cannot play video)\r\n", name, size);
    } else {
        error = play(tp, &m, name, path, mime, rows_wanted, loop);
    }
    ex_write("\x1b[0m");  /* on every way out: no colour left on the prompt */
    termpaper_close(tp);
    code = error ? ex_fail(PROGRAM, error) : 0;
    ex_free_error(error);
    free(name);
    return code;
}
