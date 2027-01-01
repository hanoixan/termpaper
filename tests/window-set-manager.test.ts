import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), emitTo: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: class {}, getCurrentWebviewWindow: () => ({ label: 'main' }), getAllWebviewWindows: async () => [] }));

import { WindowSetManager } from '../src/window-set-manager';
import type { ManagerActions } from '../src/window-set-manager';
import type { SetSummary } from '../src/window-sets';

function actions(sets: SetSummary[] = [
  { name: 'dev', lastLoaded: 2, autoUpdate: true, windows: [['build'], ['logs']] },
  { name: 'servers', lastLoaded: 1, autoUpdate: false, windows: [['web']] },
]) {
  const a = {
    list: vi.fn(async () => sets.map((s) => ({ ...s }))),
    currentSet: vi.fn((): string | null => 'servers'),
    windows: vi.fn(async () => [
      { label: 'w2', set: null, titles: ['other'] },
      { label: 'main', set: { name: 'servers', member: 'm1' }, titles: ['cmd', 'build'] },
    ]),
    taken: vi.fn(async (): Promise<string[]> => []),
    thisWindow: 'main',
    create: vi.fn(async (name: string, _labels: string[]) => { sets.push({ name, lastLoaded: 3, autoUpdate: true, windows: [] }); }),
    update: vi.fn(async () => {}),
    setAutoUpdate: vi.fn(async () => {}),
    remove: vi.fn(async (name: string) => { sets.splice(sets.findIndex((s) => s.name === name), 1); }),
    load: vi.fn(async () => {}),
  } satisfies ManagerActions;
  return a;
}

const q = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel);
const all = <T extends HTMLElement>(sel: string) => Array.from(document.querySelectorAll<T>(sel));
const button = (text: string) => all<HTMLButtonElement>('button').find((b) => b.textContent === text)!;
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

