/**
 * OSC 52: a program sets the clipboard (`ESC ] 52 ; Pc ; Pd ST`, Pd the text in base64), as tmux, Neovim and
 * programs over SSH do, unless Settings' "Programs may set the clipboard" is off (it is on by default: a paste
 * carries no control characters, vendor/xterm PATCHES.md 27, so text set so cannot break out of bracketed paste).
 * Setting only: a read (`Pd` of `?`), which would hand the clipboard's text to whatever runs in the pane, is refused, and answered with nothing. The text goes to the system clipboard through
 * Termpaper's own command (clipboard.ts), never the engine's API; where the program names the primary selection
 * (`p` in Pc) it goes there too, on Linux, the one platform that has one. Elsewhere every target is the
 * clipboard. Text past OSC52_MAX_BYTES, or that is not base64, sets nothing.
 */
import type { Terminal } from '@xterm/xterm';
import { log } from './log';

/**
 * The most text an OSC 52 sets (1 MiB, as UTF-8): more sets nothing.
 * @internal Exported for its tests.
 */
export const OSC52_MAX_BYTES = 1 << 20;

/** What an OSC 52 asks: text for the clipboard and the primary selection, a read, or nothing it can do. */
type Osc52 =
  | { kind: 'set'; text: string; clipboard: boolean; primary: boolean }
  | { kind: 'read' }
  | { kind: 'refused'; why: string };

/**
 * An OSC 52's data (after `52;`), for a platform with a primary selection or not.
 * @internal Exported for its tests.
 */
export function parseOsc52(data: string, hasPrimary: boolean): Osc52 {
  const semi = data.indexOf(';');
  if (semi < 0) return { kind: 'refused', why: 'no ; after the selection' };
  const targets = data.slice(0, semi);
  const payload = data.slice(semi + 1);
  if (payload === '?') return { kind: 'read' };
  // Pc: c clipboard, p primary, q secondary, s selection, 0-7 cut buffers; none is s 0, the clipboard here.
  if (!/^[cpqs0-7]*$/.test(targets)) return { kind: 'refused', why: `unknown selection ${JSON.stringify(targets.slice(0, 16))}` };
  // Base64 is 4 characters for each 3 bytes: a longer one is over the limit before it is decoded.
  if (payload.length > Math.ceil(OSC52_MAX_BYTES / 3) * 4 + 4) return { kind: 'refused', why: `over ${OSC52_MAX_BYTES >> 20} MiB` };
  const clean = payload.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) return { kind: 'refused', why: 'not base64' };
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
  } catch {
    return { kind: 'refused', why: 'not base64' };
  }
  if (bytes.length > OSC52_MAX_BYTES) return { kind: 'refused', why: `over ${OSC52_MAX_BYTES >> 20} MiB` };
  // Malformed UTF-8 becomes U+FFFD, as a paste of it would.
  const text = new TextDecoder().decode(bytes);
  const primary = hasPrimary && targets.includes('p');
  const clipboard = !hasPrimary || targets === '' || /[cqs0-7]/.test(targets);
  return { kind: 'set', text, clipboard, primary };
}

/** Where an OSC 52's text goes. */
interface Osc52Sink {
  /** Settings' "Programs may set the clipboard": off, a set is refused (and said once in the log). */
  allowed(): boolean;
  clipboard(text: string): void;
  primary(text: string): void;
  /** Linux: the primary selection is there. */
  hasPrimary(): boolean;
}

/** OSC 52 in `terminal`'s output, until it is disposed. */
export function wireOsc52(terminal: Pick<Terminal, 'parser'>, sink: Osc52Sink): { dispose(): void } {
  let saidOff = false;
  return terminal.parser.registerOscHandler(52, (data) => {
    const asked = parseOsc52(data, sink.hasPrimary());
    if (asked.kind === 'set' && !sink.allowed()) {
      if (!saidOff) log.warn('clipboard', "a program asked to set the clipboard (OSC 52): refused (Settings' Programs may set the clipboard is off)");
      saidOff = true;
    } else if (asked.kind === 'read') {
      log.warn('clipboard', 'a program asked to read the clipboard (OSC 52): refused');
    } else if (asked.kind === 'refused') {
      log.warn('clipboard', `a program's clipboard text (OSC 52) was not set: ${asked.why}`);
    } else {
      if (asked.clipboard) sink.clipboard(asked.text);
      if (asked.primary) sink.primary(asked.text);
    }
    return true;
  });
}
