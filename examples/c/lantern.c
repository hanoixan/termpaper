/*
 * lantern: carry a lantern through a hedge maze, gathering sparks while shades wander after you
 * (examples/README.md). The C twin of examples/lantern.py: for the same seed and keys the two send the same
 * bytes (parity.py). Every call to the generator happens in the same order as there.
 *
 * The maze is ASCII printed in glyph runs (RFC 9.4) over a grid of tiles a canvas page draws (9.2, 9.3.2),
 * so it copies as text and plays as text without the protocol. The page has first focus (7.4): it claims
 * the game's keys without a click and passes them on as page events (7.2). The canvas is l=r (9.8).
 *
 * The game moves on a clock (--tick); with --step it moves one tick per key instead, so a scripted run is
 * the same every time.
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#include <time.h>

#define PROGRAM "lantern"
#define TEX 100     /* texture of the atlas's first slot: slot k draws code point 32 + k */
#define TILE 16     /* art pixels per tile side (lantern.html) */
#define ATLAS_W 16  /* the atlas in tiles */
#define ATLAS_H 6
#define WICKS 3     /* lives */
#define FLARE 16    /* ticks an oil flask lasts */
#define REST 6      /* ticks a banished shade waits in its hollow */
#define SPARK 10
#define OIL 25
#define BANISH 50
#define W 25
#define H 13
#define SHADES 3

static const char USAGE[] =
    "usage: lantern [--seed N] [--tick MS] [--step]\n"
    "\n"
    "Carry the lantern (@) through the hedge maze and gather every spark (*).\n"
    "Shades (&) drift after you and snuff your wick; an oil flask (o) makes\n"
    "the lantern flare, and a flaring lantern sends shades back to their hollow.\n"
    "Arrow keys or w a s d steer, q quits. --tick MS sets the pace (20 to 2000,\n"
    "default 180); --step moves one tick per key (. waits); --seed N repeats\n"
    "the shades' wandering.\n";

/* Two original mazes: # hedge, * spark, o oil flask, P the lantern's start, S a shade's start. */
static const char *const NAMES[2] = { "The hedge garden", "The orchard" };
static const char *const MAZES[2][H] = {
    {
        "#########################",
        "#o**********#**********o#",
        "#*###*#####*#*#####*###*#",
        "#*#*****#*******#*****#*#",
        "#*#*###*#*##S##*#*###*#*#",
        "#*****#***#S S#***#*****#",
        "###*#*###*##*##*###*#*###",
        "#***#*****  P  *****#***#",
        "#*#####*#########*#####*#",
        "#*******#*******#*******#",
        "#*#####*#*#####*#*#####*#",
        "#o*********************o#",
        "#########################",
    },
    {
        "#########################",
        "#***#*******o*******#***#",
        "#*#*#*#####*#*#####*#*#*#",
        "#*#***#***#***#***#***#*#",
        "#*###*#*#*##S##*#*#*###*#",
        "#o****#*#*#S S#*#*#****o#",
        "#*###*#*#*#####*#*#*###*#",
        "#*****#*#*******#*#*****#",
        "###*###*###*P*###*###*###",
        "#*****#*****#*****#*****#",
        "#*###*#*###*#*###*#*###*#",
        "#***********#***********#",
        "#########################",
    },
};
static const int DIRS[4][2] = { { 0, -1 }, { -1, 0 }, { 0, 1 }, { 1, 0 } };  /* up, left, down, right */

typedef struct { int x, y, dx, dy, rest; } shade_t;

static struct {
    char tiles[H][W + 1];
    int level, score, wicks, sparks, px, py, dx, dy, wx, wy, flare, ticks, sx, sy;
    int homes[SHADES][2];
    shade_t shades[SHADES];
    char message[64], over[96];
} g;

/* xorshift32 (13, 17, 5): the same numbers as lantern.py's Rng for the same seed. */
static uint32_t rng;
static int below(int n) {
    uint32_t s = rng;
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    rng = s;
    return (int)(s % (uint32_t)n);
}

static void say(const char *text) { snprintf(g.message, sizeof g.message, "%s", text); }
static int open_at(int x, int y) { return g.tiles[y][x] != '#'; }

