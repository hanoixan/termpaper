/**
 * Waiting on conditions instead of fixed sleeps: `until` polls a condition
 * and fails with what it waited for; `bufferText` and `matchIn` read a
 * terminal's buffer as logical lines (wrapped rows joined).
 */

/** The buffer as a terminal reads it: its parts of the API this needs. */
interface BufferSource {
  buffer: { active: { length: number; getLine(i: number): { isWrapped: boolean; translateToString(trim?: boolean): string } | undefined } };
}

/** The whole buffer (scrollback and screen), one logical line per line: wrapped rows joined. */
export function bufferText(t: BufferSource): string {
  const b = t.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < b.length; i++) {
    const line = b.getLine(i);
    const text = line?.translateToString(true) ?? '';
    if (line?.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.join('\n');
}

/** @internal Exported for its tests. */
export function matchIn(t: BufferSource, re: RegExp): RegExpMatchArray | null {
  return bufferText(t).match(re);
}

/** Resolves after `ms`. */
/**
 * What follows the last line that ends with `marker` (the line an `echo marker` printed), or null. The line
 * need not be the marker alone: ConPTY's repaint may flag its row as wrapped, and the buffer text then joins
 * it onto the row above (`bufferText`); it still ends its line. The command that echoes it (`echo marker& ...`)
 * does not end there.
 */
export function textAfterMarker(text: string, marker: string): string | null {
  let at = -1;
  for (let i = text.indexOf(marker); i >= 0; i = text.indexOf(marker, i + 1)) {
    const end = i + marker.length;
    if (end === text.length || text[end] === '\n') at = end;
  }
  return at < 0 ? null : text.slice(at + 1);
}

export const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * The first truthy value `test` gives, polled every `every` ms; rejects after
 * `ms` with "timed out waiting for <what>".
 */
export async function until<T>(test: () => T | Promise<T>, what: string, ms = 10000, every = 50): Promise<NonNullable<T>> {
  const end = performance.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value as NonNullable<T>;
    if (performance.now() >= end) throw new Error(`timed out waiting for ${what} (${ms} ms)`);
    await pause(every);
  }
}
