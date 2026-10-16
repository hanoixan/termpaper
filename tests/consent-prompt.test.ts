import { describe, expect, it, vi } from 'vitest';
import { showConsentBar } from '../src/consent-prompt';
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

describe('alwaysAllowContent setting', () => {
  it('defaults to on, and reads a saved value', () => {
    expect(parseSettings('{}').alwaysAllowContent).toBe(true);
    expect(parseSettings('{"alwaysAllowContent":false}').alwaysAllowContent).toBe(false);
  });
});
