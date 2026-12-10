/**
 * Settings' Clipboard section: the question before a multi-line paste (paste-warning.ts), whose a
 * Shift+right click is (pane-right-click.ts), and OSC 52. Copy's and Paste's keys are Settings > Keyboard's.
 */
import type { SectionContext } from '../settings-rows';

export function buildClipboardSection({ rows }: SectionContext): void {
  const clipboard = rows.addGroup('clipboard', 'Clipboard');
  rows.addCheckbox(clipboard, 'warnMultiLinePaste', 'Warn before a multi-line paste');
  rows.addHint(clipboard, 'Asks first when the program has not asked for bracketed paste, so each line would run as it is pasted.');
  rows.addCheckbox(clipboard, 'shiftRightClickToProgram', 'Shift+right-click goes to the program');
  rows.addHint(clipboard, "On: Shift+right-click in a pane's text is the program's. On the pane bar it still opens the pane menu.");
  rows.addCheckbox(clipboard, 'programsSetClipboard', 'Programs may set the clipboard');
  rows.addHint(clipboard, 'On: a program may put text on the clipboard (OSC 52), as tmux and Neovim do. It may never read it.');
}
