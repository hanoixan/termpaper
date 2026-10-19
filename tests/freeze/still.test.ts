import { describe, expect, it, vi } from 'vitest';
import { emptyBox, savedPicture, stillPicture } from '../../src/freeze/still';

describe('pictures of stills (spec 2.2)', () => {
  it('is an empty box of the item\'s size without a still', async () => {
    const box = await stillPicture(null);
    expect(box.className).toBe('termpaper-still-empty');
    expect([box.style.width, box.style.height]).toEqual(['100%', '100%']);
  });

  it('closes the still\'s bitmap, and falls back to an empty box when it cannot encode it', async () => {
    const close = vi.fn();
    const picture = await stillPicture({ bitmap: { close } as unknown as ImageBitmap, width: 2, height: 2 });
    expect(close).toHaveBeenCalled();
    expect(picture.className).toBe('termpaper-still-empty'); // jsdom has no 2D canvas
  });

  it('restores a saved still as an image, and an empty one as an empty box', () => {
    const img = savedPicture('data:image/png;base64,AAAA') as HTMLImageElement;
    expect([img.tagName, img.src, img.className]).toEqual(['IMG', 'data:image/png;base64,AAAA', 'termpaper-still']);
    expect(savedPicture('').className).toBe(emptyBox().className);
  });
});
