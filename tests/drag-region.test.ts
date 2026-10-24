import { describe, it, expect } from 'vitest';
import { isDoubleClickOnDragRegion } from '../src/drag-region';

function press(target: Element, init: MouseEventInit): MouseEvent {
  const e = new MouseEvent('mousedown', { bubbles: true, ...init });
  Object.defineProperty(e, 'target', { value: target });
  return e;
}

describe('a double-click on the title bar', () => {
  const region = document.createElement('div');
  region.setAttribute('data-tauri-drag-region', '');
  const off = document.createElement('div');
  off.setAttribute('data-tauri-drag-region', 'false');
  const plain = document.createElement('div');

  it('is the left button\'s second press on a drag region', () => {
    expect(isDoubleClickOnDragRegion(press(region, { button: 0, detail: 2 }))).toBe(true);
  });

  it('is not a single press (a drag), another button, or a third press', () => {
    expect(isDoubleClickOnDragRegion(press(region, { button: 0, detail: 1 }))).toBe(false);
    expect(isDoubleClickOnDragRegion(press(region, { button: 2, detail: 2 }))).toBe(false);
    expect(isDoubleClickOnDragRegion(press(region, { button: 0, detail: 3 }))).toBe(false);
  });

  it('is not on an element that is no drag region, or whose region is turned off', () => {
    expect(isDoubleClickOnDragRegion(press(plain, { button: 0, detail: 2 }))).toBe(false);
    expect(isDoubleClickOnDragRegion(press(off, { button: 0, detail: 2 }))).toBe(false);
  });
});
