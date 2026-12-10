import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINE_FEED_RUNTIME } from '../../src/protocol/page-runtime';
import { runtimeFrame, RuntimeFrame } from '../canvas/runtime-frame';

describe('line feed runtime: the press that gave the page the keyboard (docs/protocol-implementation.md)', () => {
  let rf: RuntimeFrame | null = null;
  afterEach(() => { rf?.dispose(); rf = null; });

  it('reaches the element under it as a click, which takes the focus if it can', () => {
    let input: HTMLInputElement | null = null;
    rf = runtimeFrame({
      code: LINE_FEED_RUNTIME,
      before: (win) => {
        input = win.document.createElement('input');
        win.document.body.appendChild(input);
        win.document.elementFromPoint = () => input;
      },
    });
    const clicks = vi.fn();
    input!.addEventListener('click', (e) => clicks((e as MouseEvent).clientX, (e as MouseEvent).clientY));
    // Not from the terminal: ignored.
    rf.win.dispatchEvent(new rf.win.MessageEvent('message', { data: { name: '_click', data: { x: 1, y: 1 } }, source: rf.win }));
    expect(clicks).not.toHaveBeenCalled();
    rf.send('_click', { x: 3, y: 4 });
    expect(clicks).toHaveBeenCalledWith(3, 4);
    expect(rf.win.document.activeElement).toBe(input);
  });
});

describe('line feed runtime: a file dropped on the shield (docs/protocol-implementation.md)', () => {
  let rf: RuntimeFrame | null = null;
  afterEach(() => { rf?.dispose(); rf = null; });

  it('is delivered to the program as @drop, as a drop on the page itself is', async () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    const file = new rf.win.File(['hi'], 'a.txt', { type: 'text/plain' });
    rf.send('_drop', [file]);
    await new Promise((r) => setTimeout(r, 50));
    expect(rf.named('@drop').map((m) => m.data)).toEqual([{ name: 'a.txt', size: 2, type: 'text/plain', data: btoa('hi') }]);
  });
});

describe('the page runtime: no browser surface in a program\'s page', () => {
  let rf: RuntimeFrame | null = null;
  afterEach(() => { rf?.dispose(); rf = null; });

  it('shows no engine menu on a right click: the page has only the menu it draws itself', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    const plain = new rf.win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    rf.win.document.body.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    // A page that draws its own menu still hears the event.
    let drew = false;
    rf.win.document.body.addEventListener('contextmenu', (e: Event) => { drew = true; e.preventDefault(); });
    const own = new rf.win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    rf.win.document.body.dispatchEvent(own);
    expect(drew).toBe(true);
  });
});

describe('the page runtime: nothing dragged out of a program\'s page', () => {
  let rf: RuntimeFrame | null = null;
  afterEach(() => { rf?.dispose(); rf = null; });

  it('starts no drag of an image, a link or selected text; an element the page made draggable still drags', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    const doc = rf.win.document;
    const drag = (target: EventTarget) => {
      const e = new rf!.win.Event('dragstart', { bubbles: true, cancelable: true });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const img = doc.createElement('img');
    const link = doc.createElement('a');
    link.href = 'https://example.com/';
    const text = doc.createTextNode('selected');
    const own = doc.createElement('div');
    own.setAttribute('draggable', 'true');
    doc.body.append(img, link, text, own);
    expect(drag(img)).toBe(true);
    expect(drag(link)).toBe(true);
    expect(drag(text)).toBe(true);
    expect(drag(own)).toBe(false);
  });
});

describe('the page runtime: a link in a page takes nothing anywhere', () => {
  let rf: RuntimeFrame | null = null;
  afterEach(() => { rf?.dispose(); rf = null; });

  const clickOn = (href: string | null, init: MouseEventInit & { type?: string; target?: string } = {}) => {
    const a = rf!.win.document.createElement('a');
    if (href !== null) a.setAttribute('href', href);
    if (init.target) a.setAttribute('target', init.target);
    const text = rf!.win.document.createElement('span');
    a.appendChild(text);
    rf!.win.document.body.appendChild(a);
    const e = new rf!.win.MouseEvent(init.type ?? 'click', { bubbles: true, cancelable: true, button: init.button ?? 0 });
    text.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it('prevents a link to another document, whatever its target, and a middle click on any link', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    expect(clickOn('https://example.com/')).toBe(true);
    expect(clickOn('https://example.com/', { target: '_blank' })).toBe(true);
    expect(clickOn('file:///etc/hosts')).toBe(true);
    expect(clickOn('page.html')).toBe(true);
    expect(clickOn('#part', { type: 'auxclick', button: 1 })).toBe(true);
    expect(clickOn('javascript:void 0', { type: 'auxclick', button: 1 })).toBe(true);
  });

  it('follows a link within the page by script, scrolling to its part, the engine never navigating', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    const part = rf.win.document.createElement('h2');
    part.id = 'part two';
    rf.win.document.body.appendChild(part);
    const named = rf.win.document.createElement('a');
    named.setAttribute('name', 'old');
    rf.win.document.body.appendChild(named);
    const scrolled: string[] = [];
    rf.win.Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.id || this.getAttribute('name') || ''); };
    const top = vi.fn();
    rf.win.scrollTo = top as never;
    expect(clickOn('#part%20two')).toBe(true);
    expect(clickOn('#old')).toBe(true);
    expect(clickOn('#')).toBe(true);
    expect(clickOn('#nowhere')).toBe(true);
    expect(scrolled).toEqual(['part two', 'old']);
    expect(top).toHaveBeenCalledTimes(1);
  });

  it('leaves a javascript: link to the page (it runs there, in its sandbox), and an anchor that is no link', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    expect(clickOn('javascript:void 0')).toBe(false);
    expect(clickOn(' JavaScript:void 0')).toBe(false);
    expect(clickOn(null)).toBe(false);
  });

  it('prevents a script\'s own click on a link too', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    const a = rf.win.document.createElement('a');
    a.href = 'https://example.com/';
    rf.win.document.body.appendChild(a);
    let prevented = false;
    rf.win.document.body.addEventListener('click', (e: Event) => { prevented = e.defaultPrevented; });
    a.click();
    expect(prevented).toBe(true);
  });
});
