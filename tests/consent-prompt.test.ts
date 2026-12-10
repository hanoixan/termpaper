import { describe, expect, it, vi } from 'vitest';
import { showConsentBar, showIgnoredNotice } from '../src/consent-prompt';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { PaneProtocol } from '../src/protocol/pane-protocol';
import { parseSettings } from '../src/settings';
import { CONTENT_MODES, consentOf, contentModeOf } from '../src/protocol/content-mode';

describe('consent bar', () => {
  it.each([['Allow', 'y'], ['Deny', 'n']])('%s chooses %s and closes the bar', (label, consent) => {
    const pane = document.createElement('div');
    const choose = vi.fn();
    showConsentBar(pane, choose);
    const button = [...pane.querySelectorAll('button')].find((b) => b.textContent === label)!;
    button.click();
    expect(choose).toHaveBeenCalledWith(consent);
    expect(pane.querySelector('.consent-bar')).toBeNull();
  });

  it('returns a function that removes the bar', () => {
    const pane = document.createElement('div');
    const remove = showConsentBar(pane, vi.fn());
    remove();
    expect(pane.querySelector('.consent-bar')).toBeNull();
  });
});

describe("Allow Page Content's bar at the top of the pane", () => {
  /** A pane as split-view-leaf.ts lays it out: its pane bar, then its terminal's box. */
  function leaf() {
    const pane = document.createElement('div');
    const header = document.createElement('div');
    header.className = 'pane-header';
    const screen = document.createElement('div');
    screen.className = 'term-segment';
    pane.append(header, screen);
    return { pane, header, screen };
  }

  it('asks (Ask First) and tells (Ignore) in the same place: right under the pane bar, above the terminal, in its own room', () => {
    for (const show of [(p: HTMLElement) => showConsentBar(p, vi.fn()), (p: HTMLElement) => showIgnoredNotice(p)]) {
      const t = leaf();
      show(t.pane);
      const bar = t.pane.querySelector<HTMLElement>('.pane-top-bar')!;
      expect(bar.previousElementSibling).toBe(t.header);
      expect(bar.nextElementSibling).toBe(t.screen);
      expect(bar.parentElement).toBe(t.pane);
    }
  });

  it('says the content was ignored until its x dismisses it, never twice at once', () => {
    const t = leaf();
    showIgnoredNotice(t.pane);
    showIgnoredNotice(t.pane);
    const bars = t.pane.querySelectorAll('.pane-top-bar.content-ignored');
    expect(bars).toHaveLength(1);
    expect(bars[0]!.textContent).toContain('Page content ignored (Settings > Allow Page Content)');
    t.pane.querySelector<HTMLButtonElement>('.pane-top-bar-close')!.click();
    expect(t.pane.querySelector('.pane-top-bar')).toBeNull();
  });

  it("is laid out in the pane's column (panes.css), not over it", () => {
    const css = readFileSync(resolve(__dirname, '../src/styles/panes.css'), 'utf8');
    const rule = /\.pane-top-bar \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('flex: 0 0 auto;');
    expect(rule).not.toContain('position: absolute');
  });
});

describe('consent bar on a pane', () => {
  function pane() {
    const container = document.createElement('div');
    const written: string[] = [];
    const protocol: PaneProtocol = new PaneProtocol({
      writeTerminal: () => {},
      writePty: (d) => written.push(new TextDecoder().decode(d)),
      metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 384 }),
      requestFrame: () => {},
      promptConsent: () => showConsentBar(container, (consent) => protocol.setConsent(consent)),
    }, undefined, 'y');
    const sc = (k: string) => protocol.feed(new TextEncoder().encode(`\x1b]1338;sc;k=${k}\x07`));
    const bars = () => container.querySelectorAll('.consent-bar');
    return { protocol, sc, bars };
  }

  it('goes away when the setting is turned on, and is never shown twice', () => {
    const t = pane();
    t.protocol.setContentMode('ask');
    t.sc('AAAAAA');
    expect(t.bars()).toHaveLength(1);
    t.protocol.setContentMode('always');
    expect(t.bars()).toHaveLength(0);
    t.protocol.setContentMode('ask');
    expect(t.bars().length).toBeLessThanOrEqual(1);
    t.sc('BBBBBB');
    expect(t.bars()).toHaveLength(1);
    // The one bar is current: Deny on it denies.
    [...t.bars()[0].querySelectorAll('button')].find((b) => b.textContent === 'Deny')!.click();
    expect(t.protocol.scopes.consent).toBe('n');
    expect(t.bars()).toHaveLength(0);
    t.protocol.dispose();
  });

  it('goes away when consent becomes y another way', () => {
    const t = pane();
    t.protocol.setContentMode('ask');
    t.sc('AAAAAA');
    t.protocol.setConsent('y');
    expect(t.bars()).toHaveLength(0);
    t.protocol.dispose();
  });
});

