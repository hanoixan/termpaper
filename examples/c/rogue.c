/*
 * rogue: a small roguelike drawn with a tile atlas (examples/README.md). The C twin of examples/rogue.py:
 * from the same seed the two make the same level and, for the same keys and clicks, send the same bytes
 * (parity.py). Every call to the generator happens in the same order as there: never two in one
 * expression or argument list, whose order C leaves open.
 *
 * The map is ASCII printed in glyph runs (RFC 9.4) over a grid of tiles a canvas page draws (9.2, 9.3.2),
 * so it copies as text, and plays as text in a terminal without the protocol. A click on a tile is a page
 * event (9.11). The canvas is l=r: it disappears when the game ends or is suspended (9.8).
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#include <time.h>

#define PROGRAM "rogue"
#define LIT 100      /* the atlas's grid: slot k of the top six rows draws code point 32 + k */
#define DIM 196      /* the bottom six rows: the same tiles, dimmed */
#define TILE 16      /* art pixels per tile side (tiles.html) */
#define ATLAS_W 16   /* the atlas in tiles: its canvas is ATLAS * TILE * scale pixels, at most EX_MAX_CANVAS */
#define ATLAS_H 12
#define DEPTH 1      /* one level, but the status line shows the depth all the same (spec 3) */
#define MAX_HP 12
#define MAX_W 60
#define MAX_H 20

static const char USAGE[] =
    "usage: rogue [--seed N]\n"
    "\n"
    "Walk to the stairs (>) and leave with what you found. Arrow keys or h j k l\n"
    "move, . waits, q quits; walk into a monster to fight it. Click a tile to see\n"
    "what is there. --seed N makes the same level again.\n";

typedef struct { int x, y, w, h; } room_t;
typedef struct { char kind; int x, y, hp, alive; } monster_t;
typedef struct { char kind; int x, y, taken; } item_t;

/* One level: rooms joined by corridors, three to five monsters, two or three items, and the stairs. */
static struct {
    int w, h, px, py, hp, gold, kills, n_rooms, n_monsters, n_items;
    char tiles[MAX_H][MAX_W], seen[MAX_H][MAX_W], visible[MAX_H][MAX_W];
    room_t rooms[8];
    monster_t monsters[5];
    item_t items[3];
    char message[512], over[128];
} g;

/* xorshift32 (13, 17, 5): the same numbers as rogue.py's Rng for the same seed. */
static uint32_t rng;
static uint32_t rng_next(void) {
    uint32_t s = rng;
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    return rng = s;
}
static int below(int n) { return (int)(rng_next() % (uint32_t)n); }
static int sign(int v) { return (v > 0) - (v < 0); }

static const char *name_of(char ch) {
    switch (ch) {
    case '#': return "a wall";      case '.': return "the floor";  case '+': return "a door";
    case '>': return "stairs down"; case '~': return "water";      case '@': return "yourself";
    case 'g': return "a goblin";    case 'o': return "an orc";     case 'r': return "a rat";
    case '!': return "a potion";    case '$': return "some gold";  case '?': return "a scroll";
    case ' ': return "nothing";     default: return NULL;
    }
}
static const char *colour_of(char ch) {
    switch (ch) {
    case '#': return "37"; case '.': return "90"; case '+': return "33"; case '>': return "97"; case '~': return "34";
    case '@': return "97"; case 'g': return "32"; case 'o': return "31"; case 'r': return "33"; case '!': return "35";
    case '$': return "93"; case '?': return "36"; default: return "39";
    }
}
static const char *kind_of(char k) { return k == 'g' ? "goblin" : k == 'o' ? "orc" : "rat"; }
static int hp_of(char k) { return k == 'g' ? 3 : k == 'o' ? 5 : 2; }
static int damage_of(char k) { return k == 'g' ? 2 : k == 'o' ? 3 : 1; }

