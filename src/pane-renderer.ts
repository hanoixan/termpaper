/**
 * One pane's renderer: the WebGL addon while it works, kept alive across lost
 * contexts, given up for the DOM renderer when it keeps failing.
 *
 * A WebGL context is lost on a GPU reset or driver update, sleep and resume,
 * docking, or when the webview holds more than about 16 (the oldest goes
 * first). The vendored addon waits 3 s for the browser to restore it before
 * firing onContextLoss (vendor/xterm/addon-webgl/WebglRenderer.ts); a context
 * restored in that time recovers by itself. After onContextLoss the addon is
 * disposed, which puts xterm's DOM renderer in its place so the text shows at
 * once, and a new addon is made with the same transparent background and
 * texture provider. Canvas textures live in the addon's TextureRenderer and
 * are uploaded when first drawn, so a new addon uploads every canvas again;
 * `reupload` asks for that draw (the provider's change: every cell's model is
 * cleared and the viewport redrawn).
 *
 * A loss is a failure when the addon lost was made while recovering (after an
 * earlier loss) and had not lasted STABLE_MS, or when an addon cannot be made
 * at all. After MAX_FAILURES in a row the pane keeps the DOM renderer until it
 * is recreated: its canvas cells show the text the program wrote under them.
 *
 * Panes in hidden tabs release their context (`release`) and get a new one
 * when shown (`restore`), so hidden tabs never count against the limit.
 */

/** What the controller needs of a WebGL addon (the vendored WebglAddon). */
export interface RendererAddon<P = unknown> {
  onContextLoss(listener: () => void): { dispose(): void };
  setTransparentBackground(on: boolean): void;
  setTextureProvider(provider: P | undefined): void;
  dispose(): void;
}

export interface PaneRendererDeps<P> {
  /** Make a WebGL addon and load it into the terminal; throws when it cannot (no WebGL2 context). */
  create(): RendererAddon<P>;
  /** A new addon has no textures: have every canvas uploaded again on its next draw. */
  reupload?(): void;
  /** Told when the renderer changes, for the log. */
  changed?(mode: RendererMode, why: string): void;
}

/** webgl: an addon (or one on its way after a loss); released: hidden, no context; dom: given up; disposed. */
export type RendererMode = 'webgl' | 'released' | 'dom' | 'disposed';

/** Failures in a row before the pane keeps the DOM renderer. */
export const MAX_FAILURES = 3;
/**
 * How long a new addon must last before its failures are forgotten. Longer
 * than the addon's 3 s wait before onContextLoss, so a context taken by
 * another pane's new one (over the limit) counts against this pane.
 */
export const STABLE_MS = 10_000;

/** The wait before the next addon, after `failures` failures in a row. */
export function retryDelay(failures: number): number {
  return failures === 0 ? 0 : 1000 * 2 ** (failures - 1);
}

export class PaneRenderer<P = unknown> {
  private _mode: RendererMode = 'webgl';
  private _failures = 0;
  private addon: RendererAddon<P> | null = null;
  private lossSub: { dispose(): void } | null = null;
  private provider: P | undefined;
  private transparent: boolean;
  /** After a loss, until an addon lasts STABLE_MS. */
  private recovering = false;
  private stable = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: PaneRendererDeps<P>, options: { transparent: boolean }) {
    this.transparent = options.transparent;
    this.attach('created');
  }

  get mode(): RendererMode {
    return this._mode;
  }

  get failures(): number {
    return this._failures;
  }

  /** The current addon, null while there is none (released, recovering, DOM). */
  get current(): RendererAddon<P> | null {
    return this.addon;
  }

  setTransparentBackground(on: boolean): void {
    this.transparent = on;
    this.addon?.setTransparentBackground(on);
  }

  setTextureProvider(provider: P | undefined): void {
    this.provider = provider;
    this.addon?.setTextureProvider(provider);
  }

  /** The pane's tab is hidden: give the context back. */
  release(): void {
    if (this._mode !== 'webgl') return;
    this.cancelTimers();
    this.detach();
    this._mode = 'released';
    this.deps.changed?.('released', 'hidden');
  }

  /** The pane's tab is shown: a new addon, its textures uploaded again. */
  restore(): void {
    if (this._mode !== 'released') return;
    this._mode = 'webgl';
    this.attach('shown');
  }

  dispose(): void {
    this.cancelTimers();
    this.detach();
    this._mode = 'disposed';
  }

  private attach(why: string): void {
    let addon: RendererAddon<P>;
    try {
      addon = this.deps.create();
    } catch {
      this.fail(`${why}: could not make a WebGL context`);
      return;
    }
    this.addon = addon;
    addon.setTransparentBackground(this.transparent);
    addon.setTextureProvider(this.provider);
    this.lossSub = addon.onContextLoss(() => this.lost());
    this.stable = false;
    this.stableTimer = setTimeout(() => {
      this.stableTimer = null;
      this.stable = true;
      this.recovering = false;
      this._failures = 0;
    }, STABLE_MS);
    this.deps.reupload?.();
    this.deps.changed?.('webgl', why);
  }

  private lost(): void {
    const failed = this.recovering && !this.stable;
    this.cancelTimers();
    this.detach();
    this.recovering = true;
    if (failed) this.fail('context lost again');
    else this.schedule('context lost');
  }

  private fail(why: string): void {
    this._failures++;
    if (this._failures >= MAX_FAILURES) {
      this._mode = 'dom';
      this.deps.changed?.('dom', `${why}; ${this._failures} failures`);
      return;
    }
    this.recovering = true;
    this.schedule(why);
  }

  private schedule(why: string): void {
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this._mode === 'webgl') this.attach(`recreated (${why})`);
    }, retryDelay(this._failures));
  }

  private detach(): void {
    this.lossSub?.dispose();
    this.lossSub = null;
    const addon = this.addon;
    this.addon = null;
    try {
      addon?.dispose();
    } catch {
      // A renderer whose context is gone may throw while tearing down: it is gone either way.
    }
  }

  private cancelTimers(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    if (this.stableTimer !== null) clearTimeout(this.stableTimer);
    this.retryTimer = this.stableTimer = null;
  }
}
