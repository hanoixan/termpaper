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

describe('OscParser (1338 only)', () => {
  it('splits text and messages in order', () => {
    expect(collect(new OscParser(), ['a\x1b]1338;hb;k=1\x07b'])).toBe('a[hb;k=1]b');
  });

  it('accepts ESC \\ as terminator', () => {
    expect(collect(new OscParser(), ['\x1b]1338;hb;k=1\x1b\\'])).toBe('[hb;k=1]');
  });

  it('handles a message split at every byte', () => {
    const wire = 'x\x1b]1338;c;k=1;i=0;h=2:PGI+\x07y';
    expect(collect(new OscParser(), wire.split(''))).toBe('x[c;k=1;i=0;h=2:PGI+]y');
  });

  it('passes other OSC numbers through', () => {
    expect(collect(new OscParser(), ['\x1b]0;title\x07'])).toBe('\x1b]0;title\x07');
  });

  it('treats 7770 as an ordinary OSC', () => {
    expect(collect(new OscParser(), ['\x1b]7770;Ta=set\x07'])).toBe('\x1b]7770;Ta=set\x07');
  });

  it('leaves SOH and caret text to the terminal: echoes are stripped in Rust, which sees the writes', () => {
    const p = new OscParser();
    expect(collect(p, ['a\x011338;hr;k=1\x07b^A1338;sr;k=x^Gc'])).toBe('a\x011338;hr;k=1\x07b^A1338;sr;k=x^Gc');
    // An unterminated header hides nothing, and a ^ or SOH at the end of a read is shown at once.
    expect(collect(p, ['^A1338;never ended', ' more'])).toBe('^A1338;never ended more');
    expect(collect(p, ['x^'])).toBe('x^');
    expect(collect(p, ['y\x01'])).toBe('y\x01');
  });

  it('drops a message that runs past the 64 KiB limit, and shows what follows', () => {
    const p = new OscParser();
    const text = collect(p, ['\x1b]1338;c;k=AAAAAA;i=0:' + 'A'.repeat(70000), '$ prompt']);
    expect(text.endsWith('$ prompt')).toBe(true);
    expect(text).not.toContain('[');
    expect(collect(p, ['\x1b]1338;hb;k=1\x07'])).toBe('[hb;k=1]');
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
    p.parse(bytesOf('\x1b]1338;c;k=1;i=0:'));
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
    expect(latin(p, [bytesOf('a\x1b]1338;hb;k=1\x07b')])).toBe('a[hb;k=1]b');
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
});
