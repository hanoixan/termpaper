/**
 * Whether `data`, all of it, is one of the answers xterm sends a program for its queries: a cursor position
 * report (CSI r;c R, CSI ? r;c R), a status report (CSI n), device attributes (CSI ? c, CSI > c), a mode
 * report (DECRQM's CSI $ y), a window report (CSI t), the keyboard flags (CSI ? u), or a DCS or OSC reply.
 * A key typed comes with its keydown, so a caller checks only what it was not typed.
 */
export function isTerminalReply(data: string): boolean {
  return REPLY.test(data);
}

const REPLY = new RegExp(
  '^(?:' + [
    '\\x1b\\[\\??\\d+;\\d+(?:;\\d+)?R',
    '\\x1b\\[\\??[\\d;]*n',
    '\\x1b\\[[?>][\\d;]*c',
    '\\x1b\\[\\??\\d+;\\d+\\$y',
    '\\x1b\\[\\d+(?:;\\d+)*t',
    '\\x1b\\[\\?\\d+u',
    '\\x1bP[^\\x1b]*\\x1b\\\\',
    '\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)',
  ].join('|') + ')+$',
);