describe('the window set manager', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    // jsdom lays nothing out: the selected row is brought into view by nothing.
    Element.prototype.scrollIntoView = () => {};
  });

  it('lists the sets, this window\'s selected, with New, Update and its Auto-update above', async () => {
    const a = actions();
    await new WindowSetManager(a).open();
    expect(all('.wsm-name').map((e) => e.textContent)).toEqual(['dev', 'servers']);
    expect(q('.wsm-selected .wsm-name')!.textContent).toBe('servers');
    expect(all('.wsm-actions > *').map((e) => e.textContent)).toEqual(['New', 'Update', 'Auto-update']);
    expect(q<HTMLInputElement>('.wsm-auto input')!.checked).toBe(false);
    expect(all('.wsm-meta')[0]!.textContent).toMatch(/^2 windows · loaded /);
  });

  it('Update writes the selected set; Auto-update follows the selection and changes it', async () => {
    const a = actions();
    await new WindowSetManager(a).open();
    all('.wsm-row')[0]!.click();
    expect(q<HTMLInputElement>('.wsm-auto input')!.checked).toBe(true);
    button('Update').click();
    expect(a.update).toHaveBeenCalledWith('dev');
    q<HTMLInputElement>('.wsm-auto input')!.click();
    expect(a.setAutoUpdate).toHaveBeenCalledWith('dev', false);
  });

  it("a set's X asks first: No keeps it, Yes deletes it", async () => {
    const a = actions();
    await new WindowSetManager(a).open();
    all<HTMLButtonElement>('.wsm-delete')[0]!.click();
    expect(q('.wsm-text')!.textContent).toContain('Delete window set "dev"?');
    expect(document.activeElement?.textContent).toBe('No');
    button('No').click();
    await vi.waitFor(() => expect(q('.wsm-list')).not.toBeNull());
    expect(a.remove).not.toHaveBeenCalled();
    all<HTMLButtonElement>('.wsm-delete')[0]!.click();
    button('Yes').click();
    await vi.waitFor(() => expect(all('.wsm-name').map((e) => e.textContent)).toEqual(['servers']));
    expect(a.remove).toHaveBeenCalledWith('dev');
  });

  it('a double click loads a set, and closes the manager', async () => {
    const a = actions();
    await new WindowSetManager(a).open();
    all('.wsm-row')[0]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(a.load).toHaveBeenCalledWith('dev');
    expect(q('.wsm-overlay')).toBeNull();
  });

  it('New lists the windows open now, all checked, this one first; the box above checks all or none', async () => {
    const a = actions();
    await new WindowSetManager(a).open();
    button('New').click();
    await vi.waitFor(() => expect(q('.wsm-name-input')).not.toBeNull());
    const boxes = all<HTMLInputElement>('.wsm-windows input');
    expect(all('.wsm-windows .wsm-meta').map((e) => e.textContent)).toEqual(['2 tabs · this window · in servers', '1 tab']);
    expect(boxes.every((b) => b.checked)).toBe(true);
    const allBox = q<HTMLInputElement>('.wsm-check-all input')!;
    expect(allBox.checked).toBe(true);
    allBox.click();
    expect(boxes.some((b) => b.checked)).toBe(false);
    expect(button('Create').disabled).toBe(true);
    boxes[0]!.click();
    expect(allBox.indeterminate).toBe(true);
    expect(button('Create').disabled).toBe(false);
  });

  it('Create makes the set of the windows checked, under its name: a free one by default', async () => {
    const a = actions();
    await new WindowSetManager(a).open();
    button('New').click();
    await vi.waitFor(() => expect(q('.wsm-name-input')).not.toBeNull());
    const name = q<HTMLInputElement>('.wsm-name-input')!;
    expect(name.value).toMatch(/^[a-z]+ \d+$/);
    all<HTMLInputElement>('.wsm-windows input')[1]!.click();
    name.value = 'my set';
    button('Create').click();
    await vi.waitFor(() => expect(q('.wsm-list')).not.toBeNull());
    expect(a.create).toHaveBeenCalledWith('my set', ['main']);
    expect(q('.wsm-selected .wsm-name')!.textContent).toBe('my set');
  });

  it("New's default name is none of the folder's files, a set's or not", async () => {
    const a = actions();
    const words = ['pane', 'casement', 'portal', 'aperture', 'light', 'frame', 'view', 'vista', 'outlook', 'opening'];
    a.taken.mockResolvedValue(words.map((w) => `${w} 1`));
    await new WindowSetManager(a).open();
    button('New').click();
    await vi.waitFor(() => expect(q('.wsm-name-input')).not.toBeNull());
    expect(q<HTMLInputElement>('.wsm-name-input')!.value).toMatch(/ 2$/);
  });

  it('refuses a name that is not plain or is taken, saying why', async () => {
    const a = actions();
    await new WindowSetManager(a).open();
    button('New').click();
    await vi.waitFor(() => expect(q('.wsm-name-input')).not.toBeNull());
    const name = q<HTMLInputElement>('.wsm-name-input')!;
    name.value = 'a/b';
    button('Create').click();
    expect(q('.wsm-hint')!.textContent).toBe('Letters, digits, spaces, - and _ only');
    name.value = 'DEV';
    key(name, 'Enter');
    expect(q('.wsm-hint')!.textContent).toBe('A window set has this name');
    expect(a.create).not.toHaveBeenCalled();
  });

  it('Escape goes back from New to the list, then closes; Cancel goes back too', async () => {
    const a = actions();
    const manager = new WindowSetManager(a);
    await manager.open();
    button('New').click();
    await vi.waitFor(() => expect(q('.wsm-name-input')).not.toBeNull());
    key(q('.wsm-name-input')!, 'Escape');
    await vi.waitFor(() => expect(q('.wsm-list')).not.toBeNull());
    button('New').click();
    await vi.waitFor(() => expect(q('.wsm-name-input')).not.toBeNull());
    button('Cancel').click();
    await vi.waitFor(() => expect(q('.wsm-list')).not.toBeNull());
    key(q('.wsm-list')!, 'Escape');
    expect(manager.isOpen).toBe(false);
  });

  it('with no set yet, says what New does', async () => {
    const a = actions([]);
    a.currentSet.mockReturnValue(null);
    await new WindowSetManager(a).open();
    expect(q('.wsm-empty')!.textContent).toContain('New saves the windows open now');
    expect(button('Update').disabled).toBe(true);
  });

  // A set's file changes on disk at each save of a window of an auto-updated set. A refresh that drew the
  // list anew lost a click pressed on the old Auto-update box and released on its new one, and moved the
  // keyboard to New.
  it('a refresh changes the list in place: its Auto-update box, rows and keyboard stay', async () => {
    const sets: SetSummary[] = [
      { name: 'dev', lastLoaded: 2, autoUpdate: true, windows: [['build'], ['logs']] },
      { name: 'servers', lastLoaded: 1, autoUpdate: false, windows: [['web']] },
    ];
    const a = actions(sets);
    const manager = new WindowSetManager(a);
    await manager.open();
    const box = q<HTMLInputElement>('.wsm-auto input')!;
    const row = q('.wsm-row[data-set="servers"]')!;
    const list = q<HTMLElement>('.wsm-list')!;
    list.focus();
    sets[1] = { ...sets[1]!, autoUpdate: true, windows: [['web'], ['db']] };
    sets.push({ name: 'new', lastLoaded: 0, autoUpdate: true, windows: [] });
    await manager.refresh();
    expect(q('.wsm-auto input')).toBe(box);
    expect(box.checked).toBe(true);
    expect(q('.wsm-row[data-set="servers"]')).toBe(row);
    expect(row.querySelector('.wsm-meta')!.textContent).toMatch(/^2 windows · /);
    expect(all('.wsm-name').map((e) => e.textContent)).toEqual(['dev', 'servers', 'new']);
    expect(document.activeElement).toBe(list);
    sets.splice(0, 1);
    await manager.refresh();
    expect(all('.wsm-name').map((e) => e.textContent)).toEqual(['servers', 'new']);
    expect(q('.wsm-selected .wsm-name')!.textContent).toBe('servers');
  });

  it('a refresh still listing when New is pressed leaves New shown (a set deleted, then New at once)', async () => {
    const a = actions();
    const manager = new WindowSetManager(a);
    await manager.open();
    // The folder watcher's refresh starts while the list shows; its list answers only after New is pressed.
    let answer!: (sets: SetSummary[]) => void;
    a.list.mockImplementationOnce(() => new Promise<SetSummary[]>((r) => { answer = r; }));
    const refreshed = manager.refresh();
    button('New').click();
    await vi.waitFor(() => expect(q('.wsm-name-input')).not.toBeNull());
    answer([]);
    await refreshed;
    expect(q('.wsm-name-input')).not.toBeNull();
    expect(q('.wsm-list')).toBeNull();
  });

  it('a list answering after the manager moved on is not shown over the newer view', async () => {
    const a = actions();
    const manager = new WindowSetManager(a);
    await manager.open();
    // Yes deletes, then goes back to the list; before that list answers, the manager is closed, opened
    // again and New pressed.
    let answer!: (sets: SetSummary[]) => void;
    all<HTMLButtonElement>('.wsm-delete')[0]!.click();
    a.list.mockImplementationOnce(() => new Promise<SetSummary[]>((r) => { answer = r; }));
    button('Yes').click();
    await vi.waitFor(() => expect(answer).toBeDefined());
    manager.close();
    await manager.open();
    button('New').click();
    await vi.waitFor(() => expect(q('.wsm-name-input')).not.toBeNull());
    answer([]);
    await new Promise((r) => setTimeout(r, 0));
    expect(q('.wsm-name-input')).not.toBeNull();
  });
});
