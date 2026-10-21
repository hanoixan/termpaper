/** The parts of a pane its process exiting touches. */
export interface ExitingPane {
  sessionId: string;
  protocol: { processExited(): void };
  /** xterm's: `callback` runs once this write, and all before it, are parsed. */
  terminal: { write(data: string, callback?: () => void): void };
}

/** Sessions whose process has exited, with its code (null if unknown); input and resizes for them go nowhere. */
const exited = new Map<string, number | null>();

export function hasExited(sessionId: string): boolean {
  return exited.has(sessionId);
}

/** Its pane is gone: nothing more is asked about the session. */
export function forgetExited(sessionId: string): void {
  exited.delete(sessionId);
}

/** How a session's process exited: its code, null if unknown, undefined if it has not. */
export function exitCode(sessionId: string): number | null | undefined {
  return exited.get(sessionId);
}

/**
 * A pane with no process: its shell failed to start, or (with `code`) it
 * exited before the pane was torn off to this window. Input and resizes go nowhere.
 */
export function markExited(sessionId: string, code: number | null = null): void {
  exited.set(sessionId, code);
}

/** What a kept pane shows: the exit code, or just that it exited if unknown. */
export function exitNotice(code: number | null | undefined): string {
  return code == null ? '\r\n[Process exited]\r\n' : `\r\n[Process exited with code ${code}]\r\n`;
}

/**
 * A pane's process exited with `code` (null or undefined if unknown). Input
 * stops at once. Once xterm has parsed the output already written (so final
 * title and folder reports land), its handshake scopes end; then code 0
 * closes the pane through `closePane`, the way the user closes it, and any
 * other code keeps it with a notice.
 */
export function paneExited(pane: ExitingPane, code: number | null | undefined, closePane: () => void): void {
  exited.set(pane.sessionId, code ?? null);
  pane.terminal.write('', () => {
    pane.protocol.processExited();
    if (code === 0) {
      closePane();
    } else {
      pane.terminal.write(exitNotice(code));
    }
  });
}
