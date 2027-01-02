import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GlyphNode } from '../src/activity-glyph';
import { BLINK_MS, iconBoxes, TabLayoutIcon } from '../src/tab-layout-icon';
import { alternateColor, STAND_IN_SHELL_COLOR } from '../src/shell-color';

/** Lets a relayout asked for run (it waits for the change under way to finish). */
const flush = () => Promise.resolve();

const leaf = (paneId: string): GlyphNode => ({ kind: 'leaf', paneId });
const split = (direction: 'horizontal' | 'vertical', sizes: number[], children: GlyphNode[], shown?: number[]): GlyphNode =>
  ({ kind: 'split', direction, sizes, children, ...(shown ? { shown } : {}) });

describe('iconBoxes', () => {
  it('gives one pane the whole interior', () => {
    expect(iconBoxes(leaf('a')).get('a')).toEqual({ left: 0, top: 0, width: 1, height: 1, right: true, bottom: true });
  });
  it('lays a split out by the sizes, not the sizes shown, marking the boxes on the far edges', () => {
    const boxes = iconBoxes(split('vertical', [1, 3], [leaf('a'), leaf('b')], [9, 1]));
    expect(boxes.get('a')).toEqual({ left: 0, top: 0, width: 0.25, height: 1, right: false, bottom: true });
    expect(boxes.get('b')).toEqual({ left: 0.25, top: 0, width: 0.75, height: 1, right: true, bottom: true });
  });
  it('tiles three panes with no overlap', () => {
    const boxes = iconBoxes(split('horizontal', [1, 1], [leaf('a'), split('vertical', [1, 1], [leaf('b'), leaf('c')])]));
    expect(boxes.get('a')).toMatchObject({ top: 0, height: 0.5, bottom: false, right: true });
    expect(boxes.get('b')).toMatchObject({ left: 0, top: 0.5, width: 0.5, right: false, bottom: true });
    expect(boxes.get('c')).toMatchObject({ left: 0.5, top: 0.5, width: 0.5, right: true, bottom: true });
  });
});

describe('TabLayoutIcon', () => {
  let root: GlyphNode | null;
  let blinking: boolean;
  let icon: TabLayoutIcon;
  const box = (id: string) => icon.el.querySelector<HTMLElement>(`[data-pane-id="${id}"]`);

  beforeEach(async () => {
    vi.useFakeTimers();
    root = split('vertical', [1, 1], [leaf('a'), leaf('b')]);
    blinking = true;
    icon = new TabLayoutIcon(() => root, () => blinking);
    icon.relayout();
    await flush();
  });
  afterEach(() => {
    icon.dispose();
    vi.useRealTimers();
  });

  it('is a decorative box of one box per pane, placed in percent with a 1 px gap off the far edges', () => {
    expect(icon.el.className).toBe('tab-layout-icon');
    expect(icon.el.getAttribute('aria-hidden')).toBe('true');
    expect([...icon.el.children].map((c) => (c as HTMLElement).dataset.paneId)).toEqual(['a', 'b']);
    expect(box('a')!.style.left).toBe('0%');
    expect(box('a')!.style.width).toBe('calc(50% - 1px)');
    expect(box('b')!.style.left).toBe('50%');
    expect(box('b')!.style.width).toBe('50%');
  });

  it('shows the stand-in until a pane has its color', () => {
    expect(icon.colorShown('a')).toBe(STAND_IN_SHELL_COLOR);
    icon.setColor('a', '#2a7d3b');
    expect(icon.colorShown('a')).toBe('#2a7d3b');
  });

  it('flips a pane once per 250 ms timer, a change while it is armed doing nothing', () => {
    icon.setColor('a', '#2a7d3b');
    icon.change('a');
    vi.advanceTimersByTime(BLINK_MS - 1);
    icon.change('a');
    expect(icon.colorShown('a')).toBe('#2a7d3b');
    vi.advanceTimersByTime(1);
    expect(icon.colorShown('a')).toBe(alternateColor('#2a7d3b'));
    // No change since: it rests on the alternate.
    vi.advanceTimersByTime(BLINK_MS * 4);
    expect(icon.colorShown('a')).toBe(alternateColor('#2a7d3b'));
    icon.change('a');
    vi.advanceTimersByTime(BLINK_MS);
    expect(icon.colorShown('a')).toBe('#2a7d3b');
    expect(icon.colorShown('b')).toBe(STAND_IN_SHELL_COLOR);
  });

  it('does not blink while blinking is off, and turning it off mid-blink restores the color', () => {
    icon.setColor('a', '#2a7d3b');
    icon.change('a');
    vi.advanceTimersByTime(BLINK_MS);
    expect(icon.colorShown('a')).toBe(alternateColor('#2a7d3b'));
    icon.change('a');
    blinking = false;
    icon.setBlinking(false);
    expect(icon.colorShown('a')).toBe('#2a7d3b');
    vi.advanceTimersByTime(BLINK_MS * 2);
    expect(icon.colorShown('a')).toBe('#2a7d3b');
    icon.change('a');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a surviving pane\'s color over a relayout and drops a gone pane\'s timer', async () => {
    icon.setColor('a', '#2a7d3b');
    icon.change('b');
    root = leaf('a');
    icon.relayout();
    await flush();
    expect(box('b')).toBeNull();
    expect(icon.colorShown('a')).toBe('#2a7d3b');
    expect(box('a')!.style.width).toBe('100%');
    expect(vi.getTimerCount()).toBe(0);
  });

  it("lays out the tree as it is once the change under way is done, not as it was when asked (a pane made or removed)", async () => {
    // Asked while the tree is still in its old shape (onLeafCreated, onLeafRemoved), then changed.
    icon.relayout();
    root = split('vertical', [1, 1, 1], [leaf('a'), leaf('b'), leaf('c')]);
    await flush();
    expect([...icon.el.children].map((c) => (c as HTMLElement).dataset.paneId)).toEqual(['a', 'b', 'c']);
    icon.relayout();
    root = leaf('c');
    await flush();
    expect([...icon.el.children].map((c) => (c as HTMLElement).dataset.paneId)).toEqual(['c']);
  });

  it("keeps a pane's color given before its box is made, and paints the box in it", async () => {
    icon.setColor('c', '#2a7d3b');
    root = split('vertical', [1, 1], [leaf('a'), leaf('c')]);
    icon.relayout();
    await flush();
    expect(icon.colorShown('c')).toBe('#2a7d3b');
    expect(box('c')!.style.backgroundColor).toBe('rgb(42, 125, 59)');
  });

  it('clears its timers when disposed', () => {
    icon.change('a');
    icon.change('b');
    icon.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
