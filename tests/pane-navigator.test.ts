// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PaneNavigator } from '../src/pane-navigator';
import type { NavigationDirection } from '../src/pane-navigator';

/** Panes by name, with the items each shows; neighbours by direction. */
function setUp(items: Record<string, string[]>, neighbors: Record<string, Partial<Record<NavigationDirection, string>>>) {
  const panes = Object.fromEntries(Object.entries(items).map(([name, ids]) => [name, {
    name,
    segmentManager: { getVisibleIframesSorted: () => ids.map((id) => ({ id })) },
  }]));
  const went: string[] = [];
  const nav = new PaneNavigator<(typeof panes)[string]>({
    neighbor: (p, d) => panes[neighbors[p.name]?.[d] ?? ''] ?? null,
    focus: (p, item, entering) => went.push(`${p.name}:${item ?? 'terminal'}${entering ? ' (entering)' : ''}`),
    edge: (d) => went.push(`edge ${d}`),
  });
  return { panes, went, nav };
}

describe('Alt+Arrow', () => {
  const { panes, went, nav } = setUp(
    { a: ['a1', 'a2'], b: ['b1'], c: [] },
    { a: { down: 'b', right: 'c' }, b: { up: 'a' }, c: { left: 'a' } },
  );
  const step = (pane: string, at: string | null, d: NavigationDirection) => {
    went.length = 0;
    nav.move(panes[pane], at, d);
    return went[0];
  };

  it('from a terminal: up to its last item, out of the pane down, left and right', () => {
    expect(step('a', null, 'up')).toBe('a:a2');
    expect(step('a', null, 'down')).toBe('b:b1 (entering)');
    expect(step('a', null, 'right')).toBe('c:terminal (entering)');
    expect(step('c', null, 'up')).toBe('edge up');
  });

  it('from an item: through the pane\'s items, its terminal below them, the pane above past the first', () => {
    expect(step('a', 'a2', 'up')).toBe('a:a1');
    expect(step('a', 'a1', 'down')).toBe('a:a2');
    expect(step('a', 'a2', 'down')).toBe('a:terminal');
    expect(step('b', 'b1', 'up')).toBe('a:terminal (entering)');
    expect(step('a', 'a1', 'up')).toBe('edge up');
    expect(step('a', 'a1', 'right')).toBe('c:terminal (entering)');
  });

  it('from an item no longer in view: down to the first item, up out of the pane', () => {
    expect(step('a', 'gone', 'down')).toBe('a:a1');
    expect(step('b', 'gone', 'up')).toBe('a:terminal (entering)');
    expect(step('c', 'gone', 'down')).toBe('c:terminal');
  });
});
