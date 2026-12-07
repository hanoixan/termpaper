import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DRAG_START_PX, PaneDragController } from '../src/pane-drag';

function mouse(type: string, clientX: number, clientY: number, buttons = type === 'mouseup' ? 0 : 1, target: EventTarget = document) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX, clientY, screenX: clientX + 1000, screenY: clientY + 500 });
  target.dispatchEvent(e);
  return e;
}

describe('a pane dragged by its bar', () => {
  const callbacks = { move: vi.fn(), drop: vi.fn(), cancel: vi.fn() };
  let drag: PaneDragController<string>;
  const ghost = () => document.querySelector<HTMLElement>('.pane-drag-ghost');

  beforeEach(() => {
    document.body.innerHTML = '';
    callbacks.move.mockReset();
    callbacks.drop.mockReset();
    callbacks.cancel.mockReset();
    drag = new PaneDragController(callbacks);
  });
  afterEach(() => drag.cancel());

  const press = (x = 100, y = 20, button = 0) => drag.press(new MouseEvent('mousedown', { button, clientX: x, clientY: y }), 'pane-1', 'pwsh  C:\\work');

  it('is a click until the pointer goes past the threshold: no drag, no drop', () => {
    press();
    mouse('mousemove', 100 + DRAG_START_PX - 1, 20 + DRAG_START_PX - 1);
    expect(drag.isDragging).toBe(false);
    expect(callbacks.move).not.toHaveBeenCalled();
    mouse('mouseup', 103, 22);
    expect(callbacks.drop).not.toHaveBeenCalled();
    expect(callbacks.cancel).not.toHaveBeenCalled();
    // Ended: a later move is nothing to it.
    mouse('mousemove', 300, 300);
    expect(callbacks.move).not.toHaveBeenCalled();
  });

  it('past the threshold drags: a ghost with the pane\'s title follows, the cursor the drag\'s, each move told', () => {
    press();
    mouse('mousemove', 100 + DRAG_START_PX, 20);
    expect(drag.isDragging).toBe(true);
    expect(ghost()?.textContent).toBe('pwsh  C:\\work');
    expect(document.body.classList.contains('termpaper-dragging')).toBe(true);
    mouse('mousemove', 300, 200);
    expect(ghost()!.style.left).toBe('312px');
    expect(ghost()!.style.top).toBe('212px');
    expect(callbacks.move).toHaveBeenLastCalledWith('pane-1', { clientX: 300, clientY: 200, screenX: 1300, screenY: 700 });
  });

  it('let go: dropped where it was let go, the ghost and the cursor gone', () => {
    press();
    mouse('mousemove', 200, 200);
    mouse('mouseup', 250, 210);
    expect(callbacks.drop).toHaveBeenCalledWith('pane-1', { clientX: 250, clientY: 210, screenX: 1250, screenY: 710 });
    expect(callbacks.cancel).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
    expect(document.body.classList.contains('termpaper-dragging')).toBe(false);
    expect(drag.isDragging).toBe(false);
  });

  it('Esc abandons it: nothing dropped, and the key goes no further', () => {
    press();
    mouse('mousemove', 200, 200);
    const later = vi.fn();
    document.addEventListener('keydown', later);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    document.removeEventListener('keydown', later);
    expect(esc.defaultPrevented).toBe(true);
    expect(later).not.toHaveBeenCalled();
    expect(callbacks.cancel).toHaveBeenCalledWith('pane-1');
    mouse('mouseup', 250, 210);
    expect(callbacks.drop).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
  });

  it('leaves Esc alone before the drag starts', () => {
    press();
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(false);
  });

  it('abandoned when the window loses the focus, or a move comes with no button held', () => {
    press();
    mouse('mousemove', 200, 200);
    window.dispatchEvent(new Event('blur'));
    expect(callbacks.cancel).toHaveBeenCalledTimes(1);
    press();
    mouse('mousemove', 200, 200);
    mouse('mousemove', 220, 200, 0);
    expect(callbacks.cancel).toHaveBeenCalledTimes(2);
    expect(callbacks.drop).not.toHaveBeenCalled();
  });

  it('starts from the left button only', () => {
    press(100, 20, 2);
    mouse('mousemove', 300, 300);
    expect(callbacks.move).not.toHaveBeenCalled();
  });
});