static void say(const char *text) { snprintf(g.message, sizeof g.message, "%s", text); }
static void say_also(const char *text) {
    size_t n = strlen(g.message);
    snprintf(g.message + n, sizeof g.message - n, "%s%s", n ? " " : "", text);
}
static int score(int escaped) { return g.gold + 10 * g.kills + (escaped ? 50 : 0); }

static monster_t *monster_at(int x, int y) {
    for (int i = 0; i < g.n_monsters; i++) {
        monster_t *m = &g.monsters[i];
        if (m->alive && m->x == x && m->y == y) return m;
    }
    return NULL;
}
static item_t *item_at(int x, int y) {
    for (int i = 0; i < g.n_items; i++) {
        item_t *it = &g.items[i];
        if (!it->taken && it->x == x && it->y == y) return it;
    }
    return NULL;
}

static void dig(int a, int b, int fixed, int horizontal) {
    int lo = a < b ? a : b, hi = a < b ? b : a;
    for (int i = lo; i <= hi; i++) {
        int x = horizontal ? i : fixed, y = horizontal ? fixed : i;
        if (g.tiles[y][x] == '#') g.tiles[y][x] = '.';
    }
}
static void corridor(int x0, int y0, int x1, int y1) {
    if (below(2)) { dig(x0, x1, y0, 1); dig(y0, y1, x1, 0); }
    else { dig(y0, y1, x0, 0); dig(x0, x1, y1, 1); }
}
static void door(int x, int y) {
    if (x >= 0 && x < g.w && y >= 0 && y < g.h && g.tiles[y][x] == '.') g.tiles[y][x] = '+';
}

/* A free floor cell in a random room (not the first, when `away` and there is another): 1, or 0. */
static int free_cell(int away, int *cx, int *cy) {
    for (int t = 0; t < 100; t++) {
        int i = below(g.n_rooms);
        const room_t *r = &g.rooms[i];
        int x = r->x + below(r->w);
        int y = r->y + below(r->h);
        if (away && i == 0 && g.n_rooms > 1) continue;
        if (g.tiles[y][x] != '.' || (x == g.px && y == g.py)) continue;
        if (monster_at(x, y) || item_at(x, y)) continue;
        *cx = x;
        *cy = y;
        return 1;
    }
    return 0;
}

/* No wall stands between the player and (x1, y1): Bresenham's line; the end may be a wall. */
static int clear_to(int x1, int y1) {
    int x0 = g.px, y0 = g.py, x = x0, y = y0;
    int dx = abs(x1 - x0), dy = -abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1, err = dx + dy;
    while (x != x1 || y != y1) {
        int e2;
        if ((x != x0 || y != y0) && g.tiles[y][x] == '#') return 0;
        e2 = 2 * err;
        if (e2 >= dy) { err += dy; x += sx; }
        if (e2 <= dx) { err += dx; y += sy; }
    }
    return 1;
}

/* Field of view: within 6 cells and in a clear line; seen cells are remembered. */
static void see(void) {
    for (int y = 0; y < g.h; y++) for (int x = 0; x < g.w; x++) {
        int dx = x - g.px, dy = y - g.py;
        g.visible[y][x] = (char)(dx * dx + dy * dy <= 36 && clear_to(x, y));
        if (g.visible[y][x]) g.seen[y][x] = 1;
    }
}

/* A scroll: every cell that is open, or next to an open cell, is remembered. */
static void reveal(void) {
    for (int y = 0; y < g.h; y++) for (int x = 0; x < g.w; x++) {
        int open = 0;
        for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++) {
            int nx = x + dx, ny = y + dy;
            if (nx >= 0 && nx < g.w && ny >= 0 && ny < g.h && g.tiles[ny][nx] != '#') open = 1;
        }
        if (open) g.seen[y][x] = 1;
    }
}

