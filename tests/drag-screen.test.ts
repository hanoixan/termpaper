/**
 * A drag across windows where no window knows its place (Wayland, KWin reading each page's place): the
 * pointer put on the screen by the window dragged from, found in its page by the window under it.
 */
import { describe, it, expect, vi } from 'vitest';
import { DragPlace, pagePlaceOf, toPage, toScreen } from '../src/drag-screen';

describe('a drag\'s pointer across windows by their pages\' places', () => {
  it('a page\'s place from KWin\'s client area, its zoom from its width', () => {
    expect(pagePlaceOf({ x: 640, y: 60, width: 560 }, 560)).toEqual({ x: 640, y: 60, scale: 1 });
    expect(pagePlaceOf({ x: 0, y: 0, width: 1000 }, 800)).toEqual({ x: 0, y: 0, scale: 1.25 });
    expect(pagePlaceOf({ x: 5, y: 6, width: 0 }, 800).scale).toBe(1);
  });

  it('a point off the dragging page, on the screen, then in the page under it', () => {
    const source = { x: 40, y: 60, scale: 1 };
    const target = { x: 640, y: 60, scale: 1.25 };
    const screen = toScreen(source, 760, 200);
    expect(screen).toEqual({ x: 800, y: 260 });
    expect(toPage(target, screen.x, screen.y)).toEqual({ x: 128, y: 160 });
  });

  it('read once a drag, again for the next; a read the drag outlived comes to nothing', async () => {
    let n = 0;
    let release: () => void = () => {};
    const read = vi.fn(() => new Promise<{ x: number; y: number; scale: number }>((done) => {
      const place = { x: ++n, y: 0, scale: 1 };
      release = () => done(place);
    }));
    const place = new DragPlace(read);
    const first = place.current();
    const again = place.current();
    release();
    expect((await first)?.x).toBe(1);
    expect((await again)?.x).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);
    const outlived = place.current();
    place.end();
    const next = place.current();
    release();
    expect(await outlived).toBeNull();
    expect((await next)?.x).toBe(2);
  });

  it('a read that fails: no place', async () => {
    const place = new DragPlace(() => Promise.reject(new Error('no KWin')));
    expect(await place.current()).toBeNull();
  });
});
