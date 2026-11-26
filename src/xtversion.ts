/**
 * XTVERSION (`CSI > q`, `CSI > 0 q`): the terminal's name and version, answered `DCS > | Termpaper 0.1.0 ST`,
 * as xterm, kitty, WezTerm and foot answer with their own. xterm 5.5 answers nothing; a program that asks
 * (Claude Code does, at start) learns which terminal it is in without reading the environment, which ssh and
 * sudo leave behind. Termpaper names itself only: never the xterm.js it draws with (Claude Code takes an
 * `xterm.js` answer for VS Code's terminal), never another terminal.
 *
 * The device attributes stay xterm's: `CSI c` is answered `CSI ? 1 ; 2 c` and `CSI > c` `CSI > 0 ; 276 ; 0 c`
 * (tests/xtversion.test.ts pins both). On Windows ConPTY passes the program's queries through to the pane and
 * the answers back (the bundled ConPTY's own question at a session's start is answered in Rust: conpty_hello.rs).
 */
import type { IDisposable, Terminal } from '@xterm/xterm';

/**
 * What XTVERSION answers: the name, a space, the version.
 * @internal Exported for its tests.
 */
export const XTVERSION_NAME = `Termpaper ${__APP_VERSION__}`;

/** Answers XTVERSION on `terminal`'s parser, through `reply` (the pane's process's input). */
export function answerXtversion(terminal: Pick<Terminal, 'parser'>, reply: (data: string) => void): IDisposable {
  return terminal.parser.registerCsiHandler({ prefix: '>', final: 'q' }, (params) => {
    // Only Ps 0 (or none) is defined.
    const p = params[0];
    if (params.length > 1 || (p !== undefined && p !== 0)) return true;
    reply(`\x1bP>|${XTVERSION_NAME}\x1b\\`);
    return true;
  });
}
