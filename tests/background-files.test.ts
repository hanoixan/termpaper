/**
 * The arrows over the background's file (background-files.ts), in Settings and in Pane Settings: on for a
 * local file, off with why for an http(s) address or one with no folder; a press asks Termpaper for the
 * folder's previous or next file (background_files.rs) and puts it in the field.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { arrowsOff, FileArrows } from '../src/background-files';
import { parseSettings, type Settings } from '../src/settings';
import { SettingsPanel } from '../src/settings-panel';
import { openPaneConfig } from '../src/pane-config';

const flush = () => new Promise((r) => setTimeout(r, 0));
const settings = (over: Partial<Settings>): Settings => ({ ...parseSettings('{}'), ...over });
const arrows = (root: ParentNode, kind: string) => {
  const box = root.querySelector<HTMLElement>(`.file-arrows[data-arrows="${kind}"]`)!;
  const [previous, next] = [...box.querySelectorAll<HTMLButtonElement>('button')];
  return { box, previous, next };
};

/** Termpaper's answer to each press: `answers` in turn; an empty list for any other command (the fonts, the shells). */
function answering(...answers: (string | null)[]) {
  invoke.mockReset();
  invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === 'background_next_file' ? answers.shift() : []));
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('arrowsOff', () => {
  it('lets a local file through and says why for any other', () => {
    for (const local of ['C:\\pics\\a.png', 'c:/pics/a.png', '\\\\server\\share\\a.png', '/home/u/a.png', '~/a.png', '"C:\\a b\\x.html"', 'file:///C:/bg/sky.html?lat=1', 'FILE:///home/u/x.htm']) {
      expect(arrowsOff(local), local).toBeNull();
    }
    expect(arrowsOff('')).toMatch(/No file chosen/);
    expect(arrowsOff('https://example.com/a.html')).toMatch(/http\(s\) address has no folder/);
    expect(arrowsOff('HTTP://example.com/')).toMatch(/http\(s\)/);
    expect(arrowsOff('ftp://example.com/a.html')).toMatch(/Only a local file/);
    expect(arrowsOff('sky.html')).toMatch(/No folder/);
  });
});

describe('FileArrows', () => {
  it('are two of Termpaper\'s buttons, with their tooltips, off with why for an address with no folder', () => {
    const a = new FileArrows('image', vi.fn());
    const [previous, next] = [...a.element.querySelectorAll('button')];
    expect([previous.type, next.type]).toEqual(['button', 'button']);
    expect(previous.querySelector('svg')).not.toBeNull();
    a.show('C:\\pics\\a.png');
    expect([previous.title, next.title]).toEqual(['Previous file', 'Next file']);
    expect([previous.getAttribute('aria-label'), next.getAttribute('aria-label')]).toEqual(['Previous file', 'Next file']);
    expect(previous.disabled || next.disabled).toBe(false);
    a.show('https://example.com/x.png');
    expect(previous.disabled && next.disabled).toBe(true);
    expect(next.title).toMatch(/http\(s\)/);
    expect(a.element.title).toMatch(/http\(s\)/);
  });

  it('asks for the file before or after, and drops an answer for an address since changed', async () => {
    answering('C:\\pics\\b.png', 'C:\\pics\\z.png', 'C:\\pics\\old.png');
    const onStep = vi.fn();
    const a = new FileArrows('image', onStep);
    a.show('C:\\pics\\a.png');
    const [previous, next] = [...a.element.querySelectorAll('button')];
    next.click();
    await flush();
    expect(invoke).toHaveBeenLastCalledWith('background_next_file', { current: 'C:\\pics\\a.png', mode: 'image', forward: true });
    expect(onStep).toHaveBeenLastCalledWith('C:\\pics\\b.png');
    previous.click();
    await flush();
    expect(invoke).toHaveBeenLastCalledWith('background_next_file', { current: 'C:\\pics\\a.png', mode: 'image', forward: false });
    expect(onStep).toHaveBeenLastCalledWith('C:\\pics\\z.png');
    next.click();
    a.show('C:\\other\\c.png');
    await flush();
    expect(onStep).toHaveBeenCalledTimes(2);
  });
});

