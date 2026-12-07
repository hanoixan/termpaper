/**
 * One pane's renderer: the WebGL addon while it works, kept alive across lost
 * contexts, given up for the DOM renderer when it keeps failing.
 *
 * A WebGL context is lost on a GPU reset or driver update, sleep and resume,
 * docking, or when the webview holds more than about 16 (the oldest goes
 * first). The vendored addon waits LOSS_WAIT_MS for the browser to restore it
 * before firing onContextLoss (vendor/xterm/addon-webgl/WebglRenderer.ts); a
 * context restored in that time recovers by itself. After onContextLoss the
 * addon is disposed, which puts xterm's DOM renderer in its place so the text
 * shows at once, and a new addon is made with the same transparent background
 * and texture provider. Canvas textures live in the addon's TextureRenderer
 * and are uploaded when first drawn, so a new addon uploads every canvas
 * again; `reupload` asks for that draw.
 *
 * A loss is a failure when the addon lost was made while recovering (after an
 * earlier loss) and had not lasted STABLE_MS, or when another pane made a
 * context just before it was lost (it was evicted); an addon that cannot be
 * made is one too. After MAX_FAILURES in a row the pane uses the DOM renderer:
 * its canvas cells show the text the program wrote under them. From there it
 * tries one addon again when its tab or the window is shown, and every
 * DOM_RETRY_MS.
 *
 * The window's panes share a ContextBudget: at most MAX_LIVE_CONTEXTS addons,
 * leaving the webview's other contexts to canvas pages that use WebGL. Past
 * it the least recently used pane (focused or shown) waits on DOM until a
 * context is free. Panes in hidden tabs release theirs (`release`) and get a
 * new one when shown (`restore`).
 */
import { contextLost } from './frame-trace';
import { noteContextLoss } from './renderer-health';

/** What the controller needs of a WebGL addon (the vendored WebglAddon). */
export interface RendererAddon<P = unknown> {
  onContextLoss(listener: () => void): { dispose(): void };
  setTransparentBackground(on: boolean): void;
  setTextureProvider(provider: P | undefined): void;
  /** Line feed content under and over the text (RFC 8.4, vendor patch 34). */
  setContentLayers?(layers: unknown): void;
  dispose(): void;
}

interface PaneRendererDeps<P> {
  /** Make a WebGL addon and load it into the terminal; throws when it cannot (no WebGL2 context). */
  create(): RendererAddon<P>;
  /** A new addon has no textures: have every canvas uploaded again on its next draw. */
  reupload?(): void;
  /** Told when the renderer changes, for the log; `notable` for losses and giving up, not routine changes. */
  changed?(mode: RendererMode, why: string, notable: boolean): void;
  /** The window's contexts (default: a budget of its own, without a cap). */
  budget?: ContextBudget;
}

/**
 * webgl: an addon (or one on its way after a loss); released: hidden, no context;
 * waiting: on DOM until the budget has a context for it; dom: given up after failures; disposed.
 */
type RendererMode = 'webgl' | 'released' | 'waiting' | 'dom' | 'disposed';

/**
 * Failures in a row before the pane uses the DOM renderer.
 * @internal Exported for its tests.
 */
export const MAX_FAILURES = 3;
/**
 * How long a new addon must last before its failures are forgotten. Longer
 * than the addon's wait before onContextLoss, so a context taken by another
 * pane's new one counts against this pane.
 * @internal Exported for its tests.
 */
export const STABLE_MS = 10_000;
/** The vendored addon's wait for a lost context to be restored before onContextLoss. */
export const LOSS_WAIT_MS = 3000;
/** How far from LOSS_WAIT_MS before a loss another pane's new context counts as having evicted this one. */
const EVICTION_SLACK_MS = 1500;
/** The first wait before trying again after a failure; it doubles with each. */
const RETRY_BASE_MS = 1000;
/**
 * How often a pane on the DOM renderer tries WebGL again.
 * @internal Exported for its tests.
 */
