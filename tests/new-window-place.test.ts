/**
 * A new window from the menu (New Window, the [+] dropdown) opens at the default size, a cascade step down
 * and right of the window it was asked from, kept inside that screen's work area (issue #23: it took the
 * asking window's size, which could be the whole screen).
 */
import { describe, expect, it } from 'vitest';
import { newWindowPlace } from '../src/window-options';

const FHD = { x: 0, y: 0, width: 1920, height: 1040 };

describe('newWindowPlace', () => {
  it('is the default size, a cascade step on, whatever the size of the window it came from', () => {
    expect(newWindowPlace({ x: 100, y: 80 }, FHD)).toEqual({ x: 132, y: 112, width: 900, height: 600 });
  });

  it('is the default size from a maximized window', () => {
    expect(newWindowPlace({ x: 0, y: 0 }, FHD)).toEqual({ x: 32, y: 32, width: 900, height: 600 });
  });

  it('stays inside the work area near its far corner', () => {
    expect(newWindowPlace({ x: 1800, y: 1000 }, FHD)).toEqual({ x: 1020, y: 440, width: 900, height: 600 });
  });

  it('keeps to a second screen to the left, and shrinks to a small one', () => {
    const left = { x: -1280, y: 0, width: 1280, height: 500 };
    expect(newWindowPlace({ x: -1270, y: 10 }, left)).toEqual({ x: -1238, y: 0, width: 900, height: 500 });
  });

  it('is a step on without a work area to go by', () => {
    expect(newWindowPlace({ x: 5, y: 6 }, null)).toEqual({ x: 37, y: 38, width: 900, height: 600 });
  });

  it('matches the first window in tauri.conf.json', async () => {
    const { readFileSync } = await import('node:fs');
    const conf = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')) as { app: { windows: { width: number; height: number }[] } };
    const { width, height } = newWindowPlace({ x: 0, y: 0 }, null);
    expect({ width, height }).toEqual({ width: conf.app.windows[0].width, height: conf.app.windows[0].height });
  });
});
