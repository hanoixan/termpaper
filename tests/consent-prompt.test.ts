import { describe, expect, it, vi } from 'vitest';
import { carryConsent, showConsentBar, takeCarriedConsent } from '../src/consent-prompt';
import { PaneProtocol } from '../src/protocol/pane-protocol';
import { parseSettings } from '../src/settings';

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
    const sc = (k: string) => protocol.feed(new TextEncoder().encode(`]1338;sc;k=${k}`));
    const bars = () => container.querySelectorAll('.consent-bar');
    return { protocol, sc, bars };
  }

  it('goes away when the setting is turned on, and is never shown twice', () => {
    const t = pane();
    t.protocol.setAlwaysAllow(false);
    t.sc('AAAAAA');
    expect(t.bars()).toHaveLength(1);
    t.protocol.setAlwaysAllow(true);
    expect(t.bars()).toHaveLength(0);
    t.protocol.setAlwaysAllow(false);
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
    t.protocol.setAlwaysAllow(false);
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

  it('is taken once by the window that adopts the pane, which then does not ask again', () => {
    const storage = new Map<string, string>();
    const store = { setItem: (k: string, v: string) => storage.set(k, v), getItem: (k: string) => storage.get(k) ?? null, removeItem: (k: string) => storage.delete(k) };
    carryConsent(store, 'sess', 'y');
    expect(takeCarriedConsent(store, 'sess')).toBe('y');
    expect(takeCarriedConsent(store, 'sess')).toBeNull();
    carryConsent(store, 'sess', null);
    expect(takeCarriedConsent(store, 'sess')).toBeNull();
    store.setItem('pane-consent-sess', 'maybe');
    expect(takeCarriedConsent(store, 'sess')).toBeNull();

    const adopted = new PaneProtocol(io(), undefined, 'p');
    adopted.setConsent('y');
    const prompt = vi.fn();
    (adopted as unknown as { io: { promptConsent: () => void } }).io.promptConsent = prompt;
    adopted.feed(new TextEncoder().encode('\x1b]1338;sc;k=AAAAAA\x07'));
    expect(prompt).not.toHaveBeenCalled();
    expect(adopted.scopes.consent).toBe('y');
  });
});

describe('alwaysAllowContent setting', () => {
  it('defaults to off, so the consent bar asks; a saved value is kept', () => {
    expect(parseSettings('{}').alwaysAllowContent).toBe(false);
    expect(parseSettings('{"alwaysAllowContent":true}').alwaysAllowContent).toBe(true);
    expect(parseSettings('{"alwaysAllowContent":false}').alwaysAllowContent).toBe(false);
  });
});
