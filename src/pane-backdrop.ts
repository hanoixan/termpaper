/**
 * A pane's own background (Pane Settings' Background: layout.ts `PaneBackground`): Settings' background, a
 * field at a time, for one pane. Each field it does not set is the window's ("Use the window's"), followed
 * as Settings change. A pane that sets none is the window's in every way (settings.ts draws it).
 *
 * A pane that sets any is drawn here (`PaneBackdrop`), its mini split's strip with it (settings.ts hands
 * this module the layers of such a pane: `setOwnBackgrounds`):
 * - An image: on the pane and its strip, fixed to the window as the window's is, covering the pane (or in
 *   screen space, the desktop: each pane shows its part of it), the background colour over it as much as
 *   its opacity leaves.
 * - A webpage: a page of the pane's own (background-page.ts with `pane`), in a box in the pane under its
 *   text (the pane isolates it, so it is never under another pane's), with the colour over it the same way;
 *   until it shows, the pane has the background colour.
 * - None: the background colour alone, over whatever the window has behind its panes.
 * Its terminal draws its text over the background as the window's do (`transparent`).
 *
 * It is kept with the pane: a session's file, a window set's, a preset's and a template's, a tab torn off.
 */
import type { PaneBackground } from './layout';
import { BackgroundPage } from './background-page';
import { mergePageOptions, withoutRemoved } from './background-options';
import { applyPaneBackgrounds, backgroundLooksChanged, overlayColour, setOwnBackgrounds, shownBackgroundColor, transparentPanes, type Settings } from './settings';
import { cover, imagePlacement, onScreenGeometry, screenGeometry, setScreenSpaceWanted } from './screen-space';
import { invoke } from './invoke';
import { log } from './log';

/** Whether `own` sets anything: else the pane is the window's. */
function ownsBackground(own: PaneBackground | null | undefined): own is PaneBackground {
  return !!own && Object.keys(own).length > 0;
}

/**
 * The settings as pane background `own` has them: the window's (`s`) with the pane's own fields over them.
 * @internal Exported for its tests.
 */
export function paneSettings(s: Settings, own: PaneBackground | null | undefined): Settings {
  if (!ownsBackground(own)) return s;
  const type = own.type ?? s.backgroundType;
  const none = type === 'none';
  return {
    ...s,
    backgroundType: none ? 'image' : type,
    backgroundImagePath: none ? '' : own.imagePath ?? s.backgroundImagePath,
    backgroundPageUrl: none ? '' : own.pageUrl ?? s.backgroundPageUrl,
    backgroundPageNetwork: own.pageNetwork ?? s.backgroundPageNetwork,
    backgroundImageOpacity: own.opacity ?? s.backgroundImageOpacity,
    backgroundScreenSpace: own.screenSpace ?? s.backgroundScreenSpace,
    backgroundPageOptions: mergePageOptions(s.backgroundPageOptions, own.pageOptions && withoutRemoved(own.pageOptions)),
  };
}

/** An image read for a pane: its data URL and its size. */
interface PaneImage {
  url: string;
  width: number;
  height: number;
}

/** The images read, by path: panes with the same one read it once. */
const images = new Map<string, Promise<PaneImage>>();

