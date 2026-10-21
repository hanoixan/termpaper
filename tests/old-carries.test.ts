import { describe, it, expect, beforeEach } from 'vitest';
import { dropOldCarries } from '../src/old-carries';

describe('what older versions left in storage for torn-off tabs', () => {
  beforeEach(() => localStorage.clear());

  it('is dropped at the first start, other keys kept', () => {
    localStorage.setItem('iframe-state-s1', '[{"rows":2,"still":""}]');
    localStorage.setItem('pane-consent-s1', 'y');
    localStorage.setItem('pane-consent-s2', 'n');
    localStorage.setItem('other-setting', 'kept');
    dropOldCarries(localStorage);
    expect(localStorage.getItem('iframe-state-s1')).toBeNull();
    expect(localStorage.getItem('pane-consent-s1')).toBeNull();
    expect(localStorage.getItem('pane-consent-s2')).toBeNull();
    expect(localStorage.getItem('other-setting')).toBe('kept');
  });

  it('is looked for once only', () => {
    dropOldCarries(localStorage);
    localStorage.setItem('iframe-state-later', 'x');
    dropOldCarries(localStorage);
    expect(localStorage.getItem('iframe-state-later')).toBe('x');
  });
});