describe('a pane protocol made without a consent', () => {
  it('asks: consent is pending until the user or the setting says otherwise (RFC 6.7)', () => {
    const protocol = new PaneProtocol({ writeTerminal: () => {}, writePty: () => {}, metrics: () => ({ rows: 1, cols: 1, cellWidth: 1, cellHeight: 1, dpr: 1, widthPx: 1, heightPx: 1 }), requestFrame: (fn) => fn(), promptConsent: () => {} });
    expect(protocol.scopes.consent).toBe('p');
    protocol.dispose();
  });
});

describe('consent carried to another window with its pane (a tab torn off)', () => {
  const io = () => ({ writeTerminal: () => {}, writePty: () => {}, metrics: () => ({ rows: 1, cols: 1, cellWidth: 1, cellHeight: 1, dpr: 1, widthPx: 1, heightPx: 1 }), requestFrame: (fn: () => void) => fn(), promptConsent: vi.fn() });

  it('carries the user’s Allow or Deny, never what only the setting gave', () => {
    const asked = new PaneProtocol(io(), undefined, 'p');
    expect(asked.userConsent()).toBeNull();
    asked.setConsent('y');
    expect(asked.userConsent()).toBe('y');
    const denied = new PaneProtocol(io(), undefined, 'p');
    denied.setConsent('n');
    expect(denied.userConsent()).toBe('n');
    expect(new PaneProtocol(io(), undefined, 'y').userConsent()).toBeNull(); // the setting's, not the user's
  });

  it('carried to the window that adopts the pane, is not asked for again', () => {
    const adopted = new PaneProtocol(io(), undefined, 'p');
    adopted.setConsent('y');
    const prompt = vi.fn();
    (adopted as unknown as { io: { promptConsent: () => void } }).io.promptConsent = prompt;
    adopted.feed(new TextEncoder().encode('\x1b]1338;sc;k=AAAAAA\x07'));
    expect(prompt).not.toHaveBeenCalled();
    expect(adopted.scopes.consent).toBe('y');
  });
});

describe('Allow Page Content (content-mode.ts)', () => {
  it("defaults to Always for everyone; a saved choice is kept; the old checkbox's key is dropped", () => {
    expect(parseSettings('{}').allowPageContent).toBe('always');
    for (const mode of ['ask', 'always', 'ignore'] as const) expect(parseSettings(`{"allowPageContent":"${mode}"}`).allowPageContent).toBe(mode);
    expect(parseSettings('{"allowPageContent":"sometimes"}').allowPageContent).toBe('always');
    const old = parseSettings('{"alwaysAllowContent":false}');
    expect(old.allowPageContent).toBe('always');
    expect('alwaysAllowContent' in old).toBe(false);
  });

  it('gives each mode its consent, and a note for each', () => {
    expect(consentOf('ask')).toBe('p');
    expect(consentOf('always')).toBe('y');
    expect(consentOf('ignore')).toBe('n');
    expect(contentModeOf(undefined)).toBe('always');
    expect(CONTENT_MODES.map((m) => m.label)).toEqual(['Ask First', 'Always', 'Ignore']);
    expect(CONTENT_MODES.every((m) => m.note.length > 10)).toBe(true);
  });
});

