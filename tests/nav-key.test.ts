import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { focusedFrameOf } from '../src/frame-focus';
import { SplitViewTree } from '../src/split-view';
import { APP_ACTION_EVENT } from '../src/app-actions';

function frame(): HTMLIFrameElement {
  const f = document.createElement('iframe');
  document.body.appendChild(f);
  return f;
}

/** A tree whose one pane shows `page` as its item (or no page). */
function treeShowing(page: HTMLIFrameElement | null): SplitViewTree {
  const view = new SplitViewTree(document.createElement('div'), {} as never);
  const leaf = {
    kind: 'leaf', parent: null,
    segmentManager: { findIframeIdByWindow: (w: Window) => (page && w === page.contentWindow ? 'item-1' : null), getVisibleIframesSorted: () => [] },
  };
  (view as unknown as { _root: unknown })._root = leaf;
  return view;
}

/** The tree's own listeners go; its fake pane has nothing to close. */
function end(view: SplitViewTree): void {
  (view as unknown as { _root: unknown })._root = null;
  view.dispose();
}

const navKey = (source: Window, key: string, shiftKey = false) =>
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: '_nav_key', data: { key, shiftKey } }, source }));

describe('page keyboard shortcuts (_nav_key) count only from the page with the keyboard (RFC 11.3)', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('finds the sender only when its frame is the focused element', () => {
    const a = frame();
    const b = frame();
    expect(focusedFrameOf(a.contentWindow)).toBeNull();
    a.focus();
    if (document.activeElement !== a) Object.defineProperty(document, 'activeElement', { value: a, configurable: true });
    expect(focusedFrameOf(a.contentWindow)).toBe(a);
    expect(focusedFrameOf(b.contentWindow)).toBeNull();
    expect(focusedFrameOf(null)).toBeNull();
    delete (document as { activeElement?: unknown }).activeElement;
  });

  it('ignores Alt+F11 from a page that does not have the keyboard', () => {
    const page = frame();
    const view = treeShowing(page);
    const keys = vi.fn();
    document.addEventListener(APP_ACTION_EVENT, keys);
    navKey(page.contentWindow!, 'F11');
    expect(keys).not.toHaveBeenCalled();
    Object.defineProperty(document, 'activeElement', { value: page, configurable: true });
    navKey(page.contentWindow!, 'F11');
    expect(keys).toHaveBeenCalledTimes(1);
    expect((keys.mock.calls[0]![0] as CustomEvent).detail).toBe('toggleMaximized');
    delete (document as { activeElement?: unknown }).activeElement;
    document.removeEventListener(APP_ACTION_EVENT, keys);
    end(view);
  });

  it('acts on Alt+F11 once, in the tab whose pane shows the page, however many tabs there are', () => {
    const page = frame();
    const trees = [treeShowing(null), treeShowing(page), treeShowing(null)];
    const keys = vi.fn();
    document.addEventListener(APP_ACTION_EVENT, keys);
    Object.defineProperty(document, 'activeElement', { value: page, configurable: true });
    navKey(page.contentWindow!, 'F11');
    expect(keys).toHaveBeenCalledTimes(1);
    expect((keys.mock.calls[0]![0] as CustomEvent).detail).toBe('toggleMaximized');
    delete (document as { activeElement?: unknown }).activeElement;
    document.removeEventListener(APP_ACTION_EVENT, keys);
    for (const t of trees) end(t);
  });
});
