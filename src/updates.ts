/**
 * Updates (src-tauri/src/updates.rs): whether a later Termpaper is out on GitHub's releases, and installing
 * it. A copy updates itself where the updater installs its updates (`installed`): Windows' per-user
 * installer, a Linux AppImage, a macOS app in Applications. A .deb, an .rpm or a Flatpak is updated by its
 * package manager, and Settings says so; a dev build, the MSI's copy or an app outside Applications says
 * where its updates come from.
 *
 * The first window checks once, a while after the start, when Settings' "Check for updates at start" is
 * on; an update found marks the gear and shows in Settings' Updates, where "Check now" asks again and
 * "Install and restart" installs it. Installing saves every window first: Termpaper comes back with them.
 * A newer program installed over the running one (a package's upgrade, an app replaced in Applications)
 * marks the gear too, and Settings offers "Restart", which comes back with the windows the same way.
 */
import { invoke } from './invoke';
import { log } from './log';

/** How a copy was installed (updates.rs `Kind`). */
export type InstallKind = 'nsis' | 'appimage' | 'deb' | 'rpm' | 'flatpak' | 'app' | 'none';

/** What this copy is (update_status). */
export interface UpdateStatus {
  version: string;
  /** The updater installs this copy's updates. */
  installed: boolean;
  /** This platform has installers (Windows, Linux, macOS). */
  supported: boolean;
  kind: InstallKind;
  /** 'windows', 'linux' or 'macos'. */
  os: string;
  /** A newer program has been installed over this run's: a restart runs it. */
  restart: boolean;
}

/** A later version (update_check). */
interface AvailableUpdate {
  version: string;
  notes: string | null;
}

type UpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'current' }
  | { kind: 'available'; update: AvailableUpdate }
  | { kind: 'installing'; update: AvailableUpdate }
  | { kind: 'restarting' }
  | { kind: 'failed'; why: string };

/** How long after the start the first window checks: the start's own work first. */
export const START_CHECK_DELAY_MS = 15000;

/** What every window hears once a newer program has been installed over this one (updates.rs `REPLACED_EVENT`). */
export const UPDATE_REPLACED_EVENT = 'update-replaced';

/** What Settings' Updates says, and its button: none, Check now, Install and restart, or Restart. */
interface UpdateView {
  text: string;
  button: 'check' | 'install' | 'restart' | null;
  busy: boolean;
  /** Settings shows its Updates section: on a platform with installers. */
  shown: boolean;
  /** The gear has its dot: an update to install, or a newer program to restart into. */
  marked: boolean;
}

/**
 * The Updates row for `state`, in a copy that is `status`.
 * @internal Exported for its tests.
 */
export function describeUpdate(state: UpdateState, status: UpdateStatus | null): UpdateView {
  if (!status || !status.supported) return { text: '', button: null, busy: false, shown: false, marked: false };
  const row = rowFor(state, status);
  return { ...row, shown: true, marked: row.button === 'restart' || (row.button === 'install' && !row.busy) };
}

/** Where a copy the updater does not update gets its updates, by how it was installed. */
function updatesComeFrom(status: UpdateStatus): string {
  switch (status.kind) {
    case 'deb':
      return 'This copy is a .deb package: install a later release\'s .deb (apt or dpkg) to update it.';
    case 'rpm':
      return 'This copy is an RPM package: install a later release\'s .rpm (dnf, zypper or rpm -U) to update it.';
    case 'flatpak':
      return 'This copy is a Flatpak: install a later release\'s .flatpak (flatpak install --reinstall) to update it.';
    default:
      if (status.os === 'macos') return 'This copy updates itself once it is in Applications.';
      return 'Updates come with the installer: this copy was not installed by it.';
  }
}

