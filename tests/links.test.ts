/**
 * Links in a pane (src/links.ts): only the user's own Ctrl+click (Cmd+click on the Mac), released where it was
 * pressed, opens one; http, https and mailto at once; script, inline documents, drives' paths and abused
 * Windows handlers never; other schemes after the Rust side's judgement (src-tauri/src/links.rs, whose own
 * tests cover file: links) and Termpaper's question (src/link-confirm.ts); and both kinds of link, the web
 * links found in the text and OSC 8's, come to it through xterm, never to the engine's window.open or confirm.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const users = new WeakSet<Event>();
vi.mock('../src/trusted', () => ({ trustedInput: (e: Event) => users.has(e) }));
const invoked = vi.fn((cmd: string, _args?: unknown): Promise<unknown> =>
  Promise.resolve(cmd === 'link_check' ? { verdict: 'ask', scheme: 'file', shown: '/etc/hosts', folder: false } : undefined));
vi.mock('../src/invoke', () => ({ invoke: (cmd: string, args?: unknown) => invoked(cmd, args) }));

import { Terminal } from '@xterm/xterm';
import { activateLink, attachLinks, isLinkClick, linkVerdict, normaliseLink, notePress, oscLinkHandler, refusalNotice, setLinkNotice, shownAddress, type LinkActions, type LinkCheck } from '../src/links';
import { REFUSED_LINK_SCHEMES } from '../src/generated/contract';
import { confirmLink } from '../src/link-confirm';
import { log } from '../src/log';

/** A click as the user's own, with Ctrl or Cmd (or neither): its press noted at `from`, released at 10, 10. */
function press(init: MouseEventInit = {}, user = true, from: [number, number] = [10, 10]): MouseEvent {
  notePress(new MouseEvent('mousedown', { button: init.button ?? 0, clientX: from[0], clientY: from[1] }));
  const e = new MouseEvent('mouseup', { button: 0, cancelable: true, clientX: 10, clientY: 10, ...init });
  if (user) users.add(e);
  return e;
}

function fakes(confirmed = true, mac = false, checked: Partial<LinkCheck> = {}) {
  const open = vi.fn((_url: string, _asked: boolean, _shown?: string) => Promise.resolve());
  const check = vi.fn((url: string): Promise<LinkCheck> => Promise.resolve({ verdict: 'ask', scheme: new URL(url).protocol.slice(0, -1), shown: url, folder: false, ...checked }));
  const confirm = vi.fn((_shown: string, _scheme: string, _folder: boolean, _handler: string | null) => Promise.resolve(confirmed));
  const notice = vi.fn((_text: string) => {});
  const actions: LinkActions = { open, check, confirm, notice, mac };
  return { open, check, confirm, notice, actions };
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

  it('leaves any other scheme to the Rust side\'s judgement and the question', () => {
    for (const uri of ['file:///etc/hosts', 'file:///C:/Windows/win.ini', 'vscode://file/x', 'slack://open', 'tel:+1555']) {
      expect(linkVerdict(uri)?.kind, uri).toBe('ask');
    }
    expect(linkVerdict('vscode://file/x')?.scheme).toBe('vscode');
  });

  it('refuses script, inline documents, drives\' paths and abused Windows handlers, whatever their case', () => {
    for (const uri of ['javascript:alert(1)', 'JavaScript:alert(1)', 'vbscript:x', 'data:text/html,<b>x</b>', 'DATA:,x',
      'C:\\Windows\\System32\\calc.exe', 'd:/x.pdf', 'ms-msdt:/id PCWDiagnostic', 'MS-MSDT:x', 'search-ms:query=x', 'search:x',
      'ms-officecmd:{}', 'ms-cxh:x', 'ms-word:ofe|u|https://x/y.docx', 'ms-appinstaller:?source=x', 'hcp://x', 'shell:startup',
      'ssh://host', 'telnet://host', 'rdp://x', 'ms-rd:x', 'vnc://host', 'smb://attacker/share', 'cifs://h/s', 'afp://h/s',
      'nfs://h/x', 'dav://h/x', 'davs://h/x', 'webdav://h/x', 'ftp://h/x', 'ftps://h/x', 'sftp://h/x', 'fish://h/x',
      'jnlp://h/a', 'jnlps://h/a', 'steam://run/1']) {
      expect(linkVerdict(uri)?.kind, uri).toBe('refuse');
    }
  });

  it('refuses every scheme of the one list the Rust side refuses too (contract.json)', () => {
    for (const scheme of REFUSED_LINK_SCHEMES.split(' ')) expect(linkVerdict(`${scheme}://x/y`)?.kind, scheme).toBe('refuse');
  });

  it('judges the link with control, bidi and zero-width characters and surrounding whitespace taken out', () => {
    expect(normaliseLink(' \u2066https://example.com/\u2069\n')).toBe('https://example.com/');
    expect(linkVerdict('\u202ejavascript:alert(1)')?.kind).toBe('refuse');
    expect(linkVerdict(' java\tscript:alert(1)')?.kind).toBe('refuse');
    expect(linkVerdict('ms-\u200bmsdt:x')?.kind).toBe('refuse');
    expect(linkVerdict('\u0000ms-msdt:x')?.kind).toBe('refuse');
  });

  it('is null for what is not a URL', () => {
    expect(linkVerdict('example.com')).toBeNull();
    expect(linkVerdict('')).toBeNull();
  });
});

