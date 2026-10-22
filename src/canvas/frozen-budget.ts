/**
 * Frozen images under a memory budget (RFC 3.8): a pane's, or a window's
 * across its panes. Canvas stills and line feed content stills count alike.
 * Past the budget, every holder drops the images nothing uses, then the
 * oldest image of any holder goes.
 */
import { WINDOW_FROZEN_BYTES } from '../protocol/limits';

/** Something that keeps frozen images: a pane's canvas host, or its line feed content. */
export interface FrozenHolder {
  frozenBytes(): number;
  /** Drop the frozen images nothing uses (no cell, texture or id). */
  collectUnused(): void;
  /** The oldest frozen image: its place in the order of making (frozenSeq), and what discards it. */
  oldestFrozen(): { seq: number; discard(): void } | undefined;
}

let made = 0;

/** The order of making across every holder of the window: the oldest image goes first. */
export function frozenSeq(): number {
  return ++made;
}

export class FrozenBudget {
  private readonly holders = new Set<FrozenHolder>();

  constructor(readonly budget: number) {}

  get bytes(): number {
    let n = 0;
    for (const holder of this.holders) n += holder.frozenBytes();
    return n;
  }

  join(holder: FrozenHolder): void {
    this.holders.add(holder);
  }

  has(holder: FrozenHolder): boolean {
    return this.holders.has(holder);
  }

  leave(holder: FrozenHolder): void {
    this.holders.delete(holder);
  }

  /** Past the budget: every holder drops what nothing uses, then the oldest images of any holder go. */
  enforce(): void {
    if (this.bytes <= this.budget) return;
    for (const holder of [...this.holders]) holder.collectUnused();
    while (this.bytes > this.budget) {
      let oldest: { seq: number; discard(): void } | undefined;
      for (const holder of this.holders) {
        const candidate = holder.oldestFrozen();
        if (candidate && (!oldest || candidate.seq < oldest.seq)) oldest = candidate;
      }
      if (!oldest) return;
      oldest.discard();
    }
  }
}

/** This window's (each window has its own webview, and so its own module instance). */
export const windowFrozen = new FrozenBudget(WINDOW_FROZEN_BYTES);
