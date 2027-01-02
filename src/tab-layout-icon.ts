/**
 * A tab's layout icon (the user's design, 2027-01-02), in the tab where its shell's icon was: the tab's
 * panes as a tiny map, each pane's box where the pane is, by the tree's sizes, rescaled into the icon's
 * square whatever the tab's shape, filled with its shell icon's color (shell-color.ts), a 1 px gap between
 * boxes, in a white rounded border in the shell icons' style (titlebar.css). It replaces the activity
 * glyph: each output a pane gets starts a 250 ms timer, unless one is armed, and when it fires the pane's
 * box flips between its color and its alternate (`alternateColor`), a blink of at most 4 Hz that shows
 * every change within 250 ms.
 */
import { layoutBoxes, type GlyphNode } from './activity-glyph';
import { alternateColor, STAND_IN_SHELL_COLOR } from './shell-color';

/**
 * How long after a pane's output its box flips (and the least time between two flips).
 * @internal Exported for its tests.
 */
export const BLINK_MS = 250;

/** A pane's box, in fractions of the icon's inside; `right`/`bottom`: it reaches that edge (no gap there). */
interface IconBox {
  left: number;
  top: number;
  width: number;
  height: number;
  right: boolean;
  bottom: boolean;
}

/** The tree as it is sized: the sizes shown (the focused pane enlarged) left out. */
function sized(node: GlyphNode): GlyphNode {
  return node.kind === 'leaf' ? node : { kind: 'split', direction: node.direction, sizes: node.sizes, children: node.children.map(sized) };
}

/**
 * Each pane's box in the icon's inside, from the tree's sizes.
 * @internal Exported for its tests.
 */
export function iconBoxes(root: GlyphNode | null): Map<string, IconBox> {
  const out = new Map<string, IconBox>();
  if (!root) return out;
  const edge = 1 - 1e-9;
  for (const [paneId, b] of layoutBoxes(sized(root), 0, 0, 1, 1)) {
    out.set(paneId, { ...b, right: b.left + b.width >= edge, bottom: b.top + b.height >= edge });
  }
  return out;
}

const percent = (f: number): string => `${Math.round(f * 1e4) / 100}%`;
const extent = (f: number, far: boolean): string => (far ? percent(f) : `calc(${percent(f)} - 1px)`);

interface PaneBox {
  paneId: string;
  el: HTMLDivElement;
  /** Whether it shows its alternate color. */
  flipped: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

export class TabLayoutIcon {
  readonly el: HTMLDivElement;
  private readonly panes = new Map<string, PaneBox>();
  /** Each pane's shell color, kept apart from its box: a color found before its box is made waits here. */
  private readonly colors = new Map<string, string>();
  /** A relayout asked for and not yet done (`relayout`). */
  private pending = false;
  private disposed = false;

  /** `root`: the tab's tree; `blinking`: whether output blinks its pane's box (Settings' Show tab activity). */
  constructor(private readonly root: () => GlyphNode | null, private readonly blinking: () => boolean) {
    this.el = document.createElement('div');
    this.el.className = 'tab-layout-icon';
    this.el.setAttribute('aria-hidden', 'true');
  }

  /**
   * The tree changed (a pane made, gone or moved, a divider moved): each pane's box placed again, kept as it
   * was, once the change under way is done. The tree tells of a pane made or gone while it still has its old
   * shape (split-view.ts: onLeafCreated before the pane is put in it, onLeafRemoved before its gap closes), so
   * the boxes are laid out a microtask later, from the tree as it then is; asks before then are one.
   */
  relayout(): void {
    if (this.pending) return;
    this.pending = true;
    queueMicrotask(() => {
      this.pending = false;
      if (!this.disposed) this.layOut();
    });
  }

  private layOut(): void {
    const boxes = iconBoxes(this.root());
    for (const [paneId, pane] of this.panes) {
      if (boxes.has(paneId)) continue;
      if (pane.timer !== null) clearTimeout(pane.timer);
      pane.el.remove();
      this.panes.delete(paneId);
    }
    for (const [paneId, b] of boxes) {
      let pane = this.panes.get(paneId);
      if (!pane) {
        const el = document.createElement('div');
        el.className = 'tab-layout-pane';
        el.dataset.paneId = paneId;
        pane = { paneId, el, flipped: false, timer: null };
        this.panes.set(paneId, pane);
        this.paint(pane);
      }
      // In tree order, so the boxes read as the panes do.
      this.el.appendChild(pane.el);
      const s = pane.el.style;
      s.left = percent(b.left);
      s.top = percent(b.top);
      s.width = extent(b.width, b.right);
      s.height = extent(b.height, b.bottom);
    }
  }

  /** Pane `paneId`'s shell color (its shell icon's fill), kept for its box should it not have one yet. */
  setColor(paneId: string, color: string): void {
    this.colors.set(paneId, color);
    const pane = this.panes.get(paneId);
    if (pane) this.paint(pane);
  }

  /** Pane `paneId` got output: its box flips BLINK_MS from now, unless a flip is already on its way. */
  change(paneId: string): void {
    const pane = this.panes.get(paneId);
    if (!pane || pane.timer !== null || !this.blinking()) return;
    pane.timer = setTimeout(() => {
      pane.timer = null;
      pane.flipped = !pane.flipped;
      this.paint(pane);
    }, BLINK_MS);
  }

  /** Blinking turned on or off; off, every box back to its color and no flip on its way. */
  setBlinking(on: boolean): void {
    if (on) return;
    for (const pane of this.panes.values()) {
      if (pane.timer !== null) clearTimeout(pane.timer);
      pane.timer = null;
      pane.flipped = false;
      this.paint(pane);
    }
  }

  /** The color pane `paneId`'s box shows now, or null if it has none. */
  colorShown(paneId: string): string | null {
    const pane = this.panes.get(paneId);
    return pane ? this.shown(pane) : null;
  }

  /** The tab is gone: no flip on its way. */
  dispose(): void {
    this.disposed = true;
    for (const pane of this.panes.values()) if (pane.timer !== null) clearTimeout(pane.timer);
    this.panes.clear();
    this.colors.clear();
  }

  private shown(pane: PaneBox): string {
    const color = this.colors.get(pane.paneId) ?? STAND_IN_SHELL_COLOR;
    return pane.flipped ? alternateColor(color) : color;
  }

  private paint(pane: PaneBox): void {
    pane.el.style.backgroundColor = this.shown(pane);
  }
}
