/** The parts of a pane its process exiting touches. */
export interface ExitingPane {
  sessionId: string;
  protocol: { processExited(): void };
  terminal: { write(data: string): void };
}

/** Sessions whose process has exited; input and resizes for them go nowhere. */
const exited = new Set<string>();

export function hasExited(sessionId: string): boolean {
  return exited.has(sessionId);
}

/** What a kept pane shows: the exit code, or just that it exited if unknown. */
export function exitNotice(code: number | null | undefined): string {
  return code == null ? '\r\n[Process exited]\r\n' : `\r\n[Process exited with code ${code}]\r\n`;
}

/**
 * A pane's process exited with `code` (null or undefined if unknown). Its
 * handshake scopes end; then code 0 closes the pane through `closePane`, the
 * way the user closes it, and any other code keeps it with a notice.
 */
export function paneExited(pane: ExitingPane, code: number | null | undefined, closePane: () => void): void {
  exited.add(pane.sessionId);
  pane.protocol.processExited();
  if (code === 0) {
    closePane();
  } else {
    pane.terminal.write(exitNotice(code));
  }
}
