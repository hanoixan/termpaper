import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { updateSetting } from '../src/settings';
import { log } from '../src/log';

const flush = () => new Promise((r) => setTimeout(r, 0));
const OPAQUE = 'rgb(30, 30, 46)';

describe('background image under the WebGL renderer', () => {
  let viewport: HTMLElement;
  let pane: HTMLElement;
  beforeEach(() => {
    invoke.mockReset();
    document.body.innerHTML = '';
    pane = document.createElement('div');
    pane.className = 'split-view-leaf';
    viewport = document.createElement('div');
    viewport.className = 'xterm-viewport';
    viewport.style.backgroundColor = OPAQUE; // xterm's Viewport sets the theme colour
    pane.appendChild(viewport);
    document.body.appendChild(pane);
  });

  it('paints a loaded image on the whole pane, its viewport let through (it ends where the rows do)', async () => {
    invoke.mockImplementation((cmd: string) => (cmd === 'read_image_base64' ? Promise.resolve('data:image/png;base64,AAAA') : Promise.resolve()));
    updateSetting('backgroundImagePath', 'C:/good.png');
    await flush();
    expect(pane.style.backgroundImage).toContain('data:image/png;base64,AAAA');
    expect(viewport.style.backgroundImage).toBe('');
    expect(document.documentElement.classList.contains('tp-background-image')).toBe(true);
    const css = readFileSync(resolve(__dirname, '../src/styles/panes.css'), 'utf8');
    expect(css).toMatch(/html\.tp-background-image \.xterm-viewport \{ background-color: transparent !important; \}/);
  });

  it('a failed load drops any earlier image and keeps the opaque colour, never the desktop', async () => {
    invoke.mockImplementation((cmd: string, args: any) => {
      if (cmd !== 'read_image_base64') return Promise.resolve();
      return args.path === 'C:/good2.png' ? Promise.resolve('data:image/png;base64,BBBB') : Promise.reject(new Error('missing'));
    });
    updateSetting('backgroundImagePath', 'C:/good2.png');
    await flush();
    expect(pane.style.backgroundImage).toContain('BBBB');
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    updateSetting('backgroundImagePath', 'C:/missing.png');
    await flush();
    expect(invoke).toHaveBeenCalledWith('read_image_base64', { path: 'C:/missing.png' });
    expect(warn).toHaveBeenCalledExactlyOnceWith('settings', 'Could not read the background image:', new Error('missing'));
    expect(pane.style.backgroundImage).toBe('');
    expect(viewport.style.backgroundColor).toBe(OPAQUE);
    expect(document.documentElement.classList.contains('tp-background-image')).toBe(false);
  });
});
