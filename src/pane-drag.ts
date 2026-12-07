/**
 * A pane dragged by its bar (pane-header.ts): the press, the drag once the pointer has gone DRAG_START_PX from
 * it (before that the press is a click: the gear and the menus work as ever), and its end: let go (`drop`), or
 * abandoned (`cancel`) by Esc, the window losing the focus, or a release the page never heard. While it drags,
 * a ghost of the bar (Termpaper's own element, no browser drag image) follows the pointer, and the cursor is the
 * drag's everywhere (drag-cursor.ts). Where it would land, and what a drop there does, is the caller's
 * (tab-manager.ts, with pane-drop.ts).
 */

import { holdDragCursor } from './drag-cursor';
import { setText } from './set-text';

/**
 * How far the pointer goes from the press, either way, before it is a drag (tab-drag.ts's distance).
 * @internal Exported for its tests.
 */
export const DRAG_START_PX = 5;

/** A point of the drag: in the page (CSS px), and on the screen. */
export interface DragPoint {
  clientX: number;
  clientY: number;
  screenX: number;
  screenY: number;
}

interface PaneDragCallbacks<S> {
  /** The pointer moved, dragging `source`: show where it would land. */
  move(source: S, at: DragPoint): void;
  /** Let go at `at`: do what a drop there does. */
  drop(source: S, at: DragPoint): void;
  /** The drag ended with nothing done: clear what `move` showed. */
  cancel(source: S): void;
}

const pointOf = (e: MouseEvent): DragPoint => ({ clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY });

export class PaneDragController<S> {
  private source: S | null = null;
  private title = '';
  private startX = 0;
  private startY = 0;
  private dragging = false;
  private ghost: HTMLElement | null = null;
  private releaseCursor: (() => void) | null = null;
  /** The drag's listeners, until it ends. */
  private listening: AbortController | null = null;

  constructor(private readonly callbacks: PaneDragCallbacks<S>) {}

  /** Whether a pane is being dragged (past the press). */
  get isDragging(): boolean {
    return this.dragging;
  }

  /** The left button pressed on `source`'s bar (`e`), its ghost to read `title`: a drag may follow. */
  press(e: MouseEvent, source: S, title: string): void {
    if (e.button !== 0) return;
    this.end();
    this.source = source;
    this.title = title;
    this.startX = e.clientX;
    this.startY = e.clientY;
    this.listening = new AbortController();
    const { signal } = this.listening;
    document.addEventListener('mousemove', (ev) => this.moved(ev), { signal });
    document.addEventListener('mouseup', (ev) => this.released(ev), { signal });
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || !this.dragging) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.cancel();
    }, { capture: true, signal });
    window.addEventListener('blur', () => this.cancel(), { signal });
  }

  /** End the drag with nothing done (a press not yet a drag just ends). */
  cancel(): void {
    const source = this.source;
    const was = this.dragging;
    this.end();
    if (was && source !== null) this.callbacks.cancel(source);
  }

  private moved(e: MouseEvent): void {
    if (this.source === null) return;
    // No button held: let go where the page could not hear it (outside the window).
    if (e.buttons === 0) {
      this.cancel();
      return;
    }
    if (!this.dragging) {
      if (Math.abs(e.clientX - this.startX) < DRAG_START_PX && Math.abs(e.clientY - this.startY) < DRAG_START_PX) return;
      this.dragging = true;
      this.ghost = document.createElement('div');
      this.ghost.className = 'pane-drag-ghost';
      setText(this.ghost, this.title);
      document.body.appendChild(this.ghost);
      this.releaseCursor = holdDragCursor('grabbing');
    }
    if (this.ghost) {
      this.ghost.style.left = `${e.clientX + 12}px`;
      this.ghost.style.top = `${e.clientY + 12}px`;
    }
    this.callbacks.move(this.source, pointOf(e));
  }

  private released(e: MouseEvent): void {
    const source = this.source;
    const was = this.dragging;
    this.end();
    if (was && source !== null) this.callbacks.drop(source, pointOf(e));
  }

  private end(): void {
    this.listening?.abort();
    this.listening = null;
    this.ghost?.remove();
    this.ghost = null;
    this.releaseCursor?.();
    this.releaseCursor = null;
    this.dragging = false;
    this.source = null;
  }
}
