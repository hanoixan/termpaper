import { describe, expect, it, beforeEach } from 'vitest';
import { BROWSER_ARGS } from '../src/audio/policy';
import { configureWindows, newWindowOptions } from '../src/window-options';

describe('newWindowOptions', () => {
  beforeEach(() => configureWindows({ selfTest: null, webviewDataDir: null }));

  it('adds the shared browser arguments and nothing else in a normal run', () => {
    const o = newWindowOptions({ url: 'index.html', width: 800 });
    expect(o).toEqual({ url: 'index.html', width: 800, additionalBrowserArgs: BROWSER_ARGS });
  });

  it('makes every window of a self-test run unfocused, in the run profile', () => {
    configureWindows({ selfTest: 'app', webviewDataDir: 'C:/p/webview2' });
    const o = newWindowOptions({ url: 'index.html?claim=x', focus: true });
    expect(o).toMatchObject({ url: 'index.html?claim=x', focus: false, dataDirectory: 'C:/p/webview2', additionalBrowserArgs: BROWSER_ARGS });
  });

  it('keeps a profile run (not a self-test) focused as usual, in its profile', () => {
    configureWindows({ selfTest: null, webviewDataDir: 'C:/p/webview2' });
    const o = newWindowOptions({ url: 'index.html' }) as Record<string, unknown>;
    expect(o.dataDirectory).toBe('C:/p/webview2');
    expect('focus' in o).toBe(false);
  });
});
