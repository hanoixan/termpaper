/** The native menu client: the anchor in points, the stand-in, one menu at a time. */
import { afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import { anchorInPoints, popupMenu, popupOpen, setPageHeightPt, setPopupStandIn } from '../src/native-menu';

const items = [{ id: 'shell:zsh', label: 'zsh' }];

describe('native menu', () => {
  afterEach(() => {
    setPopupStandIn(null);
    setPageHeightPt(0);
    invoke.mockClear();
  });

  it('anchorInPoints scales by the page zoom', () => {
    expect(anchorInPoints(100, 40, 800, 1000)).toEqual({ x: 125, y: 50 });
    expect(anchorInPoints(100, 40, 0, 1000)).toEqual({ x: 100, y: 40 });
    expect(anchorInPoints(100, 40, 800, 0)).toEqual({ x: 100, y: 40 });
  });

  it('stand-in answers', async () => {
    setPopupStandIn(async () => 'shell:zsh');
    expect(await popupMenu(items, 0, 0)).toBe('shell:zsh');
    expect(popupOpen()).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('one menu at a time', async () => {
    let answer!: (id: string) => void;
    setPopupStandIn(() => new Promise((resolve) => { answer = resolve; }));
    const first = popupMenu(items, 0, 0);
    expect(popupOpen()).toBe(true);
    expect(await popupMenu(items, 0, 0)).toBeNull();
    answer('shell:zsh');
    expect(await first).toBe('shell:zsh');
    expect(popupOpen()).toBe(false);
  });

  it('asks the app at the anchor in points, and a refusal frees the menu', async () => {
    setPageHeightPt(window.innerHeight * 2);
    invoke.mockResolvedValueOnce('shell:bash');
    expect(await popupMenu(items, 10, 20)).toBe('shell:bash');
    expect(invoke).toHaveBeenCalledWith('popup_menu', { items, x: 20, y: 40 });
    invoke.mockRejectedValueOnce(new Error('no'));
    await expect(popupMenu(items, 0, 0)).rejects.toThrow('no');
    expect(popupOpen()).toBe(false);
  });
});
