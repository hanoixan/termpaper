import { describe, expect, it } from 'vitest';
import { OscParser } from '../../src/protocol/stream';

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

  it('strips ConPTY echoes of input frames, raw and caret form', () => {
    expect(collect(new OscParser(), ['a\x011338;hr;k=1\x07b^A1338;sr;k=x^Gc'])).toBe('abc');
  });

  it('drops a message that runs past the 64 KiB limit, and shows what follows', () => {
    const p = new OscParser();
    const text = collect(p, ['\x1b]1338;c;k=AAAAAA;i=0:' + 'A'.repeat(70000), '$ prompt']);
    expect(text.endsWith('$ prompt')).toBe(true);
    expect(text).not.toContain('[');
    expect(collect(p, ['\x1b]1338;hb;k=1\x07'])).toBe('[hb;k=1]');
  });
});
