/**
 * Pre-parser that intercepts Termpaper OSC sequences from the PTY byte
 * stream before they reach xterm.js: the output parser of RFC 2.7.
 *
 * It recognises ESC ] 1338 ; <body> BEL (or ESC \) and nothing else. It is
 * a state machine in the ECMA-48 / DEC parser model:
 * - CAN or SUB inside a message cancels it (the byte is consumed);
 * - ESC followed by anything but `\` cancels it, and starts a new escape
 *   sequence;
 * - a body longer than MAX_BODY is dropped, with everything after it up to
 *   its terminator (or a cancel), never shown as text;
 * - an OSC number of more than MAX_OSC_ID digits is not ours: its bytes go
 *   to the terminal as text.
 * It holds at most MAX_BODY + 7 bytes between reads.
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

import { MAX_MESSAGE, OUTPUT_FRAME_BYTES } from './wire';

const ESC = 0x1b;
const BEL = 0x07;
const CAN = 0x18;
const SUB = 0x1a;
const BACKSLASH = 0x5c; // '\'
const RIGHT_BRACKET = 0x5d; // ']'
const SEMICOLON = 0x3b; // ';'

/** Longest body: 65,536 bytes per message (RFC 3.5) less "ESC ] 1338 ;" and the terminator. */
const MAX_BODY = MAX_MESSAGE - OUTPUT_FRAME_BYTES;

/** The longest OSC number held while it is read: longer ones are not 1338 and go to the terminal as text. */
const MAX_OSC_ID = 5;

const OSC_ID_1338 = [0x31, 0x33, 0x33, 0x38]; // "1338"

const enum State {
  /** Text. */
  Ground,
  /** ESC seen. */
  Escape,
  /** ESC ] and up to MAX_OSC_ID digits seen. */
  OscNumber,
  /** In a 1338 body. */
  Body,
  /** ESC seen in a 1338 body. */
  BodyEscape,
  /** A body too long: dropped up to its terminator or a cancel. */
  Discard,
  /** ESC seen while discarding. */
  DiscardEscape,
}

export type ParsedSegment =
  | { kind: 'data'; data: Uint8Array }
  | { kind: 'osc'; content: string };

export class OscParser {
  private state = State.Ground;
  private oscId: number[] = [];
  /** The body of the 1338 message being read: never more than MAX_BODY bytes. */
  private body = new Uint8Array(MAX_BODY);
  private bodyLength = 0;

  parse(data: Uint8Array): ParsedSegment[] {
    const segments: ParsedSegment[] = [];
    // Text for the terminal: at most this read and the few bytes held from the last one.
    const terminal = new ByteWriter(data.length + 16);

    const flushData = () => {
      if (terminal.length > 0) segments.push({ kind: 'data', data: terminal.take() });
    };
    const dispatch = () => {
      flushData();
      segments.push({ kind: 'osc', content: this.takeBody() });
      this.state = State.Ground;
    };

    for (let i = 0; i < data.length; i++) {
      const byte = data[i]!; // i < data.length

      switch (this.state) {
        case State.Ground:
          if (byte === ESC) this.state = State.Escape;
          else terminal.push(byte);
          break;

        case State.Escape:
          if (byte === RIGHT_BRACKET) {
            this.state = State.OscNumber;
            this.oscId = [];
          } else if (byte === ESC) {
            terminal.push(ESC); // the first ESC was alone; this one may start a sequence
          } else {
            terminal.push(ESC, byte);
            this.state = State.Ground;
          }
          break;

        case State.OscNumber:
          if (byte >= 0x30 && byte <= 0x39 && this.oscId.length < MAX_OSC_ID) {
            this.oscId.push(byte);
          } else if (byte >= 0x30 && byte <= 0x39) {
            // No OSC number has more digits: not ours, so the bytes go to the terminal as they came.
            this.flushOscNumber(terminal);
            terminal.push(byte);
          } else if (byte === SEMICOLON && isTarget(this.oscId)) {
            this.state = State.Body;
            this.bodyLength = 0;
          } else if (byte === SEMICOLON) {
            // Another OSC: the terminal parses it.
            this.flushOscNumber(terminal);
            terminal.push(SEMICOLON);
          } else {
            // Not an OSC number: what came so far is text, and this byte is parsed afresh.
            this.flushOscNumber(terminal);
            i--;
          }
          break;

        case State.Body:
          if (byte === BEL) dispatch();
          else if (byte === ESC) this.state = State.BodyEscape;
          else if (byte === CAN || byte === SUB) this.cancel();
          else if (!this.addToBody(byte)) this.state = State.Discard;
          break;

        case State.BodyEscape:
          if (byte === BACKSLASH && this.bodyLength < MAX_BODY) {
            dispatch();
          } else if (byte === BACKSLASH) {
            // ESC \ is a byte longer than BEL: a full body ended so passes 65,536 bytes (RFC 3.5).
            this.cancel();
          } else {
            // ESC and anything but \ cancels the message and starts a new escape sequence.
            this.cancel();
            this.state = State.Escape;
            i--;
          }
          break;

        case State.Discard:
          if (byte === BEL || byte === CAN || byte === SUB) this.state = State.Ground;
          else if (byte === ESC) this.state = State.DiscardEscape;
          break;

        case State.DiscardEscape:
          if (byte === BACKSLASH) {
            this.state = State.Ground;
          } else {
            this.state = State.Escape;
            i--;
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
    return this.oscId.length + this.bodyLength + 2;
  }

  /**
   * The bytes held between reads, as they came: fed to a new parser, they put it where this one is.
   * A body being dropped is given as one too long, so the new parser drops the rest of it too.
   */
  pending(): Uint8Array {
    const frame = [ESC, RIGHT_BRACKET, ...OSC_ID_1338, SEMICOLON];
    switch (this.state) {
      case State.Ground:
        return new Uint8Array(0);
      case State.Escape:
        return Uint8Array.of(ESC);
      case State.OscNumber:
        return Uint8Array.of(ESC, RIGHT_BRACKET, ...this.oscId);
      case State.Body:
      case State.BodyEscape: {
        const escape = this.state === State.BodyEscape ? 1 : 0;
        const out = new Uint8Array(frame.length + this.bodyLength + escape);
        out.set(frame);
        out.set(this.body.subarray(0, this.bodyLength), frame.length);
        if (escape) out[out.length - 1] = ESC;
        return out;
      }
      case State.Discard:
      case State.DiscardEscape: {
        const escape = this.state === State.DiscardEscape ? 1 : 0;
        const out = new Uint8Array(frame.length + MAX_BODY + 1 + escape).fill(0x78); // 'x'
        out.set(frame);
        if (escape) out[out.length - 1] = ESC;
        return out;
      }
    }
  }

  /** ESC ] and the digits held go to the terminal; back to ground. */
  private flushOscNumber(terminal: ByteWriter): void {
    terminal.push(ESC, RIGHT_BRACKET);
    terminal.pushAll(this.oscId);
    this.oscId = [];
    this.state = State.Ground;
  }

  private cancel(): void {
    this.bodyLength = 0;
    this.state = State.Ground;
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
    this.state = State.Ground;
    this.oscId = [];
    this.bodyLength = 0;
  }
}

function isTarget(id: number[]): boolean {
  return id.length === OSC_ID_1338.length && id.every((b, idx) => b === OSC_ID_1338[idx]);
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
    for (let i = 0; i < bytes.length; i++) this.put(bytes[i]!); // i < bytes.length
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