describe('Settings\' Background', () => {
  it('has the arrows over the image\'s file and the page\'s address, and a press puts the next one in', async () => {
    const changed = vi.fn();
    answering('/home/u/pics/b.png');
    const panel = new SettingsPanel(changed);
    document.body.appendChild(panel.element);
    panel.loadValues(settings({ backgroundType: 'image', backgroundImagePath: '/home/u/pics/a.png' }));
    const image = arrows(panel.element, 'image');
    const page = arrows(panel.element, 'webpage');
    // Above the field: in the label's line, the field after it.
    expect(image.box.closest('.settings-file-head')!.nextElementSibling!.querySelector('.settings-filename')).not.toBeNull();
    expect(page.box.closest('.settings-file-head')!.nextElementSibling!.querySelector('input[data-setting="backgroundPageUrl"]')).not.toBeNull();
    expect(image.box.closest('[hidden]')).toBeNull();
    expect(page.box.closest('[hidden]')).not.toBeNull();
    image.next.click();
    await flush();
    expect(changed).toHaveBeenLastCalledWith('backgroundImagePath', '/home/u/pics/b.png');
    expect(panel.element.querySelector('.settings-filename')!.textContent).toBe('b.png');

    panel.loadValues(settings({ backgroundType: 'webpage', backgroundPageUrl: 'file:///home/u/bg/a.html?x=1' }));
    expect(page.box.closest('[hidden]')).toBeNull();
    answering('file:///home/u/bg/c.html');
    page.previous.click();
    await flush();
    expect(invoke).toHaveBeenLastCalledWith('background_next_file', { current: 'file:///home/u/bg/a.html?x=1', mode: 'webpage', forward: false });
    expect(changed).toHaveBeenLastCalledWith('backgroundPageUrl', 'file:///home/u/bg/c.html');
    expect(panel.element.querySelector<HTMLInputElement>('input[data-setting="backgroundPageUrl"]')!.value).toBe('file:///home/u/bg/c.html');

    panel.loadValues(settings({ backgroundType: 'webpage', backgroundPageUrl: 'https://example.com/' }));
    expect(page.next.disabled).toBe(true);
    expect(page.next.title).toMatch(/http\(s\)/);
  });
});

describe('Pane Settings\' Background', () => {
  const leaf = () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    return { shellPath: null, startCwd: null, initialCommand: null, container, terminal: { focus: vi.fn() } };
  };

  it('goes from the pane\'s own file, which the arrows\' answer becomes', async () => {
    answering('C:\\pics\\b.png');
    const setBackground = vi.fn();
    await openPaneConfig(leaf(), { background: () => ({ type: 'image', imagePath: 'C:\\pics\\a.png' }), setBackground, restart: vi.fn() });
    const image = arrows(document, 'image');
    // Not inside a label: a click on the label's text is no arrow's.
    expect(image.box.closest('label')).toBeNull();
    expect(image.box.closest('[data-background="image"]')).not.toBeNull();
    image.next.click();
    await flush();
    expect(invoke).toHaveBeenLastCalledWith('background_next_file', { current: 'C:\\pics\\a.png', mode: 'image', forward: true });
    expect(setBackground).toHaveBeenLastCalledWith({ type: 'image', imagePath: 'C:\\pics\\b.png' });
    expect(document.querySelector('[data-background="image"] .pane-config-filename')!.textContent).toBe('b.png');
  });

  it('browses for the pane\'s own page beside its address, the arrows still over it', async () => {
    invoke.mockReset();
    const picks: (string | null)[] = ['file:///C:/Program%20Files/Termpaper/backgrounds/gyroid.html', null];
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === 'pick_background_page' ? picks.shift() : []));
    const setBackground = vi.fn();
    await openPaneConfig(leaf(), { background: () => ({ type: 'webpage' }), setBackground, restart: vi.fn() });
    const row = document.querySelector<HTMLElement>('[data-background="page"]')!;
    const input = row.querySelector<HTMLInputElement>('input')!;
    const browse = [...row.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Browse…')!;
    // Termpaper's own button, beside the address, reached by Tab; the arrows over the field still.
    expect(browse.type).toBe('button');
    expect(browse.parentElement).toBe(input.parentElement);
    expect(browse.tabIndex).toBe(0);
    expect(row.querySelector('.file-arrows[data-arrows="webpage"]')).not.toBeNull();
    browse.click();
    await flush();
    expect(invoke).toHaveBeenCalledWith('pick_background_page');
    expect(input.value).toBe('file:///C:/Program%20Files/Termpaper/backgrounds/gyroid.html');
    expect(setBackground).toHaveBeenLastCalledWith({ type: 'webpage', pageUrl: 'file:///C:/Program%20Files/Termpaper/backgrounds/gyroid.html' });
    // A cancel changes nothing.
    browse.click();
    await flush();
    expect(setBackground).toHaveBeenCalledTimes(1);
  });

  it('goes from the window\'s page while the pane has none, and the next one is the pane\'s own', async () => {
    const setBackground = vi.fn();
    await openPaneConfig(leaf(), { background: () => ({ type: 'webpage' }), setBackground, restart: vi.fn() });
    const page = arrows(document, 'webpage');
    // The window's page here is none (the defaults): nothing to go from.
    expect(page.next.disabled).toBe(true);
    expect(page.next.title).toMatch(/No file chosen/);
    const input = document.querySelector<HTMLInputElement>('[data-background="page"] input')!;
    input.value = 'file:///home/u/bg/a.html';
    input.dispatchEvent(new Event('change'));
    expect(page.next.disabled).toBe(false);
    answering('file:///home/u/bg/b.html');
    page.next.click();
    await flush();
    expect(setBackground).toHaveBeenLastCalledWith({ type: 'webpage', pageUrl: 'file:///home/u/bg/b.html' });
    expect(input.value).toBe('file:///home/u/bg/b.html');
  });
});
