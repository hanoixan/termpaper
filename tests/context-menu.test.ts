import { describe, expect, it } from 'vitest';
import { suppressBrowserMenus } from '../src/context-menu';

const menuOn = (target: Element) => {
  const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
  target.dispatchEvent(e);
  return e.defaultPrevented;
};
const middleDownOn = (target: Element) => {
  const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 });
  target.dispatchEvent(e);
  return e.defaultPrevented;
};

describe('suppressBrowserMenus', () => {
  it('keeps WebView2\'s own menu (Reload, Save as, Inspect) off the app\'s chrome, such as a tab', () => {
    const stop = suppressBrowserMenus(document);
    const tab = document.createElement('div');
    tab.className = 'titlebar-tab';
    document.body.appendChild(tab);
    try {
      expect(menuOn(tab)).toBe(true);
      // A middle press starts no autoscroll.
      expect(middleDownOn(tab)).toBe(true);
    } finally {
      tab.remove();
      stop();
    }
  });

  it('leaves the menu of a text field the user types in (cut, copy, paste)', () => {
    const stop = suppressBrowserMenus(document);
    const field = document.createElement('input');
    document.body.appendChild(field);
    try {
      expect(menuOn(field)).toBe(false);
    } finally {
      field.remove();
      stop();
    }
  });

  it('leaves a menu the app shows itself to the app (it prevents the default already)', () => {
    const stop = suppressBrowserMenus(document);
    const pane = document.createElement('div');
    let opened = false;
    pane.addEventListener('contextmenu', (e) => { e.preventDefault(); opened = true; });
    document.body.appendChild(pane);
    try {
      expect(menuOn(pane)).toBe(true);
      expect(opened).toBe(true);
    } finally {
      pane.remove();
      stop();
    }
  });
});
