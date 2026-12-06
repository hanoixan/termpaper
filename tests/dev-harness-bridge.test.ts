import { describe, expect, it, vi } from 'vitest';
import { answer, type Outside, type Tabs } from '../src/dev-harness/bridge';
import type { Settings } from '../src/settings';
import { paneMenuShown, showPaneMenu } from '../src/pane-menu';
import { popupMenu } from '../src/native-menu';
import { invoke } from '@tauri-apps/api/core';

vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ getCurrentWebviewWindow: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

/** A pane whose buffer holds `lines`, as the bridge reads a terminal. */
function leaf(sessionId: string, lines: string[]) {
  const line = (text: string) => ({ isWrapped: false, translateToString: () => text });
  return {
    paneId: `p-${sessionId}`,
    sessionId,
    windowTitle: null,
    tabTitle: `t-${sessionId}`,
    cwd: '/home',
    terminal: {
      rows: 2,
      cols: 80,
      buffer: { active: { length: lines.length, viewportY: 0, cursorX: 3, cursorY: 1, getLine: (i: number) => (i < lines.length ? line(lines[i]!) : undefined) } },
    },
  };
}

/** Two tabs: the first with panes a and b (b focused), the second, active, with c. */
function fixture() {
  const a = leaf('a', ['one', 'two']);
  const b = leaf('b', ['$ echo hi', 'hi']);
  const c = leaf('c', ['c']);
  const trees: Record<string, { getAllLeaves(): unknown[]; focusedLeaf: unknown }> = {
    t1: { getAllLeaves: () => [a, b], focusedLeaf: b },
    t2: { getAllLeaves: () => [c], focusedLeaf: c },
  };
  const ids = ['t1', 't2'];
  const tabs = {
    tabIds: () => [...ids],
    activeTab: 't2',
    treeOf: (id: string) => trees[id] ?? null,
    createTab: vi.fn(async () => { ids.push('t3'); }),
    closeTab: vi.fn(async (id: string) => { ids.splice(ids.indexOf(id), 1); }),
    switchTab: vi.fn(),
    createWindow: vi.fn(async () => {}),
  } as unknown as Tabs;
  const settings = { fontSize: 14 } as unknown as Settings;
  const out: Outside & { sent: [string, string][] } = {
    sent: [],
    send: async (id, data) => out.sent.push([id, new TextDecoder().decode(data)]),
    shells: async () => [{ name: 'bash', path: '/bin/bash' }, { name: 'zsh', path: '/bin/zsh' }],
    settings: () => settings,
    setSetting: async (key, value) => { (settings as unknown as Record<string, unknown>)[key] = value; },
    renderer: () => ({ webglContexts: 3, livePages: 2, blobBytes: 4096, frozenBytes: 1024 }),
  };
  return { tabs, out };
}

