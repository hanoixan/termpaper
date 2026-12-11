// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { OscParser } from '../../src/protocol/stream';
import { bytesOf, chop, fuzzCases, int, noise, rng } from './fuzz';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

function collect(parser: OscParser, chunks: string[]) {
  const out: string[] = [];
  for (const c of chunks) {
    for (const seg of parser.parse(enc(c))) out.push(seg.kind === 'osc' ? `[${seg.content}]` : dec(seg.data));
  }
  return out.join('');
}

describe('OscParser (1533 only)', () => {
  it('splits text and messages in order', () => {
    expect(collect(new OscParser(), ['a\x1b]1533;hb;k=1\x07b'])).toBe('a[hb;k=1]b');
  });

  it('accepts ESC \\ as terminator', () => {
    expect(collect(new OscParser(), ['\x1b]1533;hb;k=1\x1b\\'])).toBe('[hb;k=1]');
  });

  it('handles a message split at every byte', () => {
    const wire = 'x\x1b]1533;c;k=1;i=0;h=2:PGI+\x07y';
    expect(collect(new OscParser(), wire.split(''))).toBe('x[c;k=1;i=0;h=2:PGI+]y');
  });

  it('passes other OSC numbers through', () => {
    expect(collect(new OscParser(), ['\x1b]0;title\x07'])).toBe('\x1b]0;title\x07');
  });

  it('treats 1338, the old number, as an ordinary OSC', () => {
    expect(collect(new OscParser(), ['\x1b]1338;hb;k=1\x07'])).toBe('\x1b]1338;hb;k=1\x07');
  });

  it('treats 7770 as an ordinary OSC', () => {
    expect(collect(new OscParser(), ['\x1b]7770;Ta=set\x07'])).toBe('\x1b]7770;Ta=set\x07');
  });

  it('leaves SOH and caret text to the terminal: echoes are stripped in Rust, which sees the writes', () => {
    const p = new OscParser();
    expect(collect(p, ['a\x011533;hr;k=1\x07b^A1533;sr;k=x^Gc'])).toBe('a\x011533;hr;k=1\x07b^A1533;sr;k=x^Gc');
    // An unterminated header hides nothing, and a ^ or SOH at the end of a read is shown at once.
    expect(collect(p, ['^A1533;never ended', ' more'])).toBe('^A1533;never ended more');
    expect(collect(p, ['x^'])).toBe('x^');
    expect(collect(p, ['y\x01'])).toBe('y\x01');
  });

  it('drops a message that runs past the 64 KiB limit, and what follows up to its terminator', () => {
    const p = new OscParser();
    expect(collect(p, ['\x1b]1533;c;k=AAAAAA;i=0:' + 'A'.repeat(70000), 'AAAA\x07$ prompt'])).toBe('$ prompt');
    expect(collect(p, ['\x1b]1533;hb;k=1\x07'])).toBe('[hb;k=1]');
  });

  it('after an overflow, ESC \\ ends the discarding too, and CAN, SUB or another ESC sequence cancel it', () => {
    const big = '\x1b]1533;c;k=1;i=0:' + 'A'.repeat(70000);
    expect(collect(new OscParser(), [big, 'AA\x1b\\after'])).toBe('after');
    expect(collect(new OscParser(), [big, 'AA\x18after'])).toBe('after');
    expect(collect(new OscParser(), [big, 'AA\x1aafter'])).toBe('after');
    expect(collect(new OscParser(), [big, 'AA\x1b[0m$ '])).toBe('\x1b[0m$ ');
    expect(collect(new OscParser(), [big, 'AA\x1b]1533;hb;k=1\x07'])).toBe('[hb;k=1]');
  });
});

describe('OscParser: the 65,536-byte limit is exact (RFC 3.5)', () => {
  const body = (n: number) => 'hb;k=1;' + 'a'.repeat(n - 7);
  it('takes 65,536 bytes with either terminator, and drops 65,537', () => {
    expect(collect(new OscParser(), [`\x1b]1533;${body(65528)}\x07`])).toBe(`[${body(65528)}]`);
    expect(collect(new OscParser(), [`\x1b]1533;${body(65527)}\x1b\\`])).toBe(`[${body(65527)}]`);
    expect(collect(new OscParser(), [`\x1b]1533;${body(65528)}\x1b\\after`])).toBe('after');
  });
});

describe('OscParser: canceling a message (ECMA-48 / DEC parser model)', () => {
  it('CAN or SUB inside a message drops it; what follows is text', () => {
    expect(collect(new OscParser(), ['\x1b]1533;hb;k=1\x18after\x07'])).toBe('after\x07');
    expect(collect(new OscParser(), ['\x1b]1533;hb;k=1\x1aafter'])).toBe('after');
  });

  it('ESC followed by anything but \\ drops the message and starts a new sequence', () => {
    expect(collect(new OscParser(), ['\x1b]1533;hb;k=1\x1b[31mred'])).toBe('\x1b[31mred');
    expect(collect(new OscParser(), ['\x1b]1533;junk\x1b]1533;hb;k=1\x07'])).toBe('[hb;k=1]');
    expect(collect(new OscParser(), ['\x1b]1533;junk\x1b', '\x1b]1533;hb;k=2\x07'])).toBe('\x1b[hb;k=2]');
  });

  it('ESC ESC ] 1533 ; still opens a message', () => {
    expect(collect(new OscParser(), ['\x1b\x1b]1533;hb;k=1\x07'])).toBe('\x1b[hb;k=1]');
  });

  it('a byte that ends an OSC number early is parsed afresh', () => {
    expect(collect(new OscParser(), ['\x1b]12\x1b]1533;hb;k=1\x07'])).toBe('\x1b]12[hb;k=1]');
  });
});

