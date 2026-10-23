/**
 * Restoring panes whose shell fails to start. Each pane is started on its
 * own: one that fails becomes a placeholder saying what failed, where Enter
 * starts the default shell, and the rest of the window restores as saved.
 */

import type { PaneLayout } from './layout';
import type { SpawnedSession } from './session';
import { nth } from './bounds';

/** Why a pane's shell did not start. */
export interface SpawnFailure {
  shell: string | null;
  error: string;
}

/** A pane's session, or, with `failed`, a placeholder id that names no session. */
export type PaneSession = SpawnedSession & { failed?: SpawnFailure };

/** Start every pane's shell; the result has every pane, by pane id. */
export async function spawnPanes(
  panes: PaneLayout[],
  spawn: (pane: PaneLayout) => Promise<SpawnedSession>,
): Promise<Map<string, PaneSession>> {
  const settled = await Promise.allSettled(panes.map(spawn));
  return new Map(panes.map((pane, i): [string, PaneSession] => {
    const result = nth(settled, i);
    if (result.status === 'fulfilled') return [pane.id, result.value];
    const reason: unknown = result.reason;
    const error = reason instanceof Error ? reason.message : String(reason);
    return [pane.id, { sessionId: `failed-${crypto.randomUUID()}`, failed: { shell: pane.shell, error } }];
  }));
}

/** What a placeholder pane shows. */
export function failedPaneNotice(shell: string | null, error: string): string {
  const what = shell ?? 'the default shell';
  return `\r\n\x1b[31mCould not start ${what}:\x1b[0m ${error}\r\n\r\nEnter: start the default shell\r\n`;
}

/** Input that is the Enter key alone. */
export function isEnter(data: string): boolean {
  return data === '\r';
}
