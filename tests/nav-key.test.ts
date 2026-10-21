import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { focusedFrameOf } from '../src/frame-focus';
import { SplitViewTree } from '../src/split-view';

function frame(): HTMLIFrameElement {
  const f = document.createElement('iframe');
  document.body.appendChild(f);
  return f;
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
    const view = new SplitViewTree(document.createElement('div'), {} as never);
    const keys = vi.fn();
    document.addEventListener('keydown', keys);
    const page = frame();
    navKey(page.contentWindow!, 'F11');
    expect(keys).not.toHaveBeenCalled();
    Object.defineProperty(document, 'activeElement', { value: page, configurable: true });
    navKey(page.contentWindow!, 'F11');
    expect(keys).toHaveBeenCalledTimes(1);
    delete (document as { activeElement?: unknown }).activeElement;
    document.removeEventListener('keydown', keys);
    void view;
  });
});
