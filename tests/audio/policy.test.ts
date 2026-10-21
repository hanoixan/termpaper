import { readdirSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BROWSER_ARGS, withBrowserArgs } from '../../src/audio/policy';

const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');

describe('the browser arguments (spec 4.4)', () => {
  it('keep wry\'s defaults, run every sandboxed frame out of process (spec 2.4), and require a user activation before any page makes sound', () => {
    expect(BROWSER_ARGS).toBe('--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --enable-features=IsolateSandboxedIframes ' +
      '--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows ' +
      '--autoplay-policy=document-user-activation-required');
  });

  it('keep a hidden or minimized window parsing at full speed: its panes acknowledge output as they parse it, and a throttled page would stall its programs', () => {
    for (const flag of ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']) {
      expect(BROWSER_ARGS.split(' ')).toContain(flag);
    }
  });

  it('are one string, which Rust and tauri.conf.json use too', () => {
    const rust = /pub const BROWSER_ARGS: &str =\s*"([^"]+)";/.exec(read('src-tauri/src/audio.rs'));
    expect(rust?.[1]).toBe(BROWSER_ARGS);
    const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
    expect(conf.app.windows.length).toBeGreaterThan(0);
    for (const window of conf.app.windows) expect(window.additionalBrowserArgs).toBe(BROWSER_ARGS);
    expect(read('src-tauri/src/lib.rs')).toContain('.additional_browser_args(audio::BROWSER_ARGS)');
  });

  it('are given to every window the frontend opens, in any source file', () => {
    const files = (readdirSync(resolve(__dirname, '../../src'), { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts'))
      .map((f) => `src/${f.split(sep).join('/')}`);
    const opening: string[] = [];
    for (const file of files) {
      const text = read(file);
      const opened = text.match(/new WebviewWindow\(/g)?.length ?? 0;
      if (opened === 0) continue;
      opening.push(file);
      const withArgs = text.match(/new WebviewWindow\([^,]+,\s*withBrowserArgs\(\{/g)?.length ?? 0;
      expect([file, withArgs]).toEqual([file, opened]);
    }
    expect(opening).toEqual(expect.arrayContaining(['src/tab-manager.ts', 'src/window-session.ts']));
  });

  it('withBrowserArgs adds them to a window\'s options', () => {
    expect(withBrowserArgs({ title: 'x' })).toEqual({ title: 'x', additionalBrowserArgs: BROWSER_ARGS });
  });
});
