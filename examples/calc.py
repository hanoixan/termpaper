#!/usr/bin/env python3
"""
Scientific calculator example for Termpaper.

Usage:
    python calc.py [-l <lines>]

Displays a stylized scientific calculator inline in the terminal.
Click buttons or type on the keyboard, with no click first: the page has
first focus (RFC 7.4) and keeps the calculator's keys; Ctrl+C ends it.
When = is pressed, the expression and answer are printed to stdout.

Options:
    -l, --lines <count>   Number of terminal lines to occupy (default: 10)
"""

import argparse
from termpaper import Termpaper


def main():
    parser = argparse.ArgumentParser(description="Scientific calculator")
    parser.add_argument(
        "-l", "--lines", type=int, default=10,
        help="Number of terminal lines to occupy (default: 10)",
    )
    args = parser.parse_args()

    tp = Termpaper()

    html = """
    <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        html, body {
            height: 100%;
            background: #1e1e2e;
            font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
            color: #cdd6f4;
            overflow: hidden;
        }
        .calc {
            max-width: 480px;
            height: 100vh;
            margin: 0 auto;
            background: #181825;
            padding: min(1.5vh, 6px);
            display: flex;
            flex-direction: column;
        }
        .display {
            background: #11111b;
            border-radius: min(1vh, 6px);
            padding: min(1vh, 8px) min(2vh, 14px);
            margin-bottom: min(0.8vh, 4px);
            text-align: right;
            display: flex;
            flex-direction: column;
            justify-content: flex-end;
        }
        .expr {
            font-size: clamp(8px, 1.8vh, 13px);
            color: #6c7086;
            line-height: 1.2;
            word-break: break-all;
        }
        .result {
            font-size: clamp(12px, 4vh, 28px);
            font-weight: 600;
            color: #cdd6f4;
            line-height: 1.3;
            word-break: break-all;
        }
        .grid {
            display: grid;
            grid-template-columns: repeat(6, 1fr);
            grid-template-rows: repeat(5, minmax(0, 1fr));
            gap: min(0.6vh, 4px);
            flex: 1;
            min-height: 0;
        }
        .grid button {
            border: none;
            border-radius: min(1vh, 6px);
            font-size: clamp(9px, 2vh, 14px);
            font-weight: 500;
            cursor: pointer;
            color: #cdd6f4;
            background: #313244;
            transition: background .1s;
            min-height: 0;
            overflow: hidden;
        }
        .grid button:hover { background: #45475a; }
        .grid button:active { background: #585b70; }
        .grid button.op {
            background: #45475a;
            color: #f9e2af;
        }
        .grid button.op:hover { background: #585b70; }
        .grid button.fn {
            background: #302d41;
            color: #cba6f7;
        }
        .grid button.fn:hover { background: #3e3a52; }
        .grid button.eq {
            background: #a6e3a1;
            color: #1e1e2e;
            font-weight: 700;
        }
        .grid button.eq:hover { background: #94e2d5; }
        .grid button.ac {
            background: #f38ba8;
            color: #1e1e2e;
            font-weight: 700;
        }
        .grid button.ac:hover { background: #eba0ac; }
        .grid button.const {
            background: #302d41;
            color: #89b4fa;
        }
        .grid button.const:hover { background: #3e3a52; }
    </style>

    <div class="calc">
        <div class="display">
            <div class="expr" id="expr"></div>
            <div class="result" id="result">0</div>
        </div>
        <div class="grid">
            <button class="ac"  onclick="press('AC')">AC</button>
            <button class="op"  onclick="press('(')">(</button>
            <button class="op"  onclick="press(')')">)</button>
            <button class="op"  onclick="press('^')">^</button>
            <button class="fn"  onclick="press('√(')">√</button>
            <button class="op"  onclick="press('÷')">÷</button>

            <button class="fn"  onclick="press('sin(')">sin</button>
            <button               onclick="press('7')">7</button>
            <button               onclick="press('8')">8</button>
            <button               onclick="press('9')">9</button>
            <button class="op"  onclick="press('×')">×</button>
            <button class="op"  onclick="press('⌫')">⌫</button>

            <button class="fn"  onclick="press('cos(')">cos</button>
            <button               onclick="press('4')">4</button>
            <button               onclick="press('5')">5</button>
            <button               onclick="press('6')">6</button>
            <button class="op"  onclick="press('-')">−</button>
            <button class="const" onclick="press('π')">π</button>

            <button class="fn"  onclick="press('tan(')">tan</button>
            <button               onclick="press('1')">1</button>
            <button               onclick="press('2')">2</button>
            <button               onclick="press('3')">3</button>
            <button class="op"  onclick="press('+')">+</button>
            <button class="const" onclick="press('e')">e</button>

            <button class="fn"  onclick="press('log(')">log</button>
            <button               onclick="press('0')">0</button>
            <button               onclick="press('.')">.</button>
            <button class="op"  onclick="press('±')">±</button>
            <button class="eq"  onclick="press('=')">=</button>
            <button class="fn"  onclick="press('ln(')">ln</button>
        </div>
    </div>

    <script>
        var expr = '';
        var justEvaluated = false;

        var exprEl = document.getElementById('expr');
        var resultEl = document.getElementById('result');

        function updateDisplay() {
            exprEl.textContent = expr || '';
            if (!expr) resultEl.textContent = '0';
        }

        /* ── Recursive descent expression parser ──
           Avoids Function()/eval() which require 'unsafe-eval' in CSP.
           Grammar:
             expr   = term (('+' | '-') term)*
             term   = power (('×' | '÷' | '*' | '/') power)*
             power  = unary ('^' unary)*       (right-assoc)
             unary  = '-' unary | call
             call   = ('sin' | 'cos' | 'tan' | 'log' | 'ln' | '√') '(' expr ')' | atom
             atom   = number | 'π' | 'e' | '(' expr ')'
        */
        function parseExpr(s, pos) {
            var r = parseTerm(s, pos);
            while (r.pos < s.length) {
                var ch = s[r.pos];
                if (ch === '+') { var rr = parseTerm(s, r.pos + 1); r = { val: r.val + rr.val, pos: rr.pos }; }
                else if (ch === '-') { var rr = parseTerm(s, r.pos + 1); r = { val: r.val - rr.val, pos: rr.pos }; }
                else break;
            }
            return r;
        }
        function parseTerm(s, pos) {
            var r = parsePower(s, pos);
            while (r.pos < s.length) {
                var ch = s[r.pos];
                if (ch === '×' || ch === '*') { var rr = parsePower(s, r.pos + 1); r = { val: r.val * rr.val, pos: rr.pos }; }
                else if (ch === '÷' || ch === '/') { var rr = parsePower(s, r.pos + 1); r = { val: r.val / rr.val, pos: rr.pos }; }
                else break;
            }
            return r;
        }
        function parsePower(s, pos) {
            var r = parseUnary(s, pos);
            if (r.pos < s.length && s[r.pos] === '^') {
                var rr = parsePower(s, r.pos + 1); /* right-assoc via recursion */
                r = { val: Math.pow(r.val, rr.val), pos: rr.pos };
            }
            return r;
        }
        function parseUnary(s, pos) {
            if (pos < s.length && s[pos] === '-') {
                var r = parseUnary(s, pos + 1);
                return { val: -r.val, pos: r.pos };
            }
            return parseCall(s, pos);
        }
        function parseCall(s, pos) {
            var fns = [
                { name: 'sin(', fn: Math.sin },
                { name: 'cos(', fn: Math.cos },
                { name: 'tan(', fn: Math.tan },
                { name: 'log(', fn: Math.log10 },
                { name: 'ln(',  fn: Math.log },
                { name: '√(',   fn: Math.sqrt }
            ];
            for (var i = 0; i < fns.length; i++) {
                var f = fns[i];
                if (s.substr(pos, f.name.length) === f.name) {
                    var r = parseExpr(s, pos + f.name.length);
                    if (r.pos < s.length && s[r.pos] === ')') r.pos++;
                    return { val: f.fn(r.val), pos: r.pos };
                }
            }
            return parseAtom(s, pos);
        }
        function parseAtom(s, pos) {
            if (pos < s.length && s[pos] === '(') {
                var r = parseExpr(s, pos + 1);
                if (r.pos < s.length && s[r.pos] === ')') r.pos++;
                return r;
            }
            if (s.substr(pos, 1) === 'π') return { val: Math.PI, pos: pos + 1 };
            if (s[pos] === 'e' && (pos + 1 >= s.length || !/[a-zA-Z0-9.]/.test(s[pos + 1])))
                return { val: Math.E, pos: pos + 1 };
            /* number */
            var start = pos;
            while (pos < s.length && (s[pos] >= '0' && s[pos] <= '9' || s[pos] === '.')) pos++;
            if (pos === start) throw new Error('unexpected char');
            return { val: parseFloat(s.substring(start, pos)), pos: pos };
        }

        function evaluate() {
            if (!expr) return;
            try {
                var r = parseExpr(expr, 0);
                var answer = r.val;
                var display = Number.isInteger(answer) ? String(answer)
                    : parseFloat(answer.toPrecision(12)).toString();

                resultEl.textContent = display;
                termpaper.send('result', {
                    expression: expr,
                    answer: display
                });
                justEvaluated = true;
            } catch (e) {
                resultEl.textContent = 'Error';
                justEvaluated = true;
            }
        }

        function press(token) {
            if (token === 'AC') {
                expr = '';
                resultEl.textContent = '0';
                updateDisplay();
                return;
            }
            if (token === '⌫') {
                /* remove trailing multi-char tokens like sin( */
                var m = expr.match(/(sin\\(|cos\\(|tan\\(|log\\(|ln\\(|√\\()$/);
                if (m) expr = expr.slice(0, -m[1].length);
                else   expr = expr.slice(0, -1);
                updateDisplay();
                return;
            }
            if (token === '±') {
                if (!expr) return;
                /* toggle sign of trailing number */
                var m2 = expr.match(/(^|[^0-9.])(-?)(\\d+\\.?\\d*)$/);
                if (m2) {
                    var prefix = expr.slice(0, m2.index + m2[1].length);
                    var num = m2[2] + m2[3];
                    if (num.startsWith('-')) num = num.slice(1);
                    else num = '-' + num;
                    expr = prefix + num;
                    updateDisplay();
                }
                return;
            }
            if (token === '=') {
                evaluate();
                return;
            }

            /* if we just evaluated, start fresh for digit/decimal input */
            if (justEvaluated) {
                if (/^[0-9.]$/.test(token) || token.length > 1) {
                    expr = '';
                    resultEl.textContent = '0';
                }
                justEvaluated = false;
            }

            expr += token;
            updateDisplay();
        }

        /* The calculator's own keys, or null: every other key is left to the terminal. */
        function token(k) {
            if (/^[0-9]$/.test(k)) return k;
            var keys = { '.': '.', '+': '+', '-': '-', '*': '×', '/': '÷', '^': '^', '(': '(', ')': ')',
                         'Enter': '=', '=': '=', 'Backspace': '⌫', 'Delete': 'AC' };
            return keys.hasOwnProperty(k) ? keys[k] : null;
        }

        /* First focus (RFC 7.4): the keys are offered without a click. The calculator claims its own
           keys; the rest (Ctrl+C among them) go to the program as typed. */
        termpaper.onKey(function(k) {
            var t = k.ctrl || k.alt || k.meta ? null : token(k.key);
            if (t === null) return false;
            press(t);
            return true;
        });

        /* Presses over a button are claimed, so its onclick runs on the first click, and the terminal
           keeps the keyboard; elsewhere they are left. */
        termpaper.onPointer(function(p) {
            var el = document.elementFromPoint(p.x, p.y);
            return !!(el && el.closest('button'));
        });
    </script>
    """

    tp.content(0, html, cb=args.lines - 1)

    @tp.on("result")
    def on_result(data):
        print(f"  {data['expression']} = {data['answer']}")

    @tp.on("closed")
    def on_close(data):
        tp.stop()

    tp.run()


if __name__ == "__main__":
    main()
