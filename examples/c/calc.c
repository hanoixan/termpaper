/*
 * calc: a scientific calculator on a page, which sends each answer to the program (examples/README.md). The C
 * twin of examples/calc.py (parity.py).
 *
 * The page (calc.html) is line feed content (RFC 8) with first focus (7.4): its buttons work on the first click,
 * and it claims the calculator's keys (digits, + - * / ^ ( ) . Enter Backspace Delete) without a click. It works
 * out each expression itself, with a recursive descent parser (no eval), and sends result {expression, answer}
 * as an x message (7.2); the program prints `expression = answer`. Keys it leaves go to the program: q quits, as
 * do Ctrl+C and the terminal ending the item (closed, 7.3). Outside Termpaper, or with consent denied, the
 * program is the calculator: type an expression and Enter, and it prints the answer.
 */
#define TERMPAPER_IMPLEMENTATION
#include "../../clients/c/termpaper.h"
#include "common.h"
#include "pages.h"

#include <ctype.h>
#include <math.h>
#include <setjmp.h>

#define PROGRAM "calc"
#define LINE_MOST 100  /* characters in an expression typed without Termpaper */

static const char USAGE[] =
    "usage: calc [--rows N]\n"
    "\n"
    "Shows a scientific calculator, N rows tall (10 by default, 1 to 1000), and\n"
    "prints each answer worked out on it. q quits. Without Termpaper, type an\n"
    "expression and Enter: + - * / ^ ( ), sin cos tan log ln sqrt, pi and e.\n";

/* ---- the parser: the page's grammar, in ASCII (as calc.py's Parser) ------------------------------------ */

static const char *s;
static size_t p;
static jmp_buf bad;  /* an expression that has no answer */

static double checked(double x) {
    if (!isfinite(x)) longjmp(bad, 1);
    return x;
}

static char peek(void) {
    while (s[p] == ' ') p++;
    return s[p];
}

static double expr(void);

static void close_paren(void) {
    if (peek() == ')') p++;
}

static double atom(void) {
    char c = peek(), after;
    size_t start, dots = 0;
    char span[LINE_MOST + 1];
    if (c == '(') {
        double x;
        p++;
        x = expr();
        close_paren();
        return x;
    }
    if (!strncmp(s + p, "pi", 2)) { p += 2; return 3.14159265358979323846; }
    after = c ? s[p + 1] : 0;
    if (c == 'e' && !(after && (isalnum((unsigned char)after) || after == '.'))) { p++; return 2.71828182845904523536; }
    start = p;
    while ((s[p] >= '0' && s[p] <= '9') || s[p] == '.') dots += s[p++] == '.';
    if (p == start || dots > 1 || (p - start == 1 && dots == 1)) longjmp(bad, 1);
    memcpy(span, s + start, p - start);
    span[p - start] = '\0';
    return checked(strtod(span, NULL));
}

static double call(void) {
    static const char *const names[] = { "sin(", "cos(", "tan(", "log(", "ln(", "sqrt(" };
    peek();
    for (int i = 0; i < 6; i++) {
        size_t n = strlen(names[i]);
        if (!strncmp(s + p, names[i], n)) {
            double x;
            p += n;
            x = expr();
            close_paren();
            switch (i) {
            case 0: return checked(sin(x));
            case 1: return checked(cos(x));
            case 2: return checked(tan(x));
            case 3: return checked(log10(x));
            case 4: return checked(log(x));
            default: return checked(sqrt(x));
            }
        }
    }
    return atom();
}

static double unary(void) {
    if (peek() == '-') {
        p++;
        return -unary();
    }
    return call();
}

static double power(void) {
    double x = unary();
    if (peek() == '^') {
        p++;
        x = checked(pow(x, power()));
    }
    return x;
}

static double term(void) {
    double x = power();
    char op;
    while ((op = peek()) == '*' || op == '/') {
        double y;
        p++;
        y = power();
        if (op == '/' && y == 0) longjmp(bad, 1);
        x = checked(op == '*' ? x * y : x / y);
    }
    return x;
}

static double expr(void) {
    double x = term();
    char op;
    while ((op = peek()) == '+' || op == '-') {
        double y;
        p++;
        y = term();
        x = checked(op == '+' ? x + y : x - y);
    }
    return x;
}

/* The answer to an expression, to 12 significant digits (as the page shows it), or Error; the exponent, if
   any, with at least two digits (as Python writes it; some C libraries write three). */
