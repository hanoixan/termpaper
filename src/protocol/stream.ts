/**
 * Pre-parser that intercepts Termpaper OSC sequences from the PTY byte
 * stream before they reach xterm.js.
 *
 * It recognises ESC ] 1338 ; <body> BEL (or ESC \) and nothing else.
 *
 * Echoes of the input-direction messages the terminal wrote (ConPTY's
 * `^A1338;…^G`) are not handled here: they are stripped in Rust
 * (src-tauri/src/echo_strip.rs), which sees what was written and removes
 * exactly those. SOH and `^` are ordinary text to this parser.
 *
 * Non-matching OSC sequences are passed through to the terminal unchanged.
 * Returns an ordered array of segments so callers can flush terminal data to
 * xterm.js before processing each OSC.
 */

const ESC = 0x1b;
const BEL = 0x07;
const BACKSLASH = 0x5c; // '\'
const RIGHT_BRACKET = 0x5d; // ']'
const SEMICOLON = 0x3b; // ';'

/** Longest body: 65,536 bytes per message (RFC 3.5) less "ESC ] 1338 ;" and the terminator. */
const MAX_BODY = 65536 - 8;

/** The longest OSC number held while it is read: longer ones are not 1338 and go to the terminal as text. */
const MAX_OSC_ID = 5;

const OSC_ID_1338 = [0x31, 0x33, 0x33, 0x38]; // "1338"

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
  /** The body of the 1338 message being read: never more than MAX_BODY bytes. */
  private body = new Uint8Array(MAX_BODY);
  private bodyLength = 0;
  private oscIdTarget = OSC_ID_1338;

  parse(data: Uint8Array): ParsedSegment[] {
    const segments: ParsedSegment[] = [];
    // Text for the terminal: at most this read and the few bytes held from the last one.
    const terminal = new ByteWriter(data.length + 16);

    const flushData = () => {
      if (terminal.length > 0) segments.push({ kind: 'data', data: terminal.take() });
    };

    for (let i = 0; i < data.length; i++) {
      const byte = data[i];

      switch (this.state) {
        case State.Normal:
          if (byte === ESC) {
            this.state = State.EscapeSeen;
          } else {
            terminal.push(byte);
          }
          break;

        case State.EscapeSeen:
          if (byte === RIGHT_BRACKET) {
            this.state = State.ReadingOscId;
            this.oscIdBuffer = [];
          } else {
            terminal.push(ESC, byte);
            this.state = State.Normal;
          }
          break;

        case State.ReadingOscId:
          if (byte >= 0x30 && byte <= 0x39) {
            if (this.oscIdBuffer.length < MAX_OSC_ID) {
              this.oscIdBuffer.push(byte);
            } else {
              // No OSC number has more digits: not ours, so the bytes go to the terminal as they came.
              terminal.push(ESC, RIGHT_BRACKET);
              terminal.pushAll(this.oscIdBuffer);
              terminal.push(byte);
              this.oscIdBuffer = [];
              this.state = State.Normal;
            }
          } else if (byte === SEMICOLON) {
            // Check if the accumulated ID matches our target
            if (
              this.oscIdBuffer.length === this.oscIdTarget.length &&
              this.oscIdBuffer.every((b, idx) => b === this.oscIdTarget[idx])
            ) {
              this.state = State.InTermpaperOsc;
              this.bodyLength = 0;
            } else {
              // Not our OSC — flush ESC ] <id> ; to terminal
              terminal.push(ESC, RIGHT_BRACKET);
              terminal.pushAll(this.oscIdBuffer);
              terminal.push(SEMICOLON);
              this.state = State.Normal;
            }
          } else {
            // Not a valid OSC number, flush everything
            terminal.push(ESC, RIGHT_BRACKET);
            terminal.pushAll(this.oscIdBuffer);
            terminal.push(byte);
            this.oscIdBuffer = [];
            this.state = State.Normal;
          }
          break;

        case State.InTermpaperOsc:
          if (byte === BEL) {
            // BEL terminates the OSC — flush preceding data, then emit OSC
            flushData();
            segments.push({ kind: 'osc', content: this.takeBody() });
            this.state = State.Normal;
          } else if (byte === ESC) {
            this.state = State.TermpaperEscapeSeen;
          } else if (!this.addToBody(byte)) {
            // Too long to be a message (or never terminated): drop it, so the
            // pane does not swallow everything after it, and show what follows.
            this.state = State.Normal;
            terminal.push(byte);
          }
          break;

        case State.TermpaperEscapeSeen:
          if (byte === BACKSLASH) {
            // ST (ESC \) also terminates the OSC — flush preceding data, then emit OSC
            flushData();
            segments.push({ kind: 'osc', content: this.takeBody() });
            this.state = State.Normal;
          } else if (this.addToBody(ESC) && this.addToBody(byte)) {
            // Not ST: both bytes are body, within the same limit as any other.
            this.state = State.InTermpaperOsc;
          } else {
            this.state = State.Normal;
            terminal.push(byte);
          }
          break;
      }
    }

    // Flush any trailing terminal data
    flushData();

    return segments;
  }

  /** How many bytes the parser holds between reads (for tests: it must stay bounded). */
  held(): number {
    return this.oscIdBuffer.length + this.bodyLength + 2;
  }

  /** Adds a byte to the body; false (and the body dropped) once it would pass MAX_BODY. */
  private addToBody(byte: number): boolean {
    if (this.bodyLength >= MAX_BODY) {
      this.bodyLength = 0;
      return false;
    }
    this.body[this.bodyLength++] = byte;
    return true;
  }

  private takeBody(): string {
    const content = new TextDecoder().decode(this.body.subarray(0, this.bodyLength));
    this.bodyLength = 0;
    return content;
  }

  reset(): void {
    this.state = State.Normal;
    this.oscIdBuffer = [];
    this.bodyLength = 0;
  }
}

/** Bytes appended one or a few at a time into a buffer that grows by doubling; never spread. */
class ByteWriter {
  private buf: Uint8Array;
  length = 0;

  constructor(capacity: number) {
    this.buf = new Uint8Array(Math.max(16, capacity));
  }

  push(...bytes: number[]): void {
    for (const b of bytes) this.put(b);
  }

  pushAll(bytes: ArrayLike<number>): void {
    for (let i = 0; i < bytes.length; i++) this.put(bytes[i]);
  }

  private put(b: number): void {
    if (this.length === this.buf.length) {
      const grown = new Uint8Array(this.buf.length * 2);
      grown.set(this.buf);
      this.buf = grown;
    }
    this.buf[this.length++] = b;
  }

  /** What was written since the last take, as its own copy. */
  take(): Uint8Array {
    const out = this.buf.slice(0, this.length);
    this.length = 0;
    return out;
  }
}