export const DOM_RETRY_MS = 60_000;
/**
 * Addons per window. The webview keeps about 16 WebGL contexts and drops the
 * oldest past that; the rest are left to canvas pages that use WebGL.
 */
export const MAX_LIVE_CONTEXTS = 12;

/**
 * The wait before the next addon, after `failures` failures in a row.
 * @internal Exported for its tests.
 */
export function retryDelay(failures: number): number {
  return failures === 0 ? 0 : RETRY_BASE_MS * 2 ** (failures - 1);
}

/**
 * Load `addon` with `load` (terminal.loadAddon). xterm adds an addon to its
 * list before activating it, so one whose activation throws (no WebGL2
 * context) stays listed half made: dispose it, which takes it off the list,
 * and throw on.
 */
export function loadOrDispose<A extends { dispose(): void }>(load: (addon: A) => void, addon: A): A {
  try {
    load(addon);
  } catch (e) {
    try {
      addon.dispose();
    } catch {
      // Half made: whatever it can still release is released.
    }
    throw e;
  }
  return addon;
}

/** What the budget needs of a pane's renderer. */
interface BudgetMember {
  /** Larger is more recently used (focused or shown). */
  lastUsed: number;
  /** Lose the context to a more recently used pane: wait on DOM. */
  evict(): void;
  /** A context is free: take it. */
  grant(): void;
}

/** The WebGL contexts of one window's panes. */
export class ContextBudget {
  private readonly holders = new Set<BudgetMember>();
  private readonly waiting = new Set<BudgetMember>();
  private clock = 0;
  /**
   * Recent new contexts: when, and whose (its id: a member gone meanwhile, a closed mini split's or
   * pane's renderer, is not kept alive by the record, with its terminal).
   */
  private created: { at: number; by: number }[] = [];
  private readonly ids = new WeakMap<BudgetMember, number>();
  private lastId = 0;

  constructor(readonly cap: number = MAX_LIVE_CONTEXTS) {}

  /** Contexts held now. */
  get live(): number {
    return this.holders.size;
  }

  /** The next use stamp. */
  tick(): number {
    return ++this.clock;
  }

  /**
   * A context for `m`: one free, or the least recently used holder's if `m` was used
   * more recently. False when there is none: `m` waits, and is granted one when it frees.
   */
  acquire(m: BudgetMember): boolean {
    if (this.holders.has(m)) return true;
    if (this.holders.size >= this.cap) {
      let oldest: BudgetMember | null = null;
      for (const h of this.holders) if (!oldest || h.lastUsed < oldest.lastUsed) oldest = h;
      if (!oldest || oldest.lastUsed > m.lastUsed) {
        this.waiting.add(m);
        return false;
      }
      this.holders.delete(oldest);
      this.waiting.add(oldest);
      oldest.evict();
    }
    this.waiting.delete(m);
    this.holders.add(m);
    return true;
  }

  /**
   * A free context for `m`, never another's: false when none is free, and `m` does not wait for one (a tab
   * viewed on hover, whose panes must never take the selected tab's).
   */
  acquireFree(m: BudgetMember): boolean {
    if (this.holders.has(m)) return true;
    if (this.holders.size >= this.cap) return false;
    this.waiting.delete(m);
    this.holders.add(m);
    return true;
  }

  /** `m` no longer holds or wants a context: the most recently used waiting pane gets it. */
  leave(m: BudgetMember): void {
    this.waiting.delete(m);
    if (!this.holders.delete(m)) return;
    if (this.holders.size >= this.cap) return;
    let next: BudgetMember | null = null;
    for (const w of this.waiting) if (!next || w.lastUsed > next.lastUsed) next = w;
    if (!next) return;
    this.waiting.delete(next);
    this.holders.add(next);
    next.grant();
  }

  /** `m` made a new context at `at`. */
  noteCreated(m: BudgetMember, at: number): void {
    this.created = this.created.filter((c) => c.at > at - STABLE_MS);
    this.created.push({ at, by: this.idOf(m) });
  }

