import { describe, expect, it, vi } from 'vitest';
import { showConsentBar } from '../src/consent-prompt';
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

describe('alwaysAllowContent setting', () => {
  it('defaults to off, so the consent bar asks; a saved value is kept', () => {
    expect(parseSettings('{}').alwaysAllowContent).toBe(false);
    expect(parseSettings('{"alwaysAllowContent":true}').alwaysAllowContent).toBe(true);
    expect(parseSettings('{"alwaysAllowContent":false}').alwaysAllowContent).toBe(false);
  });
});
