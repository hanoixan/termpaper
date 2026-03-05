/**
 * Pre-parser that intercepts Termpaper OSC 7770 sequences from the PTY byte
 * stream before they reach xterm.js.
 *
 * Wire format: ESC ] 7770 ; <body> BEL   (or ESC ] 7770 ; <body> ESC \)
 *
 * Non-7770 OSC sequences are passed through to the terminal unchanged.
 * Originally this used APC (ESC _), but Windows ConPTY silently consumes APC
 * sequences. OSC is reliably passed through by ConPTY.
 *
 * Returns an ordered array of segments so callers can flush terminal data to
 * xterm.js before processing each OSC.  This ensures that registerMarker()
 * captures the cursor *after* any preceding output (e.g. the shell's Enter
 * echo) has been written.
 */

const ESC = 0x1b;
const BEL = 0x07;
const BACKSLASH = 0x5c; // '\'
const RIGHT_BRACKET = 0x5d; // ']'
const SEMICOLON = 0x3b; // ';'

const OSC_ID = [0x37, 0x37, 0x37, 0x30]; // "7770" as bytes

const enum State {
  Normal,
  EscapeSeen,
  ReadingOscId,
  InTermpaperOsc,
  TermpaperEscapeSeen,
}

export type ParsedSegment =
  | { kind: 'data'; data: Uint8Array }
  | { kind: 'osc'; content: string };

export class OscParser {
  private state = State.Normal;
  private oscIdBuffer: number[] = [];
  private oscContentBuffer: number[] = [];

  parse(data: Uint8Array): ParsedSegment[] {
    const segments: ParsedSegment[] = [];
    let terminalBytes: number[] = [];

    const flushData = () => {
      if (terminalBytes.length > 0) {
        segments.push({ kind: 'data', data: new Uint8Array(terminalBytes) });
        terminalBytes = [];
      }
    };

    for (let i = 0; i < data.length; i++) {
      const byte = data[i];

      switch (this.state) {
        case State.Normal:
          if (byte === ESC) {
            this.state = State.EscapeSeen;
          } else {
            terminalBytes.push(byte);
          }
          break;

        case State.EscapeSeen:
          if (byte === RIGHT_BRACKET) {
            this.state = State.ReadingOscId;
            this.oscIdBuffer = [];
          } else {
            terminalBytes.push(ESC, byte);
            this.state = State.Normal;
          }
          break;

        case State.ReadingOscId:
          if (byte >= 0x30 && byte <= 0x39) {
            // Digit 0-9
            this.oscIdBuffer.push(byte);
          } else if (byte === SEMICOLON) {
            // Check if the accumulated ID is "7770"
            if (
              this.oscIdBuffer.length === OSC_ID.length &&
              this.oscIdBuffer.every((b, idx) => b === OSC_ID[idx])
            ) {
              this.state = State.InTermpaperOsc;
              this.oscContentBuffer = [];
            } else {
              // Not our OSC — flush ESC ] <id> ; to terminal
              terminalBytes.push(ESC, RIGHT_BRACKET, ...this.oscIdBuffer, SEMICOLON);
              this.state = State.Normal;
            }
          } else {
            // Not a valid OSC number, flush everything
            terminalBytes.push(ESC, RIGHT_BRACKET, ...this.oscIdBuffer, byte);
            this.oscIdBuffer = [];
            this.state = State.Normal;
          }
          break;

        case State.InTermpaperOsc:
          if (byte === BEL) {
            // BEL terminates the OSC — flush preceding data, then emit OSC
            flushData();
            const content = new TextDecoder().decode(
              new Uint8Array(this.oscContentBuffer),
            );
            segments.push({ kind: 'osc', content });
            this.oscContentBuffer = [];
            this.state = State.Normal;
          } else if (byte === ESC) {
            this.state = State.TermpaperEscapeSeen;
          } else {
            this.oscContentBuffer.push(byte);
          }
          break;

        case State.TermpaperEscapeSeen:
          if (byte === BACKSLASH) {
            // ST (ESC \) also terminates the OSC — flush preceding data, then emit OSC
            flushData();
            const content = new TextDecoder().decode(
              new Uint8Array(this.oscContentBuffer),
            );
            segments.push({ kind: 'osc', content });
            this.oscContentBuffer = [];
            this.state = State.Normal;
          } else {
            // Not ST, push ESC and byte into buffer
            this.oscContentBuffer.push(ESC, byte);
            this.state = State.InTermpaperOsc;
          }
          break;
      }
    }

    // Flush any trailing terminal data
    flushData();

    return segments;
  }

  reset(): void {
    this.state = State.Normal;
    this.oscIdBuffer = [];
    this.oscContentBuffer = [];
  }
}
