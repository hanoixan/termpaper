/**
 * Termpaper: whether a wheel over the terminal becomes arrow keys for the program (alternate scroll).
 *
 * Only over a buffer with no scrollback (the alternate screen, or a terminal made without any), which the
 * wheel cannot scroll, and only where the program does not take mouse reports (with them on, the wheel goes as
 * reports, and this is never asked). Never when the program turned alternate scroll off (DECRST 1007), nor
 * when it turned the mouse off on the alternate screen without asking for alternate scroll after: tmux does at
 * its start (`mouse off`, its default), and it hands every key on to the program in its pane, which may be a
 * shell at its prompt (the wheel walked its history) or a command reading the terminal line by line (the
 * line discipline echoed the keys, `^[[A`). A pager that says nothing of the mouse (less, man) still scrolls.
 */
export interface IAlternateScrollState {
  /** The buffer shown has scrollback (the normal buffer, as made): the wheel scrolls it instead. */
  readonly hasScrollback: boolean;
  /** DECSET 1007 (on by default). */
  readonly alternateScroll: boolean;
  /** The program turned the mouse off on the alternate screen (IDecPrivateModes.mouseDeclined). */
  readonly mouseDeclined: boolean;
}

export function wheelSendsArrows(state: IAlternateScrollState): boolean {
  return !state.hasScrollback && state.alternateScroll && !state.mouseDeclined;
}
