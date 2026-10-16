import { describe, it, expect, beforeEach } from 'vitest';
import { OscParser, ParsedSegment } from '../src/protocol/stream';

// OSC 7770 envelope helpers
const OSC_START = '\x1b]7770;';
const BEL = '\x07';
const ST = '\x1b\\';

/** Collect all terminal data from segments into a single string. */
function collectData(segments: ParsedSegment[]): string {
  const bytes: number[] = [];
  for (const seg of segments) {
    if (seg.kind === 'data') {
      for (const b of seg.data) bytes.push(b);
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Collect all OSC contents from segments. */
function collectOscs(segments: ParsedSegment[]): string[] {
  return segments.filter((s) => s.kind === 'osc').map((s) => (s as any).content);
}

// removed in Task 10 (7770)
describe.skip('OscParser (OSC 7770)', () => {
  let parser: OscParser;

  beforeEach(() => {
    parser = new OscParser();
  });

  it('passes through non-OSC data unchanged', () => {
    const input = new TextEncoder().encode('Hello, World!');
    const segments = parser.parse(input);

    expect(collectData(segments)).toBe('Hello, World!');
    expect(collectOscs(segments)).toEqual([]);
  });

  it('extracts a single OSC 7770 sequence (BEL terminated)', () => {
    const input = new TextEncoder().encode(
      `${OSC_START}Ta=set,h=1;cGF5bG9hZA==${BEL}`,
    );
    const segments = parser.parse(input);

    expect(collectData(segments)).toBe('');
    expect(collectOscs(segments)).toEqual(['Ta=set,h=1;cGF5bG9hZA==']);
  });

  it('extracts a single OSC 7770 sequence (ST terminated)', () => {
    const input = new TextEncoder().encode(
      `${OSC_START}Ta=set,h=1;cGF5bG9hZA==${ST}`,
    );
    const segments = parser.parse(input);

    expect(collectData(segments)).toBe('');
    expect(collectOscs(segments)).toEqual(['Ta=set,h=1;cGF5bG9hZA==']);
  });

  it('extracts multiple OSC 7770 sequences from one chunk', () => {
    const input = new TextEncoder().encode(
      `${OSC_START}Ta=set,h=1;YQ==${BEL}${OSC_START}Ta=close${BEL}`,
    );
    const segments = parser.parse(input);

    expect(collectData(segments)).toBe('');
    expect(collectOscs(segments)).toHaveLength(2);
    expect(collectOscs(segments)[0]).toBe('Ta=set,h=1;YQ==');
    expect(collectOscs(segments)[1]).toBe('Ta=close');
  });

  it('handles OSC split across chunk boundaries', () => {
    const full = `${OSC_START}Ta=set,h=1;cGF5bG9hZA==${BEL}`;
    const splitPoint = Math.floor(full.length / 2);
    const chunk1 = new TextEncoder().encode(full.slice(0, splitPoint));
    const chunk2 = new TextEncoder().encode(full.slice(splitPoint));

    const result1 = parser.parse(chunk1);
    expect(collectOscs(result1)).toEqual([]);

    const result2 = parser.parse(chunk2);
    expect(collectOscs(result2)).toEqual(['Ta=set,h=1;cGF5bG9hZA==']);
  });

  it('handles OSC split at ESC boundary for ST terminator', () => {
    // Split between ESC and backslash of the string terminator
    const chunk1 = new TextEncoder().encode(`${OSC_START}Thello\x1b`);
    const chunk2 = new TextEncoder().encode('\\rest');

    const result1 = parser.parse(chunk1);
    expect(collectOscs(result1)).toEqual([]);

    const result2 = parser.parse(chunk2);
    expect(collectOscs(result2)).toEqual(['Thello']);
    expect(collectData(result2)).toBe('rest');
  });

  it('passes through ESC followed by non-] byte', () => {
    const input = new TextEncoder().encode('\x1b[32mgreen\x1b[0m');
    const segments = parser.parse(input);

    expect(collectData(segments)).toBe('\x1b[32mgreen\x1b[0m');
    expect(collectOscs(segments)).toEqual([]);
  });

  it('passes through non-7770 OSC sequences to terminal', () => {
    // OSC 0 (set title) should pass through
    const input = new TextEncoder().encode('\x1b]0;My Title\x07');
    const segments = parser.parse(input);

    expect(collectData(segments)).toBe('\x1b]0;My Title\x07');
    expect(collectOscs(segments)).toEqual([]);
  });

  it('returns data before OSC as a separate segment', () => {
    const input = new TextEncoder().encode(
      `before${OSC_START}Ta=set,h=1;YQ==${BEL}after`,
    );
    const segments = parser.parse(input);

    // Should be: data("before"), osc(...), data("after")
    expect(segments).toHaveLength(3);
    expect(segments[0].kind).toBe('data');
    expect(new TextDecoder().decode((segments[0] as any).data)).toBe('before');
    expect(segments[1].kind).toBe('osc');
    expect((segments[1] as any).content).toBe('Ta=set,h=1;YQ==');
    expect(segments[2].kind).toBe('data');
    expect(new TextDecoder().decode((segments[2] as any).data)).toBe('after');
  });

  it('preserves segment ordering for Enter echo + OSC + newlines', () => {
    // Simulates: shell Enter echo, then file contents with OSC and trailing newlines
    const input = new TextEncoder().encode(
      `\r\n${OSC_START}Ta=set,r=5;YQ==${BEL}\n\n\n\n\n`,
    );
    const segments = parser.parse(input);

    // Should be: data("\r\n"), osc(...), data("\n\n\n\n\n")
    expect(segments).toHaveLength(3);
    expect(segments[0].kind).toBe('data');
    expect(new TextDecoder().decode((segments[0] as any).data)).toBe('\r\n');
    expect(segments[1].kind).toBe('osc');
    expect(segments[2].kind).toBe('data');
    expect(new TextDecoder().decode((segments[2] as any).data)).toBe('\n\n\n\n\n');
  });

  it('passes through SOH byte as regular terminal data', () => {
    const input = new TextEncoder().encode('before\x01after');
    const segments = parser.parse(input);

    expect(collectData(segments)).toBe('before\x01after');
    expect(collectOscs(segments)).toEqual([]);
  });

  it('passes through caret (^) as regular terminal data', () => {
    const input = new TextEncoder().encode('a^Bb');
    const segments = parser.parse(input);

    expect(collectData(segments)).toBe('a^Bb');
    expect(collectOscs(segments)).toEqual([]);
  });

  it('resets state correctly', () => {
    // Start an OSC
    parser.parse(new TextEncoder().encode(`${OSC_START}Tpartial`));

    // Reset
    parser.reset();

    // Normal data should pass through
    const segments = parser.parse(new TextEncoder().encode('hello'));
    expect(collectData(segments)).toBe('hello');
    expect(collectOscs(segments)).toEqual([]);
  });
});
