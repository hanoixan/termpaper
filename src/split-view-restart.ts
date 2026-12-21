/**
 * A pane's shell started again in its place, its id, place, settings and history kept: the default
 * shell in a placeholder whose own failed (Enter), another shell from Pane Settings, and the pane menu's
 * Restart Pane. Each makes a new leaf of the same pane and puts it where the old one was.
 */
import { invoke } from './invoke';
import { spawnCwd } from './layout';
import { errorKind, log, warnWith } from './log';
import { failedPaneNotice } from './failed-pane';
import { spawnSession } from './session';
import { capturePane, paneHistory, restoredLeafOptions, type LeafOptions, type ViewLeaf } from './split-view-types';

/** What a restart needs of the tree (split-view.ts). */
interface RestartHost {
  /** Whether `leaf` is in the tree still. */
  has(leaf: ViewLeaf): boolean;
  createLeaf(sessionId: string, parentContainer: HTMLElement, shellPath: string | null, opts: LeafOptions): ViewLeaf;
  /** `leaf` replaced by `made` in its place, and given the keyboard. */
  replaceLeaf(leaf: ViewLeaf, made: ViewLeaf): void;
}

/** The restarts of one tree's panes, each pane's one at a time. */
export class PaneRestarts {
  constructor(private readonly host: RestartHost) {}

  private readonly startingDefault = new Set<ViewLeaf>();

  /**
   * Enter in a placeholder pane (its shell failed to start): start the
   * default shell in its place, keeping the pane's id, folder and history.
   * If that fails too, the placeholder says so and Enter tries again.
   */
  async startDefaultShell(placeholder: ViewLeaf): Promise<void> {
    if (this.startingDefault.has(placeholder)) return;
    this.startingDefault.add(placeholder);
    try {
      const cwd = spawnCwd(placeholder);
      let sessionId: string;
      try {
        ({ sessionId } = await spawnSession(null, { paneId: placeholder.paneId, cwd, startCwd: placeholder.startCwd, appDefault: true }));
      } catch (e) {
        placeholder.terminal.write(failedPaneNotice(null, e instanceof Error ? e.message : String(e)));
        return;
      }
      // Closed while the shell started: it has no pane.
      if (!this.host.has(placeholder)) {
        invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
        return;
      }
      const history = paneHistory(placeholder);
      this.host.replaceLeaf(placeholder, this.host.createLeaf(sessionId, placeholder.container.parentElement!, null, {
        paneId: placeholder.paneId, startCwd: placeholder.startCwd, cwd: placeholder.cwd, scrollback: history,
        // The command the restore could not type: typed at the default shell's prompt.
        lastCommand: placeholder.lastCommand.command, typeLastCommand: true, history: placeholder.commandHistory.commands,
        background: placeholder.backdrop.background,
      }));
    } finally {
      this.startingDefault.delete(placeholder);
    }
  }

  /** The panes whose shell is being switched or restarted (`restartPane`). */
  private readonly restarting = new Set<ViewLeaf>();

  /**
   * Start `shellPath` in the pane in place of its shell (Pane settings' Shell): in its starting folder
   * (else the folder it was last in; one the shell cannot start in gives the default), running its
   * initial command, with its history kept (`keepHistory`, a restart of its own shell) or cleared. The
   * pane's session ends; its id, settings and place stay. The new pane, or null if the shell could not
   * start (the pane keeps its own and says why) or the pane went meanwhile.
   */
  async restartPane(leaf: ViewLeaf, shellPath: string | null, keepHistory: boolean): Promise<ViewLeaf | null> {
    if (this.restarting.has(leaf)) return null;
    this.restarting.add(leaf);
    try {
      const cwd = spawnCwd(leaf);
      let sessionId: string;
      try {
        ({ sessionId } = await spawnSession(shellPath, { paneId: leaf.paneId, cwd }));
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        leaf.terminal.write(`\r\n\x1b[31mCould not start ${shellPath ?? 'the default shell'}:\x1b[0m ${why}\r\n`);
        return null;
      }
      // Closed while the shell started: it has no pane.
      if (!this.host.has(leaf)) {
        invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
        return null;
      }
      const history = keepHistory ? paneHistory(leaf) : null;
      // Its history cleared: its older rows on disk too, before the new pane (the same id) looks for them.
      if (!keepHistory) await leaf.scrollbackStore?.deleteFile();
      const made = this.host.createLeaf(sessionId, leaf.container.parentElement!, shellPath, {
        // Shown until the shell reports its folder: the pane's, not the one asked for (it may not exist).
        paneId: leaf.paneId, startCwd: leaf.startCwd, command: leaf.initialCommand, runCommand: true, cwd: leaf.cwd, scrollback: history,
        lastCommand: leaf.lastCommand.command, history: leaf.commandHistory.commands, background: leaf.backdrop.background,
      });
      // Its history (none, or the old one marked restored) is saved anew.
      made.outputSinceSnapshot = true;
      this.host.replaceLeaf(leaf, made);
      invoke('close_session', { sessionId: leaf.sessionId }).catch(warnWith('session', 'close_session failed:'));
      return made;
    } finally {
      this.restarting.delete(leaf);
    }
  }

  /**
   * The pane menu's Restart Pane: the pane's process ends, whatever runs in it (not asked), and its shell
   * starts again with what a restart of the app keeps of the pane, by the same path (`capturePane`, then
   * `restoredLeafOptions` as `buildLayout`): its id, place, shell, settings and background, its folder, its
   * buffer above the new prompt, its last command typed and its previous commands. The new pane, or null if
   * the shell could not start (the pane keeps its own and says why) or the pane went meanwhile.
   */
  async restorePane(leaf: ViewLeaf): Promise<ViewLeaf | null> {
    if (this.restarting.has(leaf)) return null;
    this.restarting.add(leaf);
    try {
      const saved = capturePane(leaf);
      let sessionId: string;
      try {
        // As a restore spawns it (TabManager.restoreTabs).
        ({ sessionId } = await spawnSession(saved.shell, { paneId: saved.id, cwd: spawnCwd(saved), startCwd: saved.startCwd, command: saved.command }));
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        leaf.terminal.write(`\r\n\x1b[31mCould not restart ${saved.shell ?? 'the default shell'}:\x1b[0m ${why}\r\n`);
        return null;
      }
      // Closed while the shell started: it has no pane.
      if (!this.host.has(leaf)) {
        invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
        return null;
      }
      // As saved now: what the pane had until its process ends, and the commands it ran meanwhile.
      const pane = capturePane(leaf);
      let scrollback: string | null = null;
      try {
        scrollback = paneHistory(leaf);
      } catch (e) {
        log.warn('split', 'Could not serialize the pane to restart:', errorKind(e));
      }
      const made = this.host.createLeaf(sessionId, leaf.container.parentElement!, pane.shell, restoredLeafOptions(pane, { sessionId }, scrollback, true));
      // Its history (the old one marked restored) is saved anew.
      made.outputSinceSnapshot = true;
      const old = leaf.sessionId;
      // A placeholder (its shell failed to start) has no session to end.
      const live = leaf.keptScrollback === undefined;
      this.host.replaceLeaf(leaf, made);
      if (live) invoke('close_session', { sessionId: old }).catch(warnWith('session', 'close_session failed:'));
      return made;
    } finally {
      this.restarting.delete(leaf);
    }
  }
}