static void answer(const char *text, char out[64]) {
    double x;
    char *e;
    s = text;
    p = 0;
    if (setjmp(bad)) { strcpy(out, "Error"); return; }
    x = expr();
    if (peek()) { strcpy(out, "Error"); return; }
    snprintf(out, 64, "%.12g", x == 0 ? 0.0 : x);  /* -0 as 0 */
    if ((e = strchr(out, 'e')) != NULL) {
        char *digits = e + 2;
        while (digits[0] == '0' && strlen(digits) > 2) memmove(digits, digits + 1, strlen(digits));
    }
}

/* ---- the program -------------------------------------------------------------------------------------- */

/* Print each answer until q (on an empty line, without Termpaper), Ctrl+C or the item's end. */
static void run(termpaper_t *tp, int shown) {
    static ex_item item;
    char line[LINE_MOST + 1] = "";
    size_t n = 0;
    if (!shown) ex_write("Type an expression and Enter; q quits.\r\n> ");
    for (;;) {
        const char *v;
        if (ex_wait(tp, "key,result,closed", -1, &item) < 0) break;  /* Ctrl+C */
        if (!strcmp(item.kind, "closed")) break;
        if (!strcmp(item.kind, "result")) {
            char expression[EX_MESSAGE_MOST * 4 + 1], value[EX_MESSAGE_MOST * 4 + 1];
            ex_page_text(item.value, "expression", expression, sizeof expression);
            ex_page_text(item.value, "answer", value, sizeof value);
            ex_printf("  %s = %s\r\n", expression, value);
            continue;
        }
        v = item.value;
        if (!strcmp(v, "\x03") || (!strcmp(v, "q") && (shown || n == 0))) break;
        if (shown) continue;
        if (!strcmp(v, "\r") || !strcmp(v, "\n")) {
            if (n) {
                char a[64];
                answer(line, a);
                ex_printf("\r\n  %s = %s\r\n> ", line, a);
            } else {
                ex_write("\r\n> ");
            }
            n = 0;
            line[0] = '\0';
        } else if (!strcmp(v, "\x7f") || !strcmp(v, "\b")) {
            if (n) {
                line[--n] = '\0';
                ex_write("\b \b");
            }
        } else if (strlen(v) == 1 && v[0] >= ' ' && v[0] <= '~' && n < LINE_MOST) {
            line[n++] = v[0];
            line[n] = '\0';
            ex_write(v);
        }
    }
    if (!shown) ex_write("\r\n");
}

int main(int argc, char **argv) {
    termpaper_t *tp;
    ex_meta m = { 0, 0, 0.0, 0.0, 0.0 };
    int rows = 10, shown;
    ex_catch_interrupt();  /* first: Ctrl+C from here on ends it with status 0, as KeyboardInterrupt in calc.py */
    ex_args(&argc, &argv);
    ex_setup_output();
    if (ex_wants_help(argc, argv)) { ex_write(USAGE); return 0; }
    if (argc > 1) {
        const char *extra = NULL;
        if (strcmp(argv[1], "--rows")) extra = argv[1];
        else if (argc == 2) return ex_fail(PROGRAM, "--rows needs a value");
        else if (!(rows = ex_parse_rows(argv[2]))) return ex_fail(PROGRAM, "--rows must be 1 to 1000");
        else if (argc > 3) extra = argv[3];
        if (extra) {
            char *message = ex_strf("unknown argument %s", extra);
            int code = ex_fail(PROGRAM, message ? message : "out of memory");
            free(message);
            return code;
        }
    }
    if (ex_interrupted()) return 0;
    shown = ex_connect(1, &tp, &m);
    if (!shown && ex_interrupted()) {  /* Ctrl+C while it waited: nothing more */
        termpaper_close(tp);
        return 0;
    }
    if (shown) {
        char *html = ex_page(PAGE_CALC, "{}");
        if (!html) {
            termpaper_close(tp);
            return ex_fail(PROGRAM, "out of memory");
        }
        termpaper_on(tp, 0, "result", ex_on_event, "result");
        termpaper_on(tp, 0, "closed", ex_on_event, "closed");
        termpaper_content_with(tp, 0, html, 0, rows - 1, &EX_SIGNAL_KEYS);
        free(html);
    }
    termpaper_on_input(tp, ex_on_key, NULL);
    run(tp, shown);
    termpaper_close(tp);
    return 0;
}