/** Every segment of `chunks`, text as Latin-1 and messages bracketed, so byte-exact comparisons work. */
function latin(parser: OscParser, chunks: Uint8Array[]): string {
  let s = '';
  for (const c of chunks) {
    for (const seg of parser.parse(c)) {
      if (seg.kind === 'osc') s += `[${seg.content}]`;
      else for (let i = 0; i < seg.data.length; i += 8192) s += String.fromCharCode(...seg.data.subarray(i, i + 8192));
    }
  }
  return s;
}

describe('OscParser: a body that alternates ESC', () => {
  it('holds no more than the 64 KiB limit, however long the body runs', () => {
    const p = new OscParser();
    p.parse(bytesOf('\x1b]1533;c;k=1;i=0:'));
    const chunk = bytesOf('\x1bA'.repeat(256 * 1024));
    for (let n = 0; n < 8; n++) {
      p.parse(chunk);
      expect(p.held()).toBeLessThanOrEqual(65536);
    }
  });
});

describe('OscParser: hostile OSC numbers', () => {
  it('survives ESC ] and 200,000 digits, shows them as text, and parses what follows', () => {
    const p = new OscParser();
    const digits = '7'.repeat(200_000);
    const text = latin(p, [bytesOf('\x1b]' + digits), bytesOf(digits + ';x\x07')]);
    expect(text).toBe('\x1b]' + digits + digits + ';x\x07');
    expect(latin(p, [bytesOf('a\x1b]1533;hb;k=1\x07b')])).toBe('a[hb;k=1]b');
  });

  it('shows an OSC number of more than 5 digits as text, as soon as the sixth arrives', () => {
    const p = new OscParser();
    expect(latin(p, [bytesOf('\x1b]123456')])).toBe('\x1b]123456');
    expect(latin(p, [bytesOf(';title\x07')])).toBe(';title\x07');
  });

  it('holds at most a few bytes of an OSC number', () => {
    const p = new OscParser();
    p.parse(bytesOf('\x1b]9999'));
    expect(p.held()).toBeLessThanOrEqual(6);
  });

  it('fuzz: never throws, holds little, and cutting the input anywhere changes nothing', () => {
    for (let seed = 1; seed <= fuzzCases(300); seed++) {
      const r = rng(seed);
      const input = bytesOf(noise(r, 1 + int(r, 400)));
      const whole = latin(new OscParser(), [input]);
      const p = new OscParser();
      expect(latin(p, chop(r, input))).toBe(whole);
      expect(p.held()).toBeLessThanOrEqual(65536);
    }
  });

  it('fuzz: text without ESC passes untouched, and no message holds a terminator or a cancel', () => {
    for (let seed = 1; seed <= fuzzCases(300); seed++) {
      const r = rng(seed + 1_000_000);
      const raw = noise(r, 1 + int(r, 400));
      const plain = bytesOf(raw.replace(/\x1b/g, ''));
      expect(latin(new OscParser(), chop(r, plain))).toBe(String.fromCharCode(...plain));
      for (const seg of new OscParser().parse(bytesOf(raw))) {
        if (seg.kind === 'osc') expect(seg.content).not.toMatch(/[\x07\x18\x1a\x1b]/);
      }
    }
  });
});

describe('OscParser.pending: the bytes held between reads, for a new parser to carry on from', () => {
  const e = (s: string) => new TextEncoder().encode(s);
  const carried = (first: string, rest: string) => {
    const a = new OscParser();
    a.parse(e(first));
    const b = new OscParser();
    return [...b.parse(a.pending()), ...b.parse(e(rest))];
  };

  it('is empty in ground', () => {
    const a = new OscParser();
    a.parse(e('text'));
    expect(a.pending()).toHaveLength(0);
  });

  it('carries a message split across reads, an ESC, and an OSC number', () => {
    expect(carried('\x1b]1533;c;k=AAAAAA', ';i=0\x07after')).toEqual([{ kind: 'osc', content: 'c;k=AAAAAA;i=0' }, { kind: 'data', data: e('after') }]);
    expect(carried('\x1b]1533;hb;k=1\x1b', '\\after')).toEqual([{ kind: 'osc', content: 'hb;k=1' }, { kind: 'data', data: e('after') }]);
    expect(carried('\x1b]15', '33;hb\x07')).toEqual([{ kind: 'osc', content: 'hb' }]);
    expect(carried('\x1b', '[1m')).toEqual([{ kind: 'data', data: e('\x1b[1m') }]);
  });

  it('carries a body being dropped as one: its tail is never shown', () => {
    expect(carried(`\x1b]1533;${'x'.repeat(70000)}`, 'tail\x07after')).toEqual([{ kind: 'data', data: e('after') }]);
  });
});