/* Everyone back to their starts: a new level, or a wick lost. */
static void reset(void) {
    g.px = g.sx;
    g.py = g.sy;
    g.dx = g.dy = g.wx = g.wy = 0;
    for (int i = 0; i < SHADES; i++) {
        shade_t s = { g.homes[i][0], g.homes[i][1], 0, 0, 4 + 6 * i };
        g.shades[i] = s;
    }
    g.flare = 0;
    g.ticks = 0;
}

static void load(int level) {
    int n = 0;
    g.level = level;
    g.sparks = 0;
    for (int y = 0; y < H; y++) {
        for (int x = 0; x < W; x++) {
            char ch = MAZES[level][y][x];
            if (ch == 'P') { g.sx = x; g.sy = y; }
            if (ch == 'S' && n < SHADES) { g.homes[n][0] = x; g.homes[n][1] = y; n++; }
            if (ch == '*') g.sparks++;
            g.tiles[y][x] = ch == 'P' || ch == 'S' ? ' ' : ch;
        }
        g.tiles[y][W] = '\0';
    }
    reset();
}

static void gather(void) {
    char here = g.tiles[g.py][g.px];
    if (here == '*') {
        g.score += SPARK;
        g.sparks--;
        say("");
    } else if (here == 'o') {
        g.score += OIL;
        g.flare = FLARE;
        say("The lantern flares!");
    }
    g.tiles[g.py][g.px] = ' ';
}

static int cleared(void) {
    if (g.sparks > 0) return 0;
    if (g.level + 1 < 2) {
        load(g.level + 1);
        snprintf(g.message, sizeof g.message, "%s: more sparks.", NAMES[g.level]);
    } else {
        snprintf(g.over, sizeof g.over, "Every spark is gathered. Score %d.", g.score);
    }
    return 1;
}

/* A shade on the lantern's cell: banished while it flares, else a wick lost. 1 when the round ended. */
static int meet(void) {
    for (int i = 0; i < SHADES; i++) {
        shade_t *s = &g.shades[i];
        if (s->x != g.px || s->y != g.py) continue;
        if (g.flare > 0) {
            g.score += BANISH;
            s->x = g.homes[i][0];
            s->y = g.homes[i][1];
            s->dx = s->dy = 0;
            s->rest = REST;
            say("A shade flees the light.");
            continue;
        }
        g.wicks--;
        if (g.wicks == 0) {
            snprintf(g.over, sizeof g.over, "Your lantern goes out. Score %d.", g.score);
        } else {
            say("A shade snuffs a wick.");
            reset();
        }
        return 1;
    }
    return 0;
}

/* Each shade takes a step, as drift in lantern.py. */
static void drift(void) {
    for (int i = 0; i < SHADES; i++) {
        shade_t *s = &g.shades[i];
        int ways[4][2], n = 0, bx = -s->dx, by = -s->dy, dx, dy;
        if (s->rest > 0) { s->rest--; continue; }
        if (g.flare > 0 && g.ticks % 2 == 1) continue;
        for (int k = 0; k < 4; k++) {
            int ex = DIRS[k][0], ey = DIRS[k][1];
            if (!open_at(s->x + ex, s->y + ey)) continue;
            if (ex == bx && ey == by && (bx || by)) continue;
            ways[n][0] = ex;
            ways[n][1] = ey;
            n++;
        }
        if (n == 0) { ways[0][0] = bx; ways[0][1] = by; n = 1; }
        if (below(2) == 0) {
            int best = 0, have = 0, k;
            dx = dy = 0;
            for (k = 0; k < n; k++) {
                int d = abs(s->x + ways[k][0] - g.px) + abs(s->y + ways[k][1] - g.py);
                if (g.flare > 0) d = -d;
                if (!have || d < best) { best = d; have = 1; dx = ways[k][0]; dy = ways[k][1]; }
            }
        } else {
            int k = below(n);
            dx = ways[k][0];
            dy = ways[k][1];
        }
        s->x += dx;
        s->y += dy;
        s->dx = dx;
        s->dy = dy;
    }
}