static void build(int w, int h, uint32_t seed) {
    memset(&g, 0, sizeof g);
    g.w = w;
    g.h = h;
    g.hp = MAX_HP;
    rng = seed ? seed : 1;
    memset(g.tiles, '#', sizeof g.tiles);
    for (int t = 0; t < 40 && g.n_rooms < 8; t++) {
        int rw = 4 + below(7);
        int rh = 3 + below(4);
        int x = 1 + below(g.w - rw - 1);
        int y = 1 + below(g.h - rh - 1);
        int overlaps = 0;
        for (int i = 0; i < g.n_rooms; i++) {
            const room_t *r = &g.rooms[i];
            if (!(x + rw < r->x || r->x + r->w < x || y + rh < r->y || r->y + r->h < y)) overlaps = 1;
        }
        if (overlaps) continue;
        for (int yy = y; yy < y + rh; yy++) for (int xx = x; xx < x + rw; xx++) g.tiles[yy][xx] = '.';
        if (g.n_rooms) {
            const room_t *p = &g.rooms[g.n_rooms - 1];
            corridor(p->x + p->w / 2, p->y + p->h / 2, x + rw / 2, y + rh / 2);
        }
        g.rooms[g.n_rooms++] = (room_t){ x, y, rw, rh };
    }
    for (int i = 0; i < g.n_rooms; i++) {  /* doors: corridor cells in a room's wall ring */
        const room_t *r = &g.rooms[i];
        for (int xx = r->x - 1; xx < r->x + r->w + 1; xx++) { door(xx, r->y - 1); door(xx, r->y + r->h); }
        for (int yy = r->y; yy < r->y + r->h; yy++) { door(r->x - 1, yy); door(r->x + r->w, yy); }
    }
    g.px = g.rooms[0].x + g.rooms[0].w / 2;
    g.py = g.rooms[0].y + g.rooms[0].h / 2;
    {
        const room_t *l = &g.rooms[g.n_rooms - 1];
        int sx = g.n_rooms == 1 ? l->x + l->w - 1 : l->x + l->w / 2;
        int sy = g.n_rooms == 1 ? l->y + l->h - 1 : l->y + l->h / 2;
        g.tiles[sy][sx] = '>';
    }
    if (g.n_rooms >= 3) {  /* a pool in a room between the first and the last */
        const room_t *r = &g.rooms[1 + below(g.n_rooms - 2)];
        for (int xx = r->x + 1; xx <= r->x + 2; xx++) if (g.tiles[r->y + 1][xx] == '.') g.tiles[r->y + 1][xx] = '~';
    }
    for (int n = 3 + below(3), i = 0; i < n; i++) {
        char kind = "gor"[below(3)];
        int x, y;
        if (free_cell(1, &x, &y)) g.monsters[g.n_monsters++] = (monster_t){ kind, x, y, hp_of(kind), 1 };
    }
    for (int n = 2 + below(2), i = 0; i < n; i++) {
        char kind = "!$?"[below(3)];
        int x, y;
        if (free_cell(0, &x, &y)) g.items[g.n_items++] = (item_t){ kind, x, y, 0 };
    }
    say("Find the stairs (>). Click a tile to look at it.");
    see();
}

/* What the map shows at (x, y); *lit: in sight. Remembered cells show the ground and items, not monsters;
   unexplored cells are blank. */
static char cell(int x, int y, int *lit) {
    *lit = 1;
    if (g.visible[y][x]) {
        monster_t *m;
        item_t *it;
        if (x == g.px && y == g.py) return '@';
        if ((m = monster_at(x, y)) != NULL) return m->kind;
        if ((it = item_at(x, y)) != NULL) return it->kind;
        return g.tiles[y][x];
    }
    if (g.seen[y][x]) {
        item_t *it = item_at(x, y);
        *lit = 0;
        return it ? it->kind : g.tiles[y][x];
    }
    return ' ';
}

static void attack(monster_t *m) {
    char text[64];
    m->hp -= 1 + below(3);
    if (m->hp <= 0) {
        m->alive = 0;
        g.kills++;
        snprintf(text, sizeof text, "You kill the %s.", kind_of(m->kind));
    } else {
        snprintf(text, sizeof text, "You hit the %s.", kind_of(m->kind));
    }
    say(text);
}

