import { iconPlace, Rect, SpeakerIcon } from './speaker';
import { getWindowAudio } from './window-audio';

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
 * Each gets its own 🔊 icon, kept at the right edge of its visible area every
 * animation frame while shown (areas move with scrolling, resizing, zoom and
 * reflow), with the page's unlock DIV armed beneath it. An icon goes when its
 * page unlocks or plays, or the page goes; a muted window shows none.
 */
export class AudioPages {
  private readonly resolvers = new Set<PageResolver>();
  private readonly blocked = new Map<MessageEventSource, Entry>();
  private muted = false;
  private frame: number | null = null;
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
    this.update();
  }

  iconOf(source: MessageEventSource): HTMLElement | null {
    return this.blocked.get(source)?.icon.element ?? null;
  }

  /** Place every icon and arm its page; runs each animation frame while an icon is shown. */
  update(): void {
    if (this.frame !== null) this.deps.caf(this.frame);
    this.frame = null;
    const now = this.deps.now();
    for (const [source, entry] of [...this.blocked]) {
      const page = this.resolve(source);
      if (!page) {
        this.drop(source);
        continue;
      }
      entry.page = page;
      const area = page.area();
      const viewport = page.viewport();
      const rect = this.muted || !area || !viewport ? null : iconPlace(area, viewport);
      entry.icon.place(rect, now);
      const key = rect && `${rect.left},${rect.top},${rect.right},${rect.bottom}`;
      if (key !== entry.armed) {
        entry.armed = key;
        if (rect) page.arm(rect);
        else page.disarm();
      }
    }
    if (this.blocked.size > 0 && !this.muted) this.frame = this.deps.raf(() => this.update());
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
      if (!this.resolve(event.source)) return;
      let entry = this.blocked.get(event.source);
      if (!entry) {
        entry = { icon: new SpeakerIcon(), page: null, armed: null };
        this.blocked.set(event.source, entry);
      }
      entry.icon.bump(this.deps.now());
      if (this.frame === null) this.frame = this.deps.raf(() => this.update());
    } else if (state === 'unlocked' || state === 'playing') {
      this.drop(event.source);
    }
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

let instance: AudioPages | null = null;

/** The window's audio pages, hidden while the window is muted. */
export function getAudioPages(): AudioPages {
  if (!instance) {
    const pages = new AudioPages();
    const audio = getWindowAudio();
    pages.setMuted(audio.state.muted);
    audio.onChange((state) => pages.setMuted(state.muted));
    instance = pages;
  }
  return instance;
}