describe('isLinkClick', () => {
  it('is the user\'s Ctrl+click off the Mac, and Cmd+click on it, without Alt', () => {
    expect(isLinkClick(press({ ctrlKey: true }), false)).toBe(true);
    expect(isLinkClick(press({ metaKey: true }), true)).toBe(true);
    expect(isLinkClick(press({ metaKey: true }), false)).toBe(false);
    expect(isLinkClick(press({ ctrlKey: true }), true)).toBe(false);
    expect(isLinkClick(press(), false)).toBe(false);
    // Option+Cmd is the Mac's rectangle selection; Ctrl+Alt is AltGr off it.
    expect(isLinkClick(press({ metaKey: true, altKey: true }), true)).toBe(false);
    expect(isLinkClick(press({ ctrlKey: true, altKey: true }), false)).toBe(false);
  });

  it('is never a script\'s press, nor another button\'s', () => {
    expect(isLinkClick(press({ ctrlKey: true }, false), false)).toBe(false);
    expect(isLinkClick(press({ ctrlKey: true, button: 1 }), false)).toBe(false);
  });

  it('is never a drag: a release away from its press is a rectangle selection\'s', () => {
    expect(isLinkClick(press({ ctrlKey: true }, true, [12, 11]), false)).toBe(true);
    expect(isLinkClick(press({ ctrlKey: true }, true, [40, 10]), false)).toBe(false);
    expect(isLinkClick(press({ ctrlKey: true }, true, [10, 30]), false)).toBe(false);
  });
});

