/**
 * Updates (src-tauri/src/updates.rs): whether a later Termpaper is out on GitHub's releases, and installing
 * it. Only a copy the installer installed updates itself (`installed`); a dev build or the MSI's shows that
 * the installer brings its updates instead.
 *
 * The first window checks once, a while after the start, when Settings' "Check for updates at start" is
 * on; an update found marks the gear and shows in Settings' Updates, where "Check now" asks again and
 * "Install and restart" installs it. Installing saves every window first: Termpaper comes back with them.
 */
import { invoke } from './invoke';
import { log } from './log';

/** What this copy is (update_status). */
export interface UpdateStatus {
  version: string;
  installed: boolean;
  /** This platform has an installer whose updates the updater installs (Windows, for now). */
  supported: boolean;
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
  | { kind: 'failed'; why: string };

/** How long after the start the first window checks: the start's own work first. */
export const START_CHECK_DELAY_MS = 15000;

/** What Settings' Updates says, and its button: none, Check now, or Install and restart. */
interface UpdateView {
  text: string;
  button: 'check' | 'install' | null;
  busy: boolean;
  /** Settings shows its Updates section: on a platform the updater supports. */
  shown: boolean;
}

/**
 * The Updates row for `state`, in a copy that is `status`.
 * @internal Exported for its tests.
 */
export function describeUpdate(state: UpdateState, status: UpdateStatus | null): UpdateView {
  if (!status || !status.supported) return { text: '', button: null, busy: false, shown: false };
  return { ...rowFor(state, status), shown: true };
}

function rowFor(state: UpdateState, status: UpdateStatus): Omit<UpdateView, 'shown'> {
  if (!status.installed) {
    return { text: `Version ${status.version}. Updates come with the installer: this copy was not installed by it.`, button: null, busy: false };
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
    case 'installing':
      return { text: `Installing ${state.update.version}: Termpaper restarts with its windows.`, button: 'install', busy: true };
    case 'failed':
      return { text: `Could not check for updates: ${state.why}`, button: 'check', busy: false };
  }
}

/** Whether the first window checks at the start: Settings has it on, in a copy that updates itself, outside a self-test. */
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

  /** What this copy is; asked once. */
  async loadStatus(): Promise<UpdateStatus> {
    if (!this.status) {
      this.status = await this.call<UpdateStatus>('update_status');
      this.set(this.state);
    }
    return this.status;
  }

  /** Asks whether a later version is out. `quiet`: a failure only logged (the check at start). */
  async check(quiet = false): Promise<void> {
    if (this.state.kind === 'checking' || this.state.kind === 'installing') return;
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
}
