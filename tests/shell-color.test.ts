import { afterEach, describe, expect, it, vi } from 'vitest';
import { alternateColor, dominantColor, shellIconColor, STAND_IN_SHELL_COLOR } from '../src/shell-color';

function pixels(list: [number, number, number, number][]): Uint8ClampedArray {
  return Uint8ClampedArray.from(list.flat());
}

describe('dominantColor', () => {
  it('picks the fill over the glyph, ignoring see-through and edge pixels', () => {
    const fill: [number, number, number, number] = [0x2a, 0x7d, 0x3b, 255];
    const glyph: [number, number, number, number] = [255, 255, 255, 255];
    const edge: [number, number, number, number] = [9, 9, 9, 120];
    const clear: [number, number, number, number] = [0, 0, 0, 0];
    expect(dominantColor(pixels([fill, fill, fill, glyph, glyph, edge, edge, edge, edge, clear, clear, clear, clear, clear]))).toBe('#2a7d3b');
  });
  it('is null when no pixel is opaque', () => {
    expect(dominantColor(pixels([[0, 0, 0, 0], [5, 5, 5, 100]]))).toBeNull();
  });
});

describe('alternateColor', () => {
  it('takes 40 points of lightness off a light color', () => {
    expect(alternateColor('#e6e6e6')).toBe('#808080');
  });
  it('adds 40 points of lightness to a dark color, black too', () => {
    expect(alternateColor('#0d0d0d')).toBe('#737373');
    expect(alternateColor('#000000')).toBe('#666666');
  });
  it('keeps the hue and saturation', () => {
    // hsl(210, 100%, 30%) → hsl(210, 100%, 70%)
    expect(alternateColor('#004d99')).toBe('#66b3ff');
  });
});

describe('shellIconColor', () => {
  const realImage = globalThis.Image;
  afterEach(() => { globalThis.Image = realImage; });

  it('is the stand-in when the icon cannot be drawn, and asks once per icon', async () => {
    const made = vi.fn();
    class FailingImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) { made(); queueMicrotask(() => this.onerror?.()); }
    }
    globalThis.Image = FailingImage as unknown as typeof Image;
    const url = 'data:image/svg+xml,broken-test-icon';
    expect(await shellIconColor(url)).toBe(STAND_IN_SHELL_COLOR);
    expect(await shellIconColor(url)).toBe(STAND_IN_SHELL_COLOR);
    expect(made).toHaveBeenCalledTimes(1);
  });
});
