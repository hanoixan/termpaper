import { iconPlace, Rect, SpeakerIcon } from './speaker';
import { getWindowAudio, WindowAudio } from './window-audio';

/** A page that may want sound, as a pane describes it (spec 4.4). */
export interface AudioPage {
  /** Line feed content: its frame's rectangle; a canvas page: the cells bound to its canvas. Null when it has none. */
  area(): Rect | null;
  /** The pane's viewport. */
  viewport(): Rect | null;
  /** Put the page's unlock DIV under the icon. */
  arm(icon: Rect): void;
  disarm(): void;
}

/** A pane's lookup from a message's source to one of its pages. */
export type PageResolver = (source: MessageEventSource) => AudioPage | undefined;

export interface AudioPagesDeps {
  now(): number;
  raf(fn: () => void): number;
  caf(id: number): void;
}

/**
 * Icons are recomputed at most this often (an icon may follow a scroll up to
 * this late): measuring a canvas page's area scans the pane's cells and forces
 * layout, and a page that was refused sound may stay refused for hours.
 */
export const UPDATE_MS = 100;

const empty = (r: Rect) => r.right <= r.left || r.bottom <= r.top;

const browser: AudioPagesDeps = {
  now: () => performance.now(),
  raf: (fn) => requestAnimationFrame(fn),
  caf: (id) => cancelAnimationFrame(id),
};

interface Entry {
  icon: SpeakerIcon;
  page: AudioPage | null;
  /** Where the page's DIV is armed, or null. */
  armed: string | null;
}

/**
 * The window's pages that tried to make sound and were refused (spec 4.4).
 * Each gets its own 🔊 icon, kept at the right edge of its visible area, at
 * most every UPDATE_MS while shown (areas move with scrolling, resizing, zoom
 * and reflow), with the page's unlock DIV armed beneath it. An icon goes when its
 * page unlocks or plays, or the page goes; a muted window shows none.
 */
export class AudioPages {
  private readonly resolvers = new Set<PageResolver>();
  private readonly blocked = new Map<MessageEventSource, Entry>();
  private muted = false;
  private frame: number | null = null;
  /** When icons were last recomputed. */
  private last = -Infinity;
  /** Recompute on the next frame, however soon: a new blocked attempt. */
  private due = false;
  private readonly onMessage = (event: MessageEvent) => this.message(event);

  constructor(private readonly deps: AudioPagesDeps = browser) {
    window.addEventListener('message', this.onMessage);
  }

  addResolver(resolver: PageResolver): { dispose(): void } {
    this.resolvers.add(resolver);
    return { dispose: () => this.resolvers.delete(resolver) };
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.sweep();
    this.update();
  }

  iconOf(source: MessageEventSource): HTMLElement | null {
    return this.blocked.get(source)?.icon.element ?? null;
  }

  /** Place every icon and arm its page; repeats at most every UPDATE_MS while an icon is shown. */
  update(): void {
    if (this.frame !== null) this.deps.caf(this.frame);
    this.frame = null;
    const now = this.deps.now();
    this.last = now;
    this.due = false;
    for (const [source, entry] of [...this.blocked]) {
      const page = this.resolve(source);
      if (!page) {
        this.drop(source);
        continue;
      }
      entry.page = page;
      // A muted window, or a pane that shows nothing (a hidden tab), measures no area.
      const viewport = this.muted ? null : page.viewport();
      const area = viewport && !empty(viewport) ? page.area() : null;
      const rect = viewport && area ? iconPlace(area, viewport) : null;
      entry.icon.place(rect, now);
      const key = rect && `${rect.left},${rect.top},${rect.right},${rect.bottom}`;
      if (key !== entry.armed) {
        entry.armed = key;
        if (rect) page.arm(rect);
        else page.disarm();
      }
    }
    if (this.blocked.size > 0 && !this.muted) this.schedule();
  }

  dispose(): void {
    window.removeEventListener('message', this.onMessage);
    if (this.frame !== null) this.deps.caf(this.frame);
    this.frame = null;
    for (const source of [...this.blocked.keys()]) this.drop(source);
    this.resolvers.clear();
  }

  private message(event: MessageEvent): void {
    const data = event.data as { type?: unknown; name?: unknown; data?: { state?: unknown } } | null;
    if (!data || data.type !== 'termpaper' || data.name !== '_audio' || !event.source) return;
    const state = data.data?.state;
    if (state === 'blocked') {
      // Muted, nothing recomputes on its own: forget pages that went since, so entries do not pile up.
      this.sweep();
      if (!this.resolve(event.source)) return;
      let entry = this.blocked.get(event.source);
      if (!entry) {
        entry = { icon: new SpeakerIcon(), page: null, armed: null };
        this.blocked.set(event.source, entry);
      }
      entry.icon.bump(this.deps.now());
      this.due = true;
      this.schedule();
    } else if (state === 'unlocked' || state === 'playing') {
      this.drop(event.source);
    }
  }

  private schedule(): void {
    if (this.frame !== null) return;
    this.frame = this.deps.raf(() => {
      this.frame = null;
      if (this.due || this.deps.now() - this.last >= UPDATE_MS) this.update();
      else this.schedule();
    });
  }

  /** Drop the entries of pages no pane knows any more. */
  private sweep(): void {
    for (const source of [...this.blocked.keys()]) if (!this.resolve(source)) this.drop(source);
  }

  private drop(source: MessageEventSource): void {
    const entry = this.blocked.get(source);
    if (!entry) return;
    this.blocked.delete(source);
    entry.icon.remove();
    if (entry.armed !== null) entry.page?.disarm();
  }

  private resolve(source: MessageEventSource): AudioPage | undefined {
    for (const resolver of this.resolvers) {
      const page = resolver(source);
      if (page) return page;
    }
    return undefined;
  }
}

/**
 * Hide the pages' icons while the window is muted, and until its audio has
 * started: before then its state is a placeholder, and an icon could flash
 * in a window that starts muted.
 */
export function followMute(
  pages: Pick<AudioPages, 'setMuted'>,
  audio: Pick<WindowAudio, 'ready' | 'state' | 'onChange'>,
): { dispose(): void } {
  pages.setMuted(!audio.ready || audio.state.muted);
  return audio.onChange((state) => pages.setMuted(state.muted));
}

let instance: AudioPages | null = null;

/** The window's audio pages, hidden while the window is muted. */
export function getAudioPages(): AudioPages {
  if (!instance) {
    const pages = new AudioPages();
    followMute(pages, getWindowAudio());
    instance = pages;
  }
  return instance;
}
