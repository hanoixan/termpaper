import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINE_FEED_RUNTIME } from '../../src/protocol/page-runtime';
import { runtimeFrame, RuntimeFrame } from '../canvas/runtime-frame';

describe('line feed runtime: the press that gave the page the keyboard (appendix B.3)', () => {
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

describe('line feed runtime: a file dropped on the shield (appendix B.3)', () => {
  let rf: RuntimeFrame | null = null;
  afterEach(() => { rf?.dispose(); rf = null; });

  it('is delivered to the program as drop, as a drop on the page itself is', async () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    const file = new rf.win.File(['hi'], 'a.txt', { type: 'text/plain' });
    rf.send('_drop', [file]);
    await new Promise((r) => setTimeout(r, 50));
    expect(rf.named('drop').map((m) => m.data)).toEqual([{ name: 'a.txt', size: 2, type: 'text/plain', data: btoa('hi') }]);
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
