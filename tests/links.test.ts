/**
 * Links in a pane (src/links.ts): only the user's own Ctrl+click (Cmd+click on the Mac) opens one; http,
 * https and mailto at once, other schemes after Termpaper's question (src/link-confirm.ts), javascript: and
 * data: never; and both kinds of link, the web links found in the text and OSC 8's, come to it through
 * xterm, never to the engine's window.open or confirm.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const users = new WeakSet<Event>();
vi.mock('../src/trusted', () => ({ trustedInput: (e: Event) => users.has(e) }));
const invoked = vi.fn((_cmd: string, _args?: unknown) => Promise.resolve());
vi.mock('../src/invoke', () => ({ invoke: (cmd: string, args?: unknown) => invoked(cmd, args) }));

import { Terminal } from '@xterm/xterm';
import { activateLink, attachLinks, isLinkClick, linkVerdict, oscLinkHandler, type LinkActions } from '../src/links';
import { confirmLink } from '../src/link-confirm';
import { log } from '../src/log';

/** A press as the user's own, with Ctrl or Cmd (or neither). */
function press(init: MouseEventInit = {}, user = true): MouseEvent {
  const e = new MouseEvent('mouseup', { button: 0, cancelable: true, ...init });
  if (user) users.add(e);
  return e;
}

function fakes(confirmed = true, mac = false) {
  const open = vi.fn((_url: string, _asked: boolean) => Promise.resolve());
  const confirm = vi.fn((_url: string, _scheme: string) => Promise.resolve(confirmed));
  const actions: LinkActions = { open, confirm, mac };
  return { open, confirm, actions };
}

afterEach(() => {
  invoked.mockClear();
  document.body.replaceChildren();
});

describe('linkVerdict', () => {
  it('opens web and mail links at once', () => {
    expect(linkVerdict('https://example.com/a')).toEqual({ scheme: 'https', kind: 'open', url: 'https://example.com/a' });
    expect(linkVerdict('HTTP://EXAMPLE.COM')?.kind).toBe('open');
    expect(linkVerdict('mailto:a@example.com')?.kind).toBe('open');
  });

  it('asks before any other scheme', () => {
    for (const uri of ['file:///etc/hosts', 'file:///C:/Windows/win.ini', 'vscode://file/x', 'ssh://host', 'tel:+1555']) {
      expect(linkVerdict(uri)?.kind, uri).toBe('ask');
    }
    expect(linkVerdict('vscode://file/x')?.scheme).toBe('vscode');
  });

  it('refuses script and inline documents, whatever their case', () => {
    for (const uri of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<b>x</b>', 'DATA:,x']) {
      expect(linkVerdict(uri)?.kind, uri).toBe('refuse');
    }
  });

  it('is null for what is not a URL', () => {
    expect(linkVerdict('example.com')).toBeNull();
    expect(linkVerdict('')).toBeNull();
  });
});

describe('isLinkClick', () => {
  it('is the user\'s Ctrl+click off the Mac, and Cmd+click on it', () => {
    expect(isLinkClick(press({ ctrlKey: true }), false)).toBe(true);
    expect(isLinkClick(press({ metaKey: true }), true)).toBe(true);
    expect(isLinkClick(press({ metaKey: true }), false)).toBe(false);
    expect(isLinkClick(press({ ctrlKey: true }), true)).toBe(false);
    expect(isLinkClick(press(), false)).toBe(false);
  });

  it('is never a script\'s press, nor another button\'s', () => {
    expect(isLinkClick(press({ ctrlKey: true }, false), false)).toBe(false);
    expect(isLinkClick(press({ ctrlKey: true, button: 1 }), false)).toBe(false);
  });
});