static void step(void) {
    item_t *it = item_at(g.px, g.py);
    char here = g.tiles[g.py][g.px], text[64];
    if (it) {
        it->taken = 1;
        if (it->kind == '!') {
            int heal = MAX_HP - g.hp < 5 ? MAX_HP - g.hp : 5;
            g.hp += heal;
            snprintf(text, sizeof text, "You drink a potion: +%d HP.", heal);
        } else if (it->kind == '$') {
            int n = 5 + below(10);
            g.gold += n;
            snprintf(text, sizeof text, "You pick up %d gold.", n);
        } else {
            reveal();
            snprintf(text, sizeof text, "You read a scroll: the level is revealed.");
        }
        say(text);
    } else if (here == '>') {
        snprintf(g.over, sizeof g.over, "You take the stairs down. Score %d.", score(1));
        say("You find the stairs.");
    } else if (here == '~') {
        say("You wade through the water.");
    } else {
        say("");
    }
}

/* Next to you a monster attacks (one time in two); in sight it steps toward you; else it wanders. */
static void monsters_act(void) {
    static const int WANDER[4][2] = { { -1, 0 }, { 1, 0 }, { 0, -1 }, { 0, 1 } };
    char text[64];
    for (int i = 0; i < g.n_monsters; i++) {
        monster_t *m = &g.monsters[i];
        int steps[2][2], n = 0;
        if (!m->alive) continue;
        if (abs(m->x - g.px) + abs(m->y - g.py) == 1) {
            if (below(2)) {
                g.hp -= damage_of(m->kind);
                if (g.hp < 0) g.hp = 0;
                snprintf(text, sizeof text, "The %s hits you.", kind_of(m->kind));
                say_also(text);
                if (g.hp == 0) {
                    snprintf(g.over, sizeof g.over, "You die. Score %d.", score(0));
                    return;
                }
            }
            continue;
        }
        if (g.visible[m->y][m->x]) {
            steps[0][0] = sign(g.px - m->x); steps[0][1] = 0;
            steps[1][0] = 0; steps[1][1] = sign(g.py - m->y);
            n = 2;
        } else {
            int d = below(5);
            if (d < 4) { steps[0][0] = WANDER[d][0]; steps[0][1] = WANDER[d][1]; n = 1; }
        }
        for (int s = 0; s < n; s++) {
            int nx = m->x + steps[s][0], ny = m->y + steps[s][1];
            if (!steps[s][0] && !steps[s][1]) continue;
            if (g.tiles[ny][nx] != '#' && !monster_at(nx, ny) && !(nx == g.px && ny == g.py)) {
                m->x = nx;
                m->y = ny;
                break;
            }
        }
    }
}

/* A key: a move (into a monster, an attack), a wait, or nothing; then the monsters' turn. */
static void act(const char *key) {
    static const struct { const char *key; int dx, dy; } MOVES[] = {
        { "left", -1, 0 }, { "h", -1, 0 }, { "right", 1, 0 }, { "l", 1, 0 },
        { "up", 0, -1 }, { "k", 0, -1 }, { "down", 0, 1 }, { "j", 0, 1 },
    };
    if (!strcmp(key, ".")) {
        say("You wait.");
    } else {
        int found = -1;
        for (int i = 0; i < 8; i++) if (!strcmp(key, MOVES[i].key)) found = i;
        if (found < 0) return;
        {
            int x = g.px + MOVES[found].dx, y = g.py + MOVES[found].dy;
            monster_t *m = monster_at(x, y);
            if (m) {
                attack(m);
            } else if (g.tiles[y][x] == '#') {
                say("A wall blocks the way.");
                return;
            } else {
                g.px = x;
                g.py = y;
                step();
            }
        }
    }
    see();
    if (!g.over[0]) monsters_act();
}

