import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TabDragController, tearOffWindowOrigin } from '../src/tab-drag';

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left, top, width, height,
    right: left + width, bottom: top + height,
    x: left, y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

/** A tab bar at y 0..32 spanning x 100..500, holding two 120px tabs. */
function setup() {
  document.body.innerHTML = '';
  const tabBar = document.createElement('div');
  tabBar.getBoundingClientRect = () => rect(100, 0, 400, 32);
  document.body.appendChild(tabBar);

  const tabs = [0, 1].map((i) => {
    const tab = document.createElement('div');
    tab.className = 'titlebar-tab';
    tab.dataset.tabId = `s${i}`;
    tab.getBoundingClientRect = () => rect(110 + i * 120, 4, 120, 28);
    tabBar.appendChild(tab);
    return tab;
  });

  const callbacks = {
    onReorder: vi.fn(),
    onTearOff: vi.fn(),
    canTearOff: () => true,
    onDragMove: vi.fn(),
    onDragEnd: vi.fn(),
  };
  const controller = new TabDragController(tabBar, callbacks);
  tabs.forEach((t) => controller.attachTab(t));
  return { tabBar, tabs, callbacks };
}

function mouse(target: EventTarget, type: string, clientX: number, clientY: number) {
  target.dispatchEvent(new MouseEvent(type, {
    // A move holds the left button, as a drag's does.
    bubbles: true, button: 0, buttons: type === 'mousemove' ? 1 : 0, clientX, clientY,
    screenX: clientX + 1000, screenY: clientY + 500,
  }));
}

describe('tearOffWindowOrigin', () => {
  it('offsets the window so the anchor lands under the cursor', () => {
    expect(tearOffWindowOrigin(1500, 520, { x: 140, y: 18 })).toEqual({ x: 1360, y: 502 });
  });
});

describe('TabDragController tear-off', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => { ctx = setup(); });

  it('anchors to the grab point, shifted into the first tab slot', () => {
    // Grab the second tab 30px from its left edge, 18px down the window.
    mouse(ctx.tabs[1], 'mousedown', 260, 18);
    mouse(document, 'mousemove', 260, 300);
    mouse(document, 'mouseup', 260, 300);

    expect(ctx.callbacks.onTearOff).toHaveBeenCalledTimes(1);
    const [tabId, screenX, screenY, anchor] = ctx.callbacks.onTearOff.mock.calls[0];
    expect(tabId).toBe('s1');
    expect([screenX, screenY]).toEqual([1260, 800]);
    // First slot starts at x=110; grab was 30px into the tab.
    expect(anchor).toEqual({ x: 140, y: 18 });
  });
});

describe('TabDragController horizontal drag out of the window', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => { ctx = setup(); });

  it('tears off when dragged sideways out of the window at tab-bar height', () => {
    // jsdom's window is 1024px wide; leave it to the right without leaving the bar's height.
    mouse(ctx.tabs[0], 'mousedown', 150, 18);
    mouse(document, 'mousemove', window.innerWidth + 50, 18);
    mouse(document, 'mouseup', window.innerWidth + 50, 18);

    expect(ctx.callbacks.onDragMove).toHaveBeenCalled();
    expect(ctx.callbacks.onTearOff).toHaveBeenCalledTimes(1);
    expect(ctx.callbacks.onReorder).not.toHaveBeenCalled();
  });

  it('still reorders within the tab bar, including past the last tab', () => {
    mouse(ctx.tabs[0], 'mousedown', 150, 18);
    mouse(document, 'mousemove', 800, 18);
    mouse(document, 'mouseup', 800, 18);

    expect(ctx.callbacks.onTearOff).not.toHaveBeenCalled();
    expect(ctx.callbacks.onReorder).toHaveBeenCalledWith(0, 2);
  });

  it('reorders between tabs', () => {
    mouse(ctx.tabs[0], 'mousedown', 150, 18);
    mouse(document, 'mousemove', 360, 18);
    mouse(document, 'mouseup', 360, 18);

    expect(ctx.callbacks.onTearOff).not.toHaveBeenCalled();
    expect(ctx.callbacks.onReorder).toHaveBeenCalledWith(0, 2);
  });
});

describe('TabDragController: a drag abandoned', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => { ctx = setup(); });

  const started = () => {
    mouse(ctx.tabs[0], 'mousedown', 150, 18);
    mouse(document, 'mousemove', 300, 18);
    expect(document.querySelector('.tab-drag-ghost')).not.toBeNull();
    expect(document.querySelector('.tab-drag-placeholder')).not.toBeNull();
  };
  const putBack = () => {
    expect(document.querySelector('.tab-drag-ghost')).toBeNull();
    expect(document.querySelector('.tab-drag-placeholder')).toBeNull();
    expect(ctx.tabs[0].classList.contains('dragging')).toBe(false);
    expect([...ctx.tabBar.children]).toEqual(ctx.tabs);
    // Its release, should it come, does nothing.
    mouse(document, 'mouseup', 450, 18);
    expect(ctx.callbacks.onReorder).not.toHaveBeenCalled();
    expect(ctx.callbacks.onTearOff).not.toHaveBeenCalled();
  };

  it('by Esc puts the tab back', () => {
    started();
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    putBack();
    expect(ctx.callbacks.onDragEnd).toHaveBeenCalledTimes(1);
  });

  it('by the window losing the focus puts the tab back', () => {
    started();
    window.dispatchEvent(new Event('blur'));
    putBack();
  });

  it('by a move with no button held (released outside the window) puts the tab back', () => {
    started();
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 320, clientY: 18, buttons: 0 }));
    putBack();
  });

  it('leaves Esc alone when no tab is dragged', () => {
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(false);
  });
});