describe('the dev harness bridge', () => {
  it("counts the window's renderer: its panes' textures and canvases, with the window's own counts", async () => {
    const { tabs, out } = fixture();
    const health = (await answer(tabs, 'main', 'renderer.health', {}, out)) as Record<string, number>;
    // The fixture's panes have no canvas mode and no WebGL renderer: the window's counts alone.
    expect(health).toMatchObject({ webglContexts: 3, livePages: 2, blobBytes: 4096, frozenBytes: 1024, textures: 0, textureBytes: 0, canvasPages: 0, atlasPages: 0 });
  });

  it("tells the window's tabs and panes, the focused and active ones marked", async () => {
    const { tabs, out } = fixture();
    const s = (await answer(tabs, 'main', 'ui.state', {}, out)) as { label: string; tabs: { active: boolean; panes: { sessionId: string; focused: boolean }[] }[] };
    expect(s.label).toBe('main');
    expect(s.tabs.map((t) => t.active)).toEqual([false, true]);
    expect(s.tabs[0]!.panes.map((p) => [p.sessionId, p.focused])).toEqual([['a', false], ['b', true]]);
  });

  it('reads the focused pane of the active tab by default, or the pane and tab named', async () => {
    const { tabs, out } = fixture();
    expect(await answer(tabs, 'main', 'pane.text', {}, out)).toEqual({ text: 'c' });
    expect(await answer(tabs, 'main', 'pane.text', { tab: 0 }, out)).toEqual({ text: '$ echo hi\nhi' });
    expect(await answer(tabs, 'main', 'pane.text', { tab: 0, pane: 0 }, out)).toEqual({ text: 'one\ntwo' });
    expect(await answer(tabs, 'main', 'pane.text', { tab: 0, pane: 0, screen: true }, out)).toEqual({ rows: ['one', 'two'], cursor: [3, 1] });
    await expect(answer(tabs, 'main', 'pane.text', { tab: 5 }, out)).rejects.toThrow('no tab 5');
    await expect(answer(tabs, 'main', 'pane.text', { tab: 0, pane: 2 }, out)).rejects.toThrow('no pane 2');
    await expect(answer(tabs, 'main', 'pane.text', { pane: -1 }, out)).rejects.toThrow('pane is not an index');
  });

  it("sends text, and a command with Enter, to the pane's shell", async () => {
    const { tabs, out } = fixture();
    expect(await answer(tabs, 'main', 'pane.send', { text: 'ab' }, out)).toEqual({ sessionId: 'c', bytes: 2 });
    await answer(tabs, 'main', 'pane.run', { command: 'echo hi', tab: 0 }, out);
    expect(out.sent).toEqual([['c', 'ab'], ['b', 'echo hi\r']]);
    await expect(answer(tabs, 'main', 'pane.send', {}, out)).rejects.toThrow('text is not a string');
  });

  it('waits for a pattern in the pane, and says what it waited for when it is not there', async () => {
    const { tabs, out } = fixture();
    expect(await answer(tabs, 'main', 'pane.waitFor', { tab: 0, pattern: '^(h)i$' }, out)).toEqual({ match: 'hi', groups: ['h'] });
    await expect(answer(tabs, 'main', 'pane.waitFor', { pattern: 'nothing', timeoutMs: 60 }, out)).rejects.toThrow('timed out waiting for /nothing/ in the pane');
  });

  it('opens, selects and closes tabs, and opens a window with the shell named or the first', async () => {
    const { tabs, out } = fixture();
    expect(await answer(tabs, 'main', 'tab.new', {}, out)).toEqual({ tabs: 3, index: 1 });
    expect(tabs.createTab).toHaveBeenCalledWith(null, 'Terminal');
    await answer(tabs, 'main', 'tab.select', { tab: 0 }, out);
    expect(tabs.switchTab).toHaveBeenCalledWith('t1');
    expect(await answer(tabs, 'main', 'tab.close', { tab: 2 }, out)).toEqual({ tabs: 2 });
    expect(await answer(tabs, 'main', 'window.new', {}, out)).toEqual({ shell: 'bash' });
    expect(await answer(tabs, 'main', 'window.new', { shell: 'zsh' }, out)).toEqual({ shell: 'zsh' });
    expect(tabs.createWindow).toHaveBeenLastCalledWith('/bin/zsh', 'zsh');
    await expect(answer(tabs, 'main', 'window.new', { shell: 'fish' }, out)).rejects.toThrow('no shell fish');
  });

  it('splits a pane in its own shell or the one named, closes a pane, and lists the shells', async () => {
    const { tabs, out } = fixture();
    const tree = tabs.treeOf('t1') as unknown as { getAllLeaves(): unknown[]; split: ReturnType<typeof vi.fn>; closePane: ReturnType<typeof vi.fn> };
    const leaves = tree.getAllLeaves() as { shellPath?: string }[];
    leaves[0]!.shellPath = '/bin/bash';
    tree.split = vi.fn(async () => { const made = { shellPath: '/bin/zsh' }; leaves.push(made); return made; });
    tree.closePane = vi.fn();
    (tree as unknown as { getAllLeaves(): unknown[] }).getAllLeaves = () => leaves;
    expect(await answer(tabs, 'main', 'pane.split', { tab: 0, pane: 0 }, out)).toEqual({ panes: 3, index: 2 });
    expect(tree.split).toHaveBeenLastCalledWith(leaves[0], 'vertical', '/bin/bash');
    await answer(tabs, 'main', 'pane.split', { tab: 0, pane: 1, direction: 'horizontal', shell: '/bin/zsh' }, out);
    expect(tree.split).toHaveBeenLastCalledWith(leaves[1], 'horizontal', '/bin/zsh');
    await expect(answer(tabs, 'main', 'pane.split', { tab: 0, direction: 'up' }, out)).rejects.toThrow('direction is horizontal or vertical');
    await answer(tabs, 'main', 'pane.close', { tab: 0, pane: 1 }, out);
    expect(tree.closePane).toHaveBeenCalledWith(leaves[1]);
    expect(await answer(tabs, 'main', 'app.shells', {}, out)).toEqual([{ name: 'bash', path: '/bin/bash' }, { name: 'zsh', path: '/bin/zsh' }]);
  });

  it('tells what the page shows, and clicks the element named', async () => {
    const { tabs, out } = fixture();
    const root = document.createElement('div');
    root.innerHTML = '<div class="dialog"><button class="b" title="A new window">New  Window</button><button class="b">Restore</button></div>';
    const clicked: string[] = [];
    root.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => clicked.push(b.textContent ?? '')));
    expect(await answer(tabs, 'main', 'ui.query', { selector: '.b' }, out, root)).toEqual([
      { tag: 'button', id: undefined, className: 'b', text: 'New Window', shown: false, disabled: false, title: 'A new window' },
      { tag: 'button', id: undefined, className: 'b', text: 'Restore', shown: false, disabled: false },
    ]);
    expect(await answer(tabs, 'main', 'ui.click', { selector: '.b', text: 'Restore' }, out, root)).toEqual({ clicked: 'Restore' });
    expect(clicked).toEqual(['Restore']);
    await expect(answer(tabs, 'main', 'ui.click', { selector: '.none' }, out, root)).rejects.toThrow('nothing matches .none');
  });

  it('presses keys, types, sets controls and double-clicks as the page hears them', async () => {
    const { tabs, out } = fixture();
    const root = document.createElement('div');
    document.body.appendChild(root);
    root.innerHTML = '<input class="name" value="old"><input type="checkbox" class="box"><select class="pick"><option value="a">A</option><option value="b">B</option></select><div class="row">set 1</div>';
    const heard: string[] = [];
    root.addEventListener('keydown', (e) => heard.push(`key ${e.key}`));
    root.addEventListener('input', (e) => heard.push(`input ${(e.target as HTMLElement).className}`));
    root.addEventListener('change', (e) => heard.push(`change ${(e.target as HTMLElement).className}`));
    root.addEventListener('dblclick', (e) => heard.push(`dblclick ${(e.target as HTMLElement).textContent ?? ''}`));
    expect(await answer(tabs, 'main', 'ui.type', { selector: '.name', text: 'Hand Check' }, out, root)).toEqual({ value: 'Hand Check' });
    // Typing leaves the field with the keyboard: a key goes to it.
    expect(await answer(tabs, 'main', 'ui.key', { key: 'Enter' }, out, root)).toEqual({ at: 'input', prevented: false });
    expect(await answer(tabs, 'main', 'ui.set', { selector: '.box', value: true }, out, root)).toEqual({ value: true });
    expect(await answer(tabs, 'main', 'ui.set', { selector: '.pick', value: 'b' }, out, root)).toEqual({ value: 'b' });
    await expect(answer(tabs, 'main', 'ui.set', { selector: '.pick', value: 'z' }, out, root)).rejects.toThrow('has no choice z');
    expect(await answer(tabs, 'main', 'ui.dblclick', { selector: '.row', text: 'set' }, out, root)).toEqual({ clicked: 'set 1' });
    expect(heard).toEqual(['input name', 'key Enter', 'input box', 'change box', 'input pick', 'change pick', 'dblclick set 1']);
    // Enter on a button no handler took presses it, as the browser would.
    const button = document.createElement('button');
    root.appendChild(button);
    const pressed = vi.fn();
    button.addEventListener('click', pressed);
    button.focus();
    expect(await answer(tabs, 'main', 'ui.key', { key: 'Enter' }, out, root)).toEqual({ at: 'button', prevented: false });
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(await answer(tabs, 'main', 'ui.query', { selector: '.box' }, out, root)).toEqual([
      { tag: 'input', id: undefined, className: 'box', text: '', shown: false, disabled: false, checked: true, value: 'on' },
    ]);
    root.remove();
  });

  it("closes the pane menu when it has no item named, so the next pane's menu is its own", async () => {
    const { tabs, out } = fixture();
    // A pane's menu left open (pane.menuItem reuses an open one), its items another pane's.
    showPaneMenu({ at: { x: 0, y: 0 } }, (menu) => menu.item('echo bash-pane', () => {}));
    expect(paneMenuShown()).toBe(true);
    await expect(answer(tabs, 'main', 'pane.menuItem', { label: 'echo zsh-pane' }, out)).rejects.toThrow('the pane menu has no echo zsh-pane');
    expect(paneMenuShown()).toBe(false);
  });

  it('finds a pane by what it shows', async () => {
    const { tabs, out } = fixture();
    expect(await answer(tabs, 'main', 'pane.text', { match: '^hi$' }, out)).toEqual({ text: '$ echo hi\nhi' });
    await expect(answer(tabs, 'main', 'pane.text', { match: 'nowhere' }, out)).rejects.toThrow('no pane shows /nowhere/');
  });

  it('reads and sets a setting it has, and refuses one it has not', async () => {
    const { tabs, out } = fixture();
    expect(await answer(tabs, 'main', 'settings.get', {}, out)).toEqual({ fontSize: 14 });
    expect(await answer(tabs, 'main', 'settings.set', { key: 'fontSize', value: 16 }, out)).toBe(16);
    await expect(answer(tabs, 'main', 'settings.set', { key: 'nope', value: 1 }, out)).rejects.toThrow('no setting nope');
    await expect(answer(tabs, 'main', 'nope', {}, out)).rejects.toThrow('no method nope');
  });
});