  /** Whether a pane other than `m` made a context between `from` and `to`. */
  otherCreatedBetween(m: BudgetMember, from: number, to: number): boolean {
    const id = this.idOf(m);
    return this.created.some((c) => c.by !== id && c.at >= from && c.at <= to);
  }

  private idOf(m: BudgetMember): number {
    let id = this.ids.get(m);
    if (id === undefined) {
      id = ++this.lastId;
      this.ids.set(m, id);
    }
    return id;
  }
}

export class PaneRenderer<P = unknown> implements BudgetMember {
  private _mode: RendererMode = 'webgl';
  private _failures = 0;
  private addon: RendererAddon<P> | null = null;
  private lossSub: { dispose(): void } | null = null;
  private provider: P | undefined;
  /** The line feed content layers (RFC 8.4), for each addon. */
  private layers: unknown = undefined;
  private transparent: boolean;
  /** After a loss, until an addon lasts STABLE_MS. */
  private recovering = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Running until the current addon has lasted STABLE_MS. */
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private domTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly budget: ContextBudget;
  lastUsed: number;
  private readonly onVisibility = () => {
    if (!document.hidden && this._mode === 'dom') this.tryFromDom('window shown');
  };

  constructor(private readonly deps: PaneRendererDeps<P>, options: { transparent: boolean }) {
    this.transparent = options.transparent;
    this.budget = deps.budget ?? new ContextBudget(Infinity);
    this.lastUsed = this.budget.tick();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisibility);
    this.want('created');
  }

  get mode(): RendererMode {
    return this._mode;
  }

  get failures(): number {
    return this._failures;
  }

  /** The current addon, null while there is none (released, recovering, waiting, DOM). */
  get current(): RendererAddon<P> | null {
    return this.addon;
  }

  /** Whether its text is drawn over a background (the addon's, and the next one's). */
  get transparentBackground(): boolean {
    return this.transparent;
  }

  setTransparentBackground(on: boolean): void {
    this.transparent = on;
    this.addon?.setTransparentBackground(on);
  }

  setTextureProvider(provider: P | undefined): void {
    this.provider = provider;
    this.addon?.setTextureProvider(provider);
  }

  /** The line feed content the addon draws around (RFC 8.4), kept for the next addon too. */
  setContentLayers(layers: unknown): void {
    this.layers = layers;
    this.addon?.setContentLayers?.(layers);
  }

  /** The pane was focused: it is used, so it keeps (or takes back) a context first. */
  touch(): void {
    if (this._mode === 'disposed') return;
    this.lastUsed = this.budget.tick();
    if (this._mode === 'waiting') this.want('focused');
  }

  /** The pane's tab is hidden: give the context back. */
  release(): void {
    if (this._mode === 'released' || this._mode === 'disposed') return;
    const wasDom = this._mode === 'dom';
    this.cancelTimers();
    this.detach();
    this.recovering = false;
    this._mode = 'released';
    // Kept, so restoring a pane given up on tries one addon only.
    if (!wasDom && this._failures < MAX_FAILURES) this._failures = 0;
    this.budget.leave(this);
    this.deps.changed?.('released', 'hidden', false);
  }

  /** The pane's tab is shown: a new addon, its textures uploaded again. */
  restore(): void {
    if (this._mode !== 'released') return;
    this.lastUsed = this.budget.tick();
    this.recovering = false;
    if (this._failures >= MAX_FAILURES) this.tryFromDom('shown');
    else this.want('shown');
  }

  /**
   * The pane's tab is viewed on hover (tab-manager.ts): WebGL only from a free context, never another
   * pane's, and the pane stays no more recently used than it was, so any pane shown for real outranks it.
   * Without one it stays released, drawn by xterm's DOM renderer.
   */
  restoreForHover(): void {
    if (this._mode !== 'released' || this._failures >= MAX_FAILURES) return;
    if (!this.budget.acquireFree(this)) return;
    this.recovering = false;
    this._mode = 'webgl';
    this.attach('viewed on hover');
  }

  dispose(): void {
    if (this._mode === 'disposed') return;
    this.cancelTimers();
    this.detach();
    this._mode = 'disposed';
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
    this.budget.leave(this);
  }

  /** BudgetMember: a more recently used pane took the context. */
  evict(): void {
    this.cancelTimers();
    this.detach();
    this.recovering = false;
    this._mode = 'waiting';
    this.deps.changed?.('waiting', 'context given to a more recently used pane', false);
  }

  /** BudgetMember: a context is free for this waiting pane. */
  grant(): void {
    if (this._mode !== 'waiting') return;
    this._mode = 'webgl';
    this.attach('context freed');
  }

  /** On DOM: one addon, back to DOM if it fails or is lost before it lasts. */
  private tryFromDom(why: string): void {
    this.cancelTimers();
    this._failures = MAX_FAILURES - 1;
    this.recovering = true;
    this.want(`trying WebGL again (${why})`);
  }

  /** Into WebGL if the budget has a context, else wait for one. */
  private want(why: string): void {
    if (!this.budget.acquire(this)) {
      this._mode = 'waiting';
      this.deps.changed?.('waiting', `${why}: no context free`, false);
      return;
    }
    this._mode = 'webgl';
    this.attach(why);
  }

  private attach(why: string): void {
    let addon: RendererAddon<P>;
    try {
      addon = this.deps.create();
    } catch {
      this.fail(`${why}: could not make a WebGL context`);
      return;
    }
    this.budget.noteCreated(this, Date.now());
    this.addon = addon;
    addon.setTransparentBackground(this.transparent);
    addon.setTextureProvider(this.provider);
    if (this.layers !== undefined) addon.setContentLayers?.(this.layers);
    this.lossSub = addon.onContextLoss(() => this.lost());
    this.stableTimer = setTimeout(() => {
      this.stableTimer = null;
      this.recovering = false;
      this._failures = 0;
    }, STABLE_MS);
    this.deps.reupload?.();
    this.deps.changed?.('webgl', why, why.startsWith('recreated'));
  }

  private lost(): void {
    contextLost();
    noteContextLoss();
    const now = Date.now();
    // The context went LOSS_WAIT_MS ago: a new one made by another pane then took it.
    const evicted = this.budget.otherCreatedBetween(this, now - LOSS_WAIT_MS - EVICTION_SLACK_MS, now - LOSS_WAIT_MS + EVICTION_SLACK_MS);
    const failed = evicted || (this.recovering && this.stableTimer !== null);
    this.cancelTimers();
    this.detach();
    this.recovering = true;
    if (failed) this.fail(evicted ? 'context taken by another pane' : 'context lost again');
    else this.schedule('context lost');
  }

  private fail(why: string): void {
    this._failures++;
    if (this._failures >= MAX_FAILURES) {
      this._mode = 'dom';
      this.budget.leave(this);
      this.deps.changed?.('dom', `${why}; ${this._failures} failures`, true);
      this.scheduleDomRetry();
      return;
    }
    this.recovering = true;
    this.deps.changed?.('webgl', why, true);
    this.schedule(why);
  }

  private schedule(why: string): void {
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this._mode === 'webgl') this.attach(`recreated (${why})`);
    }, retryDelay(this._failures));
  }

  private scheduleDomRetry(): void {
    this.domTimer = setTimeout(() => {
      this.domTimer = null;
      if (this._mode !== 'dom') return;
      if (typeof document !== 'undefined' && document.hidden) this.scheduleDomRetry();
      else this.tryFromDom('periodic');
    }, DOM_RETRY_MS);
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
    if (this.domTimer !== null) clearTimeout(this.domTimer);
    this.retryTimer = this.stableTimer = this.domTimer = null;
  }
}
