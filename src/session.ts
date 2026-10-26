/**
 * A pane's session: starting its shell, and what the pane starts with.
 */
import { invoke } from './invoke';

/** What a pane starts with, kept with it and changed in its Pane settings: applied when it next starts. */
export interface PaneMeta {
  shellPath: string | null;
  /** Folder the pane is configured to start in, or null for the default. */
  startCwd: string | null;
  /** Command typed into the shell when the pane starts, or null. */
  initialCommand: string | null;
  /**
   * The starting folder was set or changed in Pane settings since the pane started: its next start is
   * there, not in the folder it was last in (the pane is saved without that). Once.
   */
  startCwdChanged?: boolean;
}

export interface SpawnedSession {
  sessionId: string;
  /** What the app had to say of a `termpaper -w` request (its folder was gone, say): shown in the pane. */
  notice?: string;
}

interface PaneSpawn {
  paneId: string;
  /** Folder to start in. */
  cwd?: string | null;
  startCwd?: string | null;
  command?: string | null;
  /** A `termpaper -w`/`-W` request this window was opened for: the pane runs it instead of `shell`. */
  spawn?: string | null;
}

/** Start a shell for a pane. */
export async function spawnSession(shell: string | null, pane: PaneSpawn): Promise<SpawnedSession> {
  const result = await invoke<{ session_id: string; notice?: string | null }>('create_session', {
    shell,
    cwd: pane.cwd ?? null,
    paneId: pane.paneId,
    spawn: pane.spawn ?? null,
  });
  return { sessionId: result.session_id, ...(result.notice ? { notice: result.notice } : {}) };
}