describe('activateLink', () => {
  it('opens an https link at once, asking nothing', async () => {
    const { open, confirm, actions } = fakes();
    await activateLink(press({ ctrlKey: true }), 'https://example.com/x', actions);
    expect(open).toHaveBeenCalledWith('https://example.com/x', false);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does nothing at a plain click, or at a click that is not the user\'s', async () => {
    const { open, confirm, actions } = fakes();
    await activateLink(press(), 'https://example.com/x', actions);
    await activateLink(press({ ctrlKey: true }, false), 'https://example.com/x', actions);
    expect(open).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks before a file: link, and opens it only at Open', async () => {
    const yes = fakes(true);
    await activateLink(press({ ctrlKey: true }), 'file:///etc/hosts', yes.actions);
    expect(yes.confirm).toHaveBeenCalledWith('file:///etc/hosts', 'file');
    expect(yes.open).toHaveBeenCalledWith('file:///etc/hosts', true);
    const no = fakes(false);
    await activateLink(press({ ctrlKey: true }), 'vscode://file/x', no.actions);
    expect(no.confirm).toHaveBeenCalledWith('vscode://file/x', 'vscode');
    expect(no.open).not.toHaveBeenCalled();
  });

  it('refuses javascript: and data: links, logging only their scheme', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { open, confirm, actions } = fakes();
    await activateLink(press({ ctrlKey: true }), 'javascript:alert(document.cookie)', actions);
    await activateLink(press({ ctrlKey: true }), 'data:text/html,secret', actions);
    expect(open).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(warn.mock.calls.map((c) => c.join(' '))).toEqual(['link A javascript: link was refused', 'link A data: link was refused']);
  });

  it('logs a link the system could not take', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const actions: LinkActions = { open: () => Promise.reject(new Error('no handler')), confirm: () => Promise.resolve(true), mac: false };
    await activateLink(press({ ctrlKey: true }), 'https://example.com/', actions);
    expect(warn).toHaveBeenCalledWith('link', 'Could not open a https: link:', expect.any(Error));
  });

  it('goes to the open command by default', async () => {
    await activateLink(press({ ctrlKey: /Mac/.test(navigator.platform) ? false : true, metaKey: /Mac/.test(navigator.platform) }), 'https://example.com/d');
    expect(invoked).toHaveBeenCalledWith('open_link', { url: 'https://example.com/d', asked: false });
  });
});

describe('a terminal\'s links', () => {
  let terminal: Terminal;
  let engineConfirm: MockInstance<typeof window.confirm>;
  let engineOpen: MockInstance<typeof window.open>;

  beforeEach(() => {
    terminal = new Terminal({ cols: 80, rows: 5, allowProposedApi: true });
    attachLinks(terminal);
    engineConfirm = vi.spyOn(window, 'confirm').mockImplementation(() => true);
    engineOpen = vi.spyOn(window, 'open').mockImplementation(() => null);
  });

  afterEach(() => {
    terminal.dispose();
    engineConfirm.mockRestore();
    engineOpen.mockRestore();
  });

  /** The links xterm's providers give for buffer line `y` (1-based), from every provider. */
  async function linksOn(y: number) {
    const providers = (terminal as unknown as { _core: { _linkProviderService: { linkProviders: { provideLinks(y: number, cb: (l: { text: string; activate(e: MouseEvent, t: string): void }[] | undefined) => void): void }[] } } })._core._linkProviderService.linkProviders;
    const all = await Promise.all(providers.map((p) => new Promise<{ text: string; activate(e: MouseEvent, t: string): void }[]>((resolve) => p.provideLinks(y, (l) => resolve(l ?? [])))));
    return all.flat();
  }

  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));

  it('takes OSC 8 links of every scheme to Termpaper\'s handler', () => {
    expect(terminal.options.linkHandler).toBe(oscLinkHandler);
    expect(oscLinkHandler.allowNonHttpProtocols).toBe(true);
  });

  it('opens an OSC 8 link and a web link through the open command, never the engine', async () => {
    await write('\x1b]8;;https://example.org/osc\x1b\\OSC8\x1b]8;;\x1b\\ and https://example.com/web\r\n');
    const links = await linksOn(1);
    expect(links.map((l) => l.text).sort()).toEqual(['https://example.com/web', 'https://example.org/osc']);
    const mac = /Mac/.test(navigator.platform);
    for (const link of links) link.activate(press({ ctrlKey: !mac, metaKey: mac }), link.text);
    await vi.waitFor(() => expect(invoked).toHaveBeenCalledTimes(2));
    expect(invoked.mock.calls.map((c) => (c[1] as { url: string }).url).sort()).toEqual(['https://example.com/web', 'https://example.org/osc']);
    expect(engineConfirm).not.toHaveBeenCalled();
    expect(engineOpen).not.toHaveBeenCalled();
  });

  it('gives an OSC 8 file: link to Termpaper\'s question, not the engine\'s', async () => {
    await write('\x1b]8;;file:///etc/hosts\x1b\\FILE\x1b]8;;\x1b\\\r\n');
    const [link] = await linksOn(1);
    expect(link?.text).toBe('file:///etc/hosts');
    const mac = /Mac/.test(navigator.platform);
    link!.activate(press({ ctrlKey: !mac, metaKey: mac }), link!.text);
    const dialog = await vi.waitFor(() => {
      const d = document.querySelector('.link-confirm');
      if (!d) throw new Error('no question yet');
      return d;
    });
    expect(dialog.querySelector('.link-confirm-url')?.textContent).toBe('file:///etc/hosts');
    (dialog.querySelector('.link-confirm-cancel') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(document.querySelector('.link-confirm')).toBeNull();
    expect(invoked).not.toHaveBeenCalled();
    expect(engineConfirm).not.toHaveBeenCalled();
    expect(engineOpen).not.toHaveBeenCalled();
  });
});

