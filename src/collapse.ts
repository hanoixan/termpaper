/**
 * Prompt marks and collapsing rows (spec 1.3, 3). A prompt mark means the
 * foreground program is done: Termpaper ends its output-only scopes there and
 * deletes the blank rows removed items left (RowCollapse, Task 5).
 */

/** OSC idents and the data that make a prompt mark: OSC 133;A, any OSC 7, OSC 9;9 (RFC 9.4). */
export const PROMPT_MARKS: ReadonlyArray<readonly [number, (data: string) => boolean]> = [
  [133, (data) => data.startsWith('A')],
  [7, () => true],
  [9, (data) => data.startsWith('9;')],
];

export interface OscParserLike {
  registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void };
}

/**
 * Calls `fn` at every prompt mark, at its place in the stream. Returning false
 * lets the pane's other handlers (titles, the working directory) see the mark too.
 */
export function onPromptMark(parser: OscParserLike, fn: () => void): { dispose(): void } {
  const handlers = PROMPT_MARKS.map(([ident, test]) =>
    parser.registerOscHandler(ident, (data) => {
      if (test(data)) fn();
      return false;
    }));
  return { dispose: () => handlers.forEach((h) => h.dispose()) };
}
