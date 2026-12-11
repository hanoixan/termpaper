/**
 * A pane's session: starting its shell, and what the pane starts with.
 */
import { invoke } from './invoke';
import { getSettings } from './settings';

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
  /** What the app had to say of a `termpaper -w` request (its folder was gone, say): shown in the pane. */
  notice?: string;
  /** A launcher's `--hold`: the pane stays when its command ends, whatever its status. */
  hold?: boolean;
}

interface PaneSpawn {
  paneId: string;
  /** Folder to start in. */
  cwd?: string | null;
  startCwd?: string | null;
  command?: string | null;
  /** A `termpaper -w`/`-W` request this window was opened for: the pane runs it instead of `shell`. */
  spawn?: string | null;
  /** With no `shell`: the app's own default (the first listed), not Settings' Default shell. */
  appDefault?: boolean;
}

/**
 * Start a shell for a pane. With no `shell` (the default shell), Settings' Default shell when one is
 * set; a `termpaper -w`/`-W` request's shell is its caller's.
 */
export async function spawnSession(shell: string | null, pane: PaneSpawn): Promise<SpawnedSession> {
  const chosen = shell ?? (pane.spawn || pane.appDefault ? null : getSettings().defaultShell || null);
  const result = await invoke<{ session_id: string; notice?: string | null; hold?: boolean }>('create_session', {
    shell: chosen,
    cwd: pane.cwd ?? null,
    paneId: pane.paneId,
    spawn: pane.spawn ?? null,
  });
  return {
    sessionId: result.session_id,
    ...(result.notice ? { notice: result.notice } : {}),
    ...(result.hold ? { hold: true } : {}),
  };
}