describe('activateLink', () => {
  it('opens an https link at once, asking nothing', async () => {
    const { open, check, confirm, actions } = fakes();
    await activateLink(press({ ctrlKey: true }), 'https://example.com/x', actions);
    expect(open).toHaveBeenCalledWith('https://example.com/x', false);
    expect(check).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does nothing at a plain click, a drag, or a click that is not the user\'s', async () => {
    const { open, confirm, actions } = fakes();
    await activateLink(press(), 'https://example.com/x', actions);
    await activateLink(press({ ctrlKey: true }, true, [80, 10]), 'https://example.com/x', actions);
    await activateLink(press({ ctrlKey: true }, false), 'https://example.com/x', actions);
    expect(open).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks before a file: link, showing what the Rust side resolved, and opens it only at Open', async () => {
    const yes = fakes(true, false, { shown: '/home/me/notes.txt' });
    await activateLink(press({ ctrlKey: true }), 'file:///home/me/link-to-notes', yes.actions);
    expect(yes.check).toHaveBeenCalledWith('file:///home/me/link-to-notes');
    expect(yes.confirm).toHaveBeenCalledWith('/home/me/notes.txt', 'file', false, null);
    // What the question showed goes with Open: the Rust side opens nothing else.
    expect(yes.open).toHaveBeenCalledWith('file:///home/me/link-to-notes', true, '/home/me/notes.txt');
    const no = fakes(false);
    await activateLink(press({ ctrlKey: true }), 'vscode://file/x', no.actions);
    expect(no.confirm).toHaveBeenCalledWith('vscode://file/x', 'vscode', false, null);
    expect(no.open).not.toHaveBeenCalled();
  });

  it('neither asks nor opens a file: link the Rust side refused, and the pane says why', async () => {
    const program = fakes(true, false, { verdict: 'refuse', shown: '', why: 'it is a program or a script' });
    await activateLink(press({ ctrlKey: true }), 'file:///C:/Users/Public/x.exe', program.actions);
    const remote = fakes(true, false, { verdict: 'refuse', shown: '', why: 'it is on another machine' });
    await activateLink(press({ ctrlKey: true }), 'file://attacker.example/share/x.pdf', remote.actions);
    const none = fakes(true, false, { verdict: 'refuse', shown: '', why: 'no program is set to open it' });
    await activateLink(press({ ctrlKey: true }), 'file:///home/me/notes.txt', none.actions);
    for (const f of [program, remote, none]) {
      expect(f.confirm).not.toHaveBeenCalled();
      expect(f.open).not.toHaveBeenCalled();
    }
    expect(program.notice).toHaveBeenCalledWith('Not opened: a program or a script');
    expect(remote.notice).toHaveBeenCalledWith('Not opened: on another machine');
    expect(none.notice).toHaveBeenCalledWith('Not opened: no program is set to open this file');
  });

  it('says why for a scheme refused outright, a drive\'s path, and a link the system could not take', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { notice, actions } = fakes();
    await activateLink(press({ ctrlKey: true }), 'ssh://attacker.example', actions);
    await activateLink(press({ ctrlKey: true }), 'C:\\Windows\\System32\\calc.exe', actions);
    actions.open = () => Promise.reject(new Error('a file: link no longer opens what the question showed'));
    await activateLink(press({ ctrlKey: true }), 'https://example.com/', actions);
    expect(notice.mock.calls.map((c) => c[0])).toEqual([
      'Not opened: ssh: links are never opened',
      "Not opened: a drive's path, not a link",
      'Not opened: a file: link no longer opens what the question showed',
    ]);
  });

  it('says nothing at a plain click', async () => {
    const { notice, actions } = fakes();
    await activateLink(press(), 'javascript:alert(1)', actions);
    expect(notice).not.toHaveBeenCalled();
  });

  it('refuses javascript: and data: links and a drive\'s path, logging only their scheme', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { open, check, confirm, actions } = fakes();
    await activateLink(press({ ctrlKey: true }), 'javascript:alert(document.cookie)', actions);
    await activateLink(press({ ctrlKey: true }), 'data:text/html,secret', actions);
    await activateLink(press({ ctrlKey: true }), 'C:\\Windows\\System32\\calc.exe', actions);
    expect(open).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(warn.mock.calls.map((c) => c.join(' '))).toEqual(['link A javascript: link was refused', 'link A data: link was refused', 'link A c: link was refused']);
  });

  it('logs a link the system could not take', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { actions } = fakes();
    actions.open = () => Promise.reject(new Error('no handler'));
    await activateLink(press({ ctrlKey: true }), 'https://example.com/', actions);
    expect(warn).toHaveBeenCalledWith('link', 'Could not open a https: link:', expect.any(Error));
  });

  it('goes to the open command by default', async () => {
    await activateLink(press({ ctrlKey: /Mac/.test(navigator.platform) ? false : true, metaKey: /Mac/.test(navigator.platform) }), 'https://example.com/d');
    expect(invoked).toHaveBeenCalledWith('open_link', { url: 'https://example.com/d', asked: false, shown: null });
  });

  it('names the program that opens a file in the question, when the system named one', async () => {
    const { confirm, actions } = fakes(false, false, { shown: 'C:\\Users\\me\\notes.txt', handler: 'Notepad' });
    await activateLink(press({ ctrlKey: true }), 'file:///C:/Users/me/notes.txt', actions);
    expect(confirm).toHaveBeenCalledWith('C:\\Users\\me\\notes.txt', 'file', false, 'Notepad');
  });
});

