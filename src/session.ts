/**
 * A pane's session: starting its shell, and what the pane starts with.
 */
import { invoke } from '@tauri-apps/api/core';

/** What a pane starts with, kept with it and changed in its Pane settings: applied when it next starts. */
export interface PaneMeta {
  shellPath: string | null;
  /** Folder the pane is configured to start in, or null for the default. */
  startCwd: string | null;
  /** Command typed into the shell when the pane starts, or null. */
  initialCommand: string | null;
}

export interface SpawnedSession {
  sessionId: string;
}

export interface PaneSpawn {
  paneId: string;
  /** Folder to start in. */
  cwd?: string | null;
  startCwd?: string | null;
  command?: string | null;
}

/** Start a shell for a pane. */
export async function spawnSession(shell: string | null, pane: PaneSpawn): Promise<SpawnedSession> {
  const result = await invoke<{ session_id: string }>('create_session', {
    shell,
    cwd: pane.cwd ?? null,
    paneId: pane.paneId,
  });
  return { sessionId: result.session_id };
}
