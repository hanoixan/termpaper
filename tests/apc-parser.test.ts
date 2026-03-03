import { describe, it, expect, beforeEach } from 'vitest';
import { ApcParser } from '../src/apc-parser';

// OSC 7770 envelope helpers
const OSC_START = '\x1b]7770;';
const BEL = '\x07';
const ST = '\x1b\\';

describe('ApcParser (OSC 7770)', () => {
  let parser: ApcParser;

  beforeEach(() => {
    parser = new ApcParser();
  });

  it('passes through non-OSC data unchanged', () => {
    const input = new TextEncoder().encode('Hello, World!');
    const { terminalData, apcSequences } = parser.parse(input);

    expect(new TextDecoder().decode(terminalData)).toBe('Hello, World!');
    expect(apcSequences).toEqual([]);
  });

  it('extracts a single OSC 7770 sequence (BEL terminated)', () => {
    const input = new TextEncoder().encode(
      `${OSC_START}Ta=set,h=1;cGF5bG9hZA==${BEL}`,
    );
    const { terminalData, apcSequences } = parser.parse(input);

    expect(terminalData.length).toBe(0);
    expect(apcSequences).toEqual(['Ta=set,h=1;cGF5bG9hZA==']);
  });

  it('extracts a single OSC 7770 sequence (ST terminated)', () => {
    const input = new TextEncoder().encode(
      `${OSC_START}Ta=set,h=1;cGF5bG9hZA==${ST}`,
    );
    const { terminalData, apcSequences } = parser.parse(input);

    expect(terminalData.length).toBe(0);
    expect(apcSequences).toEqual(['Ta=set,h=1;cGF5bG9hZA==']);
  });

  it('extracts multiple OSC 7770 sequences from one chunk', () => {
    const input = new TextEncoder().encode(
      `${OSC_START}Ta=set,h=1;YQ==${BEL}${OSC_START}Ta=close${BEL}`,
    );
    const { terminalData, apcSequences } = parser.parse(input);

    expect(terminalData.length).toBe(0);
    expect(apcSequences).toHaveLength(2);
    expect(apcSequences[0]).toBe('Ta=set,h=1;YQ==');
    expect(apcSequences[1]).toBe('Ta=close');
  });

  it('handles OSC split across chunk boundaries', () => {
    const full = `${OSC_START}Ta=set,h=1;cGF5bG9hZA==${BEL}`;
    const splitPoint = Math.floor(full.length / 2);
    const chunk1 = new TextEncoder().encode(full.slice(0, splitPoint));
    const chunk2 = new TextEncoder().encode(full.slice(splitPoint));

    const result1 = parser.parse(chunk1);
    expect(result1.apcSequences).toEqual([]);

    const result2 = parser.parse(chunk2);
    expect(result2.apcSequences).toEqual(['Ta=set,h=1;cGF5bG9hZA==']);
  });

  it('handles OSC split at ESC boundary for ST terminator', () => {
    // Split between ESC and backslash of the string terminator
    const chunk1 = new TextEncoder().encode(`${OSC_START}Thello\x1b`);
    const chunk2 = new TextEncoder().encode('\\rest');

    const result1 = parser.parse(chunk1);
    expect(result1.apcSequences).toEqual([]);

    const result2 = parser.parse(chunk2);
    expect(result2.apcSequences).toEqual(['Thello']);
    expect(new TextDecoder().decode(result2.terminalData)).toBe('rest');
  });

  it('passes through ESC followed by non-] byte', () => {
    const input = new TextEncoder().encode('\x1b[32mgreen\x1b[0m');
    const { terminalData, apcSequences } = parser.parse(input);

    expect(new TextDecoder().decode(terminalData)).toBe('\x1b[32mgreen\x1b[0m');
    expect(apcSequences).toEqual([]);
  });

  it('passes through non-7770 OSC sequences to terminal', () => {
    // OSC 0 (set title) should pass through
    const input = new TextEncoder().encode('\x1b]0;My Title\x07');
    const { terminalData, apcSequences } = parser.parse(input);

    expect(new TextDecoder().decode(terminalData)).toBe('\x1b]0;My Title\x07');
    expect(apcSequences).toEqual([]);
  });

  it('handles interleaved terminal data and OSC 7770', () => {
    const input = new TextEncoder().encode(
      `before${OSC_START}Ta=set,h=1;YQ==${BEL}after`,
    );
    const { terminalData, apcSequences } = parser.parse(input);

    expect(new TextDecoder().decode(terminalData)).toBe('beforeafter');
    expect(apcSequences).toEqual(['Ta=set,h=1;YQ==']);
  });

  it('resets state correctly', () => {
    // Start an OSC
    parser.parse(new TextEncoder().encode(`${OSC_START}Tpartial`));

    // Reset
    parser.reset();

    // Normal data should pass through
    const { terminalData, apcSequences } = parser.parse(
      new TextEncoder().encode('hello'),
    );
    expect(new TextDecoder().decode(terminalData)).toBe('hello');
    expect(apcSequences).toEqual([]);
  });
});