function rowFor(state: UpdateState, status: UpdateStatus): Omit<UpdateView, 'shown' | 'marked'> {
  if (state.kind === 'restarting') return { text: 'Restarting: Termpaper comes back with its windows.', button: 'restart', busy: true };
  // The updater's own install replaces the program too: it restarts by itself.
  if (state.kind === 'installing') {
    return { text: `Installing ${state.update.version}: Termpaper restarts with its windows.`, button: 'install', busy: true };
  }
  if (status.restart) {
    if (state.kind === 'failed') return { text: `Could not restart: ${state.why}`, button: 'restart', busy: false };
    return { text: 'Termpaper was updated or reinstalled: restart to use it (your windows come back).', button: 'restart', busy: false };
  }
  if (!status.installed) {
    return { text: `Version ${status.version}. ${updatesComeFrom(status)}`, button: null, busy: false };
  }
  switch (state.kind) {
    case 'idle':
      return { text: `Version ${status.version}.`, button: 'check', busy: false };
    case 'checking':
      return { text: 'Checking for updates…', button: 'check', busy: true };
    case 'current':
      return { text: `Version ${status.version} is the latest.`, button: 'check', busy: false };
    case 'available':
      return { text: `Version ${state.update.version} is available (this is ${status.version}).`, button: 'install', busy: false };
    case 'failed':
      return { text: `Could not check for updates: ${state.why}`, button: 'check', busy: false };
  }
}

/** Whether the first window checks at the start: Settings has it on, in a copy that updates itself, outside a self-test. */
/**
 * The windows a restart or an update brings back (update_restore's ids), or null for a start as usual: no
 * restore mark, or one of no windows (only the launch window was open, which then shows again).
 */
export function windowsBack(ids: string[] | null): string[] | null {
  return ids && ids.length > 0 ? ids : null;
}

export function checksAtStart(o: { setting: boolean; installed: boolean; firstWindow: boolean; selfTest: boolean }): boolean {
  return o.setting && o.installed && o.firstWindow && !o.selfTest;
}

const why = (e: unknown) => (typeof e === 'string' ? e : e instanceof Error ? e.message : String(e));

/** This window's view of updates: its state, told to whoever shows it. */
export class Updates {
  private state: UpdateState = { kind: 'idle' };
  private status: UpdateStatus | null = null;
  private listeners: ((view: UpdateView, state: UpdateState) => void)[] = [];

  constructor(private call: typeof invoke = invoke) {}

  /** Calls `fn` now and at each change. */
  onChange(fn: (view: UpdateView, state: UpdateState) => void): void {
    this.listeners.push(fn);
    fn(describeUpdate(this.state, this.status), this.state);
  }

  private set(state: UpdateState): void {
    this.state = state;
    const view = describeUpdate(state, this.status);
    for (const fn of this.listeners) fn(view, state);
  }

  /** What this copy is; asked once (`again`: asked again, for a newer program installed meanwhile). */
  async loadStatus(again = false): Promise<UpdateStatus> {
    if (!this.status || again) {
      this.status = await this.call<UpdateStatus>('update_status');
      this.set(this.state);
    }
    return this.status;
  }

  /** Asks whether a later version is out. `quiet`: a failure only logged (the check at start). */
  async check(quiet = false): Promise<void> {
    if (this.state.kind === 'checking' || this.state.kind === 'installing' || this.state.kind === 'restarting') return;
    const status = await this.loadStatus();
    if (!status.installed) return;
    this.set({ kind: 'checking' });
    try {
      const update = await this.call<AvailableUpdate | null>('update_check');
      this.set(update ? { kind: 'available', update } : { kind: 'current' });
    } catch (e) {
      // Offline, or the releases not public yet: said in Settings when asked there, else only logged.
      log.info('update', 'The check for updates failed:', why(e));
      this.set(quiet ? { kind: 'idle' } : { kind: 'failed', why: why(e) });
    }
  }

  /** Installs the update found: the app ends here when it works. */
  async install(): Promise<void> {
    if (this.state.kind !== 'available') return;
    const { update } = this.state;
    this.set({ kind: 'installing', update });
    try {
      await this.call('update_install');
    } catch (e) {
      log.warn('update', 'The update could not be installed:', why(e));
      this.set({ kind: 'failed', why: why(e) });
    }
  }

  /** Starts the newer program installed over this one: the app ends here when it works. */
  async restart(): Promise<void> {
    if (!this.status?.restart || this.state.kind === 'restarting') return;
    this.set({ kind: 'restarting' });
    try {
      await this.call('update_restart');
    } catch (e) {
      log.warn('update', 'Termpaper could not restart:', why(e));
      this.set({ kind: 'failed', why: why(e) });
    }
  }
}