describe('Allow Page Content in a pane', () => {
  const sc = (body: string) => new TextEncoder().encode(`\x1b]1338;${body}\x07`);
  function pane(consent: 'p' | 'y' | 'n') {
    const io = {
      writeTerminal: () => {},
      writePty: () => {},
      metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 384 }),
      requestFrame: () => {},
      promptConsent: vi.fn(),
      contentIgnored: vi.fn(),
    };
    const p = new PaneProtocol(io, undefined, consent);
    const shown: string[] = [];
    p.addHandler({ commands: ['c'], handle: (_m, s) => { shown.push(s.key); }, scopeEnded: () => {}, dispose: () => {} });
    return { p, io, shown };
  }
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it('Ask First asks once each time a program runs: its later content in that run shows without asking', async () => {
    const t = pane('p');
    t.p.feed(sc('sc;k=AAAAAA'));
    expect(t.io.promptConsent).toHaveBeenCalledTimes(1);
    t.p.setConsent('y');
    await settle();
    t.p.feed(sc('c;k=AAAAAA;i=0;cb=1:PGI+'));
    t.p.feed(sc('c;k=AAAAAA;i=1;cb=1:PGI+'));
    await settle();
    expect(t.shown).toHaveLength(2);
    expect(t.io.promptConsent).toHaveBeenCalledTimes(1);
    // The run over: the next run asks again.
    t.p.feed(sc('sc;k=AAAAAA;x'));
    await settle();
    expect(t.p.scopes.consent).toBe('p');
    t.p.feed(sc('sc;k=BBBBBB'));
    expect(t.io.promptConsent).toHaveBeenCalledTimes(2);
    // Denied for that run alone.
    t.p.setConsent('n');
    await settle();
    t.p.feed(sc('c;k=BBBBBB;i=0;cb=1:PGI+'));
    t.p.feed(sc('sc;k=BBBBBB;x'));
    await settle();
    expect(t.shown).toHaveLength(2);
    expect(t.p.scopes.consent).toBe('p');
    t.p.dispose();
  });

  it('Always shows content without asking', async () => {
    const t = pane('y');
    t.p.feed(sc('sc;k=AAAAAA'));
    t.p.feed(sc('c;k=AAAAAA;i=0;cb=1:PGI+'));
    await settle();
    expect(t.shown).toHaveLength(1);
    expect(t.io.promptConsent).not.toHaveBeenCalled();
    t.p.dispose();
  });

  it("Ignore never asks nor shows, and tells the pane once each time a program runs; never carried as the user's Deny", async () => {
    const t = pane('n');
    t.p.feed(sc('sc;k=AAAAAA'));
    t.p.feed(sc('c;k=AAAAAA;i=0;cb=1:PGI+'));
    t.p.feed(sc('c;k=AAAAAA;i=1;cb=1:PGI+'));
    await settle();
    expect(t.shown).toHaveLength(0);
    expect(t.io.promptConsent).not.toHaveBeenCalled();
    expect(t.io.contentIgnored).toHaveBeenCalledTimes(1);
    t.p.feed(sc('sc;k=AAAAAA;x'));
    t.p.feed(sc('sc;k=BBBBBB'));
    t.p.feed(sc('c;k=BBBBBB;i=0;cb=1:PGI+'));
    await settle();
    expect(t.io.contentIgnored).toHaveBeenCalledTimes(2);
    expect(t.p.userConsent()).toBeNull();
    t.p.dispose();
  });

  it('Ignore tells the pane at a handshake too, which it answers cs=n (a program heeding it sends no content)', () => {
    const t = pane('n');
    t.p.feed(sc('sc;k=AAAAAA;h'));
    // The same run's handshake again (a rebuild): told once.
    t.p.feed(sc('sc;k=AAAAAA;h'));
    expect(t.io.contentIgnored).toHaveBeenCalledTimes(1);
    t.p.feed(sc('sc;k=CCCCCC;h'));
    expect(t.io.contentIgnored).toHaveBeenCalledTimes(2);
    t.p.setContentMode('always');
    t.p.feed(sc('sc;k=BBBBBB;h'));
    expect(t.io.contentIgnored).toHaveBeenCalledTimes(2);
    t.p.dispose();
  });

  it("follows the setting's changes: Ignore lets a waiting bar go, Ask First asks again", async () => {
    const t = pane('p');
    t.p.feed(sc('sc;k=AAAAAA'));
    expect(t.io.promptConsent).toHaveBeenCalledTimes(1);
    t.p.setContentMode('ignore');
    expect(t.p.scopes.consent).toBe('n');
    expect(t.p.awaitingAnswer()).toBe(false);
    t.p.setContentMode('ask');
    expect(t.p.scopes.consent).toBe('p');
    expect(t.io.promptConsent).toHaveBeenCalledTimes(2);
    t.p.setContentMode('always');
    expect(t.p.scopes.consent).toBe('y');
    t.p.dispose();
  });
});