static void tick(void) {
    if ((g.wx || g.wy) && open_at(g.px + g.wx, g.py + g.wy)) { g.dx = g.wx; g.dy = g.wy; }
    if ((g.dx || g.dy) && open_at(g.px + g.dx, g.py + g.dy)) {
        g.px += g.dx;
        g.py += g.dy;
        gather();
    }
    if (meet() || g.over[0] || cleared()) return;
    drift();
    if (meet()) return;
    if (g.flare > 0) g.flare--;
    g.ticks++;
}

static char cell(int x, int y) {
    if (x == g.px && y == g.py) return '@';
    for (int i = 0; i < SHADES; i++) if (g.shades[i].x == x && g.shades[i].y == y) return g.flare > 0 ? '%' : '&';
    return g.tiles[y][x];
}

static const char *color_of(char ch) {
    switch (ch) {
    case '#': return "32";
    case '*': return "93";
    case 'o': return "33";
    case '@': return "97";
    case '&': return "35";
    case '%': return "36";
    default: return "39";
    }
}

/* The maze, a glyph run per row over its ASCII, then the status and message lines. `up`: over the last
   drawing; else at the cursor. */
static void draw(termpaper_t *tp, int up) {
    char status[64];
    int n;
    if (up) printf("\r\x1b[%dA", H + 1);
    else fputs("\r", stdout);
    for (int y = 0; y < H; y++) {
        const char *color = NULL;
        termpaper_pen(tp, TEX, "u=32;n=95");
        for (int x = 0; x < W; x++) {
            char ch = cell(x, y);
            if (!color || strcmp(color, color_of(ch))) {
                color = color_of(ch);
                printf("\x1b[%sm", color);
            }
            putchar(ch);
        }
        termpaper_pen_end(tp);
        fputs("\x1b[0m\r\n", stdout);
    }
    n = snprintf(status, sizeof status, "Score %d Wicks %d", g.score, g.wicks);
    if (g.flare) snprintf(status + n, sizeof status - (size_t)n, " Lit %d", g.flare);
    printf("\x1b[2K%.*s\r\n\x1b[2K%.*s", W, status, W, g.message);
    fflush(stdout);
}

static int move_of(const char *key, int *dx, int *dy) {
    static const struct { const char *key; int dx, dy; } MOVES[] = {
        { "up", 0, -1 }, { "w", 0, -1 }, { "left", -1, 0 }, { "a", -1, 0 },
        { "down", 0, 1 }, { "s", 0, 1 }, { "right", 1, 0 }, { "d", 1, 0 },
    };
    for (int i = 0; i < 8; i++) {
        if (!strcmp(key, MOVES[i].key)) { *dx = MOVES[i].dx; *dy = MOVES[i].dy; return 1; }
    }
    return 0;
}

/* 0 when the game is over (g.over says how), -1 on Ctrl+C. tick_ms 0: --step. */
static int play(termpaper_t *tp, int tick_ms) {
    static ex_item item;
    int drawn = 0, started = 0;
    double deadline = 0, tick_s = tick_ms / 1000.0;
    while (!g.over[0]) {
        double timeout = -1;
        int got;
        if (started) {
            timeout = deadline - ex_now();
            if (timeout < 0) timeout = 0;
        }
        got = ex_wait(tp, "redraw,key,page-key", timeout, &item);
        if (got < 0) return -1;
        if (got == 0) {
            deadline += tick_s;
            tick();
        } else if (!strcmp(item.kind, "redraw")) {
            /* In place after a lapse; at the cursor first, and after Ctrl+Z and fg (the old maze is gone). */
            draw(tp, drawn && !item.flag);
            drawn = 1;
            if (started) deadline = ex_now() + tick_s;  /* after Ctrl+Z and fg: no ticks to catch up */
            continue;
        } else {
            char named[32];
            const char *key = item.value;
            int dx, dy, moved;
            if (strcmp(item.kind, "key")) {
                ex_page_key(item.value, named, sizeof named);
                key = named;
            }
            if (!strcmp(key, "q")) {
                snprintf(g.over, sizeof g.over, "You set the lantern down. Score %d.", g.score);
                return 0;
            }
            moved = move_of(key, &dx, &dy);
            if (moved) { g.wx = dx; g.wy = dy; }
            if (tick_ms) {
                if (moved && !started) { started = 1; deadline = ex_now() + tick_s; }
                continue;
            }
            if (!moved && strcmp(key, ".")) continue;
            tick();
        }
        draw(tp, drawn);
        drawn = 1;
    }
    return 0;
}

