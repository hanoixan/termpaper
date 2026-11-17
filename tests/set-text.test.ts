// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { setText } from '../src/set-text';

describe('setText', () => {
  it('changes the one Text node in place, so no node is replaced', () => {
    const el = document.createElement('span');
    el.textContent = 'a';
    const node = el.firstChild;
    setText(el, 'b');
    expect(el.textContent).toBe('b');
    expect(el.firstChild).toBe(node);
    expect(el.childNodes.length).toBe(1);
  });

  it('sets the text of an empty element, or of one holding anything else', () => {
    const empty = document.createElement('span');
    setText(empty, 'x');
    expect(empty.textContent).toBe('x');
    const mixed = document.createElement('span');
    mixed.innerHTML = '<b>1</b>2';
    setText(mixed, 'y');
    expect(mixed.innerHTML).toBe('y');
  });

  it('leaves unchanged text alone', () => {
    const el = document.createElement('span');
    el.innerHTML = '<i>z</i>';
    const child = el.firstChild;
    setText(el, 'z');
    expect(el.firstChild).toBe(child);
  });
});
