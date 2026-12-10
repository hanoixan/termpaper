/**
 * What the app suite reads of a window: installed in every window of a
 * `--self-test app` run as `window.__termpaperTest`, so the main window's
 * scenes can read and drive other windows (evalIn, over DevTools). Frames
 * cannot reach it: content frames are sandboxed, of an opaque origin.
 */
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { TabManager } from '../tab-manager';
import type { ViewLeaf } from '../split-view';
import { bufferText } from '../harness/wait';
import { emulateFocus } from '../harness/input';
import { log } from '../log';
import { invoke } from '../invoke';
import { setWindowSize, windowSize } from '../window-options';

export interface PaneInfo {
  sessionId: string;
  paneId: string;
  failed: boolean;
  /** The renderer's mode: webgl, released, waiting, dom or disposed. */
  mode: string;
  rows: number;
  cols: number;
  rect: { left: number; top: number; width: number; height: number };
  consentBar: boolean;
  frames: number;
}

export interface TabInfo {
  id: string;
  active: boolean;
  panes: number;
}

const rectOf = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

export class Probe {
  readonly ready = true;
  readonly label = getCurrentWindow().label;

  constructor(readonly tm: TabManager) {}

  /**
   * In the system's frame on Windows: what this window's caption buttons, top band, strip's empty space
   * and active tab hit (`selftest_frame_hits`).
   */
  frameHits(): Promise<unknown> {
    const center = (el: Element | null) => {
      const r = el!.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    };
    const points = [center(document.getElementById('titlebar-spacer')), center(document.querySelector('.titlebar-tab.active'))];
    return invoke('selftest_frame_hits', { points });
  }

  /** Sizes this window as a restore does (window-options.ts `setWindowSize`), in CSS px. */
  async resizeTo(width: number, height: number): Promise<void> {
    await setWindowSize(width, height);
  }

  /** This window's size as it is saved and opened again (window-options.ts `windowSize`), in CSS px. */
  async savedSize(): Promise<{ width: number; height: number }> {
    const win = getCurrentWindow();
    const size = (await windowSize(win)).toLogical(await win.scaleFactor());
    return { width: Math.round(size.width), height: Math.round(size.height) };
  }

  tabs(): TabInfo[] {
    return this.tm.tabIds().map((id) => ({ id, active: id === this.tm.activeTab, panes: this.leaves(id).length }));
  }

  /** The panes of a tab (by index in the tab bar; the active one by default). */
  leaves(tab?: string | number): ViewLeaf[] {
    const id = typeof tab === 'number' ? this.tm.tabIds()[tab] : tab ?? this.tm.activeTab;
    return id ? this.tm.treeOf(id)?.getAllLeaves() ?? [] : [];
  }

  panes(tab?: number): PaneInfo[] {
    return this.leaves(tab).map((leaf) => ({
      sessionId: leaf.sessionId,
      paneId: leaf.paneId,
      failed: !!leaf.failed,
      mode: leaf.renderer.mode,
      rows: leaf.terminal.rows,
      cols: leaf.terminal.cols,
      rect: rectOf(leaf.container),
      consentBar: !!leaf.container.querySelector('.consent-bar'),
      frames: leaf.container.querySelectorAll('iframe').length,
    }));
  }

  /** Every pane of every tab, with its tab's index. */
  allPanes(): (PaneInfo & { tab: number })[] {
    return this.tm.tabIds().flatMap((_, tab) => this.panes(tab).map((p) => ({ ...p, tab })));
  }

  text(pane = 0, tab?: number): string {
    const leaf = this.leaves(tab)[pane];
    return leaf ? bufferText(leaf.terminal) : '';
  }

  /** Pane `pane`'s screen as shown: each viewport row (blank ones too), and the cursor. */
  screen(pane = 0): { rows: string[]; cursor: [number, number] } {
    const t = this.leaves()[pane]?.terminal;
    if (!t) return { rows: [], cursor: [0, 0] };
    const b = t.buffer.active;
    const rows = Array.from({ length: t.rows }, (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) ?? '');
    return { rows, cursor: [b.cursorX, b.cursorY] };
  }

  /**
   * Gives pane `pane` of the active tab the keyboard (an element focus inside the page: no OS activation):
   * its terminal, or its mini split while it is scrolled back, which takes the pane's keyboard then.
   */
  focus(pane = 0): boolean {
    const leaf = this.leaves()[pane];
    if (!leaf) return false;
    this.tm.treeOf(this.tm.activeTab!)?.focusPane(leaf.paneId);
    leaf.terminal.focus();
    return document.activeElement === leaf.terminal.textarea || leaf.miniSplit.hasFocus();
  }

  /** Tab `i`'s rectangle in the tab bar, in client pixels. */
  tabRect(i: number): PaneInfo['rect'] | null {
    const id = this.tm.tabIds()[i];
    const el = id ? this.tm.tabElementOf(id) : null;
    return el ? rectOf(el) : null;
  }

  /** The client area's top-left on the screen, in logical pixels (what a mouse event's screenX/Y count from). */
  async origin(): Promise<{ x: number; y: number; scale: number }> {
    const win = getCurrentWindow();
    const scale = await win.scaleFactor();
    const p = (await win.innerPosition()).toLogical(scale);
    return { x: p.x, y: p.y, scale };
  }
}

declare global {
  interface Window {
    __termpaperTest?: Probe;
  }
}

/**
 * Installs the probe, after making the page count as focused (`emulateFocus`): every window of the run is,
 * before any input reaches it. Resolves once both are done.
 */
export async function installProbe(tm: TabManager): Promise<Probe> {
  await emulateFocus(null).catch((e) => log.warn('self-test', 'Could not start the focus emulation:', e));
  const probe = new Probe(tm);
  window.__termpaperTest = probe;
  return probe;
}
