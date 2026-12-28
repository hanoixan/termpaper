/**
 * Managed SSH hosts in a pane (experimental flag `sshHosts`, src-tauri/src/ssh_hosts.rs): a host's first
 * pane asks once whether to show prompt marks over ssh (the answer kept in the user's shells file, changed
 * later in Pane Settings), and a connection that drops (ssh exits with 255) offers Reconnect, which starts
 * the same host again in the same pane.
 */
import { showPaneBar } from '../consent-prompt';
import { isExperimentalEnabled } from '../experimental';
import { invoke } from '../invoke';
import { log, errorKind } from '../log';
import { listShells, shellsChanged, type ShellInfo } from '../shell-picker';

/** ssh's own exit codes for a connection that failed or dropped: 255, and on Windows -1 when the link drops,
 * which arrives as a u32 (portable-pty). */
const SSH_DROPPED: readonly number[] = [255, -1, 4294967295];

/** The SSH host shell a pane started with `reference` (its shell's path), if it is one. @internal Exported for its tests. */
export async function sshShellOf(reference: string | null | undefined): Promise<ShellInfo | null> {
  if (!reference || !isExperimentalEnabled('sshHosts')) return null;
  const shells = await listShells();
  return shells.find((s) => s.path === reference && s.sshHost) ?? null;
}

/** Sets an SSH host's option in the user's shells file, and lists the shells again. */
export async function setSshOption(shell: ShellInfo, key: 'sshMarks' | 'sshTmux', value: boolean): Promise<void> {
  await invoke('set_ssh_host_option', { id: shell.id, key, value });
  shellsChanged();
}

/** What a reconnecting or asking pane needs. */
interface SshPane {
  container: HTMLElement;
  shellPath: string | null;
}

/** A pane started: an SSH host not yet asked about asks whether to show its prompt marks. */
export function sshPaneStarted(pane: SshPane): void {
  sshShellOf(pane.shellPath).then((shell) => {
    if (!shell || shell.sshMarks != null) return;
    const answer = (value: boolean) => {
      setSshOption(shell, 'sshMarks', value).catch((e) => log.warn('ssh', 'Could not keep the answer:', errorKind(e)));
    };
    showPaneBar(pane.container, 'ssh-marks-bar',
      `Show command blocks and prompt marks on ${shell.sshHost}? Termpaper sends its prompt hook to bash at login; nothing is written on ${shell.sshHost}. From the next connection.`,
      [['Yes', () => answer(true)], ['No', () => answer(false)]]);
  }, (e) => log.warn('ssh', 'Could not read the shells:', errorKind(e)));
}

/** A pane's process exited: an SSH host's dropped connection offers Reconnect (`reconnect` restarts the pane in place). */
export function sshPaneExited(pane: SshPane, code: number | null | undefined, reconnect: () => void): void {
  if (code == null || !SSH_DROPPED.includes(code)) return;
  sshShellOf(pane.shellPath).then((shell) => {
    if (!shell) return;
    showPaneBar(pane.container, 'ssh-reconnect-bar', `The connection to ${shell.sshHost} ended.`, [['Reconnect', reconnect]]);
  }, (e) => log.warn('ssh', 'Could not read the shells:', errorKind(e)));
}