describe('refusalNotice', () => {
  it('words each reason for the pane, and any other as it is', () => {
    expect(refusalNotice('it opens with a program that runs code or reaches another machine')).toBe('Not opened: the program that opens it runs code or reaches another machine');
    expect(refusalNotice("a previous link's place is not answering")).toBe("Not opened: a previous link's folder is not answering");
    expect(refusalNotice('it is too long')).toBe('Not opened: too long');
    expect(refusalNotice(null)).toBe('Not opened');
  });
});

describe('shownAddress (the hover tooltip)', () => {
  it('shows the address normalised and as the URL parser prints it, never with a bidi control in it', () => {
    expect(shownAddress('https://example.com/\u202egpj.exe')).toBe('https://example.com/gpj.exe');
    expect(shownAddress(' https://exämple.com/a b')).toBe('https://xn--exmple-cua.com/a%20b');
    expect(shownAddress('\u2066https://example.com/\u2069')).toBe('https://example.com/');
    expect(shownAddress('not a url')).toBe('not a url');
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
    expect(typeof terminal.options.linkHandler?.activate).toBe('function');
    expect(oscLinkHandler.allowNonHttpProtocols).toBe(true);
    expect(terminal.options.linkHandler?.allowNonHttpProtocols).toBe(true);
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

  it('says in the terminal\'s pane why a link was refused', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    const said = vi.fn();
    setLinkNotice(terminal, said);
    await write('\x1b]8;;javascript:alert(1)\x1b\\JS\x1b]8;;\x1b\\\r\n');
    const [link] = await linksOn(1);
    const mac = /Mac/.test(navigator.platform);
    link!.activate(press({ ctrlKey: !mac, metaKey: mac }), link!.text);
    await vi.waitFor(() => expect(said).toHaveBeenCalledWith('Not opened: javascript: links are never opened'));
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
    // The real path the Rust side resolved (link_check), not the link.
    expect(dialog.querySelector('.link-confirm-url')?.textContent).toBe('/etc/hosts');
    expect(invoked).toHaveBeenCalledWith('link_check', { url: 'file:///etc/hosts' });
    (dialog.querySelector('.link-confirm-cancel') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(document.querySelector('.link-confirm')).toBeNull();
    expect(invoked).not.toHaveBeenCalledWith('open_link', expect.anything());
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

  it('names the program that opens it, when it was named, and nothing otherwise', async () => {
    const named = confirmLink('/home/me/notes.txt', 'file', false, 'Text Editor');
    expect(document.querySelector<HTMLElement>('.link-confirm-handler')?.textContent).toBe('Opens with: Text Editor');
    expect(document.querySelector<HTMLElement>('.link-confirm-handler')?.hidden).toBe(false);
    (document.querySelector('.link-confirm-cancel') as HTMLButtonElement).click();
    await named;
    const unnamed = confirmLink('vscode://x', 'vscode');
    expect(document.querySelector<HTMLElement>('.link-confirm-handler')?.hidden).toBe(true);
    (document.querySelector('.link-confirm-cancel') as HTMLButtonElement).click();
    await unnamed;
  });

  it('says what Open does for a file and for a folder', async () => {
    const file = confirmLink('C:\Users\me\notes.txt', 'file');
    expect(document.querySelector('.link-confirm .wsm-text')?.textContent).toBe('Open this file with the program your system opens it with?');
    (document.querySelector('.link-confirm-cancel') as HTMLButtonElement).click();
    await file;
    const folder = confirmLink('/home/me', 'file', true);
    expect(document.querySelector('.link-confirm .wsm-text')?.textContent).toBe('Open this folder?');
    (document.querySelector('.link-confirm-cancel') as HTMLButtonElement).click();
    await folder;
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