/* A click on a tile (look): what is there. It never moves the player. */
static void look(const char *data) {
    char ch[8], text[64];
    const char *name;
    if (!termpaper_json_string(data, "ch", ch, sizeof ch) || strlen(ch) != 1 || !(name = name_of(ch[0]))) return;
    snprintf(text, sizeof text, "%s%s.", termpaper_json_bool(data, "dim") == 1 ? "You remember: " : "You see: ", name);
    say(text);
}

/* The first status line: in words when it fits the map's width, else short (at most 18 characters: the
   gold is at most 42, the kills at most 5, so it fits the narrowest map, 20). As status in rogue.py. */
static void status(char *out, size_t cap) {
    snprintf(out, cap, "HP %d/%d  Depth %d  Gold %d  Kills %d", g.hp, MAX_HP, DEPTH, g.gold, g.kills);
    if ((int)strlen(out) > g.w) snprintf(out, cap, "HP %d/%d D%d $%d K%d", g.hp, MAX_HP, DEPTH, g.gold, g.kills);
}

/* The message line, at most `width` characters (the messages are ASCII): the whole sentences from its
   start that fit, else its words that fit and "...", else its first width - 3 characters and "...". As
   fit_line in rogue.py, whose rfind calls the two loops make. It gives how many bytes of `text` to print,
   and *dots 1 when "..." follows them. */
static int fit_line(const char *text, int width, int *dots) {
    int n = (int)strlen(text), cut = -1;
    *dots = 0;
    if (n <= width) return n;
    /* text.rfind(". ", 0, width + 1) */
    for (int i = width - 1; i >= 0; i--) if (text[i] == '.' && text[i + 1] == ' ') return i + 1;
    for (int i = width - 3; i >= 0; i--) if (text[i] == ' ') { cut = i; break; }  /* text.rfind(" ", 0, width - 2) */
    *dots = 1;
    return cut > 0 ? cut : width - 3;
}

/* The map, in glyph runs over its ASCII (lit cells from the top half of the atlas, remembered ones faint from
   the bottom half), then two status lines. `up`: over the last drawing; else at the cursor. */
static void draw(termpaper_t *tp, int up) {
    char top[64];
    int dots, shown;
    if (up) printf("\r\x1b[%dA", g.h + 1);
    else fputs("\r", stdout);
    for (int y = 0; y < g.h; y++) {
        int lit = -1, now;
        const char *colour = NULL;
        for (int x = 0; x < g.w; x++) {
            char ch = cell(x, y, &now);
            if (now != lit) {
                termpaper_pen(tp, now ? LIT : DIM, "u=32;n=95");
                fputs(now ? "\x1b[22m" : "\x1b[2m", stdout);
                lit = now;
            }
            if (!colour || strcmp(colour, colour_of(ch))) {
                colour = colour_of(ch);
                printf("\x1b[%sm", colour);
            }
            putchar(ch);
        }
        termpaper_pen_end(tp);
        fputs("\x1b[0m\r\n", stdout);
    }
    status(top, sizeof top);
    shown = fit_line(g.message, g.w, &dots);
    printf("\x1b[2K%s\r\n\x1b[2K%.*s%s", top, shown, g.message, dots ? "..." : "");
    fflush(stdout);
}

/* 0 when the game is over (g.over says how), -1 on Ctrl+C. */
static int play(termpaper_t *tp) {
    static ex_item item;
    int drawn = 0;
    while (!g.over[0]) {
        int got = ex_wait(tp, "redraw,key,page-key,look", -1, &item);
        if (got < 0) return -1;
        if (!strcmp(item.kind, "redraw")) {
            /* In place after a lapse; at the cursor first, and after Ctrl+Z and fg (the old map is gone). */
            draw(tp, drawn && !item.flag);
            drawn = 1;
            continue;
        }
        if (!strcmp(item.kind, "look")) {
            look(item.value);
        } else {
            char named[32];
            const char *key = item.value;
            if (strcmp(item.kind, "key")) {
                ex_page_key(item.value, named, sizeof named);
                key = named;
            }
            if (!strcmp(key, "q")) {
                snprintf(g.over, sizeof g.over, "You leave the dungeon. Score %d.", score(0));
                return 0;
            }
            act(key);  /* a key it does not use (a NUL is ""): nothing, but a redraw all the same */
        }
        draw(tp, drawn);
        drawn = 1;
    }
    return 0;
}