int main(int argc, char **argv) {
    termpaper_t *tp;
    ex_meta m = { 0, 0, 0.0, 0.0, 0.0 };  /* ex_connect fills it when content can show */
    int shown, tick_ms = 180, step = 0, have_seed = 0;
    unsigned long seed = 0;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in lantern.py */
    ex_args(&argc, &argv);
    ex_setup_output();
    if (ex_wants_help(argc, argv)) { ex_write(USAGE); return 0; }
    for (int i = 1; i < argc; i++) {
        const char *value = i + 1 < argc ? argv[i + 1] : "";
        if (!strcmp(argv[i], "--seed")) {
            if (!ex_digits(value, 9)) return ex_fail(PROGRAM, "--seed needs a whole number (up to 9 digits)");
            seed = strtoul(value, NULL, 10);
            have_seed = 1;
            i++;
        } else if (!strcmp(argv[i], "--tick")) {
            if (!ex_digits(value, 4) || atoi(value) < 20 || atoi(value) > 2000)
                return ex_fail(PROGRAM, "--tick needs a whole number from 20 to 2000");
            tick_ms = atoi(value);
            i++;
        } else if (!strcmp(argv[i], "--step")) {
            step = 1;
        } else {
            char *message = ex_strf("unknown argument %s", argv[i]);
            int code = ex_fail(PROGRAM, message ? message : "out of memory");
            free(message);
            return code;
        }
    }
    if (!have_seed) seed = (unsigned long)time(NULL);
    rng = (uint32_t)seed ? (uint32_t)seed : 1;
    g.wicks = WICKS;
    load(0);
    say("Gather every spark (*).");
    if (ex_interrupted()) return 0;  /* Ctrl+C before the scope opens */
    shown = ex_connect(1, &tp, &m);
    if (!shown && ex_interrupted()) {  /* Ctrl+C while it waited: nothing more (as KeyboardInterrupt there) */
        termpaper_close(tp);
        return 0;
    }
    if (shown) {
        /* An art pixel is about a device pixel of a cell's height; the canvas stays within EX_MAX_CANVAS. */
        char config[32], *html;
        int most = EX_MAX_CANVAS / (ATLAS_W * TILE);
        int scale = ex_round(ex_cell(m.ch, EX_CELL_H) * ex_cell(m.dpr, EX_DPR) / TILE);
        if (scale > most) scale = most;
        if (scale < 1) scale = 1;
        snprintf(config, sizeof config, "{\"scale\":%d}", scale);
        if (!(html = ex_page(PAGE_LANTERN, config))) {  /* nothing drawn yet: the scope ends, and so does the game */
            termpaper_close(tp);
            return ex_fail(PROGRAM, "out of memory");
        }
        termpaper_canvas_with(tp, 1, html, ATLAS_W * TILE * scale, ATLAS_H * TILE * scale,
                              &(termpaper_page_options_t){ .lifetime = "r", .signal_keys = 1 });
        free(html);
        termpaper_texture(tp, TEX, 1, "g=16x6;nf;in;a=stretch");
        termpaper_on_canvas(tp, TERMPAPER_ANY, "key", ex_on_event, "page-key");
    }
    termpaper_on_rebuild(tp, ex_on_rebuild, NULL);  /* the first drawing is its first item */
    termpaper_on_input(tp, ex_on_key, NULL);
    if (play(tp, step ? 0 : tick_ms) == 0) ex_printf("\r\n%s\r\n", g.over);
    else ex_write("\r\n");  /* Ctrl+C: the shell's prompt on a line of its own */
    ex_write("\x1b[0m");    /* on every way out: no color left on the prompt */
    termpaper_close(tp);
    return 0;
}