describe('the dev harness bridge: input to pages (RFC 7.4)', () => {
  /** A pane with xterm's textarea, one content item with its shield, and its scroll position. */
  function pane() {
    const container = document.createElement('div');
    container.innerHTML = '<div class="xterm-screen"><div class="termpaper-content-item termpaper-key-page"><iframe></iframe>' +
      '<div data-termpaper-shield></div></div></div><textarea class="xterm-helper-textarea"></textarea>';
    document.body.appendChild(container);
    const p = {
      paneId: 'p', sessionId: 's', container,
      terminal: { buffer: { active: { viewportY: 3, baseY: 7 } }, options: { fontSize: 16 }, modes: { bracketedPasteMode: true }, hasSelection: () => false },
      fontOffset: 2,
      canvas: { router: null, handler: { host: { liveRecords: () => [] } } },
      keyModes: { win32: true, kitty: 0, modifyOtherKeys: 0 },
    };
    const tabs = { tabIds: () => ['t'], activeTab: 't', treeOf: () => ({ getAllLeaves: () => [p], focusedLeaf: p }) } as unknown as Tabs;
    return { tabs, container };
  }

  it('presses a key in the pane\'s terminal as xterm hears it, with its keyCode', async () => {
    const { tabs, container } = pane();
    const heard: [string, number][] = [];
    container.querySelector('textarea')!.addEventListener('keydown', (e) => heard.push([e.key, e.keyCode]));
    expect(await answer(tabs, 'main', 'pane.key', { key: 'x' })).toEqual({ key: 'x' });
    await answer(tabs, 'main', 'pane.key', { key: 'ArrowUp' });
    expect(heard).toEqual([['x', 88], ['ArrowUp', 38]]);
    // Cmd, for the Mac's font size keys.
    let meta = false;
    container.querySelector('textarea')!.addEventListener('keydown', (e) => { meta = e.metaKey; });
    await answer(tabs, 'main', 'pane.key', { key: '=', code: 'Equal', keyCode: 187, meta: true });
    expect(meta).toBe(true);
    container.remove();
  });

  it('clicks, moves and turns the wheel over a page\'s shield, and tells the pane\'s input', async () => {
    const { tabs, container } = pane();
    const shield = container.querySelector('[data-termpaper-shield]')!;
    const heard: string[] = [];
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'pointermove', 'wheel']) {
      shield.addEventListener(type, (e) => heard.push(type + (type === 'wheel' ? ` ${(e as WheelEvent).deltaY}` : '')));
    }
    await answer(tabs, 'main', 'pane.pointer', { page: 'content', action: 'click' });
    await answer(tabs, 'main', 'pane.pointer', { page: 'content', action: 'move' });
    await answer(tabs, 'main', 'pane.pointer', { page: 'content', action: 'wheel', deltaY: -40 });
    expect(heard).toEqual(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'pointermove', 'wheel -40']);
    await expect(answer(tabs, 'main', 'pane.pointer', { page: 'content', index: 3, action: 'click' })).rejects.toThrow('no content 3');
    await expect(answer(tabs, 'main', 'pane.pointer', { page: 'canvas', action: 'click' })).rejects.toThrow('no canvas page 0');
    expect(await answer(tabs, 'main', 'pane.input', {})).toEqual({
      viewportY: 3, baseY: 7, scrolledBack: true, keyboard: 'elsewhere', contents: [{ keyPage: true, shield: true, live: true }], canvasKeyPage: false,
      keyModes: { win32: true, kitty: 0, modifyOtherKeys: 0 }, fontSize: 16, fontOffset: 2, bracketedPaste: true, selection: false, pasteWarning: false, pageZoomed: false,
    });
    container.remove();
  });

  it('ui.popupMenu reports the pending menu and ui.choosePopup answers it', async () => {
    const { tabs, out } = fixture();
    expect(await answer(tabs, 'main', 'ui.barAccessory', { on: true, standIn: true }, out)).toEqual({ on: true, standIn: true });
    expect(await answer(tabs, 'main', 'ui.popupMenu', {}, out)).toEqual({ open: false, items: [] });
    const chosen = popupMenu([{ id: 'shell:zsh', label: 'zsh' }], 0, 0);
    expect(await answer(tabs, 'main', 'ui.popupMenu', {}, out)).toEqual({ open: true, items: [{ id: 'shell:zsh', label: 'zsh' }] });
    await answer(tabs, 'main', 'ui.choosePopup', { id: 'shell:zsh' }, out);
    expect(await chosen).toBe('shell:zsh');
    expect(await answer(tabs, 'main', 'ui.popupMenu', {}, out)).toEqual({ open: false, items: [] });
    await expect(answer(tabs, 'main', 'ui.choosePopup', { id: null }, out)).rejects.toThrow('no native menu');
    // Off: a menu still waiting is closed with no choice, and the app's own menu is the one asked for again.
    const waiting = popupMenu([{ id: 'shell:zsh', label: 'zsh' }], 0, 0);
    await answer(tabs, 'main', 'ui.barAccessory', { on: false }, out);
    expect(await waiting).toBeNull();
    expect(await answer(tabs, 'main', 'ui.popupMenu', {}, out)).toEqual({ open: false, items: [] });
    vi.mocked(invoke).mockClear();
    await popupMenu([{ id: 'shell:zsh', label: 'zsh' }], 0, 0);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('popup_menu', expect.anything());
  });

  it("the native menu is the app's own until a check asks for the stand-in", async () => {
    const { tabs, out } = fixture();
    await answer(tabs, 'main', 'ui.barAccessory', { on: true }, out);
    vi.mocked(invoke).mockClear();
    await popupMenu([{ id: 'shell:zsh', label: 'zsh' }], 0, 0);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('popup_menu', expect.anything());
    expect(await answer(tabs, 'main', 'ui.popupMenu', {}, out)).toEqual({ open: false, items: [] });
    await answer(tabs, 'main', 'ui.barAccessory', { on: false }, out);
  });

  it('ui.barAccessory tells the page the bar is in the title bar window', async () => {
    const { tabs, out } = fixture();
    const heard: unknown[] = [];
    const listen = (e: Event) => heard.push((e as CustomEvent).detail);
    document.addEventListener('termpaper-bar-accessory', listen);
    expect(await answer(tabs, 'main', 'ui.barAccessory', { on: true }, out)).toEqual({ on: true, standIn: false });
    await answer(tabs, 'main', 'ui.barAccessory', { on: false }, out);
    document.removeEventListener('termpaper-bar-accessory', listen);
    expect(heard).toEqual([true, false]);
  });

  it('ui.barMarker paints the bar the marker colour and takes it off again', async () => {
    const { tabs, out } = fixture();
    const bar = document.createElement('div');
    bar.id = 'titlebar';
    const tab = document.createElement('span');
    bar.appendChild(tab);
    document.body.appendChild(bar);
    const on = (await answer(tabs, 'main', 'ui.barMarker', { on: true }, out)) as { on: boolean; rect: unknown };
    expect(on.on).toBe(true);
    expect(on.rect).not.toBeNull();
    expect(document.documentElement.classList.contains('tp-harness-bar-marker')).toBe(true);
    expect(getComputedStyle(bar).backgroundColor).toBe('rgb(255, 0, 255)');
    expect(getComputedStyle(tab).visibility).toBe('hidden');
    expect(await answer(tabs, 'main', 'ui.barMarker', { on: false }, out)).toEqual({ on: false, rect: null });
    expect(document.documentElement.classList.contains('tp-harness-bar-marker')).toBe(false);
    expect(getComputedStyle(bar).backgroundColor).not.toBe('rgb(255, 0, 255)');
    bar.remove();
  });
});