function readImage(path: string): Promise<PaneImage> {
  let read = images.get(path);
  if (!read) {
    read = invoke<string>('read_image_base64', { path }).then((url) => new Promise<PaneImage>((resolve) => {
      if (typeof Image === 'undefined') return resolve({ url, width: 0, height: 0 });
      const img = new Image();
      img.onload = () => resolve({ url, width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => resolve({ url, width: 0, height: 0 });
      img.src = url;
    }));
    // A failure is tried again at the next ask.
    read.catch(() => images.delete(path));
    images.set(path, read);
  }
  return read;
}

/** The panes with a background of their own, by their element. */
const backdrops = new Map<HTMLElement, PaneBackdrop>();
/** The pane whose page the app keeps, by pane id: a pane restarted in another shell is a new one of the same id. */
const pageOwners = new Map<string, PaneBackdrop>();

/** Backdrops made, to name each. */
let made = 0;

/** The marker on a pane with a background of its own, which settings.ts leaves to it. */
const OWN = 'data-own-background';

setOwnBackgrounds({
  style(layer) {
    const backdrop = ownerOf(layer);
    if (!backdrop) return false;
    backdrop.styleLayer(layer);
    return true;
  },
  colour: (layer) => ownerOf(layer)?.colour() ?? null,
});

function ownerOf(layer: Element): PaneBackdrop | null {
  const pane = layer.closest<HTMLElement>(`[${OWN}]`);
  return pane ? backdrops.get(pane) ?? null : null;
}

/** Every pane's own page, the window minimised (`on`) or shown again (background-page.ts `setMinimized`). */
export function setPanePagesMinimized(on: boolean): void {
  for (const backdrop of backdrops.values()) backdrop.page?.setMinimized(on);
}

/** A frame's process ended (Windows): every pane's own page made again. */
export function remakePanePages(): void {
  for (const backdrop of backdrops.values()) backdrop.page?.remake();
}

export class PaneBackdrop {
  private own: PaneBackground | null;
  /** The settings as the pane has them now. */
  private shown: Settings;
  page: BackgroundPage | null = null;
  private pageShown = false;
  private imagePath = '';
  private image: PaneImage | null = null;
  private transparentNow: boolean;
  private readonly resize: ResizeObserver | null;
  private readonly unlisten: () => void;
  /** Its name among those asking for screen space (screen-space.ts). */
  private readonly asker = `pane ${++made}`;

  /**
   * `onTransparent`: the pane's text is drawn over a background (true) or on the colour, as it changes.
   * `report`: why its page is not shown (null once it is).
   */
  constructor(
    private readonly container: HTMLElement,
    private readonly paneId: string,
    own: PaneBackground | null | undefined,
    window: Settings,
    private readonly focusPane: () => void,
    private readonly onTransparent: (on: boolean) => void,
    private readonly report: (why: string | null) => void = (why) => { if (why) log.warn('background', `A pane's background page is not shown: ${why}`); },
  ) {
    this.own = ownsBackground(own) ? { ...own } : null;
    this.shown = paneSettings(window, this.own);
    this.transparentNow = transparentPanes(this.shown);
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.restyle());
    this.resize?.observe(container);
    this.unlisten = onScreenGeometry(() => this.restyle());
  }

  /** The pane's own background, or null: the window's. */
  get background(): PaneBackground | null {
    return this.own ? { ...this.own } : null;
  }

  /** Whether the pane's text is drawn over a background. */
  get transparent(): boolean {
    return this.transparentNow;
  }

  /** The pane's own background from now on (null: the window's), over the window's settings `window`. */
  set(own: PaneBackground | null, window: Settings): void {
    this.own = ownsBackground(own) ? { ...own } : null;
    this.apply(window);
  }

  /** Follows the window's settings (and the pane's own). */
  apply(window: Settings): void {
    const owns = !!this.own;
    const s = paneSettings(window, this.own);
    this.shown = s;
    if (owns) backdrops.set(this.container, this);
    else backdrops.delete(this.container);
    this.container.toggleAttribute(OWN, owns);
    // The pane's page lies under its text, in the pane, and under no other pane.
    this.container.style.isolation = owns ? 'isolate' : '';
    setScreenSpaceWanted(owns && s.backgroundScreenSpace && transparentPanes(s), this.asker);
    const page = owns && s.backgroundType === 'webpage' && !!s.backgroundPageUrl.trim();
    if (page) {
      this.page ??= new BackgroundPage(this.container, this.focusPane, this.report, document, {
        pane: this.paneId,
        onShown: (on) => {
          this.pageShown = on;
          this.restyle();
        },
      });
      pageOwners.set(this.paneId, this);
      this.page.apply(s);
    } else {
      this.dropPage();
    }
    const path = owns && s.backgroundType === 'image' ? s.backgroundImagePath : '';
    if (path !== this.imagePath) {
      this.imagePath = path;
      this.image = null;
      if (path) {
        readImage(path).then((image) => {
          if (this.imagePath !== path) return;
          this.image = image;
          this.restyle();
        }, (e) => log.warn('background', 'Could not read a pane\'s background image:', e));
      }
    }
    const transparent = transparentPanes(s);
    if (transparent !== this.transparentNow) {
      this.transparentNow = transparent;
      this.onTransparent(transparent);
    }
    this.restyle();
  }

  /** The pane's colour (its layers'): clear over its page, else the background colour. */
  colour(): string {
    return this.pageShown ? 'transparent' : shownBackgroundColor();
  }

  /** The pane and its mini split's strip as its background has them (the window's: settings.ts). */
  private restyle(): void {
    const image = !!this.own && !!this.image && !this.pageShown;
    const classes = this.container.classList;
    const was = `${classes.contains('tp-pane-image')} ${classes.contains('tp-pane-page')}`;
    classes.toggle('tp-pane-image', image);
    classes.toggle('tp-pane-page', !!this.own && this.pageShown);
    // Its own background shown or gone: its terminal drawn again once it is composited anew (settings.ts).
    if (`${image} ${!!this.own && this.pageShown}` !== was) backgroundLooksChanged();
    if (!this.own) {
      applyPaneBackgrounds(this.container);
      return;
    }
    this.styleLayer(this.container);
    for (const strip of this.container.querySelectorAll<HTMLElement>('.mini-split')) this.styleLayer(strip);
  }

  /** One of the pane's layers (the pane, its strip): its colour, and its image over it. */
  styleLayer(layer: HTMLElement): void {
    layer.style.backgroundColor = this.colour();
    const image = this.pageShown ? null : this.image;
    if (!image) {
      for (const key of ['backgroundImage', 'backgroundSize', 'backgroundPosition', 'backgroundRepeat', 'backgroundAttachment'] as const) layer.style[key] = '';
      return;
    }
    const overlay = overlayColour(this.shown.backgroundImageOpacity);
    // Fixed to the window, as the window's is, so the strip shows the pane's part of it: covering the pane,
    // or in screen space the desktop.
    const g = this.shown.backgroundScreenSpace ? screenGeometry() : null;
    const r = g ? imagePlacement(g, image.width, image.height) : cover(image.width, image.height, this.container.getBoundingClientRect());
    layer.style.backgroundImage = `linear-gradient(${overlay}, ${overlay}), url(${image.url})`;
    layer.style.backgroundSize = `auto, ${r.width}px ${r.height}px`;
    layer.style.backgroundPosition = `0 0, ${r.left}px ${r.top}px`;
    layer.style.backgroundRepeat = 'no-repeat';
    layer.style.backgroundAttachment = 'fixed';
  }

  /** No page of the pane's own: its frame gone, and the app's page unless a newer pane of its id has it. */
  private dropPage(): void {
    if (!this.page) return;
    this.page.dispose(pageOwners.get(this.paneId) === this);
    if (pageOwners.get(this.paneId) === this) pageOwners.delete(this.paneId);
    this.page = null;
    this.pageShown = false;
  }

  /** The pane is gone. */
  dispose(): void {
    this.dropPage();
    setScreenSpaceWanted(false, this.asker);
    backdrops.delete(this.container);
    this.resize?.disconnect();
    this.unlisten();
  }
}