int main(int argc, char **argv) {
    termpaper_t *tp;
    ex_meta m = { 0, 0, 0.0, 0.0, 0.0 };  /* ex_connect fills it when content can show */
    int shown, rows = 24, cols = 80, w, h;
    unsigned long seed = 0;
    int have_seed = 0;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in rogue.py */
    ex_args(&argc, &argv);
    ex_setup_output();
    if (ex_wants_help(argc, argv)) { ex_write(USAGE); return 0; }
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--seed") && i + 1 < argc && ex_digits(argv[i + 1], 9)) {
            seed = strtoul(argv[++i], NULL, 10);
            have_seed = 1;
        } else if (!strcmp(argv[i], "--seed")) {
            return ex_fail(PROGRAM, "--seed needs a whole number (up to 9 digits)");
        } else {
            char *message = ex_strf("unknown argument %s", argv[i]);
            int code = ex_fail(PROGRAM, message ? message : "out of memory");
            free(message);
            return code;
        }
    }
    if (!have_seed) seed = (unsigned long)time(NULL);
    if (ex_interrupted()) return 0;  /* Ctrl+C before the scope opens */
    shown = ex_connect(1, &tp, &m);
    if (!shown && ex_interrupted()) {  /* Ctrl+C while it waited: nothing more (as KeyboardInterrupt there) */
        termpaper_close(tp);
        return 0;
    }
    /* The pane's size, or a usual one; with no protocol the game plays in ASCII, keys from stdin. */
    if (shown) {
        rows = m.rows ? m.rows : 24;
        cols = m.cols ? m.cols : 80;
    }
    w = cols - 1 < 20 ? 20 : cols - 1 > MAX_W ? MAX_W : cols - 1;
    h = rows - 4 < 10 ? 10 : rows - 4 > MAX_H ? MAX_H : rows - 4;
    build(w, h, (uint32_t)seed);
    if (shown) {
        /* An art pixel is about a device pixel of a cell's height; the canvas stays within EX_MAX_CANVAS. */
        char config[32], *html;
        int most = EX_MAX_CANVAS / (ATLAS_W * TILE);
        int scale = ex_round(ex_cell(m.ch, EX_CELL_H) * ex_cell(m.dpr, EX_DPR) / TILE);
        if (scale > most) scale = most;
        if (scale < 1) scale = 1;
        snprintf(config, sizeof config, "{\"scale\":%d}", scale);
        if (!(html = ex_page(PAGE_TILES, config))) {  /* nothing drawn yet: the scope ends, and so does the game */
            termpaper_close(tp);
            return ex_fail(PROGRAM, "out of memory");
        }
        termpaper_canvas_with(tp, 1, html, ATLAS_W * TILE * scale, ATLAS_H * TILE * scale,
                              &(termpaper_page_options_t){ .lifetime = "r", .signal_keys = 1 });
        free(html);
        termpaper_texture(tp, LIT, 1, "g=16x12;nf;in;a=stretch");
        termpaper_on_canvas(tp, TERMPAPER_ANY, "look", ex_on_event, NULL);
        termpaper_on_canvas(tp, TERMPAPER_ANY, "key", ex_on_event, "page-key");
    }
    termpaper_on_rebuild(tp, ex_on_rebuild, NULL);  /* the first drawing is its first item */
    termpaper_on_input(tp, ex_on_key, NULL);
    if (play(tp) == 0) ex_printf("\r\n%s\r\n", g.over);
    else ex_write("\r\n");  /* Ctrl+C: the shell's prompt on a line of its own */
    ex_write("\x1b[0m");    /* on every way out: no colour left on the prompt */
    termpaper_close(tp);
    return 0;
}