describe('confirmLink', () => {
  it('shows the link and its scheme, with Open and Cancel, Cancel having the keyboard', async () => {
    const before = document.createElement('textarea');
    document.body.appendChild(before);
    before.focus();
    const answer = confirmLink('vscode://file/c:/x.txt', 'vscode');
    const dialog = document.querySelector('.link-confirm')!;
    expect(dialog.querySelector('.wsm-title')?.textContent).toBe('Open Link');
    expect(dialog.querySelector('.link-confirm-url')?.textContent).toBe('vscode://file/c:/x.txt');
    expect(dialog.querySelector('.link-confirm-scheme')?.textContent).toBe('Scheme: vscode:');
    expect([...dialog.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Open', 'Cancel']);
    expect(document.activeElement?.className).toContain('link-confirm-cancel');
    (dialog.querySelector('.link-confirm-open') as HTMLButtonElement).click();
    await expect(answer).resolves.toBe(true);
    expect(document.querySelector('.link-confirm')).toBeNull();
    expect(document.activeElement).toBe(before);
  });

  it('cancels at Escape, at a press outside it, and when another question comes', async () => {
    const escape = confirmLink('ssh://a', 'ssh');
    document.querySelector('.link-confirm-overlay')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await expect(escape).resolves.toBe(false);

    const outside = confirmLink('ssh://b', 'ssh');
    const overlay = document.querySelector('.link-confirm-overlay')!;
    overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await expect(outside).resolves.toBe(false);

    const first = confirmLink('ssh://c', 'ssh');
    const second = confirmLink('ssh://d', 'ssh');
    await expect(first).resolves.toBe(false);
    expect(document.querySelectorAll('.link-confirm')).toHaveLength(1);
    (document.querySelector('.link-confirm-cancel') as HTMLButtonElement).click();
    await expect(second).resolves.toBe(false);
  });

  it('keeps its keys from the pane and the app\'s shortcuts', () => {
    void confirmLink('ssh://e', 'ssh');
    const heard = vi.fn();
    document.body.addEventListener('keydown', heard);
    document.querySelector('.link-confirm-cancel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(heard).not.toHaveBeenCalled();
    document.body.removeEventListener('keydown', heard);
  });
});
