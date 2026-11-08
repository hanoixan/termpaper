// @vitest-environment node
import { describe, expect, it, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BROWSER_ARGS } from '../src/generated/contract';
import { configureWindows, newWindowOptions } from '../src/window-options';

describe('newWindowOptions', () => {
  beforeEach(() => configureWindows({ selfTest: null, webviewDataDir: null }));

  it("adds the shared browser arguments, transparent and shadowless as the app's own windows, in a normal run", () => {
    const o = newWindowOptions({ url: 'index.html', width: 800 });
    expect(o).toEqual({ url: 'index.html', width: 800, additionalBrowserArgs: BROWSER_ARGS, dragDropEnabled: false, transparent: true, shadow: false });
  });

  it('makes every window of a self-test run unfocused, in the run profile', () => {
    configureWindows({ selfTest: 'app', webviewDataDir: 'C:/p/webview2' });
    const o = newWindowOptions({ url: 'index.html?claim=x', focus: true });
    expect(o).toMatchObject({ url: 'index.html?claim=x', focus: false, dataDirectory: 'C:/p/webview2', additionalBrowserArgs: BROWSER_ARGS });
  });

  it("makes every window of a run that takes no focus unfocused (the dev harness's own test)", () => {
    configureWindows({ selfTest: null, webviewDataDir: 'C:/p/webview2', unfocused: true });
    expect(newWindowOptions({ url: 'index.html', focus: true })).toMatchObject({ focus: false });
  });

  it('keeps a profile run (not a self-test) focused as usual, in its profile', () => {
    configureWindows({ selfTest: null, webviewDataDir: 'C:/p/webview2' });
    const o = newWindowOptions({ url: 'index.html' }) as Record<string, unknown>;
    expect(o.dataDirectory).toBe('C:/p/webview2');
    expect('focus' in o).toBe(false);
  });

  it('turns off Tauri\'s own drop handler in every window, so a file dropped from the desktop reaches the page', () => {
    for (const launch of [{ selfTest: null, webviewDataDir: null }, { selfTest: 'app', webviewDataDir: 'C:/p/webview2' }]) {
      configureWindows(launch);
      expect(newWindowOptions({ url: 'index.html' })).toMatchObject({ dragDropEnabled: false });
    }
    const conf = JSON.parse(readFileSync(resolve(__dirname, '../src-tauri/tauri.conf.json'), 'utf8'));
    for (const window of conf.app.windows) expect(window.dragDropEnabled).toBe(false);
    expect(readFileSync(resolve(__dirname, '../src-tauri/src/lib.rs'), 'utf8')).toContain('.disable_drag_drop_handler()');
  });
});
